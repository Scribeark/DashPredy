"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Bell,
  Bot,
  CandlestickChart,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FlaskConical,
  LayoutDashboard,
  Link2,
  ListFilter,
  LogOut,
  Menu,
  Plus,
  Radar,
  RefreshCw,
  Settings,
  ShieldCheck,
  Star,
  Trash2,
  TrendingDown,
  TrendingUp,
  Users,
  Webhook,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { MARKETS, MarketInstrument, SUPPORTED_BROKERS, TimeframeId } from "@/lib/markets";
import type { ChartPositionOverlay } from "./TerminalChart";
import type { AiScanSignal } from "@/app/api/ai/scan/route";
import { ThemeToggle } from "./ThemeProvider";
import DashPredyLogo from "./DashPredyLogo";
import OrderCalculatorTicket from "./OrderCalculatorTicket";
import SettingsControlPanel, { UserSettingsState } from "./SettingsControlPanel";

const TerminalChart = dynamic(() => import("./TerminalChart"), { ssr: false });
const EquityChart = dynamic(() => import("./EquityChart"), { ssr: false });

type NavSection =
  | "overview"
  | "terminal"
  | "watchlist"
  | "bots"
  | "backtest"
  | "brokers"
  | "community"
  | "settings";

type DispatchMode = "auto" | "approve" | "notify_only";
type BotState = "active" | "monitor" | "paused";

interface WorkspaceProps {
  initialEmail: string;
  initialRole: string;
  initialTier: string;
  canTrade?: boolean;
  isAdmin?: boolean;
  isSuperAdmin?: boolean;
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
  connected?: boolean;
  accountLabel?: string;
  environment?: string;
  latencyMs?: number;
  totalEquity?: number;
  walletBalance?: number;
  availableBalance?: number;
  usdtBalance?: number;
  unrealisedPnl?: number;
  positions?: BybitPosition[];
  message?: string;
  error?: string;
}

interface ManagedBot {
  id: string;
  name: string;
  subtitle: string;
  symbols: string[];
  venue: string;
  dispatchMode: DispatchMode;
  state: BotState;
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

interface WatchlistRow {
  id?: string;
  symbol: string;
  routing_mode: "auto" | "approve" | "muted";
  custom_lot?: number | null;
  custom_risk_usd?: number | null;
  custom_entry_price?: number | null;
  custom_sl_price?: number | null;
  custom_tp_price?: number | null;
  notes?: string | null;
}

interface SavedAccountRow {
  id: string;
  label: string;
  broker_type: string;
  provider_tag?: string;
  environment: string;
  api_key_preview?: string;
  is_active: boolean;
  perm_read_balance: boolean;
  perm_manual_trade: boolean;
  perm_bot_auto_trade: boolean;
  perm_auto_flatten: boolean;
  max_lot_cap: number;
  max_risk_usd_cap: number;
}

interface CommunityMemberRow {
  id: string;
  email: string;
  role: "user" | "admin" | "super_admin";
  community_access: "viewer" | "trader" | "suspended";
  connectedBrokersCount: number;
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

const DEFAULT_SETTINGS: UserSettingsState = {
  default_view: "overview",
  rollover_tz: "Europe/Prague",
  hide_balances: false,
  sizing_mode: "risk_pct",
  default_risk_pct: 0.5,
  default_risk_usd: 250,
  default_fixed_lot: 0.05,
  lock_size: false,
  default_leverage: 10,
  default_order_type: "Market",
  default_rr: 2.5,
  reduce_only_default: true,
  prop_preset: "FTMO",
  daily_loss_limit_pct: 3.5,
  daily_loss_limit_usd: 3500,
  max_drawdown_pct: 8.0,
  max_lot_size: 5.0,
  max_open_positions: 4,
  max_daily_trades: 8,
  consecutive_loss_pause: 3,
  news_window_mins: 30,
  bot_submission_mode: "approve",
  allow_override_entry: true,
  allow_override_sl: true,
  allow_override_tp: true,
  allow_override_qty: true,
  max_signal_lag_sec: 60,
  max_slippage_pct: 0.15,
  auto_be_trigger_r: 1.5,
  auto_be_include_fees: true,
  trailing_sl_enabled: false,
  trailing_sl_pct: 0.8,
  telegram_chat_id: "",
  notify_pending_approval: true,
  notify_fills: true,
  notify_sl_tp: true,
  notify_risk_warnings: true,
};

const INITIAL_BOTS: ManagedBot[] = [
  {
    id: "crypto-momentum",
    name: "Crypto Momentum",
    subtitle: "Breakouts and trend pullbacks on BTC, ETH, SOL, and BNB.",
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT"],
    venue: "Bybit",
    dispatchMode: "approve",
    state: "active",
  },
  {
    id: "metals-fx-session",
    name: "Metals & FX Session",
    subtitle: "Session sweeps and mean reversion on Gold, EURUSD, and NAS100.",
    symbols: ["XAUTUSDT", "XAUUSD", "EURUSD", "NAS100"],
    venue: "Bybit / MT5",
    dispatchMode: "auto",
    state: "active",
  },
  {
    id: "alert-router",
    name: "External Signal Router",
    subtitle: "Routes external TradingView alerts through your risk limits.",
    symbols: ["All Connected Pairs"],
    venue: "Bybit / MT5",
    dispatchMode: "approve",
    state: "paused",
  },
];

export default function BotControlCenter({
  initialEmail,
  canTrade = true,
  isAdmin = false,
  isSuperAdmin = false,
}: WorkspaceProps) {
  const supabase = useMemo(() => createClient(), []);

  // Persistent Navigation & Global Settings
  const [section, setSection] = useState<NavSection>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [settings, setSettings] = useState<UserSettingsState>(DEFAULT_SETTINGS);
  const [shieldLocked, setShieldLocked] = useState(false);
  const [webhookToken, setWebhookToken] = useState("loading...");
  const [origin, setOrigin] = useState("https://dashpredy-app.vercel.app");

  // Live Broker Snapshot
  const [bybit, setBybit] = useState<BybitSyncState | null>(null);
  const [syncing, setSyncing] = useState(false);

  // Saved Per-User Brokers & Community
  const [savedAccounts, setSavedAccounts] = useState<SavedAccountRow[]>([]);
  const [members, setMembers] = useState<CommunityMemberRow[]>([]);
  const [newBrokerType, setNewBrokerType] = useState("BYBIT");
  const [newBrokerEnv, setNewBrokerEnv] = useState("DEMO");
  const [newBrokerLabel, setNewBrokerLabel] = useState("");
  const [newApiKey, setNewApiKey] = useState("");
  const [newApiSecret, setNewApiSecret] = useState("");
  const [newMaxLot, setNewMaxLot] = useState("5");
  const [newMaxRiskUsd, setNewMaxRiskUsd] = useState("1000");
  const [savingBroker, setSavingBroker] = useState(false);

  // Watchlist, Signals, Bots & Approvals
  const [watchlist, setWatchlist] = useState<Record<string, WatchlistRow>>({});
  const [scanSignals, setScanSignals] = useState<AiScanSignal[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanTf, setScanTf] = useState<"5" | "15" | "60" | "240">("15");
  const [scanAiMode, setScanAiMode] = useState<"a_plus" | "moderate" | "off">("a_plus");
  const [bots, setBots] = useState<ManagedBot[]>(INITIAL_BOTS);
  const [approvals, setApprovals] = useState<TradeApprovalRow[]>([]);
  const [approvalEdits, setApprovalEdits] = useState<
    Record<string, { sl: string; tp: string; qty: string }>
  >({});
  const [customStrategies, setCustomStrategies] = useState<CustomStrategyRow[]>([]);

  // Inline Edit Modal for Watchlist / Signal / Open Position Stops
  const [editingSignal, setEditingSignal] = useState<{
    symbol: string;
    side: "BUY" | "SELL";
    entry: number;
    sl: number;
    tp: number;
  } | null>(null);

  const [editingPos, setEditingPos] = useState<{
    symbol: string;
    sl: string;
    tp: string;
  } | null>(null);

  // Terminal Chart State
  const [market, setMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrice, setLivePrice] = useState<number>(0);

  // Custom Strategy Form
  const [csName, setCsName] = useState("");
  const [csPrompt, setCsPrompt] = useState("");
  const [csTimeframe, setCsTimeframe] = useState("15m");
  const [csDispatch, setCsDispatch] = useState<DispatchMode>("approve");
  const [csSaving, setCsSaving] = useState(false);

  // Backtest
  const [btSymbol, setBtSymbol] = useState("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState("all");
  const [btAiMode, setBtAiMode] = useState("a_plus");
  const [btLoading, setBtLoading] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  const didInitRef = useRef(false);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setOrigin(window.location.origin);
      const savedNav = window.sessionStorage.getItem("dp_active_section") as NavSection | null;
      if (savedNav) setSection(savedNav);
    }
  }, []);

