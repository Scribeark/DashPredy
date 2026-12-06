import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient as createSupabaseAdmin, SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  BybitCreds,
  BybitEnv,
  bybitPost,
  getBybitInstrumentSpec,
  roundPriceToTick,
  roundToStep,
  syncBybitAccount,
} from "@/lib/bybit";
import { decryptCredentials } from "@/lib/crypto";
import { isFounderEmail } from "@/lib/auth";
import { fetchBrokerCandles, RequestedFeedSource } from "@/lib/marketFeeds";
import { analyzeMarketWithStrategies, CustomRuleInput } from "@/lib/strategyEngine";
import { CandleBar, STRATEGY_CATALOG } from "@/lib/markets";
import {
  closeIqOptionPosition,
  openIqOptionOrder,
  resolveIqOptionGateway,
  resolveIqPriceDecimals,
  syncIqOptionAccount,
  updateIqOptionStopLoss,
} from "@/lib/iqoption";
import {
  BotLimitsConfig,
  checkCorrelationClusterGuard,
  computeSplitBudgetPlan,
  DEFAULT_PORTFOLIO_SPLIT_CONFIG,
  evaluatePeakProfitCapture,
  MonitoredPosition,
  normalizeBotLimitsConfig,
  normalizePortfolioSplitConfig,
  PortfolioSplitConfig,
} from "@/lib/portfolioRiskManager";
import {
  evaluateBrokerDailyDrawdown,
  extractBrokerDrawdown,
  mergeBrokerDrawdownIntoSymbolMap,
} from "@/lib/brokerDrawdown";
import {
  checkFxCurrencyLegGuard,
  computeFxPipValueUsd,
  evaluateForexAiUniverse,
  FOREX_AI_PAIRS,
} from "@/lib/forexAiEngine";
import {
  closeUniversalBrokerPositions,
  executeUniversalBrokerOrder,
  getBrokerAccountingStyle,
  modifyUniversalBrokerStops,
  syncUniversalBrokerAccount,
} from "@/lib/universalBroker";
import {
  evaluateMacroNewsForSymbol,
  getMacroCalendarEvents,
  MacroNewsEvent,
} from "@/lib/macroNewsGuard";
import {
  ApexModelToggles,
  evaluateApexCouncilForExecution,
  evaluateApexCouncilSync,
  normalizeApexModelToggles,
} from "@/lib/apexEnsembleCouncil";

export const runtime = "nodejs";
export const preferredRegion = "fra1";
export const maxDuration = 60;

const CLOUD_SCAN_UNIVERSE = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "SUIUSDT",
  "NEARUSDT",
  "ARBUSDT",
  "OPUSDT",
  "APTUSDT",
  "UNIUSDT",
  "INJUSDT",
  "XAUTUSDT",
  "DOGEUSDT",
  "LTCUSDT",
  "DOTUSDT",
  "ATOMUSDT",
];

function getAdminSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabaseAdmin(url, key, { auth: { persistSession: false } });
}

function getExpectedCronSecret(): string {
  const explicit = (process.env.ENGINE_CRON_SECRET || process.env.CRON_SECRET || "").trim();
  if (explicit) return explicit;
  const seed = (
    process.env.BYBIT_DEMO_API_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  ).trim();
  if (!seed) return "";
  return crypto.createHash("sha256").update(`dashpredy-cloud-cron-v1:${seed}`).digest("hex");
}

function isAuthorizedCron(req: NextRequest): boolean {
  const secret = getExpectedCronSecret();
  if (!secret) return false;
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const querySecret = req.nextUrl.searchParams.get("secret") || "";
  return bearer === secret || querySecret === secret;
}

interface UserTickReport {
  email: string;
  brokerLabel: string;
  mode: string;
  scanned: number;
  haltedByDailyDrawdown?: boolean;
  dailyLossUsd?: number;
  dailyLossPct?: number;
  managedPositions: string[];
  capturedProfits: { symbol: string; side: string; pnlUsd: number; peakProgressPct: number }[];
  executed: { symbol: string; side: string; qty: string; setup: string; confidence: number; riskUsd?: number }[];
  queued: { symbol: string; side: string; setup: string; confidence: number }[];
  skipped: string[];
  portfolioSplit?: {
    enabled: boolean;
    totalRiskPct: number;
    earlyProfitCapturePct: number;
    maxConcurrentSplits: number;
    totalPortfolioRiskUsd: number;
    existingOpenRiskUsd: number;
    remainingRiskUsd: number;
    perTradeRiskUsd: number;
  };
}

/**
 * Market-Leader Impulse Shield (BTCUSDT 15m):
 * Prevents correlated altcoins from shorting into a violent BTC short-squeeze (+0.75%+ 15m surge)
 * or longing into a violent BTC cascade flush (-0.75%+ 15m dump).
 */
function evaluateBtcLeaderShield(btcBars: CandleBar[]): "BULL_SHOCK" | "BEAR_SHOCK" | "NEUTRAL" {
  if (!btcBars || btcBars.length < 6) return "NEUTRAL";
  const last = btcBars[btcBars.length - 1];
  const prev = btcBars[btcBars.length - 2];
  const prev2 = btcBars[btcBars.length - 3];
  const barMovePct = last.open > 0 ? ((last.close - last.open) / last.open) * 100 : 0;
  const prevMovePct = prev.open > 0 ? ((prev.close - prev.open) / prev.open) * 100 : 0;
  const twoBarPct = prev2.close > 0 ? ((last.close - prev2.close) / prev2.close) * 100 : 0;
  if (barMovePct >= 0.7 || prevMovePct >= 0.85 || twoBarPct >= 1.1) return "BULL_SHOCK";
  if (barMovePct <= -0.7 || prevMovePct <= -0.85 || twoBarPct <= -1.1) return "BEAR_SHOCK";
  return "NEUTRAL";
}

/**
 * Honors the user's configured Auto-Breakeven R trigger cleanly without choking winners prematurely
 * (41-day backtest proved moving SL to BE before 30% capture chokes 51 winning trades on routine noise;
 * Pre-News Defense still locks profitable open trades to Fee-Safe BE ahead of High-Impact NFP/CPI/FOMC spikes).
 */
function computeEffectiveAutoBeR(
  configuredAutoBeR: number,
  _portfolioSplit: PortfolioSplitConfig,
  _effectiveTargetRR: number
): number {
  return configuredAutoBeR > 0 ? configuredAutoBeR : 0;
}

/**
 * Universal Multi-Timeframe (1H Primary + 4H Macro Structure -> 15m Secondary with 1H+4H Confirmation)
 * + Live Macro News Blackout Scanner used identically across Bybit, IQ Option, and all 14+ Universal brokerages.
 * (41-day real benchmark proved 1H+4H institutional setups outperform noisy 15m by +55R!)
 */
async function scanUniverseWithMtf(params: {
  universe: string[];
  feedSource: RequestedFeedSource;
  targetRR: number;
  enabledStrategyIds: string[];
  customRules: CustomRuleInput[];
  macroEvents: MacroNewsEvent[];
  newsWindowMins: number;
  refPrices?: Record<string, number>;
  apexToggles?: ApexModelToggles;
}): Promise<{
  signals: NonNullable<ReturnType<typeof analyzeMarketWithStrategies>>[];
  btcBars: CandleBar[];
  tfUsed: "15" | "60";
  newsBlockedNotes: string[];
  barsBySymbol: Record<string, CandleBar[]>;
}> {
  const {
    universe,
    feedSource,
    targetRR,
    enabledStrategyIds,
    customRules,
    macroEvents,
    newsWindowMins,
    refPrices,
    apexToggles,
  } = params;

  let btcBars: CandleBar[] = [];
  const newsBlockedNotes: string[] = [];
  const bars1hCache = new Map<string, CandleBar[]>();
  const bars15mCache = new Map<string, CandleBar[]>();

  const enrichCandidateWithApexCouncil = (
    sig: NonNullable<ReturnType<typeof analyzeMarketWithStrategies>> | null,
    bars: CandleBar[]
  ) => {
    if (!sig || sig.newsBlocked || sig.verdict !== "APPROVED" || (sig.side !== "BUY" && sig.side !== "SELL")) {
      return sig;
    }
    const council = evaluateApexCouncilSync({
      symbol: sig.symbol,
      side: sig.side,
      setupName: sig.setup,
      technicalScore: sig.aiConfidence,
      bars,
      htf1hBias: sig.mtfAlignment?.htf1h || "NEUTRAL",
      htf4hBias: sig.mtfAlignment?.htf4h || "NEUTRAL",
      macroEvents,
      newsWindowMins,
      toggles: apexToggles,
    });
    return {
      ...sig,
      apexScore: council.apexScore,
      councilBadge: council.councilBadge,
      councilVotes: council.votes,
      aiConfidence: council.apexScore,
      verdict: council.verdict,
      reason:
        council.verdict === "APPROVED"
          ? `${council.councilBadge} · ${sig.reason}`
          : `${council.reason} · ${sig.reason}`,
    };
  };

  // Pass 1 (PRIMARY): Institutional 1H closed candles with 4H macro trend & 4H S/R proximity guard
  const primary60 = await Promise.all(
    universe.map(async (sym) => {
      try {
        const newsCheck = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins);
        const { bars, source } = await fetchBrokerCandles(sym, "60", 140, feedSource);
        if (bars.length < 35) return null;
        bars1hCache.set(sym, bars);
        if (refPrices) refPrices[sym] = bars[bars.length - 1].close;
        if (newsCheck.blocked && newsCheck.reason) {
          newsBlockedNotes.push(`${sym}: ${newsCheck.reason}`);
        }
        const sig = analyzeMarketWithStrategies(sym, source, bars, {
          aiMode: "a_plus",
          targetRR,
          enabledStrategyIds,
          customRules,
          mtfContext: {
            htf1hBars: bars, // resamples 4x to genuine 4H EMA structure & 4H swing High/Low
            newsBlockedReason: newsCheck.blocked ? newsCheck.reason : null,
          },
        });
        return enrichCandidateWithApexCouncil(sig, bars);
      } catch {
        return null;
      }
    })
  );

  // Fetch BTCUSDT 15m bars for the real-time BTC Impulse Shock Shield
  try {
    const { bars } = await fetchBrokerCandles("BTCUSDT", "15", 20, feedSource);
    if (bars.length > 0) btcBars = bars;
  } catch {}

  const valid60 = primary60
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.aiConfidence - a.aiConfidence);

  if (valid60.some((s) => s.verdict === "APPROVED" && s.side !== "NEUTRAL")) {
    return {
      signals: valid60,
      btcBars,
      tfUsed: "60",
      newsBlockedNotes,
      barsBySymbol: Object.fromEntries(bars1hCache.entries()),
    };
  }

  // Pass 2 (SECONDARY): Only if 1H has zero A+ setups, evaluate 15m strictly gated by cached 1H + 4H MTF alignment
  const secondary15 = await Promise.all(
    universe.map(async (sym) => {
      try {
        const newsCheck = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins);
        const { bars, source } = await fetchBrokerCandles(sym, "15", 130, feedSource);
        if (sym === "BTCUSDT" && bars.length > 0) btcBars = bars;
        if (bars.length < 35) return null;
        bars15mCache.set(sym, bars);
        if (refPrices) refPrices[sym] = bars[bars.length - 1].close;
        const sig = analyzeMarketWithStrategies(sym, source, bars, {
          aiMode: "a_plus",
          targetRR,
          enabledStrategyIds,
          customRules,
          mtfContext: {
            htf1hBars: bars1hCache.get(sym),
            newsBlockedReason: newsCheck.blocked ? newsCheck.reason : null,
          },
        });
        return enrichCandidateWithApexCouncil(sig, bars);
      } catch {
        return null;
      }
    })
  );

  const valid15 = secondary15
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.aiConfidence - a.aiConfidence);

  const use15 = valid15.some((s) => s.verdict === "APPROVED" && s.side !== "NEUTRAL");
  return {
    signals: use15 ? valid15 : valid60,
    btcBars,
    tfUsed: use15 ? "15" : "60",
    newsBlockedNotes,
    barsBySymbol: use15
      ? Object.fromEntries(bars15mCache.entries())
      : Object.fromEntries(bars1hCache.entries()),
  };
}

