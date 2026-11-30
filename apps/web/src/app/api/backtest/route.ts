import { NextRequest, NextResponse } from "next/server";
import { CandleBar, getMarket } from "@/lib/markets";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

async function fetchBybitCandles(symbol: string, interval: string, limit: number): Promise<CandleBar[]> {
  const url = `https://api.bybit.com/v5/market/kline?category=linear&symbol=${symbol}&interval=${interval}&limit=${limit}`;
  const res = await fetch(url, { cache: "no-store" });
  const json = await res.json();
  const list: string[][] = json?.result?.list || [];
  return list
    .map((row) => ({
      time: Math.floor(Number(row[0]) / 1000),
      open: Number(row[1]),
      high: Number(row[2]),
      low: Number(row[3]),
      close: Number(row[4]),
      volume: Number(row[5]),
    }))
    .reverse();
}

async function fetchDerivCandles(symbol: string, granularity: number, count: number): Promise<CandleBar[]> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket("wss://ws.derivws.com/websockets/v3?app_id=1089");
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {}
      reject(new Error("Deriv historical candles timeout"));
    }, 9000);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          ticks_history: symbol,
          adjust_start_time: 1,
          count,
          end: "latest",
          granularity,
          style: "candles",
        })
      );
    };

    ws.onmessage = (evt) => {
      const msg = JSON.parse(String(evt.data));
      if (msg.msg_type === "candles") {
        clearTimeout(timer);
        ws.close();
        if (msg.error) {
          reject(new Error(msg.error.message));
          return;
        }
        const bars: CandleBar[] = (msg.candles || []).map(
          (c: { epoch: number; open: number; high: number; low: number; close: number }) => ({
            time: Number(c.epoch),
            open: Number(c.open),
            high: Number(c.high),
            low: Number(c.low),
            close: Number(c.close),
          })
        );
        resolve(bars);
      }
    };

    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("Deriv WebSocket connection error"));
    };
  });
}

const YAHOO_FX_MAP: Record<string, string> = {
  XAUUSD: "GC=F",
  EURUSD: "EURUSD=X",
  GBPUSD: "GBPUSD=X",
  NAS100: "NQ=F",
};

