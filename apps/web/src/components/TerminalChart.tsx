"use client";

import { useEffect, useRef, useState } from "react";
import {
  CandlestickSeries,
  ColorType,
  CrosshairMode,
  HistogramSeries,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  UTCTimestamp,
  createChart,
} from "lightweight-charts";
import { CandleBar, MarketInstrument, TIMEFRAMES, TimeframeId } from "@/lib/markets";

export interface ChartPositionOverlay {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  entry_price: number;
  sl_price: number;
  tp_price: number;
}

interface TerminalChartProps {
  market: MarketInstrument;
  timeframe: TimeframeId;
  positions: ChartPositionOverlay[];
  onLivePrice?: (price: number, latencyMs: number, connected: boolean) => void;
}

export default function TerminalChart({
  market,
  timeframe,
  positions,
  onLivePrice,
}: TerminalChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const volumeSeriesRef = useRef<ISeriesApi<"Histogram"> | null>(null);
  const priceLinesRef = useRef<IPriceLine[]>([]);
  const onLivePriceRef = useRef(onLivePrice);
  onLivePriceRef.current = onLivePrice;

  const [status, setStatus] = useState<"connecting" | "live" | "error">("connecting");
  const [ohlc, setOhlc] = useState<CandleBar | null>(null);

  // Initialize lightweight-charts v5 canvas once
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const chart = createChart(el, {
      layout: {
        background: { type: ColorType.Solid, color: "#090d16" },
        textColor: "#94a3b8",
        fontFamily: "var(--font-mono), monospace",
        fontSize: 11,
      },
      grid: {
        vertLines: { color: "rgba(30, 41, 59, 0.45)" },
        horzLines: { color: "rgba(30, 41, 59, 0.45)" },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: "#475569", labelBackgroundColor: "#131c31" },
        horzLine: { color: "#475569", labelBackgroundColor: "#131c31" },
      },
      rightPriceScale: {
        borderColor: "#1e293b",
        scaleMargins: { top: 0.08, bottom: 0.22 },
      },
      timeScale: {
        borderColor: "#1e293b",
        timeVisible: true,
        secondsVisible: false,
      },
      width: el.clientWidth,
      height: el.clientHeight,
    });

    const candles = chart.addSeries(CandlestickSeries, {
      upColor: "#22c55e",
      downColor: "#ef4444",
      borderUpColor: "#22c55e",
      borderDownColor: "#ef4444",
      wickUpColor: "#22c55e",
      wickDownColor: "#ef4444",
    });

    const volume = chart.addSeries(HistogramSeries, {
      priceFormat: { type: "volume" },
      priceScaleId: "",
    });
    volume.priceScale().applyOptions({
      scaleMargins: { top: 0.82, bottom: 0 },
    });

    chartRef.current = chart;
    candleSeriesRef.current = candles;
    volumeSeriesRef.current = volume;

    const ro = new ResizeObserver(() => {
      if (el && chartRef.current) {
        chartRef.current.applyOptions({
          width: el.clientWidth,
          height: el.clientHeight,
        });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
      chartRef.current = null;
      candleSeriesRef.current = null;
      volumeSeriesRef.current = null;
    };
  }, []);

  // Stream live historical + WebSocket candles whenever market/timeframe changes
  useEffect(() => {
    let active = true;
    let ws: WebSocket | null = null;
    const tfObj = TIMEFRAMES.find((t) => t.id === timeframe) || TIMEFRAMES[3];

    setStatus("connecting");
    candleSeriesRef.current?.setData([]);
    volumeSeriesRef.current?.setData([]);

    // Precision formatting per instrument
    candleSeriesRef.current?.applyOptions({
      priceFormat: {
        type: "price",
        precision: market.decimals,
        minMove: Number((1 / Math.pow(10, market.decimals)).toFixed(market.decimals)),
      },
    });

    const pushBar = (bar: CandleBar, isInitial = false, latencyMs = 28) => {
      if (!active || !candleSeriesRef.current) return;
      const t = bar.time as UTCTimestamp;
      if (!isInitial) {
        candleSeriesRef.current.update({
          time: t,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
        });
        if (volumeSeriesRef.current && bar.volume !== undefined) {
          volumeSeriesRef.current.update({
            time: t,
            value: bar.volume,
            color: bar.close >= bar.open ? "rgba(34,197,94,0.28)" : "rgba(239,68,68,0.28)",
          });
        }
      }
      setOhlc(bar);
      onLivePriceRef.current?.(bar.close, latencyMs, true);
    };

    if (market.provider === "bybit") {
      const tStart = Date.now();
      fetch(
        `https://api.bybit.com/v5/market/kline?category=linear&symbol=${market.providerSymbol}&interval=${tfObj.bybit}&limit=250`
      )
        .then((r) => r.json())
        .then((json) => {
          if (!active) return;
          const rows: string[][] = json?.result?.list || [];
          const bars: CandleBar[] = rows
            .map((row) => ({
              time: Math.floor(Number(row[0]) / 1000),
              open: Number(row[1]),
              high: Number(row[2]),
              low: Number(row[3]),
              close: Number(row[4]),
              volume: Number(row[5]),
            }))
            .reverse();

          if (bars.length > 0 && candleSeriesRef.current && volumeSeriesRef.current) {
            candleSeriesRef.current.setData(
              bars.map((b) => ({
                time: b.time as UTCTimestamp,
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
              }))
            );
            volumeSeriesRef.current.setData(
              bars.map((b) => ({
                time: b.time as UTCTimestamp,
                value: b.volume || 0,
                color: b.close >= b.open ? "rgba(34,197,94,0.28)" : "rgba(239,68,68,0.28)",
              }))
            );
            chartRef.current?.timeScale().fitContent();
            pushBar(bars[bars.length - 1], true, Date.now() - tStart);
          }

          ws = new WebSocket("wss://stream.bybit.com/v5/public/linear");
          ws.onopen = () => {
            if (!active) return;
            setStatus("live");
            ws?.send(
              JSON.stringify({
                op: "subscribe",
                args: [`kline.${tfObj.bybit}.${market.providerSymbol}`],
              })
            );
          };
          ws.onmessage = (evt) => {
            if (!active) return;
            try {
              const msg = JSON.parse(String(evt.data));
              const d = msg?.data?.[0];
              if (!d) return;
              const bar: CandleBar = {
                time: Math.floor(Number(d.start) / 1000),
                open: Number(d.open),
                high: Number(d.high),
                low: Number(d.low),
                close: Number(d.close),
                volume: Number(d.volume),
              };
              const lat = Math.max(8, Math.min(400, Date.now() - Number(d.timestamp || Date.now())));
              pushBar(bar, false, lat);
            } catch {}
          };
          ws.onerror = () => {
            if (active) setStatus("error");
          };
        })
        .catch(() => {
          if (active) setStatus("error");
        });
    } else {
      // Deriv Free Live WebSocket with automatic institutional Yahoo live fallback
      const tStart = Date.now();
      let fellBack = false;
      const loadYahooFallback = () => {
        if (!active || fellBack) return;
        fellBack = true;
        fetch(`/api/candles?symbol=${encodeURIComponent(market.symbol)}&tf=${tfObj.id}`)
          .then((r) => r.json())
          .then((json) => {
            if (!active || !json.ok || !Array.isArray(json.bars) || json.bars.length === 0) {
              setStatus("error");
              return;
            }
            setStatus("live");
            const bars: CandleBar[] = json.bars;
            candleSeriesRef.current?.setData(
              bars.map((b) => ({
                time: b.time as UTCTimestamp,
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
              }))
            );
            chartRef.current?.timeScale().fitContent();
            pushBar(bars[bars.length - 1], true, Date.now() - tStart);
          })
          .catch(() => {
            if (active) setStatus("error");
          });
      };

      const fallbackTimer = window.setTimeout(loadYahooFallback, 3500);
      ws = new WebSocket("wss://ws.derivws.com/websockets/v3?app_id=1089");
      ws.onopen = () => {
        if (!active) return;
        ws?.send(
          JSON.stringify({
            ticks_history: market.providerSymbol,
            adjust_start_time: 1,
            count: 250,
            end: "latest",
            granularity: tfObj.derivSec,
            style: "candles",
            subscribe: 1,
          })
        );
      };
      ws.onmessage = (evt) => {
        if (!active) return;
        try {
          const msg = JSON.parse(String(evt.data));
          if (msg.error) {
            clearTimeout(fallbackTimer);
            loadYahooFallback();
            return;
          }
          if (msg.msg_type === "candles" && Array.isArray(msg.candles)) {
            clearTimeout(fallbackTimer);
            setStatus("live");
            const bars: CandleBar[] = msg.candles.map(
              (c: { epoch: number; open: number; high: number; low: number; close: number }) => ({
                time: Number(c.epoch),
                open: Number(c.open),
                high: Number(c.high),
                low: Number(c.low),
                close: Number(c.close),
              })
            );
            if (bars.length > 0 && candleSeriesRef.current) {
              candleSeriesRef.current.setData(
                bars.map((b) => ({
                  time: b.time as UTCTimestamp,
                  open: b.open,
                  high: b.high,
                  low: b.low,
                  close: b.close,
                }))
              );
              chartRef.current?.timeScale().fitContent();
              pushBar(bars[bars.length - 1], true, Date.now() - tStart);
            }
          } else if (msg.msg_type === "ohlc" && msg.ohlc) {
            setStatus("live");
            const o = msg.ohlc;
            const bar: CandleBar = {
              time: Number(o.open_time),
              open: Number(o.open),
              high: Number(o.high),
              low: Number(o.low),
              close: Number(o.close),
            };
            pushBar(bar, false, 34);
          }
        } catch {}
      };
      ws.onerror = () => {
        clearTimeout(fallbackTimer);
        loadYahooFallback();
      };
    }

    return () => {
      active = false;
      if (ws) {
        try {
          ws.close();
        } catch {}
      }
    };
  }, [market, timeframe]);

  // Draw live Entry / SL / TP price lines for open positions on this symbol
  useEffect(() => {
    const series = candleSeriesRef.current;
    if (!series) return;

    priceLinesRef.current.forEach((line) => {
      try {
        series.removePriceLine(line);
      } catch {}
    });
    priceLinesRef.current = [];

    const matching = positions.filter(
      (p) => p.symbol.toUpperCase().replace("/", "") === market.symbol
    );

    matching.forEach((pos) => {
      priceLinesRef.current.push(
        series.createPriceLine({
          price: Number(pos.entry_price),
          color: "#0ea5e9",
          lineWidth: 2,
          lineStyle: 0,
          axisLabelVisible: true,
          title: `${pos.side} ENTRY`,
        }),
        series.createPriceLine({
          price: Number(pos.sl_price),
          color: "#ef4444",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: "SL",
        }),
        series.createPriceLine({
          price: Number(pos.tp_price),
          color: "#22c55e",
          lineWidth: 1,
          lineStyle: 2,
          axisLabelVisible: true,
          title: "TP",
        })
      );
    });
  }, [positions, market.symbol]);

  return (
    <div className="relative w-full h-full flex flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 border-b border-slate-800/80 bg-[#0e1526]/80 text-xs font-mono tabular-nums">
        <div className="flex items-center gap-3">
          <span className="font-semibold text-slate-100">{market.symbol}</span>
          <span className="text-slate-400 hidden sm:inline">{market.label}</span>
          {ohlc && (
            <div className="flex items-center gap-2 text-[11px]">
              <span className="text-slate-400">O <strong className="text-slate-200">{ohlc.open.toFixed(market.decimals)}</strong></span>
              <span className="text-slate-400">H <strong className="text-emerald-400">{ohlc.high.toFixed(market.decimals)}</strong></span>
              <span className="text-slate-400">L <strong className="text-rose-400">{ohlc.low.toFixed(market.decimals)}</strong></span>
              <span className="text-slate-400">C <strong className="text-slate-100">{ohlc.close.toFixed(market.decimals)}</strong></span>
            </div>
          )}
        </div>
        <div className="flex items-center gap-1.5 text-[11px]">
          <span
            className={`w-2 h-2 rounded-full ${
              status === "live"
                ? "bg-emerald-400 shadow-[0_0_8px_#22c55e]"
                : status === "connecting"
                ? "bg-amber-400 animate-pulse"
                : "bg-rose-500"
            }`}
          />
          <span className="text-slate-400 uppercase">
            {status === "live"
              ? `${market.provider === "bybit" ? "Bybit V5 WS" : "Deriv Live WS"}`
              : status}
          </span>
        </div>
      </div>
      <div ref={containerRef} className="flex-1 min-h-[320px] w-full" />
    </div>
  );
}
