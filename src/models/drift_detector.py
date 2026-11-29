"""
Continuous Monitoring & MLOps Drift Detection for Trading Models.

Features:
- Population Stability Index (PSI) for Covariate / Feature Drift
- Kolmogorov-Smirnov (KS) Two-Sample Test for Distributional Shifts
- CUSUM (Cumulative Sum) Control Chart for Concept Drift & Alpha Degradation
- Comprehensive Drift Health Report Generator
"""

from dataclasses import dataclass
from typing import Dict, List, Optional, Tuple, Union
import numpy as np
import pandas as pd
from scipy import stats


@dataclass
class DriftStatus:
    feature_name: str
    psi_score: float
    psi_status: str  # 'STABLE', 'MODERATE_DRIFT', 'SEVERE_DRIFT'
    ks_statistic: float
    ks_p_value: float
    ks_drift_detected: bool


@dataclass
class CusumDriftResult:
    drift_detected: bool
    alarm_index: Optional[int]
    cusum_pos: np.ndarray
    cusum_neg: np.ndarray
    threshold: float


class MarketDriftDetector:
    """
    Monitors market data and model predictions for covariate shift and concept drift.
    """

    def __init__(
        self,
        psi_moderate_threshold: float = 0.10,
        psi_severe_threshold: float = 0.25,
        ks_alpha: float = 0.05,
        n_bins: int = 10
    ):
        self.psi_moderate_threshold = psi_moderate_threshold
        self.psi_severe_threshold = psi_severe_threshold
        self.ks_alpha = ks_alpha
        self.n_bins = n_bins

    def calculate_psi(
        self,
        reference_data: np.ndarray,
        production_data: np.ndarray,
        eps: float = 1e-4
    ) -> float:
        """
        Calculates the Population Stability Index (PSI) between reference and production feature distributions:
        PSI = sum((P_i - Q_i) * ln(P_i / Q_i))
        """
        ref = reference_data[~np.isnan(reference_data)]
        prod = production_data[~np.isnan(production_data)]

        if len(ref) == 0 or len(prod) == 0:
            return 0.0

        # Create quantile-based bins from reference distribution
        quantiles = np.linspace(0, 100, self.n_bins + 1)
        bins = np.percentile(ref, quantiles)
        # Ensure bins are strictly increasing
        bins[0] = -np.inf
        bins[-1] = np.inf
        for i in range(1, len(bins) - 1):
            if bins[i] <= bins[i - 1]:
                bins[i] = bins[i - 1] + 1e-6

        # Calculate frequency counts in each bin
        ref_counts = np.histogram(ref, bins=bins)[0]
        prod_counts = np.histogram(prod, bins=bins)[0]

        # Convert to proportions with smoothing
        ref_pct = (ref_counts + eps) / (len(ref) + eps * self.n_bins)
        prod_pct = (prod_counts + eps) / (len(prod) + eps * self.n_bins)

        # PSI formula
        psi_value = np.sum((prod_pct - ref_pct) * np.log(prod_pct / ref_pct))
        return float(psi_value)

    def test_feature_drift(
        self,
        feature_name: str,
        reference_data: np.ndarray,
        production_data: np.ndarray
    ) -> DriftStatus:
        """
        Evaluates both PSI and Kolmogorov-Smirnov test for a given feature.
        """
        ref = reference_data[~np.isnan(reference_data)]
        prod = production_data[~np.isnan(production_data)]

        # 1. PSI Calculation
        psi = self.calculate_psi(ref, prod)
        if psi >= self.psi_severe_threshold:
            status = "SEVERE_DRIFT"
        elif psi >= self.psi_moderate_threshold:
            status = "MODERATE_DRIFT"
        else:
            status = "STABLE"

        # 2. Kolmogorov-Smirnov two-sample test
        if len(ref) > 0 and len(prod) > 0:
            ks_res = stats.ks_2samp(ref, prod)
            ks_stat = float(ks_res.statistic)
            ks_pval = float(ks_res.pvalue)
            ks_drift = ks_pval < self.ks_alpha
        else:
            ks_stat, ks_pval, ks_drift = 0.0, 1.0, False

        return DriftStatus(
            feature_name=feature_name,
            psi_score=psi,
            psi_status=status,
            ks_statistic=ks_stat,
            ks_p_value=ks_pval,
            ks_drift_detected=ks_drift
        )

    def detect_concept_drift_cusum(
        self,
        residuals: np.ndarray,
        allowance_k: float = 0.5,
        decision_interval_h: float = 4.0
    ) -> CusumDriftResult:
        """
        Two-sided Cumulative Sum (CUSUM) control chart to detect shift in model forecast residuals or trading returns.
        Standardizes series and triggers alarm if cusum_pos or cusum_neg exceeds decision interval threshold H.
        """
        res = residuals[~np.isnan(residuals)]
        n = len(res)
        if n == 0:
            return CusumDriftResult(False, None, np.array([]), np.array([]), decision_interval_h)

        mean_res = np.mean(res)
        std_res = np.std(res) if np.std(res) > 0 else 1.0
        normalized = (res - mean_res) / std_res

        cusum_pos = np.zeros(n)
        cusum_neg = np.zeros(n)
        alarm_idx = None
        drift_detected = False

        for i in range(1, n):
            cusum_pos[i] = max(0.0, cusum_pos[i - 1] + normalized[i] - allowance_k)
            cusum_neg[i] = max(0.0, cusum_neg[i - 1] - normalized[i] - allowance_k)

            if (cusum_pos[i] > decision_interval_h or cusum_neg[i] > decision_interval_h) and not drift_detected:
                drift_detected = True
                alarm_idx = i

        return CusumDriftResult(
            drift_detected=drift_detected,
            alarm_index=alarm_idx,
            cusum_pos=cusum_pos,
            cusum_neg=cusum_neg,
            threshold=decision_interval_h
        )

    def generate_full_report(
        self,
        reference_df: pd.DataFrame,
        production_df: pd.DataFrame,
        features: List[str]
    ) -> pd.DataFrame:
        """
        Produces a consolidated tabular drift report across all specified features.
        """
        records = []
        for feat in features:
            if feat in reference_df.columns and feat in production_df.columns:
                res = self.test_feature_drift(
                    feat,
                    reference_df[feat].to_numpy(dtype=np.float64),
                    production_df[feat].to_numpy(dtype=np.float64)
                )
                records.append({
                    "Feature": feat,
                    "PSI": round(res.psi_score, 4),
                    "PSI Status": res.psi_status,
                    "KS Stat": round(res.ks_statistic, 4),
                    "KS P-Value": round(res.ks_p_value, 5),
                    "KS Drift": res.ks_drift_detected
                })
        return pd.DataFrame(records)
