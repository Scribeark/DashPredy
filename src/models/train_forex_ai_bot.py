"""
src/models/train_forex_ai_bot.py

DashPredy Institutional Forex AI Meta-Gatekeeper:
Training, Purged Rolling Walk-Forward Out-of-Sample Validation,
BEFORE vs AFTER Benchmarking, and Zero-Dependency Portable Export.

Pipeline Summary:
1. Real Multi-Timeframe Historical Forex OHLCV Datasets:
   - 9 major G10 FX pairs: EURUSD, GBPUSD, USDJPY, AUDUSD, USDCAD, USDCHF, EURGBP, EURJPY, GBPJPY
   - Timeframes: 15m (~59 days), 1h (~2.8 years), 4h (~2.8 years, strictly causal) + causal 1D HTF
2. 26 Strictly Causal, Scale-Invariant Institutional FX Features:
   - Multi-timeframe trend & structure alignment (EMA stack, EMA20 dist, HTF & Daily 20d trend/distance)
   - Regime persistence & chop detection (Lo-MacKinlay Variance Ratio VR4, lag-1 autocorrelation,
     Wilder ADX14, DI spread, ATR14/50 ratio, Bollinger squeeze, Kaufman Efficiency Ratio)
   - Session killzones & Asian range structure (London/NY session flag, completed Asian range position)
   - Momentum & microstructure (RSI14, 24-bar VWAP/mean z-score, candle body-to-range impulse)
   - Cross-pair macro strength (7-Currency Relative Strength Matrix 24h & 120h + Synthetic USD Basket)
   - Execution friction (spread-to-SL drag ratio)
   - Causal online regime rotation (strictly completed 90-day trailing engine & Trend-vs-MR style spread)
3. 5 Complementary Institutional FX Primary Strategy Engines:
   - `london_ny_killzone_orb`: London/NY Session Opening Range Breakout (Trend/Expansion)
   - `asia_range_sweep`: Overextension / Session Exhaustion Reversal (Mean Reversion)
   - `mtf_ema20_pullback`: Daily-Aligned + ADX-Filtered EMA20 Structure Pullback (Trend)
   - `smc_liq_sweep_bos`: 20-Bar Liquidity Pool Sweep + Rejection (SMC Mean Reversion)
   - `vol_squeeze_breakout`: Daily-Aligned Volatility Squeeze Impulse Breakout (Expansion)
4. Strictly Purged Rolling Walk-Forward Validation (18 OOS folds, 192h purge > 168h max hold):
   - Realistic FX transaction costs: 1.2 pips round-trip spread/slippage (2.5 pips in rollover blackout)
   - Conservative intra-bar tie-breaking (SL wins if both SL and TP touched in same bar)
   - Dual-Head Calibrated Ensemble (55% L2 Logistic Regression + 45% Shallow Regularized LightGBM)
     with exponential time-decay weighting (60-day half-life) for live FX regime adaptation
   - Evaluates BOTH:
     (a) Full TP (2.5R) target
     (b) 30% Peak-TP Profit Capture (+0.75R early profit capture rule matching DashPredy)
     (c) 30% Peak-TP Partial-Lock Hybrid (50% @ +0.75R + BE + 50% runner @ 2.5R)
5. Benchmarks:
   - BEFORE: Current Unfiltered 1H Retail Bots (tight stops, no HTF/ADX/session/correlation/AI filter)
   - INTERMEDIATE: Refined 4H Institutional Engines + Structural Hygiene Only (NO AI gatekeeper)
   - AFTER: Refined Institutional FX Bot + Forex AI Meta-Gatekeeper (Standard, High-Conviction, A+ Prop)
   - Plus zero-leakage 15m Multi-Timeframe transfer verification!
6. Exports & Verifies Bit-Exact Parity (< 1e-6):
   - `models/forex_ai_gatekeeper_v1.joblib` (Python ML model artifact)
   - `models/forex_ai_weights.json` (Zero-dependency portable linear + compact GBDT JSON for <1ms Next.js runtime)
"""

from __future__ import annotations

import heapq
import json
import logging
import math
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import joblib
import lightgbm as lgb
import numpy as np
import pandas as pd
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, roc_auc_score
from sklearn.preprocessing import StandardScaler

from src.config import DATA_RAW_DIR, MODELS_DIR
from src.data.forex_collector import FOREX_MAJOR_SYMBOLS, ForexDataCollector

logging.basicConfig(
    level=logging.INFO, format="%(asctime)s [ForexAI] %(levelname)s %(message)s"
)
logger = logging.getLogger("dashpredy.forex_ai")

FOREX_RAW_DIR: Path = DATA_RAW_DIR / "forex"

USD_EXPOSURE: Dict[str, float] = {
    "EURUSD": -1.0,
    "GBPUSD": -1.0,
    "AUDUSD": -1.0,
    "USDJPY": 1.0,
    "USDCAD": 1.0,
    "USDCHF": 1.0,
    "EURGBP": 0.0,
    "EURJPY": 0.0,
    "GBPJPY": 0.0,
}

USD_BASKET_PAIRS: List[str] = ["EURUSD", "GBPUSD", "USDJPY", "USDCHF", "AUDUSD", "USDCAD"]
CURRENCIES: List[str] = ["EUR", "GBP", "USD", "JPY", "AUD", "CAD", "CHF"]

ENGINE_NAMES: List[str] = [
    "london_ny_killzone_orb",
    "asia_range_sweep",
    "mtf_ema20_pullback",
    "smc_liq_sweep_bos",
    "vol_squeeze_breakout",
]

# Style sign: +1.0 = Trend / Breakout / Expansion, -1.0 = Mean Reversion / Liquidity Sweep
ENGINE_STYLE_SIGN: Dict[str, float] = {
    "london_ny_killzone_orb": 1.0,
    "asia_range_sweep": -1.0,
    "mtf_ema20_pullback": 1.0,
    "smc_liq_sweep_bos": -1.0,
    "vol_squeeze_breakout": 1.0,
}

FEATURE_NAMES: List[str] = [
    # MTF Trend & Structure (5)
    "ema_stack_dir",
    "dist_ema20_atr_dir",
    "htf_trend_align",
    "d1_trend_align",
    "d1_dist_ema_atr_dir",
    # Regime Persistence & Style Match (3)
    "vr4_style_match",
    "ac1_style_match",
    "engine_style_sign",
    # Volatility, ADX & Chop (7)
    "adx_14",
    "di_spread_dir",
    "atr_ratio_14_50",
    "bb_squeeze_ratio",
    "efficiency_ratio_10",
    "rsi_14_dir",
    "vwap_z_dir",
    # Microstructure & Macro Strength (4)
    "body_to_range_dir",
    "ccy_strength_24h_dir",
    "ccy_strength_120h_dir",
    "usd_basket_ret_24h_dir",
    # Execution Friction & Session Structure (3)
    "spread_to_sl_ratio",
    "is_london_ny_session",
    "asia_range_pos_dir",
    # Causal Online Regime Rotation (strictly completed 90d trades) (4)
    "eng_trailing_r_90d",
    "eng_trailing_p30_90d",
    "style_spread_r_90d",
    "style_spread_p30_90d",
]


def pip_size(symbol: str) -> float:
    return 0.01 if symbol.upper().endswith("JPY") else 0.0001


def round_trip_spread_price(symbol: str, hour_utc: int, base_pips: float = 1.2) -> float:
    """Realistic FX round-trip spread + slippage (1.2 pips standard, 2.5 pips in rollover blackout)."""
    pips = 2.5 if hour_utc in (21, 22, 23) else base_pips
    return pips * pip_size(symbol)


def ensure_forex_datasets(symbols: List[str] = FOREX_MAJOR_SYMBOLS) -> None:
    FOREX_RAW_DIR.mkdir(parents=True, exist_ok=True)
    missing = [
        s
        for s in symbols
        if not (FOREX_RAW_DIR / f"{s}_1h.parquet").exists()
        or not (FOREX_RAW_DIR / f"{s}_4h.parquet").exists()
        or not (FOREX_RAW_DIR / f"{s}_15m.parquet").exists()
    ]
    if missing:
        logger.info("Fetching missing multi-timeframe FX data for: %s", missing)
        collector = ForexDataCollector(raw_dir=FOREX_RAW_DIR, enable_db=False)
        collector.collect_forex_suite(missing, include_15m=True)


# ---------------------------------------------------------------------------
# Strictly Causal Technical, Regime & Cross-Pair Macro Feature Engineering
# ---------------------------------------------------------------------------

def _wilder_atr_adx(
    high: pd.Series, low: pd.Series, close: pd.Series, period: int = 14
) -> Tuple[pd.Series, pd.Series, pd.Series, pd.Series]:
    prev_close = close.shift(1)
    tr = pd.concat(
        [high - low, (high - prev_close).abs(), (low - prev_close).abs()], axis=1
    ).max(axis=1)

    alpha = 1.0 / period
    atr = tr.ewm(alpha=alpha, adjust=False, min_periods=period).mean()

    up_move = high - high.shift(1)
    down_move = low.shift(1) - low
    plus_dm = np.where((up_move > down_move) & (up_move > 0), up_move, 0.0)
    minus_dm = np.where((down_move > up_move) & (down_move > 0), down_move, 0.0)

    plus_di = (
        100.0
        * pd.Series(plus_dm, index=high.index)
        .ewm(alpha=alpha, adjust=False, min_periods=period)
        .mean()
        / (atr + 1e-12)
    )
    minus_di = (
        100.0
        * pd.Series(minus_dm, index=high.index)
        .ewm(alpha=alpha, adjust=False, min_periods=period)
        .mean()
        / (atr + 1e-12)
    )

    dx = 100.0 * (plus_di - minus_di).abs() / (plus_di + minus_di + 1e-12)
    adx = dx.ewm(alpha=alpha, adjust=False, min_periods=period).mean()
    return atr, adx, plus_di, minus_di


def _wilder_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, adjust=False, min_periods=period).mean()
    rs = avg_gain / (avg_loss + 1e-12)
    return 100.0 - (100.0 / (1.0 + rs))


def build_macro_currency_panel(
    raw_1h_map: Dict[str, pd.DataFrame],
) -> Dict[str, pd.DataFrame]:
    """
    Strictly causal cross-pair macro panel on 1h UTC timestamps:
    - Synthetic USD Basket (DXY proxy): 4h & 24h returns across the 6 USD majors.
    - 7-Currency Relative Strength Matrix (EUR, GBP, USD, JPY, AUD, CAD, CHF):
      strength(BASE) - strength(QUOTE) over 24h and 120h (5 trading days).
    """
    panel = (
        pd.DataFrame(
            {
                sym: raw_1h_map[sym].set_index("timestamp")["close"].sort_index()
                for sym in FOREX_MAJOR_SYMBOLS
                if sym in raw_1h_map
            }
        )
        .sort_index()
        .ffill(limit=3)
    )

    r24_usd = [
        USD_EXPOSURE[sym] * panel[sym].pct_change(24)
        for sym in USD_BASKET_PAIRS
        if sym in panel.columns
    ]
    usd_ret_24h = pd.concat(r24_usd, axis=1).mean(axis=1).fillna(0.0)

    pair_ccy = {s: (s[:3], s[3:]) for s in panel.columns}

    def _strength_diff_df(horizon: int) -> pd.DataFrame:
        lr = np.log(panel / panel.shift(horizon))
        ccy_s = {}
        for c in CURRENCIES:
            terms = [
                lr[s] if b == c else -lr[s]
                for s, (b, q) in pair_ccy.items()
                if b == c or q == c
            ]
            ccy_s[c] = pd.concat(terms, axis=1).mean(axis=1)
        cs_df = pd.DataFrame(ccy_s)
        return pd.DataFrame(
            {s: (cs_df[b] - cs_df[q]).fillna(0.0) for s, (b, q) in pair_ccy.items()},
            index=panel.index,
        )

    cs24 = _strength_diff_df(24)
    cs120 = _strength_diff_df(120)

    return {
        sym: pd.DataFrame(
            {
                "timestamp": panel.index,
                "usd_ret_24h": usd_ret_24h.to_numpy(),
                "cs_24h": cs24[sym].to_numpy(),
                "cs_120h": cs120[sym].to_numpy(),
            }
        )
        for sym in panel.columns
    }


