import forexAiWeightsRaw from "./forex_ai_weights.json";
import { CandleBar } from "./markets";
import { evaluateMacroNewsForSymbol, MacroNewsEvent } from "./macroNewsGuard";

export const FOREX_AI_PAIRS = [
  "EURUSD",
  "GBPUSD",
  "USDJPY",
  "AUDUSD",
  "USDCAD",
  "USDCHF",
  "EURGBP",
  "EURJPY",
  "GBPJPY",
] as const;

export type ForexAiPair = (typeof FOREX_AI_PAIRS)[number];

interface GbdtNode {
  f?: number;
  t?: number;
  l?: GbdtNode;
  r?: GbdtNode;
  v?: number;
}

interface HeadModel {
  ensemble_lgbm_weight: number;
  logistic: { weights: number[]; bias: number };
  gbdt: { init_score: number; n_trees: number; trees: GbdtNode[] };
}

interface ForexAiWeights {
  model_id: string;
  version: string;
  feature_names: string[];
  scaler: { mean: number[]; std: number[] };
  head_full_tp: HeadModel;
  head_peak30: HeadModel;
  live_regime_defaults: Record<
    string,
    {
      eng_trailing_r_90d: number;
      eng_trailing_p30_90d: number;
      style_spread_r_90d: number;
      style_spread_p30_90d: number;
    }
  >;
  engine_style_sign: Record<string, number>;
  thresholds: {
    full_tp_ev_standard: number;
    full_tp_ev_aplus: number;
    peak30_blend_ev_standard: number;
    peak30_blend_ev_aplus: number;
    blend_weights: { full_tp_ev: number; peak30_ev: number };
    rr_full: number;
    rr_peak30: number;
    assumed_spread_pips: number;
    assumed_cost_r: number;
  };
  session_rules: {
    london_killzone_utc: number[];
    ny_overlap_utc: number[];
    asian_session_utc: number[];
    rollover_blackout_utc: number[];
    min_adx_pullback: number;
    min_body_ratio_squeeze: number;
    max_same_currency_direction_positions: number;
    max_concurrent_fx_positions: number;
  };
}

const WEIGHTS = forexAiWeightsRaw as unknown as ForexAiWeights;

export interface ForexAiSignal {
  symbol: ForexAiPair;
  side: "BUY" | "SELL";
  engineId:
    | "smc_liq_sweep_bos"
    | "asia_range_sweep"
    | "mtf_ema20_pullback"
    | "london_ny_killzone_orb"
    | "vol_squeeze_breakout";
  engineName: string;
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  peak30Price: number;
  slPips: number;
  pFullTp: number;
  pPeak30: number;
  evFullTp: number;
  evPeak30: number;
  blendedEv: number;
  assurancePct: number;
  approved: boolean;
  reason: string;
  sessionTag: string;
}

const ENGINE_DISPLAY_NAMES: Record<ForexAiSignal["engineId"], string> = {
  smc_liq_sweep_bos: "FX AI · SMC Liquidity Sweep & BOS",
  asia_range_sweep: "FX AI · Asian Range Sweep",
  mtf_ema20_pullback: "FX AI · MTF EMA20 Pullback",
  london_ny_killzone_orb: "FX AI · London/NY Killzone ORB",
  vol_squeeze_breakout: "FX AI · Volatility Squeeze Breakout",
};

export function getFxPipSize(symbol: string): number {
  return symbol.toUpperCase().includes("JPY") ? 0.01 : 0.0001;
}

/**
 * Splits a 6-character G10 Forex pair into [base, quote] currencies.
 */
export function splitFxLegs(symbol: string): [string, string] | null {
  const clean = symbol.toUpperCase().replace(/[^A-Z]/g, "");
  if (clean.length === 6) {
    return [clean.slice(0, 3), clean.slice(3, 6)];
  }
  return null;
}

/**
 * Exact quote-to-USD pip value per standard lot (100,000 units).
 */
export function computeFxPipValueUsd(
  symbol: string,
  pairPrice: number,
  referencePrices: Record<string, number> = {}
): number {
  const legs = splitFxLegs(symbol);
  if (!legs || pairPrice <= 0) return 10;
  const [base, quote] = legs;
  const pip = getFxPipSize(symbol);
  const rawPerLot = 100000 * pip;

  if (quote === "USD") return rawPerLot;
  if (base === "USD") return rawPerLot / pairPrice;
  if (quote === "GBP") {
    const gbpusd = referencePrices.GBPUSD || 1.27;
    return rawPerLot * gbpusd;
  }
  if (quote === "JPY") {
    const usdjpy = referencePrices.USDJPY || 152.0;
    return rawPerLot / usdjpy;
  }
  if (quote === "CHF") {
    const usdchf = referencePrices.USDCHF || 0.88;
    return rawPerLot / usdchf;
  }
  if (quote === "CAD") {
    const usdcad = referencePrices.USDCAD || 1.38;
    return rawPerLot / usdcad;
  }
  return rawPerLot;
}

