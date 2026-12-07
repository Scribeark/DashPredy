import { CandleBar, getMarket } from "./markets";
import alphaCryptoRaw from "./models/alpha158_crypto_weights.json";
import alphaMetalsRaw from "./models/alpha158_metals_indices.json";

export interface PortableTreeNode {
  f?: number;
  t?: number;
  l?: PortableTreeNode;
  r?: PortableTreeNode;
  v?: number;
}

export interface PortableDoubleEnsembleModel {
  model_id: string;
  display_name: string;
  attribution: string;
  license: string;
  feature_names: string[];
  scaler: { mean: number[]; std: number[] };
  head: {
    ensemble_lgbm_weight: number;
    logistic: { weights: number[]; bias: number };
    gbdt: { init_score: number; n_trees: number; trees: PortableTreeNode[] };
  };
}

export interface Alpha158Evaluation {
  probWin: number;
  scorePct: number;
  vote: "APPROVE" | "NEUTRAL" | "VETO";
  features24: number[];
  adxNorm: number;
  atrRatio: number;
  volRelNorm: number;
  note: string;
}

const CRYPTO_MODEL = alphaCryptoRaw as unknown as PortableDoubleEnsembleModel;
const METALS_MODEL = alphaMetalsRaw as unknown as PortableDoubleEnsembleModel;

function sigmoid(x: number): number {
  const c = Math.max(-35, Math.min(35, x));
  return 1 / (1 + Math.exp(-c));
}

export function evalPortableTree(node: PortableTreeNode, x: number[]): number {
  let cur: PortableTreeNode = node;
  while (cur.v === undefined) {
    const f = cur.f ?? 0;
    const t = cur.t ?? 0;
    cur = (x[f] ?? 0) <= t ? (cur.l as PortableTreeNode) : (cur.r as PortableTreeNode);
  }
  return cur.v;
}

export function predictPortableEnsemble(
  model: PortableDoubleEnsembleModel,
  rawFeatures: number[]
): number {
  const { mean, std } = model.scaler;
  const xs = rawFeatures.map((v, i) => {
    const finite = Number.isFinite(v) ? v : 0;
    const s = std[i] && std[i] > 1e-12 ? std[i] : 1;
    return (finite - (mean[i] || 0)) / s;
  });

  const { logistic, gbdt, ensemble_lgbm_weight } = model.head;
  let lin = logistic.bias;
  for (let i = 0; i < logistic.weights.length; i++) {
    lin += logistic.weights[i] * (xs[i] ?? 0);
  }
  const pLog = sigmoid(lin);

  let margin = gbdt.init_score || 0;
  for (const tree of gbdt.trees) {
    margin += evalPortableTree(tree, xs);
  }
  const pGbdt = sigmoid(margin);

  const w = ensemble_lgbm_weight;
  return w * pGbdt + (1 - w) * pLog;
}

function smaAt(vals: number[], idx: number, period: number): number {
  const start = Math.max(0, idx - period + 1);
  let sum = 0;
  for (let k = start; k <= idx; k++) sum += vals[k];
  return sum / Math.max(1, idx - start + 1);
}

function stdAt(vals: number[], idx: number, period: number): number {
  const start = Math.max(0, idx - period + 1);
  const len = idx - start + 1;
  if (len <= 1) return 0;
  const m = smaAt(vals, idx, period);
  let v = 0;
  for (let k = start; k <= idx; k++) v += (vals[k] - m) ** 2;
  return Math.sqrt(v / len);
}

function atrSeries(bars: CandleBar[], period: number): number[] {
  const trs = bars.map((b, i) =>
    i === 0
      ? b.high - b.low
      : Math.max(b.high - b.low, Math.abs(b.high - bars[i - 1].close), Math.abs(b.low - bars[i - 1].close))
  );
  const out = new Array<number>(bars.length).fill(0);
  let sum = 0;
  for (let i = 0; i < trs.length; i++) {
    sum += trs[i];
    if (i >= period) sum -= trs[i - period];
    out[i] = sum / Math.min(i + 1, period);
  }
  return out;
}