def _compute_causal_asian_range(df: pd.DataFrame) -> Tuple[np.ndarray, np.ndarray]:
    """Strictly causal completed Asian session (00:00-06:59 UTC) High & Low."""
    ts = pd.to_datetime(df["timestamp"], utc=True)
    hours = ts.dt.hour.to_numpy()
    dates = ts.dt.date.to_numpy()
    highs = df["high"].to_numpy(dtype=np.float64)
    lows = df["low"].to_numpy(dtype=np.float64)

    n = len(df)
    asia_hi = np.full(n, np.nan, dtype=np.float64)
    asia_lo = np.full(n, np.nan, dtype=np.float64)

    cur_day = None
    cur_hi = np.nan
    cur_lo = np.nan
    last_hi = np.nan
    last_lo = np.nan
    finalized = False

    for i in range(n):
        d = dates[i]
        h = hours[i]
        if d != cur_day:
            if not finalized and not np.isnan(cur_hi):
                last_hi, last_lo = cur_hi, cur_lo
            cur_day = d
            cur_hi, cur_lo = np.nan, np.nan
            finalized = False

        if h < 7:
            cur_hi = highs[i] if np.isnan(cur_hi) else max(cur_hi, highs[i])
            cur_lo = lows[i] if np.isnan(cur_lo) else min(cur_lo, lows[i])
            asia_hi[i], asia_lo[i] = last_hi, last_lo
        else:
            if not finalized and not np.isnan(cur_hi):
                last_hi, last_lo = cur_hi, cur_lo
                finalized = True
            asia_hi[i], asia_lo[i] = last_hi, last_lo

    return asia_hi, asia_lo


def compute_fx_features_frame(
    df_ltf: pd.DataFrame,
    df_htf: pd.DataFrame,
    macro_df: pd.DataFrame,
    symbol: str,
    ltf_minutes: int = 240,
    htf_minutes: int = 1440,
) -> pd.DataFrame:
    """
    Compute all strictly causal LTF + completed HTF + completed Daily/Macro indicators.
    Merges HTF & Macro strictly on `completed_close_ts <= ltf_close_ts` (0.0% lookahead).
    """
    df = df_ltf.sort_values("timestamp").reset_index(drop=True).copy()
    df["timestamp"] = pd.to_datetime(df["timestamp"], utc=True)

    htf = df_htf.sort_values("timestamp").reset_index(drop=True).copy()
    htf["timestamp"] = pd.to_datetime(htf["timestamp"], utc=True)
    htf["htf_ema20"] = htf["close"].ewm(span=20, adjust=False).mean()
    htf["htf_ema50"] = htf["close"].ewm(span=50, adjust=False).mean()
    d1_span = max(20, int(round((20 * 24 * 60) / htf_minutes)))
    htf["d1_ema20"] = htf["close"].ewm(span=d1_span, adjust=False).mean()
    htf_atr, _, _, _ = _wilder_atr_adx(htf["high"], htf["low"], htf["close"], period=14)
    htf["htf_atr14"] = htf_atr
    htf["htf_trend_sign"] = np.where(
        (htf["close"] > htf["htf_ema50"]) & (htf["htf_ema20"] > htf["htf_ema50"]),
        1.0,
        np.where(
            (htf["close"] < htf["htf_ema50"]) & (htf["htf_ema20"] < htf["htf_ema50"]),
            -1.0,
            0.0,
        ),
    )
    htf["d1_trend_sign"] = np.where(htf["close"] > htf["d1_ema20"], 1.0, -1.0)
    htf["bar_close_ts"] = htf["timestamp"] + pd.Timedelta(minutes=htf_minutes)

    df["bar_close_ts"] = df["timestamp"] + pd.Timedelta(minutes=ltf_minutes)
    df = pd.merge_asof(
        df.sort_values("bar_close_ts"),
        htf[
            [
                "bar_close_ts",
                "htf_ema20",
                "htf_ema50",
                "d1_ema20",
                "htf_atr14",
                "htf_trend_sign",
                "d1_trend_sign",
            ]
        ].sort_values("bar_close_ts"),
        on="bar_close_ts",
        direction="backward",
    )

    mac = macro_df.copy()
    mac["timestamp"] = pd.to_datetime(mac["timestamp"], utc=True)
    mac["mac_close_ts"] = mac["timestamp"] + pd.Timedelta(minutes=60)
    df = pd.merge_asof(
        df.sort_values("bar_close_ts"),
        mac[["mac_close_ts", "usd_ret_24h", "cs_24h", "cs_120h"]].sort_values("mac_close_ts"),
        left_on="bar_close_ts",
        right_on="mac_close_ts",
        direction="backward",
    ).drop(columns=["bar_close_ts", "mac_close_ts"])

    close = df["close"]
    high = df["high"]
    low = df["low"]
    open_ = df["open"]

    df["ema9"] = close.ewm(span=9, adjust=False).mean()
    df["ema20"] = close.ewm(span=20, adjust=False).mean()
    df["ema50"] = close.ewm(span=50, adjust=False).mean()

    atr14, adx14, plus_di, minus_di = _wilder_atr_adx(high, low, close, period=14)
    df["atr14"] = atr14
    df["atr50"] = atr14.rolling(50, min_periods=14).mean()
    df["adx14"] = adx14
    df["plus_di"] = plus_di
    df["minus_di"] = minus_di
    df["rsi14"] = _wilder_rsi(close, period=14)

    df["ema_stack_raw"] = np.where(
        (df["ema9"] > df["ema20"]) & (df["ema20"] > df["ema50"]),
        1.0,
        np.where((df["ema9"] < df["ema20"]) & (df["ema20"] < df["ema50"]), -1.0, 0.0),
    )
    df["dist_ema20_atr_raw"] = ((close - df["ema20"]) / (df["atr14"] + 1e-12)).clip(-4.0, 4.0)
    df["d1_dist_ema_atr_raw"] = ((close - df["d1_ema20"]) / (df["htf_atr14"] + 1e-12)).clip(-6.0, 6.0)

    # Regime persistence: Lo-MacKinlay Variance Ratio & lag-1 Autocorrelation
    lr1 = np.log(close / close.shift(1))
    lr4 = np.log(close / close.shift(4))
    df["vr4"] = (
        lr4.rolling(40, min_periods=20).var()
        / (4.0 * lr1.rolling(40, min_periods=20).var() + 1e-12)
    ).clip(0.3, 2.5).fillna(1.0)
    df["ac1"] = lr1.rolling(30, min_periods=15).corr(lr1.shift(1)).fillna(0.0).clip(-0.6, 0.6)

    # Volatility, Bollinger squeeze & Kaufman Efficiency Ratio
    df["atr_ratio_14_50"] = (df["atr14"] / (df["atr50"] + 1e-12)).clip(0.3, 3.0)
    bb_mid = close.rolling(20, min_periods=20).mean()
    bb_std = close.rolling(20, min_periods=20).std()
    bb_width = (4.0 * bb_std) / (bb_mid + 1e-12)
    bb_width_ma = bb_width.rolling(50, min_periods=20).mean()
    df["bb_squeeze_ratio"] = (bb_width / (bb_width_ma + 1e-12)).clip(0.2, 3.0)

    net_move_10 = (close - close.shift(10)).abs()
    path_len_10 = close.diff().abs().rolling(10, min_periods=10).sum()
    df["efficiency_ratio_10"] = (net_move_10 / (path_len_10 + 1e-12)).clip(0.0, 1.0)

    mean24 = close.rolling(24, min_periods=12).mean()
    std24 = close.rolling(24, min_periods=12).std()
    df["vwap_z_raw"] = ((close - mean24) / (std24 + 1e-12)).clip(-3.5, 3.5)

    bar_range = (high - low).clip(lower=1e-12)
    df["body_to_range_raw"] = (close - open_) / bar_range

    hours = df["timestamp"].dt.hour.to_numpy(dtype=np.int32)
    df["hour_utc"] = hours

    asia_hi, asia_lo = _compute_causal_asian_range(df)
    df["asia_high"] = asia_hi
    df["asia_low"] = asia_lo
    asia_mid = 0.5 * (asia_hi + asia_lo)
    asia_span = np.maximum(asia_hi - asia_lo, df["atr14"].to_numpy() * 0.5)
    df["asia_range_pos_raw"] = np.clip(
        (close.to_numpy() - asia_mid) / np.maximum(asia_span, 1e-9), -3.0, 3.0
    )

    usd_exp = USD_EXPOSURE.get(symbol.upper(), 0.0)
    df["usd_projected_24h"] = usd_exp * df["usd_ret_24h"].fillna(0.0)

    # Prior shifted range levels for strategies
    df["prev6_high"] = high.shift(1).rolling(6, min_periods=6).max()
    df["prev6_low"] = low.shift(1).rolling(6, min_periods=6).min()
    df["prev16_high"] = high.shift(1).rolling(16, min_periods=16).max()
    df["prev16_low"] = low.shift(1).rolling(16, min_periods=16).min()
    df["prev20_high"] = high.shift(1).rolling(20, min_periods=20).max()
    df["prev20_low"] = low.shift(1).rolling(20, min_periods=20).min()
    df["recent_bb_squeeze"] = df["bb_squeeze_ratio"].shift(1).rolling(3, min_periods=1).min()

    return df


# ---------------------------------------------------------------------------
# 5 Complementary Institutional FX Primary Strategy Engines
# ---------------------------------------------------------------------------

@dataclass
class ForexSetup:
    symbol: str
    bar_index: int
    timestamp: pd.Timestamp
    hour_utc: int
    side: int
    engine: str
    entry_price: float
    sl_price: float
    tp_full_price: float
    tp_peak30_price: float
    sl_dist: float
    atr14: float
    rr_full: float
    rr_peak30: float
    spread_price: float


def _cooldown_mask(mask: np.ndarray, cooldown: int) -> np.ndarray:
    out = np.zeros_like(mask, dtype=bool)
    next_ok = 0
    for i in range(len(mask)):
        if i >= next_ok and mask[i]:
            out[i] = True
            next_ok = i + cooldown
    return out


