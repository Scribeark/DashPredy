import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { bybitPost, getBybitInstrumentSpec, roundPriceToTick } from "@/lib/bybit";
import {
  IqOptionGatewayKey,
  resolveIqOptionGateway,
  syncIqOptionAccount,
  updateIqOptionStopLoss,
  updateIqOptionTakeProfit,
} from "@/lib/iqoption";
import { modifyUniversalBrokerStops } from "@/lib/universalBroker";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

/**
 * Modifies Stop Loss and/or Take Profit on an open position (Bybit or IQ Option):
 * - Supports 1-click Move to Breakeven (`entryPrice`)
 * - Supports custom editable `stopLoss` and `takeProfit` prices on any live position!
 */
export async function POST(req: NextRequest) {
  try {
    const resolved = await resolveUserBybit("manual");
    if (!resolved.ok) {
      return NextResponse.json(
        { ok: false, error: resolved.error || "Broker connection required." },
        { status: 403 }
      );
    }

    const body = await req.json();
    const symbol = String(body.symbol || "BTCUSDT").toUpperCase();

    // IQ Option active broker path (direct fast path when positionId is present!)
    if (resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
      const targetId = body.positionId ? String(body.positionId) : null;
      const nextSl =
        Number(body.stopLoss) > 0
          ? Number(body.stopLoss)
          : Number(body.entryPrice) > 0
          ? Number(body.entryPrice)
          : 0;
      const nextTp = Number(body.takeProfit) > 0 ? Number(body.takeProfit) : 0;

      if (targetId && (body.gateway || symbol)) {
        const directGw = (body.gateway as IqOptionGatewayKey) || resolveIqOptionGateway(symbol);
        try {
          const ops: Promise<unknown>[] = [];
          if (nextSl > 0) ops.push(updateIqOptionStopLoss(resolved.iqOptionToken, targetId, nextSl, directGw));
          if (nextTp > 0) ops.push(updateIqOptionTakeProfit(resolved.iqOptionToken, targetId, nextTp, directGw));
          if (ops.length > 0) {
            await Promise.all(ops);
            return NextResponse.json({
              ok: true,
              symbol,
              stopLoss: nextSl || undefined,
              takeProfit: nextTp || undefined,
              fastPath: true,
            });
          }
        } catch {}
      }

      const iqSnap = await syncIqOptionAccount(resolved.iqOptionToken, resolved.iqOptionEnv || "DEMO");
      const pos = targetId
        ? iqSnap.positions.find((p) => String(p.id) === targetId)
        : iqSnap.positions.find(
            (p) => p.symbol.toUpperCase().replace(/[^A-Z0-9]/g, "") === symbol.replace(/[^A-Z0-9]/g, "")
          );
      if (!pos) {
        return NextResponse.json({ ok: false, error: `No open IQ Option position found for ${symbol}.` }, { status: 404 });
      }
      const ops: Promise<unknown>[] = [];
      if (nextSl > 0) ops.push(updateIqOptionStopLoss(resolved.iqOptionToken, pos.id, nextSl, pos.gateway));
      if (nextTp > 0) ops.push(updateIqOptionTakeProfit(resolved.iqOptionToken, pos.id, nextTp, pos.gateway));
      if (ops.length > 0) await Promise.all(ops);
      return NextResponse.json({ ok: true, symbol, stopLoss: nextSl || undefined, takeProfit: nextTp || undefined });
    }

    if (!resolved.creds) {
      if (!resolved.userId || !resolved.accountId) {
        return NextResponse.json(
          { ok: false, error: resolved.error || "Broker connection required." },
          { status: 403 }
        );
      }
      const supabase = await createServerSupabaseClient();
      const nextSl =
        Number(body.stopLoss) > 0
          ? Number(body.stopLoss)
          : Number(body.entryPrice) > 0
          ? Number(body.entryPrice)
          : undefined;
      const nextTp = Number(body.takeProfit) > 0 ? Number(body.takeProfit) : undefined;
      const res = await modifyUniversalBrokerStops({
        supabase,
        userId: resolved.userId,
        accountId: resolved.accountId,
        positionId: body.positionId ? String(body.positionId) : null,
        symbol,
        stopLoss: nextSl,
        takeProfit: nextTp,
      });
      if (!res.ok) {
        return NextResponse.json({ ok: false, error: res.error || "Failed to update stops" }, { status: 400 });
      }
      return NextResponse.json({ ok: true, symbol, stopLoss: res.stopLoss, takeProfit: res.takeProfit });
    }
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
