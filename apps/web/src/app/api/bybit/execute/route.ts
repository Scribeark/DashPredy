import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  bybitPost,
  getBybitInstrumentSpec,
  roundPriceToTick,
  roundToStep,
  syncBybitAccount,
} from "@/lib/bybit";
import {
  openIqOptionOrder,
  resolveIqOptionGateway,
  syncIqOptionAccount,
} from "@/lib/iqoption";
import { fetchBrokerCandles } from "@/lib/marketFeeds";
import {
  executeUniversalBrokerOrder,
  syncUniversalBrokerAccount,
} from "@/lib/universalBroker";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  const started = Date.now();
  try {
    const body = await req.json();
    const isBot = Boolean(body.fromBot);
    const resolved = await resolveUserBybit(isBot ? "bot" : "manual");

    if (!resolved.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: resolved.error || "Connect and activate a brokerage under Brokers before placing orders.",
        },
        { status: 403 }
      );
    }

    const symbol = String(body.symbol || "BTCUSDT").toUpperCase().replace("/", "");
    const side = String(body.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
    const orderType = String(body.orderType || "Market") === "Limit" ? "Limit" : "Market";
    const tradeOrigin = ["MANUAL", "TRADING_BOT", "AI"].includes(String(body.origin || "").toUpperCase())
      ? String(body.origin).toUpperCase()
      : isBot
      ? "TRADING_BOT"
      : "MANUAL";

    // IQ Option live execution path (Forex, Crypto, Metals & Indices) — parallel sync + candle fetch
    if (resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
      let refPrice = Number(body.entryPrice || 0);
      const [iqSnap, candleRes] = await Promise.all([
        syncIqOptionAccount(resolved.iqOptionToken, resolved.iqOptionEnv || "DEMO"),
        refPrice <= 0 ? fetchBrokerCandles(symbol, "15", 30, "auto").catch(() => null) : Promise.resolve(null),
      ]);
      const iqEquity = iqSnap.totalEquity > 0 ? iqSnap.totalEquity : iqSnap.walletBalance;
      if (!iqSnap.balanceId || iqEquity <= 0) {
        return NextResponse.json(
          { ok: false, error: "Insufficient balance on your connected IQ Option account." },
          { status: 400 }
        );
      }

      const gw = resolveIqOptionGateway(symbol);
      if (refPrice <= 0 && candleRes?.bars?.length) {
        refPrice = candleRes.bars[candleRes.bars.length - 1].close;
      }
      if (refPrice <= 0) {
        return NextResponse.json(
          { ok: false, error: `Could not resolve live market price for ${symbol}.` },
          { status: 400 }
        );
      }

      const defaultStopDist = refPrice * Number(body.stopDistancePct || (gw === "marginal-forex" ? 0.002 : 0.008));
      const rr = Math.max(0.5, Number(body.rr || 2.5));
      const rawSl =
        Number(body.stopLoss) > 0
          ? Number(body.stopLoss)
          : side === "BUY"
          ? refPrice - defaultStopDist
          : refPrice + defaultStopDist;
      const stopDist = Math.abs(refPrice - rawSl);
      const rawTp =
        Number(body.takeProfit) > 0
          ? Number(body.takeProfit)
          : side === "BUY"
          ? refPrice + stopDist * rr
          : refPrice - stopDist * rr;

      if (side === "BUY" && rawSl >= refPrice) {
        return NextResponse.json({ ok: false, error: "For a BUY order, Stop Loss must be below Entry price." }, { status: 400 });
      }
      if (side === "SELL" && rawSl <= refPrice) {
        return NextResponse.json({ ok: false, error: "For a SELL order, Stop Loss must be above Entry price." }, { status: 400 });
      }

      let riskUsd = Math.min(iqEquity * 0.005, resolved.maxRiskUsdCap);
      if (Number(body.riskUsd) > 0) {
        riskUsd = Math.min(Number(body.riskUsd), resolved.maxRiskUsdCap);
      } else if (Number(body.riskPct) > 0) {
        const pct = Math.min(5, Math.max(0.05, Number(body.riskPct)));
        riskUsd = Math.min(iqEquity * (pct / 100), resolved.maxRiskUsdCap);
      }

      const reqLev =
        gw === "marginal-forex"
          ? Math.max(50, Number(body.leverage || 50))
          : Math.min(20, Math.max(5, Number(body.leverage || 10)));

      const placed = await openIqOptionOrder({
        token: resolved.iqOptionToken,
        env: resolved.iqOptionEnv || "DEMO",
        gateway: gw,
        balanceId: Number(iqSnap.balanceId),
        accountEquityUsd: iqEquity,
        symbol,
        side,
        riskUsd,
        entryPrice: refPrice,
        slPrice: rawSl,
        tpPrice: rawTp,
        requestedLeverage: reqLev,
      });

      if (!placed.ok) {
        return NextResponse.json({ ok: false, error: placed.error || "IQ Option order rejected." }, { status: 400 });
      }

      try {
        const supabase = await createServerSupabaseClient();
        if (resolved.userId) {
          await supabase.from("trade_history").insert({
            user_id: resolved.userId,
            broker_account_id: resolved.accountId || null,
            broker_label: "IQ Option",
            broker_type: "IQ_OPTION",
            broker_order_id: placed.orderId || null,
            symbol,
            side,
            status: "OPEN",
            origin: tradeOrigin,
            strategy_name: String(body.strategyName || (tradeOrigin === "MANUAL" ? "Manual Order" : "Auto-Bot")),
            qty: Number(placed.lots || 0.01),
            entry_price: refPrice,
            sl_price: rawSl,
            tp_price: rawTp,
            ai_confidence: body.aiConfidence != null ? Number(body.aiConfidence) : null,
          });
        }
      } catch {}

      return NextResponse.json({
        ok: true,
        orderId: placed.orderId,
        symbol,
        side,
        orderType: "Market",
        origin: tradeOrigin,
        qty: String(placed.lots || 0.01),
        entry: refPrice,
        stopLoss: String(rawSl),
        takeProfit: String(rawTp),
        riskUsd: Number(riskUsd.toFixed(2)),
        latencyMs: Date.now() - started,
      });
    }

    // Universal execution path for ALL other connected brokerages (Binance, OKX, OANDA, Deriv, MT5/MT4, cTrader, TradeLocker, Bitget, KuCoin, Paper, etc.)
    if (!resolved.creds) {
      if (resolved.brokerType === "IQ_OPTION" || resolved.brokerType === "BYBIT") {
        return NextResponse.json(
          {
            ok: false,
            error:
              resolved.error ||
              `${resolved.brokerType} credentials missing — refusing simulated order placement.`,
          },
          { status: 403 }
        );
      }
      if (!resolved.userId || !resolved.accountId) {
        return NextResponse.json(
          {
            ok: false,
            error: resolved.error || "Connect and activate a brokerage under Brokers before placing orders.",
          },
          { status: 403 }
        );
      }
      const supabase = await createServerSupabaseClient();
      const uniSnap = await syncUniversalBrokerAccount({
        supabase,
        userId: resolved.userId,
        accountId: resolved.accountId,
        brokerType: resolved.brokerType || "PAPER",
        providerTag: resolved.providerTag || resolved.brokerType,
        environment: resolved.environment || "DEMO",
        savedBalance: resolved.savedBalance,
        symbolMap: resolved.symbolMap,
        creds: resolved.decryptedCreds,
      });
      const uniEq = uniSnap.totalEquity > 0 ? uniSnap.totalEquity : uniSnap.walletBalance || 100000;
      let refPrice = Number(body.entryPrice || 0);
      if (refPrice <= 0) {
        const { bars } = await fetchBrokerCandles(symbol, "15", 10, "auto");
        refPrice = bars.length > 0 ? bars[bars.length - 1].close : 0;
      }
      if (refPrice <= 0) {
        return NextResponse.json(
          { ok: false, error: `Could not resolve live market price for ${symbol}.` },
          { status: 400 }
        );
      }
      const defaultDist = refPrice * Number(body.stopDistancePct || 0.005);
      const rr = Math.max(0.5, Number(body.rr || 2.5));
      const slPrice =
        Number(body.stopLoss) > 0
          ? Number(body.stopLoss)
          : side === "BUY"
          ? refPrice - defaultDist
          : refPrice + defaultDist;
      const stopDist = Math.abs(refPrice - slPrice);
      const tpPrice =
        Number(body.takeProfit) > 0
          ? Number(body.takeProfit)
          : side === "BUY"
          ? refPrice + stopDist * rr
          : refPrice - stopDist * rr;

      let riskUsd = Math.min(uniEq * 0.005, resolved.maxRiskUsdCap);
      if (Number(body.riskUsd) > 0) {
        riskUsd = Math.min(Number(body.riskUsd), resolved.maxRiskUsdCap);
      } else if (Number(body.riskPct) > 0) {
        riskUsd = Math.min(uniEq * (Math.min(5, Math.max(0.05, Number(body.riskPct))) / 100), resolved.maxRiskUsdCap);
      }

      const placed = await executeUniversalBrokerOrder({
        supabase,
        userId: resolved.userId,
        accountId: resolved.accountId,
        accountLabel: resolved.accountLabel || resolved.providerTag || "Active Broker",
        brokerType: resolved.providerTag || resolved.brokerType || "PAPER",
        symbol,
        side,
        riskUsd,
        fixedQty: Number(body.qty) > 0 ? Number(body.qty) : undefined,
        entryPrice: refPrice,
        slPrice,
        tpPrice,
        origin: tradeOrigin,
        strategyName: String(body.strategyName || (tradeOrigin === "MANUAL" ? "Manual Order" : "Auto-Bot")),
        aiConfidence: body.aiConfidence != null ? Number(body.aiConfidence) : null,
      });

      if (!placed.ok) {
        return NextResponse.json({ ok: false, error: placed.error || "Order rejected." }, { status: 400 });
      }

      return NextResponse.json({
        ok: true,
        orderId: placed.orderId,
        symbol,
        side,
        orderType,
        origin: tradeOrigin,
        qty: String(placed.qty || 0.01),
        entry: placed.entryPrice || refPrice,
        stopLoss: String(slPrice),
        takeProfit: String(tpPrice),
        riskUsd: Number(riskUsd.toFixed(2)),
        latencyMs: Date.now() - started,
      });
    }

    const creds = resolved.creds;
    const leverage = Math.min(50, Math.max(1, Math.round(Number(body.leverage || 10))));

    const [spec, acct] = await Promise.all([
      getBybitInstrumentSpec(symbol, creds.environment),
      syncBybitAccount(creds),
      body.leverage
        ? bybitPost(
            "/v5/position/set-leverage",
            {
              category: "linear",
              symbol,
              buyLeverage: String(leverage),
              sellLeverage: String(leverage),
            },
            creds
          ).catch(() => null)
        : Promise.resolve(null),
    ]);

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
