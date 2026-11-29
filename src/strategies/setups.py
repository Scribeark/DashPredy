"""
src/strategies/setups.py
Multi-Discipline Automated Setup Engine & Stop-Loss / Take-Profit Discipline Resolver.

Implements three institutional rule-based setup generators:
1. SMC Liquidity Sweep + Rejection (`smc_sweep`)
2. Volatility Squeeze Breakout (`vol_squeeze_breakout`)
3. Institutional Trend Pullback (`trend_pullback`)

Plus `resolve_stops_for_signal()` so external TradingView webhooks without SL/TP
receive automatic ATR / market-structure Stop Loss and R-multiple Take Profit levels.
"""

from dataclasses import asdict, dataclass
from datetime import datetime
from typing import Dict, List, Optional, Tuple
import numpy as np
import pandas as pd


from src.config import is_tradfi_symbol


STRATEGY_IDS: Dict[str, int] = {
    "smc_sweep": 0,
    "vol_squeeze_breakout": 1,
    "trend_pullback": 2,
    "tradingview_webhook": 3,
}


@dataclass
class TradeSetup:
    timestamp: datetime
    bar_index: int
    symbol: str
    side: int  # +1 = BUY/LONG, -1 = SELL/SHORT
    strategy: str
    entry_price: float
    sl_price: float
    tp_price: float
    rr_ratio: float
    atr_at_entry: float
    market_regime: str
    reason: str

    @property
    def direction(self) -> str:
        return "BUY" if self.side == 1 else "SELL"

    @property
    def stop_distance(self) -> float:
        return abs(self.entry_price - self.sl_price)

    @property
    def sl_dist_atr(self) -> float:
        return self.stop_distance / max(self.atr_at_entry, 1e-9)

    def to_dict(self) -> Dict:
        d = asdict(self)
        d["direction"] = self.direction
        d["stop_distance"] = self.stop_distance
        return d


def _apply_cooldown(signal_mask: np.ndarray, cooldown_bars: int) -> np.ndarray:
    """Suppress repeated triggers within `cooldown_bars` after an active signal."""
    if cooldown_bars <= 1:
        return signal_mask
    out = np.zeros_like(signal_mask, dtype=bool)
    next_allowed = 0
    for i in range(len(signal_mask)):
        if i >= next_allowed and signal_mask[i]:
            out[i] = True
            next_allowed = i + cooldown_bars
    return out


def resolve_stops_for_signal(
    df_bars: pd.DataFrame,
    side: int,
    entry_price: Optional[float] = None,
    discipline: str = "structure_atr",
    rr_ratio: float = 2.0,
    atr_multiplier: float = 1.5,
    swing_lookback: int = 10,
) -> Tuple[float, float, float]:
    """
    Compute disciplined (entry_price, sl_price, tp_price) from recent OHLCV + ATR bars
    when an external signal (e.g. TradingView alert) omits SL/TP or requests auto-SL.

    Disciplines:
    - 'atr': Fixed ATR multiple stop (`entry -/+ atr_multiplier * ATR`)
    - 'structure_atr': Recent N-bar swing low/high padded by `0.25 * ATR` (clamped to [0.6, 3.0] ATR)
    - 'candle_wick': Signal candle low/high padded by `0.30 * ATR` (clamped to [0.6, 2.5] ATR)
    """
    if len(df_bars) < 2:
        raise ValueError("At least 2 historical bars are required to compute structure/ATR stops.")

    last = df_bars.iloc[-1]
    entry = float(entry_price) if entry_price is not None else float(last["close"])

    if "atr_14" in df_bars.columns and not pd.isna(last["atr_14"]) and float(last["atr_14"]) > 0:
        atr = float(last["atr_14"])
    else:
        tr = (df_bars["high"] - df_bars["low"]).tail(14)
        atr = float(tr.mean()) if len(tr) > 0 and float(tr.mean()) > 0 else entry * 0.01

    window = df_bars.tail(max(swing_lookback, 2))
    min_dist = 0.60 * atr
    max_dist = 3.00 * atr

    if discipline == "atr":
        sl_dist = atr_multiplier * atr
    elif discipline == "candle_wick":
        raw_sl = float(last["low"]) - 0.30 * atr if side == 1 else float(last["high"]) + 0.30 * atr
        raw_dist = (entry - raw_sl) if side == 1 else (raw_sl - entry)
        sl_dist = float(np.clip(raw_dist, min_dist, 2.50 * atr))
    else:  # 'structure_atr'
        if side == 1:
            swing_low = float(window["low"].min())
            raw_dist = entry - (swing_low - 0.25 * atr)
        else:
            swing_high = float(window["high"].max())
            raw_dist = (swing_high + 0.25 * atr) - entry
        sl_dist = float(np.clip(raw_dist, min_dist, max_dist))

    sl_price = entry - side * sl_dist
    tp_price = entry + side * sl_dist * rr_ratio
    return entry, float(sl_price), float(tp_price)