  const selectNav = (id: NavSection) => {
    setSection(id);
    setMobileMenuOpen(false);
    if (typeof window !== "undefined") {
      window.sessionStorage.setItem("dp_active_section", id);
    }
  };

  const fmtUsd = (n: number | undefined | null) => {
    if (settings.hide_balances) return "••••••";
    return Number(n || 0).toLocaleString("en-US", {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  };

  const syncBroker = useCallback(async (silent = false) => {
    setSyncing(true);
    try {
      const res = await fetch("/api/bybit/sync", { cache: "no-store" });
      const data: BybitSyncState = await res.json();
      setBybit(data);
      if (!data.ok && !silent && data.error) toast.error(data.error);
    } catch {
      if (!silent) toast.error("Could not sync broker state");
    } finally {
      setSyncing(false);
    }
  }, []);

  const loadWorkspaceState = useCallback(async () => {
    try {
      const [setRes, wlRes, acctRes, appRes, stratRes, commRes] = await Promise.all([
        fetch("/api/settings", { cache: "no-store" }),
        fetch("/api/watchlist", { cache: "no-store" }),
        fetch("/api/accounts", { cache: "no-store" }),
        fetch("/api/approvals", { cache: "no-store" }),
        fetch("/api/strategies/compile", { cache: "no-store" }),
        fetch("/api/community", { cache: "no-store" }),
      ]);
      const [setJ, wlJ, acctJ, appJ, stratJ, commJ] = await Promise.all([
        setRes.json(),
        wlRes.json(),
        acctRes.json(),
        appRes.json(),
        stratRes.json(),
        commRes.json(),
      ]);

      if (setJ.ok && setJ.settings) {
        setSettings((prev) => ({ ...prev, ...setJ.settings }));
        if (setJ.settings.bot_states && typeof setJ.settings.bot_states === "object") {
          setBots((prev) =>
            prev.map((b) => ({
              ...b,
              ...(setJ.settings.bot_states[b.id] || {}),
            }))
          );
        }
      }
      if (wlJ.ok && Array.isArray(wlJ.items)) {
        const map: Record<string, WatchlistRow> = {};
        for (const row of wlJ.items) map[row.symbol] = row;
        setWatchlist(map);
      }
      if (acctJ.ok) setSavedAccounts(acctJ.accounts || []);
      if (appJ.ok) setApprovals(appJ.approvals || []);
      if (stratJ.ok) setCustomStrategies(stratJ.strategies || []);
      if (commJ.ok) setMembers(commJ.members || []);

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
            symbols: MARKETS.map((m) => m.symbol),
            timeframe: scanTf,
            aiMode: scanAiMode,
            targetRR: settings.default_rr || 2.5,
          }),
        });
        const data = await res.json();
        if (data.ok) {
          setScanSignals(data.signals || []);
          if (!silent) toast.success(`Updated ${data.signals?.length || 0} market pairs`);
        }
      } finally {
        setScanning(false);
      }
    },
    [scanTf, scanAiMode, settings.default_rr]
  );

  useEffect(() => {
    syncBroker(true);
    loadWorkspaceState();
    const id = setInterval(() => syncBroker(true), 20000);
    return () => clearInterval(id);
  }, [syncBroker, loadWorkspaceState]);

  useEffect(() => {
    if (!didInitRef.current) {
      didInitRef.current = true;
      runLiveScan(true);
    }
  }, [runLiveScan]);

  const persistSettings = async (next: UserSettingsState, extraBotStates?: Record<string, unknown>) => {
    const payload: Record<string, unknown> = { ...next };
    if (extraBotStates) payload.bot_states = extraBotStates;
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  };

  const updateBotConfig = async (id: string, patch: Partial<ManagedBot>) => {
    const nextBots = bots.map((b) => (b.id === id ? { ...b, ...patch } : b));
    setBots(nextBots);
    const stateMap: Record<string, { state: BotState; dispatchMode: DispatchMode }> = {};
    for (const b of nextBots) stateMap[b.id] = { state: b.state, dispatchMode: b.dispatchMode };
    await persistSettings(settings, stateMap);
    toast.success("Bot configuration saved");
  };

  const upsertWatchlistSymbol = async (symbol: string, patch: Partial<WatchlistRow>) => {
    const current = watchlist[symbol] || { symbol, routing_mode: "approve" as const };
    const merged = { ...current, ...patch };
    setWatchlist((prev) => ({ ...prev, [symbol]: merged }));
    const res = await fetch("/api/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol,
        routingMode: merged.routing_mode,
        customLot: merged.custom_lot,
        customRiskUsd: merged.custom_risk_usd,
        customEntryPrice: merged.custom_entry_price,
        customSlPrice: merged.custom_sl_price,
        customTpPrice: merged.custom_tp_price,
      }),
    });
    const data = await res.json();
    if (!data.ok) toast.error(data.error || "Could not save watchlist override");
  };

  const removeWatchlistSymbol = async (symbol: string) => {
    setWatchlist((prev) => {
      const copy = { ...prev };
      delete copy[symbol];
      return copy;
    });
    await fetch(`/api/watchlist?symbol=${encodeURIComponent(symbol)}`, { method: "DELETE" });
  };

  const queueSignalApproval = async (sig: AiScanSignal) => {
    const wl = watchlist[sig.symbol];
    const res = await fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "queue",
        symbol: sig.symbol,
        side: sig.side === "SELL" ? "SELL" : "BUY",
        strategyName: sig.setup,
        timeframe: `${scanTf}m`,
        entry: wl?.custom_entry_price || sig.entry,
        stopLoss: wl?.custom_sl_price || sig.stopLoss,
        takeProfit: wl?.custom_tp_price || sig.takeProfit,
        riskPct: (settings.default_risk_pct || 0.5) / 100,
        aiConfidence: sig.aiConfidence,
        reason: sig.reason,
      }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Failed to queue signal");
    toast.success(`${sig.symbol} added to Pending Approvals`);
    loadWorkspaceState();
  };

  const decideApproval = async (item: TradeApprovalRow, action: "approve" | "reject") => {
    const edits = approvalEdits[item.id];
    const res = await fetch("/api/approvals", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        id: item.id,
        action,
        stopLoss: edits?.sl ? Number(edits.sl) : Number(item.sl_price),
        takeProfit: edits?.tp ? Number(edits.tp) : Number(item.tp_price),
        qty: edits?.qty ? Number(edits.qty) : undefined,
      }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Action failed");
    toast.success(action === "approve" ? "Order executed" : "Signal dismissed");
    loadWorkspaceState();
    if (action === "approve") setTimeout(() => syncBroker(true), 700);
  };

  const savePositionStops = async () => {
    if (!editingPos) return;
    const res = await fetch("/api/bybit/breakeven", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        symbol: editingPos.symbol,
        stopLoss: Number(editingPos.sl) || undefined,
        takeProfit: Number(editingPos.tp) || undefined,
      }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Failed to update stops");
    toast.success(`Updated SL / TP on ${editingPos.symbol}`);
    setEditingPos(null);
    syncBroker(true);
  };

  const moveBreakeven = async (pos: BybitPosition) => {
    const res = await fetch("/api/bybit/breakeven", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: pos.symbol, entryPrice: pos.entryPrice }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Failed to move stop");
    toast.success(`${pos.symbol} stop moved to entry (${pos.entryPrice})`);
    syncBroker(true);
  };

  const closePosition = async (pos: BybitPosition) => {
    const res = await fetch("/api/bybit/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbol: pos.symbol }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Failed to close position");
    toast.success(`Closed ${pos.symbol}`);
    setTimeout(() => syncBroker(true), 600);
  };

  const emergencyFlatten = async () => {
    setShieldLocked(true);
    setBots((prev) => prev.map((b) => ({ ...b, state: "paused" })));
    const res = await fetch("/api/bybit/close", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ flattenAll: true }),
    });
    const data = await res.json();
    toast.error(`Flattened ${data.closedCount || 0} position(s) and paused bots.`);
    setTimeout(() => syncBroker(true), 700);
  };

  const connectBrokerAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBroker(true);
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
          maxLotCap: Number(newMaxLot || 5),
          maxRiskUsdCap: Number(newMaxRiskUsd || 1000),
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Could not connect broker");
      toast.success("Broker API key encrypted and connected");
      setNewBrokerLabel("");
      setNewApiKey("");
      setNewApiSecret("");
      await loadWorkspaceState();
      syncBroker(true);
    } finally {
      setSavingBroker(false);
    }
  };

  const toggleBrokerPermission = async (
    id: string,
    field: "permReadBalance" | "permManualTrade" | "permBotAutoTrade" | "permAutoFlatten",
    nextVal: boolean
  ) => {
    const res = await fetch("/api/accounts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, [field]: nextVal }),
    });
    const data = await res.json();
    if (data.ok) {
      toast.success("Permission updated");
      loadWorkspaceState();
    }
  };

  const updateCommunityMember = async (
    memberId: string,
    patch: { communityAccess?: string; role?: string }
  ) => {
    const res = await fetch("/api/community", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ memberId, ...patch }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Update failed");
    toast.success("Member permissions updated");
    loadWorkspaceState();
  };

  const createCustomStrategy = async (e: React.FormEvent) => {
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
          rrRatio: settings.default_rr || 2.5,
          dispatchMode: csDispatch,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Could not create strategy");
      toast.success(`Created "${data.strategy.name}"`);
      setCsName("");
      setCsPrompt("");
      loadWorkspaceState();
    } finally {
      setCsSaving(false);
    }
  };

  const runBacktest = async () => {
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
          riskPct: settings.default_risk_pct || 0.5,
          rr: settings.default_rr || 2.5,
          initialBalance: 100000,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Backtest failed");
      setBtResult(data);
    } finally {
      setBtLoading(false);
    }
  };

  const isConnected = Boolean(bybit?.connected);
  const equityVal = bybit?.usdtBalance || bybit?.totalEquity || 0;
  const openCount = bybit?.positions?.length || 0;
  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const activeBotsCount = bots.filter((b) => b.state === "active").length;
  const dailyLossPct =
    isConnected && (bybit?.totalEquity || 0) > 0 && (bybit?.unrealisedPnl || 0) < 0
      ? (Math.abs(bybit?.unrealisedPnl || 0) / (bybit?.totalEquity || 1)) * 100
      : 0;
  const dailySafePct = Math.max(
    0,
    100 - Math.min(100, (dailyLossPct / Math.max(0.1, settings.daily_loss_limit_pct)) * 100)
  );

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

  const navGroups: {
    group: string;
    items: {
      id: NavSection;
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      badge?: string;
    }[];
  }[] = [
    {
      group: "Trading",
      items: [
        {
          id: "overview",
          label: "Overview",
          icon: LayoutDashboard,
          badge: pendingApprovals.length ? String(pendingApprovals.length) : undefined,
        },
        {
          id: "terminal",
          label: "Terminal",
          icon: CandlestickChart,
          badge: openCount ? String(openCount) : undefined,
        },
        { id: "watchlist", label: "Watchlist & Signals", icon: ListFilter },
      ],
    },
    {
      group: "Automation",
      items: [
        { id: "bots", label: "Bots", icon: Bot, badge: `${activeBotsCount} ON` },
        { id: "backtest", label: "Backtest", icon: FlaskConical },
      ],
    },
    {
      group: "Management",
      items: [
        { id: "brokers", label: "Brokers", icon: Link2 },
        {
          id: "community",
          label: "Community",
          icon: Users,
          badge: isAdmin && members.length ? String(members.length) : undefined,
        },
        { id: "settings", label: "Settings", icon: Settings },
      ],
    },
  ];

  const renderPositionsTable = () => (
    <section className="glass-panel rounded-2xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
        <h3 className="text-sm font-bold">Open Positions ({openCount})</h3>
        <button
          type="button"
          onClick={() => syncBroker(false)}
          className="text-xs font-semibold text-blue-600 dark:text-sky-400 cursor-pointer"
        >
          Refresh
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-xs font-mono tabular-nums">
          <thead className="text-[10px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)]">
            <tr>
              <th className="text-left px-5 py-3 font-sans">Symbol</th>
              <th className="text-left px-4 py-3 font-sans">Side</th>
              <th className="text-right px-4 py-3 font-sans">Qty</th>
              <th className="text-right px-4 py-3 font-sans">Entry</th>
              <th className="text-right px-4 py-3 font-sans">Mark</th>
              <th className="text-right px-4 py-3 font-sans">Stop Loss / Take Profit</th>
              <th className="text-right px-4 py-3 font-sans">Floating P&amp;L</th>
              <th className="text-right px-5 py-3 font-sans">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--border)]">
            {!bybit?.positions?.length ? (
              <tr>
                <td colSpan={8} className="px-5 py-7 text-center font-sans text-xs text-[var(--text-muted)]">
                  {isConnected
                    ? "No open positions right now."
                    : "Connect your broker API key under Brokers to view and manage live positions."}
                </td>
              </tr>
            ) : (
              bybit.positions.map((p) => (
                <tr key={`${p.symbol}-${p.side}`}>
                  <td className="px-5 py-3.5 font-bold">{p.symbol}</td>
                  <td
                    className={`px-4 py-3.5 font-bold ${
                      p.side === "BUY"
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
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
                    <span className="text-emerald-600 dark:text-emerald-400">
                      {p.takeProfit || "—"}
                    </span>
                  </td>
                  <td
                    className={`px-4 py-3.5 text-right font-bold ${
                      p.unrealisedPnl >= 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {p.unrealisedPnl >= 0 ? "+" : ""}
                    {fmtUsd(p.unrealisedPnl)}
                  </td>
                  <td className="px-5 py-3.5 text-right space-x-1.5 font-sans">
                    <button
                      type="button"
                      onClick={() =>
                        setEditingPos({
                          symbol: p.symbol,
                          sl: p.stopLoss ? String(p.stopLoss) : String(p.entryPrice),
                          tp: p.takeProfit ? String(p.takeProfit) : "",
                        })
                      }
                      className="px-2.5 py-1 rounded-lg glass-pill text-[11px] font-semibold cursor-pointer"
                    >
                      Edit SL/TP
                    </button>
                    <button
                      type="button"
                      onClick={() => moveBreakeven(p)}
                      className="px-2.5 py-1 rounded-lg glass-pill text-[11px] font-semibold cursor-pointer"
                    >
                      Breakeven
                    </button>
                    <button
                      type="button"
                      onClick={() => closePosition(p)}
                      className="px-2.5 py-1 rounded-lg bg-rose-500/15 text-rose-600 dark:text-rose-400 text-[11px] font-semibold cursor-pointer"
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
  );

  const renderSidebar = () => (
    <div className="flex flex-col h-full">
      {/* Clicking the DashPredy logo ALWAYS stays inside /app (Overview) — NEVER signs you out! */}
      <div className="h-16 px-5 flex items-center justify-between border-b border-[var(--border)] shrink-0">
        <button
          type="button"
          onClick={() => selectNav("overview")}
          className="inline-flex items-center cursor-pointer text-left"
        >
          <DashPredyLogo variant="full" size="sm" />
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-lg text-[var(--text-muted)]"
          aria-label="Close navigation"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {navGroups.map((g) => (
          <div key={g.group}>
            <div className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
              {g.group}
            </div>
            <div className="space-y-0.5">
              {g.items.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => selectNav(item.id)}
                    className={`w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13px] font-medium transition cursor-pointer ${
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
                          active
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

      {/* Active Broker Context Card */}
      <div className="p-3 border-t border-[var(--border)] shrink-0">
        <button
          type="button"
          onClick={() => selectNav("brokers")}
          className="w-full rounded-xl glass-pill p-3 text-left hover:border-blue-500/40 transition cursor-pointer"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold flex items-center gap-1.5 truncate">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isConnected ? "bg-emerald-500" : "bg-amber-400"
                }`}
              />
              <span className="truncate">{bybit?.accountLabel || "Connect Broker"}</span>
            </span>
            {bybit?.latencyMs && (
              <span className="text-[10px] font-mono text-[var(--text-subtle)]">
                {bybit.latencyMs}ms
              </span>
            )}
          </div>
          <div className="text-sm font-mono font-bold mt-1 tabular-nums">
            {isConnected ? fmtUsd(bybit?.totalEquity) : "Not connected"}
          </div>
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] flex">
      {/* DESKTOP SIDEBAR */}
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
          <aside className="relative z-10 w-64 max-w-[85vw] glass-nav border-r h-full flex flex-col">
            {renderSidebar()}
          </aside>
        </div>
      )}

      {/* MAIN CONTENT */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* PERSISTENT CONTEXT HEADER */}
        <header className="sticky top-0 z-30 h-16 border-b glass-nav px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl glass-pill"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="text-base font-bold capitalize truncate">
              {section === "watchlist" ? "Watchlist & Signals" : section}
            </h1>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                const next = { ...settings, hide_balances: !settings.hide_balances };
                setSettings(next);
                persistSettings(next);
              }}
              className="h-9 w-9 rounded-xl glass-pill flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              title="Toggle balance privacy"
            >
              {settings.hide_balances ? (
                <EyeOff className="w-4 h-4" />
              ) : (
                <Eye className="w-4 h-4" />
              )}
            </button>

            <button
              type="button"
              onClick={() => selectNav("settings")}
              className="hidden sm:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl glass-pill text-xs font-semibold text-blue-700 dark:text-sky-300 cursor-pointer"
            >
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>{settings.prop_preset} · {settings.daily_loss_limit_pct}% Cap</span>
            </button>

            <button
              type="button"
              onClick={() => syncBroker(false)}
              disabled={syncing}
              className="h-9 px-3 rounded-xl glass-pill text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">Sync</span>
            </button>

            <ThemeToggle />

            <button
              type="button"
              onClick={async () => {
                await supabase.auth.signOut();
                window.location.assign("/");
              }}
              className="h-9 px-3 rounded-xl glass-pill text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              title={`Signed in as ${initialEmail} — Click to sign out`}
            >
              <span className="max-w-[125px] truncate hidden md:inline">{initialEmail}</span>
              <LogOut className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
          </div>
        </header>

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-5 space-y-5">
          {/* Broker Prompt Banner for Community Members with No Connected API Key */}
          {bybit && !isConnected && (
            <div className="glass-panel rounded-2xl p-4 border-blue-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-xs">
                <span className="font-bold">No broker connected yet.</span>{" "}
                <span className="text-[var(--text-muted)]">
                  You can browse strategies, signals, and backtests freely. Connect your own API key under Brokers to enable live trading.
                </span>
              </div>
              <button
                type="button"
                onClick={() => selectNav("brokers")}
                className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold shrink-0 cursor-pointer"
              >
                Connect Broker
              </button>
            </div>
          )}

          {/* ================= 1. OVERVIEW ================= */}
          {section === "overview" && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Total Equity</div>
                  <div className="text-2xl font-mono font-bold mt-1 tabular-nums">
                    {isConnected ? fmtUsd(bybit?.totalEquity) : "$0.00"}
                  </div>
                  <div className="text-[11px] font-mono text-[var(--text-subtle)] mt-0.5">
                    Available: {isConnected ? fmtUsd(bybit?.usdtBalance) : "$0.00"}
                  </div>
                </div>

                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Floating P&amp;L</div>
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
                      running
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                    Default: {settings.bot_submission_mode === "auto" ? "Auto-Trade" : "Ask Permission"}
                  </div>
                </div>

                <div className="glass-panel rounded-2xl p-4">
                  <div className="text-xs text-[var(--text-muted)]">Daily Loss Headroom</div>
                  <div className="text-2xl font-mono font-bold text-emerald-600 dark:text-emerald-400 mt-1">
                    {dailySafePct.toFixed(0)}%
                  </div>
                  <div className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                    {dailyLossPct.toFixed(2)}% / {settings.daily_loss_limit_pct}% limit
                  </div>
                </div>
              </div>

              {/* Pending Approvals Queue with Inline Editable SL / TP / Qty */}
              <section className="glass-panel rounded-2xl p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold flex items-center gap-2">
                    <Bell className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    Pending Signal Approvals ({pendingApprovals.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => selectNav("watchlist")}
                    className="text-xs font-semibold text-blue-600 dark:text-sky-400 cursor-pointer"
                  >
                    Open Watchlist &amp; Signals →
                  </button>
                </div>

                {pendingApprovals.length === 0 ? (
                  <p className="text-xs text-[var(--text-muted)]">
                    No setups awaiting manual confirmation right now.
                  </p>
                ) : (
                  <div className="space-y-2.5">
                    {pendingApprovals.map((item) => {
                      const edit = approvalEdits[item.id] || {
                        sl: String(item.sl_price),
                        tp: String(item.tp_price),
                        qty: "",
                      };
                      return (
                        <div
                          key={item.id}
                          className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3.5 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                        >
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 text-xs">
                              <span className="font-mono font-bold text-sm">{item.symbol}</span>
                              <span
                                className={`font-bold ${
                                  item.side === "BUY"
                                    ? "text-emerald-600 dark:text-emerald-400"
                                    : "text-rose-600 dark:text-rose-400"
                                }`}
                              >
                                {item.side}
                              </span>
                              <span className="text-[var(--text-muted)]">
                                {item.strategy_name} · {item.ai_confidence}% score
                              </span>
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">{item.reason}</p>
                          </div>

                          {/* Editable SL / TP / Qty right on the approval card */}
                          <div className="flex flex-wrap items-center gap-2">
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-[var(--text-subtle)]">SL</span>
                              <input
                                type="number"
                                step="any"
                                value={edit.sl}
                                onChange={(e) =>
                                  setApprovalEdits((prev) => ({
                                    ...prev,
                                    [item.id]: { ...edit, sl: e.target.value },
                                  }))
                                }
                                className="w-24 h-8 rounded-lg bg-[var(--canvas)] border border-[var(--border)] px-2 text-xs font-mono text-rose-600 dark:text-rose-400"
                              />
                            </div>
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-[var(--text-subtle)]">TP</span>
                              <input
                                type="number"
                                step="any"
                                value={edit.tp}
                                onChange={(e) =>
                                  setApprovalEdits((prev) => ({
                                    ...prev,
                                    [item.id]: { ...edit, tp: e.target.value },
                                  }))
                                }
                                className="w-24 h-8 rounded-lg bg-[var(--canvas)] border border-[var(--border)] px-2 text-xs font-mono text-emerald-600 dark:text-emerald-400"
                              />
                            </div>
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] text-[var(--text-subtle)]">Lot</span>
                              <input
                                type="number"
                                step="any"
                                placeholder="Auto"
                                value={edit.qty}
                                onChange={(e) =>
                                  setApprovalEdits((prev) => ({
                                    ...prev,
                                    [item.id]: { ...edit, qty: e.target.value },
                                  }))
                                }
                                className="w-20 h-8 rounded-lg bg-[var(--canvas)] border border-[var(--border)] px-2 text-xs font-mono"
                              />
                            </div>

                            <button
                              type="button"
                              onClick={() => decideApproval(item, "approve")}
                              className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer"
                            >
                              Approve &amp; Execute
                            </button>
                            <button
                              type="button"
                              onClick={() => decideApproval(item, "reject")}
                              className="h-8 px-2.5 rounded-lg glass-pill text-xs font-semibold cursor-pointer"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {renderPositionsTable()}
            </>
          )}

          {/* ================= 2. TERMINAL (CHART + FULL EDITABLE ORDER CALCULATOR) ================= */}
          {section === "terminal" && (
            <>
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                <div className="lg:col-span-8 glass-panel rounded-2xl overflow-hidden flex flex-col">
                  <div className="px-4 py-2.5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1 overflow-x-auto">
                      {MARKETS.map((m) => (
                        <button
                          key={m.symbol}
                          type="button"
                          onClick={() => setMarket(m)}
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
                          type="button"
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
                  <div className="h-[490px] w-full">
                    <TerminalChart
                      market={market}
                      timeframe={timeframe}
                      positions={chartPositions}
                      onLivePrice={(p) => setLivePrice(p)}
                    />
                  </div>
                </div>

                <div className="lg:col-span-4 glass-panel rounded-2xl p-4">
                  <div className="text-sm font-bold mb-3">Order &amp; Risk Calculator</div>
                  <OrderCalculatorTicket
                    equity={equityVal}
                    livePrice={livePrice}
                    connected={isConnected}
                    canTrade={canTrade}
                    defaults={{
                      symbol: market.symbol.endsWith("USDT") ? market.symbol : "BTCUSDT",
                      orderType: settings.default_order_type,
                      sizingMode: settings.sizing_mode,
                      riskPct: settings.default_risk_pct,
                      riskUsd: settings.default_risk_usd,
                      fixedLot: settings.default_fixed_lot,
                      lockSize: settings.lock_size,
                      leverage: settings.default_leverage,
                      rr: settings.default_rr,
                    }}
                    onSelectSymbol={(sym) => {
                      const found = MARKETS.find((m) => m.symbol === sym);
                      if (found) setMarket(found);
                    }}
                    onExecuted={() => setTimeout(() => syncBroker(true), 700)}
                  />
                </div>
              </div>

              {renderPositionsTable()}
            </>
          )}

          {/* ================= 3. WATCHLIST & SIGNALS (EDITABLE STOPS & LOT PRESETS) ================= */}
          {section === "watchlist" && (
            <section className="glass-panel rounded-2xl overflow-hidden">
              <div className="p-5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold">Watchlist &amp; Live Market Signals</h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    Star pairs to pin them, customize Stop Loss / Take Profit / Lot size on any row, or stage directly to execution.
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    value={scanTf}
                    onChange={(e) => setScanTf(e.target.value as "5" | "15" | "60" | "240")}
                    className="h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  >
                    <option value="5">5m</option>
                    <option value="15">15m</option>
                    <option value="60">1h</option>
                    <option value="240">4h</option>
                  </select>
                  <select
                    value={scanAiMode}
                    onChange={(e) => setScanAiMode(e.target.value as "a_plus" | "moderate" | "off")}
                    className="h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
                  >
                    <option value="a_plus">High Conviction (≥76%)</option>
                    <option value="moderate">Standard (≥65%)</option>
                    <option value="off">All Signals (≥52%)</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => runLiveScan(false)}
                    disabled={scanning}
                    className="h-9 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Radar className={`w-3.5 h-3.5 ${scanning ? "animate-spin" : ""}`} />
                    {scanning ? "Scanning..." : "Refresh"}
                  </button>
                </div>
              </div>

              <div className="divide-y divide-[var(--border)]">
                {scanSignals.map((sig) => {
                  const wl = watchlist[sig.symbol];
                  const pinned = Boolean(wl);
                  const displaySl = wl?.custom_sl_price || sig.stopLoss;
                  const displayTp = wl?.custom_tp_price || sig.takeProfit;

                  return (
                    <div
                      key={sig.symbol}
                      className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-4"
                    >
                      <div className="space-y-1 flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              pinned
                                ? removeWatchlistSymbol(sig.symbol)
                                : upsertWatchlistSymbol(sig.symbol, { routing_mode: "approve" })
                            }
                            className={`cursor-pointer ${
                              pinned ? "text-amber-500" : "text-[var(--text-subtle)] hover:text-amber-500"
                            }`}
                            title={pinned ? "Remove from watchlist" : "Pin to watchlist"}
                          >
                            <Star className="w-4 h-4" fill={pinned ? "currentColor" : "none"} />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              const found = MARKETS.find((m) => m.symbol === sig.symbol);
                              if (found) setMarket(found);
                              selectNav("terminal");
                            }}
                            className="font-mono font-bold text-sm hover:text-blue-600 cursor-pointer"
                          >
                            {sig.symbol}
                          </button>

                          <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                            {sig.price.toFixed(sig.decimals)}
                          </span>

                          <span className="text-[11px] px-2 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06]">
                            {sig.regime}
                          </span>

                          {sig.side !== "NEUTRAL" && (
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-mono font-bold ${
                                sig.side === "BUY"
                                  ? "text-emerald-600 dark:text-emerald-400"
                                  : "text-rose-600 dark:text-rose-400"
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

                        <p className="text-xs text-[var(--text-muted)]">{sig.reason}</p>
                      </div>

                      {/* Inline Editable SL / TP + Routing Mode + Stage / Execute */}
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-[var(--text-subtle)]">SL</span>
                          <input
                            type="number"
                            step="any"
                            defaultValue={displaySl}
                            onBlur={(e) => {
                              const v = Number(e.target.value);
                              if (v > 0 && v !== displaySl) {
                                upsertWatchlistSymbol(sig.symbol, { custom_sl_price: v });
                                toast.success(`Saved custom SL for ${sig.symbol}`);
                              }
                            }}
                            className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono text-rose-600 dark:text-rose-400"
                          />
                        </div>

                        <div className="flex items-center gap-1">
                          <span className="text-[10px] text-[var(--text-subtle)]">TP</span>
                          <input
                            type="number"
                            step="any"
                            defaultValue={displayTp}
                            onBlur={(e) => {
                              const v = Number(e.target.value);
                              if (v > 0 && v !== displayTp) {
                                upsertWatchlistSymbol(sig.symbol, { custom_tp_price: v });
                                toast.success(`Saved custom TP for ${sig.symbol}`);
                              }
                            }}
                            className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono text-emerald-600 dark:text-emerald-400"
                          />
                        </div>

                        <select
                          value={wl?.routing_mode || "approve"}
                          onChange={(e) =>
                            upsertWatchlistSymbol(sig.symbol, {
                              routing_mode: e.target.value as WatchlistRow["routing_mode"],
                            })
                          }
                          className="h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-2 text-[11px]"
                        >
                          <option value="approve">Ask First</option>
                          <option value="auto">Auto-Trade</option>
                          <option value="muted">Muted</option>
                        </select>

                        <button
                          type="button"
                          onClick={() =>
                            setEditingSignal({
                              symbol: sig.symbol,
                              side: sig.side === "SELL" ? "SELL" : "BUY",
                              entry: sig.entry,
                              sl: displaySl,
                              tp: displayTp,
                            })
                          }
                          className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Edit3 className="w-3 h-3" />
                          Size &amp; Trade
                        </button>

                        {sig.side !== "NEUTRAL" && (
                          <button
                            type="button"
                            onClick={() => queueSignalApproval(sig)}
                            className="h-8 px-2.5 rounded-lg glass-pill text-xs font-semibold cursor-pointer"
                          >
                            Queue
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* ================= 4. BOTS ================= */}
          {section === "bots" && (
            <div className="space-y-5">
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                {bots.map((bot) => (
                  <div
                    key={bot.id}
                    className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-sm font-bold">{bot.name}</h3>
                          <p className="text-xs text-[var(--text-muted)] mt-1">{bot.subtitle}</p>
                        </div>
                        <span
                          className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                            bot.state === "active"
                              ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                              : bot.state === "monitor"
                              ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                              : "bg-slate-500/15 text-[var(--text-muted)]"
                          }`}
                        >
                          {bot.state}
                        </span>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
                            Bot State
                          </label>
                          <select
                            value={bot.state}
                            onChange={(e) =>
                              updateBotConfig(bot.id, { state: e.target.value as BotState })
                            }
                            className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 text-xs"
                          >
                            <option value="active">Active</option>
                            <option value="monitor">Monitor Exits Only</option>
                            <option value="paused">Paused</option>
                          </select>
                        </div>
                        <div>
                          <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
                            Entry Mode
                          </label>
                          <select
                            value={bot.dispatchMode}
                            onChange={(e) =>
                              updateBotConfig(bot.id, {
                                dispatchMode: e.target.value as DispatchMode,
                              })
                            }
                            className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2.5 text-xs"
                          >
                            <option value="approve">Ask Permission</option>
                            <option value="auto">Auto-Trade</option>
                            <option value="notify_only">Alerts Only</option>
                          </select>
                        </div>
                      </div>
                    </div>

                    <div className="text-[11px] font-mono text-[var(--text-muted)] pt-2 border-t border-[var(--border)] flex justify-between">
                      <span>{bot.venue}</span>
                      <span>{bot.symbols.slice(0, 3).join(", ")}</span>
                    </div>
                  </div>
                ))}
              </div>

              {/* Create Custom Strategy */}
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <Plus className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                  New Strategy Rule
                </h3>
                <form onSubmit={createCustomStrategy} className="grid grid-cols-1 lg:grid-cols-12 gap-2.5">
                  <input
                    required
                    value={csName}
                    onChange={(e) => setCsName(e.target.value)}
                    placeholder="Strategy name"
                    className="lg:col-span-3 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2 text-xs"
                  />
                  <input
                    required
                    value={csPrompt}
                    onChange={(e) => setCsPrompt(e.target.value)}
                    placeholder="Entry & filter conditions (e.g. London session sweep with 4h trend filter)"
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
                    {csSaving ? "Saving..." : "Save Rule"}
                  </button>
                </form>

                {customStrategies.length > 0 && (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {customStrategies.map((cs) => (
                      <div
                        key={cs.id}
                        className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-3"
                      >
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
            </div>
          )}

          {/* ================= 5. BACKTEST ================= */}
          {section === "backtest" && (
            <div className="space-y-5">
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <h2 className="text-base font-bold">Strategy Backtest</h2>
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
                    <option value="all">Combined Strategies</option>
                    <option value="vol_squeeze_breakout">Volatility Breakout</option>
                    <option value="trend_pullback">Trend Pullback</option>
                    <option value="smc_sweep">Liquidity Sweep</option>
                  </select>
                  <select
                    value={btAiMode}
                    onChange={(e) => setBtAiMode(e.target.value)}
                    className="w-full rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 py-2.5 text-xs"
                  >
                    <option value="a_plus">High Conviction Filter</option>
                    <option value="moderate">Balanced Filter</option>
                    <option value="off">Unfiltered</option>
                  </select>
                  <button
                    type="button"
                    onClick={runBacktest}
                    disabled={btLoading}
                    className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer disabled:opacity-50"
                  >
                    {btLoading ? "Simulating..." : "Run Backtest"}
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
                      <div className="text-[11px] font-sans text-[var(--text-muted)]">Status</div>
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

          {/* ================= 6. BROKERS & PERMISSIONS ================= */}
          {section === "brokers" && (
            <div className="space-y-5">
              <section className="glass-panel rounded-2xl p-6 space-y-4">
                <div>
                  <h2 className="text-base font-bold">Connect Your Brokerage Account</h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Your API keys are encrypted exclusively under your user account and controlled by the permission toggles below.
                  </p>
                </div>

                <form
                  onSubmit={connectBrokerAccount}
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3"
                >
                  <select
                    value={newBrokerType}
                    onChange={(e) => setNewBrokerType(e.target.value)}
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-semibold"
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
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  >
                    <option value="DEMO">Demo / Testnet</option>
                    <option value="LIVE">Live Account</option>
                  </select>
                  <input
                    value={newBrokerLabel}
                    onChange={(e) => setNewBrokerLabel(e.target.value)}
                    placeholder="Account nickname"
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
                  />
                  <input
                    required
                    value={newApiKey}
                    onChange={(e) => setNewApiKey(e.target.value)}
                    placeholder="API Key"
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  />
                  <input
                    type="password"
                    value={newApiSecret}
                    onChange={(e) => setNewApiSecret(e.target.value)}
                    placeholder="API Secret"
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={newMaxLot}
                    onChange={(e) => setNewMaxLot(e.target.value)}
                    placeholder="Max Lot Cap"
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  />
                  <input
                    type="number"
                    step="50"
                    value={newMaxRiskUsd}
                    onChange={(e) => setNewMaxRiskUsd(e.target.value)}
                    placeholder="Max Risk $ Cap"
                    className="h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  />
                  <button
                    type="submit"
                    disabled={savingBroker}
                    className="h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer"
                  >
                    {savingBroker ? "Connecting..." : "Connect Account"}
                  </button>
                </form>

                {/* Saved Accounts with Granular Permission Switches */}
                {savedAccounts.length > 0 && (
                  <div className="space-y-3 pt-2">
                    {savedAccounts.map((acc) => (
                      <div
                        key={acc.id}
                        className="rounded-xl bg-[var(--input-bg)] border border-[var(--border)] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div>
                          <div className="text-sm font-bold flex items-center gap-2">
                            <span>{acc.label}</span>
                            <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-600/10 text-blue-700 dark:text-sky-300">
                              {acc.environment}
                            </span>
                          </div>
                          <div className="text-[11px] font-mono text-[var(--text-muted)] mt-0.5">
                            {acc.api_key_preview || "Bridge"} · Max {acc.max_lot_cap} lots · Max $
                            {acc.max_risk_usd_cap} risk
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-xs">
                          {[
                            { field: "permReadBalance", val: acc.perm_read_balance, label: "Read" },
                            { field: "permManualTrade", val: acc.perm_manual_trade, label: "Manual Trade" },
                            { field: "permBotAutoTrade", val: acc.perm_bot_auto_trade, label: "Bot Auto-Trade" },
                            { field: "permAutoFlatten", val: acc.perm_auto_flatten, label: "Risk Flatten" },
                          ].map((perm) => (
                            <label key={perm.field} className="flex items-center gap-1.5 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={perm.val}
                                onChange={(e) =>
                                  toggleBrokerPermission(
                                    acc.id,
                                    perm.field as "permReadBalance",
                                    e.target.checked
                                  )
                                }
                                className="w-3.5 h-3.5 accent-blue-600"
                              />
                              {perm.label}
                            </label>
                          ))}

                          <button
                            type="button"
                            onClick={async () => {
                              await fetch(`/api/accounts?id=${encodeURIComponent(acc.id)}`, {
                                method: "DELETE",
                              });
                              toast.info("Broker removed");
                              loadWorkspaceState();
                              syncBroker(true);
                            }}
                            className="p-1.5 text-[var(--text-muted)] hover:text-rose-600 cursor-pointer"
                            title="Disconnect"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
                <section className="glass-panel rounded-2xl p-6 space-y-3">
                  <h3 className="text-sm font-bold">MetaTrader 5 Expert Advisor</h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Attach to a single chart in MetaTrader 5 and allow WebRequest to{" "}
                    <code className="font-mono">https://dashpredy-app.vercel.app</code>.
                  </p>
                  <a
                    href="/api/ea/download?token=dashpredy-mt5-bridge"
                    className="h-10 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2"
                  >
                    <Download className="w-4 h-4" />
                    Download DashPredyBridge.mq5
                  </a>
                </section>

                <section className="glass-panel rounded-2xl p-6 space-y-3">
                  <h3 className="text-sm font-bold flex items-center gap-2">
                    <Webhook className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    Personal Signal Endpoint
                  </h3>
                  <div className="flex gap-2">
                    <input
                      readOnly
                      value={`${origin}/api/webhooks/tradingview/${webhookToken}`}
                      className="flex-1 h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText(
                          `${origin}/api/webhooks/tradingview/${webhookToken}`
                        );
                        toast.success("Copied");
                      }}
                      className="h-10 px-3 rounded-xl glass-pill text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Copy className="w-3.5 h-3.5" /> Copy
                    </button>
                  </div>
                </section>
              </div>
            </div>
          )}

          {/* ================= 7. COMMUNITY & MEMBER PERMISSIONS ================= */}
          {section === "community" && (
            <section className="glass-panel rounded-2xl overflow-hidden">
              <div className="p-6 border-b border-[var(--border)]">
                <h2 className="text-base font-bold">Community Access &amp; Permissions</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  {isAdmin
                    ? "Manage member permissions. Community traders execute strictly through their own connected broker API keys."
                    : "Your workspace runs shared strategies strictly through your own connected brokerage credentials."}
                </p>
              </div>

              {!isAdmin ? (
                <div className="p-6 text-xs space-y-2">
                  <div>
                    Signed in as: <strong className="font-mono">{initialEmail}</strong>
                  </div>
                  <div>
                    Execution Clearance:{" "}
                    <strong className="uppercase">{canTrade ? "Trader" : "Viewer"}</strong>
                  </div>
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="text-[10px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)]">
                      <tr>
                        <th className="text-left px-6 py-3.5">Member Email</th>
                        <th className="text-left px-4 py-3.5">Connected Brokers</th>
                        <th className="text-left px-4 py-3.5">Trading Permission</th>
                        {isSuperAdmin && <th className="text-left px-4 py-3.5">Admin Role</th>}
                        <th className="text-right px-6 py-3.5">Joined</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {members.map((m) => (
                        <tr key={m.id}>
                          <td className="px-6 py-3.5 font-medium">{m.email}</td>
                          <td className="px-4 py-3.5 font-mono">{m.connectedBrokersCount}</td>
                          <td className="px-4 py-3.5">
                            {m.role === "super_admin" ? (
                              <span className="font-semibold text-blue-600 dark:text-sky-400">
                                Founder
                              </span>
                            ) : (
                              <select
                                value={m.community_access || "trader"}
                                onChange={(e) =>
                                  updateCommunityMember(m.id, {
                                    communityAccess: e.target.value,
                                  })
                                }
                                className="h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs"
                              >
                                <option value="trader">Trader (Own Broker Key)</option>
                                <option value="viewer">Viewer Only</option>
                                <option value="suspended">Suspended</option>
                              </select>
                            )}
                          </td>
                          {isSuperAdmin && (
                            <td className="px-4 py-3.5">
                              {m.role === "super_admin" ? (
                                <span className="font-mono text-[11px]">super_admin</span>
                              ) : (
                                <select
                                  value={m.role}
                                  onChange={(e) =>
                                    updateCommunityMember(m.id, { role: e.target.value })
                                  }
                                  className="h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs"
                                >
                                  <option value="user">Member</option>
                                  <option value="admin">Admin</option>
                                </select>
                              )}
                            </td>
                          )}
                          <td className="px-6 py-3.5 text-right text-[var(--text-muted)]">
                            {new Date(m.created_at).toLocaleDateString()}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          )}

          {/* ================= 8. SETTINGS ================= */}
          {section === "settings" && (
            <SettingsControlPanel
              settings={settings}
              onChange={setSettings}
              onSave={(next) => persistSettings(next)}
              onEmergencyFlatten={emergencyFlatten}
              shieldLocked={shieldLocked}
              onUnlockShield={() => {
                setShieldLocked(false);
                toast.success("Trading unlocked");
              }}
            />
          )}
        </main>
      </div>

      {/* MODAL 1: INLINE SIZE & TRADE FROM WATCHLIST / SIGNAL */}
      {editingSignal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm">
          <div className="glass-panel rounded-3xl p-6 w-full max-w-md space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">
                Stage Order · {editingSignal.symbol} ({editingSignal.side})
              </h3>
              <button
                type="button"
                onClick={() => setEditingSignal(null)}
                className="p-1 rounded-lg text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <OrderCalculatorTicket
              compact
              equity={equityVal}
              livePrice={editingSignal.entry}
              connected={isConnected}
              canTrade={canTrade}
              defaults={{
                symbol: editingSignal.symbol,
                side: editingSignal.side,
                sizingMode: settings.sizing_mode,
                riskPct: settings.default_risk_pct,
                riskUsd: settings.default_risk_usd,
                fixedLot: settings.default_fixed_lot,
                lockSize: settings.lock_size,
                leverage: settings.default_leverage,
                initialEntry: editingSignal.entry,
                initialSl: editingSignal.sl,
                initialTp: editingSignal.tp,
              }}
              onExecuted={() => {
                setEditingSignal(null);
                setTimeout(() => syncBroker(true), 700);
              }}
            />
          </div>
        </div>
      )}

      {/* MODAL 2: EDIT LIVE POSITION SL / TP */}
      {editingPos && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-sm">
          <div className="glass-panel rounded-3xl p-6 w-full max-w-sm space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">Edit Stops · {editingPos.symbol}</h3>
              <button
                type="button"
                onClick={() => setEditingPos(null)}
                className="p-1 rounded-lg text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="text-xs font-semibold block mb-1">Stop Loss Price</label>
                <input
                  type="number"
                  step="any"
                  value={editingPos.sl}
                  onChange={(e) => setEditingPos({ ...editingPos, sl: e.target.value })}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono text-rose-600 dark:text-rose-400"
                />
              </div>
              <div>
                <label className="text-xs font-semibold block mb-1">Take Profit Price</label>
                <input
                  type="number"
                  step="any"
                  value={editingPos.tp}
                  onChange={(e) => setEditingPos({ ...editingPos, tp: e.target.value })}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono text-emerald-600 dark:text-emerald-400"
                />
              </div>
              <button
                type="button"
                onClick={savePositionStops}
                className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs cursor-pointer"
              >
                Update Stops on Exchange
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
