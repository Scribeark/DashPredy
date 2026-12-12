/**
 * Shared Portfolio Risk & Early Peak-Profit Capture Engine
 *
 * Self-contained module (cleanly toggleable in Bots & Strategies and cleanly
 * isolated from legacy per-trade execution for easy rollback via Git tag
 * `v4.2-pre-portfolio-split`).
 *
 * Rules implemented:
 * 1. Shared Portfolio Risk Cap (default 3.0% of account equity):
 *    - Total risk across ALL concurrently open + newly opened trades is capped
 *      at `totalRiskPct` of equity.
 *    - Risk is NEVER concentrated onto a single instrument: each trade is
 *      capped at `totalPortfolioRisk / max(3, splitDivisor)` and the remaining
 *      budget is split across all qualifying winning setups simultaneously.
 * 2. Early Peak-Profit Capture (default 30% of set Take Profit):
 *    - Tracks every open position's live progress toward its set Peak TP target.
 *    - Once any open position reaches `>= earlyProfitCapturePct` (30%) of its
 *      set TP distance AND is in positive unrealized P&L, marks it for immediate
 *      profit capture so capital & risk budget recycle into fresh setups.
 */

export interface PortfolioSplitConfig {
  enabled: boolean;
  totalRiskPct: number;
  earlyProfitCapturePct: number;
  maxConcurrentSplits: number;
}

export const DEFAULT_PORTFOLIO_SPLIT_CONFIG: PortfolioSplitConfig = {
  enabled: true,
  totalRiskPct: 3.0,
  earlyProfitCapturePct: 30,
  maxConcurrentSplits: 6,
};

export interface MonitoredPosition {
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  contractUnits?: number;
  entryPrice: number;
  markPrice: number;
  unrealisedPnl: number;
  estFeeUsd?: number;
  stopLoss: number;
  takeProfit: number;
}

export interface PeakProfitEvaluation {
  symbol: string;
  side: "BUY" | "SELL";
  effectiveTpPrice: number;
  targetTpDistance: number;
  currentFavorableDistance: number;
  peakProgressPct: number;
  feeBreakevenPct: number;
  feeBreakevenPrice: number;
  unrealisedPnl: number;
  shouldCaptureProfit: boolean;
  reason: string;
}

export interface SplitBudgetPlan {
  totalPortfolioRiskUsd: number;
  existingOpenRiskUsd: number;
  remainingRiskUsd: number;
  perTradeRiskUsd: number;
  perInstrumentCapUsd: number;
  targetSplitCount: number;
  availableSlots: number;
}

export function normalizePortfolioSplitConfig(
  raw: unknown
): PortfolioSplitConfig {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_PORTFOLIO_SPLIT_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  const enabled =
    typeof obj.enabled === "boolean"
      ? obj.enabled
      : DEFAULT_PORTFOLIO_SPLIT_CONFIG.enabled;
  const totalRiskPct = Math.min(
    10,
    Math.max(0.5, Number(obj.totalRiskPct ?? DEFAULT_PORTFOLIO_SPLIT_CONFIG.totalRiskPct) || 3.0)
  );
  const earlyProfitCapturePct = Math.min(
    95,
    Math.max(5, Number(obj.earlyProfitCapturePct ?? DEFAULT_PORTFOLIO_SPLIT_CONFIG.earlyProfitCapturePct) || 30)
  );
  const maxConcurrentSplits = Math.min(
    12,
    Math.max(2, Math.round(Number(obj.maxConcurrentSplits ?? DEFAULT_PORTFOLIO_SPLIT_CONFIG.maxConcurrentSplits) || 6))
  );
  return {
    enabled,
    totalRiskPct,
    earlyProfitCapturePct,
    maxConcurrentSplits,
  };
}

/**
 * Computes the exchange-native Take Profit price corresponding to `earlyProfitCapturePct`
 * (e.g. 30% of the model's pure full Peak TP distance), floored above `minFeeBufferPct`
 * so exchange matching engines close in net profit 24/7 even when no tick cron runs.
 */