class SmcSweepReversalStrategy:
    """
    Discipline 1: Institutional Liquidity Sweep (Stop-Hunt Rejection).
    Enters when price sweeps a 20-bar liquidity pool (`sweep_bullish > 0` or `sweep_bearish > 0`)
    and closes back inside the range without extreme momentum exhaustion.
    Stop Loss sits beyond the sweep wick + 0.30 ATR; Take Profit targets 2.0R.
    """

    name = "smc_sweep"

    def __init__(self, rr_ratio: float = 2.4, cooldown_bars: int = 10, min_sl_pct: float = 0.010):
        self.rr_ratio = rr_ratio
        self.cooldown_bars = cooldown_bars
        self.min_sl_pct = min_sl_pct

    def scan(self, df: pd.DataFrame, symbol: str) -> List[TradeSetup]:
        if len(df) < 30:
            return []

        close = df["close"].to_numpy(dtype=np.float64)
        high = df["high"].to_numpy(dtype=np.float64)
        low = df["low"].to_numpy(dtype=np.float64)
        atr = df["atr_14"].to_numpy(dtype=np.float64)
        rsi = df["rsi_14"].to_numpy(dtype=np.float64)
        sw_bull = df["sweep_bullish"].to_numpy(dtype=np.float64)
        sw_bear = df["sweep_bearish"].to_numpy(dtype=np.float64)
        regimes = df["market_regime"].astype(str).to_numpy()
        timestamps = df["timestamp"].tolist()

        long_raw = (sw_bull > 0.0005) & (rsi < 65.0) & (atr > 0)
        short_raw = (sw_bear > 0.0005) & (rsi > 35.0) & (atr > 0)

        long_sig = _apply_cooldown(long_raw, self.cooldown_bars)
        short_sig = _apply_cooldown(short_raw & (~long_sig), self.cooldown_bars)

        setups: List[TradeSetup] = []
        for idx in np.flatnonzero(long_sig | short_sig):
            side = 1 if long_sig[idx] else -1
            entry = float(close[idx])
            atr_val = float(atr[idx])
            if side == 1:
                raw_dist = entry - (float(low[idx]) - 0.30 * atr_val)
                reason = f"Bullish 20-bar liquidity sweep ({sw_bull[idx]*100:.2f}% wick rejection)"
            else:
                raw_dist = (float(high[idx]) + 0.30 * atr_val) - entry
                reason = f"Bearish 20-bar liquidity sweep ({sw_bear[idx]*100:.2f}% wick rejection)"

            sl_dist = float(np.clip(raw_dist, max(0.80 * atr_val, entry * self.min_sl_pct), 3.00 * atr_val))
            sl = entry - side * sl_dist
            tp = entry + side * sl_dist * self.rr_ratio
            setups.append(
                TradeSetup(
                    timestamp=timestamps[idx],
                    bar_index=int(idx),
                    symbol=symbol,
                    side=side,
                    strategy=self.name,
                    entry_price=entry,
                    sl_price=sl,
                    tp_price=tp,
                    rr_ratio=self.rr_ratio,
                    atr_at_entry=atr_val,
                    market_regime=str(regimes[idx]),
                    reason=reason,
                )
            )
        return setups


