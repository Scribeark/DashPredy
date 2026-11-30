"use client";

import { useEffect, useRef } from "react";
import {
  AreaSeries,
  ColorType,
  UTCTimestamp,
  createChart,
} from "lightweight-charts";

interface EquityChartProps {
  equityCurve: { time: number; value: number }[];
  drawdownCurve: { time: number; value: number }[];
  initialBalance: number;
}

export default function EquityChart({
  equityCurve,
  drawdownCurve,
  initialBalance,
}: EquityChartProps) {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || equityCurve.length < 2) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: "#090d16" },
        textColor: "#94a3b8",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "rgba(30,41,59,0.4)" },
        horzLines: { color: "rgba(30,41,59,0.4)" },
      },
      rightPriceScale: { borderColor: "#1e293b" },
      timeScale: { borderColor: "#1e293b", timeVisible: true },
      width: el.clientWidth,
      height: 290,
    });

    const lastEq = equityCurve[equityCurve.length - 1]?.value ?? initialBalance;
    const isProfit = lastEq >= initialBalance;

    const eqSeries = chart.addSeries(AreaSeries, {
      lineColor: isProfit ? "#22c55e" : "#ef4444",
      topColor: isProfit ? "rgba(34,197,94,0.28)" : "rgba(239,68,68,0.28)",
      bottomColor: "rgba(9,13,22,0.0)",
      lineWidth: 2,
    });

    const ddSeries = chart.addSeries(
      AreaSeries,
      {
        lineColor: "#ef4444",
        topColor: "rgba(239,68,68,0.02)",
        bottomColor: "rgba(239,68,68,0.28)",
        lineWidth: 1,
        priceFormat: { type: "custom", formatter: (v: number) => `${v.toFixed(1)}%` },
      },
      1
    );

    // Ensure strictly increasing timestamps for lightweight-charts
    const dedupe = (pts: { time: number; value: number }[]) => {
      const m = new Map<number, number>();
      pts.forEach((p) => m.set(p.time, p.value));
      return Array.from(m.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([time, value]) => ({ time: time as UTCTimestamp, value }));
    };

    eqSeries.setData(dedupe(equityCurve));
    ddSeries.setData(dedupe(drawdownCurve));
    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (el) chart.applyOptions({ width: el.clientWidth });
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [equityCurve, drawdownCurve, initialBalance]);

  return <div ref={ref} className="w-full h-[290px]" />;
}
