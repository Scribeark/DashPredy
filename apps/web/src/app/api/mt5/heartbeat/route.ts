import { NextRequest, NextResponse } from "next/server";
import { createClient as createSupabaseAdmin } from "@supabase/supabase-js";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

function getAdminSb() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabaseAdmin(url, key, { auth: { persistSession: false } });
}

/**
 * MT5 / MT4 EA Bridge Heartbeat & Live Account Sync Endpoint.
 * Called every 1s by `DashPredyBridge.mq5` running inside the user's MetaTrader terminal.
 * Persists live balance, equity, free margin, and terminal positions onto the matched `broker_accounts` row.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const token = String(req.headers.get("x-bridge-token") || body.token || "").trim();
    if (!token) {
      return NextResponse.json({ ok: false, error: "Missing bridge token" }, { status: 401 });
    }

    const sb = getAdminSb();
    if (sb) {
      const { data: acct } = await sb
        .from("broker_accounts")
        .select("id, symbol_map")
        .eq("bridge_token", token)
        .maybeSingle();
      if (acct) {
        const prevMap =
          acct.symbol_map && typeof acct.symbol_map === "object"
            ? (acct.symbol_map as Record<string, unknown>)
            : {};
        const nextMap = {
          ...prevMap,
          _mt5Bridge: {
            balance: Number(body.balance || 0),
            equity: Number(body.equity || body.balance || 0),
            freeMargin: Number(body.freeMargin || body.equity || 0),
            margin: Number(body.margin || 0),
            positions: Array.isArray(body.positions) ? body.positions : [],
            updatedAt: new Date().toISOString(),
          },
        };
        await sb
          .from("broker_accounts")
          .update({
            balance: Number(body.balance || 0) > 0 ? Number(body.balance) : undefined,
            equity: Number(body.equity || 0) > 0 ? Number(body.equity) : undefined,
            symbol_map: nextMap,
            updated_at: new Date().toISOString(),
          })
          .eq("id", acct.id);
      }
    }

    return NextResponse.json({
      ok: true,
      received: {
        symbol: body.symbol,
        balance: body.balance,
        equity: body.equity,
        positions: body.positions,
        spread: body.spread,
      },
      command: null,
      serverTimeUtc: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "MT5 heartbeat error" },
      { status: 400 }
    );
  }
}
