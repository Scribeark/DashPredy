import { NextRequest, NextResponse } from "next/server";
import {
  bybitPost,
  getBybitInstrumentSpec,
  resolveBybitCreds,
  roundPriceToTick,
  roundToStep,
  syncBybitAccount,
} from "@/lib/bybit";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const creds = resolveBybitCreds({ environment: "DEMO" });

    const symbol = String(body.symbol || "BTCUSDT").toUpperCase().replace("/", "");
    const sideUpper = String(body.side || "BUY").toUpperCase();
    const isBuy = sideUpper === "BUY" || sideUpper === "LONG";
    const sideDir = isBuy ? 1 : -1;

    const riskPct = Math.min(0.02, Math.max(0.001, Number(body.riskPct || 0.005)));
    const rrRatio = Math.min(6, Math.max(1.0, Number(body.rrRatio || 2.5)));
    const stopPct = Math.min(0.05, Math.max(0.003, Number(body.stopPct || 0.012)));

    const [spec, acct] = await Promise.all([
      getBybitInstrumentSpec(symbol, creds.environment),
      syncBybitAccount(creds),
    ]);

    const refPrice = isBuy ? spec.ask1Price : spec.bid1Price;
    const rawSl = body.sl ? Number(body.sl) : refPrice * (1 - sideDir * stopPct);
    const slDist = Math.abs(refPrice - rawSl);
    const rawTp = body.tp ? Number(body.tp) : refPrice + sideDir * slDist * rrRatio;

    const baseEquity = acct.usdtBalance > 0 ? acct.usdtBalance : acct.walletBalance;
    const riskUsd = baseEquity * riskPct;
    const rawQty = riskUsd / Math.max(slDist, refPrice * 0.001);
    const clampedQty = Math.min(
      spec.maxOrderQty,
      Math.max(spec.minOrderQty, rawQty)
    );
    const qtyStr = roundToStep(clampedQty, spec.qtyStep);
    const slStr = roundPriceToTick(rawSl, spec.tickSize);
    const tpStr = roundPriceToTick(rawTp, spec.tickSize);

    const orderRes = await bybitPost(
      "/v5/order/create",
      {
        category: "linear",
        symbol: spec.symbol,
        side: isBuy ? "Buy" : "Sell",
        orderType: "Market",
        qty: qtyStr,
        stopLoss: slStr,
        takeProfit: tpStr,
        slTriggerBy: "MarkPrice",
        tpTriggerBy: "MarkPrice",
        tpslMode: "Full",
        timeInForce: "IOC",
      },
      creds
    );

    if (orderRes.data.retCode !== 0) {
      return NextResponse.json(
        {
          ok: false,
          error: `Bybit rejected order (${orderRes.data.retCode}): ${orderRes.data.retMsg}`,
          latencyMs: orderRes.latencyMs,
        },
        { status: 400 }
      );
    }

    return NextResponse.json({
      ok: true,
      orderId: orderRes.data.result?.orderId,
      symbol: spec.symbol,
      side: isBuy ? "BUY" : "SELL",
      qty: Number(qtyStr),
      entryPrice: refPrice,
      stopLoss: Number(slStr),
      takeProfit: Number(tpStr),
      riskUsd: Number(riskUsd.toFixed(2)),
      rrRatio,
      latencyMs: orderRes.latencyMs,
      venue: "Bybit Demo Trading (api-demo.bybit.com)",
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Bybit execution failed" },
      { status: 500 }
    );
  }
}
