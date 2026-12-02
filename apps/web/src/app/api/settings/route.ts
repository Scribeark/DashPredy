import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

const DEFAULT_USER_SETTINGS = {
  default_view: "overview",
  rollover_tz: "Europe/Prague",
  hide_balances: false,
  sizing_mode: "risk_pct",
  default_risk_pct: 0.5,
  default_risk_usd: 250,
  default_fixed_lot: 0.05,
  lock_size: false,
  default_leverage: 10,
  default_order_type: "Market",
  default_rr: 2.5,
  reduce_only_default: true,
  prop_preset: "Balanced",
  daily_loss_limit_pct: 3.5,
  daily_loss_limit_usd: 3500,
  max_drawdown_pct: 8.0,
  max_lot_size: 5.0,
  max_open_positions: 4,
  max_daily_trades: 8,
  consecutive_loss_pause: 3,
  news_window_mins: 30,
  bot_submission_mode: "approve",
  allow_override_entry: true,
  allow_override_sl: true,
  allow_override_tp: true,
  allow_override_qty: true,
  max_signal_lag_sec: 60,
  max_slippage_pct: 0.15,
  auto_be_trigger_r: 1.5,
  auto_be_include_fees: true,
  trailing_sl_enabled: false,
  trailing_sl_pct: 0.8,
  telegram_chat_id: "",
  notify_pending_approval: true,
  notify_fills: true,
  notify_sl_tp: true,
  notify_risk_warnings: true,
  bot_states: {},
};

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data } = await supabase
    .from("user_settings")
    .select("*")
    .eq("user_id", user.id)
    .maybeSingle();

  if (!data) {
    const { data: inserted } = await supabase
      .from("user_settings")
      .upsert({ user_id: user.id, ...DEFAULT_USER_SETTINGS }, { onConflict: "user_id" })
      .select("*")
      .single();
    return NextResponse.json({ ok: true, settings: inserted || DEFAULT_USER_SETTINGS });
  }

  return NextResponse.json({ ok: true, settings: data });
}

export async function PUT(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const allowedKeys = Object.keys(DEFAULT_USER_SETTINGS);
    const patch: Record<string, unknown> = {
      user_id: user.id,
      updated_at: new Date().toISOString(),
    };
    for (const key of allowedKeys) {
      if (key in body) patch[key] = body[key];
    }

    const { data, error } = await supabase
      .from("user_settings")
      .upsert(patch, { onConflict: "user_id" })
      .select("*")
      .single();

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, settings: data });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to save settings" },
      { status: 500 }
    );
  }
}
