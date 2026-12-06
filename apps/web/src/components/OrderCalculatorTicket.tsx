"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { MARKETS } from "@/lib/markets";
import {
  PremiumSelect,
  SegmentedControl,
  TactileButton,
  TactileSwitch,
} from "@/components/ui/Controls";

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

const LEVERAGE_OPTIONS = [1, 2, 3, 5, 10, 15, 20, 25, 50].map((lv) => ({
  value: String(lv),
  label: `${lv}x`,
  badge: lv >= 20 ? "High" : lv <= 5 ? "Safe" : undefined,
  badgeTone: (lv >= 20 ? "amber" : "emerald") as "amber" | "emerald",
}));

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
  const lastPricedRef = useRef<{ sym: string; side: string; price: number }>({
    sym: "",
    side: "",
    price: 0,
  });

  // Sync with parent symbol & global defaults
  useEffect(() => {
    if (defaults?.symbol && defaults.symbol !== symbol) {
      setSymbol(defaults.symbol);
      setEntryStr("");
      setSlStr("");
      setTpStr("");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [defaults?.symbol]);

  useEffect(() => {
    if (defaults?.sizingMode) setSizingMode(defaults.sizingMode);
    if (defaults?.riskPct != null) setRiskPctStr(String(defaults.riskPct));
    if (defaults?.riskUsd != null) setRiskUsdStr(String(defaults.riskUsd));
    if (defaults?.leverage != null) setLeverage(defaults.leverage);
  }, [defaults?.sizingMode, defaults?.riskPct, defaults?.riskUsd, defaults?.leverage]);

  const symbolOptions = useMemo(
    () =>
      MARKETS.map((m) => ({
        value: m.symbol,
        label: m.symbol,
        subtitle: m.label,
        group: m.group,
        badge: m.assetClass === "CRYPTO" ? "PERP" : "FX/CFD",
        badgeTone: (m.assetClass === "CRYPTO" ? "blue" : "amber") as "blue" | "amber",
      })),
    []
  );

  const mkt = MARKETS.find((m) => m.symbol === symbol) || MARKETS[0];
  const dec = mkt.decimals;
  const effectiveEquity = equity > 0 ? equity : 50000;

  const entryPrice =
    orderType === "Limit" && Number(entryStr) > 0
      ? Number(entryStr)
      : livePrice > 0
      ? livePrice
      : Number(entryStr) || 0;

  useEffect(() => {
    if (defaults?.initialSl && defaults?.initialTp) return;
    if (entryPrice <= 0) return;

    const prev = lastPricedRef.current;
    const symChanged = prev.sym !== symbol;
    const sideChanged = prev.side !== side;
    const priceJumpedOnSwitch =
      prev.price > 0 && Math.abs(entryPrice - prev.price) / Math.max(prev.price, 1e-9) > 0.2;
    const curSlNum = Number(slStr);
    const curSlOffScale =
      !Number.isFinite(curSlNum) ||
      curSlNum <= 0 ||
      Math.abs(curSlNum - entryPrice) / entryPrice > 0.35;

    if (!symChanged && !sideChanged && !priceJumpedOnSwitch && !curSlOffScale) {
      return;
    }

    const dist = entryPrice * (mkt.assetClass === "CRYPTO" ? 0.008 : 0.003);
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
    lastPricedRef.current = { sym: symbol, side, price: entryPrice };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [symbol, side, entryPrice, defaults?.rr, dec]);

  const slPrice = Number(slStr) || 0;
  const tpPrice = Number(tpStr) || 0;
  const stopDist = Math.abs(entryPrice - slPrice);
  const tpDist = Math.abs(tpPrice - entryPrice);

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
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <PremiumSelect
            value={symbol}
            onChange={(val) => {
              setSymbol(val);
              onSelectSymbol?.(val);
            }}
            options={symbolOptions}
            searchable
            searchPlaceholder="Search 44 pairs..."
            size="sm"
            className="w-full"
          />

          <SegmentedControl
            value={orderType}
            onChange={(t) => {
              setOrderType(t);
              if (t === "Limit" && entryPrice > 0) setEntryStr(entryPrice.toFixed(dec));
            }}
            options={[
              { value: "Market", label: "Market" },
              { value: "Limit", label: "Limit" },
            ]}
            fullWidth
            size="sm"
          />
        </div>
      )}

      {/* Long / Short */}
      <div className="grid grid-cols-2 gap-2">
        <TactileButton
          onClick={() => setSide("BUY")}
          className={`h-9 rounded-xl text-xs font-bold cursor-pointer transition ${
            side === "BUY"
              ? "bg-emerald-600 text-white shadow-md shadow-emerald-600/25"
              : "bg-[var(--input-bg)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          }`}
        >
          Long / Buy
        </TactileButton>
        <TactileButton
          onClick={() => setSide("SELL")}
          className={`h-9 rounded-xl text-xs font-bold cursor-pointer transition ${
            side === "SELL"
              ? "bg-rose-600 text-white shadow-md shadow-rose-600/25"
              : "bg-[var(--input-bg)] border border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
          }`}
        >
          Short / Sell
        </TactileButton>
      </div>

      {/* Sizing Mode + Lock Size Switch */}
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl
            value={sizingMode}
            onChange={(m) => {
              setSizingMode(m);
              if (m === "fixed_lot") {
                setQtyStr(solvedQty > 0 ? solvedQty.toFixed(4) : "0.01");
              }
            }}
            options={[
              { value: "risk_pct", label: "Risk %" },
              { value: "risk_usd", label: "Risk $" },
              { value: "fixed_lot", label: "Lot / Qty" },
            ]}
            size="xs"
          />

          <TactileSwitch
            checked={lockSize}
            onChange={(next) => {
              if (next && solvedQty > 0) setQtyStr(solvedQty.toFixed(4));
              setLockSize(next);
            }}
            label={lockSize ? "Size Locked" : "Auto-Size"}
            size="sm"
            color="amber"
          />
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
                className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-blue-500/70 outline-none px-2.5 text-xs font-mono tabular-nums"
              />
            ) : sizingMode === "risk_usd" && !lockSize ? (
              <input
                type="number"
                step="10"
                min="1"
                value={riskUsdStr}
                onChange={(e) => setRiskUsdStr(e.target.value)}
                className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-blue-500/70 outline-none px-2.5 text-xs font-mono tabular-nums"
              />
            ) : (
              <div className="h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 flex items-center text-[11px] font-mono tabular-nums text-[var(--text-muted)] truncate">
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
              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-blue-500/70 outline-none px-2.5 text-xs font-mono tabular-nums"
            />
          </div>

          <div>
            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
              Leverage
            </label>
            <PremiumSelect
              value={String(leverage)}
              onChange={(v) => setLeverage(Number(v))}
              options={LEVERAGE_OPTIONS}
              searchable={false}
              size="sm"
              className="w-full"
            />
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
              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-blue-500/70 outline-none px-3 text-xs font-mono tabular-nums"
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
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:text-blue-500 transition active:scale-95 cursor-pointer"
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
            className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-rose-500/70 outline-none px-3 text-xs font-mono tabular-nums text-rose-600 dark:text-rose-400 font-semibold"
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
                  className="text-[10px] font-mono px-1.5 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06] hover:text-emerald-500 transition active:scale-95 cursor-pointer"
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
            className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-emerald-500/70 outline-none px-3 text-xs font-mono tabular-nums text-emerald-600 dark:text-emerald-400 font-semibold"
          />
        </div>
      </div>

      {/* Live Pre-Trade Risk Summary */}
      <div className="rounded-xl bg-black/[0.03] dark:bg-white/[0.035] border border-[var(--border)] p-3 grid grid-cols-2 gap-y-1.5 text-[11px] font-mono tabular-nums">
        <span className="text-[var(--text-muted)]">Est. Loss at SL</span>
        <span className="text-right text-rose-600 dark:text-rose-400 font-semibold">
          -${solvedRiskUsd.toFixed(2)} ({solvedRiskPct.toFixed(2)}%)
        </span>
        <span className="text-[var(--text-muted)]">Est. Profit at TP</span>
        <span className="text-right text-emerald-600 dark:text-emerald-400 font-semibold">
          +${expectedProfitUsd.toFixed(2)} ({rrRatio.toFixed(2)}R)
        </span>
        <span className="text-[var(--text-muted)]">Notional / Margin</span>
        <span className="text-right">
          ${notionalUsd.toFixed(0)} / ${requiredMargin.toFixed(0)}
        </span>
        {estLiqPrice > 0 && (
          <>
            <span className="text-[var(--text-muted)]">Est. Liquidation</span>
            <span className="text-right text-[var(--text-subtle)]">
              {estLiqPrice.toFixed(dec)}
            </span>
          </>
        )}
      </div>

      {liqTrap && (
        <div className="rounded-xl bg-rose-500/10 border border-rose-500/30 p-2.5 text-[11px] text-rose-600 dark:text-rose-300 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          Liquidation price ({estLiqPrice.toFixed(dec)}) sits inside your Stop Loss. Lower leverage or tighten SL.
        </div>
      )}

      <TactileButton
        disabled={submitting || !canTrade || !connected || solvedQty <= 0 || liqTrap}
        onClick={submitOrder}
        className={`w-full h-11 rounded-xl text-xs font-bold text-white cursor-pointer transition disabled:opacity-45 disabled:cursor-not-allowed shadow-md ${
          side === "BUY"
            ? "bg-emerald-600 hover:bg-emerald-500 shadow-emerald-600/25"
            : "bg-rose-600 hover:bg-rose-500 shadow-rose-600/25"
        }`}
      >
        {submitting
          ? "Sending Order..."
          : !connected
          ? "Connect Your Broker First"
          : !canTrade
          ? "Viewer Mode — Execution Disabled"
          : `${orderType} ${side === "BUY" ? "Buy" : "Sell"} ${solvedQty.toFixed(
              4
            )} ${symbol}`}
      </TactileButton>
    </div>
  );
}