async function runTickForUser(
  adminSb: SupabaseClient,
  userId: string,
  email: string,
  options: { forceExecuteSplit?: boolean } = {}
): Promise<UserTickReport> {
  const report: UserTickReport = {
    email,
    brokerLabel: "None",
    mode: "approve",
    scanned: 0,
    managedPositions: [],
    capturedProfits: [],
    executed: [],
    queued: [],
    skipped: [],
  };

  // 1. Load user_settings, active broker (strictly single active), watchlist, custom rules, recent approvals, open trade_history TPs
  const [
    { data: settings },
    { data: brokerRows },
    { data: wlRows },
    { data: customRules },
    { data: recentApprovals },
    { data: openHistoryRows },
  ] = await Promise.all([
    adminSb.from("user_settings").select("*").eq("user_id", userId).maybeSingle(),
    adminSb
      .from("broker_accounts")
      .select("*")
      .eq("user_id", userId)
      .eq("is_active", true)
      .limit(1),
    adminSb.from("watchlist_items").select("*").eq("user_id", userId),
    adminSb
      .from("custom_strategies")
      .select("id,name,timeframe,symbols,dispatch_mode,is_active,rule_spec")
      .eq("user_id", userId)
      .eq("is_active", true),
    adminSb
      .from("trade_approvals")
      .select("symbol,status,created_at")
      .eq("user_id", userId)
      .gte("created_at", new Date(Date.now() - 35 * 60 * 1000).toISOString()),
    adminSb
      .from("trade_history")
      .select("symbol,tp_price,sl_price")
      .eq("user_id", userId)
      .eq("status", "OPEN"),
  ]);

  const activeBroker = brokerRows?.[0] || null;
  const founder = isFounderEmail(email);

  // Unified App Account Controls (`user_settings` single source of truth across ALL connected brokerages)
  const botStates: Record<string, unknown> = {
    ...((settings?.bot_states || {}) as Record<string, unknown>),
  };
  const portfolioSplit: PortfolioSplitConfig = normalizePortfolioSplitConfig(
    botStates._portfolioSplit
  );
  const botLimits: BotLimitsConfig = normalizeBotLimitsConfig(botStates._botLimits);
  const apexToggles: ApexModelToggles = normalizeApexModelToggles(botStates._apexModels);
  const scaleCouncilRisk = (baseUsd: number, mult: number) =>
    Math.max(5, Math.min(baseUsd, Number((baseUsd * mult).toFixed(2))));
  // Pure model R:R strictly obeys user's configured Target R:R; app-level 30% capture NEVER alters model TP/SL math
  const targetRR = Math.max(1.5, Number(settings?.default_rr ?? 2.5));
  const newsWindowMins = Math.max(0, Math.min(180, Number(settings?.news_window_mins ?? 30)));
  const { events: macroEvents } = await getMacroCalendarEvents();

  const dbTpBySymbol = new Map<string, number>();
  for (const h of openHistoryRows || []) {
    if (h.symbol && h.tp_price && Number(h.tp_price) > 0) {
      dbTpBySymbol.set(String(h.symbol).toUpperCase(), Number(h.tp_price));
    }
  }

  const globalMode: string = settings?.bot_submission_mode || "approve";
  report.mode = globalMode;

  // Check if user has any auto-trade intent (either global auto, or at least 1 pair set to auto, or approve)
  const wlMap = new Map<string, { routing_mode: string; custom_sl_price?: number; custom_tp_price?: number }>();
  for (const w of wlRows || []) {
    wlMap.set(String(w.symbol).toUpperCase(), w);
  }

  // Resolve single active broker credentials (if active broker is IQ_OPTION, monitor IQ positions & keep Bybit silent!)
  let creds: BybitCreds | null = null;
  let iqToken: string | null = null;
  let iqEnv: "DEMO" | "LIVE" = "DEMO";
  let maxLotCap = Number(settings?.max_lot_size || 5);
  let maxRiskUsdCap = 2500;
  let botPermAllowed = true;

  if (activeBroker) {
    report.brokerLabel = activeBroker.label;
    maxLotCap = Math.min(maxLotCap, Number(activeBroker.max_lot_cap || 10));
    maxRiskUsdCap = Number(activeBroker.max_risk_usd_cap || 2500);
    botPermAllowed = activeBroker.perm_bot_auto_trade !== false;

    if (activeBroker.broker_type === "BYBIT") {
      if (activeBroker.encrypted_credentials) {
        const dec = decryptCredentials(activeBroker.encrypted_credentials);
        if (dec?.apiKey && dec?.apiSecret) {
          creds = {
            apiKey: dec.apiKey,
            apiSecret: dec.apiSecret,
            environment: (activeBroker.environment === "LIVE" ? "LIVE" : "DEMO") as BybitEnv,
          };
        }
      } else if (founder && activeBroker.environment !== "LIVE") {
        const k = (process.env.BYBIT_DEMO_API_KEY || "").trim();
        const s = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
        if (k && s) creds = { apiKey: k, apiSecret: s, environment: "DEMO" };
      }
    } else if (activeBroker.broker_type === "IQ_OPTION") {
      iqEnv = activeBroker.environment === "LIVE" ? "LIVE" : "DEMO";
      if (activeBroker.encrypted_credentials) {
        const dec = decryptCredentials(activeBroker.encrypted_credentials);
        if (dec?.apiKey) iqToken = dec.apiKey;
      } else if (founder && process.env.IQ_OPTION_MCP_TOKEN) {
        iqToken = process.env.IQ_OPTION_MCP_TOKEN.trim();
      }
    }
  } else if (founder) {
    // Only if founder has ZERO broker rows at all
    const { count } = await adminSb
      .from("broker_accounts")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (!count) {
      const k = (process.env.BYBIT_DEMO_API_KEY || "").trim();
      const s = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
      if (k && s) {
        creds = { apiKey: k, apiSecret: s, environment: "DEMO" };
        report.brokerLabel = "Bybit Demo";
      }
    }
  }

  // If IQ Option is the active broker, enforce IQ Option's own daily drawdown & monitor 30% peak profit capture
  if (!creds && iqToken) {
    try {
      const iqSnap = await syncIqOptionAccount(iqToken, iqEnv);
      const iqRolloverTz = String(settings?.rollover_tz || "UTC");
      const iqDdProfile = extractBrokerDrawdown(activeBroker?.symbol_map);
      const iqDdEval = evaluateBrokerDailyDrawdown({
        profile: iqDdProfile,
        equity: iqSnap.totalEquity,
        walletBalance: iqSnap.walletBalance,
        dailyRealizedPnl: iqSnap.dailyRealizedPnl || 0,
        unrealisedPnl: iqSnap.unrealisedPnl || 0,
        rolloverTz: iqRolloverTz,
      });
      report.dailyLossUsd = iqDdEval.dailyLossUsd;
      report.dailyLossPct = iqDdEval.dailyLossPct;

      if (iqDdEval.autoReleased && activeBroker?.id) {
        const releasedMap = mergeBrokerDrawdownIntoSymbolMap(activeBroker.symbol_map, {
          lockedTradingDay: null,
          lockedAt: null,
          lockedLossUsd: null,
          lockedLossPct: null,
        });
        await adminSb
          .from("broker_accounts")
          .update({ symbol_map: releasedMap, updated_at: new Date().toISOString() })
          .eq("id", activeBroker.id)
          .eq("user_id", userId);
      }

      const iqEquity = iqSnap.totalEquity > 0 ? iqSnap.totalEquity : iqSnap.walletBalance;
      const iqAutoBeR = computeEffectiveAutoBeR(
        Number(settings?.auto_be_trigger_r ?? 1.5),
        portfolioSplit,
        targetRR
      );
      const iqBeFeeOffset = settings?.auto_be_include_fees !== false ? 0.0005 : 0;
      const iqTrailingOn = Boolean(settings?.trailing_sl_enabled);
      const iqTrailingPct = Number(settings?.trailing_sl_pct ?? 0.8) / 100;
      const iqRemainingOpen: MonitoredPosition[] = [];

      // 1) ALWAYS manage open IQ Option positions first (30% Peak-TP Capture, Auto-BE, Pre-News BE Defense, Trailing SL)
      //    even when daily drawdown lock is active (daily drawdown ONLY blocks NEW entries!)
      for (const p of iqSnap.positions || []) {
        let closedEarly = false;
        const sym = p.symbol.toUpperCase();
        const posNews = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins);
        const monPos: MonitoredPosition = {
          symbol: sym,
          side: p.side,
          size: p.size,
          contractUnits: p.contractUnits,
          entryPrice: p.entryPrice,
          markPrice: p.markPrice,
          unrealisedPnl: p.unrealisedPnl,
          estFeeUsd: p.estFeeUsd,
          stopLoss: p.stopLoss || 0,
          takeProfit: p.takeProfit || 0,
        };

        if (portfolioSplit.enabled) {
          const evalRes = evaluatePeakProfitCapture(
            monPos,
            portfolioSplit,
            dbTpBySymbol.get(sym),
            targetRR
          );
          if (evalRes.shouldCaptureProfit) {
            const closed = await closeIqOptionPosition(iqToken, p.id, p.gateway);
            if (closed.ok) {
              closedEarly = true;
              report.capturedProfits.push({
                symbol: sym,
                side: p.side,
                pnlUsd: p.unrealisedPnl,
                peakProgressPct: evalRes.peakProgressPct,
              });
              report.managedPositions.push(
                `${sym}: captured +$${p.unrealisedPnl.toFixed(2)} at ${evalRes.peakProgressPct}% of peak TP`
              );
              let upd = adminSb
                .from("trade_history")
                .update({
                  status: "CLOSED",
                  exit_price: p.markPrice,
                  realized_pnl: p.unrealisedPnl,
                  closed_at: new Date().toISOString(),
                  notes: evalRes.reason,
                })
                .eq("user_id", userId)
                .eq("broker_type", "IQ_OPTION")
                .eq("symbol", sym)
                .eq("status", "OPEN");
              if (activeBroker?.id) upd = upd.eq("broker_account_id", activeBroker.id);
              await upd;
            }
          }
        }

        if (!closedEarly) {
          iqRemainingOpen.push(monPos);
          if (p.entryPrice > 0 && p.markPrice > 0 && p.stopLoss > 0) {
            const slDist = Math.abs(p.entryPrice - p.stopLoss);
            const profitMove = p.side === "BUY" ? p.markPrice - p.entryPrice : p.entryPrice - p.markPrice;
            const rMultiple = slDist > 0 ? profitMove / slDist : 0;
            const bePrice =
              p.side === "BUY"
                ? p.entryPrice * (1 + iqBeFeeOffset)
                : p.entryPrice * (1 - iqBeFeeOffset);
            const alreadyAtBe = p.side === "BUY" ? p.stopLoss >= bePrice : p.stopLoss <= bePrice;

            let bestSl = p.stopLoss;
            let slReason = "";
            if (iqAutoBeR > 0 && rMultiple >= iqAutoBeR && !alreadyAtBe) {
              bestSl = bePrice;
              slReason = `Auto-BE (+${rMultiple.toFixed(2)}R)`;
            } else if (posNews.preNewsDefense && p.unrealisedPnl > 0 && rMultiple >= 0.25 && !alreadyAtBe) {
              bestSl = bePrice;
              slReason = `Pre-News BE Shield (${posNews.activeEvent?.title || posNews.nextEvent?.title || "High-Impact Event"})`;
            }
            if (iqTrailingOn && rMultiple >= 1.0) {
              const trailSl =
                p.side === "BUY"
                  ? p.markPrice * (1 - iqTrailingPct)
                  : p.markPrice * (1 + iqTrailingPct);
              const improves = p.side === "BUY" ? trailSl > bestSl : trailSl < bestSl;
              if (improves) {
                bestSl = trailSl;
                slReason = `Trailing SL (+${rMultiple.toFixed(2)}R)`;
              }
            }
            if (slReason && bestSl !== p.stopLoss) {
              try {
                const dec = resolveIqPriceDecimals(sym, p.entryPrice || bestSl, p.gateway);
                await updateIqOptionStopLoss(iqToken, p.id, Number(bestSl.toFixed(dec)), p.gateway);
                report.managedPositions.push(`${sym}: ${slReason} -> ${bestSl.toFixed(dec)}`);
              } catch {}
            }
          }
        }
      }

      if (iqDdEval.isLockedToday) {
        report.haltedByDailyDrawdown = true;
        report.skipped.push(
          `${activeBroker?.label || "IQ Option"} daily drawdown limit hit (-$${iqDdEval.dailyLossUsd.toFixed(2)} / -${iqDdEval.dailyLossPct.toFixed(2)}%). New entries halted until next trading day (${iqDdEval.resetsInLabel}).`
        );
        if (activeBroker?.id && iqDdProfile.lockedTradingDay !== iqDdEval.todayKey) {
          const lockedMap = mergeBrokerDrawdownIntoSymbolMap(activeBroker.symbol_map, {
            lockedTradingDay: iqDdEval.todayKey,
            lockedAt: new Date().toISOString(),
            lockedLossUsd: iqDdEval.dailyLossUsd,
            lockedLossPct: iqDdEval.dailyLossPct,
          });
          await adminSb
            .from("broker_accounts")
            .update({ symbol_map: lockedMap, updated_at: new Date().toISOString() })
            .eq("id", activeBroker.id)
            .eq("user_id", userId);
        }
        return report;
      }

      // 2) Resolve all 4 independent bots (every bot can trade on whichever broker is connected!)
      const fxBotCfg = (botStates.forex_ai_alpha as { state?: string; dispatchMode?: string } | undefined) || {
        state: "active",
        dispatchMode: "inherit",
      };
      const iqCryptoBot = (botStates.crypto_momentum as { state?: string; dispatchMode?: string } | undefined) || {
        state: "active",
        dispatchMode: "inherit",
      };
      const iqGoldBot = (botStates.gold_fx_smc as { state?: string; dispatchMode?: string } | undefined) || {
        state: "active",
        dispatchMode: "inherit",
      };
      const iqRevBot = (botStates.mean_reversion_guard as { state?: string; dispatchMode?: string } | undefined) || {
        state: "paused",
        dispatchMode: "inherit",
      };

      const fxBotState = fxBotCfg.state || "active";
      const allIqBotsPaused =
        fxBotState === "paused" &&
        iqCryptoBot.state === "paused" &&
        iqGoldBot.state === "paused" &&
        iqRevBot.state === "paused";

      if (allIqBotsPaused) {
        report.skipped.push("All bots are currently Paused.");
        return report;
      }

      // Optional per-broker daily trade & consecutive loss caps (OFF / unlimited by default; toggled in Settings / Bots)
      if (botLimits.enforceMaxDailyTrades || botLimits.enforceConsecutiveLossPause) {
        const iqMaxDaily = Number(settings?.max_daily_trades ?? 8);
        const iqConsecLimit = Number(settings?.consecutive_loss_pause ?? 3);
        const startOfDayIso = new Date(
          Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())
        ).toISOString();
        let iqTradesQuery = adminSb
          .from("trade_history")
          .select("status,realized_pnl,opened_at")
          .eq("user_id", userId)
          .eq("origin", "TRADING_BOT")
          .gte("opened_at", startOfDayIso)
          .order("opened_at", { ascending: false })
          .limit(50);
        if (activeBroker?.id) {
          iqTradesQuery = iqTradesQuery.eq("broker_account_id", activeBroker.id);
        } else {
          iqTradesQuery = iqTradesQuery.eq("broker_type", "IQ_OPTION");
        }
        const { data: todayIqTrades } = await iqTradesQuery;
        if (botLimits.enforceMaxDailyTrades && iqMaxDaily > 0 && (todayIqTrades || []).length >= iqMaxDaily) {
          report.skipped.push(`Max daily bot trades (${iqMaxDaily}) reached today on IQ Option.`);
          return report;
        }
        if (
          botLimits.enforceConsecutiveLossPause &&
          iqConsecLimit > 0 &&
          todayIqTrades &&
          todayIqTrades.length >= iqConsecLimit
        ) {
          const recentClosed = todayIqTrades.filter((t) => t.status === "CLOSED").slice(0, iqConsecLimit);
          if (recentClosed.length >= iqConsecLimit && recentClosed.every((t) => Number(t.realized_pnl || 0) < 0)) {
            report.skipped.push(`Consecutive loss pause triggered (${iqConsecLimit} losses today on IQ Option).`);
            return report;
          }
        }
      }

      const iqOpenSymbols = new Set(iqRemainingOpen.map((p) => p.symbol));
      const iqRecentSymbols = new Set((recentApprovals || []).map((r) => String(r.symbol).toUpperCase()));
      const trackedOpenIq = [...iqRemainingOpen];
      let iqOpenCount = iqRemainingOpen.length;
      const iqMaxOpenPos = portfolioSplit.enabled
        ? portfolioSplit.maxConcurrentSplits
        : !botLimits.enforceMaxOpenPositions
        ? Number.POSITIVE_INFINITY
        : Number(settings?.max_open_positions ?? 4);
      const iqMaxExecThisTick = portfolioSplit.enabled
        ? Math.max(0, portfolioSplit.maxConcurrentSplits - iqOpenCount)
        : !botLimits.enforceMaxOpenPositions
        ? 4
        : 3;

      const fxDispatch =
        fxBotCfg.dispatchMode && fxBotCfg.dispatchMode !== "inherit" ? fxBotCfg.dispatchMode : globalMode;

      // 3A) Forex AI Alpha Bot (26-feature 4H calibrated model across 9 G10 FX pairs)
      let fxSessionOpen = true;
      const refPrices: Record<string, number> = {};
      if (fxBotState !== "paused") {
        const fxCandleEntries = await Promise.all(
          FOREX_AI_PAIRS.map(async (sym): Promise<[string, CandleBar[]]> => {
            try {
              const { bars } = await fetchBrokerCandles(sym, "60", 240, "deriv");
              return [sym, bars];
            } catch {
              return [sym, []];
            }
          })
        );
        const bars1hBySymbol: Record<string, CandleBar[]> = {};
        for (const [sym, bars] of fxCandleEntries) {
          bars1hBySymbol[sym] = bars;
          if (bars.length > 0) refPrices[sym] = bars[bars.length - 1].close;
        }

        const fxEval = evaluateForexAiUniverse({
          bars1hBySymbol,
          usePeak30Mode: false, // 30% app capture NEVER biases or switches Forex AI prediction heads
          macroEvents,
          newsWindowMins,
        });
        report.scanned += FOREX_AI_PAIRS.length;
        fxSessionOpen = fxEval.session.tradable;

        if (!fxEval.session.tradable) {
          report.skipped.push(
            `${fxEval.session.reason || `FX session closed (${fxEval.session.sessionTag})`} — scanning 24/7 IQ Crypto & CFDs instead`
          );
        } else {
          for (const blockedFx of fxEval.signals) {
            if (!blockedFx.approved && blockedFx.reason.startsWith("Macro News Blackout")) {
              report.skipped.push(`${blockedFx.symbol}: ${blockedFx.reason.split(" · ")[0]}`);
            }
          }
          const approvedFx = fxEval.signals.filter(
            (s) =>
              s.approved &&
              !iqOpenSymbols.has(s.symbol) &&
              (options.forceExecuteSplit || !iqRecentSymbols.has(s.symbol))
          );
          const iqFxSplitPlan = portfolioSplit.enabled
            ? computeSplitBudgetPlan({
                equity: iqEquity,
                openPositions: trackedOpenIq,
                candidateCount: Math.max(1, approvedFx.length),
                config: portfolioSplit,
                maxOpenPositionsSetting: iqMaxOpenPos,
                maxRiskUsdCapPerTrade: maxRiskUsdCap,
              })
            : null;
          let remainingFxRisk = iqFxSplitPlan ? iqFxSplitPlan.remainingRiskUsd : Number.POSITIVE_INFINITY;

          for (const sig of approvedFx) {
            if (iqOpenCount >= iqMaxOpenPos || report.executed.length >= iqMaxExecThisTick) break;
            const wl = wlMap.get(sig.symbol);
            const effMode =
              wl?.routing_mode && wl.routing_mode !== "inherit" ? wl.routing_mode : fxDispatch;
            if (effMode === "muted" || effMode === "notify_only") continue;

            // Always-on 8-Currency-Leg USD Guard (never allows 4x stacked Long-USD bets into news)
            const legCheck = checkFxCurrencyLegGuard(trackedOpenIq, sig.symbol, sig.side);
            if (!legCheck.allowed) {
              report.skipped.push(legCheck.reason || `${sig.symbol}: currency-leg cap reached`);
              continue;
            }

            const shouldExec =
              fxBotState === "active" &&
              botPermAllowed &&
              (effMode === "auto" || (Boolean(options.forceExecuteSplit) && portfolioSplit.enabled));

            if (shouldExec && iqSnap.balanceId) {
              const fallbackRiskUsd = Math.min(
                iqEquity * (Math.min(3, Math.max(0.1, Number(settings?.default_risk_pct || 0.5))) / 100),
                maxRiskUsdCap
              );
              const splitRiskUsd =
                portfolioSplit.enabled && iqFxSplitPlan
                  ? Math.min(iqFxSplitPlan.perTradeRiskUsd, remainingFxRisk, maxRiskUsdCap)
                  : fallbackRiskUsd;
              const perTradeRiskUsd = portfolioSplit.enabled
                ? splitRiskUsd >= 5
                  ? splitRiskUsd
                  : 0
                : fallbackRiskUsd;
              if (perTradeRiskUsd < 5) {
                report.skipped.push(`Shared FX risk pool exhausted ($${remainingFxRisk.toFixed(0)} remaining)`);
                break;
              }

              const fxCouncil = await evaluateApexCouncilForExecution({
                symbol: sig.symbol,
                side: sig.side,
                setupName: sig.engineName,
                entryPrice: sig.entryPrice,
                stopLoss: sig.slPrice,
                takeProfit: sig.tpPrice,
                technicalScore: sig.assurancePct,
                bars: bars1hBySymbol[sig.symbol] || [],
                htf1hBias: "NEUTRAL",
                htf4hBias: "NEUTRAL",
                macroEvents,
                newsWindowMins,
                toggles: apexToggles,
                isForexAiOverride: true,
              });
              if (fxCouncil.verdict !== "APPROVED") {
                report.skipped.push(`${sig.symbol}: ${fxCouncil.reason}`);
                continue;
              }
              const scaledFxRiskUsd = scaleCouncilRisk(perTradeRiskUsd, fxCouncil.sizeMultiplier);

              const pipValue = computeFxPipValueUsd(sig.symbol, sig.entryPrice, refPrices);
              const placed = await openIqOptionOrder({
                token: iqToken,
                env: iqEnv,
                gateway: "marginal-forex",
                balanceId: Number(iqSnap.balanceId),
                accountEquityUsd: iqEquity,
                symbol: sig.symbol,
                side: sig.side,
                riskUsd: scaledFxRiskUsd,
                entryPrice: sig.entryPrice,
                slPrice: sig.slPrice,
                tpPrice: sig.tpPrice,
                pipValuePerLotUsd: pipValue,
                requestedLeverage: Math.max(50, Number(settings?.default_leverage || 50)),
              });

              if (placed.ok) {
                iqOpenCount++;
                iqOpenSymbols.add(sig.symbol);
                iqRecentSymbols.add(sig.symbol);
                trackedOpenIq.push({
                  symbol: sig.symbol,
                  side: sig.side,
                  size: placed.lots || 0.01,
                  entryPrice: sig.entryPrice,
                  markPrice: sig.entryPrice,
                  unrealisedPnl: 0,
                  stopLoss: sig.slPrice,
                  takeProfit: sig.tpPrice,
                });
                remainingFxRisk = Math.max(0, remainingFxRisk - scaledFxRiskUsd);
                report.executed.push({
                  symbol: sig.symbol,
                  side: sig.side,
                  qty: String(placed.lots || 0.01),
                  setup: sig.engineName,
                  confidence: fxCouncil.apexScore,
                  riskUsd: Number(scaledFxRiskUsd.toFixed(2)),
                });
                await Promise.all([
                  adminSb.from("trade_approvals").insert({
                    user_id: userId,
                    symbol: sig.symbol,
                    side: sig.side,
                    strategy_name: sig.engineName,
                    timeframe: "4h",
                    entry_price: sig.entryPrice,
                    sl_price: sig.slPrice,
                    tp_price: sig.tpPrice,
                    risk_pct: iqEquity > 0 ? scaledFxRiskUsd / iqEquity : 0.005,
                    ai_confidence: fxCouncil.apexScore,
                    reason: `${fxCouncil.councilBadge} · ${sig.reason}`,
                    status: "executed",
                    execution_venue: "IQ Option",
                    execution_order_id: placed.orderId || null,
                  }),
                  adminSb.from("trade_history").insert({
                    user_id: userId,
                    broker_account_id: activeBroker?.id || null,
                    broker_label: "IQ Option",
                    broker_type: "IQ_OPTION",
                    broker_order_id: placed.orderId || null,
                    symbol: sig.symbol,
                    side: sig.side,
                    status: "OPEN",
                    origin: "TRADING_BOT",
                    strategy_name: sig.engineName,
                    qty: placed.lots || 0.01,
                    entry_price: sig.entryPrice,
                    sl_price: sig.slPrice,
                    tp_price: sig.tpPrice,
                    ai_confidence: sig.assurancePct,
                    notes: sig.reason,
                  }),
                ]);
              } else {
                report.skipped.push(`${sig.symbol} (IQ FX): ${placed.error}`);
              }
            } else if ((fxBotState === "monitor" || effMode === "approve") && report.queued.length < 3) {
              iqRecentSymbols.add(sig.symbol);
              await adminSb.from("trade_approvals").insert({
                user_id: userId,
                symbol: sig.symbol,
                side: sig.side,
                strategy_name: sig.engineName,
                timeframe: "4h",
                entry_price: sig.entryPrice,
                sl_price: sig.slPrice,
                tp_price: sig.tpPrice,
                risk_pct: Number(settings?.default_risk_pct || 0.5) / 100,
                ai_confidence: sig.assurancePct,
                reason: sig.reason,
                status: "pending",
                execution_venue: "IQ Option",
              });
              report.queued.push({
                symbol: sig.symbol,
                side: sig.side,
                setup: sig.engineName,
                confidence: sig.assurancePct,
              });
            }
          }
        }
      }

      // 3B) All Other Independent Bots (Crypto Perps Momentum, Gold & FX Smart-Money, VWAP & Range Reversion)
      //     Scan IQ Option's 24/7 Crypto, Metals/Indices, and intraday FX instruments seamlessly!
      const IQ_REV_STRATS = new Set([
        "vwap_mean_reversion",
        "keltner_reversion",
        "rsi_divergence_reversal",
        "orderflow_funding_fade",
      ]);
      const IQ_SMC_STRATS = new Set([
        "smc_sweep",
        "fvg_mitigation_entry",
        "bos_retest",
        "order_block_reclaim",
        "london_ny_killzone_orb",
        "asia_range_sweep",
      ]);
      const iqBaseEnabled =
        Array.isArray(botStates._enabledStrategies) && botStates._enabledStrategies.length
          ? botStates._enabledStrategies.map(String)
          : STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id);
      const iqEnabledStrategies = iqBaseEnabled.filter((sid) => {
        if (IQ_REV_STRATS.has(sid)) return iqRevBot.state !== "paused";
        if (IQ_SMC_STRATS.has(sid)) return iqGoldBot.state !== "paused" || iqCryptoBot.state !== "paused";
        return iqCryptoBot.state !== "paused";
      });

      const iqMultiUniverse: string[] = [];
      if (iqCryptoBot.state !== "paused" || iqRevBot.state !== "paused") {
        iqMultiUniverse.push(
          "BTCUSDT",
          "ETHUSDT",
          "SOLUSDT",
          "XRPUSDT",
          "ADAUSDT",
          "DOGEUSDT",
          "AVAXUSDT",
          "LINKUSDT",
          "LTCUSDT"
        );
      }
      if (iqGoldBot.state !== "paused") {
        iqMultiUniverse.push("XAUUSD", "XAGUSD", "NAS100", "US30", "SPX500");
        // Only let Gold/FX SMC scan raw intraday FX pairs if the dedicated Forex AI Alpha bot is paused
        if (fxSessionOpen && fxBotState === "paused") {
          iqMultiUniverse.push("EURUSD", "GBPUSD", "USDJPY", "AUDUSD");
        }
      }

      const uniqueIqUniverse = Array.from(new Set(iqMultiUniverse)).filter(
        (sym) => !iqOpenSymbols.has(sym)
      );

      if (uniqueIqUniverse.length > 0 && iqEnabledStrategies.length > 0 && iqOpenCount < iqMaxOpenPos) {
        const iqMtfScan = await scanUniverseWithMtf({
          universe: uniqueIqUniverse,
          feedSource: "auto",
          targetRR,
          enabledStrategyIds: iqEnabledStrategies,
          customRules: (customRules || []) as CustomRuleInput[],
          macroEvents,
          newsWindowMins,
          refPrices,
          apexToggles,
        });
        const iqScanTf: "15" | "60" = iqMtfScan.tfUsed;
        report.scanned += uniqueIqUniverse.length;
        for (const n of iqMtfScan.newsBlockedNotes.slice(0, 4)) {
          report.skipped.push(n);
        }

        const iqApproved = iqMtfScan.signals.filter(
          (s) =>
            s.verdict === "APPROVED" &&
            (s.side === "BUY" || s.side === "SELL") &&
            !iqOpenSymbols.has(s.symbol) &&
            (options.forceExecuteSplit || !iqRecentSymbols.has(s.symbol))
        );

        const iqSplitPlan = portfolioSplit.enabled
          ? computeSplitBudgetPlan({
              equity: iqEquity,
              openPositions: trackedOpenIq,
              candidateCount: Math.max(1, iqApproved.length),
              config: portfolioSplit,
              maxOpenPositionsSetting: iqMaxOpenPos,
              maxRiskUsdCapPerTrade: maxRiskUsdCap,
            })
          : null;
        let remainingSplitRisk = iqSplitPlan ? iqSplitPlan.remainingRiskUsd : Number.POSITIVE_INFINITY;
        let iqCryptoBuyThisTick = 0;
        let iqCryptoSellThisTick = 0;
        let iqBtcShield: "BULL_SHOCK" | "BEAR_SHOCK" | "NEUTRAL" = "NEUTRAL";
        try {
          const { bars: btcBars } = await fetchBrokerCandles("BTCUSDT", "15", 20, "auto");
          iqBtcShield = evaluateBtcLeaderShield(btcBars);
        } catch {}

        for (const sig of iqApproved) {
          if (iqOpenCount >= iqMaxOpenPos || report.executed.length >= iqMaxExecThisTick) break;
          const gw = resolveIqOptionGateway(sig.symbol);
          if (gw === "marginal-crypto" && sig.symbol !== "BTCUSDT") {
            if (iqBtcShield === "BULL_SHOCK" && sig.side === "SELL") {
              report.skipped.push(`${sig.symbol}: BTC bullish impulse shield blocked counter-trend short`);
              continue;
            }
            if (iqBtcShield === "BEAR_SHOCK" && sig.side === "BUY") {
              report.skipped.push(`${sig.symbol}: BTC bearish flush shield blocked counter-trend long`);
              continue;
            }
          }
          if (gw === "marginal-crypto") {
            if (sig.side === "BUY" && iqCryptoBuyThisTick >= 2) {
              report.skipped.push(`${sig.symbol}: same-cycle correlated crypto BUY cap (2) reached`);
              continue;
            }
            if (sig.side === "SELL" && iqCryptoSellThisTick >= 2) {
              report.skipped.push(`${sig.symbol}: same-cycle correlated crypto SELL cap (2) reached`);
              continue;
            }
          }
          const ownerBot = IQ_REV_STRATS.has(sig.strategyId)
            ? iqRevBot
            : gw !== "marginal-crypto"
            ? iqGoldBot
            : iqCryptoBot.state !== "paused"
            ? iqCryptoBot
            : iqGoldBot;

          if (ownerBot.state === "paused") continue;

          const wl = wlMap.get(sig.symbol);
          const botMode =
            ownerBot.dispatchMode && ownerBot.dispatchMode !== "inherit"
              ? ownerBot.dispatchMode
              : globalMode;
          const effMode =
            wl?.routing_mode && wl.routing_mode !== "inherit" ? wl.routing_mode : botMode;
          if (effMode === "muted" || effMode === "notify_only") continue;

          if (gw === "marginal-forex") {
            const legCheck = checkFxCurrencyLegGuard(trackedOpenIq, sig.symbol, sig.side as "BUY" | "SELL");
            if (!legCheck.allowed) {
              report.skipped.push(legCheck.reason || `${sig.symbol}: currency-leg cap reached`);
              continue;
            }
          } else if (botLimits.enforceCorrelationGuard) {
            const clusterCheck = checkCorrelationClusterGuard(
              trackedOpenIq,
              sig.symbol,
              sig.side as "BUY" | "SELL"
            );
            if (!clusterCheck.allowed) {
              report.skipped.push(clusterCheck.reason || `${sig.symbol}: correlation cluster cap`);
              continue;
            }
          }

          const slPrice = wl?.custom_sl_price || sig.stopLoss;
          const tpPrice = wl?.custom_tp_price || sig.takeProfit;
          const shouldExec =
            ownerBot.state === "active" &&
            botPermAllowed &&
            (effMode === "auto" || (Boolean(options.forceExecuteSplit) && portfolioSplit.enabled));

          if (shouldExec && iqSnap.balanceId) {
            const fallbackRiskUsd = Math.min(
              iqEquity * (Math.min(3, Math.max(0.1, Number(settings?.default_risk_pct || 0.5))) / 100),
              maxRiskUsdCap
            );
            const splitRiskUsd =
              portfolioSplit.enabled && iqSplitPlan
                ? Math.min(iqSplitPlan.perTradeRiskUsd, remainingSplitRisk, maxRiskUsdCap)
                : fallbackRiskUsd;
            const perTradeRiskUsd = portfolioSplit.enabled
              ? splitRiskUsd >= 5
                ? splitRiskUsd
                : 0
              : fallbackRiskUsd;
            if (perTradeRiskUsd < 5) {
              report.skipped.push(`Shared risk pool exhausted ($${remainingSplitRisk.toFixed(0)} remaining)`);
              break;
            }

            const iqCouncil = await evaluateApexCouncilForExecution({
              symbol: sig.symbol,
              side: sig.side as "BUY" | "SELL",
              setupName: sig.setup,
              entryPrice: sig.entry,
              stopLoss: slPrice,
              takeProfit: tpPrice,
              technicalScore: sig.aiConfidence,
              bars: iqMtfScan.barsBySymbol[sig.symbol] || [],
              htf1hBias: sig.mtfAlignment?.htf1h || "NEUTRAL",
              htf4hBias: sig.mtfAlignment?.htf4h || "NEUTRAL",
              macroEvents,
              newsWindowMins,
              toggles: apexToggles,
            });
            if (iqCouncil.verdict !== "APPROVED") {
              report.skipped.push(`${sig.symbol}: ${iqCouncil.reason}`);
              continue;
            }
            const scaledIqRiskUsd = scaleCouncilRisk(perTradeRiskUsd, iqCouncil.sizeMultiplier);

            const pipVal = gw === "marginal-forex" ? computeFxPipValueUsd(sig.symbol, sig.entry, refPrices) : 10;
            const reqLev =
              gw === "marginal-forex"
                ? Math.max(50, Number(settings?.default_leverage || 50))
                : Math.min(20, Math.max(5, Number(settings?.default_leverage || 10)));

            const placed = await openIqOptionOrder({
              token: iqToken,
              env: iqEnv,
              gateway: gw,
              balanceId: Number(iqSnap.balanceId),
              accountEquityUsd: iqEquity,
              symbol: sig.symbol,
              side: sig.side as "BUY" | "SELL",
              riskUsd: scaledIqRiskUsd,
              entryPrice: sig.entry,
              slPrice,
              tpPrice,
              pipValuePerLotUsd: pipVal,
              requestedLeverage: reqLev,
            });

            if (placed.ok) {
              iqOpenCount++;
              if (gw === "marginal-crypto") {
                if (sig.side === "BUY") iqCryptoBuyThisTick++;
                else iqCryptoSellThisTick++;
              }
              iqOpenSymbols.add(sig.symbol);
              iqRecentSymbols.add(sig.symbol);
              trackedOpenIq.push({
                symbol: sig.symbol,
                side: sig.side as "BUY" | "SELL",
                size: placed.lots || 0.01,
                entryPrice: sig.entry,
                markPrice: sig.entry,
                unrealisedPnl: 0,
                stopLoss: slPrice,
                takeProfit: tpPrice,
              });
              remainingSplitRisk = Math.max(0, remainingSplitRisk - scaledIqRiskUsd);
              const slicePct = iqEquity > 0 ? (scaledIqRiskUsd / iqEquity) * 100 : 0;
              const note = portfolioSplit.enabled
                ? `${iqCouncil.councilBadge} · Shared ${portfolioSplit.totalRiskPct}% split (${slicePct.toFixed(2)}% slice · ${portfolioSplit.earlyProfitCapturePct}% peak TP capture) · ${sig.reason}`
                : `${iqCouncil.councilBadge} · ${sig.reason}`;
              report.executed.push({
                symbol: sig.symbol,
                side: sig.side,
                qty: String(placed.lots || 0.01),
                setup: sig.setup,
                confidence: iqCouncil.apexScore,
                riskUsd: Number(scaledIqRiskUsd.toFixed(2)),
              });
              await Promise.all([
                adminSb.from("trade_approvals").insert({
                  user_id: userId,
                  symbol: sig.symbol,
                  side: sig.side,
                  strategy_name: sig.setup,
                  timeframe: iqScanTf === "60" ? "1h" : "15m",
                  entry_price: sig.entry,
                  sl_price: slPrice,
                  tp_price: tpPrice,
                  risk_pct: iqEquity > 0 ? perTradeRiskUsd / iqEquity : 0.005,
                  ai_confidence: sig.aiConfidence,
                  reason: note,
                  status: "executed",
                  execution_venue: "IQ Option",
                  execution_order_id: placed.orderId || null,
                }),
                adminSb.from("trade_history").insert({
                  user_id: userId,
                  broker_account_id: activeBroker?.id || null,
                  broker_label: "IQ Option",
                  broker_type: "IQ_OPTION",
                  broker_order_id: placed.orderId || null,
                  symbol: sig.symbol,
                  side: sig.side,
                  status: "OPEN",
                  origin: "TRADING_BOT",
                  strategy_name: sig.setup,
                  qty: placed.lots || 0.01,
                  entry_price: sig.entry,
                  sl_price: slPrice,
                  tp_price: tpPrice,
                  ai_confidence: sig.aiConfidence,
                  notes: note,
                }),
              ]);
            } else {
              report.skipped.push(`${sig.symbol} (IQ Option): ${placed.error}`);
            }
          } else if ((ownerBot.state === "monitor" || effMode === "approve") && report.queued.length < 3) {
            iqRecentSymbols.add(sig.symbol);
            await adminSb.from("trade_approvals").insert({
              user_id: userId,
              symbol: sig.symbol,
              side: sig.side,
              strategy_name: sig.setup,
              timeframe: iqScanTf === "60" ? "1h" : "15m",
              entry_price: sig.entry,
              sl_price: slPrice,
              tp_price: tpPrice,
              risk_pct: Number(settings?.default_risk_pct || 0.5) / 100,
              ai_confidence: sig.aiConfidence,
              reason: sig.reason,
              status: "pending",
              execution_venue: "IQ Option",
            });
            report.queued.push({
              symbol: sig.symbol,
              side: sig.side,
              setup: sig.setup,
              confidence: sig.aiConfidence,
            });
          }
        }
      }
    } catch (err) {
      report.skipped.push(
        `IQ Option engine: ${err instanceof Error ? err.message : "sync error"}`
      );
    }
    return report;
  }

  // Universal Broker Cloud Engine: powers Binance, OKX, OANDA, Deriv, MT5/MT4, cTrader, TradeLocker, Bitget, KuCoin, Kraken, Paper Sandbox, etc.
  if (!creds) {
    if (!activeBroker?.id) {
      report.skipped.push("No active broker connected.");
      return report;
    }
    try {
      const uniBrokerTag = String(
        activeBroker.provider_tag || activeBroker.broker_type || "PAPER"
      ).toUpperCase();
      const decGeneric = activeBroker.encrypted_credentials
        ? decryptCredentials(activeBroker.encrypted_credentials)
        : null;
      const brokerSymbolMap =
        activeBroker.symbol_map && typeof activeBroker.symbol_map === "object"
          ? (activeBroker.symbol_map as Record<string, unknown>)
          : {};
      const uniSnap = await syncUniversalBrokerAccount({
        supabase: adminSb,
        userId,
        accountId: activeBroker.id,
        brokerType: activeBroker.broker_type,
        providerTag: uniBrokerTag,
        environment: activeBroker.environment || "DEMO",
        savedBalance: Number(activeBroker.balance || 0),
        symbolMap: brokerSymbolMap,
        creds: decGeneric,
      });

      const uniRolloverTz = String(settings?.rollover_tz || "UTC");
      const uniDdProfile = extractBrokerDrawdown(activeBroker.symbol_map);
      const uniDdEval = evaluateBrokerDailyDrawdown({
        profile: uniDdProfile,
        equity: uniSnap.totalEquity,
        walletBalance: uniSnap.walletBalance,
        dailyRealizedPnl: uniSnap.dailyRealizedPnl || 0,
        unrealisedPnl: uniSnap.unrealisedPnl || 0,
        rolloverTz: uniRolloverTz,
      });
      report.dailyLossUsd = uniDdEval.dailyLossUsd;
      report.dailyLossPct = uniDdEval.dailyLossPct;

      if (uniDdEval.autoReleased) {
        const releasedMap = mergeBrokerDrawdownIntoSymbolMap(activeBroker.symbol_map, {
          lockedTradingDay: null,
          lockedAt: null,
          lockedLossUsd: null,
          lockedLossPct: null,
        });
        await adminSb
          .from("broker_accounts")
          .update({ symbol_map: releasedMap, updated_at: new Date().toISOString() })
          .eq("id", activeBroker.id)
          .eq("user_id", userId);
      }

      const uniEquity = uniSnap.totalEquity > 0 ? uniSnap.totalEquity : uniSnap.walletBalance;
      const uniAutoBeR = computeEffectiveAutoBeR(
        Number(settings?.auto_be_trigger_r ?? 1.5),
        portfolioSplit,
        targetRR
      );
      const uniTrailingOn = Boolean(settings?.trailing_sl_enabled);
      const uniTrailingPct = Number(settings?.trailing_sl_pct ?? 0.8) / 100;
      const uniRemainingOpen: MonitoredPosition[] = [];

      // 1) ALWAYS manage open positions first across this broker (30% Profit Capture, Auto-BE, Pre-News BE Defense, Trailing SL)
      //    even when daily drawdown lock is active (daily drawdown ONLY blocks NEW entries!)
      for (const p of uniSnap.positions || []) {
        let closedEarly = false;
        const sym = p.symbol.toUpperCase();
        const uniPosNews = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins);
        const monPos: MonitoredPosition = {
          symbol: sym,
          side: p.side,
          size: p.size,
          contractUnits: p.contractUnits,
          entryPrice: p.entryPrice,
          markPrice: p.markPrice,
          unrealisedPnl: p.unrealisedPnl,
          estFeeUsd: p.estFeeUsd,
          stopLoss: p.stopLoss || 0,
          takeProfit: p.takeProfit || 0,
        };

        if (portfolioSplit.enabled) {
          const evalRes = evaluatePeakProfitCapture(
            monPos,
            portfolioSplit,
            dbTpBySymbol.get(sym),
            targetRR
          );
          if (evalRes.shouldCaptureProfit) {
            const closed = await closeUniversalBrokerPositions({
              supabase: adminSb,
              userId,
              accountId: activeBroker.id,
              brokerType: uniBrokerTag,
              positionId: p.id,
              closeNote: evalRes.reason,
            });
            if (closed.closedCount > 0) {
              closedEarly = true;
              report.capturedProfits.push({
                symbol: sym,
                side: p.side,
                pnlUsd: p.unrealisedPnl,
                peakProgressPct: evalRes.peakProgressPct,
              });
              report.managedPositions.push(
                `${sym}: captured +$${p.unrealisedPnl.toFixed(2)} at ${evalRes.peakProgressPct}% of peak TP`
              );
            }
          }
        }

        if (!closedEarly) {
          uniRemainingOpen.push(monPos);
          if (p.entryPrice > 0 && p.markPrice > 0 && p.stopLoss > 0) {
            const slDist = Math.abs(p.entryPrice - p.stopLoss);
            const profitMove = p.side === "BUY" ? p.markPrice - p.entryPrice : p.entryPrice - p.markPrice;
            const rMult = slDist > 0 ? profitMove / slDist : 0;
            const feeOffset =
              p.estFeeUsd > 0 && p.contractUnits > 0 ? p.estFeeUsd / p.contractUnits : p.entryPrice * 0.0006;
            const bePx = p.side === "BUY" ? p.entryPrice + feeOffset : p.entryPrice - feeOffset;
            const alreadyBe = p.side === "BUY" ? p.stopLoss >= bePx : p.stopLoss <= bePx;
            let bestSl = p.stopLoss;
            if (uniAutoBeR > 0 && rMult >= uniAutoBeR && !alreadyBe) bestSl = bePx;
            else if (uniPosNews.preNewsDefense && p.unrealisedPnl > 0 && rMult >= 0.25 && !alreadyBe) {
              bestSl = bePx;
            }
            if (uniTrailingOn && rMult >= 1.0) {
              const trail = p.side === "BUY" ? p.markPrice * (1 - uniTrailingPct) : p.markPrice * (1 + uniTrailingPct);
              if (p.side === "BUY" ? trail > bestSl : trail < bestSl) bestSl = trail;
            }
            if (bestSl !== p.stopLoss) {
              await modifyUniversalBrokerStops({
                supabase: adminSb,
                userId,
                accountId: activeBroker.id,
                positionId: p.id,
                symbol: sym,
                stopLoss: Number(bestSl.toFixed(5)),
              });
              report.managedPositions.push(`${sym}: updated SL to ${bestSl.toFixed(4)}`);
            }
          }
        }
      }

      if (uniDdEval.isLockedToday) {
        report.haltedByDailyDrawdown = true;
        report.skipped.push(
          `${activeBroker.label} daily drawdown limit hit (-$${uniDdEval.dailyLossUsd.toFixed(2)} / -${uniDdEval.dailyLossPct.toFixed(2)}%). New entries halted until next trading day (${uniDdEval.resetsInLabel}).`
        );
        if (uniDdProfile.lockedTradingDay !== uniDdEval.todayKey) {
          const lockedMap = mergeBrokerDrawdownIntoSymbolMap(activeBroker.symbol_map, {
            lockedTradingDay: uniDdEval.todayKey,
            lockedAt: new Date().toISOString(),
            lockedLossUsd: uniDdEval.dailyLossUsd,
            lockedLossPct: uniDdEval.dailyLossPct,
          });
          await adminSb
            .from("broker_accounts")
            .update({ symbol_map: lockedMap, updated_at: new Date().toISOString() })
            .eq("id", activeBroker.id)
            .eq("user_id", userId);
        }
        return report;
      }

      // 2) Scan universe appropriate to this broker's accounting / asset classes
      const isCrossFxBroker = getBrokerAccountingStyle(activeBroker.broker_type, uniBrokerTag) === "CROSS_MARGIN_FX";
      const uniCryptoBot = (botStates.crypto_momentum as { state?: string; dispatchMode?: string } | undefined) || {
        state: "active",
        dispatchMode: "inherit",
      };
      const uniGoldBot = (botStates.gold_fx_smc as { state?: string; dispatchMode?: string } | undefined) || {
        state: "active",
        dispatchMode: "inherit",
      };
      const uniRevBot = (botStates.mean_reversion_guard as { state?: string; dispatchMode?: string } | undefined) || {
        state: "paused",
        dispatchMode: "inherit",
      };
      const uniFxBot = (botStates.forex_ai_alpha as { state?: string; dispatchMode?: string } | undefined) || {
        state: "active",
        dispatchMode: "inherit",
      };

      const uniEnabledStrats =
        Array.isArray(botStates._enabledStrategies) && botStates._enabledStrategies.length
          ? botStates._enabledStrategies.map(String)
          : STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id);

      const uniUniverse: string[] = [];
      if (uniCryptoBot.state !== "paused" || uniRevBot.state !== "paused") {
        uniUniverse.push(
          "BTCUSDT",
          "ETHUSDT",
          "SOLUSDT",
          "BNBUSDT",
          "XRPUSDT",
          "ADAUSDT",
          "AVAXUSDT",
          "LINKUSDT",
          "DOGEUSDT",
          "LTCUSDT"
        );
      }
      if (uniGoldBot.state !== "paused" || uniFxBot.state !== "paused") {
        if (isCrossFxBroker) {
          uniUniverse.push("XAUUSD", "XAGUSD", "EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "NAS100", "US30");
        } else {
          uniUniverse.push("XAUTUSDT");
        }
      }

      const uniOpenSyms = new Set(uniRemainingOpen.map((p) => p.symbol));
      const uniRecentSyms = new Set((recentApprovals || []).map((r) => String(r.symbol).toUpperCase()));
      const filteredUniUniverse = Array.from(new Set(uniUniverse)).filter((s) => !uniOpenSyms.has(s));

      const uniMtfScan = await scanUniverseWithMtf({
        universe: filteredUniUniverse,
        feedSource: "auto",
        targetRR,
        enabledStrategyIds: uniEnabledStrats,
        customRules: (customRules || []) as CustomRuleInput[],
        macroEvents,
        newsWindowMins,
        apexToggles,
      });
      const uniScanResults = uniMtfScan.signals;
      let uniBtcBars: CandleBar[] = uniMtfScan.btcBars;
      for (const n of uniMtfScan.newsBlockedNotes.slice(0, 4)) {
        report.skipped.push(n);
      }
      report.scanned = filteredUniUniverse.length;
      if (uniBtcBars.length === 0) {
        try {
          const { bars } = await fetchBrokerCandles("BTCUSDT", "15", 20, "auto");
          uniBtcBars = bars;
        } catch {}
      }
      const uniBtcShield = evaluateBtcLeaderShield(uniBtcBars);

      const uniApproved = uniScanResults
        .filter(
          (s): s is NonNullable<typeof s> =>
            s !== null &&
            s.verdict === "APPROVED" &&
            s.side !== "NEUTRAL" &&
            !uniOpenSyms.has(s.symbol) &&
            (options.forceExecuteSplit || !uniRecentSyms.has(s.symbol))
        )
        .sort((a, b) => b.aiConfidence - a.aiConfidence);

      const uniMaxOpen = portfolioSplit.enabled
        ? portfolioSplit.maxConcurrentSplits
        : !botLimits.enforceMaxOpenPositions
        ? Number.POSITIVE_INFINITY
        : Number(settings?.max_open_positions ?? 4);
      const uniSplitPlan = portfolioSplit.enabled
        ? computeSplitBudgetPlan({
            equity: uniEquity,
            openPositions: uniRemainingOpen,
            candidateCount: Math.max(1, uniApproved.length),
            config: portfolioSplit,
            maxOpenPositionsSetting: uniMaxOpen,
            maxRiskUsdCapPerTrade: maxRiskUsdCap,
          })
        : null;
      let uniRemainingPoolUsd = uniSplitPlan ? uniSplitPlan.remainingRiskUsd : Number.POSITIVE_INFINITY;
      let uniOpenCount = uniRemainingOpen.length;
      let uniCryptoBuyTick = 0;
      let uniCryptoSellTick = 0;

      for (const sig of uniApproved) {
        if (uniOpenCount >= uniMaxOpen) break;
        if (portfolioSplit.enabled && uniRemainingPoolUsd < 5) {
          report.skipped.push(`Shared ${portfolioSplit.totalRiskPct}% risk pool fully allocated`);
          break;
        }

        const isCrypto = sig.symbol.endsWith("USDT") && !sig.symbol.startsWith("XAU");
        if (isCrypto && sig.symbol !== "BTCUSDT") {
          if (uniBtcShield === "BULL_SHOCK" && sig.side === "SELL") {
            report.skipped.push(`${sig.symbol}: BTC bullish impulse shield blocked counter-trend short`);
            continue;
          }
          if (uniBtcShield === "BEAR_SHOCK" && sig.side === "BUY") {
            report.skipped.push(`${sig.symbol}: BTC bearish flush shield blocked counter-trend long`);
            continue;
          }
        }
        if (isCrypto) {
          if (sig.side === "BUY" && uniCryptoBuyTick >= 2) continue;
          if (sig.side === "SELL" && uniCryptoSellTick >= 2) continue;
          const sameSideOpen = uniRemainingOpen.filter(
            (p) => p.symbol.endsWith("USDT") && !p.symbol.startsWith("XAU") && p.side === sig.side
          ).length;
          if (sameSideOpen >= 3) continue;
        }

        const isFx = !sig.symbol.endsWith("USDT") && !sig.symbol.startsWith("XAU") && !sig.symbol.startsWith("XAG");
        if (isFx) {
          const legCheck = checkFxCurrencyLegGuard(uniRemainingOpen, sig.symbol, sig.side as "BUY" | "SELL");
          if (!legCheck.allowed) {
            report.skipped.push(legCheck.reason || `${sig.symbol}: currency-leg cap`);
            continue;
          }
        } else if (botLimits.enforceCorrelationGuard) {
          const check = checkCorrelationClusterGuard(uniRemainingOpen, sig.symbol, sig.side as "BUY" | "SELL");
          if (!check.allowed) {
            report.skipped.push(check.reason || `${sig.symbol}: correlation guard`);
            continue;
          }
        }

        const wl = wlMap.get(sig.symbol);
        const effMode = wl?.routing_mode && wl.routing_mode !== "inherit" ? wl.routing_mode : globalMode;
        if (effMode === "muted" || effMode === "notify_only") continue;

        const slPx = wl?.custom_sl_price || sig.stopLoss;
        const tpPx = wl?.custom_tp_price || sig.takeProfit;
        const shouldExec =
          botPermAllowed &&
          (effMode === "auto" || (Boolean(options.forceExecuteSplit) && portfolioSplit.enabled));

        if (shouldExec) {
          const fallbackRisk = Math.min(
            uniEquity * (Math.min(3, Math.max(0.1, Number(settings?.default_risk_pct || 0.5))) / 100),
            maxRiskUsdCap
          );
          const perTradeRisk = portfolioSplit.enabled
            ? uniSplitPlan && uniSplitPlan.perTradeRiskUsd >= 5
              ? Math.min(uniSplitPlan.perTradeRiskUsd, uniRemainingPoolUsd, maxRiskUsdCap)
              : 0
            : fallbackRisk;
          if (perTradeRisk < 5) break;

          const uniCouncil = await evaluateApexCouncilForExecution({
            symbol: sig.symbol,
            side: sig.side as "BUY" | "SELL",
            setupName: sig.setup,
            entryPrice: sig.entry,
            stopLoss: slPx,
            takeProfit: tpPx,
            technicalScore: sig.aiConfidence,
            bars: uniMtfScan.barsBySymbol[sig.symbol] || [],
            htf1hBias: sig.mtfAlignment?.htf1h || "NEUTRAL",
            htf4hBias: sig.mtfAlignment?.htf4h || "NEUTRAL",
            macroEvents,
            newsWindowMins,
            toggles: apexToggles,
          });
          if (uniCouncil.verdict !== "APPROVED") {
            report.skipped.push(`${sig.symbol}: ${uniCouncil.reason}`);
            continue;
          }
          const scaledUniRisk = scaleCouncilRisk(perTradeRisk, uniCouncil.sizeMultiplier);

          const placed = await executeUniversalBrokerOrder({
            supabase: adminSb,
            userId,
            accountId: activeBroker.id,
            accountLabel: activeBroker.label,
            brokerType: uniBrokerTag,
            symbol: sig.symbol,
            side: sig.side as "BUY" | "SELL",
            riskUsd: scaledUniRisk,
            entryPrice: sig.entry,
            slPrice: slPx,
            tpPrice: tpPx,
            origin: "TRADING_BOT",
            strategyName: sig.setup,
            aiConfidence: uniCouncil.apexScore,
            notes: `${uniCouncil.councilBadge} · ${sig.reason}`,
          });
          if (placed.ok) {
            uniOpenCount++;
            uniOpenSyms.add(sig.symbol);
            uniRemainingPoolUsd = Math.max(0, uniRemainingPoolUsd - scaledUniRisk);
            if (isCrypto) {
              if (sig.side === "BUY") uniCryptoBuyTick++;
              else uniCryptoSellTick++;
            }
            report.executed.push({
              symbol: sig.symbol,
              side: sig.side,
              qty: String(placed.qty || 0.01),
              setup: sig.setup,
              confidence: sig.aiConfidence,
              riskUsd: Number(perTradeRisk.toFixed(2)),
            });
          }
        }
      }
    } catch (err) {
      report.skipped.push(
        `${activeBroker.label} engine: ${err instanceof Error ? err.message : "sync error"}`
      );
    }
    return report;
  }

  // 2. Sync live broker account & manage existing open positions (30% Peak Profit Capture, Auto-BE & Trailing SL)
  const snapshot = await syncBybitAccount(creds);
  const equity = snapshot.totalEquity > 0 ? snapshot.totalEquity : snapshot.usdtBalance;
  const openPositions = snapshot.positions || [];
  const remainingOpenPositions: MonitoredPosition[] = [];
  const openSymbols = new Set<string>();

  const autoBeR = computeEffectiveAutoBeR(
    Number(settings?.auto_be_trigger_r ?? 1.5),
    portfolioSplit,
    targetRR
  );
  const beFeeOffset = settings?.auto_be_include_fees !== false ? 0.0014 : 0;
  const trailingOn = Boolean(settings?.trailing_sl_enabled);
  const trailingPct = Number(settings?.trailing_sl_pct ?? 0.8) / 100;

  for (const pos of openPositions) {
    let closedEarly = false;
    try {
      const sym = pos.symbol.toUpperCase();
      const bybitPosNews = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins);
      // 2A) Early Peak-Profit Capture (default 30% of set Peak TP -> close in profit & recycle slot)
      if (portfolioSplit.enabled) {
        const evalRes = evaluatePeakProfitCapture(
          pos,
          portfolioSplit,
          dbTpBySymbol.get(sym),
          targetRR
        );
        if (evalRes.shouldCaptureProfit) {
          const { data: closeData } = await bybitPost(
            "/v5/order/create",
            {
              category: "linear",
              symbol: pos.symbol,
              side: pos.side === "BUY" ? "Sell" : "Buy",
              orderType: "Market",
              qty: String(pos.size),
              reduceOnly: true,
              timeInForce: "IOC",
            },
            creds
          );
          if (closeData.retCode === 0) {
            closedEarly = true;
            report.capturedProfits.push({
              symbol: pos.symbol,
              side: pos.side,
              pnlUsd: pos.unrealisedPnl,
              peakProgressPct: evalRes.peakProgressPct,
            });
            report.managedPositions.push(
              `${pos.symbol}: captured +$${pos.unrealisedPnl.toFixed(2)} at ${evalRes.peakProgressPct}% of peak TP`
            );
            let upd = adminSb
              .from("trade_history")
              .update({
                status: "CLOSED",
                exit_price: pos.markPrice,
                realized_pnl: pos.unrealisedPnl,
                closed_at: new Date().toISOString(),
                notes: evalRes.reason,
              })
              .eq("user_id", userId)
              .eq("broker_type", activeBroker?.broker_type || "BYBIT")
              .eq("symbol", sym)
              .eq("status", "OPEN");
            if (activeBroker?.id) upd = upd.eq("broker_account_id", activeBroker.id);
            await upd;
          }
        }
      }

      if (closedEarly) continue;

      const isLong = pos.side === "BUY";
      const stopDist = pos.stopLoss > 0 ? Math.abs(pos.entryPrice - pos.stopLoss) : pos.entryPrice * 0.008;
      const favorable = isLong ? pos.markPrice - pos.entryPrice : pos.entryPrice - pos.markPrice;
      const spec = await getBybitInstrumentSpec(pos.symbol, creds.environment);

      // 2B) Early Auto-Breakeven (+0.56R in 30% capture mode) + Pre-News BE Shield before High-Impact USD events
      let currentSl = pos.stopLoss;
      const hitNormalBe = autoBeR > 0 && stopDist > 0 && favorable >= stopDist * autoBeR;
      const hitPreNewsBe =
        bybitPosNews.preNewsDefense && pos.unrealisedPnl > 0 && stopDist > 0 && favorable >= stopDist * 0.25;
      if (hitNormalBe || hitPreNewsBe) {
        const targetBe = isLong
          ? pos.entryPrice * (1 + beFeeOffset)
          : pos.entryPrice * (1 - beFeeOffset);
        const needsBe =
          currentSl === 0 || (isLong ? currentSl < targetBe : currentSl > targetBe);
        if (needsBe) {
          const slStr = roundPriceToTick(targetBe, spec.tickSize);
          await bybitPost(
            "/v5/position/trading-stop",
            { category: "linear", symbol: pos.symbol, stopLoss: slStr, positionIdx: 0 },
            creds
          );
          currentSl = Number(slStr);
          report.managedPositions.push(
            hitPreNewsBe && !hitNormalBe
              ? `${pos.symbol}: Pre-News BE Shield moved SL to ${slStr}`
              : `${pos.symbol}: moved SL to Fee-Safe Breakeven (${slStr})`
          );
        }
      }

      // 2C) Optional Trailing Stop management (runs independently AFTER Auto-BE!)
      if (trailingOn && favorable > pos.entryPrice * trailingPct) {
        const trailSl = isLong
          ? pos.markPrice * (1 - trailingPct)
          : pos.markPrice * (1 + trailingPct);
        const improves =
          currentSl === 0 || (isLong ? trailSl > currentSl : trailSl < currentSl);
        if (improves) {
          const slStr = roundPriceToTick(trailSl, spec.tickSize);
          await bybitPost(
            "/v5/position/trading-stop",
            { category: "linear", symbol: pos.symbol, stopLoss: slStr, positionIdx: 0 },
            creds
          );
          report.managedPositions.push(`${pos.symbol}: trailed SL to ${slStr}`);
        }
      }
    } catch {}

    if (!closedEarly) {
      remainingOpenPositions.push(pos);
      openSymbols.add(pos.symbol.toUpperCase());
    }
  }

  // 3. Enforce PER-BROKER-ACCOUNT daily drawdown circuit breaker (auto-releases on next trading day!)
  const maxOpenPos = Number(settings?.max_open_positions ?? 4);
  const effectiveMaxOpenPos = portfolioSplit.enabled
    ? Math.max(maxOpenPos, portfolioSplit.maxConcurrentSplits)
    : maxOpenPos;
  const rolloverTz = String(settings?.rollover_tz || "UTC");
  const ddProfile = extractBrokerDrawdown(activeBroker?.symbol_map);
  const ddEval = evaluateBrokerDailyDrawdown({
    profile: ddProfile,
    equity,
    walletBalance: snapshot.walletBalance,
    dailyRealizedPnl: snapshot.dailyRealizedPnl || 0,
    unrealisedPnl: snapshot.unrealisedPnl,
    rolloverTz,
  });
  report.dailyLossUsd = ddEval.dailyLossUsd;
  report.dailyLossPct = ddEval.dailyLossPct;

  // If a prior trading day's lock has now expired, automatically release it on this broker account!
  if (ddEval.autoReleased && activeBroker?.id) {
    try {
      const releasedMap = mergeBrokerDrawdownIntoSymbolMap(activeBroker.symbol_map, {
        lockedTradingDay: null,
        lockedAt: null,
        lockedLossUsd: null,
        lockedLossPct: null,
      });
      await adminSb
        .from("broker_accounts")
        .update({ symbol_map: releasedMap, updated_at: new Date().toISOString() })
        .eq("id", activeBroker.id)
        .eq("user_id", userId);
    } catch {}
  }

  // Only halt THIS broker account when its own per-account daily drawdown protection is enabled & breached today
  if (ddEval.enabled && ddEval.isLockedToday) {
    report.haltedByDailyDrawdown = true;
    const haltReason = `${activeBroker?.label || "Account"} daily drawdown limit hit (-$${ddEval.dailyLossUsd.toFixed(2)} / -${ddEval.dailyLossPct.toFixed(2)}%). Bots halted for this account until next trading day (${ddEval.resetsInLabel}).`;
    report.skipped.push(haltReason);

    // Record the day-scoped lock strictly on THIS broker_accounts row (never locks other broker accounts!)
    if (activeBroker?.id && ddProfile.lockedTradingDay !== ddEval.todayKey) {
      try {
        const lockedMap = mergeBrokerDrawdownIntoSymbolMap(activeBroker.symbol_map, {
          lockedTradingDay: ddEval.todayKey,
          lockedAt: new Date().toISOString(),
          lockedLossUsd: ddEval.dailyLossUsd,
          lockedLossPct: ddEval.dailyLossPct,
        });
        await adminSb
          .from("broker_accounts")
          .update({ symbol_map: lockedMap, updated_at: new Date().toISOString() })
          .eq("id", activeBroker.id)
          .eq("user_id", userId);
      } catch {}
    }
    return report;
  }

  // 4. Scan live markets across all enabled strategies + user's custom rules
  const enabledStrategies = Array.isArray(botStates._enabledStrategies) && botStates._enabledStrategies.length
    ? botStates._enabledStrategies.map(String)
    : STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id);
  const feedSource = (
    typeof botStates._feedSource === "string" ? botStates._feedSource : "auto"
  ) as RequestedFeedSource;

  // Check per-bot states & enforce true per-bot routing (active / monitor / paused)
  const cryptoBot = (botStates.crypto_momentum as { state?: string; dispatchMode?: string } | undefined) || {
    state: "active",
    dispatchMode: "inherit",
  };
  const goldBot = (botStates.gold_fx_smc as { state?: string; dispatchMode?: string } | undefined) || {
    state: "active",
    dispatchMode: "inherit",
  };
  const revBot = (botStates.mean_reversion_guard as { state?: string; dispatchMode?: string } | undefined) || {
    state: "paused",
    dispatchMode: "inherit",
  };
  const allPaused =
    cryptoBot.state === "paused" &&
    goldBot.state === "paused" &&
    revBot.state === "paused";

  if (allPaused) {
    report.skipped.push("All bots are currently Paused.");
    return report;
  }

  // Optional max_daily_trades & consecutive_loss_pause (OFF / unlimited by default; toggled in Settings / Bots)
  if (botLimits.enforceMaxDailyTrades || botLimits.enforceConsecutiveLossPause) {
    const maxDailyTrades = Number(settings?.max_daily_trades ?? 8);
    const consecLossLimit = Number(settings?.consecutive_loss_pause ?? 3);
    const startOfDayIso = new Date(
      Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())
    ).toISOString();
    let todayTradesQuery = adminSb
      .from("trade_history")
      .select("status,realized_pnl,opened_at")
      .eq("user_id", userId)
      .eq("origin", "TRADING_BOT")
      .gte("opened_at", startOfDayIso)
      .order("opened_at", { ascending: false })
      .limit(50);
    if (activeBroker?.id) {
      todayTradesQuery = todayTradesQuery.eq("broker_account_id", activeBroker.id);
    }
    const { data: todayBotTrades } = await todayTradesQuery;

    const todayCount = (todayBotTrades || []).length;
    if (botLimits.enforceMaxDailyTrades && maxDailyTrades > 0 && todayCount >= maxDailyTrades) {
      report.skipped.push(`Max daily bot trades (${maxDailyTrades}) reached today.`);
      return report;
    }

    if (
      botLimits.enforceConsecutiveLossPause &&
      consecLossLimit > 0 &&
      todayBotTrades &&
      todayBotTrades.length >= consecLossLimit
    ) {
      const recentClosed = todayBotTrades.filter((t) => t.status === "CLOSED").slice(0, consecLossLimit);
      if (
        recentClosed.length >= consecLossLimit &&
        recentClosed.every((t) => Number(t.realized_pnl || 0) < 0)
      ) {
        report.skipped.push(
          `Consecutive loss pause triggered (${consecLossLimit} consecutive losses today).`
        );
        return report;
      }
    }
  }

  // Build active strategy allowlist strictly from non-paused bots
  const REV_STRATS = new Set([
    "vwap_mean_reversion",
    "keltner_reversion",
    "rsi_divergence_reversal",
    "orderflow_funding_fade",
  ]);
  const SMC_STRATS = new Set([
    "smc_sweep",
    "fvg_mitigation_entry",
    "bos_retest",
    "order_block_reclaim",
    "london_ny_killzone_orb",
    "asia_range_sweep",
  ]);
  const effectiveEnabledStrategies = enabledStrategies.filter((sid) => {
    if (REV_STRATS.has(sid)) return revBot.state !== "paused";
    if (SMC_STRATS.has(sid)) return goldBot.state !== "paused" || cryptoBot.state !== "paused";
    return cryptoBot.state !== "paused";
  });

  const resolveBotForSignal = (symbol: string, strategyId: string) => {
    if (REV_STRATS.has(strategyId)) return revBot;
    if (symbol.startsWith("XAU") || SMC_STRATS.has(strategyId)) {
      return symbol.startsWith("XAU") ? goldBot : cryptoBot.state !== "paused" ? cryptoBot : goldBot;
    }
    return cryptoBot;
  };

  const recentSymbols = new Set(
    (recentApprovals || []).map((r) => String(r.symbol).toUpperCase())
  );

  const scanUniverse = CLOUD_SCAN_UNIVERSE.filter((sym) => {
    if (sym.startsWith("XAU")) return goldBot.state !== "paused";
    return cryptoBot.state !== "paused" || revBot.state !== "paused";
  });

  const bybitMtfScan = await scanUniverseWithMtf({
    universe: scanUniverse,
    feedSource,
    targetRR,
    enabledStrategyIds: effectiveEnabledStrategies,
    customRules: (customRules || []) as CustomRuleInput[],
    macroEvents,
    newsWindowMins,
    apexToggles,
  });
  let btcBarsForShield: CandleBar[] = bybitMtfScan.btcBars;
  const scanResults = bybitMtfScan.signals;
  const scanTfUsed: "15" | "60" = bybitMtfScan.tfUsed;
  for (const n of bybitMtfScan.newsBlockedNotes.slice(0, 4)) {
    report.skipped.push(n);
  }
  void scanTfUsed;
  if (btcBarsForShield.length === 0) {
    try {
      const { bars } = await fetchBrokerCandles("BTCUSDT", "15", 20, feedSource);
      btcBarsForShield = bars;
    } catch {}
  }
  const btcLeaderShield = evaluateBtcLeaderShield(btcBarsForShield);

  const validSignals = scanResults
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.aiConfidence - a.aiConfidence);

  report.scanned = validSignals.length;
  let currentOpenCount = remainingOpenPositions.length;

  // Pre-compute eligible auto candidates so Shared Portfolio Risk (3%) splits cleanly across them
  const eligibleAutoCandidates = validSignals.filter((sig) => {
    if (sig.verdict !== "APPROVED" || sig.side === "NEUTRAL") return false;
    const wl = wlMap.get(sig.symbol);
    const rawRouting = wl?.routing_mode || "inherit";
    const effectiveMode = rawRouting === "inherit" ? globalMode : rawRouting;
    if (effectiveMode === "muted" || effectiveMode === "notify_only") return false;
    if (openSymbols.has(sig.symbol)) return false;
    if (!options.forceExecuteSplit && recentSymbols.has(sig.symbol)) return false;
    return effectiveMode === "auto" || (Boolean(options.forceExecuteSplit) && portfolioSplit.enabled);
  });

  const splitPlan = portfolioSplit.enabled
    ? computeSplitBudgetPlan({
        equity,
        openPositions: remainingOpenPositions,
        candidateCount: eligibleAutoCandidates.length,
        config: portfolioSplit,
        maxOpenPositionsSetting: maxOpenPos,
        maxRiskUsdCapPerTrade: maxRiskUsdCap,
      })
    : null;

  if (splitPlan) {
    report.portfolioSplit = {
      enabled: true,
      totalRiskPct: portfolioSplit.totalRiskPct,
      earlyProfitCapturePct: portfolioSplit.earlyProfitCapturePct,
      maxConcurrentSplits: portfolioSplit.maxConcurrentSplits,
      totalPortfolioRiskUsd: splitPlan.totalPortfolioRiskUsd,
      existingOpenRiskUsd: splitPlan.existingOpenRiskUsd,
      remainingRiskUsd: splitPlan.remainingRiskUsd,
      perTradeRiskUsd: splitPlan.perTradeRiskUsd,
    };
  }

  let remainingSplitRiskUsd = splitPlan ? splitPlan.remainingRiskUsd : Number.POSITIVE_INFINITY;
  const maxExecutionsThisTick = portfolioSplit.enabled
    ? Math.max(0, splitPlan?.targetSplitCount || 0)
    : !botLimits.enforceMaxOpenPositions
    ? 3
    : 2;

  let cryptoBuyExecThisTick = 0;
  let cryptoSellExecThisTick = 0;

  for (const sig of validSignals) {
    if (sig.verdict !== "APPROVED" || sig.side === "NEUTRAL") continue;

    const isAltCrypto = sig.symbol.endsWith("USDT") && !sig.symbol.startsWith("XAU") && sig.symbol !== "BTCUSDT";
    if (isAltCrypto) {
      if (btcLeaderShield === "BULL_SHOCK" && sig.side === "SELL") {
        report.skipped.push(`${sig.symbol}: BTC bullish impulse shield blocked counter-trend short`);
        continue;
      }
      if (btcLeaderShield === "BEAR_SHOCK" && sig.side === "BUY") {
        report.skipped.push(`${sig.symbol}: BTC bearish flush shield blocked counter-trend long`);
        continue;
      }
    }

    const isCryptoPair = sig.symbol.endsWith("USDT") && !sig.symbol.startsWith("XAU");
    if (isCryptoPair) {
      if (sig.side === "BUY" && cryptoBuyExecThisTick >= 2) {
        report.skipped.push(`${sig.symbol}: same-cycle correlated crypto BUY cap (2) reached`);
        continue;
      }
      if (sig.side === "SELL" && cryptoSellExecThisTick >= 2) {
        report.skipped.push(`${sig.symbol}: same-cycle correlated crypto SELL cap (2) reached`);
        continue;
      }
      const openSameSideCrypto = remainingOpenPositions.filter(
        (p) => p.symbol.endsWith("USDT") && !p.symbol.startsWith("XAU") && p.side === sig.side
      ).length;
      if (openSameSideCrypto >= 3) {
        report.skipped.push(
          `${sig.symbol}: directional beta cap (max 3 concurrent ${sig.side} crypto positions) reached`
        );
        continue;
      }
    }

    const ownerBot = resolveBotForSignal(sig.symbol, sig.strategyId);
    if (ownerBot.state === "paused") {
      report.skipped.push(`${sig.symbol}: owning bot is paused`);
      continue;
    }

    const botEffectiveMode =
      ownerBot.dispatchMode && ownerBot.dispatchMode !== "inherit"
        ? ownerBot.dispatchMode
        : globalMode;
    const wl = wlMap.get(sig.symbol);
    const rawRouting = wl?.routing_mode || "inherit";
    const effectiveMode = rawRouting === "inherit" ? botEffectiveMode : rawRouting;

    if (effectiveMode === "muted" || effectiveMode === "notify_only") continue;
    if (openSymbols.has(sig.symbol)) {
      report.skipped.push(`${sig.symbol}: already has open position`);
      continue;
    }
    if (!options.forceExecuteSplit && recentSymbols.has(sig.symbol)) {
      report.skipped.push(`${sig.symbol}: 35m cooldown active`);
      continue;
    }

    // Optional cross-asset correlation guard (OFF by default; toggle in Settings / Bots)
    if (botLimits.enforceCorrelationGuard) {
      const corrCheck = checkCorrelationClusterGuard(remainingOpenPositions, sig.symbol, sig.side);
      if (!corrCheck.allowed) {
        report.skipped.push(corrCheck.reason || `${sig.symbol}: correlation cluster cap reached`);
        continue;
      }
    }

    const slPrice = wl?.custom_sl_price || sig.stopLoss;
    const tpPrice = wl?.custom_tp_price || sig.takeProfit;
    const shouldAutoExecute =
      ownerBot.state === "active" &&
      (effectiveMode === "auto" || (Boolean(options.forceExecuteSplit) && portfolioSplit.enabled));

    if (shouldAutoExecute) {
      if (!botPermAllowed) {
        report.skipped.push(`${sig.symbol}: Bot Auto-Trade permission disabled on ${report.brokerLabel}`);
        continue;
      }
      if (
        (botLimits.enforceMaxOpenPositions || portfolioSplit.enabled) &&
        currentOpenCount >= (portfolioSplit.enabled ? portfolioSplit.maxConcurrentSplits : effectiveMaxOpenPos)
      ) {
        report.skipped.push(
          `Max concurrent positions (${portfolioSplit.enabled ? portfolioSplit.maxConcurrentSplits : effectiveMaxOpenPos}) reached`
        );
        break;
      }
      if (report.executed.length >= maxExecutionsThisTick) break;

      if (
        portfolioSplit.enabled &&
        (!splitPlan || splitPlan.perTradeRiskUsd < 5 || remainingSplitRiskUsd < 5)
      ) {
        report.skipped.push(
          `Shared ${portfolioSplit.totalRiskPct}% portfolio risk pool fully allocated ($${(splitPlan?.existingOpenRiskUsd || 0).toFixed(0)} / $${(splitPlan?.totalPortfolioRiskUsd || 0).toFixed(0)})`
        );
        break;
      }

      try {
        const spec = await getBybitInstrumentSpec(sig.symbol, creds.environment);
        // Live bid/ask spread guard honoring max_slippage_pct
        const maxSlipPct = Math.max(0.08, Number(settings?.max_slippage_pct ?? 0.15));
        const liveSpreadPct =
          spec.lastPrice > 0 && spec.ask1Price > spec.bid1Price
            ? ((spec.ask1Price - spec.bid1Price) / spec.lastPrice) * 100
            : 0;
        if (liveSpreadPct > maxSlipPct) {
          report.skipped.push(
            `${sig.symbol}: live spread ${liveSpreadPct.toFixed(3)}% exceeds max slippage cap (${maxSlipPct}%)`
          );
          continue;
        }
        const bybitCouncil = await evaluateApexCouncilForExecution({
          symbol: sig.symbol,
          side: sig.side as "BUY" | "SELL",
          setupName: sig.setup,
          entryPrice: spec.lastPrice,
          stopLoss: slPrice,
          takeProfit: tpPrice,
          technicalScore: sig.aiConfidence,
          bars: bybitMtfScan.barsBySymbol[sig.symbol] || [],
          htf1hBias: sig.mtfAlignment?.htf1h || "NEUTRAL",
          htf4hBias: sig.mtfAlignment?.htf4h || "NEUTRAL",
          macroEvents,
          newsWindowMins,
          toggles: apexToggles,
        });
        if (bybitCouncil.verdict !== "APPROVED") {
          report.skipped.push(`${sig.symbol}: ${bybitCouncil.reason}`);
          continue;
        }
        const leverage = Math.min(25, Math.max(1, Number(settings?.default_leverage || 10)));
        try {
          await bybitPost(
            "/v5/position/set-leverage",
            {
              category: "linear",
              symbol: sig.symbol,
              buyLeverage: String(leverage),
              sellLeverage: String(leverage),
            },
            creds
          );
        } catch {}

        const rawStopDist = Math.max(Math.abs(sig.entry - slPrice), spec.lastPrice * 0.004);
        const safeSlPrice =
          sig.side === "BUY"
            ? slPrice < spec.lastPrice
              ? slPrice
              : spec.lastPrice - rawStopDist
            : slPrice > spec.lastPrice
            ? slPrice
            : spec.lastPrice + rawStopDist;
        const stopDist = Math.max(Math.abs(spec.lastPrice - safeSlPrice), spec.tickSize * 2);
        const safeTpPrice =
          sig.side === "BUY"
            ? tpPrice > spec.lastPrice
              ? tpPrice
              : spec.lastPrice + stopDist * targetRR
            : tpPrice < spec.lastPrice
            ? tpPrice
            : spec.lastPrice - stopDist * targetRR;

        let rawQty = 0;
        let allocatedRiskUsd = 0;
        if (
          portfolioSplit.enabled &&
          splitPlan &&
          splitPlan.perTradeRiskUsd >= 5 &&
          remainingSplitRiskUsd >= 5
        ) {
          allocatedRiskUsd = Math.min(splitPlan.perTradeRiskUsd, remainingSplitRiskUsd, maxRiskUsdCap);
          rawQty = allocatedRiskUsd / stopDist;
        } else if (settings?.sizing_mode === "fixed_lot") {
          rawQty = Number(settings?.default_fixed_lot || 0.05);
          allocatedRiskUsd = rawQty * stopDist;
        } else if (settings?.sizing_mode === "risk_usd") {
          allocatedRiskUsd = Math.min(Number(settings?.default_risk_usd || 250), maxRiskUsdCap);
          rawQty = allocatedRiskUsd / stopDist;
        } else {
          const riskPct = Math.min(3, Math.max(0.1, Number(settings?.default_risk_pct || 0.5)));
          allocatedRiskUsd = Math.min(equity * (riskPct / 100), maxRiskUsdCap);
          rawQty = allocatedRiskUsd / stopDist;
        }
        rawQty *= bybitCouncil.sizeMultiplier;
        allocatedRiskUsd *= bybitCouncil.sizeMultiplier;

        // Unified notional leverage cap (eliminates the broken $50 5-coin lot cap cliff on SOL/BNB/LTC/XAUT)
        const maxNotionalUsd = equity * Math.min(leverage, 5) * 0.25;
        const notionalCapQty = spec.lastPrice > 0 ? maxNotionalUsd / spec.lastPrice : maxLotCap;
        const effectiveQtyCap = Math.max(maxLotCap, notionalCapQty);
        const minNotionalQty = spec.lastPrice > 0 ? 10 / spec.lastPrice : spec.minOrderQty;
        const boundedQty = Math.min(
          effectiveQtyCap,
          spec.maxOrderQty,
          Math.max(spec.minOrderQty, minNotionalQty, rawQty)
        );
        const qty = roundToStep(boundedQty, spec.qtyStep);
        const slStr = roundPriceToTick(safeSlPrice, spec.tickSize);
        const tpStr = roundPriceToTick(safeTpPrice, spec.tickSize);
        const roundedSlNum = Number(slStr);
        const roundedTpNum = Number(tpStr);
        const bybitDirOk =
          sig.side === "BUY"
            ? roundedSlNum < spec.lastPrice && roundedTpNum > spec.lastPrice
            : roundedSlNum > spec.lastPrice && roundedTpNum < spec.lastPrice;
        const bybitRoundedSlDist = Math.abs(spec.lastPrice - roundedSlNum);
        const bybitRoundedTpDist = Math.abs(roundedTpNum - spec.lastPrice);
        if (!bybitDirOk || bybitRoundedSlDist <= 0 || bybitRoundedTpDist / bybitRoundedSlDist < 1.5) {
          report.skipped.push(
            `${sig.symbol}: rejected inverted or sub-1.5R SL/TP after tick rounding (SL=${slStr}, TP=${tpStr})`
          );
          continue;
        }

        const { data } = await bybitPost(
          "/v5/order/create",
          {
            category: "linear",
            symbol: sig.symbol,
            side: sig.side === "BUY" ? "Buy" : "Sell",
            orderType: "Market",
            qty,
            timeInForce: "IOC",
            tpslMode: "Full",
            stopLoss: slStr,
            takeProfit: tpStr,
            slOrderType: "Market",
            tpOrderType: "Market",
          },
          creds
        );

        if (data.retCode === 0) {
          currentOpenCount++;
          if (isCryptoPair) {
            if (sig.side === "BUY") cryptoBuyExecThisTick++;
            else cryptoSellExecThisTick++;
          }
          openSymbols.add(sig.symbol);
          recentSymbols.add(sig.symbol);
          remainingOpenPositions.push({
            symbol: sig.symbol,
            side: sig.side,
            size: Number(qty),
            entryPrice: spec.lastPrice,
            markPrice: spec.lastPrice,
            unrealisedPnl: 0,
            stopLoss: Number(slStr),
            takeProfit: Number(tpStr),
          });
          const actualRiskUsd = Number((Number(qty) * stopDist).toFixed(2));
          if (portfolioSplit.enabled) {
            remainingSplitRiskUsd = Math.max(0, remainingSplitRiskUsd - actualRiskUsd);
          }
          const slicePct = equity > 0 ? (actualRiskUsd / equity) * 100 : 0;
          const splitNote = portfolioSplit.enabled
            ? `${bybitCouncil.councilBadge} · Shared ${portfolioSplit.totalRiskPct}% split (${slicePct.toFixed(2)}% slice · ${portfolioSplit.earlyProfitCapturePct}% peak TP capture) · ${sig.reason}`
            : `${bybitCouncil.councilBadge} · Cloud Auto-Trade executed (${qty} qty) · ${sig.reason}`;
          report.executed.push({
            symbol: sig.symbol,
            side: sig.side,
            qty,
            setup: sig.setup,
            confidence: bybitCouncil.apexScore,
            riskUsd: actualRiskUsd,
          });
          await Promise.all([
            adminSb.from("trade_approvals").insert({
              user_id: userId,
              symbol: sig.symbol,
              side: sig.side,
              strategy_name: sig.setup,
              timeframe: "15m",
              entry_price: spec.lastPrice,
              sl_price: Number(slStr),
              tp_price: Number(tpStr),
              risk_pct: equity > 0 ? actualRiskUsd / equity : Number(settings?.default_risk_pct || 0.5) / 100,
              ai_confidence: sig.aiConfidence,
              reason: splitNote,
              status: "executed",
              execution_venue: activeBroker?.label || "BYBIT_DEMO",
              execution_order_id: data.result?.orderId || null,
            }),
            adminSb.from("trade_history").insert({
              user_id: userId,
              broker_account_id: activeBroker?.id || null,
              broker_label: activeBroker?.label || "Bybit Demo",
              broker_type: activeBroker?.broker_type || "BYBIT",
              broker_order_id: data.result?.orderId || null,
              symbol: sig.symbol,
              side: sig.side,
              status: "OPEN",
              origin: "TRADING_BOT",
              strategy_name: sig.setup,
              qty: Number(qty),
              entry_price: spec.lastPrice,
              sl_price: Number(slStr),
              tp_price: Number(tpStr),
              ai_confidence: sig.aiConfidence,
              notes: splitNote,
            }),
          ]);
        } else {
          report.skipped.push(`${sig.symbol}: broker rejected (${data.retMsg})`);
        }
      } catch (err) {
        report.skipped.push(`${sig.symbol}: ${err instanceof Error ? err.message : "execution error"}`);
      }
    } else if ((ownerBot.state === "monitor" || effectiveMode === "approve") && report.queued.length < 3) {
      recentSymbols.add(sig.symbol);
      await adminSb.from("trade_approvals").insert({
        user_id: userId,
        symbol: sig.symbol,
        side: sig.side,
        strategy_name: sig.setup,
        timeframe: "15m",
        entry_price: sig.entry,
        sl_price: slPrice,
        tp_price: tpPrice,
        risk_pct: Number(settings?.default_risk_pct || 0.5) / 100,
        ai_confidence: sig.aiConfidence,
        reason: sig.reason,
        status: "pending",
        execution_venue: activeBroker?.label || "BYBIT_DEMO",
      });
      report.queued.push({
        symbol: sig.symbol,
        side: sig.side,
        setup: sig.setup,
        confidence: sig.aiConfidence,
      });
    }
  }

  return report;
}

