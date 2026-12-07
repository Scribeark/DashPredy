import { CandleBar, FeedProvider, getMarket, TIMEFRAMES } from "@/lib/markets";

export type RequestedFeedSource = "auto" | FeedProvider;

const YAHOO_INTERVAL: Record<string, { interval: string; range: string; resampleSec?: number }> = {
  "1": { interval: "1m", range: "2d" },
  "5": { interval: "5m", range: "5d" },
  "15": { interval: "15m", range: "8d" },
  "60": { interval: "60m", range: "14d" },
  "120": { interval: "60m", range: "30d", resampleSec: 7200 },
  "240": { interval: "60m", range: "45d", resampleSec: 14400 },
  D: { interval: "1d", range: "1y" },
  W: { interval: "1wk", range: "3y" },
};

const KRAKEN_FX_PAIR: Record<string, string> = {
  EURUSD: "EURUSD",
  GBPUSD: "GBPUSD",
  USDJPY: "USDJPY",
  AUDUSD: "AUDUSD",
  USDCAD: "USDCAD",
  USDCHF: "USDCHF",
  EURGBP: "EURGBP",
  EURJPY: "EURJPY",
  GBPJPY: "GBPJPY",
};

const candleCache = new Map<
  string,
  { data: { bars: CandleBar[]; source: string; feedId: FeedProvider }; expiresAt: number }
>();
const candleInFlight = new Map<
  string,
  Promise<{ bars: CandleBar[]; source: string; feedId: FeedProvider }>
>();

function getTfConfig(tf: string) {
  const raw = String(tf || "15").trim();
  const up = raw.toUpperCase();
  const clean =
    up === "1D" || up === "D" || up === "1440"
      ? "D"
      : up === "1W" || up === "W" || up === "10080"
      ? "W"
      : up === "2H" || up === "120"
      ? "120"
      : up === "4H" || up === "240"
      ? "240"
      : up === "1H" || up === "60"
      ? "60"
      : raw.replace(/m$/i, "");
  return TIMEFRAMES.find((t) => t.id === clean) || TIMEFRAMES[1]; // default 15m
}

function aggregateCandles(bars: CandleBar[], bucketSec: number): CandleBar[] {
  if (!bars.length || bucketSec <= 0) return bars;
  const map = new Map<number, CandleBar>();
  for (const b of bars) {
    const bucket = Math.floor(b.time / bucketSec) * bucketSec;
    const prev = map.get(bucket);
    if (!prev) {
      map.set(bucket, {
        time: bucket,
        open: b.open,
        high: b.high,
        low: b.low,
        close: b.close,
        volume: b.volume || 0,
      });
    } else {
      prev.high = Math.max(prev.high, b.high);
      prev.low = Math.min(prev.low, b.low);
      prev.close = b.close;
      prev.volume = (prev.volume || 0) + (b.volume || 0);
    }
  }
  return Array.from(map.values()).sort((a, b) => a.time - b.time);
}

async function fetchBybitKlines(symbol: string, tf: string, limit: number): Promise<CandleBar[]> {
  const cfg = getTfConfig(tf);
  const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${encodeURIComponent(
    symbol
  )}&interval=${cfg.bybit}&limit=${limit}`;
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(1800) });
  if (!res.ok) return [];
  const json = await res.json();
  const list: string[][] = json?.result?.list || [];
  return list
    .slice()
    .reverse()
    .map((r) => ({
      time: Math.floor(Number(r[0]) / 1000),
      open: Number(r[1]),
      high: Number(r[2]),
      low: Number(r[3]),
      close: Number(r[4]),
      volume: Number(r[5]),
    }))
    .filter((b) => Number.isFinite(b.close) && b.close > 0);
}

async function fetchBinanceKlines(symbol: string, tf: string, limit: number): Promise<CandleBar[]> {
  const cfg = getTfConfig(tf);
  const cleanSym = symbol.startsWith("1000") ? symbol : symbol;
  // Try Binance Futures first, fall back to Spot
  const endpoints = [
    `https://fapi.binance.com/fapi/v1/klines?symbol=${encodeURIComponent(cleanSym)}&interval=${cfg.binance}&limit=${limit}`,
    `https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol.replace(/^1000/, ""))}&interval=${cfg.binance}&limit=${limit}`,
  ];
  for (const url of endpoints) {
    try {
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(2000) });
      if (!res.ok) continue;
      const rows = await res.json();
      if (!Array.isArray(rows) || rows.length === 0) continue;
      return rows
        .map((r: (string | number)[]) => ({
          time: Math.floor(Number(r[0]) / 1000),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
        }))
        .filter((b: CandleBar) => Number.isFinite(b.close) && b.close > 0);
    } catch {}
  }
  return [];
}

