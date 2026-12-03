import { NextRequest, NextResponse } from "next/server";
import { getMarket, STRATEGY_CATALOG } from "@/lib/markets";
import { fetchBrokerCandles, RequestedFeedSource } from "@/lib/marketFeeds";
import { evaluateStrategiesAtBar, precomputeIndicators } from "@/lib/strategyEngine";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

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
    const feedSource = (String(body.feedSource || "auto").toLowerCase() || "auto") as RequestedFeedSource;

    const { bars, source } = await fetchBrokerCandles(mkt.symbol, timeframe, 500, feedSource);

    if (bars.length < 40) {
      return NextResponse.json(
        { ok: false, error: "Insufficient live candle history returned for this symbol and timeframe." },
        { status: 400 }
      );
    }

    const ind = precomputeIndicators(bars);
    const allowedSet =
      strategy === "all"
        ? new Set(STRATEGY_CATALOG.map((s) => s.id))
        : new Set([strategy]);

    const costPct = mkt.assetClass === "CRYPTO" ? 0.0008 : 0.0002;
    const minSlPct = mkt.assetClass === "CRYPTO" ? 0.011 : 0.0012;

    let equity = initialBalance;
    let peak = initialBalance;
    let maxDd = 0;
    let rawSetups = 0;
    const rList: number[] = [];
    const startIdx = Math.min(80, Math.floor(bars.length * 0.25));
    const equityCurve: { time: number; value: number }[] = [{ time: bars[startIdx].time, value: equity }];
    const drawdownCurve: { time: number; value: number }[] = [{ time: bars[startIdx].time, value: 0 }];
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

    let busyUntil = startIdx;
    const threshold = aiMode === "a_plus" ? 76 : aiMode === "moderate" ? 68 : 55;

    for (let i = startIdx + 5; i < bars.length - 2; i++) {
      if (i < busyUntil) continue;
      const hits = evaluateStrategiesAtBar(bars, i, ind, mkt.decimals, allowedSet);
      if (!hits.length) continue;

      hits.sort((a, b) => b.score - a.score);
      const best = hits[0];
      rawSetups++;

      if (best.score < threshold) continue;

      const b = bars[i];
      const atr = Math.max(ind.atr14[i] || 0, b.close * 0.0015);
      const side = best.side === "BUY" ? 1 : -1;
      const slDist = Math.max(1.35 * atr, b.close * minSlPct);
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
        direction: best.side,
        strategy: best.name,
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
      provider: source,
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
