import { CandleBar } from "./markets";
import { PortableDoubleEnsembleModel, predictPortableEnsemble } from "./alpha158Engine";
import klineDistilledRaw from "./models/kline_kronos_distilled.json";
import kronosRefRaw from "./models/kronos_model_ref.json";

const KLINE_MODEL = klineDistilledRaw as unknown as PortableDoubleEnsembleModel;
export const KRONOS_MODEL_REF = kronosRefRaw;

export interface KronosForecastResult {
  probFollowThrough: number;
  scorePct: number;
  vote: "APPROVE" | "NEUTRAL" | "VETO";
  source: "kronos-remote" | "kronos-distilled";
  note: string;
}

function smaTail(vals: number[], idx: number, period: number): number {
  const start = Math.max(0, idx - period + 1);
  let sum = 0;
  for (let k = start; k <= idx; k++) sum += vals[k];
  return sum / Math.max(1, idx - start + 1);
}

function latestAtr14(bars: CandleBar[], idx: number): number {
  const start = Math.max(0, idx - 13);
  let sum = 0;
  for (let k = start; k <= idx; k++) {
    const tr =
      k === 0
        ? bars[k].high - bars[k].low
        : Math.max(
            bars[k].high - bars[k].low,
            Math.abs(bars[k].high - bars[k - 1].close),
            Math.abs(bars[k].low - bars[k - 1].close)
          );
    sum += tr;
  }
  return Math.max(1e-9, sum / Math.max(1, idx - start + 1));
}

/**
 * Extracts exact 16-feature hierarchical K-Line sequence over the last 6 closed candles
 * matching `train_apex_ensemble.py`.
 */
export function extractKlineFeatures(
  bars: CandleBar[],
  side: "BUY" | "SELL",
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL"
): number[] {
  const idx = bars.length - 1;
  const dir = side === "BUY" ? 1 : -1;
  const atr = latestAtr14(bars, idx);
  const vols = bars.map((b) => b.volume || 0);
  const v20 = Math.max(1e-9, smaTail(vols, idx, 20));

  const bodyDirs: number[] = [];
  const upperWicks: number[] = [];
  const lowerWicks: number[] = [];
  const rngAtrs: number[] = [];
  const volRels: number[] = [];

  for (let j = idx - 5; j <= idx; j++) {
    const b = bars[Math.max(0, j)];
    const rng = Math.max(1e-9, b.high - b.low);
    bodyDirs.push(((b.close - b.open) / rng) * dir);
    upperWicks.push((b.high - Math.max(b.open, b.close)) / rng);
    lowerWicks.push((Math.min(b.open, b.close) - b.low) / rng);
    rngAtrs.push(Math.min(4, rng / atr));
    volRels.push(Math.min(5, (b.volume || 0) / v20));
  }

  const min3 = Math.min(...bars.slice(Math.max(0, idx - 2), idx + 1).map((b) => b.low));
  const max3 = Math.max(...bars.slice(Math.max(0, idx - 2), idx + 1).map((b) => b.high));
  const min6 = Math.min(...bars.slice(Math.max(0, idx - 5), idx + 1).map((b) => b.low));
  const max6 = Math.max(...bars.slice(Math.max(0, idx - 5), idx + 1).map((b) => b.high));
  const closeNow = bars[idx].close;

  const closePos3 = ((closeNow - min3) / Math.max(1e-9, max3 - min3) - 0.5) * dir;
  const closePos6 = ((closeNow - min6) / Math.max(1e-9, max6 - min6) - 0.5) * dir;
  const wickBalanceDir = (lowerWicks[lowerWicks.length - 1] - upperWicks[upperWicks.length - 1]) * dir;
  const momentumAccel = bodyDirs[bodyDirs.length - 1] - bodyDirs[bodyDirs.length - 3];
  const avgVolFirst4 = (volRels[0] + volRels[1] + volRels[2] + volRels[3]) / 4;
  const volAccel = volRels[volRels.length - 1] / Math.max(0.1, avgVolFirst4);
  const htfSign = htf4hBias === "BULL" ? 1 : htf4hBias === "BEAR" ? -1 : 0;

  return [
    bodyDirs[5],
    bodyDirs[4],
    bodyDirs[3],
    bodyDirs.reduce((a, b) => a + b, 0) / 6,
    upperWicks[5],
    lowerWicks[5],
    wickBalanceDir,
    rngAtrs[5],
    rngAtrs[4],
    rngAtrs.reduce((a, b) => a + b, 0) / 6,
    volRels[5],
    volAccel,
    closePos3,
    closePos6,
    momentumAccel,
    htfSign * dir,
  ];
}

