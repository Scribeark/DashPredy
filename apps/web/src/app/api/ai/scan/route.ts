import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { fetchBrokerCandles, RequestedFeedSource } from "@/lib/marketFeeds";
import { formatTimeframeLabel } from "@/lib/markets";
import {
  analyzeMarketWithStrategies,
  CustomRuleInput,
  EvaluatedScanSignal,
} from "@/lib/strategyEngine";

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

    // Load signed-in user's active custom strategies + connected broker feed preference
    let customRules: CustomRuleInput[] = [];
    try {
      const supabase = await createServerSupabaseClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        const [{ data: rules }, { data: accounts }] = await Promise.all([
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
        ]);
        if (rules) customRules = rules as CustomRuleInput[];
        if (feedSource === "auto" && accounts?.[0]?.broker_type) {
          const bt = String(accounts[0].broker_type).toUpperCase();
          if (bt === "BINANCE") feedSource = "binance";
          else if (bt === "OKX") feedSource = "okx";
          else if (bt === "KRAKEN") feedSource = "kraken";
          else if (bt === "BYBIT") feedSource = "bybit";
        }
      }
    } catch {}

    const results = await Promise.all(
      symbols.map(async (sym) => {
        try {
          const { bars, source } = await fetchBrokerCandles(sym, tf, 180, feedSource);
          if (bars.length < 25) return null;
          return analyzeMarketWithStrategies(sym, source, bars, {
            aiMode,
            targetRR,
            enabledStrategyIds,
            filterStrategyId,
            customRules,
          });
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
