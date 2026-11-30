"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Copy,
  Download,
  FlaskConical,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  Shield,
  Sparkles,
  Webhook,
  XCircle,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { MARKETS, MarketInstrument, TIMEFRAMES, TimeframeId } from "@/lib/markets";
import HoldKillSwitch from "@/components/HoldKillSwitch";
import AuthModal from "@/components/AuthModal";
import type { ChartPositionOverlay } from "@/components/TerminalChart";

const TerminalChart = dynamic(() => import("@/components/TerminalChart"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[380px] flex items-center justify-center text-xs font-mono text-slate-500">
      Connecting live WebSocket market stream...
    </div>
  ),
});

const EquityChart = dynamic(() => import("@/components/EquityChart"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[290px] flex items-center justify-center text-xs font-mono text-slate-500">
      Rendering synchronized equity curve...
    </div>
  ),
});

type TabId = "overview" | "bridges" | "shield" | "backtest";

interface BybitLivePos {
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  takeProfit: number;
  unrealisedPnl: number;
  leverage: string;
}

interface BybitSyncState {
  ok: boolean;
  environment: string;
  latencyMs: number;
  totalEquity: number;
  walletBalance: number;
  availableBalance: number;
  usdtBalance: number;
  unrealisedPnl: number;
  positions: BybitLivePos[];
  syncedAt: string;
  error?: string;
}

interface WebhookEndpointRow {
  id: string;
  endpoint_token: string;
  signing_secret: string;
  default_rr_ratio: number;
}

interface BacktestResult {
  symbol: string;
  provider: string;
  barsAnalyzed: number;
  rawSetups: number;
  tradesTaken: number;
  winRatePct: number;
  avgR: number;
  totalR: number;
  profitFactor: number;
  initialBalance: number;
  finalEquity: number;
  returnPct: number;
  maxDdPct: number;
  propStatus: string;
  equityCurve: { time: number; value: number }[];
  drawdownCurve: { time: number; value: number }[];
}

