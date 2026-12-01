"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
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
  Crown,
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
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  TrendingDown,
  TrendingUp,
  Webhook,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  MARKETS,
  MarketInstrument,
  STRATEGY_CATALOG,
  SUPPORTED_BROKERS,
  TimeframeId,
} from "@/lib/markets";
import type { ChartPositionOverlay } from "./TerminalChart";
import type { AiScanSignal } from "@/app/api/ai/scan/route";
import HoldKillSwitch from "./HoldKillSwitch";
import { ThemeToggle } from "./ThemeProvider";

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
  strategyLabel: string;
  riskPct: number;
  aiMode: "a_plus" | "moderate" | "off";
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
  execution_venue: string;
  created_at: string;
}

interface CustomStrategyRow {
  id: string;
  name: string;
  description_prompt: string;
  symbols: string[];
  timeframe: string;
  rr_ratio: number;
  dispatch_mode: DispatchMode;
  is_active: boolean;
  admin_review_status: string;
  rule_spec: { humanSummary?: string; baseEngine?: string };
}

interface SavedAccountRow {
  id: string;
  label: string;
  broker_type: string;
  provider_tag?: string;
  environment: string;
  api_key_preview?: string;
  permissions_verified: boolean;
  equity: number;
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
    subtitle: "Scans BTC, ETH, SOL & BNB perpetuals across 15m/1h/4h for breakouts and pullbacks.",
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
    venue: "Bybit V5",
    strategyLabel: "Squeeze + Pullback + Donchian",
    riskPct: 0.5,
    aiMode: "a_plus",
    dispatchMode: "approve",
    enabled: true,
  },
  {
    id: "gold-prop-safe",
    name: "Gold & FX Prop-Safe Bot",
    subtitle: "SMC sweeps, Asia range raids & Killzone ORB sized strictly for prop challenges.",
    symbols: ["XAUTUSDT", "XAUUSD", "EURUSD", "NAS100"],
    venue: "Bybit / MT5 Bridge",
    strategyLabel: "SMC + Killzone + VWAP",
    riskPct: 0.5,
    aiMode: "a_plus",
    dispatchMode: "auto",
    enabled: true,
  },
  {
    id: "tv-signal-router",
    name: "TradingView Signal Bot",
    subtitle: "Receives TradingView alerts, applies AI & Prop Shield, and dispatches automatically.",
    symbols: ["Any TV Alert"],
    venue: "Bybit + MT5",
    strategyLabel: "Webhook Automation",
    riskPct: 0.5,
    aiMode: "moderate",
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
  Personal: { name: "Personal Account", softDaily: 4.0, maxDaily: 6.0, softTotal: 12.0, maxTotal: 15.0 },
};

const NAV_META: Record<NavSection, { title: string; subtitle: string }> = {
  overview: {
    title: "Overview",
    subtitle: "Live automation pipeline, pending trade approvals, and connected portfolio status.",
  },
  bots: {
    title: "AI Bots & Strategies",
    subtitle: "Configure Auto-Execute vs. Ask-Permission modes, scan live markets, or build custom rules.",
  },
  accounts: {
    title: "Connected Accounts",
    subtitle: "Link Bybit, MetaTrader 5, Binance, OKX, cTrader, Deriv, and TradingView securely.",
  },
  shield: {
    title: "Prop-Firm Risk Shield",
    subtitle: "Hard daily loss buffers, exchange-side Stop Losses, +1.5R Break-Even, and Kill-Switch.",
  },
  market: {
    title: "Live Market & Trades",
    subtitle: "Real-time candlestick charts, live open positions, and manual Demo testing.",
  },
  lab: {
    title: "Strategy Lab",
    subtitle: "Backtest strategies on 1,000 real live candles and check prop-challenge survival.",
  },
  billing: {
    title: "Plan & Alerts",
    subtitle: "Manage your DashPredy subscription (Paystack NGN / Stripe USD) and Telegram alerts.",
  },
};

