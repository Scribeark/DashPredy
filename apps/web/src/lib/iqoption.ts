import { getMarket } from "./markets";

export type IqOptionGatewayKey =
  | "marginal-forex"
  | "marginal-crypto"
  | "marginal-cfd"
  | "binary-options"
  | "digital-options"
  | "blitz-options"
  | "turbo-options";

export const IQ_OPTION_MCP_ENDPOINTS: Record<IqOptionGatewayKey, string> = {
  "binary-options": "https://binary-options.mcp.iqoption.com",
  "blitz-options": "https://blitz-options.mcp.iqoption.com",
  "digital-options": "https://digital-options.mcp.iqoption.com",
  "marginal-cfd": "https://marginal-cfd.mcp.iqoption.com",
  "marginal-crypto": "https://marginal-crypto.mcp.iqoption.com",
  "marginal-forex": "https://marginal-forex.mcp.iqoption.com",
  "turbo-options": "https://turbo-options.mcp.iqoption.com",
};

interface McpCallResult {
  structuredContent?: Record<string, unknown>;
  content?: { type: string; text?: string }[];
  isError?: boolean;
}

function parseRpcPayload(raw: string): Record<string, unknown> {
  let payload = raw.trim();
  for (const line of payload.split("\n")) {
    if (line.startsWith("data: ")) {
      payload = line.slice(6).trim();
      break;
    }
  }
  return JSON.parse(payload);
}

function extractResultData(result?: McpCallResult): Record<string, unknown> {
  if (!result) return {};
  if (result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent;
  }
  const text = result.content?.[0]?.text;
  if (text) {
    try {
      return JSON.parse(text);
    } catch {
      return { raw: text };
    }
  }
  return {};
}

// Stateful MCP session pool (10m TTL per token+gateway) + single-flight init + gateway health tracker
const mcpSessionPool = new Map<string, { sid: string; expiresAt: number }>();
const mcpInitInFlight = new Map<string, Promise<string | null>>();
const iqGatewaySlowUntil = new Map<IqOptionGatewayKey, number>();

function markGatewaySlow(gateway: IqOptionGatewayKey) {
  iqGatewaySlowUntil.set(gateway, Date.now() + 45_000);
}

function markGatewayHealthy(gateway: IqOptionGatewayKey) {
  iqGatewaySlowUntil.delete(gateway);
}

function sessionKey(gateway: IqOptionGatewayKey, token: string): string {
  const clean = token.trim();
  return `${gateway}:${clean.slice(0, 8)}:${clean.slice(-6)}`;
}

async function initMcpSession(
  gateway: IqOptionGatewayKey,
  token: string,
  timeoutOverrideMs?: number
): Promise<string | null> {
  const key = sessionKey(gateway, token);
  const existingInit = mcpInitInFlight.get(key);
  if (existingInit) return existingInit;

  const initTimeout = timeoutOverrideMs ? Math.min(2200, timeoutOverrideMs) : 2200;
  const work = (async () => {
    const url = IQ_OPTION_MCP_ENDPOINTS[gateway];
    const baseHeaders: Record<string, string> = {
      Authorization: `Bearer ${token.trim()}`,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
    };
    const initRes = await fetch(url, {
      method: "POST",
      headers: baseHeaders,
      signal: AbortSignal.timeout(initTimeout),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "dashpredy", version: "1.0.0" },
        },
      }),
      cache: "no-store",
    });
    if (!initRes.ok) {
      throw new Error(`IQ Option MCP (${gateway}) auth error: HTTP ${initRes.status}`);
    }
    const sid = initRes.headers.get("mcp-session-id");
    const sessionHeaders = sid ? { ...baseHeaders, "Mcp-Session-Id": sid } : baseHeaders;
    await fetch(url, {
      method: "POST",
      headers: sessionHeaders,
      signal: AbortSignal.timeout(1000),
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      cache: "no-store",
    }).catch(() => {});

    if (sid) {
      mcpSessionPool.set(key, {
        sid,
        expiresAt: Date.now() + 10 * 60 * 1000,
      });
    }
    return sid;
  })().finally(() => {
    mcpInitInFlight.delete(key);
  });

  mcpInitInFlight.set(key, work);
  return work;
}

const IQ_MUTATING_TOOLS = new Set([
  "place_market_order",
  "close_position",
  "change_position_stop_loss",
  "change_position_take_profit",
]);