def scan_retail_unfiltered_1h(
    df: pd.DataFrame,
    symbol: str,
    rr_full: float = 2.5,
    rr_peak30: float = 0.75,
    cooldown_bars: int = 10,
    base_spread_pips: float = 1.2,
) -> List[ForexSetup]:
    """BEFORE Baseline: Current unfiltered 1h retail bot triggers (tight stops, no HTF/ADX/session filters)."""
    if len(df) < 120:
        return []
    n = len(df)
    c = df["close"].to_numpy(dtype=np.float64)
    o = df["open"].to_numpy(dtype=np.float64)
    h = df["high"].to_numpy(dtype=np.float64)
    l = df["low"].to_numpy(dtype=np.float64)
    atr = df["atr14"].to_numpy(dtype=np.float64)
    ema20 = df["ema20"].to_numpy(dtype=np.float64)
    ema50 = df["ema50"].to_numpy(dtype=np.float64)
    rsi = df["rsi14"].to_numpy(dtype=np.float64)
    hr = df["hour_utc"].to_numpy(dtype=np.int32)
    p6h, p6l = df["prev6_high"].to_numpy(), df["prev6_low"].to_numpy()
    p16h, p16l = df["prev16_high"].to_numpy(), df["prev16_low"].to_numpy()
    p20h, p20l = df["prev20_high"].to_numpy(), df["prev20_low"].to_numpy()
    ah, al = df["asia_high"].to_numpy(), df["asia_low"].to_numpy()
    sq = df["recent_bb_squeeze"].to_numpy()
    ts_list = df["timestamp"].tolist()
    p_sz = pip_size(symbol)
    valid = np.isfinite(atr) & (atr > 0) & (np.arange(n) >= 100)
    in_kz = ((hr >= 7) & (hr <= 10)) | ((hr >= 12) & (hr <= 16))

    specs = [
        ("london_ny_killzone_orb", _cooldown_mask(valid & in_kz & (c > p6h) & (c > o), cooldown_bars), _cooldown_mask(valid & in_kz & (c < p6l) & (c < o), cooldown_bars), 1.5),
        ("asia_range_sweep", _cooldown_mask(valid & np.isfinite(al) & (l < al) & (c > al), cooldown_bars), _cooldown_mask(valid & np.isfinite(ah) & (h > ah) & (c < ah), cooldown_bars), 1.35),
        ("mtf_ema20_pullback", _cooldown_mask(valid & (ema20 > ema50) & (np.abs(c - ema20) <= 0.65 * atr) & (c > o), cooldown_bars), _cooldown_mask(valid & (ema20 < ema50) & (np.abs(c - ema20) <= 0.65 * atr) & (c < o), cooldown_bars), 1.4),
        ("smc_liq_sweep_bos", _cooldown_mask(valid & (l < p20l) & (c > p20l) & (rsi < 65), cooldown_bars), _cooldown_mask(valid & (h > p20h) & (c < p20h) & (rsi > 35), cooldown_bars), 1.35),
        ("vol_squeeze_breakout", _cooldown_mask(valid & np.isfinite(sq) & (sq < 0.85) & (c > p16h), cooldown_bars), _cooldown_mask(valid & np.isfinite(sq) & (sq < 0.85) & (c < p16l), cooldown_bars), 1.5),
    ]

    setups: List[ForexSetup] = []
    for ename, lm, sm, mult in specs:
        for idx in np.flatnonzero(lm | sm):
            side = 1 if lm[idx] else -1
            entry = float(c[idx])
            sl_d = max(mult * float(atr[idx]), 6.0 * p_sz)
            setups.append(
                ForexSetup(
                    symbol=symbol,
                    bar_index=int(idx),
                    timestamp=pd.Timestamp(ts_list[idx]),
                    hour_utc=int(hr[idx]),
                    side=side,
                    engine=ename,
                    entry_price=entry,
                    sl_price=entry - side * sl_d,
                    tp_full_price=entry + side * sl_d * rr_full,
                    tp_peak30_price=entry + side * sl_d * rr_peak30,
                    sl_dist=sl_d,
                    atr14=float(atr[idx]),
                    rr_full=rr_full,
                    rr_peak30=rr_peak30,
                    spread_price=round_trip_spread_price(symbol, int(hr[idx]), base_spread_pips),
                )
            )
    setups.sort(key=lambda s: (s.bar_index, s.engine))
    return setups


def scan_institutional_fx_engines(
    df: pd.DataFrame,
    symbol: str,
    rr_full: float = 2.5,
    rr_peak30: float = 0.75,
    cooldown_bars: int = 4,
    min_sl_pips: float = 30.0,
    sl_atr_mult: float = 1.6,
    base_spread_pips: float = 1.2,
    block_rollover: bool = True,
) -> List[ForexSetup]:
    """
    AFTER Institutional 5-Engine FX Scanner (4H primary structure, also works on 15m/1h):
    1. London/NY Killzone Opening Range Breakout (`london_ny_killzone_orb`)
    2. Session Overextension / Exhaustion Reversal (`asia_range_sweep`)
    3. Daily-Aligned + ADX-Filtered MTF EMA20 Pullback (`mtf_ema20_pullback`)
    4. SMC 20-Bar Liquidity Pool Sweep + Rejection (`smc_liq_sweep_bos`)
    5. Daily-Aligned Volatility Squeeze Impulse Breakout (`vol_squeeze_breakout`)
    """
    if len(df) < 100:
        return []

    n = len(df)
    c = df["close"].to_numpy(dtype=np.float64)
    o = df["open"].to_numpy(dtype=np.float64)
    h = df["high"].to_numpy(dtype=np.float64)
    l = df["low"].to_numpy(dtype=np.float64)
    atr = df["atr14"].to_numpy(dtype=np.float64)
    hatr = df["htf_atr14"].to_numpy(dtype=np.float64)
    ema20 = df["ema20"].to_numpy(dtype=np.float64)
    ema50 = df["ema50"].to_numpy(dtype=np.float64)
    d1_sgn = df["d1_trend_sign"].to_numpy(dtype=np.float64)
    adx = df["adx14"].to_numpy(dtype=np.float64)
    body_r = df["body_to_range_raw"].to_numpy(dtype=np.float64)
    rsi = df["rsi14"].to_numpy(dtype=np.float64)
    vz = df["vwap_z_raw"].to_numpy(dtype=np.float64)
    hr = df["hour_utc"].to_numpy(dtype=np.int32)
    sq = df["recent_bb_squeeze"].to_numpy(dtype=np.float64)
    p6h, p6l = df["prev6_high"].to_numpy(), df["prev6_low"].to_numpy()
    p16h, p16l = df["prev16_high"].to_numpy(), df["prev16_low"].to_numpy()
    p20h, p20l = df["prev20_high"].to_numpy(), df["prev20_low"].to_numpy()
    ts_list = df["timestamp"].tolist()
    p_sz = pip_size(symbol)

    valid = np.isfinite(atr) & (atr > 0) & np.isfinite(hatr) & (hatr > 0) & (np.arange(n) >= 80)
    if block_rollover:
        valid = valid & ~((hr >= 21) & (hr <= 23))

    e1_l = _cooldown_mask(valid & (c > p6h) & (c > o) & (hr >= 4) & (hr <= 16), cooldown_bars)
    e1_s = _cooldown_mask(valid & (c < p6l) & (c < o) & (hr >= 4) & (hr <= 16), cooldown_bars)

    e2_l = _cooldown_mask(valid & (vz < -1.55) & (rsi < 38) & (c > o), cooldown_bars)
    e2_s = _cooldown_mask(valid & (vz > 1.55) & (rsi > 62) & (c < o), cooldown_bars)

    e3_l = _cooldown_mask(
        valid & (d1_sgn > 0) & (adx >= 18) & (ema20 > ema50) & (l <= ema20 + 0.25 * atr) & (c > ema20) & (c > o),
        cooldown_bars,
    )
    e3_s = _cooldown_mask(
        valid & (d1_sgn < 0) & (adx >= 18) & (ema20 < ema50) & (h >= ema20 - 0.25 * atr) & (c < ema20) & (c < o),
        cooldown_bars,
    )

    e4_l = _cooldown_mask(valid & (l < p20l) & (c > p20l) & (c > o), cooldown_bars)
    e4_s = _cooldown_mask(valid & (h > p20h) & (c < p20h) & (c < o), cooldown_bars)

    e5_l = _cooldown_mask(
        valid & (d1_sgn > 0) & np.isfinite(sq) & (sq < 0.85) & (c > p16h) & (body_r > 0.40),
        cooldown_bars,
    )
    e5_s = _cooldown_mask(
        valid & (d1_sgn < 0) & np.isfinite(sq) & (sq < 0.85) & (c < p16l) & (body_r < -0.40),
        cooldown_bars,
    )

    specs = [
        ("london_ny_killzone_orb", e1_l, e1_s),
        ("asia_range_sweep", e2_l, e2_s),
        ("mtf_ema20_pullback", e3_l, e3_s),
        ("smc_liq_sweep_bos", e4_l, e4_s),
        ("vol_squeeze_breakout", e5_l, e5_s),
    ]

    setups: List[ForexSetup] = []
    for ename, lm, sm in specs:
        for idx in np.flatnonzero(lm | sm):
            side = 1 if lm[idx] else -1
            entry = float(c[idx])
            sl_d = float(max(sl_atr_mult * atr[idx], min_sl_pips * p_sz))
            hr_i = int(hr[idx])
            setups.append(
                ForexSetup(
                    symbol=symbol,
                    bar_index=int(idx),
                    timestamp=pd.Timestamp(ts_list[idx]),
                    hour_utc=hr_i,
                    side=side,
                    engine=ename,
                    entry_price=entry,
                    sl_price=entry - side * sl_d,
                    tp_full_price=entry + side * sl_d * rr_full,
                    tp_peak30_price=entry + side * sl_d * rr_peak30,
                    sl_dist=sl_d,
                    atr14=float(atr[idx]),
                    rr_full=rr_full,
                    rr_peak30=rr_peak30,
                    spread_price=round_trip_spread_price(symbol, hr_i, base_spread_pips),
                )
            )
    setups.sort(key=lambda s: (s.bar_index, s.engine))
    return setups


# ---------------------------------------------------------------------------
# Realistic Intra-Bar Trade Simulator
# ---------------------------------------------------------------------------

@dataclass
class ForexTradeOutcome:
    setup: ForexSetup
    exit_idx_full: int
    exit_ts_full: pd.Timestamp
    net_r_full: float
    hit_tp_full: int
    exit_idx_peak30: int
    exit_ts_peak30: pd.Timestamp
    net_r_peak30: float
    hit_tp_peak30: int
    net_r_hybrid: float
    win_hybrid: int


