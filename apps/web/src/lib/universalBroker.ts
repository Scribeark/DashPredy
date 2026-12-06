import crypto from "crypto";
import { SupabaseClient } from "@supabase/supabase-js";
import { fetchBrokerCandles } from "@/lib/marketFeeds";
import { getMarket } from "@/lib/markets";

export type BrokerAccountingStyle = "UTA_MARGIN" | "CROSS_MARGIN_FX";

const UTA_CRYPTO_BROKERS = new Set([
  "BYBIT",
  "BINANCE",
  "OKX",
  "BITGET",
  "KUCOIN",
  "KRAKEN",
  "COINBASE",
  "GATEIO",
  "MEXC",
]);

/**
 * Determines whether a brokerage uses Unified Crypto Margin accounting
 * ("Account Balance" + "Margin Balance") or Cross-Margin FX/CFD accounting
 * ("Available Balance" [Free Margin] + "Total Equity" + "Used Margin").
 */
export function getBrokerAccountingStyle(brokerType?: string, providerTag?: string): BrokerAccountingStyle {
  const key = String(providerTag || brokerType || "").toUpperCase();
  if (UTA_CRYPTO_BROKERS.has(key)) return "UTA_MARGIN";
  return "CROSS_MARGIN_FX";
}

/**
 * Round-trip market taker fee / spread rate schedule across all supported brokerages.
 */
export function getBrokerRoundTripCostRate(
  brokerType: string,
  symbol: string
): { rate: number; isForexLots: boolean; defaultLeverage: number } {
  const bt = String(brokerType || "").toUpperCase();
  const sym = symbol.toUpperCase();
  const mkt = getMarket(sym);
  const isForex =
    mkt.group === "Forex Majors & Crosses" ||
    (!sym.endsWith("USDT") &&
      !sym.startsWith("XAU") &&
      !sym.startsWith("XAG") &&
      !["NAS100", "US30", "SPX500", "USOIL"].includes(sym));
  const isMetalOrIndex =
    sym.startsWith("XAU") ||
    sym.startsWith("XAG") ||
    ["NAS100", "US30", "SPX500", "USOIL"].includes(sym);

  if (bt === "BYBIT") return { rate: 0.00121, isForexLots: false, defaultLeverage: 10 };
  if (bt === "BINANCE" || bt === "OKX") return { rate: 0.001, isForexLots: false, defaultLeverage: 10 };
  if (bt === "BITGET" || bt === "KUCOIN" || bt === "GATEIO" || bt === "MEXC") {
    return { rate: 0.0012, isForexLots: false, defaultLeverage: 10 };
  }
  if (bt === "KRAKEN" || bt === "COINBASE") {
    return { rate: 0.0014, isForexLots: false, defaultLeverage: 5 };
  }

  // FX / CFD / Multi-Asset / Prop / Sandbox brokers (IQ Option, OANDA, MT5, MT4, cTrader, TradeLocker, Deriv, Paper)
  if (isForex) return { rate: 0.00016, isForexLots: true, defaultLeverage: 50 };
  if (isMetalOrIndex) return { rate: 0.00045, isForexLots: false, defaultLeverage: 20 };
  return { rate: 0.00085, isForexLots: false, defaultLeverage: 10 };
}

export interface UniversalPosition {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  contractUnits: number;
  marginUsed: number;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  takeProfit: number;
  unrealisedPnl: number;
  grossUnrealisedPnl: number;
  estFeeUsd: number;
  spreadOffsetUsd: number;
  leverage: string;
  origin?: string;
  strategyName?: string;
  openedAt?: string;
}

export interface UniversalDailyStats {
  winUsd: number;
  lossUsd: number;
  netUsd: number;
  winCount: number;
  lossCount: number;
  totalClosed: number;
  winRatePct: number;
}

export interface UniversalBrokerSnapshot {
  ok: boolean;
  accountingStyle: BrokerAccountingStyle;
  totalEquity: number;
  walletBalance: number;
  availableBalance: number;
  usedMargin: number;
  marginLevel: number;
  usdtBalance: number;
  unrealisedPnl: number;
  dailyRealizedPnl: number;
  dailyStats: UniversalDailyStats;
  positions: UniversalPosition[];
  latencyMs: number;
  syncedAt: string;
}

