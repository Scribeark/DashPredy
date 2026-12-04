"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bot,
  History,
  RefreshCw,
  Search,
  Sparkles,
  User,
} from "lucide-react";
import { toast } from "sonner";
import type {
  TradeOrigin,
  TradeStatus,
  UnifiedTradeHistoryItem,
} from "@/app/api/trades/history/route";
import {
  AnimatedSection,
  SegmentedControl,
  TactileButton,
} from "@/components/ui/Controls";

interface HistorySummary {
  totalCount: number;
  openCount: number;
  closedCount: number;
  realizedPnlUsd: number;
  winRatePct: number;
  byOrigin: {
    MANUAL: number;
    TRADING_BOT: number;
    AI: number;
  };
}

interface LivePosLite {
  id?: string;
  symbol: string;
  side: "BUY" | "SELL";
  markPrice: number;
  unrealisedPnl: number;
  stopLoss: number;
  takeProfit: number;
}

interface Props {
  hideBalances: boolean;
  activeBrokerId?: string;
  activeBrokerLabel?: string;
  livePositions?: LivePosLite[];
}

const ORIGIN_META: Record<
  TradeOrigin,
  {
    label: string;
    cls: string;
    Icon: React.ComponentType<{ className?: string }>;
  }
> = {
  MANUAL: {
    label: "Manual",
    cls: "bg-slate-500/15 border-slate-500/30 text-slate-700 dark:text-slate-200",
    Icon: User,
  },
  TRADING_BOT: {
    label: "Trading Bot",
    cls: "bg-blue-500/15 border-blue-500/35 text-blue-700 dark:text-sky-300",
    Icon: Bot,
  },
  AI: {
    label: "AI",
    cls: "bg-violet-500/15 border-violet-500/35 text-violet-700 dark:text-violet-300",
    Icon: Sparkles,
  },
};

