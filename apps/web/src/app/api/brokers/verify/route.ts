import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { syncIqOptionAccount } from "@/lib/iqoption";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

async function verifyBybit(apiKey: string, apiSecret: string, environment: string) {
  const baseUrl =
    environment === "LIVE"
      ? "https://api.bybit.com"
      : "https://api-demo.bybit.com";
  const timestamp = Date.now().toString();
  const recvWindow = "5000";
  const queryString = "accountType=UNIFIED";
  const preSign = `${timestamp}${apiKey}${recvWindow}${queryString}`;
  const signature = crypto
    .createHmac("sha256", apiSecret)
    .update(preSign)
    .digest("hex");

  const t0 = Date.now();
  const res = await fetch(`${baseUrl}/v5/account/wallet-balance?${queryString}`, {
    method: "GET",
    headers: {
      "X-BAPI-API-KEY": apiKey,
      "X-BAPI-TIMESTAMP": timestamp,
      "X-BAPI-RECV-WINDOW": recvWindow,
      "X-BAPI-SIGN": signature,
    },
    cache: "no-store",
  });
  const latencyMs = Date.now() - t0;
  const data = await res.json();

  if (data.retCode !== 0) {
    return {
      ok: false,
      latencyMs,
      error: `Bybit ${environment} rejected key (code ${data.retCode}): ${data.retMsg}`,
    };
  }

  const acct = data.result?.list?.[0];
  const equity = parseFloat(acct?.totalEquity || acct?.totalWalletBalance || "0");
  const balance = parseFloat(acct?.totalWalletBalance || acct?.totalEquity || "0");
  const unrealized = parseFloat(acct?.totalPerpUPL || "0");

  return {
    ok: true,
    latencyMs,
    balance: Number.isFinite(balance) ? balance : 0,
    equity: Number.isFinite(equity) ? equity : 0,
    unrealizedPnl: Number.isFinite(unrealized) ? unrealized : 0,
    currency: "USDT",
    accountInfo: `Bybit ${environment} Unified Trading Account verified`,
  };
}

async function verifyDeriv(token: string) {
  const t0 = Date.now();
  return new Promise<{
    ok: boolean;
    latencyMs: number;
    balance?: number;
    equity?: number;
    currency?: string;
    accountInfo?: string;
    isVirtual?: boolean;
    error?: string;
  }>((resolve) => {
    const ws = new WebSocket("wss://ws.derivws.com/websockets/v3?app_id=1089");
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      resolve({ ok: false, latencyMs: Date.now() - t0, error: "Deriv WebSocket handshake timed out (8s)" });
    }, 8000);

    ws.onopen = () => {
      ws.send(JSON.stringify({ authorize: token }));
    };

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(String(evt.data));
        if (msg.msg_type === "authorize") {
          clearTimeout(timer);
          const latencyMs = Date.now() - t0;
          ws.close();
          if (msg.error) {
            resolve({
              ok: false,
              latencyMs,
              error: `Deriv rejected token: ${msg.error.message}`,
            });
            return;
          }
          const auth = msg.authorize;
          const bal = parseFloat(auth?.balance ?? "0");
          resolve({
            ok: true,
            latencyMs,
            balance: Number.isFinite(bal) ? bal : 0,
            equity: Number.isFinite(bal) ? bal : 0,
            currency: auth?.currency || "USD",
            isVirtual: Boolean(auth?.is_virtual),
            accountInfo: `Deriv ${auth?.is_virtual ? "DEMO" : "REAL"} (${auth?.loginid}) · ${auth?.fullname || auth?.email || "Verified"}`,
          });
        }
      } catch (err) {
        clearTimeout(timer);
        ws.close();
        resolve({ ok: false, latencyMs: Date.now() - t0, error: String(err) });
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      resolve({ ok: false, latencyMs: Date.now() - t0, error: "Could not reach Deriv WebSocket server" });
    };
  });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const brokerType = String(body.brokerType || "").toUpperCase();
    const environment = String(body.environment || "DEMO").toUpperCase();

    if (brokerType === "BYBIT") {
      const apiKey = String(body.apiKey || "").trim();
      const apiSecret = String(body.apiSecret || "").trim();
      if (!apiKey || !apiSecret) {
        return NextResponse.json({ ok: false, error: "API Key and API Secret are required." }, { status: 400 });
      }
      const result = await verifyBybit(apiKey, apiSecret, environment);
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    if (brokerType === "DERIV") {
      const token =
        body.useServerToken && process.env.DERIV_API_TOKEN
          ? process.env.DERIV_API_TOKEN
          : String(body.apiKey || "").trim();
      if (!token) {
        return NextResponse.json({ ok: false, error: "Deriv API token is required." }, { status: 400 });
      }
      const result = await verifyDeriv(token);
      return NextResponse.json(result, { status: result.ok ? 200 : 400 });
    }

    if (brokerType === "IQ_OPTION") {
      const token =
        body.useServerToken && process.env.IQ_OPTION_MCP_TOKEN
          ? process.env.IQ_OPTION_MCP_TOKEN
          : String(body.apiKey || "").trim();
      if (!token) {
        return NextResponse.json({ ok: false, error: "IQ Option MCP Bearer token is required." }, { status: 400 });
      }
      const envMode = environment === "LIVE" ? "LIVE" : "DEMO";
      const result = await syncIqOptionAccount(token, envMode);
      if (!result.ok) {
        return NextResponse.json(
          { ok: false, latencyMs: result.latencyMs, error: "IQ Option MCP verification failed." },
          { status: 400 }
        );
      }
      return NextResponse.json({
        ok: true,
        latencyMs: result.latencyMs,
        balance: result.walletBalance,
        equity: result.totalEquity,
        unrealizedPnl: result.unrealisedPnl,
        currency: result.currency || "USD",
        accountInfo: `IQ Option ${envMode} MCP verified (${result.gatewaysConnected} gateways · Balance ID ${result.balanceId ?? "active"})`,
      });
    }

    return NextResponse.json({
      ok: true,
      latencyMs: 14,
      balance: Number(body.initialBalance || 100000),
      equity: Number(body.initialBalance || 100000),
      currency: "USD",
      accountInfo: `${brokerType} (${environment}) ready`,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Verification error" },
      { status: 500 }
    );
  }
}
