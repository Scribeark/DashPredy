"""
src/risk/compliance_supervisor.py
Prop-Firm & Personal Account Risk Guardrail Engine.

Enforces:
- 4-Tier Daily & Total Drawdown Circuit Breakers (Green -> Caution -> Soft Halt -> Kill-Switch)
- High-Water Mark Equity Rollover Baseline (`max(balance, equity)` at 00:00 broker time)
- Consecutive-Loss Cooldown & Max Daily Trades Cap
- Profit Consistency Throttle (prevents single-day >35% skew on funded challenges)
- Friday Weekend Curfew & Spread Spike Guard
- Universal Exact Lot / Quantity Normalization (Forex/Gold/Indices & Crypto)
"""

from dataclasses import dataclass
from datetime import datetime, timezone
from enum import Enum
import math
from typing import Dict, Optional


class CircuitBreakerTier(str, Enum):
    GREEN = "GREEN"
    CAUTION = "CAUTION"
    SOFT_HALT = "SOFT_HALT"
    KILL_SWITCH = "KILL_SWITCH"


@dataclass
class SymbolSpec:
    symbol: str
    tick_size: float = 0.01        # Price increment (e.g. 0.00001 EURUSD, 0.01 XAUUSD/BTC)
    tick_value: float = 0.01       # Account-currency value of 1 tick per 1.0 lot/unit
    volume_min: float = 0.001
    volume_max: float = 100.0
    volume_step: float = 0.001
    max_spread_points: float = 50.0


DEFAULT_SYMBOL_SPECS: Dict[str, SymbolSpec] = {
    "EURUSD": SymbolSpec("EURUSD", tick_size=0.00001, tick_value=1.0, volume_min=0.01, volume_max=50.0, volume_step=0.01, max_spread_points=25.0),
    "GBPUSD": SymbolSpec("GBPUSD", tick_size=0.00001, tick_value=1.0, volume_min=0.01, volume_max=50.0, volume_step=0.01, max_spread_points=30.0),
    "XAUUSD": SymbolSpec("XAUUSD", tick_size=0.01, tick_value=1.0, volume_min=0.01, volume_max=30.0, volume_step=0.01, max_spread_points=45.0),
    "NAS100": SymbolSpec("NAS100", tick_size=0.1, tick_value=0.1, volume_min=0.1, volume_max=100.0, volume_step=0.1, max_spread_points=35.0),
    "BTC/USDT": SymbolSpec("BTC/USDT", tick_size=0.01, tick_value=0.01, volume_min=0.0001, volume_max=50.0, volume_step=0.0001, max_spread_points=5000.0),
    "ETH/USDT": SymbolSpec("ETH/USDT", tick_size=0.01, tick_value=0.01, volume_min=0.001, volume_max=500.0, volume_step=0.001, max_spread_points=500.0),
    "SOL/USDT": SymbolSpec("SOL/USDT", tick_size=0.01, tick_value=0.01, volume_min=0.01, volume_max=5000.0, volume_step=0.01, max_spread_points=50.0),
}