async function runUnattendedFounderFallback(): Promise<UserTickReport> {
  const report: UserTickReport = {
    email: "mabinuoridare@gmail.com",
    brokerLabel: "Bybit Demo",
    mode: "auto",
    scanned: 0,
    managedPositions: [],
    capturedProfits: [],
    executed: [],
    queued: [],
    skipped: [],
  };
  const apiKey = (process.env.BYBIT_DEMO_API_KEY || "").trim();
  const apiSecret = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
  if (!apiKey || !apiSecret) {
    report.skipped.push("Missing BYBIT_DEMO_API_KEY / SECRET on server.");
    return report;
  }
  const creds: BybitCreds = { apiKey, apiSecret, environment: "DEMO" };
  const snapshot = await syncBybitAccount(creds);
  const equity = snapshot.totalEquity > 0 ? snapshot.totalEquity : snapshot.usdtBalance;
  const openPositions = snapshot.positions || [];
  const portfolioSplit = DEFAULT_PORTFOLIO_SPLIT_CONFIG;
  const remainingOpenPositions: MonitoredPosition[] = [];
  const openSymbols = new Set<string>();

  // 1. 30% Early Peak-Profit Capture + Auto-Breakeven (+1.5R) on all open positions
  for (const pos of openPositions) {
    let closedEarly = false;
    try {
      if (portfolioSplit.enabled) {
        const evalRes = evaluatePeakProfitCapture(pos, portfolioSplit, null, 2.5);
        if (evalRes.shouldCaptureProfit) {
          const { data: closeData } = await bybitPost(
            "/v5/order/create",
            {
              category: "linear",
              symbol: pos.symbol,
              side: pos.side === "BUY" ? "Sell" : "Buy",
              orderType: "Market",
              qty: String(pos.size),
              reduceOnly: true,
              timeInForce: "IOC",
            },
            creds
          );
          if (closeData.retCode === 0) {
            closedEarly = true;
            report.capturedProfits.push({
              symbol: pos.symbol,
              side: pos.side,
              pnlUsd: pos.unrealisedPnl,
              peakProgressPct: evalRes.peakProgressPct,
            });
            report.managedPositions.push(
              `${pos.symbol}: captured +$${pos.unrealisedPnl.toFixed(2)} at ${evalRes.peakProgressPct}% of peak TP`
            );
          }
        }
      }
      if (closedEarly) continue;

      const isLong = pos.side === "BUY";
      const stopDist = pos.stopLoss > 0 ? Math.abs(pos.entryPrice - pos.stopLoss) : pos.entryPrice * 0.008;
      const favorable = isLong ? pos.markPrice - pos.entryPrice : pos.entryPrice - pos.markPrice;
      if (stopDist > 0 && favorable >= stopDist * 1.5) {
        const targetBe = isLong ? pos.entryPrice * 1.0008 : pos.entryPrice * 0.9992;
        const needsBe = pos.stopLoss === 0 || (isLong ? pos.stopLoss < targetBe : pos.stopLoss > targetBe);
        if (needsBe) {
          const spec = await getBybitInstrumentSpec(pos.symbol, "DEMO");
          const slStr = roundPriceToTick(targetBe, spec.tickSize);
          await bybitPost(
            "/v5/position/trading-stop",
            { category: "linear", symbol: pos.symbol, stopLoss: slStr, positionIdx: 0 },
            creds
          );
          report.managedPositions.push(`${pos.symbol}: moved SL to Breakeven (${slStr})`);
        }
      }
    } catch {}
    if (!closedEarly) {
      remainingOpenPositions.push(pos);
      openSymbols.add(pos.symbol.toUpperCase());
    }
  }

  // 2. Daily drawdown circuit breaker (today realized + floating P&L) -> STOP all entries
  const netDailyPnl = (snapshot.dailyRealizedPnl || 0) + snapshot.unrealisedPnl;
  const dailyLossUsd = netDailyPnl < 0 ? Math.abs(netDailyPnl) : 0;
  const dailyLossPct = equity > 0 ? (dailyLossUsd / equity) * 100 : 0;
  report.dailyLossUsd = Number(dailyLossUsd.toFixed(2));
  report.dailyLossPct = Number(dailyLossPct.toFixed(2));
  if (dailyLossPct >= 3.5 || dailyLossUsd >= 3500) {
    report.haltedByDailyDrawdown = true;
    report.skipped.push(
      `Daily drawdown limit hit (-$${dailyLossUsd.toFixed(2)} / -${dailyLossPct.toFixed(2)}%). All trading bots stopped.`
    );
    return report;
  }

  // 3. Scan 20 liquid crypto pairs across all default active strategies
  const enabledStrategies = STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id);
  const scanResults = await Promise.all(
    CLOUD_SCAN_UNIVERSE.map(async (sym) => {
      try {
        const { bars, source } = await fetchBrokerCandles(sym, "15", 130, "bybit");
        if (bars.length < 35) return null;
        return analyzeMarketWithStrategies(sym, source, bars, {
          aiMode: "a_plus",
          targetRR: 2.5,
          enabledStrategyIds: enabledStrategies,
        });
      } catch {
        return null;
      }
    })
  );
  const valid = scanResults
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.aiConfidence - a.aiConfidence);
  report.scanned = valid.length;

  const candidates = valid.filter(
    (sig) =>
      sig.verdict === "APPROVED" &&
      sig.side !== "NEUTRAL" &&
      sig.aiConfidence >= 78 &&
      !openSymbols.has(sig.symbol)
  );

  const splitPlan = computeSplitBudgetPlan({
    equity,
    openPositions: remainingOpenPositions,
    candidateCount: candidates.length,
    config: portfolioSplit,
    maxOpenPositionsSetting: portfolioSplit.maxConcurrentSplits,
    maxRiskUsdCapPerTrade: 25000,
  });

  report.portfolioSplit = {
    enabled: true,
    totalRiskPct: portfolioSplit.totalRiskPct,
    earlyProfitCapturePct: portfolioSplit.earlyProfitCapturePct,
    maxConcurrentSplits: portfolioSplit.maxConcurrentSplits,
    totalPortfolioRiskUsd: splitPlan.totalPortfolioRiskUsd,
    existingOpenRiskUsd: splitPlan.existingOpenRiskUsd,
    remainingRiskUsd: splitPlan.remainingRiskUsd,
    perTradeRiskUsd: splitPlan.perTradeRiskUsd,
  };

  if (splitPlan.targetSplitCount <= 0 || splitPlan.perTradeRiskUsd < 5) {
    report.skipped.push(
      `Shared ${portfolioSplit.totalRiskPct}% pool active (${remainingOpenPositions.length}/${portfolioSplit.maxConcurrentSplits} slots · $${splitPlan.existingOpenRiskUsd.toFixed(0)}/$${splitPlan.totalPortfolioRiskUsd.toFixed(0)} risk allocated).`
    );
    return report;
  }

  let currentOpen = remainingOpenPositions.length;
  let remainingSplitUsd = splitPlan.remainingRiskUsd;

  for (const sig of candidates) {
    if (currentOpen >= portfolioSplit.maxConcurrentSplits) break;
    if (report.executed.length >= splitPlan.targetSplitCount) break;
    if (remainingSplitUsd < 5) break;
    try {
      const spec = await getBybitInstrumentSpec(sig.symbol, "DEMO");
      const rawStopDist = Math.max(Math.abs(sig.entry - sig.stopLoss), spec.lastPrice * 0.005);
      const safeSl = sig.side === "BUY" ? spec.lastPrice - rawStopDist : spec.lastPrice + rawStopDist;
      const safeTp = sig.side === "BUY" ? spec.lastPrice + rawStopDist * 2.5 : spec.lastPrice - rawStopDist * 2.5;
      const riskUsd = Math.min(splitPlan.perTradeRiskUsd, remainingSplitUsd);
      const notionalCapQty = spec.lastPrice > 0 ? (equity * 0.25) / spec.lastPrice : 5;
      const effectiveQtyCap = spec.lastPrice < 50 ? Math.max(5, notionalCapQty) : 5;
      const minNotionalQty = spec.lastPrice > 0 ? 10 / spec.lastPrice : spec.minOrderQty;
      const qty = roundToStep(
        Math.min(effectiveQtyCap, spec.maxOrderQty, Math.max(spec.minOrderQty, minNotionalQty, riskUsd / rawStopDist)),
        spec.qtyStep
      );
      const slStr = roundPriceToTick(safeSl, spec.tickSize);
      const tpStr = roundPriceToTick(safeTp, spec.tickSize);
      const { data } = await bybitPost(
        "/v5/order/create",
        {
          category: "linear",
          symbol: sig.symbol,
          side: sig.side === "BUY" ? "Buy" : "Sell",
          orderType: "Market",
          qty,
          timeInForce: "IOC",
          tpslMode: "Full",
          stopLoss: slStr,
          takeProfit: tpStr,
          slOrderType: "Market",
          tpOrderType: "Market",
        },
        creds
      );
      if (data.retCode === 0) {
        currentOpen++;
        openSymbols.add(sig.symbol);
        const actualRiskUsd = Number((Number(qty) * rawStopDist).toFixed(2));
        remainingSplitUsd = Math.max(0, remainingSplitUsd - actualRiskUsd);
        report.executed.push({
          symbol: sig.symbol,
          side: sig.side,
          qty,
          setup: sig.setup,
          confidence: sig.aiConfidence,
          riskUsd: actualRiskUsd,
        });
      } else {
        report.skipped.push(`${sig.symbol}: ${data.retMsg}`);
      }
    } catch (err) {
      report.skipped.push(`${sig.symbol}: ${err instanceof Error ? err.message : "err"}`);
    }
  }
  return report;
}

