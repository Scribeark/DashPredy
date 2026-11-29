"""
src/backtest/bot_walk_forward_eval.py
Fast Vectorized Out-of-Sample Walk-Forward Evaluation of the 3-Layer Automated Bot:
  Layer 1: Multi-Strategy Setup Scanner (Vol Squeeze Breakout, Trend Pullback, SMC Sweep)
  Layer 2: Dual LightGBM AI Meta-Labeling Gatekeeper (Top 10% A+ Prop Selectivity)
  Layer 3: Realistic Intra-Bar Execution (SL, TP, +1.5R Break-Even, 8 bps round-trip fees/spread)

Compares Unfiltered Rule Setups vs AI A+ Filtered Setups across 9 chronological OOS folds
and saves the production gatekeeper artifact to `models/meta_gatekeeper_v1.joblib`.
"""

from pathlib import Path
from typing import Dict, List
import numpy as np
import pandas as pd
import polars as pl

from src.config import DATA_PROCESSED_DIR, PROJECT_ROOT
from src.models.meta_filter import (
    MetaLabelingGatekeeper,
    SimulatedTradeOutcome,
    extract_setup_features_batch,
    simulate_setup_outcomes,
)
from src.strategies.setups import (
    MultiStrategyScanner,
    SmcSweepReversalStrategy,
    TrendPullbackStrategy,
    VolatilitySqueezeBreakoutStrategy,
)


def _summarize_r_series(name: str, r_vals: np.ndarray, base_risk_pct: float = 0.005) -> Dict:
    if len(r_vals) == 0:
        return {
            "mode": name,
            "trades": 0,
            "win_rate_pct": 0.0,
            "avg_r": 0.0,
            "total_r": 0.0,
            "profit_factor": 0.0,
            "final_equity_100k": 100_000.0,
            "max_dd_pct": 0.0,
        }

    wins = r_vals[r_vals > 0]
    losses = r_vals[r_vals < 0]
    pf = float(wins.sum() / abs(losses.sum())) if len(losses) > 0 and abs(losses.sum()) > 0 else np.inf

    equity = 100_000.0 * np.cumprod(1.0 + r_vals * base_risk_pct)
    eq_full = np.insert(equity, 0, 100_000.0)
    peak = np.maximum.accumulate(eq_full)
    max_dd = float(np.max((peak - eq_full) / peak))

    return {
        "mode": name,
        "trades": int(len(r_vals)),
        "win_rate_pct": round(float(np.mean(r_vals > 0) * 100.0), 2),
        "avg_r": round(float(np.mean(r_vals)), 3),
        "total_r": round(float(np.sum(r_vals)), 2),
        "profit_factor": round(pf, 2),
        "final_equity_100k": round(float(eq_full[-1]), 2),
        "max_dd_pct": round(max_dd * 100.0, 2),
    }


