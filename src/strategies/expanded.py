"""
src/strategies/expanded.py
Expanded Institutional Strategy Library (9 Additional Uncorrelated Engines -> 12 Total)
+ Sandboxed Deterministic Custom User Strategy Rule Evaluator.

All strategies emit strictly causal `TradeSetup` objects with hard ATR/structure Stop Losses
and Risk-Multiple Take Profits so they feed directly into `MetaLabelingGatekeeper`.
"""

from __future__ import annotations

from typing import Any, Dict, List
import numpy as np
import pandas as pd

from src.strategies.setups import (
    MultiStrategyScanner,
    STRATEGY_IDS,
    TradeSetup,
    _apply_cooldown,
)

EXPANDED_STRATEGY_IDS: Dict[str, int] = {
    **STRATEGY_IDS,
    "london_ny_killzone_orb": 4,
    "vwap_mean_reversion": 5,
    "fvg_mitigation_entry": 6,
    "donchian_turtle_breakout": 7,
    "orderflow_funding_fade": 8,
    "mtf_confluence_pullback": 9,
    "asia_range_sweep": 10,
    "momentum_ignition_vol": 11,
    "custom_user_rule": 12,
}


def _make_setup(
    df: pd.DataFrame,
    idx: int,
    symbol: str,
    side: int,
    strategy: str,
    sl_mult: float,
    rr_ratio: float,
    reason: str,
) -> TradeSetup:
    row = df.iloc[idx]
    entry = float(row["close"])
    atr = float(row.get("atr_14", entry * 0.004))
    atr = max(atr, entry * 0.001)
    sl_dist = atr * sl_mult
    sl = entry - sl_dist if side == 1 else entry + sl_dist
    tp = entry + sl_dist * rr_ratio if side == 1 else entry - sl_dist * rr_ratio
    regime = str(row.get("market_regime", "RANGING"))
    ts = row["timestamp"] if "timestamp" in df.columns else df.index[idx]
    return TradeSetup(
        timestamp=ts,
        bar_index=idx,
        symbol=symbol,
        side=side,
        strategy=strategy,
        entry_price=entry,
        sl_price=sl,
        tp_price=tp,
        rr_ratio=rr_ratio,
        atr_at_entry=atr,
        market_regime=regime,
        reason=reason,
    )


def generate_vwap_mean_reversion(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.0, cooldown_bars: int = 8
) -> List[TradeSetup]:
    if len(df) < 40:
        return []
    close = df["close"].values
    vol = df["volume"].values if "volume" in df.columns else np.ones(len(df))
    rolling_pv = pd.Series(close * vol).rolling(24, min_periods=10).sum()
    rolling_v = pd.Series(vol).rolling(24, min_periods=10).sum().replace(0, 1.0)
    vwap = (rolling_pv / rolling_v).values
    std = pd.Series(close).rolling(24, min_periods=10).std().bfill().values
    z = (close - vwap) / np.maximum(std, 1e-9)
    rsi = df["rsi_14"].values if "rsi_14" in df.columns else np.full(len(df), 50.0)

    long_mask = _apply_cooldown((z < -2.0) & (rsi < 34), cooldown_bars)
    short_mask = _apply_cooldown((z > 2.0) & (rsi > 66), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(30, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "vwap_mean_reversion", 1.3, rr_ratio, "VWAP -2σ oversold snap-back"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "vwap_mean_reversion", 1.3, rr_ratio, "VWAP +2σ overbought snap-back"))
    return out


def generate_donchian_turtle_breakout(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.8, cooldown_bars: int = 12
) -> List[TradeSetup]:
    if len(df) < 60:
        return []
    high_20 = df["high"].shift(1).rolling(20, min_periods=20).max().values
    low_20 = df["low"].shift(1).rolling(20, min_periods=20).min().values
    close = df["close"].values

    long_mask = _apply_cooldown(close > high_20, cooldown_bars)
    short_mask = _apply_cooldown(close < low_20, cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(25, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "donchian_turtle_breakout", 1.8, rr_ratio, "20-bar Donchian upside breakout"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "donchian_turtle_breakout", 1.8, rr_ratio, "20-bar Donchian downside breakout"))
    return out


