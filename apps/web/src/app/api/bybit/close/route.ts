import { NextRequest, NextResponse } from "next/server";
import { bybitPost, resolveBybitCreds, syncBybitAccount } from "@/lib/bybit";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const creds = resolveBybitCreds({ environment: "DEMO" });

    if (body.flattenAll) {
      const acct = await syncBybitAccount(creds);
      const closed: string[] = [];
      for (const pos of acct.positions) {
        const res = await bybitPost(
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
        if (res.data.retCode === 0) closed.push(pos.symbol);
      }
      return NextResponse.json({
        ok: true,
        closedCount: closed.length,
        closedSymbols: closed,
      });
    }

    const symbol = String(body.symbol || "").toUpperCase().replace("/", "");
    const side = String(body.side || "BUY").toUpperCase();
    const size = String(body.size || "");
    if (!symbol || !size) {
      return NextResponse.json({ ok: false, error: "symbol and size are required" }, { status: 400 });
    }

    const closeRes = await bybitPost(
      "/v5/order/create",
      {
        category: "linear",
        symbol,
        side: side === "BUY" ? "Sell" : "Buy",
        orderType: "Market",
        qty: size,
        reduceOnly: true,
        timeInForce: "IOC",
      },
      creds
    );

    if (closeRes.data.retCode !== 0) {
      return NextResponse.json(
        { ok: false, error: `Bybit close failed (${closeRes.data.retCode}): ${closeRes.data.retMsg}` },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      orderId: closeRes.data.result?.orderId,
      symbol,
      latencyMs: closeRes.latencyMs,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Close error" },
      { status: 500 }
    );
  }
}
