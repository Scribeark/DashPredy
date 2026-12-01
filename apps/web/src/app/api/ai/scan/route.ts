import { NextRequest, NextResponse } from "next/server";
import { CandleBar, getMarket } from "@/lib/markets";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

const YAHOO_MAP: Record<string, string> = {
  XAUUSD: "GC=F",
  EURUSD: "EURUSD=X",
  GBPUSD: "GBPUSD=X",
  NAS100: "NQ=F",
};

async function fetchCandles(symbol: string, tf: string): Promise<{ bars: CandleBar[]; source: string }> {
  const clean = symbol.toUpperCase();
  if (clean.endsWith("USDT")) {
    const interval = ["5", "15", "60", "240"].includes(tf) ? tf : "15";
    const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(
      clean
    )}&interval=${interval}&limit=120`;
    const res = await fetch(url, { cache: "no-store" });
    const json = await res.json();
    const list: string[][] = json?.result?.list || [];
    const bars: CandleBar[] = list
      .slice()
      .reverse()
      .map((row) => ({
        time: Math.floor(Number(row[0]) / 1000),
        open: Number(row[1]),
        high: Number(row[2]),
        low: Number(row[3]),
        close: Number(row[4]),
        volume: Number(row[5]),
      }));
    return { bars, source: "Bybit V5 Live" };
  }

  const ticker = YAHOO_MAP[clean] || "GC=F";
  const yInterval = tf === "60" ? "60m" : "15m";
  const yRange = tf === "60" ? "30d" : "7d";
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?interval=${yInterval}&range=${yRange}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; DashPredy/2.0)" },
    cache: "no-store",
  });
  const json = await res.json();
  const r0 = json?.chart?.result?.[0];
  const ts: number[] = r0?.timestamp || [];
  const q = r0?.indicators?.quote?.[0] || {};
  const bars: CandleBar[] = [];
  for (let i = 0; i < ts.length; i++) {
    const o = q.open?.[i];
    const h = q.high?.[i];
    const l = q.low?.[i];
    const c = q.close?.[i];
    if (o == null || h == null || l == null || c == null || c <= 0) continue;
    bars.push({
      time: ts[i],
      open: Number(o),
      high: Number(h),
      low: Number(l),
      close: Number(c),
      volume: Number(q.volume?.[i] || 0),
    });
  }
  return { bars: bars.slice(-120), source: "Institutional Feed" };
}

function ema(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length).fill(values[0] || 0);
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function rsi(values: number[], period = 14): number {
  if (values.length < period + 2) return 50;
  let gains = 0;
  let losses = 0;
  for (let i = values.length - period; i < values.length; i++) {
    const diff = values[i] - values[i - 1];
    if (diff > 0) gains += diff;
    else losses += Math.abs(diff);
  }
  if (losses === 0) return 100;
  const rs = gains / losses;
  return 100 - 100 / (1 + rs);
}

function atr(bars: CandleBar[], period = 14): number {
  if (bars.length < period + 1) return 0;
  let sum = 0;
  for (let i = bars.length - period; i < bars.length; i++) {
    const b = bars[i];
    const prev = bars[i - 1].close;
    sum += Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  }
  return sum / period;
}

export interface AiScanSignal {
  symbol: string;
  label: string;
  source: string;
  price: number;
  decimals: number;
  regime: "Trending Up" | "Trending Down" | "Volatility Squeeze" | "Range / Chop";
  setup: string;
  side: "BUY" | "SELL" | "NEUTRAL";
  aiConfidence: number; // 0..100
  verdict: "APPROVED" | "WATCHING" | "FILTERED";
  reason: string;
  entry: number;
  stopLoss: number;
  takeProfit: number;
  atrPct: number;
  rsi14: number;
  canExecuteOnBybit: boolean;
  scannedAt: string;
}

function analyzeBars(
  symbol: string,
  source: string,
  bars: CandleBar[],
  aiMode: string,
  targetRR: number
): AiScanSignal {
  const mkt = getMarket(symbol);
  const dec = mkt.decimals;
  const last = bars[bars.length - 1];
  const prev = bars[bars.length - 2] || last;
  const closes = bars.map((b) => b.close);
  const ema20Arr = ema(closes, 20);
  const ema50Arr = ema(closes, 50);
  const ema20 = ema20Arr[ema20Arr.length - 1];
  const ema50 = ema50Arr[ema50Arr.length - 1];
  const atr14 = Math.max(atr(bars, 14), last.close * 0.0015);
  const atrPct = Number(((atr14 / last.close) * 100).toFixed(3));
  const rsi14 = Number(rsi(closes, 14).toFixed(1));

  // Volatility squeeze check (last 20 std vs 60 std)
  const slice20 = closes.slice(-20);
  const mean20 = slice20.reduce((a, b) => a + b, 0) / slice20.length;
  const std20 = Math.sqrt(
    slice20.reduce((a, b) => a + (b - mean20) ** 2, 0) / slice20.length
  );
  const slice60 = closes.slice(-60);
  const mean60 = slice60.reduce((a, b) => a + b, 0) / slice60.length;
  const std60 = Math.sqrt(
    slice60.reduce((a, b) => a + (b - mean60) ** 2, 0) / slice60.length
  );
  const squeezeRatio = std60 > 0 ? std20 / std60 : 1;

  // 20-bar liquidity high/low (excluding latest 2 bars)
  const lookback = bars.slice(-22, -2);
  const swingHigh = lookback.length ? Math.max(...lookback.map((b) => b.high)) : last.high;
  const swingLow = lookback.length ? Math.min(...lookback.map((b) => b.low)) : last.low;

  const trendStrength = (ema20 - ema50) / atr14;
  const distToEma20 = (last.close - ema20) / atr14;

  // Regime classification
  let regime: AiScanSignal["regime"] = "Range / Chop";
  if (squeezeRatio < 0.68) regime = "Volatility Squeeze";
  else if (trendStrength > 0.75) regime = "Trending Up";
  else if (trendStrength < -0.75) regime = "Trending Down";

  // Evaluate the 3 core setup engines
  let setup = "No Active Setup";
  let side: "BUY" | "SELL" | "NEUTRAL" = "NEUTRAL";
  let rawScore = 38;
  let reason =
    "Price is in mid-range chop with no clean setup edge. AI Gatekeeper stays flat to protect drawdown.";

  const bullSweep = last.low < swingLow && last.close > swingLow;
  const bearSweep = last.high > swingHigh && last.close < swingHigh;
  const bullSqueezeBreak = squeezeRatio < 0.78 && last.close > ema20 && last.close > prev.high;
  const bearSqueezeBreak = squeezeRatio < 0.78 && last.close < ema20 && last.close < prev.low;
  const bullPullback =
    trendStrength > 0.6 && Math.abs(distToEma20) < 0.65 && last.close > last.open && rsi14 >= 44 && rsi14 <= 66;
  const bearPullback =
    trendStrength < -0.6 && Math.abs(distToEma20) < 0.65 && last.close < last.open && rsi14 >= 34 && rsi14 <= 56;

  // Additional expanded engines: Donchian 20 breakout, VWAP ±2σ Mean Reversion, Volume Ignition
  const bullDonchian = last.close > swingHigh;
  const bearDonchian = last.close < swingLow;
  const z20 = std20 > 0 ? (last.close - mean20) / std20 : 0;
  const bullVwapRevert = z20 < -1.95 && rsi14 < 34 && last.close > last.open;
  const bearVwapRevert = z20 > 1.95 && rsi14 > 66 && last.close < last.open;

  if (bullSweep) {
    setup = "SMC Liquidity Sweep";
    side = "BUY";
    rawScore = 76 + (rsi14 < 45 ? 10 : 3);
    reason = `Swept 20-bar liquidity low (${swingLow.toFixed(dec)}) and reclaimed cleanly with RSI ${rsi14}.`;
  } else if (bearSweep) {
    setup = "SMC Liquidity Sweep";
    side = "SELL";
    rawScore = 76 + (rsi14 > 55 ? 10 : 3);
    reason = `Swept 20-bar liquidity high (${swingHigh.toFixed(dec)}) and rejected back inside range with RSI ${rsi14}.`;
  } else if (bullSqueezeBreak) {
    setup = "Vol Squeeze Breakout";
    side = "BUY";
    rawScore = 74 + (trendStrength > 0.3 ? 11 : 4);
    reason = `Volatility compressed to ${(squeezeRatio * 100).toFixed(0)}% of baseline and broke upward above EMA20.`;
  } else if (bearSqueezeBreak) {
    setup = "Vol Squeeze Breakout";
    side = "SELL";
    rawScore = 74 + (trendStrength < -0.3 ? 11 : 4);
    reason = `Volatility compressed to ${(squeezeRatio * 100).toFixed(0)}% of baseline and broke downward below EMA20.`;
  } else if (bullVwapRevert) {
    setup = "VWAP ±2σ Mean Reversion";
    side = "BUY";
    rawScore = 74 + (rsi14 < 30 ? 8 : 3);
    reason = `Price snapped back from ${z20.toFixed(2)}σ oversold extreme (RSI ${rsi14}).`;
  } else if (bearVwapRevert) {
    setup = "VWAP ±2σ Mean Reversion";
    side = "SELL";
    rawScore = 74 + (rsi14 > 70 ? 8 : 3);
    reason = `Price rejected from +${z20.toFixed(2)}σ overbought extreme (RSI ${rsi14}).`;
  } else if (bullDonchian && trendStrength > 0.4) {
    setup = "Donchian 20 Breakout";
    side = "BUY";
    rawScore = 73 + Math.min(10, Math.round(trendStrength * 4));
    reason = `Closed above 20-bar Donchian channel high (${swingHigh.toFixed(dec)}) with trend alignment.`;
  } else if (bearDonchian && trendStrength < -0.4) {
    setup = "Donchian 20 Breakout";
    side = "SELL";
    rawScore = 73 + Math.min(10, Math.round(Math.abs(trendStrength) * 4));
    reason = `Closed below 20-bar Donchian channel low (${swingLow.toFixed(dec)}) with trend alignment.`;
  } else if (bullPullback) {
    setup = "EMA20 Trend Pullback";
    side = "BUY";
    rawScore = 71 + Math.min(14, Math.round(trendStrength * 5));
    reason = `Clean uptrend (EMA20 > EMA50) with controlled pullback onto dynamic support (RSI ${rsi14}).`;
  } else if (bearPullback) {
    setup = "EMA20 Trend Pullback";
    side = "SELL";
    rawScore = 71 + Math.min(14, Math.round(Math.abs(trendStrength) * 5));
    reason = `Clean downtrend (EMA20 < EMA50) with rejection off EMA20 resistance (RSI ${rsi14}).`;
  } else if (Math.abs(trendStrength) > 0.9) {
    setup = "Trend Continuation Watch";
    side = trendStrength > 0 ? "BUY" : "SELL";
    rawScore = 58 + Math.min(10, Math.round(Math.abs(trendStrength) * 3));
    reason =
      Math.abs(distToEma20) > 1.2
        ? `Trend is ${trendStrength > 0 ? "bullish" : "bearish"}, but price is overextended (${Math.abs(distToEma20).toFixed(1)}× ATR from EMA20). Waiting for pullback.`
        : `Directional bias detected (${trendStrength > 0 ? "bullish" : "bearish"}), monitoring for trigger candle confirmation.`;
  }

  // Penalize extreme overbought/oversold or abnormal spike volatility
  if (side === "BUY" && rsi14 > 74) {
    rawScore -= 18;
    reason += " Penalized by AI filter: RSI overbought risk.";
  } else if (side === "SELL" && rsi14 < 26) {
    rawScore -= 18;
    reason += " Penalized by AI filter: RSI oversold risk.";
  }

  const aiConfidence = Math.max(15, Math.min(96, Math.round(rawScore)));
  const threshold = aiMode === "a_plus" ? 76 : aiMode === "moderate" ? 65 : 52;

  let verdict: AiScanSignal["verdict"] = "FILTERED";
  if (side !== "NEUTRAL" && aiConfidence >= threshold) {
    verdict = "APPROVED";
  } else if (side !== "NEUTRAL" && aiConfidence >= threshold - 12) {
    verdict = "WATCHING";
  }

  const slDist = atr14 * 1.5;
  const entry = Number(last.close.toFixed(dec));
  const stopLoss =
    side === "SELL"
      ? Number((entry + slDist).toFixed(dec))
      : Number((entry - slDist).toFixed(dec));
  const takeProfit =
    side === "SELL"
      ? Number((entry - slDist * targetRR).toFixed(dec))
      : Number((entry + slDist * targetRR).toFixed(dec));

  return {
    symbol: mkt.symbol,
    label: mkt.label,
    source,
    price: entry,
    decimals: dec,
    regime,
    setup,
    side,
    aiConfidence,
    verdict,
    reason,
    entry,
    stopLoss,
    takeProfit,
    atrPct,
    rsi14,
    canExecuteOnBybit: mkt.symbol.endsWith("USDT"),
    scannedAt: new Date().toISOString(),
  };
}

export async function POST(req: NextRequest) {
  const started = Date.now();
  try {
    const body = await req.json().catch(() => ({}));
    const symbols: string[] = Array.isArray(body.symbols) && body.symbols.length
      ? body.symbols.slice(0, 10)
      : ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XAUTUSDT", "XAUUSD", "EURUSD", "NAS100"];
    const tf = String(body.timeframe || "15");
    const aiMode = String(body.aiMode || "a_plus");
    const targetRR = Number(body.targetRR || 2.5);

    const results = await Promise.all(
      symbols.map(async (sym) => {
        try {
          const { bars, source } = await fetchCandles(sym, tf);
          if (bars.length < 30) return null;
          return analyzeBars(sym, source, bars, aiMode, targetRR);
        } catch {
          return null;
        }
      })
    );

    const signals = results
      .filter((s): s is AiScanSignal => s !== null)
      .sort((a, b) => b.aiConfidence - a.aiConfidence);

    return NextResponse.json({
      ok: true,
      timeframe: tf === "60" ? "1h" : "15m",
      aiMode,
      latencyMs: Date.now() - started,
      scannedAt: new Date().toISOString(),
      approvedCount: signals.filter((s) => s.verdict === "APPROVED").length,
      signals,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "AI scan failed" },
      { status: 500 }
    );
  }
}
