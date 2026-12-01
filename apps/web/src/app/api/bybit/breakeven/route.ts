import { NextRequest, NextResponse } from "next/server";
import { bybitPost, getBybitInstrumentSpec, roundPriceToTick } from "@/lib/bybit";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

/**
 * Modifies Stop Loss and/or Take Profit on an open Bybit position:
 * - Supports 1-click Move to Breakeven (`entryPrice`)
 * - Supports custom editable `stopLoss` and `takeProfit` prices on any live position!
 */
export async function POST(req: NextRequest) {
  try {
    const resolved = await resolveUserBybit("manual");
    if (!resolved.ok || !resolved.creds) {
      return NextResponse.json(
        { ok: false, error: resolved.error || "Broker connection required." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const symbol = String(body.symbol || "BTCUSDT").toUpperCase();
    const spec = await getBybitInstrumentSpec(symbol, resolved.creds.environment);

    const payload: Record<string, unknown> = {
      category: "linear",
      symbol,
      tpslMode: "Full",
      positionIdx: 0,
    };

    if (Number(body.stopLoss) > 0) {
      payload.stopLoss = roundPriceToTick(Number(body.stopLoss), spec.tickSize);
    } else if (Number(body.entryPrice) > 0) {
      payload.stopLoss = roundPriceToTick(Number(body.entryPrice), spec.tickSize);
    }

    if (Number(body.takeProfit) > 0) {
      payload.takeProfit = roundPriceToTick(Number(body.takeProfit), spec.tickSize);
    }

    const { data } = await bybitPost("/v5/position/trading-stop", payload, resolved.creds);
    if (data.retCode !== 0 && data.retCode !== 34040) {
      return NextResponse.json(
        { ok: false, error: data.retMsg || `Bybit error ${data.retCode}` },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      symbol,
      stopLoss: payload.stopLoss,
      takeProfit: payload.takeProfit,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Stop modification failed" },
      { status: 500 }
    );
  }
}