async function handleTick(req: NextRequest) {
  const started = Date.now();
  const adminSb = getAdminSupabase();

  let forceExecuteSplit = false;
  if (req.method === "POST") {
    try {
      const body = await req.json();
      forceExecuteSplit = Boolean(body?.forceExecuteSplit);
    } catch {}
  }

  // Path 1: 24/7 Cloud Cron (runs for all active auto-trading users even when laptops are off)
  if (isAuthorizedCron(req)) {
    if (!adminSb) {
      const founderReport = await runUnattendedFounderFallback();
      return NextResponse.json({
        ok: true,
        trigger: "cloud_cron_founder",
        ranAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
        usersProcessed: 1,
        reports: [founderReport],
      });
    }
    const { data: profiles } = await adminSb
      .from("profiles")
      .select("id, email, community_access")
      .neq("community_access", "suspended");

    const reports: UserTickReport[] = [];
    for (const p of profiles || []) {
      const r = await runTickForUser(adminSb, p.id, p.email || "");
      reports.push(r);
    }

    return NextResponse.json({
      ok: true,
      trigger: "cloud_cron",
      ranAt: new Date().toISOString(),
      latencyMs: Date.now() - started,
      usersProcessed: reports.length,
      reports,
    });
  }

  // Path 2: Authenticated Signed-In User Heartbeat / Manual Run
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const clientToUse = adminSb || (supabase as unknown as SupabaseClient);
  const report = await runTickForUser(clientToUse, user.id, user.email || "", {
    forceExecuteSplit,
  });
  return NextResponse.json({
    ok: true,
    trigger: forceExecuteSplit ? "manual_split_execute" : "user_session",
    ranAt: new Date().toISOString(),
    latencyMs: Date.now() - started,
    report,
  });
}

export async function GET(req: NextRequest) {
  return handleTick(req);
}

export async function POST(req: NextRequest) {
  return handleTick(req);
}
