"""
src/execution/live_runner.py
24/7 Live Demo Paper-Trading Daemon + Market Snapshot Manager.

Continuously (or on-demand):
1. Pulls incremental 1h candles for Crypto (`BTC/USDT`, `ETH/USDT`, `SOL/USDT`)
   and Prop-Firm TradFi (`XAUUSD`, `EURUSD`, `NAS100`) and refreshes unified features.
2. Updates open PaperBroker positions (`TP`, `SL`, `+1.5R` Break-Even, Trailing Stops)
   and dispatches instant Telegram alerts on exits.
3. Scans newly closed bars with asset-calibrated `MultiStrategyScanner`, filters via
   `MultiAssetGatekeeperRouter` + `PropFirmComplianceSupervisor`, executes approved trades,
   and pushes live Telegram notifications.
"""

import asyncio
from dataclasses import asdict
from datetime import datetime, timezone
import logging
from pathlib import Path
from typing import Dict, List, Optional

import pandas as pd
import polars as pl

from src.config import (
    ALL_WATCHED_SYMBOLS,
    DATA_PROCESSED_DIR,
    DATA_RAW_DIR,
    DEFAULT_SYMBOLS,
    TRADFI_SYMBOLS,
    is_tradfi_symbol,
)
from src.data.collector import DataCollector
from src.data.forex_collector import ForexDataCollector
from src.execution.brokers import PaperBrokerAdapter
from src.execution.orchestrator import AutoBotOrchestrator
from src.features.pipeline import build_unified_features, fetch_raw_data
from src.notifications.telegram import TelegramNotifier
from src.strategies.setups import MultiStrategyScanner

logger = logging.getLogger(__name__)


