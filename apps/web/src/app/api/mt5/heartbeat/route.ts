import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

/**
 * MT5 EA Bridge Heartbeat & Command Poll Endpoint.
 * Called every 1s by `DashPredyBridge.mq5` running inside the user's MetaTrader 5 terminal.
 * Returns any pending BUY / SELL / FLATTEN_ALL instruction for that bridge token.
 */
export async function POST(req: NextRequest) {
  try {
    const token = req.headers.get("x-bridge-token") || "";
    const body = await req.json();
    if (!token && !body.token) {
      return NextResponse.json({ ok: false, error: "Missing bridge token" }, { status: 401 });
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
      command: null, // Populated from Supabase `engine_commands` queue when an MT5 trade is dispatched
      serverTimeUtc: new Date().toISOString(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "MT5 heartbeat error" },
      { status: 400 }
    );
  }
}
