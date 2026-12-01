"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import {
  Bell,
  Bot,
  Check,
  Copy,
  Download,
  FlaskConical,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  Play,
  Plus,
  Radar,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Terminal,
  TrendingDown,
  TrendingUp,
  Webhook,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { MARKETS, MarketInstrument, STRATEGY_CATALOG, TimeframeId } from "@/lib/markets";
import type { ChartPositionOverlay } from "./TerminalChart";
import type { AiScanSignal } from "@/app/api/ai/scan/route";
import HoldKillSwitch from "./HoldKillSwitch";
import { ThemeToggle } from "./ThemeProvider";
import DashPredyLogo from "./DashPredyLogo";

const TerminalChart = dynamic(() => import("./TerminalChart"), { ssr: false });
const EquityChart = dynamic(() => import("./EquityChart"), { ssr: false });

type NavSection = "dashboard" | "bots" | "risk" | "backtest" | "connections";
type DispatchMode = "auto" | "approve" | "notify_only";

interface WorkspaceProps {
  initialEmail: string;
  initialRole: string;
  initialTier: string;
}

interface BybitPosition {
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  entryPrice: number;
  markPrice: number;
  unrealisedPnl: number;
  stopLoss: number;
  takeProfit: number;
  leverage: string;
  positionValue: number;
}

interface BybitSyncState {
  ok: boolean;
  environment?: string;
  latencyMs?: number;
  totalEquity?: number;
  walletBalance?: number;
  availableBalance?: number;
  usdtBalance?: number;
  unrealisedPnl?: number;
  positions?: BybitPosition[];
  syncedAt?: string;
  error?: string;
}

interface ManagedBot {
  id: string;
  name: string;
  subtitle: string;
  symbols: string[];
  venue: string;
  riskPct: number;
  dispatchMode: DispatchMode;
  enabled: boolean;
}

interface TradeApprovalRow {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  strategy_name: string;
  timeframe: string;
  entry_price: number;
  sl_price: number;
  tp_price: number;
  ai_confidence: number;
  reason: string;
  status: string;
  created_at: string;
}

interface CustomStrategyRow {
  id: string;
  name: string;
  description_prompt: string;
  timeframe: string;
  dispatch_mode: DispatchMode;
  rule_spec: { humanSummary?: string };
}

interface BacktestResult {
  symbol: string;
  barsCount: number;
  initialBalance: number;
  returnPct: number;
  maxDdPct: number;
  winRate: number;
  profitFactor: number;
  totalTrades: number;
  propStatus: string;
  equityCurve: { time: number; value: number }[];
  drawdownCurve: { time: number; value: number }[];
}

const INITIAL_BOTS: ManagedBot[] = [
  {
    id: "crypto-momentum",
    name: "Crypto Momentum",
    subtitle: "BTC, ETH, SOL & BNB breakouts and trend pullbacks.",
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
    venue: "Bybit Demo",
    riskPct: 0.5,
    dispatchMode: "approve",
    enabled: true,
  },
  {
    id: "gold-fx-prop",
    name: "Gold & FX Prop-Safe",
    subtitle: "Liquidity sweeps, Killzone opens & VWAP snap-backs.",
    symbols: ["XAUTUSDT", "XAUUSD", "EURUSD", "NAS100"],
    venue: "Bybit / MT5",
    riskPct: 0.5,
    dispatchMode: "auto",
    enabled: true,
  },
  {
    id: "tv-signals",
    name: "TradingView Alerts",
    subtitle: "Executes incoming TradingView alerts with automatic SL & TP.",
    symbols: ["TradingView Alerts"],
    venue: "Bybit / MT5",
    riskPct: 0.5,
    dispatchMode: "approve",
    enabled: false,
  },
];

const PROP_PRESETS: Record<
  string,
  { name: string; softDaily: number; maxDaily: number; softTotal: number; maxTotal: number }
> = {
  FTMO: { name: "FTMO", softDaily: 3.5, maxDaily: 5.0, softTotal: 7.5, maxTotal: 10.0 },
  FundedNext: { name: "FundedNext", softDaily: 3.5, maxDaily: 5.0, softTotal: 7.5, maxTotal: 10.0 },
  The5ers: { name: "The5ers", softDaily: 3.2, maxDaily: 4.0, softTotal: 6.5, maxTotal: 8.0 },
  Personal: { name: "Personal", softDaily: 4.0, maxDaily: 6.0, softTotal: 12.0, maxTotal: 15.0 },
};