def simulate_fx_outcomes(
    df: pd.DataFrame,
    setups: List[ForexSetup],
    max_hold_bars: int = 42,
    be_trigger_r_full: Optional[float] = None,
) -> List[ForexTradeOutcome]:
    """Conservative intra-bar FX simulator net of realistic 1.2-pip spread/slippage."""
    highs = df["high"].to_numpy(dtype=np.float64)
    lows = df["low"].to_numpy(dtype=np.float64)
    closes = df["close"].to_numpy(dtype=np.float64)
    ts_arr = df["timestamp"].tolist()
    n = len(df)

    outcomes: List[ForexTradeOutcome] = []
    for s in setups:
        idx = s.bar_index
        if idx + 1 >= n:
            continue
        end_idx = min(idx + max_hold_bars, n - 1)
        if end_idx <= idx:
            continue

        side = s.side
        entry = s.entry_price
        sl_dist = s.sl_dist
        cost_r = s.spread_price / max(sl_dist, 1e-12)

        # 1) Full TP (2.5R)
        cur_sl = s.sl_price
        tp_f = s.tp_full_price
        be_px = entry + side * (be_trigger_r_full * sl_dist) if be_trigger_r_full is not None else None
        be_armed = False
        exit_idx_f = end_idx
        exit_px_f = float(closes[end_idx])
        hit_tp_f = False

        for step in range(idx + 1, end_idx + 1):
            bh, bl = float(highs[step]), float(lows[step])
            hit_sl = (bl <= cur_sl) if side == 1 else (bh >= cur_sl)
            hit_tp = (bh >= tp_f) if side == 1 else (bl <= tp_f)
            if hit_sl:
                exit_idx_f, exit_px_f = step, cur_sl
                break
            if hit_tp:
                exit_idx_f, exit_px_f, hit_tp_f = step, tp_f, True
                break
            if be_px is not None and not be_armed:
                if (side == 1 and bh >= be_px) or (side == -1 and bl <= be_px):
                    be_armed = True
                    cur_sl = entry + side * s.spread_price

        net_r_f = side * (exit_px_f - entry) / sl_dist - cost_r

        # 2) 30% Peak-TP Profit Capture (+0.75R = 30% of 2.5R TP)
        tp_p = s.tp_peak30_price
        sl_p = s.sl_price
        exit_idx_p = end_idx
        exit_px_p = float(closes[end_idx])
        hit_p30 = False

        for step in range(idx + 1, end_idx + 1):
            bh, bl = float(highs[step]), float(lows[step])
            hit_sl = (bl <= sl_p) if side == 1 else (bh >= sl_p)
            hit_tp = (bh >= tp_p) if side == 1 else (bl <= tp_p)
            if hit_sl:
                exit_idx_p, exit_px_p = step, sl_p
                break
            if hit_tp:
                exit_idx_p, exit_px_p, hit_p30 = step, tp_p, True
                break

        net_r_p = side * (exit_px_p - entry) / sl_dist - cost_r

        # 3) 30% Peak-TP Partial-Lock Hybrid (50% @ +0.75R + BE + 50% runner @ 2.5R)
        if not hit_p30:
            net_r_h = net_r_p
        else:
            leg1_r = s.rr_peak30 - cost_r
            be_sl_h = entry + side * s.spread_price
            exit_px_h2 = float(closes[end_idx])
            for step in range(exit_idx_p + 1, end_idx + 1):
                bh, bl = float(highs[step]), float(lows[step])
                hit_sl2 = (bl <= be_sl_h) if side == 1 else (bh >= be_sl_h)
                hit_tp2 = (bh >= tp_f) if side == 1 else (bl <= tp_f)
                if hit_sl2:
                    exit_px_h2 = be_sl_h
                    break
                if hit_tp2:
                    exit_px_h2 = tp_f
                    break
            leg2_r = side * (exit_px_h2 - entry) / sl_dist - cost_r
            net_r_h = 0.5 * leg1_r + 0.5 * leg2_r

        outcomes.append(
            ForexTradeOutcome(
                setup=s,
                exit_idx_full=exit_idx_f,
                exit_ts_full=pd.Timestamp(ts_arr[exit_idx_f]),
                net_r_full=float(net_r_f),
                hit_tp_full=1 if (hit_tp_f or net_r_f >= 0.50) else 0,
                exit_idx_peak30=exit_idx_p,
                exit_ts_peak30=pd.Timestamp(ts_arr[exit_idx_p]),
                net_r_peak30=float(net_r_p),
                hit_tp_peak30=1 if (hit_p30 or net_r_p >= 0.40) else 0,
                net_r_hybrid=float(net_r_h),
                win_hybrid=1 if net_r_h > 0.0 else 0,
            )
        )
    return outcomes


# ---------------------------------------------------------------------------
# Feature Extraction + Strictly Causal 90-Day Online Regime State
# ---------------------------------------------------------------------------

def extract_base_22_features(df: pd.DataFrame, setup: ForexSetup) -> np.ndarray:
    i = setup.bar_index
    sd = float(setup.side)
    tsgn = ENGINE_STYLE_SIGN[setup.engine]
    vr4_v = float(df["vr4"].iloc[i])
    ac1_v = float(df["ac1"].iloc[i])

    row = np.array(
        [
            float(df["ema_stack_raw"].iloc[i]) * sd,
            float(df["dist_ema20_atr_raw"].iloc[i]) * sd,
            float(df["htf_trend_sign"].iloc[i]) * sd,
            float(df["d1_trend_sign"].iloc[i]) * sd,
            float(df["d1_dist_ema_atr_raw"].iloc[i]) * sd,
            (vr4_v - 1.0) * tsgn,
            ac1_v * tsgn,
            tsgn,
            float(np.clip(df["adx14"].iloc[i] / 100.0, 0.0, 1.0)),
            float(np.clip((df["plus_di"].iloc[i] - df["minus_di"].iloc[i]) / 100.0, -1.0, 1.0)) * sd,
            float(df["atr_ratio_14_50"].iloc[i]),
            float(df["bb_squeeze_ratio"].iloc[i]),
            float(df["efficiency_ratio_10"].iloc[i]),
            ((float(df["rsi14"].iloc[i]) - 50.0) / 50.0) * sd,
            float(df["vwap_z_raw"].iloc[i]) * sd,
            float(df["body_to_range_raw"].iloc[i]) * sd,
            float(np.clip(df["cs_24h"].iloc[i] * 100.0, -5.0, 5.0)) * sd,
            float(np.clip(df["cs_120h"].iloc[i] * 100.0, -8.0, 8.0)) * sd,
            float(np.clip(df["usd_projected_24h"].iloc[i] * 100.0, -4.0, 4.0)) * sd,
            float(min(setup.spread_price / max(setup.sl_dist, 1e-12), 1.0)),
            1.0 if setup.hour_utc in (8, 12) else 0.0,
            float(df["asia_range_pos_raw"].iloc[i]) * sd,
        ],
        dtype=np.float64,
    )
    return np.nan_to_num(row, nan=0.0, posinf=0.0, neginf=0.0)


def attach_causal_regime_features(
    events: List[Tuple[pd.Timestamp, ForexTradeOutcome, np.ndarray]],
    window_days: int = 90,
) -> Tuple[np.ndarray, Dict[str, Dict[str, float]]]:
    """
    Append 4 strictly causal trailing 90-day realized engine & style-spread features.
    ONLY trades whose `exit_ts < current_entry_ts` are ever included (zero lookahead).
    Also returns the latest production `live_regime_defaults` snapshot for Next.js runtime.
    """
    pending: List[Tuple[int, str, float, float, float]] = []
    comp_eng: Dict[str, List[Tuple[int, float, float]]] = {e: [] for e in ENGINE_NAMES}
    comp_style: Dict[float, List[Tuple[int, float, float]]] = {1.0: [], -1.0: []}
    win_ns = int(pd.Timedelta(days=window_days).value)

    rows: List[np.ndarray] = []
    for ts, oc, base_f in events:
        tv = ts.value
        tsgn = ENGINE_STYLE_SIGN[oc.setup.engine]
        while pending and pending[0][0] < tv:
            ev_t, en, st_g, rf_v, rp_v = heapq.heappop(pending)
            comp_eng[en].append((ev_t, rf_v, rp_v))
            comp_style[st_g].append((ev_t, rf_v, rp_v))

        cut = tv - win_ns
        he = comp_eng[oc.setup.engine]
        while he and he[0][0] < cut:
            he.pop(0)
        hs = comp_style[tsgn]
        while hs and hs[0][0] < cut:
            hs.pop(0)
        ho = comp_style[-tsgn]
        while ho and ho[0][0] < cut:
            ho.pop(0)

        e_rf = float(np.mean([x[1] for x in he])) if len(he) >= 10 else 0.0
        e_rp = float(np.mean([x[2] for x in he])) if len(he) >= 10 else 0.0
        s_rf = float(np.mean([x[1] for x in hs])) if len(hs) >= 15 else 0.0
        o_rf = float(np.mean([x[1] for x in ho])) if len(ho) >= 15 else 0.0
        s_rp = float(np.mean([x[2] for x in hs])) if len(hs) >= 15 else 0.0
        o_rp = float(np.mean([x[2] for x in ho])) if len(ho) >= 15 else 0.0

        rows.append(np.concatenate([base_f, [e_rf, e_rp, s_rf - o_rf, s_rp - o_rp]]))
        ex_v = max(oc.exit_ts_full, oc.exit_ts_peak30).value
        heapq.heappush(pending, (ex_v, oc.setup.engine, tsgn, oc.net_r_full, oc.net_r_peak30))

    # Drain completed trades up to dataset end to build latest production live_regime_defaults
    if events:
        end_tv = events[-1][0].value + 1
        while pending and pending[0][0] <= end_tv:
            ev_t, en, st_g, rf_v, rp_v = heapq.heappop(pending)
            comp_eng[en].append((ev_t, rf_v, rp_v))
            comp_style[st_g].append((ev_t, rf_v, rp_v))
        cut_end = end_tv - win_ns
        for en in ENGINE_NAMES:
            comp_eng[en] = [x for x in comp_eng[en] if x[0] >= cut_end]
        for sg in (1.0, -1.0):
            comp_style[sg] = [x for x in comp_style[sg] if x[0] >= cut_end]

    s_tr_rf = float(np.mean([x[1] for x in comp_style[1.0]])) if len(comp_style[1.0]) >= 15 else 0.0
    s_mr_rf = float(np.mean([x[1] for x in comp_style[-1.0]])) if len(comp_style[-1.0]) >= 15 else 0.0
    s_tr_rp = float(np.mean([x[2] for x in comp_style[1.0]])) if len(comp_style[1.0]) >= 15 else 0.0
    s_mr_rp = float(np.mean([x[2] for x in comp_style[-1.0]])) if len(comp_style[-1.0]) >= 15 else 0.0

    live_defaults: Dict[str, Dict[str, float]] = {}
    for en in ENGINE_NAMES:
        tsgn = ENGINE_STYLE_SIGN[en]
        he = comp_eng[en]
        live_defaults[en] = {
            "eng_trailing_r_90d": round(float(np.mean([x[1] for x in he])) if len(he) >= 10 else 0.0, 6),
            "eng_trailing_p30_90d": round(float(np.mean([x[2] for x in he])) if len(he) >= 10 else 0.0, 6),
            "style_spread_r_90d": round((s_tr_rf - s_mr_rf) if tsgn > 0 else (s_mr_rf - s_tr_rf), 6),
            "style_spread_p30_90d": round((s_tr_rp - s_mr_rp) if tsgn > 0 else (s_mr_rp - s_tr_rp), 6),
        }

    X = np.vstack(rows)
    assert X.shape[1] == len(FEATURE_NAMES)
    return X, live_defaults


# ---------------------------------------------------------------------------
# Portable Dual-Head Calibrated Ensemble (55% L2 Logistic + 45% Shallow LGBM)
# ---------------------------------------------------------------------------

def _sigmoid(x: np.ndarray | float) -> np.ndarray | float:
    return 1.0 / (1.0 + np.exp(-np.clip(x, -30.0, 30.0)))