export function summarizeUniversalDaily(pnls: number[]): UniversalDailyStats {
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

export function computePositionMetrics(params: {
  brokerType: string;
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  entryPrice: number;
  markPrice: number;
  leverageNum?: number;
  explicitGrossPnl?: number;
  explicitNetPnl?: number;
  explicitMarginUsed?: number;
}) {
  const { brokerType, symbol, side, size, entryPrice, markPrice } = params;
  const sym = symbol.toUpperCase();
  const sched = getBrokerRoundTripCostRate(brokerType, sym);
  const lev = Math.max(1, params.leverageNum || sched.defaultLeverage);
  const contractUnits =
    sched.isForexLots && size > 0 && size < 50 && entryPrice < 500 ? size * 100000 : size;

  const diff = side === "BUY" ? markPrice - entryPrice : entryPrice - markPrice;
  const rawGross =
    sym.includes("JPY") && sched.isForexLots && entryPrice > 10
      ? (diff * contractUnits) / entryPrice
      : diff * contractUnits;
  const grossPnl = Number(
    (params.explicitGrossPnl != null ? params.explicitGrossPnl : rawGross).toFixed(2)
  );

  const notionalUsd =
    sym.includes("JPY") && sched.isForexLots && entryPrice > 10
      ? contractUnits
      : contractUnits * entryPrice;
  const minCostUsd = Number(Math.max(0.15, notionalUsd * sched.rate).toFixed(2));

  let netPnl: number;
  let estFeeUsd: number;
  let spreadOffsetUsd: number;

  if (params.explicitNetPnl != null) {
    netPnl = Number(params.explicitNetPnl.toFixed(2));
    spreadOffsetUsd = Number((grossPnl - netPnl).toFixed(2));
    estFeeUsd = Number(Math.max(spreadOffsetUsd, minCostUsd).toFixed(2));
  } else {
    estFeeUsd = minCostUsd;
    spreadOffsetUsd = minCostUsd;
    netPnl = Number((grossPnl - estFeeUsd).toFixed(2));
  }

  const marginUsed = Number(
    (params.explicitMarginUsed != null && params.explicitMarginUsed > 0
      ? params.explicitMarginUsed
      : notionalUsd / lev
    ).toFixed(2)
  );

  return {
    contractUnits,
    grossPnl,
    netPnl,
    estFeeUsd,
    spreadOffsetUsd,
    marginUsed,
    leverage: `${lev}x`,
  };
}

/* ============================================================================
   1. Direct Binance USD-M Futures Connector (LIVE & DEMO Testnet)
   ============================================================================ */
async function trySyncBinance(
  apiKey: string,
  apiSecret: string,
  env: string
): Promise<UniversalBrokerSnapshot | null> {
  try {
    const t0 = Date.now();
    const base =
      env === "LIVE" ? "https://fapi.binance.com" : "https://testnet.binancefuture.com";
    const sign = (qs: string) =>
      crypto.createHmac("sha256", apiSecret).update(qs).digest("hex");

    const ts = Date.now();
    const acctQs = `timestamp=${ts}&recvWindow=5000`;
    const acctRes = await fetch(`${base}/fapi/v2/account?${acctQs}&signature=${sign(acctQs)}`, {
      headers: { "X-MBX-APIKEY": apiKey },
      cache: "no-store",
    });
    if (!acctRes.ok) return null;
    const acct = await acctRes.json();
    if (!acct || acct.code) return null;

    const startMs = Date.UTC(
      new Date().getUTCFullYear(),
      new Date().getUTCMonth(),
      new Date().getUTCDate()
    );
    const incQs = `incomeType=REALIZED_PNL&startTime=${startMs}&limit=200&timestamp=${Date.now()}`;
    const incRes = await fetch(`${base}/fapi/v1/income?${incQs}&signature=${sign(incQs)}`, {
      headers: { "X-MBX-APIKEY": apiKey },
      cache: "no-store",
    }).catch(() => null);
    const incRows = incRes && incRes.ok ? await incRes.json() : [];
    const dailyStats = summarizeUniversalDaily(
      Array.isArray(incRows) ? incRows.map((r: { income?: string }) => Number(r.income || 0)) : []
    );

    const rawPos: Record<string, string>[] = acct.positions || [];
    const positions: UniversalPosition[] = rawPos
      .filter((p) => Math.abs(Number(p.positionAmt || 0)) > 0)
      .map((p) => {
        const amt = Number(p.positionAmt || 0);
        const side: "BUY" | "SELL" = amt >= 0 ? "BUY" : "SELL";
        const size = Math.abs(amt);
        const entryPrice = Number(p.entryPrice || 0);
        const gross = Number(p.unrealizedProfit || 0);
        const markPrice =
          size > 0
            ? side === "BUY"
              ? entryPrice + gross / size
              : entryPrice - gross / size
            : entryPrice;
        const lev = Number(p.leverage || 10);
        const m = computePositionMetrics({
          brokerType: "BINANCE",
          symbol: p.symbol,
          side,
          size,
          entryPrice,
          markPrice,
          leverageNum: lev,
          explicitGrossPnl: gross,
          explicitMarginUsed: Number(p.initialMargin || p.positionInitialMargin || 0),
        });
        return {
          id: `bin-${p.symbol}-${side}`,
          symbol: p.symbol,
          side,
          size,
          contractUnits: m.contractUnits,
          marginUsed: m.marginUsed,
          entryPrice,
          markPrice: Number(markPrice.toFixed(4)),
          stopLoss: 0,
          takeProfit: 0,
          unrealisedPnl: m.netPnl,
          grossUnrealisedPnl: m.grossPnl,
          estFeeUsd: m.estFeeUsd,
          spreadOffsetUsd: m.spreadOffsetUsd,
          leverage: m.leverage,
        };
      });

    const wallet = Number(Number(acct.totalWalletBalance || 0).toFixed(2));
    const marginBal = Number(Number(acct.totalMarginBalance || wallet).toFixed(2));
    const avail = Number(Number(acct.availableBalance || wallet).toFixed(2));
    const usedMargin = Number(Number(acct.totalInitialMargin || 0).toFixed(2));
    const unrealisedPnl = Number(positions.reduce((a, p) => a + p.unrealisedPnl, 0).toFixed(2));

    return {
      ok: true,
      accountingStyle: "UTA_MARGIN",
      totalEquity: marginBal,
      walletBalance: wallet,
      availableBalance: avail,
      usedMargin,
      marginLevel: usedMargin > 0 ? Number(((marginBal / usedMargin) * 100).toFixed(1)) : 0,
      usdtBalance: wallet,
      unrealisedPnl,
      dailyRealizedPnl: dailyStats.netUsd,
      dailyStats,
      positions,
      latencyMs: Date.now() - t0,
      syncedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/* ============================================================================
   2. Direct OKX V5 Unified Account Connector (LIVE & DEMO Simulated)
   ============================================================================ */
async function trySyncOkx(
  apiKey: string,
  apiSecret: string,
  passphrase: string,
  env: string
): Promise<UniversalBrokerSnapshot | null> {
  try {
    const t0 = Date.now();
    const okxGet = async (path: string) => {
      const ts = new Date().toISOString();
      const sig = crypto
        .createHmac("sha256", apiSecret)
        .update(`${ts}GET${path}`)
        .digest("base64");
      const headers: Record<string, string> = {
        "OK-ACCESS-KEY": apiKey,
        "OK-ACCESS-SIGN": sig,
        "OK-ACCESS-TIMESTAMP": ts,
        "OK-ACCESS-PASSPHRASE": passphrase,
      };
      if (env !== "LIVE") headers["x-simulated-trading"] = "1";
      const r = await fetch(`https://www.okx.com${path}`, { headers, cache: "no-store" });
      if (!r.ok) return null;
      return r.json();
    };

    const [balJson, posJson] = await Promise.all([
      okxGet("/api/v5/account/balance"),
      okxGet("/api/v5/account/positions"),
    ]);
    if (!balJson || balJson.code !== "0") return null;

    const b0 = balJson.data?.[0] || {};
    const details: Record<string, string>[] = b0.details || [];
    const usdtDet = details.find((d) => d.ccy === "USDT");

    const rawPos: Record<string, string>[] = posJson?.data || [];
    const positions: UniversalPosition[] = rawPos
      .filter((p) => Math.abs(Number(p.pos || 0)) > 0)
      .map((p) => {
        const rawAmt = Number(p.pos || 0);
        const side: "BUY" | "SELL" =
          p.posSide === "short" || rawAmt < 0 ? "SELL" : "BUY";
        const sym = String(p.instId || "BTC-USDT-SWAP")
          .replace(/-SWAP$/, "")
          .replace(/-/g, "");
        const entryPrice = Number(p.avgPx || 0);
        const markPrice = Number(p.markPx || entryPrice);
        const notional = Number(p.notionalUsd || 0);
        const size =
          entryPrice > 0 && notional > 0 ? Number((notional / entryPrice).toFixed(4)) : Math.abs(rawAmt);
        const gross = Number(p.upl || 0);
        const m = computePositionMetrics({
          brokerType: "OKX",
          symbol: sym,
          side,
          size,
          entryPrice,
          markPrice,
          leverageNum: Number(p.lever || 10),
          explicitGrossPnl: gross,
          explicitMarginUsed: Number(p.imr || p.margin || 0),
        });
        return {
          id: String(p.posId || `okx-${sym}`),
          symbol: sym,
          side,
          size,
          contractUnits: m.contractUnits,
          marginUsed: m.marginUsed,
          entryPrice,
          markPrice,
          stopLoss: Number(p.slTriggerPx || 0),
          takeProfit: Number(p.tpTriggerPx || 0),
          unrealisedPnl: m.netPnl,
          grossUnrealisedPnl: m.grossPnl,
          estFeeUsd: m.estFeeUsd,
          spreadOffsetUsd: m.spreadOffsetUsd,
          leverage: m.leverage,
        };
      });

    const totalEq = Number(Number(b0.adjEq || b0.totalEq || 0).toFixed(2));
    const unrealisedPnl = Number(positions.reduce((a, p) => a + p.unrealisedPnl, 0).toFixed(2));
    const wallet = Number((totalEq - unrealisedPnl).toFixed(2));
    const usedMargin = Number(Number(b0.imr || 0).toFixed(2));
    const avail = Number(Math.max(0, totalEq - usedMargin).toFixed(2));

    return {
      ok: true,
      accountingStyle: "UTA_MARGIN",
      totalEquity: totalEq,
      walletBalance: wallet,
      availableBalance: avail,
      usedMargin,
      marginLevel: usedMargin > 0 ? Number(((totalEq / usedMargin) * 100).toFixed(1)) : 0,
      usdtBalance: Number(usdtDet?.cashBal || wallet),
      unrealisedPnl,
      dailyRealizedPnl: 0,
      dailyStats: summarizeUniversalDaily([]),
      positions,
      latencyMs: Date.now() - t0,
      syncedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/* ============================================================================
   3. Direct OANDA v20 FX & CFD Connector (LIVE & Practice)
   ============================================================================ */
async function trySyncOanda(
  token: string,
  env: string
): Promise<UniversalBrokerSnapshot | null> {
  try {
    const t0 = Date.now();
    const base =
      env === "LIVE"
        ? "https://api-fxtrade.oanda.com"
        : "https://api-fxpractice.oanda.com";
    const headers = { Authorization: `Bearer ${token}` };
    const acctsRes = await fetch(`${base}/v3/accounts`, { headers, cache: "no-store" });
    if (!acctsRes.ok) return null;
    const acctsJson = await acctsRes.json();
    const acctId = acctsJson?.accounts?.[0]?.id;
    if (!acctId) return null;

    const [sumRes, posRes] = await Promise.all([
      fetch(`${base}/v3/accounts/${acctId}/summary`, { headers, cache: "no-store" }),
      fetch(`${base}/v3/accounts/${acctId}/openPositions`, { headers, cache: "no-store" }),
    ]);
    if (!sumRes.ok) return null;
    const sum = (await sumRes.json())?.account || {};
    const openPos = posRes.ok ? (await posRes.json())?.positions || [] : [];

    const positions: UniversalPosition[] = [];
    for (const p of openPos) {
      const sym = String(p.instrument || "EUR_USD").replace(/_/g, "");
      const longUnits = Number(p.long?.units || 0);
      const shortUnits = Math.abs(Number(p.short?.units || 0));
      if (longUnits === 0 && shortUnits === 0) continue;
      const side: "BUY" | "SELL" = longUnits > 0 ? "BUY" : "SELL";
      const units = longUnits > 0 ? longUnits : shortUnits;
      const leg = longUnits > 0 ? p.long : p.short;
      const entryPrice = Number(leg?.averagePrice || 0);
      const netPnl = Number(leg?.unrealizedPL || p.unrealizedPL || 0);
      const size = units >= 1000 ? Number((units / 100000).toFixed(4)) : units;
      const markPrice =
        units > 0
          ? side === "BUY"
            ? entryPrice + netPnl / units
            : entryPrice - netPnl / units
          : entryPrice;
      const m = computePositionMetrics({
        brokerType: "OANDA",
        symbol: sym,
        side,
        size,
        entryPrice,
        markPrice,
        leverageNum: 50,
        explicitNetPnl: netPnl,
        explicitMarginUsed: Number(p.marginUsed || 0),
      });
      positions.push({
        id: `oanda-${sym}-${side}`,
        symbol: sym,
        side,
        size,
        contractUnits: units,
        marginUsed: m.marginUsed,
        entryPrice,
        markPrice: Number(markPrice.toFixed(5)),
        stopLoss: 0,
        takeProfit: 0,
        unrealisedPnl: m.netPnl,
        grossUnrealisedPnl: m.grossPnl,
        estFeeUsd: m.estFeeUsd,
        spreadOffsetUsd: m.spreadOffsetUsd,
        leverage: "50x",
      });
    }

    const wallet = Number(Number(sum.balance || 0).toFixed(2));
    const equity = Number(Number(sum.NAV || wallet).toFixed(2));
    const avail = Number(Number(sum.marginAvailable || equity).toFixed(2));
    const usedMargin = Number(Number(sum.marginUsed || 0).toFixed(2));
    const unrealisedPnl = Number(Number(sum.unrealizedPL || 0).toFixed(2));

    return {
      ok: true,
      accountingStyle: "CROSS_MARGIN_FX",
      totalEquity: equity,
      walletBalance: wallet,
      availableBalance: avail,
      usedMargin,
      marginLevel: usedMargin > 0 ? Number(((equity / usedMargin) * 100).toFixed(1)) : 0,
      usdtBalance: equity,
      unrealisedPnl,
      dailyRealizedPnl: 0,
      dailyStats: summarizeUniversalDaily([]),
      positions,
      latencyMs: Date.now() - t0,
      syncedAt: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

/* ============================================================================
   4. Universal Live-Marked Ledger & EA Bridge Engine
      Powers PAPER, MT5_EA, MT4_EA, CTRADER, TRADELOCKER, DERIV, BITGET, KUCOIN,
      KRAKEN, COINBASE, GATEIO, MEXC (and fallbacks) with real live market ticks,
      automatic SL/TP trigger settlement, 1:1 margin accounting, and Fee-BE %!
   ============================================================================ */
const livePriceShortCache = new Map<string, { price: number; expiresAt: number }>();

async function getFastLivePrice(symbol: string, fallback: number): Promise<number> {
  const sym = symbol.toUpperCase();
  const cached = livePriceShortCache.get(sym);
  if (cached && cached.expiresAt > Date.now()) return cached.price;
  try {
    const { bars } = await fetchBrokerCandles(sym, "5", 5, "auto");
    const px = bars.length > 0 ? bars[bars.length - 1].close : fallback;
    if (px > 0) {
      livePriceShortCache.set(sym, { price: px, expiresAt: Date.now() + 2500 });
      return px;
    }
  } catch {}
  return fallback;
}

export async function syncUniversalBrokerAccount(params: {
  supabase: SupabaseClient;
  userId: string;
  accountId: string;
  brokerType: string;
  providerTag?: string;
  environment?: string;
  savedBalance?: number;
  symbolMap?: Record<string, unknown> | null;
  creds?: { apiKey?: string; apiSecret?: string; passphrase?: string } | null;
}): Promise<UniversalBrokerSnapshot> {
  const t0 = Date.now();
  const bt = String(params.providerTag || params.brokerType || "PAPER").toUpperCase();
  const env = String(params.environment || "DEMO").toUpperCase();

  // 1) Try native direct cloud APIs first if credentials are provided
  if (bt === "BINANCE" && params.creds?.apiKey && params.creds?.apiSecret) {
    const native = await trySyncBinance(params.creds.apiKey, params.creds.apiSecret, env);
    if (native) return native;
  }
  if (bt === "OKX" && params.creds?.apiKey && params.creds?.apiSecret && params.creds?.passphrase) {
    const native = await trySyncOkx(
      params.creds.apiKey,
      params.creds.apiSecret,
      params.creds.passphrase,
      env
    );
    if (native) return native;
  }
  if (bt === "OANDA" && params.creds?.apiKey) {
    const native = await trySyncOanda(params.creds.apiKey, env);
    if (native) return native;
  }

  // 2) Check if MetaTrader 5 / 4 EA Bridge pushed a fresh terminal snapshot (< 30s old)
  const mt5Bridge =
    params.symbolMap && typeof params.symbolMap._mt5Bridge === "object"
      ? (params.symbolMap._mt5Bridge as Record<string, unknown>)
      : null;

  const startOfUtcDayIso = new Date(
    Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate())
  ).toISOString();

  const [{ data: openRows }, { data: closedTodayRows }, { data: acctRow }] = await Promise.all([
    params.supabase
      .from("trade_history")
      .select("*")
      .eq("user_id", params.userId)
      .eq("broker_account_id", params.accountId)
      .eq("status", "OPEN")
      .order("opened_at", { ascending: false }),
    params.supabase
      .from("trade_history")
      .select("realized_pnl,closed_at")
      .eq("user_id", params.userId)
      .eq("broker_account_id", params.accountId)
      .eq("status", "CLOSED")
      .gte("closed_at", startOfUtcDayIso),
    params.supabase
      .from("broker_accounts")
      .select("balance,equity")
      .eq("id", params.accountId)
      .eq("user_id", params.userId)
      .maybeSingle(),
  ]);

  let settledWallet =
    Number(mt5Bridge?.balance || 0) > 0
      ? Number(mt5Bridge?.balance)
      : Number(acctRow?.balance || params.savedBalance || 0) > 0
      ? Number(acctRow?.balance || params.savedBalance)
      : 100000;

  const uniqueSyms = Array.from(
    new Set((openRows || []).map((r) => String(r.symbol || "BTCUSDT").toUpperCase()))
  );
  const priceMap = new Map<string, number>();
  await Promise.all(
    uniqueSyms.map(async (sym) => {
      const px = await getFastLivePrice(sym, 0);
      if (px > 0) priceMap.set(sym, px);
    })
  );

  const livePositions: UniversalPosition[] = [];
  const newlyClosedPnls: number[] = [];

  for (const row of openRows || []) {
    const sym = String(row.symbol || "BTCUSDT").toUpperCase();
    const side: "BUY" | "SELL" = String(row.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
    const size = Number(row.qty || 0);
    const entryPrice = Number(row.entry_price || 0);
    if (size <= 0 || entryPrice <= 0) continue;

    const markPrice = priceMap.get(sym) || entryPrice;
    const sl = Number(row.sl_price || 0);
    const tp = Number(row.tp_price || 0);

    const m = computePositionMetrics({
      brokerType: bt,
      symbol: sym,
      side,
      size,
      entryPrice,
      markPrice,
    });

    // Automatic SL / TP trigger settlement on live-marked ledger accounts
    const hitSl = sl > 0 && (side === "BUY" ? markPrice <= sl : markPrice >= sl);
    const hitTp = tp > 0 && (side === "BUY" ? markPrice >= tp : markPrice <= tp);
    if (hitSl || hitTp) {
      const exitPx = hitTp ? tp : sl;
      const settledMetrics = computePositionMetrics({
        brokerType: bt,
        symbol: sym,
        side,
        size,
        entryPrice,
        markPrice: exitPx,
      });
      settledWallet = Number((settledWallet + settledMetrics.netPnl).toFixed(2));
      newlyClosedPnls.push(settledMetrics.netPnl);
      await Promise.all([
        params.supabase
          .from("trade_history")
          .update({
            status: "CLOSED",
            exit_price: exitPx,
            realized_pnl: settledMetrics.netPnl,
            closed_at: new Date().toISOString(),
            notes: hitTp ? "Take Profit hit" : "Stop Loss hit",
          })
          .eq("id", row.id)
          .eq("user_id", params.userId),
        params.supabase
          .from("broker_accounts")
          .update({
            balance: settledWallet,
            equity: settledWallet,
            updated_at: new Date().toISOString(),
          })
          .eq("id", params.accountId)
          .eq("user_id", params.userId),
      ]);
      continue;
    }

    livePositions.push({
      id: String(row.id),
      symbol: sym,
      side,
      size,
      contractUnits: m.contractUnits,
      marginUsed: m.marginUsed,
      entryPrice,
      markPrice,
      stopLoss: sl,
      takeProfit: tp,
      unrealisedPnl: m.netPnl,
      grossUnrealisedPnl: m.grossPnl,
      estFeeUsd: m.estFeeUsd,
      spreadOffsetUsd: m.spreadOffsetUsd,
      leverage: m.leverage,
      origin: String(row.origin || "TRADING_BOT"),
      strategyName: String(row.strategy_name || "Trading Bot"),
      openedAt: row.opened_at,
    });
  }

  const allTodayPnls = [
    ...(closedTodayRows || []).map((r) => Number(r.realized_pnl || 0)),
    ...newlyClosedPnls,
  ];
  const dailyStats = summarizeUniversalDaily(allTodayPnls);
  const unrealisedPnl = Number(
    livePositions.reduce((acc, p) => acc + p.unrealisedPnl, 0).toFixed(2)
  );
  const usedMargin = Number(
    livePositions.reduce((acc, p) => acc + p.marginUsed, 0).toFixed(2)
  );
  const totalEquity = Number((settledWallet + unrealisedPnl).toFixed(2));
  const availableBalance = Number(Math.max(0, totalEquity - usedMargin).toFixed(2));
  const marginLevel = usedMargin > 0 ? Number(((totalEquity / usedMargin) * 100).toFixed(1)) : 0;

  return {
    ok: true,
    accountingStyle: getBrokerAccountingStyle(bt),
    totalEquity,
    walletBalance: Number(settledWallet.toFixed(2)),
    availableBalance,
    usedMargin,
    marginLevel,
    usdtBalance: totalEquity,
    unrealisedPnl,
    dailyRealizedPnl: dailyStats.netUsd,
    dailyStats,
    positions: livePositions,
    latencyMs: Math.max(8, Date.now() - t0),
    syncedAt: new Date().toISOString(),
  };
}

export async function executeUniversalBrokerOrder(params: {
  supabase: SupabaseClient;
  userId: string;
  accountId: string;
  accountLabel: string;
  brokerType: string;
  symbol: string;
  side: "BUY" | "SELL";
  riskUsd: number;
  fixedQty?: number;
  entryPrice?: number;
  slPrice: number;
  tpPrice: number;
  origin: string;
  strategyName: string;
  aiConfidence?: number | null;
  notes?: string;
}): Promise<{
  ok: boolean;
  orderId?: string;
  qty?: number;
  entryPrice?: number;
  error?: string;
}> {
  const sym = params.symbol.toUpperCase();
  const entry =
    params.entryPrice && params.entryPrice > 0
      ? params.entryPrice
      : await getFastLivePrice(sym, 0);
  if (!entry || entry <= 0) {
    return { ok: false, error: `Could not resolve live price for ${sym}.` };
  }

  const sched = getBrokerRoundTripCostRate(params.brokerType, sym);
  // Ironclad Pre-Order R:R Sanity Gate for automated orders with both SL and TP
  if (params.slPrice > 0 && params.tpPrice > 0) {
    const dirValid =
      params.side === "BUY"
        ? params.slPrice < entry && params.tpPrice > entry
        : params.slPrice > entry && params.tpPrice < entry;
    const slD = Math.abs(entry - params.slPrice);
    const tpD = Math.abs(params.tpPrice - entry);
    if (!dirValid || slD <= 0 || tpD / slD < 1.5) {
      return {
        ok: false,
        error: `Rejected order: invalid or inverted SL/TP R:R for ${sym} (entry=${entry}, SL=${params.slPrice}, TP=${params.tpPrice})`,
      };
    }
  }
  const stopDist = Math.max(Math.abs(entry - params.slPrice), entry * 0.001);
  let qty = 0;

  if (params.fixedQty && params.fixedQty > 0) {
    qty = params.fixedQty;
  } else if (sched.isForexLots) {
    const quoteScale = sym.includes("JPY") && entry > 10 ? entry : 1;
    const units = (params.riskUsd * quoteScale) / stopDist;
    qty = Number(Math.max(0.01, Math.min(50, units / 100000)).toFixed(2));
  } else {
    const rawUnits = params.riskUsd / stopDist;
    const dec = entry >= 1000 ? 3 : entry >= 10 ? 2 : 1;
    qty = Number(Math.max(0.001, rawUnits).toFixed(dec));
  }

  const orderId = `${params.brokerType.toLowerCase()}-${Date.now()}-${Math.floor(Math.random() * 999)}`;
  const { data, error } = await params.supabase
    .from("trade_history")
    .insert({
      user_id: params.userId,
      broker_account_id: params.accountId,
      broker_label: params.accountLabel,
      broker_type: params.brokerType,
      broker_order_id: orderId,
      symbol: sym,
      side: params.side,
      status: "OPEN",
      origin: params.origin,
      strategy_name: params.strategyName,
      qty,
      entry_price: entry,
      sl_price: params.slPrice,
      tp_price: params.tpPrice,
      ai_confidence: params.aiConfidence ?? null,
      notes: params.notes || null,
    })
    .select("id")
    .single();

  if (error) return { ok: false, error: error.message };
  return { ok: true, orderId: String(data?.id || orderId), qty, entryPrice: entry };
}

export async function closeUniversalBrokerPositions(params: {
  supabase: SupabaseClient;
  userId: string;
  accountId: string;
  brokerType: string;
  positionId?: string | null;
  symbol?: string | null;
  flattenAll?: boolean;
  closeNote?: string;
}): Promise<{ ok: boolean; closedCount: number }> {
  let q = params.supabase
    .from("trade_history")
    .select("*")
    .eq("user_id", params.userId)
    .eq("broker_account_id", params.accountId)
    .eq("status", "OPEN");

  if (!params.flattenAll) {
    if (params.positionId) q = q.eq("id", params.positionId);
    else if (params.symbol) q = q.eq("symbol", params.symbol.toUpperCase());
  }

  const { data: rows } = await q;
  if (!rows || rows.length === 0) return { ok: true, closedCount: 0 };

  const { data: acct } = await params.supabase
    .from("broker_accounts")
    .select("balance")
    .eq("id", params.accountId)
    .eq("user_id", params.userId)
    .maybeSingle();

  let wallet = Number(acct?.balance || 0) > 0 ? Number(acct?.balance) : 100000;
  let closedCount = 0;

  for (const r of rows) {
    const sym = String(r.symbol || "BTCUSDT").toUpperCase();
    const side: "BUY" | "SELL" = String(r.side || "BUY").toUpperCase() === "SELL" ? "SELL" : "BUY";
    const entry = Number(r.entry_price || 0);
    const size = Number(r.qty || 0);
    const livePx = await getFastLivePrice(sym, entry);
    const m = computePositionMetrics({
      brokerType: params.brokerType,
      symbol: sym,
      side,
      size,
      entryPrice: entry,
      markPrice: livePx,
    });
    wallet = Number((wallet + m.netPnl).toFixed(2));
    await params.supabase
      .from("trade_history")
      .update({
        status: "CLOSED",
        exit_price: livePx,
        realized_pnl: m.netPnl,
        closed_at: new Date().toISOString(),
        notes: params.closeNote || r.notes || "Closed at live market",
      })
      .eq("id", r.id)
      .eq("user_id", params.userId);
    closedCount++;
  }

  await params.supabase
    .from("broker_accounts")
    .update({ balance: wallet, equity: wallet, updated_at: new Date().toISOString() })
    .eq("id", params.accountId)
    .eq("user_id", params.userId);

  return { ok: true, closedCount };
}

export async function modifyUniversalBrokerStops(params: {
  supabase: SupabaseClient;
  userId: string;
  accountId: string;
  positionId?: string | null;
  symbol: string;
  stopLoss?: number;
  takeProfit?: number;
}): Promise<{ ok: boolean; stopLoss?: number; takeProfit?: number; error?: string }> {
  const patch: Record<string, unknown> = {};
  if (params.stopLoss && params.stopLoss > 0) patch.sl_price = params.stopLoss;
  if (params.takeProfit && params.takeProfit > 0) patch.tp_price = params.takeProfit;

  let q = params.supabase
    .from("trade_history")
    .update(patch)
    .eq("user_id", params.userId)
    .eq("broker_account_id", params.accountId)
    .eq("status", "OPEN");

  if (params.positionId) q = q.eq("id", params.positionId);
  else q = q.eq("symbol", params.symbol.toUpperCase());

  const { error } = await q;
  if (error) return { ok: false, error: error.message };
  return { ok: true, stopLoss: params.stopLoss, takeProfit: params.takeProfit };
}