export function computeBrokerCaptureTpPrice(params: {
  side: "BUY" | "SELL";
  entryPrice: number;
  fullTpPrice: number;
  config: PortfolioSplitConfig;
  minFeeBufferPct?: number;
}): number {
  const { side, entryPrice, fullTpPrice, config, minFeeBufferPct = 0.0022 } = params;
  if (!config.enabled || config.earlyProfitCapturePct >= 95 || entryPrice <= 0) {
    return fullTpPrice;
  }
  const fullDist = Math.abs(fullTpPrice - entryPrice);
  if (fullDist <= 0) return fullTpPrice;

  const captureDist = fullDist * (config.earlyProfitCapturePct / 100);
  const minFeeDist = entryPrice * minFeeBufferPct;
  const effectiveDist = Math.min(fullDist, Math.max(captureDist, minFeeDist));
  return side === "BUY" ? entryPrice + effectiveDist : entryPrice - effectiveDist;
}

/**
 * Estimates total dollar risk currently exposed across all open positions
 * (distance from entry to stop loss × quantity; falls back to 1% of notional
 * if a position has no broker SL attached yet).
 */
export function computeOpenPositionsRiskUsd(positions: MonitoredPosition[]): number {
  let total = 0;
  for (const p of positions) {
    if (!p || p.size <= 0 || p.entryPrice <= 0) continue;
    const isLong = p.side === "BUY";
    let stopDist = 0;
    if (p.stopLoss > 0) {
      // If SL has already been moved into profit (above entry for BUY or below entry for SELL),
      // remaining downside risk on this position is effectively 0.
      const slInProfit = isLong ? p.stopLoss >= p.entryPrice : p.stopLoss <= p.entryPrice;
      stopDist = slInProfit ? 0 : Math.abs(p.entryPrice - p.stopLoss);
    } else {
      stopDist = p.entryPrice * 0.01;
    }
    const units =
      p.contractUnits && p.contractUnits > 0
        ? p.contractUnits
        : !p.symbol.endsWith("USDT") && p.size > 0 && p.size < 25 && p.entryPrice < 500
        ? p.size * 100000
        : p.size;
    const rawRisk = stopDist * units;
    const riskUsd =
      p.symbol.includes("JPY") && !p.symbol.endsWith("USDT") && p.entryPrice > 10
        ? rawRisk / p.entryPrice
        : rawRisk;
    total += riskUsd;
  }
  return Number(total.toFixed(2));
}

/**
 * Evaluates whether an open position has reached `earlyProfitCapturePct` (default 30%)
 * of its set Peak Profit target (`takeProfit`).
 */
