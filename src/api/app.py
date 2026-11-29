"""
src/api/app.py
FastAPI Control Plane & TradingView Webhook Server for DashPredy.

Endpoints:
- GET  /health               -> System & AI model health
- GET  /status               -> Live equity, daily/total DD%, circuit-breaker tier, open trades
- POST /webhook/tradingview  -> TradingView Pine Script webhook -> AI Meta-Filter -> Risk Shield -> Execution
- POST /scan/{symbol}        -> Scan latest bar with built-in multi-strategy engine & optionally execute
- POST /bot/pause            -> One-tap pause
- POST /bot/resume           -> One-tap resume
- POST /bot/kill-switch      -> Instant emergency liquidation & lock
- POST /bot/profile          -> Switch between FTMO, FundedNext, The5ers, or Personal risk profiles
- GET  /audit-log            -> Full decision history (executed, AI-blocked, risk-blocked)
- GET  /closed-trades        -> Realized trade ledger (PaperBroker)
"""

from datetime import datetime, timezone
import hmac
import os
from pathlib import Path
from typing import Dict, Optional

from fastapi import FastAPI, HTTPException
import pandas as pd
import polars as pl
from pydantic import BaseModel, Field

from src.config import DATA_PROCESSED_DIR, PROJECT_ROOT
from src.execution.brokers import BrokerAdapter, PaperBrokerAdapter
from src.execution.orchestrator import AutoBotOrchestrator
from src.models.meta_filter import MetaLabelingGatekeeper
from src.risk.compliance_supervisor import PropFirmComplianceSupervisor, RiskProfile
from src.risk.news_filter import EconomicNewsFilter
from src.strategies.setups import (
    MultiStrategyScanner,
    TradeSetup,
    resolve_stops_for_signal,
)


DEFAULT_MODEL_PATH = PROJECT_ROOT / "models" / "meta_gatekeeper_v1.joblib"


class TradingViewWebhookPayload(BaseModel):
    secret: str = Field(..., description="Shared webhook secret configured in TradingView alert")
    symbol: str = Field(..., examples=["BTC/USDT", "XAUUSD", "EURUSD"])
    action: str = Field(..., description="BUY or SELL")
    price: Optional[float] = Field(None, description="Optional alert price (required if no local history)")
    sl: Optional[float] = Field(None, description="Optional explicit stop loss; auto-calculated if omitted")
    tp: Optional[float] = Field(None, description="Optional explicit take profit; auto-calculated if omitted")
    sl_discipline: str = Field("structure_atr", description="'structure_atr', 'atr', or 'candle_wick'")
    rr_ratio: float = Field(2.0, gt=0.2, le=10.0)
    strategy: str = Field("tradingview_webhook")
    bypass_ai_filter: bool = Field(False)


class ProfileUpdatePayload(BaseModel):
    preset: str = Field("FTMO", description="FTMO, FundedNext, The5ers, or Personal_Growth")
    initial_balance: float = Field(100_000.0, gt=0)
    base_risk_per_trade_pct: Optional[float] = Field(None, gt=0, le=0.05)


def _load_symbol_feature_df(symbol: str, processed_dir: Path = DATA_PROCESSED_DIR) -> Optional[pd.DataFrame]:
    safe_sym = symbol.replace("/", "_")
    parquet_path = Path(processed_dir) / f"{safe_sym}_features.parquet"
    if not parquet_path.exists():
        return None
    return pl.read_parquet(parquet_path).sort("timestamp").to_pandas()