function fmtUsd(n: number | undefined | null) {
  return Number(n || 0).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export default function BotControlCenter({
  initialEmail,
  initialRole,
  initialTier,
}: WorkspaceProps) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const isAdmin = initialRole === "admin" || initialRole === "super_admin";

  // Navigation
  const [section, setSection] = useState<NavSection>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [webhookToken, setWebhookToken] = useState("loading...");
  const [origin, setOrigin] = useState("https://dashpredy-app.vercel.app");

  // Live Bybit Demo Account State
  const [bybit, setBybit] = useState<BybitSyncState | null>(null);
  const [syncingBybit, setSyncingBybit] = useState(false);

  // Saved Per-User Accounts
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountRow[]>([]);
  const [newBrokerType, setNewBrokerType] = useState("BYBIT");
  const [newBrokerEnv, setNewBrokerEnv] = useState("DEMO");
  const [newBrokerLabel, setNewBrokerLabel] = useState("");
  const [newApiKey, setNewApiKey] = useState("");
  const [newApiSecret, setNewApiSecret] = useState("");
  const [savingAccount, setSavingAccount] = useState(false);

  // Bot Fleet, Approvals & Live AI Scanner
  const [bots, setBots] = useState<ManagedBot[]>(INITIAL_BOTS);
  const [approvals, setApprovals] = useState<TradeApprovalRow[]>([]);
  const [customStrategies, setCustomStrategies] = useState<CustomStrategyRow[]>([]);
  const [scanSignals, setScanSignals] = useState<AiScanSignal[]>([]);
  const [scanning, setScanning] = useState(false);
  const [lastScanAt, setLastScanAt] = useState<string | null>(null);
  const [scanLatencyMs, setScanLatencyMs] = useState<number | null>(null);
  const [scanTf, setScanTf] = useState<"5" | "15" | "60" | "240">("15");
  const [scanAiMode, setScanAiMode] = useState<"a_plus" | "moderate" | "off">("a_plus");
  const [autoScan, setAutoScan] = useState(false);
  const [executingSymbol, setExecutingSymbol] = useState<string | null>(null);

  // Custom Strategy Builder form
  const [csName, setCsName] = useState("");
  const [csPrompt, setCsPrompt] = useState("");
  const [csTimeframe, setCsTimeframe] = useState("15m");
  const [csRR, setCsRR] = useState(2.5);
  const [csDispatch, setCsDispatch] = useState<DispatchMode>("approve");
  const [csCompiling, setCsCompiling] = useState(false);

  // Prop Shield
  const [preset, setPreset] = useState<keyof typeof PROP_PRESETS>("FTMO");
  const [shieldLocked, setShieldLocked] = useState(false);
  const [hardSlOnly, setHardSlOnly] = useState(true);
  const [autoBreakeven, setAutoBreakeven] = useState(true);
  const [newsGuard, setNewsGuard] = useState(true);

  // Live Market & Manual Test Ticket
  const [market, setMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrice, setLivePrice] = useState<number>(0);
  const [execSymbol, setExecSymbol] = useState("BTCUSDT");
  const [execSide, setExecSide] = useState<"BUY" | "SELL">("BUY");
  const [execRiskPct, setExecRiskPct] = useState(0.5);
  const [execRR, setExecRR] = useState(2.5);
  const [executing, setExecuting] = useState(false);

  // Strategy Lab
  const [btSymbol, setBtSymbol] = useState("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState("all");
  const [btAiMode, setBtAiMode] = useState("a_plus");
  const [btLoading, setBtLoading] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  // Billing & Telegram
  const [checkoutBusy, setCheckoutBusy] = useState<string | null>(null);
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

  const loadPersistedData = useCallback(async () => {
    try {
      const [acctRes, appRes, stratRes] = await Promise.all([
        fetch("/api/accounts", { cache: "no-store" }),
        fetch("/api/approvals", { cache: "no-store" }),
        fetch("/api/strategies/compile", { cache: "no-store" }),
      ]);
      const [aJson, pJson, sJson] = await Promise.all([
        acctRes.json(),
        appRes.json(),
        stratRes.json(),
      ]);
      if (aJson.ok) setSavedAccounts(aJson.accounts || []);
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
        else setWebhookToken("not-provisioned");
      }
    } catch {}
  }, [supabase]);

  const runLiveAiScan = useCallback(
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
          if (!silent) toast.error(data.error || "AI scan failed");
          return;
        }
        setScanSignals(data.signals || []);
        setLastScanAt(
          new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
        );
        setScanLatencyMs(data.latencyMs || null);
        if (!silent) {
          toast.success(
            `Scanned ${data.signals?.length || 0} markets in ${data.latencyMs}ms · ${data.approvedCount} approved`
          );
        }
      } catch {
        if (!silent) toast.error("Network error running AI scan");
      } finally {
        setScanning(false);
      }
    },
    [scanTf, scanAiMode, execRR]
  );

  useEffect(() => {
    syncRealBybit(true);
    loadPersistedData();
    const id = setInterval(() => syncRealBybit(true), 20000);
    return () => clearInterval(id);
  }, [syncRealBybit, loadPersistedData]);

  useEffect(() => {
    if (!initialScanRef.current) {
      initialScanRef.current = true;
      runLiveAiScan(true);
    }
  }, [runLiveAiScan]);

  useEffect(() => {
    if (!autoScan || shieldLocked) return;
    const id = setInterval(() => runLiveAiScan(true), 60000);
    return () => clearInterval(id);
  }, [autoScan, shieldLocked, runLiveAiScan]);

  const executeBybitOrder = async (opts: {
    symbol: string;
    side: "BUY" | "SELL";
    riskPct?: number;
    rr?: number;
    fromScanner?: boolean;
  }) => {
    if (shieldLocked) {
      toast.error("Risk Shield Kill-Switch is locked.");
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
        `Filled (${data.latencyMs}ms): ${data.side} ${data.qty} ${data.symbol} · SL ${data.stopLoss} · TP ${data.takeProfit}`
      );
      setTimeout(() => syncRealBybit(true), 700);
    } catch {
      toast.error("Failed to execute on Bybit Demo");
    } finally {
      setExecuting(false);
      setExecutingSymbol(null);
    }
  };

  const queueForApproval = async (sig: AiScanSignal) => {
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
    if (!data.ok) {
      toast.error(data.error || "Could not queue approval");
      return;
    }
    toast.success(`Queued ${sig.symbol} in Ask-Permission Inbox`);
    loadPersistedData();
  };

  const decideApproval = async (id: string, action: "approve" | "reject") => {
    const res = await fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, action }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast.error(data.error || `Failed to ${action}`);
      return;
    }
    toast.success(
      action === "approve"
        ? `Approved & Executed (Order ${data.orderId})`
        : "Setup skipped"
    );
    loadPersistedData();
    if (action === "approve") setTimeout(() => syncRealBybit(true), 700);
  };

  const compileCustomStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    setCsCompiling(true);
    try {
      const res = await fetch("/api/strategies/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: csName,
          descriptionPrompt: csPrompt,
          timeframe: csTimeframe,
          rrRatio: csRR,
          dispatchMode: csDispatch,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Compilation failed");
        return;
      }
      toast.success(`Compiled & saved "${data.strategy.name}"`);
      setCsName("");
      setCsPrompt("");
      loadPersistedData();
    } finally {
      setCsCompiling(false);
    }
  };

  const saveBrokerConnection = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    try {
      const res = await fetch("/api/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brokerType: newBrokerType,
          providerTag: newBrokerType,
          environment: newBrokerEnv,
          label: newBrokerLabel || `${newBrokerType} ${newBrokerEnv}`,
          apiKey: newApiKey,
          apiSecret: newApiSecret,
        }),
      });
      const data = await res.json();
      if (!data.ok) {
        toast.error(data.error || "Could not save broker account");
        return;
      }
      toast.success("Encrypted & saved broker connection");
      setNewBrokerLabel("");
      setNewApiKey("");
      setNewApiSecret("");
      loadPersistedData();
    } finally {
      setSavingAccount(false);
    }
  };

  const removeBrokerConnection = async (id: string) => {
    const res = await fetch(`/api/accounts?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    const data = await res.json();
    if (data.ok) {
      toast.info("Connection removed");
      loadPersistedData();
    }
  };

  const startBillingCheckout = async (provider: "paystack" | "stripe", plan: "pro" | "enterprise") => {
    setCheckoutBusy(`${provider}-${plan}`);
    try {
      const res = await fetch("/api/billing/checkout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, plan }),
      });
      const data = await res.json();
      if (data.ok && data.checkoutUrl) {
        window.location.href = data.checkoutUrl;
        return;
      }
      toast.info(data.error || "Billing key not yet configured.");
    } finally {
      setCheckoutBusy(null);
    }
  };

  const moveBybitBreakeven = async (pos: BybitPosition) => {
    const res = await fetch("/api/bybit/breakeven", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: pos.symbol, entryPrice: pos.entryPrice }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Breakeven failed");
    toast.success(`${pos.symbol} SL moved to Breakeven (${pos.entryPrice})`);
    syncRealBybit(true);
  };

  const closeRealBybitPos = async (pos: BybitPosition) => {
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

  const triggerRealKillSwitch = async () => {
    setShieldLocked(true);
    setBots((prev) => prev.map((b) => ({ ...b, enabled: false })));
    const res = await fetch("/api/bybit/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flattenAll: true }),
    });
    const data = await res.json();
    toast.error(`KILL-SWITCH TRIGGERED · ${data.closedCount || 0} position(s) flattened.`);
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
      toast.success(`Simulated ${data.totalTrades} trades across ${data.barsCount} live candles`);
    } finally {
      setBtLoading(false);
    }
  };

  const pendingApprovals = approvals.filter((a) => a.status === "pending");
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

  const navGroups: {
    label: string;
    items: { id: NavSection; label: string; icon: React.ComponentType<{ className?: string }>; badge?: string }[];
  }[] = [
    {
      label: "Workspace",
      items: [
        {
          id: "overview",
          label: "Overview",
          icon: LayoutDashboard,
          badge: pendingApprovals.length ? `${pendingApprovals.length} pending` : undefined,
        },
        { id: "bots", label: "AI Bots", icon: Bot, badge: `${activeBotsCount} ON` },
        { id: "accounts", label: "Accounts", icon: Link2, badge: `${1 + savedAccounts.length}` },
        { id: "shield", label: "Risk Shield", icon: Shield, badge: shieldLocked ? "HALT" : undefined },
      ],
    },
    {
      label: "Tools",
      items: [
        { id: "market", label: "Live Market", icon: CandlestickChart, badge: openCount ? String(openCount) : undefined },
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

  const renderSidebar = () => (
    <div className="flex flex-col h-full">
      <div className="h-16 px-5 flex items-center justify-between border-b border-[var(--border)] shrink-0">
        <Link href="/" className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-sky-500 flex items-center justify-center shadow-md shadow-blue-600/20">
            <Activity className="w-4 h-4 text-white" />
          </div>
          <div>
            <div className="font-bold text-sm leading-none">DashPredy</div>
            <div className="text-[10px] font-medium text-[var(--text-subtle)] mt-0.5">
              AI Trading OS
            </div>
          </div>
        </Link>
        <button
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-[var(--text-muted)]"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
        {navGroups.map((group) => (
          <div key={group.label}>
            <div className="px-3 mb-2 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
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
                        ? "bg-blue-600 text-white shadow-md shadow-blue-600/20"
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
            </div>
          </div>
        ))}
      </nav>

      <div className="p-3 border-t border-[var(--border)] space-y-2 shrink-0">
        {isAdmin && (
          <Link
            href="/admin"
            className="w-full h-9 px-3 rounded-xl bg-indigo-600/10 hover:bg-indigo-600/20 text-indigo-700 dark:text-indigo-300 text-xs font-semibold flex items-center justify-between transition"
          >
            <span className="flex items-center gap-2">
              <Crown className="w-3.5 h-3.5" />
              Super-Admin Portal
            </span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </Link>
        )}

        <button
          onClick={() => selectNav("accounts")}
          className="w-full rounded-xl glass-pill p-3 text-left transition hover:border-blue-500/40 cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold flex items-center gap-1.5">
              <span
                className={`w-2 h-2 rounded-full ${
                  bybit?.ok ? "bg-emerald-500" : "bg-amber-400 animate-pulse"
                }`}
              />
              Bybit Demo V5
            </span>
            <span className="text-[10px] font-mono text-[var(--text-subtle)]">
              {bybit?.latencyMs ? `${bybit.latencyMs}ms` : "..."}
            </span>
          </div>
          <div className="text-xs font-mono font-semibold mt-1 tabular-nums">
            {bybit?.ok ? fmtUsd(bybit.totalEquity) : "Syncing..."}
          </div>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] flex">
      {/* DESKTOP LIQUID GLASS SIDEBAR */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r glass-nav sticky top-0 h-dvh">
        {renderSidebar()}
      </aside>

      {/* MOBILE DRAWER */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/40 backdrop-blur-sm"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-72 max-w-[85vw] glass-nav border-r h-full flex flex-col">
            {renderSidebar()}
          </aside>
        </div>
      )}

      {/* MAIN CONTENT */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* LIQUID GLASS TOP HEADER */}
        <header className="sticky top-0 z-30 h-16 border-b glass-nav px-4 sm:px-8 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl glass-pill"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs text-[var(--text-subtle)] hidden sm:inline">Workspace /</span>
                <h1 className="text-base font-bold truncate">{NAV_META[section].title}</h1>
              </div>
              <p className="text-xs text-[var(--text-muted)] truncate hidden md:block">
                {NAV_META[section].subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => selectNav("shield")}
              className={`hidden sm:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl text-xs font-semibold border transition cursor-pointer ${
                shieldLocked
                  ? "bg-rose-500/10 border-rose-500/30 text-rose-600 dark:text-rose-400"
                  : "glass-pill text-blue-700 dark:text-sky-300"
              }`}
            >
              {shieldLocked ? <ShieldAlert className="w-3.5 h-3.5" /> : <ShieldCheck className="w-3.5 h-3.5" />}
              <span>{shieldLocked ? "Halted" : `${activePreset.name} Shield`}</span>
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
              title={`Signed in as ${initialEmail} (${initialRole})`}
            >
              <span className="max-w-[110px] truncate hidden sm:inline">{initialEmail}</span>
              <LogOut className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-8 py-6 space-y-6">
          {/* ================= SECTION 1: OVERVIEW ================= */}
          {section === "overview" && (
            <>
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <h2 className="text-2xl font-bold tracking-tight">Trading Overview</h2>
                  <p className="text-sm text-[var(--text-muted)] mt-0.5">
                    Connected accounts, automated AI bots, and Ask-Permission approvals at a glance.
                  </p>
                </div>
                <div className="flex items-center gap-2.5">
                  <button
                    onClick={() => {
                      selectNav("bots");
                      runLiveAiScan(false);
                    }}
                    className="h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs inline-flex items-center gap-2 transition cursor-pointer shadow-md shadow-blue-600/20"
                  >
                    <Radar className="w-4 h-4" />
                    Scan Markets Now
                  </button>
                  <button
                    onClick={() => selectNav("accounts")}
                    className="h-10 px-4 rounded-xl glass-pill font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    Add Broker <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>

              {/* PENDING APPROVALS INBOX (ASK-PERMISSION MODE) */}
              {pendingApprovals.length > 0 && (
                <section className="glass-panel rounded-3xl p-5 border-blue-500/35 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2 text-sm font-bold text-blue-700 dark:text-sky-300">
                      <Bell className="w-4 h-4" />
                      Pending Trade Approvals ({pendingApprovals.length})
                    </div>
                    <span className="text-xs text-[var(--text-muted)]">Ask-Permission Mode</span>
                  </div>
                  <div className="space-y-2.5">
                    {pendingApprovals.map((item) => (
                      <div
                        key={item.id}
                        className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div>
                          <div className="flex items-center gap-2 text-sm font-bold font-mono">
                            <span>{item.symbol}</span>
                            <span
                              className={`text-[11px] px-2 py-0.5 rounded-md ${
                                item.side === "BUY"
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              }`}
                            >
                              {item.side}
                            </span>
                            <span className="text-xs font-sans font-medium text-[var(--text-muted)]">
                              {item.strategy_name} · AI {item.ai_confidence}%
                            </span>
                          </div>
                          <div className="text-xs text-[var(--text-muted)] mt-1">
                            Entry {item.entry_price} · SL {item.sl_price} · TP {item.tp_price} — {item.reason}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            onClick={() => decideApproval(item.id, "approve")}
                            className="h-9 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                          >
                            Approve &amp; Execute
                          </button>
                          <button
                            onClick={() => decideApproval(item.id, "reject")}
                            className="h-9 px-3 rounded-xl glass-pill text-xs font-semibold cursor-pointer"
                          >
                            Skip
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </section>
              )}

              {/* 4-STEP LIVE AUTOMATION FLOW */}
              <section className="glass-panel rounded-3xl p-5 sm:p-6">
                <div className="flex items-center justify-between mb-4">
                  <h3 className="text-sm font-bold">Live Automation Pipeline</h3>
                  <span className="text-xs text-[var(--text-subtle)]">Click any stage to configure</span>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  {[
                    {
                      step: "01",
                      title: "Market Signals",
                      desc: "8+ live symbols · 5m to 4h + TradingView",
                      status: "Live",
                      target: "market" as NavSection,
                    },
                    {
                      step: "02",
                      title: "AI Gatekeeper",
                      desc: `${activeBotsCount} bots · ${approvedSignalsCount} approved · ${customStrategies.length} custom`,
                      status: activeBotsCount > 0 ? "Armed" : "Paused",
                      target: "bots" as NavSection,
                    },
                    {
                      step: "03",
                      title: "Prop Risk Shield",
                      desc: `${activePreset.name} · ${activePreset.softDaily}% daily halt · Hard SL`,
                      status: shieldLocked ? "Halted" : "Active",
                      target: "shield" as NavSection,
                    },
                    {
                      step: "04",
                      title: "Connected Brokers",
                      desc: bybit?.ok ? `Bybit Demo ${fmtUsd(bybit.totalEquity)} + ${savedAccounts.length} saved` : "Syncing...",
                      status: bybit?.ok ? "Connected" : "Syncing",
                      target: "accounts" as NavSection,
                    },
                  ].map((node) => (
                    <button
                      key={node.step}
                      onClick={() => selectNav(node.target)}
                      className="group rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] hover:border-blue-500/40 p-4 text-left transition cursor-pointer"
                    >
                      <div className="flex items-center justify-between mb-2">
                        <span className="text-[10px] font-mono font-semibold text-[var(--text-subtle)]">
                          STEP {node.step}
                        </span>
                        <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-blue-600/10 text-blue-700 dark:bg-sky-400/15 dark:text-sky-300">
                          {node.status}
                        </span>
                      </div>
                      <div className="text-sm font-bold flex items-center justify-between">
                        <span>{node.title}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-[var(--text-subtle)] group-hover:translate-x-0.5 transition" />
                      </div>
                      <p className="text-xs text-[var(--text-muted)] mt-1">{node.desc}</p>
                    </button>
                  ))}
                </div>
              </section>

              {/* 4 KPI CARDS */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">Connected Demo Equity</div>
                  <div className="text-2xl font-mono font-bold mt-1.5 tabular-nums">
                    {bybit?.ok ? fmtUsd(bybit.totalEquity) : "—"}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono">
                    USDT Margin: {bybit?.ok ? fmtUsd(bybit.usdtBalance) : "—"}
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">Live Unrealized P&amp;L</div>
                  <div
                    className={`text-2xl font-mono font-bold mt-1.5 tabular-nums ${
                      (bybit?.unrealisedPnl || 0) >= 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {(bybit?.unrealisedPnl || 0) >= 0 ? "+" : ""}
                    {fmtUsd(bybit?.unrealisedPnl || 0)}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    {openCount} open position{openCount === 1 ? "" : "s"}
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">AI Bots &amp; Custom Rules</div>
                  <div className="text-2xl font-mono font-bold mt-1.5">
                    {activeBotsCount} <span className="text-sm font-normal text-[var(--text-muted)]">active</span>
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    {customStrategies.length} custom strategy rule(s)
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">Prop Shield Headroom</div>
                  <div className="text-2xl font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-1.5">
                    {(100 - dailyUsedRatio).toFixed(0)}% Safe
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    {dailyLossPct.toFixed(2)}% / {activePreset.softDaily}% ({activePreset.name})
                  </div>
                </div>
              </div>

              {/* BOTTOM 2-COL */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="glass-panel rounded-3xl p-5 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold">Active AI Bots</h3>
                    <button
                      onClick={() => selectNav("bots")}
                      className="text-xs text-blue-600 dark:text-sky-400 font-semibold cursor-pointer"
                    >
                      Manage all →
                    </button>
                  </div>
                  {bots.map((b) => (
                    <div
                      key={b.id}
                      className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-3.5 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-semibold flex items-center gap-2">
                          <span className="truncate">{b.name}</span>
                          <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-md bg-blue-600/10 text-blue-700 dark:bg-sky-400/15 dark:text-sky-300">
                            {b.dispatchMode === "auto"
                              ? "Auto-Execute"
                              : b.dispatchMode === "approve"
                              ? "Ask Permission"
                              : "Notify"}
                          </span>
                        </div>
                        <div className="text-xs text-[var(--text-muted)] mt-0.5 truncate">
                          {b.symbols.join(" · ")}
                        </div>
                      </div>
                      <button
                        onClick={() =>
                          setBots((prev) =>
                            prev.map((x) => (x.id === b.id ? { ...x, enabled: !x.enabled } : x))
                          )
                        }
                        className={`relative w-11 h-6 rounded-full transition cursor-pointer shrink-0 ${
                          b.enabled ? "bg-blue-600" : "bg-slate-400/40"
                        }`}
                        aria-label={`Toggle ${b.name}`}
                      >
                        <span
                          className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                            b.enabled ? "translate-x-5" : "translate-x-0"
                          }`}
                        />
                      </button>
                    </div>
                  ))}
                </section>

                <section className="glass-panel rounded-3xl p-5 space-y-3.5">
                  <div className="flex items-center justify-between">
                    <h3 className="text-sm font-bold">Open Positions ({openCount})</h3>
                    <button
                      onClick={() => selectNav("market")}
                      className="text-xs text-blue-600 dark:text-sky-400 font-semibold cursor-pointer"
                    >
                      Live Market →
                    </button>
                  </div>
                  {!bybit?.positions?.length ? (
                    <div className="rounded-2xl bg-[var(--input-bg)] border border-dashed border-[var(--border-strong)] p-7 text-center text-xs text-[var(--text-muted)]">
                      No open positions right now. Open AI Bots to scan live markets or test an order in Live Market.
                    </div>
                  ) : (
                    bybit.positions.map((p) => (
                      <div
                        key={`${p.symbol}-${p.side}`}
                        className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-3.5 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-mono font-bold text-sm flex items-center gap-2">
                            {p.symbol}
                            <span
                              className={`text-[10px] px-2 py-0.5 rounded ${
                                p.side === "BUY"
                                  ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                  : "bg-rose-500/15 text-rose-700 dark:text-rose-300"
                              }`}
                            >
                              {p.side} {p.size}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                            Entry {p.entryPrice} · SL {p.stopLoss || "—"} · TP {p.takeProfit || "—"}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <span
                            className={`text-sm font-mono font-bold ${
                              p.unrealisedPnl >= 0
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-rose-600 dark:text-rose-400"
                            }`}
                          >
                            {p.unrealisedPnl >= 0 ? "+" : ""}
                            {fmtUsd(p.unrealisedPnl)}
                          </span>
                          <button
                            onClick={() => moveBybitBreakeven(p)}
                            className="px-2.5 py-1 rounded-lg glass-pill text-[11px] font-semibold cursor-pointer"
                          >
                            SL → BE
                          </button>
                          <button
                            onClick={() => closeRealBybitPos(p)}
                            className="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold cursor-pointer"
                          >
                            Close
                          </button>
                        </div>
                      </div>
                    ))
                  )}
                </section>
              </div>
            </>
          )}

          {/* ================= SECTION 2: AI BOTS & CUSTOM STRATEGY BUILDER ================= */}
          {section === "bots" && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-xl font-bold">AI Bots &amp; Strategy Library (12 Engines)</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Switch any bot between Full Auto-Execute and Ask-Permission, or compile your own custom rule strategy.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={() => setAutoScan((v) => !v)}
                    className={`h-9 px-3.5 rounded-xl text-xs font-semibold border cursor-pointer transition ${
                      autoScan
                        ? "bg-blue-600/15 border-blue-500/40 text-blue-700 dark:text-sky-300"
                        : "glass-pill"
                    }`}
                  >
                    Auto-Scan (60s): {autoScan ? "ON" : "OFF"}
                  </button>
                  <button
                    onClick={() => runLiveAiScan(false)}
                    disabled={scanning}
                    className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs inline-flex items-center gap-2 cursor-pointer"
                  >
                    <Radar className={`w-4 h-4 ${scanning ? "animate-spin" : ""}`} />
                    {scanning ? "Scanning..." : "Scan 8 Live Markets"}
                  </button>
                </div>
              </div>

              {/* 3 BOT FLEET CARDS WITH AUTO vs ASK-PERMISSION SELECTOR */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {bots.map((bot) => (
                  <div key={bot.id} className="glass-panel rounded-3xl p-5 flex flex-col justify-between gap-4">
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold">{bot.name}</h3>
                          <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
                            {bot.subtitle}
                          </p>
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

                      <div>
                        <label className="text-[10px] uppercase tracking-wider font-semibold text-[var(--text-subtle)] block mb-1">
                          Execution Mode
                        </label>
                        <select
                          value={bot.dispatchMode}
                          onChange={(e) => {
                            const val = e.target.value as DispatchMode;
                            setBots((prev) =>
                              prev.map((x) => (x.id === bot.id ? { ...x, dispatchMode: val } : x))
                            );
                            toast.success(`${bot.name} mode set to ${val.toUpperCase()}`);
                          }}
                          className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-medium"
                        >
                          <option value="auto">Full Auto-Execute (24/7 Docker Engine)</option>
                          <option value="approve">Ask Permission (1-Tap Approval)</option>
                          <option value="notify_only">Notify Only (Alert Without Trade)</option>
                        </select>
                      </div>
                    </div>
                    <div className="text-[11px] font-mono text-[var(--text-muted)] pt-2 border-t border-[var(--border)] flex justify-between">
                      <span>{bot.venue}</span>
                      <span>Risk {bot.riskPct}%</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* CUSTOM STRATEGY BUILDER */}
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold flex items-center gap-2">
                      <Plus className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                      Custom Strategy Builder (Compiled to Safe Rule Engine)
                    </h3>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Describe your entry idea in plain English — DashPredy compiles it into deterministic rules, applies the AI Gatekeeper, and syncs it to your workspace.
                    </p>
                  </div>
                  <span className="text-[11px] font-mono text-[var(--text-subtle)]">
                    {STRATEGY_CATALOG.length} built-in engines available
                  </span>
                </div>

                <form onSubmit={compileCustomStrategy} className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                  <input
                    required
                    value={csName}
                    onChange={(e) => setCsName(e.target.value)}
                    placeholder="Strategy Name (e.g. London Gold Sweep)"
                    className="lg:col-span-3 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs"
                  />
                  <input
                    required
                    value={csPrompt}
                    onChange={(e) => setCsPrompt(e.target.value)}
                    placeholder="Describe rules: e.g. Liquidity sweep during London open with 4h trend alignment and tight SL"
                    className="lg:col-span-5 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs"
                  />
                  <select
                    value={csTimeframe}
                    onChange={(e) => setCsTimeframe(e.target.value)}
                    className="lg:col-span-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 py-2.5 text-xs font-mono"
                  >
                    <option value="5m">5m</option>
                    <option value="15m">15m</option>
                    <option value="1h">1h</option>
                    <option value="4h">4h</option>
                  </select>
                  <select
                    value={csDispatch}
                    onChange={(e) => setCsDispatch(e.target.value as DispatchMode)}
                    className="lg:col-span-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 py-2.5 text-xs"
                  >
                    <option value="approve">Ask</option>
                    <option value="auto">Auto</option>
                  </select>
                  <button
                    type="submit"
                    disabled={csCompiling}
                    className="lg:col-span-2 h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {csCompiling ? "Compiling..." : "Compile & Save"}
                  </button>
                </form>

                {customStrategies.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2">
                    {customStrategies.map((cs) => (
                      <div
                        key={cs.id}
                        className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4 space-y-1"
                      >
                        <div className="flex items-center justify-between text-xs font-bold">
                          <span>{cs.name}</span>
                          <span className="font-mono text-[10px] uppercase px-2 py-0.5 rounded bg-blue-600/10 text-blue-700 dark:text-sky-300">
                            {cs.timeframe} · {cs.dispatch_mode}
                          </span>
                        </div>
                        <p className="text-[11px] text-[var(--text-muted)]">
                          {cs.rule_spec?.humanSummary || cs.description_prompt}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* LIVE AI GATEKEEPER MARKET SCAN */}
              <section className="glass-panel rounded-3xl overflow-hidden">
                <div className="p-5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                      Live AI Gatekeeper Scanner
                    </h3>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Scores live candles across multiple timeframes. Queue any setup into Ask-Permission or execute directly on Bybit Demo.
                      {lastScanAt && (
                        <span className="font-mono ml-1.5">
                          ({lastScanAt}
                          {scanLatencyMs ? ` · ${scanLatencyMs}ms` : ""})
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={scanTf}
                      onChange={(e) => setScanTf(e.target.value as "5" | "15" | "60" | "240")}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono"
                    >
                      <option value="5">5m</option>
                      <option value="15">15m</option>
                      <option value="60">1h</option>
                      <option value="240">4h</option>
                    </select>
                    <select
                      value={scanAiMode}
                      onChange={(e) => setScanAiMode(e.target.value as "a_plus" | "moderate" | "off")}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs"
                    >
                      <option value="a_plus">AI A+ (≥76%)</option>
                      <option value="moderate">AI Moderate (≥65%)</option>
                      <option value="off">Rules Only (≥52%)</option>
                    </select>
                  </div>
                </div>

                <div className="divide-y divide-[var(--border)]">
                  {scanSignals.map((sig) => (
                    <div
                      key={sig.symbol}
                      className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-bold text-sm">{sig.symbol}</span>
                          <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                            {sig.price.toFixed(sig.decimals)}
                          </span>
                          <span className="text-[11px] px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06]">
                            {sig.regime}
                          </span>
                          <span
                            className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                              sig.verdict === "APPROVED"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : sig.verdict === "WATCHING"
                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                : "bg-slate-500/10 text-[var(--text-muted)]"
                            }`}
                          >
                            {sig.verdict}
                          </span>
                          {sig.side !== "NEUTRAL" && (
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-mono font-bold ${
                                sig.side === "BUY"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-rose-600 dark:text-rose-400"
                              }`}
                            >
                              {sig.side === "BUY" ? <TrendingUp className="w-3.5 h-3.5" /> : <TrendingDown className="w-3.5 h-3.5" />}
                              {sig.side} · {sig.setup}
                            </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--text-muted)]">{sig.reason}</p>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 shrink-0">
                        <div className="w-24">
                          <div className="flex justify-between text-[11px] font-mono mb-1">
                            <span>AI</span>
                            <strong>{sig.aiConfidence}%</strong>
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-500/20 overflow-hidden">
                            <div
                              className="h-full bg-blue-600 dark:bg-sky-400 rounded-full"
                              style={{ width: `${sig.aiConfidence}%` }}
                            />
                          </div>
                        </div>

                        {sig.side !== "NEUTRAL" && (
                          <button
                            onClick={() => queueForApproval(sig)}
                            className="h-9 px-3 rounded-xl glass-pill text-xs font-semibold cursor-pointer"
                          >
                            Queue Approval
                          </button>
                        )}

                        {sig.canExecuteOnBybit ? (
                          <button
                            disabled={executingSymbol === sig.symbol || sig.side === "NEUTRAL" || shieldLocked}
                            onClick={() =>
                              executeBybitOrder({
                                symbol: sig.symbol,
                                side: sig.side === "SELL" ? "SELL" : "BUY",
                                fromScanner: true,
                              })
                            }
                            className="h-9 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                          >
                            <Play className="w-3 h-3" />
                            {executingSymbol === sig.symbol ? "Sending..." : "Execute"}
                          </button>
                        ) : (
                          <button
                            onClick={() => selectNav("accounts")}
                            className="h-9 px-3 rounded-xl glass-pill text-xs font-semibold text-blue-600 dark:text-sky-400 cursor-pointer"
                          >
                            MT5 Bridge →
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* ================= SECTION 3: MULTI-BROKER ACCOUNTS ================= */}
          {section === "accounts" && (
            <div className="space-y-6">
              {/* Connect New Broker API Form (Encrypted AES-256-GCM) */}
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <div>
                  <h2 className="text-base font-bold">Connect a Broker or Prop-Firm API</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Keys are encrypted server-side with AES-256-GCM. Always disable withdrawal permissions when creating exchange keys.
                  </p>
                </div>

                <form onSubmit={saveBrokerConnection} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                  <select
                    value={newBrokerType}
                    onChange={(e) => setNewBrokerType(e.target.value)}
                    className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-semibold"
                  >
                    {SUPPORTED_BROKERS.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newBrokerEnv}
                    onChange={(e) => setNewBrokerEnv(e.target.value)}
                    className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                  >
                    <option value="DEMO">DEMO</option>
                    <option value="LIVE">LIVE</option>
                  </select>
                  <input
                    value={newBrokerLabel}
                    onChange={(e) => setNewBrokerLabel(e.target.value)}
                    placeholder="Account Label (e.g. FTMO 100k)"
                    className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs"
                  />
                  <input
                    value={newApiKey}
                    onChange={(e) => setNewApiKey(e.target.value)}
                    placeholder="API Key / Token"
                    className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                  />
                  <input
                    type="password"
                    value={newApiSecret}
                    onChange={(e) => setNewApiSecret(e.target.value)}
                    placeholder="API Secret (if required)"
                    className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                  />
                  <button
                    type="submit"
                    disabled={savingAccount}
                    className="h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {savingAccount ? "Encrypting..." : "Save Connection"}
                  </button>
                </form>

                {savedAccounts.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 pt-2">
                    {savedAccounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold truncate">{acc.label}</div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)]">
                            {acc.provider_tag || acc.broker_type} · {acc.environment}
                            {acc.api_key_preview ? ` · ${acc.api_key_preview}` : ""}
                          </div>
                        </div>
                        <button
                          onClick={() => removeBrokerConnection(acc.id)}
                          className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-rose-600 cursor-pointer"
                          title="Disconnect account"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* MT5 + TRADINGVIEW 2-COLUMN */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <span className="text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-blue-600/10 text-blue-700 dark:bg-sky-400/15 dark:text-sky-300">
                      Non-Custodial · Zero Password Needed
                    </span>
                    <h3 className="text-base font-bold">MetaTrader 5 &amp; Prop-Firm EA Bridge</h3>
                    <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                      Works on FTMO, FundedNext, The5ers, FundingPips, Exness, and any MT5 broker. One chart executes across all symbols.
                    </p>
                    <ol className="text-xs space-y-2 list-decimal pl-4 text-[var(--text-muted)]">
                      <li>Download <code className="font-mono text-blue-600 dark:text-sky-400">DashPredyBridge.mq5</code> into <code className="font-mono">MQL5/Experts/</code>.</li>
                      <li>In MT5: <strong>Tools → Options → Expert Advisors</strong> → Allow WebRequest for <code className="font-mono whitespace-nowrap">https://dashpredy-app.vercel.app</code>.</li>
                      <li>Attach to any single chart — live balance &amp; automated fills sync every second.</li>
                    </ol>
                  </div>
                  <a
                    href="/api/ea/download?token=dashpredy-mt5-bridge"
                    className="h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs inline-flex items-center justify-center gap-2 transition"
                  >
                    <Download className="w-4 h-4" />
                    Download DashPredyBridge.mq5
                  </a>
                </section>

                <section className="glass-panel rounded-3xl p-6 flex flex-col justify-between gap-4">
                  <div className="space-y-3">
                    <span className="text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-amber-500/15 text-amber-700 dark:text-amber-300">
                      TradingView Automation
                    </span>
                    <h3 className="text-base font-bold flex items-center gap-2">
                      <Webhook className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                      Personal TradingView Webhook URL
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
                          toast.success("Webhook URL copied");
                        }}
                        className="px-3 rounded-xl glass-pill text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" /> Copy
                      </button>
                    </div>
                    <pre className="rounded-2xl bg-slate-900 text-slate-100 p-3.5 text-[11px] font-mono overflow-x-auto">
{`{
  "symbol": "{{ticker}}",
  "side": "BUY",
  "price": {{close}},
  "execute_on_bybit": true
}`}
                    </pre>
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ================= SECTION 4: PROP RISK SHIELD ================= */}
          {section === "shield" && (
            <div className="space-y-6 max-w-4xl">
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <h2 className="text-base font-bold">Prop-Firm Rule Profile</h2>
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
                        className={`rounded-2xl p-4 text-left border transition cursor-pointer ${
                          active
                            ? "bg-blue-600/10 border-blue-600 dark:border-sky-400"
                            : "bg-[var(--input-bg)] border-[var(--border)]"
                        }`}
                      >
                        <div className="text-sm font-bold flex items-center justify-between">
                          {p.name}
                          {active && <Check className="w-4 h-4 text-blue-600 dark:text-sky-400" />}
                        </div>
                        <div className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 mt-1.5">
                          Daily: {p.softDaily}% / {p.maxDaily}%
                        </div>
                        <div className="text-[11px] font-mono text-[var(--text-muted)]">
                          Max: {p.softTotal}% / {p.maxTotal}%
                        </div>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
                  {[
                    { label: "Exchange-Side Hard SL", on: hardSlOnly, toggle: () => setHardSlOnly((v) => !v) },
                    { label: "Auto Break-Even (+1.5R)", on: autoBreakeven, toggle: () => setAutoBreakeven((v) => !v) },
                    { label: "High-Impact News Filter", on: newsGuard, toggle: () => setNewsGuard((v) => !v) },
                  ].map((r) => (
                    <div
                      key={r.label}
                      className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4 flex items-center justify-between"
                    >
                      <span className="text-xs font-semibold">{r.label}</span>
                      <button
                        onClick={r.toggle}
                        className={`text-[11px] font-semibold px-2.5 py-1 rounded-lg cursor-pointer ${
                          r.on
                            ? "bg-blue-600 text-white"
                            : "bg-slate-500/15 text-[var(--text-muted)]"
                        }`}
                      >
                        {r.on ? "ON" : "OFF"}
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              <section className="glass-panel rounded-3xl p-6 border-rose-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h3 className="text-sm font-bold text-rose-600 dark:text-rose-400 flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4" /> Emergency Flatten All Kill-Switch
                  </h3>
                  <p className="text-xs text-[var(--text-muted)] mt-1">
                    Closes every open position immediately via reduce-only market orders and halts all AI bots.
                  </p>
                </div>
                <div className="w-full sm:w-64 shrink-0">
                  {shieldLocked ? (
                    <button
                      onClick={() => {
                        setShieldLocked(false);
                        toast.success("Risk Shield unlocked");
                      }}
                      className="w-full h-10 rounded-xl bg-blue-600 text-white font-bold text-xs uppercase cursor-pointer"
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

          {/* ================= SECTION 5: LIVE MARKET ================= */}
          {section === "market" && (
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
              <div className="lg:col-span-8 glass-panel rounded-3xl overflow-hidden flex flex-col">
                <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 overflow-x-auto">
                    {MARKETS.slice(0, 8).map((m) => (
                      <button
                        key={m.symbol}
                        onClick={() => {
                          setMarket(m);
                          if (m.symbol.endsWith("USDT")) setExecSymbol(m.symbol);
                        }}
                        className={`px-2.5 py-1.5 rounded-lg text-xs font-mono font-semibold cursor-pointer ${
                          market.symbol === m.symbol
                            ? "bg-blue-600 text-white"
                            : "bg-black/[0.04] dark:bg-white/[0.05] text-[var(--text-muted)]"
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
                          timeframe === tf ? "bg-blue-600 text-white font-bold" : "text-[var(--text-muted)]"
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
                    onLivePrice={(p) => setLivePrice(p)}
                  />
                </div>
              </div>

              <div className="lg:col-span-4 glass-panel rounded-3xl p-5 flex flex-col justify-between gap-4">
                <div className="space-y-4">
                  <div>
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-blue-600/10 text-blue-700 dark:text-sky-300">
                      Manual Demo Test Ticket
                    </span>
                    <h2 className="text-sm font-bold mt-2">Verify Live Bybit Execution</h2>
                  </div>

                  <select
                    value={execSymbol}
                    onChange={(e) => setExecSymbol(e.target.value)}
                    className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                  >
                    <option value="BTCUSDT">BTCUSDT — Bitcoin Perp</option>
                    <option value="ETHUSDT">ETHUSDT — Ethereum Perp</option>
                    <option value="SOLUSDT">SOLUSDT — Solana Perp</option>
                    <option value="BNBUSDT">BNBUSDT — BNB Perp</option>
                    <option value="XAUTUSDT">XAUTUSDT — Gold 1:1 Perp</option>
                  </select>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      onClick={() => setExecSide("BUY")}
                      className={`h-10 rounded-xl text-xs font-bold cursor-pointer ${
                        execSide === "BUY"
                          ? "bg-emerald-600 text-white"
                          : "bg-[var(--input-bg)] border border-[var(--border)]"
                      }`}
                    >
                      LONG / BUY
                    </button>
                    <button
                      onClick={() => setExecSide("SELL")}
                      className={`h-10 rounded-xl text-xs font-bold cursor-pointer ${
                        execSide === "SELL"
                          ? "bg-rose-600 text-white"
                          : "bg-[var(--input-bg)] border border-[var(--border)]"
                      }`}
                    >
                      SHORT / SELL
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={execRiskPct}
                      onChange={(e) => setExecRiskPct(Number(e.target.value))}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                    >
                      <option value={0.25}>0.25% Risk</option>
                      <option value={0.5}>0.50% Risk</option>
                      <option value={1.0}>1.00% Risk</option>
                    </select>
                    <select
                      value={execRR}
                      onChange={(e) => setExecRR(Number(e.target.value))}
                      className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs font-mono"
                    >
                      <option value={2.0}>2.0R Target</option>
                      <option value={2.5}>2.5R Target</option>
                      <option value={3.0}>3.0R Target</option>
                    </select>
                  </div>

                  <div className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-3 text-xs space-y-1">
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Live Mark</span>
                      <span className="font-mono font-semibold">
                        {livePrice ? livePrice.toFixed(market.decimals) : "Streaming..."}
                      </span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-[var(--text-muted)]">Hard SL &amp; TP</span>
                      <span className="font-mono text-emerald-600 dark:text-emerald-400">Auto Exchange-Side</span>
                    </div>
                  </div>
                </div>

                <button
                  disabled={executing || shieldLocked}
                  onClick={() => executeBybitOrder({ symbol: execSymbol, side: execSide })}
                  className="w-full h-11 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-bold text-xs uppercase cursor-pointer disabled:opacity-50"
                >
                  {executing ? "Sending..." : `Execute Demo ${execSide}`}
                </button>
              </div>
            </div>
          )}

          {/* ================= SECTION 6: STRATEGY LAB ================= */}
          {section === "lab" && (
            <div className="space-y-6">
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <h2 className="text-base font-bold">Live-Candle Strategy Backtester</h2>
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
                    <option value="moderate">AI Moderate</option>
                    <option value="off">Unfiltered Baseline</option>
                  </select>
                  <button
                    onClick={runLiveBacktest}
                    disabled={btLoading}
                    className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {btLoading ? "Running..." : "Run Live Backtest"}
                  </button>
                </div>
              </section>

              {btResult && (
                <section className="glass-panel rounded-3xl p-6 space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono">
                    <div className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Net Return</div>
                      <div className="text-xl font-bold mt-1">{btResult.returnPct}%</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Profit Factor</div>
                      <div className="text-xl font-bold mt-1">{btResult.profitFactor}</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Max Drawdown</div>
                      <div className="text-xl font-bold mt-1">{btResult.maxDdPct}%</div>
                    </div>
                    <div className="rounded-2xl bg-[var(--input-bg)] border border-[var(--border)] p-4">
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

          {/* ================= SECTION 7: BILLING & ALERTS ================= */}
          {section === "billing" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {[
                  { id: "free", name: "Sandbox", usd: "$0", ngn: "₦0 / mo", items: ["1 Demo Broker", "Live AI Scanner", "Strategy Lab"] },
                  { id: "pro", name: "Pro Automator", usd: "$39", ngn: "₦55,000 / mo", items: ["3 Live/Demo Accounts", "Auto-Execute & Ask-Permission", "12 Strategies + Custom Builder"] },
                  { id: "enterprise", name: "Prop Desk", usd: "$89", ngn: "₦125,000 / mo", items: ["Unlimited MT5 Bridges", "Multi-Account Copier", "Unlimited Custom Strategies"] },
                ].map((tier) => (
                  <div
                    key={tier.id}
                    className={`glass-panel rounded-3xl p-6 flex flex-col justify-between gap-5 ${
                      tier.id === "pro" ? "ring-2 ring-blue-600 dark:ring-sky-400" : ""
                    }`}
                  >
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-bold">{tier.name}</h3>
                        {initialTier === tier.id && (
                          <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">
                            Current Plan
                          </span>
                        )}
                      </div>
                      <div>
                        <span className="text-3xl font-mono font-bold">{tier.usd}</span>
                        <span className="text-xs text-[var(--text-muted)]"> / mo</span>
                        <div className="text-xs font-mono text-blue-600 dark:text-sky-400 mt-0.5">{tier.ngn}</div>
                      </div>
                      <ul className="space-y-2 text-xs text-[var(--text-muted)]">
                        {tier.items.map((f) => (
                          <li key={f} className="flex items-center gap-2">
                            <CheckCircle2 className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400 shrink-0" />
                            <span>{f}</span>
                          </li>
                        ))}
                      </ul>
                    </div>

                    {tier.id !== "free" && (
                      <div className="grid grid-cols-2 gap-2">
                        <button
                          onClick={() => startBillingCheckout("paystack", tier.id as "pro" | "enterprise")}
                          disabled={checkoutBusy !== null}
                          className="h-9 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-[11px] font-semibold cursor-pointer"
                        >
                          {checkoutBusy === `paystack-${tier.id}` ? "..." : "Pay NGN (Paystack)"}
                        </button>
                        <button
                          onClick={() => startBillingCheckout("stripe", tier.id as "pro" | "enterprise")}
                          disabled={checkoutBusy !== null}
                          className="h-9 rounded-xl glass-pill text-[11px] font-semibold cursor-pointer"
                        >
                          {checkoutBusy === `stripe-${tier.id}` ? "..." : "Pay USD (Stripe)"}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <section className="glass-panel rounded-3xl p-6 space-y-3">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <Bell className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    Telegram Instant Alerts
                  </h3>
                  <div className="flex gap-2">
                    <input
                      value={telegramChatId}
                      onChange={(e) => setTelegramChatId(e.target.value)}
                      placeholder="Telegram Chat ID"
                      className="flex-1 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs font-mono"
                    />
                    <button
                      onClick={() => {
                        if (!telegramChatId.trim()) return toast.error("Enter Telegram Chat ID");
                        setTelegramSaved(true);
                        toast.success("Telegram target saved");
                      }}
                      className="px-4 rounded-xl bg-blue-600 text-white text-xs font-semibold cursor-pointer"
                    >
                      {telegramSaved ? "Saved ✓" : "Save"}
                    </button>
                  </div>
                </section>

                <section className="glass-panel rounded-3xl p-6 space-y-2 text-xs">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    Authenticated Workspace Security
                  </h3>
                  <div className="flex justify-between py-1 border-b border-[var(--border)]">
                    <span className="text-[var(--text-muted)]">User</span>
                    <span className="font-mono">{initialEmail}</span>
                  </div>
                  <div className="flex justify-between py-1 border-b border-[var(--border)]">
                    <span className="text-[var(--text-muted)]">Clearance</span>
                    <span className="font-mono uppercase">{initialRole}</span>
                  </div>
                  <div className="flex justify-between py-1">
                    <span className="text-[var(--text-muted)]">Custody</span>
                    <span className="font-mono text-emerald-600 dark:text-emerald-400">Zero Withdrawals</span>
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
