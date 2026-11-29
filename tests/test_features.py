from datetime import datetime, timedelta, timezone
import numpy as np
import pandas as pd
import polars as pl
import pytest

from src.features.builder import build_training_dataset, chronological_train_test_split
from src.features.fracdiff import FractionalDifferentiator
from src.features.microstructure import MicrostructureFeatureEngine
from src.features.pipeline import (
    build_unified_features,
    calculate_big_move_target,
    calculate_target,
    calculate_technical_features,
)


def _synthetic_ohlcv(n: int = 300, seed: int = 42, symbol: str = "BTC/USDT") -> pl.DataFrame:
    rng = np.random.default_rng(seed)
    rets = rng.normal(0.0002, 0.01, size=n)
    close = 50000.0 * np.cumprod(1.0 + rets)
    open_ = np.roll(close, 1)
    open_[0] = close[0] * 0.999
    spread = np.abs(rng.normal(0.006, 0.002, size=n)) * close
    high = np.maximum(open_, close) + spread
    low = np.minimum(open_, close) - spread
    volume = rng.uniform(100.0, 2000.0, size=n)
    start = datetime(2026, 1, 1, tzinfo=timezone.utc)
    ts = [start + timedelta(hours=i) for i in range(n)]
    return pl.DataFrame(
        {
            "symbol": [symbol] * n,
            "timestamp": ts,
            "open": open_,
            "high": high,
            "low": low,
            "close": close,
            "volume": volume,
        }
    )


def test_no_lookahead_bias_in_features():
    """Ensure technical features don't use future data."""
    data = {
        "timestamp": [
            "2026-01-01 00:00",
            "2026-01-01 01:00",
            "2026-01-01 02:00",
            "2026-01-01 03:00",
            "2026-01-01 04:00",
        ],
        "open": [100.0, 101.0, 102.0, 103.0, 104.0],
        "high": [105.0, 106.0, 107.0, 108.0, 109.0],
        "low": [95.0, 96.0, 97.0, 98.0, 99.0],
        "close": [102.0, 104.0, 101.0, 105.0, 108.0],
        "volume": [1000.0, 1100.0, 1200.0, 1300.0, 1400.0],
    }
    df = pl.DataFrame(data)

    df_subset = calculate_technical_features(df.head(3))
    df_full = calculate_technical_features(df)
    assert df_subset.row(2) == df_full.head(3).row(2), "Lookahead bias detected in feature engineering!"


def test_target_calculation():
    """Ensure directional target variable correctly looks ahead."""
    data = {
        "timestamp": [
            "2026-01-01 00:00",
            "2026-01-01 01:00",
            "2026-01-01 02:00",
            "2026-01-01 03:00",
            "2026-01-01 04:00",
        ],
        "close": [100.0, 100.0, 100.0, 100.0, 105.0],
    }
    df = pl.DataFrame(data)
    df_target = calculate_target(df, forward_periods=4, threshold=0.01)

    assert df_target["target"][0] == 1
    assert df_target["future_close_4h"][1] is None
    assert df_target["target"][1] is None


def test_big_move_target():
    """Ensure 24h big-move target detects forward high/low excursion accurately."""
    n = 30
    close = [100.0] * n
    high = [100.5] * n
    low = [99.5] * n
    high[10] = 104.0  # +4% spike inside horizon from bar 0, outside horizon from bar 10
    df = pl.DataFrame(
        {
            "timestamp": [datetime(2026, 1, 1, tzinfo=timezone.utc) + timedelta(hours=i) for i in range(n)],
            "close": close,
            "high": high,
            "low": low,
        }
    )
    out = calculate_big_move_target(df, horizon_bars=24, move_threshold=0.03)
    assert out["big_move_24h"][0] == 1
    assert pytest.approx(out["future_max_excursion_24h"][0], rel=1e-6) == 0.04
    assert out["big_move_24h"][-1] is None


def test_unified_features_strictly_causal():
    """Changing future candles must NEVER alter past feature values in unified pipeline."""
    df_base = _synthetic_ohlcv(n=260, seed=7)
    df_shocked = df_base.clone()
    # Massively shock ONLY the final 30 candles
    shocked_close = df_shocked["close"].to_numpy().copy()
    shocked_high = df_shocked["high"].to_numpy().copy()
    shocked_close[-30:] *= 3.5
    shocked_high[-30:] = shocked_close[-30:] * 1.05
    df_shocked = df_shocked.with_columns(
        [
            pl.Series("close", shocked_close),
            pl.Series("high", shocked_high),
        ]
    )

    f_base = build_unified_features(df_base.head(230), include_targets=False, drop_nulls=True)
    f_shock = build_unified_features(df_shocked, include_targets=False, drop_nulls=True).head(len(f_base))

    assert f_base.columns == f_shock.columns
    for col in f_base.columns:
        if col in ("symbol", "timestamp", "market_regime"):
            assert f_base[col].to_list() == f_shock[col].to_list(), f"Mismatch in {col}"
        else:
            np.testing.assert_allclose(
                f_base[col].to_numpy(),
                f_shock[col].to_numpy(),
                rtol=1e-10,
                atol=1e-10,
                err_msg=f"Future leakage detected in {col}",
            )


def test_fracdiff_stationarity_and_adf():
    """ADF test distinguishes non-stationary random walk from stationary series."""
    rng = np.random.default_rng(123)
    rw = pd.Series(np.cumsum(rng.normal(0, 1, 600)) + 100.0, name="price")
    wn = pd.Series(rng.normal(0, 1, 600), name="noise")

    ffd = FractionalDifferentiator(threshold=1e-3)
    assert ffd._fast_adf_pvalue(rw.to_numpy()) > 0.10
    assert ffd._fast_adf_pvalue(wn.to_numpy()) < 0.05

    best_d, table = ffd.find_optimal_d(rw, d_range=np.linspace(0.0, 1.0, 11))
    assert 0.1 <= best_d <= 1.0
    assert not table.empty


def test_multi_asset_builder_and_purge_split(tmp_path):
    """Ensure multi-asset dataset encodes symbols, sorts chronologically, and honours purge gap."""
    df_btc = build_unified_features(_synthetic_ohlcv(350, seed=1, symbol="BTC/USDT"))
    df_eth = build_unified_features(_synthetic_ohlcv(350, seed=2, symbol="ETH/USDT"))

    df_btc.write_parquet(tmp_path / "BTC_USDT_features.parquet")
    df_eth.write_parquet(tmp_path / "ETH_USDT_features.parquet")

    out_path = tmp_path / "training.parquet"
    combined = build_training_dataset(input_dir=tmp_path, output_file=out_path)

    assert "symbol_id" in combined.columns
    assert "sym_BTC_USDT" in combined.columns
    assert "sym_ETH_USDT" in combined.columns
    assert combined["timestamp"].is_sorted()

    train_df, test_df = chronological_train_test_split(combined, train_ratio=0.75, purge_hours=24)
    gap = test_df["timestamp"].min() - train_df["timestamp"].max()
    assert gap > timedelta(hours=24)
    assert set(train_df["symbol"].unique().to_list()) == {"BTC/USDT", "ETH/USDT"}
