import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { STRATEGY_CATALOG } from "@/lib/markets";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

interface CompiledRuleSpec {
  baseEngine: string;
  baseEngineName: string;
  indicators: string[];
  trendFilter: "ema_20_50" | "htf_4h_bias" | "none";
  entryTrigger: string;
  sessionFilter: "all" | "london_ny" | "asia_sweep";
  slMultiplierAtr: number;
  rrRatio: number;
  requireAiGatekeeper: boolean;
  minAiConfidence: number;
  humanSummary: string;
}

function buildRuleSpec(params: {
  prompt: string;
  baseEngine?: string;
  trendFilter?: string;
  sessionFilter?: string;
  slMultiplierAtr?: number;
  minAiConfidence?: number;
  rrRatio: number;
  timeframe: string;
}): CompiledRuleSpec {
  const p = params.prompt.toLowerCase();

  let baseEngine = params.baseEngine || "";
  if (!baseEngine || !STRATEGY_CATALOG.some((s) => s.id === baseEngine)) {
    if (p.includes("sweep") || p.includes("liquidity") || p.includes("smc")) baseEngine = "smc_sweep";
    else if (p.includes("squeeze") || p.includes("bollinger")) baseEngine = "vol_squeeze_breakout";
    else if (p.includes("vwap") || p.includes("mean reversion") || p.includes("oversold")) baseEngine = "vwap_mean_reversion";
    else if (p.includes("london") || p.includes("new york") || p.includes("orb") || p.includes("killzone")) baseEngine = "london_ny_killzone_orb";
    else if (p.includes("fvg") || p.includes("fair value") || p.includes("imbalance")) baseEngine = "fvg_mitigation_entry";
    else if (p.includes("donchian") || p.includes("turtle") || p.includes("channel")) baseEngine = "donchian_turtle_breakout";
    else if (p.includes("bos") || p.includes("structure")) baseEngine = "bos_retest";
    else if (p.includes("order block")) baseEngine = "order_block_reclaim";
    else if (p.includes("divergence")) baseEngine = "rsi_divergence_reversal";
    else if (p.includes("volume")) baseEngine = "momentum_ignition_vol";
    else if (p.includes("ribbon")) baseEngine = "ema_ribbon_continuation";
    else baseEngine = "trend_pullback";
  }

  const meta = STRATEGY_CATALOG.find((s) => s.id === baseEngine) || STRATEGY_CATALOG[0];
  const trendFilter: CompiledRuleSpec["trendFilter"] =
    params.trendFilter === "htf_4h_bias" || params.trendFilter === "none" || params.trendFilter === "ema_20_50"
      ? params.trendFilter
      : p.includes("4h") || p.includes("mtf")
      ? "htf_4h_bias"
      : p.includes("counter") || p.includes("fade")
      ? "none"
      : "ema_20_50";

  const sessionFilter: CompiledRuleSpec["sessionFilter"] =
    params.sessionFilter === "london_ny" || params.sessionFilter === "asia_sweep" || params.sessionFilter === "all"
      ? params.sessionFilter
      : p.includes("london") || p.includes("ny")
      ? "london_ny"
      : p.includes("asia")
      ? "asia_sweep"
      : "all";

  const slMultiplierAtr = Number(params.slMultiplierAtr) || (p.includes("tight") ? 1.2 : p.includes("wide") ? 2.0 : 1.5);
  const minAiConfidence = Number(params.minAiConfidence) || (p.includes("aggressive") ? 65 : 75);

  return {
    baseEngine: meta.id,
    baseEngineName: meta.name,
    indicators: ["EMA20", "EMA50", "ATR14", "RSI14", meta.category.toUpperCase()],
    trendFilter,
    entryTrigger: meta.summary,
    sessionFilter,
    slMultiplierAtr,
    rrRatio: params.rrRatio,
    requireAiGatekeeper: true,
    minAiConfidence,
    humanSummary: `Runs ${meta.name} on every ${params.timeframe} candle · Trend filter: ${
      trendFilter === "ema_20_50" ? "EMA 20/50" : trendFilter === "htf_4h_bias" ? "4H Bias" : "Any Direction"
    } · Hard SL ${slMultiplierAtr}×ATR · Target ${params.rrRatio}R · AI Confidence ≥${minAiConfidence}%.`,
  };
}

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("custom_strategies")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, strategies: data || [] });
}

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const name = String(body.name || "").trim();
    const prompt = String(body.descriptionPrompt || "").trim();
    if (!name) {
      return NextResponse.json({ ok: false, error: "Give your strategy rule a clear name." }, { status: 400 });
    }

    const symbols: string[] =
      Array.isArray(body.symbols) && body.symbols.length
        ? body.symbols.map((s: string) => s.toUpperCase())
        : ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XAUUSD"];
    const timeframe = String(body.timeframe || "15m");
    const riskPct = Math.min(0.03, Math.max(0.001, Number(body.riskPct || 0.005)));
    const rrRatio = Math.min(6, Math.max(1.2, Number(body.rrRatio || 2.5)));
    const dispatchMode = ["inherit", "auto", "approve", "notify_only"].includes(String(body.dispatchMode))
      ? String(body.dispatchMode)
      : "inherit";

    const ruleSpec = buildRuleSpec({
      prompt: prompt || name,
      baseEngine: body.baseEngine,
      trendFilter: body.trendFilter,
      sessionFilter: body.sessionFilter,
      slMultiplierAtr: body.slMultiplierAtr,
      minAiConfidence: body.minAiConfidence,
      rrRatio,
      timeframe,
    });

    const { data, error } = await supabase
      .from("custom_strategies")
      .insert({
        user_id: user.id,
        author_email: user.email || null,
        name: name.slice(0, 80),
        description_prompt: (prompt || ruleSpec.humanSummary).slice(0, 1000),
        rule_spec: ruleSpec,
        symbols,
        timeframe,
        risk_pct: riskPct,
        rr_ratio: rrRatio,
        dispatch_mode: dispatchMode,
        backtest_summary: {
          compiledAt: new Date().toISOString(),
          baseEngine: ruleSpec.baseEngine,
          propCompliant: true,
        },
        is_active: true,
        admin_review_status: "visible",
      })
      .select("*")
      .single();

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, strategy: data, ruleSpec });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Strategy save failed" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json();
  const id = String(body.id || "");
  if (!id) return NextResponse.json({ ok: false, error: "Missing strategy id" }, { status: 400 });

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.isActive === "boolean") patch.is_active = body.isActive;
  if (["inherit", "auto", "approve", "notify_only"].includes(String(body.dispatchMode))) {
    patch.dispatch_mode = String(body.dispatchMode);
  }

  const { data, error } = await supabase
    .from("custom_strategies")
    .update(patch)
    .eq("id", id)
    .eq("user_id", user.id)
    .select("*")
    .single();

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, strategy: data });
}

export async function DELETE(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id") || "";
  if (!id) return NextResponse.json({ ok: false, error: "Missing strategy id" }, { status: 400 });

  const { error } = await supabase
    .from("custom_strategies")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