export function evaluatePeakProfitCapture(
  pos: MonitoredPosition,
  config: PortfolioSplitConfig,
  fallbackTpPrice?: number | null,
  fallbackRR = 2.5
): PeakProfitEvaluation {
  const isLong = pos.side === "BUY";
  const entry = pos.entryPrice;
  const mark = pos.markPrice;

  // Resolve peak TP price: check BOTH broker TP and recorded DB full Peak TP,
  // choosing whichever is further from entry when both are valid so an exchange-native
  // capture TP on the broker never causes software monitoring to double-capture at 9%.
  const validBrokerTp =
    pos.takeProfit > 0 && (isLong ? pos.takeProfit > entry : pos.takeProfit < entry)
      ? pos.takeProfit
      : 0;
  const validFallbackTp =
    fallbackTpPrice && fallbackTpPrice > 0 && (isLong ? fallbackTpPrice > entry : fallbackTpPrice < entry)
      ? fallbackTpPrice
      : 0;
  let effectiveTp = 0;
  if (validBrokerTp > 0 && validFallbackTp > 0) {
    effectiveTp =
      Math.abs(validFallbackTp - entry) > Math.abs(validBrokerTp - entry)
        ? validFallbackTp
        : validBrokerTp;
  } else {
    effectiveTp = validBrokerTp || validFallbackTp;
  }
  if (effectiveTp === 0 && entry > 0) {
    const slAtOrPastBe =
      pos.stopLoss > 0 && (isLong ? pos.stopLoss >= entry * 0.999 : pos.stopLoss <= entry * 1.001);
    const stopDist =
      !slAtOrPastBe && pos.stopLoss > 0 && Math.abs(entry - pos.stopLoss) > 0
        ? Math.abs(entry - pos.stopLoss)
        : entry * 0.012;
    effectiveTp = isLong ? entry + stopDist * fallbackRR : entry - stopDist * fallbackRR;
  }

  const targetTpDistance = Math.max(0, isLong ? effectiveTp - entry : entry - effectiveTp);
  const currentFavorableDistance = isLong ? mark - entry : entry - mark;
  const rawProgress =
    targetTpDistance > 0 ? (currentFavorableDistance / targetTpDistance) * 100 : 0;
  const peakProgressPct = Number(rawProgress.toFixed(1));

  // Minimum % of Take Profit required to clear estimated round-trip broker fees / spread (> $0.00 net)
  const estFee = Number(pos.estFeeUsd || 0);
  const effectiveUnits =
    pos.contractUnits && pos.contractUnits > 0
      ? pos.contractUnits
      : !pos.symbol.endsWith("USDT") && pos.size > 0 && pos.size < 25 && entry < 500
      ? pos.size * 100000
      : Math.max(0, pos.size);
  const rawFullTpDollar = targetTpDistance * effectiveUnits;
  const fullTpDollar =
    pos.symbol.includes("JPY") && !pos.symbol.endsWith("USDT") && entry > 10
      ? rawFullTpDollar / entry
      : rawFullTpDollar;
  const feeBreakevenPct =
    estFee > 0 && fullTpDollar > 0
      ? Number(Math.min(95, Math.max(0.4, (estFee / fullTpDollar) * 100)).toFixed(1))
      : 0.5;
  const quoteScale =
    pos.symbol.includes("JPY") && !pos.symbol.endsWith("USDT") && entry > 10 ? entry : 1;
  const feeOffsetPrice =
    estFee > 0 && effectiveUnits > 0 ? (estFee * quoteScale) / effectiveUnits : 0;
  const feeBreakevenPrice = isLong ? entry + feeOffsetPrice : entry - feeOffsetPrice;

  const shouldCaptureProfit =
    config.enabled &&
    targetTpDistance > 0 &&
    peakProgressPct >= config.earlyProfitCapturePct &&
    pos.unrealisedPnl > 0;

  const reason = shouldCaptureProfit
    ? `Reached ${peakProgressPct.toFixed(1)}% of peak TP target (>= ${config.earlyProfitCapturePct}% rule) with +$${pos.unrealisedPnl.toFixed(2)} profit`
    : peakProgressPct > 0
    ? `Tracking at ${peakProgressPct.toFixed(1)}% / ${config.earlyProfitCapturePct}% peak TP capture target`
    : `Monitoring (${peakProgressPct.toFixed(1)}% vs peak TP)`;

  return {
    symbol: pos.symbol,
    side: pos.side,
    effectiveTpPrice: effectiveTp,
    targetTpDistance,
    currentFavorableDistance,
    peakProgressPct,
    feeBreakevenPct,
    feeBreakevenPrice,
    unrealisedPnl: pos.unrealisedPnl,
    shouldCaptureProfit,
    reason,
  };
}

/**
 * Splits the shared portfolio risk cap (default 3.0% of equity) cleanly across
 * multiple qualifying instruments so no single instrument ever consumes the
 * entire 3% budget.
 */
export function computeSplitBudgetPlan(params: {
  equity: number;
  openPositions: MonitoredPosition[];
  candidateCount: number;
  config: PortfolioSplitConfig;
  maxOpenPositionsSetting: number;
  maxRiskUsdCapPerTrade: number;
}): SplitBudgetPlan {
  const {
    equity,
    openPositions,
    candidateCount,
    config,
    maxOpenPositionsSetting,
    maxRiskUsdCapPerTrade,
  } = params;

  const totalPortfolioRiskUsd = Number(
    Math.max(0, equity * (config.totalRiskPct / 100)).toFixed(2)
  );
  const existingOpenRiskUsd = computeOpenPositionsRiskUsd(openPositions);
  const remainingRiskUsd = Number(
    Math.max(0, totalPortfolioRiskUsd - existingOpenRiskUsd).toFixed(2)
  );

  const finiteMaxSetting = Number.isFinite(maxOpenPositionsSetting)
    ? maxOpenPositionsSetting
    : config.maxConcurrentSplits;
  const effectiveMaxSlots = config.enabled
    ? config.maxConcurrentSplits
    : Math.max(config.maxConcurrentSplits, finiteMaxSetting);
  const availableSlots = Math.max(0, effectiveMaxSlots - openPositions.length);
  const targetSplitCount = Math.min(candidateCount, availableSlots);

  // Never allow one instrument to absorb the entire shared 3% pool:
  // Always divide by at least 3 instruments (or the number of concurrent splits).
  const minSafeDivisor = Math.min(effectiveMaxSlots, Math.max(3, targetSplitCount));
  const perInstrumentCapUsd = Number(
    (totalPortfolioRiskUsd / Math.max(1, minSafeDivisor)).toFixed(2)
  );

  if (targetSplitCount <= 0 || remainingRiskUsd < 5) {
    return {
      totalPortfolioRiskUsd,
      existingOpenRiskUsd,
      remainingRiskUsd,
      perTradeRiskUsd: 0,
      perInstrumentCapUsd,
      targetSplitCount: 0,
      availableSlots,
    };
  }

  const equalShareOfRemaining = remainingRiskUsd / targetSplitCount;
  const perTradeRiskUsd = Number(
    Math.min(equalShareOfRemaining, perInstrumentCapUsd, maxRiskUsdCapPerTrade).toFixed(2)
  );

  return {
    totalPortfolioRiskUsd,
    existingOpenRiskUsd,
    remainingRiskUsd,
    perTradeRiskUsd,
    perInstrumentCapUsd,
    targetSplitCount,
    availableSlots,
  };
}

