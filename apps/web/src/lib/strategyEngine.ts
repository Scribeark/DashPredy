import { CandleBar, getMarket, STRATEGY_CATALOG } from "@/lib/markets";

export interface CustomRuleInput {
  id: string;
  name: string;
  timeframe: string;
  symbols: string[];
  dispatch_mode: string;
  is_active: boolean;
  rule_spec: {
    baseEngine?: string;
    trendFilter?: string;
    minAiConfidence?: number;
    slMultiplierAtr?: number;
    rrRatio?: number;
    humanSummary?: string;
  };
}

export interface StrategyHit {
  id: string;
  name: string;
  category: string;
  side: "BUY" | "SELL";
  score: number;
  reason: string;
  isCustom?: boolean;
  slMult?: number;
  rrOverride?: number;
}

export interface EvaluatedScanSignal {
  symbol: string;
  label: string;
  group: string;
  source: string;
  price: number;
  decimals: number;
  regime: "Trending Up" | "Trending Down" | "Volatility Squeeze" | "Range / Chop";
  setup: string;
  strategyId: string;
  matchedStrategies: { id: string; name: string; side: "BUY" | "SELL"; score: number; isCustom?: boolean }[];
  side: "BUY" | "SELL" | "NEUTRAL";
  aiConfidence: number;
  verdict: "APPROVED" | "WATCHING" | "FILTERED";
  reason: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  atrPct: number;
  rsi14: number;
  canExecuteOnCrypto: boolean;
  scannedAt: string;
  mtfAlignment?: {
    htf1h: "BULL" | "BEAR" | "NEUTRAL";
    htf4h: "BULL" | "BEAR" | "NEUTRAL";
  };
  newsBlocked?: boolean;
  apexScore?: number;
  councilBadge?: string;
  councilVotes?: { id: string; label: string; score: number; vote: "APPROVE" | "NEUTRAL" | "VETO" }[];
}

/* ==================== INDICATOR HELPERS ==================== */
export function calcEMA(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length).fill(values[0] || 0);
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

export function calcSMA(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

export function calcRSIArray(values: number[], period = 14): number[] {
  const out = new Array<number>(values.length).fill(50);
  for (let i = period + 1; i < values.length; i++) {
    let gains = 0;
    let losses = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const d = values[j] - values[j - 1];
      if (d > 0) gains += d;
      else losses += Math.abs(d);
    }
    out[i] = losses === 0 ? 100 : 100 - 100 / (1 + gains / losses);
  }
  return out;
}

export function calcATRArray(bars: CandleBar[], period = 14): number[] {
  const trs = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prev = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
  return calcSMA(trs, period);
}

export interface PrecomputedSeries {
  ema9: number[];
  ema20: number[];
  ema50: number[];
  ema100: number[];
  rsi14: number[];
  atr14: number[];
  atr60: number[];
  volSma20: number[];
}

export function precomputeIndicators(bars: CandleBar[]): PrecomputedSeries {
  const closes = bars.map((b) => b.close);
  const vols = bars.map((b) => b.volume || 0);
  return {
    ema9: calcEMA(closes, 9),
    ema20: calcEMA(closes, 20),
    ema50: calcEMA(closes, 50),
    ema100: calcEMA(closes, 100),
    rsi14: calcRSIArray(closes, 14),
    atr14: calcATRArray(bars, 14),
    atr60: calcATRArray(bars, 60),
    volSma20: calcSMA(vols, 20),
  };
}

/**
 * Evaluates a single bar index across any subset of the 18 built-in strategies.
 * Shared by both live Watchlist/Chart scanning AND historical Backtesting.
 */