def _serialize_lgbm_tree(node: Dict[str, Any]) -> Dict[str, Any]:
    if "leaf_value" in node:
        return {"v": float(node["leaf_value"])}
    return {
        "f": int(node["split_feature"]),
        "t": float(node["threshold"]),
        "l": _serialize_lgbm_tree(node["left_child"]),
        "r": _serialize_lgbm_tree(node["right_child"]),
    }


def eval_compact_tree(node: Dict[str, Any], x: np.ndarray) -> float:
    while "v" not in node:
        node = node["l"] if x[node["f"]] <= node["t"] else node["r"]
    return float(node["v"])


def predict_portable_head(
    head: Dict[str, Any], X: np.ndarray, mean: np.ndarray, std: np.ndarray
) -> np.ndarray:
    """Zero-dependency pure-math inference identical to Next.js TypeScript runtime."""
    Xs = (X - mean) / std
    w = np.asarray(head["logistic"]["weights"], dtype=np.float64)
    b = float(head["logistic"]["bias"])
    p_log = _sigmoid(Xs @ w + b)

    trees = head["gbdt"]["trees"]
    init_score = float(head["gbdt"]["init_score"])
    raw_tree = np.empty(len(X), dtype=np.float64)
    for i in range(len(X)):
        row = X[i]
        s = init_score
        for tr in trees:
            s += eval_compact_tree(tr, row)
        raw_tree[i] = s
    p_gbdt = _sigmoid(raw_tree)

    w_lgbm = float(head["ensemble_lgbm_weight"])
    return w_lgbm * p_gbdt + (1.0 - w_lgbm) * p_log


class ForexAIMetaHead:
    """Calibrated ensemble combining L2 Logistic Regression (55%) + Shallow LightGBM (45%)."""

    def __init__(self, lgbm_weight: float = 0.45, seed: int = 42):
        self.lgbm_weight = lgbm_weight
        self.seed = seed
        self.lgbm: Optional[lgb.LGBMClassifier] = None
        self.logistic: Optional[LogisticRegression] = None
        self.init_score: float = 0.0
        self.compact_trees: List[Dict[str, Any]] = []

    def fit(
        self,
        X: np.ndarray,
        X_s: np.ndarray,
        y: np.ndarray,
        sample_weight: Optional[np.ndarray] = None,
    ) -> "ForexAIMetaHead":
        self.logistic = LogisticRegression(C=0.03, max_iter=400, random_state=self.seed)
        self.logistic.fit(X_s, y, sample_weight=sample_weight)

        self.lgbm = lgb.LGBMClassifier(
            n_estimators=35,
            learning_rate=0.03,
            max_depth=2,
            num_leaves=4,
            min_child_samples=50,
            subsample=0.80,
            subsample_freq=1,
            colsample_bytree=0.75,
            reg_lambda=12.0,
            random_state=self.seed,
            verbose=-1,
        )
        self.lgbm.fit(X, y, sample_weight=sample_weight)

        dump = self.lgbm.booster_.dump_model()
        self.compact_trees = [_serialize_lgbm_tree(ti["tree_structure"]) for ti in dump["tree_info"]]
        raw0 = float(self.lgbm.predict(X[:1], raw_score=True)[0])
        tree_sum0 = sum(eval_compact_tree(tr, X[0]) for tr in self.compact_trees)
        self.init_score = raw0 - tree_sum0
        return self

    def predict_proba(self, X: np.ndarray, X_s: np.ndarray) -> np.ndarray:
        assert self.lgbm is not None and self.logistic is not None
        p_log = self.logistic.predict_proba(X_s)[:, 1]
        p_lgbm = self.lgbm.predict_proba(X)[:, 1]
        return self.lgbm_weight * p_lgbm + (1.0 - self.lgbm_weight) * p_log

    def to_portable_dict(self) -> Dict[str, Any]:
        assert self.logistic is not None
        return {
            "ensemble_lgbm_weight": self.lgbm_weight,
            "logistic": {
                "weights": [float(w) for w in self.logistic.coef_[0]],
                "bias": float(self.logistic.intercept_[0]),
            },
            "gbdt": {
                "init_score": float(self.init_score),
                "n_trees": len(self.compact_trees),
                "trees": self.compact_trees,
            },
        }


class ForexAIMetaGatekeeper:
    """Dual-head Forex AI Meta-Gatekeeper (Full TP 2.5R + 30% Peak-TP +0.75R)."""

    def __init__(self, lgbm_weight: float = 0.45):
        self.scaler = StandardScaler()
        self.head_full = ForexAIMetaHead(lgbm_weight=lgbm_weight, seed=42)
        self.head_peak30 = ForexAIMetaHead(lgbm_weight=lgbm_weight, seed=108)

    def fit(
        self,
        X: np.ndarray,
        y_full: np.ndarray,
        y_peak30: np.ndarray,
        sample_weight: Optional[np.ndarray] = None,
    ) -> "ForexAIMetaGatekeeper":
        Xs = self.scaler.fit_transform(X)
        self.head_full.fit(X, Xs, y_full, sample_weight=sample_weight)
        self.head_peak30.fit(X, Xs, y_peak30, sample_weight=sample_weight)
        return self

    def predict_probs_and_ev(
        self, X: np.ndarray, rr_full: float = 2.5, rr_peak30: float = 0.75, cost_r: float = 0.025
    ) -> Tuple[np.ndarray, np.ndarray, np.ndarray, np.ndarray, np.ndarray]:
        Xs = self.scaler.transform(X)
        pf = self.head_full.predict_proba(X, Xs)
        pp = self.head_peak30.predict_proba(X, Xs)
        ev_f = pf * (rr_full - cost_r) - (1.0 - pf) * (1.0 + cost_r)
        ev_p = pp * (rr_peak30 - cost_r) - (1.0 - pp) * (1.0 + cost_r)
        ev_blend = 0.65 * ev_f + 0.35 * ev_p
        return pf, pp, ev_f, ev_p, ev_blend


# ---------------------------------------------------------------------------
# Portfolio Execution & Performance Metrics
# ---------------------------------------------------------------------------

def summarize_trades(
    name: str,
    r_vals: np.ndarray,
    timestamps: List[pd.Timestamp],
    risk_per_trade_pct: float = 0.005,
) -> Dict[str, Any]:
    n = len(r_vals)
    if n == 0:
        return {
            "mode": name,
            "trades": 0,
            "win_rate_pct": 0.0,
            "profit_factor": 0.0,
            "expectancy_r": 0.0,
            "total_r": 0.0,
            "max_dd_pct": 0.0,
            "sharpe": 0.0,
            "final_equity_100k": 100_000.0,
        }

    wins = r_vals[r_vals > 0]
    losses = r_vals[r_vals < 0]
    gross_win = float(wins.sum())
    gross_loss = float(abs(losses.sum()))
    pf = gross_win / gross_loss if gross_loss > 0 else 99.0

    eq = 100_000.0 * np.cumprod(np.maximum(0.01, 1.0 + r_vals * risk_per_trade_pct))
    eq_full = np.insert(eq, 0, 100_000.0)
    peak = np.maximum.accumulate(eq_full)
    max_dd = float(np.max((peak - eq_full) / peak)) * 100.0

    ts_series = pd.to_datetime(timestamps, utc=True)
    daily_r = pd.Series(r_vals * risk_per_trade_pct, index=ts_series).resample("1D").sum()
    daily_r = daily_r[daily_r.index.dayofweek < 5]
    sharpe = (
        float((daily_r.mean() / daily_r.std(ddof=1)) * math.sqrt(252.0))
        if len(daily_r) > 5 and daily_r.std(ddof=1) > 1e-9
        else 0.0
    )

    return {
        "mode": name,
        "trades": int(n),
        "win_rate_pct": round(float(np.mean(r_vals > 0) * 100.0), 2),
        "profit_factor": round(float(pf), 3),
        "expectancy_r": round(float(np.mean(r_vals)), 4),
        "total_r": round(float(np.sum(r_vals)), 2),
        "max_dd_pct": round(max_dd, 2),
        "sharpe": round(sharpe, 2),
        "final_equity_100k": round(float(eq_full[-1]), 2),
    }


def execute_portfolio_stream(
    events: List[Tuple[pd.Timestamp, int, ForexTradeOutcome]],
    mode: str,
    approved_mask: np.ndarray,
    use_corr_cap: bool = True,
    max_same_ccy_dir: int = 2,
    max_concurrent_total: int = 4,
) -> Tuple[np.ndarray, List[pd.Timestamp], List[ForexTradeOutcome]]:
    pair_free_at: Dict[str, pd.Timestamp] = {}
    active: List[Tuple[pd.Timestamp, str, str, int]] = []
    realized_r: List[float] = []
    realized_ts: List[pd.Timestamp] = []
    taken: List[ForexTradeOutcome] = []

    for pos, (entry_ts, _gi, oc) in enumerate(events):
        if not approved_mask[pos]:
            continue
        sym = oc.setup.symbol
        if sym in pair_free_at and entry_ts < pair_free_at[sym]:
            continue

        exit_ts = oc.exit_ts_peak30 if mode == "peak30" else oc.exit_ts_full
        base_c, quote_c = sym[:3], sym[3:]
        side = oc.setup.side

        if use_corr_cap:
            active = [a for a in active if a[0] > entry_ts]
            if len(active) >= max_concurrent_total:
                continue
            base_same = sum(
                1
                for (_, b, q, sd) in active
                if (b == base_c and sd == side) or (q == base_c and sd == -side)
            )
            quote_same = sum(
                1
                for (_, b, q, sd) in active
                if (q == quote_c and sd == side) or (b == quote_c and sd == -side)
            )
            if base_same >= max_same_ccy_dir or quote_same >= max_same_ccy_dir:
                continue
            active.append((exit_ts, base_c, quote_c, side))

        pair_free_at[sym] = exit_ts
        r_val = (
            oc.net_r_full
            if mode == "full"
            else (oc.net_r_peak30 if mode == "peak30" else oc.net_r_hybrid)
        )
        realized_r.append(r_val)
        realized_ts.append(entry_ts)
        taken.append(oc)

    return np.asarray(realized_r, dtype=np.float64), realized_ts, taken


# ---------------------------------------------------------------------------
# Main Walk-Forward Training, Validation & Export Pipeline
# ---------------------------------------------------------------------------