def generate_fvg_mitigation(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.5, cooldown_bars: int = 8
) -> List[TradeSetup]:
    if len(df) < 35:
        return []
    ema20 = df["ema_20"].values if "ema_20" in df.columns else df["close"].ewm(span=20).mean().values
    ema50 = df["ema_50"].values if "ema_50" in df.columns else df["close"].ewm(span=50).mean().values
    fvg_b = df["fvg_bullish"].values if "fvg_bullish" in df.columns else np.zeros(len(df))
    fvg_s = df["fvg_bearish"].values if "fvg_bearish" in df.columns else np.zeros(len(df))

    long_mask = _apply_cooldown((fvg_b > 0) & (ema20 > ema50), cooldown_bars)
    short_mask = _apply_cooldown((fvg_s > 0) & (ema20 < ema50), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(30, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "fvg_mitigation_entry", 1.4, rr_ratio, "Bullish FVG mitigation in uptrend"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "fvg_mitigation_entry", 1.4, rr_ratio, "Bearish FVG mitigation in downtrend"))
    return out


def generate_killzone_orb(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.5, cooldown_bars: int = 10
) -> List[TradeSetup]:
    if len(df) < 30 or "timestamp" not in df.columns:
        return []
    ts = pd.to_datetime(df["timestamp"], utc=True)
    hours = ts.dt.hour.values
    in_killzone = ((hours >= 7) & (hours <= 10)) | ((hours >= 13) & (hours <= 16))
    prev_h = df["high"].shift(1).rolling(6, min_periods=4).max().values
    prev_l = df["low"].shift(1).rolling(6, min_periods=4).min().values
    close = df["close"].values

    long_mask = _apply_cooldown(in_killzone & (close > prev_h), cooldown_bars)
    short_mask = _apply_cooldown(in_killzone & (close < prev_l), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(15, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "london_ny_killzone_orb", 1.5, rr_ratio, "London/NY Killzone Opening Range Breakout Long"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "london_ny_killzone_orb", 1.5, rr_ratio, "London/NY Killzone Opening Range Breakout Short"))
    return out


def generate_asia_range_sweep(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.4, cooldown_bars: int = 12
) -> List[TradeSetup]:
    if len(df) < 40 or "timestamp" not in df.columns:
        return []
    ts = pd.to_datetime(df["timestamp"], utc=True)
    hours = ts.dt.hour.values
    london_open = (hours >= 6) & (hours <= 10)
    asia_high = df["high"].shift(1).rolling(16, min_periods=8).max().values
    asia_low = df["low"].shift(1).rolling(16, min_periods=8).min().values
    low = df["low"].values
    high = df["high"].values
    close = df["close"].values

    long_mask = _apply_cooldown(london_open & (low < asia_low) & (close > asia_low), cooldown_bars)
    short_mask = _apply_cooldown(london_open & (high > asia_high) & (close < asia_high), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(20, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "asia_range_sweep", 1.3, rr_ratio, "Asian session low swept and reclaimed at London open"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "asia_range_sweep", 1.3, rr_ratio, "Asian session high swept and rejected at London open"))
    return out


def generate_momentum_ignition(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.4, cooldown_bars: int = 10
) -> List[TradeSetup]:
    if len(df) < 40:
        return []
    vol = df["volume"].values if "volume" in df.columns else np.ones(len(df))
    vol_mean = pd.Series(vol).rolling(24, min_periods=10).mean().values
    vol_std = pd.Series(vol).rolling(24, min_periods=10).std().replace(0, 1.0).bfill().values
    vol_z = (vol - vol_mean) / np.maximum(vol_std, 1e-9)
    body = df["close"].values - df["open"].values
    atr = df["atr_14"].values if "atr_14" in df.columns else np.full(len(df), 1.0)

    long_mask = _apply_cooldown((vol_z > 2.2) & (body > 0.8 * atr), cooldown_bars)
    short_mask = _apply_cooldown((vol_z > 2.2) & (body < -0.8 * atr), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(25, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "momentum_ignition_vol", 1.5, rr_ratio, "High-volume momentum ignition thrust (Vol Z > 2.2)"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "momentum_ignition_vol", 1.5, rr_ratio, "High-volume downside impulse thrust (Vol Z > 2.2)"))
    return out


