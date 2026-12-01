import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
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

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("trade_approvals")
    .select("*")
    .eq("user_id", user.id)
    .order("created_at", { ascending: false })
    .limit(25);

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, approvals: data || [] });
}

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const action = String(body.action || "queue"); // "queue" | "approve" | "reject"

    if (action === "queue") {
      const { data, error } = await supabase
        .from("trade_approvals")
        .insert({
          user_id: user.id,
          symbol: String(body.symbol || "BTCUSDT").toUpperCase(),
          side: String(body.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY",
          strategy_name: String(body.strategyName || "AI Gatekeeper"),
          timeframe: String(body.timeframe || "15m"),
          entry_price: Number(body.entry || 0),
          sl_price: Number(body.stopLoss || 0),
          tp_price: Number(body.takeProfit || 0),
          risk_pct: Number(body.riskPct || 0.005),
          ai_confidence: Number(body.aiConfidence || 78),
          expected_r: Number(body.expectedR || 0.28),
          reason: String(body.reason || "Queued for human-in-the-loop approval."),
          status: "pending",
          execution_venue: String(body.symbol || "").toUpperCase().endsWith("USDT")
            ? "BYBIT_DEMO"
            : "MT5_EA",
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
      return NextResponse.json({ ok: false, error: "Approval request not found" }, { status: 404 });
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

    // Approve & Execute immediately on Bybit Demo (or queue MT5 command)
    if (action === "approve") {
      let orderId = "MT5_QUEUED";
      let execError: string | null = null;

      if (String(item.symbol).endsWith("USDT")) {
        const creds = resolveBybitCreds();
        if (creds) {
          try {
            const [spec, acct] = await Promise.all([
              getBybitInstrumentSpec(item.symbol, creds.environment),
              syncBybitAccount(creds),
            ]);
            const equity = acct.usdtBalance > 0 ? acct.usdtBalance : acct.totalEquity || 50000;
            const entry = spec.lastPrice || Number(item.entry_price);
            const stopDist = Math.max(
              Math.abs(entry - Number(item.sl_price)),
              entry * 0.005
            );
            const riskDollars = equity * Number(item.risk_pct || 0.005);
            const rawQty = riskDollars / stopDist;
            const qty = roundToStep(Math.max(spec.minOrderQty, rawQty), spec.qtyStep);
            const sl = roundPriceToTick(Number(item.sl_price), spec.tickSize);
            const tp = roundPriceToTick(Number(item.tp_price), spec.tickSize);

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
          } catch (err) {
            execError = err instanceof Error ? err.message : "Bybit order execution error";
          }
        }
      }

      const { data, error } = await supabase
        .from("trade_approvals")
        .update({
          status: execError ? "failed" : "executed",
          execution_order_id: orderId,
          decided_at: new Date().toISOString(),
        })
        .eq("id", approvalId)
        .select("*")
        .single();

      if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
      if (execError) {
        return NextResponse.json({ ok: false, error: execError, approval: data }, { status: 500 });
      }
      return NextResponse.json({ ok: true, approval: data, orderId });
    }

    return NextResponse.json({ ok: false, error: "Invalid action" }, { status: 400 });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Approval action failed" },
      { status: 500 }
    );
  }
}
