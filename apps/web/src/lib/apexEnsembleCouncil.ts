import { CandleBar } from "./markets";
import { MacroNewsEvent } from "./macroNewsGuard";
import { evaluateAlpha158 } from "./alpha158Engine";
import { evaluateKronosAsync, evaluateKronosSync } from "./kronosClient";
import { evaluateAdaptiveOutlier } from "./adaptiveOutlierGuard";
import { evaluateMicrostructureShield } from "./microstructureShield";
import { evaluateRlPolicySizer } from "./rlPolicySizer";
import {
  evaluateMacroSentiment,
  runTradingAgentsDeskReview,
} from "./tradingAgentsDesk";
import registryRaw from "./models/registry.json";

export interface ApexModelRegistryEntry {
  id: string;
  displayName: string;
  attribution: string;
  license: string;
  stage: string;
  role: string;
  artifact: string;
  sha256: string;
  metrics: {
    profitFactor: number;
    winRatePct: number;
    oosAuc: number;
    oosSamples: number;
  };
}

export interface ApexModelRegistry {
  version: string;
  updated_at: string;
  decoupled_from_early_capture: boolean;
  models: ApexModelRegistryEntry[];
}

export type ApexModelToggles = Record<string, boolean>;

export const DEFAULT_APEX_MODEL_TOGGLES: ApexModelToggles = {
  alpha158_quant: false,
  kronos_kline: false,
  trading_agents_desk: false,
  adaptive_regime_guard: false,
  rl_policy_sizer: false,
  macro_sentiment_ai: true,
  forex_institutional_ai: false,
  microstructure_shield: false,
  sniper_technicals: true,
};

export function normalizeApexModelToggles(raw: unknown): ApexModelToggles {
  const base: ApexModelToggles = { ...DEFAULT_APEX_MODEL_TOGGLES };
  if (raw && typeof raw === "object") {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (k in base && typeof v === "boolean") {
        base[k] = v;
      }
    }
  }
  return base;
}

export function getApexModelRegistry(): ApexModelRegistry {
  return registryRaw as unknown as ApexModelRegistry;
}

export interface CouncilVoteItem {
  id: string;
  label: string;
  score: number;
  vote: "APPROVE" | "NEUTRAL" | "VETO";
}

export interface ApexCouncilEvaluation {
  verdict: "APPROVED" | "WATCHING" | "FILTERED";
  apexScore: number;
  sizeMultiplier: number;
  councilBadge: string;
  votes: CouncilVoteItem[];
  reason: string;
}

export function hasAiOverlayEnabled(toggles: ApexModelToggles): boolean {
  return Boolean(
    toggles.alpha158_quant ||
      toggles.kronos_kline ||
      toggles.trading_agents_desk ||
      toggles.adaptive_regime_guard ||
      toggles.rl_policy_sizer ||
      toggles.microstructure_shield ||
      toggles.forex_institutional_ai
  );
}

/**
 * Fast synchronous 9-model evaluation (Stage 1 Hygiene + Stage 2 Alpha Consensus + Stage 4 Policy Sizer)
 * used in live Watchlist scans & candidate screening. Zero 30% early capture coupling.
 * When all AI overlay models are toggled OFF, passes cleanly through to the core Sniper Technical Engine
 * (retaining Macro News Blackout protection if Macro AI is enabled).
 */