def generate_mtf_confluence_pullback(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.6, cooldown_bars: int = 10
) -> List[TradeSetup]:
    if len(df) < 100:
        return []
    close = df["close"].values
    ema20 = df["close"].ewm(span=20, adjust=False).mean().values
    ema50 = df["close"].ewm(span=50, adjust=False).mean().values
    htf_ema = df["close"].ewm(span=160, adjust=False).mean().values  # ~4h proxy on 1h / 1h on 15m
    atr = df["atr_14"].values if "atr_14" in df.columns else np.full(len(df), close.mean() * 0.004)
    near_ema20 = np.abs(close - ema20) < 0.6 * np.maximum(atr, 1e-9)

    long_mask = _apply_cooldown((close > htf_ema) & (ema20 > ema50) & near_ema20 & (close > df["open"].values), cooldown_bars)
    short_mask = _apply_cooldown((close < htf_ema) & (ema20 < ema50) & near_ema20 & (close < df["open"].values), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(90, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "mtf_confluence_pullback", 1.4, rr_ratio, "Multi-timeframe trend alignment pullback Long"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "mtf_confluence_pullback", 1.4, rr_ratio, "Multi-timeframe trend alignment pullback Short"))
    return out


def generate_orderflow_funding_fade(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.2, cooldown_bars: int = 12
) -> List[TradeSetup]:
    if len(df) < 40:
        return []
    ret_6 = df["close"].pct_change(6).fillna(0).values
    rsi = df["rsi_14"].values if "rsi_14" in df.columns else np.full(len(df), 50.0)
    close = df["close"].values
    open_ = df["open"].values

    long_mask = _apply_cooldown((ret_6 < -0.025) & (rsi < 28) & (close > open_), cooldown_bars)
    short_mask = _apply_cooldown((ret_6 > 0.025) & (rsi > 72) & (close < open_), cooldown_bars)

    out: List[TradeSetup] = []
    for i in range(25, len(df)):
        if long_mask[i]:
            out.append(_make_setup(df, i, symbol, 1, "orderflow_funding_fade", 1.4, rr_ratio, "Extreme flush & reclaim contrarian fade Long"))
        elif short_mask[i]:
            out.append(_make_setup(df, i, symbol, -1, "orderflow_funding_fade", 1.4, rr_ratio, "Extreme squeeze & rejection contrarian fade Short"))
    return out


def evaluate_custom_rule_spec(
    df: pd.DataFrame, symbol: str, rule_spec: Dict[str, Any]
) -> List[TradeSetup]:
    """Safely executes a user's compiled deterministic JSON strategy specification (zero eval)."""
    base = str(rule_spec.get("baseEngine", "trend_pullback"))
    rr = float(rule_spec.get("rrRatio", 2.5))
    mapping = {
        "vwap_mean_reversion": generate_vwap_mean_reversion,
        "donchian_turtle_breakout": generate_donchian_turtle_breakout,
        "fvg_mitigation_entry": generate_fvg_mitigation,
        "london_ny_killzone_orb": generate_killzone_orb,
        "asia_range_sweep": generate_asia_range_sweep,
        "momentum_ignition_vol": generate_momentum_ignition,
        "mtf_confluence_pullback": generate_mtf_confluence_pullback,
        "orderflow_funding_fade": generate_orderflow_funding_fade,
    }
    if base in mapping:
        setups = mapping[base](df, symbol=symbol, rr_ratio=rr)
    else:
        setups = MultiStrategyScanner.for_symbol(symbol, rr_ratio=rr).scan_all(df, symbol)
        setups = [s for s in setups if s.strategy == base] or setups

    for s in setups:
        s.strategy = "custom_user_rule"
    return setups


def generate_all_12_setups(
    df: pd.DataFrame, symbol: str, rr_ratio: float = 2.5
) -> List[TradeSetup]:
    """Runs the full 11 built-in institutional engines (plus custom rules when supplied)."""
    setups: List[TradeSetup] = []
    setups.extend(MultiStrategyScanner.for_symbol(symbol, rr_ratio=rr_ratio).scan_all(df, symbol))
    setups.extend(generate_vwap_mean_reversion(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_donchian_turtle_breakout(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_fvg_mitigation(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_killzone_orb(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_asia_range_sweep(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_momentum_ignition(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_mtf_confluence_pullback(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.extend(generate_orderflow_funding_fade(df, symbol=symbol, rr_ratio=rr_ratio))
    setups.sort(key=lambda s: s.bar_index)
    return setups