export async function callIqOptionMcpTool(
  gateway: IqOptionGatewayKey,
  token: string,
  toolName: string,
  args: Record<string, unknown> = {},
  allowRetry = true,
  timeoutOverrideMs?: number
): Promise<Record<string, unknown>> {
  const url = IQ_OPTION_MCP_ENDPOINTS[gateway];
  const key = sessionKey(gateway, token);
  const cached = mcpSessionPool.get(key);
  const sid =
    cached && cached.expiresAt > Date.now()
      ? cached.sid
      : await initMcpSession(gateway, token, timeoutOverrideMs);

  const sessionHeaders: Record<string, string> = {
    Authorization: `Bearer ${token.trim()}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(sid ? { "Mcp-Session-Id": sid } : {}),
  };

  const timeoutMs = IQ_MUTATING_TOOLS.has(toolName)
    ? 8000
    : timeoutOverrideMs ?? 2200;
  let callRes: Response;
  try {
    callRes = await fetch(url, {
      method: "POST",
      headers: sessionHeaders,
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: Date.now() % 1000000,
        method: "tools/call",
        params: { name: toolName, arguments: args },
      }),
      cache: "no-store",
    });
  } catch (err) {
    markGatewaySlow(gateway);
    throw err;
  }

  // If cached session expired (400/401/403/404), re-init once; never hammer 429 rate-limits or 5xx
  if (!callRes.ok) {
    const isSessionError = [400, 401, 403, 404].includes(callRes.status);
    if (isSessionError && allowRetry && toolName !== "place_market_order") {
      mcpSessionPool.delete(key);
      return callIqOptionMcpTool(gateway, token, toolName, args, false, timeoutOverrideMs);
    }
    if (callRes.status >= 500) markGatewaySlow(gateway);
    throw new Error(`IQ Option MCP (${gateway}) HTTP ${callRes.status} on ${toolName}`);
  }

  const txt = await callRes.text();
  const parsed = parseRpcPayload(txt);
  const result = parsed.result as McpCallResult | undefined;
  if (parsed.error) {
    const errObj = parsed.error as { message?: string };
    const errMsg = String(errObj.message || "");
    const isRateLimited = /rate.?limit|too many|429/i.test(errMsg);
    if (!isRateLimited && allowRetry && toolName !== "place_market_order") {
      mcpSessionPool.delete(key);
      return callIqOptionMcpTool(gateway, token, toolName, args, false, timeoutOverrideMs);
    }
    throw new Error(errMsg || `IQ Option MCP error on ${toolName}`);
  }
  if (result?.isError) {
    const errData = extractResultData(result);
    throw new Error(
      String(errData.error || errData.message || errData.raw || `IQ Option tool ${toolName} failed`)
    );
  }
  markGatewayHealthy(gateway);
  return extractResultData(result);
}

export interface IqOptionPosition {
  id: string;
  gateway: IqOptionGatewayKey;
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
  estFeeUsd: number;
  spreadOffsetUsd: number;
  leverage: string;
  openedAt?: string;
}

export interface IqOptionClosedTrade {
  id: string;
  gateway: IqOptionGatewayKey;
  symbol: string;
  side: "BUY" | "SELL";
  qty: number;
  entryPrice: number;
  exitPrice: number;
  realizedPnl: number;
  openedAt: string;
  closedAt: string;
}

interface RawBalance {
  balance_id?: number;
  id?: number;
  type?: string;
  amount?: number;
  equity?: number;
  equity_usd?: number;
  free_margin?: number;
  margin?: number;
  margin_level?: number;
  pnl?: number;
  pnl_net?: number;
  currency?: string;
}

function pickBalance(balances: RawBalance[], env: "DEMO" | "LIVE"): RawBalance | null {
  if (!balances.length) return null;
  const targetType = env === "LIVE" ? "regular" : "training";
  return (
    balances.find((b) => String(b.type || "").toLowerCase() === targetType) ||
    balances[0] ||
    null
  );
}

function parseIqTimestamp(val: unknown): string {
  if (val == null || val === "") return new Date().toISOString();
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const n = Number(trimmed);
      if (Number.isFinite(n) && n > 0) {
        const ms = n > 1e12 ? n : n * 1000;
        const d = new Date(ms);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
      }
    }
    const d = new Date(trimmed);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
    return new Date().toISOString();
  }
  if (typeof val === "number" && Number.isFinite(val) && val > 0) {
    const ms = val > 1e12 ? val : val * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

const IQ_NAME_TO_SYMBOL: Record<string, string> = {
  BITCOIN: "BTCUSDT",
  ETHEREUM: "ETHUSDT",
  SOLANA: "SOLUSDT",
  RIPPLE: "XRPUSDT",
  LITECOIN: "LTCUSDT",
  AVALANCHE: "AVAXUSDT",
  CARDANO: "ADAUSDT",
  DOGECOIN: "DOGEUSDT",
  CHAINLINK: "LINKUSDT",
  POLKADOT: "DOTUSDT",
  COSMOS: "ATOMUSDT",
  UNISWAP: "UNIUSDT",
  NEARPROTOCOL: "NEARUSDT",
  NEAR: "NEARUSDT",
  BINANCE: "BNBUSDT",
  BINANCECOIN: "BNBUSDT",
  GOLD: "XAUUSD",
  SILVER: "XAGUSD",
  US100: "NAS100",
  NASDAQ: "NAS100",
  NASDAQ100: "NAS100",
  US30: "US30",
  DOWJONES: "US30",
  US500: "SPX500",
  SP500: "SPX500",
  CRUDEOIL: "USOIL",
  WTI: "USOIL",
};

export function normalizeIqSymbol(
  raw: Record<string, unknown>,
  gateway: IqOptionGatewayKey
): string {
  const rawName = String(
    raw.ticker || raw.asset_name || raw.symbol || raw.instrument_id || raw.active_id || "IQ_ASSET"
  ).trim();
  const clean = rawName.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (IQ_NAME_TO_SYMBOL[clean]) return IQ_NAME_TO_SYMBOL[clean];
  for (const [k, v] of Object.entries(IQ_NAME_TO_SYMBOL)) {
    if (clean.startsWith(k) && k.length >= 4) return v;
  }
  if (gateway === "marginal-forex") {
    return clean.replace(/OTC$/, "");
  }
  return clean || rawName.toUpperCase();
}

function parseIqSide(raw: Record<string, unknown>): "BUY" | "SELL" {
  const s = String(raw.type || raw.direction || raw.side || "long").toLowerCase();
  if (s.includes("short") || s.includes("sell") || s.includes("put")) return "SELL";
  return "BUY";
}

/**
 * Resolves exact price decimal precision for any IQ Option instrument.
 * Prevents coarse 2-decimal fallback on sub-$1 / sub-$10 tokens (e.g. ADAUSDT at $0.11684)
 * from rounding SL/TP to 0.13 / 0.11 and inverting Reward:Risk.
 */
export function resolveIqPriceDecimals(
  symbol: string,
  refPrice: number,
  gateway: IqOptionGatewayKey,
  explicitPrecision?: unknown
): number {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (gateway === "marginal-forex") {
    return cleanSym.includes("JPY") ? 3 : 5;
  }
  const mktDec = getMarket(cleanSym).decimals;
  const absPx = Math.abs(refPrice || 0);
  const magDec =
    absPx > 0 && absPx < 0.05
      ? 6
      : absPx > 0 && absPx < 1
      ? 5
      : absPx > 0 && absPx < 20
      ? 4
      : absPx > 0 && absPx < 200
      ? 3
      : 2;

  const expNum = Number(explicitPrecision);
  if (Number.isInteger(expNum) && expNum >= 1 && expNum <= 6) {
    return Math.min(6, Math.max(expNum, magDec));
  }
  return Math.min(6, Math.max(2, mktDec, magDec));
}

function roundIqPrice(val: number, sym: string, gateway: IqOptionGatewayKey): number {
  if (!Number.isFinite(val) || val === 0) return 0;
  const dec = resolveIqPriceDecimals(sym, val, gateway);
  return Number(val.toFixed(dec));
}

function normalizeIqPosition(
  raw: Record<string, unknown>,
  gateway: IqOptionGatewayKey
): IqOptionPosition {
  const side = parseIqSide(raw);
  const sym = normalizeIqSymbol(raw, gateway);
  const rawCount = Number(raw.count ?? raw.amount ?? raw.qty ?? raw.volume ?? 0);
  const marginUsed = Number(Number(raw.amount ?? raw.margin ?? 0).toFixed(2));
  // IQ Option marginal-forex reports `count` in base currency units (e.g. 24200 = 0.242 lots)
  const size =
    gateway === "marginal-forex" && rawCount >= 100
      ? Number((rawCount / 100000).toFixed(4))
      : rawCount;

  const entryPrice = roundIqPrice(
    Number(raw.open_price ?? raw.open_quote ?? raw.entry_price ?? 0),
    sym,
    gateway
  );
  const markPrice = roundIqPrice(
    Number(
      raw.current_price ?? raw.current_quote ?? raw.close_price ?? raw.close_quote ?? raw.open_price ?? 0
    ),
    sym,
    gateway
  );
  const unrealisedPnl = Number(
    Number(raw.expected_pnl ?? raw.pnl_net ?? raw.pnl ?? raw.unrealized_pnl ?? 0).toFixed(2)
  );

  // Compute exact embedded IQ Option spread/swap cost (`grossMoveUsd - expected_pnl`) + minimum spread floor
  const contractUnits = rawCount > 0 ? rawCount : size;
  const priceDiff = side === "BUY" ? markPrice - entryPrice : entryPrice - markPrice;
  const grossMoveUsd =
    sym.includes("JPY") && gateway === "marginal-forex" && entryPrice > 10
      ? (priceDiff * contractUnits) / entryPrice
      : priceDiff * contractUnits;
  const spreadOffsetUsd = Number((grossMoveUsd - unrealisedPnl).toFixed(2));
  const notionalUsd = Number(raw.volume_enrolled ?? 0) || contractUnits * entryPrice;
  const minSpreadRate =
    gateway === "marginal-forex" ? 0.00016 : gateway === "marginal-cfd" ? 0.00045 : 0.00085;
  const minSpreadFloor = Math.max(0.15, notionalUsd * minSpreadRate);
  const estFeeUsd = Number(Math.max(spreadOffsetUsd, minSpreadFloor).toFixed(2));

  return {
    id: String(raw.position_id ?? raw.id ?? `${gateway}-${sym}`),
    gateway,
    symbol: sym,
    side,
    size,
    contractUnits,
    marginUsed,
    entryPrice,
    markPrice,
    stopLoss: roundIqPrice(
      Number(raw.stop_lose_price ?? raw.stop_loss_price ?? raw.stop_loss ?? 0),
      sym,
      gateway
    ),
    takeProfit: roundIqPrice(
      Number(raw.take_profit_price ?? raw.take_profit ?? 0),
      sym,
      gateway
    ),
    unrealisedPnl,
    estFeeUsd,
    spreadOffsetUsd,
    leverage: `${Number(raw.leverage || 1)}x`,
    openedAt: raw.open_time ? parseIqTimestamp(raw.open_time) : undefined,
  };
}

type IqSyncSnapshot = {
  ok: true;
  balanceId: number | undefined;
  balanceType: string;
  currency: string;
  totalEquity: number;
  walletBalance: number;
  availableBalance: number;
  usedMargin: number;
  marginLevel: number;
  usdtBalance: number;
  unrealisedPnl: number;
  dailyRealizedPnl: number;
  positions: IqOptionPosition[];
  gatewaysConnected: number;
  latencyMs: number;
};

// In-flight deduplication + short hot caches so 1s Overview + 3s Trade History polls never collide
const iqSyncCache = new Map<string, { data: IqSyncSnapshot; expiresAt: number }>();
const iqSyncInFlight = new Map<string, Promise<IqSyncSnapshot>>();
const iqGatewayPosCache = new Map<string, IqOptionPosition[]>();
const iqBalanceIdCache = new Map<string, { balanceId: number; expiresAt: number }>();
const iqRateLimitUntil = new Map<string, number>();
const iqClosedCache = new Map<string, { data: IqOptionClosedTrade[]; expiresAt: number }>();
const iqClosedInFlight = new Map<string, Promise<IqOptionClosedTrade[]>>();

function iqCacheKey(token: string, env: "DEMO" | "LIVE"): string {
  const clean = token.trim();
  return `${env}:${clean.slice(0, 8)}:${clean.slice(-6)}`;
}

async function syncIqOptionAccountFresh(
  token: string,
  env: "DEMO" | "LIVE",
  hintBalanceId?: number,
  options?: { fastBudgetMs?: number }
): Promise<IqSyncSnapshot> {
  const t0 = Date.now();
  const now = Date.now();
  const baseKey = iqCacheKey(token, env);
  const cachedBalEntry = iqBalanceIdCache.get(baseKey);
  const knownBalanceId =
    cachedBalEntry && cachedBalEntry.expiresAt > now
      ? cachedBalEntry.balanceId
      : hintBalanceId && Number.isFinite(hintBalanceId) && hintBalanceId > 0
      ? hintBalanceId
      : undefined;

  const marginGateways: IqOptionGatewayKey[] = [
    "marginal-crypto",
    "marginal-cfd",
    "marginal-forex",
  ];
  const orderedBalanceGateways = [...marginGateways].sort((a, b) => {
    const aSlow = (iqGatewaySlowUntil.get(a) || 0) > now ? 1 : 0;
    const bSlow = (iqGatewaySlowUntil.get(b) || 0) > now ? 1 : 0;
    return aSlow - bSlow;
  });

  const gwTimeout = options?.fastBudgetMs ? Math.max(450, options.fastBudgetMs) : 2200;

  // Pre-warm remaining MCP sessions concurrently when cold so handshakes overlap
  if (!knownBalanceId) {
    for (const gw of orderedBalanceGateways.slice(1)) {
      void initMcpSession(gw, token, gwTimeout).catch(() => {});
    }
  }

  // Hedged balance fetch: tries healthiest gateway first, hedges to 2nd after 350ms if needed
  const fetchBalances = async (): Promise<Record<string, unknown>> => {
    const [primary, secondary, tertiary] = orderedBalanceGateways;
    let hedgeTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const p1 = callIqOptionMcpTool(primary, token, "list_balances", { types: "ALL" }, true, gwTimeout);
      const p2 = new Promise<Record<string, unknown>>((resolve, reject) => {
        hedgeTimer = setTimeout(() => {
          callIqOptionMcpTool(secondary, token, "list_balances", { types: "ALL" }, true, gwTimeout)
            .then(resolve)
            .catch(reject);
        }, 350);
      });
      const res = await Promise.any([
        p1.then((v) => {
          if (hedgeTimer) clearTimeout(hedgeTimer);
          return v;
        }),
        p2,
      ]);
      return res;
    } catch {
      if (hedgeTimer) clearTimeout(hedgeTimer);
      return await callIqOptionMcpTool(tertiary, token, "list_balances", { types: "ALL" }, true, gwTimeout);
    }
  };

  const fetchPositionsForBal = (balId: number): Promise<IqOptionPosition[][]> =>
    Promise.all(
      marginGateways.map(async (gw) => {
        const gwKey = `${baseKey}:${gw}`;
        const cachedPos = iqGatewayPosCache.get(gwKey) || [];
        const callPromise = callIqOptionMcpTool(
          gw,
          token,
          "list_positions",
          { balance_id: balId },
          true,
          gwTimeout
        )
          .then((data) => {
            const rows = (data.positions as Record<string, unknown>[]) || [];
            const normalized = rows.map((r) => normalizeIqPosition(r, gw));
            iqGatewayPosCache.set(gwKey, normalized);
            return normalized;
          })
          .catch(() => cachedPos);

        if (!options?.fastBudgetMs) return callPromise;
        return Promise.race([
          callPromise,
          new Promise<IqOptionPosition[]>((resolve) =>
            setTimeout(() => resolve(cachedPos), options.fastBudgetMs)
          ),
        ]);
      })
    );

  // When balanceId is cached (15m TTL), fetch balances + all 3 position gateways in ONE parallel RTT
  let balData: Record<string, unknown>;
  let posResults: IqOptionPosition[][] = [];
  if (knownBalanceId) {
    const [bData, pRes] = await Promise.all([
      fetchBalances(),
      fetchPositionsForBal(knownBalanceId),
    ]);
    balData = bData;
    posResults = pRes;
  } else {
    balData = await fetchBalances();
  }

  const balances = (balData.balances as RawBalance[]) || [];
  const chosen = pickBalance(balances, env);
  const balanceId = chosen?.balance_id || chosen?.id;
  if (balanceId) {
    iqBalanceIdCache.set(baseKey, {
      balanceId,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });
  }

  if (balanceId && balanceId !== knownBalanceId) {
    posResults = await fetchPositionsForBal(balanceId);
  }

  const positions: IqOptionPosition[] = [];
  for (const list of posResults) positions.push(...list);

  const equity = Number(Number(chosen?.equity ?? chosen?.equity_usd ?? chosen?.amount ?? 0).toFixed(2));
  const wallet = Number(Number(chosen?.amount ?? equity).toFixed(2));
  const freeMargin = Number(Number(chosen?.free_margin ?? wallet).toFixed(2));
  const usedMargin = Number(
    Number(
      chosen?.margin ??
        Math.max(
          0,
          positions.reduce((acc, p) => acc + (p.marginUsed || 0), 0)
        )
    ).toFixed(2)
  );
  const marginLevel = Number(
    Number(chosen?.margin_level ?? (usedMargin > 0 ? (equity / usedMargin) * 100 : 0)).toFixed(1)
  );
  const unrealisedPnl = Number(
    (
      Number(chosen?.pnl_net ?? chosen?.pnl ?? 0) ||
      positions.reduce((acc, p) => acc + p.unrealisedPnl, 0)
    ).toFixed(2)
  );

  return {
    ok: true,
    balanceId,
    balanceType: chosen?.type || (env === "LIVE" ? "regular" : "training"),
    currency: chosen?.currency || "USD",
    totalEquity: equity,
    walletBalance: wallet,
    availableBalance: freeMargin,
    usedMargin,
    marginLevel,
    usdtBalance: equity,
    unrealisedPnl,
    dailyRealizedPnl: 0,
    positions,
    gatewaysConnected: Object.keys(IQ_OPTION_MCP_ENDPOINTS).length,
    latencyMs: Date.now() - t0,
  };
}

export async function syncIqOptionAccount(
  token: string,
  env: "DEMO" | "LIVE" = "DEMO",
  hintBalanceId?: number,
  options?: { fastBudgetMs?: number }
): Promise<IqSyncSnapshot> {
  const key = iqCacheKey(token, env);
  const now = Date.now();
  const cached = iqSyncCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }
  const rateCoolUntil = iqRateLimitUntil.get(key) || 0;
  if (rateCoolUntil > now && cached && cached.expiresAt + 65_000 > now) {
    return cached.data;
  }
  const existing = iqSyncInFlight.get(key);
  if (existing) return existing;

  const p = syncIqOptionAccountFresh(token, env, hintBalanceId, options)
    .then((snap) => {
      // 3.5s hot cache + 3.5s client cadence keeps total load well inside IQ Option's 60 req/min limit
      iqRateLimitUntil.delete(key);
      iqSyncCache.set(key, { data: snap, expiresAt: Date.now() + 3500 });
      return snap;
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : "";
      if (/rate.?limit|too many|429/i.test(msg)) {
        iqRateLimitUntil.set(key, Date.now() + 12_000);
      }
      // Serve last valid snapshot for up to 65s if IQ Option temporarily rate-limits
      if (cached && cached.expiresAt + 65_000 > Date.now()) {
        return cached.data;
      }
      throw err;
    })
    .finally(() => {
      iqSyncInFlight.delete(key);
    });
  iqSyncInFlight.set(key, p);
  return p;
}

export async function fetchIqOptionClosedHistory(
  token: string,
  env: "DEMO" | "LIVE" = "DEMO",
  knownBalanceId?: number
): Promise<IqOptionClosedTrade[]> {
  const key = iqCacheKey(token, env);
  const now = Date.now();
  const cached = iqClosedCache.get(key);
  if (cached && cached.expiresAt > now) return cached.data;
  const inflight = iqClosedInFlight.get(key);
  if (inflight) return inflight;

  const run = (async (): Promise<IqOptionClosedTrade[]> => {
    let balanceId = knownBalanceId;
    if (!balanceId) {
      const balCached = iqBalanceIdCache.get(key);
      if (balCached && balCached.expiresAt > Date.now()) {
        balanceId = balCached.balanceId;
      } else {
        const balData = await callIqOptionMcpTool("marginal-forex", token, "list_balances", {
          types: "ALL",
        });
        const balances = (balData.balances as RawBalance[]) || [];
        const chosen = pickBalance(balances, env);
        balanceId = chosen?.balance_id || chosen?.id;
        if (balanceId) {
          iqBalanceIdCache.set(key, {
            balanceId,
            expiresAt: Date.now() + 15 * 60 * 1000,
          });
        }
      }
    }
    if (!balanceId) return [];

    const gateways: IqOptionGatewayKey[] = [
      "marginal-forex",
      "marginal-crypto",
      "marginal-cfd",
    ];

    const all: IqOptionClosedTrade[] = [];
    const results = await Promise.all(
      gateways.map(async (gw) => {
        try {
          const data = await callIqOptionMcpTool(gw, token, "get_trade_history", {
            balance_id: balanceId,
          });
          const rows =
            (data.history as Record<string, unknown>[]) ||
            (data.positions as Record<string, unknown>[]) ||
            (data.trades as Record<string, unknown>[]) ||
            [];
          return rows.map((r): IqOptionClosedTrade => {
            const side = parseIqSide(r);
            const sym = normalizeIqSymbol(r, gw);
            const rawCount = Number(r.count ?? r.amount ?? r.invest ?? r.volume ?? 0);
            const qty =
              gw === "marginal-forex" && rawCount >= 100
                ? Number((rawCount / 100000).toFixed(4))
                : rawCount;
            const openedAt = parseIqTimestamp(r.open_time ?? r.created_at);
            const closedAt = parseIqTimestamp(r.close_time ?? r.closed_at ?? r.open_time);
            return {
              id: String(r.position_id ?? r.id ?? `${gw}-${sym}-${closedAt}`),
              gateway: gw,
              symbol: sym,
              side,
              qty,
              entryPrice: roundIqPrice(Number(r.open_price ?? r.open_quote ?? 0), sym, gw),
              exitPrice: roundIqPrice(Number(r.close_price ?? r.close_quote ?? 0), sym, gw),
              realizedPnl: Number(Number(r.pnl_net ?? r.pnl ?? r.close_profit ?? 0).toFixed(2)),
              openedAt,
              closedAt,
            };
          });
        } catch {
          return [];
        }
      })
    );

    for (const list of results) all.push(...list);
    const sorted = all.sort(
      (a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime()
    );
    if (sorted.length > 0 || !cached) {
      iqClosedCache.set(key, { data: sorted, expiresAt: Date.now() + 8000 });
      return sorted;
    }
    return cached.data;
  })().finally(() => {
    iqClosedInFlight.delete(key);
  });

  iqClosedInFlight.set(key, run);
  return run;
}

export async function closeIqOptionPosition(
  token: string,
  positionId: string | number,
  gateway: IqOptionGatewayKey = "marginal-forex"
): Promise<{ ok: boolean; data?: Record<string, unknown>; error?: string }> {
  try {
    const data = await callIqOptionMcpTool(gateway, token, "close_position", {
      position_id: Number(positionId),
    });
    return { ok: true, data };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Failed to close IQ Option position",
    };
  }
}

export async function updateIqOptionStopLoss(
  token: string,
  positionId: string | number,
  level: number,
  gateway: IqOptionGatewayKey = "marginal-forex"
) {
  return callIqOptionMcpTool(gateway, token, "change_position_stop_loss", {
    position_id: Number(positionId),
    level,
  });
}

export async function updateIqOptionTakeProfit(
  token: string,
  positionId: string | number,
  level: number,
  gateway: IqOptionGatewayKey = "marginal-forex"
) {
  return callIqOptionMcpTool(gateway, token, "change_position_take_profit", {
    position_id: Number(positionId),
    level,
  });
}

const IQ_FX_CURRENCIES = new Set(["EUR", "USD", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD"]);

const IQ_CFD_ALIASES: Record<string, string[]> = {
  XAUUSD: ["GOLD", "XAUUSD", "XAU/USD"],
  XAGUSD: ["SILVER", "XAGUSD", "XAG/USD"],
  NAS100: ["US100", "NASDAQ", "USTECH", "NAS100", "NDX"],
  US30: ["US30", "DOW", "WALLSTREET", "DJI"],
  SPX500: ["US500", "SP500", "SPX500", "S&P"],
  USOIL: ["CRUDEOIL", "WTI", "USOIL", "OIL"],
};

const IQ_CRYPTO_ALIASES: Record<string, string[]> = {
  BTC: ["BITCOIN", "BTC"],
  ETH: ["ETHEREUM", "ETH"],
  SOL: ["SOLANA", "SOL"],
  XRP: ["RIPPLE", "XRP"],
  BNB: ["BINANCE", "BNB"],
  ADA: ["CARDANO", "ADA"],
  DOGE: ["DOGECOIN", "DOGE"],
  LTC: ["LITECOIN", "LTC"],
  AVAX: ["AVALANCHE", "AVAX"],
  LINK: ["CHAINLINK", "LINK"],
  DOT: ["POLKADOT", "DOT"],
  ATOM: ["COSMOS", "ATOM"],
  UNI: ["UNISWAP", "UNI"],
  NEAR: ["NEAR", "NEARPROTOCOL"],
};

export function resolveIqOptionGateway(
  symbol: string
): "marginal-forex" | "marginal-crypto" | "marginal-cfd" {
  const clean = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.endsWith("USDT") || clean.endsWith("BTC") || IQ_CRYPTO_ALIASES[clean]) {
    return "marginal-crypto";
  }
  if (clean.length === 6 && IQ_FX_CURRENCIES.has(clean.slice(0, 3)) && IQ_FX_CURRENCIES.has(clean.slice(3, 6))) {
    return "marginal-forex";
  }
  return "marginal-cfd";
}

function matchIqOptionAsset(
  assets: Record<string, unknown>[],
  symbol: string,
  gateway: "marginal-forex" | "marginal-crypto" | "marginal-cfd"
): Record<string, unknown> | undefined {
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const openAssets = assets.filter((a) => a.is_open !== false);
  const pool = openAssets.length > 0 ? openAssets : assets;

  if (gateway === "marginal-forex") {
    return pool.find((a) => {
      const name = String(a.ticker || a.name || a.symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const pair = `${String(a.base_currency || "").toUpperCase()}${String(a.quote_currency || "").toUpperCase()}`;
      return name === cleanSym || pair === cleanSym || name.replace(/OTC$/, "") === cleanSym;
    });
  }

  if (gateway === "marginal-crypto") {
    const base = cleanSym.replace(/^1000/, "").replace(/USDT$/, "").replace(/USD$/, "");
    const aliases = IQ_CRYPTO_ALIASES[base] || [base];
    return pool.find((a) => {
      const baseCur = String(a.base_currency || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      const name = String(a.name || a.ticker || a.symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (baseCur === base) return true;
      return aliases.some((al) => name === al || name.startsWith(al));
    });
  }

  // marginal-cfd (Metals, Indices, Commodities, Equities)
  const cfdAliases = IQ_CFD_ALIASES[cleanSym] || [cleanSym];
  return pool.find((a) => {
    const name = String(a.name || a.ticker || a.symbol || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const baseCur = String(a.base_currency || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return cfdAliases.some((al) => name === al || name.includes(al) || baseCur === al);
  });
}

function resolveAllowedLeverage(
  instRes: Record<string, unknown>,
  matchedAsset: Record<string, unknown>,
  accountEquityUsd: number,
  requestedLeverage: number
): number {
  const profiles = (instRes.leverage_profiles as Array<{
    min_leverage?: number;
    tiers?: Array<{ min_equity_usd?: number; max_equity_usd?: number; max_leverage?: number }>;
  }>) || [];

  let minLev = 1;
  let maxLev = 30;

  if (profiles.length > 0) {
    const p = profiles[0];
    minLev = Math.max(1, Number(p.min_leverage || 1));
    const tiers = p.tiers || [];
    const tier =
      tiers.find((t) => {
        const lo = Number(t.min_equity_usd ?? 0);
        const hi = t.max_equity_usd != null ? Number(t.max_equity_usd) : Number.POSITIVE_INFINITY;
        return accountEquityUsd >= lo && accountEquityUsd <= hi;
      }) || tiers[tiers.length - 1];
    if (tier && Number(tier.max_leverage) > 0) {
      maxLev = Number(tier.max_leverage);
    }
  } else if (matchedAsset.max_leverages && typeof matchedAsset.max_leverages === "object") {
    const vals = Object.values(matchedAsset.max_leverages as Record<string, unknown>)
      .map(Number)
      .filter((n) => Number.isFinite(n) && n > 0);
    if (vals.length) maxLev = Math.min(...vals);
  }

  return Math.max(minLev, Math.min(maxLev, Math.round(requestedLeverage)));
}

const iqAssetsCache = new Map<string, { assets: Record<string, unknown>[]; expiresAt: number }>();
const iqInstrumentCache = new Map<string, { res: Record<string, unknown>; expiresAt: number }>();

function countDecimals(step: number): number {
  const s = step.toString();
  if (s.includes("e-")) return Number(s.split("e-")[1]) || 0;
  const idx = s.indexOf(".");
  return idx >= 0 ? s.length - idx - 1 : 0;
}

/**
 * Places a live Forex, Crypto, or CFD market order on IQ Option using exact broker
 * instrument specs (`list_assets` -> `get_instruments` -> `place_market_order`).
 */
export async function openIqOptionOrder(params: {
  token: string;
  env: "DEMO" | "LIVE";
  gateway?: "marginal-forex" | "marginal-cfd" | "marginal-crypto";
  balanceId: number;
  accountEquityUsd?: number;
  symbol: string;
  side: "BUY" | "SELL";
  riskUsd: number;
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  brokerTpOverride?: number;
  pipValuePerLotUsd?: number;
  requestedLeverage?: number;
}): Promise<{
  ok: boolean;
  orderId?: string;
  lots?: number;
  leverage?: number;
  gateway?: string;
  instrumentId?: string;
  brokerTakeProfit?: number;
  error?: string;
}> {
  const {
    token,
    balanceId,
    accountEquityUsd = 10000,
    symbol,
    side,
    riskUsd,
    entryPrice,
    slPrice,
    tpPrice,
    brokerTpOverride,
    pipValuePerLotUsd = 10,
    requestedLeverage = 50,
  } = params;
  const gateway = params.gateway || resolveIqOptionGateway(symbol);

  try {
    const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const assetsCacheKey = `${gateway}:${token.trim().slice(0, 8)}`;
    const cachedAssets = iqAssetsCache.get(assetsCacheKey);
    let assets: Record<string, unknown>[];
    if (cachedAssets && cachedAssets.expiresAt > Date.now()) {
      assets = cachedAssets.assets;
    } else {
      const assetsRes = await callIqOptionMcpTool(gateway, token, "list_assets", {
        only_enabled: true,
      });
      assets = (assetsRes.assets as Record<string, unknown>[]) || [];
      if (assets.length > 0) {
        iqAssetsCache.set(assetsCacheKey, { assets, expiresAt: Date.now() + 10 * 60 * 1000 });
      }
    }
    const matchedAsset = matchIqOptionAsset(assets, symbol, gateway);

    const assetId = Number(matchedAsset?.asset_id || matchedAsset?.active_id || matchedAsset?.id || 0);
    if (!assetId || !matchedAsset) {
      return { ok: false, error: `${symbol} is not currently open or available on IQ Option.` };
    }
    if (matchedAsset.is_open === false) {
      return { ok: false, error: `${symbol} market is currently closed on IQ Option.` };
    }

    const instCacheKey = `${gateway}:${assetId}`;
    const cachedInst = iqInstrumentCache.get(instCacheKey);
    let instRes: Record<string, unknown>;
    if (cachedInst && cachedInst.expiresAt > Date.now()) {
      instRes = cachedInst.res;
    } else {
      instRes = await callIqOptionMcpTool(gateway, token, "get_instruments", {
        asset_id: assetId,
      });
      iqInstrumentCache.set(instCacheKey, { res: instRes, expiresAt: Date.now() + 10 * 60 * 1000 });
    }
    const instruments = (instRes.instruments as Record<string, unknown>[]) || [];
    const inst = instruments[0];
    const instrumentId = String(inst?.instrument_id || inst?.id || "");
    if (!instrumentId) {
      return { ok: false, error: `No tradable instrument returned for ${symbol}.` };
    }

    const minQty = Math.max(0.0001, Number(inst?.min_quantity ?? matchedAsset.min_quantity ?? 0.001));
    const qtyStep = Math.max(0.0001, Number(inst?.quantity_step ?? matchedAsset.quantity_step ?? minQty));
    const maxQty = Number(inst?.max_quantity ?? Math.max(minQty * 1000, 100000));
    const lotSize = Number(inst?.lot_size ?? (gateway === "marginal-forex" ? 100000 : 1));
    const leverage = resolveAllowedLeverage(instRes, matchedAsset, accountEquityUsd, requestedLeverage);

    const decimals = resolveIqPriceDecimals(
      symbol,
      entryPrice,
      gateway,
      inst?.price_precision ?? matchedAsset.price_precision
    );
    const stopLevels = (inst?.stop_levels as { stop_loss?: number; take_profit?: number } | undefined) || {};
    const rawBrokerMinSl = Number(stopLevels.stop_loss || 0);

    // Block wide broker spreads / forced stop-distance CFDs (e.g. illiquid altcoin spreads > 0.45%)
    if (gateway !== "marginal-forex" && entryPrice > 0 && rawBrokerMinSl > entryPrice * 0.0045) {
      return {
        ok: false,
        error: `Rejected: ${symbol} broker spread/stop-level (${((rawBrokerMinSl / entryPrice) * 100).toFixed(2)}%) exceeds 0.45% cap on IQ Option`,
      };
    }

    const minSlGap =
      gateway === "marginal-forex"
        ? Math.max(rawBrokerMinSl * 1.5, entryPrice * 0.0008)
        : Math.max(rawBrokerMinSl * 1.5, entryPrice * 0.003);
    const minTpGap =
      gateway === "marginal-forex"
        ? Math.max(Number(stopLevels.take_profit || 0) * 1.5, entryPrice * 0.0012)
        : Math.max(Number(stopLevels.take_profit || 0) * 1.5, entryPrice * 0.0045);

    const adjSl =
      side === "BUY"
        ? Math.min(slPrice, entryPrice - minSlGap)
        : Math.max(slPrice, entryPrice + minSlGap);
    const adjTp =
      side === "BUY"
        ? Math.max(tpPrice, entryPrice + minTpGap)
        : Math.min(tpPrice, entryPrice - minTpGap);

    const slRounded = Number(adjSl.toFixed(decimals));
    const tpRounded = Number(adjTp.toFixed(decimals));

    // Ironclad Pre-Order R:R & Stop-Inflation Sanity Gate BEFORE computing lot size
    const dirValid =
      side === "BUY"
        ? slRounded < entryPrice && tpRounded > entryPrice
        : slRounded > entryPrice && tpRounded < entryPrice;
    const roundedSlDist = Math.abs(entryPrice - slRounded);
    const roundedTpDist = Math.abs(tpRounded - entryPrice);
    const rawModelSlDist = Math.abs(entryPrice - slPrice);
    if (!dirValid || roundedSlDist <= 0 || roundedTpDist / roundedSlDist < 1.5) {
      return {
        ok: false,
        error: `Rejected order: invalid or inverted SL/TP R:R after broker tick rounding (entry=${entryPrice}, SL=${slRounded}, TP=${tpRounded})`,
      };
    }
    if (rawModelSlDist > 0 && roundedSlDist > rawModelSlDist * 1.6) {
      return {
        ok: false,
        error: `Rejected order: IQ Option minimum SL (${roundedSlDist.toPrecision(4)}) exceeds 1.6x model stop (${rawModelSlDist.toPrecision(4)})`,
      };
    }

    // Apply optional exchange-native capture TP AFTER pure 1.5R model sanity validation passes
    let finalBrokerTp = tpRounded;
    if (brokerTpOverride && Number.isFinite(brokerTpOverride)) {
      const overrideValidDir =
        side === "BUY" ? brokerTpOverride > entryPrice : brokerTpOverride < entryPrice;
      if (overrideValidDir) {
        const clampedOverride =
          side === "BUY"
            ? Math.min(tpRounded, Math.max(brokerTpOverride, entryPrice + minTpGap))
            : Math.max(tpRounded, Math.min(brokerTpOverride, entryPrice - minTpGap));
        const roundedOverride = Number(clampedOverride.toFixed(decimals));
        if (side === "BUY" ? roundedOverride > entryPrice : roundedOverride < entryPrice) {
          finalBrokerTp = roundedOverride;
        }
      }
    }

    // Compute lot size using actual widened & rounded SL distance so dollar risk NEVER inflates 2x-3x
    let rawLots = minQty;
    if (gateway === "marginal-forex") {
      const pipSize = cleanSym.includes("JPY") ? 0.01 : 0.0001;
      const slPips = Math.max(5, roundedSlDist / pipSize);
      rawLots = riskUsd / Math.max(0.5, slPips * pipValuePerLotUsd);
    } else {
      const riskPerLotUsd = Math.max(0.0001, roundedSlDist * lotSize);
      rawLots = riskUsd / riskPerLotUsd;
    }

    // Cap notional margin usage to safe fraction of equity (<= 25% free margin per order)
    const unitNotional = Math.max(0.0001, entryPrice * lotSize);
    const maxMarginLots = (accountEquityUsd * 0.25 * leverage) / unitNotional;
    const targetLots = Math.min(maxQty, Math.max(minQty, Math.min(rawLots, maxMarginLots)));
    const minSteps = Math.ceil((minQty - 1e-12) / qtyStep);
    const maxSteps = Math.max(minSteps, Math.floor((maxQty + 1e-12) / qtyStep));
    const rawSteps = Math.floor((targetLots + 1e-12) / qtyStep);
    const finalSteps = Math.min(maxSteps, Math.max(minSteps, rawSteps));
    const stepDecimals = Math.min(6, countDecimals(qtyStep));
    const lots = Number((finalSteps * qtyStep).toFixed(stepDecimals));

    const orderRes = await callIqOptionMcpTool(
      gateway,
      token,
      "place_market_order",
      {
        side: side === "BUY" ? "buy" : "sell",
        balance_id: balanceId,
        instrument_id: instrumentId,
        asset_id: assetId,
        lots,
        leverage,
        stop_loss: slRounded,
        take_profit: finalBrokerTp,
      },
      false
    );

    const orderId = String(
      orderRes.position_id || orderRes.order_id || orderRes.id || `iq-${Date.now()}`
    );
    return { ok: true, orderId, lots, leverage, gateway, instrumentId, brokerTakeProfit: finalBrokerTp };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "IQ Option order placement failed",
    };
  }
}
