"""Unit tests for the expanded 12-strategy library, custom rule evaluator, and ML promotion gate."""

import numpy as np
import pandas as pd

from src.models.retrain_pipeline import evaluate_promotion_gate
from src.strategies.expanded import (
    EXPANDED_STRATEGY_IDS,
    evaluate_custom_rule_spec,
    generate_all_12_setups,
)


def _synthetic_ohlcv(n: int = 240) -> pd.DataFrame:
    rng = np.random.default_rng(42)
    ts = pd.date_range("2026-01-01", periods=n, freq="15min", tz="UTC")
    steps = rng.normal(0.0002, 0.006, size=n)
    close = 60000.0 * np.exp(np.cumsum(steps))
    high = close * (1 + np.abs(rng.normal(0.002, 0.002, size=n)))
    low = close * (1 - np.abs(rng.normal(0.002, 0.002, size=n)))
    open_ = np.roll(close, 1)
    open_[0] = close[0]
    vol = rng.uniform(50, 500, size=n)
    vol[120] = 3500.0  # force momentum ignition spike

    df = pd.DataFrame(
        {
            "timestamp": ts,
            "open": open_,
            "high": np.maximum.reduce([open_, close, high]),
            "low": np.minimum.reduce([open_, close, low]),
            "close": close,
            "volume": vol,
        }
    )
    df["atr_14"] = (df["high"] - df["low"]).rolling(14, min_periods=1).mean()
    df["ema_20"] = df["close"].ewm(span=20, adjust=False).mean()
    df["ema_50"] = df["close"].ewm(span=50, adjust=False).mean()
    df["sma_20"] = df["close"].rolling(20, min_periods=1).mean()
    df["sma_50"] = df["close"].rolling(50, min_periods=1).mean()
    df["rsi_14"] = 50.0 + np.sin(np.linspace(0, 12, n)) * 30.0
    df["market_regime"] = "TRENDING_UP"
    df["vol_compression_14_100"] = 0.85
    df["fvg_bullish"] = 0.0
    df["fvg_bearish"] = 0.0
    df["sweep_bullish"] = 0.0
    df["sweep_bearish"] = 0.0
    df.loc[80, "fvg_bullish"] = 1.0
    return df


def test_expanded_strategy_registry_has_12_plus_entries():
    assert len(EXPANDED_STRATEGY_IDS) >= 12


def test_generate_all_12_setups_emits_valid_hard_stops():
    df = _synthetic_ohlcv()
    setups = generate_all_12_setups(df, symbol="BTCUSDT", rr_ratio=2.5)
    assert len(setups) > 0
    for s in setups:
        assert s.sl_price > 0 and s.tp_price > 0
        if s.side == 1:
            assert s.sl_price < s.entry_price < s.tp_price
        else:
            assert s.tp_price < s.entry_price < s.sl_price


def test_custom_rule_spec_deterministic_compilation():
    df = _synthetic_ohlcv()
    setups = evaluate_custom_rule_spec(
        df,
        symbol="BTCUSDT",
        rule_spec={"baseEngine": "donchian_turtle_breakout", "rrRatio": 3.0},
    )
    assert all(s.strategy == "custom_user_rule" for s in setups)


def test_champion_challenger_promotion_gate():
    ok, _ = evaluate_promotion_gate(oos_net_r=14.2, oos_trades=110, oos_max_dd_pct=7.4)
    assert ok is True

    bad_dd, _ = evaluate_promotion_gate(oos_net_r=14.2, oos_trades=110, oos_max_dd_pct=15.5)
    assert bad_dd is False

    bad_n, _ = evaluate_promotion_gate(oos_net_r=5.0, oos_trades=25, oos_max_dd_pct=4.0)
    assert bad_n is False
