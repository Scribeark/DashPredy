"""
Walk-Forward Optimization (WFA) Pipeline for Algorithmic & ML Trading Strategies.

Features:
- Rolling Window & Anchored (Expanding) Window modes
- Purge Gap / Embargo Period between IS and OOS to prevent label leakage (default 24 bars)
- Configurable annualization factor (`periods_per_year`, default 8,760 for hourly 24/7 crypto)
- Multiple Robustness Metrics (Sortino, Calmar, Sharpe)
- Walk-Forward Efficiency (WFE) Calculation & Stitched OOS Equity Curve
"""

from dataclasses import dataclass
from typing import Any, Callable, Dict, List, Optional
import numpy as np
import pandas as pd


@dataclass
class WalkForwardWindow:
    window_id: int
    train_start_idx: int
    train_end_idx: int
    test_start_idx: int
    test_end_idx: int
    best_params: Optional[Dict[str, Any]] = None
    is_metric: float = 0.0
    oos_metric: float = 0.0
    is_return: float = 0.0
    oos_return: float = 0.0
    is_max_dd: float = 0.0
    oos_max_dd: float = 0.0


@dataclass
class WalkForwardResult:
    windows: List[WalkForwardWindow]
    stitched_oos_returns: pd.Series
    stitched_oos_equity: pd.Series
    mean_is_return: float
    mean_oos_return: float
    walk_forward_efficiency: float
    overall_oos_sharpe: float
    overall_oos_sortino: float
    overall_oos_calmar: float
    overall_oos_max_dd: float
    is_robust: bool


def calculate_performance_metrics(
    returns: np.ndarray,
    risk_free_rate: float = 0.0,
    periods_per_year: int = 8760,
) -> Dict[str, float]:
    """
    Computes geometric annualized return, Sharpe, Sortino, Calmar, and Max Drawdown.

    :param returns: Period return array (e.g. hourly returns).
    :param risk_free_rate: Annualized risk-free rate (e.g. 0.04 for 4%).
    :param periods_per_year: Number of return periods per year (8,760 for 1h crypto,
                             2,190 for 4h crypto, 365 for 1d crypto, 252 for 1d equities).
    """
    if len(returns) == 0:
        return {
            "annual_return": 0.0,
            "sharpe": 0.0,
            "sortino": 0.0,
            "calmar": 0.0,
            "max_drawdown": 0.0,
        }

    if periods_per_year <= 0:
        raise ValueError(f"periods_per_year must be positive, got {periods_per_year}")

    rets = np.asarray(returns, dtype=np.float64)
    n_periods = len(rets)
    mean_ret = float(np.mean(rets))
    std_ret = float(np.std(rets, ddof=1)) if n_periods > 1 else 1e-6

    # Compounded equity & geometric annualized return (accounts for volatility drag)
    cum_equity = np.cumprod(np.maximum(0.0, 1.0 + rets))
    terminal_equity = float(cum_equity[-1])
    if terminal_equity <= 0.0:
        annual_return = -1.0
    else:
        annual_return = float(terminal_equity ** (periods_per_year / n_periods) - 1.0)

    rf_per_period = risk_free_rate / float(periods_per_year)
    excess_mean = mean_ret - rf_per_period
    ann_sqrt = np.sqrt(float(periods_per_year))

    sharpe = float(ann_sqrt * (excess_mean / (std_ret if std_ret > 0 else 1e-6)))

    downside_diff = np.minimum(0.0, rets - rf_per_period)
    downside_std = float(np.sqrt(np.mean(downside_diff ** 2)))
    sortino = float(ann_sqrt * (excess_mean / (downside_std if downside_std > 0 else 1e-6)))

    equity_with_start = np.insert(cum_equity, 0, 1.0)
    running_max = np.maximum.accumulate(equity_with_start)
    running_max[running_max == 0] = 1e-6
    dds = (running_max - equity_with_start) / running_max
    max_dd = float(np.max(dds)) if len(dds) > 0 else 0.0
    calmar = float(annual_return / max_dd) if max_dd > 0 else 0.0

    return {
        "annual_return": annual_return,
        "sharpe": sharpe,
        "sortino": sortino,
        "calmar": calmar,
        "max_drawdown": max_dd,
    }


