"""
src/models/meta_filter.py
AI Meta-Labeling Gatekeeper & Trade Outcome Simulator.

Acts as the "bouncer" between candidate strategy/TradingView setups and live execution:
1. Simulates realistic intra-bar TP / SL / Break-Even / Timeout outcomes net of spread & fees.
2. Extracts strictly causal market mood, volatility, microstructure, and setup geometry features.
3. Trains a shallow regularized LightGBM Classifier (win probability) + Regressor (expected net R)
   with quantile selectivity (`selectivity_quantile=0.90` -> Top 10% A+ Prop Mode).
4. Approves or blocks setups and computes a bounded risk multiplier (0.60x - 1.25x base risk).
"""

from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional
import joblib
import lightgbm as lgb
import numpy as np
import pandas as pd

from src.config import is_tradfi_symbol
from src.strategies.setups import STRATEGY_IDS, TradeSetup


REGIME_IDS: Dict[str, int] = {
    "RANGING": 0,
    "QUIET": 1,
    "VOLATILE": 2,
    "TRENDING_UP": 3,
    "TRENDING_DOWN": 4,
}

_DF_NUM_COLS: List[str] = [
    "atr_pct",
    "gk_vol_14",
    "parkinson_vol_14",
    "rs_vol_14",
    "vol_compression_14_100",
    "rsi_14",
    "dist_sma_20",
    "dist_sma_50",
    "dist_ema_20",
    "ret_1h",
    "ret_4h",
    "ret_24h",
    "vol_change_24h",
    "log_close_fracdiff_0.40",
    "fvg_bullish",
    "fvg_bearish",
    "sweep_bullish",
    "sweep_bearish",
]


@dataclass
class MetaFilterDecision:
    approved: bool
    win_probability: float
    expected_r: float
    risk_multiplier: float
    reason: str


@dataclass
class SimulatedTradeOutcome:
    setup: TradeSetup
    exit_bar_index: int
    exit_price: float
    outcome_type: str  # 'TP', 'SL', 'BE', 'TIMEOUT'
    gross_r: float
    net_r: float
    net_return_pct: float
    meta_label: int  # 1 if net_r > 0 else 0


def simulate_setup_outcomes(
    df: pd.DataFrame,
    setups: List[TradeSetup],
    max_hold_bars: int = 48,
    round_trip_cost_pct: float = 0.0008,
    move_sl_to_be_at_r: Optional[float] = 1.5,
) -> List[SimulatedTradeOutcome]:
    """
    Path-dependent intra-bar trade simulator matching the live execution bot's rules:
    - Checks intra-bar High/Low against SL and TP on bars [entry_idx + 1 .. entry_idx + max_hold_bars]
    - Conservative tie-break: if both SL and TP are touched in the same bar, SL wins
    - Optional +1.5R Break-Even protection (moves SL above entry once reached)
    - Deducts `round_trip_cost_pct` (fees + spread) from realized return and R-multiple
    """
    highs = df["high"].to_numpy(dtype=np.float64)
    lows = df["low"].to_numpy(dtype=np.float64)
    closes = df["close"].to_numpy(dtype=np.float64)
    n_bars = len(df)

    outcomes: List[SimulatedTradeOutcome] = []
    for setup in setups:
        idx = setup.bar_index
        if idx + 1 >= n_bars:
            continue
        end_idx = min(idx + max_hold_bars, n_bars - 1)
        if end_idx <= idx:
            continue

        side = setup.side
        entry = setup.entry_price
        sl_dist = setup.stop_distance
        if sl_dist <= 0 or entry <= 0:
            continue

        current_sl = setup.sl_price
        tp = setup.tp_price
        be_triggered = False
        be_trigger_price = entry + side * (move_sl_to_be_at_r * sl_dist) if move_sl_to_be_at_r else None

        exit_idx = end_idx
        exit_px = float(closes[end_idx])
        outcome_type = "TIMEOUT"

        for step in range(idx + 1, end_idx + 1):
            bh = float(highs[step])
            bl = float(lows[step])

            if side == 1:
                hit_sl = bl <= current_sl
                hit_tp = bh >= tp
            else:
                hit_sl = bh >= current_sl
                hit_tp = bl <= tp

            if hit_sl:
                exit_idx = step
                exit_px = current_sl
                outcome_type = "BE" if be_triggered else "SL"
                break
            elif hit_tp:
                exit_idx = step
                exit_px = tp
                outcome_type = "TP"
                break

            if not be_triggered and be_trigger_price is not None:
                reached_be = (bh >= be_trigger_price) if side == 1 else (bl <= be_trigger_price)
                if reached_be:
                    be_triggered = True
                    current_sl = entry * (1.0 + side * round_trip_cost_pct)

        gross_ret_pct = side * (exit_px - entry) / entry
        net_ret_pct = gross_ret_pct - round_trip_cost_pct
        risk_pct = sl_dist / entry
        gross_r = gross_ret_pct / risk_pct
        net_r = net_ret_pct / risk_pct
        meta_label = 1 if net_r > 0.0 else 0

        outcomes.append(
            SimulatedTradeOutcome(
                setup=setup,
                exit_bar_index=exit_idx,
                exit_price=exit_px,
                outcome_type=outcome_type,
                gross_r=float(gross_r),
                net_r=float(net_r),
                net_return_pct=float(net_ret_pct),
                meta_label=meta_label,
            )
        )
    return outcomes