async function fetchYahooCandles(symbol: string, interval: string): Promise<CandleBar[]> {
  const ticker = YAHOO_FX_MAP[symbol] || "GC=F";
  const yInterval = interval === "15" ? "15m" : "60m";
  const yRange = interval === "15" ? "59d" : "365d";
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(
    ticker
  )}?interval=${yInterval}&range=${yRange}`;
  const res = await fetch(url, {
    headers: { "User-Agent": "Mozilla/5.0 (Macintosh; DashPredy/2.0)" },
    cache: "no-store",
  });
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
  return bars.slice(-1000);
}

async function fetchTradfiCandles(symbol: string, providerSymbol: string, timeframe: string): Promise<{ bars: CandleBar[]; source: string }> {
  try {
    const bars = await fetchDerivCandles(providerSymbol, Number(timeframe) * 60, 1000);
    if (bars.length >= 120) return { bars, source: "deriv" };
  } catch {
    // Fallback to Yahoo institutional futures/FX feed when Deriv WS is unavailable
  }
  const yBars = await fetchYahooCandles(symbol, timeframe);
  return { bars: yBars, source: "yahoo_live" };
}

function calcEMA(values: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const out = new Array<number>(values.length).fill(values[0] || 0);
  for (let i = 1; i < values.length; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function calcSMA(values: number[], period: number): number[] {
  const out = new Array<number>(values.length).fill(NaN);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

function calcATR(bars: CandleBar[], period: number): number[] {
  const trs = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const prev = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
  return calcSMA(trs, period);
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const mkt = getMarket(String(body.symbol || "BTCUSDT"));
    const strategy = String(body.strategy || "all");
    const aiMode = String(body.aiMode || "a_plus");
    const rrRatio = Math.min(5, Math.max(1.2, Number(body.rrRatio || 2.5)));
    const riskPct = Math.min(0.03, Math.max(0.002, Number(body.riskPct || 0.005)));
    const initialBalance = Number(body.initialBalance || 100000);
    const timeframe = String(body.timeframe || "60");

    let bars: CandleBar[] = [];
    let activeProvider: string = mkt.provider;
    if (mkt.provider === "bybit") {
      bars = await fetchBybitCandles(mkt.providerSymbol, timeframe, 1000);
    } else {
      const res = await fetchTradfiCandles(mkt.symbol, mkt.providerSymbol, timeframe);
      bars = res.bars;
      activeProvider = res.source;
    }

    if (bars.length < 120) {
      return NextResponse.json({ ok: false, error: "Insufficient live candle history returned." }, { status: 400 });
    }

    const closes = bars.map((b) => b.close);
    const ema20 = calcEMA(closes, 20);
    const sma50 = calcSMA(closes, 50);
    const atr14 = calcATR(bars, 14);
    const atr100 = calcATR(bars, 100);
    const costPct = mkt.assetClass === "CRYPTO" ? 0.0008 : 0.0002;
    const minSlPct = mkt.assetClass === "CRYPTO" ? 0.011 : 0.0012;

    let equity = initialBalance;
    let peak = initialBalance;
    let maxDd = 0;
    let rawSetups = 0;
    const rList: number[] = [];
    const equityCurve: { time: number; value: number }[] = [{ time: bars[100].time, value: equity }];
    const drawdownCurve: { time: number; value: number }[] = [{ time: bars[100].time, value: 0 }];
    const trades: {
      time: number;
      direction: string;
      strategy: string;
      entry: number;
      exit: number;
      outcome: string;
      netR: number;
      pnl: number;
    }[] = [];

    let busyUntil = 100;

    for (let i = 105; i < bars.length - 2; i++) {
      if (i < busyUntil) continue;
      const b = bars[i];
      const atr = atr14[i];
      const comp = atr / Math.max(atr100[i], 1e-9);
      if (!Number.isFinite(atr) || !Number.isFinite(comp) || !Number.isFinite(sma50[i])) continue;

      let priorHigh = -Infinity;
      let priorLow = Infinity;
      for (let k = i - 20; k < i; k++) {
        if (bars[k].high > priorHigh) priorHigh = bars[k].high;
        if (bars[k].low < priorLow) priorLow = bars[k].low;
      }

      let side = 0;
      let firedStrat = "";

      if ((strategy === "all" || strategy === "vol_squeeze_breakout") && comp < 0.85) {
        if (b.close > priorHigh && ema20[i] >= sma50[i]) {
          side = 1;
          firedStrat = "vol_squeeze_breakout";
        } else if (b.close < priorLow && ema20[i] <= sma50[i]) {
          side = -1;
          firedStrat = "vol_squeeze_breakout";
        }
      }

      if (side === 0 && (strategy === "all" || strategy === "trend_pullback")) {
        if (ema20[i] > sma50[i] && sma50[i] > sma50[i - 8] && b.low <= ema20[i] * 1.002 && b.close > ema20[i] && b.close > b.open) {
          side = 1;
          firedStrat = "trend_pullback";
        } else if (ema20[i] < sma50[i] && sma50[i] < sma50[i - 8] && b.high >= ema20[i] * 0.998 && b.close < ema20[i] && b.close < b.open) {
          side = -1;
          firedStrat = "trend_pullback";
        }
      }

      if (side === 0 && (strategy === "all" || strategy === "smc_sweep")) {
        if (b.low < priorLow && b.close > priorLow) {
          side = 1;
          firedStrat = "smc_sweep";
        } else if (b.high > priorHigh && b.close < priorHigh) {
          side = -1;
          firedStrat = "smc_sweep";
        }
      }

      if (side === 0) continue;
      rawSetups++;

      // Causal AI Regime & Cost-Ratio Filter
      const trendAligned = (side === 1 && ema20[i] > sma50[i]) || (side === -1 && ema20[i] < sma50[i]);
      const slDist = Math.max(1.35 * atr, b.close * minSlPct);
      const feeRatio = costPct / (slDist / b.close);
      const qualityScore =
        (trendAligned ? 0.45 : 0.15) +
        (comp < 0.85 ? 0.30 : comp < 1.15 ? 0.15 : 0.0) +
        (feeRatio < 0.08 ? 0.25 : 0.05);

      if (aiMode === "a_plus" && qualityScore < 0.72) continue;
      if (aiMode === "moderate" && qualityScore < 0.50) continue;

      const entry = b.close;
      let currentSl = entry - side * slDist;
      const tp = entry + side * slDist * rrRatio;
      let beArmed = false;
      let exitPx = bars[Math.min(i + 48, bars.length - 1)].close;
      let exitIdx = Math.min(i + 48, bars.length - 1);
      let outcome = "TIMEOUT";

      for (let j = i + 1; j <= exitIdx; j++) {
        const fb = bars[j];
        const hitSl = side === 1 ? fb.low <= currentSl : fb.high >= currentSl;
        const hitTp = side === 1 ? fb.high >= tp : fb.low <= tp;

        if (hitSl) {
          exitPx = currentSl;
          exitIdx = j;
          outcome = beArmed ? "BE" : "SL";
          break;
        }
        if (hitTp) {
          exitPx = tp;
          exitIdx = j;
          outcome = "TP";
          break;
        }
        const fav = side === 1 ? fb.high - entry : entry - fb.low;
        if (!beArmed && fav >= 1.5 * slDist) {
          beArmed = true;
          currentSl = entry * (1 + side * costPct);
        }
      }

      busyUntil = exitIdx + 1;
      const grossRet = (side * (exitPx - entry)) / entry;
      const netRet = grossRet - costPct;
      const netR = netRet / (slDist / entry);
      const pnl = equity * riskPct * netR;

      equity = Math.max(0, equity + pnl);
      peak = Math.max(peak, equity);
      const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
      maxDd = Math.max(maxDd, dd);

      rList.push(netR);
      equityCurve.push({ time: bars[exitIdx].time, value: Number(equity.toFixed(2)) });
      drawdownCurve.push({ time: bars[exitIdx].time, value: Number((-dd).toFixed(2)) });
      trades.push({
        time: b.time,
        direction: side === 1 ? "BUY" : "SELL",
        strategy: firedStrat,
        entry: Number(entry.toFixed(mkt.decimals)),
        exit: Number(exitPx.toFixed(mkt.decimals)),
        outcome,
        netR: Number(netR.toFixed(3)),
        pnl: Number(pnl.toFixed(2)),
      });
    }

    const wins = rList.filter((r) => r > 0);
    const losses = rList.filter((r) => r < 0);
    const lossSum = Math.abs(losses.reduce((a, b) => a + b, 0));
    const winSum = wins.reduce((a, b) => a + b, 0);
    const pf = lossSum > 0 ? winSum / lossSum : winSum > 0 ? 9.99 : 0;
    const totalR = rList.reduce((a, b) => a + b, 0);
    const retPct = ((equity - initialBalance) / initialBalance) * 100;

    const propStatus =
      maxDd >= 10
        ? "BREACHED (>10% Max DD)"
        : retPct >= 10
        ? "CHALLENGE PASSED (+10%)"
        : retPct >= 0
        ? "PROFITABLE & COMPLIANT"
        : "COMPLIANT (IN DRAWDOWN)";

    return NextResponse.json({
      ok: true,
      symbol: mkt.symbol,
      provider: activeProvider,
      barsAnalyzed: bars.length,
      rawSetups,
      tradesTaken: rList.length,
      winRatePct: rList.length ? Number(((wins.length / rList.length) * 100).toFixed(2)) : 0,
      avgR: rList.length ? Number((totalR / rList.length).toFixed(3)) : 0,
      totalR: Number(totalR.toFixed(2)),
      profitFactor: Number(pf.toFixed(2)),
      initialBalance,
      finalEquity: Number(equity.toFixed(2)),
      returnPct: Number(retPct.toFixed(2)),
      maxDdPct: Number(maxDd.toFixed(2)),
      propStatus,
      equityCurve,
      drawdownCurve,
      recentTrades: trades.slice(-30).reverse(),
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Backtest error" },
      { status: 500 }
    );
  }
}