export function evaluateApexCouncilSync(params: {
  symbol: string;
  side: "BUY" | "SELL";
  setupName: string;
  technicalScore: number;
  bars: CandleBar[];
  htf1hBias: "BULL" | "BEAR" | "NEUTRAL";
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL";
  macroEvents?: MacroNewsEvent[];
  newsWindowMins?: number;
  toggles?: ApexModelToggles;
  isForexAiOverride?: boolean;
}): ApexCouncilEvaluation {
  const toggles = params.toggles || DEFAULT_APEX_MODEL_TOGGLES;
  const votes: CouncilVoteItem[] = [];
  const techRounded = Math.round(params.technicalScore);

  const macro = evaluateMacroSentiment(
    params.macroEvents || [],
    params.symbol,
    params.newsWindowMins ?? 30,
    params.htf4hBias,
    params.side
  );

  // Clean Sniper Core passthrough when all AI Council overlay models are toggled OFF
  if (!hasAiOverlayEnabled(toggles)) {
    if (toggles.macro_sentiment_ai) {
      const blockedMacro = macro.score <= -0.8;
      votes.push({
        id: "macro_sentiment_ai",
        label: "Macro AI",
        score: blockedMacro ? 20 : Math.round(70 + macro.score * 20),
        vote: blockedMacro ? "VETO" : macro.score >= 0 ? "APPROVE" : "NEUTRAL",
      });
      if (blockedMacro) {
        return {
          verdict: "FILTERED",
          apexScore: 25,
          sizeMultiplier: 1.0,
          councilBadge: "News Blackout",
          votes,
          reason: macro.label,
        };
      }
    }
    votes.push({
      id: "sniper_technicals",
      label: "Sniper Tech",
      score: techRounded,
      vote: techRounded >= 72 ? "APPROVE" : techRounded >= 58 ? "NEUTRAL" : "VETO",
    });
    const sniperVerdict: ApexCouncilEvaluation["verdict"] =
      techRounded >= 78 ? "APPROVED" : techRounded >= 66 ? "WATCHING" : "FILTERED";
    const badge = `Sniper Core (${techRounded}%)`;
    return {
      verdict: sniperVerdict,
      apexScore: techRounded,
      sizeMultiplier: 1.0,
      councilBadge: badge,
      votes,
      reason: `Sniper Core (${techRounded}% · AI overlays OFF)`,
    };
  }

  const alpha = evaluateAlpha158(params.symbol, params.side, params.bars, params.htf4hBias);
  const kronos = evaluateKronosSync(params.bars, params.side, params.htf4hBias);
  const outlier = evaluateAdaptiveOutlier(alpha.features24, alpha.atrRatio);
  const micro = evaluateMicrostructureShield(params.bars, params.side, params.symbol);

  // Stage 1: Hygiene & Microstructure Gate
  if (toggles.adaptive_regime_guard) {
    votes.push({
      id: "adaptive_regime_guard",
      label: "Regime Guard",
      score: outlier.isOutlier ? 25 : 88,
      vote: outlier.isOutlier ? "VETO" : "APPROVE",
    });
    if (outlier.isOutlier) {
      return {
        verdict: "FILTERED",
        apexScore: 32,
        sizeMultiplier: 0.55,
        councilBadge: `Apex VETO (DI ${outlier.diValue.toFixed(2)})`,
        votes,
        reason: outlier.reason || "Adaptive Regime Guard outlier veto",
      };
    }
  }

  if (toggles.microstructure_shield) {
    votes.push({
      id: "microstructure_shield",
      label: "Micro Shield",
      score: micro.passed ? 82 : 30,
      vote: micro.passed ? "APPROVE" : "VETO",
    });
    if (!micro.passed) {
      return {
        verdict: "FILTERED",
        apexScore: 35,
        sizeMultiplier: 0.55,
        councilBadge: "Apex VETO (Microstructure)",
        votes,
        reason: micro.reason || "Microstructure liquidity/wick veto",
      };
    }
  }

  if (toggles.macro_sentiment_ai) {
    const blockedMacro = macro.score <= -0.8;
    votes.push({
      id: "macro_sentiment_ai",
      label: "Macro AI",
      score: blockedMacro ? 20 : Math.round(70 + macro.score * 20),
      vote: blockedMacro ? "VETO" : macro.score >= 0 ? "APPROVE" : "NEUTRAL",
    });
    if (blockedMacro) {
      return {
        verdict: "FILTERED",
        apexScore: 25,
        sizeMultiplier: 0.55,
        councilBadge: "Apex VETO (Macro News)",
        votes,
        reason: macro.label,
      };
    }
  }

  // Stage 2: Independent Alpha Voters
  const weightedScores: { w: number; s: number; agreed: boolean; vetoed: boolean }[] = [];

  if (params.isForexAiOverride ? toggles.forex_institutional_ai : toggles.sniper_technicals) {
    const tVote = params.technicalScore >= 72 ? "APPROVE" : params.technicalScore >= 58 ? "NEUTRAL" : "VETO";
    votes.push({
      id: params.isForexAiOverride ? "forex_institutional_ai" : "sniper_technicals",
      label: params.isForexAiOverride ? "FX AI" : "Sniper Tech",
      score: params.technicalScore,
      vote: tVote,
    });
    weightedScores.push({
      w: 0.42,
      s: params.technicalScore,
      agreed: params.technicalScore >= 68,
      vetoed: params.technicalScore < 52,
    });
  }

  if (toggles.alpha158_quant) {
    votes.push({
      id: "alpha158_quant",
      label: "Alpha158",
      score: alpha.scorePct,
      vote: alpha.vote,
    });
    weightedScores.push({
      w: 0.33,
      s: alpha.scorePct,
      agreed: alpha.vote === "APPROVE" || alpha.scorePct >= 52,
      vetoed: alpha.vote === "VETO",
    });
  }

  if (toggles.kronos_kline) {
    votes.push({
      id: "kronos_kline",
      label: "K-Line",
      score: kronos.scorePct,
      vote: kronos.vote,
    });
    weightedScores.push({
      w: 0.25,
      s: kronos.scorePct,
      agreed: kronos.vote === "APPROVE" || kronos.scorePct >= 52,
      vetoed: kronos.vote === "VETO",
    });
  }

  const wSum = weightedScores.reduce((a, b) => a + b.w, 0) || 1;
  const rawScore = weightedScores.reduce((a, b) => a + b.s * b.w, 0) / wSum + micro.scorePenalty;
  const apexScore = Math.round(Math.min(96, Math.max(20, rawScore)));
  const agreeCount = weightedScores.filter((x) => x.agreed).length;
  const minAgree = weightedScores.length >= 2 ? 2 : 1;

  // Stage 4: FinRL Policy Sizer
  const htfAlignNum =
    (params.side === "BUY" && params.htf4hBias === "BULL") ||
    (params.side === "SELL" && params.htf4hBias === "BEAR")
      ? 1
      : (params.side === "BUY" && params.htf4hBias === "BEAR") ||
        (params.side === "SELL" && params.htf4hBias === "BULL")
      ? -1
      : 0;
  const rlSizer = toggles.rl_policy_sizer
    ? evaluateRlPolicySizer({
        alpha158Prob: alpha.probWin,
        klineProb: kronos.probFollowThrough,
        adxNorm: alpha.adxNorm,
        diRatio: outlier.diRatio,
        atrRatio: alpha.atrRatio,
        volRelNorm: alpha.volRelNorm,
        htfAlign: htfAlignNum,
      })
    : { sizeMultiplier: 1.0, label: "1.00x" };

  if (toggles.rl_policy_sizer) {
    votes.push({
      id: "rl_policy_sizer",
      label: rlSizer.label,
      score: Math.round(rlSizer.sizeMultiplier * 100),
      vote: "APPROVE",
    });
  }

  const hasHardVeto = weightedScores.some((x) => x.vetoed);
  const verdict: ApexCouncilEvaluation["verdict"] =
    !hasHardVeto && agreeCount >= minAgree && apexScore >= 68
      ? "APPROVED"
      : apexScore >= 58
      ? "WATCHING"
      : "FILTERED";

  const councilBadge = `Apex ${apexScore}% (${agreeCount}/${weightedScores.length} Alpha · ${rlSizer.label})`;

  return {
    verdict,
    apexScore,
    sizeMultiplier: rlSizer.sizeMultiplier,
    councilBadge,
    votes,
    reason:
      verdict === "APPROVED"
        ? `${councilBadge} · ${alpha.note}, ${kronos.note}`
        : `Council filtered (${apexScore}%, ${agreeCount}/${weightedScores.length} agree) · ${alpha.note}, ${kronos.note}`,
  };
}