def run_training_and_validation() -> Dict[str, Any]:
    ensure_forex_datasets(FOREX_MAJOR_SYMBOLS)

    logger.info("Loading 15m, 1h, and 4h Parquet datasets for %d FX pairs...", len(FOREX_MAJOR_SYMBOLS))
    raw_1h = {s: pd.read_parquet(FOREX_RAW_DIR / f"{s}_1h.parquet") for s in FOREX_MAJOR_SYMBOLS}
    raw_4h = {s: pd.read_parquet(FOREX_RAW_DIR / f"{s}_4h.parquet") for s in FOREX_MAJOR_SYMBOLS}
    raw_15m = {s: pd.read_parquet(FOREX_RAW_DIR / f"{s}_15m.parquet") for s in FOREX_MAJOR_SYMBOLS}

    macro_panel = build_macro_currency_panel(raw_1h)

    retail_1h_events: List[Tuple[pd.Timestamp, ForexTradeOutcome]] = []
    inst_4h_events: List[Tuple[pd.Timestamp, ForexTradeOutcome, np.ndarray]] = []
    bar_counts_1h: Dict[str, int] = {}
    bar_counts_4h: Dict[str, int] = {}

    for sym in FOREX_MAJOR_SYMBOLS:
        # --- BEFORE Baseline: Unfiltered 1H Retail Bot Stream ---
        f1h = compute_fx_features_frame(
            raw_1h[sym], raw_4h[sym], macro_panel[sym], symbol=sym, ltf_minutes=60, htf_minutes=240
        )
        bar_counts_1h[sym] = len(f1h)
        s_ret = scan_retail_unfiltered_1h(f1h, symbol=sym, rr_full=2.5, rr_peak30=0.75, cooldown_bars=10)
        o_ret = simulate_fx_outcomes(f1h, s_ret, max_hold_bars=48, be_trigger_r_full=1.2)
        for o in o_ret:
            retail_1h_events.append((o.setup.timestamp, o))

        # --- AFTER Institutional Stream: 4H Execution + 1D HTF + 1H Macro ---
        d4 = raw_4h[sym].sort_values("timestamp").reset_index(drop=True).copy()
        d4["timestamp"] = pd.to_datetime(d4["timestamp"], utc=True)
        d1 = (
            d4.set_index("timestamp")
            .resample("1D")
            .agg({"open": "first", "high": "max", "low": "min", "close": "last", "volume": "sum"})
            .dropna()
            .reset_index()
        )
        f4h = compute_fx_features_frame(
            d4, d1, macro_panel[sym], symbol=sym, ltf_minutes=240, htf_minutes=1440
        )
        bar_counts_4h[sym] = len(f4h)
        s_inst = scan_institutional_fx_engines(
            f4h, symbol=sym, rr_full=2.5, rr_peak30=0.75, cooldown_bars=4, min_sl_pips=30.0, sl_atr_mult=1.6
        )
        o_inst = simulate_fx_outcomes(f4h, s_inst, max_hold_bars=42, be_trigger_r_full=None)
        for o in o_inst:
            inst_4h_events.append((o.setup.timestamp, o, extract_base_22_features(f4h, o.setup)))

    retail_1h_events.sort(key=lambda t: (t[0], t[1].setup.symbol, t[1].setup.engine))
    inst_4h_events.sort(key=lambda t: (t[0], t[1].setup.symbol, t[1].setup.engine))

    X_all, live_regime_defaults = attach_causal_regime_features(inst_4h_events, window_days=90)

    ts_all = np.asarray([t[0].value for t in inst_4h_events], dtype=np.int64)
    exit_ts_all = np.asarray(
        [max(t[1].exit_ts_full, t[1].exit_ts_peak30).value for t in inst_4h_events], dtype=np.int64
    )
    yf_all = np.asarray([t[1].hit_tp_full for t in inst_4h_events], dtype=np.int32)
    yp_all = np.asarray([t[1].hit_tp_peak30 for t in inst_4h_events], dtype=np.int32)
    ret_ts_all = np.asarray([t[0].value for t in retail_1h_events], dtype=np.int64)

    min_ts = inst_4h_events[0][0]
    max_ts = inst_4h_events[-1][0]
    logger.info(
        "Prepared %d institutional 4H FX setups & %d unfiltered 1H baseline setups (%s -> %s)",
        len(inst_4h_events),
        len(retail_1h_events),
        min_ts.strftime("%Y-%m-%d"),
        max_ts.strftime("%Y-%m-%d"),
    )

    # --- Purged Rolling Walk-Forward Validation (210d rolling window, 60d half-life, 192h purge > 168h max hold) ---
    train_window_days = 210
    step_days = 45
    purge_hours = 192
    half_life_days = 60.0

    # Clean fixed economic expected-R thresholds (zero OOS peeking!)
    EV_THR_FULL_STD = 0.05
    EV_THR_FULL_APLUS = 0.30
    EV_THR_PEAK30_STD = 0.05
    EV_THR_PEAK30_HI = 0.20
    EV_THR_PEAK30_APLUS = 0.25

    cur_train_end = min_ts + pd.Timedelta(days=180)
    folds_meta: List[Dict[str, Any]] = []

    oos_ret_indexed: List[Tuple[pd.Timestamp, int, ForexTradeOutcome]] = []
    oos_inst_indexed: List[Tuple[pd.Timestamp, int, ForexTradeOutcome]] = []
    oos_pf: List[float] = []
    oos_pp: List[float] = []
    oos_ev_f: List[float] = []
    oos_ev_b: List[float] = []

    fold_id = 0
    while True:
        te_start = cur_train_end + pd.Timedelta(hours=purge_hours)
        te_end = te_start + pd.Timedelta(days=step_days)
        if te_start >= max_ts - pd.Timedelta(days=15):
            break
        if te_end > max_ts + pd.Timedelta(hours=1):
            te_end = max_ts + pd.Timedelta(hours=1)

        tr_start = cur_train_end - pd.Timedelta(days=train_window_days)
        tr_idx = np.flatnonzero((ts_all >= tr_start.value) & (exit_ts_all < cur_train_end.value))
        te_idx = np.flatnonzero((ts_all >= te_start.value) & (ts_all < te_end.value))
        ret_te_idx = np.flatnonzero((ret_ts_all >= te_start.value) & (ret_ts_all < te_end.value))

        if len(tr_idx) < 250 or len(te_idx) < 20:
            cur_train_end += pd.Timedelta(days=step_days)
            continue

        fold_id += 1
        age_days = (cur_train_end.value - ts_all[tr_idx]) / (1e9 * 86400.0)
        decay_w = np.exp(-np.log(2.0) * age_days / half_life_days)

        gk = ForexAIMetaGatekeeper(lgbm_weight=0.45)
        gk.fit(X_all[tr_idx], yf_all[tr_idx], yp_all[tr_idx], sample_weight=decay_w)
        pf, pp, ev_f, _ev_p, ev_b = gk.predict_probs_and_ev(X_all[te_idx])

        auc_f = float(roc_auc_score(yf_all[te_idx], pf)) if len(np.unique(yf_all[te_idx])) == 2 else 0.5
        auc_p = float(roc_auc_score(yp_all[te_idx], pp)) if len(np.unique(yp_all[te_idx])) == 2 else 0.5

        f_ret_ev = [(retail_1h_events[i][0], int(i), retail_1h_events[i][1]) for i in ret_te_idx]
        f_inst_ev = [(inst_4h_events[i][0], int(i), inst_4h_events[i][1]) for i in te_idx]

        r_base, _, _ = execute_portfolio_stream(f_ret_ev, "full", np.ones(len(f_ret_ev), dtype=bool), use_corr_cap=False)
        r_ai_f, _, _ = execute_portfolio_stream(f_inst_ev, "full", ev_f >= EV_THR_FULL_STD, use_corr_cap=True)
        r_ai_p, _, _ = execute_portfolio_stream(f_inst_ev, "peak30", ev_b >= EV_THR_PEAK30_APLUS, use_corr_cap=True)

        folds_meta.append(
            {
                "fold": fold_id,
                "train_start": tr_start.strftime("%Y-%m-%d"),
                "train_end": cur_train_end.strftime("%Y-%m-%d"),
                "test_start": te_start.strftime("%Y-%m-%d"),
                "test_end": min(te_end, max_ts).strftime("%Y-%m-%d"),
                "train_samples": int(len(tr_idx)),
                "oos_candidates": int(len(te_idx)),
                "auc_full_tp": round(auc_f, 4),
                "auc_peak30": round(auc_p, 4),
                "before_1h_total_r": round(float(r_base.sum()), 2),
                "ai_full_trades": int(len(r_ai_f)),
                "ai_full_total_r": round(float(r_ai_f.sum()), 2),
                "ai_peak30_aplus_trades": int(len(r_ai_p)),
                "ai_peak30_aplus_wr_pct": round(float(np.mean(r_ai_p > 0) * 100.0), 2) if len(r_ai_p) else 0.0,
                "ai_peak30_aplus_total_r": round(float(r_ai_p.sum()), 2),
            }
        )

        oos_ret_indexed.extend(f_ret_ev)
        oos_inst_indexed.extend(f_inst_ev)
        oos_pf.extend(pf.tolist())
        oos_pp.extend(pp.tolist())
        oos_ev_f.extend(ev_f.tolist())
        oos_ev_b.extend(ev_b.tolist())

        cur_train_end += pd.Timedelta(days=step_days)

    # --- Stitched Multi-Fold Out-Of-Sample Benchmarks ---
    evf_a = np.asarray(oos_ev_f, dtype=np.float64)
    evb_a = np.asarray(oos_ev_b, dtype=np.float64)
    n_oos = len(oos_inst_indexed)

    # BEFORE: Unfiltered 1H Retail Baseline Bots
    r_bef_f, ts_bef_f, _ = execute_portfolio_stream(oos_ret_indexed, "full", np.ones(len(oos_ret_indexed), dtype=bool), use_corr_cap=False)
    r_bef_p, ts_bef_p, _ = execute_portfolio_stream(oos_ret_indexed, "peak30", np.ones(len(oos_ret_indexed), dtype=bool), use_corr_cap=False)

    # INTERMEDIATE: Refined 4H Engines + Structural Hygiene Only (NO AI Gatekeeper)
    r_mid_f, ts_mid_f, _ = execute_portfolio_stream(oos_inst_indexed, "full", np.ones(n_oos, dtype=bool), use_corr_cap=True)
    r_mid_p, ts_mid_p, _ = execute_portfolio_stream(oos_inst_indexed, "peak30", np.ones(n_oos, dtype=bool), use_corr_cap=True)

    # AFTER: Refined FX Engines + Forex AI Meta-Gatekeeper
    r_aft_f_std, ts_aft_f_std, oc_aft_f_std = execute_portfolio_stream(oos_inst_indexed, "full", evf_a >= EV_THR_FULL_STD, use_corr_cap=True)
    r_aft_f_ap, ts_aft_f_ap, oc_aft_f_ap = execute_portfolio_stream(oos_inst_indexed, "full", evf_a >= EV_THR_FULL_APLUS, use_corr_cap=True)

    r_aft_p_std, ts_aft_p_std, _ = execute_portfolio_stream(oos_inst_indexed, "peak30", evb_a >= EV_THR_PEAK30_STD, use_corr_cap=True)
    r_aft_p_hi, ts_aft_p_hi, _ = execute_portfolio_stream(oos_inst_indexed, "peak30", evb_a >= EV_THR_PEAK30_HI, use_corr_cap=True)
    r_aft_p_ap, ts_aft_p_ap, oc_aft_p_ap = execute_portfolio_stream(oos_inst_indexed, "peak30", evb_a >= EV_THR_PEAK30_APLUS, use_corr_cap=True)

    r_aft_h_ap, ts_aft_h_ap, _ = execute_portfolio_stream(oos_inst_indexed, "hybrid", evf_a >= EV_THR_FULL_APLUS, use_corr_cap=True)

    benchmarks = {
        "before_unfiltered_full_tp": summarize_trades("BEFORE: Unfiltered 1H Baseline (Full TP 2.5R)", r_bef_f, ts_bef_f),
        "before_unfiltered_peak30": summarize_trades("BEFORE: Unfiltered 1H Baseline (30% Peak-TP +0.75R)", r_bef_p, ts_bef_p),
        "intermediate_rules_only_full_tp": summarize_trades("INTERMEDIATE: Refined 4H Rules Only, NO AI (Full TP)", r_mid_f, ts_mid_f),
        "intermediate_rules_only_peak30": summarize_trades("INTERMEDIATE: Refined 4H Rules Only, NO AI (Peak30)", r_mid_p, ts_mid_p),
        "after_ai_full_tp_standard": summarize_trades("AFTER: Forex AI Standard (Full TP 2.5R, EV>=+0.05R)", r_aft_f_std, ts_aft_f_std),
        "after_ai_full_tp_aplus": summarize_trades("AFTER: Forex AI A+ Prop (Full TP 2.5R, EV>=+0.30R)", r_aft_f_ap, ts_aft_f_ap),
        "after_ai_peak30_standard": summarize_trades("AFTER: Forex AI Standard (30% Peak-TP +0.75R)", r_aft_p_std, ts_aft_p_std),
        "after_ai_peak30_high_conv": summarize_trades("AFTER: Forex AI High-Conviction (30% Peak-TP +0.75R)", r_aft_p_hi, ts_aft_p_hi),
        "after_ai_peak30_aplus": summarize_trades("AFTER: Forex AI A+ Prop (30% Peak-TP +0.75R)", r_aft_p_ap, ts_aft_p_ap),
        "after_ai_hybrid_aplus": summarize_trades("AFTER: Forex AI A+ Prop (30% Partial-Lock Hybrid)", r_aft_h_ap, ts_aft_h_ap),
    }

    oos_yf = np.asarray([e[2].hit_tp_full for e in oos_inst_indexed], dtype=np.int32)
    oos_yp = np.asarray([e[2].hit_tp_peak30 for e in oos_inst_indexed], dtype=np.int32)
    oos_auc_f = round(float(roc_auc_score(oos_yf, oos_pf)), 4)
    oos_auc_p = round(float(roc_auc_score(oos_yp, oos_pp)), 4)
    oos_brier_f = round(float(brier_score_loss(oos_yf, oos_pf)), 4)
    oos_brier_p = round(float(brier_score_loss(oos_yp, oos_pp)), 4)

    # Per-Pair OOS Metrics (Standard Full TP & A+ 30% Peak-TP)
    per_pair_oos: Dict[str, Dict[str, Any]] = {}
    for sym in FOREX_MAJOR_SYMBOLS:
        fr = np.asarray([o.net_r_full for o in oc_aft_f_std if o.setup.symbol == sym], dtype=np.float64)
        fts = [o.setup.timestamp for o in oc_aft_f_std if o.setup.symbol == sym]
        pr = np.asarray([o.net_r_peak30 for o in oc_aft_p_ap if o.setup.symbol == sym], dtype=np.float64)
        pts = [o.setup.timestamp for o in oc_aft_p_ap if o.setup.symbol == sym]
        per_pair_oos[sym] = {
            "full_tp_standard": summarize_trades(f"{sym}_full", fr, fts),
            "peak30_aplus": summarize_trades(f"{sym}_peak30_aplus", pr, pts),
        }

    # Per-Engine OOS Metrics
    per_engine_oos: Dict[str, Dict[str, Any]] = {}
    for eng in ENGINE_NAMES:
        fr = np.asarray([o.net_r_full for o in oc_aft_f_std if o.setup.engine == eng], dtype=np.float64)
        fts = [o.setup.timestamp for o in oc_aft_f_std if o.setup.engine == eng]
        pr = np.asarray([o.net_r_peak30 for o in oc_aft_p_ap if o.setup.engine == eng], dtype=np.float64)
        pts = [o.setup.timestamp for o in oc_aft_p_ap if o.setup.engine == eng]
        per_engine_oos[eng] = {
            "full_tp_standard": summarize_trades(f"{eng}_full", fr, fts),
            "peak30_aplus": summarize_trades(f"{eng}_peak30_aplus", pr, pts),
        }

    # --- Train Production Forex AI Meta-Gatekeeper (Latest 210d Rolling Window + 60d Half-Life Decay) ---
    prod_tr_start = max_ts - pd.Timedelta(days=train_window_days)
    prod_idx = np.flatnonzero(ts_all >= prod_tr_start.value)
    prod_age = (max_ts.value - ts_all[prod_idx]) / (1e9 * 86400.0)
    prod_decay = np.exp(-np.log(2.0) * prod_age / half_life_days)

    prod_gk = ForexAIMetaGatekeeper(lgbm_weight=0.45)
    prod_gk.fit(X_all[prod_idx], yf_all[prod_idx], yp_all[prod_idx], sample_weight=prod_decay)

    # --- Zero-Leakage 15m Multi-Timeframe Transfer Verification ---
    min_15m_ts = min(pd.to_datetime(raw_15m[s]["timestamp"], utc=True).min() for s in FOREX_MAJOR_SYMBOLS)
    tr15_end = min_15m_ts - pd.Timedelta(hours=purge_hours)
    tr15_start = tr15_end - pd.Timedelta(days=train_window_days)
    pre15_idx = np.flatnonzero((ts_all >= tr15_start.value) & (exit_ts_all < tr15_end.value))
    age15 = (tr15_end.value - ts_all[pre15_idx]) / (1e9 * 86400.0)
    dw15 = np.exp(-np.log(2.0) * age15 / half_life_days)

    gk_15m = ForexAIMetaGatekeeper(lgbm_weight=0.45)
    gk_15m.fit(X_all[pre15_idx], yf_all[pre15_idx], yp_all[pre15_idx], sample_weight=dw15)

    ev15_ret: List[Tuple[pd.Timestamp, int, ForexTradeOutcome]] = []
    ev15_inst_raw: List[Tuple[pd.Timestamp, ForexTradeOutcome, np.ndarray]] = []
    for sym in FOREX_MAJOR_SYMBOLS:
        f15 = compute_fx_features_frame(
            raw_15m[sym], raw_1h[sym], macro_panel[sym], symbol=sym, ltf_minutes=15, htf_minutes=60
        )
        s15_r = scan_retail_unfiltered_1h(f15, symbol=sym, rr_full=2.5, rr_peak30=0.75, cooldown_bars=12)
        o15_r = simulate_fx_outcomes(f15, s15_r, max_hold_bars=64, be_trigger_r_full=1.2)
        for o in o15_r:
            ev15_ret.append((o.setup.timestamp, len(ev15_ret), o))

        s15_i = scan_institutional_fx_engines(
            f15, symbol=sym, rr_full=2.5, rr_peak30=0.75, cooldown_bars=8, min_sl_pips=20.0, sl_atr_mult=2.2
        )
        o15_i = simulate_fx_outcomes(f15, s15_i, max_hold_bars=128, be_trigger_r_full=None)
        for o in o15_i:
            ev15_inst_raw.append((o.setup.timestamp, o, extract_base_22_features(f15, o.setup)))

    ev15_ret.sort(key=lambda e: e[0])
    ev15_inst_raw.sort(key=lambda e: (e[0], e[1].setup.symbol, e[1].setup.engine))
    X_15m, _ = attach_causal_regime_features(ev15_inst_raw, window_days=30)
    ev15_inst = [(t[0], idx_i, t[1]) for idx_i, t in enumerate(ev15_inst_raw)]

    _pf15, _pp15, evf15, _evp15, evb15 = gk_15m.predict_probs_and_ev(X_15m)
    r15_bf, t15_bf, _ = execute_portfolio_stream(ev15_ret, "full", np.ones(len(ev15_ret), dtype=bool), use_corr_cap=False)
    r15_bp, t15_bp, _ = execute_portfolio_stream(ev15_ret, "peak30", np.ones(len(ev15_ret), dtype=bool), use_corr_cap=False)
    r15_af, t15_af, _ = execute_portfolio_stream(ev15_inst, "full", evf15 >= EV_THR_FULL_STD, use_corr_cap=True)
    r15_ap, t15_ap, _ = execute_portfolio_stream(ev15_inst, "peak30", evb15 >= EV_THR_PEAK30_HI, use_corr_cap=True)

    mtf_15m_verification = {
        "window_start": min_15m_ts.strftime("%Y-%m-%d"),
        "window_end": max(pd.to_datetime(raw_15m[s]["timestamp"], utc=True).max() for s in FOREX_MAJOR_SYMBOLS).strftime("%Y-%m-%d"),
        "candidates_institutional": int(len(ev15_inst)),
        "before_15m_full_tp": summarize_trades("15m BEFORE Unfiltered (Full TP 2.5R)", r15_bf, t15_bf),
        "before_15m_peak30": summarize_trades("15m BEFORE Unfiltered (30% Peak-TP +0.75R)", r15_bp, t15_bp),
        "after_15m_ai_full_tp": summarize_trades("15m AFTER Forex AI (Full TP 2.5R)", r15_af, t15_af),
        "after_15m_ai_peak30": summarize_trades("15m AFTER Forex AI (30% Peak-TP +0.75R)", r15_ap, t15_ap),
    }

    # --- Feature Importance Attribution ---
    assert prod_gk.head_full.lgbm is not None and prod_gk.head_full.logistic is not None
    assert prod_gk.head_peak30.lgbm is not None and prod_gk.head_peak30.logistic is not None
    gain_f = prod_gk.head_full.lgbm.booster_.feature_importance(importance_type="gain")
    gain_p = prod_gk.head_peak30.lgbm.booster_.feature_importance(importance_type="gain")
    gain_f_n = gain_f / max(float(gain_f.sum()), 1e-9)
    gain_p_n = gain_p / max(float(gain_p.sum()), 1e-9)

    feature_importances = [
        {
            "feature": fname,
            "lgbm_gain_full_tp": round(float(gain_f_n[i]), 4),
            "lgbm_gain_peak30": round(float(gain_p_n[i]), 4),
            "logistic_weight_full_tp": round(float(prod_gk.head_full.logistic.coef_[0][i]), 4),
            "logistic_weight_peak30": round(float(prod_gk.head_peak30.logistic.coef_[0][i]), 4),
        }
        for i, fname in enumerate(FEATURE_NAMES)
    ]
    feature_importances.sort(key=lambda d: d["lgbm_gain_full_tp"] + d["lgbm_gain_peak30"], reverse=True)

    # --- Export Model Artifacts & Bit-Exact Parity Check ---
    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    joblib_path = MODELS_DIR / "forex_ai_gatekeeper_v1.joblib"
    json_path = MODELS_DIR / "forex_ai_weights.json"

    mean_arr = prod_gk.scaler.mean_.astype(np.float64)
    std_arr = np.where(prod_gk.scaler.scale_ == 0.0, 1.0, prod_gk.scaler.scale_).astype(np.float64)

    portable_payload: Dict[str, Any] = {
        "model_id": "forex_ai_gatekeeper_v1",
        "version": "1.0.0",
        "trained_at": datetime.now(timezone.utc).isoformat(),
        "symbols": FOREX_MAJOR_SYMBOLS,
        "usd_exposure": USD_EXPOSURE,
        "currencies": CURRENCIES,
        "timeframes": ["15m", "1h", "4h"],
        "primary_execution_timeframe": "4h",
        "engines": ENGINE_NAMES,
        "engine_style_sign": ENGINE_STYLE_SIGN,
        "feature_names": FEATURE_NAMES,
        "n_features": len(FEATURE_NAMES),
        "scaler": {
            "mean": [float(v) for v in mean_arr],
            "std": [float(v) for v in std_arr],
        },
        "head_full_tp": prod_gk.head_full.to_portable_dict(),
        "head_peak30": prod_gk.head_peak30.to_portable_dict(),
        "live_regime_defaults": live_regime_defaults,
        "thresholds": {
            "full_tp_ev_standard": EV_THR_FULL_STD,
            "full_tp_ev_aplus": EV_THR_FULL_APLUS,
            "peak30_blend_ev_standard": EV_THR_PEAK30_STD,
            "peak30_blend_ev_high_conv": EV_THR_PEAK30_HI,
            "peak30_blend_ev_aplus": EV_THR_PEAK30_APLUS,
            "blend_weights": {"full_tp_ev": 0.65, "peak30_ev": 0.35},
            "rr_full": 2.5,
            "rr_peak30": 0.75,
            "assumed_spread_pips": 1.2,
            "assumed_cost_r": 0.025,
            "institutional_sl_rule": "max(1.6 * ATR14_4h, 30 pips)",
        },
        "session_rules": {
            "london_killzone_utc": [7, 8, 9, 10],
            "ny_overlap_utc": [12, 13, 14, 15, 16],
            "asian_session_utc": [0, 1, 2, 3, 4, 5, 6],
            "rollover_blackout_utc": [21, 22, 23],
            "min_adx_pullback": 18.0,
            "min_body_ratio_squeeze": 0.40,
            "require_daily_align_trend_engines": True,
            "max_same_currency_direction_positions": 2,
            "max_concurrent_fx_positions": 4,
        },
        "feature_importances": feature_importances[:15],
        "dataset_summary": {
            "pairs": len(FOREX_MAJOR_SYMBOLS),
            "bar_counts_1h": bar_counts_1h,
            "bar_counts_4h": bar_counts_4h,
            "history_start": min_ts.strftime("%Y-%m-%d"),
            "history_end": max_ts.strftime("%Y-%m-%d"),
            "total_4h_candidates": int(len(inst_4h_events)),
            "total_1h_baseline_candidates": int(len(retail_1h_events)),
            "walk_forward_folds": int(len(folds_meta)),
            "rolling_train_days": train_window_days,
            "decay_half_life_days": half_life_days,
            "purge_gap_hours": purge_hours,
        },
        "walk_forward_oos_report": {
            "oos_candidates": int(n_oos),
            "oos_roc_auc_full_tp": oos_auc_f,
            "oos_roc_auc_peak30": oos_auc_p,
            "oos_brier_full_tp": oos_brier_f,
            "oos_brier_peak30": oos_brier_p,
            "benchmarks": benchmarks,
            "folds": folds_meta,
            "per_pair_oos": per_pair_oos,
            "per_engine_oos": per_engine_oos,
            "mtf_15m_verification": mtf_15m_verification,
        },
    }

    # Verify exact numerical parity (< 1e-6) between Python joblib & portable JSON
    sample_X = X_all[-300:]
    py_pf, py_pp, _, _, _ = prod_gk.predict_probs_and_ev(sample_X)
    j_mean = np.asarray(portable_payload["scaler"]["mean"], dtype=np.float64)
    j_std = np.asarray(portable_payload["scaler"]["std"], dtype=np.float64)
    js_pf = predict_portable_head(portable_payload["head_full_tp"], sample_X, j_mean, j_std)
    js_pp = predict_portable_head(portable_payload["head_peak30"], sample_X, j_mean, j_std)
    diff_f = float(np.max(np.abs(py_pf - js_pf)))
    diff_p = float(np.max(np.abs(py_pp - js_pp)))
    portable_payload["parity_check"] = {
        "samples_checked": int(len(sample_X)),
        "max_abs_diff_full_tp": diff_f,
        "max_abs_diff_peak30": diff_p,
        "passed": bool(diff_f < 1e-6 and diff_p < 1e-6),
    }

    joblib.dump(
        {
            "model_id": "forex_ai_gatekeeper_v1",
            "version": "1.0.0",
            "scaler": prod_gk.scaler,
            "ensemble_lgbm_weight": prod_gk.head_full.lgbm_weight,
            "full_tp_lgbm": prod_gk.head_full.lgbm,
            "full_tp_logistic": prod_gk.head_full.logistic,
            "peak30_lgbm": prod_gk.head_peak30.lgbm,
            "peak30_logistic": prod_gk.head_peak30.logistic,
            "feature_names": FEATURE_NAMES,
            "symbols": FOREX_MAJOR_SYMBOLS,
            "usd_exposure": USD_EXPOSURE,
            "currencies": CURRENCIES,
            "engines": ENGINE_NAMES,
            "engine_style_sign": ENGINE_STYLE_SIGN,
            "live_regime_defaults": live_regime_defaults,
            "thresholds": portable_payload["thresholds"],
            "session_rules": portable_payload["session_rules"],
            "walk_forward_oos_report": portable_payload["walk_forward_oos_report"],
            "trained_at": portable_payload["trained_at"],
        },
        joblib_path,
        compress=3,
    )
    json_path.write_text(json.dumps(portable_payload, indent=2))

    logger.info(
        "Saved %s (%.1f KB) and %s (%.1f KB) | Parity max diff: full=%.2e, peak30=%.2e",
        joblib_path,
        joblib_path.stat().st_size / 1024.0,
        json_path,
        json_path.stat().st_size / 1024.0,
        diff_f,
        diff_p,
    )
    return portable_payload


