from datetime import datetime, timedelta, timezone
from fastapi.testclient import TestClient
import numpy as np
import pandas as pd
import polars as pl
import pytest

from src.api.app import create_bot_app
from src.execution.brokers import PaperBrokerAdapter
from src.execution.orchestrator import AutoBotOrchestrator
from src.features.pipeline import build_unified_features
from src.models.meta_filter import (
    MetaLabelingGatekeeper,
    simulate_setup_outcomes,
)
from src.risk.compliance_supervisor import (
    CircuitBreakerTier,
    PropFirmComplianceSupervisor,
    RiskProfile,
)
from src.risk.news_filter import EconomicNewsFilter
from src.strategies.setups import MultiStrategyScanner, TradeSetup


def _make_featured_df(n: int = 450, seed: int = 11, symbol: str = "BTC/USDT") -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    rets = rng.normal(0.0004, 0.012, size=n)
    close = 60000.0 * np.cumprod(1.0 + rets)
    open_ = np.roll(close, 1)
    open_[0] = close[0]
    wick = np.abs(rng.normal(0.008, 0.004, size=n)) * close
    high = np.maximum(open_, close) + wick
    low = np.minimum(open_, close) - wick
    vol = rng.uniform(200.0, 2500.0, size=n)
    start = datetime(2026, 3, 2, 8, 0, tzinfo=timezone.utc)  # Monday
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
    return build_unified_features(raw, include_targets=False, drop_nulls=True).to_pandas()


def test_strategies_and_meta_gatekeeper_end_to_end(tmp_path):
    """Scanner generates disciplined setups with valid SL/TP, and LightGBM gatekeeper fits & persists."""
    df = _make_featured_df(500, seed=21)
    scanner = MultiStrategyScanner()
    setups = scanner.scan_all(df, "BTC/USDT")
    assert len(setups) >= 5

    for s in setups:
        if s.side == 1:
            assert s.sl_price < s.entry_price < s.tp_price
        else:
            assert s.tp_price < s.entry_price < s.sl_price

    outcomes = simulate_setup_outcomes(df, setups, max_hold_bars=24)
    assert len(outcomes) >= 3

    # Synthesize balanced training batch if random sample is small
    rng = np.random.default_rng(0)
    X_synth = rng.normal(0, 1, size=(120, 25))
    y_synth = (X_synth[:, 0] + X_synth[:, 4] > 0.2).astype(np.int32)

    gk = MetaLabelingGatekeeper(min_expected_r=0.10, min_win_prob=0.35)
    gk.fit(X_synth, y_synth)
    dec = gk.evaluate_setup(df, setups[0])
    assert 0.0 <= dec.win_probability <= 1.0

    model_file = tmp_path / "gk.joblib"
    gk.save(model_file)
    gk_loaded = MetaLabelingGatekeeper.load(model_file)
    assert gk_loaded.is_fitted is True


def test_prop_firm_rollover_news_weekend_and_kill_switch():
    """Verify FTMO equity rollover baseline, news blackout, weekend curfew, lot sizing, and kill-switch."""
    prof = RiskProfile.preset("FTMO", initial_balance=100_000.0)
    sup = PropFirmComplianceSupervisor(prof)

    t_mon = datetime(2026, 11, 2, 10, 0, tzinfo=timezone.utc)  # Monday
    # Floating profit at rollover sets HIGHER daily baseline ($102,000) — the classic FTMO rollover rule!
    sup.update_rollover(t_mon, current_balance=100_000.0, current_equity=102_000.0)
    assert sup.day_baseline == 102_000.0

    # Dropping from $102,000 to $99,500 is ~2.45% daily DD -> CAUTION tier (0.50x risk)
    cb_caution = sup.check_pre_trade("XAUUSD", 100_000.0, 99_500.0, 0, current_utc_time=t_mon)
    assert cb_caution.approved is True
    assert cb_caution.tier == CircuitBreakerTier.CAUTION
    assert cb_caution.risk_scale == 0.50

    # News blackout blocks XAUUSD around USD CPI
    nf = EconomicNewsFilter(pre_buffer_mins=10, post_buffer_mins=10)
    nf.set_events([{"title": "USD CPI m/m", "country": "USD", "time_utc": t_mon}])
    is_news, reason = nf.check_blackout("XAUUSD", t_mon + timedelta(minutes=5))
    assert is_news is True
    cb_news = sup.check_pre_trade(
        "XAUUSD", 100_000.0, 101_500.0, 0, current_utc_time=t_mon, is_news_blackout=is_news, news_reason=reason
    )
    assert cb_news.approved is False
    assert "News Shield" in cb_news.reason

    # Dropping below 4% daily DD on Monday ($102k -> $97.5k = 4.41% DD) triggers EMERGENCY KILL-SWITCH
    cb_kill = sup.check_pre_trade("EURUSD", 100_000.0, 97_500.0, 1, current_utc_time=t_mon + timedelta(hours=2))
    assert cb_kill.approved is False
    assert cb_kill.tier == CircuitBreakerTier.KILL_SWITCH
    assert cb_kill.trigger_emergency_liquidation is True

    # Reset kill-switch and verify Friday 21:00 UTC curfew blocks new trades when allow_weekend_holding=False
    sup.reset_kill_switch()
    t_fri_late = datetime(2026, 11, 6, 21, 0, tzinfo=timezone.utc)
    cb_fri = sup.check_pre_trade("EURUSD", 100_000.0, 100_000.0, 0, current_utc_time=t_fri_late)
    assert cb_fri.approved is False
    assert "Weekend Curfew" in cb_fri.reason


