import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { bybitGet, syncBybitAccount } from "@/lib/bybit";
import { fetchIqOptionClosedHistory, syncIqOptionAccount } from "@/lib/iqoption";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export type TradeOrigin = "MANUAL" | "TRADING_BOT" | "AI";
export type TradeStatus = "OPEN" | "CLOSED";

export interface UnifiedTradeHistoryItem {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  status: TradeStatus;
  origin: TradeOrigin;
  strategyName: string;
  brokerLabel: string;
  brokerType: string;
  qty: number;
  entryPrice: number;
  exitOrMarkPrice: number;
  slPrice: number | null;
  tpPrice: number | null;
  pnlUsd: number;
  aiConfidence: number | null;
  openedAt: string;
  closedAt: string | null;
}

function inferOriginFromApproval(row: {
  reason?: string | null;
  strategy_name?: string | null;
}): TradeOrigin {
  const r = String(row.reason || "").toLowerCase();
  if (r.includes("cloud auto-trade") || r.includes("auto-bot") || r.includes("trading bot")) {
    return "TRADING_BOT";
  }
  return "AI";
}

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const [resolved, { data: dbHistory }, { data: dbApprovals }] = await Promise.all([
      resolveUserBybit("read"),
      supabase
        .from("trade_history")
        .select("*")
        .eq("user_id", user.id)
        .order("opened_at", { ascending: false })
        .limit(120),
      supabase
        .from("trade_approvals")
        .select("*")
        .eq("user_id", user.id)
        .in("status", ["executed", "approved"])
        .order("created_at", { ascending: false })
        .limit(120),
    ]);

    const activeBrokerId = resolved.accountId || null;
    const activeBrokerType = String(resolved.providerTag || resolved.brokerType || "").toUpperCase();
    const activeBrokerLabel = String(resolved.accountLabel || "").toLowerCase();

    if (!resolved.connected || !activeBrokerType) {
      return NextResponse.json({
        ok: true,
        activeBrokerId: null,
        activeBrokerType: null,
        activeBroker: "None",
        summary: {
          totalCount: 0,
          openCount: 0,
          closedCount: 0,
          realizedPnlUsd: 0,
          winRatePct: 0,
          byOrigin: { MANUAL: 0, TRADING_BOT: 0, AI: 0 },
        },
        trades: [],
      });
    }

    const matchesActiveBrokerVenue = (venueRaw?: string | null): boolean => {
      const v = String(venueRaw || "").trim().toLowerCase();
      if (!v) return false;
      if (activeBrokerLabel && v === activeBrokerLabel) return true;
      if (activeBrokerType === "BYBIT" && v.includes("bybit")) return true;
      if (activeBrokerType === "IQ_OPTION" && (v.includes("iq") || v.includes("iq_option"))) return true;
      if (activeBrokerType === "OKX" && v.includes("okx")) return true;
      if (activeBrokerType === "BINANCE" && v.includes("binance")) return true;
      if (activeBrokerType === "KRAKEN" && v.includes("kraken")) return true;
      if (activeBrokerType === "DERIV" && v.includes("deriv")) return true;
      if (activeBrokerType === "PAPER" && v.includes("paper")) return true;
      return v === activeBrokerType.toLowerCase();
    };

    // Strict per-broker isolation: keep ONLY DB history & approval rows belonging to the currently active broker
    const historyRows = (dbHistory || []).filter((h) => {
      if (activeBrokerId && h.broker_account_id) {
        return String(h.broker_account_id) === String(activeBrokerId);
      }
      const rowType = String(h.broker_type || "").toUpperCase();
      if (rowType && rowType === activeBrokerType) return true;
      return matchesActiveBrokerVenue(h.broker_label);
    });

    const approvalRows = (dbApprovals || []).filter((a) =>
      matchesActiveBrokerVenue(a.execution_venue)
    );

    // Build fast origin lookup maps (by broker_order_id and by symbol)
    const originByOrderId = new Map<
      string,
      { origin: TradeOrigin; strategy: string; aiConfidence: number | null; openedAt?: string }
    >();
    const originBySymbol = new Map<
      string,
      { origin: TradeOrigin; strategy: string; aiConfidence: number | null; openedAt?: string }
    >();

    for (const h of historyRows) {
      const sym = String(h.symbol || "").toUpperCase();
      const entry = {
        origin: (["MANUAL", "TRADING_BOT", "AI"].includes(String(h.origin))
          ? String(h.origin)
          : "MANUAL") as TradeOrigin,
        strategy: String(h.strategy_name || (h.origin === "MANUAL" ? "Manual Order" : "Strategy")),
        aiConfidence: h.ai_confidence != null ? Number(h.ai_confidence) : null,
        openedAt: h.opened_at || h.created_at,
      };
      if (h.broker_order_id) originByOrderId.set(String(h.broker_order_id), entry);
      if (sym && !originBySymbol.has(sym)) originBySymbol.set(sym, entry);
    }

    for (const a of approvalRows) {
      const sym = String(a.symbol || "").toUpperCase();
      const origin = inferOriginFromApproval(a);
      const entry = {
        origin,
        strategy: String(a.strategy_name || (origin === "TRADING_BOT" ? "Auto-Trading Bot" : "AI Signal")),
        aiConfidence: a.ai_confidence != null ? Number(a.ai_confidence) : null,
        openedAt: a.decided_at || a.created_at,
      };
      if (a.execution_order_id && !originByOrderId.has(String(a.execution_order_id))) {
        originByOrderId.set(String(a.execution_order_id), entry);
      }
      if (sym && !originBySymbol.has(sym)) {
        originBySymbol.set(sym, entry);
      }
    }

    const items: UnifiedTradeHistoryItem[] = [];
    const seenKeys = new Set<string>();

    // Helper to match live broker trade metadata (origin, strategy, confidence) from DB logs
    const findDbMeta = (
      orderId: string | undefined,
      sym: string,
      side: "BUY" | "SELL",
      openedAtIso?: string | null
    ) => {
      if (orderId && originByOrderId.has(orderId)) {
        return originByOrderId.get(orderId);
      }
      if (openedAtIso) {
        const targetMs = new Date(openedAtIso).getTime();
        if (Number.isFinite(targetMs)) {
          let bestRow: (typeof historyRows)[number] | null = null;
          let bestDiff = 600_000; // within 10 minutes
          for (const h of historyRows) {
            if (String(h.symbol || "").toUpperCase() !== sym) continue;
            const hSide = String(h.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
            if (hSide !== side) continue;
            const hMs = new Date(h.opened_at || h.created_at).getTime();
            const diff = Math.abs(hMs - targetMs);
            if (diff < bestDiff) {
              bestDiff = diff;
              bestRow = h;
            }
          }
          if (bestRow) {
            return {
              origin: (["MANUAL", "TRADING_BOT", "AI"].includes(String(bestRow.origin))
                ? String(bestRow.origin)
                : "TRADING_BOT") as TradeOrigin,
              strategy: String(bestRow.strategy_name || "Trading Bot"),
              aiConfidence: bestRow.ai_confidence != null ? Number(bestRow.ai_confidence) : null,
              openedAt: bestRow.opened_at || bestRow.created_at,
            };
          }
          return undefined;
        }
      }
      return originBySymbol.get(sym);
    };

    let liveBrokerAuthoritative = false;

    // 1. Live active broker OPEN & CLOSED trades
    if (resolved.connected && resolved.creds && resolved.brokerType === "BYBIT") {
      try {
        const [acct, closedRes] = await Promise.all([
          syncBybitAccount(resolved.creds),
          bybitGet(
            "/v5/position/closed-pnl",
            { category: "linear", limit: "50" },
            resolved.creds
          ).catch(() => ({ data: { retCode: -1, result: { list: [] } } })),
        ]);
        liveBrokerAuthoritative = true;

        // Live OPEN positions on Bybit
        for (const p of acct.positions || []) {
          const sym = p.symbol.toUpperCase();
          const meta = originBySymbol.get(sym);
          const key = `OPEN:BYBIT:${sym}:${p.side}`;
          seenKeys.add(key);
          items.push({
            id: `open-bybit-${sym}-${p.side}`,
            symbol: sym,
            side: p.side,
            status: "OPEN",
            origin: meta?.origin || "MANUAL",
            strategyName: meta?.strategy || "External / Unlogged Broker Order",
            brokerLabel: resolved.accountLabel || "Bybit Demo",
            brokerType: "BYBIT",
            qty: p.size,
            entryPrice: p.entryPrice,
            exitOrMarkPrice: p.markPrice,
            slPrice: p.stopLoss || null,
            tpPrice: p.takeProfit || null,
            pnlUsd: p.unrealisedPnl,
            aiConfidence: meta?.aiConfidence ?? null,
            openedAt: meta?.openedAt || new Date().toISOString(),
            closedAt: null,
          });
        }

        // Live CLOSED PnL trades on Bybit
        const closedList: Record<string, string>[] = closedRes?.data?.result?.list || [];
        for (const c of closedList) {
          const sym = String(c.symbol || "").toUpperCase();
          const orderId = String(c.orderId || "");
          // Note: Bybit closed-pnl `side` is the closing side ('Sell' closed a BUY, 'Buy' closed a SELL)
          const closeSide = String(c.side || "").toLowerCase();
          const openedSide: "BUY" | "SELL" = closeSide === "buy" ? "SELL" : "BUY";
          const openedAt = c.createdTime
            ? new Date(Number(c.createdTime)).toISOString()
            : new Date().toISOString();
          const closedAt = c.updatedTime
            ? new Date(Number(c.updatedTime)).toISOString()
            : openedAt;
          const meta = findDbMeta(orderId, sym, openedSide, openedAt);
          const key = `CLOSED:BYBIT:${orderId || `${sym}:${closedAt}`}`;
          seenKeys.add(key);
          items.push({
            id: `closed-bybit-${orderId || `${sym}-${closedAt}`}`,
            symbol: sym,
            side: openedSide,
            status: "CLOSED",
            origin: meta?.origin || "MANUAL",
            strategyName: meta?.strategy || "External / Unlogged Broker Order",
            brokerLabel: resolved.accountLabel || "Bybit Demo",
            brokerType: "BYBIT",
            qty: Number(c.qty || c.closedSize || 0),
            entryPrice: Number(c.avgEntryPrice || 0),
            exitOrMarkPrice: Number(c.avgExitPrice || 0),
            slPrice: null,
            tpPrice: null,
            pnlUsd: Number(c.closedPnl || 0),
            aiConfidence: meta?.aiConfidence ?? null,
            openedAt,
            closedAt,
          });
        }
      } catch {}
    } else if (resolved.connected && resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
      liveBrokerAuthoritative = true;
      const iqEnv = resolved.iqOptionEnv || "DEMO";
      const iqSnap = await syncIqOptionAccount(resolved.iqOptionToken, iqEnv).catch(() => null);
      const iqClosed = await fetchIqOptionClosedHistory(
        resolved.iqOptionToken,
        iqEnv,
        iqSnap?.balanceId
      ).catch(() => []);

      for (const p of iqSnap?.positions || []) {
        const sym = p.symbol.toUpperCase();
        const meta = findDbMeta(p.id, sym, p.side, p.openedAt);
        seenKeys.add(`OPEN:IQ_OPTION:${p.id}`);
        items.push({
          id: `open-iq-${p.id}`,
          symbol: sym,
          side: p.side,
          status: "OPEN",
          origin: meta?.origin || "TRADING_BOT",
          strategyName: meta?.strategy || "IQ Option",
          brokerLabel: "IQ Option",
          brokerType: "IQ_OPTION",
          qty: p.size,
          entryPrice: p.entryPrice,
          exitOrMarkPrice: p.markPrice,
          slPrice: p.stopLoss || null,
          tpPrice: p.takeProfit || null,
          pnlUsd: p.unrealisedPnl,
          aiConfidence: meta?.aiConfidence ?? null,
          openedAt: p.openedAt || new Date().toISOString(),
          closedAt: null,
        });
      }

      for (const c of iqClosed) {
        const sym = c.symbol.toUpperCase();
        const meta = findDbMeta(c.id, sym, c.side, c.openedAt);
        seenKeys.add(`CLOSED:IQ_OPTION:${c.id}`);
        items.push({
          id: `closed-iq-${c.id}`,
          symbol: sym,
          side: c.side,
          status: "CLOSED",
          origin: meta?.origin || "TRADING_BOT",
          strategyName: meta?.strategy || "IQ Option",
          brokerLabel: "IQ Option",
          brokerType: "IQ_OPTION",
          qty: c.qty,
          entryPrice: c.entryPrice,
          exitOrMarkPrice: c.exitPrice,
          slPrice: null,
          tpPrice: null,
          pnlUsd: c.realizedPnl,
          aiConfidence: meta?.aiConfidence ?? null,
          openedAt: c.openedAt,
          closedAt: c.closedAt,
        });
      }
    }

    // 2. Append persisted DB trade_history rows ONLY when live broker ledger isn't authoritative
    //    (prevents stale DB "OPEN" $0.00 rows from shadowing real broker positions & closed trades)
    if (!liveBrokerAuthoritative) {
      for (const h of historyRows) {
        const sym = String(h.symbol || "").toUpperCase();
        const side = String(h.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
        const status: TradeStatus = String(h.status || "OPEN").toUpperCase() === "CLOSED" ? "CLOSED" : "OPEN";
        const openKey = `OPEN:${h.broker_type}:${sym}:${side}`;
        const closedKey = `CLOSED:${h.broker_type}:${h.broker_order_id || ""}`;
        if (status === "OPEN" && seenKeys.has(openKey)) continue;
        if (status === "CLOSED" && h.broker_order_id && seenKeys.has(closedKey)) continue;

        items.push({
          id: `db-${h.id}`,
          symbol: sym,
          side,
          status,
          origin: (["MANUAL", "TRADING_BOT", "AI"].includes(String(h.origin))
            ? String(h.origin)
            : "MANUAL") as TradeOrigin,
          strategyName: String(h.strategy_name || (h.origin === "MANUAL" ? "Manual Order" : "Strategy")),
          brokerLabel: String(h.broker_label || h.broker_type || "Broker"),
          brokerType: String(h.broker_type || "BYBIT"),
          qty: Number(h.qty || 0),
          entryPrice: Number(h.entry_price || 0),
          exitOrMarkPrice: Number(h.exit_price || h.entry_price || 0),
          slPrice: h.sl_price != null ? Number(h.sl_price) : null,
          tpPrice: h.tp_price != null ? Number(h.tp_price) : null,
          pnlUsd: Number(h.realized_pnl || 0),
          aiConfidence: h.ai_confidence != null ? Number(h.ai_confidence) : null,
          openedAt: h.opened_at || h.created_at,
          closedAt: h.closed_at || null,
        });
      }

      // 3. Also surface historical executed/approved AI & Bot records from trade_approvals if not live-authoritative
      const matchedApprovalSymbols = new Set(
        items.map((it) => `${it.symbol}:${it.origin}`)
      );
      for (const a of approvalRows) {
        const sym = String(a.symbol || "").toUpperCase();
        const origin = inferOriginFromApproval(a);
        if (matchedApprovalSymbols.has(`${sym}:${origin}`)) continue;
        matchedApprovalSymbols.add(`${sym}:${origin}`);
        items.push({
          id: `apr-${a.id}`,
          symbol: sym,
          side: String(a.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY",
          status: "CLOSED",
          origin,
          strategyName: String(a.strategy_name || "Strategy"),
          brokerLabel: String(a.execution_venue || "Bybit Demo"),
          brokerType: String(a.execution_venue || "BYBIT").includes("IQ") ? "IQ_OPTION" : "BYBIT",
          qty: 0,
          entryPrice: Number(a.entry_price || 0),
          exitOrMarkPrice: Number(a.entry_price || 0),
          slPrice: a.sl_price != null ? Number(a.sl_price) : null,
          tpPrice: a.tp_price != null ? Number(a.tp_price) : null,
          pnlUsd: 0,
          aiConfidence: a.ai_confidence != null ? Number(a.ai_confidence) : null,
          openedAt: a.created_at,
          closedAt: a.decided_at || a.created_at,
        });
      }
    }

    // Sort newest first (OPEN trades first, then by timestamp descending)
    items.sort((a, b) => {
      if (a.status !== b.status) return a.status === "OPEN" ? -1 : 1;
      const ta = new Date(a.closedAt || a.openedAt).getTime();
      const tb = new Date(b.closedAt || b.openedAt).getTime();
      return tb - ta;
    });

    const openTrades = items.filter((t) => t.status === "OPEN");
    const closedTrades = items.filter((t) => t.status === "CLOSED");
    const realizedPnl = closedTrades.reduce((acc, t) => acc + (t.pnlUsd || 0), 0);
    const winningClosed = closedTrades.filter((t) => t.pnlUsd > 0).length;

    return NextResponse.json({
      ok: true,
      activeBrokerId,
      activeBrokerType,
      activeBroker: resolved.accountLabel || "None",
      summary: {
        totalCount: items.length,
        openCount: openTrades.length,
        closedCount: closedTrades.length,
        realizedPnlUsd: Number(realizedPnl.toFixed(2)),
        winRatePct: closedTrades.length
          ? Number(((winningClosed / closedTrades.length) * 100).toFixed(1))
          : 0,
        byOrigin: {
          MANUAL: items.filter((t) => t.origin === "MANUAL").length,
          TRADING_BOT: items.filter((t) => t.origin === "TRADING_BOT").length,
          AI: items.filter((t) => t.origin === "AI").length,
        },
      },
      trades: items,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to load trade history" },
      { status: 500 }
    );
  }
}
