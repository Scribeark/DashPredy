import { NextRequest, NextResponse } from "next/server";
import { fetchBrokerCandles, RequestedFeedSource } from "@/lib/marketFeeds";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

const VALID_SOURCES: RequestedFeedSource[] = [
  "auto",
  "bybit",
  "binance",
  "okx",
  "kraken",
  "deriv",
  "yahoo",
];

export async function GET(req: NextRequest) {
  const symbol = (req.nextUrl.searchParams.get("symbol") || "BTCUSDT").toUpperCase();
  const tf = req.nextUrl.searchParams.get("tf") || req.nextUrl.searchParams.get("interval") || "15";
  const limit = Math.min(500, Math.max(10, Number(req.nextUrl.searchParams.get("limit") || 300)));
  const rawSource = (req.nextUrl.searchParams.get("source") || "auto").toLowerCase() as RequestedFeedSource;
  const source: RequestedFeedSource = VALID_SOURCES.includes(rawSource) ? rawSource : "auto";

  try {
    const result = await fetchBrokerCandles(symbol, tf, limit, source);
    return NextResponse.json(
      {
        ok: true,
        symbol,
        source: result.source,
        feedId: result.feedId,
        bars: result.bars,
      },
      {
        headers: {
          "Cache-Control": "public, s-maxage=2, stale-while-revalidate=6",
        },
      }
    );
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Candle fetch failed" },
      { status: 500 }
    );
  }
}
