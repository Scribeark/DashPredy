import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  bybitPost,
  getBybitInstrumentSpec,
  roundPriceToTick,
  roundToStep,
  syncBybitAccount,
} from "@/lib/bybit";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  const started = Date.now();
  try {
    const body = await req.json();
    const isBot = Boolean(body.fromBot);
    const resolved = await resolveUserBybit(isBot ? "bot" : "manual");

    if (!resolved.ok || !resolved.creds) {
      return NextResponse.json(
        {
          ok: false,
          error:
            resolved.error ||
            "Connect your own Bybit API key under Brokers before placing orders.",
        },
        { status: 403 }
      );
    }

    const creds = resolved.creds;
    const symbol = String(body.symbol || "BTCUSDT").toUpperCase().replace("/", "");
    const side = String(body.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
    const orderType = String(body.orderType || "Market") === "Limit" ? "Limit" : "Market";
    const leverage = Math.min(50, Math.max(1, Math.round(Number(body.leverage || 10))));

    const [spec, acct] = await Promise.all([
      getBybitInstrumentSpec(symbol, creds.environment),
      syncBybitAccount(creds),
    ]);

    // Optional leverage update (best-effort; Bybit returns retCode 110043 if already set)
    if (body.leverage) {
      try {
        await bybitPost(
          "/v5/position/set-leverage",
          {
            category: "linear",
            symbol,
            buyLeverage: String(leverage),
            sellLeverage: String(leverage),
          },
          creds
        );
      } catch {}
    }

    const equity = acct.usdtBalance > 0 ? acct.usdtBalance : acct.totalEquity;
    if (!equity || equity <= 0) {
      return NextResponse.json(
        { ok: false, error: "Insufficient USDT balance on your connected Bybit account." },
        { status: 400 }
      );
    }

    const rawEntry =
      orderType === "Limit" && Number(body.entryPrice) > 0
        ? Number(body.entryPrice)
        : spec.lastPrice;

    // Resolve editable Stop Loss & Take Profit prices (or fallback distance)
    const defaultStopDist = rawEntry * Number(body.stopDistancePct || 0.008);
    const rr = Math.max(0.5, Number(body.rr || 2.5));

    const rawSl =
      Number(body.stopLoss) > 0
        ? Number(body.stopLoss)
        : side === "BUY"
        ? rawEntry - defaultStopDist
        : rawEntry + defaultStopDist;

    const actualStopDist = Math.max(Math.abs(rawEntry - rawSl), spec.tickSize * 2);

    const rawTp =
      Number(body.takeProfit) > 0
        ? Number(body.takeProfit)
        : side === "BUY"
        ? rawEntry + actualStopDist * rr
        : rawEntry - actualStopDist * rr;

    // Validate directional sanity of SL & TP
    if (side === "BUY" && rawSl >= rawEntry) {
      return NextResponse.json(
        { ok: false, error: "For a BUY order, Stop Loss must be below Entry price." },
        { status: 400 }
      );
    }
    if (side === "SELL" && rawSl <= rawEntry) {
      return NextResponse.json(
        { ok: false, error: "For a SELL order, Stop Loss must be above Entry price." },
        { status: 400 }
      );
    }

    // Solve Quantity from explicit `qty` (Fixed Lot) OR `riskUsd` ($) OR `riskPct` (%)
    let rawQty = 0;
    if (Number(body.qty) > 0) {
      rawQty = Number(body.qty);
    } else if (Number(body.riskUsd) > 0) {
      const cappedRiskUsd = Math.min(Number(body.riskUsd), resolved.maxRiskUsdCap);
      rawQty = cappedRiskUsd / actualStopDist;
    } else {
      const riskPct = Math.min(5, Math.max(0.05, Number(body.riskPct || 0.5)));
      const riskDollars = Math.min(equity * (riskPct / 100), resolved.maxRiskUsdCap);
      rawQty = riskDollars / actualStopDist;
    }

    // Enforce user's personal max lot cap & exchange bounds
    const boundedQty = Math.min(
      resolved.maxLotCap,
      spec.maxOrderQty,
      Math.max(spec.minOrderQty, rawQty)
    );
    const qty = roundToStep(boundedQty, spec.qtyStep);
    const slStr = roundPriceToTick(rawSl, spec.tickSize);
    const tpStr = roundPriceToTick(rawTp, spec.tickSize);
    const entryStr = roundPriceToTick(rawEntry, spec.tickSize);

    const orderPayload: Record<string, unknown> = {
      category: "linear",
      symbol,
      side: side === "BUY" ? "Buy" : "Sell",
      orderType,
      qty,
      timeInForce: orderType === "Limit" ? "GTC" : "IOC",
      tpslMode: "Full",
      stopLoss: slStr,
      takeProfit: tpStr,
      slOrderType: "Market",
      tpOrderType: "Market",
    };
    if (orderType === "Limit") {
      orderPayload.price = entryStr;
    }

    const { data } = await bybitPost("/v5/order/create", orderPayload, creds);
    if (data.retCode !== 0) {
      return NextResponse.json(
        { ok: false, error: data.retMsg || `Bybit rejected order (${data.retCode})` },
        { status: 400 }
      );
    }

    const realizedRiskUsd = Number((Number(qty) * actualStopDist).toFixed(2));
    const tradeOrigin = ["MANUAL", "TRADING_BOT", "AI"].includes(String(body.origin || "").toUpperCase())
      ? String(body.origin).toUpperCase()
      : isBot
      ? "TRADING_BOT"
      : "MANUAL";

    // Log opened trade into persistent trade_history with origin tag (best-effort)
    try {
      const supabase = await createServerSupabaseClient();
      if (resolved.userId) {
        await supabase.from("trade_history").insert({
          user_id: resolved.userId,
          broker_account_id: resolved.accountId || null,
          broker_label: resolved.accountLabel || "Bybit Demo",
          broker_type: resolved.brokerType || "BYBIT",
          broker_order_id: data.result?.orderId || null,
          symbol,
          side,
          status: "OPEN",
          origin: tradeOrigin,
          strategy_name: String(body.strategyName || (tradeOrigin === "MANUAL" ? "Manual Order" : "Auto-Bot")),
          qty: Number(qty),
          entry_price: Number(entryStr),
          sl_price: Number(slStr),
          tp_price: Number(tpStr),
          ai_confidence: body.aiConfidence != null ? Number(body.aiConfidence) : null,
        });
      }
    } catch {}

    return NextResponse.json({
      ok: true,
      orderId: data.result?.orderId,
      symbol,
      side,
      orderType,
      origin: tradeOrigin,
      qty,
      entry: Number(entryStr),
      stopLoss: slStr,
      takeProfit: tpStr,
      riskUsd: realizedRiskUsd,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Order execution failed" },
      { status: 500 }
    );
  }
}