class VolatilitySqueezeBreakoutStrategy:
    """
    Discipline 2: Volatility Compression Squeeze Breakout.
    Waits for trailing 3-bar volatility compression (< 0.80) followed by a clean close
    breaking the prior 20-bar Donchian channel aligned with EMA20/SMA50 structure.
    Stop Loss at 1.4 ATR; Take Profit at 2.4R to capture expansion tails.
    """

    name = "vol_squeeze_breakout"

    def __init__(
        self,
        rr_ratio: float = 2.5,
        compression_max: float = 0.80,
        cooldown_bars: int = 12,
        min_sl_pct: float = 0.010,
    ):
        self.rr_ratio = rr_ratio
        self.compression_max = compression_max
        self.cooldown_bars = cooldown_bars
        self.min_sl_pct = min_sl_pct

    def scan(self, df: pd.DataFrame, symbol: str) -> List[TradeSetup]:
        if len(df) < 55:
            return []

        close_s = df["close"]
        prior_high_20 = df["high"].shift(1).rolling(20).max().to_numpy(dtype=np.float64)
        prior_low_20 = df["low"].shift(1).rolling(20).min().to_numpy(dtype=np.float64)
        recent_comp = df["vol_compression_14_100"].shift(1).rolling(3).min().to_numpy(dtype=np.float64)

        close = close_s.to_numpy(dtype=np.float64)
        ema20 = df["ema_20"].to_numpy(dtype=np.float64)
        sma50 = df["sma_50"].to_numpy(dtype=np.float64)
        atr = df["atr_14"].to_numpy(dtype=np.float64)
        regimes = df["market_regime"].astype(str).to_numpy()
        timestamps = df["timestamp"].tolist()

        squeezed = recent_comp < self.compression_max
        long_raw = squeezed & (close > prior_high_20) & (ema20 >= sma50) & (atr > 0)
        short_raw = squeezed & (close < prior_low_20) & (ema20 <= sma50) & (atr > 0)

        long_sig = _apply_cooldown(long_raw, self.cooldown_bars)
        short_sig = _apply_cooldown(short_raw & (~long_sig), self.cooldown_bars)

        setups: List[TradeSetup] = []
        for idx in np.flatnonzero(long_sig | short_sig):
            side = 1 if long_sig[idx] else -1
            entry = float(close[idx])
            atr_val = float(atr[idx])
            sl_dist = max(1.40 * atr_val, entry * self.min_sl_pct)
            sl = entry - side * sl_dist
            tp = entry + side * sl_dist * self.rr_ratio
            dir_lbl = "upside" if side == 1 else "downside"
            setups.append(
                TradeSetup(
                    timestamp=timestamps[idx],
                    bar_index=int(idx),
                    symbol=symbol,
                    side=side,
                    strategy=self.name,
                    entry_price=entry,
                    sl_price=sl,
                    tp_price=tp,
                    rr_ratio=self.rr_ratio,
                    atr_at_entry=atr_val,
                    market_regime=str(regimes[idx]),
                    reason=f"Volatility squeeze ({recent_comp[idx]:.2f}) {dir_lbl} 20-bar breakout",
                )
            )
        return setups