def extract_setup_features_batch(df: pd.DataFrame, setups: List[TradeSetup]) -> np.ndarray:
    """Fast vectorized extraction of 25-column causal feature matrix for a list of setups."""
    if not setups:
        return np.empty((0, 25), dtype=np.float64)

    indices = np.asarray([s.bar_index for s in setups], dtype=np.int64)
    n = len(setups)
    base_cols = []
    for col in _DF_NUM_COLS:
        if col in df.columns:
            base_cols.append(df[col].to_numpy(dtype=np.float64)[indices])
        else:
            default_v = 50.0 if col == "rsi_14" else (1.0 if "compression" in col else 0.0)
            base_cols.append(np.full(n, default_v, dtype=np.float64))

    sides = np.asarray([float(s.side) for s in setups], dtype=np.float64)
    sl_atrs = np.asarray([float(s.sl_dist_atr) for s in setups], dtype=np.float64)
    rrs = np.asarray([float(s.rr_ratio) for s in setups], dtype=np.float64)
    regimes = np.asarray([float(REGIME_IDS.get(s.market_regime, 0)) for s in setups], dtype=np.float64)
    strats = np.asarray([float(STRATEGY_IDS.get(s.strategy, 3)) for s in setups], dtype=np.float64)
    hours = np.asarray(
        [s.timestamp.hour if hasattr(s.timestamp, "hour") else pd.Timestamp(s.timestamp).hour for s in setups],
        dtype=np.float64,
    )
    angles = 2.0 * np.pi * (hours / 24.0)

    mat = np.column_stack(base_cols + [sides, sl_atrs, rrs, regimes, strats, np.sin(angles), np.cos(angles)])
    return np.nan_to_num(mat, nan=0.0, posinf=0.0, neginf=0.0)


def extract_setup_feature_row(df: pd.DataFrame, setup: TradeSetup) -> np.ndarray:
    return extract_setup_features_batch(df, [setup])[0]


