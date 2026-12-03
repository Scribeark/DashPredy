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

export async function callIqOptionMcpTool(
  gateway: IqOptionGatewayKey,
  token: string,
  toolName: string,
  args: Record<string, unknown> = {}
): Promise<Record<string, unknown>> {
  const url = IQ_OPTION_MCP_ENDPOINTS[gateway];
  const baseHeaders: Record<string, string> = {
    Authorization: `Bearer ${token.trim()}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };

  // 1. Initialize MCP session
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

  // 2. Send initialized notification (best-effort)
  await fetch(url, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    cache: "no-store",
  }).catch(() => {});

  // 3. Invoke requested MCP tool
  const callRes = await fetch(url, {
    method: "POST",
    headers: sessionHeaders,
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: toolName, arguments: args },
    }),
    cache: "no-store",
  });

  const txt = await callRes.text();
  const parsed = parseRpcPayload(txt);
  const result = parsed.result as McpCallResult | undefined;
  if (parsed.error) {
    const errObj = parsed.error as { message?: string };
    throw new Error(errObj.message || `IQ Option MCP error on ${toolName}`);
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

  // Compute today's UTC realized P&L on IQ Option for accurate per-broker daily drawdown
  let dailyRealizedPnl = 0;
  try {
    const now = new Date();
    const startOfUtcDayMs = Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth(),
      now.getUTCDate()
    );
    const closedTrades = await fetchIqOptionClosedHistory(token, env);
    for (const c of closedTrades) {
      const closedTs = new Date(c.closedAt || c.openedAt).getTime();
      if (Number.isFinite(closedTs) && closedTs >= startOfUtcDayMs) {
        dailyRealizedPnl += Number(c.realizedPnl || 0);
      }
    }
  } catch {
    dailyRealizedPnl = 0;
  }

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
    dailyRealizedPnl: Number(dailyRealizedPnl.toFixed(2)),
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
