import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

interface CompiledRuleSpec {
  baseEngine: string;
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

function compileNaturalLanguageToRule(
  prompt: string,
  rrRatio: number,
  timeframe: string
): CompiledRuleSpec {
  const p = prompt.toLowerCase();

  let baseEngine = "trend_pullback";
  let entryTrigger = "EMA20 pullback rejection candle in trend direction";
  const indicators = ["EMA20", "EMA50", "ATR14", "RSI14"];

  if (p.includes("sweep") || p.includes("liquidity") || p.includes("smc") || p.includes("stop hunt")) {
    baseEngine = "smc_sweep";
    entryTrigger = "20-bar liquidity high/low sweep followed by close back inside range";
    indicators.push("SMC_SWEEP", "FVG");
  } else if (p.includes("squeeze") || p.includes("breakout") || p.includes("volatility") || p.includes("bollinger")) {
    baseEngine = "vol_squeeze_breakout";
    entryTrigger = "Volatility compression below 70% baseline + breakout close beyond EMA20";
    indicators.push("BB_WIDTH", "KELTNER");
  } else if (p.includes("vwap") || p.includes("mean reversion") || p.includes("oversold") || p.includes("overbought")) {
    baseEngine = "vwap_mean_reversion";
    entryTrigger = "Price extended >= 2.0σ from Session VWAP with RSI exhaustion snap-back";
    indicators.push("VWAP", "ZSCORE_20");
  } else if (p.includes("london") || p.includes("new york") || p.includes("open") || p.includes("orb") || p.includes("killzone")) {
    baseEngine = "london_ny_killzone_orb";
    entryTrigger = "London/NY opening range breakout with volume expansion > 1.5x average";
    indicators.push("SESSION_ORB", "REL_VOL");
  } else if (p.includes("fvg") || p.includes("fair value") || p.includes("imbalance")) {
    baseEngine = "fvg_mitigation_entry";
    entryTrigger = "Retest of unmitigated Fair Value Gap aligned with higher-timeframe structure";
    indicators.push("FVG", "HTF_BIAS");
  } else if (p.includes("donchian") || p.includes("turtle") || p.includes("channel")) {
    baseEngine = "donchian_turtle_breakout";
    entryTrigger = "20-bar Donchian channel breakout confirmed by positive ATR momentum";
    indicators.push("DONCHIAN_20");
  } else if (p.includes("funding") || p.includes("oi") || p.includes("orderflow")) {
    baseEngine = "orderflow_funding_fade";
    entryTrigger = "Contrarian entry after extreme funding/momentum flush and reclaim";
    indicators.push("VOLUME_Z", "RSI_EXTREME");
  }

  const sessionFilter: CompiledRuleSpec["sessionFilter"] =
    p.includes("london") || p.includes("ny") || p.includes("new york")
      ? "london_ny"
      : p.includes("asia")
      ? "asia_sweep"
      : "all";

  const trendFilter: CompiledRuleSpec["trendFilter"] =
    p.includes("4h") || p.includes("multi-timeframe") || p.includes("mtf")
      ? "htf_4h_bias"
      : p.includes("counter") || p.includes("mean reversion") || p.includes("fade")
      ? "none"
      : "ema_20_50";

  const slMultiplierAtr = p.includes("tight") ? 1.2 : p.includes("wide") ? 2.0 : 1.5;
  const minAiConfidence = p.includes("aggressive") ? 65 : 76;

  return {
    baseEngine,
    indicators: Array.from(new Set(indicators)),
    trendFilter,
    entryTrigger,
    sessionFilter,
    slMultiplierAtr,
    rrRatio,
    requireAiGatekeeper: true,
    minAiConfidence,
    humanSummary: `Compiled onto ${baseEngine} (${timeframe}) · ${entryTrigger} · Hard SL ${slMultiplierAtr}×ATR, TP ${rrRatio}R, AI Gatekeeper ≥${minAiConfidence}%.`,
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
    if (!name || prompt.length < 10) {
      return NextResponse.json(
        { ok: false, error: "Provide a strategy name and a brief rule description (10+ chars)." },
        { status: 400 }
      );
    }

    const symbols: string[] = Array.isArray(body.symbols) && body.symbols.length
      ? body.symbols.map((s: string) => s.toUpperCase())
      : ["BTCUSDT", "ETHUSDT", "XAUUSD"];
    const timeframe = String(body.timeframe || "15m");
    const riskPct = Math.min(0.02, Math.max(0.001, Number(body.riskPct || 0.005)));
    const rrRatio = Math.min(6, Math.max(1.2, Number(body.rrRatio || 2.5)));
    const dispatchMode = ["auto", "approve", "notify_only"].includes(String(body.dispatchMode))
      ? String(body.dispatchMode)
      : "approve";

    const ruleSpec = compileNaturalLanguageToRule(prompt, rrRatio, timeframe);

    const { data, error } = await supabase
      .from("custom_strategies")
      .insert({
        user_id: user.id,
        author_email: user.email || null,
        name: name.slice(0, 80),
        description_prompt: prompt.slice(0, 1000),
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
      { ok: false, error: err instanceof Error ? err.message : "Strategy compilation failed" },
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
  if (["auto", "approve", "notify_only"].includes(String(body.dispatchMode))) {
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
