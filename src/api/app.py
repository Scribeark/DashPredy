"""
src/api/app.py
FastAPI Control Plane, TradingView Webhook Receiver, Interactive Backtester,
24/7 Live Paper-Trading Controller, Telegram Alert Config, and Mobile PWA Host.
"""

from datetime import datetime, timezone
import hmac
import os
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import pandas as pd
import polars as pl
from pydantic import BaseModel, Field

from src.backtest.interactive_runner import run_interactive_backtest
from src.config import DATA_PROCESSED_DIR, DATA_RAW_DIR, PROJECT_ROOT
from src.execution.brokers import BrokerAdapter, PaperBrokerAdapter
from src.execution.live_runner import LivePaperTradingRunner
from src.execution.orchestrator import AutoBotOrchestrator
from src.models.meta_filter import MetaLabelingGatekeeper, MultiAssetGatekeeperRouter
from src.notifications.telegram import TelegramNotifier
from src.risk.compliance_supervisor import PropFirmComplianceSupervisor, RiskProfile
from src.risk.news_filter import EconomicNewsFilter
from src.strategies.setups import (
    MultiStrategyScanner,
    TradeSetup,
    resolve_stops_for_signal,
)


CRYPTO_MODEL_PATH = PROJECT_ROOT / "models" / "meta_gatekeeper_v1.joblib"
TRADFI_MODEL_PATH = PROJECT_ROOT / "models" / "meta_gatekeeper_tradfi_v1.joblib"
WEB_DIR = PROJECT_ROOT / "src" / "web"


class TradingViewWebhookPayload(BaseModel):
    secret: str = Field(..., description="Shared webhook secret configured in TradingView alert")
    symbol: str = Field(..., examples=["BTC/USDT", "XAUUSD", "EURUSD"])
    action: str = Field(..., description="BUY or SELL")
    price: Optional[float] = Field(None, description="Optional alert price (required if no local history)")
    sl: Optional[float] = Field(None, description="Optional explicit stop loss; auto-calculated if omitted")
    tp: Optional[float] = Field(None, description="Optional explicit take profit; auto-calculated if omitted")
    sl_discipline: str = Field("structure_atr", description="'structure_atr', 'atr', or 'candle_wick'")
    rr_ratio: float = Field(2.5, gt=0.2, le=10.0)
    strategy: str = Field("tradingview_webhook")
    bypass_ai_filter: bool = Field(False)


class ProfileUpdatePayload(BaseModel):
    preset: str = Field("FTMO", description="FTMO, FundedNext, The5ers, or Personal_Growth")
    initial_balance: float = Field(100_000.0, gt=0)
    base_risk_per_trade_pct: Optional[float] = Field(None, gt=0, le=0.05)


class BacktestRequestPayload(BaseModel):
    symbol: str = Field("XAUUSD")
    strategy: str = Field("all", description="'all', 'vol_squeeze_breakout', 'trend_pullback', 'smc_sweep'")
    ai_mode: str = Field("a_plus", description="'a_plus', 'moderate', or 'off'")
    rr_ratio: float = Field(2.5, ge=1.0, le=5.0)
    risk_per_trade_pct: float = Field(0.005, gt=0.0005, le=0.03)
    initial_balance: float = Field(100_000.0, gt=100.0)
    lookback_days: int = Field(365, ge=30, le=1095)


class TelegramConfigPayload(BaseModel):
    bot_token: str = Field("")
    chat_id: str = Field("")
    notify_ai_blocks: bool = Field(False)


class CycleTriggerPayload(BaseModel):
    fetch_remote: bool = Field(False)
    force_rescan_latest: bool = Field(True)


def _load_symbol_feature_df(symbol: str, processed_dir: Path = DATA_PROCESSED_DIR) -> Optional[pd.DataFrame]:
    safe_sym = symbol.replace("/", "_")
    parquet_path = Path(processed_dir) / f"{safe_sym}_features.parquet"
    if not parquet_path.exists():
        return None
    return pl.read_parquet(parquet_path).sort("timestamp").to_pandas()


def _build_default_router() -> MultiAssetGatekeeperRouter:
    crypto_gk = (
        MetaLabelingGatekeeper.load(CRYPTO_MODEL_PATH)
        if CRYPTO_MODEL_PATH.exists()
        else MetaLabelingGatekeeper(round_trip_cost_pct=0.0008)
    )
    tradfi_gk = (
        MetaLabelingGatekeeper.load(TRADFI_MODEL_PATH)
        if TRADFI_MODEL_PATH.exists()
        else MetaLabelingGatekeeper(round_trip_cost_pct=0.0002)
    )
    return MultiAssetGatekeeperRouter(crypto_gatekeeper=crypto_gk, tradfi_gatekeeper=tradfi_gk)