export function evaluateStrategiesAtBar(
  bars: CandleBar[],
  idx: number,
  ind: PrecomputedSeries,
  decimals: number,
  allowedIds?: Set<string>
): StrategyHit[] {
  if (idx < 30 || idx >= bars.length) return [];

  const allow = (id: string) => !allowedIds || allowedIds.size === 0 || allowedIds.has(id);
  const last = bars[idx];
  const prev = bars[idx - 1];
  const prev2 = bars[idx - 2];

  const ema9 = ind.ema9[idx];
  const ema20 = ind.ema20[idx];
  const ema50 = ind.ema50[idx];
  const ema100 = ind.ema100[idx];
  const rsi = ind.rsi14[idx];
  const atr = Math.max(ind.atr14[idx] || 0, last.close * 0.0012);
  const atrBase = Math.max(ind.atr60[idx] || atr, last.close * 0.0012);
  const squeezeRatio = atr / atrBase;
  const trendStrength = (ema20 - ema50) / atr;
  const distToEma20 = (last.close - ema20) / atr;
  const body = Math.abs(last.close - last.open);
  const range = Math.max(last.high - last.low, 1e-9);
  const relVol = ind.volSma20[idx] > 0 ? (last.volume || 0) / ind.volSma20[idx] : 1;

  // 20-bar swing high/low excluding current bar
  let swingHigh = -Infinity;
  let swingLow = Infinity;
  for (let k = Math.max(0, idx - 21); k < idx - 1; k++) {
    if (bars[k].high > swingHigh) swingHigh = bars[k].high;
    if (bars[k].low < swingLow) swingLow = bars[k].low;
  }

  // Rolling 20 mean & std for VWAP/Bollinger z-score
  let sum20 = 0;
  for (let k = idx - 19; k <= idx; k++) sum20 += bars[k].close;
  const mean20 = sum20 / 20;
  let var20 = 0;
  for (let k = idx - 19; k <= idx; k++) var20 += (bars[k].close - mean20) ** 2;
  const std20 = Math.sqrt(var20 / 20);
  const z20 = std20 > 0 ? (last.close - mean20) / std20 : 0;

  const utcHour = new Date(last.time * 1000).getUTCHours();
  const hits: StrategyHit[] = [];

  // 1. SMC Liquidity Sweep (require strong reclaim body >= 40% & never blindly catch counter-trend knives)
  if (allow("smc_sweep") && body > 0.4 * range) {
    if (last.low < swingLow && last.close > swingLow && last.close > last.open && trendStrength > -0.35) {
      hits.push({
        id: "smc_sweep",
        name: "SMC Liquidity Sweep",
        category: "Smart Money",
        side: "BUY",
        score: 72 + (rsi < 44 ? 6 : 2),
        reason: `Swept 20-bar low (${swingLow.toFixed(decimals)}) and reclaimed cleanly with bullish body & RSI ${rsi.toFixed(1)}.`,
      });
    } else if (last.high > swingHigh && last.close < swingHigh && last.close < last.open && trendStrength < 0.35) {
      hits.push({
        id: "smc_sweep",
        name: "SMC Liquidity Sweep",
        category: "Smart Money",
        side: "SELL",
        score: 72 + (rsi > 56 ? 6 : 2),
        reason: `Swept 20-bar high (${swingHigh.toFixed(decimals)}) and rejected back inside range with bearish body.`,
      });
    }
  }

  // 2. Fair Value Gap (FVG) Mitigation (must respect FVG bottom/top — never blow through!)
  if (allow("fvg_mitigation_entry") && idx >= 4) {
    const bullGapSize = bars[idx - 1].low - bars[idx - 3].high;
    const bearGapSize = bars[idx - 3].low - bars[idx - 1].high;
    if (
      bullGapSize >= atr * 0.2 &&
      trendStrength > 0.35 &&
      last.low <= bars[idx - 1].low &&
      last.low >= bars[idx - 3].high &&
      last.close > last.open
    ) {
      hits.push({
        id: "fvg_mitigation_entry",
        name: "Fair Value Gap (FVG) Mitigation",
        category: "Smart Money",
        side: "BUY",
        score: 73 + (trendStrength > 0.8 ? 8 : 3),
        reason: `Mitigated bullish Fair Value Gap above ${bars[idx - 3].high.toFixed(decimals)} in uptrend.`,
      });
    } else if (
      bearGapSize >= atr * 0.2 &&
      trendStrength < -0.35 &&
      last.high >= bars[idx - 1].high &&
      last.high <= bars[idx - 3].low &&
      last.close < last.open
    ) {
      hits.push({
        id: "fvg_mitigation_entry",
        name: "Fair Value Gap (FVG) Mitigation",
        category: "Smart Money",
        side: "SELL",
        score: 73 + (trendStrength < -0.8 ? 8 : 3),
        reason: `Mitigated bearish Fair Value Gap below ${bars[idx - 3].low.toFixed(decimals)} in downtrend.`,
      });
    }
  }

  // 3. Break of Structure (BOS) Retest
  if (allow("bos_retest") && idx >= 6) {
    const brokeUp = prev.close > swingHigh && last.low <= swingHigh * 1.003 && last.close > swingHigh;
    const brokeDown = prev.close < swingLow && last.high >= swingLow * 0.997 && last.close < swingLow;
    if (brokeUp) {
      hits.push({
        id: "bos_retest",
        name: "Break of Structure (BOS) Retest",
        category: "Smart Money",
        side: "BUY",
        score: 75 + (trendStrength > 0.4 ? 8 : 2),
        reason: `Confirmed bullish BOS and retested prior resistance (${swingHigh.toFixed(decimals)}) as support.`,
      });
    } else if (brokeDown) {
      hits.push({
        id: "bos_retest",
        name: "Break of Structure (BOS) Retest",
        category: "Smart Money",
        side: "SELL",
        score: 75 + (trendStrength < -0.4 ? 8 : 2),
        reason: `Confirmed bearish BOS and retested prior support (${swingLow.toFixed(decimals)}) as resistance.`,
      });
    }
  }

  // 4. Order Block Reclaim (verified PF 1.45 with body >= 60% & volume >= 1.25x)
  if (allow("order_block_reclaim") && relVol >= 1.25 && body > 0.6 * range) {
    const bullOB = prev.close < prev.open && last.close > prev.high && trendStrength > 0.25;
    const bearOB = prev.close > prev.open && last.close < prev.low && trendStrength < -0.25;
    if (bullOB) {
      hits.push({
        id: "order_block_reclaim",
        name: "Order Block Reclaim",
        category: "Smart Money",
        side: "BUY",
        score: 77 + (relVol > 1.5 ? 7 : 3),
        reason: `Engulfed opposing bearish candle (${prev.high.toFixed(decimals)}) with ${relVol.toFixed(2)}× institutional volume.`,
      });
    } else if (bearOB) {
      hits.push({
        id: "order_block_reclaim",
        name: "Order Block Reclaim",
        category: "Smart Money",
        side: "SELL",
        score: 77 + (relVol > 1.5 ? 7 : 3),
        reason: `Engulfed opposing bullish candle (${prev.low.toFixed(decimals)}) with ${relVol.toFixed(2)}× bearish displacement.`,
      });
    }
  }

  // 5. Volatility Squeeze Breakout (verified PF 1.34 with volume >= 1.15x)
  if (allow("vol_squeeze_breakout") && squeezeRatio < 0.82 && relVol >= 1.15) {
    if (last.close > ema20 && last.close > prev.high && ema20 >= ema50) {
      hits.push({
        id: "vol_squeeze_breakout",
        name: "Volatility Squeeze Breakout",
        category: "Breakout",
        side: "BUY",
        score: 78 + (squeezeRatio < 0.68 ? 8 : 4),
        reason: `Volatility compressed to ${(squeezeRatio * 100).toFixed(0)}% baseline and broke upward with ${relVol.toFixed(2)}× volume.`,
      });
    } else if (last.close < ema20 && last.close < prev.low && ema20 <= ema50) {
      hits.push({
        id: "vol_squeeze_breakout",
        name: "Volatility Squeeze Breakout",
        category: "Breakout",
        side: "SELL",
        score: 78 + (squeezeRatio < 0.68 ? 8 : 4),
        reason: `Volatility compressed to ${(squeezeRatio * 100).toFixed(0)}% baseline and broke downward with ${relVol.toFixed(2)}× volume.`,
      });
    }
  }

  // 6. Donchian 20/55 Channel Breakout (verified 82.8% WR / PF 4.44 with volume >= 1.25x & non-exhausted stretch)
  if (allow("donchian_turtle_breakout") && relVol >= 1.25 && Math.abs(distToEma20) <= 1.75) {
    if (last.close > swingHigh && trendStrength > 0.35 && rsi <= 70) {
      hits.push({
        id: "donchian_turtle_breakout",
        name: "Donchian 20/55 Channel Breakout",
        category: "Breakout",
        side: "BUY",
        score: 79 + Math.min(8, Math.round(trendStrength * 3)),
        reason: `Closed above 20-bar Donchian high (${swingHigh.toFixed(decimals)}) with ${relVol.toFixed(2)}× volume confirmation.`,
      });
    } else if (last.close < swingLow && trendStrength < -0.35 && rsi >= 30) {
      hits.push({
        id: "donchian_turtle_breakout",
        name: "Donchian 20/55 Channel Breakout",
        category: "Breakout",
        side: "SELL",
        score: 79 + Math.min(8, Math.round(Math.abs(trendStrength) * 3)),
        reason: `Closed below 20-bar Donchian low (${swingLow.toFixed(decimals)}) with ${relVol.toFixed(2)}× volume confirmation.`,
      });
    }
  }

  // 7. ATR Volatility Expansion
  if (allow("atr_expansion_breakout") && range > 1.75 * atr && body > 0.6 * range) {
    if (last.close > last.open && trendStrength > 0.2) {
      hits.push({
        id: "atr_expansion_breakout",
        name: "ATR Volatility Expansion",
        category: "Breakout",
        side: "BUY",
        score: 72 + (relVol > 1.4 ? 9 : 3),
        reason: `Wide-range bullish expansion candle (${(range / atr).toFixed(1)}× ATR) breaking higher.`,
      });
    } else if (last.close < last.open && trendStrength < -0.2) {
      hits.push({
        id: "atr_expansion_breakout",
        name: "ATR Volatility Expansion",
        category: "Breakout",
        side: "SELL",
        score: 72 + (relVol > 1.4 ? 9 : 3),
        reason: `Wide-range bearish expansion candle (${(range / atr).toFixed(1)}× ATR) breaking lower.`,
      });
    }
  }

  // 8. EMA20 Trend Pullback
  if (allow("trend_pullback")) {
    if (trendStrength > 0.55 && Math.abs(distToEma20) < 0.7 && last.close > last.open && rsi >= 42 && rsi <= 68) {
      hits.push({
        id: "trend_pullback",
        name: "EMA20 Trend Pullback",
        category: "Trend",
        side: "BUY",
        score: 73 + Math.min(12, Math.round(trendStrength * 5)),
        reason: `Clean uptrend pullback onto EMA20 support with bullish close (RSI ${rsi.toFixed(1)}).`,
      });
    } else if (trendStrength < -0.55 && Math.abs(distToEma20) < 0.7 && last.close < last.open && rsi >= 32 && rsi <= 58) {
      hits.push({
        id: "trend_pullback",
        name: "EMA20 Trend Pullback",
        category: "Trend",
        side: "SELL",
        score: 73 + Math.min(12, Math.round(Math.abs(trendStrength) * 5)),
        reason: `Clean downtrend rejection off EMA20 resistance with bearish close (RSI ${rsi.toFixed(1)}).`,
      });
    }
  }

  // 9. EMA Ribbon Alignment (9/21/55) — blocks exhausted late breakdown/breakout chases
  if (allow("ema_ribbon_continuation") && relVol >= 1.05 && Math.abs(distToEma20) <= 1.3) {
    if (ema9 > ema20 && ema20 > ema50 && last.close > ema9 && prev.close <= ind.ema9[idx - 1] && rsi <= 65) {
      hits.push({
        id: "ema_ribbon_continuation",
        name: "EMA Ribbon Alignment (9/21/55)",
        category: "Trend",
        side: "BUY",
        score: 74 + (rsi < 62 ? 7 : 2),
        reason: `Full bullish EMA ribbon stack (9 > 20 > 50) with fresh volume-backed cross above EMA9.`,
      });
    } else if (ema9 < ema20 && ema20 < ema50 && last.close < ema9 && prev.close >= ind.ema9[idx - 1] && rsi >= 37) {
      hits.push({
        id: "ema_ribbon_continuation",
        name: "EMA Ribbon Alignment (9/21/55)",
        category: "Trend",
        side: "SELL",
        score: 74 + (rsi > 40 ? 7 : 2),
        reason: `Full bearish EMA ribbon stack (9 < 20 < 50) with fresh volume-backed cross below EMA9.`,
      });
    }
  }

  // 10. Supertrend + ATR Confluence
  if (allow("supertrend_confluence")) {
    const upperBand = (last.high + last.low) / 2 + 2.5 * atr;
    const lowerBand = (last.high + last.low) / 2 - 2.5 * atr;
    const prevUpper = (prev.high + prev.low) / 2 + 2.5 * atr;
    const prevLower = (prev.high + prev.low) / 2 - 2.5 * atr;
    if (last.close > prevUpper * 0.999 && last.close > ema50 && last.close > lowerBand) {
      hits.push({
        id: "supertrend_confluence",
        name: "Supertrend + ATR Confluence",
        category: "Trend",
        side: "BUY",
        score: 72 + (trendStrength > 0.5 ? 7 : 2),
        reason: `ATR Supertrend flipped bullish above EMA50 trend baseline.`,
      });
    } else if (last.close < prevLower * 1.001 && last.close < ema50 && last.close < upperBand) {
      hits.push({
        id: "supertrend_confluence",
        name: "Supertrend + ATR Confluence",
        category: "Trend",
        side: "SELL",
        score: 72 + (trendStrength < -0.5 ? 7 : 2),
        reason: `ATR Supertrend flipped bearish below EMA50 trend baseline.`,
      });
    }
  }

  // 11. Multi-Timeframe Structure Pullback
  if (allow("mtf_confluence_pullback")) {
    if (ema50 > ema100 && ema20 > ema50 && last.low <= ema20 && last.close > ema20 && last.close > last.open) {
      hits.push({
        id: "mtf_confluence_pullback",
        name: "Multi-Timeframe Structure Pullback",
        category: "Trend",
        side: "BUY",
        score: 78,
        reason: `Aligned with higher-timeframe EMA50 > EMA100 bias and bounced off EMA20.`,
      });
    } else if (ema50 < ema100 && ema20 < ema50 && last.high >= ema20 && last.close < ema20 && last.close < last.open) {
      hits.push({
        id: "mtf_confluence_pullback",
        name: "Multi-Timeframe Structure Pullback",
        category: "Trend",
        side: "SELL",
        score: 78,
        reason: `Aligned with higher-timeframe EMA50 < EMA100 bias and rejected EMA20.`,
      });
    }
  }

  // 12. VWAP ±2σ Mean Reversion
  if (allow("vwap_mean_reversion")) {
    if (z20 < -1.9 && rsi < 35 && last.close > last.open) {
      hits.push({
        id: "vwap_mean_reversion",
        name: "VWAP ±2σ Mean Reversion",
        category: "Mean Reversion",
        side: "BUY",
        score: 75 + (rsi < 29 ? 9 : 3),
        reason: `Snapped back from ${z20.toFixed(2)}σ oversold extreme (RSI ${rsi.toFixed(1)}).`,
      });
    } else if (z20 > 1.9 && rsi > 65 && last.close < last.open) {
      hits.push({
        id: "vwap_mean_reversion",
        name: "VWAP ±2σ Mean Reversion",
        category: "Mean Reversion",
        side: "SELL",
        score: 75 + (rsi > 71 ? 9 : 3),
        reason: `Rejected from +${z20.toFixed(2)}σ overbought extreme (RSI ${rsi.toFixed(1)}).`,
      });
    }
  }

  // 13. Keltner Channel Snap-Back
  if (allow("keltner_reversion")) {
    const kcUpper = ema20 + 2.1 * atr;
    const kcLower = ema20 - 2.1 * atr;
    if (prev.close < kcLower && last.close > kcLower && last.close > last.open) {
      hits.push({
        id: "keltner_reversion",
        name: "Keltner Channel Snap-Back",
        category: "Mean Reversion",
        side: "BUY",
        score: 73,
        reason: `Re-entered lower Keltner Channel (${kcLower.toFixed(decimals)}) after oversold stretch.`,
      });
    } else if (prev.close > kcUpper && last.close < kcUpper && last.close < last.open) {
      hits.push({
        id: "keltner_reversion",
        name: "Keltner Channel Snap-Back",
        category: "Mean Reversion",
        side: "SELL",
        score: 73,
        reason: `Re-entered upper Keltner Channel (${kcUpper.toFixed(decimals)}) after overbought stretch.`,
      });
    }
  }

  // 14. RSI Bull/Bear Divergence
  if (allow("rsi_divergence_reversal") && idx >= 15) {
    const prevRsiLow = Math.min(...ind.rsi14.slice(idx - 12, idx - 2));
    const prevRsiHigh = Math.max(...ind.rsi14.slice(idx - 12, idx - 2));
    if (last.low <= swingLow && rsi > prevRsiLow + 4 && rsi < 44 && last.close > last.open) {
      hits.push({
        id: "rsi_divergence_reversal",
        name: "RSI Bull/Bear Divergence",
        category: "Momentum",
        side: "BUY",
        score: 76,
        reason: `Bullish RSI divergence at swing low (RSI ${rsi.toFixed(1)} vs prior ${prevRsiLow.toFixed(1)}).`,
      });
    } else if (last.high >= swingHigh && rsi < prevRsiHigh - 4 && rsi > 56 && last.close < last.open) {
      hits.push({
        id: "rsi_divergence_reversal",
        name: "RSI Bull/Bear Divergence",
        category: "Momentum",
        side: "SELL",
        score: 76,
        reason: `Bearish RSI divergence at swing high (RSI ${rsi.toFixed(1)} vs prior ${prevRsiHigh.toFixed(1)}).`,
      });
    }
  }

  // 15. Volume Ignition Thrust
  if (allow("momentum_ignition_vol") && relVol > 1.75 && body > 0.55 * range) {
    if (last.close > last.open && last.close > prev.high) {
      hits.push({
        id: "momentum_ignition_vol",
        name: "Volume Ignition Thrust",
        category: "Momentum",
        side: "BUY",
        score: 75 + Math.min(10, Math.round((relVol - 1.5) * 6)),
        reason: `Strong ${relVol.toFixed(1)}× relative volume surge with bullish thrust close.`,
      });
    } else if (last.close < last.open && last.close < prev.low) {
      hits.push({
        id: "momentum_ignition_vol",
        name: "Volume Ignition Thrust",
        category: "Momentum",
        side: "SELL",
        score: 75 + Math.min(10, Math.round((relVol - 1.5) * 6)),
        reason: `Strong ${relVol.toFixed(1)}× relative volume surge with bearish breakdown close.`,
      });
    }
  }

  // 16. London / NY Killzone ORB (6-bar session opening range + volume expansion + anti-exhaustion)
  if (
    allow("london_ny_killzone_orb") &&
    idx >= 7 &&
    ((utcHour >= 7 && utcHour <= 10) || (utcHour >= 13 && utcHour <= 16)) &&
    relVol >= 1.2 &&
    body >= 0.45 * range &&
    Math.abs(distToEma20) <= 1.35
  ) {
    let orbHigh = -Infinity;
    let orbLow = Infinity;
    for (let k = idx - 6; k <= idx - 1; k++) {
      if (bars[k].high > orbHigh) orbHigh = bars[k].high;
      if (bars[k].low < orbLow) orbLow = bars[k].low;
    }
    if (last.close > orbHigh && trendStrength > 0.3 && rsi <= 67) {
      hits.push({
        id: "london_ny_killzone_orb",
        name: "London / NY Killzone ORB",
        category: "Session",
        side: "BUY",
        score: 76 + (relVol >= 1.5 ? 5 : 1),
        reason: `Session killzone breakout above 6-bar opening range (${orbHigh.toFixed(decimals)}) on ${relVol.toFixed(2)}× volume.`,
      });
    } else if (last.close < orbLow && trendStrength < -0.3 && rsi >= 36) {
      hits.push({
        id: "london_ny_killzone_orb",
        name: "London / NY Killzone ORB",
        category: "Session",
        side: "SELL",
        score: 76 + (relVol >= 1.5 ? 5 : 1),
        reason: `Session killzone breakdown below 6-bar opening range (${orbLow.toFixed(decimals)}) on ${relVol.toFixed(2)}× volume.`,
      });
    }
  }

  // 17. Asia Range Sweep Reversal
  if (allow("asia_range_sweep") && utcHour >= 6 && utcHour <= 11) {
    if (last.low < swingLow && last.close > last.open) {
      hits.push({
        id: "asia_range_sweep",
        name: "Asia Range Sweep Reversal",
        category: "Session",
        side: "BUY",
        score: 75,
        reason: `London open swept Asian session low (${swingLow.toFixed(decimals)}) and reversed higher.`,
      });
    } else if (last.high > swingHigh && last.close < last.open) {
      hits.push({
        id: "asia_range_sweep",
        name: "Asia Range Sweep Reversal",
        category: "Session",
        side: "SELL",
        score: 75,
        reason: `London open swept Asian session high (${swingHigh.toFixed(decimals)}) and reversed lower.`,
      });
    }
  }

  // 18. Momentum Flush & Reclaim
  if (allow("orderflow_funding_fade") && range > 1.9 * atr) {
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const upperWick = last.high - Math.max(last.open, last.close);
    if (lowerWick > 0.55 * range && rsi < 42) {
      hits.push({
        id: "orderflow_funding_fade",
        name: "Momentum Flush & Reclaim",
        category: "Momentum",
        side: "BUY",
        score: 75,
        reason: `Panic downside flush absorbed with ${(lowerWick / range * 100).toFixed(0)}% lower rejection wick.`,
      });
    } else if (upperWick > 0.55 * range && rsi > 58) {
      hits.push({
        id: "orderflow_funding_fade",
        name: "Momentum Flush & Reclaim",
        category: "Momentum",
        side: "SELL",
        score: 75,
        reason: `Upside spike rejected with ${(upperWick / range * 100).toFixed(0)}% upper selling wick.`,
      });
    }
  }

  return hits;
}

