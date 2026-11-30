import { NextResponse } from "next/server";
import { resolveBybitCreds, syncBybitAccount } from "@/lib/bybit";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET() {
  try {
    const creds = resolveBybitCreds({ environment: "DEMO" });
    const data = await syncBybitAccount(creds);
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Bybit sync failed" },
      { status: 500 }
    );
  }
}