function latestRsi14(closes: number[], idx: number): number {
  if (idx < 15) return 50;
  let g = 0;
  let l = 0;
  for (let j = idx - 13; j <= idx; j++) {
    const d = closes[j] - closes[j - 1];
    if (d > 0) g += d;
    else l += Math.abs(d);
  }
  return l < 1e-12 ? 100 : 100 - 100 / (1 + g / l);
}

function latestAdx14(bars: CandleBar[], idx: number): number {
  const start = Math.max(0, idx - 60);
  const sub = bars.slice(start, idx + 1);
  if (sub.length < 28) return 20;
  let trS = 0;
  let pS = 0;
  let mS = 0;
  let adx = 20;
  const dxArr: number[] = [];
  for (let i = 1; i < sub.length; i++) {
    const up = sub[i].high - sub[i - 1].high;
    const dn = sub[i - 1].low - sub[i].low;
    const pDM = up > dn && up > 0 ? up : 0;
    const mDM = dn > up && dn > 0 ? dn : 0;
    const pc = sub[i - 1].close;
    const tr = Math.max(sub[i].high - sub[i].low, Math.abs(sub[i].high - pc), Math.abs(sub[i].low - pc));
    if (i <= 14) {
      trS += tr;
      pS += pDM;
      mS += mDM;
    } else {
      trS = trS - trS / 14 + tr;
      pS = pS - pS / 14 + pDM;
      mS = mS - mS / 14 + mDM;
    }
    if (i >= 14 && trS > 1e-12) {
      const pDI = (100 * pS) / trS;
      const mDI = (100 * mS) / trS;
      const dx = pDI + mDI > 1e-12 ? (100 * Math.abs(pDI - mDI)) / (pDI + mDI) : 0;
      dxArr.push(dx);
      if (dxArr.length === 14) adx = dxArr.reduce((a, b) => a + b, 0) / 14;
      else if (dxArr.length > 14) adx = (adx * 13 + dx) / 14;
    }
  }
  return adx;
}

/**
 * Computes exact 24 causal Qlib Alpha158 features aligned to Python training exporter.
 */