/**
 * 8-Currency-Leg & USD Basket Correlation Guard.
 * Prevents stacking correlated USD or JPY exposure across multiple FX pairs
 * (e.g., never allows Short EURUSD + Short GBPUSD + Long USDJPY + Long USDCHF).
 */
export function checkFxCurrencyLegGuard(
  openPositions: { symbol: string; side: "BUY" | "SELL" }[],
  candidateSymbol: string,
  candidateSide: "BUY" | "SELL",
  maxSameLegDirection = WEIGHTS.session_rules.max_same_currency_direction_positions || 2,
  maxConcurrentFx = WEIGHTS.session_rules.max_concurrent_fx_positions || 4
): { allowed: boolean; reason?: string } {
  const fxOpen = openPositions.filter((p) => splitFxLegs(p.symbol) !== null);
  if (fxOpen.length >= maxConcurrentFx) {
    return {
      allowed: false,
      reason: `Max concurrent Forex positions (${maxConcurrentFx}) reached`,
    };
  }

  const candLegs = splitFxLegs(candidateSymbol);
  if (!candLegs) return { allowed: true };

  // Count net directional legs across all currently open FX trades
  const legCount = new Map<string, number>();
  for (const pos of fxOpen) {
    const legs = splitFxLegs(pos.symbol);
    if (!legs) continue;
    const [b, q] = legs;
    const dir = pos.side === "BUY" ? 1 : -1;
    legCount.set(b, (legCount.get(b) || 0) + dir);
    legCount.set(q, (legCount.get(q) || 0) - dir);
  }

  const [cb, cq] = candLegs;
  const cDir = candidateSide === "BUY" ? 1 : -1;
  const nextBase = (legCount.get(cb) || 0) + cDir;
  const nextQuote = (legCount.get(cq) || 0) - cDir;

  if (Math.abs(nextBase) > maxSameLegDirection) {
    return {
      allowed: false,
      reason: `Currency-leg guard blocked ${candidateSymbol}: net ${cb} exposure would reach ${nextBase > 0 ? "+" : ""}${nextBase} (cap ±${maxSameLegDirection})`,
    };
  }
  if (Math.abs(nextQuote) > maxSameLegDirection) {
    return {
      allowed: false,
      reason: `Currency-leg guard blocked ${candidateSymbol}: net ${cq} exposure would reach ${nextQuote > 0 ? "+" : ""}${nextQuote} (cap ±${maxSameLegDirection})`,
    };
  }

  return { allowed: true };
}

/**
 * Checks whether current UTC time is inside FX rollover spread blackout
 * (20:30–23:30 UTC daily) or weekend market closure (Fri 19:55 UTC – Sun 22:00 UTC).
 */
export function getFxSessionStatus(now: Date = new Date()): {
  tradable: boolean;
  sessionTag: string;
  isLondonNy: boolean;
  reason?: string;
} {
  const day = now.getUTCDay(); // 0=Sun, 5=Fri, 6=Sat
  const hour = now.getUTCHours();
  const min = now.getUTCMinutes();
  const minsOfDay = hour * 60 + min;

  if (day === 6) {
    return { tradable: false, sessionTag: "Weekend Closed", isLondonNy: false, reason: "FX weekend closure" };
  }
  if (day === 5 && minsOfDay >= 19 * 60 + 55) {
    return { tradable: false, sessionTag: "Friday Curfew", isLondonNy: false, reason: "Friday FX weekend curfew (>=19:55 UTC)" };
  }
  if (day === 0 && hour < 22) {
    return { tradable: false, sessionTag: "Weekend Closed", isLondonNy: false, reason: "FX market opens Sunday 22:00 UTC" };
  }
  if (minsOfDay >= 20 * 60 + 30 && minsOfDay <= 23 * 60 + 30) {
    return {
      tradable: false,
      sessionTag: "Rollover Blackout",
      isLondonNy: false,
      reason: "FX daily rollover spread blackout (20:30–23:30 UTC)",
    };
  }
  if (hour >= 7 && hour <= 10) {
    return { tradable: true, sessionTag: "London Killzone", isLondonNy: true };
  }
  if (hour >= 12 && hour <= 16) {
    return { tradable: true, sessionTag: "London-NY Overlap", isLondonNy: true };
  }
  if (hour >= 0 && hour <= 6) {
    return { tradable: true, sessionTag: "Asian Session", isLondonNy: false };
  }
  return { tradable: true, sessionTag: hour === 11 ? "London Midday" : "NY Afternoon", isLondonNy: false };
}

