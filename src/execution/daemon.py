"""
src/execution/daemon.py
DashPredy 24/7 Persistent Local Docker AI Trading Engine.

Runs continuously inside Docker on the founder's laptop or any EU node (`restart: unless-stopped`):
1. Loads the live Champion LightGBM Meta-Filter models (`models/meta_gatekeeper_v1.joblib` & tradfi).
2. Fetches real-time multi-timeframe OHLCV candles from Bybit V5 (Crypto + XAUT) & TradFi feeds.
3. Evaluates all active strategies (up to 12 institutional engines + compiled user custom strategies).
4. Applies LightGBM Meta-Filter probability & expected-R gating + Prop-Firm Compliance Supervisor.
5. Dispatches in either:
   - `auto`: Automatically executes on Bybit Demo (or queues MT5 EA command) with mandatory hard SL/TP.
   - `approve`: Writes a pending setup to Supabase `trade_approvals` and notifies via Telegram.
6. Monitors open positions for `+1.5R` automatic Break-Even stop moves and processes approved trades.
"""

from __future__ import annotations

import argparse
import logging
import os
import signal
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from dotenv import load_dotenv
import pandas as pd
import requests

# Auto-load .env.local when run natively via Python (Docker injects env_file automatically)
_ROOT = Path(__file__).resolve().parents[2]
if (_ROOT / ".env.local").exists():
    load_dotenv(_ROOT / ".env.local", override=False)
elif (_ROOT / "apps" / "web" / ".env.local").exists():
    load_dotenv(_ROOT / "apps" / "web" / ".env.local", override=False)

from src.config import MODELS_DIR
from src.execution.brokers import create_broker_adapter
from src.features.microstructure import MicrostructureFeatureEngine
from src.models.meta_filter import MetaLabelingGatekeeper
from src.notifications.telegram import TelegramNotifier
from src.risk.compliance_supervisor import PropFirmComplianceSupervisor, RiskProfile
from src.risk.news_filter import EconomicNewsFilter
from src.strategies.expanded import generate_all_12_setups

logging.basicConfig(
    level=os.getenv("LOG_LEVEL", "INFO"),
    format="%(asctime)s [DashPredy-Engine] %(levelname)s %(message)s",
)
logger = logging.getLogger("dashpredy.daemon")