async function fetchOkxKlines(symbol: string, tf: string, limit: number): Promise<CandleBar[]> {
  const cfg = getTfConfig(tf);
  const base = symbol.replace(/^1000/, "").replace(/USDT$/, "");
  const instIds = [`${base}-USDT-SWAP`, `${base}-USDT`];
  for (const instId of instIds) {
    try {
      const url = `https://www.okx.com/api/v5/market/candles?instId=${encodeURIComponent(
        instId
      )}&bar=${cfg.okx}&limit=${Math.min(300, limit)}`;
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(2000) });
      if (!res.ok) continue;
      const json = await res.json();
      const rows: string[][] = json?.data || [];
      if (!rows.length) continue;
      return rows
        .slice()
        .reverse()
        .map((r) => ({
          time: Math.floor(Number(r[0]) / 1000),
          open: Number(r[1]),
          high: Number(r[2]),
          low: Number(r[3]),
          close: Number(r[4]),
          volume: Number(r[5]),
        }))
        .filter((b) => Number.isFinite(b.close) && b.close > 0);
    } catch {}
  }
  return [];
}

async function fetchKrakenKlines(symbol: string, tf: string, limit: number): Promise<CandleBar[]> {
  const cfg = getTfConfig(tf);
  const cleanSym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  let pair = KRAKEN_FX_PAIR[cleanSym];
  if (!pair) {
    const base = cleanSym.replace(/^1000/, "").replace(/USDT$/, "");
    pair = base === "BTC" ? "XBTUSD" : `${base}USD`;
  }
  try {
    const url = `https://api.kraken.com/0/public/OHLC?pair=${encodeURIComponent(pair)}&interval=${cfg.kraken}`;
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(4500) });
    if (!res.ok) return [];
    const json = await res.json();
    const result = json?.result || {};
    const firstKey = Object.keys(result).find((k) => k !== "last");
    if (!firstKey || !Array.isArray(result[firstKey])) return [];
    return result[firstKey]
      .slice(-limit)
      .map((r: (string | number)[]) => ({
        time: Number(r[0]),
        open: Number(r[1]),
        high: Number(r[2]),
        low: Number(r[3]),
        close: Number(r[4]),
        volume: Number(r[6]),
      }))
      .filter((b: CandleBar) => Number.isFinite(b.close) && b.close > 0);
  } catch {
    return [];
  }
}

async function fetchYahooKlines(symbol: string, tf: string, limit: number): Promise<CandleBar[]> {
  const mkt = getMarket(symbol);
  const ticker = mkt.yahooSymbol || "GC=F";
  const cfg = YAHOO_INTERVAL[getTfConfig(tf).id] || YAHOO_INTERVAL["15"];
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?interval=${cfg.interval}&range=${cfg.range}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; DashPredy/4.0)" },
    cache: "no-store",
    signal: AbortSignal.timeout(2500),
  });
  if (!res.ok) return [];
  const json = await res.json();
  const r0 = json?.chart?.result?.[0];
  const ts: number[] = r0?.timestamp || [];
  const q = r0?.indicators?.quote?.[0] || {};
  const bars: CandleBar[] = [];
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
  const finalBars = cfg.resampleSec ? aggregateCandles(bars, cfg.resampleSec) : bars;
  return finalBars.slice(-limit);
}