function sigmoid(x: number): number {
  const c = Math.max(-35, Math.min(35, x));
  return 1 / (1 + Math.exp(-c));
}

function evalTree(node: GbdtNode, x: number[]): number {
  let cur: GbdtNode = node;
  while (cur.v === undefined) {
    const f = cur.f ?? 0;
    const t = cur.t ?? 0;
    const val = x[f] ?? 0;
    cur = val <= t ? (cur.l as GbdtNode) : (cur.r as GbdtNode);
  }
  return cur.v;
}

function predictHead(head: HeadModel, xScaled: number[]): number {
  // Logistic head
  let lin = head.logistic.bias;
  const w = head.logistic.weights;
  for (let i = 0; i < w.length; i++) {
    lin += w[i] * (xScaled[i] ?? 0);
  }
  const pLog = sigmoid(lin);

  // LightGBM GBDT head (exact bit-for-bit tree walk)
  let rawMargin = head.gbdt.init_score || 0;
  for (const tree of head.gbdt.trees) {
    rawMargin += evalTree(tree, xScaled);
  }
  const pLgbm = sigmoid(rawMargin);

  const wLgbm = head.ensemble_lgbm_weight;
  return wLgbm * pLgbm + (1 - wLgbm) * pLog;
}

/**
 * Evaluates our trained 26-feature Dual-Head Forex AI Meta-Gatekeeper natively in TypeScript.
 */
export function predictForexAiProbabilities(
  rawFeatures: number[],
  rrFull = WEIGHTS.thresholds.rr_full,
  rrPeak30 = WEIGHTS.thresholds.rr_peak30
) {
  const { mean, std } = WEIGHTS.scaler;
  const xScaled = rawFeatures.map((v, i) => {
    const finite = Number.isFinite(v) ? v : 0;
    const s = std[i] && std[i] > 1e-12 ? std[i] : 1;
    return (finite - (mean[i] || 0)) / s;
  });

  const pFullTp = predictHead(WEIGHTS.head_full_tp, xScaled);
  const pPeak30 = Math.max(pFullTp, predictHead(WEIGHTS.head_peak30, xScaled));
  const costR = WEIGHTS.thresholds.assumed_cost_r || 0.025;

  const evFullTp = pFullTp * rrFull - (1 - pFullTp) * 1.0 - costR;
  const evPeak30 = pPeak30 * rrPeak30 - (1 - pPeak30) * 1.0 - costR;
  const bw = WEIGHTS.thresholds.blend_weights;
  const blendedEv = bw.full_tp_ev * evFullTp + bw.peak30_ev * evPeak30;

  // Map calibrated expected-value & win-probability cleanly onto 50–96% assurance scale
  const assurancePct = Math.round(
    Math.min(96, Math.max(45, 62 + blendedEv * 42 + (pPeak30 - 0.5) * 28))
  );

  return {
    pFullTp: Number(pFullTp.toFixed(4)),
    pPeak30: Number(pPeak30.toFixed(4)),
    evFullTp: Number(evFullTp.toFixed(4)),
    evPeak30: Number(evPeak30.toFixed(4)),
    blendedEv: Number(blendedEv.toFixed(4)),
    assurancePct,
  };
}

// ---------- Causal Indicator Helpers (Wilder's Smoothing + Resampling) ----------

function calcEmaSeries(values: number[], period: number): number[] {
  if (!values.length) return [];
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length);
  const seedLen = Math.min(period, values.length);
  let sum = 0;
  for (let i = 0; i < seedLen; i++) sum += values[i];
  let ema = sum / seedLen;
  for (let i = 0; i < values.length; i++) {
    if (i < seedLen) {
      out[i] = ema;
    } else {
      ema = values[i] * k + ema * (1 - k);
      out[i] = ema;
    }
  }
  return out;
}

