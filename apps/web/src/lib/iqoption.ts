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

// Stateful MCP session pool (10m TTL per token+gateway) to avoid 3x handshake overhead
const mcpSessionPool = new Map<string, { sid: string; expiresAt: number }>();

function sessionKey(gateway: IqOptionGatewayKey, token: string): string {
  const clean = token.trim();
  return `${gateway}:${clean.slice(0, 8)}:${clean.slice(-6)}`;
}

async function initMcpSession(
  gateway: IqOptionGatewayKey,
  token: string
): Promise<string | null> {
  const url = IQ_OPTION_MCP_ENDPOINTS[gateway];
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${token.trim()}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  const initRes = await fetch(url, {
    method: "POST",
    headers: baseHeaders,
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
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    cache: "no-store",
  }).catch(() => {});

  if (sid) {
    mcpSessionPool.set(sessionKey(gateway, token), {
      sid,
      expiresAt: Date.now() + 10 * 60 * 1000,
    });
  }
  return sid;
}

export async function callIqOptionMcpTool(
  gateway: IqOptionGatewayKey,
  token: string,
  toolName: string,
  args: Record<string, unknown> = {},
  allowRetry = true
): Promise<Record<string, unknown>> {
  const url = IQ_OPTION_MCP_ENDPOINTS[gateway];
  const key = sessionKey(gateway, token);
  const cached = mcpSessionPool.get(key);
  const sid =
    cached && cached.expiresAt > Date.now()
      ? cached.sid
      : await initMcpSession(gateway, token);

  const sessionHeaders: Record<string, string> = {
    Authorization: `Bearer ${token.trim()}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    ...(sid ? { "Mcp-Session-Id": sid } : {}),
  };

  const callRes = await fetch(url, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: Date.now() % 1000000,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
    cache: "no-store",
  });

  // If cached session expired, re-init once (only for non-mutating tools or before order placement)
  if (!callRes.ok && allowRetry && toolName !== "place_market_order") {
    mcpSessionPool.delete(key);
    return callIqOptionMcpTool(gateway, token, toolName, args, false);
  }

  const txt = await callRes.text();
  const parsed = parseRpcPayload(txt);
  const result = parsed.result as McpCallResult | undefined;
  if (parsed.error) {
    const errObj = parsed.error as { message?: string };
    if (allowRetry && toolName !== "place_market_order") {
      mcpSessionPool.delete(key);
      return callIqOptionMcpTool(gateway, token, toolName, args, false);
    }
    throw new Error(errObj.message || `IQ Option MCP error on ${toolName}`);
  }
  if (result?.isError) {
    const errData = extractResultData(result);
    throw new Error(
      String(errData.error || errData.message || errData.raw || `IQ Option tool ${toolName} failed`)
    );
  }
  return extractResultData(result);
}

export interface IqOptionPosition {
  id: string;
  gateway: IqOptionGatewayKey;
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  takeProfit: number;
  unrealisedPnl: number;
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

function normalizeIqPosition(
  raw: Record<string, unknown>,
  gateway: IqOptionGatewayKey
): IqOptionPosition {
  const dir = String(raw.direction || raw.side || "buy").toUpperCase();
  const side: "BUY" | "SELL" = dir.includes("SELL") || dir.includes("PUT") ? "SELL" : "BUY";
  const sym = String(
    raw.ticker || raw.asset_name || raw.symbol || raw.instrument_id || raw.active_id || "IQ_ASSET"
  ).toUpperCase();
  return {
    id: String(raw.position_id || raw.id || `${gateway}-${sym}`),
    gateway,
    symbol: sym,
    side,
    size: Number(raw.count || raw.amount || raw.qty || raw.volume || 0),
    entryPrice: Number(raw.open_quote || raw.open_price || raw.entry_price || 0),
    markPrice: Number(raw.current_quote || raw.current_price || raw.close_quote || raw.open_quote || 0),
    stopLoss: Number(raw.stop_loss_price || raw.stop_loss || 0),
    takeProfit: Number(raw.take_profit_price || raw.take_profit || 0),
    unrealisedPnl: Number(raw.pnl_net ?? raw.pnl ?? raw.unrealized_pnl ?? 0),
    leverage: `${Number(raw.leverage || 1)}x`,
    openedAt: raw.open_time
      ? new Date(Number(raw.open_time) > 1e12 ? Number(raw.open_time) : Number(raw.open_time) * 1000).toISOString()
      : undefined,
  };
}

export async function syncIqOptionAccount(token: string, env: "DEMO" | "LIVE" = "DEMO") {
  const t0 = Date.now();
  const balData = await callIqOptionMcpTool("marginal-forex", token, "list_balances", {
    types: "ALL",
  });
  const balances = (balData.balances as RawBalance[]) || [];
  const chosen = pickBalance(balances, env);
  const balanceId = chosen?.balance_id || chosen?.id;

  const positions: IqOptionPosition[] = [];
  if (balanceId) {
    const marginGateways: IqOptionGatewayKey[] = [
      "marginal-forex",
      "marginal-crypto",
      "marginal-cfd",
    ];
    const posResults = await Promise.all(
      marginGateways.map(async (gw) => {
        try {
          const data = await callIqOptionMcpTool(gw, token, "list_positions", {
            balance_id: balanceId,
          });
          const rows = (data.positions as Record<string, unknown>[]) || [];
          return rows.map((r) => normalizeIqPosition(r, gw));
        } catch {
          return [];
        }
      })
    );
    for (const list of posResults) positions.push(...list);
  }

  const equity = Number(chosen?.equity ?? chosen?.equity_usd ?? chosen?.amount ?? 0);
  const wallet = Number(chosen?.amount ?? equity);
  const freeMargin = Number(chosen?.free_margin ?? wallet);
  const unrealisedPnl =
    Number(chosen?.pnl_net ?? chosen?.pnl ?? 0) ||
    positions.reduce((acc, p) => acc + p.unrealisedPnl, 0);

  return {
    ok: true,
    balanceId,
    balanceType: chosen?.type || (env === "LIVE" ? "regular" : "training"),
    currency: chosen?.currency || "USD",
    totalEquity: equity,
    walletBalance: wallet,
    availableBalance: freeMargin,
    usdtBalance: equity,
    unrealisedPnl,
    dailyRealizedPnl: 0,
    positions,
    gatewaysConnected: Object.keys(IQ_OPTION_MCP_ENDPOINTS).length,
    latencyMs: Date.now() - t0,
  };
}

export async function fetchIqOptionClosedHistory(
  token: string,
  env: "DEMO" | "LIVE" = "DEMO"
): Promise<IqOptionClosedTrade[]> {
  const balData = await callIqOptionMcpTool("marginal-forex", token, "list_balances", {
    types: "ALL",
  });
  const balances = (balData.balances as RawBalance[]) || [];
  const chosen = pickBalance(balances, env);
  const balanceId = chosen?.balance_id || chosen?.id;
  if (!balanceId) return [];

  const gateways: IqOptionGatewayKey[] = [
    "marginal-forex",
    "marginal-crypto",
    "marginal-cfd",
    "binary-options",
    "digital-options",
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
          const dir = String(r.direction || r.side || "buy").toUpperCase();
          const side: "BUY" | "SELL" = dir.includes("SELL") || dir.includes("PUT") ? "SELL" : "BUY";
          const sym = String(
            r.ticker || r.asset_name || r.symbol || r.instrument_id || r.active_id || "IQ_ASSET"
          ).toUpperCase();
          const openTs = Number(r.open_time || r.created_at || Date.now());
          const closeTs = Number(r.close_time || r.closed_at || openTs);
          return {
            id: String(r.position_id || r.id || `${gw}-${sym}-${closeTs}`),
            gateway: gw,
            symbol: sym,
            side,
            qty: Number(r.count || r.amount || r.invest || r.volume || 0),
            entryPrice: Number(r.open_quote || r.open_price || 0),
            exitPrice: Number(r.close_quote || r.close_price || 0),
            realizedPnl: Number(r.pnl_net ?? r.pnl ?? r.close_profit ?? 0),
            openedAt: new Date(openTs > 1e12 ? openTs : openTs * 1000).toISOString(),
            closedAt: new Date(closeTs > 1e12 ? closeTs : closeTs * 1000).toISOString(),
          };
        });
      } catch {
        return [];
      }
    })
  );

  for (const list of results) all.push(...list);
  return all.sort((a, b) => new Date(b.closedAt).getTime() - new Date(a.closedAt).getTime());
}

export async function closeIqOptionPosition(
  token: string,
  positionId: string | number,
  gateway: IqOptionGatewayKey = "marginal-forex"
) {
  return callIqOptionMcpTool(gateway, token, "close_position", {
    position_id: Number(positionId),
  });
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

/**
 * Places a live Forex / CFD market order on IQ Option's official MCP server
 * (`marginal-forex` / `marginal-cfd` / `marginal-crypto`) using exact broker
 * instrument specs (`list_assets` -> `get_instruments` -> `place_market_order`).
 */
export async function openIqOptionOrder(params: {
  token: string;
  env: "DEMO" | "LIVE";
  gateway: "marginal-forex" | "marginal-cfd" | "marginal-crypto";
  balanceId: number;
  symbol: string;
  side: "BUY" | "SELL";
  riskUsd: number;
  entryPrice: number;
  slPrice: number;
  tpPrice: number;
  pipValuePerLotUsd?: number;
  requestedLeverage?: number;
}): Promise<{
  ok: boolean;
  orderId?: string;
  lots?: number;
  instrumentId?: string;
  error?: string;
}> {
  const {
    token,
    gateway,
    balanceId,
    symbol,
    side,
    riskUsd,
    entryPrice,
    slPrice,
    tpPrice,
    pipValuePerLotUsd = 10,
    requestedLeverage = 30,
  } = params;

  try {
    const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const assetsRes = await callIqOptionMcpTool(gateway, token, "list_assets", {
      only_enabled: true,
    });
    const assets = (assetsRes.assets as Record<string, unknown>[]) || [];
    const matchedAsset = assets.find((a) => {
      const name = String(a.ticker || a.name || a.symbol || "")
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "");
      return (
        name === cleanSym ||
        name === cleanSym.replace(/USDT$/, "USD") ||
        name.replace(/OTC$/, "") === cleanSym
      );
    });

    const assetId = Number(matchedAsset?.asset_id || matchedAsset?.active_id || matchedAsset?.id || 0);
    if (!assetId) {
      return { ok: false, error: `Asset ${symbol} is not currently enabled on IQ Option ${gateway}.` };
    }

    const instRes = await callIqOptionMcpTool(gateway, token, "get_instruments", {
      asset_id: assetId,
    });
    const instruments = (instRes.instruments as Record<string, unknown>[]) || [];
    const inst = instruments[0];
    const instrumentId = String(inst?.instrument_id || inst?.id || "");
    if (!instrumentId) {
      return { ok: false, error: `No tradable instrument_id returned for ${symbol}.` };
    }

    const minQty = Number(inst?.min_quantity || 0.01);
    const qtyStep = Number(inst?.quantity_step || 0.01);
    const maxQty = Number(inst?.max_quantity || 50);
    const maxLevList = (instRes.max_leverages as number[]) || [];
    const maxAllowedLev = maxLevList.length
      ? Math.max(1, Math.min(...maxLevList.map(Number).filter((x) => x > 0)))
      : 30;
    const leverage = Math.max(1, Math.min(requestedLeverage, maxAllowedLev));

    const pipSize = cleanSym.includes("JPY") ? 0.01 : 0.0001;
    const slPips = Math.max(5, Math.abs(entryPrice - slPrice) / pipSize);
    const rawLots = riskUsd / Math.max(1, slPips * pipValuePerLotUsd);
    const stepped = Math.floor(rawLots / qtyStep) * qtyStep;
    const lots = Number(Math.min(maxQty, Math.max(minQty, stepped)).toFixed(4));

    const decimals = cleanSym.includes("JPY") ? 3 : 5;
    const slRounded = Number(slPrice.toFixed(decimals));
    const tpRounded = Number(tpPrice.toFixed(decimals));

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
        take_profit: tpRounded,
      },
      false
    );

    const orderId = String(
      orderRes.position_id || orderRes.order_id || orderRes.id || `iq-${Date.now()}`
    );
    return { ok: true, orderId, lots, instrumentId };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "IQ Option order placement failed",
    };
  }
}