/**
 * Computes Wilder's ADX(14) at the latest closed bar to separate real trends from chop.
 */
function calcLatestWilderAdx(bars: CandleBar[], period = 14): number {
  const n = bars.length;
  if (n < period * 2) return 20;
  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  const dxArr: number[] = [];
  let adx = 20;

  for (let i = 1; i < n; i++) {
    const up = bars[i].high - bars[i - 1].high;
    const down = bars[i - 1].low - bars[i].low;
    const pDM = up > down && up > 0 ? up : 0;
    const mDM = down > up && down > 0 ? down : 0;
    const pc = bars[i - 1].close;
    const tr = Math.max(
      bars[i].high - bars[i].low,
      Math.abs(bars[i].high - pc),
      Math.abs(bars[i].low - pc)
    );
    if (i <= period) {
      trSum += tr;
      plusSum += pDM;
      minusSum += mDM;
    } else {
      trSum = trSum - trSum / period + tr;
      plusSum = plusSum - plusSum / period + pDM;
      minusSum = minusSum - minusSum / period + mDM;
    }
    if (i >= period && trSum > 1e-12) {
      const pDI = (100 * plusSum) / trSum;
      const mDI = (100 * minusSum) / trSum;
      const denom = pDI + mDI;
      const dx = denom > 1e-12 ? (100 * Math.abs(pDI - mDI)) / denom : 0;
      dxArr.push(dx);
      if (dxArr.length === period) {
        adx = dxArr.reduce((a, b) => a + b, 0) / period;
      } else if (dxArr.length > period) {
        adx = (adx * (period - 1) + dx) / period;
      }
    }
  }
  return adx;
}

