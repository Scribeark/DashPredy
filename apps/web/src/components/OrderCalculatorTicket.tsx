"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, Lock, Unlock } from "lucide-react";
import { toast } from "sonner";
import { MARKETS } from "@/lib/markets";

export type SizingMode = "risk_pct" | "risk_usd" | "fixed_lot";

export interface OrderCalculatorDefaults {
  symbol?: string;
  side?: "BUY" | "SELL";
  orderType?: "Market" | "Limit";
  sizingMode?: SizingMode;
  riskPct?: number;
  riskUsd?: number;
  fixedLot?: number;
  lockSize?: boolean;
  leverage?: number;
  rr?: number;
  initialEntry?: number;
  initialSl?: number;
  initialTp?: number;
}

interface Props {
  equity: number;
  livePrice: number;
  connected: boolean;
  canTrade: boolean;
  defaults?: OrderCalculatorDefaults;
  onSelectSymbol?: (symbol: string) => void;
  onExecuted?: () => void;
  compact?: boolean;
}

export default function OrderCalculatorTicket({
  equity,
  livePrice,
  connected,
  canTrade,
  defaults,
  onSelectSymbol,
  onExecuted,
  compact = false,
}: Props) {
  const [symbol, setSymbol] = useState(defaults?.symbol || "BTCUSDT");
  const [side, setSide] = useState<"BUY" | "SELL">(defaults?.side || "BUY");
  const [orderType, setOrderType] = useState<"Market" | "Limit">(
    defaults?.orderType || "Market"
  );
  const [sizingMode, setSizingMode] = useState<SizingMode>(
    defaults?.sizingMode || "risk_pct"
  );
  const [lockSize, setLockSize] = useState(Boolean(defaults?.lockSize));
  const [leverage, setLeverage] = useState(defaults?.leverage || 10);

  const [entryStr, setEntryStr] = useState(
    defaults?.initialEntry ? String(defaults.initialEntry) : ""
  );
  const [slStr, setSlStr] = useState(
    defaults?.initialSl ? String(defaults.initialSl) : ""
  );
  const [tpStr, setTpStr] = useState(
    defaults?.initialTp ? String(defaults.initialTp) : ""
  );
  const [riskPctStr, setRiskPctStr] = useState(String(defaults?.riskPct ?? 0.5));
  const [riskUsdStr, setRiskUsdStr] = useState(String(defaults?.riskUsd ?? 250));
  const [qtyStr, setQtyStr] = useState(String(defaults?.fixedLot ?? 0.01));
  const [submitting, setSubmitting] = useState(false);

  const mkt = MARKETS.find((m) => m.symbol === symbol) || MARKETS[0];
  const dec = mkt.decimals;
  const effectiveEquity = equity > 0 ? equity : 50000;

  // Keep Market entry tracking livePrice unless Limit or overridden
  const entryPrice =
    orderType === "Limit" && Number(entryStr) > 0
      ? Number(entryStr)
      : livePrice > 0
      ? livePrice
      : Number(entryStr) || 0;

  // Initialize default SL & TP when entryPrice first arrives or symbol/side flips
  useEffect(() => {
    if (defaults?.initialSl && defaults?.initialTp) return;
    if (entryPrice <= 0) return;
    const dist = entryPrice * 0.008;
    const nextSl = side === "BUY" ? entryPrice - dist : entryPrice + dist;
    const nextTp =
      side === "BUY"
        ? entryPrice + dist * (defaults?.rr || 2.5)
        : entryPrice - dist * (defaults?.rr || 2.5);
    setSlStr(nextSl.toFixed(dec));
    setTpStr(nextTp.toFixed(dec));
    if (orderType === "Limit" && !entryStr) {
      setEntryStr(entryPrice.toFixed(dec));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, side, entryPrice > 0]);

  const slPrice = Number(slStr) || 0;
  const tpPrice = Number(tpStr) || 0;
  const stopDist = Math.abs(entryPrice - slPrice);
  const tpDist = Math.abs(tpPrice - entryPrice);

  // Bidirectional calculation
  let solvedQty = Number(qtyStr) || 0;
  let solvedRiskUsd = Number(riskUsdStr) || 0;
  let solvedRiskPct = Number(riskPctStr) || 0;

  if (stopDist > 0 && entryPrice > 0) {
    if (lockSize || sizingMode === "fixed_lot") {
      solvedQty = Math.max(0, Number(qtyStr) || 0);
      solvedRiskUsd = solvedQty * stopDist;
      solvedRiskPct = (solvedRiskUsd / effectiveEquity) * 100;
    } else if (sizingMode === "risk_usd") {
      solvedRiskUsd = Math.max(0, Number(riskUsdStr) || 0);
      solvedRiskPct = (solvedRiskUsd / effectiveEquity) * 100;
      solvedQty = solvedRiskUsd / stopDist;
    } else {
      solvedRiskPct = Math.max(0, Number(riskPctStr) || 0);
      solvedRiskUsd = effectiveEquity * (solvedRiskPct / 100);
      solvedQty = solvedRiskUsd / stopDist;
    }
  }

  const expectedProfitUsd = solvedQty * tpDist;
  const rrRatio = stopDist > 0 ? tpDist / stopDist : 0;
  const notionalUsd = solvedQty * entryPrice;
  const requiredMargin = leverage > 0 ? notionalUsd / leverage : notionalUsd;

  // Estimated liquidation price warning (isolated approx)
  const estLiqPrice =
    entryPrice > 0 && leverage > 1
      ? side === "BUY"
        ? entryPrice * (1 - 0.92 / leverage)
        : entryPrice * (1 + 0.92 / leverage)
      : 0;
  const liqTrap =
    estLiqPrice > 0 &&
    slPrice > 0 &&
    ((side === "BUY" && slPrice <= estLiqPrice) ||
      (side === "SELL" && slPrice >= estLiqPrice));

  const applyStopPct = (pct: number) => {
    if (entryPrice <= 0) return;
    const d = entryPrice * (pct / 100);
    const nextSl = side === "BUY" ? entryPrice - d : entryPrice + d;
    setSlStr(nextSl.toFixed(dec));
  };

  const applyTargetR = (r: number) => {
    if (entryPrice <= 0 || stopDist <= 0) return;
    const nextTp = side === "BUY" ? entryPrice + stopDist * r : entryPrice - stopDist * r;
    setTpStr(nextTp.toFixed(dec));
  };

  const submitOrder = async () => {
    if (!canTrade) {
      toast.error("Your account is in Viewer mode.");
      return;
    }
    if (!connected) {
      toast.error("Connect your broker API key under Brokers first.");
      return;
    }
    if (liqTrap) {
      toast.error("Reduce leverage or tighten Stop Loss — liquidation sits inside your SL.");
      return;
    }
    setSubmitting(true);
    try {
      const payload: Record<string, unknown> = {
        symbol,
        side,
        orderType,
        leverage,
        entryPrice: orderType === "Limit" ? Number(entryStr) : undefined,
        stopLoss: Number(slStr),
        takeProfit: Number(tpStr),
      };
      if (lockSize || sizingMode === "fixed_lot") {
        payload.qty = Number(solvedQty.toFixed(4));
      } else if (sizingMode === "risk_usd") {
        payload.riskUsd = Number(solvedRiskUsd.toFixed(2));
      } else {
        payload.riskPct = Number(solvedRiskPct.toFixed(3));
      }

      const res = await fetch("/api/bybit/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Order rejected");
        return;
      }
      toast.success(
        `${data.orderType} ${data.side} ${data.qty} ${data.symbol} submitted · SL ${data.stopLoss} · TP ${data.takeProfit}`
      );
      onExecuted?.();
    } catch {
      toast.error("Network error placing order");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Symbol + Market/Limit */}
      {!compact && (
        <div className="grid grid-cols-2 gap-2">
          <select
            value={symbol}
            onChange={(e) => {
              setSymbol(e.target.value);
              onSelectSymbol?.(e.target.value);
            }}
            className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono font-semibold"
          >
            <option value="BTCUSDT">BTCUSDT</option>
            <option value="ETHUSDT">ETHUSDT</option>
            <option value="SOLUSDT">SOLUSDT</option>
            <option value="BNBUSDT">BNBUSDT</option>
            <option value="XRPUSDT">XRPUSDT</option>
            <option value="XAUTUSDT">XAUTUSDT</option>
          </select>

          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)]">
            {(["Market", "Limit"] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => {
                  setOrderType(t);
                  if (t === "Limit" && entryPrice > 0) setEntryStr(entryPrice.toFixed(dec));
                }}
                className={`rounded-lg text-xs font-semibold cursor-pointer py-1 ${
                  orderType === t ? "bg-blue-600 text-white" : "text-[var(--text-muted)]"
                }`}
              >
                {t}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Long / Short */}
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          onClick={() => setSide("BUY")}
          className={`h-9 rounded-xl text-xs font-bold cursor-pointer transition ${
            side === "BUY"
              ? "bg-emerald-600 text-white shadow-sm"
              : "bg-[var(--input-bg)] border border-[var(--border)] text-[var(--text-muted)]"
          }`}
        >
          Long / Buy
        </button>
        <button
          type="button"
          onClick={() => setSide("SELL")}
          className={`h-9 rounded-xl text-xs font-bold cursor-pointer transition ${
            side === "SELL"
              ? "bg-rose-600 text-white shadow-sm"
              : "bg-[var(--input-bg)] border border-[var(--border)] text-[var(--text-muted)]"
          }`}
        >
          Short / Sell
        </button>
      </div>

      {/* Sizing Mode + Lock Size */}
      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <div className="inline-flex rounded-lg bg-[var(--input-bg)] border border-[var(--border)] p-0.5 text-[11px]">
            {[
              { id: "risk_pct", label: "Risk %" },
              { id: "risk_usd", label: "Risk $" },
              { id: "fixed_lot", label: "Lot / Qty" },
            ].map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => {
                  setSizingMode(m.id as SizingMode);
                  if (m.id === "fixed_lot") {
                    setQtyStr(solvedQty > 0 ? solvedQty.toFixed(4) : "0.01");
                  }
                }}
                className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer ${
                  sizingMode === m.id ? "bg-blue-600 text-white" : "text-[var(--text-muted)]"
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              if (!lockSize && solvedQty > 0) setQtyStr(solvedQty.toFixed(4));
              setLockSize((v) => !v);
            }}
            className={`inline-flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-lg border cursor-pointer ${
              lockSize
                ? "bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300"
                : "border-[var(--border)] text-[var(--text-muted)]"
            }`}
            title="Lock quantity so editing SL recalculates Risk $ instead of resizing lots"
          >
            {lockSize ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
            {lockSize ? "Size Locked" : "Auto-Size"}
          </button>
        </div>

        {/* Editable Risk %, Risk $, Quantity, Leverage */}
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
              {sizingMode === "risk_pct" && !lockSize
                ? "Risk %"
                : sizingMode === "risk_usd" && !lockSize
                ? "Risk ($)"
                : "Risk Est."}
            </label>
            {sizingMode === "risk_pct" && !lockSize ? (
              <input
                type="number"
                step="0.1"
                min="0.05"
                max="5"
                value={riskPctStr}
                onChange={(e) => setRiskPctStr(e.target.value)}
                className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 text-xs font-mono tabular-nums"
              />
            ) : sizingMode === "risk_usd" && !lockSize ? (
              <input
                type="number"
                step="10"
                min="1"
                value={riskUsdStr}
                onChange={(e) => setRiskUsdStr(e.target.value)}
                className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 text-xs font-mono tabular-nums"
              />
            ) : (
              <div className="h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 flex items-center text-xs font-mono tabular-nums text-[var(--text-muted)]">
                ${solvedRiskUsd.toFixed(0)} ({solvedRiskPct.toFixed(2)}%)
              </div>
            )}
          </div>

          <div>
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
              Qty / Lots
            </label>
            <input
              type="number"
              step="0.001"
              min="0.0001"
              value={
                lockSize || sizingMode === "fixed_lot"
                  ? qtyStr
                  : solvedQty > 0
                  ? Number(solvedQty.toFixed(4))
                  : ""
              }
              onChange={(e) => {
                setSizingMode("fixed_lot");
                setQtyStr(e.target.value);
              }}
              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 text-xs font-mono tabular-nums"
            />
          </div>

          <div>
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
              Leverage
            </label>
            <select
              value={leverage}
              onChange={(e) => setLeverage(Number(e.target.value))}
              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono"
            >
              {[1, 2, 3, 5, 10, 15, 20, 25, 50].map((lv) => (
                <option key={lv} value={lv}>
                  {lv}x
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Editable Entry, Stop Loss, Take Profit */}
      <div className="space-y-2.5">
        {orderType === "Limit" && (
          <div>
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
              Limit Entry Price
            </label>
            <input
              type="number"
              step="any"
              value={entryStr}
              onChange={(e) => setEntryStr(e.target.value)}
              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono tabular-nums"
            />
          </div>
        )}

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)]">
              Stop Loss Price
            </label>
            <div className="flex gap-1">
              {[0.5, 0.8, 1.2].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyStopPct(p)}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] hover:text-blue-600 cursor-pointer"
                >
                  -{p}%
                </button>
              ))}
            </div>
          </div>
          <input
            type="number"
            step="any"
            value={slStr}
            onChange={(e) => setSlStr(e.target.value)}
            className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono tabular-nums text-rose-600 dark:text-rose-400 font-semibold"
          />
        </div>

        <div>
          <div className="flex items-center justify-between mb-1">
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)]">
              Take Profit Price
            </label>
            <div className="flex gap-1">
              {[1.5, 2.0, 2.5, 3.0].map((r) => (
                <button
                  key={r}
                  type="button"
                  onClick={() => applyTargetR(r)}
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] hover:text-blue-600 cursor-pointer"
                >
                  {r}R
                </button>
              ))}
            </div>
          </div>
          <input
            type="number"
            step="any"
            value={tpStr}
            onChange={(e) => setTpStr(e.target.value)}
            className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold"
          />
        </div>
      </div>

      {/* Live Risk / Reward / Margin Readout */}
      <div className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3 text-[11px] font-mono tabular-nums space-y-1">
        <div className="flex justify-between">
          <span className="font-sans text-[var(--text-muted)]">Risk / Target</span>
          <span>
            <strong className="text-rose-600 dark:text-rose-400">
              -${solvedRiskUsd.toFixed(2)}
            </strong>{" "}
            /{" "}
            <strong className="text-emerald-600 dark:text-emerald-400">
              +${expectedProfitUsd.toFixed(2)}
            </strong>{" "}
            ({rrRatio.toFixed(2)}R)
          </span>
        </div>
        <div className="flex justify-between">
          <span className="font-sans text-[var(--text-muted)]">Margin / Notional</span>
          <span>
            ${requiredMargin.toFixed(2)} / ${notionalUsd.toFixed(0)}
          </span>
        </div>
        {estLiqPrice > 0 && (
          <div className="flex justify-between">
            <span className="font-sans text-[var(--text-muted)]">Est. Liquidation</span>
            <span className={liqTrap ? "text-rose-600 font-bold" : ""}>
              {estLiqPrice.toFixed(dec)}
            </span>
          </div>
        )}
      </div>

      {liqTrap && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-2.5 text-[11px] text-rose-600 dark:text-rose-400 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>Liquidation price sits inside your Stop Loss. Lower leverage or tighten SL.</span>
        </div>
      )}

      <button
        type="button"
        disabled={submitting || !connected || !canTrade || liqTrap}
        onClick={submitOrder}
        className={`w-full h-10 rounded-xl font-bold text-xs uppercase tracking-wide transition cursor-pointer disabled:opacity-45 ${
          side === "BUY"
            ? "bg-emerald-600 hover:bg-emerald-500 text-white"
            : "bg-rose-600 hover:bg-rose-500 text-white"
        }`}
      >
        {submitting
          ? "Submitting..."
          : !connected
          ? "Connect Broker to Trade"
          : `${orderType} ${side} ${solvedQty > 0 ? solvedQty.toFixed(3) : ""} ${symbol}`}
      </button>
    </div>
  );
}
