import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("watchlist_items")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: true });

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, items: data || [] });
}

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const symbol = String(body.symbol || "").toUpperCase().trim();
    if (!symbol) return NextResponse.json({ ok: false, error: "Symbol required" }, { status: 400 });

    const allowedModes = ["inherit", "auto", "approve", "muted"];
    const routingMode = allowedModes.includes(String(body.routingMode))
      ? String(body.routingMode)
      : "inherit";

    const payload = {
      user_id: user.id,
      symbol,
      routing_mode: routingMode,
      sizing_override_mode: ["risk_pct", "risk_usd", "fixed_lot"].includes(
        String(body.sizingOverrideMode)
      )
        ? String(body.sizingOverrideMode)
        : null,
      custom_lot: body.customLot != null && body.customLot !== "" ? Number(body.customLot) : null,
      custom_risk_usd:
        body.customRiskUsd != null && body.customRiskUsd !== "" ? Number(body.customRiskUsd) : null,
      custom_entry_price:
        body.customEntryPrice != null && body.customEntryPrice !== ""
          ? Number(body.customEntryPrice)
          : null,
      custom_sl_price:
        body.customSlPrice != null && body.customSlPrice !== "" ? Number(body.customSlPrice) : null,
      custom_tp_price:
        body.customTpPrice != null && body.customTpPrice !== "" ? Number(body.customTpPrice) : null,
      notes: body.notes ? String(body.notes).slice(0, 240) : null,
      updated_at: new Date().toISOString(),
    };

    const { data, error } = await supabase
      .from("watchlist_items")
      .upsert(payload, { onConflict: "user_id,symbol" })
      .select("*")
      .single();

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, item: data });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to save watchlist item" },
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

  try {
    const body = await req.json();
    if (body.resetAllToGlobal) {
      const { error } = await supabase
        .from("watchlist_items")
        .update({ routing_mode: "inherit", updated_at: new Date().toISOString() })
        .eq("user_id", user.id);
      if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true });
    }
    return NextResponse.json({ ok: false, error: "Unsupported patch operation" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to update watchlist" },
      { status: 500 }
    );
  }
}

export async function DELETE(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const symbol = (req.nextUrl.searchParams.get("symbol") || "").toUpperCase();
  if (!symbol) return NextResponse.json({ ok: false, error: "Missing symbol" }, { status: 400 });

  const { error } = await supabase
    .from("watchlist_items")
    .delete()
    .eq("user_id", user.id)
    .eq("symbol", symbol);

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
