from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient
import numpy as np
import polars as pl

from src.api.app import create_bot_app
from src.config import is_tradfi_symbol
from src.data.forex_collector import ForexDataCollector
from src.features.pipeline import build_unified_features
from src.models.meta_filter import MetaLabelingGatekeeper, MultiAssetGatekeeperRouter


def _write_synthetic_processed(tmp_path, symbol: str, base_price: float = 2650.0, n: int = 380):
    rng = np.random.default_rng(42 if "XAU" in symbol else 7)
    rets = rng.normal(0.0002, 0.004 if is_tradfi_symbol(symbol) else 0.012, size=n)
    close = base_price * np.cumprod(1.0 + rets)
    open_ = np.roll(close, 1)
    open_[0] = close[0]
    wick = np.abs(rng.normal(0.002, 0.001, size=n)) * close
    high = np.maximum(open_, close) + wick
    low = np.minimum(open_, close) - wick
    vol = rng.uniform(500.0, 5000.0, size=n)
    start = datetime(2026, 5, 1, tzinfo=timezone.utc)
    raw = pl.DataFrame(
        {
            "symbol": [symbol] * n,
            "timestamp": [start + timedelta(hours=i) for i in range(n)],
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": vol,
        }
    )
    feat = build_unified_features(raw, include_targets=True, drop_nulls=True)
    feat.write_parquet(tmp_path / f"{symbol.replace('/', '_')}_features.parquet")


def test_pwa_shell_markets_backtester_runner_and_telegram(tmp_path):
    """End-to-end check of Mobile PWA, Multi-Asset Backtester, Live Runner cycle, and Telegram stream."""
    _write_synthetic_processed(tmp_path, "XAUUSD", base_price=2650.0)
    _write_synthetic_processed(tmp_path, "BTC/USDT", base_price=85000.0)

    # Fit tiny synthetic crypto + tradfi gatekeepers
    rng = np.random.default_rng(10)
    X = rng.normal(0, 1, size=(120, 25))
    r_vals = 0.3 * X[:, 0] + rng.normal(0, 0.5, size=120)
    y = (r_vals > 0).astype(np.int32)

    gk_crypto = MetaLabelingGatekeeper(selectivity_quantile=0.80).fit(X, y, net_r_values=r_vals)
    gk_tradfi = MetaLabelingGatekeeper(selectivity_quantile=0.80, round_trip_cost_pct=0.0002).fit(
        X, y, net_r_values=r_vals
    )
    router = MultiAssetGatekeeperRouter(crypto_gatekeeper=gk_crypto, tradfi_gatekeeper=gk_tradfi)

    app = create_bot_app(
        gatekeeper=router,
        webhook_secret="pwa-secret",
        processed_dir=tmp_path,
        raw_dir=tmp_path,
    )
    client = TestClient(app)

    # 1. PWA assets load cleanly
    assert client.get("/").status_code == 200
    assert "DashPredy AI" in client.get("/").text
    assert client.get("/manifest.webmanifest").status_code == 200
    assert client.get("/sw.js").status_code == 200
    assert client.get("/icon.svg").status_code == 200
    assert client.get("/static/app.js").status_code == 200

    # 2. Markets snapshot lists both TradFi (XAUUSD) and Crypto (BTC/USDT)
    mkts = client.get("/api/markets").json()
    syms = {m["symbol"] for m in mkts["markets"]}
    assert {"XAUUSD", "BTC/USDT"}.issubset(syms)

    # 3. Interactive backtest works for Gold (XAUUSD) with AI A+ filter
    bt = client.post(
        "/api/backtest",
        json={
            "symbol": "XAUUSD",
            "strategy": "all",
            "ai_mode": "a_plus",
            "rr_ratio": 2.5,
            "risk_per_trade_pct": 0.005,
            "initial_balance": 100000.0,
            "lookback_days": 90,
        },
    )
    assert bt.status_code == 200
    bt_body = bt.json()
    assert bt_body["symbol"] == "XAUUSD"
    assert len(bt_body["equity_curve"]) >= 1

    # 4. Live runner on-demand cycle & background start/stop
    cyc = client.post("/api/runner/cycle", json={"fetch_remote": False, "force_rescan_latest": True})
    assert cyc.status_code == 200
    assert cyc.json()["symbols_checked"] >= 2

    st_start = client.post("/api/runner/start?fetch_remote=false").json()
    assert st_start["live_runner_active"] is True
    st_stop = client.post("/api/runner/stop").json()
    assert st_stop["live_runner_active"] is False

    # 5. Telegram alert configuration & test event logging
    tg_test = client.post("/api/telegram/test").json()
    assert tg_test["category"] == "TEST"
    alerts = client.get("/api/alerts").json()
    assert alerts["count"] >= 1


def test_forex_collector_parses_yahoo_chart_payload(tmp_path, monkeypatch):
    """ForexDataCollector parses Yahoo chart JSON, filters nulls, and writes deduplicated Parquet."""
    collector = ForexDataCollector(raw_dir=tmp_path, enable_db=False)

    mock_json = {
        "chart": {
            "result": [
                {
                    "timestamp": [1760000400, 1760004000, 1760007600],
                    "indicators": {
                        "quote": [
                            {
                                "open": [2650.0, None, 2655.0],
                                "high": [2658.0, None, 2662.0],
                                "low": [2648.0, None, 2652.0],
                                "close": [2654.0, None, 2660.0],
                                "volume": [1200, None, 0],
                            }
                        ]
                    },
                }
            ]
        }
    }

    class DummyResp:
        status_code = 200

        def raise_for_status(self):
            return None

        def json(self):
            return mock_json

    monkeypatch.setattr(collector.session, "get", lambda *a, **kw: DummyResp())
    df = collector.fetch_symbol_ohlcv("XAUUSD", range_str="5d", interval="1h")
    assert len(df) == 2
    assert (tmp_path / "XAUUSD_1h.parquet").exists()