def run_bot_walk_forward_evaluation(
    symbols: List[str] | None = None,
    train_bars: int = 24 * 360,
    test_bars: int = 24 * 90,
    purge_bars: int = 48,
    selectivity_quantile: float = 0.90,
    round_trip_cost_pct: float = 0.0008,
    save_model_path: Path = PROJECT_ROOT / "models" / "meta_gatekeeper_v1.joblib",
) -> Dict:
    symbols = symbols or ["BTC/USDT", "ETH/USDT", "SOL/USDT"]
    scanner = MultiStrategyScanner(
        [
            VolatilitySqueezeBreakoutStrategy(rr_ratio=2.5, cooldown_bars=12, min_sl_pct=0.012),
            TrendPullbackStrategy(rr_ratio=2.5, cooldown_bars=12, min_sl_pct=0.012),
            SmcSweepReversalStrategy(rr_ratio=2.5, cooldown_bars=12, min_sl_pct=0.012),
        ]
    )

    per_sym_outcomes: Dict[str, List[SimulatedTradeOutcome]] = {}
    per_sym_X: Dict[str, np.ndarray] = {}
    lengths: List[int] = []

    for sym in symbols:
        safe = sym.replace("/", "_")
        df = pl.read_parquet(DATA_PROCESSED_DIR / f"{safe}_features.parquet").sort("timestamp").to_pandas()
        lengths.append(len(df))
        setups = scanner.scan_all(df, sym)
        outcomes = simulate_setup_outcomes(
            df,
            setups,
            max_hold_bars=purge_bars,
            round_trip_cost_pct=round_trip_cost_pct,
            move_sl_to_be_at_r=1.5,
        )
        per_sym_outcomes[sym] = outcomes
        per_sym_X[sym] = extract_setup_features_batch(df, [o.setup for o in outcomes])

    min_len = min(lengths)
    raw_oos_r: List[float] = []
    ai_oos_r: List[float] = []
    folds = 0
    cursor = 0

    while cursor + train_bars + purge_bars + test_bars <= min_len:
        tr_end = cursor + train_bars
        te_start = tr_end + purge_bars
        te_end = te_start + test_bars

        X_tr, y_tr, r_tr = [], [], []
        for sym in symbols:
            outs = per_sym_outcomes[sym]
            X_mat = per_sym_X[sym]
            for i, o in enumerate(outs):
                if cursor <= o.setup.bar_index and o.exit_bar_index < tr_end:
                    X_tr.append(X_mat[i])
                    y_tr.append(o.meta_label)
                    r_tr.append(o.net_r)

        if len(X_tr) < 50:
            cursor += test_bars
            continue

        gatekeeper = MetaLabelingGatekeeper(
            min_expected_r=0.02,
            min_win_prob=0.30,
            selectivity_quantile=selectivity_quantile,
            round_trip_cost_pct=round_trip_cost_pct,
        )
        gatekeeper.fit(
            np.vstack(X_tr),
            np.asarray(y_tr, dtype=np.int32),
            net_r_values=np.asarray(r_tr, dtype=np.float64),
        )
        folds += 1

        oos_events: List[tuple[pd.Timestamp, str, int, SimulatedTradeOutcome]] = []
        for sym in symbols:
            for i, o in enumerate(per_sym_outcomes[sym]):
                if te_start <= o.setup.bar_index < te_end:
                    oos_events.append((pd.Timestamp(o.setup.timestamp), sym, i, o))
        oos_events.sort(key=lambda x: x[0])

        busy_raw: Dict[str, int] = {}
        busy_ai: Dict[str, int] = {}

        for _, sym, row_i, out in oos_events:
            idx = out.setup.bar_index
            if idx >= busy_raw.get(sym, -1):
                raw_oos_r.append(out.net_r)
                busy_raw[sym] = out.exit_bar_index

            if idx >= busy_ai.get(sym, -1):
                feat = per_sym_X[sym][row_i]
                stop_pct = out.setup.stop_distance / max(out.setup.entry_price, 1e-9)
                dec = gatekeeper.evaluate_feature_vector(feat, rr_ratio=out.setup.rr_ratio, stop_pct=stop_pct)
                if dec.approved:
                    ai_oos_r.append(out.net_r)
                    busy_ai[sym] = out.exit_bar_index

        cursor += test_bars

    # Train & save production model on full completed dataset
    X_all = np.vstack([per_sym_X[s] for s in symbols if len(per_sym_X[s]) > 0])
    y_all = np.asarray([o.meta_label for s in symbols for o in per_sym_outcomes[s]], dtype=np.int32)
    r_all = np.asarray([o.net_r for s in symbols for o in per_sym_outcomes[s]], dtype=np.float64)

    prod_gk = MetaLabelingGatekeeper(
        min_expected_r=0.02,
        min_win_prob=0.30,
        selectivity_quantile=selectivity_quantile,
        round_trip_cost_pct=round_trip_cost_pct,
    )
    prod_gk.fit(X_all, y_all, net_r_values=r_all)
    prod_gk.save(save_model_path)

    return {
        "folds": folds,
        "unfiltered": _summarize_r_series("Unfiltered Rule Setups (+1.5R BE)", np.asarray(raw_oos_r)),
        "ai_filtered": _summarize_r_series("AI A+ Filtered Setups (Top 10%, +1.5R BE)", np.asarray(ai_oos_r)),
        "saved_model": str(save_model_path),
    }


if __name__ == "__main__":
    results = run_bot_walk_forward_evaluation()
    print("\n=== 3-LAYER BOT WALK-FORWARD OUT-OF-SAMPLE RESULTS ===")
    print(f"Folds evaluated: {results['folds']}")
    for k in ("unfiltered", "ai_filtered"):
        s = results[k]
        print(
            f"\n[{s['mode']}]\n"
            f"  Trades: {s['trades']} | Profitable: {s['win_rate_pct']}%\n"
            f"  Avg R/trade: {s['avg_r']:+.3f}R | Total R: {s['total_r']:+.1f}R | Profit Factor: {s['profit_factor']}\n"
            f"  $100k Prop Sim (0.5% risk/R): ${s['final_equity_100k']:,.2f} | Max DD: {s['max_dd_pct']}%"
        )
    print(f"\nSaved production AI Gatekeeper -> {results['saved_model']}")