function calcWilderAtr(bars: CandleBar[], period = 14): number[] {
  const n = bars.length;
  const tr = new Array<number>(n).fill(0);
  for (let i = 0; i < n; i++) {
    if (i === 0) tr[i] = bars[i].high - bars[i].low;
    else {
      const pc = bars[i - 1].close;
      tr[i] = Math.max(
        bars[i].high - bars[i].low,
        Math.abs(bars[i].high - pc),
        Math.abs(bars[i].low - pc)
      );
    }
  }
  const atr = new Array<number>(n).fill(tr[0] || 0);
  if (n <= period) return atr;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += tr[i];
  let prev = sum / period;
  for (let i = 0; i < n; i++) {
    if (i < period) atr[i] = prev;
    else {
      prev = (prev * (period - 1) + tr[i]) / period;
      atr[i] = prev;
    }
  }
  return atr;
}

function calcWilderAdx(bars: CandleBar[], period = 14): { adx: number[]; diPlus: number[]; diMinus: number[] } {
  const n = bars.length;
  const adx = new Array<number>(n).fill(20);
  const diPlus = new Array<number>(n).fill(20);
  const diMinus = new Array<number>(n).fill(20);
  if (n < period * 2) return { adx, diPlus, diMinus };

  let trSum = 0;
  let plusSum = 0;
  let minusSum = 0;
  const dxArr: number[] = [];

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
      diPlus[i] = pDI;
      diMinus[i] = mDI;
      const denom = pDI + mDI;
      const dx = denom > 1e-12 ? (100 * Math.abs(pDI - mDI)) / denom : 0;
      dxArr.push(dx);
      if (dxArr.length === period) {
        adx[i] = dxArr.reduce((a, b) => a + b, 0) / period;
      } else if (dxArr.length > period) {
        adx[i] = (adx[i - 1] * (period - 1) + dx) / period;
      }
    }
  }
  return { adx, diPlus, diMinus };
}

function calcWilderRsi(closes: number[], period = 14): number[] {
  const n = closes.length;
  const out = new Array<number>(n).fill(50);
  if (n <= period) return out;
  let gainSum = 0;
  let lossSum = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) gainSum += diff;
    else lossSum -= diff;
  }
  let avgGain = gainSum / period;
  let avgLoss = lossSum / period;
  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const g = diff > 0 ? diff : 0;
    const l = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + g) / period;
    avgLoss = (avgLoss * (period - 1) + l) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

/**
 * Resamples lower-timeframe bars into strictly closed higher-timeframe buckets.
 */
