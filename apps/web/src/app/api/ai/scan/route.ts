import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchBrokerCandles, RequestedFeedSource } from "@/lib/marketFeeds";
import { formatTimeframeLabel } from "@/lib/markets";
import {
  analyzeMarketWithStrategies,
  CustomRuleInput,
  EvaluatedScanSignal,
} from "@/lib/strategyEngine";
import {
  evaluateMacroNewsForSymbol,
  getMacroCalendarEvents,
} from "@/lib/macroNewsGuard";
import {
  evaluateApexCouncilSync,
  normalizeApexModelToggles,
} from "@/lib/apexEnsembleCouncil";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export type AiScanSignal = EvaluatedScanSignal;

export async function POST(req: NextRequest) {
  const started = Date.now();
  try {
    const body = await req.json().catch(() => ({}));
    const symbols: string[] =
      Array.isArray(body.symbols) && body.symbols.length
        ? body.symbols.slice(0, 24)
        : [
            "BTCUSDT",
            "ETHUSDT",
            "SOLUSDT",
            "BNBUSDT",
            "XRPUSDT",
            "ADAUSDT",
            "AVAXUSDT",
            "LINKUSDT",
            "XAUUSD",
            "EURUSD",
            "GBPUSD",
            "NAS100",
          ];
    const tf = String(body.timeframe || "15");
    const aiMode = String(body.aiMode || "a_plus");
    const targetRR = Number(body.targetRR || 2.5);
    const filterStrategyId = body.strategyId ? String(body.strategyId) : "all";
    const enabledStrategyIds: string[] | undefined = Array.isArray(body.enabledStrategies)
      ? body.enabledStrategies.map(String)
      : undefined;
    let feedSource = (String(body.feedSource || "auto").toLowerCase() || "auto") as RequestedFeedSource;

    // Load signed-in user's active custom strategies, news blackout window, & connected broker feed preference
    let customRules: CustomRuleInput[] = [];
    let newsWindowMins = Number(body.newsWindowMins ?? 30);
    let apexToggles = normalizeApexModelToggles(undefined);
    try {
      const supabase = await createServerSupabaseClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        const [{ data: rules }, { data: accounts }, { data: uSettings }] = await Promise.all([
          supabase
            .from("custom_strategies")
            .select("id,name,timeframe,symbols,dispatch_mode,is_active,rule_spec")
            .eq("user_id", user.id)
            .eq("is_active", true),
          supabase
            .from("broker_accounts")
            .select("broker_type")
            .eq("user_id", user.id)
            .eq("is_active", true)
            .order("created_at", { ascending: false })
            .limit(1),
          supabase
            .from("user_settings")
            .select("news_window_mins,bot_states")
            .eq("user_id", user.id)
            .maybeSingle(),
        ]);
        if (rules) customRules = rules as CustomRuleInput[];
        if (uSettings && uSettings.news_window_mins != null) {
          newsWindowMins = Math.max(0, Math.min(180, Number(uSettings.news_window_mins)));
        }
        if (uSettings?.bot_states && typeof uSettings.bot_states === "object") {
          const bs = uSettings.bot_states as Record<string, unknown>;
          apexToggles = normalizeApexModelToggles(bs._apexModels);
        }
        if (feedSource === "auto" && accounts?.[0]?.broker_type) {
          const bt = String(accounts[0].broker_type).toUpperCase();
          if (bt === "BINANCE") feedSource = "binance";
          else if (bt === "OKX") feedSource = "okx";
          else if (bt === "KRAKEN") feedSource = "kraken";
          else if (bt === "BYBIT") feedSource = "bybit";
        }
      }
    } catch {}

    const { events: macroEvents } = await getMacroCalendarEvents();

    const results = await Promise.all(
      symbols.map(async (sym) => {
        try {
          const newsCheck = evaluateMacroNewsForSymbol(macroEvents, sym, newsWindowMins);
          const { bars, source } = await fetchBrokerCandles(sym, tf, 180, feedSource);
          if (bars.length < 25) return null;

          // Fetch higher-timeframe 1H bars for genuine 15m + 1H + 4H MTF confirmation on active setups
          let finalSig = analyzeMarketWithStrategies(sym, source, bars, {
            aiMode,
            targetRR,
            enabledStrategyIds,
            filterStrategyId,
            customRules,
            mtfContext: {
              htf1hBars: tf === "60" ? bars : undefined,
              newsBlockedReason: newsCheck.blocked ? newsCheck.reason : null,
              newsPostAdvantage: newsCheck.postNewsAdvantage
                ? {
                    active: true,
                    catalystCurrency: newsCheck.postNewsAdvantage.catalystCurrency,
                    title: newsCheck.postNewsAdvantage.event.title,
                    minutesSince: newsCheck.postNewsAdvantage.minutesSince,
                  }
                : null,
            },
          });

          if (tf !== "60" && tf !== "240" && finalSig.side !== "NEUTRAL" && !finalSig.newsBlocked && finalSig.aiConfidence >= 60) {
            try {
              const { bars: htf1hBars } = await fetchBrokerCandles(sym, "60", 120, feedSource);
              if (htf1hBars.length >= 28) {
                finalSig = analyzeMarketWithStrategies(sym, source, bars, {
                  aiMode,
                  targetRR,
                  enabledStrategyIds,
                  filterStrategyId,
                  customRules,
                  mtfContext: {
                    htf1hBars,
                    newsPostAdvantage: newsCheck.postNewsAdvantage
                      ? {
                          active: true,
                          catalystCurrency: newsCheck.postNewsAdvantage.catalystCurrency,
                          title: newsCheck.postNewsAdvantage.event.title,
                          minutesSince: newsCheck.postNewsAdvantage.minutesSince,
                        }
                      : null,
                  },
                });
              }
            } catch {}
          }

          // Enrich directional setups with the unified 9-model Apex AI Council vote
          if (!finalSig.newsBlocked && (finalSig.side === "BUY" || finalSig.side === "SELL")) {
            const council = evaluateApexCouncilSync({
              symbol: finalSig.symbol,
              side: finalSig.side,
              setupName: finalSig.setup,
              technicalScore: finalSig.aiConfidence,
              bars,
              htf1hBias: finalSig.mtfAlignment?.htf1h || "NEUTRAL",
              htf4hBias: finalSig.mtfAlignment?.htf4h || "NEUTRAL",
              macroEvents,
              newsWindowMins,
              toggles: apexToggles,
            });
            finalSig = {
              ...finalSig,
              apexScore: council.apexScore,
              councilBadge: council.councilBadge,
              councilVotes: council.votes,
              aiConfidence: council.apexScore,
              verdict:
                finalSig.verdict === "APPROVED" && council.verdict !== "APPROVED"
                  ? council.verdict
                  : finalSig.verdict,
              reason:
                finalSig.verdict === "APPROVED" && council.verdict !== "APPROVED"
                  ? `${council.reason} · ${finalSig.reason}`
                  : `${council.councilBadge} · ${finalSig.reason}`,
            };
          }

          return finalSig;
        } catch {
          return null;
        }
      })
    );

    const signals = results
      .filter((s): s is EvaluatedScanSignal => s !== null)
      .sort((a, b) => b.aiConfidence - a.aiConfidence);

    return NextResponse.json({
      ok: true,
      timeframe: formatTimeframeLabel(tf),
      aiMode,
      feedSource,
      customRulesEvaluated: customRules.length,
      latencyMs: Date.now() - started,
      scannedAt: new Date().toISOString(),
      approvedCount: signals.filter((s) => s.verdict === "APPROVED").length,
      signals,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Market scan failed" },
      { status: 500 }
    );
  }
}