/**
 * Fetches live OHLCV candles from the requested brokerage feed with automatic
 * resilient fallback across brokerages + in-flight deduplication and short hot caching.
 */
export async function fetchBrokerCandles(
  symbol: string,
  tf = "15",
  limit = 250,
  preferredSource: RequestedFeedSource = "auto"
): Promise<{ bars: CandleBar[]; source: string; feedId: FeedProvider }> {
  const mkt = getMarket(symbol);
  const cleanSym = mkt.symbol;
  const cfgId = getTfConfig(tf).id;
  const cacheKey = `${cleanSym}:${cfgId}:${limit}:${preferredSource}`;
  const now = Date.now();
  const cached = candleCache.get(cacheKey);
  if (cached && cached.expiresAt > now) {
    return cached.data;
  }
  const existing = candleInFlight.get(cacheKey);
  if (existing) return existing;

  const ttlMs = ["60", "120", "240", "D", "W"].includes(cfgId) ? 15_000 : 2_000;

  const work = (async (): Promise<{ bars: CandleBar[]; source: string; feedId: FeedProvider }> => {
    // Crypto instruments: route to the requested exchange feed first, then cascade
    if (mkt.assetClass === "CRYPTO" || cleanSym.endsWith("USDT")) {
      const order: FeedProvider[] =
        preferredSource === "binance"
          ? ["binance", "bybit", "okx"]
          : preferredSource === "okx"
          ? ["okx", "bybit", "binance"]
          : preferredSource === "kraken"
          ? ["kraken", "bybit", "binance"]
          : ["bybit", "binance", "okx"];

      for (const provider of order) {
        try {
          let bars: CandleBar[] = [];
          if (provider === "bybit") bars = await fetchBybitKlines(cleanSym, tf, limit);
          else if (provider === "binance") bars = await fetchBinanceKlines(cleanSym, tf, limit);
          else if (provider === "okx") bars = await fetchOkxKlines(cleanSym, tf, limit);
          else if (provider === "kraken") bars = await fetchKrakenKlines(cleanSym, tf, limit);

          if (bars.length >= 20) {
            const labels: Record<FeedProvider, string> = {
              bybit: "Bybit Feed",
              binance: "Binance Feed",
              okx: "OKX Feed",
              kraken: "Kraken Feed",
              deriv: "FX/CFD Feed",
              yahoo: "Market Feed",
            };
            const out = { bars, source: labels[provider], feedId: provider };
            candleCache.set(cacheKey, { data: out, expiresAt: Date.now() + ttlMs });
            return out;
          }
        } catch {}
      }
    }

    // Forex, Metals & Indices: Yahoo live institutional futures/FX feed, with fast Kraken FX fallback
    let bars: CandleBar[] = [];
    try {
      bars = await fetchYahooKlines(cleanSym, tf, limit);
    } catch {}

    if (bars.length < 20 && KRAKEN_FX_PAIR[cleanSym]) {
      const kBars = await fetchKrakenKlines(cleanSym, tf, limit);
      if (kBars.length >= 20) {
        const out = { bars: kBars, source: "Kraken FX Feed", feedId: "kraken" as FeedProvider };
        candleCache.set(cacheKey, { data: out, expiresAt: Date.now() + ttlMs });
        return out;
      }
    }

    const out = {
      bars,
      source: preferredSource === "deriv" ? "FX & Metals Feed" : "FX & CFD Feed",
      feedId: "yahoo" as FeedProvider,
    };
    if (bars.length >= 20) {
      candleCache.set(cacheKey, { data: out, expiresAt: Date.now() + ttlMs });
    }
    return out;
  })().finally(() => {
    candleInFlight.delete(cacheKey);
  });

  candleInFlight.set(cacheKey, work);
  return work;
}
