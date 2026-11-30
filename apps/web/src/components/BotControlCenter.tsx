"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Bell,
  Bot,
  CandlestickChart,
  Check,
  CheckCircle2,
  Copy,
  CreditCard,
  Download,
  FlaskConical,
  LayoutDashboard,
  Link2,
  LogIn,
  LogOut,
  Menu,
  Play,
  Radar,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Webhook,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { MARKETS, MarketInstrument, TimeframeId } from "@/lib/markets";
import type { ChartPositionOverlay } from "./TerminalChart";
import type { AiScanSignal } from "@/app/api/ai/scan/route";
import AuthModal from "./AuthModal";
import HoldKillSwitch from "./HoldKillSwitch";

const TerminalChart = dynamic(() => import("./TerminalChart"), { ssr: false });
const EquityChart = dynamic(() => import("./EquityChart"), { ssr: false });

type NavSection =
  | "overview"
  | "bots"
  | "accounts"
  | "shield"
  | "market"
  | "lab"
  | "billing";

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
  strategyLabel: string;
  riskPct: number;
  aiMode: "a_plus" | "moderate" | "off";
  enabled: boolean;
  accent: "emerald" | "sky" | "amber";
}

interface BacktestResult {
  symbol: string;
  source: string;
  barsCount: number;
  initialBalance: number;
  finalBalance: number;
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
    name: "Crypto Momentum AI",
    subtitle: "Scans BTC, ETH & SOL perpetuals for squeeze breakouts and pullbacks.",
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    venue: "Bybit Demo V5",
    strategyLabel: "Squeeze + EMA20 Pullback",
    riskPct: 0.5,
    aiMode: "a_plus",
    enabled: true,
    accent: "emerald",
  },
  {
    id: "gold-prop-safe",
    name: "Gold & FX Prop-Safe Bot",
    subtitle: "SMC liquidity sweeps on Gold & EURUSD sized strictly for prop challenges.",
    symbols: ["XAUTUSDT", "XAUUSD", "EURUSD"],
    venue: "Bybit / MT5 Bridge",
    strategyLabel: "SMC Liquidity Sweep",
    riskPct: 0.5,
    aiMode: "a_plus",
    enabled: true,
    accent: "sky",
  },
  {
    id: "tv-signal-router",
    name: "TradingView Signal Bot",
    subtitle: "Receives your TradingView alerts, applies AI & Prop Shield, and executes.",
    symbols: ["Any TV Alert"],
    venue: "Bybit Demo + MT5",
    strategyLabel: "Webhook Automation",
    riskPct: 0.5,
    aiMode: "moderate",
    enabled: false,
    accent: "amber",
  },
];

const PROP_PRESETS: Record<
  string,
  { name: string; softDaily: number; maxDaily: number; softTotal: number; maxTotal: number; note: string }
> = {
  FTMO: {
    name: "FTMO",
    softDaily: 3.5,
    maxDaily: 5.0,
    softTotal: 7.5,
    maxTotal: 10.0,
    note: "Standard 2-step challenge rules with 1.5% safety buffer.",
  },
  FundedNext: {
    name: "FundedNext",
    softDaily: 3.5,
    maxDaily: 5.0,
    softTotal: 7.5,
    maxTotal: 10.0,
    note: "Balance-based daily loss protection + mandatory hard SL.",
  },
  The5ers: {
    name: "The5ers",
    softDaily: 3.2,
    maxDaily: 4.0,
    softTotal: 6.5,
    maxTotal: 8.0,
    note: "Tighter intraday halt calibrated for High Stakes accounts.",
  },
  Personal: {
    name: "Personal Account",
    softDaily: 4.0,
    maxDaily: 6.0,
    softTotal: 12.0,
    maxTotal: 15.0,
    note: "Flexible drawdown cap for personal Bybit or Exness capital.",
  },
};

const NAV_META: Record<NavSection, { title: string; subtitle: string }> = {
  overview: {
    title: "Overview",
    subtitle: "See how your markets, AI bots, risk shield, and broker accounts connect in real time.",
  },
  bots: {
    title: "AI Bots",
    subtitle: "Activate automated strategies and scan live markets with the AI Meta-Filter.",
  },
  accounts: {
    title: "Connected Accounts",
    subtitle: "Link Bybit, MetaTrader 5 prop-firm accounts, and TradingView alerts without sharing funds.",
  },
  shield: {
    title: "Prop-Firm Risk Shield",
    subtitle: "Automatic daily drawdown halts, mandatory stop-losses, and emergency flatten controls.",
  },
  market: {
    title: "Live Market & Trades",
    subtitle: "Inspect live streaming charts, manage real open Bybit positions, or test a manual order.",
  },
  lab: {
    title: "Strategy Lab",
    subtitle: "Stress-test strategies on 1,000 real live candles before deploying capital.",
  },
  billing: {
    title: "Plan & Alerts",
    subtitle: "Manage your DashPredy SaaS tier, workspace sign-in, and Telegram notifications.",
  },
};

