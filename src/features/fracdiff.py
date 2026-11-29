"""
src/features/fracdiff.py
Production-grade Fixed-Width Window Fractional Differentiation (FFD) engine.
Preserves maximum price memory while ensuring statistical stationarity.
Reference: Marcos Lopez de Prado, 'Advances in Financial Machine Learning', Chapter 5.
"""

from typing import Optional, Tuple
import numpy as np
from numpy.lib.stride_tricks import sliding_window_view
import pandas as pd


# MacKinnon (1994/2010) asymptotic critical values for ADF with constant (no trend)
_MACKINNON_TAU_C = np.array([-4.00, -3.43, -3.12, -2.86, -2.57, -1.94, -1.62, -0.44, 0.00, 0.66])
_MACKINNON_PVALS = np.array([0.001, 0.010, 0.025, 0.050, 0.100, 0.310, 0.470, 0.900, 0.958, 0.990])


class FractionalDifferentiator:
    """
    Fixed-Width Window Fractional Differentiation (FFD).
    Calculates weights using binomial expansion and truncates below threshold
    to ensure uniform rolling window length and zero future leakage.
    """

    def __init__(self, threshold: float = 1e-4, max_l: int = 5000):
        self.threshold = threshold
        self.max_l = max_l

    def get_weights(self, d: float) -> np.ndarray:
        """
        Compute FFD weights recursively up to the cut-off threshold.
        w_0 = 1.0, w_k = -w_{k-1} * (d - k + 1) / k
        Returned chronologically so w[-1] == 1.0 aligns with X_t.
        """
        weights = [1.0]
        k = 1
        while k < self.max_l:
            w_k = -weights[-1] / k * (d - k + 1)
            if abs(w_k) < self.threshold:
                break
            weights.append(w_k)
            k += 1
        return np.array(weights[::-1], dtype=np.float64)

    def transform(self, series: pd.Series, d: float) -> pd.Series:
        """
        Apply Fixed-Window Fractional Differentiation of order d to a price series.
        Vectorized via sliding_window_view for fast, strictly causal evaluation.
        """
        w = self.get_weights(d)
        width = len(w) - 1
        n = len(series)

        if n <= width:
            raise ValueError(
                f"Series length ({n}) must be greater than weight window width ({width})."
            )

        vals = series.to_numpy(dtype=np.float64)
        windows = sliding_window_view(vals, window_shape=len(w))
        out = windows @ w

        col_name = f"{series.name}_fracdiff_{d:.2f}" if series.name else f"fracdiff_{d:.2f}"
        return pd.Series(out, index=series.index[width:], name=col_name)

    def find_optimal_d(
        self,
        series: pd.Series,
        d_range: np.ndarray = np.linspace(0.0, 1.0, 21),
        adf_significance: float = 0.05,
        max_lags: Optional[int] = None,
    ) -> Tuple[float, pd.DataFrame]:
        """
        Sweep d in [0.0, 1.0] to find the minimum d* achieving stationarity (ADF p-val < 0.05)
        while preserving maximum correlation with original prices.
        """
        results = []
        best_d = 1.0
        found_stationary = False

        for d in d_range:
            if d == 0.0:
                p_val = self._fast_adf_pvalue(series.to_numpy(dtype=np.float64), max_lags=max_lags)
                corr = 1.0
            else:
                try:
                    fd_series = self.transform(series, float(d))
                    aligned_orig = series.loc[fd_series.index]
                    corr = float(aligned_orig.corr(fd_series))
                    p_val = self._fast_adf_pvalue(fd_series.to_numpy(dtype=np.float64), max_lags=max_lags)
                except ValueError:
                    continue

            results.append({"d": round(float(d), 2), "adf_pvalue": round(p_val, 5), "memory_corr": corr})

            if p_val < adf_significance and not found_stationary:
                best_d = round(float(d), 2)
                found_stationary = True

        df_res = pd.DataFrame(results)
        return best_d, df_res

    @classmethod
    def _adf_tstat(cls, x: np.ndarray, lags: int) -> Tuple[float, float]:
        """
        Fit ADF OLS with `lags` lagged first-differences and constant:
            dy_t = alpha + gamma * y_{t-1} + sum_{j=1..lags} phi_j * dy_{t-j} + e_t
        Returns (t_stat_gamma, aic).
        """
        dy = np.diff(x)
        n_dy = len(dy)
        if n_dy <= lags + 3:
            return 0.0, np.inf

        target = dy[lags:]
        y_lag1 = x[lags:-1]
        cols = [np.ones_like(y_lag1), y_lag1]
        for j in range(1, lags + 1):
            cols.append(dy[lags - j : n_dy - j])

        X = np.column_stack(cols)
        n_obs, k_params = X.shape

        beta, _, _, _ = np.linalg.lstsq(X, target, rcond=None)
        resid = target - X @ beta
        rss = float(np.dot(resid, resid))
        dof = max(n_obs - k_params, 1)
        sigma2 = rss / dof

        xtx_inv = np.linalg.pinv(X.T @ X)
        se_gamma = float(np.sqrt(max(sigma2 * xtx_inv[1, 1], 1e-18)))
        t_stat = float(beta[1] / se_gamma)

        aic = n_obs * np.log(max(rss / n_obs, 1e-18)) + 2.0 * k_params
        return t_stat, float(aic)

    @classmethod
    def _fast_adf_pvalue(cls, x: np.ndarray, max_lags: Optional[int] = None) -> float:
        """
        Augmented Dickey-Fuller p-value with AIC lag selection (up to Schwert bound)
        and continuous MacKinnon critical-surface interpolation.
        """
        clean = x[~np.isnan(x)]
        n = len(clean)
        if n < 25:
            return 1.0

        if max_lags is None:
            # Schwert (1989) rule capped for speed on long hourly series
            max_lags = int(min(12, max(1, np.floor(4.0 * (n / 100.0) ** 0.25))))

        # Evaluate AIC on uniform effective sample [max_lags:]
        dy = np.diff(clean)
        best_aic = np.inf
        best_tstat = 0.0

        for lag in range(0, max_lags + 1):
            target = dy[max_lags:]
            y_lag1 = clean[max_lags:-1]
            cols = [np.ones_like(y_lag1), y_lag1]
            for j in range(1, lag + 1):
                cols.append(dy[max_lags - j : len(dy) - j])
            X = np.column_stack(cols)
            n_obs, k_params = X.shape
            if n_obs <= k_params + 2:
                continue

            beta, _, _, _ = np.linalg.lstsq(X, target, rcond=None)
            resid = target - X @ beta
            rss = float(np.dot(resid, resid))
            aic = n_obs * np.log(max(rss / n_obs, 1e-18)) + 2.0 * k_params

            if aic < best_aic:
                best_aic = aic
                sigma2 = rss / max(n_obs - k_params, 1)
                xtx_inv = np.linalg.pinv(X.T @ X)
                se_gamma = float(np.sqrt(max(sigma2 * xtx_inv[1, 1], 1e-18)))
                best_tstat = float(beta[1] / se_gamma)

        if best_tstat <= _MACKINNON_TAU_C[0]:
            return 0.0005
        if best_tstat >= _MACKINNON_TAU_C[-1]:
            return 0.995
        return float(np.interp(best_tstat, _MACKINNON_TAU_C, _MACKINNON_PVALS))
