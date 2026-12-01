import { NextRequest, NextResponse } from "next/server";
import { bybitPost, syncBybitAccount } from "@/lib/bybit";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const flattenAll = Boolean(body.flattenAll);
    const resolved = await resolveUserBybit(flattenAll ? "flatten" : "manual");

    if (!resolved.ok || !resolved.creds) {
      return NextResponse.json(
        { ok: false, error: resolved.error || "Broker connection required." },
        { status: 403 }
      );
    }

    const creds = resolved.creds;
    const acct = await syncBybitAccount(creds);
    const targets = flattenAll
      ? acct.positions
      : acct.positions.filter(
          (p) => p.symbol.toUpperCase() === String(body.symbol || "").toUpperCase()
        );

    let closedCount = 0;
    for (const pos of targets) {
      const closeSide = pos.side === "BUY" ? "Sell" : "Buy";
      const { data } = await bybitPost(
        "/v5/order/create",
        {
          category: "linear",
          symbol: pos.symbol,
          side: closeSide,
          orderType: "Market",
          qty: String(pos.size),
          reduceOnly: true,
          timeInForce: "IOC",
        },
        creds
      );
      if (data.retCode === 0) closedCount++;
    }

    return NextResponse.json({ ok: true, closedCount });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Close failed" },
      { status: 500 }
    );
  }
}
