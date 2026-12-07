import { NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { bybitGet, BybitCreds, syncBybitAccount } from "@/lib/bybit";
import { fetchIqOptionClosedHistory, syncIqOptionAccount } from "@/lib/iqoption";
import { getBrokerAccountingStyle, syncUniversalBrokerAccount } from "@/lib/universalBroker";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export interface DailyBrokerStats {
  winUsd: number;
  lossUsd: number;
  netUsd: number;
  winCount: number;
  lossCount: number;
  totalClosed: number;
  winRatePct: number;
}

const EMPTY_DAILY_STATS: DailyBrokerStats = {
  winUsd: 0,
  lossUsd: 0,
  netUsd: 0,
  winCount: 0,
  lossCount: 0,
  totalClosed: 0,
  winRatePct: 0,
};

const dailyStatsCache = new Map<string, { stats: DailyBrokerStats; expiresAt: number }>();
const botOriginCache = new Map<
  string,
  { map: Map<string, { origin: string; strategyName: string; savedTpPrice: number }>; expiresAt: number }
>();

function utcStartOfTodayMs(): number {
  const now = new Date();
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function summarizeDailyPnl(pnls: number[]): DailyBrokerStats {
  let winUsd = 0;
  let lossUsd = 0;
  let winCount = 0;
  let lossCount = 0;
  for (const p of pnls) {
    if (!Number.isFinite(p)) continue;
    if (p > 0) {
      winUsd += p;
      winCount++;
    } else if (p < 0) {
      lossUsd += Math.abs(p);
      lossCount++;
    }
  }
  const totalClosed = winCount + lossCount;
  const netUsd = winUsd - lossUsd;
  return {
    winUsd: Number(winUsd.toFixed(2)),
    lossUsd: Number(lossUsd.toFixed(2)),
    netUsd: Number(netUsd.toFixed(2)),
    winCount,
    lossCount,
    totalClosed,
    winRatePct: totalClosed > 0 ? Number(((winCount / totalClosed) * 100).toFixed(1)) : 0,
  };
}

async function getBybitDailyStats(creds: BybitCreds, cacheKey: string): Promise<DailyBrokerStats> {
  const cached = dailyStatsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.stats;
  try {
    const startMs = utcStartOfTodayMs();
    const { data } = await bybitGet(
      "/v5/position/closed-pnl",
      { category: "linear", limit: "100", startTime: String(startMs) },
      creds
    );
    const list: Record<string, string>[] = data?.result?.list || [];
    const pnls = list
      .filter((c) => Number(c.updatedTime || c.createdTime || 0) >= startMs)
      .map((c) => Number(c.closedPnl || 0));
    const stats = summarizeDailyPnl(pnls);
    dailyStatsCache.set(cacheKey, { stats, expiresAt: Date.now() + 10_000 });
    return stats;
  } catch {
    return cached?.stats || EMPTY_DAILY_STATS;
  }
}

async function getIqDailyStats(
  token: string,
  env: "DEMO" | "LIVE",
  balanceId: number | undefined,
  cacheKey: string
): Promise<DailyBrokerStats> {
  const cached = dailyStatsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) return cached.stats;
  try {
    const startMs = utcStartOfTodayMs();
    const closed = await fetchIqOptionClosedHistory(token, env, balanceId);
    const pnls = closed
      .filter((c) => new Date(c.closedAt).getTime() >= startMs)
      .map((c) => Number(c.realizedPnl || 0));
    const stats = summarizeDailyPnl(pnls);
    dailyStatsCache.set(cacheKey, { stats, expiresAt: Date.now() + 10_000 });
    return stats;
  } catch {
    return cached?.stats || EMPTY_DAILY_STATS;
  }
}

async function getBotOriginMap(
  userId?: string,
  accountId?: string,
  brokerType?: string
): Promise<Map<string, { origin: string; strategyName: string; savedTpPrice: number }>> {
  if (!userId) return new Map();
  const key = `${userId}:${accountId || brokerType || "default"}`;
  const cached = botOriginCache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.map;

  const map = new Map<string, { origin: string; strategyName: string; savedTpPrice: number }>();
  try {
    const supabase = await createServerSupabaseClient();
    let q = supabase
      .from("trade_history")
      .select("symbol,side,origin,strategy_name,broker_order_id,opened_at,tp_price")
      .eq("user_id", userId)
      .order("opened_at", { ascending: false })
      .limit(80);
    if (accountId) {
      q = q.eq("broker_account_id", accountId);
    } else if (brokerType) {
      q = q.eq("broker_type", brokerType);
    }
    const { data } = await q;
    for (const row of data || []) {
      const sym = String(row.symbol || "").toUpperCase();
      const side = String(row.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
      const entry = {
        origin: String(row.origin || "MANUAL"),
        strategyName: String(row.strategy_name || "Strategy"),
        savedTpPrice: Number(row.tp_price || 0),
      };
      if (row.broker_order_id) {
        map.set(`id:${row.broker_order_id}`, entry);
      }
      if (!map.has(`${sym}:${side}`)) {
        map.set(`${sym}:${side}`, entry);
      }
      if (!map.has(sym)) {
        map.set(sym, entry);
      }
    }
  } catch {}
  botOriginCache.set(key, { map, expiresAt: Date.now() + 15_000 });
  return map;
}

export async function GET() {
  const resolved = await resolveUserBybit("read");

  if (!resolved.connected) {
    return NextResponse.json({
      ok: true,
      connected: false,
      accountLabel: "No Active Broker",
      totalEquity: 0,
      walletBalance: 0,
      availableBalance: 0,
      usdtBalance: 0,
      unrealisedPnl: 0,
      dailyStats: EMPTY_DAILY_STATS,
      positions: [],
      message: resolved.error || "Activate a broker account under Brokers.",
    });
  }

  // Active broker is IQ Option -> Bybit stays silent
  if (resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
    try {
      const iqEnv = resolved.iqOptionEnv || "DEMO";
      const iqSnap = await syncIqOptionAccount(resolved.iqOptionToken, iqEnv);
      const [dailyStats, originMap] = await Promise.all([
        getIqDailyStats(
          resolved.iqOptionToken,
          iqEnv,
          iqSnap.balanceId,
          `iq:${resolved.accountId || resolved.userId}`
        ),
        getBotOriginMap(resolved.userId, resolved.accountId, "IQ_OPTION"),
      ]);
      const enrichedPositions = (iqSnap.positions || []).map((p) => {
        const sym = p.symbol.toUpperCase();
        const meta =
          originMap.get(`id:${p.id}`) || originMap.get(`${sym}:${p.side}`) || originMap.get(sym);
        return {
          ...p,
          origin: meta?.origin || "TRADING_BOT",
          strategyName: meta?.strategyName || "Trading Bot",
          savedTpPrice: meta?.savedTpPrice || 0,
        };
      });
      return NextResponse.json({
        ...iqSnap,
        accountingStyle: "CROSS_MARGIN_FX",
        positions: enrichedPositions,
        dailyRealizedPnl: dailyStats.netUsd,
        dailyStats,
        connected: true,
        accountId: resolved.accountId,
        brokerType: "IQ_OPTION",
        providerTag: "IQ_OPTION",
        accountLabel:
          resolved.accountLabel && !/mcp/i.test(resolved.accountLabel)
            ? resolved.accountLabel
            : "IQ Option",
        dailyDrawdown: resolved.dailyDrawdown,
        permissions: resolved.permissions,
        maxLotCap: resolved.maxLotCap,
        maxRiskUsdCap: resolved.maxRiskUsdCap,
      });
    } catch (err) {
      return NextResponse.json({
        ok: false,
        transient: true,
        connected: true,
        brokerType: "IQ_OPTION",
        accountLabel: resolved.accountLabel,
        error: err instanceof Error ? err.message : "IQ Option sync busy",
      });
    }
  }

  // User has another non-Bybit/non-IQ broker active (Binance, OKX, OANDA, Deriv, MT5/MT4, cTrader, TradeLocker, Bitget, KuCoin, Paper, etc.)
  if (!resolved.creds) {
    if (resolved.brokerType === "IQ_OPTION" || resolved.brokerType === "BYBIT") {
      return NextResponse.json({
        ok: false,
        transient: true,
        connected: false,
        brokerType: resolved.brokerType,
        accountLabel: resolved.accountLabel || resolved.brokerType,
        error:
          resolved.error ||
          `${resolved.brokerType} credentials missing — refusing simulated balance fallback.`,
      });
    }
    try {
      const supabase = await createServerSupabaseClient();
      if (resolved.userId && resolved.accountId) {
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
        return NextResponse.json({
          ...uniSnap,
          connected: true,
          accountId: resolved.accountId,
          brokerType: resolved.brokerType,
          providerTag: resolved.providerTag || resolved.brokerType,
          accountLabel: resolved.accountLabel || "Active Broker",
          dailyDrawdown: resolved.dailyDrawdown,
          permissions: resolved.permissions,
          maxLotCap: resolved.maxLotCap,
          maxRiskUsdCap: resolved.maxRiskUsdCap,
        });
      }
    } catch {}

    const fallbackBal =
      resolved.savedBalance && resolved.savedBalance > 0
        ? resolved.savedBalance
        : resolved.brokerType === "PAPER"
        ? 100000
        : 0;
    const fallbackEq =
      resolved.savedEquity && resolved.savedEquity > 0 ? resolved.savedEquity : fallbackBal;
    return NextResponse.json({
      ok: true,
      accountingStyle: getBrokerAccountingStyle(resolved.brokerType, resolved.providerTag),
      connected: true,
      accountId: resolved.accountId,
      brokerType: resolved.brokerType,
      providerTag: resolved.providerTag || resolved.brokerType,
      accountLabel: resolved.accountLabel || "Active Broker",
      dailyDrawdown: resolved.dailyDrawdown,
      permissions: resolved.permissions,
      maxLotCap: resolved.maxLotCap,
      maxRiskUsdCap: resolved.maxRiskUsdCap,
      totalEquity: fallbackEq,
      walletBalance: fallbackBal,
      availableBalance: fallbackBal,
      usedMargin: 0,
      marginLevel: 0,
      usdtBalance: fallbackBal,
      unrealisedPnl: 0,
      dailyRealizedPnl: 0,
      dailyStats: EMPTY_DAILY_STATS,
      positions: [],
    });
  }

  try {
    const [snapshot, dailyStats, originMap] = await Promise.all([
      syncBybitAccount(resolved.creds),
      getBybitDailyStats(resolved.creds, `bybit:${resolved.accountId || resolved.userId}`),
      getBotOriginMap(resolved.userId, resolved.accountId, resolved.brokerType || "BYBIT"),
    ]);
    const enrichedPositions = (snapshot.positions || []).map((p) => {
      const sym = p.symbol.toUpperCase();
      const meta = originMap.get(`${sym}:${p.side}`) || originMap.get(sym);
      return {
        ...p,
        origin: meta?.origin || "MANUAL",
        strategyName: meta?.strategyName || "Manual Order",
        savedTpPrice: meta?.savedTpPrice || 0,
      };
    });
    return NextResponse.json({
      ...snapshot,
      accountingStyle: "UTA_MARGIN",
      positions: enrichedPositions,
      dailyRealizedPnl: dailyStats.netUsd,
      dailyStats,
      connected: true,
      accountId: resolved.accountId,
      brokerType: resolved.brokerType || "BYBIT",
      providerTag: resolved.providerTag || resolved.brokerType || "BYBIT",
      accountLabel: resolved.accountLabel,
      dailyDrawdown: resolved.dailyDrawdown,
      permissions: resolved.permissions,
      maxLotCap: resolved.maxLotCap,
      maxRiskUsdCap: resolved.maxRiskUsdCap,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        connected: true,
        accountLabel: resolved.accountLabel,
        error: err instanceof Error ? err.message : "Broker sync error",
      },
      { status: 500 }
    );
  }
}