export interface BotLimitsConfig {
  enforceMaxDailyTrades: boolean;
  enforceConsecutiveLossPause: boolean;
  enforceMaxOpenPositions: boolean;
  enforceCorrelationGuard: boolean;
}

export const DEFAULT_BOT_LIMITS_CONFIG: BotLimitsConfig = {
  enforceMaxDailyTrades: false,
  enforceConsecutiveLossPause: false,
  enforceMaxOpenPositions: false,
  enforceCorrelationGuard: false,
};

export function normalizeBotLimitsConfig(raw: unknown): BotLimitsConfig {
  if (!raw || typeof raw !== "object") return { ...DEFAULT_BOT_LIMITS_CONFIG };
  const obj = raw as Record<string, unknown>;
  return {
    enforceMaxDailyTrades: Boolean(obj.enforceMaxDailyTrades),
    enforceConsecutiveLossPause: Boolean(obj.enforceConsecutiveLossPause),
    enforceMaxOpenPositions: Boolean(obj.enforceMaxOpenPositions),
    enforceCorrelationGuard: Boolean(obj.enforceCorrelationGuard),
  };
}

/**
 * Cross-Asset Correlation & Beta-Stacking Guard.
 * Prevents the "3% split" from turning into 6 identical correlated crypto bets
 * or stacking multiple Metals / US Indices in the same direction.
 */
export function checkCorrelationClusterGuard(
  openPositions: { symbol: string; side: "BUY" | "SELL" }[],
  candidateSymbol: string,
  candidateSide: "BUY" | "SELL"
): { allowed: boolean; reason?: string } {
  const sym = candidateSymbol.toUpperCase();
  const isMetal = (s: string) =>
    s.startsWith("XAU") || s.startsWith("XAG");
  const isIndex = (s: string) =>
    ["NAS100", "US30", "SPX500"].includes(s);
  const isCrypto = (s: string) =>
    s.endsWith("USDT") && !isMetal(s);

  if (isMetal(sym)) {
    const openMetals = openPositions.filter((p) => isMetal(p.symbol.toUpperCase()));
    if (openMetals.length >= 1) {
      return {
        allowed: false,
        reason: `Correlation guard: already holding metal exposure (${openMetals[0].symbol})`,
      };
    }
    return { allowed: true };
  }

  if (isIndex(sym)) {
    const openIdx = openPositions.filter((p) => isIndex(p.symbol.toUpperCase()));
    if (openIdx.length >= 1) {
      return {
        allowed: false,
        reason: `Correlation guard: already holding US index exposure (${openIdx[0].symbol})`,
      };
    }
    return { allowed: true };
  }

  if (isCrypto(sym)) {
    // Cap same-direction correlated crypto beta to max 2 concurrent positions
    const sameDirCrypto = openPositions.filter(
      (p) => isCrypto(p.symbol.toUpperCase()) && p.side === candidateSide
    );
    if (sameDirCrypto.length >= 2) {
      return {
        allowed: false,
        reason: `Crypto beta correlation guard: already holding ${sameDirCrypto.length} same-direction ${candidateSide} crypto positions (${sameDirCrypto.map((p) => p.symbol).join(", ")})`,
      };
    }
  }

  return { allowed: true };
}