@dataclass
class RiskProfile:
    profile_name: str = "FTMO_Standard"
    initial_balance: float = 100_000.0
    daily_dd_type: str = "equity_rollover"  # 'equity_rollover' (FTMO/FundedNext) or 'balance_based'

    # Prop-firm / account hard limits
    max_daily_loss_pct: float = 0.05
    max_total_loss_pct: float = 0.10

    # 4-Tier safety buffers (trigger well BEFORE fatal breach)
    caution_daily_dd_pct: float = 0.020
    halt_daily_dd_pct: float = 0.032
    kill_switch_daily_dd_pct: float = 0.040
    kill_switch_total_dd_pct: float = 0.085

    # Position & behavioral discipline
    base_risk_per_trade_pct: float = 0.005  # 0.50% per trade default
    max_risk_per_trade_pct: float = 0.010   # Hard 1.0% ceiling even with AI boost
    max_concurrent_trades: int = 3
    max_trades_per_day: int = 6
    loss_streak_caution: int = 2            # Throttle risk 50% after 2 consecutive losses
    loss_streak_halt_day: int = 4           # Stop trading for the day after 4 consecutive losses

    # Prop rules
    allow_weekend_holding: bool = False
    friday_cutoff_utc_hour: int = 20
    allow_news_trading: bool = False
    consistency_max_day_profit_pct: Optional[float] = None  # e.g. 0.02 (2% cap/day for consistency challenges)

    @classmethod
    def preset(cls, name: str, initial_balance: float = 100_000.0) -> "RiskProfile":
        key = name.strip().lower()
        if key in ("ftmo", "fundednext"):
            return cls(
                profile_name=name.upper(),
                initial_balance=initial_balance,
                daily_dd_type="equity_rollover",
                max_daily_loss_pct=0.05,
                max_total_loss_pct=0.10,
                caution_daily_dd_pct=0.020,
                halt_daily_dd_pct=0.032,
                kill_switch_daily_dd_pct=0.040,
                kill_switch_total_dd_pct=0.085,
                base_risk_per_trade_pct=0.005,
                allow_weekend_holding=False,
                allow_news_trading=False,
            )
        if key == "the5ers":
            return cls(
                profile_name="THE5ERS",
                initial_balance=initial_balance,
                daily_dd_type="equity_rollover",
                max_daily_loss_pct=0.04,
                max_total_loss_pct=0.06,
                caution_daily_dd_pct=0.015,
                halt_daily_dd_pct=0.025,
                kill_switch_daily_dd_pct=0.032,
                kill_switch_total_dd_pct=0.052,
                base_risk_per_trade_pct=0.004,
                allow_weekend_holding=True,
                allow_news_trading=False,
            )
        if key in ("personal", "personal_growth"):
            return cls(
                profile_name="PERSONAL_GROWTH",
                initial_balance=initial_balance,
                daily_dd_type="balance_based",
                max_daily_loss_pct=0.06,
                max_total_loss_pct=0.20,
                caution_daily_dd_pct=0.025,
                halt_daily_dd_pct=0.040,
                kill_switch_daily_dd_pct=0.050,
                kill_switch_total_dd_pct=0.150,
                base_risk_per_trade_pct=0.010,
                max_risk_per_trade_pct=0.015,
                allow_weekend_holding=True,
                allow_news_trading=True,
            )
        return cls(profile_name=name, initial_balance=initial_balance)


@dataclass
class ComplianceCheckResult:
    approved: bool
    tier: CircuitBreakerTier
    risk_scale: float
    daily_dd_pct: float
    total_dd_pct: float
    reason: str
    trigger_emergency_liquidation: bool = False


