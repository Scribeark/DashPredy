"""
src/backtest/interactive_runner.py
Fast Interactive No-Code Strategy + AI Gatekeeper Backtester for the Mobile PWA.
Supports all Crypto & Prop-Firm TradFi symbols (`XAUUSD`, `EURUSD`, `NAS100`, `BTC/USDT`, etc.).
"""

from pathlib import Path
from typing import Dict, List, Optional
import numpy as np
import polars as pl

from src.config import DATA_PROCESSED_DIR, is_tradfi_symbol
from src.models.meta_filter import (
    MultiAssetGatekeeperRouter,
    extract_setup_features_batch,
    simulate_setup_outcomes,
)
from src.strategies.setups import (
    MultiStrategyScanner,
    SmcSweepReversalStrategy,
    TrendPullbackStrategy,
    VolatilitySqueezeBreakoutStrategy,
)


def _build_scanner_for_choice(symbol: str, strategy_choice: str, rr_ratio: float) -> MultiStrategyScanner:
    min_sl = 0.0012 if is_tradfi_symbol(symbol) else 0.0120
    cd = 10 if is_tradfi_symbol(symbol) else 12

    mapping = {
        "vol_squeeze_breakout": VolatilitySqueezeBreakoutStrategy(rr_ratio=rr_ratio, cooldown_bars=cd, min_sl_pct=min_sl),
        "trend_pullback": TrendPullbackStrategy(rr_ratio=rr_ratio, cooldown_bars=cd, min_sl_pct=min_sl),
        "smc_sweep": SmcSweepReversalStrategy(rr_ratio=rr_ratio, cooldown_bars=cd, min_sl_pct=min_sl),
    }
    key = strategy_choice.strip().lower()
    if key in mapping:
        return MultiStrategyScanner([mapping[key]])
    return MultiStrategyScanner(list(mapping.values()))