export function resampleClosedBars(bars: CandleBar[], bucketSec: number): CandleBar[] {
  if (!bars.length) return [];
  const buckets = new Map<number, CandleBar>();
  for (const b of bars) {
    const key = Math.floor(b.time / bucketSec) * bucketSec;
    const prev = buckets.get(key);
    if (!prev) {
      buckets.set(key, { ...b, time: key });
    } else {
      prev.high = Math.max(prev.high, b.high);
      prev.low = Math.min(prev.low, b.low);
      prev.close = b.close;
      prev.volume = (prev.volume || 0) + (b.volume || 0);
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}

/**
 * Computes 7-Currency Relative Strength Matrix (EUR, GBP, USD, JPY, AUD, CAD, CHF)
 * across the 9 G10 pairs for 24h and 120h lookbacks strictly from closed 1h bars.
 */
function computeCurrencyStrengthPanel(bars1hBySymbol: Record<string, CandleBar[]>) {
  const ccyRet24: Record<string, number[]> = {};
  const ccyRet120: Record<string, number[]> = {};
  const usdRets24: number[] = [];

  for (const [sym, bars] of Object.entries(bars1hBySymbol)) {
    if (!bars || bars.length < 30) continue;
    const legs = splitFxLegs(sym);
    if (!legs) continue;
    const [base, quote] = legs;
    const last = bars[bars.length - 1].close;
    const c24 = bars[Math.max(0, bars.length - 25)].close;
    const c120 = bars[Math.max(0, bars.length - 121)].close;
    const r24 = c24 > 0 ? Math.log(last / c24) : 0;
    const r120 = c120 > 0 ? Math.log(last / c120) : 0;

    (ccyRet24[base] ||= []).push(r24);
    (ccyRet24[quote] ||= []).push(-r24);
    (ccyRet120[base] ||= []).push(r120);
    (ccyRet120[quote] ||= []).push(-r120);

    if (base === "USD") usdRets24.push(r24);
    else if (quote === "USD") usdRets24.push(-r24);
  }

  const avg = (arr?: number[]) =>
    arr && arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0;

  const strength24: Record<string, number> = {};
  const strength120: Record<string, number> = {};
  for (const c of ["EUR", "GBP", "USD", "JPY", "AUD", "CAD", "CHF"]) {
    strength24[c] = avg(ccyRet24[c]);
    strength120[c] = avg(ccyRet120[c]);
  }
  const usdBasket24 = avg(usdRets24);
  return { strength24, strength120, usdBasket24 };
}

/**
 * Evaluates all 9 G10 FX pairs through the 5 institutional FX strategy engines
 * and gates every candidate through our trained 26-feature Forex AI Meta-Gatekeeper.
 */
export function evaluateForexAiUniverse(params: {
  bars1hBySymbol: Record<string, CandleBar[]>;
  usePeak30Mode?: boolean;
  now?: Date;
  macroEvents?: MacroNewsEvent[];
  newsWindowMins?: number;
}): {
  session: ReturnType<typeof getFxSessionStatus>;
  signals: ForexAiSignal[];
} {
  const {
    bars1hBySymbol,
    now = new Date(),
    macroEvents = [],
    newsWindowMins = 30,
  } = params;
  const session = getFxSessionStatus(now);
  if (!session.tradable) {
    return { session, signals: [] };
  }

  const { strength24, strength120, usdBasket24 } = computeCurrencyStrengthPanel(bars1hBySymbol);
  const out: ForexAiSignal[] = [];

  for (const sym of FOREX_AI_PAIRS) {
    const raw1h = bars1hBySymbol[sym];
    if (!raw1h || raw1h.length < 160) continue;

    // Strictly use CLOSED candles (drop forming final bar if within current hour)
    const nowSec = Math.floor(now.getTime() / 1000);
    const closed1h =
      raw1h[raw1h.length - 1].time + 3600 > nowSec - 10 ? raw1h.slice(0, -1) : raw1h;
    if (closed1h.length < 150) continue;

    // Resample strictly closed 4h execution bars & 1d macro trend bars
    const all4h = resampleClosedBars(closed1h, 14400);
    const bars4h =
      all4h.length > 1 && all4h[all4h.length - 1].time + 14400 > nowSec - 10
        ? all4h.slice(0, -1)
        : all4h;
    const all1d = resampleClosedBars(closed1h, 86400);
    const bars1d =
      all1d.length > 1 && all1d[all1d.length - 1].time + 86400 > nowSec - 10
        ? all1d.slice(0, -1)
        : all1d;

    if (bars4h.length < 60 || bars1d.length < 25) continue;

    const idx = bars4h.length - 1;
    const last = bars4h[idx];
    const prev = bars4h[idx - 1];
    const closes4h = bars4h.map((b) => b.close);
    const ema9 = calcEmaSeries(closes4h, 9);
    const ema20 = calcEmaSeries(closes4h, 20);
    const ema50 = calcEmaSeries(closes4h, 50);
    const atr4h = calcWilderAtr(bars4h, 14);
    const atr50 = calcWilderAtr(bars4h, 50);
    const { adx, diPlus, diMinus } = calcWilderAdx(bars4h, 14);
    const rsi = calcWilderRsi(closes4h, 14);

    const atrNow = Math.max(atr4h[idx], last.close * 0.0005);
    const atrRatio = atr50[idx] > 1e-12 ? atrNow / atr50[idx] : 1.0;

    // 1D macro trend alignment
    const d1Closes = bars1d.map((b) => b.close);
    const d1Ema20 = calcEmaSeries(d1Closes, 20);
    const d1Atr = calcWilderAtr(bars1d, 14);
    const d1Last = d1Closes[d1Closes.length - 1];
    const d1Ema = d1Ema20[d1Ema20.length - 1];
    const d1TrendSign = d1Last > d1Ema ? 1 : -1;
    const d1DistAtr =
      d1Atr[d1Atr.length - 1] > 1e-12
        ? (d1Last - d1Ema) / d1Atr[d1Atr.length - 1]
        : 0;

    // 1H trend alignment
    const h1Closes = closed1h.map((b) => b.close);
    const h1Ema20 = calcEmaSeries(h1Closes, 20);
    const h1Ema50 = calcEmaSeries(h1Closes, 50);
    const h1TrendSign =
      h1Ema20[h1Ema20.length - 1] > h1Ema50[h1Ema50.length - 1] ? 1 : -1;

    // Bollinger squeeze ratio & efficiency ratio (10-bar)
    const win20 = closes4h.slice(idx - 19, idx + 1);
    const mean20 = win20.reduce((a, b) => a + b, 0) / win20.length;
    const std20 = Math.sqrt(
      win20.reduce((a, b) => a + (b - mean20) ** 2, 0) / win20.length
    );
    const bbWidth = mean20 > 0 ? (4 * std20) / mean20 : 0;
    const win50 = closes4h.slice(idx - 49, idx + 1);
    const mean50 = win50.reduce((a, b) => a + b, 0) / win50.length;
    const std50 = Math.sqrt(
      win50.reduce((a, b) => a + (b - mean50) ** 2, 0) / win50.length
    );
    const bbWidth50 = mean50 > 0 ? (4 * std50) / mean50 : 1e-6;
    const bbSqueezeRatio = bbWidth50 > 1e-12 ? bbWidth / bbWidth50 : 1.0;

    let pathLen = 0;
    for (let j = idx - 9; j <= idx; j++) {
      pathLen += Math.abs(closes4h[j] - closes4h[j - 1]);
    }
    const efficiencyRatio10 =
      pathLen > 1e-12 ? Math.abs(closes4h[idx] - closes4h[idx - 10]) / pathLen : 0;

    // Lo-MacKinlay Variance Ratio (q=4) & lag-1 autocorrelation over last 40 bars
    const rets40: number[] = [];
    for (let j = idx - 39; j <= idx; j++) {
      rets40.push(Math.log(closes4h[j] / closes4h[j - 1]));
    }
    const rMean = rets40.reduce((a, b) => a + b, 0) / rets40.length;
    const var1 =
      rets40.reduce((a, b) => a + (b - rMean) ** 2, 0) / Math.max(1, rets40.length - 1);
    const rets4: number[] = [];
    for (let j = 4; j < rets40.length; j++) {
      rets4.push(rets40[j] + rets40[j - 1] + rets40[j - 2] + rets40[j - 3]);
    }
    const r4Mean = rets4.reduce((a, b) => a + b, 0) / Math.max(1, rets4.length);
    const var4 =
      rets4.reduce((a, b) => a + (b - r4Mean) ** 2, 0) / Math.max(1, rets4.length - 1);
    const vr4 = var1 > 1e-12 ? var4 / (4 * var1) : 1.0;
    let cov1 = 0;
    for (let j = 1; j < rets40.length; j++) {
      cov1 += (rets40[j] - rMean) * (rets40[j - 1] - rMean);
    }
    const ac1 = var1 > 1e-12 ? cov1 / ((rets40.length - 1) * var1) : 0;

    // Completed Asian session high/low from closed 1h bars (00:00–06:00 UTC)
    const asiaBars = closed1h
      .slice(-30)
      .filter((b) => {
        const h = new Date(b.time * 1000).getUTCHours();
        return h >= 0 && h <= 6;
      })
      .slice(-7);
    const asiaHigh = asiaBars.length
      ? Math.max(...asiaBars.map((b) => b.high))
      : Math.max(...bars4h.slice(idx - 6, idx).map((b) => b.high));
    const asiaLow = asiaBars.length
      ? Math.min(...asiaBars.map((b) => b.low))
      : Math.min(...bars4h.slice(idx - 6, idx).map((b) => b.low));
    const asiaSpan = Math.max(asiaHigh - asiaLow, atrNow * 0.5);

    const look20 = bars4h.slice(idx - 20, idx);
    const swingHigh20 = Math.max(...look20.map((b) => b.high));
    const swingLow20 = Math.min(...look20.map((b) => b.low));
    const body = last.close - last.open;
    const range = Math.max(last.high - last.low, 1e-9);
    const bodyRatio = Math.abs(body) / range;

    // Generate candidates across the 5 FX engines
    const candidates: { engineId: ForexAiSignal["engineId"]; side: "BUY" | "SELL" }[] = [];

    // 1. SMC Liquidity Sweep & BOS
    if (last.low < swingLow20 && last.close > swingLow20 && body > 0) {
      candidates.push({ engineId: "smc_liq_sweep_bos", side: "BUY" });
    } else if (last.high > swingHigh20 && last.close < swingHigh20 && body < 0) {
      candidates.push({ engineId: "smc_liq_sweep_bos", side: "SELL" });
    }

    // 2. Asian Range Sweep
    if (last.low < asiaLow && last.close > asiaLow && body > 0) {
      candidates.push({ engineId: "asia_range_sweep", side: "BUY" });
    } else if (last.high > asiaHigh && last.close < asiaHigh && body < 0) {
      candidates.push({ engineId: "asia_range_sweep", side: "SELL" });
    }

    // 3. MTF EMA20 Pullback (requires Daily alignment & ADX >= 18)
    if (
      ema20[idx] > ema50[idx] &&
      d1TrendSign > 0 &&
      adx[idx] >= WEIGHTS.session_rules.min_adx_pullback &&
      last.low <= ema20[idx] + atrNow * 0.25 &&
      last.close > ema20[idx] &&
      body > 0
    ) {
      candidates.push({ engineId: "mtf_ema20_pullback", side: "BUY" });
    } else if (
      ema20[idx] < ema50[idx] &&
      d1TrendSign < 0 &&
      adx[idx] >= WEIGHTS.session_rules.min_adx_pullback &&
      last.high >= ema20[idx] - atrNow * 0.25 &&
      last.close < ema20[idx] &&
      body < 0
    ) {
      candidates.push({ engineId: "mtf_ema20_pullback", side: "SELL" });
    }

    // 4. London/NY Killzone ORB
    if (session.isLondonNy) {
      const orbHi = Math.max(prev.high, bars4h[idx - 2].high);
      const orbLo = Math.min(prev.low, bars4h[idx - 2].low);
      if (last.close > orbHi && d1TrendSign > 0 && bodyRatio >= 0.45) {
        candidates.push({ engineId: "london_ny_killzone_orb", side: "BUY" });
      } else if (last.close < orbLo && d1TrendSign < 0 && bodyRatio >= 0.45) {
        candidates.push({ engineId: "london_ny_killzone_orb", side: "SELL" });
      }
    }

    // 5. Volatility Squeeze Breakout
    if (bbSqueezeRatio < 0.85 && bodyRatio >= WEIGHTS.session_rules.min_body_ratio_squeeze) {
      if (last.close > prev.high && d1TrendSign > 0 && body > 0) {
        candidates.push({ engineId: "vol_squeeze_breakout", side: "BUY" });
      } else if (last.close < prev.low && d1TrendSign < 0 && body < 0) {
        candidates.push({ engineId: "vol_squeeze_breakout", side: "SELL" });
      }
    }

    if (!candidates.length) continue;

    const pip = getFxPipSize(sym);
    const minSlDist = 25 * pip; // Cleaner structural stop: max(1.35 * ATR14_4h, 25 pips) for stronger R:R payoff
    const slDist = Math.max(1.35 * atrNow, minSlDist);
    const spreadPrice = WEIGHTS.thresholds.assumed_spread_pips * pip;
    const spreadToSlRatio = slDist > 0 ? spreadPrice / slDist : 0.05;
    const legs = splitFxLegs(sym)!;
    const [baseCcy, quoteCcy] = legs;
    const ccyDiff24 = (strength24[baseCcy] || 0) - (strength24[quoteCcy] || 0);
    const ccyDiff120 = (strength120[baseCcy] || 0) - (strength120[quoteCcy] || 0);
    const usdSign = baseCcy === "USD" ? 1 : quoteCcy === "USD" ? -1 : 0;

    // Live High-Impact Macro News Blackout Check for BOTH currencies in this FX pair
    const newsCheck = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins, now.getTime());

    let bestSig: ForexAiSignal | null = null;

    for (const cand of candidates) {
      const dir = cand.side === "BUY" ? 1 : -1;
      const styleSign = WEIGHTS.engine_style_sign[cand.engineId] ?? 1;
      const regDef = WEIGHTS.live_regime_defaults[cand.engineId] || {
        eng_trailing_r_90d: 0,
        eng_trailing_p30_90d: 0,
        style_spread_r_90d: 0,
        style_spread_p30_90d: 0,
      };

      const emaStackVal =
        ema9[idx] > ema20[idx] && ema20[idx] > ema50[idx]
          ? 1
          : ema9[idx] < ema20[idx] && ema20[idx] < ema50[idx]
          ? -1
          : 0;

      // Exact 26-feature vector aligned 1:1 with WEIGHTS.feature_names
      const featVec: number[] = [
        emaStackVal * dir,                                       // 0: ema_stack_dir
        ((last.close - ema20[idx]) / atrNow) * dir,              // 1: dist_ema20_atr_dir
        h1TrendSign * dir,                                       // 2: htf_trend_align
        d1TrendSign * dir,                                       // 3: d1_trend_align
        d1DistAtr * dir,                                         // 4: d1_dist_ema_atr_dir
        (vr4 - 1.0) * styleSign,                                 // 5: vr4_style_match
        ac1 * styleSign,                                         // 6: ac1_style_match
        styleSign,                                               // 7: engine_style_sign
        adx[idx],                                                // 8: adx_14
        (diPlus[idx] - diMinus[idx]) * dir,                      // 9: di_spread_dir
        atrRatio,                                                // 10: atr_ratio_14_50
        bbSqueezeRatio,                                          // 11: bb_squeeze_ratio
        efficiencyRatio10,                                       // 12: efficiency_ratio_10
        ((rsi[idx] - 50) / 50) * dir,                            // 13: rsi_14_dir
        (std20 > 1e-12 ? (last.close - mean20) / std20 : 0) * dir, // 14: vwap_z_dir
        (body / range) * dir,                                    // 15: body_to_range_dir
        ccyDiff24 * dir,                                         // 16: ccy_strength_24h_dir
        ccyDiff120 * dir,                                        // 17: ccy_strength_120h_dir
        usdBasket24 * usdSign * dir,                             // 18: usd_basket_ret_24h_dir
        spreadToSlRatio,                                         // 19: spread_to_sl_ratio
        session.isLondonNy ? 1 : 0,                              // 20: is_london_ny_session
        ((last.close - (asiaHigh + asiaLow) / 2) / asiaSpan) * dir, // 21: asia_range_pos_dir
        regDef.eng_trailing_r_90d,                               // 22: eng_trailing_r_90d
        regDef.eng_trailing_p30_90d,                             // 23: eng_trailing_p30_90d
        regDef.style_spread_r_90d,                               // 24: style_spread_r_90d
        regDef.style_spread_p30_90d,                             // 25: style_spread_p30_90d
      ];

      const pred = predictForexAiProbabilities(featVec);
      // Hard MTF sanity guard: never fight BOTH 1H AND 1D macro trends simultaneously
      const fightingBothHtf = h1TrendSign * dir < 0 && d1TrendSign * dir < 0;
      const postNewsEdge =
        !newsCheck.blocked &&
        Boolean(newsCheck.postNewsAdvantage?.active) &&
        h1TrendSign * dir > 0 &&
        !fightingBothHtf;
      const effectiveEvFullTp = pred.evFullTp + (postNewsEdge ? 0.04 : 0);
      // Pure institutional Full-TP sniper approval — app-level early capture NEVER biases or lowers model conviction
      const approved =
        !newsCheck.blocked &&
        !fightingBothHtf &&
        effectiveEvFullTp >= Math.max(WEIGHTS.thresholds.full_tp_ev_standard, 0.1);

      const rrFull = WEIGHTS.thresholds.rr_full;
      const slPrice = dir > 0 ? last.close - slDist : last.close + slDist;
      const tpPrice = dir > 0 ? last.close + slDist * rrFull : last.close - slDist * rrFull;
      const peak30Price =
        dir > 0 ? last.close + slDist * rrFull * 0.3 : last.close - slDist * rrFull * 0.3;

      const blockNote = newsCheck.blocked
        ? `${newsCheck.reason} · `
        : fightingBothHtf
        ? "Counter-MTF (opposed by 1H & 1D) · "
        : postNewsEdge && newsCheck.postNewsAdvantage
        ? `Post-News Catalyst Edge (${newsCheck.postNewsAdvantage.catalystCurrency} +${newsCheck.postNewsAdvantage.minutesSince}m) · `
        : "";

      const sig: ForexAiSignal = {
        symbol: sym,
        side: cand.side,
        engineId: cand.engineId,
        engineName: ENGINE_DISPLAY_NAMES[cand.engineId],
        entryPrice: last.close,
        slPrice,
        tpPrice,
        peak30Price,
        slPips: Number((slDist / pip).toFixed(1)),
        pFullTp: pred.pFullTp,
        pPeak30: pred.pPeak30,
        evFullTp: pred.evFullTp,
        evPeak30: pred.evPeak30,
        blendedEv: pred.blendedEv,
        assurancePct: pred.assurancePct,
        approved,
        sessionTag: session.sessionTag,
        reason: `${blockNote}${ENGINE_DISPLAY_NAMES[cand.engineId]} (${session.sessionTag}) · 1H/1D MTF · AI p(Full)=${(pred.pFullTp * 100).toFixed(1)}% / p(30%)=${(pred.pPeak30 * 100).toFixed(1)}% · EV ${pred.evFullTp >= 0 ? "+" : ""}${pred.evFullTp.toFixed(2)}R`,
      };

      if (!bestSig || sig.evFullTp > bestSig.evFullTp) {
        bestSig = sig;
      }
    }

    if (bestSig) out.push(bestSig);
  }

  out.sort((a, b) => b.evFullTp - a.evFullTp);
  return { session, signals: out };
}
