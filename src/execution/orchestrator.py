"""
src/execution/orchestrator.py
End-to-End 3-Layer Automated Trading Orchestrator:
  [Layer 1: Strategy Setup or TradingView Alert]
        -> [Layer 2: AI Meta-Labeling Gatekeeper]
              -> [Layer 3: Prop-Firm Shield + News Filter + Exact Lot Sizer + Broker Execution]

Includes optional anti-copying price micro-offset so multiple SaaS users on prop firms
never place identical-tick SL/TP orders at the exact same millisecond.
"""

from dataclasses import asdict, dataclass
from datetime import datetime, timezone
import hashlib
import logging
from typing import Dict, List, Optional
import pandas as pd

from src.execution.brokers import BrokerAdapter, OrderResult
from src.models.meta_filter import MetaFilterDecision, MetaLabelingGatekeeper
from src.risk.compliance_supervisor import (
    ComplianceCheckResult,
    PropFirmComplianceSupervisor,
    SymbolSpec,
)
from src.risk.news_filter import EconomicNewsFilter
from src.strategies.setups import TradeSetup

logger = logging.getLogger(__name__)


@dataclass
class ExecutionAuditRecord:
    timestamp: str
    symbol: str
    direction: str
    strategy: str
    status: str  # 'EXECUTED', 'BLOCKED_RISK', 'BLOCKED_AI', 'PAUSED', 'ORDER_FAILED'
    reason: str
    entry_price: float
    sl_price: float
    tp_price: float
    volume: float
    win_probability: Optional[float] = None
    expected_r: Optional[float] = None
    circuit_breaker_tier: Optional[str] = None
    ticket: Optional[str] = None

    def to_dict(self) -> Dict:
        return asdict(self)


