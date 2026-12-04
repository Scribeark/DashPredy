import { NextRequest, NextResponse } from "next/server";
import { getMacroNewsSummary } from "@/lib/macroNewsGuard";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

export async function GET(req: NextRequest) {
  try {
    const windowMins = Number(req.nextUrl.searchParams.get("windowMins") || 30);
    const summary = await getMacroNewsSummary(windowMins);
    return NextResponse.json(summary, {
      headers: {
        "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
      },
    });
  } catch (err) {
    return NextResponse.json(
      {
        status: "CLEAR",
        windowMins: 30,
        fetchedAt: new Date().toISOString(),
        sourceOk: false,
        activeEvents: [],
        upcomingEvents: [],
        error: err instanceof Error ? err.message : "Calendar unavailable",
      },
      { status: 200 }
    );
  }
}
