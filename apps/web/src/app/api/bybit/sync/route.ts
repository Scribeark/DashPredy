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
      return NextResponse.json(
        {
          ok: false,
          connected: true,
          brokerType: "IQ_OPTION",
          accountLabel: resolved.accountLabel,
          error: err instanceof Error ? err.message : "IQ Option sync error",
        },
        { status: 500 }
      );
    }
  }

  // User has another non-Bybit broker active (e.g. OKX/Binance/Paper/MT5) -> Bybit is silent!
  if (!resolved.creds) {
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
      usdtBalance: fallbackBal,
      unrealisedPnl: 0,
      dailyRealizedPnl: 0,
      positions: [],
      message: resolved.error,
    });
  }

  try {
    const snapshot = await syncBybitAccount(resolved.creds);
    return NextResponse.json({
      ...snapshot,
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
