import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { bybitPost, syncBybitAccount } from "@/lib/bybit";
import {
  closeIqOptionPosition,
  IqOptionGatewayKey,
  resolveIqOptionGateway,
  syncIqOptionAccount,
} from "@/lib/iqoption";
import { closeUniversalBrokerPositions } from "@/lib/universalBroker";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function POST(req: NextRequest) {
  const started = Date.now();
  try {
    const body = await req.json();
    const flattenAll = Boolean(body.flattenAll);
    const closeNote = body.closeNote ? String(body.closeNote) : undefined;
    const resolved = await resolveUserBybit(flattenAll ? "flatten" : "manual");

    if (!resolved.ok) {
      return NextResponse.json(
        { ok: false, error: resolved.error || "Broker connection required." },
        { status: 403 }
      );
    }

    const supabase = await createServerSupabaseClient();
    const closeSymbol = String(body.symbol || "").toUpperCase();
    const closeSide = body.side ? (String(body.side).toUpperCase() === "SELL" ? "SELL" : "BUY") : null;
    const closeSize = Number(body.size || 0);
    const markPx = Number(body.markPrice || 0);
    const unrealisedUsd = body.unrealisedPnl != null ? Number(body.unrealisedPnl) : undefined;

    // IQ Option active broker close path (with zero-sync fast path!)
    if (resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
      const targetId = body.positionId ? String(body.positionId) : null;

      // Fast Path: when positionId & symbol/gateway are known, close directly with 1 MCP call (no 3-gateway sync!)
      if (!flattenAll && targetId && (body.gateway || closeSymbol)) {
        const directGw =
          (body.gateway as IqOptionGatewayKey) || resolveIqOptionGateway(closeSymbol);
        const fastClosed = await closeIqOptionPosition(
          resolved.iqOptionToken,
          targetId,
          directGw
        );
        if (fastClosed.ok) {
          if (resolved.userId) {
            let upd = supabase
              .from("trade_history")
              .update({
                status: "CLOSED",
                ...(markPx > 0 ? { exit_price: markPx } : {}),
                ...(unrealisedUsd != null && Number.isFinite(unrealisedUsd)
                  ? { realized_pnl: unrealisedUsd }
                  : {}),
                closed_at: new Date().toISOString(),
                ...(closeNote ? { notes: closeNote } : {}),
              })
              .eq("user_id", resolved.userId)
              .eq("broker_type", "IQ_OPTION")
              .eq("symbol", closeSymbol)
              .eq("status", "OPEN");
            if (resolved.accountId) upd = upd.eq("broker_account_id", resolved.accountId);
            await upd;
          }
          return NextResponse.json({
            ok: true,
            closedCount: 1,
            fastPath: true,
            latencyMs: Date.now() - started,
          });
        }
      }

      // Parallel fallback / flattenAll path
      const iqSnap = await syncIqOptionAccount(
        resolved.iqOptionToken,
        resolved.iqOptionEnv || "DEMO"
      );
      const targets = flattenAll
        ? iqSnap.positions
        : targetId
        ? iqSnap.positions.filter((p) => String(p.id) === targetId)
        : iqSnap.positions.filter((p) => p.symbol.toUpperCase() === closeSymbol);

      const results = await Promise.all(
        targets.map(async (pos) => {
          const closed = await closeIqOptionPosition(resolved.iqOptionToken!, pos.id, pos.gateway);
          if (!closed.ok) return false;
          if (resolved.userId) {
            let upd = supabase
              .from("trade_history")
              .update({
                status: "CLOSED",
                exit_price: pos.markPrice,
                realized_pnl: pos.unrealisedPnl,
                closed_at: new Date().toISOString(),
                ...(closeNote ? { notes: closeNote } : {}),
              })
              .eq("user_id", resolved.userId)
              .eq("broker_type", "IQ_OPTION")
              .eq("symbol", pos.symbol.toUpperCase())
              .eq("status", "OPEN");
            if (resolved.accountId) upd = upd.eq("broker_account_id", resolved.accountId);
            await upd;
          }
          return true;
        })
      );
      return NextResponse.json({
        ok: true,
        closedCount: results.filter(Boolean).length,
        latencyMs: Date.now() - started,
      });
    }

    // Universal broker close path (Binance, OKX, OANDA, Deriv, MT5/MT4, cTrader, TradeLocker, Paper, etc.)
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
        closeNote,
      });
      return NextResponse.json({
        ok: true,
        closedCount: uniClosed.closedCount,
        fastPath: true,
        latencyMs: Date.now() - started,
      });
    }

    // Bybit active broker close path (zero-sync fast path + parallel flatten)
    const creds = resolved.creds;
    if (!flattenAll && closeSymbol && closeSide && closeSize > 0) {
      try {
        const closeOrderSide = closeSide === "BUY" ? "Sell" : "Buy";
        const { data } = await bybitPost(
          "/v5/order/create",
          {
            category: "linear",
            symbol: closeSymbol,
            side: closeOrderSide,
            orderType: "Market",
            qty: String(closeSize),
            reduceOnly: true,
            timeInForce: "IOC",
          },
          creds
        );
        if (data.retCode === 0) {
          if (resolved.userId) {
            let upd = supabase
              .from("trade_history")
              .update({
                status: "CLOSED",
                ...(markPx > 0 ? { exit_price: markPx } : {}),
                ...(unrealisedUsd != null && Number.isFinite(unrealisedUsd)
                  ? { realized_pnl: unrealisedUsd }
                  : {}),
                closed_at: new Date().toISOString(),
                ...(closeNote ? { notes: closeNote } : {}),
              })
              .eq("user_id", resolved.userId)
              .eq("broker_type", resolved.brokerType || "BYBIT")
              .eq("symbol", closeSymbol)
              .eq("status", "OPEN");
            if (resolved.accountId) upd = upd.eq("broker_account_id", resolved.accountId);
            await upd;
          }
          return NextResponse.json({
            ok: true,
            closedCount: 1,
            fastPath: true,
            latencyMs: Date.now() - started,
          });
        }
      } catch {}
    }

    const acct = await syncBybitAccount(creds);
    const targets = flattenAll
      ? acct.positions
      : acct.positions.filter((p) => p.symbol.toUpperCase() === closeSymbol);

    const bybitResults = await Promise.all(
      targets.map(async (pos) => {
        const closeOrderSide = pos.side === "BUY" ? "Sell" : "Buy";
        const { data } = await bybitPost(
          "/v5/order/create",
          {
            category: "linear",
            symbol: pos.symbol,
            side: closeOrderSide,
            orderType: "Market",
            qty: String(pos.size),
            reduceOnly: true,
            timeInForce: "IOC",
          },
          creds
        );
        if (data.retCode !== 0) return false;
        if (resolved.userId) {
          let upd = supabase
            .from("trade_history")
            .update({
              status: "CLOSED",
              exit_price: pos.markPrice,
              realized_pnl: pos.unrealisedPnl,
              closed_at: new Date().toISOString(),
              ...(closeNote ? { notes: closeNote } : {}),
            })
            .eq("user_id", resolved.userId)
            .eq("broker_type", resolved.brokerType || "BYBIT")
            .eq("symbol", pos.symbol.toUpperCase())
            .eq("status", "OPEN");
          if (resolved.accountId) upd = upd.eq("broker_account_id", resolved.accountId);
          await upd;
        }
        return true;
      })
    );

    return NextResponse.json({
      ok: true,
      closedCount: bybitResults.filter(Boolean).length,
      latencyMs: Date.now() - started,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Close failed" },
      { status: 500 }
    );
  }
}