function fmtUsd(n: number | undefined | null) {
  const v = Number(n || 0);
  return v.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function BotControlCenter() {
  const supabase = useMemo(() => createClient(), []);

  // Navigation & Auth
  const [section, setSection] = useState<NavSection>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [user, setUser] = useState<{ id: string; email: string } | null>(null);
  const [webhookToken, setWebhookToken] = useState("sign-in-to-generate");
  const [origin, setOrigin] = useState("https://dashpredy-app.vercel.app");

  // Live Bybit Demo Account State
  const [bybit, setBybit] = useState<BybitSyncState | null>(null);
  const [syncingBybit, setSyncingBybit] = useState(false);

  // Bot Fleet & Live AI Scanner State
  const [bots, setBots] = useState<ManagedBot[]>(INITIAL_BOTS);
  const [scanSignals, setScanSignals] = useState<AiScanSignal[]>([]);
  const [scanning, setScanning] = useState(false);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [scanLatencyMs, setScanLatencyMs] = useState<number | null>(null);
  const [scanTf, setScanTf] = useState<"15" | "60">("15");
  const [scanAiMode, setScanAiMode] = useState<"a_plus" | "moderate" | "off">("a_plus");
  const [autoScan, setAutoScan] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);

  // Prop Shield State
  const [preset, setPreset] = useState<keyof typeof PROP_PRESETS>("FTMO");
  const [shieldLocked, setShieldLocked] = useState(false);
  const [hardSlOnly, setHardSlOnly] = useState(true);
  const [autoBreakeven, setAutoBreakeven] = useState(true);
  const [newsGuard, setNewsGuard] = useState(true);

  // Live Market & Manual Test Ticket State
  const [market, setMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrice, setLivePrice] = useState<number>(0);
  const [execSymbol, setExecSymbol] = useState("BTCUSDT");
  const [execSide, setExecSide] = useState<"BUY" | "SELL">("BUY");
  const [execRiskPct, setExecRiskPct] = useState(0.5);
  const [execRR, setExecRR] = useState(2.5);
  const [executing, setExecuting] = useState(false);
  const [hasExecutedDemoTrade, setHasExecutedDemoTrade] = useState(false);

  // TradingView Test State
  const [tvTestLoading, setTvTestLoading] = useState(false);
  const [tvTestResult, setTvTestResult] = useState<string | null>(null);

  // Backtest Lab State
  const [btSymbol, setBtSymbol] = useState("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState("all");
  const [btAiMode, setBtAiMode] = useState("a_plus");
  const [btLoading, setBtLoading] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  // Custom Bybit Keys Drawer (for SaaS users)
  const [showCustomBybit, setShowCustomBybit] = useState(false);
  const [customApiKey, setCustomApiKey] = useState("");
  const [customApiSecret, setCustomApiSecret] = useState("");

  // Telegram Alerts Input
  const [telegramChatId, setTelegramChatId] = useState("");
  const [telegramSaved, setTelegramSaved] = useState(false);

  const initialScanDoneRef = useRef(false);

  useEffect(() => {
    if (typeof window !== "undefined") setOrigin(window.location.origin);
  }, []);

  // 1. Live Bybit V5 Demo Sync
  const syncRealBybit = useCallback(async (silent = false) => {
    setSyncingBybit(true);
    try {
      const res = await fetch("/api/bybit/sync", { cache: "no-store" });
      const data: BybitSyncState = await res.json();
      setBybit(data);
      if (data.ok && (data.positions?.length || 0) > 0) {
        setHasExecutedDemoTrade(true);
      }
      if (!data.ok && !silent) {
        toast.error(data.error || "Bybit Demo sync failed");
      }
    } catch {
      if (!silent) toast.error("Network error syncing Bybit Demo");
    } finally {
      setSyncingBybit(false);
    }
  }, []);

  // 2. Live AI Market Scanner
  const runLiveAiScan = useCallback(
    async (silent = false) => {
      setScanning(true);
      try {
        const res = await fetch("/api/ai/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XAUTUSDT", "XAUUSD", "EURUSD"],
            timeframe: scanTf,
            aiMode: scanAiMode,
            targetRR: execRR,
          }),
        });
        const data = await res.json();
        if (!data.ok) {
          if (!silent) toast.error(data.error || "AI scan failed");
          return;
        }
        setScanSignals(data.signals || []);
        setLastScanAt(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
        setScanLatencyMs(data.latencyMs || null);
        if (!silent) {
          toast.success(
            `Scanned ${data.signals?.length || 0} live markets in ${data.latencyMs}ms · ${data.approvedCount} approved`
          );
        }
      } catch {
        if (!silent) toast.error("Network error running AI market scan");
      } finally {
        setScanning(false);
      }
    },
    [scanTf, scanAiMode, execRR]
  );

  // Sync Bybit + run one live AI scan on mount
  useEffect(() => {
    syncRealBybit(true);
    const id = setInterval(() => syncRealBybit(true), 20000);
    return () => clearInterval(id);
  }, [syncRealBybit]);

  useEffect(() => {
    if (!initialScanDoneRef.current) {
      initialScanDoneRef.current = true;
      runLiveAiScan(true);
    }
  }, [runLiveAiScan]);

  // Optional 60s Auto-Scan when toggled on in AI Bots
  useEffect(() => {
    if (!autoScan || shieldLocked) return;
    const id = setInterval(() => runLiveAiScan(true), 60000);
    return () => clearInterval(id);
  }, [autoScan, shieldLocked, runLiveAiScan]);

  // 3. Load Supabase Auth session & user's webhook token
  const loadWorkspace = useCallback(async () => {
    const {
      data: { user: authUser },
    } = await supabase.auth.getUser();
    if (!authUser) {
      setUser(null);
      return;
    }
    setUser({ id: authUser.id, email: authUser.email || "" });
    const { data: wh } = await supabase
      .from("webhook_endpoints")
      .select("endpoint_token")
      .eq("user_id", authUser.id)
      .limit(1)
      .maybeSingle();
    if (wh?.endpoint_token) setWebhookToken(wh.endpoint_token);
  }, [supabase]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  // 4. Execute Real Bybit Demo Order (from either AI Scanner or Manual Test Ticket)
  const executeBybitOrder = async (opts: {
    symbol: string;
    side: "BUY" | "SELL";
    riskPct?: number;
    rr?: number;
    fromScanner?: boolean;
  }) => {
    if (shieldLocked) {
      toast.error("Prop Shield Kill-Switch is locked. Unlock it in Risk Shield first.");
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
        toast.error(data.error || "Bybit rejected the order");
        return;
      }
      setHasExecutedDemoTrade(true);
      toast.success(
        `Filled on Bybit Demo (${data.latencyMs}ms): ${data.side} ${data.qty} ${data.symbol} · SL ${data.stopLoss} · TP ${data.takeProfit}`
      );
      setTimeout(() => syncRealBybit(true), 700);
    } catch {
      toast.error("Failed to reach Bybit Demo execution route");
    } finally {
      setExecuting(false);
      setExecutingSymbol(null);
    }
  };

  // 5. Move real Bybit SL to Breakeven
  const moveBybitBreakeven = async (pos: BybitPosition) => {
    try {
      const res = await fetch("/api/bybit/breakeven", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: pos.symbol, entryPrice: pos.entryPrice }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Could not move SL to breakeven");
        return;
      }
      toast.success(`${pos.symbol} stop-loss moved to Breakeven (${pos.entryPrice}) on Bybit`);
      syncRealBybit(true);
    } catch {
      toast.error("Breakeven request failed");
    }
  };

  // 6. Close single real Bybit position
  const closeRealBybitPos = async (pos: BybitPosition) => {
    try {
      const res = await fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: pos.symbol }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Close failed");
        return;
      }
      toast.success(`Closed ${pos.symbol} on Bybit Demo`);
      setTimeout(() => syncRealBybit(true), 600);
    } catch {
      toast.error("Network error closing position");
    }
  };

  // 7. Emergency Flatten All Kill-Switch
  const triggerRealKillSwitch = async () => {
    setShieldLocked(true);
    setBots((prev) => prev.map((b) => ({ ...b, enabled: false })));
    try {
      const res = await fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ flattenAll: true }),
      });
      const data = await res.json();
      toast.error(
        `KILL-SWITCH TRIGGERED · ${data.closedCount || 0} Bybit position(s) flattened · All AI Bots halted.`
      );
      setTimeout(() => syncRealBybit(true), 700);
    } catch {
      toast.error("Kill-Switch engaged locally (bots halted).");
    }
  };

  // 8. Run Live Backtest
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
      if (!data.ok) {
        toast.error(data.error || "Backtest failed");
        return;
      }
      setBtResult(data);
      toast.success(`Simulated ${data.totalTrades} trades across ${data.barsCount} live candles`);
    } catch {
      toast.error("Backtest network error");
    } finally {
      setBtLoading(false);
    }
  };

  // 9. Send TradingView Test Webhook
  const sendTvTestAlert = async () => {
    if (!user || webhookToken === "sign-in-to-generate") {
      setAuthOpen(true);
      toast.info("Sign in first to generate your private TradingView webhook URL.");
      return;
    }
    setTvTestLoading(true);
    setTvTestResult(null);
    try {
      const res = await fetch(`/api/webhooks/tradingview/${webhookToken}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: "BTCUSDT",
          side: "BUY",
          price: livePrice || 60000,
          strategy: "tv_alert",
          execute_on_bybit: false,
        }),
      });
      const data = await res.json();
      setTvTestResult(JSON.stringify(data, null, 2));
      toast.success(
        data.status === "APPROVED"
          ? "Webhook approved by AI Gatekeeper & Prop Shield"
          : `Webhook processed: ${data.status || "OK"}`
      );
    } catch {
      toast.error("Failed to send test webhook");
    } finally {
      setTvTestLoading(false);
    }
  };

  // Derived metrics
  const openCount = bybit?.positions?.length || 0;
  const activeBotsCount = bots.filter((b) => b.enabled).length;
  const approvedSignalsCount = scanSignals.filter((s) => s.verdict === "APPROVED").length;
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

  const toggleBot = (id: string) => {
    if (shieldLocked) {
      toast.error("Unlock the Prop Shield Kill-Switch before turning bots on.");
      return;
    }
    setBots((prev) =>
      prev.map((b) => {
        if (b.id !== id) return b;
        const next = !b.enabled;
        toast.success(`${b.name} ${next ? "activated" : "paused"}`);
        return { ...b, enabled: next };
      })
    );
  };

  const navGroups: {
    label: string;
    items: { id: NavSection; label: string; icon: React.ComponentType<{ className?: string }>; badge?: string }[];
  }[] = [
    {
      label: "Workspace",
      items: [
        { id: "overview", label: "Overview", icon: LayoutDashboard },
        {
          id: "bots",
          label: "AI Bots",
          icon: Bot,
          badge: `${activeBotsCount} ON`,
        },
        {
          id: "accounts",
          label: "Accounts",
          icon: Link2,
          badge: bybit?.ok ? "1 Live" : undefined,
        },
        {
          id: "shield",
          label: "Risk Shield",
          icon: Shield,
          badge: shieldLocked ? "HALT" : undefined,
        },
      ],
    },
    {
      label: "Tools",
      items: [
        {
          id: "market",
          label: "Live Market",
          icon: CandlestickChart,
          badge: openCount > 0 ? String(openCount) : undefined,
        },
        { id: "lab", label: "Strategy Lab", icon: FlaskConical },
      ],
    },
    {
      label: "Account",
      items: [{ id: "billing", label: "Plan & Alerts", icon: CreditCard }],
    },
  ];

  const selectNav = (id: NavSection) => {
    setSection(id);
    setMobileMenuOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex flex-col h-full">
      {/* Brand Header */}
      <div className="h-16 px-5 flex items-center justify-between border-b border-white/[0.06] shrink-0">
        <Link href="/" className="flex items-center gap-2.5 group">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-emerald-400 via-sky-500 to-indigo-500 p-[1px] shadow-md shadow-emerald-500/15">
            <div className="w-full h-full rounded-[11px] bg-[#060911] flex items-center justify-center">
              <Activity className="w-4 h-4 text-emerald-400" />
            </div>
          </div>
          <div>
            <div className="font-bold tracking-tight text-sm text-white leading-none">
              DashPredy
            </div>
            <div className="text-[10px] font-medium text-slate-400 mt-0.5">
              AI Trading OS
            </div>
          </div>
        </Link>
        <button
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-white/[0.06]"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation Groups */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {navGroups.map((group) => (
          <div key={group.label}>
            <div className="px-3 mb-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {group.label}
            </div>
            <div className="space-y-1">
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => selectNav(item.id)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-medium transition cursor-pointer ${
                      active
                        ? "bg-white/[0.09] text-white shadow-sm ring-1 ring-white/[0.08]"
                        : "text-slate-400 hover:text-white hover:bg-white/[0.04]"
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon
                        className={`w-4 h-4 ${
                          active ? "text-emerald-400" : "text-slate-400"
                        }`}
                      />
                      {item.label}
                    </span>
                    {item.badge && (
                      <span
                        className={`text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md ${
                          item.badge === "HALT"
                            ? "bg-rose-500/20 text-rose-400"
                            : active
                            ? "bg-emerald-500/20 text-emerald-300"
                            : "bg-white/[0.06] text-slate-300"
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Bottom Live Connection Card */}
      <div className="p-3 border-t border-white/[0.06] space-y-2 shrink-0">
        <button
          onClick={() => selectNav("accounts")}
          className="w-full rounded-xl bg-[#0b1120] border border-white/[0.07] hover:border-white/[0.15] p-3 text-left transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  bybit?.ok ? "bg-emerald-400" : "bg-amber-400 animate-pulse"
                }`}
              />
              Bybit Demo V5
            </span>
            <span className="text-[10px] font-mono text-slate-400">
              {bybit?.latencyMs ? `${bybit.latencyMs}ms` : "..."}
            </span>
          </div>
          <div className="text-xs font-mono text-slate-300 mt-1 tabular-nums">
            {bybit?.ok ? fmtUsd(bybit.totalEquity) : "Connecting..."}
          </div>
        </button>

        <Link
          href="/"
          className="flex items-center justify-between px-3 py-2 rounded-lg text-xs text-slate-400 hover:text-white hover:bg-white/[0.04] transition"
        >
          <span>Product Website</span>
          <ArrowUpRight className="w-3.5 h-3.5" />
        </Link>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-[#060911] text-slate-100 flex">
      {/* DESKTOP SIDEBAR */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col bg-[#080d18] border-r border-white/[0.06] sticky top-0 h-dvh">
        {renderSidebarContent()}
      </aside>

      {/* MOBILE SIDEBAR DRAWER */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] bg-[#080d18] border-r border-white/[0.08] h-full flex flex-col">
            {renderSidebarContent()}
          </aside>
        </div>
      )}

      {/* MAIN CONTENT SHELL */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* CLEAN TOP BAR */}
        <header className="sticky top-0 z-30 h-16 bg-[#060911]/90 backdrop-blur-xl border-b border-white/[0.06] px-4 sm:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl bg-white/[0.05] text-slate-300 hover:text-white"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-500 hidden sm:inline">Workspace /</span>
                <h1 className="text-base font-semibold text-white truncate">
                  {NAV_META[section].title}
                </h1>
              </div>
              <p className="text-xs text-slate-400 truncate hidden md:block">
                {NAV_META[section].subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              onClick={() => selectNav("shield")}
              className={`hidden sm:inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-xs font-medium border transition cursor-pointer ${
                shieldLocked
                  ? "bg-rose-500/15 border-rose-500/35 text-rose-300"
                  : "bg-emerald-500/10 border-emerald-500/25 text-emerald-300 hover:bg-emerald-500/15"
              }`}
            >
              {shieldLocked ? (
                <ShieldAlert className="w-3.5 h-3.5" />
              ) : (
                <ShieldCheck className="w-3.5 h-3.5" />
              )}
              <span>{shieldLocked ? "Kill-Switch Locked" : `${activePreset.name} Shield`}</span>
            </button>

            <button
              onClick={() => syncRealBybit(false)}
              disabled={syncingBybit}
              className="h-8 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.07] text-xs font-medium text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              title="Sync live Bybit Demo balance and positions"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingBybit ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Sync</span>
            </button>

            {user ? (
              <button
                onClick={async () => {
                  await supabase.auth.signOut();
                  setUser(null);
                  setWebhookToken("sign-in-to-generate");
                  toast.info("Signed out");
                }}
                className="h-8 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
              >
                <span className="max-w-[120px] truncate">{user.email}</span>
                <LogOut className="w-3.5 h-3.5 text-slate-400" />
              </button>
            ) : (
              <button
                onClick={() => setAuthOpen(true)}
                className="h-8 px-3.5 rounded-lg bg-white text-slate-950 hover:bg-slate-200 font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer transition"
              >
                <LogIn className="w-3.5 h-3.5" />
                Sign In
              </button>
            )}
          </div>
        </header>

        {/* WORKSPACE BODY */}
        <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-8 py-6 space-y-6">
          {/* ================================================================= */}
          {/* SECTION 1: OVERVIEW (HOW EVERYTHING CONNECTS + GUIDED ONBOARDING) */}
          {/* ================================================================= */}
          {section === "overview" && (
            <>
              {/* Hero Welcome + Primary CTA */}
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight text-white">
                    Automated AI Trading Overview
                  </h2>
                  <p className="text-sm text-slate-400 mt-1">
                    Your connected broker accounts, live AI bots, and Prop-Firm Risk Shield in one place.
                  </p>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    onClick={() => {
                      selectNav("bots");
                      runLiveAiScan(false);
                    }}
                    className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center gap-2 transition cursor-pointer shadow-lg shadow-emerald-500/15"
                  >
                    <Radar className="w-4 h-4" />
                    Scan Markets with AI
                  </button>
                  <button
                    onClick={() => selectNav("accounts")}
                    className="h-10 px-4 rounded-xl bg-white/[0.06] hover:bg-white/[0.11] border border-white/[0.08] text-white font-semibold text-xs inline-flex items-center gap-1.5 transition cursor-pointer"
                  >
                    Connect Broker
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* VISUAL PIPELINE MAP: WHAT CONNECTS TO WHAT */}
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 sm:p-6">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
                  <div>
                    <div className="text-xs font-semibold uppercase tracking-wider text-sky-400">
                      Live Automation Flow
                    </div>
                    <h3 className="text-sm font-semibold text-white mt-0.5">
                      How DashPredy connects your signals, AI filter, risk guardrails, and broker
                    </h3>
                  </div>
                  <span className="text-[11px] text-slate-400">
                    Click any step to configure
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  {[
                    {
                      step: "01",
                      title: "Market Signals",
                      desc: "Live Bybit V5 & Gold candles + TradingView alerts",
                      status: "Live Feed",
                      ok: true,
                      target: "market" as NavSection,
                    },
                    {
                      step: "02",
                      title: "AI Meta-Filter",
                      desc: `${activeBotsCount} bots active · ${approvedSignalsCount} setup(s) approved`,
                      status: activeBotsCount > 0 ? "Armed" : "Paused",
                      ok: activeBotsCount > 0,
                      target: "bots" as NavSection,
                    },
                    {
                      step: "03",
                      title: "Prop Risk Shield",
                      desc: `${activePreset.name} (${activePreset.softDaily}% daily halt · Hard SL)`,
                      status: shieldLocked ? "Halted" : "Protecting",
                      ok: !shieldLocked,
                      target: "shield" as NavSection,
                    },
                    {
                      step: "04",
                      title: "Your Broker",
                      desc: bybit?.ok
                        ? `Bybit Demo ${fmtUsd(bybit.totalEquity)} · MT5 Ready`
                        : "Syncing Bybit Demo...",
                      status: bybit?.ok ? "Connected" : "Syncing",
                      ok: Boolean(bybit?.ok),
                      target: "accounts" as NavSection,
                    },
                  ].map((node) => (
                    <button
                      key={node.step}
                      onClick={() => selectNav(node.target)}
                      className="group relative rounded-xl bg-[#060911] border border-white/[0.07] hover:border-sky-500/40 p-4 text-left transition cursor-pointer"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[11px] font-mono font-semibold text-slate-500">
                          STEP {node.step}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1.5 text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                            node.ok
                              ? "bg-emerald-500/15 text-emerald-300"
                              : "bg-amber-500/15 text-amber-300"
                          }`}
                        >
                          <span
                            className={`w-1.5 h-1.5 rounded-full ${
                              node.ok ? "bg-emerald-400" : "bg-amber-400"
                            }`}
                          />
                          {node.status}
                        </span>
                      </div>
                      <div className="text-sm font-semibold text-white group-hover:text-sky-300 transition flex items-center justify-between">
                        <span>{node.title}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-500 group-hover:text-sky-400 group-hover:translate-x-0.5 transition" />
                      </div>
                      <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                        {node.desc}
                      </p>
                    </button>
                  ))}
                </div>
              </section>

              {/* 4 CLEAN KPI CARDS */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                  <div className="text-xs text-slate-400">Connected Demo Equity</div>
                  <div className="text-2xl font-mono font-bold text-white mt-2 tabular-nums">
                    {bybit?.ok ? fmtUsd(bybit.totalEquity) : "—"}
                  </div>
                  <div className="text-xs text-slate-400 mt-1.5 font-mono">
                    USDT Margin: {bybit?.ok ? fmtUsd(bybit.usdtBalance) : "—"}
                  </div>
                </div>

                <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                  <div className="text-xs text-slate-400">Live Unrealized P&amp;L</div>
                  <div
                    className={`text-2xl font-mono font-bold mt-2 tabular-nums ${
                      (bybit?.unrealisedPnl || 0) >= 0 ? "text-emerald-400" : "text-rose-400"
                    }`}
                  >
                    {(bybit?.unrealisedPnl || 0) >= 0 ? "+" : ""}
                    {fmtUsd(bybit?.unrealisedPnl || 0)}
                  </div>
                  <div className="text-xs text-slate-400 mt-1.5">
                    {openCount} open position{openCount === 1 ? "" : "s"} on Bybit Demo
                  </div>
                </div>

                <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                  <div className="text-xs text-slate-400">AI Bots Active</div>
                  <div className="text-2xl font-mono font-bold text-white mt-2">
                    {activeBotsCount}{" "}
                    <span className="text-sm font-normal text-slate-400">/ {bots.length}</span>
                  </div>
                  <div className="text-xs text-slate-400 mt-1.5">
                    {lastScanAt
                      ? `Last AI scan at ${lastScanAt}`
                      : "Ready to scan live markets"}
                  </div>
                </div>

                <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5">
                  <div className="text-xs text-slate-400">Daily Risk Headroom</div>
                  <div className="text-2xl font-mono font-bold text-emerald-400 mt-2">
                    {(100 - dailyUsedRatio).toFixed(0)}% Safe
                  </div>
                  <div className="text-xs text-slate-400 mt-1.5">
                    {dailyLossPct.toFixed(2)}% / {activePreset.softDaily}% ({activePreset.name})
                  </div>
                </div>
              </div>

              {/* GUIDED 3-STEP QUICK START */}
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 sm:p-6">
                <div className="flex items-center justify-between mb-4">
                  <div>
                    <h3 className="text-sm font-semibold text-white">
                      Quick-Start Checklist
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Follow these 3 steps to test the full automated loop on your Bybit Demo account.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                  <div className="rounded-xl bg-[#060911] border border-emerald-500/25 p-4 flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-emerald-400">
                        <CheckCircle2 className="w-4 h-4" />
                        Step 1 · Broker Connected
                      </div>
                      <p className="text-xs text-slate-300 mt-2 leading-relaxed">
                        Your Bybit Demo account is already synced live via EU Frankfurt servers. Add MetaTrader 5 whenever your download finishes.
                      </p>
                    </div>
                    <button
                      onClick={() => selectNav("accounts")}
                      className="text-xs font-semibold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      Manage Accounts &amp; MT5 <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="rounded-xl bg-[#060911] border border-white/[0.08] p-4 flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-white">
                        {scanSignals.length > 0 ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <span className="w-4 h-4 rounded-full border border-sky-400 text-[10px] flex items-center justify-center text-sky-400">
                            2
                          </span>
                        )}
                        Step 2 · Review Live AI Bot Signals
                      </div>
                      <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                        Open AI Bots to inspect real-time market regimes, AI Gatekeeper confidence scores, and why setups are approved or filtered.
                      </p>
                    </div>
                    <button
                      onClick={() => selectNav("bots")}
                      className="text-xs font-semibold text-emerald-400 hover:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      Open AI Bots <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  <div className="rounded-xl bg-[#060911] border border-white/[0.08] p-4 flex flex-col justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 text-xs font-semibold text-white">
                        {hasExecutedDemoTrade ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <span className="w-4 h-4 rounded-full border border-slate-500 text-[10px] flex items-center justify-center text-slate-400">
                            3
                          </span>
                        )}
                        Step 3 · Verify One Demo Trade in Bybit
                      </div>
                      <p className="text-xs text-slate-400 mt-2 leading-relaxed">
                        Dispatch one risk-sized order with attached hard SL &amp; TP and verify it appears live inside your Bybit mobile app.
                      </p>
                    </div>
                    <button
                      onClick={() => selectNav("market")}
                      className="text-xs font-semibold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1 cursor-pointer"
                    >
                      Open Live Market Desk <ArrowRight className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              </section>

              {/* BOTTOM 2-COLUMN: ACTIVE BOTS + LIVE POSITIONS */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* Active Bots Summary */}
                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">Your AI Bots</h3>
                    <button
                      onClick={() => selectNav("bots")}
                      className="text-xs text-sky-400 hover:text-sky-300 font-medium cursor-pointer"
                    >
                      Configure all →
                    </button>
                  </div>

                  <div className="space-y-3">
                    {bots.map((bot) => (
                      <div
                        key={bot.id}
                        className="rounded-xl bg-[#060911] border border-white/[0.06] p-3.5 flex items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-white flex items-center gap-2">
                            <span className="truncate">{bot.name}</span>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded-md bg-white/[0.05] text-slate-300 shrink-0">
                              {bot.venue}
                            </span>
                          </div>
                          <div className="text-xs text-slate-400 mt-0.5 truncate">
                            {bot.symbols.join(" · ")} · {bot.riskPct}% risk
                          </div>
                        </div>

                        <button
                          onClick={() => toggleBot(bot.id)}
                          className={`relative w-11 h-6 rounded-full transition cursor-pointer shrink-0 ${
                            bot.enabled ? "bg-emerald-500" : "bg-slate-700"
                          }`}
                          aria-label={`Toggle ${bot.name}`}
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                              bot.enabled ? "translate-x-5" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </div>
                    ))}
                  </div>
                </section>

                {/* Live Bybit Open Positions Summary */}
                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-white">
                      Open Positions on Bybit Demo ({openCount})
                    </h3>
                    <button
                      onClick={() => selectNav("market")}
                      className="text-xs text-sky-400 hover:text-sky-300 font-medium cursor-pointer"
                    >
                      Live Market →
                    </button>
                  </div>

                  {!bybit?.positions?.length ? (
                    <div className="rounded-xl bg-[#060911] border border-dashed border-white/[0.1] p-6 text-center space-y-3">
                      <p className="text-xs text-slate-400">
                        No open trades on Bybit Demo right now. Your AI Gatekeeper only enters when a setup passes your confidence threshold.
                      </p>
                      <div className="flex items-center justify-center gap-2">
                        <button
                          onClick={() => selectNav("bots")}
                          className="h-8 px-3.5 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/30 text-emerald-300 text-xs font-semibold cursor-pointer"
                        >
                          Inspect AI Signals
                        </button>
                        <button
                          onClick={() => selectNav("market")}
                          className="h-8 px-3.5 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-slate-200 text-xs font-semibold cursor-pointer"
                        >
                          Test Manual Trade
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      {bybit.positions.map((p) => (
                        <div
                          key={`${p.symbol}-${p.side}`}
                          className="rounded-xl bg-[#060911] border border-white/[0.07] p-3.5 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div>
                            <div className="flex items-center gap-2">
                              <span className="font-mono font-bold text-sm text-white">
                                {p.symbol}
                              </span>
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded-md ${
                                  p.side === "BUY"
                                    ? "bg-emerald-500/15 text-emerald-400"
                                    : "bg-rose-500/15 text-rose-400"
                                }`}
                              >
                                {p.side} {p.size}
                              </span>
                            </div>
                            <div className="text-[11px] font-mono text-slate-400 mt-1">
                              Entry {p.entryPrice} · SL {p.stopLoss || "—"} · TP {p.takeProfit || "—"}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`text-sm font-mono font-bold tabular-nums ${
                                p.unrealisedPnl >= 0 ? "text-emerald-400" : "text-rose-400"
                              }`}
                            >
                              {p.unrealisedPnl >= 0 ? "+" : ""}
                              {fmtUsd(p.unrealisedPnl)}
                            </span>
                            <button
                              onClick={() => moveBybitBreakeven(p)}
                              className="px-2.5 py-1 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-[11px] font-medium text-slate-200 cursor-pointer"
                            >
                              SL → BE
                            </button>
                            <button
                              onClick={() => closeRealBybitPos(p)}
                              className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[11px] font-medium text-rose-300 cursor-pointer"
                            >
                              Close
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </>
          )}

          {/* ================================================================= */}
          {/* SECTION 2: AI BOTS (FLEET CARDS + LIVE AI MARKET SCANNER)         */}
          {/* ================================================================= */}
          {section === "bots" && (
            <>
              {/* Bot Fleet Header */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold text-white">Your Automated AI Bots</h2>
                  <p className="text-xs text-slate-400 mt-1">
                    Toggle bots ON or OFF, adjust AI Gatekeeper strictness, and run live scans across Bybit and Gold/FX feeds.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    onClick={() => setAutoScan((v) => !v)}
                    className={`h-9 px-3.5 rounded-xl text-xs font-semibold border inline-flex items-center gap-2 transition cursor-pointer ${
                      autoScan
                        ? "bg-sky-500/15 border-sky-500/40 text-sky-300"
                        : "bg-[#0b1120] border-white/[0.08] text-slate-300 hover:text-white"
                    }`}
                  >
                    <span
                      className={`w-2 h-2 rounded-full ${
                        autoScan ? "bg-sky-400 animate-pulse" : "bg-slate-500"
                      }`}
                    />
                    Auto-Scan (60s): {autoScan ? "ON" : "OFF"}
                  </button>
                  <button
                    onClick={() => runLiveAiScan(false)}
                    disabled={scanning}
                    className="h-9 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-slate-950 font-semibold text-xs inline-flex items-center gap-2 cursor-pointer transition"
                  >
                    <Radar className={`w-4 h-4 ${scanning ? "animate-spin" : ""}`} />
                    {scanning ? "Scanning Live Markets..." : "Scan Markets Now"}
                  </button>
                </div>
              </div>

              {/* 3 BOT CARDS */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {bots.map((bot) => (
                  <div
                    key={bot.id}
                    className={`rounded-2xl bg-[#0b1120] border p-5 flex flex-col justify-between gap-4 transition ${
                      bot.enabled ? "border-emerald-500/30" : "border-white/[0.07]"
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <div className="flex items-center gap-2">
                            <Bot
                              className={`w-4 h-4 ${
                                bot.enabled ? "text-emerald-400" : "text-slate-500"
                              }`}
                            />
                            <h3 className="text-sm font-bold text-white">{bot.name}</h3>
                          </div>
                          <p className="text-xs text-slate-400 mt-1.5 leading-relaxed">
                            {bot.subtitle}
                          </p>
                        </div>

                        <button
                          onClick={() => toggleBot(bot.id)}
                          className={`relative w-11 h-6 rounded-full transition cursor-pointer shrink-0 ${
                            bot.enabled ? "bg-emerald-500" : "bg-slate-700"
                          }`}
                          aria-label={`Toggle ${bot.name}`}
                        >
                          <span
                            className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white transition-transform ${
                              bot.enabled ? "translate-x-5" : "translate-x-0"
                            }`}
                          />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2 text-[11px]">
                        <div className="rounded-lg bg-[#060911] border border-white/[0.05] px-2.5 py-2">
                          <div className="text-slate-500">Target Venue</div>
                          <div className="font-semibold text-slate-200 mt-0.5 truncate">
                            {bot.venue}
                          </div>
                        </div>
                        <div className="rounded-lg bg-[#060911] border border-white/[0.05] px-2.5 py-2">
                          <div className="text-slate-500">Strategy</div>
                          <div className="font-semibold text-slate-200 mt-0.5 truncate">
                            {bot.strategyLabel}
                          </div>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-3 border-t border-white/[0.06] text-xs">
                      <span className="text-slate-400 font-mono">
                        Risk: <strong className="text-white">{bot.riskPct}%</strong> ·{" "}
                        {bot.aiMode === "a_plus" ? "A+ Top 10%" : "Moderate"}
                      </span>
                      {bot.id === "tv-signal-router" ? (
                        <button
                          onClick={() => selectNav("accounts")}
                          className="text-sky-400 hover:text-sky-300 font-semibold cursor-pointer"
                        >
                          Webhook Setup →
                        </button>
                      ) : (
                        <button
                          onClick={() => runLiveAiScan(false)}
                          className="text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
                        >
                          Scan Pairings →
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {/* LIVE AI GATEKEEPER SCANNER RESULTS */}
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] overflow-hidden">
                <div className="p-5 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-white flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-sky-400" />
                      Live AI Gatekeeper Market Scan
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Real-time candle analysis across 6 markets. The AI approves high-edge setups and rejects chop to protect your drawdown.
                      {lastScanAt && (
                        <span className="font-mono text-slate-300 ml-1.5">
                          (Updated {lastScanAt}
                          {scanLatencyMs ? ` · ${scanLatencyMs}ms` : ""})
                        </span>
                      )}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <select
                      value={scanTf}
                      onChange={(e) => setScanTf(e.target.value as "15" | "60")}
                      className="rounded-lg bg-[#060911] border border-white/[0.08] px-3 py-2 text-xs font-mono text-white leading-tight"
                    >
                      <option value="15">15m Candles</option>
                      <option value="60">1h Candles</option>
                    </select>
                    <select
                      value={scanAiMode}
                      onChange={(e) =>
                        setScanAiMode(e.target.value as "a_plus" | "moderate" | "off")
                      }
                      className="rounded-lg bg-[#060911] border border-white/[0.08] px-3 py-2 text-xs text-white leading-tight"
                    >
                      <option value="a_plus">AI A+ Filter (≥76%)</option>
                      <option value="moderate">AI Moderate (≥65%)</option>
                      <option value="off">Rules Only (≥52%)</option>
                    </select>
                  </div>
                </div>

                <div className="divide-y divide-white/[0.05]">
                  {scanSignals.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      {scanning
                        ? "Pulling live candles from Bybit V5 & Gold/FX feeds and scoring setups..."
                        : "Click Scan Markets Now to run the AI Gatekeeper on live market candles."}
                    </div>
                  ) : (
                    scanSignals.map((sig) => (
                      <div
                        key={sig.symbol}
                        className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4 hover:bg-white/[0.015] transition"
                      >
                        <div className="space-y-1.5 flex-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono font-bold text-sm text-white">
                              {sig.symbol}
                            </span>
                            <span className="font-mono text-xs text-slate-300 tabular-nums">
                              {sig.price.toFixed(sig.decimals)}
                            </span>
                            <span className="text-[11px] px-2 py-0.5 rounded-md bg-white/[0.05] text-slate-300">
                              {sig.regime}
                            </span>
                            <span
                              className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                                sig.verdict === "APPROVED"
                                  ? "bg-emerald-500/20 text-emerald-300 border border-emerald-500/30"
                                  : sig.verdict === "WATCHING"
                                  ? "bg-amber-500/15 text-amber-300 border border-amber-500/25"
                                  : "bg-slate-800 text-slate-400"
                              }`}
                            >
                              {sig.verdict}
                            </span>
                            {sig.side !== "NEUTRAL" && (
                              <span
                                className={`inline-flex items-center gap-1 text-[11px] font-mono font-bold ${
                                  sig.side === "BUY" ? "text-emerald-400" : "text-rose-400"
                                }`}
                              >
                                {sig.side === "BUY" ? (
                                  <TrendingUp className="w-3.5 h-3.5" />
                                ) : (
                                  <TrendingDown className="w-3.5 h-3.5" />
                                )}
                                {sig.side} · {sig.setup}
                              </span>
                            )}
                          </div>

                          <p className="text-xs text-slate-400 leading-relaxed">
                            {sig.reason}
                          </p>

                          <div className="flex flex-wrap items-center gap-4 text-[11px] font-mono text-slate-400 pt-0.5">
                            <span>RSI(14): {sig.rsi14}</span>
                            <span>ATR: {sig.atrPct}%</span>
                            {sig.side !== "NEUTRAL" && (
                              <>
                                <span>
                                  SL: <strong className="text-rose-400">{sig.stopLoss}</strong>
                                </span>
                                <span>
                                  TP: <strong className="text-emerald-400">{sig.takeProfit}</strong>
                                </span>
                              </>
                            )}
                          </div>
                        </div>

                        {/* Right Confidence Bar + Action */}
                        <div className="flex items-center justify-between lg:justify-end gap-4 shrink-0">
                          <div className="w-32">
                            <div className="flex items-center justify-between text-[11px] mb-1">
                              <span className="text-slate-400">AI Score</span>
                              <span className="font-mono font-bold text-white">
                                {sig.aiConfidence}%
                              </span>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full ${
                                  sig.verdict === "APPROVED"
                                    ? "bg-emerald-400"
                                    : sig.verdict === "WATCHING"
                                    ? "bg-amber-400"
                                    : "bg-slate-500"
                                }`}
                                style={{ width: `${sig.aiConfidence}%` }}
                              />
                            </div>
                          </div>

                          {sig.canExecuteOnBybit ? (
                            <button
                              disabled={
                                executingSymbol === sig.symbol ||
                                sig.side === "NEUTRAL" ||
                                shieldLocked
                              }
                              onClick={() =>
                                executeBybitOrder({
                                  symbol: sig.symbol,
                                  side: sig.side === "SELL" ? "SELL" : "BUY",
                                  fromScanner: true,
                                })
                              }
                              className={`h-9 px-3.5 rounded-xl text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                                sig.verdict === "APPROVED"
                                  ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                                  : "bg-white/[0.06] hover:bg-white/[0.12] text-slate-200 border border-white/[0.08]"
                              }`}
                            >
                              <Play className="w-3 h-3" />
                              {executingSymbol === sig.symbol
                                ? "Sending..."
                                : sig.verdict === "APPROVED"
                                ? "Execute on Bybit"
                                : "Send Demo Order"}
                            </button>
                          ) : (
                            <button
                              onClick={() => selectNav("accounts")}
                              className="h-9 px-3.5 rounded-xl bg-white/[0.05] hover:bg-white/[0.1] border border-white/[0.08] text-xs font-semibold text-sky-300 cursor-pointer"
                            >
                              Route via MT5 →
                            </button>
                          )}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>
            </>
          )}

          {/* ================================================================= */}
          {/* SECTION 3: CONNECTED ACCOUNTS (BYBIT, MT5 PROP FIRMS, TRADINGVIEW)*/}
          {/* ================================================================= */}
          {section === "accounts" && (
            <div className="space-y-6">
              {/* BYBIT CONNECTION CARD */}
              <section className="rounded-2xl bg-[#0b1120] border border-emerald-500/25 p-6 space-y-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2.5">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                        Connected · Demo Trading
                      </span>
                      <span className="text-xs font-mono text-slate-400">
                        Frankfurt EU ({bybit?.latencyMs || "—"}ms)
                      </span>
                    </div>
                    <h2 className="text-lg font-bold text-white">
                      Bybit Unified Trading (V5 API)
                    </h2>
                    <p className="text-xs text-slate-400">
                      Executes crypto and tokenized Gold (XAUTUSDT) perpetuals directly on your Bybit Demo account with mandatory exchange-side SL &amp; TP.
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => syncRealBybit(false)}
                      disabled={syncingBybit}
                      className="h-9 px-3.5 rounded-xl bg-white/[0.06] hover:bg-white/[0.1] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${syncingBybit ? "animate-spin" : ""}`} />
                      Refresh Balance
                    </button>
                    <button
                      onClick={() => setShowCustomBybit((v) => !v)}
                      className="h-9 px-3.5 rounded-xl bg-white/[0.04] hover:bg-white/[0.09] border border-white/[0.08] text-xs font-semibold text-slate-300 cursor-pointer"
                    >
                      {showCustomBybit ? "Hide API Form" : "Connect Another Key"}
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 font-mono">
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                    <div className="text-[11px] font-sans text-slate-400">Total Demo Equity</div>
                    <div className="text-xl font-bold text-white mt-1 tabular-nums">
                      {bybit?.ok ? fmtUsd(bybit.totalEquity) : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                    <div className="text-[11px] font-sans text-slate-400">Wallet Balance</div>
                    <div className="text-xl font-bold text-slate-200 mt-1 tabular-nums">
                      {bybit?.ok ? fmtUsd(bybit.walletBalance) : "—"}
                    </div>
                  </div>
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                    <div className="text-[11px] font-sans text-slate-400">Available USDT Margin</div>
                    <div className="text-xl font-bold text-emerald-400 mt-1 tabular-nums">
                      {bybit?.ok ? fmtUsd(bybit.usdtBalance) : "—"}
                    </div>
                  </div>
                </div>

                {showCustomBybit && (
                  <div className="rounded-xl bg-[#060911] border border-white/[0.08] p-4 space-y-3">
                    <div className="text-xs font-semibold text-white">
                      Test or Link a Customer Bybit Demo Key (Read-Only Verify)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <input
                        type="text"
                        placeholder="Bybit Demo API Key"
                        value={customApiKey}
                        onChange={(e) => setCustomApiKey(e.target.value)}
                        className="h-9 rounded-lg bg-[#0b1120] border border-white/[0.08] px-3 text-xs font-mono text-white"
                      />
                      <input
                        type="password"
                        placeholder="Bybit Demo API Secret"
                        value={customApiSecret}
                        onChange={(e) => setCustomApiSecret(e.target.value)}
                        className="h-9 rounded-lg bg-[#0b1120] border border-white/[0.08] px-3 text-xs font-mono text-white"
                      />
                    </div>
                    <button
                      onClick={async () => {
                        if (!customApiKey || !customApiSecret) {
                          toast.error("Enter both API Key and Secret first.");
                          return;
                        }
                        const res = await fetch("/api/brokers/verify", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            broker: "bybit",
                            environment: "demo",
                            apiKey: customApiKey,
                            apiSecret: customApiSecret,
                          }),
                        });
                        const data = await res.json();
                        if (data.ok) toast.success("Bybit API credentials verified!");
                        else toast.error(data.error || "Verification failed");
                      }}
                      className="h-9 px-4 rounded-lg bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      Verify Credentials
                    </button>
                  </div>
                )}
              </section>

              {/* MT5 + TRADINGVIEW 2-COLUMN */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                {/* MT5 & Prop Firms */}
                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 flex flex-col justify-between gap-5">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-sky-500/15 text-sky-300">
                        Non-Custodial · Zero Password
                      </span>
                      <span className="text-[11px] text-slate-400 font-mono">
                        Waiting for MT5 EA
                      </span>
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-white">
                        MetaTrader 5 &amp; Prop-Firm Bridge
                      </h3>
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                        Connect FTMO, FundedNext, The5ers, Exness, or any MT5 broker without ever handing over your trading password.
                      </p>
                    </div>
                    <ol className="text-xs text-slate-300 space-y-2.5 list-decimal pl-4">
                      <li>
                        Download <code className="text-sky-400">DashPredyBridge.mq5</code> and copy it into your MT5 <code className="text-slate-400">MQL5/Experts/</code> folder.
                      </li>
                      <li>
                        In MT5 open <strong>Tools → Options → Expert Advisors</strong>, enable <em>Allow WebRequest</em>, and add{" "}
                        <code className="text-emerald-400 whitespace-nowrap">https://dashpredy-app.vercel.app</code>.
                      </li>
                      <li>
                        Drag the EA onto any single chart — MT5 begins streaming live balance and executing AI Bot signals automatically.
                      </li>
                    </ol>
                  </div>

                  <a
                    href="/api/ea/download?token=dashpredy-mt5-bridge"
                    className="h-10 px-4 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-semibold text-xs inline-flex items-center justify-center gap-2 transition"
                  >
                    <Download className="w-4 h-4" />
                    Download DashPredyBridge.mq5
                  </a>
                </section>

                {/* TradingView Webhooks */}
                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 flex flex-col justify-between gap-5">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-amber-500/15 text-amber-300">
                        Webhook Automation
                      </span>
                      {!user && (
                        <button
                          onClick={() => setAuthOpen(true)}
                          className="text-xs font-semibold text-sky-400 hover:underline cursor-pointer"
                        >
                          Sign in to activate →
                        </button>
                      )}
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-white flex items-center gap-2">
                        <Webhook className="w-4 h-4 text-emerald-400" />
                        TradingView Alert Webhook
                      </h3>
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                        Paste this URL into any TradingView Alert. DashPredy runs your signal through the AI Gatekeeper &amp; Prop Shield before forwarding it to Bybit or MT5.
                      </p>
                    </div>

                    <div className="flex gap-2">
                      <input
                        readOnly
                        value={webhookUrl}
                        className="flex-1 h-9 rounded-lg bg-[#060911] border border-white/[0.08] px-3 text-xs font-mono text-sky-300"
                      />
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(webhookUrl);
                          toast.success("Webhook URL copied");
                        }}
                        className="h-9 px-3 rounded-lg bg-white/[0.07] hover:bg-white/[0.12] text-xs font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Copy
                      </button>
                    </div>

                    <pre className="rounded-xl bg-[#060911] border border-white/[0.06] p-3 text-[11px] font-mono text-slate-300 overflow-x-auto">
{`{
  "symbol": "{{ticker}}",
  "side": "BUY",
  "price": {{close}},
  "execute_on_bybit": true
}`}
                    </pre>

                    {tvTestResult && (
                      <pre className="rounded-xl bg-emerald-500/10 border border-emerald-500/25 p-3 text-[11px] font-mono text-emerald-300 overflow-x-auto max-h-28">
                        {tvTestResult}
                      </pre>
                    )}
                  </div>

                  <button
                    onClick={sendTvTestAlert}
                    disabled={tvTestLoading}
                    className="h-10 px-4 rounded-xl bg-white/[0.07] hover:bg-white/[0.12] border border-white/[0.09] text-white font-semibold text-xs inline-flex items-center justify-center gap-2 transition cursor-pointer"
                  >
                    <Zap className="w-4 h-4 text-amber-400" />
                    {tvTestLoading ? "Sending Test Alert..." : "Send Dry-Run Test Alert"}
                  </button>
                </section>
              </div>
            </div>
          )}

          {/* ================================================================= */}
          {/* SECTION 4: PROP-FIRM RISK SHIELD                                  */}
          {/* ================================================================= */}
          {section === "shield" && (
            <div className="space-y-6 max-w-4xl">
              {/* Prop Firm Rule Selector */}
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
                <div>
                  <h2 className="text-base font-bold text-white">Prop-Firm Rule Profile</h2>
                  <p className="text-xs text-slate-400 mt-0.5">
                    Select your evaluation firm or personal risk profile. DashPredy halts trading automatically before you ever breach a firm limit.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {(Object.keys(PROP_PRESETS) as (keyof typeof PROP_PRESETS)[]).map((key) => {
                    const p = PROP_PRESETS[key];
                    const active = preset === key;
                    return (
                      <button
                        key={key}
                        onClick={() => {
                          setPreset(key);
                          toast.success(`Risk Shield set to ${p.name}`);
                        }}
                        className={`rounded-xl p-4 text-left border transition cursor-pointer ${
                          active
                            ? "bg-sky-500/12 border-sky-500/60"
                            : "bg-[#060911] border-white/[0.07] hover:border-white/[0.16]"
                        }`}
                      >
                        <div className="text-sm font-bold text-white flex items-center justify-between">
                          {p.name}
                          {active && <Check className="w-4 h-4 text-sky-400" />}
                        </div>
                        <div className="text-[11px] font-mono text-emerald-400 mt-1.5">
                          Daily Halt: {p.softDaily}% / {p.maxDaily}%
                        </div>
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                          Max Halt: {p.softTotal}% / {p.maxTotal}%
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>

              {/* Visual Drawdown Gauges */}
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-5">
                <h3 className="text-sm font-bold text-white">Live Drawdown Gauges</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Daily Loss Buffer</span>
                      <span className="font-mono font-bold text-emerald-400">
                        {dailyLossPct.toFixed(2)}% / {activePreset.softDaily}% Soft Halt
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-emerald-400 rounded-full transition-all"
                        style={{ width: `${Math.max(2, dailyUsedRatio)}%` }}
                      />
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Hard firm limit: {activePreset.maxDaily}% · Leaves a {(activePreset.maxDaily - activePreset.softDaily).toFixed(1)}% cushion against slippage.
                    </div>
                  </div>

                  <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4 space-y-2.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-slate-400">Total Account Drawdown</span>
                      <span className="font-mono font-bold text-sky-400">
                        0.00% / {activePreset.softTotal}% Soft Halt
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div className="h-full bg-sky-400 rounded-full w-[2%]" />
                    </div>
                    <div className="text-[11px] text-slate-500">
                      Hard firm limit: {activePreset.maxTotal}% · Bots auto-lock if total drawdown approaches threshold.
                    </div>
                  </div>
                </div>

                {/* Protection Toggles */}
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
                  {[
                    {
                      label: "Exchange-Side Hard SL",
                      desc: "Every order sends SL & TP directly to the broker.",
                      on: hardSlOnly,
                      toggle: () => setHardSlOnly((v) => !v),
                    },
                    {
                      label: "Auto Break-Even (+1.5R)",
                      desc: "Moves SL to entry automatically once trade hits +1.5R.",
                      on: autoBreakeven,
                      toggle: () => setAutoBreakeven((v) => !v),
                    },
                    {
                      label: "High-Impact News Filter",
                      desc: "Blocks new entries 30m before CPI, NFP & FOMC.",
                      on: newsGuard,
                      toggle: () => setNewsGuard((v) => !v),
                    },
                  ].map((rule) => (
                    <div
                      key={rule.label}
                      className="rounded-xl bg-[#060911] border border-white/[0.06] p-4 flex flex-col justify-between gap-3"
                    >
                      <div>
                        <div className="text-xs font-semibold text-white">{rule.label}</div>
                        <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">
                          {rule.desc}
                        </p>
                      </div>
                      <button
                        onClick={rule.toggle}
                        className={`self-start text-[11px] font-semibold px-2.5 py-1 rounded-md cursor-pointer transition ${
                          rule.on
                            ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30"
                            : "bg-slate-800 text-slate-400"
                        }`}
                      >
                        {rule.on ? "Enabled" : "Disabled"}
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* Emergency Flatten Danger Zone */}
              <section className="rounded-2xl bg-rose-950/20 border border-rose-500/30 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-bold text-rose-300 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4" />
                    Emergency Flatten All Kill-Switch
                  </h3>
                  <p className="text-xs text-slate-300 mt-1 max-w-xl">
                    Closes every open position on your connected Bybit Demo account immediately using reduce-only market orders and locks all AI Bots until you manually unlock.
                  </p>
                </div>
                <div className="w-full sm:w-64 shrink-0">
                  {shieldLocked ? (
                    <button
                      onClick={() => {
                        setShieldLocked(false);
                        toast.success("Risk Shield unlocked");
                      }}
                      className="w-full h-10 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs uppercase cursor-pointer"
                    >
                      Unlock Risk Shield
                    </button>
                  ) : (
                    <HoldKillSwitch onConfirm={triggerRealKillSwitch} />
                  )}
                </div>
              </section>
            </div>
          )}

          {/* ================================================================= */}
          {/* SECTION 5: LIVE MARKET & MANUAL TEST DESK                         */}
          {/* ================================================================= */}
          {section === "market" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* LIVE CANDLESTICK CHART */}
                <div className="lg:col-span-8 rounded-2xl bg-[#0b1120] border border-white/[0.07] overflow-hidden flex flex-col">
                  <div className="px-4 py-3 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 overflow-x-auto">
                      {MARKETS.slice(0, 6).map((m) => (
                        <button
                          key={m.symbol}
                          onClick={() => {
                            setMarket(m);
                            if (m.symbol.endsWith("USDT")) setExecSymbol(m.symbol);
                          }}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold cursor-pointer transition ${
                            market.symbol === m.symbol
                              ? "bg-sky-500 text-slate-950"
                              : "bg-white/[0.04] text-slate-400 hover:text-white"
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
                          className={`px-2 py-1 rounded text-[11px] font-mono cursor-pointer ${
                            timeframe === tf
                              ? "bg-white/[0.14] text-white font-bold"
                              : "text-slate-500 hover:text-slate-300"
                          }`}
                        >
                          {tf === "60" ? "1h" : tf === "240" ? "4h" : `${tf}m`}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="h-[460px] w-full">
                    <TerminalChart
                      market={market}
                      timeframe={timeframe}
                      positions={chartPositions}
                      onLivePrice={(price) => setLivePrice(price)}
                    />
                  </div>
                </div>

                {/* MANUAL TEST ORDER TICKET */}
                <div className="lg:col-span-4 rounded-2xl bg-[#0b1120] border border-white/[0.07] p-5 flex flex-col justify-between gap-4">
                  <div className="space-y-4">
                    <div>
                      <span className="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-md bg-sky-500/15 text-sky-300">
                        Manual Demo Test Ticket
                      </span>
                      <h2 className="text-sm font-bold text-white mt-2">
                        Test Live Bybit Demo Execution
                      </h2>
                      <p className="text-xs text-slate-400 mt-1 leading-relaxed">
                        Send a real order with attached hard SL &amp; TP to{" "}
                        <span className="font-mono text-slate-300 whitespace-nowrap">
                          api-demo.bybit.com
                        </span>{" "}
                        to verify connectivity before letting AI Bots run autonomously.
                      </p>
                    </div>

                    <div>
                      <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1.5">
                        Contract
                      </label>
                      <select
                        value={execSymbol}
                        onChange={(e) => {
                          setExecSymbol(e.target.value);
                          const found = MARKETS.find((m) => m.symbol === e.target.value);
                          if (found) setMarket(found);
                        }}
                        className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-0 text-xs font-mono text-white"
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
                          className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-0 text-xs font-mono text-white"
                        >
                          <option value={0.25}>0.25% (~$125)</option>
                          <option value={0.5}>0.50% (~$250)</option>
                          <option value={1.0}>1.00% (~$500)</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[11px] uppercase tracking-wider text-slate-400 font-semibold block mb-1.5">
                          Target R:R
                        </label>
                        <select
                          value={execRR}
                          onChange={(e) => setExecRR(Number(e.target.value))}
                          className="w-full h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-0 text-xs font-mono text-white"
                        >
                          <option value={2.0}>2.0R</option>
                          <option value={2.5}>2.5R</option>
                          <option value={3.0}>3.0R</option>
                        </select>
                      </div>
                    </div>

                    <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-3 text-xs space-y-1.5">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Live Mark</span>
                        <span className="font-mono text-white tabular-nums">
                          {livePrice ? livePrice.toFixed(market.decimals) : "Streaming..."}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Hard SL &amp; TP</span>
                        <span className="font-mono text-emerald-400">Auto Exchange-Side</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Server Region</span>
                        <span className="font-mono text-sky-400">Frankfurt EU (fra1)</span>
                      </div>
                    </div>
                  </div>

                  <button
                    disabled={executing || shieldLocked}
                    onClick={() =>
                      executeBybitOrder({
                        symbol: execSymbol,
                        side: execSide,
                        riskPct: execRiskPct,
                        rr: execRR,
                      })
                    }
                    className={`w-full h-11 rounded-xl font-bold text-xs uppercase tracking-wider transition cursor-pointer disabled:opacity-50 ${
                      execSide === "BUY"
                        ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                        : "bg-rose-500 hover:bg-rose-400 text-white"
                    }`}
                  >
                    {executing
                      ? "Sending to Bybit Demo..."
                      : `Execute Demo ${execSide} on Bybit`}
                  </button>
                </div>
              </div>

              {/* LIVE OPEN POSITIONS TABLE */}
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] overflow-hidden">
                <div className="px-5 py-4 border-b border-white/[0.06] flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      Live Open Positions on Bybit Demo ({openCount})
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Synced directly from your Bybit Demo Trading account — visible live in your Bybit mobile app.
                    </p>
                  </div>
                  <button
                    onClick={() => syncRealBybit(false)}
                    className="h-8 px-3 rounded-lg bg-white/[0.05] hover:bg-white/[0.1] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingBybit ? "animate-spin" : ""}`} />
                    Sync Now
                  </button>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-xs font-mono tabular-nums">
                    <thead className="text-[10px] uppercase text-slate-500 border-b border-white/[0.06] bg-[#060911]/60">
                      <tr>
                        <th className="text-left px-5 py-3">Contract</th>
                        <th className="text-left px-4 py-3">Side</th>
                        <th className="text-right px-4 py-3">Size</th>
                        <th className="text-right px-4 py-3">Entry</th>
                        <th className="text-right px-4 py-3">Mark</th>
                        <th className="text-right px-4 py-3">Hard SL / TP</th>
                        <th className="text-right px-4 py-3">Unrealized P&amp;L</th>
                        <th className="text-right px-5 py-3">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-white/[0.05]">
                      {!bybit?.positions?.length ? (
                        <tr>
                          <td colSpan={8} className="px-5 py-8 text-center text-slate-500 font-sans">
                            No open positions on Bybit Demo right now. Use an approved signal in{" "}
                            <button
                              onClick={() => selectNav("bots")}
                              className="text-emerald-400 hover:underline font-medium cursor-pointer"
                            >
                              AI Bots
                            </button>{" "}
                            or test one order above.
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
            </div>
          )}

          {/* ================================================================= */}
          {/* SECTION 6: STRATEGY LAB (LIVE-CANDLE BACKTESTER)                  */}
          {/* ================================================================= */}
          {section === "lab" && (
            <div className="space-y-6">
              <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-white flex items-center gap-2">
                      <FlaskConical className="w-4 h-4 text-sky-400" />
                      Live-Candle Strategy &amp; AI Filter Simulator
                    </h2>
                    <p className="text-xs text-slate-400 mt-0.5">
                      Pulls 1,000 real live hourly candles from Bybit or Gold/FX feeds and grades whether the setup survives a Prop-Firm evaluation.
                    </p>
                  </div>
                  <Link
                    href="/#verified-edge"
                    className="text-xs text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
                  >
                    2.25-Year Walk-Forward Report <ArrowUpRight className="w-3.5 h-3.5" />
                  </Link>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-center">
                  <select
                    value={btSymbol}
                    onChange={(e) => setBtSymbol(e.target.value)}
                    className="w-full rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-2.5 text-xs font-mono text-white leading-tight"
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
                    className="w-full rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-2.5 text-xs text-white leading-tight"
                  >
                    <option value="all">All 3 Strategies Combined</option>
                    <option value="vol_squeeze_breakout">Vol Squeeze Breakout</option>
                    <option value="trend_pullback">EMA20 Trend Pullback</option>
                    <option value="smc_sweep">SMC Liquidity Sweep</option>
                  </select>
                  <select
                    value={btAiMode}
                    onChange={(e) => setBtAiMode(e.target.value)}
                    className="w-full rounded-xl bg-[#060911] border border-white/[0.08] px-3 py-2.5 text-xs text-white leading-tight"
                  >
                    <option value="a_plus">AI A+ Filter (Top 10%)</option>
                    <option value="moderate">AI Moderate Filter</option>
                    <option value="off">Unfiltered Baseline Rules</option>
                  </select>
                  <button
                    onClick={runLiveBacktest}
                    disabled={btLoading}
                    className="w-full h-10 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50 transition"
                  >
                    {btLoading ? "Running Simulation..." : "Run Live Backtest"}
                  </button>
                </div>
              </section>

              {btResult ? (
                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-5">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono tabular-nums">
                    <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                      <div className="text-[11px] font-sans text-slate-400">Net Return</div>
                      <div
                        className={`text-xl font-bold mt-1 ${
                          btResult.returnPct >= 0 ? "text-emerald-400" : "text-rose-400"
                        }`}
                      >
                        {btResult.returnPct >= 0 ? "+" : ""}
                        {btResult.returnPct}%
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                      <div className="text-[11px] font-sans text-slate-400">Profit Factor</div>
                      <div className="text-xl font-bold text-white mt-1">
                        {btResult.profitFactor}
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                      <div className="text-[11px] font-sans text-slate-400">Max Drawdown</div>
                      <div className="text-xl font-bold text-sky-400 mt-1">
                        {btResult.maxDdPct}%
                      </div>
                    </div>
                    <div className="rounded-xl bg-[#060911] border border-white/[0.06] p-4">
                      <div className="text-[11px] font-sans text-slate-400">Prop Challenge Verdict</div>
                      <div className="text-xs font-bold text-emerald-400 mt-2">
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
              ) : (
                <div className="rounded-2xl bg-[#0b1120] border border-dashed border-white/[0.1] p-10 text-center space-y-3">
                  <p className="text-sm font-medium text-white">
                    No simulation run yet
                  </p>
                  <p className="text-xs text-slate-400 max-w-md mx-auto">
                    Pick any market above (like BTCUSDT or XAUUSD) and click <strong>Run Live Backtest</strong> to compare Unfiltered Rules against the AI A+ Filter on real live candles.
                  </p>
                </div>
              )}
            </div>
          )}

          {/* ================================================================= */}
          {/* SECTION 7: PLAN, BILLING & TELEGRAM ALERTS                        */}
          {/* ================================================================= */}
          {section === "billing" && (
            <div className="space-y-6">
              {/* Current Plan Banner */}
              <section className="rounded-2xl bg-gradient-to-r from-[#0b1120] via-[#0e172b] to-[#0b1120] border border-emerald-500/25 p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300">
                    Founder Workspace
                  </span>
                  <h2 className="text-lg font-bold text-white mt-2">
                    Commercial SaaS Plans (Ready for Paystack &amp; Stripe)
                  </h2>
                  <p className="text-xs text-slate-400 mt-1">
                    You have full Founder Access for your own accounts. Below are the exact customer-facing subscription tiers you can monetize when launching commercially.
                  </p>
                </div>
                {!user && (
                  <button
                    onClick={() => setAuthOpen(true)}
                    className="h-10 px-4 rounded-xl bg-white text-slate-950 font-semibold text-xs shrink-0 cursor-pointer hover:bg-slate-200 transition"
                  >
                    Sign In to Sync Workspace
                  </button>
                )}
              </section>

              {/* 3 Commercial Tiers */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  {
                    name: "Sandbox",
                    usd: "$0",
                    ngn: "₦0 / mo",
                    desc: "For testing strategies on Demo accounts before subscribing.",
                    features: [
                      "1 Demo Broker Connection",
                      "Live AI Market Scanner",
                      "Live-Candle Backtest Lab",
                    ],
                    highlight: false,
                  },
                  {
                    name: "Pro Automator",
                    usd: "$39",
                    ngn: "₦55,000 / mo",
                    desc: "For active crypto & forex traders running automated bots 24/7.",
                    features: [
                      "Up to 3 Live Accounts (Bybit + MT5)",
                      "All 3 AI Bot Strategies + Gatekeeper",
                      "TradingView Webhook Automation",
                      "Instant Telegram Fill & SL Alerts",
                    ],
                    highlight: true,
                  },
                  {
                    name: "Prop Desk",
                    usd: "$89",
                    ngn: "₦125,000 / mo",
                    desc: "For multi-account funded traders & small trading desks.",
                    features: [
                      "Unlimited MT5 Prop-Firm Bridges",
                      "Master-to-Slave Prop Account Copier",
                      "FTMO / FundedNext / The5ers Shield",
                      "Priority EU Execution Worker",
                    ],
                    highlight: false,
                  },
                ].map((tier) => (
                  <div
                    key={tier.name}
                    className={`rounded-2xl bg-[#0b1120] border p-6 flex flex-col justify-between gap-5 ${
                      tier.highlight ? "border-emerald-500/45" : "border-white/[0.07]"
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold text-white">{tier.name}</h3>
                        {tier.highlight && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300">
                            Most Popular
                          </span>
                        )}
                      </div>
                      <div>
                        <span className="text-3xl font-mono font-bold text-white">
                          {tier.usd}
                        </span>
                        <span className="text-xs text-slate-400"> / mo</span>
                        <div className="text-xs font-mono text-sky-400 mt-0.5">{tier.ngn}</div>
                      </div>
                      <p className="text-xs text-slate-400">{tier.desc}</p>
                      <ul className="space-y-2 pt-2 text-xs text-slate-300">
                        {tier.features.map((f) => (
                          <li key={f} className="flex items-center gap-2">
                            <Check className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    <button
                      onClick={() =>
                        toast.info("Paystack & Stripe checkout hooks connect in Milestone 3.")
                      }
                      className={`w-full h-9 rounded-xl text-xs font-semibold cursor-pointer transition ${
                        tier.highlight
                          ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                          : "bg-white/[0.06] hover:bg-white/[0.11] text-white"
                      }`}
                    >
                      {tier.highlight ? "Activate in Milestone 3" : "View Tier Details"}
                    </button>
                  </div>
                ))}
              </div>

              {/* Telegram Alerts & Workspace Security */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <Bell className="w-4 h-4 text-sky-400" />
                    <h3 className="text-sm font-bold text-white">Telegram Instant Trade Alerts</h3>
                  </div>
                  <p className="text-xs text-slate-400 leading-relaxed">
                    Receive instant Telegram notifications whenever an AI Bot enters a trade, moves SL to Break-Even (+1.5R), or triggers the Prop-Firm Drawdown Shield.
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <input
                      type="text"
                      placeholder="Enter your Telegram Chat ID (e.g. 612940281)"
                      value={telegramChatId}
                      onChange={(e) => setTelegramChatId(e.target.value)}
                      className="flex-1 h-10 rounded-xl bg-[#060911] border border-white/[0.08] px-3 text-xs font-mono text-white"
                    />
                    <button
                      onClick={() => {
                        if (!telegramChatId.trim()) {
                          toast.error("Enter your Telegram Chat ID first.");
                          return;
                        }
                        setTelegramSaved(true);
                        toast.success("Telegram Chat ID saved for this workspace");
                      }}
                      className="h-10 px-4 rounded-xl bg-sky-500 hover:bg-sky-400 text-slate-950 font-semibold text-xs cursor-pointer"
                    >
                      {telegramSaved ? "Saved ✓" : "Save Alert Target"}
                    </button>
                  </div>
                </section>

                <section className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-400" />
                    <h3 className="text-sm font-bold text-white">Workspace Security &amp; Custody</h3>
                  </div>
                  <div className="space-y-2 text-xs text-slate-400">
                    <div className="flex items-center justify-between py-1.5 border-b border-white/[0.05]">
                      <span>Signed-in Workspace</span>
                      <span className="font-mono text-slate-200">
                        {user ? user.email : "Guest Preview"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-1.5 border-b border-white/[0.05]">
                      <span>Execution Environment</span>
                      <span className="font-mono text-emerald-400">Bybit Demo V5 (Non-Custodial)</span>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <span>Withdrawal Permissions</span>
                      <span className="font-mono text-slate-200">Disabled by Design</span>
                    </div>
                  </div>
                </section>
              </div>
            </div>
          )}
        </main>
      </div>

      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={() => {
          setAuthOpen(false);
          loadWorkspace();
        }}
      />
    </div>
  );
}