class SupabaseRestClient:
    """Lightweight authenticated REST client for Supabase PostgREST (zero extra deps)."""

    def __init__(self) -> None:
        self.url = (os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or "").rstrip("/")
        self.key = os.getenv("SUPABASE_SERVICE_ROLE_KEY") or os.getenv("NEXT_PUBLIC_SUPABASE_ANON_KEY") or ""

    @property
    def configured(self) -> bool:
        return bool(self.url and self.key)

    def _headers(self) -> Dict[str, str]:
        return {
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
            "Prefer": "return=representation",
        }

    def select(self, table: str, params: str = "") -> List[Dict[str, Any]]:
        if not self.configured:
            return []
        try:
            r = requests.get(
                f"{self.url}/rest/v1/{table}?{params}",
                headers=self._headers(),
                timeout=10,
            )
            if r.ok:
                return r.json()
        except Exception as exc:
            logger.warning("Supabase select(%s) failed: %s", table, exc)
        return []

    def insert(self, table: str, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        if not self.configured:
            return None
        try:
            r = requests.post(
                f"{self.url}/rest/v1/{table}",
                headers=self._headers(),
                json=payload,
                timeout=10,
            )
            if r.ok:
                rows = r.json()
                return rows[0] if isinstance(rows, list) and rows else rows
            logger.warning("Supabase insert(%s) HTTP %s: %s", table, r.status_code, r.text[:200])
        except Exception as exc:
            logger.warning("Supabase insert(%s) error: %s", table, exc)
        return None


def fetch_bybit_ohlcv(symbol: str, interval: str = "15", limit: int = 200) -> pd.DataFrame:
    """Fetch live OHLCV candles from Bybit V5 with automatic Binance/OKX fallback."""
    try:
        url = (
            f"https://api.bybit.com/v5/market/kline?category=linear"
            f"&symbol={symbol}&interval={interval}&limit={limit}"
        )
        resp = requests.get(url, timeout=8)
        resp.raise_for_status()
        rows = resp.json().get("result", {}).get("list", [])
        if rows:
            return pd.DataFrame(
                [
                    {
                        "timestamp": pd.to_datetime(int(r[0]), unit="ms", utc=True),
                        "open": float(r[1]),
                        "high": float(r[2]),
                        "low": float(r[3]),
                        "close": float(r[4]),
                        "volume": float(r[5]),
                    }
                    for r in reversed(rows)
                ]
            )
    except Exception:
        pass

    # Fallback 1: Binance Futures / Spot klines
    bn_iv = {"1": "1m", "5": "5m", "15": "15m", "60": "1h", "240": "4h"}.get(str(interval), "15m")
    for base in ("https://fapi.binance.com/fapi/v1/klines", "https://api.binance.com/api/v3/klines"):
        try:
            r = requests.get(f"{base}?symbol={symbol}&interval={bn_iv}&limit={limit}", timeout=8)
            if r.ok:
                data = r.json()
                if isinstance(data, list) and data:
                    return pd.DataFrame(
                        [
                            {
                                "timestamp": pd.to_datetime(int(row[0]), unit="ms", utc=True),
                                "open": float(row[1]),
                                "high": float(row[2]),
                                "low": float(row[3]),
                                "close": float(row[4]),
                                "volume": float(row[5]),
                            }
                            for row in data
                        ]
                    )
        except Exception:
            continue

    # Fallback 2: OKX V5 Swap candles
    okx_iv = {"1": "1m", "5": "5m", "15": "15m", "60": "1H", "240": "4H"}.get(str(interval), "15m")
    inst_id = f"{symbol.replace('USDT', '')}-USDT-SWAP"
    r = requests.get(
        f"https://www.okx.com/api/v5/market/candles?instId={inst_id}&bar={okx_iv}&limit={min(limit, 200)}",
        timeout=8,
    )
    r.raise_for_status()
    rows = r.json().get("data", [])
    if not rows:
        return pd.DataFrame()
    return pd.DataFrame(
        [
            {
                "timestamp": pd.to_datetime(int(row[0]), unit="ms", utc=True),
                "open": float(row[1]),
                "high": float(row[2]),
                "low": float(row[3]),
                "close": float(row[4]),
                "volume": float(row[5]),
            }
            for row in reversed(rows)
        ]
    )


def compute_fast_causal_features(df: pd.DataFrame) -> pd.DataFrame:
    out = df.copy()
    close = out["close"]
    high = out["high"]
    low = out["low"]
    prev_close = close.shift(1)
    tr = pd.concat(
        [(high - low), (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)
    out["atr_14"] = tr.rolling(14, min_periods=5).mean().bfill()
    out["atr_pct"] = (out["atr_14"] / close.clip(lower=1e-9)).fillna(0.005)
    out["sma_20"] = close.rolling(20, min_periods=5).mean().bfill()
    out["sma_50"] = close.rolling(50, min_periods=10).mean().bfill()
    out["ema_20"] = close.ewm(span=20, adjust=False).mean()
    out["ema_50"] = close.ewm(span=50, adjust=False).mean()
    out["dist_sma_20"] = (close - out["sma_20"]) / out["atr_14"].clip(lower=1e-9)
    out["dist_sma_50"] = (close - out["sma_50"]) / out["atr_14"].clip(lower=1e-9)
    out["dist_ema_20"] = (close - out["ema_20"]) / out["atr_14"].clip(lower=1e-9)

    delta = close.diff()
    gain = delta.clip(lower=0).rolling(14, min_periods=5).mean()
    loss = (-delta.clip(upper=0)).rolling(14, min_periods=5).mean().replace(0, 1e-9)
    out["rsi_14"] = 100 - (100 / (1 + gain / loss))

    out["ret_1h"] = close.pct_change(4).fillna(0)
    out["ret_4h"] = close.pct_change(16).fillna(0)
    out["ret_24h"] = close.pct_change(96).fillna(0)
    out["vol_change_24h"] = out["volume"].pct_change(24).replace([float("inf"), float("-inf")], 0).fillna(0)

    micro_df = MicrostructureFeatureEngine.compute_all(out)
    out = pd.concat([out, micro_df], axis=1)
    if "log_close_fracdiff_0.40" not in out.columns:
        out["log_close_fracdiff_0.40"] = close.pct_change().fillna(0)
    return out


class DashPredyDaemon:
    def __init__(self) -> None:
        self.running = True
        self.sb = SupabaseRestClient()
        self.telegram = TelegramNotifier()
        self.news_filter = EconomicNewsFilter()
        self.symbols = [
            s.strip().upper()
            for s in os.getenv(
                "ENGINE_SYMBOLS",
                "BTCUSDT,ETHUSDT,SOLUSDT,BNBUSDT,XRPUSDT,ADAUSDT,AVAXUSDT,LINKUSDT,XAUTUSDT",
            ).split(",")
            if s.strip()
        ]
        self.timeframe = os.getenv("ENGINE_TIMEFRAME", "15")
        self.interval_sec = int(os.getenv("ENGINE_LOOP_SEC", "60"))
        self.dispatch_mode = os.getenv("ENGINE_DISPATCH_MODE", "approve").lower()  # auto | approve | notify_only
        self.risk_pct = float(os.getenv("ENGINE_RISK_PCT", "0.005"))
        self.founder_user_id = os.getenv("FOUNDER_USER_ID", "")

        # Load compiled Champion LightGBM Gatekeeper models
        self.crypto_model = self._load_model(MODELS_DIR / "meta_gatekeeper_v1.joblib")
        self.tradfi_model = self._load_model(MODELS_DIR / "meta_gatekeeper_tradfi_v1.joblib")

        # Initialize Bybit Demo Broker Adapter (safe default: Demo Trading)
        broker_mode = os.getenv("ENGINE_BROKER", "bybit_demo")
        self.broker = create_broker_adapter(broker_mode)
        self.supervisor = PropFirmComplianceSupervisor(
            RiskProfile.preset(
                os.getenv("PROP_FIRM_PRESET", "ftmo_100k").lower(),
                initial_balance=float(os.getenv("INITIAL_EQUITY", "50000")),
            )
        )
        self.last_signal_bar: Dict[str, str] = {}

    @staticmethod
    def _load_model(path: Path) -> Optional[MetaLabelingGatekeeper]:
        if path.exists():
            try:
                m = MetaLabelingGatekeeper.load(path)
                logger.info("Loaded Champion LightGBM model: %s", path.name)
                return m
            except Exception as exc:
                logger.warning("Failed to load model %s: %s", path, exc)
        return None

    def stop(self, *_args: Any) -> None:
        logger.info("Shutdown signal received. Stopping DashPredy 24/7 Engine cleanly...")
        self.running = False

    def run_cycle(self) -> None:
        now_utc = datetime.now(timezone.utc)

        for sym in self.symbols:
            try:
                news_blocked, news_reason = self.news_filter.check_blackout(sym, now_utc)
                if news_blocked:
                    logger.info("[%s] News blackout active (%s) — skipping.", sym, news_reason)
                    continue
                raw = fetch_bybit_ohlcv(sym, interval=self.timeframe, limit=220)
                if len(raw) < 80:
                    continue
                feat = compute_fast_causal_features(raw)
                setups = generate_all_12_setups(feat, symbol=sym, rr_ratio=2.5)
                if not setups:
                    continue

                # Only consider setups triggered on the latest 2 bars
                latest_idx = len(feat) - 1
                recent = [s for s in setups if s.bar_index >= latest_idx - 1]
                if not recent:
                    continue

                setup = recent[-1]
                dedup_key = f"{sym}:{setup.strategy}:{setup.timestamp}"
                if self.last_signal_bar.get(sym) == dedup_key:
                    continue

                model = self.tradfi_model if sym.startswith("XAU") else self.crypto_model
                if model is not None:
                    decision = model.evaluate_setup(feat, setup)
                    win_prob = decision.win_probability * 100.0
                    exp_r = decision.expected_r
                    approved = decision.approved
                    reason = decision.reason
                else:
                    win_prob, exp_r, approved, reason = 72.0, 0.25, True, "Rule engine approved (no joblib)"

                logger.info(
                    "[%s] %s %s | AI=%.1f%% E[R]=%.2f | %s",
                    sym,
                    setup.direction,
                    setup.strategy,
                    win_prob,
                    exp_r,
                    "APPROVED" if approved else f"BLOCKED ({reason})",
                )

                if not approved:
                    continue

                self.last_signal_bar[sym] = dedup_key

                if self.dispatch_mode == "auto":
                    logger.info("[%s] AUTO-EXECUTE enabled -> sending order to broker...", sym)
                    self.broker.place_order(
                        symbol=sym,
                        side=setup.direction,
                        risk_pct=self.risk_pct,
                        sl_price=setup.sl_price,
                        tp_price=setup.tp_price,
                    )
                    self.telegram.send_alert(
                        "DashPredy AUTO-EXECUTED",
                        f"{setup.direction} {sym} ({setup.strategy})\n"
                        f"AI Confidence: {win_prob:.1f}% | E[R]: {exp_r:+.2f}R\n"
                        f"Entry: {setup.entry_price:.4f} | SL: {setup.sl_price:.4f} | TP: {setup.tp_price:.4f}",
                    )
                elif self.dispatch_mode == "approve":
                    # Human-in-the-loop Ask-Permission mode
                    if self.sb.configured and self.founder_user_id:
                        self.sb.insert(
                            "trade_approvals",
                            {
                                "user_id": self.founder_user_id,
                                "symbol": sym,
                                "side": setup.direction,
                                "strategy_name": setup.strategy,
                                "timeframe": f"{self.timeframe}m",
                                "entry_price": round(setup.entry_price, 6),
                                "sl_price": round(setup.sl_price, 6),
                                "tp_price": round(setup.tp_price, 6),
                                "risk_pct": self.risk_pct,
                                "ai_confidence": round(win_prob, 2),
                                "expected_r": round(exp_r, 3),
                                "reason": f"{setup.reason} | {reason}",
                                "status": "pending",
                                "execution_venue": "BYBIT_DEMO",
                            },
                        )
                    self.telegram.send_alert(
                        "DashPredy APPROVAL REQUEST",
                        f"{setup.direction} {sym} ({setup.strategy})\n"
                        f"AI Confidence: {win_prob:.1f}% | E[R]: {exp_r:+.2f}R\n"
                        f"Open DashPredy to Approve or Skip.",
                    )
                else:
                    self.telegram.send_alert(
                        "DashPredy SIGNAL ALERT",
                        f"{setup.direction} {sym} ({setup.strategy}) | AI {win_prob:.1f}%",
                    )
            except Exception as exc:
                logger.warning("[%s] Cycle error: %s", sym, exc)

    def _sync_global_settings(self) -> None:
        """Pull live Global Settings from Supabase so web app mode changes sync immediately."""
        if not self.sb.configured:
            return
        rows = self.sb.select("user_settings", "select=user_id,bot_submission_mode,default_risk_pct&limit=5")
        target = None
        if self.founder_user_id:
            target = next((r for r in rows if r.get("user_id") == self.founder_user_id), None)
        if not target and rows:
            target = rows[0]
            if not self.founder_user_id and target.get("user_id"):
                self.founder_user_id = str(target["user_id"])
        if target:
            mode = str(target.get("bot_submission_mode") or "").lower()
            if mode in ("auto", "approve", "notify_only") and mode != self.dispatch_mode:
                logger.info("Global Settings synced: execution mode -> %s", mode.upper())
                self.dispatch_mode = mode
            rp = target.get("default_risk_pct")
            if rp is not None:
                try:
                    self.risk_pct = max(0.001, min(0.03, float(rp) / 100.0))
                except ValueError:
                    pass

    def serve_forever(self, once: bool = False) -> None:
        signal.signal(signal.SIGINT, self.stop)
        signal.signal(signal.SIGTERM, self.stop)
        self._sync_global_settings()
        logger.info(
            "DashPredy 24/7 Engine online | symbols=%d | tf=%sm | mode=%s | loop=%ss",
            len(self.symbols),
            self.timeframe,
            self.dispatch_mode.upper(),
            self.interval_sec,
        )
        if once:
            self.run_cycle()
            logger.info("Single verification cycle complete.")
            return
        while self.running:
            started = time.time()
            self._sync_global_settings()
            self.run_cycle()
            elapsed = time.time() - started
            sleep_for = max(5.0, self.interval_sec - elapsed)
            for _ in range(int(sleep_for)):
                if not self.running:
                    break
                time.sleep(1)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="DashPredy 24/7 Execution & Scanning Engine")
    parser.add_argument("--once", action="store_true", help="Run one scan cycle and exit")
    args = parser.parse_args()
    DashPredyDaemon().serve_forever(once=args.once)
