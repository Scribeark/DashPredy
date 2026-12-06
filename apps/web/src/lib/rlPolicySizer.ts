import rlWeightsRaw from "./models/rl_policy_sizer_weights.json";

interface RlPolicyWeights {
  model_id: string;
  display_name: string;
  attribution: string;
  scaler: { mean: number[]; std: number[] };
  w1: number[][]; // 8 x 12
  b1: number[];   // 12
  w2: number[];   // 12
  b2: number;
  min_mult: number;
  max_mult: number;
}

const RL_MODEL = rlWeightsRaw as unknown as RlPolicyWeights;

function sigmoid(x: number): number {
  const c = Math.max(-20, Math.min(20, x));
  return 1 / (1 + Math.exp(-c));
}

/**
 * Evaluates DashPredy Policy Sizer (Built on FinRL).
 * Maps 8 normalized regime inputs cleanly onto `[0.55, 1.00]` risk sizing multiplier
 * — strictly never exceeding 1.00× of the user's configured risk budget.
 */
export function evaluateRlPolicySizer(params: {
  alpha158Prob: number;
  klineProb: number;
  adxNorm: number;
  diRatio: number;
  atrRatio: number;
  volRelNorm: number;
  htfAlign: number; // -1, 0, +1
  utcHour?: number;
}): { sizeMultiplier: number; label: string } {
  const hr = params.utcHour ?? new Date().getUTCHours();
  const sessionLiq = hr >= 7 && hr <= 20 ? 1.0 : 0.7;

  const rawInputs = [
    params.alpha158Prob,
    params.klineProb,
    Math.min(1.0, Math.max(0.1, params.adxNorm * 2.0)),
    Math.min(2.0, Math.max(0.0, params.diRatio)),
    Math.min(3.0, Math.max(0.3, params.atrRatio)),
    Math.min(1.0, Math.max(0.05, params.volRelNorm)),
    Math.max(-1.0, Math.min(1.0, params.htfAlign)),
    sessionLiq,
  ];

  const { mean, std } = RL_MODEL.scaler;
  const xs = rawInputs.map((v, i) => {
    const finite = Number.isFinite(v) ? v : 0;
    const s = std[i] && std[i] > 1e-9 ? std[i] : 1;
    return (finite - (mean[i] || 0)) / s;
  });

  const hiddenSize = RL_MODEL.b1.length;
  const hidden = new Array<number>(hiddenSize).fill(0);
  for (let h = 0; h < hiddenSize; h++) {
    let acc = RL_MODEL.b1[h] || 0;
    for (let i = 0; i < xs.length; i++) {
      acc += (xs[i] || 0) * (RL_MODEL.w1[i]?.[h] || 0);
    }
    hidden[h] = Math.tanh(acc);
  }

  let outRaw = RL_MODEL.b2 || 0;
  for (let h = 0; h < hiddenSize; h++) {
    outRaw += hidden[h] * (RL_MODEL.w2[h] || 0);
  }

  const u = sigmoid(outRaw);
  const minM = Number(RL_MODEL.min_mult || 0.55);
  const maxM = Math.min(1.0, Number(RL_MODEL.max_mult || 1.0));
  const mult = Number(Math.min(maxM, Math.max(minM, minM + (maxM - minM) * u)).toFixed(2));

  return {
    sizeMultiplier: mult,
    label: `FinRL ${mult.toFixed(2)}x`,
  };
}
