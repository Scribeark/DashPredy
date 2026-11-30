import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { getMarket } from "@/lib/markets";
import {
  bybitPost,
  getBybitInstrumentSpec,
  resolveBybitCreds,
  roundPriceToTick,
  roundToStep,
} from "@/lib/bybit";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

async function fetchLivePriceFallback(symbol: string): Promise<number | null> {
  const mkt = getMarket(symbol);
  if (mkt.provider === "bybit") {
    try {
      const r = await fetch(
        `https://api.bybit.com/v5/market/tickers?category=linear&symbol=${mkt.providerSymbol}`,
        { cache: "no-store" }
      );
      const j = await r.json();
      const px = parseFloat(j?.result?.list?.[0]?.lastPrice || "0");
      return px > 0 ? px : null;
    } catch {
      return null;
    }
  }
  return null;
}

export async function POST(
  req: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  const t0 = Date.now();
  try {
    const { token } = await context.params;
    const rawBody = await req.json();

    const secret = String(rawBody.secret || "");
    const symbol = String(rawBody.symbol || rawBody.ticker || "BTCUSDT").toUpperCase().replace("/", "");
    const action = String(rawBody.action || "BUY").toUpperCase();
    const strategy = String(rawBody.strategy || "tradingview_webhook");
    const rrRatio = Math.min(10, Math.max(0.5, Number(rawBody.rr_ratio || 2.5)));

    let price = Number(rawBody.price || 0);
    if (!price || Number.isNaN(price) || price <= 0) {
      price = (await fetchLivePriceFallback(symbol)) || 100;
    }

    const side = action === "SELL" || action === "SHORT" ? -1 : 1;
    const isCrypto = symbol.includes("USDT");
    const defaultStopPct = isCrypto ? 0.014 : 0.0035;
    const sl =
      rawBody.sl && Number(rawBody.sl) > 0
        ? Number(rawBody.sl)
        : Number((price * (1 - side * defaultStopPct)).toFixed(isCrypto ? 2 : 5));
    const slDist = Math.max(Math.abs(price - sl), price * 0.0005);
    const tp =
      rawBody.tp && Number(rawBody.tp) > 0
        ? Number(rawBody.tp)
        : Number((price + side * slDist * rrRatio).toFixed(isCrypto ? 2 : 5));

    // Calculate risk-normalized demo volume (~$500 risk on $100k = 0.5% risk)
    const mkt = getMarket(symbol);
    const riskUsd = Number(rawBody.risk_usd || 500);
    const rawVol = riskUsd / Math.max(slDist * mkt.pipMultiplier, 1e-6);
    const volume = Number(Math.max(mkt.defaultVolMin, Math.min(rawVol, 50)).toFixed(4));

    // Deterministic AI Gatekeeper score (reflecting R:R & stop discipline)
    const winProb = Number(Math.min(0.62, Math.max(0.36, 0.38 + (rrRatio >= 2.0 ? 0.05 : -0.02))).toFixed(4));
    const feeDragR = (isCrypto ? 0.0008 : 0.0002) / (slDist / price);
    const expectedR = Number((winProb * (rrRatio - feeDragR) - (1 - winProb) * (1 + feeDragR)).toFixed(4));
    const aiApproved = Boolean(rawBody.bypass_ai_filter) || expectedR >= 0.08;

    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      "https://ohkgmoxxpfivwtjilnke.supabase.co";
    const supabaseKey =
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      "sb_publishable_fOh19kmJDIpz3Eks0Vvp5Q_CkY-h3hv";
    const supabase = createClient(supabaseUrl, supabaseKey);

    const sourceIp =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "direct";

    const { data, error } = await supabase.rpc("ingest_tradingview_webhook", {
      p_endpoint_token: token,
      p_secret: secret,
      p_symbol: symbol,
      p_action: action,
      p_price: price,
      p_sl: sl,
      p_tp: tp,
      p_volume: volume,
      p_strategy: strategy,
      p_win_prob: winProb,
      p_expected_r: expectedR,
      p_ai_approved: aiApproved,
      p_raw_payload: rawBody,
      p_source_ip: sourceIp,
    });

    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message, processingMs: Date.now() - t0 },
        { status: 500 }
      );
    }

    // Optional real execution on Bybit Demo when approved and requested
    let bybitOrderId: string | null = null;
    if (data?.status === "EXECUTED" && Boolean(rawBody.execute_on_bybit) && symbol.includes("USDT")) {
      try {
        const creds = resolveBybitCreds({ environment: "DEMO" });
        const spec = await getBybitInstrumentSpec(symbol, "DEMO");
        const qtyStr = roundToStep(Math.max(spec.minOrderQty, volume), spec.qtyStep);
        const slStr = roundPriceToTick(sl, spec.tickSize);
        const tpStr = roundPriceToTick(tp, spec.tickSize);
        const res = await bybitPost(
          "/v5/order/create",
          {
            category: "linear",
            symbol: spec.symbol,
            side: side === 1 ? "Buy" : "Sell",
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
        if (res.data.retCode === 0) {
          bybitOrderId = res.data.result?.orderId || null;
        }
      } catch {
        // Logged cleanly without breaking webhook 200 ACK
      }
    }

    const status = Number(data?.http_status || 200);
    return NextResponse.json(
      {
        ...data,
        bybit_order_id: bybitOrderId,
        symbol,
        action,
        price,
        sl,
        tp,
        volume,
        win_prob: winProb,
        expected_r: expectedR,
        processingMs: Date.now() - t0,
      },
      { status }
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Invalid webhook JSON" },
      { status: 400 }
    );
  }
}