def run_interactive_backtest(
    symbol: str,
    gatekeeper_router: MultiAssetGatekeeperRouter,
    strategy: str = "all",
    ai_mode: str = "a_plus",  # 'a_plus', 'moderate', 'off'
    rr_ratio: float = 2.5,
    risk_per_trade_pct: float = 0.005,
    initial_balance: float = 100_000.0,
    lookback_days: int = 365,
    move_to_be_at_r: Optional[float] = 1.5,
    processed_dir: Path = DATA_PROCESSED_DIR,
) -> Dict:
    safe_sym = symbol.replace("/", "_")
    parquet_path = Path(processed_dir) / f"{safe_sym}_features.parquet"
    if not parquet_path.exists():
        raise FileNotFoundError(f"Feature dataset not found for {symbol}: {parquet_path}")

    full_df = pl.read_parquet(parquet_path).sort("timestamp")
    bars_needed = max(120, min(len(full_df), int(lookback_days * 24)))
    df = full_df.tail(bars_needed).to_pandas().reset_index(drop=True)

    cost_pct = 0.0002 if is_tradfi_symbol(symbol) else 0.0008
    scanner = _build_scanner_for_choice(symbol, strategy, rr_ratio=rr_ratio)
    raw_setups = scanner.scan_all(df, symbol)
    outcomes = simulate_setup_outcomes(
        df,
        raw_setups,
        max_hold_bars=48,
        round_trip_cost_pct=cost_pct,
        move_sl_to_be_at_r=move_to_be_at_r,
    )

    gk = gatekeeper_router.get_for_symbol(symbol)
    X_mat = extract_setup_features_batch(df, [o.setup for o in outcomes]) if outcomes else np.empty((0, 25))

    # Precompute regressor distribution for moderate vs A+ thresholds
    preds_r = None
    cutoff_r = -999.0
    if ai_mode != "off" and gk.is_fitted and len(X_mat) > 0:
        if gk.r_regressor is not None:
            preds_r = gk.r_regressor.predict(X_mat)
            q = 0.85 if ai_mode == "a_plus" else 0.60
            cutoff_r = max(0.0, float(np.quantile(preds_r, q)) if len(preds_r) >= 10 else gk.r_cutoff)
        else:
            probs = gk.predict_win_proba(X_mat)
            preds_r = probs * rr_ratio - (1.0 - probs)
            cutoff_r = 0.15 if ai_mode == "a_plus" else 0.0

    accepted_trades: List[Dict] = []
    r_list: List[float] = []
    equity = float(initial_balance)
    peak_equity = equity
    max_dd = 0.0
    equity_points: List[Dict] = [
        {"t": str(df.iloc[0]["timestamp"])[:16], "equity": round(equity, 2), "dd_pct": 0.0}
    ]

    busy_until = -1
    for i, out in enumerate(outcomes):
        if out.setup.bar_index < busy_until:
            continue

        if ai_mode != "off" and preds_r is not None:
            if float(preds_r[i]) < cutoff_r:
                continue

        busy_until = out.exit_bar_index
        pnl_usd = equity * risk_per_trade_pct * out.net_r
        equity = max(0.0, equity + pnl_usd)
        peak_equity = max(peak_equity, equity)
        dd = (peak_equity - equity) / peak_equity if peak_equity > 0 else 0.0
        max_dd = max(max_dd, dd)

        r_list.append(out.net_r)
        exit_ts = str(df.iloc[out.exit_bar_index]["timestamp"])[:16]
        equity_points.append(
            {"t": exit_ts, "equity": round(equity, 2), "dd_pct": round(dd * 100.0, 2)}
        )
        accepted_trades.append(
            {
                "timestamp": str(out.setup.timestamp)[:16],
                "direction": out.setup.direction,
                "strategy": out.setup.strategy,
                "regime": out.setup.market_regime,
                "entry_price": round(out.setup.entry_price, 5),
                "exit_price": round(out.exit_price, 5),
                "outcome": out.outcome_type,
                "net_r": round(out.net_r, 3),
                "pnl_usd": round(pnl_usd, 2),
            }
        )

    # Downsample equity curve to <= 120 points for fast mobile SVG rendering
    if len(equity_points) > 120:
        idx_keep = np.linspace(0, len(equity_points) - 1, 120, dtype=int)
        equity_points = [equity_points[k] for k in idx_keep]

    r_arr = np.asarray(r_list, dtype=np.float64)
    wins = r_arr[r_arr > 0]
    losses = r_arr[r_arr < 0]
    pf = float(wins.sum() / abs(losses.sum())) if len(losses) > 0 and abs(losses.sum()) > 0 else (9.99 if len(wins) > 0 else 0.0)
    ret_pct = ((equity - initial_balance) / initial_balance) * 100.0

    if max_dd >= 0.10:
        prop_status = "BREACHED (>10% Max DD)"
    elif ret_pct >= 10.0:
        prop_status = "CHALLENGE PASSED (+10% Target)"
    elif ret_pct > 0:
        prop_status = "PROFITABLE & COMPLIANT"
    else:
        prop_status = "COMPLIANT (Within DD Limits)"

    return {
        "symbol": symbol,
        "strategy": strategy,
        "ai_mode": ai_mode,
        "lookback_days": lookback_days,
        "raw_setups_found": len(outcomes),
        "trades_taken": len(r_arr),
        "win_rate_pct": round(float(np.mean(r_arr > 0) * 100.0), 2) if len(r_arr) else 0.0,
        "avg_r": round(float(np.mean(r_arr)), 3) if len(r_arr) else 0.0,
        "total_r": round(float(np.sum(r_arr)), 2) if len(r_arr) else 0.0,
        "profit_factor": round(pf, 2),
        "initial_balance": initial_balance,
        "final_equity": round(equity, 2),
        "net_profit_usd": round(equity - initial_balance, 2),
        "return_pct": round(ret_pct, 2),
        "max_dd_pct": round(max_dd * 100.0, 2),
        "prop_status": prop_status,
        "equity_curve": equity_points,
        "recent_trades": list(reversed(accepted_trades[-25:])),
    }