class WalkForwardOptimizer:
    """
    Executes Walk-Forward Analysis across time series data with purge-gap protection.
    """

    def __init__(
        self,
        train_size: int,
        test_size: int,
        step_size: int,
        purge_gap: int = 24,
        label_horizon: int = 0,
        periods_per_year: int = 8760,
        anchored: bool = False,
        objective_metric: str = "sortino",
    ):
        if purge_gap < 0:
            raise ValueError(f"purge_gap must be >= 0, got {purge_gap}")
        if label_horizon > 0 and purge_gap < label_horizon:
            raise ValueError(
                f"purge_gap ({purge_gap}) must be >= label_horizon ({label_horizon}) to prevent label leakage."
            )

        self.train_size = train_size
        self.test_size = test_size
        self.step_size = step_size
        self.purge_gap = purge_gap
        self.label_horizon = label_horizon
        self.periods_per_year = periods_per_year
        self.anchored = anchored
        self.objective_metric = objective_metric

    def generate_windows(self, total_length: int) -> List[WalkForwardWindow]:
        """
        Generates indices for train and test splits with a purge gap in between.
        """
        windows = []
        window_id = 0
        current_train_start = 0

        while True:
            train_end = current_train_start + self.train_size
            test_start = train_end + self.purge_gap
            test_end = test_start + self.test_size

            if test_end > total_length:
                break

            train_start = 0 if self.anchored else current_train_start

            windows.append(
                WalkForwardWindow(
                    window_id=window_id,
                    train_start_idx=train_start,
                    train_end_idx=train_end,
                    test_start_idx=test_start,
                    test_end_idx=test_end,
                )
            )

            window_id += 1
            current_train_start += self.step_size

        return windows

    def run_walk_forward(
        self,
        df: pd.DataFrame,
        param_grid: List[Dict[str, Any]],
        strategy_eval_fn: Callable[[pd.DataFrame, Dict[str, Any]], np.ndarray],
    ) -> WalkForwardResult:
        total_len = len(df)
        windows = self.generate_windows(total_len)
        if not windows:
            raise ValueError(
                f"Insufficient data length {total_len} for train={self.train_size}, "
                f"purge={self.purge_gap}, test={self.test_size}"
            )

        stitched_oos_returns_list = []
        is_returns_list = []
        oos_returns_list = []

        for win in windows:
            train_df = df.iloc[win.train_start_idx : win.train_end_idx]
            test_df = df.iloc[win.test_start_idx : win.test_end_idx]

            best_score = -np.inf
            best_params = None
            best_is_metrics = None

            for params in param_grid:
                train_returns = strategy_eval_fn(train_df, params)
                metrics = calculate_performance_metrics(
                    train_returns, periods_per_year=self.periods_per_year
                )
                score = metrics.get(self.objective_metric, -np.inf)

                if score > best_score:
                    best_score = score
                    best_params = params
                    best_is_metrics = metrics

            win.best_params = best_params
            win.is_metric = best_score
            win.is_return = best_is_metrics["annual_return"] if best_is_metrics else 0.0
            win.is_max_dd = best_is_metrics["max_drawdown"] if best_is_metrics else 0.0
            is_returns_list.append(win.is_return)

            oos_returns = strategy_eval_fn(test_df, best_params)
            oos_metrics = calculate_performance_metrics(
                oos_returns, periods_per_year=self.periods_per_year
            )

            win.oos_metric = oos_metrics.get(self.objective_metric, 0.0)
            win.oos_return = oos_metrics["annual_return"]
            win.oos_max_dd = oos_metrics["max_drawdown"]
            oos_returns_list.append(win.oos_return)

            oos_series = pd.Series(oos_returns, index=test_df.index)
            stitched_oos_returns_list.append(oos_series)

        stitched_oos = pd.concat(stitched_oos_returns_list)
        stitched_equity = (1.0 + stitched_oos).cumprod()

        overall_metrics = calculate_performance_metrics(
            stitched_oos.values, periods_per_year=self.periods_per_year
        )
        mean_is = float(np.mean(is_returns_list))
        mean_oos = float(np.mean(oos_returns_list))

        wfe = mean_oos / mean_is if mean_is > 0 else 0.0
        is_robust = (
            (wfe >= 0.50)
            and (overall_metrics["sharpe"] >= 1.0)
            and (overall_metrics["max_drawdown"] <= 0.20)
        )

        return WalkForwardResult(
            windows=windows,
            stitched_oos_returns=stitched_oos,
            stitched_oos_equity=stitched_equity,
            mean_is_return=mean_is,
            mean_oos_return=mean_oos,
            walk_forward_efficiency=wfe,
            overall_oos_sharpe=overall_metrics["sharpe"],
            overall_oos_sortino=overall_metrics["sortino"],
            overall_oos_calmar=overall_metrics["calmar"],
            overall_oos_max_dd=overall_metrics["max_drawdown"],
            is_robust=is_robust,
        )