def create_bot_app(
    broker: Optional[BrokerAdapter] = None,
    supervisor: Optional[PropFirmComplianceSupervisor] = None,
    gatekeeper: Optional[Any] = None,
    notifier: Optional[TelegramNotifier] = None,
    webhook_secret: Optional[str] = None,
    processed_dir: Path = DATA_PROCESSED_DIR,
    raw_dir: Path = DATA_RAW_DIR,
) -> FastAPI:
    api = FastAPI(
        title="DashPredy Automated AI Trading & Prop-Shield Engine",
        version="2.0.0",
    )

    secret = webhook_secret or os.getenv("WEBHOOK_SECRET", "dashpredy-dev-webhook-secret")
    active_broker = broker or PaperBrokerAdapter(initial_balance=100_000.0, move_to_be_at_r=1.5)
    active_supervisor = supervisor or PropFirmComplianceSupervisor(RiskProfile.preset("FTMO", 100_000.0))
    active_notifier = notifier or TelegramNotifier()

    if gatekeeper is not None:
        active_gatekeeper = gatekeeper
        router = (
            gatekeeper
            if isinstance(gatekeeper, MultiAssetGatekeeperRouter)
            else MultiAssetGatekeeperRouter(crypto_gatekeeper=gatekeeper, tradfi_gatekeeper=gatekeeper)
        )
    else:
        router = _build_default_router()
        active_gatekeeper = router

    orchestrator = AutoBotOrchestrator(
        broker=active_broker,
        supervisor=active_supervisor,
        gatekeeper=active_gatekeeper,
        news_filter=EconomicNewsFilter(),
    )
    runner = LivePaperTradingRunner(
        orchestrator=orchestrator,
        notifier=active_notifier,
        processed_dir=processed_dir,
        raw_dir=raw_dir,
    )

    api.state.orchestrator = orchestrator
    api.state.router = router
    api.state.notifier = active_notifier
    api.state.runner = runner
    api.state.webhook_secret = secret
    api.state.processed_dir = processed_dir

    # Mount static PWA bundle if present
    if WEB_DIR.exists():
        api.mount("/static", StaticFiles(directory=str(WEB_DIR)), name="static")

    @api.get("/", include_in_schema=False)
    def serve_pwa_index():
        index_file = WEB_DIR / "index.html"
        if index_file.exists():
            return FileResponse(index_file)
        return {"message": "DashPredy API running. Visit /docs for OpenAPI UI."}

    @api.get("/manifest.webmanifest", include_in_schema=False)
    def serve_manifest():
        return FileResponse(WEB_DIR / "manifest.webmanifest", media_type="application/manifest+json")

    @api.get("/sw.js", include_in_schema=False)
    def serve_service_worker():
        return FileResponse(WEB_DIR / "sw.js", media_type="application/javascript")

    @api.get("/icon.svg", include_in_schema=False)
    def serve_icon():
        return FileResponse(WEB_DIR / "icon.svg", media_type="image/svg+xml")

    @api.get("/health")
    def health() -> Dict:
        return {
            "status": "ok",
            "ai_model_fitted": orchestrator.gatekeeper.is_fitted,
            "crypto_ai_ready": router.crypto_gatekeeper.is_fitted,
            "tradfi_ai_ready": router.tradfi_gatekeeper.is_fitted,
            "live_runner_active": runner.is_running,
            "telegram_configured": active_notifier.is_configured,
            "paused": orchestrator.paused,
        }

    @api.get("/status")
    def bot_status() -> Dict:
        acct = orchestrator.broker.get_account_state()
        cb = orchestrator.supervisor.evaluate_circuit_breaker(acct.equity)
        prof = orchestrator.supervisor.profile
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
                "strategy": p.strategy,
            }
            for p in orchestrator.broker.get_open_positions()
        ]
        return {
            "profile": prof.profile_name,
            "initial_balance": prof.initial_balance,
            "base_risk_pct": round(prof.base_risk_per_trade_pct * 100.0, 2),
            "max_daily_loss_pct": round(prof.max_daily_loss_pct * 100.0, 2),
            "max_total_loss_pct": round(prof.max_total_loss_pct * 100.0, 2),
            "paused": orchestrator.paused,
            "live_runner_active": runner.is_running,
            "cycles_completed": runner.cycles_completed,
            "last_cycle_utc": runner.last_cycle_utc,
            "balance": acct.balance,
            "equity": acct.equity,
            "unrealized_pnl": acct.unrealized_pnl,
            "daily_dd_pct": round(cb.daily_dd_pct * 100, 3),
            "total_dd_pct": round(cb.total_dd_pct * 100, 3),
            "circuit_breaker_tier": cb.tier.value,
            "consecutive_losses": orchestrator.supervisor.consecutive_losses,
            "trades_today": orchestrator.supervisor.trades_today,
            "webhook_secret_preview": api.state.webhook_secret,
            "telegram_configured": active_notifier.is_configured,
            "open_positions": positions,
        }

    @api.get("/api/markets")
    def get_markets() -> Dict:
        snaps = runner.refresh_snapshots_only()
        return {"count": len(snaps), "markets": snaps}

    @api.post("/api/runner/start")
    async def start_live_runner(fetch_remote: bool = True) -> Dict:
        started = runner.start_background(fetch_remote=fetch_remote)
        return {
            "live_runner_active": runner.is_running,
            "started_now": started,
            "poll_interval_sec": runner.poll_interval_sec,
        }

    @api.post("/api/runner/stop")
    async def stop_live_runner() -> Dict:
        await runner.stop_background()
        return {"live_runner_active": runner.is_running}

    @api.post("/api/runner/cycle")
    def trigger_runner_cycle(payload: CycleTriggerPayload) -> Dict:
        return runner.run_cycle(
            fetch_remote=payload.fetch_remote,
            force_rescan_latest=payload.force_rescan_latest,
        )

    @api.post("/api/backtest")
    def execute_interactive_backtest(payload: BacktestRequestPayload) -> Dict:
        try:
            return run_interactive_backtest(
                symbol=payload.symbol,
                gatekeeper_router=router,
                strategy=payload.strategy,
                ai_mode=payload.ai_mode,
                rr_ratio=payload.rr_ratio,
                risk_per_trade_pct=payload.risk_per_trade_pct,
                initial_balance=payload.initial_balance,
                lookback_days=payload.lookback_days,
                processed_dir=api.state.processed_dir,
            )
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    @api.get("/api/alerts")
    def list_alerts(limit: int = 40) -> Dict:
        items = active_notifier.recent_alerts(limit=limit)
        return {
            "telegram_configured": active_notifier.is_configured,
            "notify_ai_blocks": active_notifier.notify_ai_blocks,
            "count": len(items),
            "alerts": items,
        }

    @api.post("/api/telegram/config")
    def configure_telegram(payload: TelegramConfigPayload) -> Dict:
        active_notifier.configure(
            bot_token=payload.bot_token,
            chat_id=payload.chat_id,
            notify_ai_blocks=payload.notify_ai_blocks,
        )
        return {
            "telegram_configured": active_notifier.is_configured,
            "notify_ai_blocks": active_notifier.notify_ai_blocks,
        }

    @api.post("/api/telegram/test")
    def send_telegram_test() -> Dict:
        ev = active_notifier.send_alert(
            category="TEST",
            title="🔔 DashPredy Bot Connected",
            message="Your 3-Layer AI Trading Bot & Prop-Firm Shield alert stream is active.",
            force_telegram=True,
        )
        return ev.to_dict()

    @api.post("/bot/pause")
    def pause_bot() -> Dict:
        orchestrator.paused = True
        return {"paused": True}

    @api.post("/bot/resume")
    def resume_bot() -> Dict:
        orchestrator.paused = False
        orchestrator.supervisor.reset_kill_switch()
        return {"paused": False}

    @api.post("/bot/kill-switch")
    def manual_kill_switch() -> Dict:
        orchestrator.supervisor.kill_switch_tripped = True
        closed = orchestrator.broker.emergency_liquidate_all()
        orchestrator.paused = True
        active_notifier.send_alert(
            "RISK_SHIELD",
            "🚨 MANUAL KILL-SWITCH TRIGGERED",
            f"Liquidated {closed} open position(s) and locked trading.",
            force_telegram=True,
        )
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
        if isinstance(orchestrator.broker, PaperBrokerAdapter) and len(orchestrator.broker.positions) == 0:
            orchestrator.broker.balance = payload.initial_balance
        return {
            "profile": prof.profile_name,
            "initial_balance": prof.initial_balance,
            "base_risk_pct": round(prof.base_risk_per_trade_pct * 100.0, 2),
        }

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
            default_dist = entry * 0.01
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
        rec_dict = record.to_dict()
        active_notifier.notify_execution(rec_dict)
        return rec_dict

    @api.post("/scan/{symbol:path}")
    def scan_symbol(symbol: str, auto_execute: bool = False) -> Dict:
        feat_df = _load_symbol_feature_df(symbol, api.state.processed_dir)
        if feat_df is None or len(feat_df) == 0:
            raise HTTPException(status_code=404, detail=f"No processed feature data found for {symbol}.")

        scanner = MultiStrategyScanner.for_symbol(symbol, rr_ratio=2.5)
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
            rec_dict = exec_rec.to_dict()
            active_notifier.notify_execution(rec_dict)
            base_info["execution"] = rec_dict
        return base_info

    @api.get("/audit-log")
    def get_audit_log(limit: int = 50) -> Dict:
        items = list(reversed([r.to_dict() for r in orchestrator.audit_log[-limit:]]))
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
                for t in reversed(orchestrator.broker.closed_trades)
            ]
            return {"count": len(trades), "trades": trades}
        return {"count": 0, "trades": []}

    return api


app = create_bot_app()
