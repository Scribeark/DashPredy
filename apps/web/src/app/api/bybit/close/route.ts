import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { bybitPost, syncBybitAccount } from "@/lib/bybit";
import { closeIqOptionPosition, syncIqOptionAccount } from "@/lib/iqoption";
import { closeUniversalBrokerPositions } from "@/lib/universalBroker";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const flattenAll = Boolean(body.flattenAll);
    const resolved = await resolveUserBybit(flattenAll ? "flatten" : "manual");

    if (!resolved.ok) {
      return NextResponse.json(
        { ok: false, error: resolved.error || "Broker connection required." },
        { status: 403 }
      );
    }

    const supabase = await createServerSupabaseClient();
    let closedCount = 0;

    // IQ Option active broker close path
    if (resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
      const iqSnap = await syncIqOptionAccount(
        resolved.iqOptionToken,
        resolved.iqOptionEnv || "DEMO"
      );
      const targetId = body.positionId ? String(body.positionId) : null;
      const targets = flattenAll
        ? iqSnap.positions
        : targetId
        ? iqSnap.positions.filter((p) => String(p.id) === targetId)
        : iqSnap.positions.filter(
            (p) => p.symbol.toUpperCase() === String(body.symbol || "").toUpperCase()
          );

      for (const pos of targets) {
        const closed = await closeIqOptionPosition(resolved.iqOptionToken, pos.id, pos.gateway);
        if (!closed.ok) continue;
        closedCount++;
        if (resolved.userId) {
          let upd = supabase
            .from("trade_history")
            .update({
              status: "CLOSED",
              exit_price: pos.markPrice,
              realized_pnl: pos.unrealisedPnl,
              closed_at: new Date().toISOString(),
            })
            .eq("user_id", resolved.userId)
            .eq("broker_type", "IQ_OPTION")
            .eq("symbol", pos.symbol.toUpperCase())
            .eq("status", "OPEN");
          if (resolved.accountId) upd = upd.eq("broker_account_id", resolved.accountId);
          await upd;
        }
      }
      return NextResponse.json({ ok: true, closedCount });
    }

    if (!resolved.creds) {
      if (!resolved.userId || !resolved.accountId) {
        return NextResponse.json(
          { ok: false, error: resolved.error || "Active broker does not support direct close." },
          { status: 403 }
        );
      }
      const uniClosed = await closeUniversalBrokerPositions({
        supabase,
        userId: resolved.userId,
        accountId: resolved.accountId,
        brokerType: resolved.providerTag || resolved.brokerType || "PAPER",
        positionId: body.positionId ? String(body.positionId) : null,
        symbol: body.symbol ? String(body.symbol) : null,
        flattenAll,
      });
      return NextResponse.json({ ok: true, closedCount: uniClosed.closedCount });
    }

    const creds = resolved.creds;
    const acct = await syncBybitAccount(creds);
    const targets = flattenAll
      ? acct.positions
      : acct.positions.filter(
          (p) => p.symbol.toUpperCase() === String(body.symbol || "").toUpperCase()
        );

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
      if (data.retCode === 0) {
        closedCount++;
        if (resolved.userId) {
          let upd = supabase
            .from("trade_history")
            .update({
              status: "CLOSED",
              exit_price: pos.markPrice,
              realized_pnl: pos.unrealisedPnl,
              closed_at: new Date().toISOString(),
            })
            .eq("user_id", resolved.userId)
            .eq("broker_type", resolved.brokerType || "BYBIT")
            .eq("symbol", pos.symbol.toUpperCase())
            .eq("status", "OPEN");
          if (resolved.accountId) upd = upd.eq("broker_account_id", resolved.accountId);
          await upd;
        }
      }
    }

    return NextResponse.json({ ok: true, closedCount });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Close failed" },
      { status: 500 }
    );
  }
}
