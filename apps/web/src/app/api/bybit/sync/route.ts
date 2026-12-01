import { NextResponse } from "next/server";
import { syncBybitAccount } from "@/lib/bybit";
import { resolveUserBybit } from "@/lib/userBroker";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET() {
  const resolved = await resolveUserBybit("read");

  if (!resolved.connected || !resolved.creds) {
    return NextResponse.json({
      ok: true,
      connected: false,
      accountLabel: "No Broker Connected",
      totalEquity: 0,
      walletBalance: 0,
      availableBalance: 0,
      usdtBalance: 0,
      unrealisedPnl: 0,
      positions: [],
      message: resolved.error || "Connect your broker API key under Brokers.",
    });
  }

  try {
    const snapshot = await syncBybitAccount(resolved.creds);
    return NextResponse.json({
      ...snapshot,
      connected: true,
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
        error: err instanceof Error ? err.message : "Bybit sync error",
      },
      { status: 500 }
    );
  }
}