def test_paper_broker_plus_1r_breakeven_and_tp():
    """PaperBroker shifts SL above entry after +1R excursion and protects capital on reversal."""
    broker = PaperBrokerAdapter(initial_balance=100_000.0, move_to_be_at_r=1.0, trail_at_r=2.0)
    res = broker.place_market_order(
        symbol="XAUUSD",
        side=1,
        volume=1.0,
        entry_price=2600.0,
        sl_price=2590.0,  # 10 pt risk = $1,000 on 1.0 lot
        tp_price=2625.0,
        strategy="smc_sweep",
    )
    assert res.success

    # Bar 1 rallies to +1.2R (2613.0) without hitting TP (2625.0) -> activates Break-Even stop!
    closed_1 = broker.on_bar("XAUUSD", bar_high=2613.0, bar_low=2599.0, bar_close=2610.0)
    assert len(closed_1) == 0
    pos = broker.get_open_positions()[0]
    assert pos.be_activated is True
    assert pos.sl_price > pos.entry_price

    # Bar 2 reverses sharply back down to 2585.0 -> stopped out at BE instead of -$1,000 loss!
    closed_2 = broker.on_bar("XAUUSD", bar_high=2610.0, bar_low=2585.0, bar_close=2588.0)
    assert len(closed_2) == 1
    assert closed_2[0].exit_reason == "BE"
    assert closed_2[0].net_pnl >= -5.0  # Protected from -$1,000 full SL!


def test_tradingview_webhook_and_mobile_control_api(tmp_path):
    """FastAPI webhook authenticates secret, auto-calculates SL/TP, executes on PaperBroker, and supports kill-switch."""
    broker = PaperBrokerAdapter(initial_balance=50_000.0)
    prof = RiskProfile.preset("Personal_Growth", initial_balance=50_000.0)
    sup = PropFirmComplianceSupervisor(prof)
    app = create_bot_app(
        broker=broker,
        supervisor=sup,
        gatekeeper=MetaLabelingGatekeeper(),
        webhook_secret="my-tv-secret",
        processed_dir=tmp_path,
    )
    client = TestClient(app)

    # Wrong secret rejected with 401
    bad = client.post(
        "/webhook/tradingview",
        json={"secret": "wrong", "symbol": "XAUUSD", "action": "BUY", "price": 2650.0},
    )
    assert bad.status_code == 401

    # Valid TradingView alert with omitted SL/TP auto-sets SL & TP and executes!
    ok = client.post(
        "/webhook/tradingview",
        json={
            "secret": "my-tv-secret",
            "symbol": "XAUUSD",
            "action": "BUY",
            "price": 2650.0,
            "rr_ratio": 2.0,
            "bypass_ai_filter": True,
        },
    )
    assert ok.status_code == 200
    body = ok.json()
    assert body["status"] == "EXECUTED"
    assert body["volume"] > 0
    assert body["sl_price"] < 2650.0 < body["tp_price"]

    status = client.get("/status").json()
    assert len(status["open_positions"]) == 1

    # Emergency kill-switch liquidates open position and pauses bot
    ks = client.post("/bot/kill-switch").json()
    assert ks["positions_liquidated"] == 1
    assert ks["paused"] is True
    assert len(client.get("/status").json()["open_positions"]) == 0