function fmtUsd(n: number) {
  const abs = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${n < 0 ? "-$" : "$"}${abs}`;
}

export default function BotControlCenter() {
  const supabase = useMemo(() => createClient(), []);

  const [tab, setTab] = useState<TabId>("overview");
  const [user, setUser] = useState<{ id: string; email?: string } | null>(null);
  const [authOpen, setAuthOpen] = useState(false);

  // Real Live Bybit Demo Account State
  const [bybit, setBybit] = useState<BybitSyncState | null>(null);
  const [syncingBybit, setSyncingBybit] = useState<boolean>(true);

  // Chart & Real Trade Dispatch State
  const [market, setMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrice, setLivePrice] = useState<number>(0);
  const [execSymbol, setExecSymbol] = useState<string>("BTCUSDT");
  const [execSide, setExecSide] = useState<"BUY" | "SELL">("BUY");
  const [execRiskPct, setExecRiskPct] = useState<number>(0.005);
  const [execRr, setExecRr] = useState<number>(2.5);
  const [executing, setExecuting] = useState<boolean>(false);
  const [lastExec, setLastExec] = useState<{
    orderId: string;
    symbol: string;
    side: string;
    qty: number;
    entryPrice: number;
    stopLoss: number;
    takeProfit: number;
    latencyMs: number;
  } | null>(null);

  // Prop Shield State
  const [preset, setPreset] = useState<string>("FTMO");
  const [shieldLocked, setShieldLocked] = useState<boolean>(false);
  const [botEnabled, setBotEnabled] = useState<boolean>(true);

  // TradingView Webhook State
  const [webhookEp, setWebhookEp] = useState<WebhookEndpointRow | null>(null);
  const [tvTesting, setTvTesting] = useState<boolean>(false);
  const [tvTrace, setTvTrace] = useState<{ stage: string; ok: boolean; detail: string }[] | null>(null);

  // Backtest State
  const [btSymbol, setBtSymbol] = useState<string>("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState<string>("all");
  const [btAiMode, setBtAiMode] = useState<string>("a_plus");
  const [btLoading, setBtLoading] = useState<boolean>(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  // Sync REAL Bybit Demo Account & Positions
  const syncRealBybit = useCallback(async (quiet = false) => {
    if (!quiet) setSyncingBybit(true);
    try {
      const res = await fetch("/api/bybit/sync", { cache: "no-store" });
      const data: BybitSyncState = await res.json();
      setBybit(data);
      if (!data.ok && !quiet) {
        toast.error(data.error || "Bybit Demo sync failed");
      }
    } catch {
      if (!quiet) toast.error("Could not reach Bybit sync API");
    } finally {
      setSyncingBybit(false);
    }
  }, []);

  const loadSupabaseProfile = useCallback(async () => {
    const {
      data: { user: u },
    } = await supabase.auth.getUser();
    if (!u) {
      setUser(null);
      return;
    }
    setUser({ id: u.id, email: u.email });
    await supabase.rpc("provision_user_workspace", {
      p_user_id: u.id,
      p_email: u.email || "trader@dashpredy.app",
    });
    const { data: ep } = await supabase.from("webhook_endpoints").select("*").limit(1);
    if (ep && ep[0]) {
      setWebhookEp({
        id: ep[0].id,
        endpoint_token: ep[0].endpoint_token,
        signing_secret: ep[0].signing_secret,
        default_rr_ratio: Number(ep[0].default_rr_ratio),
      });
    }
  }, [supabase]);

  useEffect(() => {
    syncRealBybit(false);
    loadSupabaseProfile();
    const id = window.setInterval(() => syncRealBybit(true), 12000);
    return () => clearInterval(id);
  }, [syncRealBybit, loadSupabaseProfile]);

  const handleLivePrice = useCallback((px: number) => {
    setLivePrice(px);
  }, []);

  // Execute REAL Market Order with Attached Hard SL & TP on Bybit Demo!
  const executeRealBybitOrder = async () => {
    if (shieldLocked) {
      toast.error("Prop-Firm Shield is LOCKED. Unlock it under Prop Shield first.");
      return;
    }
    setExecuting(true);
    try {
      const res = await fetch("/api/bybit/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: execSymbol,
          side: execSide,
          riskPct: execRiskPct,
          rrRatio: execRr,
          stopPct: execSymbol === "XAUTUSDT" ? 0.006 : 0.012,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Bybit order rejected");
        return;
      }
      setLastExec(data);
      toast.success(
        `REAL Bybit Demo Fill: ${data.side} ${data.qty} ${data.symbol} @ ${data.entryPrice} (SL ${data.stopLoss} · TP ${data.takeProfit})`
      );
      await syncRealBybit(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Execution failed");
    } finally {
      setExecuting(false);
    }
  };

  const closeRealBybitPos = async (pos: BybitLivePos) => {
    try {
      const res = await fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: pos.symbol, side: pos.side, size: pos.size }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Close failed");
        return;
      }
      toast.success(`Closed real Bybit Demo position ${pos.symbol} (${data.latencyMs}ms)`);
      await syncRealBybit(true);
    } catch {
      toast.error("Failed to close position on Bybit");
    }
  };

  const moveBybitBreakeven = async (pos: BybitLivePos) => {
    try {
      const res = await fetch("/api/bybit/breakeven", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: pos.symbol, entryPrice: pos.entryPrice }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Breakeven update failed");
        return;
      }
      toast.success(`Moved real Bybit SL for ${pos.symbol} to Breakeven (${data.newStopLoss})`);
      await syncRealBybit(true);
    } catch {
      toast.error("Breakeven update failed");
    }
  };

  const triggerRealKillSwitch = async () => {
    setShieldLocked(true);
    setBotEnabled(false);
    try {
      const res = await fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flattenAll: true }),
      });
      const data = await res.json();
      toast.error(
        `EMERGENCY FLATTEN COMPLETE: Closed ${data.closedCount || 0} real Bybit position(s) & locked automation.`
      );
      await syncRealBybit(true);
    } catch {
      toast.error("Kill-switch locked locally; verify Bybit positions.");
    }
  };

  const fireLiveWebhookToBybit = async () => {
    if (!webhookEp) {
      toast.error("Sign in first so Supabase generates your private live Webhook URL.");
      setAuthOpen(true);
      return;
    }
    setTvTesting(true);
    try {
      const res = await fetch(`/api/webhooks/tradingview/${webhookEp.endpoint_token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: webhookEp.signing_secret,
          symbol: execSymbol,
          action: "BUY",
          rr_ratio: 2.5,
          execute_on_bybit: true,
        }),
      });
      const data = await res.json();
      if (data.stage_trace) setTvTrace(data.stage_trace);
      if (data.bybit_order_id) {
        toast.success(`Webhook routed & filled REAL Bybit Demo Order #${data.bybit_order_id.slice(0, 8)}!`);
      } else {
        toast.success(`Webhook ${data.status}: ${data.reason}`);
      }
      await syncRealBybit(true);
    } catch {
      toast.error("Webhook test failed");
    } finally {
      setTvTesting(false);
    }
  };

  const runLiveBacktest = async () => {
    setBtLoading(true);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: btSymbol,
          strategy: btStrategy,
          aiMode: btAiMode,
          rrRatio: 2.5,
          riskPct: 0.005,
          initialBalance: 100000,
          timeframe: "60",
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error);
      setBtResult(data);
      toast.success(`Simulated ${data.barsAnalyzed} live ${data.symbol} bars`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Backtest error");
    } finally {
      setBtLoading(false);
    }
  };

  const chartOverlays: ChartPositionOverlay[] = useMemo(() => {
    return (bybit?.positions || []).map((p) => ({
      id: `${p.symbol}-${p.side}`,
      symbol: p.symbol,
      side: p.side,
      entry_price: p.entryPrice,
      sl_price: p.stopLoss || p.entryPrice * (p.side === "BUY" ? 0.988 : 1.012),
      tp_price: p.takeProfit || p.entryPrice * (p.side === "BUY" ? 1.03 : 0.97),
    }));
  }, [bybit]);

  const webhookUrl =
    typeof window !== "undefined" && webhookEp
      ? `${window.location.origin}/api/webhooks/tradingview/${webhookEp.endpoint_token}`
      : "Sign in to generate your private live Vercel webhook URL";

  const equityVal = bybit?.totalEquity ?? 0;
  const usdtVal = bybit?.usdtBalance ?? 0;
  const openPnl = bybit?.unrealisedPnl ?? 0;
  const openCount = bybit?.positions?.length ?? 0;

  return (
    <div className="min-h-dvh bg-[#060911] text-slate-100 pb-20 lg:pb-10">
      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={loadSupabaseProfile}
      />

      {/* CLEAN SPACIOUS TOP BAR */}
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#060911]/90 backdrop-blur-xl">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-3">
          <div className="flex items-center gap-4">
            <Link href="/" className="flex items-center gap-2.5">
              <img src="/icon.svg" alt="DashPredy" className="w-7 h-7 rounded-lg" />
              <span className="font-bold text-sm sm:text-base tracking-tight">DashPredy</span>
            </Link>

            <nav className="hidden md:flex items-center gap-1 bg-white/[0.03] border border-white/[0.06] rounded-xl p-1">
              {[
                { id: "overview", label: "Live Execution", icon: <Activity className="w-3.5 h-3.5" /> },
                { id: "bridges", label: "Brokers & Webhooks", icon: <Link2 className="w-3.5 h-3.5" /> },
                { id: "shield", label: "Prop Shield", icon: <Shield className="w-3.5 h-3.5" /> },
                { id: "backtest", label: "Backtest Lab", icon: <FlaskConical className="w-3.5 h-3.5" /> },
              ].map((item) => (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id as TabId)}
                  className={`h-8 px-3.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition cursor-pointer ${
                    tab === item.id
                      ? "bg-white/[0.1] text-white"
                      : "text-slate-400 hover:text-slate-200"
                  }`}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="hidden sm:flex items-center gap-2 px-3 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] font-mono text-emerald-400">
              <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#22c55e]" />
              {bybit?.ok ? `BYBIT DEMO · ${bybit.latencyMs}ms` : "SYNCING BYBIT..."}
            </div>

            <HoldKillSwitch
              compact
              locked={shieldLocked}
              onConfirm={triggerRealKillSwitch}
            />

            {user ? (
              <button
                onClick={async () => {
                  await supabase.auth.signOut();
                  setUser(null);
                  toast.info("Signed out");
                }}
                className="h-8 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.09] border border-white/[0.08] text-xs text-slate-300 flex items-center gap-1.5 cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline max-w-[110px] truncate">{user.email}</span>
              </button>
            ) : (
              <button
                onClick={() => setAuthOpen(true)}
                className="h-8 px-3.5 rounded-lg bg-white text-slate-950 hover:bg-slate-200 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 pt-6 space-y-6">
        {/* ================= TAB 1: LIVE BYBIT EXECUTION CONTROL CENTER ================= */}
        {tab === "overview" && (
          <>
            {/* REAL LIVE BYBIT TELEMETRY ROW */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                <div className="flex items-center justify-between text-xs text-slate-400">
                  <span>Bybit Demo Equity (Live)</span>
                  <button
                    onClick={() => syncRealBybit(false)}
                    className="text-slate-400 hover:text-white cursor-pointer"
                    title="Refresh from Bybit"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingBybit ? "animate-spin" : ""}`} />
                  </button>
                </div>
                <div className="text-2xl sm:text-3xl font-mono font-bold text-white mt-2 tabular-nums">
                  {bybit?.ok ? fmtUsd(equityVal) : "—"}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-1">
                  USDT Margin: {bybit?.ok ? fmtUsd(usdtVal) : "—"}
                </div>
              </div>

              <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                <div className="text-xs text-slate-400">Live Floating P&amp;L</div>
                <div
                  className={`text-2xl sm:text-3xl font-mono font-bold mt-2 tabular-nums ${
                    openPnl >= 0 ? "text-emerald-400" : "text-rose-400"
                  }`}
                >
                  {openPnl >= 0 ? "+" : ""}
                  {fmtUsd(openPnl)}
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-1">
                  {openCount} real open Bybit position(s)
                </div>
              </div>

              <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                <div className="text-xs text-slate-400">AI Bot Engine Status</div>
                <div className="mt-2 flex items-center justify-between">
                  <span
                    className={`text-xl font-bold ${
                      shieldLocked
                        ? "text-rose-400"
                        : botEnabled
                        ? "text-emerald-400"
                        : "text-amber-400"
                    }`}
                  >
                    {shieldLocked ? "LOCKED" : botEnabled ? "ARMED" : "PAUSED"}
                  </span>
                  <button
                    onClick={() => {
                      if (shieldLocked) {
                        setShieldLocked(false);
                        setBotEnabled(true);
                        toast.success("Shield unlocked & bot armed");
                      } else {
                        setBotEnabled(!botEnabled);
                      }
                    }}
                    className="h-7 px-3 rounded-lg bg-white/[0.06] hover:bg-white/[0.12] text-xs font-semibold cursor-pointer"
                  >
                    {shieldLocked ? "Unlock" : botEnabled ? "Pause" : "Resume"}
                  </button>
                </div>
                <div className="text-[11px] font-mono text-slate-500 mt-1">
                  AI Mode: A+ Top 10% · {preset} Shield
                </div>
              </div>

              <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                <div className="text-xs text-slate-400">Connected Venues</div>
                <div className="mt-2 space-y-1.5 text-xs font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-300">Bybit Demo V5</span>
                    <span className="text-emerald-400 font-bold">● LIVE</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-300">MT5 EA Bridge</span>
                    <button
                      onClick={() => setTab("bridges")}
                      className="text-sky-400 hover:underline cursor-pointer"
                    >
                      Setup →
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {/* MAIN GRID: LIVE CHART + REAL BYBIT EXECUTION CARD */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              {/* Left 8 Cols: Live Streaming Chart */}
              <div className="lg:col-span-8 rounded-2xl bg-[#0b1120] border border-white/[0.07] overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {MARKETS.slice(0, 6).map((m) => (
                      <button
                        key={m.symbol}
                        onClick={() => {
                          setMarket(m);
                          if (m.provider === "bybit") setExecSymbol(m.symbol);
                        }}
                        className={`h-7 px-2.5 rounded-lg text-xs font-mono font-semibold transition cursor-pointer ${
                          market.symbol === m.symbol
                            ? "bg-sky-500 text-slate-950"
                            : "bg-white/[0.04] text-slate-300 hover:bg-white/[0.08]"
                        }`}
                      >
                        {m.symbol}
                      </button>
                    ))}
                  </div>
                  <div className="flex items-center gap-1">
                    {TIMEFRAMES.map((tf) => (
                      <button
                        key={tf.id}
                        onClick={() => setTimeframe(tf.id)}
                        className={`h-7 px-2 rounded-md text-[11px] font-mono cursor-pointer ${
                          timeframe === tf.id
                            ? "bg-white/[0.12] text-white font-bold"
                            : "text-slate-400 hover:text-slate-200"
                        }`}
                      >
                        {tf.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="min-h-[390px] flex-1">
                  <TerminalChart
                    market={market}
                    timeframe={timeframe}
                    positions={chartOverlays}
                    onLivePrice={handleLivePrice}
                  />
                </div>
              </div>

              {/* Right 4 Cols: REAL BYBIT ORDER DISPATCHER */}
              <div className="lg:col-span-4 rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 flex flex-col justify-between gap-4">
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-bold text-white flex items-center gap-1.5">
                        <Zap className="w-4 h-4 text-emerald-400" />
                        Real Bybit Demo Execution
                      </h2>
                      <p className="text-[11px] text-slate-400 mt-0.5 leading-relaxed">
                        Sends an actual order with attached hard SL &amp; TP to{" "}
                        <span className="font-mono text-slate-300 whitespace-nowrap">api-demo.bybit.com</span>.
                      </p>
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1.5">
                      Bybit Linear Contract
                    </label>
                    <select
                      value={execSymbol}
                      onChange={(e) => {
                        setExecSymbol(e.target.value);
                        const found = MARKETS.find((m) => m.symbol === e.target.value);
                        if (found) setMarket(found);
                      }}
                      className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 text-xs font-mono text-white"
                    >
                      <option value="BTCUSDT">BTCUSDT — Bitcoin Perpetual</option>
                      <option value="ETHUSDT">ETHUSDT — Ethereum Perpetual</option>
                      <option value="SOLUSDT">SOLUSDT — Solana Perpetual</option>
                      <option value="XAUTUSDT">XAUTUSDT — Gold 1:1 Perpetual</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setExecSide("BUY")}
                      className={`h-10 rounded-xl text-xs font-bold border transition cursor-pointer ${
                        execSide === "BUY"
                          ? "bg-emerald-500 text-slate-950 border-emerald-400"
                          : "bg-[#060911] text-slate-400 border-white/[0.08]"
                      }`}
                    >
                      LONG / BUY
                    </button>
                    <button
                      onClick={() => setExecSide("SELL")}
                      className={`h-10 rounded-xl text-xs font-bold border transition cursor-pointer ${
                        execSide === "SELL"
                          ? "bg-rose-500 text-white border-rose-400"
                          : "bg-[#060911] text-slate-400 border-white/[0.08]"
                      }`}
                    >
                      SHORT / SELL
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1.5">
                        Risk / Trade
                      </label>
                      <select
                        value={execRiskPct}
                        onChange={(e) => setExecRiskPct(Number(e.target.value))}
                        className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 text-xs font-mono"
                      >
                        <option value={0.0025}>0.25% (~$125)</option>
                        <option value={0.005}>0.50% (~$250)</option>
                        <option value={0.01}>1.00% (~$500)</option>
                      </select>
                    </div>
                    <div>
                      <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1.5">
                        Target R:R
                      </label>
                      <select
                        value={execRr}
                        onChange={(e) => setExecRr(Number(e.target.value))}
                        className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 text-xs font-mono"
                      >
                        <option value={2.0}>2.0R</option>
                        <option value={2.5}>2.5R</option>
                        <option value={3.0}>3.0R</option>
                      </select>
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#060911] border border-white/[0.07] p-3.5 text-xs font-mono space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-slate-400">Live Mark</span>
                      <span className="text-white font-semibold">
                        {livePrice ? livePrice.toFixed(market.decimals) : "Streaming..."}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Attached SL &amp; TP</span>
                      <span className="text-emerald-400">Auto Exchange-Side</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-400">Execution Region</span>
                      <span className="text-sky-400">Frankfurt EU (fra1)</span>
                    </div>
                  </div>
                </div>

                <div className="space-y-2.5">
                  <button
                    onClick={executeRealBybitOrder}
                    disabled={executing || shieldLocked}
                    className={`w-full h-11 rounded-xl font-bold text-xs uppercase tracking-wide transition cursor-pointer disabled:opacity-50 ${
                      execSide === "BUY"
                        ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                        : "bg-rose-500 hover:bg-rose-400 text-white"
                    }`}
                  >
                    {executing
                      ? "Sending Real Order to Bybit..."
                      : `Execute Real ${execSide} on Bybit Demo`}
                  </button>

                  {lastExec && (
                    <div className="rounded-xl bg-emerald-500/10 border border-emerald-500/30 p-3 text-[11px] font-mono text-emerald-300">
                      <div className="font-bold">✓ Order Filled on Bybit ({lastExec.latencyMs}ms)</div>
                      <div className="text-slate-300 mt-0.5">
                        {lastExec.side} {lastExec.qty} {lastExec.symbol} · SL {lastExec.stopLoss} · TP {lastExec.takeProfit}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* REAL OPEN POSITIONS ON BYBIT DEMO */}
            <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-white/[0.06] flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold text-white">
                    Live Open Positions on Bybit Demo ({openCount})
                  </h3>
                  <p className="text-xs text-slate-400">
                    Synced directly from your Bybit Demo Trading account — visible live inside your Bybit mobile app.
                  </p>
                </div>
                <button
                  onClick={() => syncRealBybit(false)}
                  className="h-8 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingBybit ? "animate-spin" : ""}`} />
                  Sync Now
                </button>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono tabular-nums">
                  <thead className="text-[10px] uppercase text-slate-500 border-b border-white/[0.06] bg-[#060911]/50">
                    <tr>
                      <th className="text-left px-5 py-3">Contract</th>
                      <th className="text-left px-4 py-3">Side</th>
                      <th className="text-right px-4 py-3">Size</th>
                      <th className="text-right px-4 py-3">Entry Price</th>
                      <th className="text-right px-4 py-3">Mark Price</th>
                      <th className="text-right px-4 py-3">Hard SL / TP</th>
                      <th className="text-right px-4 py-3">Unrealized P&amp;L</th>
                      <th className="text-right px-5 py-3">Manage on Bybit</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-white/[0.05]">
                    {!bybit?.positions?.length ? (
                      <tr>
                        <td colSpan={8} className="px-5 py-8 text-center text-slate-500 font-sans">
                          No open positions on Bybit Demo right now. Click{" "}
                          <strong className="text-slate-300">Execute Real BUY on Bybit Demo</strong>{" "}
                          above to open your first live demo trade and see it appear in Bybit immediately.
                        </td>
                      </tr>
                    ) : (
                      bybit.positions.map((p) => (
                        <tr key={`${p.symbol}-${p.side}`} className="hover:bg-white/[0.02]">
                          <td className="px-5 py-3.5 font-bold text-white">
                            {p.symbol}{" "}
                            <span className="text-[10px] text-slate-400 font-normal">
                              {p.leverage}x
                            </span>
                          </td>
                          <td
                            className={`px-4 py-3.5 font-bold ${
                              p.side === "BUY" ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {p.side}
                          </td>
                          <td className="px-4 py-3.5 text-right">{p.size}</td>
                          <td className="px-4 py-3.5 text-right">{p.entryPrice}</td>
                          <td className="px-4 py-3.5 text-right text-sky-400">{p.markPrice}</td>
                          <td className="px-4 py-3.5 text-right">
                            <span className="text-rose-400">{p.stopLoss || "—"}</span>
                            {" / "}
                            <span className="text-emerald-400">{p.takeProfit || "—"}</span>
                          </td>
                          <td
                            className={`px-4 py-3.5 text-right font-bold ${
                              p.unrealisedPnl >= 0 ? "text-emerald-400" : "text-rose-400"
                            }`}
                          >
                            {p.unrealisedPnl >= 0 ? "+" : ""}
                            {fmtUsd(p.unrealisedPnl)}
                          </td>
                          <td className="px-5 py-3.5 text-right space-x-2">
                            <button
                              onClick={() => moveBybitBreakeven(p)}
                              className="px-2.5 py-1 rounded-md bg-white/[0.07] hover:bg-white/[0.14] text-slate-200 text-[11px] cursor-pointer"
                            >
                              Move SL → BE
                            </button>
                            <button
                              onClick={() => closeRealBybitPos(p)}
                              className="px-2.5 py-1 rounded-md bg-rose-500/15 hover:bg-rose-500/30 border border-rose-500/30 text-rose-400 text-[11px] cursor-pointer"
                            >
                              Close on Bybit
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}

        {/* ================= TAB 2: BROKER BRIDGES (BYBIT, MT5 EA, TRADINGVIEW) ================= */}
        {tab === "bridges" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {/* MT5 EA BRIDGE CARD */}
            <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Bot className="w-5 h-5 text-sky-400" />
                  MetaTrader 5 &amp; Prop-Firm EA Bridge
                </h2>
                <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-sky-500/15 text-sky-400">
                  Zero Password Needed
                </span>
              </div>
              <p className="text-xs text-slate-400 leading-relaxed">
                Once your MT5 installation finishes, you do <strong>not</strong> need to hand over
                MT5 passwords or rent a cloud bridge. Drop our non-custodial MQL5 Expert Advisor
                onto one chart inside MT5 (works on FTMO, FundedNext, The5ers, Exness, or any MT5
                demo/live broker):
              </p>
              <ol className="text-xs text-slate-300 space-y-2 list-decimal pl-4">
                <li>Download <code className="text-sky-400">DashPredyBridge.mq5</code> below and place it in <code className="text-slate-400">MQL5/Experts/</code>.</li>
                <li>In MT5: <strong>Tools → Options → Expert Advisors</strong> → check <em>Allow WebRequest</em> and add <code className="text-emerald-400">https://dashpredy-app.vercel.app</code>.</li>
                <li>Attach the EA to any single chart — MT5 immediately streams balance, equity, spreads, and executes queued signals.</li>
              </ol>
              <a
                href="/api/ea/download?token=dashpredy-mt5-bridge"
                className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center gap-2 transition"
              >
                <Download className="w-4 h-4" />
                Download DashPredyBridge.mq5
              </a>
            </div>

            {/* TRADINGVIEW -> BYBIT REAL WEBHOOK STUDIO */}
            <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-bold text-white flex items-center gap-2">
                  <Webhook className="w-5 h-5 text-emerald-400" />
                  TradingView → Bybit Live Webhook
                </h2>
                {!user && (
                  <button
                    onClick={() => setAuthOpen(true)}
                    className="text-xs font-semibold text-sky-400 hover:underline cursor-pointer"
                  >
                    Sign in to generate URL
                  </button>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  readOnly
                  value={webhookUrl}
                  className="flex-1 h-9 rounded-lg bg-[#060911] border border-white/[0.08] px-3 text-xs font-mono text-sky-400"
                />
                <button
                  onClick={() => {
                    navigator.clipboard.writeText(webhookUrl);
                    toast.success("Copied webhook URL");
                  }}
                  className="h-9 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                </button>
              </div>

              <pre className="p-3.5 rounded-xl bg-[#060911] border border-white/[0.07] text-[11px] font-mono text-slate-300 overflow-x-auto">
{JSON.stringify(
  {
    secret: webhookEp?.signing_secret || "sign_in_to_reveal",
    symbol: "BTCUSDT",
    action: "{{strategy.order.action}}",
    rr_ratio: 2.5,
    execute_on_bybit: true,
  },
  null,
  2
)}
              </pre>

              <button
                onClick={fireLiveWebhookToBybit}
                disabled={tvTesting}
                className="h-10 px-4 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs inline-flex items-center gap-2 cursor-pointer disabled:opacity-50"
              >
                <Zap className="w-4 h-4" />
                {tvTesting ? "Routing to Bybit Demo..." : "Fire Real Webhook → Bybit Demo"}
              </button>

              {tvTrace && (
                <div className="space-y-1.5 pt-2">
                  {tvTrace.map((st, idx) => (
                    <div
                      key={idx}
                      className="px-3 py-2 rounded-lg bg-[#060911] border border-white/[0.06] flex items-center justify-between text-xs"
                    >
                      <span className="flex items-center gap-1.5 font-medium">
                        {st.ok ? (
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5 text-rose-400" />
                        )}
                        {st.stage}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">{st.detail}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* ================= TAB 3: PROP-FIRM SHIELD ================= */}
        {tab === "shield" && (
          <div className="max-w-4xl mx-auto rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="text-xs font-mono uppercase tracking-wider text-slate-400">
                  Active Prop-Firm Protection Profile
                </div>
                <h2 className="text-2xl font-bold text-white mt-1">
                  {preset} Guardrails · {shieldLocked ? "EMERGENCY LOCKED" : "GREEN TIER"}
                </h2>
              </div>
              <div className="w-full sm:w-64">
                {shieldLocked ? (
                  <button
                    onClick={() => {
                      setShieldLocked(false);
                      setBotEnabled(true);
                      toast.success("Kill-Switch unlocked");
                    }}
                    className="w-full h-10 rounded-xl bg-emerald-500 text-slate-950 font-bold text-xs uppercase cursor-pointer"
                  >
                    Unlock Kill-Switch
                  </button>
                ) : (
                  <HoldKillSwitch onConfirm={triggerRealKillSwitch} />
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              {["FTMO", "FundedNext", "The5ers", "Personal_Growth"].map((p) => (
                <button
                  key={p}
                  onClick={() => {
                    setPreset(p);
                    toast.success(`Switched guardrails to ${p}`);
                  }}
                  className={`h-10 rounded-xl text-xs font-bold border cursor-pointer transition ${
                    preset === p
                      ? "bg-sky-500/15 border-sky-500 text-sky-400"
                      : "bg-[#060911] border-white/[0.08] text-slate-400 hover:text-white"
                  }`}
                >
                  {p.replace("_", " ")}
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="rounded-xl bg-[#060911] border border-white/[0.07] p-4">
                <div className="text-slate-400">Daily Loss Buffer</div>
                <div className="text-lg font-mono font-bold text-emerald-400 mt-1">
                  {preset === "The5ers" ? "3.2% Halt / 4% Max" : "3.5% Halt / 5% Max"}
                </div>
              </div>
              <div className="rounded-xl bg-[#060911] border border-white/[0.07] p-4">
                <div className="text-slate-400">Hard Stop-Loss Policy</div>
                <div className="text-lg font-mono font-bold text-white mt-1">
                  Exchange-Side SL
                </div>
              </div>
              <div className="rounded-xl bg-[#060911] border border-white/[0.07] p-4">
                <div className="text-slate-400">Auto Break-Even</div>
                <div className="text-lg font-mono font-bold text-sky-400 mt-1">
                  Triggers at +1.5R
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ================= TAB 4: LIVE BACKTEST LAB ================= */}
        {tab === "backtest" && (
          <div className="space-y-5">
            <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-white flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-sky-400" />
                    Live-Candle Strategy &amp; AI Filter Validator
                  </h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Pulls 1,000 real live hourly candles from Bybit or Gold/FX feeds and grades Prop-Challenge survival.
                  </p>
                </div>
                <Link
                  href="/"
                  className="text-xs text-slate-400 hover:text-white inline-flex items-center gap-1"
                >
                  View 2.25-yr Walk-Forward Report <ArrowUpRight className="w-3.5 h-3.5" />
                </Link>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 items-center">
                <select
                  value={btSymbol}
                  onChange={(e) => setBtSymbol(e.target.value)}
                  className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-0 text-xs font-mono text-white"
                >
                  {MARKETS.map((m) => (
                    <option key={m.symbol} value={m.symbol}>
                      {m.symbol}
                    </option>
                  ))}
                </select>
                <select
                  value={btStrategy}
                  onChange={(e) => setBtStrategy(e.target.value)}
                  className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-0 text-xs text-white"
                >
                  <option value="all">All 3 Strategies</option>
                  <option value="vol_squeeze_breakout">Vol Squeeze Breakout</option>
                  <option value="trend_pullback">EMA20 Trend Pullback</option>
                  <option value="smc_sweep">SMC Liquidity Sweep</option>
                </select>
                <select
                  value={btAiMode}
                  onChange={(e) => setBtAiMode(e.target.value)}
                  className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-0 text-xs text-white"
                >
                  <option value="a_plus">AI A+ Filter (Top 10%)</option>
                  <option value="moderate">AI Moderate</option>
                  <option value="off">Unfiltered Rules</option>
                </select>
                <button
                  onClick={runLiveBacktest}
                  disabled={btLoading}
                  className="w-full h-10 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50"
                >
                  {btLoading ? "Running..." : "Run Live Backtest"}
                </button>
              </div>
            </div>

            {btResult && (
              <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 space-y-4">
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono tabular-nums">
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-3.5">
                    <div className="text-[10px] text-slate-400 uppercase">Net Return</div>
                    <div className={`text-lg font-bold ${btResult.returnPct >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                      {btResult.returnPct >= 0 ? "+" : ""}{btResult.returnPct}%
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-3.5">
                    <div className="text-[10px] text-slate-400 uppercase">Profit Factor</div>
                    <div className="text-lg font-bold text-white">{btResult.profitFactor}</div>
                  </div>
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-3.5">
                    <div className="text-[10px] text-slate-400 uppercase">Max Drawdown</div>
                    <div className="text-lg font-bold text-sky-400">{btResult.maxDdPct}%</div>
                  </div>
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-3.5">
                    <div className="text-[10px] text-slate-400 uppercase">Prop Verdict</div>
                    <div className="text-xs font-bold text-emerald-400 mt-1">{btResult.propStatus}</div>
                  </div>
                </div>
                <EquityChart
                  equityCurve={btResult.equityCurve}
                  drawdownCurve={btResult.drawdownCurve}
                  initialBalance={btResult.initialBalance}
                />
              </div>
            )}
          </div>
        )}
      </main>

      {/* MOBILE BOTTOM NAV */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#060911]/95 backdrop-blur-xl border-t border-white/[0.08] flex justify-around py-2">
        {[
          { id: "overview", label: "Live", icon: <Activity className="w-4 h-4" /> },
          { id: "bridges", label: "Bridges", icon: <Link2 className="w-4 h-4" /> },
          { id: "shield", label: "Shield", icon: <Shield className="w-4 h-4" /> },
          { id: "backtest", label: "Backtest", icon: <FlaskConical className="w-4 h-4" /> },
        ].map((i) => (
          <button
            key={i.id}
            onClick={() => setTab(i.id as TabId)}
            className={`flex flex-col items-center gap-0.5 text-[10px] font-semibold cursor-pointer ${
              tab === i.id ? "text-sky-400" : "text-slate-400"
            }`}
          >
            {i.icon}
            {i.label}
          </button>
        ))}
      </nav>
    </div>
  );
}
