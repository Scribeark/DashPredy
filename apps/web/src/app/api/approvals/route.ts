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

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const [resolved, { data, error }] = await Promise.all([
    resolveUserBybit("read"),
    supabase
      .from("trade_approvals")
      .select("*")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(40),
  ]);

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  if (!resolved.connected) {
    return NextResponse.json({ ok: true, approvals: [] });
  }

  const activeType = String(resolved.providerTag || resolved.brokerType || "").toUpperCase();
  const activeLabel = String(resolved.accountLabel || "").toLowerCase();

  // Strictly isolate approvals to the active broker so old broker approvals never bleed across
  const filtered = (data || []).filter((row) => {
    const v = String(row.execution_venue || "").trim().toLowerCase();
    if (!v) return false;
    if (activeLabel && v === activeLabel) return true;
    if (activeType === "BYBIT" && v.includes("bybit")) return true;
    if (activeType === "IQ_OPTION" && v.includes("iq")) return true;
    if (activeType === "OKX" && v.includes("okx")) return true;
    if (activeType === "BINANCE" && v.includes("binance")) return true;
    if (activeType === "DERIV" && v.includes("deriv")) return true;
    if (activeType === "PAPER" && v.includes("paper")) return true;
    return v === activeType.toLowerCase();
  });

  return NextResponse.json({ ok: true, approvals: filtered });
}

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "queue");

    if (action === "queue") {
      const resolved = await resolveUserBybit("read");
      const venueTag =
        resolved.connected && (resolved.accountLabel || resolved.providerTag || resolved.brokerType)
          ? String(resolved.accountLabel || resolved.providerTag || resolved.brokerType)
          : String(body.symbol || "").toUpperCase().endsWith("USDT")
          ? "BYBIT"
          : "MT5_EA";
      const { data, error } = await supabase
        .from("trade_approvals")
        .insert({
          user_id: user.id,
          symbol: String(body.symbol || "BTCUSDT").toUpperCase(),
          side: String(body.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY",
          strategy_name: String(body.strategyName || "Signal"),
          timeframe: String(body.timeframe || "15m"),
          entry_price: Number(body.entry || 0),
          sl_price: Number(body.stopLoss || 0),
          tp_price: Number(body.takeProfit || 0),
          risk_pct: Number(body.riskPct || 0.005),
          ai_confidence: Number(body.aiConfidence || 75),
          expected_r: Number(body.expectedR || 0.25),
          reason: String(body.reason || ""),
          status: "pending",
          execution_venue: venueTag,
        })
        .select("*")
        .single();

      if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, approval: data });
    }

    const approvalId = String(body.id || "");
    if (!approvalId) {
      return NextResponse.json({ ok: false, error: "Missing approval id" }, { status: 400 });
    }

    const { data: item } = await supabase
      .from("trade_approvals")
      .select("*")
      .eq("id", approvalId)
      .eq("user_id", user.id)
      .maybeSingle();

    if (!item) {
      return NextResponse.json({ ok: false, error: "Approval not found" }, { status: 404 });
    }

    if (action === "reject") {
      const { data, error } = await supabase
        .from("trade_approvals")
        .update({ status: "rejected", decided_at: new Date().toISOString() })
        .eq("id", approvalId)
        .select("*")
        .single();
      if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
      return NextResponse.json({ ok: true, approval: data });
    }

    if (action === "approve") {
      let orderId = "MT5_QUEUED";
      let execError: string | null = null;

      // Support inline user edits to SL, TP, Qty, or Risk $ right at approval time!
      const finalSl = Number(body.stopLoss) > 0 ? Number(body.stopLoss) : Number(item.sl_price);
      const finalTp = Number(body.takeProfit) > 0 ? Number(body.takeProfit) : Number(item.tp_price);

      if (String(item.symbol).endsWith("USDT")) {
        const resolved = await resolveUserBybit("manual");
        if (!resolved.ok || !resolved.creds) {
          return NextResponse.json(
            {
              ok: false,
              error:
                resolved.error ||
                "Connect your Bybit API key under Brokers before approving orders.",
            },
            { status: 403 }
          );
        }
        try {
          const creds = resolved.creds;
          const [spec, acct] = await Promise.all([
            getBybitInstrumentSpec(item.symbol, creds.environment),
            syncBybitAccount(creds),
          ]);
          const equity = acct.usdtBalance > 0 ? acct.usdtBalance : acct.totalEquity || 50000;
          const entry = spec.lastPrice || Number(item.entry_price);
          const stopDist = Math.max(Math.abs(entry - finalSl), entry * 0.004);
          const rawQty =
            Number(body.qty) > 0
              ? Number(body.qty)
              : Number(body.riskUsd) > 0
              ? Math.min(Number(body.riskUsd), resolved.maxRiskUsdCap) / stopDist
              : (equity * Number(item.risk_pct || 0.005)) / stopDist;

          const boundedQty = Math.min(
            resolved.maxLotCap,
            spec.maxOrderQty,
            Math.max(spec.minOrderQty, rawQty)
          );
          const qty = roundToStep(boundedQty, spec.qtyStep);
          const sl = roundPriceToTick(finalSl, spec.tickSize);
          const tp = roundPriceToTick(finalTp, spec.tickSize);

          const { data: orderRes } = await bybitPost(
            "/v5/order/create",
            {
              category: "linear",
              symbol: item.symbol,
              side: item.side === "SELL" ? "Sell" : "Buy",
              orderType: "Market",
              qty: String(qty),
              timeInForce: "IOC",
              tpslMode: "Full",
              stopLoss: String(sl),
              takeProfit: String(tp),
            },
            creds
          );
          if (orderRes.retCode !== 0) {
            throw new Error(orderRes.retMsg || `Bybit error ${orderRes.retCode}`);
          }
          orderId = orderRes.result?.orderId || "BYBIT_FILLED";
          try {
            await supabase.from("trade_history").insert({
              user_id: user.id,
              broker_account_id: resolved.accountId || null,
              broker_label: resolved.accountLabel || "Bybit Demo",
              broker_type: resolved.brokerType || "BYBIT",
              broker_order_id: orderId,
              symbol: item.symbol,
              side: item.side,
              status: "OPEN",
              origin: "AI",
              strategy_name: item.strategy_name || "AI Signal",
              qty: Number(qty),
              entry_price: Number(entry),
              sl_price: Number(sl),
              tp_price: Number(tp),
              ai_confidence: item.ai_confidence != null ? Number(item.ai_confidence) : null,
            });
          } catch {}
        } catch (err) {
          execError = err instanceof Error ? err.message : "Order execution failed";
        }
      }

      const { data, error } = await supabase
        .from("trade_approvals")
        .update({
          sl_price: finalSl,
          tp_price: finalTp,
          status: execError ? "failed" : "executed",
          execution_order_id: orderId,
          decided_at: new Date().toISOString(),
        })
        .eq("id", approvalId)
        .select("*")
        .single();

      if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
      if (execError) {
        return NextResponse.json({ ok: false, error: execError, approval: data }, { status: 400 });
      }
      return NextResponse.json({ ok: true, approval: data, orderId });
    }

    return NextResponse.json({ ok: false, error: "Invalid action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Approval failed" },
      { status: 500 }
    );
  }
}