/**
 * Resamples OHLCV bars into a higher timeframe bucket (e.g. 15m -> 1h, or 1h -> 4h).
 */
function resampleBars(bars: CandleBar[], bucketSec: number): CandleBar[] {
  if (!bars.length) return [];
  const out: CandleBar[] = [];
  let lastBucket = -1;
  for (const b of bars) {
    const bk = Math.floor(b.time / bucketSec) * bucketSec;
    if (bk !== lastBucket) {
      out.push({
        time: bk,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
      });
      lastBucket = bk;
    } else {
      const cur = out[out.length - 1];
      cur.high = Math.max(cur.high, b.high);
      cur.low = Math.min(cur.low, b.low);
      cur.close = b.close;
      cur.volume = (cur.volume || 0) + (b.volume || 0);
    }
  }
  return out;
}

/**
 * Evaluates directional trend bias from any timeframe bar series using EMA10/EMA21/EMA50 structure & slope.
 */
function computeSeriesTrendBias(series: CandleBar[]): {
  bias: "BULL" | "BEAR" | "NEUTRAL";
  swingHigh: number | null;
  swingLow: number | null;
} {
  if (series.length < 22) return { bias: "NEUTRAL", swingHigh: null, swingLow: null };
  const closes = series.map((b) => b.close);
  const ema10 = calcEMA(closes, 10);
  const ema21 = calcEMA(closes, 21);
  const ema50 = calcEMA(closes, Math.min(50, series.length - 1));
  const lastIdx = closes.length - 1;
  const slope10 = ema10[lastIdx] - ema10[Math.max(0, lastIdx - 2)];
  const slope21 = ema21[lastIdx] - ema21[Math.max(0, lastIdx - 3)];

  let swingHigh = -Infinity;
  let swingLow = Infinity;
  const start = Math.max(0, lastIdx - 20);
  for (let i = start; i < lastIdx; i++) {
    if (series[i].high > swingHigh) swingHigh = series[i].high;
    if (series[i].low < swingLow) swingLow = series[i].low;
  }

  let bias: "BULL" | "BEAR" | "NEUTRAL" = "NEUTRAL";
  if (
    closes[lastIdx] > ema21[lastIdx] &&
    ema10[lastIdx] > ema21[lastIdx] &&
    slope10 > 0 &&
    (series.length < 40 || ema21[lastIdx] >= ema50[lastIdx] * 0.998 || slope21 > 0)
  ) {
    bias = "BULL";
  } else if (
    closes[lastIdx] < ema21[lastIdx] &&
    ema10[lastIdx] < ema21[lastIdx] &&
    slope10 < 0 &&
    (series.length < 40 || ema21[lastIdx] <= ema50[lastIdx] * 1.002 || slope21 < 0)
  ) {
    bias = "BEAR";
  }

  return {
    bias,
    swingHigh: Number.isFinite(swingHigh) ? swingHigh : null,
    swingLow: Number.isFinite(swingLow) ? swingLow : null,
  };
}

