"""
src/features/labeling.py
Institutional Triple Barrier Method and Meta-Labeling Engine.
Maps continuous price dynamics into path-dependent binary meta-labels
using intra-bar high/low barrier checks and strictly causal volatility.
Reference: Marcos Lopez de Prado, 'Advances in Financial Machine Learning', Chapter 3.
"""

from typing import Dict, List, Optional
import numpy as np
import pandas as pd


class TripleBarrierEngine:
    """
    Computes dynamic profit-taking, stop-loss, and vertical timeout barriers
    conditioned on primary signals and strictly causal instantaneous volatility.
    """

    def __init__(
        self,
        pt_factor: float = 1.5,
        sl_factor: float = 1.0,
        vertical_barrier_bars: int = 24,
        vol_span: int = 50,
        min_vol_periods: int = 10,
    ):
        self.pt_factor = pt_factor
        self.sl_factor = sl_factor
        self.vertical_barrier_bars = vertical_barrier_bars
        self.vol_span = vol_span
        self.min_vol_periods = min_vol_periods

    def compute_dynamic_volatility(self, close: pd.Series) -> pd.Series:
        """
        Strictly causal instantaneous volatility using EWM standard deviation of returns.
        Warm-up observations remain NaN (never backfilled with future values).
        """
        returns = close.pct_change()
        vol = returns.ewm(span=self.vol_span, min_periods=self.min_vol_periods).std()
        return vol

    def generate_meta_labels(
        self,
        close: pd.Series,
        primary_signals: pd.Series,
        volatility: Optional[pd.Series] = None,
        high: Optional[pd.Series] = None,
        low: Optional[pd.Series] = None,
        conservative_same_bar: bool = True,
    ) -> pd.DataFrame:
        """
        Generate Triple Barrier meta-labels for all primary trade events.

        :param close: Historical close price series.
        :param primary_signals: Series with trade entries (+1 for Long, -1 for Short, 0 for flat).
        :param volatility: Precomputed causal volatility. If None, computes EWM volatility.
        :param high: Optional intra-bar high series aligned with `close` for realistic TP/SL checks.
        :param low: Optional intra-bar low series aligned with `close` for realistic TP/SL checks.
        :param conservative_same_bar: When both TP and SL are touched in the same bar, assume SL hit first.
        :return: DataFrame containing entry/exit timestamps, barrier touches, returns, and meta-labels.
        """
        if volatility is None:
            volatility = self.compute_dynamic_volatility(close)

        high_series = high.reindex(close.index) if high is not None else close
        low_series = low.reindex(close.index) if low is not None else close

        trade_events = primary_signals[primary_signals != 0]
        records: List[Dict] = []
        n_bars = len(close)

        for t_entry, side in trade_events.items():
            if t_entry not in close.index:
                continue

            entry_idx = close.index.get_loc(t_entry)
            if isinstance(entry_idx, slice) or isinstance(entry_idx, np.ndarray):
                continue
            if entry_idx + self.vertical_barrier_bars >= n_bars:
                continue  # Skip events without full forward window

            vol_t = float(volatility.iloc[entry_idx])
            if np.isnan(vol_t) or vol_t <= 0:
                continue  # Skip warm-up bars where causal volatility is undefined

            entry_price = float(close.iloc[entry_idx])
            t_vert = close.index[entry_idx + self.vertical_barrier_bars]
            pt_price = entry_price * (1.0 + side * self.pt_factor * vol_t)
            sl_price = entry_price * (1.0 - side * self.sl_factor * vol_t)

            window_slice = slice(entry_idx + 1, entry_idx + self.vertical_barrier_bars + 1)
            path_index = close.index[window_slice]
            path_highs = high_series.iloc[window_slice].to_numpy(dtype=np.float64)
            path_lows = low_series.iloc[window_slice].to_numpy(dtype=np.float64)

            t_exit = None
            touch_type = None
            exit_price: Optional[float] = None
            used_hl = high is not None and low is not None

            for step_i, t_curr in enumerate(path_index):
                bar_high = path_highs[step_i]
                bar_low = path_lows[step_i]

                if side == 1:  # LONG
                    hit_tp = bar_high >= pt_price
                    hit_sl = bar_low <= sl_price
                elif side == -1:  # SHORT
                    hit_tp = bar_low <= pt_price
                    hit_sl = bar_high >= sl_price
                else:
                    continue

                if hit_tp and hit_sl:
                    if conservative_same_bar:
                        t_exit, touch_type = t_curr, "SL"
                        exit_price = sl_price if used_hl else float(close.loc[t_curr])
                    else:
                        t_exit, touch_type = t_curr, "TP"
                        exit_price = pt_price if used_hl else float(close.loc[t_curr])
                    break
                elif hit_sl:
                    t_exit, touch_type = t_curr, "SL"
                    exit_price = sl_price if used_hl else float(close.loc[t_curr])
                    break
                elif hit_tp:
                    t_exit, touch_type = t_curr, "TP"
                    exit_price = pt_price if used_hl else float(close.loc[t_curr])
                    break

            if t_exit is None:
                t_exit = t_vert
                touch_type = "VERTICAL"
                exit_price = float(close.loc[t_exit])

            assert exit_price is not None
            trade_return = side * (exit_price - entry_price) / entry_price

            if touch_type == "TP":
                meta_label = 1
            elif touch_type == "SL":
                meta_label = 0
            else:
                meta_label = 1 if trade_return > 0 else 0

            records.append(
                {
                    "t_entry": t_entry,
                    "t_exit": t_exit,
                    "side": int(side),
                    "entry_price": float(entry_price),
                    "exit_price": float(exit_price),
                    "pt_price": float(pt_price),
                    "sl_price": float(sl_price),
                    "barrier_touched": touch_type,
                    "trade_return": float(trade_return),
                    "meta_label": int(meta_label),
                }
            )

        df_out = pd.DataFrame(records)
        if not df_out.empty:
            df_out.set_index("t_entry", inplace=True)
        return df_out

    @staticmethod
    def calculate_bet_size(
        meta_probability: float,
        pt_factor: float = 1.5,
        sl_factor: float = 1.0,
        fractional_kelly: float = 0.5,
    ) -> float:
        """
        Computes Kelly-criterion continuous capital allocation from meta-model probability.
        """
        p = meta_probability
        if p <= 0.50:
            return 0.0

        b = pt_factor / sl_factor
        kelly = (p * b - (1.0 - p)) / b
        allocation = float(np.clip(kelly * fractional_kelly, 0.0, 1.0))
        return allocation