export function extractAlpha158Features(
  bars: CandleBar[],
  side: "BUY" | "SELL",
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL"
): { features24: number[]; atrRatio: number; volRel: number; adxNorm: number } {
  const idx = bars.length - 1;
  const last = bars[idx];
  const dir = side === "BUY" ? 1 : -1;
  const o = Math.max(1e-9, last.open);
  const h = last.high;
  const l = last.low;
  const c = last.close;
  const rng = Math.max(1e-9, h - l);

  const closes = bars.map((b) => b.close);
  const vols = bars.map((b) => b.volume || 0);

  const kmidDir = ((c - o) / o) * dir;
  const klen = (h - l) / o;
  const kmid2Dir = ((c - o) / rng) * dir;
  const upperWick = h - Math.max(o, c);
  const lowerWick = Math.min(o, c) - l;
  const kupAsym = ((upperWick - lowerWick) / rng) * -dir;
  const ksftDir = ((2 * c - h - l) / rng) * dir;

  const roc = (lag: number) =>
    ((c / Math.max(1e-9, closes[Math.max(0, idx - lag)])) - 1) * dir;

  const maRatio = (p: number) => ((c / Math.max(1e-9, smaAt(closes, idx, p))) - 1) * dir;

  const stdRatio = stdAt(closes, idx, 10) / Math.max(1e-9, stdAt(closes, idx, 50));
  const atr14Arr = atrSeries(bars, 14);
  const atr50Arr = atrSeries(bars, 50);
  const atrRatio = atr14Arr[idx] / Math.max(1e-9, atr50Arr[idx]);

  const rsv = (win: number) => {
    const start = Math.max(0, idx - win + 1);
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = start; k <= idx; k++) {
      if (bars[k].high > hi) hi = bars[k].high;
      if (bars[k].low < lo) lo = bars[k].low;
    }
    return ((c - lo) / Math.max(1e-9, hi - lo) - 0.5) * dir;
  };

  const vma5 = smaAt(vols, idx, 5);
  const vma20 = smaAt(vols, idx, 20);
  const vmaRatio = vma20 > 0 ? vma5 / Math.max(1e-9, vma20) : 1;
  const volRel = vma20 > 0 ? Math.min(6, (last.volume || 0) / Math.max(1e-9, vma20)) : 1;

  // 10-bar price-return vs volume correlation
  let pvCorr = 0;
  if (idx >= 12) {
    const rets: number[] = [];
    const vSlice: number[] = [];
    for (let k = idx - 9; k <= idx; k++) {
      rets.push((closes[k] - closes[k - 1]) / Math.max(1e-9, closes[k - 1]));
      vSlice.push(vols[k]);
    }
    const mr = rets.reduce((a, b) => a + b, 0) / rets.length;
    const mv = vSlice.reduce((a, b) => a + b, 0) / vSlice.length;
    let num = 0;
    let vr = 0;
    let vv = 0;
    for (let k = 0; k < rets.length; k++) {
      const dr = rets[k] - mr;
      const dv = vSlice[k] - mv;
      num += dr * dv;
      vr += dr * dr;
      vv += dv * dv;
    }
    if (vr > 1e-18 && vv > 1e-18) {
      pvCorr = num / Math.sqrt(vr * vv);
    }
  }
  const pvCorrDir = pvCorr * dir;
  const adxNorm = latestAdx14(bars, idx) / 100;
  const rsiDir = ((latestRsi14(closes, idx) - 50) / 50) * dir;
  const htfSign = htf4hBias === "BULL" ? 1 : htf4hBias === "BEAR" ? -1 : 0;
  const htfAlign = htfSign * dir;

  const features24 = [
    kmidDir,
    klen,
    kmid2Dir,
    kupAsym,
    ksftDir,
    roc(3),
    roc(6),
    roc(12),
    roc(24),
    roc(48),
    maRatio(5),
    maRatio(10),
    maRatio(20),
    maRatio(50),
    stdRatio,
    atrRatio,
    rsv(14),
    rsv(28),
    vmaRatio,
    volRel,
    pvCorrDir,
    adxNorm,
    rsiDir,
    htfAlign,
  ];

  return { features24, atrRatio, volRel, adxNorm };
}

/**
 * Evaluates DashPredy Alpha158 Quant (Built on Microsoft Qlib) on closed bars in < 3 ms.
 * Zero 30% early capture coupling.
 */
export function evaluateAlpha158(
  symbol: string,
  side: "BUY" | "SELL",
  bars: CandleBar[],
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL"
): Alpha158Evaluation {
  if (bars.length < 55) {
    return {
      probWin: 0.5,
      scorePct: 50,
      vote: "NEUTRAL",
      features24: new Array(24).fill(0),
      adxNorm: 0.2,
      atrRatio: 1,
      volRelNorm: 0.25,
      note: "Insufficient bars for Alpha158",
    };
  }

  const mkt = getMarket(symbol);
  const model = mkt.assetClass === "CRYPTO" ? CRYPTO_MODEL : METALS_MODEL;
  const { features24, atrRatio, volRel, adxNorm } = extractAlpha158Features(bars, side, htf4hBias);
  const probWin = predictPortableEnsemble(model, features24);
  // Calibrate compact symmetric-barrier probability [0.35..0.68] cleanly onto [40..95] vote score
  // Positive-EV >= 0.485 maps smoothly to 63+ so unanimous consensus clears the council gate cleanly
  const scorePct = Math.round(Math.min(95, Math.max(35, 62 + (probWin - 0.48) * 185)));
  const vote: Alpha158Evaluation["vote"] =
    probWin >= 0.485 ? "APPROVE" : probWin <= 0.415 ? "VETO" : "NEUTRAL";

  return {
    probWin: Number(probWin.toFixed(4)),
    scorePct,
    vote,
    features24,
    adxNorm,
    atrRatio,
    volRelNorm: Math.min(1, Math.max(0.05, volRel / 4)),
    note: `Alpha158 (${(probWin * 100).toFixed(1)}% · score ${scorePct})`,
  };
}