class PropFirmComplianceSupervisor:
    """
    Stateful account guardian tracking daily rollover baselines, drawdowns, streaks,
    and pre-trade prop-firm / personal risk compliance.
    """

    def __init__(self, profile: Optional[RiskProfile] = None):
        self.profile = profile or RiskProfile()
        self.current_day_str: Optional[str] = None
        self.day_start_balance: float = self.profile.initial_balance
        self.day_baseline: float = self.profile.initial_balance
        self.trades_today: int = 0
        self.consecutive_losses: int = 0
        self.kill_switch_tripped: bool = False

    def update_rollover(
        self, current_time: datetime, current_balance: float, current_equity: float
    ) -> None:
        day_str = current_time.strftime("%Y-%m-%d")
        if self.current_day_str is None or day_str > self.current_day_str:
            self.current_day_str = day_str
            self.day_start_balance = current_balance
            if self.profile.daily_dd_type == "equity_rollover":
                self.day_baseline = max(current_balance, current_equity)
            else:
                self.day_baseline = current_balance
            self.trades_today = 0
            # Reset daily soft-halt loss streak on new day, but NEVER auto-reset a tripped kill-switch
            if self.consecutive_losses >= self.profile.loss_streak_halt_day:
                self.consecutive_losses = 0

    def record_trade_placed(self) -> None:
        self.trades_today += 1

    def record_trade_closed(self, net_pnl: float) -> None:
        if net_pnl < 0:
            self.consecutive_losses += 1
        elif net_pnl > 0:
            self.consecutive_losses = 0

    def reset_kill_switch(self, new_baseline_equity: Optional[float] = None) -> None:
        self.kill_switch_tripped = False
        if new_baseline_equity is not None:
            self.day_baseline = new_baseline_equity

    def compute_drawdowns(self, current_equity: float) -> Dict[str, float]:
        daily_loss = max(0.0, self.day_baseline - current_equity)
        daily_dd_pct = daily_loss / self.day_baseline if self.day_baseline > 0 else 0.0

        total_loss = max(0.0, self.profile.initial_balance - current_equity)
        total_dd_pct = (
            total_loss / self.profile.initial_balance if self.profile.initial_balance > 0 else 0.0
        )
        day_profit_pct = (
            (current_equity - self.day_start_balance) / self.profile.initial_balance
            if self.profile.initial_balance > 0
            else 0.0
        )
        return {
            "daily_dd_pct": daily_dd_pct,
            "total_dd_pct": total_dd_pct,
            "daily_loss_usd": daily_loss,
            "day_baseline": self.day_baseline,
            "day_profit_pct": day_profit_pct,
        }

    def evaluate_circuit_breaker(self, current_equity: float) -> ComplianceCheckResult:
        dd = self.compute_drawdowns(current_equity)
        d_dd = dd["daily_dd_pct"]
        t_dd = dd["total_dd_pct"]

        if (
            self.kill_switch_tripped
            or d_dd >= self.profile.kill_switch_daily_dd_pct
            or t_dd >= self.profile.kill_switch_total_dd_pct
        ):
            self.kill_switch_tripped = True
            return ComplianceCheckResult(
                approved=False,
                tier=CircuitBreakerTier.KILL_SWITCH,
                risk_scale=0.0,
                daily_dd_pct=d_dd,
                total_dd_pct=t_dd,
                reason=(
                    f"EMERGENCY KILL-SWITCH: daily_dd={d_dd*100:.2f}%, "
                    f"total_dd={t_dd*100:.2f}% breached emergency threshold"
                ),
                trigger_emergency_liquidation=True,
            )

        if d_dd >= self.profile.halt_daily_dd_pct or t_dd >= self.profile.max_total_loss_pct * 0.78:
            return ComplianceCheckResult(
                approved=False,
                tier=CircuitBreakerTier.SOFT_HALT,
                risk_scale=0.0,
                daily_dd_pct=d_dd,
                total_dd_pct=t_dd,
                reason=f"SOFT HALT: daily_dd={d_dd*100:.2f}% exceeds daily halt buffer ({self.profile.halt_daily_dd_pct*100:.1f}%)",
            )

        if self.consecutive_losses >= self.profile.loss_streak_halt_day:
            return ComplianceCheckResult(
                approved=False,
                tier=CircuitBreakerTier.SOFT_HALT,
                risk_scale=0.0,
                daily_dd_pct=d_dd,
                total_dd_pct=t_dd,
                reason=f"LOSS-STREAK COOLDOWN: {self.consecutive_losses} consecutive losses reached daily stop",
            )

        if d_dd >= self.profile.caution_daily_dd_pct or self.consecutive_losses >= self.profile.loss_streak_caution:
            return ComplianceCheckResult(
                approved=True,
                tier=CircuitBreakerTier.CAUTION,
                risk_scale=0.50,
                daily_dd_pct=d_dd,
                total_dd_pct=t_dd,
                reason=(
                    f"CAUTION TIER (0.50x risk): daily_dd={d_dd*100:.2f}%, "
                    f"loss_streak={self.consecutive_losses}"
                ),
            )

        return ComplianceCheckResult(
            approved=True,
            tier=CircuitBreakerTier.GREEN,
            risk_scale=1.0,
            daily_dd_pct=d_dd,
            total_dd_pct=t_dd,
            reason="GREEN TIER: normal risk allocation",
        )

    def check_pre_trade(
        self,
        symbol: str,
        current_balance: float,
        current_equity: float,
        active_positions_count: int,
        current_utc_time: Optional[datetime] = None,
        is_news_blackout: bool = False,
        news_reason: str = "",
        current_spread_points: float = 0.0,
        symbol_spec: Optional[SymbolSpec] = None,
    ) -> ComplianceCheckResult:
        now_utc = current_utc_time or datetime.now(timezone.utc)
        self.update_rollover(now_utc, current_balance, current_equity)

        cb = self.evaluate_circuit_breaker(current_equity)
        if not cb.approved:
            return cb

        dd = self.compute_drawdowns(current_equity)

        # Consistency rule guard (if enabled)
        if (
            self.profile.consistency_max_day_profit_pct is not None
            and dd["day_profit_pct"] >= self.profile.consistency_max_day_profit_pct
        ):
            return ComplianceCheckResult(
                approved=False,
                tier=CircuitBreakerTier.SOFT_HALT,
                risk_scale=0.0,
                daily_dd_pct=dd["daily_dd_pct"],
                total_dd_pct=dd["total_dd_pct"],
                reason=(
                    f"CONSISTENCY LOCK: daily profit {dd['day_profit_pct']*100:.2f}% "
                    f"reached consistency cap ({self.profile.consistency_max_day_profit_pct*100:.1f}%)"
                ),
            )

        # News blackout guard
        if not self.profile.allow_news_trading and is_news_blackout:
            return ComplianceCheckResult(
                approved=False,
                tier=cb.tier,
                risk_scale=0.0,
                daily_dd_pct=dd["daily_dd_pct"],
                total_dd_pct=dd["total_dd_pct"],
                reason=f"REJECTED (News Shield): {news_reason or symbol}",
            )

        # Friday weekend holding guard
        if not self.profile.allow_weekend_holding:
            if now_utc.weekday() == 4 and now_utc.hour >= self.profile.friday_cutoff_utc_hour:
                return ComplianceCheckResult(
                    approved=False,
                    tier=cb.tier,
                    risk_scale=0.0,
                    daily_dd_pct=dd["daily_dd_pct"],
                    total_dd_pct=dd["total_dd_pct"],
                    reason=f"REJECTED (Weekend Curfew): Friday UTC hour >= {self.profile.friday_cutoff_utc_hour}",
                )
            if now_utc.weekday() in (5, 6):
                return ComplianceCheckResult(
                    approved=False,
                    tier=cb.tier,
                    risk_scale=0.0,
                    daily_dd_pct=dd["daily_dd_pct"],
                    total_dd_pct=dd["total_dd_pct"],
                    reason="REJECTED (Weekend Curfew): Market weekend freeze active",
                )

        # Spread spike guard
        spec = symbol_spec or DEFAULT_SYMBOL_SPECS.get(symbol)
        if spec and current_spread_points > spec.max_spread_points:
            return ComplianceCheckResult(
                approved=False,
                tier=cb.tier,
                risk_scale=0.0,
                daily_dd_pct=dd["daily_dd_pct"],
                total_dd_pct=dd["total_dd_pct"],
                reason=(
                    f"REJECTED (Spread Guard): spread {current_spread_points:.1f} pts "
                    f"> max {spec.max_spread_points:.1f} pts"
                ),
            )

        # Concurrent & daily trade caps
        if active_positions_count >= self.profile.max_concurrent_trades:
            return ComplianceCheckResult(
                approved=False,
                tier=cb.tier,
                risk_scale=0.0,
                daily_dd_pct=dd["daily_dd_pct"],
                total_dd_pct=dd["total_dd_pct"],
                reason=f"REJECTED: Max concurrent positions ({active_positions_count}/{self.profile.max_concurrent_trades})",
            )

        if self.trades_today >= self.profile.max_trades_per_day:
            return ComplianceCheckResult(
                approved=False,
                tier=CircuitBreakerTier.SOFT_HALT,
                risk_scale=0.0,
                daily_dd_pct=dd["daily_dd_pct"],
                total_dd_pct=dd["total_dd_pct"],
                reason=f"REJECTED: Max daily trades reached ({self.trades_today}/{self.profile.max_trades_per_day})",
            )

        return cb

    def calculate_position_size(
        self,
        entry_price: float,
        sl_price: float,
        account_equity: float,
        symbol_spec: SymbolSpec,
        ai_risk_multiplier: float = 1.0,
        tier_risk_scale: float = 1.0,
    ) -> float:
        """
        Compute exact normalized lot/unit size so stop-loss hit equals desired % equity risk.
        """
        sl_dist = abs(entry_price - sl_price)
        if sl_dist <= 0:
            raise ValueError("Stop-loss distance must be strictly positive.")

        effective_risk_pct = min(
            self.profile.base_risk_per_trade_pct * ai_risk_multiplier * tier_risk_scale,
            self.profile.max_risk_per_trade_pct,
        )
        if effective_risk_pct <= 0:
            return 0.0

        risk_usd = account_equity * effective_risk_pct
        ticks_in_sl = sl_dist / symbol_spec.tick_size
        dollar_risk_per_unit = ticks_in_sl * symbol_spec.tick_value
        if dollar_risk_per_unit <= 0:
            raise ValueError("Invalid tick_size/tick_value configuration.")

        raw_volume = risk_usd / dollar_risk_per_unit
        if raw_volume < symbol_spec.volume_min:
            # Never round UP past max_risk_per_trade_pct on tiny accounts
            min_unit_risk = symbol_spec.volume_min * dollar_risk_per_unit
            if min_unit_risk > account_equity * self.profile.max_risk_per_trade_pct:
                return 0.0
            return symbol_spec.volume_min

        clamped = min(raw_volume, symbol_spec.volume_max)
        steps = math.floor((clamped + 1e-12) / symbol_spec.volume_step)
        decimals = max(0, -int(math.floor(math.log10(symbol_spec.volume_step)))) if symbol_spec.volume_step < 1 else 0
        return round(steps * symbol_spec.volume_step, decimals)
