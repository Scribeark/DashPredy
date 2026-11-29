import numpy as np
import pandas as pd
import pytest

from src.backtest.engine_comparison_and_realism import (
    RealisticExecutionSimulator,
    deflated_sharpe_ratio,
    probabilistic_sharpe_ratio,
)
from src.backtest.monte_carlo_stress_test import MonteCarloConfig, MonteCarloStressTester
from src.backtest.walk_forward_pipeline import (
    WalkForwardOptimizer,
    calculate_performance_metrics,
)
from src.features.labeling import TripleBarrierEngine
from src.models.drift_detector import MarketDriftDetector


def test_triple_barrier_no_bfill_and_intrabar_hl():
    """
    1. Dynamic volatility must NOT backfill early NaN bars with future volatility.
    2. Intra-bar high/low spikes must trigger SL/TP even when close stays flat.
    """
    idx = pd.date_range("2026-01-01", periods=40, freq="1h", tz="UTC")
    close = pd.Series(np.linspace(100.0, 102.0, 40), index=idx)
    engine = TripleBarrierEngine(pt_factor=1.5, sl_factor=1.0, vertical_barrier_bars=10, vol_span=10, min_vol_periods=5)

    vol = engine.compute_dynamic_volatility(close)
    assert vol.iloc[:4].isna().all(), "Warm-up volatility must remain NaN (no bfill lookahead)!"

    # Construct an intra-bar stop-loss wick on bar 16 while close stays near 100
    flat_close = pd.Series(100.0, index=idx)
    high = pd.Series(100.2, index=idx)
    low = pd.Series(99.8, index=idx)
    low.iloc[16] = 95.0  # Deep intra-bar wick down (-5%)

    fixed_vol = pd.Series(0.02, index=idx)  # SL at 98.0, TP at 103.0 for Long
    signals = pd.Series(0, index=idx)
    signals.iloc[15] = 1

    # Close-only misses the intra-bar stop hunt
    labels_close_only = engine.generate_meta_labels(flat_close, signals, volatility=fixed_vol)
    assert labels_close_only.iloc[0]["barrier_touched"] == "VERTICAL"

    # High/Low detects the intra-bar SL hit on bar 16
    labels_hl = engine.generate_meta_labels(flat_close, signals, volatility=fixed_vol, high=high, low=low)
    assert labels_hl.iloc[0]["barrier_touched"] == "SL"
    assert labels_hl.iloc[0]["meta_label"] == 0
    assert labels_hl.iloc[0]["t_exit"] == idx[16]


def test_same_bar_tp_and_sl_conservative_tiebreak():
    """When a wide bar touches both TP and SL, conservative mode assigns SL."""
    idx = pd.date_range("2026-01-01", periods=20, freq="1h", tz="UTC")
    close = pd.Series(100.0, index=idx)
    high = pd.Series(100.1, index=idx)
    low = pd.Series(99.9, index=idx)
    high.iloc[6] = 105.0
    low.iloc[6] = 95.0

    vol = pd.Series(0.02, index=idx)
    signals = pd.Series(0, index=idx)
    signals.iloc[5] = 1

    engine = TripleBarrierEngine(pt_factor=1.5, sl_factor=1.0, vertical_barrier_bars=10)
    res_cons = engine.generate_meta_labels(close, signals, volatility=vol, high=high, low=low, conservative_same_bar=True)
    res_opt = engine.generate_meta_labels(close, signals, volatility=vol, high=high, low=low, conservative_same_bar=False)

    assert res_cons.iloc[0]["barrier_touched"] == "SL"
    assert res_opt.iloc[0]["barrier_touched"] == "TP"


def test_hourly_crypto_annualization_and_purge_guard():
    """Sharpe scales by sqrt(8760) for hourly crypto vs sqrt(252) for daily equities."""
    rng = np.random.default_rng(0)
    rets = rng.normal(0.0001, 0.005, size=2000)

    m_hourly = calculate_performance_metrics(rets, periods_per_year=8760)
    m_daily = calculate_performance_metrics(rets, periods_per_year=252)

    expected_ratio = np.sqrt(8760.0 / 252.0)
    assert pytest.approx(m_hourly["sharpe"] / m_daily["sharpe"], rel=1e-6) == expected_ratio

    # Default purge_gap is 24 and rejects purge_gap < label_horizon
    wfo_default = WalkForwardOptimizer(train_size=200, test_size=50, step_size=50)
    assert wfo_default.purge_gap == 24

    with pytest.raises(ValueError, match="purge_gap"):
        WalkForwardOptimizer(train_size=200, test_size=50, step_size=50, purge_gap=5, label_horizon=24)


def test_walk_forward_monte_carlo_realism_and_drift():
    """Smoke & integration checks across WFA, Monte Carlo, Execution Sim, DSR, and Drift Detector."""
    rng = np.random.default_rng(99)
    df = pd.DataFrame({"ret": rng.normal(0.0002, 0.004, size=600)})

    wfo = WalkForwardOptimizer(train_size=200, test_size=100, step_size=100, purge_gap=24)
    res = wfo.run_walk_forward(
        df,
        param_grid=[{"mult": 0.5}, {"mult": 1.0}],
        strategy_eval_fn=lambda d, p: d["ret"].to_numpy() * p["mult"],
    )
    assert len(res.windows) >= 2
    assert len(res.stitched_oos_returns) == len(res.windows) * 100

    mc = MonteCarloStressTester(MonteCarloConfig(n_simulations=100, initial_capital=10000.0))
    mc_res = mc.run_simulation(res.stitched_oos_returns.to_numpy())
    assert 0.0 <= mc_res.ruin_probability <= 1.0

    sim = RealisticExecutionSimulator()
    filled, fill_px, cost = sim.simulate_order_execution("BUY", "MARKET", 1.0, 50000.0, 500.0, 0.01)
    assert filled and fill_px > 50000.0 and cost > 0.0

    psr = probabilistic_sharpe_ratio(1.5, benchmark_sr=0.5, n_observations=500)
    dsr = deflated_sharpe_ratio(1.5, np.array([0.2, 0.8, 1.1, 1.5]), n_observations=500)
    assert 0.0 <= dsr <= psr <= 1.0

    detector = MarketDriftDetector()
    ref = pd.DataFrame({"f1": rng.normal(0, 1, 500)})
    prod = pd.DataFrame({"f1": rng.normal(1.5, 1, 500)})
    report = detector.generate_full_report(ref, prod, ["f1"])
    assert report.iloc[0]["PSI Status"] == "SEVERE_DRIFT"
    assert bool(report.iloc[0]["KS Drift"]) is True
