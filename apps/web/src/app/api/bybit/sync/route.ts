import { NextResponse } from "next/server";
import { syncBybitAccount } from "@/lib/bybit";
import { syncIqOptionAccount } from "@/lib/iqoption";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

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
      positions: [],
      message: resolved.error || "Activate a broker account under Brokers.",
    });
  }

  // Active broker is IQ Option (Official MCP Cloud) -> Bybit stays silent
  if (resolved.brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
    try {
      const iqSnap = await syncIqOptionAccount(
        resolved.iqOptionToken,
        resolved.iqOptionEnv || "DEMO"
      );
      return NextResponse.json({
        ...iqSnap,
        connected: true,
        brokerType: "IQ_OPTION",
        accountLabel: resolved.accountLabel || "IQ Option (MCP)",
        permissions: resolved.permissions,
        maxLotCap: resolved.maxLotCap,
        maxRiskUsdCap: resolved.maxRiskUsdCap,
      });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          connected: true,
          brokerType: "IQ_OPTION",
          accountLabel: resolved.accountLabel,
          error: err instanceof Error ? err.message : "IQ Option MCP sync error",
        },
        { status: 500 }
      );
    }
  }

  // User has another non-Bybit broker active (e.g. Paper/MT5/Binance) -> Bybit is silent!
  if (!resolved.creds) {
    return NextResponse.json({
      ok: true,
      connected: true,
      brokerType: resolved.brokerType,
      accountLabel: resolved.accountLabel || "Active Broker",
      permissions: resolved.permissions,
      maxLotCap: resolved.maxLotCap,
      maxRiskUsdCap: resolved.maxRiskUsdCap,
      totalEquity: 0,
      walletBalance: 0,
      availableBalance: 0,
      usdtBalance: 0,
      unrealisedPnl: 0,
      positions: [],
      message: resolved.error,
    });
  }

  try {
    const snapshot = await syncBybitAccount(resolved.creds);
    return NextResponse.json({
      ...snapshot,
      connected: true,
      brokerType: resolved.brokerType || "BYBIT",
      accountLabel: resolved.accountLabel,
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