export default function TradeHistoryPanel({
  hideBalances,
  activeBrokerId,
  activeBrokerLabel,
  livePositions,
}: Props) {
  const [loading, setLoading] = useState(true);
  const [trades, setTrades] = useState<UnifiedTradeHistoryItem[]>([]);
  const [summary, setSummary] = useState<HistorySummary>({
    totalCount: 0,
    openCount: 0,
    closedCount: 0,
    realizedPnlUsd: 0,
    winRatePct: 0,
    byOrigin: { MANUAL: 0, TRADING_BOT: 0, AI: 0 },
  });
  const [statusFilter, setStatusFilter] = useState<"ALL" | TradeStatus>("ALL");
  const [originFilter, setOriginFilter] = useState<"ALL" | TradeOrigin>("ALL");
  const [query, setQuery] = useState("");

  const loadHistory = useCallback(async (silent = false, showSpinner = true) => {
    if (showSpinner) setLoading(true);
    try {
      const res = await fetch("/api/trades/history", { cache: "no-store" });
      const data = await res.json();
      if (data.ok) {
        const nextTrades = data.trades || [];
        // On silent background refreshes, don't wipe existing rows if broker briefly returned empty
        if (showSpinner || nextTrades.length > 0) {
          setTrades(nextTrades);
          if (data.summary) setSummary(data.summary);
        }
        if (!silent) toast.success(`Loaded ${nextTrades.length} trade record(s)`);
      } else if (!silent) {
        toast.error(data.error || "Could not load trade history");
      }
    } catch {
      if (!silent) toast.error("Network error loading trade history");
    } finally {
      if (showSpinner) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Strictly clear previous broker's rows immediately before loading newly active broker history
    setTrades([]);
    setSummary({
      totalCount: 0,
      openCount: 0,
      closedCount: 0,
      realizedPnlUsd: 0,
      winRatePct: 0,
      byOrigin: { MANUAL: 0, TRADING_BOT: 0, AI: 0 },
    });
    loadHistory(true, true);

    // Live background sync every 10s for newly closed trades (OPEN rows already tick every ~2s via livePositions!)
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const poll = async () => {
      if (!alive) return;
      timer = setTimeout(async () => {
        if (!alive) return;
        if (typeof document === "undefined" || document.visibilityState === "visible") {
          await loadHistory(true, false);
        }
        poll();
      }, 10000);
    };
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [loadHistory, activeBrokerId, activeBrokerLabel]);

  // Overlay 1-second live mark price & floating P&L from parent broker stream onto OPEN rows
  const liveTrades = useMemo(() => {
    if (!livePositions || livePositions.length === 0) return trades;
    const byId = new Map<string, LivePosLite>();
    const bySymSide = new Map<string, LivePosLite>();
    for (const lp of livePositions) {
      if (lp.id) byId.set(`open-iq-${lp.id}`, lp);
      bySymSide.set(`${lp.symbol.toUpperCase()}:${lp.side}`, lp);
    }
    return trades.map((t) => {
      if (t.status !== "OPEN") return t;
      const match = byId.get(t.id) || bySymSide.get(`${t.symbol.toUpperCase()}:${t.side}`);
      if (!match) return t;
      return {
        ...t,
        exitOrMarkPrice: match.markPrice || t.exitOrMarkPrice,
        pnlUsd: match.unrealisedPnl,
        slPrice: match.stopLoss || t.slPrice,
        tpPrice: match.takeProfit || t.tpPrice,
      };
    });
  }, [trades, livePositions]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return liveTrades.filter((t) => {
      if (statusFilter !== "ALL" && t.status !== statusFilter) return false;
      if (originFilter !== "ALL" && t.origin !== originFilter) return false;
      if (
        q &&
        !t.symbol.toLowerCase().includes(q) &&
        !t.strategyName.toLowerCase().includes(q) &&
        !t.brokerLabel.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [liveTrades, statusFilter, originFilter, query]);

  const fmtUsd = (val: number) => {
    if (hideBalances) return "••••";
    const sign = val > 0 ? "+" : val < 0 ? "-" : "";
    return `${sign}$${Math.abs(val).toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })}`;
  };

  const fmtTime = (iso: string | null) => {
    if (!iso) return "—";
    try {
      return new Date(iso).toLocaleString(undefined, {
        month: "short",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return "—";
    }
  };

  return (
    <AnimatedSection sectionKey="sec-history" className="space-y-5">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="glass-panel rounded-2xl p-4">
          <div className="text-xs text-[var(--text-muted)]">Trades Opened (Live)</div>
          <div className="text-2xl font-mono font-bold mt-1 text-emerald-600 dark:text-emerald-400">
            {summary.openCount}
          </div>
          <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
            Active across {activeBrokerLabel || "connected broker"}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="text-xs text-[var(--text-muted)]">Trades Closed</div>
          <div className="text-2xl font-mono font-bold mt-1">{summary.closedCount}</div>
          <div className="text-[11px] text-[var(--text-subtle)] mt-0.5 font-mono">
            Win Rate: {summary.winRatePct}%
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="text-xs text-[var(--text-muted)]">Closed Realized P&amp;L</div>
          <div
            className={`text-2xl font-mono font-bold mt-1 tabular-nums ${
              summary.realizedPnlUsd >= 0
                ? "text-emerald-600 dark:text-emerald-400"
                : "text-rose-600 dark:text-rose-400"
            }`}
          >
            {fmtUsd(summary.realizedPnlUsd)}
          </div>
          <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
            Total logged: {summary.totalCount} trades
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-4">
          <div className="text-xs text-[var(--text-muted)]">Execution Origin</div>
          <div className="flex flex-wrap items-center gap-1.5 mt-2">
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-mono font-semibold bg-slate-500/15 text-slate-700 dark:text-slate-200">
              <User className="w-3 h-3" /> {summary.byOrigin.MANUAL} Manual
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-mono font-semibold bg-blue-500/15 text-blue-700 dark:text-sky-300">
              <Bot className="w-3 h-3" /> {summary.byOrigin.TRADING_BOT} Bot
            </span>
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-mono font-semibold bg-violet-500/15 text-violet-700 dark:text-violet-300">
              <Sparkles className="w-3 h-3" /> {summary.byOrigin.AI} AI
            </span>
          </div>
        </div>
      </div>

      {/* Filter Toolbar & Trade Ledger */}
      <section className="glass-panel rounded-2xl overflow-hidden">
        <div className="p-4 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <SegmentedControl
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as "ALL" | TradeStatus)}
              options={[
                { value: "ALL", label: `All (${summary.totalCount})` },
                { value: "OPEN", label: `Opened (${summary.openCount})`, dotColor: "bg-emerald-500" },
                { value: "CLOSED", label: `Closed (${summary.closedCount})` },
              ]}
              size="xs"
            />

            <SegmentedControl
              value={originFilter}
              onChange={(v) => setOriginFilter(v as "ALL" | TradeOrigin)}
              options={[
                { value: "ALL", label: "All Sources" },
                { value: "MANUAL", label: "Manual" },
                { value: "TRADING_BOT", label: "Trading Bot" },
                { value: "AI", label: "AI" },
              ]}
              size="xs"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-[var(--text-subtle)] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search symbol or strategy..."
                className="h-8 pl-8 pr-3 w-48 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] text-xs outline-none focus:border-blue-500/70"
              />
            </div>

            <TactileButton
              onClick={() => loadHistory(false)}
              disabled={loading}
              className="h-8 px-3 rounded-lg glass-pill text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </TactileButton>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-[10px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)]">
              <tr>
                <th className="text-left px-5 py-3">Status</th>
                <th className="text-left px-4 py-3">Opened By</th>
                <th className="text-left px-4 py-3">Symbol / Strategy</th>
                <th className="text-left px-4 py-3">Side</th>
                <th className="text-right px-4 py-3">Qty</th>
                <th className="text-right px-4 py-3">Entry → Exit / Mark</th>
                <th className="text-right px-4 py-3">P&amp;L</th>
                <th className="text-left px-4 py-3">Broker</th>
                <th className="text-right px-5 py-3">Opened / Closed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {loading && filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-5 py-10 text-center text-xs text-[var(--text-muted)]">
                    Loading opened &amp; closed trades...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-5 py-10 text-center text-xs text-[var(--text-muted)]">
                    <History className="w-5 h-5 mx-auto mb-2 opacity-50" />
                    No trades match your current filter.
                  </td>
                </tr>
              ) : (
                filtered.map((t) => {
                  const meta = ORIGIN_META[t.origin] || ORIGIN_META.MANUAL;
                  const OriginIcon = meta.Icon;
                  return (
                    <tr
                      key={t.id}
                      className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                    >
                      <td className="px-5 py-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            t.status === "OPEN"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-slate-500/15 text-[var(--text-muted)]"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              t.status === "OPEN" ? "bg-emerald-500 animate-pulse" : "bg-slate-400"
                            }`}
                          />
                          {t.status === "OPEN" ? "Opened" : "Closed"}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-semibold ${meta.cls}`}
                        >
                          <OriginIcon className="w-3.5 h-3.5" />
                          {meta.label}
                        </span>
                      </td>

                      <td className="px-4 py-3.5">
                        <div className="font-mono font-bold text-xs">{t.symbol}</div>
                        <div className="text-[11px] text-[var(--text-muted)] truncate max-w-[200px]">
                          {t.strategyName}
                          {t.aiConfidence ? ` · ${Math.round(t.aiConfidence)}%` : ""}
                        </div>
                      </td>

                      <td className="px-4 py-3.5 font-mono font-bold">
                        <span
                          className={
                            t.side === "BUY"
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                          }
                        >
                          {t.side}
                        </span>
                      </td>

                      <td className="px-4 py-3.5 text-right font-mono tabular-nums">
                        {t.qty > 0 ? t.qty : "—"}
                      </td>

                      <td className="px-4 py-3.5 text-right font-mono tabular-nums whitespace-nowrap">
                        <span>{t.entryPrice > 0 ? t.entryPrice : "—"}</span>
                        <span className="text-[var(--text-subtle)] mx-1">→</span>
                        <span>{t.exitOrMarkPrice > 0 ? t.exitOrMarkPrice : "—"}</span>
                      </td>

                      <td
                        className={`px-4 py-3.5 text-right font-mono font-bold tabular-nums whitespace-nowrap ${
                          t.pnlUsd > 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : t.pnlUsd < 0
                            ? "text-rose-600 dark:text-rose-400"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        {fmtUsd(t.pnlUsd)}
                      </td>

                      <td className="px-4 py-3.5 text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                        {t.brokerLabel}
                      </td>

                      <td className="px-5 py-3.5 text-right font-mono text-[11px] text-[var(--text-muted)] whitespace-nowrap">
                        <div>{fmtTime(t.openedAt)}</div>
                        {t.closedAt && (
                          <div className="text-[10px] text-[var(--text-subtle)]">
                            Closed {fmtTime(t.closedAt)}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>
    </AnimatedSection>
  );
}