class AutoBotOrchestrator:
    def __init__(
        self,
        broker: BrokerAdapter,
        supervisor: PropFirmComplianceSupervisor,
        gatekeeper: MetaLabelingGatekeeper,
        news_filter: Optional[EconomicNewsFilter] = None,
        account_salt: str = "default-user",
        enable_anti_copy_offset: bool = True,
    ):
        self.broker = broker
        self.supervisor = supervisor
        self.gatekeeper = gatekeeper
        self.news_filter = news_filter or EconomicNewsFilter()
        self.account_salt = account_salt
        self.enable_anti_copy_offset = enable_anti_copy_offset
        self.paused: bool = False
        self.audit_log: List[ExecutionAuditRecord] = []

    def _apply_anti_copy_micro_offset(
        self, setup: TradeSetup, spec: SymbolSpec
    ) -> tuple[float, float]:
        """
        Deterministic per-user +/- 1 to 3 tick offset on SL/TP so two SaaS subscribers
        trading the same setup do not transmit identical broker order fingerprints.
        """
        if not self.enable_anti_copy_offset:
            return setup.sl_price, setup.tp_price

        digest = hashlib.sha256(f"{self.account_salt}:{setup.symbol}:{setup.timestamp}".encode()).digest()
        sl_ticks = (digest[0] % 3) + 1  # widen SL by 1..3 ticks (safer, unique)
        tp_ticks = (digest[1] % 3) - 1  # shift TP by -1..+1 ticks
        new_sl = setup.sl_price - setup.side * (sl_ticks * spec.tick_size)
        new_tp = setup.tp_price + setup.side * (tp_ticks * spec.tick_size)
        return round(new_sl, 6), round(new_tp, 6)

    def process_setup(
        self,
        setup: TradeSetup,
        feature_df: Optional[pd.DataFrame] = None,
        current_utc: Optional[datetime] = None,
        current_spread_points: float = 0.0,
        bypass_ai_filter: bool = False,
    ) -> ExecutionAuditRecord:
        now_utc = current_utc or setup.timestamp or datetime.now(timezone.utc)
        if isinstance(now_utc, pd.Timestamp):
            now_utc = now_utc.to_pydatetime()
        if now_utc.tzinfo is None:
            now_utc = now_utc.replace(tzinfo=timezone.utc)

        if self.paused:
            rec = ExecutionAuditRecord(
                timestamp=now_utc.isoformat(),
                symbol=setup.symbol,
                direction=setup.direction,
                strategy=setup.strategy,
                status="PAUSED",
                reason="Bot is paused by user.",
                entry_price=setup.entry_price,
                sl_price=setup.sl_price,
                tp_price=setup.tp_price,
                volume=0.0,
            )
            self.audit_log.append(rec)
            return rec

        acct = self.broker.get_account_state()
        spec = self.broker.get_symbol_spec(setup.symbol)
        is_news, news_reason = self.news_filter.check_blackout(setup.symbol, now_utc)

        # 1. Prop-Firm & Personal Risk Shield Pre-Check
        comp: ComplianceCheckResult = self.supervisor.check_pre_trade(
            symbol=setup.symbol,
            current_balance=acct.balance,
            current_equity=acct.equity,
            active_positions_count=acct.open_positions_count,
            current_utc_time=now_utc,
            is_news_blackout=is_news,
            news_reason=news_reason,
            current_spread_points=current_spread_points,
            symbol_spec=spec,
        )

        if comp.trigger_emergency_liquidation:
            closed_cnt = self.broker.emergency_liquidate_all({setup.symbol: setup.entry_price})
            logger.critical(f"Kill-Switch liquidated {closed_cnt} open positions!")

        if not comp.approved:
            rec = ExecutionAuditRecord(
                timestamp=now_utc.isoformat(),
                symbol=setup.symbol,
                direction=setup.direction,
                strategy=setup.strategy,
                status="BLOCKED_RISK",
                reason=comp.reason,
                entry_price=setup.entry_price,
                sl_price=setup.sl_price,
                tp_price=setup.tp_price,
                volume=0.0,
                circuit_breaker_tier=comp.tier.value,
            )
            self.audit_log.append(rec)
            return rec

        # 2. AI Meta-Labeling Gatekeeper Check
        if bypass_ai_filter or feature_df is None or len(feature_df) == 0:
            ai_dec = MetaFilterDecision(
                approved=True,
                win_probability=0.50,
                expected_r=0.50,
                risk_multiplier=1.0,
                reason="AI filter bypassed / direct webhook execution",
            )
        else:
            ai_dec = self.gatekeeper.evaluate_setup(feature_df, setup)

        if not ai_dec.approved:
            rec = ExecutionAuditRecord(
                timestamp=now_utc.isoformat(),
                symbol=setup.symbol,
                direction=setup.direction,
                strategy=setup.strategy,
                status="BLOCKED_AI",
                reason=ai_dec.reason,
                entry_price=setup.entry_price,
                sl_price=setup.sl_price,
                tp_price=setup.tp_price,
                volume=0.0,
                win_probability=ai_dec.win_probability,
                expected_r=ai_dec.expected_r,
                circuit_breaker_tier=comp.tier.value,
            )
            self.audit_log.append(rec)
            return rec

        # 3. Exact Position Sizing & Anti-Copying SL/TP Offset
        sl_final, tp_final = self._apply_anti_copy_micro_offset(setup, spec)
        volume = self.supervisor.calculate_position_size(
            entry_price=setup.entry_price,
            sl_price=sl_final,
            account_equity=acct.equity,
            symbol_spec=spec,
            ai_risk_multiplier=ai_dec.risk_multiplier,
            tier_risk_scale=comp.risk_scale,
        )

        if volume <= 0:
            rec = ExecutionAuditRecord(
                timestamp=now_utc.isoformat(),
                symbol=setup.symbol,
                direction=setup.direction,
                strategy=setup.strategy,
                status="BLOCKED_RISK",
                reason="Calculated lot size below broker minimum at permitted risk cap.",
                entry_price=setup.entry_price,
                sl_price=sl_final,
                tp_price=tp_final,
                volume=0.0,
                win_probability=ai_dec.win_probability,
                expected_r=ai_dec.expected_r,
                circuit_breaker_tier=comp.tier.value,
            )
            self.audit_log.append(rec)
            return rec

        order_res: OrderResult = self.broker.place_market_order(
            symbol=setup.symbol,
            side=setup.side,
            volume=volume,
            entry_price=setup.entry_price,
            sl_price=sl_final,
            tp_price=tp_final,
            strategy=setup.strategy,
        )

        if order_res.success:
            self.supervisor.record_trade_placed()
            status = "EXECUTED"
            reason = f"{ai_dec.reason} | {comp.tier.value} | {order_res.message}"
        else:
            status = "ORDER_FAILED"
            reason = order_res.message

        rec = ExecutionAuditRecord(
            timestamp=now_utc.isoformat(),
            symbol=setup.symbol,
            direction=setup.direction,
            strategy=setup.strategy,
            status=status,
            reason=reason,
            entry_price=order_res.filled_price if order_res.success else setup.entry_price,
            sl_price=sl_final,
            tp_price=tp_final,
            volume=volume if order_res.success else 0.0,
            win_probability=ai_dec.win_probability,
            expected_r=ai_dec.expected_r,
            circuit_breaker_tier=comp.tier.value,
            ticket=order_res.ticket,
        )
        self.audit_log.append(rec)
        return rec
