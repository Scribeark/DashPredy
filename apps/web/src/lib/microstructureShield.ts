import { CandleBar } from "./markets";

export interface MicrostructureCheckResult {
  passed: boolean;
  scorePenalty: number;
  reason?: string;
}

/**
 * DashPredy Microstructure Shield (Orderbook & Liquidity Engine).
 * Guards against thin liquidity vacuum candles, hostile opposing rejection wicks
 * on entry bars, and distorted high-wick traps.
 */
export function evaluateMicrostructureShield(
  bars: CandleBar[],
  side: "BUY" | "SELL"
): MicrostructureCheckResult {
  if (bars.length < 22) {
    return { passed: true, scorePenalty: 0 };
  }

  const idx = bars.length - 1;
  const last = bars[idx];
  const range = Math.max(1e-9, last.high - last.low);
  const upperWick = last.high - Math.max(last.open, last.close);
  const lowerWick = Math.min(last.open, last.close) - last.low;

  // Compute average volume over prior 20 bars
  let volSum = 0;
  let volCount = 0;
  for (let k = Math.max(0, idx - 20); k < idx; k++) {
    if ((bars[k].volume || 0) > 0) {
      volSum += bars[k].volume || 0;
      volCount++;
    }
  }
  const avgVol = volCount > 0 ? volSum / volCount : 0;
  const relVol = avgVol > 0 ? (last.volume || 0) / avgVol : 1.0;

  // 1. Liquidity vacuum guard (when volume feed is active)
  if (avgVol > 0 && last.volume != null && relVol < 0.18) {
    return {
      passed: false,
      scorePenalty: -18,
      reason: `Microstructure Shield VETO: illiquid vacuum candle (${(relVol * 100).toFixed(0)}% of 20-bar volume)`,
    };
  }

  // 2. Hostile opposing absorption wick guard (>68% opposing shadow)
  if (side === "BUY" && upperWick / range > 0.68 && last.close < last.open) {
    return {
      passed: false,
      scorePenalty: -16,
      reason: `Microstructure Shield VETO: ${(upperWick / range * 100).toFixed(0)}% upper selling rejection wick`,
    };
  }

  if (side === "SELL" && lowerWick / range > 0.68 && last.close > last.open) {
    return {
      passed: false,
      scorePenalty: -16,
      reason: `Microstructure Shield VETO: ${(lowerWick / range * 100).toFixed(0)}% lower absorption buying wick`,
    };
  }

  return {
    passed: true,
    scorePenalty: relVol >= 1.1 ? 2 : 0,
  };
}