/**
 * Synchronous K-Line sequence forecaster (< 2 ms) used for fast Watchlist scans & fallback.
 */
export function evaluateKronosSync(
  bars: CandleBar[],
  side: "BUY" | "SELL",
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL"
): KronosForecastResult {
  if (bars.length < 30) {
    return {
      probFollowThrough: 0.5,
      scorePct: 50,
      vote: "NEUTRAL",
      source: "kronos-distilled",
      note: "Insufficient bars for K-Line Forecaster",
    };
  }
  const vec = extractKlineFeatures(bars, side, htf4hBias);
  const prob = predictPortableEnsemble(KLINE_MODEL, vec);
  const scorePct = Math.round(Math.min(95, Math.max(35, 62 + (prob - 0.475) * 185)));
  const vote: KronosForecastResult["vote"] =
    prob >= 0.476 ? "APPROVE" : prob <= 0.41 ? "VETO" : "NEUTRAL";

  return {
    probFollowThrough: Number(prob.toFixed(4)),
    scorePct,
    vote,
    source: "kronos-distilled",
    note: `Kronos K-Line (${(prob * 100).toFixed(1)}% · score ${scorePct})`,
  };
}

/**
 * Full async K-Line Forecaster: queries live remote `NeoQuasar/Kronos-mini` microservice
 * when `KRONOS_API_URL` is configured, blending seamlessly with distilled K-Line weights.
 */
export async function evaluateKronosAsync(
  symbol: string,
  side: "BUY" | "SELL",
  bars: CandleBar[],
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL"
): Promise<KronosForecastResult> {
  const local = evaluateKronosSync(bars, side, htf4hBias);
  const remoteUrl = (process.env.KRONOS_API_URL || "").trim().replace(/\/$/, "");
  if (!remoteUrl || bars.length < 36) return local;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const secret = (process.env.KRONOS_SERVICE_SECRET || process.env.HF_TOKEN || "").trim();
    if (secret) headers.Authorization = `Bearer ${secret}`;

    const res = await fetch(`${remoteUrl}/forecast`, {
      method: "POST",
      headers,
      signal: controller.signal,
      body: JSON.stringify({
        symbol,
        side,
        candles: bars.slice(-180),
        pred_len: 6,
      }),
    });
    clearTimeout(timer);
    if (!res.ok) return local;
    const json = (await res.json()) as { ok?: boolean; alignedProb?: number; expectedReturnPct?: number };
    if (!json?.ok || typeof json.alignedProb !== "number") return local;

    const blendedProb = 0.65 * json.alignedProb + 0.35 * local.probFollowThrough;
    const scorePct = Math.round(Math.min(95, Math.max(35, 62 + (blendedProb - 0.475) * 185)));
    const vote: KronosForecastResult["vote"] =
      blendedProb >= 0.476 ? "APPROVE" : blendedProb <= 0.41 ? "VETO" : "NEUTRAL";

    return {
      probFollowThrough: Number(blendedProb.toFixed(4)),
      scorePct,
      vote,
      source: "kronos-remote",
      note: `Kronos Remote (${(blendedProb * 100).toFixed(1)}% · exp ${(json.expectedReturnPct || 0).toFixed(2)}%)`,
    };
  } catch {
    return local;
  }
}
