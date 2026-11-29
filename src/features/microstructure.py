"""
src/features/microstructure.py
Institutional Microstructure, Smart Money Concept (SMC), and Market Mood Extractor.
High-efficiency volatility, fair value gaps, liquidity sweeps, and causal regime classification.
"""

import numpy as np
import pandas as pd


class MicrostructureFeatureEngine:
    """
    Computes high-value predictive features for Crypto, Forex, and Indices:
    - Garman-Klass High-Efficiency Volatility
    - Parkinson Volatility
    - Rogers-Satchell Volatility
    - Volatility Compression Ratio (ATR short / ATR long)
    - Fair Value Gaps (Bullish & Bearish FVGs)
    - Liquidity Sweeps / Stop Hunts
    - Causal Market Regime ('TRENDING_UP', 'TRENDING_DOWN', 'VOLATILE', 'QUIET', 'RANGING')
    """

    @staticmethod
    def calculate_garman_klass_volatility(df: pd.DataFrame, window: int = 14) -> pd.Series:
        log_hl = np.log(df["high"] / df["low"]) ** 2
        log_co = np.log(df["close"] / df["open"]) ** 2
        rs = 0.5 * log_hl - (2 * np.log(2) - 1) * log_co
        rolling_mean = rs.rolling(window=window).mean()
        gk_vol = np.sqrt(np.maximum(rolling_mean, 0.0))
        return gk_vol.rename(f"gk_vol_{window}")

    @staticmethod
    def calculate_parkinson_volatility(df: pd.DataFrame, window: int = 14) -> pd.Series:
        log_hl = np.log(df["high"] / df["low"]) ** 2
        rolling_mean = log_hl.rolling(window=window).mean()
        parkinson = np.sqrt(np.maximum((1.0 / (4.0 * np.log(2))) * rolling_mean, 0.0))
        return parkinson.rename(f"parkinson_vol_{window}")

    @staticmethod
    def calculate_rogers_satchell_volatility(df: pd.DataFrame, window: int = 14) -> pd.Series:
        log_ho = np.log(df["high"] / df["open"])
        log_hc = np.log(df["high"] / df["close"])
        log_lo = np.log(df["low"] / df["open"])
        log_lc = np.log(df["low"] / df["close"])
        rs = log_ho * log_hc + log_lo * log_lc
        rolling_mean = rs.rolling(window=window).mean()
        rs_vol = np.sqrt(np.maximum(rolling_mean, 0.0))
        return rs_vol.rename(f"rs_vol_{window}")

    @staticmethod
    def calculate_volatility_compression(
        df: pd.DataFrame, short_window: int = 14, long_window: int = 100
    ) -> pd.Series:
        tr = np.maximum(
            df["high"] - df["low"],
            np.maximum(
                (df["high"] - df["close"].shift(1)).abs(),
                (df["low"] - df["close"].shift(1)).abs(),
            ),
        )
        atr_short = tr.rolling(window=short_window).mean()
        atr_long = tr.rolling(window=long_window).mean()
        compression = atr_short / (atr_long + 1e-8)
        return compression.rename(f"vol_compression_{short_window}_{long_window}")

    @staticmethod
    def detect_fair_value_gaps(df: pd.DataFrame, min_gap_pct: float = 0.001) -> pd.DataFrame:
        high_2 = df["high"].shift(2)
        low_2 = df["low"].shift(2)

        bullish_gap = (df["low"] - high_2) / df["close"]
        bearish_gap = (low_2 - df["high"]) / df["close"]

        fvg_bull = np.where(bullish_gap > min_gap_pct, bullish_gap, 0.0)
        fvg_bear = np.where(bearish_gap > min_gap_pct, bearish_gap, 0.0)

        return pd.DataFrame(
            {"fvg_bullish": fvg_bull, "fvg_bearish": fvg_bear}, index=df.index
        )

    @staticmethod
    def detect_liquidity_sweeps(df: pd.DataFrame, lookback: int = 20) -> pd.DataFrame:
        prior_lows = df["low"].shift(1).rolling(window=lookback).min()
        prior_highs = df["high"].shift(1).rolling(window=lookback).max()

        bullish_sweep = (df["low"] < prior_lows) & (df["close"] > prior_lows)
        bearish_sweep = (df["high"] > prior_highs) & (df["close"] < prior_highs)

        sweep_bull_magnitude = np.where(
            bullish_sweep, (prior_lows - df["low"]) / df["close"], 0.0
        )
        sweep_bear_magnitude = np.where(
            bearish_sweep, (df["high"] - prior_highs) / df["close"], 0.0
        )

        return pd.DataFrame(
            {"sweep_bullish": sweep_bull_magnitude, "sweep_bearish": sweep_bear_magnitude},
            index=df.index,
        )

    @classmethod
    def classify_market_regime(
        cls,
        df: pd.DataFrame,
        vol_compression: pd.Series | None = None,
        gk_vol: pd.Series | None = None,
    ) -> pd.Series:
        """
        Strictly causal classification of each bar's market state ("Market Mood"):
        - VOLATILE: short/long volatility ratio > 1.35 or GK vol in top 15% of trailing 500 bars
        - QUIET: volatility compression < 0.70 (squeeze / coiled spring)
        - TRENDING_UP: close > EMA20 > SMA50 with 24-bar drift > +1.5 * 14-bar GK vol
        - TRENDING_DOWN: close < EMA20 < SMA50 with 24-bar drift < -1.5 * 14-bar GK vol
        - RANGING: all other normal choppy/sideways conditions
        """
        if vol_compression is None:
            vol_compression = cls.calculate_volatility_compression(df, 14, 100)
        if gk_vol is None:
            gk_vol = cls.calculate_garman_klass_volatility(df, 14)

        close = df["close"]
        ema_20 = close.ewm(span=20, adjust=False).mean()
        sma_50 = close.rolling(window=50).mean()
        ret_24 = close.pct_change(24)
        rolling_vol_q85 = gk_vol.rolling(window=500, min_periods=50).quantile(0.85)

        is_volatile = (vol_compression > 1.35) | (gk_vol > rolling_vol_q85)
        is_quiet = (~is_volatile) & (vol_compression < 0.70)
        trend_thresh = 1.5 * gk_vol * np.sqrt(24.0)
        is_trend_up = (~is_volatile) & (~is_quiet) & (close > ema_20) & (ema_20 > sma_50) & (ret_24 > trend_thresh)
        is_trend_down = (~is_volatile) & (~is_quiet) & (close < ema_20) & (ema_20 < sma_50) & (ret_24 < -trend_thresh)

        regime = np.select(
            [is_volatile, is_quiet, is_trend_up, is_trend_down],
            ["VOLATILE", "QUIET", "TRENDING_UP", "TRENDING_DOWN"],
            default="RANGING",
        )
        return pd.Series(regime, index=df.index, name="market_regime")

    @classmethod
    def compute_all(cls, df: pd.DataFrame) -> pd.DataFrame:
        """Compute all microstructure, SMC, and market-mood columns on an OHLCV DataFrame."""
        gk = cls.calculate_garman_klass_volatility(df, window=14)
        pk = cls.calculate_parkinson_volatility(df, window=14)
        rs = cls.calculate_rogers_satchell_volatility(df, window=14)
        vc = cls.calculate_volatility_compression(df, short_window=14, long_window=100)
        fvg = cls.detect_fair_value_gaps(df)
        sweeps = cls.detect_liquidity_sweeps(df)
        regime = cls.classify_market_regime(df, vol_compression=vc, gk_vol=gk)

        return pd.concat([gk, pk, rs, vc, fvg, sweeps, regime], axis=1)
