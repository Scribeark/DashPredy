import outlierRaw from "./models/adaptive_outlier_stats.json";

interface AdaptiveOutlierStats {
  model_id: string;
  display_name: string;
  attribution: string;
  centroid_mean: number[];
  centroid_std: number[];
  di_threshold: number;
  extreme_vol_ratio_cap: number;
}

const STATS = outlierRaw as unknown as AdaptiveOutlierStats;

export interface AdaptiveOutlierResult {
  diValue: number;
  diThreshold: number;
  diRatio: number;
  isOutlier: boolean;
  reason?: string;
}

/**
 * Clean-room Dissimilarity Index (DI) Regime Guard.
 * Measures RMS standardized distance of the 24 Alpha158 market features from the
 * centroid of healthy historical setups — vetoing black-swan / flash-crash outliers.
 */
export function evaluateAdaptiveOutlier(
  features24: number[],
  atrRatio = 1.0
): AdaptiveOutlierResult {
  const mean = STATS.centroid_mean;
  const std = STATS.centroid_std;
  let sqSum = 0;
  let count = 0;

  for (let i = 0; i < mean.length; i++) {
    const val = Number.isFinite(features24[i]) ? features24[i] : mean[i];
    const s = std[i] && std[i] > 1e-6 ? std[i] : 1;
    const z = (val - mean[i]) / s;
    sqSum += z * z;
    count++;
  }

  const diValue = Number(Math.sqrt(sqSum / Math.max(1, count)).toFixed(3));
  const diThreshold = Number(STATS.di_threshold || 2.2);
  const diRatio = Number((diValue / Math.max(0.5, diThreshold)).toFixed(3));
  const volCap = Number(STATS.extreme_vol_ratio_cap || 2.6);

  // Only hard-veto DI > diThreshold when volatility is genuinely elevated (>= 1.25x) OR DI is extreme (> 1.5x threshold = 3.30)
  // Quiet consolidation (atrRatio < 1.25x, DI 2.2-3.3) is penalized downstream instead of triggering a false black-swan halt.
  if ((diValue > diThreshold && atrRatio >= 1.25) || diValue > diThreshold * 1.5) {
    return {
      diValue,
      diThreshold,
      diRatio,
      isOutlier: true,
      reason: `Adaptive Regime Guard VETO: Dissimilarity Index ${diValue.toFixed(2)} exceeds anomaly threshold (ATR ${atrRatio.toFixed(2)}x)`,
    };
  }

  if (atrRatio > volCap) {
    return {
      diValue,
      diThreshold,
      diRatio,
      isOutlier: true,
      reason: `Adaptive Regime Guard VETO: extreme volatility shock (${atrRatio.toFixed(2)}× baseline > ${volCap.toFixed(1)}× cap)`,
    };
  }

  return {
    diValue,
    diThreshold,
    diRatio,
    isOutlier: false,
  };
}