class MetaLabelingGatekeeper:
    """
    Dual LightGBM AI Gatekeeper (Win-Probability Classifier + Direct Expected-R Regressor).
    In A+ Prop Mode (`selectivity_quantile=0.90`), approves only the top 10% highest-EV setups.
    """

    def __init__(
        self,
        min_expected_r: float = 0.02,
        min_win_prob: float = 0.34,
        selectivity_quantile: float = 0.90,
        round_trip_cost_pct: float = 0.0008,
    ):
        self.min_expected_r = min_expected_r
        self.min_win_prob = min_win_prob
        self.selectivity_quantile = selectivity_quantile
        self.round_trip_cost_pct = round_trip_cost_pct
        self.model: Optional[lgb.LGBMClassifier] = None
        self.r_regressor: Optional[lgb.LGBMRegressor] = None
        self.r_cutoff: float = min_expected_r
        self.is_fitted: bool = False

    def fit(
        self,
        X: np.ndarray,
        y: np.ndarray,
        net_r_values: Optional[np.ndarray] = None,
    ) -> "MetaLabelingGatekeeper":
        if len(X) < 30 or len(set(y)) < 2:
            raise ValueError(f"Insufficient training samples ({len(X)}) or single class for MetaFilter.")

        min_leaf = max(10, min(60, len(X) // 12))
        self.model = lgb.LGBMClassifier(
            n_estimators=80,
            learning_rate=0.03,
            max_depth=3,
            num_leaves=7,
            min_child_samples=min_leaf,
            subsample=0.8,
            subsample_freq=1,
            colsample_bytree=0.8,
            reg_lambda=2.0,
            random_state=42,
            verbose=-1,
        )
        self.model.fit(X, y)

        if net_r_values is not None and len(net_r_values) == len(X):
            self.r_regressor = lgb.LGBMRegressor(
                n_estimators=80,
                learning_rate=0.03,
                max_depth=3,
                num_leaves=7,
                min_child_samples=min_leaf,
                subsample=0.8,
                subsample_freq=1,
                colsample_bytree=0.8,
                reg_lambda=2.0,
                random_state=42,
                verbose=-1,
            )
            self.r_regressor.fit(X, net_r_values)
            train_r_preds = self.r_regressor.predict(X)
            self.r_cutoff = max(
                self.min_expected_r,
                float(np.quantile(train_r_preds, self.selectivity_quantile)),
            )
        else:
            self.r_regressor = None
            self.r_cutoff = self.min_expected_r

        self.is_fitted = True
        return self

    def fit_from_outcomes(
        self, df: pd.DataFrame, outcomes: List[SimulatedTradeOutcome]
    ) -> "MetaLabelingGatekeeper":
        X = extract_setup_features_batch(df, [o.setup for o in outcomes])
        y = np.asarray([o.meta_label for o in outcomes], dtype=np.int32)
        net_r = np.asarray([o.net_r for o in outcomes], dtype=np.float64)
        return self.fit(X, y, net_r_values=net_r)

    def predict_win_proba(self, X: np.ndarray) -> np.ndarray:
        if not self.is_fitted or self.model is None:
            raise RuntimeError("MetaLabelingGatekeeper must be fitted before calling predict_win_proba.")
        return self.model.predict_proba(np.atleast_2d(X))[:, 1]

    def evaluate_feature_vector(
        self, feat: np.ndarray, rr_ratio: float = 2.4, stop_pct: float = 0.012
    ) -> MetaFilterDecision:
        fee_r_drag = self.round_trip_cost_pct / max(stop_pct, 1e-6)
        X_row = np.atleast_2d(feat)
        win_prob = float(self.predict_win_proba(X_row)[0])

        if self.r_regressor is not None:
            expected_r = float(self.r_regressor.predict(X_row)[0])
            threshold = self.r_cutoff
        else:
            net_win_r = max(rr_ratio - fee_r_drag, 0.1)
            net_loss_r = 1.0 + fee_r_drag
            expected_r = win_prob * net_win_r - (1.0 - win_prob) * net_loss_r
            threshold = self.min_expected_r

        if expected_r < threshold or win_prob < self.min_win_prob:
            return MetaFilterDecision(
                approved=False,
                win_probability=round(win_prob, 4),
                expected_r=round(expected_r, 4),
                risk_multiplier=0.0,
                reason=(
                    f"AI Meta-Filter BLOCKED: win_prob={win_prob*100:.1f}%, "
                    f"E[R]={expected_r:+.3f}R < A+ cutoff ({threshold:+.3f}R)"
                ),
            )

        excess_ev = max(0.0, expected_r - threshold)
        risk_mult = float(np.clip(0.80 + 1.50 * excess_ev, 0.60, 1.25))
        return MetaFilterDecision(
            approved=True,
            win_probability=round(win_prob, 4),
            expected_r=round(expected_r, 4),
            risk_multiplier=round(risk_mult, 3),
            reason=(
                f"AI Meta-Filter A+ APPROVED: win_prob={win_prob*100:.1f}%, "
                f"E[R]={expected_r:+.3f}R, risk_scale={risk_mult:.2f}x"
            ),
        )

    def evaluate_setup(self, df: pd.DataFrame, setup: TradeSetup) -> MetaFilterDecision:
        if not self.is_fitted or self.model is None:
            if setup.market_regime == "RANGING" and setup.strategy == "vol_squeeze_breakout":
                return MetaFilterDecision(
                    approved=False,
                    win_probability=0.30,
                    expected_r=-0.10,
                    risk_multiplier=0.0,
                    reason="Heuristic filter blocked breakout inside choppy RANGING regime",
                )
            return MetaFilterDecision(
                approved=True,
                win_probability=0.42,
                expected_r=0.15,
                risk_multiplier=1.0,
                reason="Heuristic mode approved setup (ML model not yet trained)",
            )

        feat = extract_setup_feature_row(df, setup)
        stop_pct = setup.stop_distance / max(setup.entry_price, 1e-9)
        return self.evaluate_feature_vector(feat, rr_ratio=setup.rr_ratio, stop_pct=stop_pct)

    def save(self, path: str | Path) -> None:
        target = Path(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        joblib.dump(
            {
                "model": self.model,
                "r_regressor": self.r_regressor,
                "r_cutoff": self.r_cutoff,
                "min_expected_r": self.min_expected_r,
                "min_win_prob": self.min_win_prob,
                "selectivity_quantile": self.selectivity_quantile,
                "round_trip_cost_pct": self.round_trip_cost_pct,
                "is_fitted": self.is_fitted,
            },
            target,
        )

    @classmethod
    def load(cls, path: str | Path) -> "MetaLabelingGatekeeper":
        payload = joblib.load(Path(path))
        obj = cls(
            min_expected_r=payload["min_expected_r"],
            min_win_prob=payload["min_win_prob"],
            selectivity_quantile=payload.get("selectivity_quantile", 0.90),
            round_trip_cost_pct=payload["round_trip_cost_pct"],
        )
        obj.model = payload["model"]
        obj.r_regressor = payload.get("r_regressor")
        obj.r_cutoff = payload.get("r_cutoff", obj.min_expected_r)
        obj.is_fitted = payload["is_fitted"]
        return obj


class MultiAssetGatekeeperRouter:
    """
    Routes Crypto setups (`BTC/USDT`, `ETH/USDT`, `SOL/USDT`) and TradFi Prop setups
    (`XAUUSD`, `EURUSD`, `NAS100`) to their respective calibrated AI Meta-Filter models.
    """

    def __init__(
        self,
        crypto_gatekeeper: Optional[MetaLabelingGatekeeper] = None,
        tradfi_gatekeeper: Optional[MetaLabelingGatekeeper] = None,
    ):
        self.crypto_gatekeeper = crypto_gatekeeper or MetaLabelingGatekeeper(round_trip_cost_pct=0.0008)
        self.tradfi_gatekeeper = tradfi_gatekeeper or MetaLabelingGatekeeper(round_trip_cost_pct=0.0002)

    @property
    def is_fitted(self) -> bool:
        return self.crypto_gatekeeper.is_fitted or self.tradfi_gatekeeper.is_fitted

    def get_for_symbol(self, symbol: str) -> MetaLabelingGatekeeper:
        if is_tradfi_symbol(symbol):
            return self.tradfi_gatekeeper if self.tradfi_gatekeeper.is_fitted else self.crypto_gatekeeper
        return self.crypto_gatekeeper if self.crypto_gatekeeper.is_fitted else self.tradfi_gatekeeper

    def evaluate_setup(self, df: pd.DataFrame, setup: TradeSetup) -> MetaFilterDecision:
        return self.get_for_symbol(setup.symbol).evaluate_setup(df, setup)