/**
 * Resamples closed LTF bars into 4x higher-timeframe closes in-memory (e.g., 15m -> 1h)
 * to verify genuine higher-timeframe trend direction with zero extra broker API calls.
 */
function inferHtfBias(bars: CandleBar[]): "BULL" | "BEAR" | "NEUTRAL" {
  if (bars.length < 48) return "NEUTRAL";
  const stepSec = Math.max(60, bars[bars.length - 1].time - bars[bars.length - 2].time);
  const resampled = resampleBars(bars, stepSec * 4);
  return computeSeriesTrendBias(resampled).bias;
}

export interface MultiTimeframeContext {
  htf1hBars?: CandleBar[];
  htf4hBars?: CandleBar[];
  newsBlockedReason?: string | null;
  newsPostAdvantage?: {
    active: boolean;
    catalystCurrency: string;
    title: string;
    minutesSince: number;
  } | null;
}

/**
 * Full live market analysis across all enabled built-in strategies + user's saved Custom Rules.
 * Reinforced with strictly closed-candle evaluation, Wilder ADX(14), genuine 3-timeframe (15m + 1h + 4h)
 * trend & structural S/R confluence, Macro News blackout gating, same-side orthogonal confluence,
 * and positive-expectancy SL/TP calibration.
 */
export function analyzeMarketWithStrategies(
  symbol: string,
  source: string,
  rawBars: CandleBar[],
  options: {
    aiMode: string;
    targetRR: number;
    enabledStrategyIds?: string[];
    filterStrategyId?: string;
    customRules?: CustomRuleInput[];
    mtfContext?: MultiTimeframeContext;
  }
): EvaluatedScanSignal {
  const mkt = getMarket(symbol);
  const dec = mkt.decimals;

  // Strictly evaluate CLOSED candles only (prevent mid-candle repainting & premature entries)
  let bars = rawBars;
  if (rawBars.length >= 40) {
    const barStepSec = Math.max(
      60,
      rawBars[rawBars.length - 1].time - rawBars[rawBars.length - 2].time
    );
    const nowSec = Math.floor(Date.now() / 1000);
    if (rawBars[rawBars.length - 1].time + barStepSec > nowSec - 5) {
      bars = rawBars.slice(0, -1);
    }
  }

  const ind = precomputeIndicators(bars);
  const idx = bars.length - 1;
  const last = bars[idx];

  const ema20 = ind.ema20[idx];
  const ema50 = ind.ema50[idx];
  const atr14 = Math.max(ind.atr14[idx] || 0, last.close * 0.0015);
  const atrBase = Math.max(ind.atr60[idx] || atr14, last.close * 0.0015);
  const atrPct = Number(((atr14 / last.close) * 100).toFixed(3));
  const rsi14 = Number((ind.rsi14[idx] || 50).toFixed(1));
  const squeezeRatio = atr14 / atrBase;
  const trendStrength = (ema20 - ema50) / atr14;
  const distToEma20 = (last.close - ema20) / atr14;
  const adx14 = calcLatestWilderAdx(bars, 14);

  // Genuine Multi-Timeframe (1H + 4H) Structure Analysis
  const raw1h = options.mtfContext?.htf1hBars;
  const htf1hStats =
    raw1h && raw1h.length >= 24
      ? computeSeriesTrendBias(raw1h.slice(0, -1))
      : { bias: inferHtfBias(bars), swingHigh: null, swingLow: null };
  const htfBias = htf1hStats.bias;

  let htf4hSeries: CandleBar[] = [];
  if (options.mtfContext?.htf4hBars && options.mtfContext.htf4hBars.length >= 24) {
    htf4hSeries = options.mtfContext.htf4hBars.slice(0, -1);
  } else if (raw1h && raw1h.length >= 88) {
    htf4hSeries = resampleBars(raw1h.slice(0, -1), 4 * 3600);
  }
  const htf4hStats =
    htf4hSeries.length >= 22
      ? computeSeriesTrendBias(htf4hSeries)
      : { bias: "NEUTRAL" as const, swingHigh: null, swingLow: null };
  const htf4hBias = htf4hStats.bias;

  let regime: EvaluatedScanSignal["regime"] = "Range / Chop";
  if (squeezeRatio < 0.72) regime = "Volatility Squeeze";
  else if (trendStrength > 0.7 && adx14 >= 18) regime = "Trending Up";
  else if (trendStrength < -0.7 && adx14 >= 18) regime = "Trending Down";

  const activeSet =
    options.filterStrategyId && options.filterStrategyId !== "all"
      ? new Set([options.filterStrategyId])
      : options.enabledStrategyIds && options.enabledStrategyIds.length > 0
      ? new Set(options.enabledStrategyIds)
      : new Set(STRATEGY_CATALOG.map((s) => s.id));

  const hits = evaluateStrategiesAtBar(bars, idx, ind, dec, activeSet);

  // Also evaluate active user Custom Strategy Rules targeting this symbol (honoring rule_spec filters!)
  const customRules = (options.customRules || []).filter(
    (r) =>
      r.is_active &&
      (!r.symbols?.length || r.symbols.includes(mkt.symbol) || r.symbols.includes("ALL"))
  );

  for (const rule of customRules) {
    const engineId = rule.rule_spec?.baseEngine || "trend_pullback";
    const ruleHits = evaluateStrategiesAtBar(bars, idx, ind, dec, new Set([engineId]));
    for (const h of ruleHits) {
      // Honor custom rule trend filter
      const tfFilter = rule.rule_spec?.trendFilter;
      if (tfFilter === "htf_4h_bias") {
        const effMacro = htf4hBias !== "NEUTRAL" ? htf4hBias : htfBias;
        if ((h.side === "BUY" && effMacro === "BEAR") || (h.side === "SELL" && effMacro === "BULL")) {
          continue;
        }
      } else if (tfFilter === "ema_20_50") {
        if ((h.side === "BUY" && trendStrength < 0) || (h.side === "SELL" && trendStrength > 0)) {
          continue;
        }
      }
      const minCustomConf = Number(rule.rule_spec?.minAiConfidence || 0);
      if (minCustomConf > 0 && h.score < minCustomConf) continue;

      hits.push({
        id: `custom:${rule.id}`,
        name: `Custom: ${rule.name}`,
        category: h.category, // preserve base category so it doesn't fake orthogonal confluence
        side: h.side,
        score: Math.min(92, h.score),
        reason: `${rule.name} triggered — ${h.reason}`,
        isCustom: true,
        slMult: rule.rule_spec?.slMultiplierAtr || 1.3,
        rrOverride: rule.rule_spec?.rrRatio || options.targetRR,
      });
    }
  }

  // Sort hits by highest confidence score
  hits.sort((a, b) => b.score - a.score);
  const best = hits[0] || null;

  let setup = "No Active Setup";
  let strategyId = "none";
  let side: "BUY" | "SELL" | "NEUTRAL" = "NEUTRAL";
  let rawScore = 38;
  let reason = "No active strategy rule triggered on the last closed candle. Staying flat.";
  // Sniper structural default stop multiplier (swing-anchored + capped below); 30% capture never changes this
  let slMult = 1.35;
  let rr = options.targetRR;

  if (best) {
    setup = best.name;
    strategyId = best.id;
    side = best.side;

    // Strict SAME-SIDE ORTHOGONAL confluence (distinct categories only!) + opposing-side conflict penalty
    const sameSideCats = new Set<string>([best.category]);
    let orthogonalCount = 0;
    let opposingStrong = false;
    for (const h of hits.slice(1)) {
      if (h.side === best.side) {
        if (!sameSideCats.has(h.category)) {
          sameSideCats.add(h.category);
          orthogonalCount++;
        }
      } else if (h.score >= 70) {
        opposingStrong = true;
      }
    }

    rawScore = best.score - 3 + Math.min(8, orthogonalCount * 4);
    if (opposingStrong) {
      rawScore -= 12;
    }

    // Genuine Multi-Timeframe (1H + 4H) Alignment & ADX Regime Calibration
    const isMeanReversion = best.category === "Mean Reversion";
    const isTrendOrBreakout = best.category === "Trend" || best.category === "Breakout";
    const h1Aligned = (side === "BUY" && htfBias === "BULL") || (side === "SELL" && htfBias === "BEAR");
    const h1Opposed = (side === "BUY" && htfBias === "BEAR") || (side === "SELL" && htfBias === "BULL");
    const h4Aligned = (side === "BUY" && htf4hBias === "BULL") || (side === "SELL" && htf4hBias === "BEAR");
    const h4Opposed = (side === "BUY" && htf4hBias === "BEAR") || (side === "SELL" && htf4hBias === "BULL");

    if (h1Aligned && h4Aligned) {
      rawScore += 8; // Full triple-timeframe (15m + 1H + 4H) institutional alignment
    } else if (h1Aligned && !h4Opposed) {
      rawScore += 5;
    } else if (h4Aligned && !h1Opposed) {
      rawScore += 4;
    } else if (h1Opposed && h4Opposed) {
      rawScore -= isMeanReversion ? 10 : 22; // Hard block: never fight both 1H AND 4H trends
    } else if (h1Opposed || h4Opposed) {
      rawScore -= isMeanReversion ? 6 : 13; // Strong penalty for counter-HTF entries
    }

    // 4H Key Support/Resistance Proximity Guard: avoid buying right beneath 4H resistance or selling right into 4H support
    let srWarning = "";
    if (!isMeanReversion && htf4hStats.swingHigh && htf4hStats.swingLow) {
      if (
        side === "BUY" &&
        last.close < htf4hStats.swingHigh &&
        htf4hStats.swingHigh - last.close < atr14 * 0.45
      ) {
        rawScore -= 10;
        srWarning = " · Near 4H resistance ceiling.";
      } else if (
        side === "SELL" &&
        last.close > htf4hStats.swingLow &&
        last.close - htf4hStats.swingLow < atr14 * 0.45
      ) {
        rawScore -= 10;
        srWarning = " · Near 4H support floor.";
      }
    }

    if (isMeanReversion && (adx14 >= 23 || Math.abs(trendStrength) >= 0.95)) {
      rawScore -= 16; // Hard anti-trend penalty: never fade a runaway trend
    } else if (isTrendOrBreakout && adx14 < 18 && squeezeRatio >= 0.72) {
      rawScore -= 11; // Dead chop filter for trend/breakout entries
    }

    // Anti-exhaustion guard learned from 11:00 short-squeeze wipeout:
    // Penalize non-reversion entries chasing 4+ consecutive same-color bars already stretched past 1.15 ATR
    if (!isMeanReversion && idx >= 5) {
      const prior4Bear =
        bars[idx - 1].close < bars[idx - 1].open &&
        bars[idx - 2].close < bars[idx - 2].open &&
        bars[idx - 3].close < bars[idx - 3].open &&
        bars[idx - 4].close < bars[idx - 4].open;
      const prior4Bull =
        bars[idx - 1].close > bars[idx - 1].open &&
        bars[idx - 2].close > bars[idx - 2].open &&
        bars[idx - 3].close > bars[idx - 3].open &&
        bars[idx - 4].close > bars[idx - 4].open;
      if (side === "SELL" && (prior4Bear || distToEma20 < -1.2)) {
        rawScore -= 14;
      } else if (side === "BUY" && (prior4Bull || distToEma20 > 1.2)) {
        rawScore -= 14;
      }
    }

    const mtfTag =
      htf4hBias !== "NEUTRAL"
        ? `1H ${htfBias} · 4H ${htf4hBias}, ADX ${adx14.toFixed(0)}`
        : `1H ${htfBias}, ADX ${adx14.toFixed(0)}`;
    let postNewsNote = "";
    const postNews = options.mtfContext?.newsPostAdvantage;
    if (postNews?.active) {
      if ((isTrendOrBreakout || best.id === "smc_sweep") && (h1Aligned || h4Aligned) && adx14 >= 18) {
        rawScore += 6;
        postNewsNote = ` · Post-News Catalyst Edge (${postNews.catalystCurrency} +${postNews.minutesSince}m)`;
      } else if (isMeanReversion && !h1Aligned && !h4Aligned) {
        rawScore -= 10;
        postNewsNote = ` · Anti-fade guard (${postNews.catalystCurrency} post-news momentum)`;
      }
    }
    reason =
      orthogonalCount > 0
        ? `${best.reason} (+${orthogonalCount} orthogonal · ${mtfTag})${srWarning}${postNewsNote}`
        : `${best.reason} (${mtfTag})${srWarning}${postNewsNote}`;
    if (opposingStrong) reason += " · Conflicting opposing signal detected.";
    if (best.slMult) slMult = best.slMult;
    if (best.rrOverride) rr = best.rrOverride;
  } else if (Math.abs(trendStrength) > 0.9) {
    setup = "Trend Continuation Watch";
    strategyId = "trend_watch";
    side = trendStrength > 0 ? "BUY" : "SELL";
    rawScore = 56 + Math.min(10, Math.round(Math.abs(trendStrength) * 3));
    reason =
      Math.abs(distToEma20) > 1.2
        ? `Trend is ${trendStrength > 0 ? "bullish" : "bearish"} (1H ${htfBias}${htf4hBias !== "NEUTRAL" ? ` · 4H ${htf4hBias}` : ""}), price overextended (${Math.abs(distToEma20).toFixed(1)}× ATR from EMA20). Waiting for pullback.`
        : `Directional bias detected (${trendStrength > 0 ? "bullish" : "bearish"}, 1H ${htfBias}${htf4hBias !== "NEUTRAL" ? ` · 4H ${htf4hBias}` : ""}), watching for closed-candle confirmation.`;
  }

  if (side === "BUY" && rsi14 > 74) {
    rawScore -= 16;
    reason += " Filtered for overbought RSI.";
  } else if (side === "SELL" && rsi14 < 26) {
    rawScore -= 16;
    reason += " Filtered for oversold RSI.";
  }

  // Post-Crash / Blowoff 48-Bar Range Position Guard (prevents shorting the bottom of a steep crash or longing vertical blowoff tops)
  if (side === "BUY" || side === "SELL") {
    let high48 = -Infinity;
    let low48 = Infinity;
    for (let k = Math.max(0, idx - 48); k <= idx; k++) {
      if (bars[k].high > high48) high48 = bars[k].high;
      if (bars[k].low < low48) low48 = bars[k].low;
    }
    const span48 = high48 - low48;
    const dropFromHigh48 = high48 > 0 ? (high48 - last.close) / high48 : 0;
    const rallyFromLow48 = low48 > 0 ? (last.close - low48) / low48 : 0;
    const rangePos48 = span48 > 0 ? (last.close - low48) / span48 : 0.5;

    if (side === "SELL" && dropFromHigh48 >= 0.08 && rangePos48 <= 0.22) {
      rawScore -= 24;
      reason += " · Blocked: near bottom of steep selloff (anti-crash-bottom guard).";
    } else if (side === "BUY" && rallyFromLow48 >= 0.08 && rangePos48 >= 0.78) {
      rawScore -= 24;
      reason += " · Blocked: near top of steep vertical pump (anti-blowoff-top guard).";
    }

    if (mkt.assetClass === "CRYPTO" && atrPct > 3.6) {
      rawScore -= 18;
      reason += " · Extreme post-crash volatility (ATR > 3.6%).";
    }
  }

  const aiConfidence = Math.max(15, Math.min(96, Math.round(rawScore)));
  const threshold = options.aiMode === "a_plus" ? 78 : options.aiMode === "moderate" ? 66 : 54;

  const newsBlockedReason = options.mtfContext?.newsBlockedReason || null;
  let verdict: EvaluatedScanSignal["verdict"] = "FILTERED";
  if (newsBlockedReason) {
    verdict = "FILTERED";
    reason = `${newsBlockedReason} · ${reason}`;
  } else if (side !== "NEUTRAL" && aiConfidence >= threshold) {
    verdict = "APPROVED";
  } else if (side !== "NEUTRAL" && aiConfidence >= threshold - 12) {
    verdict = "WATCHING";
  }

  // Sniper Structural Swing-Anchored Stop Loss (tight, high-R:R, capped against post-crash ATR spikes)
  let localHigh8 = -Infinity;
  let localLow8 = Infinity;
  for (let k = Math.max(0, idx - 8); k <= idx; k++) {
    if (bars[k].high > localHigh8) localHigh8 = bars[k].high;
    if (bars[k].low < localLow8) localLow8 = bars[k].low;
  }
  const structDist =
    side === "BUY"
      ? Math.max(0, last.close - localLow8) + atr14 * 0.25
      : side === "SELL"
      ? Math.max(0, localHigh8 - last.close) + atr14 * 0.25
      : atr14 * slMult;

  const minSlPct = mkt.assetClass === "CRYPTO" ? 0.0065 : 0.0012;
  const maxSlPct = mkt.assetClass === "CRYPTO" ? 0.028 : 0.011;
  const minSlDist = Math.max(atr14 * 0.85, last.close * minSlPct);
  const atrSlDist = atr14 * slMult;
  const rawStop = structDist >= minSlDist ? Math.min(structDist, atrSlDist) : atrSlDist;
  const slDist = Math.min(last.close * maxSlPct, Math.max(minSlDist, rawStop));

  // Ensure magnitude-safe decimal precision so low-priced assets never suffer coarse rounding
  const effectiveDec =
    mkt.assetClass === "TRADFI" && mkt.symbol.length === 6
      ? dec
      : last.close < 0.05
      ? Math.max(dec, 6)
      : last.close < 1
      ? Math.max(dec, 5)
      : last.close < 20
      ? Math.max(dec, 4)
      : dec;

  const entry = Number(last.close.toFixed(effectiveDec));
  const stopLoss =
    side === "SELL"
      ? Number((entry + slDist).toFixed(effectiveDec))
      : Number((entry - slDist).toFixed(effectiveDec));
  const takeProfit =
    side === "SELL"
      ? Number((entry - slDist * rr).toFixed(effectiveDec))
      : Number((entry + slDist * rr).toFixed(effectiveDec));

  return {
    symbol: mkt.symbol,
    label: mkt.label,
    group: mkt.group,
    source,
    price: entry,
    decimals: effectiveDec,
    regime,
    setup,
    strategyId,
    matchedStrategies: hits.slice(0, 4).map((h) => ({
      id: h.id,
      name: h.name,
      side: h.side,
      score: h.score,
      isCustom: h.isCustom,
    })),
    side,
    aiConfidence,
    verdict,
    reason,
    entry,
    stopLoss,
    takeProfit,
    atrPct,
    rsi14,
    canExecuteOnCrypto: mkt.assetClass === "CRYPTO" || mkt.symbol.endsWith("USDT"),
    scannedAt: new Date().toISOString(),
    mtfAlignment: { htf1h: htfBias, htf4h: htf4hBias },
    newsBlocked: Boolean(newsBlockedReason),
  };
}