function fmtUsd(n: number | undefined | null) {
  return Number(n || 0).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function BotControlCenter({ initialEmail }: WorkspaceProps) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);

  const [section, setSection] = useState<NavSection>("dashboard");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidePanelTab, setSidePanelTab] = useState<"signals" | "order">("signals");
  const [webhookToken, setWebhookToken] = useState("loading...");
  const [origin, setOrigin] = useState("https://dashpredy-app.vercel.app");

  // Live Bybit Demo Account
  const [bybit, setBybit] = useState<BybitSyncState | null>(null);
  const [syncingBybit, setSyncingBybit] = useState(false);

  // Bots, Approvals & Live Scanner
  const [bots, setBots] = useState<ManagedBot[]>(INITIAL_BOTS);
  const [approvals, setApprovals] = useState<TradeApprovalRow[]>([]);
  const [customStrategies, setCustomStrategies] = useState<CustomStrategyRow[]>([]);
  const [scanSignals, setScanSignals] = useState<AiScanSignal[]>([]);
  const [scanning, setScanning] = useState(false);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [scanTf, setScanTf] = useState<"5" | "15" | "60" | "240">("15");
  const [scanAiMode, setScanAiMode] = useState<"a_plus" | "moderate" | "off">("a_plus");
  const [autoScan, setAutoScan] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);

  // Add Custom Strategy
  const [csName, setCsName] = useState("");
  const [csPrompt, setCsPrompt] = useState("");
  const [csTimeframe, setCsTimeframe] = useState("15m");
  const [csDispatch, setCsDispatch] = useState<DispatchMode>("approve");
  const [csSaving, setCsSaving] = useState(false);

  // Risk Guard
  const [preset, setPreset] = useState<keyof typeof PROP_PRESETS>("FTMO");
  const [shieldLocked, setShieldLocked] = useState(false);
  const [hardSlOnly, setHardSlOnly] = useState(true);
  const [autoBreakeven, setAutoBreakeven] = useState(true);
  const [newsGuard, setNewsGuard] = useState(true);

  // Chart & Quick Order
  const [market, setMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrice, setLivePrice] = useState<number>(0);
  const [execSymbol, setExecSymbol] = useState("BTCUSDT");
  const [execSide, setExecSide] = useState<"BUY" | "SELL">("BUY");
  const [execRiskPct, setExecRiskPct] = useState(0.5);
  const [execRR, setExecRR] = useState(2.5);
  const [executing, setExecuting] = useState(false);

  // Backtest
  const [btSymbol, setBtSymbol] = useState("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState("all");
  const [btAiMode, setBtAiMode] = useState("a_plus");
  const [btLoading, setBtLoading] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  // Telegram
  const [telegramChatId, setTelegramChatId] = useState("");
  const [telegramSaved, setTelegramSaved] = useState(false);

  const initialScanRef = useRef(false);

  useEffect(() => {
    if (typeof window !== "undefined") setOrigin(window.location.origin);
  }, []);

  const syncRealBybit = useCallback(async (silent = false) => {
    setSyncingBybit(true);
    try {
      const res = await fetch("/api/bybit/sync", { cache: "no-store" });
      const data: BybitSyncState = await res.json();
      setBybit(data);
      if (!data.ok && !silent) toast.error(data.error || "Bybit sync failed");
    } catch {
      if (!silent) toast.error("Network error syncing Bybit");
    } finally {
      setSyncingBybit(false);
    }
  }, []);

  const loadPersisted = useCallback(async () => {
    try {
      const [appRes, stratRes] = await Promise.all([
        fetch("/api/approvals", { cache: "no-store" }),
        fetch("/api/strategies/compile", { cache: "no-store" }),
      ]);
      const [pJson, sJson] = await Promise.all([appRes.json(), stratRes.json()]);
      if (pJson.ok) setApprovals(pJson.approvals || []);
      if (sJson.ok) setCustomStrategies(sJson.strategies || []);

      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (user) {
        const { data: wh } = await supabase
          .from("webhook_endpoints")
          .select("endpoint_token")
          .eq("user_id", user.id)
          .limit(1)
          .maybeSingle();
        if (wh?.endpoint_token) setWebhookToken(wh.endpoint_token);
      }
    } catch {}
  }, [supabase]);

  const runLiveScan = useCallback(
    async (silent = false) => {
      setScanning(true);
      try {
        const res = await fetch("/api/ai/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbols: [
              "BTCUSDT",
              "ETHUSDT",
              "SOLUSDT",
              "BNBUSDT",
              "XAUTUSDT",
              "XAUUSD",
              "EURUSD",
              "NAS100",
            ],
            timeframe: scanTf,
            aiMode: scanAiMode,
            targetRR: execRR,
          }),
        });
        const data = await res.json();
        if (!data.ok) {
          if (!silent) toast.error(data.error || "Scan failed");
          return;
        }
        setScanSignals(data.signals || []);
        setLastScanAt(
          new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
        );
        if (!silent) {
          toast.success(
            `Scanned ${data.signals?.length || 0} markets · ${data.approvedCount} high-confidence setup(s)`
          );
        }
      } catch {
        if (!silent) toast.error("Network error scanning markets");
      } finally {
        setScanning(false);
      }
    },
    [scanTf, scanAiMode, execRR]
  );

  useEffect(() => {
    syncRealBybit(true);
    loadPersisted();
    const id = setInterval(() => syncRealBybit(true), 20000);
    return () => clearInterval(id);
  }, [syncRealBybit, loadPersisted]);

  useEffect(() => {
    if (!initialScanRef.current) {
      initialScanRef.current = true;
      runLiveScan(true);
    }
  }, [runLiveScan]);

  useEffect(() => {
    if (!autoScan || shieldLocked) return;
    const id = setInterval(() => runLiveScan(true), 60000);
    return () => clearInterval(id);
  }, [autoScan, shieldLocked, runLiveScan]);

  const executeBybitOrder = async (opts: {
    symbol: string;
    side: "BUY" | "SELL";
    riskPct?: number;
    rr?: number;
    fromScanner?: boolean;
  }) => {
    if (shieldLocked) {
      toast.error("Risk Guard is halted. Unlock it under Risk Guard first.");
      return;
    }
    if (opts.fromScanner) setExecutingSymbol(opts.symbol);
    else setExecuting(true);
    try {
      const res = await fetch("/api/bybit/execute", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: opts.symbol,
          side: opts.side,
          riskPct: opts.riskPct ?? execRiskPct,
          rr: opts.rr ?? execRR,
          stopDistancePct: 0.008,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Order rejected");
        return;
      }
      toast.success(
        `Filled on Bybit Demo: ${data.side} ${data.qty} ${data.symbol} · SL ${data.stopLoss} · TP ${data.takeProfit}`
      );
      setTimeout(() => syncRealBybit(true), 700);
    } catch {
      toast.error("Failed to send order to Bybit Demo");
    } finally {
      setExecuting(false);
      setExecutingSymbol(null);
    }
  };

  const queueApproval = async (sig: AiScanSignal) => {
    const res = await fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "queue",
        symbol: sig.symbol,
        side: sig.side === "SELL" ? "SELL" : "BUY",
        strategyName: sig.setup,
        timeframe: `${scanTf}m`,
        entry: sig.entry,
        stopLoss: sig.stopLoss,
        takeProfit: sig.takeProfit,
        riskPct: execRiskPct / 100,
        aiConfidence: sig.aiConfidence,
        reason: sig.reason,
      }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Could not queue approval");
    toast.success(`Added ${sig.symbol} to Pending Approvals`);
    loadPersisted();
  };

  const decideApproval = async (id: string, action: "approve" | "reject") => {
    const res = await fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Action failed");
    toast.success(action === "approve" ? "Trade approved & executed on Bybit Demo" : "Setup dismissed");
    loadPersisted();
    if (action === "approve") setTimeout(() => syncRealBybit(true), 700);
  };

  const saveCustomStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setCsSaving(true);
    try {
      const res = await fetch("/api/strategies/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: csName,
          descriptionPrompt: csPrompt,
          timeframe: csTimeframe,
          rrRatio: 2.5,
          dispatchMode: csDispatch,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Could not save strategy");
      toast.success(`Saved strategy "${data.strategy.name}"`);
      setCsName("");
      setCsPrompt("");
      loadPersisted();
    } finally {
      setCsSaving(false);
    }
  };

  const moveBybitBreakeven = async (pos: BybitPosition) => {
    const res = await fetch("/api/bybit/breakeven", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: pos.symbol, entryPrice: pos.entryPrice }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Could not move SL");
    toast.success(`${pos.symbol} stop loss moved to entry (${pos.entryPrice})`);
    syncRealBybit(true);
  };

  const closeBybitPos = async (pos: BybitPosition) => {
    const res = await fetch("/api/bybit/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: pos.symbol }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Close failed");
    toast.success(`Closed ${pos.symbol} on Bybit Demo`);
    setTimeout(() => syncRealBybit(true), 600);
  };

  const triggerKillSwitch = async () => {
    setShieldLocked(true);
    setBots((prev) => prev.map((b) => ({ ...b, enabled: false })));
    const res = await fetch("/api/bybit/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flattenAll: true }),
    });
    const data = await res.json();
    toast.error(`Emergency stop triggered · ${data.closedCount || 0} position(s) closed · Bots paused.`);
    setTimeout(() => syncRealBybit(true), 700);
  };

  const runLiveBacktest = async () => {
    setBtLoading(true);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: btSymbol,
          timeframe: "60",
          strategy: btStrategy,
          aiMode: btAiMode,
          riskPct: 0.5,
          rr: 2.5,
          initialBalance: 100000,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Backtest failed");
      setBtResult(data);
      toast.success(`Simulated ${data.totalTrades} trades across ${data.barsCount} candles`);
    } finally {
      setBtLoading(false);
    }
  };

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const openCount = bybit?.positions?.length || 0;
  const activeBotsCount = bots.filter((b) => b.enabled).length;
  const activePreset = PROP_PRESETS[preset];
  const dailyLossPct =
    bybit?.ok && bybit.totalEquity && (bybit.unrealisedPnl || 0) < 0
      ? Math.min(activePreset.maxDaily, (Math.abs(bybit.unrealisedPnl || 0) / bybit.totalEquity) * 100)
      : 0;
  const dailyUsedRatio = Math.min(100, (dailyLossPct / activePreset.softDaily) * 100);

  const chartPositions: ChartPositionOverlay[] = (bybit?.positions || [])
    .filter((p) => p.symbol === market.symbol)
    .map((p, idx) => ({
      id: `${p.symbol}-${idx}`,
      symbol: p.symbol,
      side: p.side,
      entry_price: p.entryPrice,
      sl_price: p.stopLoss,
      tp_price: p.takeProfit,
    }));

  const webhookUrl = `${origin}/api/webhooks/tradingview/${webhookToken}`;

  const navItems: {
    id: NavSection;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
  }[] = [
    {
      id: "dashboard",
      label: "Dashboard",
      icon: LayoutDashboard,
      badge: openCount ? `${openCount} open` : undefined,
    },
    {
      id: "bots",
      label: "Bots & Signals",
      icon: Bot,
      badge: `${activeBotsCount} ON`,
    },
    {
      id: "risk",
      label: "Risk Guard",
      icon: Shield,
      badge: shieldLocked ? "HALT" : undefined,
    },
    { id: "backtest", label: "Backtest", icon: FlaskConical },
    { id: "connections", label: "Brokers & Docker", icon: Link2 },
  ];

  const selectNav = (id: NavSection) => {
    setSection(id);
    setMobileMenuOpen(false);
  };

  const renderSidebar = () => (
    <div className="flex flex-col h-full">
      <div className="h-16 px-5 flex items-center justify-between border-b border-[var(--border)] shrink-0">
        <Link href="/" className="inline-flex items-center">
          <DashPredyLogo variant="full" size="sm" />
        </Link>
        <button
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-[var(--text-muted)]"
          aria-label="Close menu"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 p-3 space-y-1">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = section === item.id;
          return (
            <button
              key={item.id}
              onClick={() => selectNav(item.id)}
              className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-medium transition cursor-pointer ${
                active
                  ? "bg-blue-600 text-white shadow-sm"
                  : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
              }`}
            >
              <span className="flex items-center gap-2.5">
                <Icon className="w-4 h-4" />
                {item.label}
              </span>
              {item.badge && (
                <span
                  className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md ${
                    item.badge === "HALT"
                      ? "bg-rose-500/20 text-rose-500"
                      : active
                      ? "bg-white/20 text-white"
                      : "bg-black/[0.05] dark:bg-white/[0.08]"
                  }`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Bottom Live Account Card */}
      <div className="p-3 border-t border-[var(--border)] shrink-0">
        <button
          onClick={() => selectNav("connections")}
          className="w-full rounded-xl glass-pill p-3 text-left hover:border-blue-500/40 transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold flex items-center gap-1.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  bybit?.ok ? "bg-emerald-500" : "bg-amber-400 animate-pulse"
                }`}
              />
              Bybit Demo
            </span>
            <span className="text-[10px] font-mono text-[var(--text-subtle)]">
              {bybit?.latencyMs ? `${bybit.latencyMs}ms` : "..."}
            </span>
          </div>
          <div className="text-sm font-mono font-bold mt-1 tabular-nums">
            {bybit?.ok ? fmtUsd(bybit.totalEquity) : "Connecting..."}
          </div>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] flex">
      {/* LIQUID GLASS SIDEBAR */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col border-r glass-nav sticky top-0 h-dvh">
        {renderSidebar()}
      </aside>

      {/* MOBILE DRAWER */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[82vw] glass-nav border-r h-full flex flex-col">
            {renderSidebar()}
          </aside>
        </div>
      )}

      {/* MAIN TRADING DESK */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* CLEAN TOP BAR */}
        <header className="sticky top-0 z-30 h-16 border-b glass-nav px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl glass-pill"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="text-base font-bold truncate">
              {navItems.find((n) => n.id === section)?.label}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => selectNav("risk")}
              className={`hidden sm:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                shieldLocked
                  ? "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
                  : "glass-pill text-blue-700 dark:text-sky-300"
              }`}
            >
              {shieldLocked ? <ShieldAlert className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
              <span>{shieldLocked ? "Paused" : `${activePreset.name} Guard`}</span>
            </button>

            <button
              onClick={() => syncRealBybit(false)}
              disabled={syncingBybit}
              className="h-9 px-3 rounded-xl glass-pill text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingBybit ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Sync</span>
            </button>

            <ThemeToggle />

            <button
              onClick={async () => {
                await supabase.auth.signOut();
                router.push("/login");
                router.refresh();
              }}
              className="h-9 px-3 rounded-xl glass-pill text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              title={`Signed in as ${initialEmail}`}
            >
              <span className="max-w-[120px] truncate hidden md:inline">{initialEmail}</span>
              <LogOut className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-5">
          {/* ================= 1. DASHBOARD (PORTFOLIO + CHART + SIGNALS + POSITIONS) ================= */}
          {section === "dashboard" && (
            <>
              {/* Pending Approval Banner (Ask First mode) */}
              {pendingApprovals.length > 0 && (
                <section className="glass-panel rounded-2xl p-4 border-blue-500/40 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-blue-700 dark:text-sky-300">
                    <span className="flex items-center gap-1.5">
                      <Bell className="w-4 h-4" />
                      Pending Trade Approvals ({pendingApprovals.length})
                    </span>
                  </div>
                  {pendingApprovals.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                    >
                      <div className="text-xs">
                        <span className="font-mono font-bold mr-2">{item.symbol}</span>
                        <span
                          className={`font-bold mr-2 ${
                            item.side === "BUY" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                          }`}
                        >
                          {item.side}
                        </span>
                        <span className="text-[var(--text-muted)]">
                          {item.strategy_name} · AI {item.ai_confidence}% · SL {item.sl_price} · TP {item.tp_price}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => decideApproval(item.id, "approve")}
                          className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                        >
                          Approve &amp; Trade
                        </button>
                        <button
                          onClick={() => decideApproval(item.id, "reject")}
                          className="h-8 px-3 rounded-lg glass-pill text-xs font-semibold cursor-pointer"
                        >
                          Dismiss
                        </button>
                      </div>
                    </div>
                  ))}
                </section>
              )}

              {/* 4 CLEAN PORTFOLIO STATS */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Account Equity</div>
                  <div className="text-2xl font-mono font-bold mt-1 tabular-nums">
                    {bybit?.ok ? fmtUsd(bybit.totalEquity) : "—"}
                  </div>
                  <div className="text-[11px] font-mono text-[var(--text-subtle)] mt-0.5">
                    Available USDT: {bybit?.ok ? fmtUsd(bybit.usdtBalance) : "—"}
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Open P&amp;L</div>
                  <div
                    className={`text-2xl font-mono font-bold mt-1 tabular-nums ${
                      (bybit?.unrealisedPnl || 0) >= 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {(bybit?.unrealisedPnl || 0) >= 0 ? "+" : ""}
                    {fmtUsd(bybit?.unrealisedPnl || 0)}
                  </div>
                  <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                    {openCount} open position{openCount === 1 ? "" : "s"}
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Active Bots</div>
                  <div className="text-2xl font-mono font-bold mt-1">
                    {activeBotsCount}{" "}
                    <span className="text-xs font-sans font-normal text-[var(--text-muted)]">
                      of {bots.length} running
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                    {lastScanAt ? `Last scan ${lastScanAt}` : "Scanning..."}
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Daily Risk Buffer</div>
                  <div className="text-2xl font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                    {(100 - dailyUsedRatio).toFixed(0)}% Safe
                  </div>
                  <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                    {dailyLossPct.toFixed(2)}% / {activePreset.softDaily}% ({activePreset.name})
                  </div>
                </div>
              </div>

              {/* MAIN TRADING CANVAS: CHART (8 COLS) + AI SIGNALS / QUICK ORDER (4 COLS) */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-8 glass-panel rounded-2xl overflow-hidden flex flex-col">
                  <div className="px-4 py-2.5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 overflow-x-auto">
                      {MARKETS.slice(0, 7).map((m) => (
                        <button
                          key={m.symbol}
                          onClick={() => {
                            setMarket(m);
                            if (m.symbol.endsWith("USDT")) setExecSymbol(m.symbol);
                          }}
                          className={`px-2.5 py-1 rounded-lg text-xs font-mono font-semibold cursor-pointer transition ${
                            market.symbol === m.symbol
                              ? "bg-blue-600 text-white"
                              : "text-[var(--text-muted)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                          }`}
                        >
                          {m.symbol}
                        </button>
                      ))}
                    </div>
                    <div className="flex items-center gap-1">
                      {(["1", "5", "15", "60", "240"] as TimeframeId[]).map((tf) => (
                        <button
                          key={tf}
                          onClick={() => setTimeframe(tf)}
                          className={`px-2 py-1 rounded-md text-[11px] font-mono cursor-pointer ${
                            timeframe === tf
                              ? "bg-blue-600 text-white font-bold"
                              : "text-[var(--text-muted)]"
                          }`}
                        >
                          {tf === "60" ? "1h" : tf === "240" ? "4h" : `${tf}m`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div className="h-[430px] w-full">
                    <TerminalChart
                      market={market}
                      timeframe={timeframe}
                      positions={chartPositions}
                      onLivePrice={(p) => setLivePrice(p)}
                    />
                  </div>
                </div>

                {/* RIGHT PANEL: AI SIGNALS / QUICK ORDER */}
                <div className="lg:col-span-4 glass-panel rounded-2xl p-4 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)]">
                      <button
                        onClick={() => setSidePanelTab("signals")}
                        className={`h-8 rounded-lg text-xs font-semibold cursor-pointer transition ${
                          sidePanelTab === "signals"
                            ? "bg-blue-600 text-white shadow-sm"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        Live AI Signals
                      </button>
                      <button
                        onClick={() => setSidePanelTab("order")}
                        className={`h-8 rounded-lg text-xs font-semibold cursor-pointer transition ${
                          sidePanelTab === "order"
                            ? "bg-blue-600 text-white shadow-sm"
                            : "text-[var(--text-muted)]"
                        }`}
                      >
                        Quick Order
                      </button>
                    </div>

                    {sidePanelTab === "signals" ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <span className="text-xs text-[var(--text-muted)]">Top live market reads</span>
                          <button
                            onClick={() => runLiveScan(false)}
                            disabled={scanning}
                            className="text-xs font-semibold text-blue-600 dark:text-sky-400 inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Radar className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
                            {scanning ? "Scanning..." : "Scan"}
                          </button>
                        </div>

                        <div className="space-y-2 max-h-[345px] overflow-y-auto pr-0.5">
                          {scanSignals.slice(0, 5).map((sig) => (
                            <div
                              key={sig.symbol}
                              className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3 space-y-1.5"
                            >
                              <div className="flex items-center justify-between">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-mono font-bold text-xs">{sig.symbol}</span>
                                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-muted)]">
                                    {sig.regime}
                                  </span>
                                </div>
                                <span
                                  className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                                    sig.verdict === "APPROVED"
                                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                      : sig.verdict === "WATCHING"
                                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                      : "bg-slate-500/10 text-[var(--text-muted)]"
                                  }`}
                                >
                                  {sig.aiConfidence}% · {sig.verdict}
                                </span>
                              </div>
                              <p className="text-[11px] text-[var(--text-muted)] leading-snug">
                                {sig.reason}
                              </p>
                              {sig.side !== "NEUTRAL" && sig.canExecuteOnBybit && (
                                <div className="flex items-center gap-1.5 pt-1">
                                  <button
                                    onClick={() => queueApproval(sig)}
                                    className="flex-1 h-7 rounded-lg glass-pill text-[11px] font-semibold cursor-pointer"
                                  >
                                    Ask First
                                  </button>
                                  <button
                                    disabled={executingSymbol === sig.symbol || shieldLocked}
                                    onClick={() =>
                                      executeBybitOrder({
                                        symbol: sig.symbol,
                                        side: sig.side === "SELL" ? "SELL" : "BUY",
                                        fromScanner: true,
                                      })
                                    }
                                    className="flex-1 h-7 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-40"
                                  >
                                    {executingSymbol === sig.symbol ? "..." : `Trade ${sig.side}`}
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-3.5 pt-1">
                        <div>
                          <label className="text-[11px] font-semibold text-[var(--text-muted)] block mb-1">
                            Pair
                          </label>
                          <select
                            value={execSymbol}
                            onChange={(e) => {
                              setExecSymbol(e.target.value);
                              const found = MARKETS.find((m) => m.symbol === e.target.value);
                              if (found) setMarket(found);
                            }}
                            className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono"
                          >
                            <option value="BTCUSDT">BTCUSDT</option>
                            <option value="ETHUSDT">ETHUSDT</option>
                            <option value="SOLUSDT">SOLUSDT</option>
                            <option value="BNBUSDT">BNBUSDT</option>
                            <option value="XAUTUSDT">XAUTUSDT (Gold)</option>
                          </select>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <button
                            onClick={() => setExecSide("BUY")}
                            className={`h-10 rounded-xl text-xs font-bold cursor-pointer ${
                              execSide === "BUY"
                                ? "bg-emerald-600 text-white"
                                : "bg-[var(--input-bg)] border border-[var(--border)]"
                            }`}
                          >
                            BUY / LONG
                          </button>
                          <button
                            onClick={() => setExecSide("SELL")}
                            className={`h-10 rounded-xl text-xs font-bold cursor-pointer ${
                              execSide === "SELL"
                                ? "bg-rose-600 text-white"
                                : "bg-[var(--input-bg)] border border-[var(--border)]"
                            }`}
                          >
                            SELL / SHORT
                          </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <label className="text-[11px] font-semibold text-[var(--text-muted)] block mb-1">
                              Risk
                            </label>
                            <select
                              value={execRiskPct}
                              onChange={(e) => setExecRiskPct(Number(e.target.value))}
                              className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono"
                            >
                              <option value={0.25}>0.25%</option>
                              <option value={0.5}>0.50%</option>
                              <option value={1.0}>1.00%</option>
                            </select>
                          </div>
                          <div>
                            <label className="text-[11px] font-semibold text-[var(--text-muted)] block mb-1">
                              Target R:R
                            </label>
                            <select
                              value={execRR}
                              onChange={(e) => setExecRR(Number(e.target.value))}
                              className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono"
                            >
                              <option value={2.0}>2.0R</option>
                              <option value={2.5}>2.5R</option>
                              <option value={3.0}>3.0R</option>
                            </select>
                          </div>
                        </div>

                        <div className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3 text-xs space-y-1">
                          <div className="flex justify-between">
                            <span className="text-[var(--text-muted)]">Live Price</span>
                            <span className="font-mono font-semibold">
                              {livePrice ? livePrice.toFixed(market.decimals) : "—"}
                            </span>
                          </div>
                          <div className="flex justify-between">
                            <span className="text-[var(--text-muted)]">Stop Loss &amp; Take Profit</span>
                            <span className="font-mono text-emerald-600 dark:text-emerald-400">Automatic</span>
                          </div>
                        </div>

                        <button
                          disabled={executing || shieldLocked}
                          onClick={() => executeBybitOrder({ symbol: execSymbol, side: execSide })}
                          className={`w-full h-11 rounded-xl font-bold text-xs uppercase cursor-pointer disabled:opacity-50 ${
                            execSide === "BUY"
                              ? "bg-emerald-600 hover:bg-emerald-500 text-white"
                              : "bg-rose-600 hover:bg-rose-500 text-white"
                          }`}
                        >
                          {executing ? "Placing Order..." : `Place ${execSide} on Bybit Demo`}
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* OPEN POSITIONS TABLE */}
              <section className="glass-panel rounded-2xl overflow-hidden">
                <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
                  <h2 className="text-sm font-bold">Open Positions ({openCount})</h2>
                  <button
                    onClick={() => syncRealBybit(false)}
                    className="text-xs font-semibold text-blue-600 dark:text-sky-400 cursor-pointer"
                  >
                    Refresh
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs font-mono tabular-nums">
                    <thead className="text-[10px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)]">
                      <tr>
                        <th className="text-left px-5 py-3">Symbol</th>
                        <th className="text-left px-4 py-3">Side</th>
                        <th className="text-right px-4 py-3">Size</th>
                        <th className="text-right px-4 py-3">Entry</th>
                        <th className="text-right px-4 py-3">Mark</th>
                        <th className="text-right px-4 py-3">SL / TP</th>
                        <th className="text-right px-4 py-3">P&amp;L</th>
                        <th className="text-right px-5 py-3">Manage</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {!bybit?.positions?.length ? (
                        <tr>
                          <td colSpan={8} className="px-5 py-7 text-center font-sans text-xs text-[var(--text-muted)]">
                            No open positions on Bybit Demo right now.
                          </td>
                        </tr>
                      ) : (
                        bybit.positions.map((p) => (
                          <tr key={`${p.symbol}-${p.side}`}>
                            <td className="px-5 py-3.5 font-bold">{p.symbol}</td>
                            <td
                              className={`px-4 py-3.5 font-bold ${
                                p.side === "BUY" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                              }`}
                            >
                              {p.side}
                            </td>
                            <td className="px-4 py-3.5 text-right">{p.size}</td>
                            <td className="px-4 py-3.5 text-right">{p.entryPrice}</td>
                            <td className="px-4 py-3.5 text-right">{p.markPrice}</td>
                            <td className="px-4 py-3.5 text-right">
                              <span className="text-rose-600 dark:text-rose-400">{p.stopLoss || "—"}</span>
                              {" / "}
                              <span className="text-emerald-600 dark:text-emerald-400">{p.takeProfit || "—"}</span>
                            </td>
                            <td
                              className={`px-4 py-3.5 text-right font-bold ${
                                p.unrealisedPnl >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                              }`}
                            >
                              {p.unrealisedPnl >= 0 ? "+" : ""}
                              {fmtUsd(p.unrealisedPnl)}
                            </td>
                            <td className="px-5 py-3.5 text-right space-x-2">
                              <button
                                onClick={() => moveBybitBreakeven(p)}
                                className="px-2.5 py-1 rounded-lg glass-pill text-[11px] font-sans font-semibold cursor-pointer"
                              >
                                Move SL to Entry
                              </button>
                              <button
                                onClick={() => closeBybitPos(p)}
                                className="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-sans font-semibold cursor-pointer"
                              >
                                Close
                              </button>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}

          {/* ================= 2. BOTS & SIGNALS ================= */}
          {section === "bots" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold">Your AI Trading Bots</h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    Choose whether each bot trades automatically, asks for your approval first, or sends alerts only.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setAutoScan((v) => !v)}
                    className={`h-9 px-3 rounded-xl text-xs font-semibold border cursor-pointer ${
                      autoScan ? "bg-blue-600/15 border-blue-500/40 text-blue-700 dark:text-sky-300" : "glass-pill"
                    }`}
                  >
                    Auto-Scan (60s): {autoScan ? "ON" : "OFF"}
                  </button>
                  <button
                    onClick={() => runLiveScan(false)}
                    disabled={scanning}
                    className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Radar className={`w-4 h-4 ${scanning ? "animate-spin" : ""}`} />
                    {scanning ? "Scanning..." : "Scan Markets"}
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {bots.map((bot) => (
                  <div key={bot.id} className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4">
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold">{bot.name}</h3>
                          <p className="text-xs text-[var(--text-muted)] mt-1">{bot.subtitle}</p>
                        </div>
                        <button
                          onClick={() =>
                            setBots((prev) =>
                              prev.map((x) => (x.id === bot.id ? { ...x, enabled: !x.enabled } : x))
                            )
                          }
                          className={`relative w-11 h-6 rounded-full transition cursor-pointer shrink-0 ${
                            bot.enabled ? "bg-blue-600" : "bg-slate-400/40"
                          }`}
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                              bot.enabled ? "translate-x-5" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </div>
                      <select
                        value={bot.dispatchMode}
                        onChange={(e) => {
                          const val = e.target.value as DispatchMode;
                          setBots((prev) =>
                            prev.map((x) => (x.id === bot.id ? { ...x, dispatchMode: val } : x))
                          );
                          toast.success(`${bot.name} updated`);
                        }}
                        className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-medium"
                      >
                        <option value="auto">Auto-Trade (Execute Automatically)</option>
                        <option value="approve">Ask First (One-Tap Approval)</option>
                        <option value="notify_only">Alerts Only</option>
                      </select>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)] pt-2 border-t border-[var(--border)] flex justify-between">
                      <span>{bot.venue}</span>
                      <span>Risk {bot.riskPct}%</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Add Your Own Strategy */}
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <Plus className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    Add Custom Strategy ({STRATEGY_CATALOG.length} Built-In Available)
                  </h3>
                </div>
                <form onSubmit={saveCustomStrategy} className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
                  <input
                    required
                    value={csName}
                    onChange={(e) => setCsName(e.target.value)}
                    placeholder="Strategy Name (e.g. London Gold Sweep)"
                    className="lg:col-span-3 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs"
                  />
                  <input
                    required
                    value={csPrompt}
                    onChange={(e) => setCsPrompt(e.target.value)}
                    placeholder="Describe your entry rule in plain English (e.g. liquidity sweep at London open with 4h uptrend)"
                    className="lg:col-span-5 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs"
                  />
                  <select
                    value={csTimeframe}
                    onChange={(e) => setCsTimeframe(e.target.value)}
                    className="lg:col-span-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 py-2 text-xs font-mono"
                  >
                    <option value="5m">5m</option>
                    <option value="15m">15m</option>
                    <option value="1h">1h</option>
                    <option value="4h">4h</option>
                  </select>
                  <select
                    value={csDispatch}
                    onChange={(e) => setCsDispatch(e.target.value as DispatchMode)}
                    className="lg:col-span-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 py-2 text-xs"
                  >
                    <option value="approve">Ask</option>
                    <option value="auto">Auto</option>
                  </select>
                  <button
                    type="submit"
                    disabled={csSaving}
                    className="lg:col-span-2 h-9 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                  >
                    {csSaving ? "Saving..." : "Save Strategy"}
                  </button>
                </form>
                {customStrategies.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {customStrategies.map((cs) => (
                      <div key={cs.id} className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3">
                        <div className="text-xs font-bold flex justify-between">
                          <span>{cs.name}</span>
                          <span className="font-mono text-[10px] text-blue-600 dark:text-sky-400">
                            {cs.timeframe} · {cs.dispatch_mode}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)] mt-1">
                          {cs.rule_spec?.humanSummary || cs.description_prompt}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Full Live Market Scanner */}
              <section className="glass-panel rounded-2xl overflow-hidden">
                <div className="p-4 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-bold">
                    <Sparkles className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    Live Market Scanner
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={scanTf}
                      onChange={(e) => setScanTf(e.target.value as "5" | "15" | "60" | "240")}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-1.5 text-xs font-mono"
                    >
                      <option value="5">5m</option>
                      <option value="15">15m</option>
                      <option value="60">1h</option>
                      <option value="240">4h</option>
                    </select>
                    <select
                      value={scanAiMode}
                      onChange={(e) => setScanAiMode(e.target.value as "a_plus" | "moderate" | "off")}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-1.5 text-xs"
                    >
                      <option value="a_plus">Strict A+ (≥76%)</option>
                      <option value="moderate">Balanced (≥65%)</option>
                      <option value="off">All Setups (≥52%)</option>
                    </select>
                  </div>
                </div>
                <div className="divide-y divide-[var(--border)]">
                  {scanSignals.map((sig) => (
                    <div key={sig.symbol} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-sm">{sig.symbol}</span>
                          <span className="font-mono text-xs text-[var(--text-muted)]">
                            {sig.price.toFixed(sig.decimals)}
                          </span>
                          <span className="text-[11px] px-2 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]">
                            {sig.regime}
                          </span>
                          {sig.side !== "NEUTRAL" && (
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-mono font-bold ${
                                sig.side === "BUY" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"
                              }`}
                            >
                              {sig.side === "BUY" ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                              {sig.side} · {sig.setup}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--text-muted)]">{sig.reason}</p>
                      </div>
                      <div className="flex items-center gap-2.5 shrink-0">
                        <span className="text-xs font-mono font-bold w-12 text-right">{sig.aiConfidence}%</span>
                        {sig.side !== "NEUTRAL" && (
                          <button
                            onClick={() => queueApproval(sig)}
                            className="h-8 px-3 rounded-lg glass-pill text-xs font-semibold cursor-pointer"
                          >
                            Ask First
                          </button>
                        )}
                        {sig.canExecuteOnBybit && (
                          <button
                            disabled={executingSymbol === sig.symbol || sig.side === "NEUTRAL" || shieldLocked}
                            onClick={() =>
                              executeBybitOrder({
                                symbol: sig.symbol,
                                side: sig.side === "SELL" ? "SELL" : "BUY",
                                fromScanner: true,
                              })
                            }
                            className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Play className="w-3 h-3" /> Trade
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* ================= 3. RISK GUARD ================= */}
          {section === "risk" && (
            <div className="space-y-5 max-w-4xl">
              <section className="glass-panel rounded-2xl p-6 space-y-4">
                <h2 className="text-base font-bold">Prop-Firm &amp; Drawdown Rules</h2>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {(Object.keys(PROP_PRESETS) as (keyof typeof PROP_PRESETS)[]).map((key) => {
                    const p = PROP_PRESETS[key];
                    const active = preset === key;
                    return (
                      <button
                        key={key}
                        onClick={() => {
                          setPreset(key);
                          toast.success(`Switched rules to ${p.name}`);
                        }}
                        className={`rounded-xl p-4 text-left border transition cursor-pointer ${
                          active
                            ? "bg-blue-600/10 border-blue-600 dark:border-sky-400"
                            : "bg-[var(--input-bg)] border-[var(--border)]"
                        }`}
                      >
                        <div className="text-sm font-bold flex items-center justify-between">
                          {p.name}
                          {active && <Check className="w-4 h-4 text-blue-600 dark:text-sky-400" />}
                        </div>
                        <div className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 mt-1">
                          Daily: {p.softDaily}% / {p.maxDaily}%
                        </div>
                        <div className="text-[11px] font-mono text-[var(--text-muted)]">
                          Max: {p.softTotal}% / {p.maxTotal}%
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {[
                    { label: "Automatic Hard Stop Loss", on: hardSlOnly, toggle: () => setHardSlOnly((v) => !v) },
                    { label: "Auto Break-Even at +1.5R", on: autoBreakeven, toggle: () => setAutoBreakeven((v) => !v) },
                    { label: "Pause Around High-Impact News", on: newsGuard, toggle: () => setNewsGuard((v) => !v) },
                  ].map((r) => (
                    <div
                      key={r.label}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-4 flex items-center justify-between"
                    >
                      <span className="text-xs font-semibold">{r.label}</span>
                      <button
                        onClick={r.toggle}
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg cursor-pointer ${
                          r.on ? "bg-blue-600 text-white" : "bg-slate-500/15 text-[var(--text-muted)]"
                        }`}
                      >
                        {r.on ? "ON" : "OFF"}
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="glass-panel rounded-2xl p-6 border-rose-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-bold text-rose-600 dark:text-rose-400 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4" /> Close All Positions &amp; Pause Bots
                  </h3>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    Immediately closes every open Bybit Demo trade and pauses all bots until you unlock.
                  </p>
                </div>
                <div className="w-full sm:w-64 shrink-0">
                  {shieldLocked ? (
                    <button
                      onClick={() => {
                        setShieldLocked(false);
                        toast.success("Risk Guard unlocked");
                      }}
                      className="w-full h-10 rounded-xl bg-blue-600 text-white font-bold text-xs uppercase cursor-pointer"
                    >
                      Unlock Risk Guard
                    </button>
                  ) : (
                    <HoldKillSwitch onConfirm={triggerKillSwitch} />
                  )}
                </div>
              </section>
            </div>
          )}

          {/* ================= 4. BACKTEST ================= */}
          {section === "backtest" && (
            <div className="space-y-5">
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <h2 className="text-base font-bold">Strategy Backtester (1,000 Live Candles)</h2>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-center">
                  <select
                    value={btSymbol}
                    onChange={(e) => setBtSymbol(e.target.value)}
                    className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                  >
                    {MARKETS.map((m) => (
                      <option key={m.symbol} value={m.symbol}>
                        {m.symbol} — {m.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={btStrategy}
                    onChange={(e) => setBtStrategy(e.target.value)}
                    className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs"
                  >
                    <option value="all">All Strategies Combined</option>
                    <option value="vol_squeeze_breakout">Vol Squeeze Breakout</option>
                    <option value="trend_pullback">EMA20 Trend Pullback</option>
                    <option value="smc_sweep">SMC Liquidity Sweep</option>
                  </select>
                  <select
                    value={btAiMode}
                    onChange={(e) => setBtAiMode(e.target.value)}
                    className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs"
                  >
                    <option value="a_plus">AI A+ Filter (Top 10%)</option>
                    <option value="moderate">AI Balanced</option>
                    <option value="off">Unfiltered Rules</option>
                  </select>
                  <button
                    onClick={runLiveBacktest}
                    disabled={btLoading}
                    className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {btLoading ? "Running..." : "Run Backtest"}
                  </button>
                </div>
              </section>

              {btResult && (
                <section className="glass-panel rounded-2xl p-5 space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
                    <div className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Net Return</div>
                      <div className="text-xl font-bold mt-1">{btResult.returnPct}%</div>
                    </div>
                    <div className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Profit Factor</div>
                      <div className="text-xl font-bold mt-1">{btResult.profitFactor}</div>
                    </div>
                    <div className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Max Drawdown</div>
                      <div className="text-xl font-bold mt-1">{btResult.maxDdPct}%</div>
                    </div>
                    <div className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Prop Verdict</div>
                      <div className="text-xs font-bold mt-2 text-emerald-600 dark:text-emerald-400">
                        {btResult.propStatus}
                      </div>
                    </div>
                  </div>
                  <EquityChart
                    equityCurve={btResult.equityCurve}
                    drawdownCurve={btResult.drawdownCurve}
                    initialBalance={btResult.initialBalance}
                  />
                </section>
              )}
            </div>
          )}

          {/* ================= 5. BROKERS & LOCAL 24/7 DOCKER ENGINE ================= */}
          {section === "connections" && (
            <div className="space-y-5">
              {/* LOCAL 24/7 DOCKER ENGINE CARD (ZERO MONTHLY VPS!) */}
              <section className="glass-panel rounded-2xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold flex items-center gap-2">
                      <Server className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                      Local 24/7 Docker Engine (Runs on Your Mac — Zero VPS Cost)
                    </h2>
                    <p className="text-xs text-[var(--text-muted)] mt-1">
                      Runs your real Python LightGBM models continuously on your laptop in Docker, executes approved setups on Bybit/MT5, and retrains models on demand.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-xl bg-slate-900 text-slate-100 p-4 font-mono text-xs space-y-2">
                    <div className="text-[10px] uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5" /> 1-Command Start (Auto-Opens Docker Desktop)
                    </div>
                    <div className="select-all">./scripts/start_docker_engine.sh</div>
                    <div className="text-slate-400 text-[11px]">
                      Logs: docker logs -f dashpredy-engine · Stop: docker compose stop dashpredy-engine
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-900 text-slate-100 p-4 font-mono text-xs space-y-2">
                    <div className="text-[10px] uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5" /> Retrain AI Models on Fresh Market Data
                    </div>
                    <div className="select-all">
                      docker compose --profile train run --rm dashpredy-trainer
                    </div>
                    <div className="text-slate-400 text-[11px]">
                      Runs purged walk-forward across all 12 strategies and updates models/registry.json.
                    </div>
                  </div>
                </div>
              </section>

              {/* BYBIT + MT5 + TRADINGVIEW + TELEGRAM */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <section className="glass-panel rounded-2xl p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-base font-bold">MetaTrader 5 Bridge (FTMO / Exness / FundedNext)</h3>
                    <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-blue-600/10 text-blue-700 dark:text-sky-300">
                      No Password Needed
                    </span>
                  </div>
                  <ol className="text-xs text-[var(--text-muted)] space-y-2 list-decimal pl-4">
                    <li>Download <code className="font-mono text-blue-600 dark:text-sky-400">DashPredyBridge.mq5</code> into your MT5 <code className="font-mono">MQL5/Experts/</code> folder.</li>
                    <li>In MT5 open <strong>Tools → Options → Expert Advisors</strong>, check <em>Allow WebRequest</em>, and add <code className="font-mono">https://dashpredy-app.vercel.app</code>.</li>
                    <li>Attach to any single chart — MT5 executes signals across all pairs automatically.</li>
                  </ol>
                  <a
                    href="/api/ea/download?token=dashpredy-mt5-bridge"
                    className="h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs inline-flex items-center justify-center gap-2 transition w-full"
                  >
                    <Download className="w-4 h-4" />
                    Download DashPredyBridge.mq5
                  </a>
                </section>

                <section className="glass-panel rounded-2xl p-6 space-y-4">
                  <h3 className="text-base font-bold flex items-center gap-2">
                    <Webhook className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    TradingView Alerts &amp; Telegram
                  </h3>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={webhookUrl}
                      className="flex-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono text-blue-700 dark:text-sky-300"
                    />
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(webhookUrl);
                        toast.success("Alert URL copied");
                      }}
                      className="px-3 rounded-xl glass-pill text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy
                    </button>
                  </div>
                  <div className="flex gap-2 pt-1">
                    <input
                      value={telegramChatId}
                      onChange={(e) => setTelegramChatId(e.target.value)}
                      placeholder="Your Telegram Chat ID for instant fill alerts"
                      className="flex-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono"
                    />
                    <button
                      onClick={() => {
                        if (!telegramChatId.trim()) return toast.error("Enter your Telegram Chat ID");
                        setTelegramSaved(true);
                        toast.success("Telegram alerts saved");
                      }}
                      className="px-4 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
                    >
                      {telegramSaved ? "Saved ✓" : "Save"}
                    </button>
                  </div>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