def create_bot_app(
    broker: Optional[BrokerAdapter] = None,
    supervisor: Optional[PropFirmComplianceSupervisor] = None,
    gatekeeper: Optional[MetaLabelingGatekeeper] = None,
    webhook_secret: Optional[str] = None,
    processed_dir: Path = DATA_PROCESSED_DIR,
) -> FastAPI:
    api = FastAPI(
        title="DashPredy Automated AI Trading & Prop-Shield Engine",
        version="1.0.0",
    )

    secret = webhook_secret or os.getenv("WEBHOOK_SECRET", "dashpredy-dev-webhook-secret")
    active_broker = broker or PaperBrokerAdapter(initial_balance=100_000.0)
    active_supervisor = supervisor or PropFirmComplianceSupervisor(RiskProfile.preset("FTMO", 100_000.0))

    if gatekeeper is not None:
        active_gatekeeper = gatekeeper
    elif DEFAULT_MODEL_PATH.exists():
        active_gatekeeper = MetaLabelingGatekeeper.load(DEFAULT_MODEL_PATH)
    else:
        active_gatekeeper = MetaLabelingGatekeeper()

    orchestrator = AutoBotOrchestrator(
        broker=active_broker,
        supervisor=active_supervisor,
        gatekeeper=active_gatekeeper,
        news_filter=EconomicNewsFilter(),
    )
    scanner = MultiStrategyScanner()

    api.state.orchestrator = orchestrator
    api.state.scanner = scanner
    api.state.webhook_secret = secret
    api.state.processed_dir = processed_dir

    @api.get("/health")
    def health() -> Dict:
        return {
            "status": "ok",
            "ai_model_fitted": orchestrator.gatekeeper.is_fitted,
            "paused": orchestrator.paused,
        }

    @api.get("/status")
    def bot_status() -> Dict:
        acct = orchestrator.broker.get_account_state()
        cb = orchestrator.supervisor.evaluate_circuit_breaker(acct.equity)
        positions = [
            {
                "ticket": p.ticket,
                "symbol": p.symbol,
                "direction": "BUY" if p.side == 1 else "SELL",
                "volume": p.volume,
                "entry_price": p.entry_price,
                "sl_price": p.sl_price,
                "tp_price": p.tp_price,
                "be_activated": p.be_activated,
                "unrealized_pnl": p.unrealized_pnl,
            }
            for p in orchestrator.broker.get_open_positions()
        ]
        return {
            "profile": orchestrator.supervisor.profile.profile_name,
            "paused": orchestrator.paused,
            "balance": acct.balance,
            "equity": acct.equity,
            "unrealized_pnl": acct.unrealized_pnl,
            "daily_dd_pct": round(cb.daily_dd_pct * 100, 3),
            "total_dd_pct": round(cb.total_dd_pct * 100, 3),
            "circuit_breaker_tier": cb.tier.value,
            "consecutive_losses": orchestrator.supervisor.consecutive_losses,
            "trades_today": orchestrator.supervisor.trades_today,
            "open_positions": positions,
        }

    @api.post("/bot/pause")
    def pause_bot() -> Dict:
        orchestrator.paused = True
        return {"paused": True}

    @api.post("/bot/resume")
    def resume_bot() -> Dict:
        orchestrator.paused = False
        return {"paused": False}

    @api.post("/bot/kill-switch")
    def manual_kill_switch() -> Dict:
        orchestrator.supervisor.kill_switch_tripped = True
        closed = orchestrator.broker.emergency_liquidate_all()
        orchestrator.paused = True
        return {
            "kill_switch_tripped": True,
            "positions_liquidated": closed,
            "paused": True,
        }

    @api.post("/bot/profile")
    def update_profile(payload: ProfileUpdatePayload) -> Dict:
        prof = RiskProfile.preset(payload.preset, initial_balance=payload.initial_balance)
        if payload.base_risk_per_trade_pct is not None:
            prof.base_risk_per_trade_pct = payload.base_risk_per_trade_pct
        orchestrator.supervisor = PropFirmComplianceSupervisor(prof)
        return {"profile": prof.profile_name, "initial_balance": prof.initial_balance}

    @api.post("/webhook/tradingview")
    def receive_tradingview_webhook(payload: TradingViewWebhookPayload) -> Dict:
        if not hmac.compare_digest(payload.secret, api.state.webhook_secret):
            raise HTTPException(status_code=401, detail="Invalid TradingView webhook secret.")

        action = payload.action.strip().upper()
        if action not in ("BUY", "SELL", "LONG", "SHORT"):
            raise HTTPException(status_code=400, detail=f"Unsupported action '{payload.action}'.")
        side = 1 if action in ("BUY", "LONG") else -1

        feat_df = _load_symbol_feature_df(payload.symbol, api.state.processed_dir)
        now_utc = datetime.now(timezone.utc)

        if feat_df is not None and len(feat_df) >= 2:
            bar_idx = len(feat_df) - 1
            entry_calc, sl_calc, tp_calc = resolve_stops_for_signal(
                feat_df,
                side=side,
                entry_price=payload.price,
                discipline=payload.sl_discipline,
                rr_ratio=payload.rr_ratio,
            )
            entry = payload.price if payload.price is not None else entry_calc
            sl = payload.sl if payload.sl is not None else sl_calc
            tp = payload.tp if payload.tp is not None else tp_calc
            atr_val = float(feat_df.iloc[-1].get("atr_14", abs(entry - sl)))
            regime = str(feat_df.iloc[-1].get("market_regime", "RANGING"))
        else:
            if payload.price is None:
                raise HTTPException(
                    status_code=400,
                    detail=f"Price is required for symbol '{payload.symbol}' when local candle history is unavailable.",
                )
            entry = float(payload.price)
            default_dist = entry * 0.01  # 1.0% fallback stop distance
            sl = payload.sl if payload.sl is not None else (entry - side * default_dist)
            sl_dist = abs(entry - sl)
            tp = payload.tp if payload.tp is not None else (entry + side * sl_dist * payload.rr_ratio)
            atr_val = sl_dist
            regime = "RANGING"
            bar_idx = 0

        sl_dist = abs(entry - sl)
        if sl_dist <= 0:
            raise HTTPException(status_code=400, detail="Stop loss cannot equal entry price.")
        if (side == 1 and sl >= entry) or (side == -1 and sl <= entry):
            raise HTTPException(status_code=400, detail="Stop loss is on the wrong side of entry price.")

        actual_rr = abs(tp - entry) / sl_dist
        setup = TradeSetup(
            timestamp=now_utc,
            bar_index=bar_idx,
            symbol=payload.symbol,
            side=side,
            strategy=payload.strategy,
            entry_price=entry,
            sl_price=sl,
            tp_price=tp,
            rr_ratio=round(actual_rr, 2),
            atr_at_entry=atr_val,
            market_regime=regime,
            reason=f"TradingView {action} webhook ({payload.sl_discipline})",
        )

        record = orchestrator.process_setup(
            setup=setup,
            feature_df=feat_df,
            current_utc=now_utc,
            bypass_ai_filter=payload.bypass_ai_filter,
        )
        return record.to_dict()

    @api.post("/scan/{symbol:path}")
    def scan_symbol(symbol: str, auto_execute: bool = False) -> Dict:
        feat_df = _load_symbol_feature_df(symbol, api.state.processed_dir)
        if feat_df is None or len(feat_df) == 0:
            raise HTTPException(status_code=404, detail=f"No processed feature data found for {symbol}.")

        latest_setup = scanner.scan_latest_bar(feat_df, symbol)
        last_row = feat_df.iloc[-1]
        base_info = {
            "symbol": symbol,
            "timestamp": str(last_row["timestamp"]),
            "close": float(last_row["close"]),
            "market_regime": str(last_row["market_regime"]),
            "vol_compression": round(float(last_row["vol_compression_14_100"]), 3),
            "setup_detected": latest_setup is not None,
        }
        if latest_setup is None:
            return base_info

        ai_eval = orchestrator.gatekeeper.evaluate_setup(feat_df, latest_setup)
        base_info["setup"] = latest_setup.to_dict()
        base_info["ai_gatekeeper"] = {
            "approved": ai_eval.approved,
            "win_probability": ai_eval.win_probability,
            "expected_r": ai_eval.expected_r,
            "risk_multiplier": ai_eval.risk_multiplier,
            "reason": ai_eval.reason,
        }
        if auto_execute:
            exec_rec = orchestrator.process_setup(latest_setup, feature_df=feat_df)
            base_info["execution"] = exec_rec.to_dict()
        return base_info

    @api.get("/audit-log")
    def get_audit_log(limit: int = 50) -> Dict:
        items = [r.to_dict() for r in orchestrator.audit_log[-limit:]]
        return {"count": len(items), "records": items}

    @api.get("/closed-trades")
    def get_closed_trades() -> Dict:
        if isinstance(orchestrator.broker, PaperBrokerAdapter):
            trades = [
                {
                    "ticket": t.ticket,
                    "symbol": t.symbol,
                    "direction": "BUY" if t.side == 1 else "SELL",
                    "volume": t.volume,
                    "entry_price": t.entry_price,
                    "exit_price": t.exit_price,
                    "exit_reason": t.exit_reason,
                    "net_pnl": t.net_pnl,
                    "r_multiple": t.r_multiple,
                    "strategy": t.strategy,
                }
                for t in orchestrator.broker.closed_trades
            ]
            return {"count": len(trades), "trades": trades}
        return {"count": 0, "trades": []}

    return api


app = create_bot_app()
