import crypto from "crypto";

export type BybitEnv = "DEMO" | "LIVE";

export interface BybitCreds {
  apiKey: string;
  apiSecret: string;
  environment: BybitEnv;
}

export function resolveBybitCreds(override?: Partial<BybitCreds>): BybitCreds {
  const apiKey = (override?.apiKey || process.env.BYBIT_DEMO_API_KEY || "").trim();
  const apiSecret = (override?.apiSecret || process.env.BYBIT_DEMO_API_SECRET || "").trim();
  const environment: BybitEnv = override?.environment === "LIVE" ? "LIVE" : "DEMO";
  if (!apiKey || !apiSecret) {
    throw new Error("Bybit API credentials are not configured.");
  }
  return { apiKey, apiSecret, environment };
}

function getBaseUrl(env: BybitEnv): string {
  return env === "LIVE" ? "https://api.bybit.com" : "https://api-demo.bybit.com";
}

function signV5(
  apiKey: string,
  apiSecret: string,
  timestamp: string,
  recvWindow: string,
  payload: string
): string {
  return crypto
    .createHmac("sha256", apiSecret)
    .update(`${timestamp}${apiKey}${recvWindow}${payload}`)
    .digest("hex");
}

export async function bybitGet(
  path: string,
  query: Record<string, string>,
  creds: BybitCreds
) {
  const qs = new URLSearchParams(query).toString();
  const ts = Date.now().toString();
  const recvWindow = "5000";
  const sig = signV5(creds.apiKey, creds.apiSecret, ts, recvWindow, qs);
  const url = `${getBaseUrl(creds.environment)}${path}${qs ? `?${qs}` : ""}`;

  const t0 = Date.now();
  const res = await fetch(url, {
    method: "GET",
    headers: {
      "X-BAPI-API-KEY": creds.apiKey,
      "X-BAPI-TIMESTAMP": ts,
      "X-BAPI-RECV-WINDOW": recvWindow,
      "X-BAPI-SIGN": sig,
    },
    signal: AbortSignal.timeout(5500),
    cache: "no-store",
  });
  const latencyMs = Date.now() - t0;
  const data = await res.json();
  return { data, latencyMs };
}

export async function bybitPost(
  path: string,
  bodyObj: Record<string, unknown>,
  creds: BybitCreds
) {
  const bodyStr = JSON.stringify(bodyObj);
  const ts = Date.now().toString();
  const recvWindow = "5000";
  const sig = signV5(creds.apiKey, creds.apiSecret, ts, recvWindow, bodyStr);
  const url = `${getBaseUrl(creds.environment)}${path}`;

  const t0 = Date.now();
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-BAPI-API-KEY": creds.apiKey,
      "X-BAPI-TIMESTAMP": ts,
      "X-BAPI-RECV-WINDOW": recvWindow,
      "X-BAPI-SIGN": sig,
    },
    signal: AbortSignal.timeout(8000),
    body: bodyStr,
    cache: "no-store",
  });
  const latencyMs = Date.now() - t0;
  const data = await res.json();
  return { data, latencyMs };
}

export function roundToStep(value: number, step: number): string {
  if (step <= 0) return value.toFixed(4);
  const decimals = Math.max(0, Math.round(-Math.log10(step)));
  const stepped = Math.floor(value / step) * step;
  return stepped.toFixed(decimals);
}

export function roundPriceToTick(price: number, tickSize: number): string {
  if (tickSize <= 0) return price.toFixed(2);
  const decimals = Math.max(0, Math.round(-Math.log10(tickSize)));
  const rounded = Math.round(price / tickSize) * tickSize;
  return rounded.toFixed(decimals);
}

export async function getBybitInstrumentSpec(symbol: string, env: BybitEnv = "DEMO") {
  const clean = symbol.toUpperCase().replace("/", "");
  const base = getBaseUrl(env);
  const [instRes, tickRes] = await Promise.all([
    fetch(`${base}/v5/market/instruments-info?category=linear&symbol=${clean}`, {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    }).then((r) => r.json()),
    fetch(`${base}/v5/market/tickers?category=linear&symbol=${clean}`, {
      signal: AbortSignal.timeout(5000),
      cache: "no-store",
    }).then((r) => r.json()),
  ]);

  const info = instRes?.result?.list?.[0];
  const ticker = tickRes?.result?.list?.[0];
  if (!info || !ticker) {
    throw new Error(`Bybit linear contract '${clean}' not found.`);
  }

  return {
    symbol: clean,
    lastPrice: Number(ticker.lastPrice),
    bid1Price: Number(ticker.bid1Price || ticker.lastPrice),
    ask1Price: Number(ticker.ask1Price || ticker.lastPrice),
    price24hPcnt: Number(ticker.price24hPcnt || 0) * 100,
    tickSize: Number(info.priceFilter?.tickSize || "0.1"),
    qtyStep: Number(info.lotSizeFilter?.qtyStep || "0.001"),
    minOrderQty: Number(info.lotSizeFilter?.minOrderQty || "0.001"),
    maxOrderQty: Math.min(
      Number(info.lotSizeFilter?.maxOrderQty || "100"),
      Number(info.lotSizeFilter?.maxMktOrderQty || info.lotSizeFilter?.maxOrderQty || "100")
    ),
  };
}

