import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

const YAHOO_MAP: Record<string, string> = {
  XAUUSD: "GC=F",
  EURUSD: "EURUSD=X",
  GBPUSD: "GBPUSD=X",
  NAS100: "NQ=F",
};

const INTERVAL_MAP: Record<string, { interval: string; range: string }> = {
  "1": { interval: "1m", range: "2d" },
  "5": { interval: "5m", range: "5d" },
  "15": { interval: "15m", range: "15d" },
  "60": { interval: "60m", range: "60d" },
  "240": { interval: "60m", range: "120d" },
};

export async function GET(req: NextRequest) {
  const symbol = (req.nextUrl.searchParams.get("symbol") || "XAUUSD").toUpperCase();
  const tf = req.nextUrl.searchParams.get("tf") || "15";
  const ticker = YAHOO_MAP[symbol] || "GC=F";
  const cfg = INTERVAL_MAP[tf] || INTERVAL_MAP["15"];

  try {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
      ticker
    )}?interval=${cfg.interval}&range=${cfg.range}`;
    const res = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (Macintosh; DashPredy/2.0)" },
      cache: "no-store",
    });
    const json = await res.json();
    const r0 = json?.chart?.result?.[0];
    const ts: number[] = r0?.timestamp || [];
    const q = r0?.indicators?.quote?.[0] || {};
    const bars = [];
    for (let i = 0; i < ts.length; i++) {
      const o = q.open?.[i];
      const h = q.high?.[i];
      const l = q.low?.[i];
      const c = q.close?.[i];
      if (o == null || h == null || l == null || c == null || c <= 0) continue;
      bars.push({
        time: ts[i],
        open: Number(o),
        high: Number(h),
        low: Number(l),
        close: Number(c),
        volume: Number(q.volume?.[i] || 0),
      });
    }
    return NextResponse.json({ ok: true, symbol, ticker, bars: bars.slice(-300) });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Candle fetch failed" },
      { status: 500 }
    );
  }
}