class TrendPullbackStrategy:
    """
    Discipline 3: Institutional EMA20 Pullback in Established SMA50 Trend.
    Enters when price pulls back to test EMA20 inside a rising/falling SMA50 trend
    and prints a confirmation candle back in trend direction.
    Stop Loss sits beyond the 6-bar pullback swing + 0.20 ATR; Take Profit targets 2.0R.
    """

    name = "trend_pullback"

    def __init__(self, rr_ratio: float = 2.4, cooldown_bars: int = 10, min_sl_pct: float = 0.010):
        self.rr_ratio = rr_ratio
        self.cooldown_bars = cooldown_bars
        self.min_sl_pct = min_sl_pct

    def scan(self, df: pd.DataFrame, symbol: str) -> List[TradeSetup]:
        if len(df) < 60:
            return []

        close = df["close"].to_numpy(dtype=np.float64)
        open_ = df["open"].to_numpy(dtype=np.float64)
        high = df["high"].to_numpy(dtype=np.float64)
        low = df["low"].to_numpy(dtype=np.float64)
        ema20 = df["ema_20"].to_numpy(dtype=np.float64)
        sma50 = df["sma_50"].to_numpy(dtype=np.float64)
        sma50_prev = df["sma_50"].shift(8).to_numpy(dtype=np.float64)
        rsi = df["rsi_14"].to_numpy(dtype=np.float64)
        atr = df["atr_14"].to_numpy(dtype=np.float64)
        swing_low_6 = df["low"].rolling(6).min().to_numpy(dtype=np.float64)
        swing_high_6 = df["high"].rolling(6).max().to_numpy(dtype=np.float64)
        regimes = df["market_regime"].astype(str).to_numpy()
        timestamps = df["timestamp"].tolist()

        uptrend = (ema20 > sma50) & (sma50 > sma50_prev) & (close > sma50)
        downtrend = (ema20 < sma50) & (sma50 < sma50_prev) & (close < sma50)

        long_pullback = (
            uptrend
            & (low <= ema20 * 1.002)
            & (close > ema20)
            & (close > open_)
            & (rsi >= 38.0)
            & (rsi <= 62.0)
            & (atr > 0)
        )
        short_pullback = (
            downtrend
            & (high >= ema20 * 0.998)
            & (close < ema20)
            & (close < open_)
            & (rsi >= 38.0)
            & (rsi <= 62.0)
            & (atr > 0)
        )

        long_sig = _apply_cooldown(long_pullback, self.cooldown_bars)
        short_sig = _apply_cooldown(short_pullback & (~long_sig), self.cooldown_bars)

        setups: List[TradeSetup] = []
        for idx in np.flatnonzero(long_sig | short_sig):
            side = 1 if long_sig[idx] else -1
            entry = float(close[idx])
            atr_val = float(atr[idx])
            if side == 1:
                raw_dist = entry - (float(swing_low_6[idx]) - 0.20 * atr_val)
                reason = "Uptrend EMA20 pullback bounce with bullish confirmation"
            else:
                raw_dist = (float(swing_high_6[idx]) + 0.20 * atr_val) - entry
                reason = "Downtrend EMA20 pullback rejection with bearish confirmation"

            sl_dist = float(np.clip(raw_dist, max(0.80 * atr_val, entry * self.min_sl_pct), 3.00 * atr_val))
            sl = entry - side * sl_dist
            tp = entry + side * sl_dist * self.rr_ratio
            setups.append(
                TradeSetup(
                    timestamp=timestamps[idx],
                    bar_index=int(idx),
                    symbol=symbol,
                    side=side,
                    strategy=self.name,
                    entry_price=entry,
                    sl_price=sl,
                    tp_price=tp,
                    rr_ratio=self.rr_ratio,
                    atr_at_entry=atr_val,
                    market_regime=str(regimes[idx]),
                    reason=reason,
                )
            )
        return setups


class MultiStrategyScanner:
    """Runs all enabled setup strategies and deduplicates simultaneous same-bar signals."""

    def __init__(self, strategies: Optional[List] = None):
        self.strategies = strategies or [
            VolatilitySqueezeBreakoutStrategy(),
            TrendPullbackStrategy(),
            SmcSweepReversalStrategy(),
        ]

    @classmethod
    def for_symbol(cls, symbol: str, rr_ratio: float = 2.5) -> "MultiStrategyScanner":
        """Factory returning asset-class-calibrated scanner (TradFi FX/Gold/Indices vs Crypto)."""
        if is_tradfi_symbol(symbol):
            min_sl = 0.0012  # ~12 bps floor (scales naturally with 0.80-1.40x ATR)
            cd = 10
        else:
            min_sl = 0.0120  # 1.2% floor on 1h crypto so taker fees don't dominate R
            cd = 12
        return cls(
            [
                VolatilitySqueezeBreakoutStrategy(rr_ratio=rr_ratio, cooldown_bars=cd, min_sl_pct=min_sl),
                TrendPullbackStrategy(rr_ratio=rr_ratio, cooldown_bars=cd, min_sl_pct=min_sl),
                SmcSweepReversalStrategy(rr_ratio=rr_ratio, cooldown_bars=cd, min_sl_pct=min_sl),
            ]
        )

    def scan_all(self, df: pd.DataFrame, symbol: str) -> List[TradeSetup]:
        all_setups: List[TradeSetup] = []
        for strat in self.strategies:
            all_setups.extend(strat.scan(df, symbol))

        # Sort chronologically and keep at most one setup per bar_index (priority = strategy list order)
        seen_bars = set()
        deduped: List[TradeSetup] = []
        for s in sorted(all_setups, key=lambda x: (x.bar_index, STRATEGY_IDS.get(x.strategy, 99))):
            if s.bar_index not in seen_bars:
                seen_bars.add(s.bar_index)
                deduped.append(s)
        return deduped

    def scan_latest_bar(self, df: pd.DataFrame, symbol: str) -> Optional[TradeSetup]:
        """Return setup triggered on the most recent closed bar, if any."""
        if len(df) == 0:
            return None
        last_idx = len(df) - 1
        setups = self.scan_all(df, symbol)
        for s in reversed(setups):
            if s.bar_index == last_idx:
                return s
        return None