def print_report(report: Dict[str, Any]) -> None:
    oos = report["walk_forward_oos_report"]
    ds = report["dataset_summary"]
    print("\n" + "=" * 98)
    print("DASHPREDY FOREX AI META-GATEKEEPER — PURGED ROLLING WALK-FORWARD OOS REPORT (1.2 PIP SPREAD)")
    print("=" * 98)
    print(
        f"Universe: {ds['pairs']} FX Majors | Span: {ds['history_start']} -> {ds['history_end']} | "
        f"Folds: {ds['walk_forward_folds']} (Rolling {ds['rolling_train_days']}d, Purge {ds['purge_gap_hours']}h) | OOS Setups: {oos['oos_candidates']}"
    )
    print(
        f"OOS Calibration: Full-TP AUC={oos['oos_roc_auc_full_tp']:.4f} (Brier={oos['oos_brier_full_tp']:.4f}) | "
        f"30% Peak-TP AUC={oos['oos_roc_auc_peak30']:.4f} (Brier={oos['oos_brier_peak30']:.4f})"
    )

    print("\n--- BEFORE vs INTERMEDIATE vs AFTER (STITCHED 18-FOLD OUT-OF-SAMPLE) ---")
    header = f"{'Mode':<56} {'Trades':>6} {'WR%':>7} {'PF':>6} {'Exp(R)':>8} {'Tot(R)':>8} {'MaxDD%':>7} {'Sharpe':>7}"
    print(header)
    print("-" * len(header))
    for _k, m in oos["benchmarks"].items():
        print(
            f"{m['mode']:<56} {m['trades']:>6} {m['win_rate_pct']:>6.2f}% "
            f"{m['profit_factor']:>6.3f} {m['expectancy_r']:>+8.4f} {m['total_r']:>+8.2f} "
            f"{m['max_dd_pct']:>6.2f}% {m['sharpe']:>7.2f}"
        )

    print("\n--- FOLD-BY-FOLD WALK-FORWARD OOS BREAKDOWN (18 PURGED FOLDS) ---")
    for f in oos["folds"]:
        print(
            f"Fold {f['fold']:>2} [{f['test_start']}..{f['test_end']}] "
            f"AUC(F/P30)={f['auc_full_tp']:.3f}/{f['auc_peak30']:.3f} | "
            f"Before1H={f['before_1h_total_r']:>+6.1f}R -> "
            f"AI-Full={f['ai_full_total_r']:>+6.1f}R ({f['ai_full_trades']:>2}t) | "
            f"AI-Peak30-A+={f['ai_peak30_aplus_total_r']:>+5.1f}R ({f['ai_peak30_aplus_trades']:>2}t, WR={f['ai_peak30_aplus_wr_pct']:>5.1f}%)"
        )

    print("\n--- PER-PAIR OOS PERFORMANCE (AFTER FOREX AI) ---")
    for sym, pm in oos["per_pair_oos"].items():
        mf = pm["full_tp_standard"]
        mp = pm["peak30_aplus"]
        print(
            f"{sym}: FullTP-Std[{mf['trades']:>3}t WR={mf['win_rate_pct']:>5.1f}% PF={mf['profit_factor']:>5.2f} Tot={mf['total_r']:>+6.1f}R] | "
            f"Peak30-A+[{mp['trades']:>2}t WR={mp['win_rate_pct']:>5.1f}% PF={mp['profit_factor']:>5.2f} Tot={mp['total_r']:>+5.1f}R]"
        )

    print("\n--- PER-ENGINE OOS PERFORMANCE (AFTER FOREX AI) ---")
    for eng, em in oos["per_engine_oos"].items():
        mf = em["full_tp_standard"]
        mp = em["peak30_aplus"]
        print(
            f"{eng:<24}: FullTP-Std[{mf['trades']:>3}t WR={mf['win_rate_pct']:>5.1f}% PF={mf['profit_factor']:>5.2f} Tot={mf['total_r']:>+6.1f}R] | "
            f"Peak30-A+[{mp['trades']:>3}t WR={mp['win_rate_pct']:>5.1f}% PF={mp['profit_factor']:>5.2f} Tot={mp['total_r']:>+5.1f}R]"
        )

    print("\n--- 15M MULTI-TIMEFRAME OOS VERIFICATION (ZERO-LEAKAGE TRANSFER) ---")
    v15 = oos["mtf_15m_verification"]
    print(f"Window: {v15['window_start']} -> {v15['window_end']} | Institutional Candidates: {v15['candidates_institutional']}")
    for k in ("before_15m_full_tp", "before_15m_peak30", "after_15m_ai_full_tp", "after_15m_ai_peak30"):
        m = v15[k]
        print(
            f"  {m['mode']:<44} {m['trades']:>4}t | WR={m['win_rate_pct']:>5.2f}% | "
            f"PF={m['profit_factor']:>5.3f} | Exp={m['expectancy_r']:>+7.4f}R | Tot={m['total_r']:>+6.2f}R | DD={m['max_dd_pct']:>5.2f}%"
        )

    print("\n--- TOP 10 INSTITUTIONAL FX FEATURES (GAIN + SIGNED LOGISTIC WEIGHT) ---")
    for fi in report["feature_importances"][:10]:
        print(
            f"  {fi['feature']:<26} gain(F/P30)={fi['lgbm_gain_full_tp']:.3f}/{fi['lgbm_gain_peak30']:.3f} "
            f"| logW(F/P30)={fi['logistic_weight_full_tp']:+.3f}/{fi['logistic_weight_peak30']:+.3f}"
        )

    pc = report["parity_check"]
    print(
        f"\nPortable JSON <-> Joblib Parity Check ({pc['samples_checked']} samples): "
        f"PASSED={pc['passed']} (max diff full={pc['max_abs_diff_full_tp']:.2e}, peak30={pc['max_abs_diff_peak30']:.2e})"
    )


if __name__ == "__main__":
    payload = run_training_and_validation()
    print_report(payload)