class LivePaperTradingRunner:
    def __init__(
        self,
        orchestrator: AutoBotOrchestrator,
        notifier: TelegramNotifier,
        watched_symbols: Optional[List[str]] = None,
        processed_dir: Path = DATA_PROCESSED_DIR,
        raw_dir: Path = DATA_RAW_DIR,
        poll_interval_sec: int = 300,
    ):
        self.orchestrator = orchestrator
        self.notifier = notifier
        self.watched_symbols = watched_symbols or list(ALL_WATCHED_SYMBOLS)
        self.processed_dir = Path(processed_dir)
        self.raw_dir = Path(raw_dir)
        self.poll_interval_sec = poll_interval_sec

        self.is_running: bool = False
        self.cycles_completed: int = 0
        self.last_cycle_utc: Optional[str] = None
        self.last_processed_bar_ts: Dict[str, str] = {}
        self.latest_snapshots: Dict[str, Dict] = {}
        self._task: Optional[asyncio.Task] = None

    def _refresh_live_feeds(self) -> None:
        """Fetch latest incremental candles from Binance (Crypto) and Yahoo (FX/Gold/Indices)."""
        crypto_syms = [s for s in self.watched_symbols if not is_tradfi_symbol(s)]
        tradfi_syms = [s for s in self.watched_symbols if is_tradfi_symbol(s)]

        if crypto_syms:
            try:
                cc = DataCollector(raw_dir=self.raw_dir, max_retries=2, base_backoff_sec=1.0)
                for sym in crypto_syms:
                    try:
                        cc.fetch_historical_ohlcv(sym, "1h")
                        raw_df = fetch_raw_data(sym, "1h", raw_dir=self.raw_dir)
                        feat_df = build_unified_features(raw_df, include_targets=False, drop_nulls=True)
                        feat_df.write_parquet(self.processed_dir / f"{sym.replace('/', '_')}_features.parquet")
                    except Exception as exc:
                        logger.warning(f"Crypto live refresh skipped for {sym}: {exc}")
            except Exception as exc:
                logger.warning(f"Crypto collector init skipped: {exc}")

        if tradfi_syms:
            try:
                fx = ForexDataCollector(raw_dir=self.raw_dir)
                for sym in tradfi_syms:
                    try:
                        fx.fetch_symbol_ohlcv(sym, range_str="5d", interval="1h")
                        raw_df = fetch_raw_data(sym, "1h", raw_dir=self.raw_dir)
                        feat_df = build_unified_features(raw_df, include_targets=False, drop_nulls=True)
                        feat_df.write_parquet(self.processed_dir / f"{sym.replace('/', '_')}_features.parquet")
                    except Exception as exc:
                        logger.warning(f"TradFi live refresh skipped for {sym}: {exc}")
            except Exception as exc:
                logger.warning(f"TradFi collector init skipped: {exc}")

    def _load_df(self, symbol: str) -> Optional[pd.DataFrame]:
        path = self.processed_dir / f"{symbol.replace('/', '_')}_features.parquet"
        if not path.exists():
            return None
        return pl.read_parquet(path).sort("timestamp").to_pandas()

    def refresh_snapshots_only(self) -> List[Dict]:
        """Populate `latest_snapshots` from local processed Parquet without trading."""
        out: List[Dict] = []
        for sym in self.watched_symbols:
            df = self._load_df(sym)
            if df is None or len(df) == 0:
                continue
            last = df.iloc[-1]
            snap = {
                "symbol": sym,
                "asset_class": "TRADFI" if is_tradfi_symbol(sym) else "CRYPTO",
                "timestamp": str(last["timestamp"]),
                "close": round(float(last["close"]), 5),
                "ret_24h_pct": round(float(last.get("ret_24h", 0.0)) * 100.0, 2),
                "market_regime": str(last.get("market_regime", "RANGING")),
                "vol_compression": round(float(last.get("vol_compression_14_100", 1.0)), 3),
                "atr_pct": round(float(last.get("atr_pct", 0.0)) * 100.0, 3),
                "rsi_14": round(float(last.get("rsi_14", 50.0)), 1),
            }
            self.latest_snapshots[sym] = snap
            out.append(snap)
        return out

    def run_cycle(self, fetch_remote: bool = False, force_rescan_latest: bool = False) -> Dict:
        """
        Execute one full live-monitoring cycle across all watched symbols.
        """
        if fetch_remote:
            self._refresh_live_feeds()

        actions_taken: List[Dict] = []
        exits_triggered: List[Dict] = []

        for sym in self.watched_symbols:
            df = self._load_df(sym)
            if df is None or len(df) < 60:
                continue

            last = df.iloc[-1]
            bar_ts_str = str(last["timestamp"])
            bar_high = float(last["high"])
            bar_low = float(last["low"])
            bar_close = float(last["close"])

            self.latest_snapshots[sym] = {
                "symbol": sym,
                "asset_class": "TRADFI" if is_tradfi_symbol(sym) else "CRYPTO",
                "timestamp": bar_ts_str,
                "close": round(bar_close, 5),
                "ret_24h_pct": round(float(last.get("ret_24h", 0.0)) * 100.0, 2),
                "market_regime": str(last.get("market_regime", "RANGING")),
                "vol_compression": round(float(last.get("vol_compression_14_100", 1.0)), 3),
                "atr_pct": round(float(last.get("atr_pct", 0.0)) * 100.0, 3),
                "rsi_14": round(float(last.get("rsi_14", 50.0)), 1),
            }

            # 1. Update open paper positions on latest candle
            if isinstance(self.orchestrator.broker, PaperBrokerAdapter):
                closed_list = self.orchestrator.broker.on_bar(
                    symbol=sym,
                    bar_high=bar_high,
                    bar_low=bar_low,
                    bar_close=bar_close,
                )
                for c in closed_list:
                    self.orchestrator.supervisor.record_trade_closed(c.net_pnl)
                    c_dict = asdict(c)
                    c_dict["opened_at"] = c.opened_at.isoformat()
                    c_dict["closed_at"] = c.closed_at.isoformat()
                    exits_triggered.append(c_dict)
                    self.notifier.notify_trade_closed(c_dict)

            # 2. Check emergency drawdown circuit breaker
            acct = self.orchestrator.broker.get_account_state()
            cb = self.orchestrator.supervisor.evaluate_circuit_breaker(acct.equity)
            if cb.trigger_emergency_liquidation and acct.open_positions_count > 0:
                cnt = self.orchestrator.broker.emergency_liquidate_all({sym: bar_close})
                self.notifier.send_alert(
                    "RISK_SHIELD",
                    "🚨 EMERGENCY KILL-SWITCH ACTIVATED",
                    f"{cb.reason} | Liquidated {cnt} open position(s).",
                    force_telegram=True,
                )
                continue

            # 3. Scan newly closed bar (skip if already processed unless forced)
            if not force_rescan_latest and self.last_processed_bar_ts.get(sym) == bar_ts_str:
                continue
            self.last_processed_bar_ts[sym] = bar_ts_str

            scanner = MultiStrategyScanner.for_symbol(sym, rr_ratio=2.5)
            setup = scanner.scan_latest_bar(df, sym)
            if setup is not None:
                rec = self.orchestrator.process_setup(
                    setup=setup,
                    feature_df=df,
                    current_utc=datetime.now(timezone.utc),
                )
                rec_dict = rec.to_dict()
                actions_taken.append(rec_dict)
                self.notifier.notify_execution(rec_dict)

        self.cycles_completed += 1
        self.last_cycle_utc = datetime.now(timezone.utc).isoformat()
        return {
            "cycle": self.cycles_completed,
            "timestamp_utc": self.last_cycle_utc,
            "symbols_checked": len(self.latest_snapshots),
            "setups_evaluated": len(actions_taken),
            "exits_triggered": len(exits_triggered),
            "actions": actions_taken,
            "exits": exits_triggered,
        }

    async def _loop(self, fetch_remote: bool = True) -> None:
        logger.info(f"24/7 Live Paper-Trading Runner started (interval={self.poll_interval_sec}s).")
        while self.is_running:
            try:
                await asyncio.to_thread(self.run_cycle, fetch_remote, False)
            except Exception as exc:
                logger.error(f"Live runner cycle error: {exc}")
            await asyncio.sleep(self.poll_interval_sec)

    def start_background(self, fetch_remote: bool = True) -> bool:
        if self.is_running and self._task and not self._task.done():
            return False
        self.is_running = True
        self._task = asyncio.create_task(self._loop(fetch_remote=fetch_remote))
        return True

    async def stop_background(self) -> None:
        self.is_running = False
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None