/**
 * Full async 4-stage execution evaluation (includes optional remote Kronos check +
 * Stage 3 TradingAgents AI Trading Desk review). Used identically across ALL brokerages.
 */
export async function evaluateApexCouncilForExecution(params: {
  symbol: string;
  side: "BUY" | "SELL";
  setupName: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  technicalScore: number;
  bars: CandleBar[];
  htf1hBias: "BULL" | "BEAR" | "NEUTRAL";
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL";
  macroEvents?: MacroNewsEvent[];
  newsWindowMins?: number;
  toggles?: ApexModelToggles;
  isForexAiOverride?: boolean;
}): Promise<ApexCouncilEvaluation> {
  const toggles = params.toggles || DEFAULT_APEX_MODEL_TOGGLES;
  const base = evaluateApexCouncilSync(params);
  if (!hasAiOverlayEnabled(toggles) || base.verdict !== "APPROVED") {
    return base;
  }

  let kronosScore = base.votes.find((v) => v.id === "kronos_kline")?.score ?? 58;
  if (toggles.kronos_kline && process.env.KRONOS_API_URL) {
    const remote = await evaluateKronosAsync(params.symbol, params.side, params.bars, params.htf4hBias);
    kronosScore = remote.scorePct;
    const kv = base.votes.find((v) => v.id === "kronos_kline");
    if (kv) {
      kv.score = remote.scorePct;
      kv.vote = remote.vote;
    }
  }

  if (toggles.trading_agents_desk) {
    const alphaScore = base.votes.find((v) => v.id === "alpha158_quant")?.score ?? params.technicalScore;
    const alphaEval = evaluateAlpha158(params.symbol, params.side, params.bars, params.htf4hBias);
    const outlier = evaluateAdaptiveOutlier(alphaEval.features24, alphaEval.atrRatio);
    const macro = evaluateMacroSentiment(
      params.macroEvents || [],
      params.symbol,
      params.newsWindowMins ?? 30,
      params.htf4hBias,
      params.side
    );

    const desk = await runTradingAgentsDeskReview({
      symbol: params.symbol,
      side: params.side,
      setupName: params.setupName,
      entryPrice: params.entryPrice,
      stopLoss: params.stopLoss,
      takeProfit: params.takeProfit,
      htf1hBias: params.htf1hBias,
      htf4hBias: params.htf4hBias,
      alpha158Score: alphaScore,
      kronosScore,
      technicalScore: params.technicalScore,
      diRatio: outlier.diRatio,
      macroSentiment: macro,
    });

    base.votes.push({
      id: "trading_agents_desk",
      label: "AI Desk",
      score: desk.deskConfidence,
      vote: desk.verdict,
    });

    if (desk.verdict === "VETO") {
      return {
        ...base,
        verdict: "FILTERED",
        councilBadge: `Apex VETO (AI Desk · ${desk.deskConfidence}%)`,
        reason: desk.summary,
      };
    }

    const blendedApex = Math.round(base.apexScore * 0.72 + desk.deskConfidence * 0.28);
    return {
      ...base,
      apexScore: blendedApex,
      councilBadge: `Apex ${blendedApex}% (Desk APPROVED · FinRL ${base.sizeMultiplier.toFixed(2)}x)`,
      reason: `${desk.summary} · ${base.reason}`,
    };
  }

  return base;
}
