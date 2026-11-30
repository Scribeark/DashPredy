import { NextRequest, NextResponse } from "next/server";
import {
  bybitPost,
  getBybitInstrumentSpec,
  resolveBybitCreds,
  roundPriceToTick,
} from "@/lib/bybit";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const creds = resolveBybitCreds({ environment: "DEMO" });
    const symbol = String(body.symbol || "").toUpperCase().replace("/", "");
    const entryPrice = Number(body.entryPrice || 0);
    if (!symbol || entryPrice <= 0) {
      return NextResponse.json({ ok: false, error: "symbol and entryPrice required" }, { status: 400 });
    }

    const spec = await getBybitInstrumentSpec(symbol, creds.environment);
    const beSl = roundPriceToTick(entryPrice, spec.tickSize);

    const res = await bybitPost(
      "/v5/position/trading-stop",
      {
        category: "linear",
        symbol,
        positionIdx: 0,
        stopLoss: beSl,
        slTriggerBy: "MarkPrice",
      },
      creds
    );

    if (res.data.retCode !== 0) {
      return NextResponse.json(
        { ok: false, error: `Bybit BE modify failed (${res.data.retCode}): ${res.data.retMsg}` },
        { status: 400 }
      );
    }

    return NextResponse.json({ ok: true, symbol, newStopLoss: Number(beSl), latencyMs: res.latencyMs });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Breakeven error" },
      { status: 500 }
    );
  }
}