export interface LiveBybitPosition {
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  takeProfit: number;
  unrealisedPnl: number;
  grossUnrealisedPnl?: number;
  estFeeUsd?: number;
  leverage: string;
  positionValue: number;
}

export async function syncBybitAccount(creds: BybitCreds) {
  const now = new Date();
  const startOfUtcDayMs = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate()
  );

  const [balRes, posRes, closedTodayRes] = await Promise.all([
    bybitGet("/v5/account/wallet-balance", { accountType: "UNIFIED" }, creds),
    bybitGet("/v5/position/list", { category: "linear", settleCoin: "USDT", limit: "50" }, creds),
    bybitGet(
      "/v5/position/closed-pnl",
      { category: "linear", startTime: String(startOfUtcDayMs), limit: "100" },
      creds
    ).catch(() => ({ data: { retCode: -1, result: { list: [] } }, latencyMs: 0 })),
  ]);

  if (balRes.data.retCode !== 0) {
    throw new Error(`Bybit wallet error (${balRes.data.retCode}): ${balRes.data.retMsg}`);
  }

  const acct = balRes.data.result?.list?.[0] || {};
  const coins: { coin: string; walletBalance: string; equity: string }[] = acct.coin || [];
  const usdtCoin = coins.find((c) => c.coin === "USDT");

  const rawList: Record<string, string>[] = posRes.data?.result?.list || [];
  const positions: LiveBybitPosition[] = rawList
    .filter((p) => Number(p.size || 0) > 0)
    .map((p) => {
      const grossPnl = Number(p.unrealisedPnl || 0);
      const posVal = Number(p.positionValue || 0) || Number(p.size || 0) * Number(p.avgPrice || 0);
      // Deduct actual opening fee/funding (`curRealisedPnl` when negative) + est. closing market taker fee (0.0605%)
      const openFee = Math.abs(Math.min(0, Number(p.curRealisedPnl || 0))) || posVal * 0.000605;
      const closeFee = posVal * 0.000605;
      const estFeeUsd = Number((openFee + closeFee).toFixed(2));
      const netPnl = Number((grossPnl - estFeeUsd).toFixed(2));
      return {
        symbol: p.symbol,
        side: p.side === "Buy" ? "BUY" : "SELL",
        size: Number(p.size),
        entryPrice: Number(p.avgPrice || 0),
        markPrice: Number(p.markPrice || p.avgPrice || 0),
        stopLoss: Number(p.stopLoss || 0),
        takeProfit: Number(p.takeProfit || 0),
        unrealisedPnl: netPnl,
        grossUnrealisedPnl: Number(grossPnl.toFixed(2)),
        estFeeUsd,
        leverage: p.leverage || "10",
        positionValue: posVal,
      };
    });

  const totalUnrealisedPnl = positions.reduce((acc, p) => acc + p.unrealisedPnl, 0);
  const closedTodayList: Record<string, string>[] = closedTodayRes?.data?.result?.list || [];
  const dailyRealizedPnl = closedTodayList.reduce(
    (acc, row) => acc + Number(row.closedPnl || 0),
    0
  );

  return {
    ok: true,
    environment: creds.environment,
    latencyMs: balRes.latencyMs,
    // Match Bybit Unified Trading Account's "Margin Balance" (Wallet Balance + Floating P&L after collateral haircut)
    totalEquity: Number(acct.totalMarginBalance || acct.totalEquity || 0),
    marginBalance: Number(acct.totalMarginBalance || acct.totalEquity || 0),
    rawTotalEquity: Number(acct.totalEquity || 0),
    walletBalance: Number(acct.totalWalletBalance || 0),
    availableBalance: Number(acct.totalAvailableBalance || 0),
    usdtBalance: Number(usdtCoin?.walletBalance || acct.totalWalletBalance || 0),
    unrealisedPnl: Number(totalUnrealisedPnl.toFixed(2)),
    dailyRealizedPnl: Number(dailyRealizedPnl.toFixed(2)),
    positions,
    syncedAt: new Date().toISOString(),
  };
}
