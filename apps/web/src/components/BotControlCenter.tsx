"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion } from "framer-motion";
import {
  Activity,
  AlertTriangle,
  Bell,
  Bot,
  CandlestickChart,
  Check,
  CheckCircle2,
  Copy,
  Download,
  Edit3,
  Eye,
  EyeOff,
  FlaskConical,
  History,
  Info,
  Layers,
  LayoutDashboard,
  Link2,
  ListFilter,
  Lock,
  LogOut,
  Menu,
  Play,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Shield,
  Sparkles,
  Star,
  Trash2,
  TrendingDown,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  AssetGroup,
  DATA_FEED_SOURCES,
  formatBrokerDisplayName,
  formatTimeframeLabel,
  getDefaultFeedForBroker,
  getMarketsForBroker,
  MARKETS,
  MarketInstrument,
  STRATEGY_CATALOG,
  SUPPORTED_BROKERS,
  TIMEFRAMES,
  TimeframeId,
} from "@/lib/markets";
import { RequestedFeedSource } from "@/lib/marketFeeds";
import {
  BotLimitsConfig,
  computeOpenPositionsRiskUsd,
  DEFAULT_BOT_LIMITS_CONFIG,
  DEFAULT_PORTFOLIO_SPLIT_CONFIG,
  evaluatePeakProfitCapture,
  normalizeBotLimitsConfig,
  normalizePortfolioSplitConfig,
  PortfolioSplitConfig,
} from "@/lib/portfolioRiskManager";
import {
  BrokerDailyDrawdownProfile,
  DEFAULT_BROKER_DRAWDOWN,
  evaluateBrokerDailyDrawdown,
  extractBrokerDrawdown,
} from "@/lib/brokerDrawdown";
import LiveChart, { ChartPositionOverlay } from "./LiveChart";
import EquityChart from "./EquityChart";
import { ThemeToggle } from "./ThemeProvider";
import DashPredyLogo from "./DashPredyLogo";
import OrderCalculatorTicket from "./OrderCalculatorTicket";
import SettingsControlPanel, { UserSettingsState } from "./SettingsControlPanel";
import TradeHistoryPanel from "./TradeHistoryPanel";
import type { AiScanSignal } from "@/app/api/ai/scan/route";
import type { ApexModelRegistry, ApexModelToggles } from "@/lib/apexEnsembleCouncil";
import {
  AnimatedSection,
  PremiumSelect,
  SegmentedControl,
  TactileButton,
  TactileSwitch,
} from "@/components/ui/Controls";
import GlobalHoverTooltip from "@/components/ui/GlobalHoverTooltip";

function timeoutSignal(ms: number): AbortSignal | undefined {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(ms);
  }
  if (typeof AbortController !== "undefined") {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms);
    return controller.signal;
  }
  return undefined;
}

type NavSection =
  | "overview"
  | "charts"
  | "watchlist"
  | "history"
  | "bots"
  | "backtest"
  | "brokers"
  | "community"
  | "settings";

type BotState = "active" | "monitor" | "paused";
type BotDispatchMode = "inherit" | "auto" | "approve" | "notify_only";
type WatchlistRoutingMode = "inherit" | "auto" | "approve" | "muted";
type BotsSubTab = "bots" | "open_orders" | "library" | "builder" | "council";

interface Props {
  initialEmail: string;
  initialRole: "user" | "admin" | "super_admin";
  initialTier: string;
  canTrade: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
}

interface BybitPosition {
  id?: string;
  symbol: string;
  side: "BUY" | "SELL";
  size: number;
  contractUnits?: number;
  marginUsed?: number;
  entryPrice: number;
  markPrice: number;
  stopLoss: number;
  takeProfit: number;
  unrealisedPnl: number;
  grossUnrealisedPnl?: number;
  estFeeUsd?: number;
  spreadOffsetUsd?: number;
  leverage: string;
  origin?: string;
  strategyName?: string;
  savedTpPrice?: number;
  gateway?: string;
}

interface DailyBrokerStats {
  winUsd: number;
  lossUsd: number;
  netUsd: number;
  winCount: number;
  lossCount: number;
  totalClosed: number;
  winRatePct: number;
}

interface BrokerSnapshot {
  ok: boolean;
  connected: boolean;
  accountingStyle?: "UTA_MARGIN" | "CROSS_MARGIN_FX";
  accountId?: string;
  brokerType?: string;
  providerTag?: string;
  accountLabel?: string;
  dailyDrawdown?: BrokerDailyDrawdownProfile;
  totalEquity?: number;
  walletBalance?: number;
  availableBalance?: number;
  usedMargin?: number;
  marginLevel?: number;
  usdtBalance?: number;
  unrealisedPnl?: number;
  dailyRealizedPnl?: number;
  dailyStats?: DailyBrokerStats;
  latencyMs?: number;
  positions?: BybitPosition[];
  message?: string;
  error?: string;
}

interface BrokerAccountRow {
  id: string;
  broker_type: string;
  environment: string;
  label: string;
  api_key_masked?: string | null;
  webhook_token?: string | null;
  is_active: boolean;
  perm_read_balance?: boolean;
  perm_manual_trade?: boolean;
  perm_bot_auto_trade?: boolean;
  perm_auto_flatten?: boolean;
  max_lot_cap?: number;
  max_risk_usd_cap?: number;
  symbol_map?: Record<string, unknown> | null;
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
}

interface CustomStrategyRow {
  id: string;
  name: string;
  description_prompt: string;
  timeframe: string;
  symbols: string[];
  dispatch_mode: BotDispatchMode;
  is_active: boolean;
  rule_spec: {
    baseEngine?: string;
    baseEngineName?: string;
    humanSummary?: string;
    trendFilter?: string;
    minAiConfidence?: number;
    slMultiplierAtr?: number;
    rrRatio?: number;
  };
}

interface WatchlistRow {
  symbol: string;
  routing_mode: WatchlistRoutingMode;
  custom_lot?: number | null;
  custom_risk_usd?: number | null;
  custom_entry_price?: number | null;
  custom_sl_price?: number | null;
  custom_tp_price?: number | null;
  notes?: string | null;
}

interface CommunityMemberRow {
  id: string;
  email: string;
  role: "user" | "admin" | "super_admin";
  community_access: "viewer" | "trader" | "suspended";
  subscription_tier: string;
  broker_count: number;
  created_at: string;
}

interface ManagedBot {
  id: string;
  name: string;
  subtitle: string;
  venue: string;
  symbols: string[];
  state: BotState;
  dispatchMode: BotDispatchMode;
}

interface BacktestResult {
  ok: boolean;
  symbol: string;
  provider: string;
  barsAnalyzed: number;
  rawSetups: number;
  tradesTaken: number;
  winRatePct: number;
  avgR: number;
  totalR: number;
  profitFactor: number;
  finalEquity: number;
  initialBalance?: number;
  returnPct: number;
  maxDdPct: number;
  propStatus: string;
  equityCurve: { time: number; value: number }[];
  drawdownCurve?: { time: number; value: number }[];
  recentTrades: {
    time: number;
    direction: string;
    strategy: string;
    entry: number;
    exit: number;
    outcome: string;
    netR: number;
    pnl: number;
  }[];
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
  prop_preset: "Balanced",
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
    id: "forex_ai_alpha",
    name: "Forex AI Alpha Bot",
    subtitle:
      "26-feature calibrated AI gatekeeper across G10 FX pairs with 8-currency correlation, killzone & rollover guards.",
    venue: "",
    symbols: ["EURUSD", "GBPUSD", "USDJPY", "AUDUSD", "USDCAD", "USDCHF", "EURGBP", "EURJPY", "GBPJPY"],
    state: "paused",
    dispatchMode: "inherit",
  },
  {
    id: "crypto_momentum",
    name: "Crypto Perps Momentum Bot",
    subtitle: "Scans Volatility Squeeze, EMA Pullback, and Volume Ignition setups across your active broker.",
    venue: "",
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "AVAXUSDT", "LINKUSDT"],
    state: "active",
    dispatchMode: "inherit",
  },
  {
    id: "gold_fx_smc",
    name: "Gold & Forex Smart-Money Bot",
    subtitle: "Tracks Liquidity Sweeps, FVG Mitigations, and London/NY Killzone ORB on FX, Metals & Indices.",
    venue: "",
    symbols: ["XAUUSD", "XAUTUSDT", "EURUSD", "GBPUSD", "USDJPY", "NAS100"],
    state: "active",
    dispatchMode: "inherit",
  },
  {
    id: "mean_reversion_guard",
    name: "VWAP & Range Reversion Bot",
    subtitle: "Captures ±2σ VWAP & Keltner snap-backs during ranging sessions with ADX anti-trend gating.",
    venue: "",
    symbols: ["BTCUSDT", "ETHUSDT", "EURUSD", "GBPUSD", "ADAUSDT"],
    state: "paused",
    dispatchMode: "inherit",
  },
];

const QUICK_FAVORITES = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "XRPUSDT", "XAUUSD", "EURUSD", "GBPUSD", "NAS100"];

function formatGlobalMode(mode: UserSettingsState["bot_submission_mode"]) {
  if (mode === "auto") return "Auto-Trade";
  if (mode === "notify_only") return "Alerts Only";
  return "Ask First";
}

function normalizeSection(view?: string): NavSection {
  if (view === "terminal" || view === "charts") return "charts";
  if (
    view === "watchlist" ||
    view === "history" ||
    view === "bots" ||
    view === "backtest" ||
    view === "brokers" ||
    view === "community" ||
    view === "settings"
  ) {
    return view;
  }
  return "overview";
}

export default function BotControlCenter({
  initialEmail,
  initialRole,
  initialTier,
  canTrade,
  isAdmin,
  isSuperAdmin,
}: Props) {
  const supabase = createClient();

  const [section, setSection] = useState<NavSection>("overview");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Persisted global settings + data feed + enabled strategies
  const [settings, setSettings] = useState<UserSettingsState>(DEFAULT_SETTINGS);
  const [feedSource, setFeedSource] = useState<RequestedFeedSource>("auto");
  const [enabledStrategies, setEnabledStrategies] = useState<string[]>(
    STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id)
  );
  const [bots, setBots] = useState<ManagedBot[]>(INITIAL_BOTS);
  const [portfolioSplit, setPortfolioSplit] = useState<PortfolioSplitConfig>(
    DEFAULT_PORTFOLIO_SPLIT_CONFIG
  );
  const [botLimits, setBotLimits] = useState<BotLimitsConfig>(DEFAULT_BOT_LIMITS_CONFIG);
  const [apexRegistry, setApexRegistry] = useState<ApexModelRegistry | null>(null);
  const [apexModelToggles, setApexModelToggles] = useState<ApexModelToggles>({
    alpha158_quant: true,
    kronos_kline: true,
    trading_agents_desk: true,
    adaptive_regime_guard: true,
    rl_policy_sizer: true,
    macro_sentiment_ai: true,
    forex_institutional_ai: true,
    microstructure_shield: true,
    sniper_technicals: true,
  });
  const [shieldLocked, setShieldLocked] = useState(false);

  // Broker & Account telemetry
  const [broker, setBroker] = useState<BrokerSnapshot | null>(null);
  const [brokerInstruments, setBrokerInstruments] = useState<MarketInstrument[] | null>(null);
  const [syncing, setSyncing] = useState(false);
  const syncInFlightRef = useRef<boolean>(false);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [syncFlash, setSyncFlash] = useState(false);
  const scanReqIdRef = useRef<number>(0);
  const drawdownHaltRef = useRef<boolean>(false);
  const [accounts, setAccounts] = useState<BrokerAccountRow[]>([]);
  const [approvals, setApprovals] = useState<TradeApprovalRow[]>([]);
  const [customStrategies, setCustomStrategies] = useState<CustomStrategyRow[]>([]);
  const [watchlist, setWatchlist] = useState<Record<string, WatchlistRow>>({});
  const [members, setMembers] = useState<CommunityMemberRow[]>([]);
  const [paywallEnabled, setPaywallEnabled] = useState(true);

  // Charts state
  const [market, setMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrice, setLivePrice] = useState(0);
  const [showEmaOverlay, setShowEmaOverlay] = useState(true);
  const [chartStrategyId, setChartStrategyId] = useState<string>("all");

  // Watchlist & Signals state
  const [scanSignals, setScanSignals] = useState<AiScanSignal[]>([]);
  const [scanning, setScanning] = useState(false);
  const [cloudTicking, setCloudTicking] = useState(false);
  const [lastBotTick, setLastBotTick] = useState<{
    ranAt: string;
    scanned: number;
    executed: number;
    managed: number;
    summary: string;
  } | null>(null);
  const [scanTf, setScanTf] = useState<string>("15");
  const [scanAiMode, setScanAiMode] = useState<string>("a_plus");
  const [watchlistGroup, setWatchlistGroup] = useState<"ALL" | AssetGroup>("ALL");
  const [watchlistStrategyFilter, setWatchlistStrategyFilter] = useState<string>("all");
  const [watchlistQuery, setWatchlistQuery] = useState("");
  const [editingSignal, setEditingSignal] = useState<{
    symbol: string;
    side: "BUY" | "SELL";
    entry: number;
    sl: number;
    tp: number;
  } | null>(null);

  // Inline SL/TP editing for open positions & approvals
  const [editingPos, setEditingPos] = useState<{ symbol: string; sl: string; tp: string } | null>(null);
  const [posActionKey, setPosActionKey] = useState<string | null>(null);
  const [wsLiveActive, setWsLiveActive] = useState(false);
  const [wsTicksPerSec, setWsTicksPerSec] = useState(0);
  const wsFreshTickRef = useRef<Map<string, { price: number; ts: number }>>(new Map());
  const wsBasisOffsetRef = useRef<Map<string, number>>(new Map());
  const wsTickCounterRef = useRef(0);
  const wsLastRealTickRef = useRef(0);
  const [macroNews, setMacroNews] = useState<{
    status: "CLEAR" | "UPCOMING" | "BLACKOUT";
    windowMins: number;
    activeEvents: { title: string; country: string; minutesDelta: number; forecast?: string }[];
    upcomingEvents: { title: string; country: string; minutesUntil: number; forecast?: string }[];
  } | null>(null);
  const [approvalEdits, setApprovalEdits] = useState<
    Record<string, { sl: string; tp: string; qty: string }>
  >({});

  // Bots & Strategies sub-tab + filter + Visual Rule Builder state
  const [botsTab, setBotsTab] = useState<BotsSubTab>("bots");
  const [strategyCatFilter, setStrategyCatFilter] = useState<string>("ALL");
  const [strategySearch, setStrategySearch] = useState("");

  const [csName, setCsName] = useState("");
  const [csBaseEngine, setCsBaseEngine] = useState<string>("smc_sweep");
  const [csTrendFilter, setCsTrendFilter] = useState<"ema_20_50" | "htf_4h_bias" | "none">("ema_20_50");
  const [csSessionFilter, setCsSessionFilter] = useState<"all" | "london_ny" | "asia_sweep">("all");
  const [csTf, setCsTf] = useState("15m");
  const [csSymbols, setCsSymbols] = useState<string[]>(["BTCUSDT", "ETHUSDT", "SOLUSDT", "XAUUSD"]);
  const [csSlAtr, setCsSlAtr] = useState("1.5");
  const [csRR, setCsRR] = useState("2.5");
  const [csMinConf, setCsMinConf] = useState("75");
  const [csMode, setCsMode] = useState<BotDispatchMode>("inherit");
  const [csNotes, setCsNotes] = useState("");
  const [compilingRule, setCompilingRule] = useState(false);

  // Backtest state
  const [btSymbol, setBtSymbol] = useState("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState("all");
  const [btTf, setBtTf] = useState("60");
  const [btAiMode, setBtAiMode] = useState("a_plus");
  const [btRR, setBtRR] = useState("2.5");
  const [btRunning, setBtRunning] = useState(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  // Broker connect state
  const [brokerCatFilter, setBrokerCatFilter] = useState<string>("ALL");
  const [newBrokerType, setNewBrokerType] = useState("BYBIT");
  const [newBrokerEnv, setNewBrokerEnv] = useState("DEMO");
  const [newBrokerLabel, setNewBrokerLabel] = useState("");
  const [newApiKey, setNewApiKey] = useState("");
  const [newApiSecret, setNewApiSecret] = useState("");
  const [newApiPassphrase, setNewApiPassphrase] = useState("");
  const [newMaxLot, setNewMaxLot] = useState("5");
  const [newMaxRiskUsd, setNewMaxRiskUsd] = useState("1000");
  const [savingBroker, setSavingBroker] = useState(false);

  const didInitRef = useRef(false);
  const prevBrokerKeyRef = useRef<string>("");
  const brokerFormRef = useRef<HTMLElement | null>(null);

  const selectNav = (next: NavSection) => {
    setSection(next);
    setMobileMenuOpen(false);
  };

  const activeBrokerType = broker?.connected
    ? String(broker.providerTag || broker.brokerType || "").toUpperCase()
    : null;
  const activeBrokerTypeRef = useRef<string | null>(null);
  activeBrokerTypeRef.current = activeBrokerType;
  const activeBrokerKey = broker?.connected
    ? `${broker.accountId || ""}:${activeBrokerType || ""}:${broker.accountLabel || ""}`
    : "NONE";
  const effectiveFeedSource: RequestedFeedSource =
    feedSource === "auto"
      ? (getDefaultFeedForBroker(activeBrokerType) as RequestedFeedSource)
      : feedSource;

  // Active broker's accessible currency pairs / instruments (strictly scoped to active brokerage)
  const brokerMarkets = useMemo<MarketInstrument[]>(() => {
    if (brokerInstruments && brokerInstruments.length > 0) {
      return brokerInstruments;
    }
    return getMarketsForBroker(activeBrokerType);
  }, [brokerInstruments, activeBrokerType]);

  // Fetch live broker-verified tradable instruments whenever active broker changes
  useEffect(() => {
    let cancelled = false;
    const brokerChanged =
      prevBrokerKeyRef.current !== "" && prevBrokerKeyRef.current !== activeBrokerKey;
    prevBrokerKeyRef.current = activeBrokerKey;

    if (brokerChanged) {
      // Strictly wipe stale signals & approvals from previous broker immediately
      setScanSignals([]);
      setWatchlistGroup("ALL");
      setBrokerInstruments(null);
      setShieldLocked(false);
    }

    const loadInstruments = async () => {
      try {
        const res = await fetch("/api/brokers/instruments", { cache: "no-store" });
        const data = await res.json();
        if (!cancelled && data.ok && Array.isArray(data.instruments) && data.instruments.length > 0) {
          setBrokerInstruments(data.instruments);
          if (brokerChanged) {
            setMarket(data.instruments[0]);
            setBtSymbol(data.instruments[0].symbol);
          }
        }
      } catch {
        if (!cancelled) setBrokerInstruments(null);
      }
    };
    loadInstruments();
    return () => {
      cancelled = true;
    };
  }, [activeBrokerKey]);

  // Keep selected chart pair & backtest pair valid when switching brokers
  useEffect(() => {
    if (!brokerMarkets.length) return;
    if (!brokerMarkets.some((m) => m.symbol === market.symbol)) {
      setMarket(brokerMarkets[0]);
    }
    if (!brokerMarkets.some((m) => m.symbol === btSymbol)) {
      setBtSymbol(brokerMarkets[0].symbol);
    }
    if (
      watchlistGroup !== "ALL" &&
      !brokerMarkets.some((m) => m.group === watchlistGroup)
    ) {
      setWatchlistGroup("ALL");
    }
  }, [brokerMarkets, market.symbol, btSymbol, watchlistGroup]);

  // Market dropdown options (strictly scoped to connected brokerage's accessible pairs)
  const marketSelectOptions = useMemo(
    () =>
      brokerMarkets.map((m) => ({
        value: m.symbol,
        label: m.symbol,
        subtitle: m.label,
        group: m.group,
        badge: m.assetClass === "CRYPTO" ? "CRYPTO" : "FX/CFD",
        badgeTone: (m.assetClass === "CRYPTO" ? "blue" : "amber") as "blue" | "amber",
      })),
    [brokerMarkets]
  );

  const strategySelectOptions = useMemo(
    () => [
      {
        value: "all",
        label: `All Enabled Strategies (${enabledStrategies.length + customStrategies.filter((c) => c.is_active).length})`,
        subtitle: "Evaluates every active strategy & custom rule together",
        badge: "ALL",
        badgeTone: "blue" as const,
      },
      ...STRATEGY_CATALOG.map((s) => ({
        value: s.id,
        label: s.name,
        subtitle: `${s.timeframe} · ${s.bestFor}`,
        group: s.category,
        badge: `${s.defaultRR}R`,
        badgeTone: "neutral" as const,
      })),
    ],
    [enabledStrategies.length, customStrategies]
  );

  const brokerSelectOptions = useMemo(
    () =>
      SUPPORTED_BROKERS.map((b) => ({
        value: b.id,
        label: b.name,
        subtitle: b.mode,
        group: b.category,
        badge: b.status === "Local Docker Only" ? "DOCKER" : b.status === "EA Bridge Ready" ? "EA" : "API",
        badgeTone: (b.status === "Local Docker Only"
          ? "amber"
          : b.status === "EA Bridge Ready"
          ? "blue"
          : "emerald") as "amber" | "blue" | "emerald",
      })),
    []
  );

  const syncBroker = useCallback(async (silent = false) => {
    if (silent && syncInFlightRef.current) return;
    syncInFlightRef.current = true;
    if (!silent) setSyncing(true);
    try {
      const res = await fetch("/api/bybit/sync", {
        cache: "no-store",
        signal: timeoutSignal(10_000),
      });
      const data: BrokerSnapshot = await res.json();
      // Preserve last valid broker balance on transient upstream rate-limit/5xx poll errors
      if (res.ok && data.ok !== false) {
        const isCrossFx =
          data.accountingStyle === "CROSS_MARGIN_FX" ||
          (!data.accountingStyle &&
            !["BYBIT", "BINANCE", "OKX", "BITGET", "KUCOIN", "KRAKEN", "COINBASE", "GATEIO", "MEXC"].includes(
              String(data.providerTag || data.brokerType || "").toUpperCase()
            ));
        // Anti-regression + basis-anchoring guard across ALL brokerages (Crypto, Forex, Gold & Silver)
        const nowTs = Date.now();
        if (Array.isArray(data.positions) && data.positions.length > 0 && wsFreshTickRef.current.size > 0) {
          let pnlDeltaSum = 0;
          data.positions = data.positions.map((pos) => {
            const symUp = pos.symbol.toUpperCase();
            const fresh = wsFreshTickRef.current.get(symUp);
            if (!fresh) return pos;
            // Calibrate broker-specific quote basis vs public stream uniformly across ALL brokerages
            if (pos.markPrice > 0 && fresh.price > 0) {
              const prevBasis = wsBasisOffsetRef.current.get(symUp);
              const rawBasis = pos.markPrice - fresh.price;
              // Smoothly anchor basis if reasonable (< 2% difference)
              if (Math.abs(rawBasis) < pos.markPrice * 0.02) {
                wsBasisOffsetRef.current.set(
                  symUp,
                  prevBasis != null ? prevBasis * 0.65 + rawBasis * 0.35 : rawBasis
                );
              }
            }
            if (nowTs - fresh.ts > 2400) return pos;
            const basis = wsBasisOffsetRef.current.get(symUp) || 0;
            const dec = symUp.includes("JPY") && !symUp.endsWith("USDT") ? 3 : pos.entryPrice < 10 ? 5 : 2;
            const livePx = Number((fresh.price + basis).toFixed(dec));
            const diff = pos.side === "BUY" ? livePx - pos.entryPrice : pos.entryPrice - livePx;
            const units = pos.contractUnits && pos.contractUnits > 0 ? pos.contractUnits : pos.size;
            const rawGross =
              symUp.includes("JPY") && !symUp.endsWith("USDT") && pos.entryPrice > 10
                ? (diff * units) / pos.entryPrice
                : diff * units;
            const nextPnl = Number(
              (rawGross - (pos.spreadOffsetUsd ?? pos.estFeeUsd ?? 0)).toFixed(2)
            );
            pnlDeltaSum += nextPnl - pos.unrealisedPnl;
            return {
              ...pos,
              markPrice: livePx,
              grossUnrealisedPnl: Number(rawGross.toFixed(2)),
              unrealisedPnl: nextPnl,
            };
          });
          if (Math.abs(pnlDeltaSum) > 0.005) {
            data.unrealisedPnl = Number(((data.unrealisedPnl || 0) + pnlDeltaSum).toFixed(2));
            data.totalEquity = Number(((data.totalEquity || 0) + pnlDeltaSum).toFixed(2));
            if (isCrossFx && typeof data.availableBalance === "number") {
              data.availableBalance = Number(Math.max(0, data.availableBalance + pnlDeltaSum).toFixed(2));
            }
          }
        }
        setBroker(data);
        const nowStr = new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        });
        setLastSyncedAt(nowStr);
        if (!silent) {
          setSyncFlash(true);
          setTimeout(() => setSyncFlash(false), 3800);
          const cleanName = formatBrokerDisplayName(data.accountLabel, data.brokerType);
          if (data.connected) {
            toast.success(
              `Synced ${cleanName} · Balance ${fmtUsd(data.walletBalance ?? data.totalEquity)} (${nowStr})`
            );
          } else {
            toast.info("No broker connected yet. Add one under Brokers.");
          }
        }
      } else if (!silent) {
        toast.error(data.error || data.message || "Temporary broker sync issue — keeping last balance");
      }
    } catch {
      if (!silent) toast.error("Failed to sync broker account");
    } finally {
      syncInFlightRef.current = false;
      if (!silent) setSyncing(false);
    }
  }, []);

  const loadWorkspaceState = useCallback(async () => {
    try {
      const [setRes, accRes, appRes, stratRes, wlRes, modRes, commRes] = await Promise.all([
        fetch("/api/settings", { cache: "no-store", signal: timeoutSignal(10_000) }),
        fetch("/api/accounts", { cache: "no-store", signal: timeoutSignal(10_000) }),
        fetch("/api/approvals", { cache: "no-store", signal: timeoutSignal(10_000) }),
        fetch("/api/strategies/compile", { cache: "no-store", signal: timeoutSignal(10_000) }),
        fetch("/api/watchlist", { cache: "no-store", signal: timeoutSignal(10_000) }),
        fetch("/api/models", { cache: "no-store", signal: timeoutSignal(10_000) }),
        isAdmin
          ? fetch("/api/community", { cache: "no-store", signal: timeoutSignal(10_000) })
          : Promise.resolve(null),
      ]);

      const [setJ, accJ, appJ, stratJ, wlJ, modJ] = await Promise.all([
        setRes.json(),
        accRes.json(),
        appRes.json(),
        stratRes.json(),
        wlRes.json(),
        modRes.json().catch(() => ({ ok: false })),
      ]);

      if (modJ?.ok && modJ.registry) {
        setApexRegistry(modJ.registry as ApexModelRegistry);
      }

      if (setJ.ok && setJ.settings) {
        const s = { ...DEFAULT_SETTINGS, ...setJ.settings };
        setSettings(s);
        const bs = (setJ.settings.bot_states || {}) as Record<string, unknown>;
        if (bs._apexModels && typeof bs._apexModels === "object") {
          setApexModelToggles((prev) => {
            const next = { ...prev };
            for (const [k, v] of Object.entries(bs._apexModels as Record<string, unknown>)) {
              if (k in next && typeof v === "boolean") next[k] = v;
            }
            return next;
          });
        }
        if (typeof bs._feedSource === "string") {
          setFeedSource(bs._feedSource as RequestedFeedSource);
        }
        if (Array.isArray(bs._enabledStrategies) && bs._enabledStrategies.length > 0) {
          setEnabledStrategies(bs._enabledStrategies.map(String));
        }
        if (typeof bs._paywallEnabled === "boolean") {
          setPaywallEnabled(bs._paywallEnabled);
        }
        if (bs._portfolioSplit && typeof bs._portfolioSplit === "object") {
          setPortfolioSplit(normalizePortfolioSplitConfig(bs._portfolioSplit));
        }
        if (bs._botLimits && typeof bs._botLimits === "object") {
          setBotLimits(normalizeBotLimitsConfig(bs._botLimits));
        } else {
          setBotLimits(DEFAULT_BOT_LIMITS_CONFIG);
        }
        setBots((prev) =>
          prev.map((b) => {
            const saved = bs[b.id] as { state?: BotState; dispatchMode?: BotDispatchMode } | undefined;
            return saved
              ? {
                  ...b,
                  state: saved.state || b.state,
                  dispatchMode: saved.dispatchMode || "inherit",
                }
              : b;
          })
        );
        if (!didInitRef.current && s.default_view) {
          setSection(normalizeSection(s.default_view));
        }
      }
      if (accJ.ok) setAccounts(accJ.accounts || []);
      if (appJ.ok) setApprovals(appJ.approvals || []);
      if (stratJ.ok) setCustomStrategies(stratJ.strategies || []);
      if (wlJ.ok && Array.isArray(wlJ.items)) {
        const map: Record<string, WatchlistRow> = {};
        for (const row of wlJ.items) map[row.symbol] = row;
        setWatchlist(map);
      }
      if (commRes) {
        const commJ = await commRes.json();
        if (commJ.ok) setMembers(commJ.members || []);
      }
    } catch {}
  }, [isAdmin]);

  const activeScanSymbols = useMemo(() => {
    const pool =
      watchlistGroup === "ALL"
        ? brokerMarkets
        : brokerMarkets.filter((m) => m.group === watchlistGroup);
    return pool.slice(0, 20).map((m) => m.symbol);
  }, [watchlistGroup, brokerMarkets]);

  const runLiveScan = useCallback(
    async (
      silent = false,
      overrideSymbols?: string[],
      overrides?: { timeframe?: string; aiMode?: string; strategyId?: string }
    ) => {
      const reqId = ++scanReqIdRef.current;
      const targetTf = overrides?.timeframe ?? scanTf;
      const targetAiMode = overrides?.aiMode ?? scanAiMode;
      const targetStrat = overrides?.strategyId ?? watchlistStrategyFilter;
      setScanning(true);
      try {
        const res = await fetch("/api/ai/scan", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: timeoutSignal(20_000),
          body: JSON.stringify({
            symbols: overrideSymbols || activeScanSymbols,
            timeframe: targetTf,
            aiMode: targetAiMode,
            targetRR: settings.default_rr || 2.5,
            strategyId: targetStrat,
            enabledStrategies,
            feedSource: effectiveFeedSource,
          }),
        });
        const data = await res.json();
        if (reqId !== scanReqIdRef.current) return;
        if (data.ok) {
          setScanSignals(data.signals || []);
          if (!silent) {
            toast.success(
              `Scanned ${data.signals?.length || 0} instruments on ${formatTimeframeLabel(targetTf)}`
            );
          }
        }
      } finally {
        if (reqId === scanReqIdRef.current) {
          setScanning(false);
        }
      }
    },
    [
      activeScanSymbols,
      scanTf,
      scanAiMode,
      settings.default_rr,
      watchlistStrategyFilter,
      enabledStrategies,
      effectiveFeedSource,
    ]
  );

  // Auto-rescan Watchlist & Signals whenever the active broker's instrument list changes
  const scannedBrokerKeyRef = useRef<string>("");
  useEffect(() => {
    if (!didInitRef.current || !brokerMarkets.length) return;
    const scanSig = `${activeBrokerKey}:${brokerMarkets.length}:${brokerMarkets[0]?.symbol || ""}`;
    if (scannedBrokerKeyRef.current === scanSig) return;
    scannedBrokerKeyRef.current = scanSig;
    runLiveScan(true, brokerMarkets.slice(0, 20).map((m) => m.symbol));
  }, [activeBrokerKey, brokerMarkets, runLiveScan]);

  const cloudTickInFlightRef = useRef(false);
  const runCloudBotTick = useCallback(
    async (silent = false, options?: { forceExecuteSplit?: boolean; manageOnly?: boolean }) => {
      if (silent && cloudTickInFlightRef.current) return;
      cloudTickInFlightRef.current = true;
      setCloudTicking(true);
      try {
        const res = await fetch("/api/engine/tick", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: timeoutSignal(options?.manageOnly ? 12_000 : 28_000),
          body: JSON.stringify({
            forceExecuteSplit: Boolean(options?.forceExecuteSplit),
            manageOnly: Boolean(options?.manageOnly),
          }),
        });
        const data = await res.json();
        if (data.ok && data.report) {
          const r = data.report;
          const execCount = r.executed?.length || 0;
          const capCount = r.capturedProfits?.length || 0;
          const mgdCount = r.managedPositions?.length || 0;
          const parts: string[] = [];
          if (capCount > 0) {
            const capTotal = r.capturedProfits.reduce(
              (acc: number, c: { pnlUsd: number }) => acc + (c.pnlUsd || 0),
              0
            );
            parts.push(
              `Captured profit on ${capCount} trade(s) (+$${capTotal.toFixed(2)})`
            );
          }
          if (execCount > 0) {
            parts.push(
              `Executed ${execCount} trade(s): ${r.executed
                .map((e: { side: string; symbol: string }) => `${e.side} ${e.symbol}`)
                .join(", ")}`
            );
          } else if (mgdCount > 0 && capCount === 0) {
            parts.push(`Managed ${mgdCount} open position(s)`);
          }
          const firstSkip = Array.isArray(r.skipped) && r.skipped.length > 0 ? String(r.skipped[0]) : "";
          const summary =
            r.haltedByDailyDrawdown
              ? "Daily drawdown limit hit — all trading bots stopped"
              : parts.length > 0
              ? parts.join(" · ")
              : firstSkip
              ? `Scanned ${r.scanned || 0} instruments · ${firstSkip}`
              : `Scanned ${r.scanned || 0} instruments · Monitoring live`;
          setLastBotTick({
            ranAt: new Date(data.ranAt || Date.now()).toLocaleTimeString(),
            scanned: r.scanned || 0,
            executed: execCount,
            managed: mgdCount,
            summary,
          });
          if (r.haltedByDailyDrawdown) {
            setShieldLocked(true);
            toast.error(summary);
            syncBroker(true);
            loadWorkspaceState();
          } else if (execCount > 0 || mgdCount > 0 || capCount > 0) {
            toast.success(summary);
            syncBroker(true);
            loadWorkspaceState();
          } else if (!silent) {
            toast.info(summary);
          }
        } else if (!silent && data.error) {
          toast.error(data.error);
        }
      } catch {
        if (!silent) toast.error("Cloud bot cycle failed");
      } finally {
        cloudTickInFlightRef.current = false;
        setCloudTicking(false);
      }
    },
    [syncBroker, loadWorkspaceState]
  );

  // Real-time ~1-second live broker sync loop (overlap-guarded & pauses cleanly when tab is hidden)
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;

    loadWorkspaceState();

    const loop = async () => {
      if (!alive) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        await syncBroker(true);
      }
      if (alive) {
        // 2500ms REST reconciliation on Bybit/exchanges (WebSockets stream sub-second ticks); 4000ms on IQ Option
        const cadenceMs = activeBrokerTypeRef.current === "IQ_OPTION" ? 4000 : 2500;
        timer = setTimeout(loop, cadenceMs);
      }
    };

    const onVisChange = () => {
      if (document.visibilityState === "visible" && alive) {
        if (timer) clearTimeout(timer);
        loop();
      }
    };

    loop();
    document.addEventListener("visibilitychange", onVisChange);
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisChange);
    };
  }, [syncBroker, loadWorkspaceState]);

  // Real-time cloud auto-trading & open-position protection heartbeat across ALL brokerages:
  // Keeps running whenever Auto-Trade is active OR any open position needs management (even during Daily Drawdown lock!)
  const brokerOnline = Boolean(broker?.connected);
  const hasOpenPositions = Boolean(broker?.positions?.length);
  useEffect(() => {
    const shouldHeartbeat =
      brokerOnline &&
      ((settings.bot_submission_mode === "auto" && !shieldLocked) || hasOpenPositions);
    if (!shouldHeartbeat) return;
    const isIq = activeBrokerType === "IQ_OPTION";
    const intervalMs = hasOpenPositions ? (isIq ? 20000 : 12000) : isIq ? 45000 : 30000;
    let beatCount = 0;
    const id = setInterval(() => {
      beatCount++;
      // When positions are open, run fast manageOnly protection on most beats and full 23-pair scan every 3rd beat
      const runManageOnly = hasOpenPositions && beatCount % 3 !== 0;
      runCloudBotTick(true, { manageOnly: runManageOnly });
    }, intervalMs);
    return () => clearInterval(id);
  }, [settings.bot_submission_mode, brokerOnline, shieldLocked, hasOpenPositions, activeBrokerType, runCloudBotTick]);

  // Instant Real-Time Browser Peak-Profit Auto-Capture Engine (sub-100ms reaction to live 60fps ticks, across EVERY broker)
  const autoCaptureInFlightRef = useRef<Set<string>>(new Set());
  const autoCaptureCooldownRef = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!brokerOnline || !portfolioSplit.enabled || !broker?.positions?.length) return;
    const rrFallback = settings.default_rr || 2.5;
    const now = Date.now();

    for (const pos of broker.positions) {
      const ev = evaluatePeakProfitCapture(
        pos,
        portfolioSplit,
        pos.savedTpPrice || null,
        rrFallback
      );
      if (!ev.shouldCaptureProfit) continue;

      const posKey = pos.id || `${pos.symbol}:${pos.side}`;
      const lastAttempt = autoCaptureCooldownRef.current.get(posKey) || 0;
      if (autoCaptureInFlightRef.current.has(posKey) || now - lastAttempt < 25000) continue;

      autoCaptureInFlightRef.current.add(posKey);
      autoCaptureCooldownRef.current.set(posKey, now);

      fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: timeoutSignal(12_000),
        body: JSON.stringify({
          symbol: pos.symbol,
          positionId: pos.id,
          side: pos.side,
          size: pos.size,
          gateway: pos.gateway,
          markPrice: pos.markPrice,
          unrealisedPnl: pos.unrealisedPnl,
          closeNote: ev.reason,
        }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data?.ok && Number(data.closedCount || 0) > 0) {
            setBroker((prev) =>
              prev
                ? {
                    ...prev,
                    positions: (prev.positions || []).filter(
                      (p) => (p.id || `${p.symbol}:${p.side}`) !== posKey
                    ),
                  }
                : prev
            );
            toast.success(
              `Auto-Captured ${pos.symbol} (+$${pos.unrealisedPnl.toFixed(2)} at ${ev.peakProgressPct.toFixed(1)}% of Peak TP)`
            );
            syncBroker(true);
            loadWorkspaceState();
          }
        })
        .catch(() => {})
        .finally(() => {
          autoCaptureInFlightRef.current.delete(posKey);
        });
    }
  }, [
    broker?.positions,
    brokerOnline,
    portfolioSplit,
    settings.default_rr,
    syncBroker,
    loadWorkspaceState,
  ]);

  const setBrokerActive = async (id: string, isActive: boolean) => {
    const res = await fetch("/api/accounts", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, isActive }),
    });
    const data = await res.json();
    if (data.ok) {
      toast.success(
        isActive
          ? "Broker activated — all other brokerages are now silent"
          : "Broker set to silent standby"
      );
      setBrokerInstruments(null);
      setScanSignals([]);
      setApprovals([]);
      setWatchlistGroup("ALL");
      await loadWorkspaceState();
      syncBroker(true);
    } else {
      toast.error(data.error || "Could not switch active broker");
    }
  };

  useEffect(() => {
    if (!didInitRef.current) {
      didInitRef.current = true;
      runLiveScan(true);
    }
  }, [runLiveScan]);

  const buildBotStatesBlob = (
    botList: ManagedBot[],
    nextFeed: RequestedFeedSource = feedSource,
    nextStrats: string[] = enabledStrategies,
    nextPaywall: boolean = paywallEnabled,
    nextPortfolioSplit: PortfolioSplitConfig = portfolioSplit,
    nextBotLimits: BotLimitsConfig = botLimits,
    nextApexModels: ApexModelToggles = apexModelToggles
  ) => {
    const blob: Record<string, unknown> = {
      _feedSource: nextFeed,
      _enabledStrategies: nextStrats,
      _paywallEnabled: nextPaywall,
      _portfolioSplit: nextPortfolioSplit,
      _botLimits: nextBotLimits,
      _apexModels: nextApexModels,
    };
    for (const b of botList) {
      blob[b.id] = { state: b.state, dispatchMode: b.dispatchMode };
    }
    return blob;
  };

  const toggleApexModel = async (modelId: string, enabled: boolean) => {
    const next: ApexModelToggles = { ...apexModelToggles, [modelId]: enabled };
    setApexModelToggles(next);
    await persistSettings(
      settings,
      buildBotStatesBlob(
        bots,
        feedSource,
        enabledStrategies,
        paywallEnabled,
        portfolioSplit,
        botLimits,
        next
      )
    );
    const label = apexRegistry?.models.find((m) => m.id === modelId)?.displayName || modelId;
    toast.success(`${label} ${enabled ? "enabled" : "paused"} across your unified account`);
  };

  const updateBotLimits = async (patch: Partial<BotLimitsConfig>) => {
    const next = normalizeBotLimitsConfig({ ...botLimits, ...patch });
    setBotLimits(next);
    await persistSettings(
      settings,
      buildBotStatesBlob(bots, feedSource, enabledStrategies, paywallEnabled, portfolioSplit, next)
    );
    const anyOn =
      next.enforceMaxDailyTrades ||
      next.enforceConsecutiveLossPause ||
      next.enforceMaxOpenPositions ||
      next.enforceCorrelationGuard;
    toast.success(
      anyOn
        ? "Bot trading limits updated"
        : "All optional bot limits turned OFF — bots can trade freely"
    );
  };

  const portfolioSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const portfolioLatestRef = useRef<PortfolioSplitConfig>(portfolioSplit);
  portfolioLatestRef.current = portfolioSplit;

  const updatePortfolioSplit = async (
    patch: Partial<PortfolioSplitConfig>,
    immediate = "enabled" in patch
  ) => {
    const next = normalizePortfolioSplitConfig({ ...portfolioLatestRef.current, ...patch });
    portfolioLatestRef.current = next;
    setPortfolioSplit(next);

    if (portfolioSaveTimerRef.current) {
      clearTimeout(portfolioSaveTimerRef.current);
      portfolioSaveTimerRef.current = null;
    }

    const commitSave = async () => {
      const latest = portfolioLatestRef.current;
      await persistSettings(
        settings,
        buildBotStatesBlob(bots, feedSource, enabledStrategies, paywallEnabled, latest)
      );
      if ("enabled" in patch) {
        toast.success(
          latest.enabled
            ? `Shared ${latest.totalRiskPct}% Risk & ${latest.earlyProfitCapturePct}% Profit Capture enabled`
            : "Shared Portfolio Risk & Profit Capture paused"
        );
      } else {
        toast.success(
          `Saved: ${latest.totalRiskPct}% shared risk · ${latest.earlyProfitCapturePct}% profit capture · ${latest.maxConcurrentSplits} splits`
        );
      }
    };

    if (immediate) {
      await commitSave();
    } else {
      portfolioSaveTimerRef.current = setTimeout(() => {
        portfolioSaveTimerRef.current = null;
        commitSave().catch(() => {});
      }, 450);
    }
  };

  const persistSettings = async (
    next: UserSettingsState,
    customBlob?: Record<string, unknown>
  ) => {
    const botBlob = customBlob || buildBotStatesBlob(bots);
    const payload: Record<string, unknown> = {
      ...next,
      bot_states: botBlob,
    };
    // Single unified account store (`user_settings`) — applies identically to EVERY connected brokerage
    await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
  };

  // Universal Multi-Venue Sub-100ms (`requestAnimationFrame`) Browser WebSocket Hub
  // Applies identically to EVERY connected brokerage (Bybit, IQ Option, Binance, OKX, OANDA, Deriv, MT5/MT4, cTrader, TradeLocker, Paper, etc.):
  //   1) Binance Futures @bookTicker -> 90+ ticks/sec sub-20ms midpoint stream across ALL Crypto USDT perpetuals
  //   2) Binance Spot @bookTicker    -> 24/7 Gold (PAXGUSDT -> XAUUSD / XAUTUSDT) + Crypto spot fallback
  //   3) Kraken V2 Ticker Midpoint   -> Live G10 Spot Forex ((bid+ask)/2 midpoint for instant FX movement)
  //   4) Bybit Linear & OKX V5       -> Parallel exchange feeds (Silver XAGUSD + regional redundancy)
  const wsBinanceRef = useRef<WebSocket | null>(null);
  const wsBinanceSubRef = useRef<Set<string>>(new Set());
  const wsBybitRef = useRef<WebSocket | null>(null);
  const wsBybitSubRef = useRef<Set<string>>(new Set());
  const wsKrakenRef = useRef<WebSocket | null>(null);
  const wsKrakenSubRef = useRef<Set<string>>(new Set());

  // Fetch live High-Impact Macro Economic News Shield status every 3 minutes
  useEffect(() => {
    let active = true;
    const loadMacroNews = async () => {
      try {
        const res = await fetch(`/api/news?windowMins=${encodeURIComponent(String(settings.news_window_mins || 30))}`, {
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = await res.json();
        if (active && json && typeof json.status === "string") {
          setMacroNews(json);
        }
      } catch {}
    };
    loadMacroNews();
    const timer = window.setInterval(loadMacroNews, 180_000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [settings.news_window_mins]);

  const DEFAULT_STREAM_SYMBOLS = [
    "BTCUSDT",
    "ETHUSDT",
    "SOLUSDT",
    "BNBUSDT",
    "XRPUSDT",
    "ADAUSDT",
    "AVAXUSDT",
    "LINKUSDT",
    "DOGEUSDT",
    "LTCUSDT",
    "SUIUSDT",
    "NEARUSDT",
    "ARBUSDT",
    "OPUSDT",
    "DOTUSDT",
  ];
  const openPosSymbolsKey = (broker?.positions || [])
    .map((p) => p.symbol.toUpperCase())
    .sort()
    .join(",");
  const scanSymbolsKey = scanSignals
    .map((s) => s.symbol.toUpperCase())
    .sort()
    .join(",");

  const streamSymbolsKey = useMemo(() => {
    const set = new Set<string>(DEFAULT_STREAM_SYMBOLS);
    if (openPosSymbolsKey) {
      for (const s of openPosSymbolsKey.split(",")) if (s) set.add(s);
    }
    if (scanSymbolsKey) {
      for (const s of scanSymbolsKey.split(",")) if (s) set.add(s);
    }
    if (market?.symbol) set.add(market.symbol.toUpperCase());
    return Array.from(set).sort().join(",");
  }, [openPosSymbolsKey, scanSymbolsKey, market?.symbol]);

  const wsDesiredSymbolsRef = useRef<Set<string>>(new Set(DEFAULT_STREAM_SYMBOLS));

  useEffect(() => {
    let alive = true;
    let rafId: number | null = null;
    let flushTimer: ReturnType<typeof setTimeout> | null = null;
    let lastFlushAt = 0;
    const reconnectTimers: Record<string, ReturnType<typeof setTimeout> | null> = {};
    const lastMsgTs: Record<string, number> = {
      binanceFut: 0,
      binanceSpot: 0,
      bybit: 0,
      okx: 0,
      kraken: 0,
    };
    const openedAtTs: Record<string, number> = {
      binanceFut: 0,
      binanceSpot: 0,
      bybit: 0,
      okx: 0,
      kraken: 0,
    };
    const pendingPrices = new Map<string, number>();

    const scheduleReconnect = (key: string, fn: () => void, delayMs: number) => {
      if (!alive) return;
      const existing = reconnectTimers[key];
      if (existing) clearTimeout(existing);
      reconnectTimers[key] = setTimeout(() => {
        reconnectTimers[key] = null;
        if (alive) fn();
      }, delayMs);
    };

    const scheduleFlush = () => {
      if (!alive) return;
      const elapsed = Date.now() - lastFlushAt;
      if (elapsed >= 100) {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (rafId === null) {
          rafId = window.requestAnimationFrame(flushFrame);
        }
      } else if (!flushTimer && rafId === null) {
        flushTimer = setTimeout(() => {
          flushTimer = null;
          if (alive && rafId === null && pendingPrices.size > 0) {
            rafId = window.requestAnimationFrame(flushFrame);
          }
        }, 100 - elapsed);
      }
    };

    const recordTick = (canonicalSym: string, rawPx: number) => {
      if (!Number.isFinite(rawPx) || rawPx <= 0) return;
      const now = Date.now();
      wsFreshTickRef.current.set(canonicalSym, { price: rawPx, ts: now });
      wsLastRealTickRef.current = now;
      wsTickCounterRef.current += 1;
      pendingPrices.set(canonicalSym, rawPx);
      scheduleFlush();
    };

    // Real tick-rate monitor (never lights up green unless real ticks arrived in the last 5s!)
    const rateInterval = window.setInterval(() => {
      if (!alive) return;
      const count = wsTickCounterRef.current;
      wsTickCounterRef.current = 0;
      const fresh = Date.now() - wsLastRealTickRef.current < 5000;
      setWsLiveActive(fresh);
      setWsTicksPerSec(fresh ? count : 0);
    }, 1000);

    const flushFrame = () => {
      rafId = null;
      lastFlushAt = Date.now();
      if (!alive || pendingPrices.size === 0) return;
      const batch = new Map(pendingPrices);
      pendingPrices.clear();

      // 1) Stream live 100ms batched prices into open positions & account balance/equity across EVERY broker
      setBroker((prev) => {
        if (!prev || !prev.positions?.length) return prev;
        const isCrossFx =
          prev.accountingStyle === "CROSS_MARGIN_FX" ||
          (!prev.accountingStyle &&
            !["BYBIT", "BINANCE", "OKX", "BITGET", "KUCOIN", "KRAKEN", "COINBASE", "GATEIO", "MEXC"].includes(
              String(prev.providerTag || prev.brokerType || "").toUpperCase()
            ));
        let changed = false;
        let pnlDeltaTotal = 0;
        const nextPositions = prev.positions.map((pos) => {
          const symUp = pos.symbol.toUpperCase();
          const rawStreamPx = batch.get(symUp);
          if (!rawStreamPx) return pos;
          let basis = 0;
          const knownBasis = wsBasisOffsetRef.current.get(symUp);
          if (knownBasis != null) {
            basis = knownBasis;
          } else if (pos.markPrice > 0 && Math.abs(pos.markPrice - rawStreamPx) < pos.markPrice * 0.02) {
            basis = pos.markPrice - rawStreamPx;
            wsBasisOffsetRef.current.set(symUp, basis);
          }
          const dec = symUp.includes("JPY") && !symUp.endsWith("USDT") ? 3 : pos.entryPrice < 10 ? 5 : 2;
          const livePx = Number((rawStreamPx + basis).toFixed(dec));
          if (livePx === pos.markPrice) return pos;
          changed = true;
          const diff = pos.side === "BUY" ? livePx - pos.entryPrice : pos.entryPrice - livePx;
          const units = pos.contractUnits && pos.contractUnits > 0 ? pos.contractUnits : pos.size;
          const grossPnl =
            symUp.includes("JPY") && !symUp.endsWith("USDT") && pos.entryPrice > 10
              ? (diff * units) / pos.entryPrice
              : diff * units;
          const feeDeduction =
            prev.brokerType === "BYBIT"
              ? pos.estFeeUsd ?? pos.entryPrice * pos.size * 0.00121
              : pos.spreadOffsetUsd ?? pos.estFeeUsd ?? 0;
          const nextPnl = Number((grossPnl - feeDeduction).toFixed(2));
          pnlDeltaTotal += nextPnl - pos.unrealisedPnl;
          return {
            ...pos,
            markPrice: livePx,
            grossUnrealisedPnl: Number(grossPnl.toFixed(2)),
            unrealisedPnl: nextPnl,
          };
        });
        if (!changed) return prev;
        const nextUnrealised = Number(((prev.unrealisedPnl || 0) + pnlDeltaTotal).toFixed(2));
        const nextEquity = Number(((prev.totalEquity || 0) + pnlDeltaTotal).toFixed(2));
        const nextAvailable =
          isCrossFx && typeof prev.availableBalance === "number"
            ? Number(Math.max(0, prev.availableBalance + pnlDeltaTotal).toFixed(2))
            : prev.availableBalance;
        return {
          ...prev,
          positions: nextPositions,
          unrealisedPnl: nextUnrealised,
          totalEquity: nextEquity,
          availableBalance: nextAvailable,
        };
      });

      // 2) Stream live prices into Watchlist & Signals cards even when 0 positions are open
      setScanSignals((prev) => {
        if (!prev.length) return prev;
        let touched = false;
        const next = prev.map((sig) => {
          const livePx = batch.get(sig.symbol.toUpperCase());
          if (!livePx) return sig;
          const rounded = Number(livePx.toFixed(sig.decimals));
          if (rounded === sig.price) return sig;
          touched = true;
          return { ...sig, price: rounded };
        });
        return touched ? next : prev;
      });
    };

    // 1) PRIMARY ULTRA-FAST STREAM: Binance Futures @bookTicker (90+ ticks/sec, sub-20ms globally)
    const connectBinanceFutures = () => {
      if (!alive) return;
      try {
        try {
          wsBinanceRef.current?.close();
        } catch {}
        const ws = new WebSocket("wss://fstream.binance.com/stream");
        wsBinanceRef.current = ws;
        wsBinanceSubRef.current = new Set();
        ws.onopen = () => {
          if (!alive || ws.readyState !== WebSocket.OPEN) return;
          const now = Date.now();
          openedAtTs.binanceFut = now;
          lastMsgTs.binanceFut = now;
          const cryptoSyms = Array.from(wsDesiredSymbolsRef.current).filter(
            (s) => s.endsWith("USDT") && !s.startsWith("XAU")
          );
          const streams = cryptoSyms.map((s) => `${s.toLowerCase()}@bookTicker`);
          if (streams.length > 0) {
            ws.send(JSON.stringify({ method: "SUBSCRIBE", params: streams, id: 1 }));
            cryptoSyms.forEach((s) => wsBinanceSubRef.current.add(s));
          }
        };
        ws.onmessage = (evt) => {
          if (!alive) return;
          lastMsgTs.binanceFut = Date.now();
          try {
            const msg = JSON.parse(String(evt.data || "{}"));
            const d = msg?.data;
            if (!d?.s) return;
            const sym = String(d.s).toUpperCase();
            const bid = Number(d.b || 0);
            const ask = Number(d.a || 0);
            const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : bid || ask;
            if (mid > 0) recordTick(sym, mid);
          } catch {}
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
        ws.onclose = () => {
          if (wsBinanceRef.current === ws) wsBinanceRef.current = null;
          scheduleReconnect("binanceFut", connectBinanceFutures, 500);
        };
      } catch {}
    };

    // 2) Binance Spot @bookTicker (24/7 Gold PAXGUSDT -> XAUUSD / XAUTUSDT + Spot Crypto fallback)
    let binanceSpotWs: WebSocket | null = null;
    const connectBinanceSpot = () => {
      if (!alive) return;
      try {
        try {
          binanceSpotWs?.close();
        } catch {}
        const ws = new WebSocket(
          "wss://stream.binance.com:9443/stream?streams=paxgusdt@bookTicker/btcusdt@bookTicker/ethusdt@bookTicker/solusdt@bookTicker"
        );
        binanceSpotWs = ws;
        ws.onopen = () => {
          const now = Date.now();
          openedAtTs.binanceSpot = now;
          lastMsgTs.binanceSpot = now;
        };
        ws.onmessage = (evt) => {
          if (!alive) return;
          lastMsgTs.binanceSpot = Date.now();
          try {
            const msg = JSON.parse(String(evt.data || "{}"));
            const d = msg?.data;
            if (!d?.s) return;
            const sym = String(d.s).toUpperCase();
            const bid = Number(d.b || 0);
            const ask = Number(d.a || 0);
            const mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : bid || ask;
            if (mid <= 0) return;
            if (sym === "PAXGUSDT") {
              recordTick("XAUUSD", mid);
              recordTick("XAUTUSDT", mid);
            } else {
              const existing = wsFreshTickRef.current.get(sym);
              if (!existing || Date.now() - existing.ts > 600) {
                recordTick(sym, mid);
              }
            }
          } catch {}
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
        ws.onclose = () => {
          if (binanceSpotWs === ws) binanceSpotWs = null;
          scheduleReconnect("binanceSpot", connectBinanceSpot, 600);
        };
      } catch {}
    };

    // 3) Bybit Public Linear Stream (Parallel regional crypto stream with 20s protocol heartbeat)
    const connectBybit = () => {
      if (!alive) return;
      try {
        try {
          wsBybitRef.current?.close();
        } catch {}
        const ws = new WebSocket("wss://stream.bybit.com/v5/public/linear");
        wsBybitRef.current = ws;
        wsBybitSubRef.current = new Set();
        ws.onopen = () => {
          if (!alive || ws.readyState !== WebSocket.OPEN) return;
          const now = Date.now();
          openedAtTs.bybit = now;
          lastMsgTs.bybit = now;
          const cryptoSyms = Array.from(wsDesiredSymbolsRef.current).filter((s) => s.endsWith("USDT"));
          if (cryptoSyms.length > 0) {
            ws.send(JSON.stringify({ op: "subscribe", args: cryptoSyms.map((s) => `tickers.${s}`) }));
            cryptoSyms.forEach((s) => wsBybitSubRef.current.add(s));
          }
        };
        ws.onmessage = (evt) => {
          if (!alive) return;
          lastMsgTs.bybit = Date.now();
          try {
            const msg = JSON.parse(String(evt.data || "{}"));
            const topic = String(msg?.topic || "");
            if (!topic.startsWith("tickers.")) return;
            const sym = topic.slice(8).toUpperCase();
            const mark = Number(msg?.data?.markPrice || msg?.data?.lastPrice || 0);
            if (mark > 0) {
              recordTick(sym, mark);
              if (sym === "XAUTUSDT") recordTick("XAUUSD", mark);
            }
          } catch {}
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
        ws.onclose = () => {
          if (wsBybitRef.current === ws) wsBybitRef.current = null;
          scheduleReconnect("bybit", connectBybit, 800);
        };
      } catch {}
    };

    // 4) OKX V5 Public Stream (Silver XAGUSD + regional Gold backup with 20s "ping" heartbeat)
    let okxWs: WebSocket | null = null;
    const connectOkx = () => {
      if (!alive) return;
      try {
        try {
          okxWs?.close();
        } catch {}
        const ws = new WebSocket("wss://ws.okx.com:8443/ws/v5/public");
        okxWs = ws;
        ws.onopen = () => {
          if (!alive || ws.readyState !== WebSocket.OPEN) return;
          const now = Date.now();
          openedAtTs.okx = now;
          lastMsgTs.okx = now;
          ws.send(
            JSON.stringify({
              op: "subscribe",
              args: [
                { channel: "tickers", instId: "XAU-USDT-SWAP" },
                { channel: "tickers", instId: "XAG-USDT-SWAP" },
              ],
            })
          );
        };
        ws.onmessage = (evt) => {
          if (!alive) return;
          lastMsgTs.okx = Date.now();
          if (evt.data === "pong") return;
          try {
            const msg = JSON.parse(String(evt.data || "{}"));
            if (!Array.isArray(msg?.data)) return;
            for (const d of msg.data) {
              const px = Number(d.last || d.markPx || 0);
              if (!Number.isFinite(px) || px <= 0) continue;
              if (d.instId === "XAU-USDT-SWAP") {
                recordTick("XAUUSD", px);
                recordTick("XAUTUSDT", px);
              } else if (d.instId === "XAG-USDT-SWAP") {
                recordTick("XAGUSD", px);
              }
            }
          } catch {}
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
        ws.onclose = () => {
          if (okxWs === ws) okxWs = null;
          scheduleReconnect("okx", connectOkx, 800);
        };
      } catch {}
    };

    // 5) Kraken V2 Public Stream (Live G10 Spot Forex Bid/Ask Midpoint with 20s heartbeat)
    const connectKrakenFx = () => {
      if (!alive) return;
      try {
        try {
          wsKrakenRef.current?.close();
        } catch {}
        const ws = new WebSocket("wss://ws.kraken.com/v2");
        wsKrakenRef.current = ws;
        wsKrakenSubRef.current = new Set();
        const fxPairs = [
          "EUR/USD",
          "GBP/USD",
          "USD/JPY",
          "AUD/USD",
          "USD/CAD",
          "USD/CHF",
          "EUR/JPY",
          "GBP/JPY",
        ];
        ws.onopen = () => {
          if (!alive || ws.readyState !== WebSocket.OPEN) return;
          const now = Date.now();
          openedAtTs.kraken = now;
          lastMsgTs.kraken = now;
          ws.send(
            JSON.stringify({
              method: "subscribe",
              params: { channel: "ticker", symbol: fxPairs },
            })
          );
          fxPairs.forEach((s) => wsKrakenSubRef.current.add(s));
        };
        ws.onmessage = (evt) => {
          if (!alive) return;
          lastMsgTs.kraken = Date.now();
          try {
            const msg = JSON.parse(String(evt.data || "{}"));
            if (msg?.channel === "ticker" && Array.isArray(msg.data)) {
              for (const d of msg.data) {
                const sym = String(d.symbol || "").replace("/", "").toUpperCase();
                const bid = Number(d.bid || 0);
                const ask = Number(d.ask || 0);
                const px = bid > 0 && ask > 0 ? (bid + ask) / 2 : Number(d.last || bid || ask || 0);
                if (sym && px > 0) recordTick(sym, px);
              }
            }
          } catch {}
        };
        ws.onerror = () => {
          try {
            ws.close();
          } catch {}
        };
        ws.onclose = () => {
          if (wsKrakenRef.current === ws) wsKrakenRef.current = null;
          scheduleReconnect("kraken", connectKrakenFx, 600);
        };
      } catch {}
    };

    const ensureSocketsHealthy = (forceStaleCheck = false) => {
      if (!alive) return;
      const now = Date.now();
      if (!wsBinanceRef.current || wsBinanceRef.current.readyState > WebSocket.OPEN) {
        connectBinanceFutures();
      } else if (
        forceStaleCheck &&
        wsBinanceRef.current.readyState === WebSocket.OPEN &&
        now - openedAtTs.binanceFut > 12_000 &&
        now - lastMsgTs.binanceFut > 12_000
      ) {
        try {
          wsBinanceRef.current.close();
        } catch {}
      }
      if (!binanceSpotWs || binanceSpotWs.readyState > WebSocket.OPEN) {
        connectBinanceSpot();
      }
      if (!wsBybitRef.current || wsBybitRef.current.readyState > WebSocket.OPEN) {
        connectBybit();
      } else if (
        forceStaleCheck &&
        wsBybitRef.current.readyState === WebSocket.OPEN &&
        now - openedAtTs.bybit > 15_000 &&
        now - lastMsgTs.bybit > 15_000
      ) {
        try {
          wsBybitRef.current.close();
        } catch {}
      }
      if (!okxWs || okxWs.readyState > WebSocket.OPEN) {
        connectOkx();
      }
      if (!wsKrakenRef.current || wsKrakenRef.current.readyState > WebSocket.OPEN) {
        connectKrakenFx();
      }
    };

    // Protocol keep-alive pings every 20s prevent idle exchange drops (Bybit/OKX/Kraken)
    const heartbeatInterval = window.setInterval(() => {
      if (!alive) return;
      try {
        if (wsBybitRef.current?.readyState === WebSocket.OPEN) {
          wsBybitRef.current.send(JSON.stringify({ op: "ping" }));
        }
      } catch {}
      try {
        if (okxWs?.readyState === WebSocket.OPEN) {
          okxWs.send("ping");
        }
      } catch {}
      try {
        if (wsKrakenRef.current?.readyState === WebSocket.OPEN) {
          wsKrakenRef.current.send(JSON.stringify({ method: "ping" }));
        }
      } catch {}
    }, 20_000);

    // Zombie-socket staleness watchdog every 5s when tab is active
    const watchdogInterval = window.setInterval(() => {
      if (!alive) return;
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      ensureSocketsHealthy(true);
    }, 5_000);

    const onVisibilityWake = () => {
      if (!alive) return;
      if (typeof document === "undefined" || document.visibilityState === "visible") {
        const staleGlobal = Date.now() - wsLastRealTickRef.current > 8_000;
        ensureSocketsHealthy(staleGlobal);
      }
    };
    const onOnlineWake = () => {
      if (alive) ensureSocketsHealthy(true);
    };

    document.addEventListener("visibilitychange", onVisibilityWake);
    window.addEventListener("online", onOnlineWake);

    connectBinanceFutures();
    connectBinanceSpot();
    connectKrakenFx();
    connectBybit();
    connectOkx();

    return () => {
      alive = false;
      setWsLiveActive(false);
      setWsTicksPerSec(0);
      clearInterval(rateInterval);
      clearInterval(heartbeatInterval);
      clearInterval(watchdogInterval);
      document.removeEventListener("visibilitychange", onVisibilityWake);
      window.removeEventListener("online", onOnlineWake);
      if (flushTimer) clearTimeout(flushTimer);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      for (const t of Object.values(reconnectTimers)) {
        if (t) clearTimeout(t);
      }
      try {
        wsBinanceRef.current?.close();
      } catch {}
      try {
        binanceSpotWs?.close();
      } catch {}
      try {
        wsBybitRef.current?.close();
      } catch {}
      try {
        okxWs?.close();
      } catch {}
      try {
        wsKrakenRef.current?.close();
      } catch {}
      wsBinanceRef.current = null;
      wsBybitRef.current = null;
      wsKrakenRef.current = null;
    };
  }, []);

  useEffect(() => {
    const desired = streamSymbolsKey.split(",").filter(Boolean);
    wsDesiredSymbolsRef.current = new Set(desired);

    const bws = wsBinanceRef.current;
    if (bws && bws.readyState === WebSocket.OPEN) {
      const toSubBin = desired.filter(
        (s) => s.endsWith("USDT") && !s.startsWith("XAU") && !wsBinanceSubRef.current.has(s)
      );
      if (toSubBin.length > 0) {
        try {
          bws.send(
            JSON.stringify({
              method: "SUBSCRIBE",
              params: toSubBin.map((s) => `${s.toLowerCase()}@bookTicker`),
              id: Date.now() % 100000,
            })
          );
          toSubBin.forEach((s) => wsBinanceSubRef.current.add(s));
        } catch {}
      }
    }

    const ws = wsBybitRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    const toSub = desired.filter((s) => s.endsWith("USDT") && !wsBybitSubRef.current.has(s));
    if (toSub.length > 0) {
      try {
        ws.send(JSON.stringify({ op: "subscribe", args: toSub.map((s) => `tickers.${s}`) }));
        toSub.forEach((s) => wsBybitSubRef.current.add(s));
      } catch {}
    }
  }, [streamSymbolsKey]);

  const updateBotConfig = async (id: string, patch: Partial<ManagedBot>) => {
    const nextBots = bots.map((b) => (b.id === id ? { ...b, ...patch } : b));
    setBots(nextBots);
    await persistSettings(settings, buildBotStatesBlob(nextBots));
    toast.success("Bot configuration saved");
  };

  const toggleStrategyActive = async (strategyId: string, nextOn: boolean) => {
    const nextList = nextOn
      ? Array.from(new Set([...enabledStrategies, strategyId]))
      : enabledStrategies.filter((id) => id !== strategyId);
    setEnabledStrategies(nextList);
    await persistSettings(settings, buildBotStatesBlob(bots, feedSource, nextList));
    toast.success(nextOn ? "Strategy enabled in scanner" : "Strategy disabled");
  };

  const handleFeedSourceChange = async (nextFeed: RequestedFeedSource) => {
    setFeedSource(nextFeed);
    await persistSettings(settings, buildBotStatesBlob(bots, nextFeed));
    toast.success(`Market feed set to ${DATA_FEED_SOURCES.find((f) => f.id === nextFeed)?.label || nextFeed}`);
  };

  const upsertWatchlistSymbol = async (symbol: string, patch: Partial<WatchlistRow>) => {
    const current: WatchlistRow = watchlist[symbol] || { symbol, routing_mode: "inherit" };
    const merged: WatchlistRow = { ...current, ...patch };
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
    if (!data.ok) toast.error(data.error || "Could not save watchlist setting");
  };

  const resetAllOverridesToGlobal = async () => {
    // 1. Reset all Watchlist rows to inherit
    const nextWl: Record<string, WatchlistRow> = {};
    for (const [sym, row] of Object.entries(watchlist)) {
      nextWl[sym] = { ...row, routing_mode: "inherit" };
    }
    setWatchlist(nextWl);
    // 2. Reset all Bots to inherit
    const nextBots = bots.map((b) => ({ ...b, dispatchMode: "inherit" as BotDispatchMode }));
    setBots(nextBots);
    await Promise.all([
      fetch("/api/watchlist", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ resetAllToGlobal: true }),
      }),
      persistSettings(settings, buildBotStatesBlob(nextBots)),
    ]);
    toast.success(`All Watchlist pairs & Bots now follow Global (${formatGlobalMode(settings.bot_submission_mode)})`);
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
        timeframe: formatTimeframeLabel(scanTf),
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
    if (action === "approve") syncBroker(true);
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
    const key = `be:${pos.id || `${pos.symbol}-${pos.side}`}`;
    const isLong = pos.side === "BUY";
    const feeOffset = pos.estFeeUsd && pos.estFeeUsd > 0 && pos.size > 0 ? pos.estFeeUsd / pos.size : 0;
    const feeBePrice = isLong ? pos.entryPrice + feeOffset : pos.entryPrice - feeOffset;
    const pastFeeBe = feeOffset > 0 && (isLong ? pos.markPrice > feeBePrice : pos.markPrice < feeBePrice);
    const pastEntry = isLong ? pos.markPrice > pos.entryPrice : pos.markPrice < pos.entryPrice;

    if (!pastEntry) {
      toast.info(`${pos.symbol} must move past entry before setting Stop Loss to Break Even.`);
      return;
    }

    const targetStop = pastFeeBe ? feeBePrice : pos.entryPrice;
    setPosActionKey(key);
    try {
      const res = await fetch("/api/bybit/breakeven", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: timeoutSignal(15_000),
        body: JSON.stringify({
          symbol: pos.symbol,
          positionId: pos.id,
          gateway: pos.gateway,
          stopLoss: targetStop,
          entryPrice: pos.entryPrice,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Failed to move stop");
      const appliedSl = Number(data.stopLoss || targetStop);
      setBroker((prev) =>
        prev
          ? {
              ...prev,
              positions: (prev.positions || []).map((p) =>
                (p.id || `${p.symbol}:${p.side}`) === (pos.id || `${pos.symbol}:${pos.side}`)
                  ? { ...p, stopLoss: appliedSl }
                  : p
              ),
            }
          : prev
      );
      toast.success(
        pastFeeBe
          ? `${pos.symbol} stop moved to Fee-Safe Break Even (${data.stopLoss || targetStop.toFixed(4)})`
          : `${pos.symbol} stop moved to Entry (${data.stopLoss || pos.entryPrice})`
      );
      syncBroker(true);
    } finally {
      setPosActionKey(null);
    }
  };

  const closePosition = async (pos: BybitPosition) => {
    const key = `close:${pos.id || `${pos.symbol}-${pos.side}`}`;
    const posIdKey = pos.id || `${pos.symbol}:${pos.side}`;
    setPosActionKey(key);
    try {
      const res = await fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: timeoutSignal(15_000),
        body: JSON.stringify({
          symbol: pos.symbol,
          positionId: pos.id,
          side: pos.side,
          size: pos.size,
          gateway: pos.gateway,
          markPrice: pos.markPrice,
          unrealisedPnl: pos.unrealisedPnl,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Failed to close position");
      setBroker((prev) =>
        prev
          ? {
              ...prev,
              positions: (prev.positions || []).filter(
                (p) => (p.id || `${p.symbol}:${p.side}`) !== posIdKey
              ),
            }
          : prev
      );
      toast.success(`Closed ${pos.symbol}`);
      syncBroker(true);
    } finally {
      setPosActionKey(null);
    }
  };

  const emergencyFlatten = async () => {
    setShieldLocked(true);
    const pausedBots = bots.map((b) => ({ ...b, state: "paused" as BotState }));
    setBots(pausedBots);
    setBroker((prev) => (prev ? { ...prev, positions: [], unrealisedPnl: 0 } : prev));
    const [, closeRes] = await Promise.all([
      persistSettings(settings, buildBotStatesBlob(pausedBots)),
      fetch("/api/bybit/close", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: timeoutSignal(15_000),
        body: JSON.stringify({ flattenAll: true }),
      }),
    ]);
    const data = await closeRes.json();
    toast.error(`Flattened ${data.closedCount || 0} position(s) and persisted pause across all bots.`);
    syncBroker(true);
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
          label: newBrokerLabel || `${selectedBrokerMeta.name.split(" ")[0]} ${newBrokerEnv}`,
          apiKey: newApiKey,
          apiSecret: newApiSecret,
          passphrase: newApiPassphrase,
          maxLotCap: Number(newMaxLot || 5),
          maxRiskUsdCap: Number(newMaxRiskUsd || 1000),
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Could not connect broker");
      toast.success(`${selectedBrokerMeta.name} encrypted, saved, and activated`);
      setNewBrokerLabel("");
      setNewApiKey("");
      setNewApiSecret("");
      setNewApiPassphrase("");
      setBrokerInstruments(null);
      setScanSignals([]);
      setApprovals([]);
      setWatchlistGroup("ALL");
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
      toast.success("Broker permission updated");
      loadWorkspaceState();
    } else {
      toast.error(data.error || "Update failed");
    }
  };

  const createCustomStrategy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!csName.trim()) {
      toast.error("Give your strategy rule a name first.");
      return;
    }
    setCompilingRule(true);
    try {
      const res = await fetch("/api/strategies/compile", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: csName,
          baseEngine: csBaseEngine,
          trendFilter: csTrendFilter,
          sessionFilter: csSessionFilter,
          slMultiplierAtr: Number(csSlAtr || 1.5),
          rrRatio: Number(csRR || 2.5),
          minAiConfidence: Number(csMinConf || 75),
          timeframe: csTf,
          dispatchMode: csMode,
          symbols: csSymbols.length ? csSymbols : ["BTCUSDT", "ETHUSDT"],
          descriptionPrompt: csNotes,
        }),
      });
      const data = await res.json();
      if (!data.ok) return toast.error(data.error || "Could not save strategy rule");
      toast.success(`"${csName}" is now active in the live AI Scanner!`);
      setCsName("");
      setCsNotes("");
      await loadWorkspaceState();
      runLiveScan(true);
    } finally {
      setCompilingRule(false);
    }
  };

  const toggleCustomStrategy = async (id: string, isActive: boolean) => {
    await fetch("/api/strategies/compile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, isActive }),
    });
    toast.success(isActive ? "Custom rule active in AI engine" : "Custom rule paused");
    loadWorkspaceState();
  };

  const updateCustomStrategyMode = async (id: string, dispatchMode: BotDispatchMode) => {
    await fetch("/api/strategies/compile", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, dispatchMode }),
    });
    toast.success("Rule execution mode updated");
    loadWorkspaceState();
  };

  const deleteCustomStrategy = async (id: string) => {
    await fetch(`/api/strategies/compile?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    toast.success("Strategy rule removed");
    loadWorkspaceState();
  };

  const runBacktest = async (overrideStrategy?: string) => {
    const stratToUse = overrideStrategy || btStrategy;
    if (overrideStrategy) setBtStrategy(overrideStrategy);
    setBtRunning(true);
    try {
      const res = await fetch("/api/backtest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          symbol: btSymbol,
          strategy: stratToUse,
          timeframe: btTf,
          aiMode: btAiMode,
          rrRatio: Number(btRR || 2.5),
          riskPct: (settings.default_risk_pct || 0.5) / 100,
          feedSource: effectiveFeedSource,
        }),
      });
      const data: BacktestResult = await res.json();
      if (!data.ok) {
        toast.error((data as unknown as { error?: string }).error || "Backtest failed");
        return;
      }
      setBtResult(data);
    } finally {
      setBtRunning(false);
    }
  };

  const updateMemberAccess = async (
    userId: string,
    patch: { communityAccess?: string; role?: string }
  ) => {
    const res = await fetch("/api/community", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ userId, ...patch }),
    });
    const data = await res.json();
    if (!data.ok) return toast.error(data.error || "Update failed");
    toast.success("Member permission updated");
    loadWorkspaceState();
  };

  const fmtUsd = (n?: number) => {
    if (settings.hide_balances) return "••••••";
    return Number(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });
  };

  const isConnected = Boolean(broker?.connected);
  const equityVal = broker?.usdtBalance || broker?.totalEquity || 0;
  const openCount = broker?.positions?.length || 0;
  const pendingApprovals = approvals.filter((a) => a.status === "pending");
  const activeBotsCount = bots.filter((b) => b.state === "active").length;
  const globalModeLabel = formatGlobalMode(settings.bot_submission_mode);

  // Per-brokerage-account daily drawdown profile (strictly isolated per broker_accounts.id!)
  const activeAccountRow = useMemo(
    () => accounts.find((a) => a.is_active) || accounts.find((a) => a.id === broker?.accountId) || null,
    [accounts, broker?.accountId]
  );
  const activeBrokerDrawdown: BrokerDailyDrawdownProfile = useMemo(() => {
    if (broker?.dailyDrawdown) return broker.dailyDrawdown;
    if (activeAccountRow?.symbol_map) return extractBrokerDrawdown(activeAccountRow.symbol_map);
    return { ...DEFAULT_BROKER_DRAWDOWN };
  }, [broker?.dailyDrawdown, activeAccountRow?.symbol_map]);

  const updateActiveBrokerDrawdown = useCallback(
    async (patch: Partial<BrokerDailyDrawdownProfile>, silent = false) => {
      const targetId = broker?.accountId || activeAccountRow?.id;
      if (!targetId) {
        if (!silent) toast.error("Activate a broker account first under Brokers.");
        return;
      }
      const merged: BrokerDailyDrawdownProfile = {
        ...activeBrokerDrawdown,
        ...patch,
      };
      setBroker((prev) => (prev ? { ...prev, dailyDrawdown: merged } : prev));
      const res = await fetch("/api/accounts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: targetId, dailyDrawdown: patch }),
      });
      const data = await res.json();
      if (data.ok && data.account) {
        setAccounts((prev) =>
          prev.map((a) => (a.id === targetId ? { ...a, symbol_map: data.account.symbol_map } : a))
        );
        if (!silent) {
          toast.success(
            "enabled" in patch
              ? merged.enabled
                ? `Daily drawdown enabled for ${broker?.accountLabel || "active broker"}`
                : `Daily drawdown turned off for ${broker?.accountLabel || "active broker"}`
              : `Updated daily drawdown cap for ${broker?.accountLabel || "active broker"}`
          );
        }
      } else if (!silent) {
        toast.error(data.error || "Could not update broker daily drawdown");
      }
    },
    [broker?.accountId, broker?.accountLabel, activeAccountRow?.id, activeBrokerDrawdown]
  );

  const resetBrokerDailyCap = useCallback(
    async (accountId?: string, labelOverride?: string) => {
      const targetId = accountId || broker?.accountId || activeAccountRow?.id;
      if (!targetId) {
        toast.error("Select a broker account first.");
        return;
      }
      const isCurrentActive = targetId === (broker?.accountId || activeAccountRow?.id);
      const res = await fetch("/api/accounts", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: targetId,
          action: "resetDailyCap",
          rolloverTz: settings.rollover_tz || "UTC",
          ...(isCurrentActive && typeof broker?.dailyRealizedPnl === "number"
            ? { currentDailyRealizedPnl: broker.dailyRealizedPnl }
            : {}),
        }),
      });
      const data = await res.json();
      if (data.ok && data.account) {
        setAccounts((prev) =>
          prev.map((a) => (a.id === targetId ? { ...a, symbol_map: data.account.symbol_map } : a))
        );
        if (isCurrentActive) {
          const nextDd = extractBrokerDrawdown(data.account.symbol_map);
          setBroker((prev) => (prev ? { ...prev, dailyDrawdown: nextDd } : prev));
          setShieldLocked(false);
          syncBroker(true);
        }
        toast.success(
          `Refreshed today's Daily Cap for ${labelOverride || broker?.accountLabel || "broker account"}`
        );
      } else {
        toast.error(data.error || "Failed to reset Daily Cap");
      }
    },
    [
      broker?.accountId,
      broker?.accountLabel,
      broker?.dailyRealizedPnl,
      activeAccountRow?.id,
      settings.rollover_tz,
      syncBroker,
    ]
  );

  const brokerDrawdownEval = useMemo(
    () =>
      evaluateBrokerDailyDrawdown({
        profile: activeBrokerDrawdown,
        equity: broker?.totalEquity || 0,
        walletBalance: broker?.walletBalance || 0,
        dailyRealizedPnl: broker?.dailyRealizedPnl || 0,
        unrealisedPnl: broker?.unrealisedPnl || 0,
        rolloverTz: settings.rollover_tz || "UTC",
      }),
    [
      activeBrokerDrawdown,
      broker?.totalEquity,
      broker?.walletBalance,
      broker?.dailyRealizedPnl,
      broker?.unrealisedPnl,
      settings.rollover_tz,
    ]
  );

  const dailyLossUsd = brokerDrawdownEval.dailyLossUsd;
  const dailyLossPct = brokerDrawdownEval.dailyLossPct;
  const effectiveDailyCapUsd = brokerDrawdownEval.effectiveCapUsd;
  const dailyDrawdownHit = isConnected && brokerDrawdownEval.enabled && brokerDrawdownEval.isLockedToday;

  // Per-Brokerage Daily Drawdown Lock + Automatic Next-Day Release
  useEffect(() => {
    if (!isConnected || !(broker?.accountId || activeAccountRow?.id)) return;

    // 1. If a prior trading day's lock has now expired, automatically release it!
    if (brokerDrawdownEval.autoReleased && activeBrokerDrawdown.lockedTradingDay) {
      drawdownHaltRef.current = false;
      setShieldLocked(false);
      updateActiveBrokerDrawdown(
        { lockedTradingDay: null, lockedAt: null, lockedLossUsd: null, lockedLossPct: null },
        true
      );
      toast.success(
        `New trading day started — daily drawdown lock released for ${broker?.accountLabel || "active broker"}.`
      );
      return;
    }

    // 2. If this broker has drawdown enabled & breached today, persist lock ONLY on this broker account!
    if (dailyDrawdownHit) {
      setShieldLocked(true);
      if (
        activeBrokerDrawdown.lockedTradingDay !== brokerDrawdownEval.todayKey &&
        !drawdownHaltRef.current
      ) {
        drawdownHaltRef.current = true;
        updateActiveBrokerDrawdown(
          {
            lockedTradingDay: brokerDrawdownEval.todayKey,
            lockedAt: new Date().toISOString(),
            lockedLossUsd: dailyLossUsd,
            lockedLossPct: dailyLossPct,
          },
          true
        );
        toast.error(
          `Daily drawdown limit hit on ${broker?.accountLabel || "active broker"} (-${dailyLossPct.toFixed(2)}% / -$${dailyLossUsd.toFixed(0)}). Bots stopped for this account until next day (${brokerDrawdownEval.resetsInLabel}).`
        );
      }
    } else {
      drawdownHaltRef.current = false;
    }
  }, [
    isConnected,
    broker?.accountId,
    broker?.accountLabel,
    activeAccountRow?.id,
    brokerDrawdownEval.autoReleased,
    brokerDrawdownEval.todayKey,
    brokerDrawdownEval.resetsInLabel,
    activeBrokerDrawdown.lockedTradingDay,
    dailyDrawdownHit,
    dailyLossPct,
    dailyLossUsd,
    updateActiveBrokerDrawdown,
  ]);

  const chartPositions: ChartPositionOverlay[] = (broker?.positions || [])
    .filter((p) => p.symbol === market.symbol)
    .map((p, idx) => ({
      id: `${p.symbol}-${idx}`,
      symbol: p.symbol,
      side: p.side,
      entry_price: p.entryPrice,
      sl_price: p.stopLoss,
      tp_price: p.takeProfit,
    }));

  const watchlistOverrideCount = Object.values(watchlist).filter(
    (w) => w.routing_mode && w.routing_mode !== "inherit"
  ).length;
  const botOverrideCount = bots.filter((b) => b.dispatchMode !== "inherit").length;

  // Also keep Watchlist & Signals filtered cleanly to the active broker's instruments
  const filteredWatchlistSignals = useMemo(() => {
    const allowedSet = new Set(brokerMarkets.map((m) => m.symbol.toUpperCase()));
    const q = watchlistQuery.trim().toLowerCase();
    return scanSignals.filter((s) => {
      if (isConnected && allowedSet.size > 0 && !allowedSet.has(s.symbol.toUpperCase())) {
        return false;
      }
      if (q && !s.symbol.toLowerCase().includes(q) && !s.label.toLowerCase().includes(q) && !s.setup.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [scanSignals, watchlistQuery, brokerMarkets, isConnected]);

  const filteredStrategyCards = useMemo(() => {
    const q = strategySearch.trim().toLowerCase();
    return STRATEGY_CATALOG.filter((s) => {
      if (strategyCatFilter !== "ALL" && s.category !== strategyCatFilter) return false;
      if (q && !s.name.toLowerCase().includes(q) && !s.summary.toLowerCase().includes(q) && !s.bestFor.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [strategyCatFilter, strategySearch]);

  const selectedPlaybook = STRATEGY_CATALOG.find((s) => s.id === csBaseEngine) || STRATEGY_CATALOG[0];
  const selectedBrokerMeta = SUPPORTED_BROKERS.find((b) => b.id === newBrokerType) || SUPPORTED_BROKERS[0];

  const navGroups: {
    group: string;
    items: {
      id: NavSection;
      label: string;
      tip: string;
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
          tip: "Account Balance, Total Equity, Open Positions & Daily Drawdown dashboard",
          icon: LayoutDashboard,
          badge: pendingApprovals.length ? String(pendingApprovals.length) : undefined,
        },
        {
          id: "charts",
          label: "Charts",
          tip: "Live interactive candlestick charts and order calculator for your active broker",
          icon: CandlestickChart,
          badge: openCount ? String(openCount) : undefined,
        },
        {
          id: "watchlist",
          label: "Watchlist & Signals",
          tip: "Live market scanner with trade assurance % and quick entry controls",
          icon: ListFilter,
        },
        {
          id: "history",
          label: "Trade History",
          tip: "Full log of opened & closed trades showing Manual, Trading Bot, or AI origin",
          icon: History,
        },
      ],
    },
    {
      group: "Automation",
      items: [
        {
          id: "bots",
          label: "Bots & Strategies",
          tip: "Control autonomous bots, Shared 3% Split & 30% Profit Capture, and strategy rules",
          icon: Bot,
          badge: `${enabledStrategies.length}`,
        },
        {
          id: "backtest",
          label: "Backtest",
          tip: "Test trading strategies against historical broker market data",
          icon: FlaskConical,
        },
      ],
    },
    {
      group: "Management",
      items: [
        {
          id: "brokers",
          label: "Brokers",
          tip: "Connect or switch your active brokerage account (one active broker at a time)",
          icon: Link2,
        },
        {
          id: "community",
          label: "Community",
          tip: "Manage community member access and permissions",
          icon: Users,
          badge: isAdmin && members.length ? String(members.length) : undefined,
        },
        {
          id: "settings",
          label: "Settings",
          tip: "Global risk limits, daily drawdown cap, execution mode & notifications",
          icon: Settings,
        },
      ],
    },
  ];

  const renderPositionsTable = () => (
    <section className="glass-panel rounded-2xl overflow-hidden">
      <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
        <h3 className="text-sm font-bold">Open Positions ({openCount})</h3>
        <TactileButton
          onClick={() => syncBroker(false)}
          className="text-xs font-semibold text-blue-600 dark:text-sky-400 cursor-pointer inline-flex items-center gap-1"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
          Refresh
        </TactileButton>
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
            {!broker?.positions?.length ? (
              <tr>
                <td colSpan={8} className="px-5 py-7 text-center font-sans text-xs text-[var(--text-muted)]">
                  {isConnected
                    ? "No open positions right now."
                    : "Connect your broker account under Brokers to view and manage live positions."}
                </td>
              </tr>
            ) : (
              broker.positions.map((p, idx) => (
                <tr key={p.id || `${p.symbol}-${p.side}-${p.entryPrice}-${idx}`} className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors">
                  <td className="px-5 py-3.5 font-bold">
                    <button
                      type="button"
                      onClick={() => {
                        const found = MARKETS.find((m) => m.symbol === p.symbol);
                        if (found) setMarket(found);
                        selectNav("charts");
                      }}
                      className="hover:text-blue-500 cursor-pointer"
                    >
                      {p.symbol}
                    </button>
                  </td>
                  <td className="px-4 py-3.5">
                    <span
                      className={`font-bold ${
                        p.side === "BUY"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {p.side}
                    </span>
                  </td>
                  <td className="px-4 py-3.5 text-right">{p.size}</td>
                  <td className="px-4 py-3.5 text-right">{p.entryPrice}</td>
                  <td className="px-4 py-3.5 text-right">{p.markPrice}</td>
                  <td className="px-4 py-3.5 text-right">
                    {editingPos?.symbol === p.symbol ? (
                      <div className="inline-flex items-center gap-1.5">
                        <input
                          type="number"
                          step="any"
                          value={editingPos.sl}
                          onChange={(e) => setEditingPos({ ...editingPos, sl: e.target.value })}
                          placeholder="SL"
                          className="w-20 h-7 rounded-lg bg-[var(--input-bg)] border border-rose-500/40 px-1.5 text-[11px]"
                        />
                        <input
                          type="number"
                          step="any"
                          value={editingPos.tp}
                          onChange={(e) => setEditingPos({ ...editingPos, tp: e.target.value })}
                          placeholder="TP"
                          className="w-20 h-7 rounded-lg bg-[var(--input-bg)] border border-emerald-500/40 px-1.5 text-[11px]"
                        />
                        <button
                          type="button"
                          onClick={savePositionStops}
                          className="h-7 px-2 rounded-lg bg-blue-600 text-white font-sans text-[11px] font-semibold cursor-pointer"
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          onClick={() => setEditingPos(null)}
                          className="h-7 px-1.5 rounded-lg glass-pill text-[11px] cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          setEditingPos({
                            symbol: p.symbol,
                            sl: p.stopLoss ? String(p.stopLoss) : "",
                            tp: p.takeProfit ? String(p.takeProfit) : "",
                          })
                        }
                        className="inline-flex items-center gap-1 hover:text-blue-500 cursor-pointer"
                        title="Edit Stop Loss & Take Profit"
                      >
                        <span className="text-rose-500">{p.stopLoss || "—"}</span>
                        <span className="text-[var(--text-subtle)]">/</span>
                        <span className="text-emerald-500">{p.takeProfit || "—"}</span>
                        <Edit3 className="w-3 h-3 ml-0.5 opacity-60" />
                      </button>
                    )}
                  </td>
                  <td
                    className={`px-4 py-3.5 text-right font-bold ${
                      p.unrealisedPnl >= 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {settings.hide_balances
                      ? "••••"
                      : `${p.unrealisedPnl >= 0 ? "+" : ""}$${p.unrealisedPnl.toFixed(2)}`}
                  </td>
                  <td className="px-5 py-3.5 text-right font-sans space-x-1.5 whitespace-nowrap">
                    <button
                      type="button"
                      onClick={() => moveBreakeven(p)}
                      className="px-2.5 py-1 rounded-lg glass-pill text-[11px] font-semibold hover:border-blue-500/40 cursor-pointer transition active:scale-95"
                    >
                      BE
                    </button>
                    <button
                      type="button"
                      onClick={() => closePosition(p)}
                      className="px-2.5 py-1 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 text-rose-600 dark:text-rose-300 text-[11px] font-semibold cursor-pointer transition active:scale-95"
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
      {/* Logo stays inside /app — NEVER logs out */}
      <div className="h-16 px-4 flex items-center justify-between border-b border-[var(--border)] shrink-0">
        <button
          type="button"
          onClick={() => selectNav("overview")}
          className="inline-flex items-center cursor-pointer text-left transition active:scale-95"
          title="Return to Overview"
        >
          <DashPredyLogo size="sm" />
        </button>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {navGroups.map((grp) => (
          <div key={grp.group}>
            <div className="px-2.5 mb-1.5 text-[10px] font-bold uppercase tracking-wider text-[var(--text-subtle)]">
              {grp.group}
            </div>
            <div className="space-y-1">
              {grp.items.map((item) => {
                const Icon = item.icon;
                const active = section === item.id;
                return (
                  <motion.button
                    key={item.id}
                    type="button"
                    data-tip={item.tip}
                    whileTap={{ scale: 0.98 }}
                    onClick={() => selectNav(item.id)}
                    className={`relative w-full flex items-center justify-between px-3 py-2 rounded-xl text-[13px] font-medium transition cursor-pointer ${
                      active
                        ? "text-white"
                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-black/[0.04] dark:hover:bg-white/[0.05]"
                    }`}
                  >
                    {active && (
                      <motion.span
                        layoutId="sidebar-active-pill"
                        transition={{ type: "spring", stiffness: 480, damping: 36 }}
                        className="absolute inset-0 rounded-xl bg-blue-600 shadow-md shadow-blue-600/25"
                      />
                    )}
                    <span className="relative z-10 flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </span>
                    {item.badge && (
                      <span
                        className={`relative z-10 text-[10px] font-mono font-semibold px-1.5 py-0.5 rounded-md ${
                          active
                            ? "bg-white/20 text-white"
                            : "bg-black/[0.05] dark:bg-white/[0.08]"
                        }`}
                      >
                        {item.badge}
                      </span>
                    )}
                  </motion.button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Active Broker Context Card (Dynamic — shows both Account Balance & Total Equity) */}
      <div className="p-3 border-t border-[var(--border)] shrink-0">
        <TactileButton
          onClick={() => selectNav("brokers")}
          data-tip="Active connected broker — click to manage or switch your broker"
          className="w-full rounded-xl glass-pill p-3 text-left hover:border-blue-500/40 transition cursor-pointer"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold flex items-center gap-1.5 truncate">
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isConnected ? "bg-emerald-500 shadow-[0_0_8px_#10b981]" : "bg-amber-400"
                }`}
              />
              <span className="truncate">
                {isConnected
                  ? formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)
                  : "No Broker Connected"}
              </span>
            </span>
            <span className="text-[10px] font-mono text-[var(--text-subtle)] shrink-0 inline-flex items-center gap-1">
              {wsLiveActive && isConnected && (
                <span
                  className="text-emerald-500 font-semibold tabular-nums"
                  title="Real-time multi-venue WebSocket ticks flowing into your browser right now"
                >
                  ⚡{wsTicksPerSec > 0 ? `${wsTicksPerSec}/s` : "Live"}
                </span>
              )}
              {broker?.latencyMs ? `${broker.latencyMs}ms` : ""}
            </span>
          </div>
          <div className="mt-1.5 space-y-0.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-[10px] text-[var(--text-subtle)]">Balance</span>
              <span className="text-sm font-mono font-bold tabular-nums">
                {isConnected ? fmtUsd(broker?.walletBalance) : "Connect under Brokers"}
              </span>
            </div>
            {isConnected && (
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-[10px] text-[var(--text-subtle)]">Available</span>
                <span className="text-[11px] font-mono font-medium text-[var(--text-muted)] tabular-nums">
                  {fmtUsd(broker?.availableBalance)}
                </span>
              </div>
            )}
          </div>
        </TactileButton>
      </div>
    </div>
  );

  const pageTitle =
    section === "watchlist"
      ? "Watchlist & Signals"
      : section === "history"
      ? "Trade History"
      : section === "bots"
      ? "Bots & Strategies"
      : section === "charts"
      ? "Charts"
      : section;

  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] flex">
      <GlobalHoverTooltip />
      {/* DESKTOP SIDEBAR */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col border-r glass-nav sticky top-0 h-dvh">
        {renderSidebar()}
      </aside>

      {/* MOBILE DRAWER */}
      <AnimatePresence>
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              className="fixed inset-0 bg-slate-950/45 backdrop-blur-sm"
              onClick={() => setMobileMenuOpen(false)}
            />
            <motion.aside
              initial={{ x: -260 }}
              animate={{ x: 0 }}
              exit={{ x: -260 }}
              transition={{ type: "spring", stiffness: 420, damping: 36 }}
              className="relative z-10 w-64 max-w-[85vw] glass-nav border-r h-full flex flex-col"
            >
              {renderSidebar()}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>

      {/* MAIN CONTENT */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* PERSISTENT CONTEXT HEADER */}
        <header className="sticky top-0 z-30 h-16 border-b glass-nav px-4 sm:px-6 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-xl glass-pill cursor-pointer"
              aria-label="Open menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <h1 className="text-base font-bold capitalize truncate">{pageTitle}</h1>
            <button
              type="button"
              onClick={() => selectNav("settings")}
              className={`hidden sm:inline-flex items-center gap-1.5 text-[11px] font-semibold px-2.5 py-1 rounded-full border cursor-pointer transition ${
                settings.bot_submission_mode === "auto"
                  ? "bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                  : settings.bot_submission_mode === "notify_only"
                  ? "bg-slate-500/12 border-[var(--border)] text-[var(--text-muted)]"
                  : "bg-amber-500/12 border-amber-500/30 text-amber-700 dark:text-amber-300"
              }`}
              title="Global execution mode (click to adjust in Settings)"
            >
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  settings.bot_submission_mode === "auto"
                    ? "bg-emerald-500"
                    : settings.bot_submission_mode === "notify_only"
                    ? "bg-slate-400"
                    : "bg-amber-400"
                }`}
              />
              Global: {globalModeLabel}
            </button>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <TactileButton
              onClick={() => {
                const next = { ...settings, hide_balances: !settings.hide_balances };
                setSettings(next);
                persistSettings(next);
              }}
              className="h-9 w-9 rounded-xl glass-pill flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
              title="Toggle balance privacy"
            >
              {settings.hide_balances ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
            </TactileButton>

            {macroNews && (
              <TactileButton
                onClick={() => selectNav("settings")}
                className={`hidden xl:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl glass-pill text-xs font-medium cursor-pointer ${
                  macroNews.status === "BLACKOUT"
                    ? "border-rose-500/45 bg-rose-500/12 text-rose-600 dark:text-rose-300"
                    : macroNews.status === "UPCOMING"
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : ""
                }`}
                data-tip={
                  macroNews.status === "BLACKOUT" && macroNews.activeEvents[0]
                    ? `Macro News Blackout active (±${macroNews.windowMins}m): ${macroNews.activeEvents[0].country} ${macroNews.activeEvents[0].title}. Bots pause new entries & move profitable open trades to BE.`
                    : macroNews.upcomingEvents[0]
                    ? `Next High-Impact Macro Release: ${macroNews.upcomingEvents[0].country} ${macroNews.upcomingEvents[0].title} in ${Math.max(1, Math.round(macroNews.upcomingEvents[0].minutesUntil / 60))}h (${macroNews.upcomingEvents[0].minutesUntil}m). Auto-blackout ±${macroNews.windowMins}m.`
                    : `Macro News Shield active (±${macroNews.windowMins}m blackout around High-Impact NFP, CPI, FOMC & Central Bank releases across all brokerages).`
                }
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full ${
                    macroNews.status === "BLACKOUT"
                      ? "bg-rose-500 animate-pulse"
                      : macroNews.status === "UPCOMING"
                      ? "bg-amber-400"
                      : "bg-emerald-500"
                  }`}
                />
                <span className="font-mono">
                  {macroNews.status === "BLACKOUT" && macroNews.activeEvents[0]
                    ? `News Blackout · ${macroNews.activeEvents[0].country}`
                    : macroNews.status === "UPCOMING" && macroNews.upcomingEvents[0]
                    ? `News · ${macroNews.upcomingEvents[0].country} ${macroNews.upcomingEvents[0].minutesUntil}m`
                    : "News Shield · Clear"}
                </span>
              </TactileButton>
            )}

            <TactileButton
              onClick={() => selectNav("settings")}
              className={`hidden md:inline-flex items-center gap-1.5 h-9 px-3 rounded-xl glass-pill text-xs font-medium cursor-pointer ${
                dailyDrawdownHit
                  ? "border-rose-500/45 bg-rose-500/12 text-rose-600 dark:text-rose-300"
                  : ""
              }`}
              data-tip={
                dailyDrawdownHit
                  ? `Daily drawdown limit hit on ${broker?.accountLabel || "this account"} — bots halted until next day (${brokerDrawdownEval.resetsInLabel})`
                  : brokerDrawdownEval.enabled
                  ? `Daily drawdown cap (${brokerDrawdownEval.limitPct}% / $${effectiveDailyCapUsd.toLocaleString("en-US")}) for ${broker?.accountLabel || "active broker"}. Auto-releases next day if hit.`
                  : `Daily drawdown protection is Off for ${broker?.accountLabel || "this account"} — click to configure per-account limit in Settings`
              }
            >
              <Shield
                className={`w-3.5 h-3.5 ${
                  dailyDrawdownHit
                    ? "text-rose-500"
                    : brokerDrawdownEval.enabled
                    ? "text-blue-500"
                    : "text-[var(--text-subtle)]"
                }`}
              />
              <span className="font-mono">
                {dailyDrawdownHit
                  ? `Drawdown Hit · Resets ${brokerDrawdownEval.resetsInLabel}`
                  : brokerDrawdownEval.enabled
                  ? `Daily Cap · ${brokerDrawdownEval.limitPct}%`
                  : "Daily Cap · Off"}
              </span>
            </TactileButton>

            <TactileButton
              onClick={() => {
                syncBroker(false);
                loadWorkspaceState();
              }}
              disabled={syncing}
              data-tip={
                lastSyncedAt
                  ? `Last synced at ${lastSyncedAt} — click to refresh balance, equity, positions & drawdown`
                  : "Refresh live balance, equity, and open positions from your connected broker"
              }
              className={`h-9 px-3 rounded-xl glass-pill text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                syncFlash
                  ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : ""
              }`}
            >
              {syncFlash && !syncing ? (
                <Check className="w-3.5 h-3.5 text-emerald-500" />
              ) : (
                <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin text-blue-500" : ""}`} />
              )}
              <span className="hidden sm:inline">
                {syncing
                  ? "Syncing..."
                  : syncFlash && lastSyncedAt
                  ? `Synced · ${lastSyncedAt}`
                  : "Sync"}
              </span>
            </TactileButton>

            <ThemeToggle />

            {isAdmin && (
              <Link
                href="/admin"
                className="hidden xl:inline-flex items-center h-9 px-3 rounded-xl bg-blue-600/12 text-blue-600 dark:text-sky-300 text-xs font-semibold hover:bg-blue-600/20 transition"
              >
                Admin
              </Link>
            )}

            <TactileButton
              onClick={async () => {
                await supabase.auth.signOut();
                window.location.assign("/login");
              }}
              className="h-9 px-3 rounded-xl glass-pill text-xs text-[var(--text-muted)] hover:text-rose-500 inline-flex items-center gap-1.5 cursor-pointer"
              title="Sign Out"
            >
              <span className="hidden md:inline max-w-[130px] truncate">{initialEmail}</span>
              <LogOut className="w-3.5 h-3.5" />
            </TactileButton>
          </div>
        </header>

        {/* BROKER SETUP BANNER (For community members without keys yet) */}
        {!isConnected && (
          <div className="bg-amber-500/10 border-b border-amber-500/25 px-4 sm:px-6 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="flex items-center gap-2 text-amber-800 dark:text-amber-200">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              You can view live markets and strategies right away. Connect your own broker API key under{" "}
              <strong>Brokers</strong> to place or automate trades.
            </span>
            <TactileButton
              onClick={() => selectNav("brokers")}
              className="px-3 py-1 rounded-lg bg-amber-500 text-slate-950 font-semibold text-xs cursor-pointer"
            >
              Connect Broker
            </TactileButton>
          </div>
        )}

        <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
          {/* ================= 1. OVERVIEW ================= */}
          {section === "overview" && (
            <AnimatedSection sectionKey="sec-overview" className="space-y-6">
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-4">
                <div
                  className="glass-panel rounded-2xl p-5"
                  data-tip="Account Balance — Current settled wallet balance, with live Available Balance (Free Margin) shown below"
                >
                  <div className="text-xs text-[var(--text-muted)]">Account Balance</div>
                  <div className="text-2xl font-mono font-bold mt-1.5 tabular-nums">
                    {isConnected ? fmtUsd(broker?.walletBalance) : "—"}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono truncate">
                    Available: {isConnected ? fmtUsd(broker?.availableBalance) : "—"}
                  </div>
                </div>

                <div
                  className="glass-panel rounded-2xl p-5"
                  data-tip="Total Equity — Live Account Equity (Margin Balance on crypto exchanges / Cross-Margin Equity on FX & CFDs)"
                >
                  <div className="text-xs text-[var(--text-muted)]">Total Equity</div>
                  <div className="text-2xl font-mono font-bold mt-1.5 tabular-nums">
                    {isConnected ? fmtUsd(broker?.totalEquity) : "—"}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono truncate">
                    {isConnected
                      ? typeof broker?.usedMargin === "number" && broker.usedMargin > 0
                        ? `${formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)} · Margin ${fmtUsd(broker.usedMargin)}`
                        : typeof broker?.usdtBalance === "number" &&
                          Math.abs((broker.walletBalance || 0) - broker.usdtBalance) > 100
                        ? `${formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)} · USDT ${fmtUsd(broker.usdtBalance)}`
                        : formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)
                      : "No broker active"}
                  </div>
                </div>

                <div
                  className="glass-panel rounded-2xl p-5"
                  data-tip="Floating P&L — Live unrealised profit or loss across your open positions"
                >
                  <div className="text-xs text-[var(--text-muted)]">Floating P&amp;L</div>
                  <div
                    className={`text-2xl font-mono font-bold mt-1.5 tabular-nums ${
                      (broker?.unrealisedPnl || 0) >= 0
                        ? "text-emerald-600 dark:text-emerald-400"
                        : "text-rose-600 dark:text-rose-400"
                    }`}
                  >
                    {isConnected
                      ? settings.hide_balances
                        ? "••••"
                        : `${(broker?.unrealisedPnl || 0) >= 0 ? "+" : ""}$${Number(
                            broker?.unrealisedPnl || 0
                          ).toFixed(2)}`
                      : "—"}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    {openCount} open position{openCount === 1 ? "" : "s"}
                  </div>
                </div>

                <div
                  className="glass-panel rounded-2xl p-5"
                  data-tip="Active Automation — Running bots and active strategy rules"
                >
                  <div className="text-xs text-[var(--text-muted)]">Active Automation</div>
                  <div className="text-2xl font-mono font-bold mt-1.5">
                    {activeBotsCount}{" "}
                    <span className="text-xs font-sans font-normal text-[var(--text-muted)]">
                      bots · {enabledStrategies.length} strategies
                    </span>
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    Global mode: <strong>{globalModeLabel}</strong>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => selectNav("settings")}
                  className={`glass-panel rounded-2xl p-5 text-left cursor-pointer hover:border-blue-500/35 transition ${
                    dailyDrawdownHit ? "border border-rose-500/40" : ""
                  }`}
                  data-tip={
                    dailyDrawdownHit
                      ? `Daily drawdown limit hit on ${broker?.accountLabel || "this account"} — auto-releases in ${brokerDrawdownEval.resetsInLabel}`
                      : `Daily drawdown used today on ${broker?.accountLabel || "active broker"} (${dailyLossPct.toFixed(2)}% of ${brokerDrawdownEval.limitPct}% max). Resets automatically at 00:00.`
                  }
                >
                  <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                    <span>{dailyDrawdownHit ? "Daily Drawdown Hit" : "Daily Drawdown"}</span>
                    <span
                      className={`font-mono ${
                        dailyDrawdownHit
                          ? "text-rose-600 dark:text-rose-400 font-bold"
                          : brokerDrawdownEval.usedPctOfCap >= 65
                          ? "text-amber-600 dark:text-amber-400 font-semibold"
                          : "text-emerald-600 dark:text-emerald-400 font-semibold"
                      }`}
                    >
                      {dailyDrawdownHit
                        ? "STOPPED"
                        : `${dailyLossPct.toFixed(2)}% / ${brokerDrawdownEval.limitPct}%`}
                    </span>
                  </div>
                  <div className="w-full h-2 rounded-full bg-black/10 dark:bg-white/10 mt-3 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        dailyDrawdownHit
                          ? "bg-rose-500"
                          : brokerDrawdownEval.usedPctOfCap >= 75
                          ? "bg-rose-500"
                          : brokerDrawdownEval.usedPctOfCap >= 40
                          ? "bg-amber-500"
                          : "bg-emerald-500"
                      }`}
                      style={{
                        width: `${brokerDrawdownEval.usedPctOfCap}%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between gap-2 text-xs text-[var(--text-subtle)] mt-2 font-mono">
                    <span className="truncate">
                      {dailyDrawdownHit
                        ? `Resets in ${brokerDrawdownEval.resetsInLabel} (-$${dailyLossUsd.toFixed(0)})`
                        : `${dailyLossUsd > 0 ? `-$${dailyLossUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })}` : "$0"} / $${effectiveDailyCapUsd.toLocaleString("en-US", { maximumFractionDigits: 0 })} · Resets 00:00`}
                    </span>
                    {isConnected && (dailyDrawdownHit || dailyLossUsd > 0) && (
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={(e) => {
                          e.stopPropagation();
                          resetBrokerDailyCap();
                        }}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.stopPropagation();
                            resetBrokerDailyCap();
                          }
                        }}
                        className="shrink-0 px-2 py-0.5 rounded-md bg-blue-600/15 hover:bg-blue-600/25 text-blue-600 dark:text-sky-300 text-[10px] font-sans font-semibold cursor-pointer"
                      >
                        Reset Cap
                      </span>
                    )}
                  </div>
                </button>
              </div>

              {/* Per-Brokerage Daily Performance Row (Daily Wins $, Daily Losses $, Daily Net Win/Loss, Daily Growth %) */}
              {(() => {
                const ds = broker?.dailyStats;
                const winUsd = ds?.winUsd || 0;
                const lossUsd = ds?.lossUsd || 0;
                const netUsd = ds?.netUsd || 0;
                const winCount = ds?.winCount || 0;
                const lossCount = ds?.lossCount || 0;
                const winRatePct = ds?.winRatePct || 0;
                const currentWallet = broker?.walletBalance ?? broker?.totalEquity ?? 0;
                const startOfDayBalance = Math.max(0, currentWallet - netUsd);
                const dailyGrowthPct =
                  startOfDayBalance > 0 ? (netUsd / startOfDayBalance) * 100 : 0;
                const brokerClean = isConnected
                  ? formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)
                  : "No broker active";
                return (
                  <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                    <div
                      className="glass-panel rounded-2xl p-5"
                      data-tip={`Total realized profit from today's winning trades on ${brokerClean}`}
                    >
                      <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span>Daily Wins</span>
                        <span className="font-mono text-[11px] text-emerald-600 dark:text-emerald-400">
                          {winCount} win{winCount === 1 ? "" : "s"}
                        </span>
                      </div>
                      <div className="text-2xl font-mono font-bold mt-1.5 tabular-nums text-emerald-600 dark:text-emerald-400">
                        {isConnected
                          ? settings.hide_balances
                            ? "••••"
                            : `+$${winUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : "—"}
                      </div>
                      <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono truncate">
                        {brokerClean} · Today
                      </div>
                    </div>

                    <div
                      className="glass-panel rounded-2xl p-5"
                      data-tip={`Total realized loss from today's losing trades on ${brokerClean}`}
                    >
                      <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span>Daily Losses</span>
                        <span className="font-mono text-[11px] text-rose-600 dark:text-rose-400">
                          {lossCount} loss{lossCount === 1 ? "" : "es"}
                        </span>
                      </div>
                      <div className="text-2xl font-mono font-bold mt-1.5 tabular-nums text-rose-600 dark:text-rose-400">
                        {isConnected
                          ? settings.hide_balances
                            ? "••••"
                            : `-$${lossUsd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : "—"}
                      </div>
                      <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono truncate">
                        {brokerClean} · Today
                      </div>
                    </div>

                    <div
                      className="glass-panel rounded-2xl p-5"
                      data-tip={`Net daily realized Win / Loss P&L and Win Rate strictly for ${brokerClean}`}
                    >
                      <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span>Daily Win / Loss</span>
                        <span className="font-mono text-[11px] text-[var(--text-subtle)]">
                          {winCount}W / {lossCount}L ({winRatePct}%)
                        </span>
                      </div>
                      <div
                        className={`text-2xl font-mono font-bold mt-1.5 tabular-nums ${
                          netUsd >= 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {isConnected
                          ? settings.hide_balances
                            ? "••••"
                            : `${netUsd >= 0 ? "+" : "-"}$${Math.abs(netUsd).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
                          : "—"}
                      </div>
                      <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono truncate">
                        {brokerClean} · Net Realized Today
                      </div>
                    </div>

                    <div
                      className="glass-panel rounded-2xl p-5"
                      data-tip={`Percentage growth of today's net realized profit against your start-of-day balance on ${brokerClean}. Resets daily at 00:00.`}
                    >
                      <div className="flex items-center justify-between text-xs text-[var(--text-muted)]">
                        <span>Daily Growth (%)</span>
                        <span className="font-mono text-[11px] text-[var(--text-subtle)]">
                          Resets 00:00
                        </span>
                      </div>
                      <div
                        className={`text-2xl font-mono font-bold mt-1.5 tabular-nums ${
                          dailyGrowthPct >= 0
                            ? "text-emerald-600 dark:text-emerald-400"
                            : "text-rose-600 dark:text-rose-400"
                        }`}
                      >
                        {isConnected
                          ? settings.hide_balances
                            ? "••••"
                            : `${dailyGrowthPct >= 0 ? "+" : ""}${dailyGrowthPct.toFixed(2)}%`
                          : "—"}
                      </div>
                      <div className="text-[11px] text-[var(--text-subtle)] mt-1 font-mono truncate">
                        {isConnected
                          ? settings.hide_balances
                            ? "Start •••• → Now ••••"
                            : `Start $${startOfDayBalance.toLocaleString("en-US", { maximumFractionDigits: 0 })} → Now $${currentWallet.toLocaleString("en-US", { maximumFractionDigits: 0 })}`
                          : brokerClean}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Pending Signal Approvals (Editable SL/TP/Qty before execution) */}
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-bold flex items-center gap-2">
                      <Bell className="w-4 h-4 text-blue-500" />
                      Pending Signal Approvals ({pendingApprovals.length})
                    </h2>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Adjust Stop Loss, Take Profit, or Lot Size inline before approving any queued setup.
                    </p>
                  </div>
                  <TactileButton
                    onClick={() => selectNav("watchlist")}
                    className="h-8 px-3 rounded-xl glass-pill text-xs font-semibold cursor-pointer"
                  >
                    Open Watchlist &amp; Signals
                  </TactileButton>
                </div>

                {pendingApprovals.length === 0 ? (
                  <div className="text-xs text-[var(--text-muted)] py-3">
                    No setups awaiting confirmation right now.
                  </div>
                ) : (
                  <div className="space-y-3">
                    {pendingApprovals.map((item) => {
                      const ed = approvalEdits[item.id] || {
                        sl: String(item.sl_price),
                        tp: String(item.tp_price),
                        qty: "",
                      };
                      return (
                        <div
                          key={item.id}
                          className="rounded-xl border border-[var(--border)] bg-black/[0.02] dark:bg-white/[0.02] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono font-bold text-sm">{item.symbol}</span>
                              <span
                                className={`text-[11px] font-bold px-2 py-0.5 rounded-md ${
                                  item.side === "BUY"
                                    ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-300"
                                    : "bg-rose-500/15 text-rose-600 dark:text-rose-300"
                                }`}
                              >
                                {item.side}
                              </span>
                              <span className="text-xs text-[var(--text-muted)]">
                                {item.strategy_name} · {item.timeframe} · {item.ai_confidence}%
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-muted)]">{item.reason}</p>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="number"
                              step="any"
                              value={ed.sl}
                              onChange={(e) =>
                                setApprovalEdits((p) => ({
                                  ...p,
                                  [item.id]: { ...ed, sl: e.target.value },
                                }))
                              }
                              placeholder="SL"
                              className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-rose-500/35 px-2 text-xs font-mono"
                            />
                            <input
                              type="number"
                              step="any"
                              value={ed.tp}
                              onChange={(e) =>
                                setApprovalEdits((p) => ({
                                  ...p,
                                  [item.id]: { ...ed, tp: e.target.value },
                                }))
                              }
                              placeholder="TP"
                              className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-emerald-500/35 px-2 text-xs font-mono"
                            />
                            <input
                              type="number"
                              step="0.001"
                              value={ed.qty}
                              onChange={(e) =>
                                setApprovalEdits((p) => ({
                                  ...p,
                                  [item.id]: { ...ed, qty: e.target.value },
                                }))
                              }
                              placeholder="Auto Qty"
                              className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono"
                            />
                            <TactileButton
                              onClick={() => decideApproval(item, "approve")}
                              className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer"
                            >
                              Approve &amp; Execute
                            </TactileButton>
                            <TactileButton
                              onClick={() => decideApproval(item, "reject")}
                              className="h-8 px-2.5 rounded-lg glass-pill text-xs font-semibold cursor-pointer"
                            >
                              Dismiss
                            </TactileButton>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {renderPositionsTable()}
            </AnimatedSection>
          )}

          {/* ================= 2. CHARTS (Renamed from Terminal) ================= */}
          {section === "charts" && (
            <AnimatedSection sectionKey="sec-charts" className="space-y-5">
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-5">
                {/* Live Broker-Fed Chart */}
                <div className="xl:col-span-8 glass-panel rounded-2xl overflow-hidden flex flex-col">
                  <div className="px-4 py-3 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <PremiumSelect
                        value={market.symbol}
                        onChange={(sym) => {
                          const found = MARKETS.find((m) => m.symbol === sym);
                          if (found) setMarket(found);
                        }}
                        options={marketSelectOptions}
                        searchable
                        searchPlaceholder="Search 44 crypto, FX & metals..."
                        size="sm"
                        menuWidth={300}
                      />

                      <div className="hidden 2xl:flex items-center gap-1">
                        {QUICK_FAVORITES.slice(0, 5).map((sym) => {
                          const active = market.symbol === sym;
                          return (
                            <button
                              key={sym}
                              type="button"
                              onClick={() => {
                                const found = MARKETS.find((m) => m.symbol === sym);
                                if (found) setMarket(found);
                              }}
                              className={`px-2 py-1 rounded-lg text-[11px] font-mono font-semibold cursor-pointer transition active:scale-95 ${
                                active
                                  ? "bg-blue-600 text-white"
                                  : "text-[var(--text-muted)] hover:bg-black/[0.05] dark:hover:bg-white/[0.06]"
                              }`}
                            >
                              {sym.replace("USDT", "")}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <SegmentedControl
                        value={timeframe}
                        onChange={(tf) => setTimeframe(tf as TimeframeId)}
                        options={TIMEFRAMES.map((t) => ({ value: t.id, label: t.label }))}
                        size="xs"
                      />

                      <PremiumSelect
                        value={feedSource}
                        onChange={(v) => handleFeedSourceChange(v as RequestedFeedSource)}
                        options={DATA_FEED_SOURCES.map((f) => ({
                          value: f.id,
                          label: f.label,
                          subtitle: f.subtitle,
                        }))}
                        searchable={false}
                        size="xs"
                        align="right"
                        menuWidth={260}
                      />

                      <TactileSwitch
                        checked={showEmaOverlay}
                        onChange={setShowEmaOverlay}
                        label="EMA"
                        size="sm"
                        color="blue"
                      />
                    </div>
                  </div>

                  {/* Chart Strategy Status Strip */}
                  <div className="px-4 py-2 border-b border-[var(--border)] bg-black/[0.02] dark:bg-white/[0.02] flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <Layers className="w-3.5 h-3.5 text-blue-500" />
                      <span className="text-[var(--text-muted)]">Active Strategy Overlay:</span>
                      <PremiumSelect
                        value={chartStrategyId}
                        onChange={(val) => setChartStrategyId(val)}
                        options={strategySelectOptions}
                        searchable
                        searchPlaceholder="Filter 18 strategies..."
                        size="xs"
                        menuWidth={320}
                      />
                    </div>
                    <TactileButton
                      onClick={() => {
                        setBtSymbol(market.symbol);
                        setBtStrategy(chartStrategyId);
                        selectNav("backtest");
                      }}
                      className="text-[11px] font-semibold text-blue-600 dark:text-sky-400 hover:underline cursor-pointer"
                    >
                      Backtest {market.symbol} →
                    </TactileButton>
                  </div>

                  <div className="h-[450px]">
                    <LiveChart
                      market={market}
                      timeframe={timeframe}
                      feedSource={effectiveFeedSource}
                      showEmaOverlay={showEmaOverlay}
                      positions={chartPositions}
                      onLivePrice={(p) => setLivePrice(p)}
                    />
                  </div>
                </div>

                {/* Bidirectional Order & Risk Calculator */}
                <div className="xl:col-span-4 glass-panel rounded-2xl p-5">
                  <div className="flex items-center justify-between mb-3.5">
                    <h2 className="text-sm font-bold">Order &amp; Risk Calculator</h2>
                    <span className="text-[11px] font-mono text-[var(--text-muted)]">
                      {livePrice > 0 ? livePrice.toFixed(market.decimals) : "—"}
                    </span>
                  </div>
                  <OrderCalculatorTicket
                    equity={equityVal}
                    livePrice={livePrice}
                    connected={isConnected}
                    canTrade={canTrade}
                    defaults={{
                      symbol: market.symbol,
                      sizingMode: settings.sizing_mode,
                      riskPct: settings.default_risk_pct,
                      riskUsd: settings.default_risk_usd,
                      fixedLot: settings.default_fixed_lot,
                      lockSize: settings.lock_size,
                      leverage: settings.default_leverage,
                      orderType: settings.default_order_type,
                      rr: settings.default_rr,
                    }}
                    onSelectSymbol={(sym) => {
                      const found = MARKETS.find((m) => m.symbol === sym);
                      if (found) setMarket(found);
                    }}
                    onExecuted={() => syncBroker(true)}
                  />
                </div>
              </div>

              {renderPositionsTable()}
            </AnimatedSection>
          )}

          {/* ================= 3. WATCHLIST & SIGNALS (True Global Harmony) ================= */}
          {section === "watchlist" && (
            <AnimatedSection sectionKey="sec-watchlist" className="space-y-4">
              {/* Global Harmony Banner */}
              <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold ${
                      settings.bot_submission_mode === "auto"
                        ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : settings.bot_submission_mode === "notify_only"
                        ? "bg-slate-500/15 text-[var(--text-muted)]"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                    }`}
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    Global Mode: {globalModeLabel}
                  </span>
                  <span className="text-xs text-[var(--text-muted)]">
                    Pairs set to <strong>Follow Global</strong> automatically inherit{" "}
                    <strong>{globalModeLabel}</strong>.{" "}
                    {watchlistOverrideCount > 0 && (
                      <span className="text-amber-600 dark:text-amber-400 font-semibold">
                        ({watchlistOverrideCount} custom pair override{watchlistOverrideCount === 1 ? "" : "s"})
                      </span>
                    )}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <TactileButton
                    onClick={() => runCloudBotTick(false)}
                    disabled={cloudTicking}
                    className="h-8 px-3 rounded-xl bg-emerald-600/15 hover:bg-emerald-600/25 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                    title="Run 24/7 Cloud Auto-Trading & Position Management cycle now"
                  >
                    <Activity className={`w-3.5 h-3.5 ${cloudTicking ? "animate-pulse" : ""}`} />
                    {cloudTicking ? "Running Bot..." : "Run Auto-Bot Now"}
                  </TactileButton>
                  <SegmentedControl
                    value={settings.bot_submission_mode}
                    onChange={(v) => {
                      const next = { ...settings, bot_submission_mode: v };
                      setSettings(next);
                      persistSettings(next);
                      toast.success(`Global mode updated to ${formatGlobalMode(v)} — all inherited pairs synced`);
                    }}
                    options={[
                      { value: "approve", label: "Ask First" },
                      { value: "auto", label: "Auto-Trade" },
                      { value: "notify_only", label: "Alerts" },
                    ]}
                    size="xs"
                  />
                  {watchlistOverrideCount > 0 && (
                    <TactileButton
                      onClick={resetAllOverridesToGlobal}
                      className="h-8 px-3 rounded-xl glass-pill text-[11px] font-semibold hover:border-blue-500/50 cursor-pointer"
                    >
                      Reset All to Global
                    </TactileButton>
                  )}
                </div>
                <div className="w-full pt-2 mt-1 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    <strong>24/7 Cloud Bot Active</strong> (runs every 1m online even when your laptop is off + every 60s while open)
                  </span>
                  <span className="font-mono">
                    {lastBotTick
                      ? `Last cycle ${lastBotTick.ranAt} · ${lastBotTick.summary}`
                      : "Click Run Auto-Bot Now to trigger an immediate live execution & BE check"}
                  </span>
                </div>
              </div>

              {/* Filter & Scan Bar */}
              <section className="glass-panel rounded-2xl overflow-hidden">
                <div className="p-4 border-b border-[var(--border)] space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <SegmentedControl
                        value={watchlistGroup}
                        onChange={(g) => {
                          setWatchlistGroup(g as "ALL" | AssetGroup);
                          const pool =
                            g === "ALL"
                              ? brokerMarkets
                              : brokerMarkets.filter((m) => m.group === g);
                          runLiveScan(false, pool.slice(0, 20).map((m) => m.symbol));
                        }}
                        options={[
                          { value: "ALL", label: `All (${brokerMarkets.length})` },
                          ...(brokerMarkets.some((m) => m.group === "Crypto Majors")
                            ? [{ value: "Crypto Majors", label: "Crypto Majors" }]
                            : []),
                          ...(brokerMarkets.some((m) => m.group === "Crypto Alts")
                            ? [{ value: "Crypto Alts", label: "Crypto Alts" }]
                            : []),
                          ...(brokerMarkets.some((m) => m.group === "Forex Majors & Crosses")
                            ? [{ value: "Forex Majors & Crosses", label: "Forex" }]
                            : []),
                          ...(brokerMarkets.some((m) => m.group === "Metals & Indices")
                            ? [{ value: "Metals & Indices", label: "Metals & Indices" }]
                            : []),
                        ]}
                        size="xs"
                        className="flex-wrap"
                      />
                      {isConnected && (
                        <span
                          className="text-[11px] font-medium px-2 py-0.5 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-sky-300"
                          data-tip={`Showing markets accessible on ${formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)}`}
                        >
                          {formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[var(--text-subtle)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={watchlistQuery}
                          onChange={(e) => setWatchlistQuery(e.target.value)}
                          placeholder="Filter pair or setup..."
                          className="h-8 pl-8 pr-3 w-44 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] text-xs outline-none focus:border-blue-500/70"
                        />
                      </div>

                      <PremiumSelect
                        value={watchlistStrategyFilter}
                        onChange={(val) => {
                          setWatchlistStrategyFilter(val);
                          runLiveScan(true, undefined, { strategyId: val });
                        }}
                        options={strategySelectOptions}
                        searchable
                        searchPlaceholder="Filter strategy..."
                        size="xs"
                        menuWidth={300}
                      />

                      <SegmentedControl
                        value={scanTf}
                        onChange={(v) => {
                          setScanTf(v);
                          runLiveScan(true, undefined, { timeframe: v });
                        }}
                        options={TIMEFRAMES.map((t) => ({ value: t.id, label: t.label }))}
                        size="xs"
                      />

                      <SegmentedControl
                        value={scanAiMode}
                        onChange={(v) => {
                          setScanAiMode(v);
                          runLiveScan(true, undefined, { aiMode: v });
                        }}
                        options={[
                          { value: "a_plus", label: "Strict" },
                          { value: "moderate", label: "Balanced" },
                          { value: "raw", label: "All" },
                        ]}
                        size="xs"
                      />

                      <TactileButton
                        onClick={() => runLiveScan(false)}
                        disabled={scanning}
                        data-tip="Re-scan live market feeds now (scans automatically whenever you switch timeframe or filter)"
                        className="h-8 px-2.5 rounded-lg glass-pill hover:border-blue-500/40 text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 ${scanning ? "animate-spin text-blue-500" : ""}`} />
                        <span>{scanning ? "Scanning..." : "Refresh"}</span>
                      </TactileButton>
                    </div>
                  </div>
                </div>

                {/* Live Rows */}
                {scanning && filteredWatchlistSignals.length > 0 && (
                  <div className="px-4 py-2 bg-blue-500/8 border-b border-blue-500/20 flex items-center gap-2 text-[11px] font-medium text-blue-700 dark:text-sky-300">
                    <RefreshCw className="w-3 h-3 animate-spin" />
                    Scanning live markets on {formatTimeframeLabel(scanTf)}...
                  </div>
                )}
                <div className="divide-y divide-[var(--border)]">
                  {filteredWatchlistSignals.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                      {scanning
                        ? `Scanning live markets on ${formatTimeframeLabel(scanTf)}...`
                        : "No matching instruments on this timeframe."}
                    </div>
                  ) : (
                    filteredWatchlistSignals.map((sig) => {
                      const wl = watchlist[sig.symbol];
                      const displaySl = wl?.custom_sl_price || sig.stopLoss;
                      const displayTp = wl?.custom_tp_price || sig.takeProfit;
                      const pinned = Boolean(wl);
                      const rawMode: WatchlistRoutingMode = wl?.routing_mode || "inherit";
                      const isInherited = rawMode === "inherit";
                      const effectiveMode = isInherited ? settings.bot_submission_mode : rawMode;

                      return (
                        <div
                          key={sig.symbol}
                          className="p-4 flex flex-col xl:flex-row xl:items-center justify-between gap-3.5 hover:bg-black/[0.015] dark:hover:bg-white/[0.015] transition-colors"
                        >
                          <div className="space-y-1.5 min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <button
                                type="button"
                                onClick={() =>
                                  pinned
                                    ? removeWatchlistSymbol(sig.symbol)
                                    : upsertWatchlistSymbol(sig.symbol, { routing_mode: "inherit" })
                                }
                                className={`cursor-pointer transition active:scale-90 ${
                                  pinned ? "text-amber-400" : "text-[var(--text-subtle)] hover:text-amber-400"
                                }`}
                                title={pinned ? "Pinned to Watchlist" : "Pin to Watchlist"}
                              >
                                <Star className="w-4 h-4" fill={pinned ? "currentColor" : "none"} />
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  const found = MARKETS.find((m) => m.symbol === sig.symbol);
                                  if (found) setMarket(found);
                                  selectNav("charts");
                                }}
                                className="font-mono font-bold text-sm hover:text-blue-500 cursor-pointer"
                              >
                                {sig.symbol}
                              </button>

                              <span className="font-mono text-xs text-[var(--text-muted)] tabular-nums">
                                {sig.price.toFixed(sig.decimals)}
                              </span>

                              <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-black/[0.04] dark:bg-white/[0.06] text-[var(--text-subtle)]">
                                {sig.source}
                              </span>

                              <span className="text-[11px] px-2 py-0.5 rounded-md bg-black/[0.04] dark:bg-white/[0.06]">
                                {sig.regime}
                              </span>

                              {/* High-Visibility Trade Assurance / Confidence Gauge */}
                              {(() => {
                                const conf = Math.round(sig.aiConfidence || 0);
                                const tier =
                                  conf >= 82
                                    ? {
                                        box: "bg-emerald-500/15 border-emerald-500/40 text-emerald-700 dark:text-emerald-300",
                                        bar: "bg-emerald-500",
                                        label: "HIGH",
                                      }
                                    : conf >= 72
                                    ? {
                                        box: "bg-blue-500/15 border-blue-500/40 text-blue-700 dark:text-sky-300",
                                        bar: "bg-blue-500",
                                        label: "SOLID",
                                      }
                                    : conf >= 60
                                    ? {
                                        box: "bg-amber-500/15 border-amber-500/40 text-amber-700 dark:text-amber-300",
                                        bar: "bg-amber-500",
                                        label: "WATCH",
                                      }
                                    : {
                                        box: "bg-slate-500/15 border-[var(--border)] text-[var(--text-muted)]",
                                        bar: "bg-slate-400",
                                        label: "LOW",
                                      };
                                return (
                                  <div
                                    className={`inline-flex items-center gap-2 px-2.5 py-1 rounded-xl border ${tier.box}`}
                                    title={`Trade Assurance Score: ${conf}%`}
                                  >
                                    <span className="font-mono text-sm font-extrabold tabular-nums leading-none">
                                      {conf}%
                                    </span>
                                    <div className="flex flex-col gap-0.5">
                                      <span className="text-[9px] font-bold uppercase tracking-wider leading-none">
                                        {tier.label} ASSURANCE
                                      </span>
                                      <div className="w-16 h-1.5 rounded-full bg-black/15 dark:bg-white/15 overflow-hidden">
                                        <div
                                          className={`h-full rounded-full ${tier.bar}`}
                                          style={{ width: `${Math.min(100, Math.max(8, conf))}%` }}
                                        />
                                      </div>
                                    </div>
                                  </div>
                                );
                              })()}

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

                              {sig.councilBadge && (
                                <span
                                  className="inline-flex items-center gap-1 text-[11px] font-mono font-semibold px-2 py-0.5 rounded-lg bg-violet-500/12 border border-violet-500/30 text-violet-700 dark:text-violet-300"
                                  title={
                                    sig.councilVotes?.length
                                      ? sig.councilVotes
                                          .map((v) => `${v.label}: ${v.score}% (${v.vote})`)
                                          .join(" · ")
                                      : "DashPredy Apex AI Council Consensus"
                                  }
                                >
                                  <Sparkles className="w-3 h-3" />
                                  {sig.councilBadge}
                                </span>
                              )}
                            </div>

                            <p className="text-xs text-[var(--text-muted)]">{sig.reason}</p>
                          </div>

                          {/* Editable SL / TP + Inherited/Override Routing Selector + Actions */}
                          <div className="flex flex-wrap items-center gap-2 shrink-0">
                            <div className="flex items-center gap-1">
                              <span className="text-[10px] font-semibold text-[var(--text-subtle)]">SL</span>
                              <input
                                type="number"
                                step="any"
                                defaultValue={displaySl}
                                key={`sl-${sig.symbol}-${displaySl}`}
                                onBlur={(e) => {
                                  const v = Number(e.target.value);
                                  if (v > 0 && v !== displaySl) {
                                    upsertWatchlistSymbol(sig.symbol, { custom_sl_price: v });
                                    toast.success(`Saved custom SL for ${sig.symbol}`);
                                  }
                                }}
                                className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] focus:border-rose-500/70 outline-none px-2 text-xs font-mono text-rose-600 dark:text-rose-400"
                              />
                            </div>

                            <div className="flex items-center gap-1">
                              <span className="text-[10px] font-semibold text-[var(--text-subtle)]">TP</span>
                              <input
                                type="number"
                                step="any"
                                defaultValue={displayTp}
                                key={`tp-${sig.symbol}-${displayTp}`}
                                onBlur={(e) => {
                                  const v = Number(e.target.value);
                                  if (v > 0 && v !== displayTp) {
                                    upsertWatchlistSymbol(sig.symbol, { custom_tp_price: v });
                                    toast.success(`Saved custom TP for ${sig.symbol}`);
                                  }
                                }}
                                className="w-24 h-8 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] focus:border-emerald-500/70 outline-none px-2 text-xs font-mono text-emerald-600 dark:text-emerald-400"
                              />
                            </div>

                            <PremiumSelect
                              value={rawMode}
                              onChange={(val) => {
                                upsertWatchlistSymbol(sig.symbol, {
                                  routing_mode: val as WatchlistRoutingMode,
                                });
                                toast.success(
                                  val === "inherit"
                                    ? `${sig.symbol} synced to Global (${globalModeLabel})`
                                    : `${sig.symbol} override set`
                                );
                              }}
                              options={[
                                {
                                  value: "inherit",
                                  label: `Global: ${globalModeLabel}`,
                                  subtitle: "Updates automatically when Global Settings change",
                                  badge: "GLOBAL",
                                  badgeTone: effectiveMode === "auto" ? "emerald" : "blue",
                                  dotColor:
                                    effectiveMode === "auto"
                                      ? "bg-emerald-500"
                                      : effectiveMode === "notify_only"
                                      ? "bg-slate-400"
                                      : "bg-amber-400",
                                },
                                {
                                  value: "auto",
                                  label: "Auto-Trade",
                                  subtitle: "Override: always execute automatically on this pair",
                                  badge: "OVERRIDE",
                                  badgeTone: "emerald",
                                  dotColor: "bg-emerald-500",
                                },
                                {
                                  value: "approve",
                                  label: "Ask First",
                                  subtitle: "Override: always require manual confirmation",
                                  badge: "OVERRIDE",
                                  badgeTone: "amber",
                                  dotColor: "bg-amber-400",
                                },
                                {
                                  value: "muted",
                                  label: "Muted",
                                  subtitle: "Ignore signals on this pair",
                                  badge: "OFF",
                                  badgeTone: "neutral",
                                  dotColor: "bg-slate-400",
                                },
                              ]}
                              searchable={false}
                              size="xs"
                              align="right"
                              menuWidth={260}
                            />

                            <TactileButton
                              onClick={() =>
                                setEditingSignal({
                                  symbol: sig.symbol,
                                  side: sig.side === "SELL" ? "SELL" : "BUY",
                                  entry: sig.entry,
                                  sl: displaySl,
                                  tp: displayTp,
                                })
                              }
                              className="h-8 px-3 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shadow-sm"
                            >
                              <Edit3 className="w-3 h-3" />
                              Size &amp; Trade
                            </TactileButton>

                            {sig.side !== "NEUTRAL" && (
                              <TactileButton
                                onClick={() => queueSignalApproval(sig)}
                                className="h-8 px-2.5 rounded-lg glass-pill text-xs font-semibold cursor-pointer"
                              >
                                Queue
                              </TactileButton>
                            )}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </section>
            </AnimatedSection>
          )}

          {/* ================= 3B. TRADE HISTORY (Opened & Closed + Origin) ================= */}
          {section === "history" && (
            <TradeHistoryPanel
              hideBalances={settings.hide_balances}
              activeBrokerId={broker?.accountId}
              activeBrokerLabel={formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)}
              livePositions={broker?.positions}
            />
          )}

          {/* ================= 4. BOTS & STRATEGIES (18 Built-in + Rule Builder) ================= */}
          {section === "bots" && (
            <AnimatedSection sectionKey="sec-bots" className="space-y-5">
              {/* Sub-Navigation + Global Sync Indicator */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <SegmentedControl
                  value={botsTab}
                  onChange={(v) => setBotsTab(v as BotsSubTab)}
                  options={[
                    { value: "bots", label: "Active Bots", badge: `${activeBotsCount}` },
                    {
                      value: "open_orders",
                      label: "Bot Open Orders",
                      badge: `${
                        (broker?.positions || []).filter(
                          (p) => p.origin === "TRADING_BOT" || p.origin === "AI"
                        ).length
                      }`,
                    },
                    { value: "library", label: "Strategy Library", badge: `${STRATEGY_CATALOG.length}` },
                    { value: "builder", label: "Custom Strategy Rules", badge: `${customStrategies.length}` },
                    {
                      value: "council",
                      label: "AI Bot Models",
                      badge: `${apexRegistry?.models?.length ?? 9}`,
                    },
                  ]}
                  size="md"
                />

                <div className="flex items-center gap-2">
                  <span className="text-xs text-[var(--text-muted)]">
                    Global Default: <strong className="text-[var(--text-primary)]">{globalModeLabel}</strong>
                  </span>
                  {botOverrideCount > 0 && (
                    <TactileButton
                      onClick={resetAllOverridesToGlobal}
                      className="h-8 px-3 rounded-xl glass-pill text-[11px] font-semibold cursor-pointer"
                    >
                      Sync Bots to Global
                    </TactileButton>
                  )}
                </div>
              </div>

              {/* SUB-TAB A: ACTIVE BOTS (Shared 3% Split & 30% Profit Capture + Bot Cards) */}
              {botsTab === "bots" && (
                <div className="space-y-4">
                  {/* Shared Portfolio Risk & Early Profit Capture Toggle Card */}
                  {(() => {
                    const openPositions = broker?.positions || [];
                    const accountSizeUsd = broker?.totalEquity || equityVal;
                    const totalPoolUsd = accountSizeUsd * (portfolioSplit.totalRiskPct / 100);
                    const usedRiskUsd = computeOpenPositionsRiskUsd(openPositions);
                    const usedRiskPct = totalPoolUsd > 0 ? Math.min(100, (usedRiskUsd / totalPoolUsd) * 100) : 0;
                    const posEvals = openPositions.map((p) => ({
                      pos: p,
                      ev: evaluatePeakProfitCapture(
                        p,
                        portfolioSplit,
                        p.savedTpPrice || null,
                        settings.default_rr || 2.5
                      ),
                    }));
                    return (
                      <div className="glass-panel rounded-2xl p-5 space-y-4 border border-emerald-500/20">
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          <div className="space-y-1 max-w-2xl">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-500/12 border border-emerald-500/25 text-emerald-700 dark:text-emerald-300">
                                <Sparkles className="w-3 h-3" />
                                Portfolio Mode
                              </span>
                              <h3 className="text-sm font-bold">
                                Shared {portfolioSplit.totalRiskPct}% Risk Split &amp; {portfolioSplit.earlyProfitCapturePct}% Profit Capture
                              </h3>
                              <span
                                className={`text-[10px] font-semibold px-2 py-0.5 rounded-full border ${
                                  portfolioSplit.enabled
                                    ? "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                                    : "bg-slate-500/10 border-slate-500/20 text-[var(--text-muted)]"
                                }`}
                              >
                                {portfolioSplit.enabled ? "Active" : "Off"}
                              </span>
                            </div>
                            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                              Shares your {portfolioSplit.totalRiskPct}% account risk across multiple qualifying strategies simultaneously instead of one pair, and automatically closes each open trade in profit once it reaches {portfolioSplit.earlyProfitCapturePct}% of its set peak TP.
                            </p>
                          </div>

                          <div className="flex items-center gap-3">
                            <TactileButton
                              onClick={() => runCloudBotTick(false, { forceExecuteSplit: true })}
                              disabled={cloudTicking || !portfolioSplit.enabled}
                              className="h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center gap-1.5 cursor-pointer shadow-sm"
                            >
                              <Play className={`w-3.5 h-3.5 ${cloudTicking ? "animate-pulse" : ""}`} />
                              {cloudTicking ? "Executing..." : "Execute Split Now"}
                            </TactileButton>
                            <TactileSwitch
                              checked={portfolioSplit.enabled}
                              onChange={(on) => updatePortfolioSplit({ enabled: on })}
                              size="md"
                              color="emerald"
                            />
                          </div>
                        </div>

                        {/* Compact Parameter Controls + Live Risk Pool Utilization */}
                        <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-1">
                          <div className="rounded-xl p-3 bg-[var(--surface-muted)]/70 border border-[var(--border-subtle)]">
                            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block">
                              Shared Risk Pool (%)
                            </label>
                            <div className="flex items-center gap-2 mt-1">
                              <input
                                type="number"
                                min={0.5}
                                max={10}
                                step={0.5}
                                value={portfolioSplit.totalRiskPct}
                                onChange={(e) =>
                                  updatePortfolioSplit({
                                    totalRiskPct: Number(e.target.value) || 3,
                                  }, false)
                                }
                                onBlur={() => updatePortfolioSplit({}, true)}
                                className="w-20 h-8 px-2 rounded-lg text-sm font-mono font-bold bg-[var(--surface-elevated)] border border-[var(--border-subtle)]"
                              />
                              <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                {fmtUsd(totalPoolUsd)}
                              </span>
                            </div>
                          </div>

                          <div className="rounded-xl p-3 bg-[var(--surface-muted)]/70 border border-[var(--border-subtle)]">
                            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block">
                              Profit Capture (% of Peak TP)
                            </label>
                            <div className="flex items-center gap-2 mt-1">
                              <input
                                type="number"
                                min={5}
                                max={95}
                                step={5}
                                value={portfolioSplit.earlyProfitCapturePct}
                                onChange={(e) =>
                                  updatePortfolioSplit({
                                    earlyProfitCapturePct: Number(e.target.value) || 30,
                                  }, false)
                                }
                                onBlur={() => updatePortfolioSplit({}, true)}
                                className="w-20 h-8 px-2 rounded-lg text-sm font-mono font-bold bg-[var(--surface-elevated)] border border-[var(--border-subtle)]"
                              />
                              <span className="text-[11px] text-[var(--text-muted)]">
                                Auto-close in profit
                              </span>
                            </div>
                          </div>

                          <div className="rounded-xl p-3 bg-[var(--surface-muted)]/70 border border-[var(--border-subtle)]">
                            <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block">
                              Max Split Instruments
                            </label>
                            <div className="flex items-center gap-2 mt-1">
                              <input
                                type="number"
                                min={2}
                                max={12}
                                step={1}
                                value={portfolioSplit.maxConcurrentSplits}
                                onChange={(e) =>
                                  updatePortfolioSplit({
                                    maxConcurrentSplits: Number(e.target.value) || 6,
                                  }, false)
                                }
                                onBlur={() => updatePortfolioSplit({}, true)}
                                className="w-20 h-8 px-2 rounded-lg text-sm font-mono font-bold bg-[var(--surface-elevated)] border border-[var(--border-subtle)]"
                              />
                              <span className="text-[11px] text-[var(--text-muted)]">
                                {openPositions.length}/{portfolioSplit.maxConcurrentSplits} open
                              </span>
                            </div>
                          </div>

                          <div className="rounded-xl p-3 bg-[var(--surface-muted)]/70 border border-[var(--border-subtle)] flex flex-col justify-between">
                            <div className="flex items-center justify-between text-[10px] uppercase font-semibold text-[var(--text-subtle)]">
                              <span>Active Pool Used</span>
                              <span className="font-mono text-[var(--text-primary)]">
                                {fmtUsd(usedRiskUsd)} / {fmtUsd(totalPoolUsd)}
                              </span>
                            </div>
                            <div className="w-full h-2 rounded-full bg-slate-500/15 overflow-hidden mt-2">
                              <div
                                className="h-full rounded-full bg-emerald-500 transition-all duration-300"
                                style={{ width: `${usedRiskPct}%` }}
                              />
                            </div>
                            <div className="text-[10px] text-[var(--text-muted)] mt-1">
                              Remaining: {fmtUsd(Math.max(0, totalPoolUsd - usedRiskUsd))}
                            </div>
                          </div>
                        </div>

                        {/* Live Bot / AI Peak-Profit Progress Monitor across Open Positions */}
                        {portfolioSplit.enabled && posEvals.length > 0 && (
                          <div className="pt-2 border-t border-[var(--border-subtle)]">
                            <div className="flex items-center justify-between mb-2">
                              <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                                Live Peak-Profit Capture Monitor ({portfolioSplit.earlyProfitCapturePct}% Auto-Close Threshold)
                              </span>
                              <span className="text-[10px] text-[var(--text-subtle)]">
                                Monitored every 60s in app &amp; 24/7 in cloud
                              </span>
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                              {posEvals.map(({ pos, ev }) => {
                                const capPct = Math.max(1, portfolioSplit.earlyProfitCapturePct);
                                const barFill = Math.min(
                                  100,
                                  Math.max(0, (ev.peakProgressPct / capPct) * 100)
                                );
                                const feeMarkerLeft =
                                  ev.feeBreakevenPct > 0 && ev.feeBreakevenPct < capPct
                                    ? Math.min(96, Math.max(4, (ev.feeBreakevenPct / capPct) * 100))
                                    : null;
                                const posKeyBase = pos.id || `${pos.symbol}-${pos.side}`;
                                const beBusy = posActionKey === `be:${posKeyBase}`;
                                const closeBusy = posActionKey === `close:${posKeyBase}`;
                                const isLong = pos.side === "BUY";
                                const canMoveBe = isLong
                                  ? pos.markPrice > pos.entryPrice
                                  : pos.markPrice < pos.entryPrice;
                                return (
                                  <div
                                    key={`${posKeyBase}`}
                                    className="rounded-xl px-3 py-2.5 bg-[var(--surface-elevated)]/80 border border-[var(--border-subtle)] flex flex-col justify-between gap-1.5"
                                  >
                                    <div>
                                      <div className="flex items-center justify-between text-xs">
                                        <span className="font-mono font-bold flex items-center gap-1.5">
                                          {ev.symbol}
                                          <span
                                            className={`text-[9px] px-1.5 py-0.2 rounded font-semibold ${
                                              ev.side === "BUY"
                                                ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                                                : "bg-rose-500/12 text-rose-600 dark:text-rose-400"
                                            }`}
                                          >
                                            {ev.side}
                                          </span>
                                        </span>
                                        <span
                                          className={`font-mono font-semibold text-[11px] ${
                                            ev.shouldCaptureProfit
                                              ? "text-emerald-600 dark:text-emerald-400"
                                              : ev.peakProgressPct > 0
                                              ? "text-blue-600 dark:text-sky-400"
                                              : "text-[var(--text-muted)]"
                                          }`}
                                        >
                                          {ev.peakProgressPct > 0 ? `${ev.peakProgressPct.toFixed(1)}%` : "0.0%"} / {portfolioSplit.earlyProfitCapturePct}%
                                        </span>
                                      </div>
                                      <div className="relative w-full h-1.5 rounded-full bg-slate-500/15 overflow-hidden mt-1.5">
                                        <div
                                          className={`h-full rounded-full transition-all duration-300 ${
                                            ev.shouldCaptureProfit ? "bg-emerald-500" : "bg-blue-500"
                                          }`}
                                          style={{ width: `${barFill}%` }}
                                        />
                                        {feeMarkerLeft !== null && (
                                          <div
                                            title={`Fee-Breakeven threshold: ${ev.feeBreakevenPct.toFixed(1)}% of TP`}
                                            className="absolute top-0 bottom-0 w-0.5 bg-amber-400"
                                            style={{ left: `${feeMarkerLeft}%` }}
                                          />
                                        )}
                                      </div>
                                      <div className="flex items-center justify-between text-[10px] text-[var(--text-subtle)] mt-1">
                                        <span
                                          className="font-mono text-amber-600 dark:text-amber-400 font-semibold"
                                          title={`Minimum % of TP needed to clear broker fees/spread (BE @ ${ev.feeBreakevenPrice.toFixed(4)})`}
                                        >
                                          Fee-BE {ev.feeBreakevenPct.toFixed(1)}%
                                        </span>
                                        <span
                                          className={`font-mono font-semibold ${
                                            ev.unrealisedPnl >= 0
                                              ? "text-emerald-600 dark:text-emerald-400"
                                              : "text-rose-600 dark:text-rose-400"
                                          }`}
                                        >
                                          {ev.unrealisedPnl >= 0 ? "+" : ""}
                                          {fmtUsd(ev.unrealisedPnl)}
                                        </span>
                                      </div>
                                    </div>
                                    <div className="flex items-center gap-1.5 pt-1 border-t border-[var(--border-subtle)]/70">
                                      <TactileButton
                                        onClick={() => moveBreakeven(pos)}
                                        disabled={beBusy || closeBusy || !canMoveBe}
                                        data-tip={
                                          canMoveBe
                                            ? "Move Stop Loss to Fee-Safe Break Even now before hitting the target %"
                                            : "Available once trade moves into profit past entry"
                                        }
                                        className="flex-1 h-6 px-2 rounded-lg glass-pill text-[10px] font-semibold text-blue-600 dark:text-sky-300 disabled:opacity-40 cursor-pointer"
                                      >
                                        {beBusy ? "Moving..." : "Break Even"}
                                      </TactileButton>
                                      <TactileButton
                                        onClick={() => closePosition(pos)}
                                        disabled={closeBusy || beBusy}
                                        data-tip="Close this trade immediately at market before waiting for the target %"
                                        className="flex-1 h-6 px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 text-[10px] font-semibold disabled:opacity-40 cursor-pointer"
                                      >
                                        {closeBusy ? "Closing..." : "Close"}
                                      </TactileButton>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Optional Bot Trading Limits Quick Control Strip (All OFF / Unlimited by default) */}
                  {(() => {
                    const anyOn =
                      botLimits.enforceMaxDailyTrades ||
                      botLimits.enforceConsecutiveLossPause ||
                      botLimits.enforceMaxOpenPositions ||
                      botLimits.enforceCorrelationGuard;
                    return (
                      <div className="glass-panel rounded-2xl px-4 py-3.5 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-2.5">
                          <span className="text-xs font-bold">Bot Trading Limits</span>
                          <span
                            className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                              anyOn
                                ? "bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300"
                                : "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                            }`}
                          >
                            {anyOn ? "Custom Caps Active" : "Unlimited · All Caps OFF"}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() =>
                              updateBotLimits({ enforceMaxDailyTrades: !botLimits.enforceMaxDailyTrades })
                            }
                            data-tip="Toggle maximum bot trades per day cap on or off"
                            className={`h-7 px-2.5 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                              botLimits.enforceMaxDailyTrades
                                ? "bg-amber-500/15 border-amber-500/35 text-amber-700 dark:text-amber-300"
                                : "glass-pill text-[var(--text-muted)]"
                            }`}
                          >
                            Daily Limit: {botLimits.enforceMaxDailyTrades ? `${settings.max_daily_trades}/day` : "OFF"}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              updateBotLimits({
                                enforceConsecutiveLossPause: !botLimits.enforceConsecutiveLossPause,
                              })
                            }
                            data-tip="Toggle pause after consecutive losses on or off"
                            className={`h-7 px-2.5 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                              botLimits.enforceConsecutiveLossPause
                                ? "bg-amber-500/15 border-amber-500/35 text-amber-700 dark:text-amber-300"
                                : "glass-pill text-[var(--text-muted)]"
                            }`}
                          >
                            Loss Pause: {botLimits.enforceConsecutiveLossPause ? `${settings.consecutive_loss_pause}` : "OFF"}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              updateBotLimits({
                                enforceMaxOpenPositions: !botLimits.enforceMaxOpenPositions,
                              })
                            }
                            data-tip="Toggle maximum concurrent open positions cap on or off"
                            className={`h-7 px-2.5 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                              botLimits.enforceMaxOpenPositions
                                ? "bg-amber-500/15 border-amber-500/35 text-amber-700 dark:text-amber-300"
                                : "glass-pill text-[var(--text-muted)]"
                            }`}
                          >
                            Max Open: {botLimits.enforceMaxOpenPositions ? `${settings.max_open_positions}` : "OFF"}
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              updateBotLimits({
                                enforceCorrelationGuard: !botLimits.enforceCorrelationGuard,
                              })
                            }
                            data-tip="Toggle correlated pair & currency-leg cap on or off"
                            className={`h-7 px-2.5 rounded-lg text-[11px] font-medium border transition cursor-pointer ${
                              botLimits.enforceCorrelationGuard
                                ? "bg-amber-500/15 border-amber-500/35 text-amber-700 dark:text-amber-300"
                                : "glass-pill text-[var(--text-muted)]"
                            }`}
                          >
                            Correlation: {botLimits.enforceCorrelationGuard ? "ON" : "OFF"}
                          </button>

                          <div className="pl-2 ml-1 border-l border-[var(--border)] flex items-center gap-1.5">
                            <span className="text-[11px] font-semibold text-[var(--text-muted)]">All</span>
                            <TactileSwitch
                              checked={anyOn}
                              onChange={(on) =>
                                updateBotLimits({
                                  enforceMaxDailyTrades: on,
                                  enforceConsecutiveLossPause: on,
                                  enforceMaxOpenPositions: on,
                                  enforceCorrelationGuard: on,
                                })
                              }
                              size="sm"
                              color="amber"
                            />
                          </div>
                        </div>
                      </div>
                    );
                  })()}

                  {/* Unified AI Brain Banner linking all 9 Open-Source AI Models to these Trading Bots */}
                  {(() => {
                    const totalApex = apexRegistry?.models?.length ?? 9;
                    const activeApex = Object.values(apexModelToggles).filter(Boolean).length;
                    return (
                      <section className="glass-panel rounded-2xl p-4 sm:p-5 border border-violet-500/25 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-sm font-bold flex items-center gap-2">
                              <Sparkles className="w-4 h-4 text-violet-500 shrink-0" />
                              Active AI Brain: {activeApex}/{totalApex} Open-Source AI Bot Models
                            </h3>
                            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-violet-500/12 border border-violet-500/30 text-violet-700 dark:text-violet-300">
                              1H + 4H Consensus Gate
                            </span>
                            <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/12 border border-blue-500/30 text-blue-700 dark:text-sky-300">
                              All Brokerages Unified
                            </span>
                          </div>
                          <p className="text-xs text-[var(--text-muted)]">
                            These {totalApex} open-source AI models actively filter, debate, and FinRL-size every trade placed by your 4 execution desks below across every connected brokerage.
                          </p>
                          <div className="flex flex-wrap gap-1.5 pt-1">
                            {(apexRegistry?.models || []).map((m) => {
                              const on = apexModelToggles[m.id] ?? true;
                              return (
                                <span
                                  key={m.id}
                                  className={`text-[10px] font-semibold px-2 py-0.5 rounded-md border ${
                                    on
                                      ? "bg-emerald-500/10 border-emerald-500/25 text-emerald-700 dark:text-emerald-300"
                                      : "bg-black/[0.04] dark:bg-white/[0.05] border-[var(--border)] text-[var(--text-subtle)] line-through"
                                  }`}
                                >
                                  {m.displayName.replace("DashPredy ", "")}
                                </span>
                              );
                            })}
                          </div>
                        </div>

                        <TactileButton
                          onClick={() => setBotsTab("council")}
                          className="shrink-0 h-9 px-3.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-sm"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          Manage AI Models →
                        </TactileButton>
                      </section>
                    );
                  })()}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {bots.map((bot) => {
                    const effective =
                      bot.dispatchMode === "inherit"
                        ? settings.bot_submission_mode
                        : bot.dispatchMode;
                    const activeApexCount = Object.values(apexModelToggles).filter(Boolean).length;
                    const totalApexCount = apexRegistry?.models?.length ?? 9;
                    return (
                      <motion.div
                        key={bot.id}
                        whileHover={{ y: -2 }}
                        transition={{ duration: 0.18 }}
                        className="glass-panel rounded-2xl p-5 flex flex-col justify-between gap-4"
                      >
                        <div className="space-y-4">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <h3 className="text-sm font-bold">{bot.name}</h3>
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-violet-500/12 border border-violet-500/25 text-violet-700 dark:text-violet-300">
                                  AI Brain · {activeApexCount}/{totalApexCount} Models
                                </span>
                              </div>
                              <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
                                {bot.subtitle}
                              </p>
                            </div>
                            <TactileSwitch
                              checked={bot.state === "active"}
                              onChange={(on) =>
                                updateBotConfig(bot.id, { state: on ? "active" : "paused" })
                              }
                              size="sm"
                              color="emerald"
                            />
                          </div>

                          <div className="space-y-3">
                            <div>
                              <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1.5">
                                Run State
                              </label>
                              <SegmentedControl
                                value={bot.state}
                                onChange={(st) => updateBotConfig(bot.id, { state: st as BotState })}
                                options={[
                                  { value: "active", label: "Active", dotColor: "bg-emerald-500" },
                                  { value: "monitor", label: "Monitor", dotColor: "bg-amber-400" },
                                  { value: "paused", label: "Paused", dotColor: "bg-slate-400" },
                                ]}
                                fullWidth
                                size="xs"
                              />
                            </div>

                            <div>
                              <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1.5">
                                Entry Mode
                              </label>
                              <PremiumSelect
                                value={bot.dispatchMode}
                                onChange={(val) =>
                                  updateBotConfig(bot.id, {
                                    dispatchMode: val as BotDispatchMode,
                                  })
                                }
                                options={[
                                  {
                                    value: "inherit",
                                    label: `Follow Global (${globalModeLabel})`,
                                    subtitle: "Stays synced with Global Settings automatically",
                                    badge: "GLOBAL",
                                    badgeTone: effective === "auto" ? "emerald" : "blue",
                                    dotColor:
                                      effective === "auto"
                                        ? "bg-emerald-500"
                                        : effective === "notify_only"
                                        ? "bg-slate-400"
                                        : "bg-amber-400",
                                  },
                                  {
                                    value: "auto",
                                    label: "Auto-Trade",
                                    subtitle: "Override: execute signals immediately",
                                    badge: "OVERRIDE",
                                    badgeTone: "emerald",
                                    dotColor: "bg-emerald-500",
                                  },
                                  {
                                    value: "approve",
                                    label: "Ask Permission",
                                    subtitle: "Override: queue for confirmation",
                                    badge: "OVERRIDE",
                                    badgeTone: "amber",
                                    dotColor: "bg-amber-400",
                                  },
                                  {
                                    value: "notify_only",
                                    label: "Alerts Only",
                                    subtitle: "Override: notify without ordering",
                                    badge: "OVERRIDE",
                                    badgeTone: "neutral",
                                    dotColor: "bg-slate-400",
                                  },
                                ]}
                                searchable={false}
                                size="sm"
                                className="w-full"
                              />
                            </div>
                          </div>
                        </div>
                      </motion.div>
                    );
                  })}
                  </div>
                </div>
              )}

              {/* SUB-TAB A2: BOT OPEN ORDERS (Live Open Positions Created by Trading Bots on Active Broker) */}
              {botsTab === "open_orders" && (() => {
                const botPositions = (broker?.positions || []).filter(
                  (p) => p.origin === "TRADING_BOT" || p.origin === "AI"
                );
                const botFloatingPnl = botPositions.reduce(
                  (acc, p) => acc + (p.unrealisedPnl || 0),
                  0
                );
                const brokerClean = isConnected
                  ? formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)
                  : "No active broker";
                return (
                  <section className="glass-panel rounded-2xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold flex items-center gap-2">
                          <Bot className="w-4 h-4 text-blue-500" />
                          Bot Open Orders ({botPositions.length})
                          <span className="text-[11px] font-mono font-medium px-2 py-0.5 rounded-lg bg-blue-500/10 border border-blue-500/20 text-blue-700 dark:text-sky-300">
                            {brokerClean}
                          </span>
                        </h3>
                        <p className="text-xs text-[var(--text-muted)] mt-0.5">
                          Live open positions automatically opened by your Trading Bots on {brokerClean}.
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span
                          className={`text-xs font-mono font-bold ${
                            botFloatingPnl >= 0
                              ? "text-emerald-600 dark:text-emerald-400"
                              : "text-rose-600 dark:text-rose-400"
                          }`}
                        >
                          Bot Floating P&amp;L: {botFloatingPnl >= 0 ? "+" : "-"}$
                          {Math.abs(botFloatingPnl).toFixed(2)}
                        </span>
                        <TactileButton
                          onClick={() => syncBroker(false)}
                          className="text-xs font-semibold text-blue-600 dark:text-sky-400 cursor-pointer inline-flex items-center gap-1"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
                          Refresh
                        </TactileButton>
                      </div>
                    </div>

                    <div className="overflow-x-auto">
                      <table className="w-full text-xs font-mono tabular-nums">
                        <thead className="text-[10px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)] whitespace-nowrap">
                          <tr>
                            <th className="text-left px-4 py-3 font-sans">Symbol / Strategy</th>
                            <th className="text-left px-2.5 py-3 font-sans">Side</th>
                            <th className="text-right px-2.5 py-3 font-sans">Qty</th>
                            <th className="text-right px-2.5 py-3 font-sans">Entry</th>
                            <th className="text-right px-2.5 py-3 font-sans">Live Mark</th>
                            <th className="text-right px-2.5 py-3 font-sans">SL / TP</th>
                            <th className="text-right px-2.5 py-3 font-sans">Fee-BE</th>
                            <th className="text-right px-2.5 py-3 font-sans">TP Progress</th>
                            <th className="text-right px-2.5 py-3 font-sans">Net P&amp;L</th>
                            <th className="text-right px-4 py-3 font-sans">Actions</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-[var(--border)]">
                          {botPositions.length === 0 ? (
                            <tr>
                              <td
                                colSpan={10}
                                className="px-5 py-10 text-center font-sans text-xs text-[var(--text-muted)]"
                              >
                                No live bot-opened positions currently open on {brokerClean}.
                              </td>
                            </tr>
                          ) : (
                            botPositions.map((p, idx) => {
                              const ev = evaluatePeakProfitCapture(
                                p,
                                portfolioSplit,
                                p.savedTpPrice || null,
                                settings.default_rr || 2.5
                              );
                              return (
                                <tr
                                  key={p.id || `${p.symbol}-${p.side}-${p.entryPrice}-${idx}`}
                                  className="hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                                >
                                  <td className="px-4 py-3">
                                    <div className="font-bold">{p.symbol}</div>
                                    <div className="text-[10px] font-sans text-[var(--text-muted)] truncate max-w-[140px]">
                                      {p.strategyName || "Trading Bot"}
                                    </div>
                                  </td>
                                  <td className="px-2.5 py-3">
                                    <span
                                      className={`font-bold ${
                                        p.side === "BUY"
                                          ? "text-emerald-600 dark:text-emerald-400"
                                          : "text-rose-600 dark:text-rose-400"
                                      }`}
                                    >
                                      {p.side}
                                    </span>
                                  </td>
                                  <td className="px-2.5 py-3 text-right whitespace-nowrap">{p.size}</td>
                                  <td className="px-2.5 py-3 text-right whitespace-nowrap">{p.entryPrice}</td>
                                  <td className="px-2.5 py-3 text-right whitespace-nowrap">{p.markPrice}</td>
                                  <td className="px-2.5 py-3 text-right text-[11px] whitespace-nowrap">
                                    <span className="text-rose-500">{p.stopLoss || "—"}</span>
                                    <span className="text-[var(--text-subtle)]"> / </span>
                                    <span className="text-emerald-500">{p.takeProfit || "—"}</span>
                                  </td>
                                  <td className="px-2.5 py-3 text-right text-[11px] whitespace-nowrap">
                                    <div className="font-semibold text-amber-600 dark:text-amber-400">
                                      {ev.feeBreakevenPct.toFixed(1)}%
                                    </div>
                                    <div className="text-[10px] text-[var(--text-subtle)]">
                                      @ {ev.feeBreakevenPrice > 100 ? ev.feeBreakevenPrice.toFixed(2) : ev.feeBreakevenPrice.toFixed(4)}
                                    </div>
                                  </td>
                                  <td className="px-2.5 py-3 text-right text-[11px] whitespace-nowrap">
                                    <div
                                      className={
                                        ev.peakProgressPct >= portfolioSplit.earlyProfitCapturePct
                                          ? "text-emerald-600 dark:text-emerald-400 font-bold"
                                          : "text-[var(--text-muted)]"
                                      }
                                    >
                                      {ev.peakProgressPct > 0 ? `${ev.peakProgressPct.toFixed(1)}%` : "0.0%"} / {portfolioSplit.earlyProfitCapturePct}%
                                    </div>
                                  </td>
                                  <td
                                    className={`px-2.5 py-3 text-right font-bold whitespace-nowrap ${
                                      p.unrealisedPnl >= 0
                                        ? "text-emerald-600 dark:text-emerald-400"
                                        : "text-rose-600 dark:text-rose-400"
                                    }`}
                                  >
                                    {p.unrealisedPnl >= 0 ? "+" : "-"}$
                                    {Math.abs(p.unrealisedPnl).toFixed(2)}
                                  </td>
                                  <td className="px-4 py-3 text-right whitespace-nowrap">
                                    <div className="inline-flex items-center gap-1 font-sans">
                                      <TactileButton
                                        onClick={() => moveBreakeven(p)}
                                        className="h-7 px-2 rounded-lg glass-pill text-[11px] font-semibold cursor-pointer"
                                      >
                                        BE
                                      </TactileButton>
                                      <TactileButton
                                        onClick={() => closePosition(p)}
                                        className="h-7 px-2 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-300 text-[11px] font-semibold cursor-pointer"
                                      >
                                        Close
                                      </TactileButton>
                                    </div>
                                  </td>
                                </tr>
                              );
                            })
                          )}
                        </tbody>
                      </table>
                    </div>
                  </section>
                );
              })()}

              {/* SUB-TAB B: FULL 18-STRATEGY LIBRARY (All Visible & Switchable!) */}
              {botsTab === "library" && (
                <div className="space-y-4">
                  <div className="glass-panel rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <SegmentedControl
                      value={strategyCatFilter}
                      onChange={setStrategyCatFilter}
                      options={[
                        { value: "ALL", label: `All (${STRATEGY_CATALOG.length})` },
                        { value: "Smart Money", label: "Smart Money" },
                        { value: "Breakout", label: "Breakout" },
                        { value: "Trend", label: "Trend" },
                        { value: "Mean Reversion", label: "Reversion" },
                        { value: "Momentum", label: "Momentum" },
                        { value: "Session", label: "Session" },
                      ]}
                      size="xs"
                      className="flex-wrap"
                    />

                    <div className="flex items-center gap-2">
                      <div className="relative">
                        <Search className="w-3.5 h-3.5 text-[var(--text-subtle)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                        <input
                          type="text"
                          value={strategySearch}
                          onChange={(e) => setStrategySearch(e.target.value)}
                          placeholder="Search strategies..."
                          className="h-8 pl-8 pr-3 w-48 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] text-xs outline-none focus:border-blue-500/70"
                        />
                      </div>
                      <TactileButton
                        onClick={async () => {
                          const allIds = STRATEGY_CATALOG.map((s) => s.id);
                          setEnabledStrategies(allIds);
                          await persistSettings(settings, buildBotStatesBlob(bots, feedSource, allIds));
                          toast.success(`All ${allIds.length} strategies enabled`);
                        }}
                        className="h-8 px-3 rounded-lg glass-pill text-[11px] font-semibold cursor-pointer"
                      >
                        Enable All
                      </TactileButton>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                    {filteredStrategyCards.map((strat) => {
                      const isOn = enabledStrategies.includes(strat.id);
                      return (
                        <motion.div
                          key={strat.id}
                          whileHover={{ y: -2 }}
                          className={`glass-panel rounded-2xl p-4 flex flex-col justify-between gap-3 border transition ${
                            isOn ? "border-blue-500/30" : "opacity-80"
                          }`}
                        >
                          <div className="space-y-2">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-md bg-blue-600/12 text-blue-600 dark:text-sky-300">
                                    {strat.category}
                                  </span>
                                  <span className="text-[10px] font-mono text-[var(--text-subtle)]">
                                    {strat.timeframe} · {strat.defaultRR}R
                                  </span>
                                </div>
                                <h4 className="text-sm font-bold mt-1.5">{strat.name}</h4>
                              </div>
                              <TactileSwitch
                                checked={isOn}
                                onChange={(next) => toggleStrategyActive(strat.id, next)}
                                size="sm"
                                color="emerald"
                              />
                            </div>
                            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                              {strat.summary}
                            </p>
                          </div>

                          <div className="pt-2.5 border-t border-[var(--border)] flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-[var(--text-subtle)] truncate">
                              Best: {strat.bestFor}
                            </span>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <TactileButton
                                onClick={() => {
                                  setBtStrategy(strat.id);
                                  selectNav("backtest");
                                  runBacktest(strat.id);
                                }}
                                className="px-2.5 py-1 rounded-lg glass-pill text-[11px] font-semibold hover:border-blue-500/40 cursor-pointer"
                              >
                                Backtest
                              </TactileButton>
                              <TactileButton
                                onClick={() => {
                                  setWatchlistStrategyFilter(strat.id);
                                  selectNav("watchlist");
                                }}
                                className="px-2.5 py-1 rounded-lg bg-blue-600/12 text-blue-600 dark:text-sky-300 text-[11px] font-semibold cursor-pointer"
                              >
                                Scan Live
                              </TactileButton>
                            </div>
                          </div>
                        </motion.div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* SUB-TAB C: VISUAL STRATEGY RULE BUILDER (Clearly wired to AI Engine!) */}
              {botsTab === "builder" && (
                <div className="space-y-5">
                  <section className="glass-panel rounded-2xl p-6 space-y-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-bold flex items-center gap-2">
                          <Plus className="w-4 h-4 text-blue-500" />
                          Build a Custom Strategy Rule
                        </h3>
                        <p className="text-xs text-[var(--text-muted)] mt-1 max-w-2xl">
                          <strong>How this connects to the AI Engine:</strong> When you save a rule below, it is stored in your account and evaluated live by the DashPredy AI Scanner on every candle close — right alongside the 18 built-in strategies. Matching setups appear in <strong>Watchlist &amp; Signals</strong> and follow your selected execution mode.
                        </p>
                      </div>
                    </div>

                    <form onSubmit={createCustomStrategy} className="space-y-4">
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                        <div>
                          <label className="text-[11px] font-semibold block mb-1.5">1. Rule Name</label>
                          <input
                            required
                            value={csName}
                            onChange={(e) => setCsName(e.target.value)}
                            placeholder="e.g. London Gold Sweep Sniper"
                            className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] focus:border-blue-500/70 outline-none px-3 text-xs"
                          />
                        </div>

                        <div>
                          <label className="text-[11px] font-semibold block mb-1.5">
                            2. Base Strategy Playbook
                          </label>
                          <PremiumSelect
                            value={csBaseEngine}
                            onChange={setCsBaseEngine}
                            options={STRATEGY_CATALOG.map((s) => ({
                              value: s.id,
                              label: s.name,
                              subtitle: s.summary,
                              group: s.category,
                              badge: s.timeframe,
                            }))}
                            searchable
                            searchPlaceholder="Pick base strategy..."
                            size="md"
                            className="w-full"
                          />
                        </div>

                        <div>
                          <label className="text-[11px] font-semibold block mb-1.5">
                            3. Execution Mode
                          </label>
                          <PremiumSelect
                            value={csMode}
                            onChange={(v) => setCsMode(v as BotDispatchMode)}
                            options={[
                              {
                                value: "inherit",
                                label: `Follow Global (${globalModeLabel})`,
                                badge: "GLOBAL",
                                badgeTone: "blue",
                              },
                              { value: "auto", label: "Auto-Trade", badge: "AUTO", badgeTone: "emerald" },
                              { value: "approve", label: "Ask Permission", badge: "ASK", badgeTone: "amber" },
                              { value: "notify_only", label: "Alerts Only", badge: "ALERT" },
                            ]}
                            searchable={false}
                            size="md"
                            className="w-full"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                        <div>
                          <label className="text-[11px] font-semibold block mb-1.5">4. Timeframe</label>
                          <SegmentedControl
                            value={csTf}
                            onChange={setCsTf}
                            options={[
                              { value: "5m", label: "5m" },
                              { value: "15m", label: "15m" },
                              { value: "1h", label: "1h" },
                              { value: "4h", label: "4h" },
                            ]}
                            fullWidth
                            size="sm"
                          />
                        </div>

                        <div>
                          <label className="text-[11px] font-semibold block mb-1.5">5. Trend Filter</label>
                          <PremiumSelect
                            value={csTrendFilter}
                            onChange={(v) => setCsTrendFilter(v as typeof csTrendFilter)}
                            options={[
                              { value: "ema_20_50", label: "EMA 20 / 50 Aligned" },
                              { value: "htf_4h_bias", label: "4H Higher-TF Bias" },
                              { value: "none", label: "Allow Counter-Trend" },
                            ]}
                            searchable={false}
                            size="sm"
                            className="w-full"
                          />
                        </div>

                        <div>
                          <label className="text-[11px] font-semibold block mb-1.5">6. Session Window</label>
                          <PremiumSelect
                            value={csSessionFilter}
                            onChange={(v) => setCsSessionFilter(v as typeof csSessionFilter)}
                            options={[
                              { value: "all", label: "All Sessions (24/7)" },
                              { value: "london_ny", label: "London & NY Killzone" },
                              { value: "asia_sweep", label: "Asia Sweep Window" },
                            ]}
                            searchable={false}
                            size="sm"
                            className="w-full"
                          />
                        </div>

                        <div className="grid grid-cols-3 gap-2">
                          <div>
                            <label className="text-[10px] font-semibold text-[var(--text-subtle)] block mb-1.5">
                              SL (×ATR)
                            </label>
                            <input
                              type="number"
                              step="0.1"
                              value={csSlAtr}
                              onChange={(e) => setCsSlAtr(e.target.value)}
                              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-semibold text-[var(--text-subtle)] block mb-1.5">
                              TP (R:R)
                            </label>
                            <input
                              type="number"
                              step="0.1"
                              value={csRR}
                              onChange={(e) => setCsRR(e.target.value)}
                              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono"
                            />
                          </div>
                          <div>
                            <label className="text-[10px] font-semibold text-[var(--text-subtle)] block mb-1.5">
                              AI Min %
                            </label>
                            <input
                              type="number"
                              value={csMinConf}
                              onChange={(e) => setCsMinConf(e.target.value)}
                              className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-2 text-xs font-mono"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Target Markets Multi-Select Pills */}
                      <div>
                        <label className="text-[11px] font-semibold block mb-1.5">
                          7. Target Pairs ({csSymbols.length} selected)
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                          {QUICK_FAVORITES.concat(["ADAUSDT", "AVAXUSDT", "LINKUSDT", "USDJPY", "US30"]).map((sym) => {
                            const selected = csSymbols.includes(sym);
                            return (
                              <button
                                key={sym}
                                type="button"
                                onClick={() =>
                                  setCsSymbols((prev) =>
                                    selected ? prev.filter((s) => s !== sym) : [...prev, sym]
                                  )
                                }
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-mono font-semibold border transition active:scale-95 cursor-pointer ${
                                  selected
                                    ? "bg-blue-600 text-white border-blue-600"
                                    : "bg-[var(--input-bg)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                              >
                                {selected && <Check className="w-3 h-3 inline mr-1" />}
                                {sym}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <label className="text-[11px] font-semibold block mb-1.5">
                          8. Extra Notes / Context (Optional)
                        </label>
                        <input
                          value={csNotes}
                          onChange={(e) => setCsNotes(e.target.value)}
                          placeholder="Optional: e.g. Avoid entering right before CPI news or when RSI > 70"
                          className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
                        />
                      </div>

                      {/* Live Plain-English Engine Preview */}
                      <div className="rounded-xl bg-blue-600/8 border border-blue-500/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="text-xs space-y-0.5">
                          <div className="font-bold text-blue-600 dark:text-sky-400">
                            Live AI Engine Preview
                          </div>
                          <div className="text-[var(--text-muted)]">
                            On every <strong>{csTf}</strong> candle close across{" "}
                            <strong>{csSymbols.length ? csSymbols.join(", ") : "all pairs"}</strong>, run{" "}
                            <strong>{selectedPlaybook.name}</strong> ({csTrendFilter === "ema_20_50" ? "EMA 20/50 trend" : csTrendFilter === "htf_4h_bias" ? "4H bias" : "any direction"}), require AI confidence{" "}
                            <strong>≥{csMinConf}%</strong>, set SL at <strong>{csSlAtr}×ATR</strong> and TP at{" "}
                            <strong>{csRR}R</strong>, and route via{" "}
                            <strong>
                              {csMode === "inherit" ? `Follow Global (${globalModeLabel})` : csMode}
                            </strong>
                            .
                          </div>
                        </div>

                        <TactileButton
                          type="submit"
                          disabled={compilingRule}
                          className="h-10 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer shrink-0 shadow-md shadow-blue-600/25"
                        >
                          {compilingRule ? "Activating..." : "Save & Activate Rule"}
                        </TactileButton>
                      </div>
                    </form>
                  </section>

                  {/* Saved Custom Rules List */}
                  <section className="glass-panel rounded-2xl overflow-hidden">
                    <div className="px-5 py-3.5 border-b border-[var(--border)] flex items-center justify-between">
                      <h3 className="text-sm font-bold">
                        Your Saved Strategy Rules ({customStrategies.length})
                      </h3>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        Active rules run automatically inside Watchlist &amp; Signals
                      </span>
                    </div>
                    {customStrategies.length === 0 ? (
                      <div className="p-6 text-xs text-[var(--text-muted)]">
                        No custom rules created yet. Build one above to add your own rule directly into the AI Scanner.
                      </div>
                    ) : (
                      <div className="divide-y divide-[var(--border)]">
                        {customStrategies.map((cs) => (
                          <div
                            key={cs.id}
                            className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                          >
                            <div className="space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-sm">{cs.name}</span>
                                <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-black/[0.05] dark:bg-white/[0.06]">
                                  {cs.timeframe}
                                </span>
                                <span className="text-[11px] font-mono text-[var(--text-muted)]">
                                  {(cs.symbols || []).join(", ")}
                                </span>
                              </div>
                              <p className="text-xs text-[var(--text-muted)]">
                                {cs.rule_spec?.humanSummary || cs.description_prompt}
                              </p>
                            </div>

                            <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                              <PremiumSelect
                                value={cs.dispatch_mode || "inherit"}
                                onChange={(val) =>
                                  updateCustomStrategyMode(cs.id, val as BotDispatchMode)
                                }
                                options={[
                                  { value: "inherit", label: `Global (${globalModeLabel})`, badge: "GLOBAL", badgeTone: "blue" },
                                  { value: "auto", label: "Auto-Trade", badge: "AUTO", badgeTone: "emerald" },
                                  { value: "approve", label: "Ask Permission", badge: "ASK", badgeTone: "amber" },
                                  { value: "notify_only", label: "Alerts Only" },
                                ]}
                                searchable={false}
                                size="xs"
                                align="right"
                              />
                              <TactileSwitch
                                checked={cs.is_active}
                                onChange={(next) => toggleCustomStrategy(cs.id, next)}
                                label={cs.is_active ? "Active" : "Paused"}
                                size="sm"
                                color="emerald"
                              />
                              <button
                                type="button"
                                onClick={() => deleteCustomStrategy(cs.id)}
                                className="p-1.5 rounded-lg text-[var(--text-subtle)] hover:text-rose-500 hover:bg-rose-500/10 transition cursor-pointer"
                                title="Delete rule"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </div>
              )}

              {/* SUB-TAB D: APEX OPEN-SOURCE AI BOT MODELS (9 Unified Models across All Brokerages) */}
              {botsTab === "council" && (
                <div className="space-y-5">
                  <section className="glass-panel rounded-2xl p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="text-sm font-bold flex items-center gap-2">
                          <Sparkles className="w-4 h-4 text-violet-500" />
                          DashPredy Open-Source AI Bot Models ({apexRegistry?.models?.length ?? 9})
                        </h3>
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300">
                          {Object.values(apexModelToggles).filter(Boolean).length} /{" "}
                          {apexRegistry?.models?.length ?? 9} Active
                        </span>
                        <span className="text-[11px] font-semibold px-2.5 py-0.5 rounded-full bg-blue-500/12 border border-blue-500/30 text-blue-700 dark:text-sky-300">
                          Peak Capture: Decoupled
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-muted)] max-w-3xl">
                        4-stage open-source AI brain (Market Hygiene → Alpha Ensemble → Multi-Agent Risk Desk → FinRL Policy Sizer) powering every Trading Bot across all connected brokerages from your single unified account.
                      </p>
                    </div>
                  </section>

                  {!apexRegistry ? (
                    <section className="glass-panel rounded-2xl p-8 text-center text-xs text-[var(--text-muted)]">
                      Loading Apex AI Model Registry...
                    </section>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
                      {apexRegistry.models.map((m) => {
                        const enabled = apexModelToggles[m.id] ?? true;
                        const hasOosAuc = (m.metrics?.oosAuc ?? 0) > 0;
                        const hasPf = (m.metrics?.profitFactor ?? 0) > 0;
                        const hasWr = (m.metrics?.winRatePct ?? 0) > 0;
                        return (
                          <motion.div
                            key={m.id}
                            whileHover={{ y: -2 }}
                            className={`glass-panel rounded-2xl p-4 flex flex-col justify-between gap-3 border transition ${
                              enabled
                                ? "border-violet-500/25"
                                : "border-[var(--border)] opacity-75"
                            }`}
                          >
                            <div className="space-y-2.5">
                              <div className="min-w-0">
                                <h4 className="text-sm font-bold text-[var(--text-primary)] leading-snug">
                                  {m.displayName}
                                </h4>
                                <p className="text-[11px] text-[var(--text-subtle)] mt-0.5">
                                  {m.attribution}
                                </p>
                              </div>

                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-md bg-violet-500/12 text-violet-700 dark:text-violet-300 border border-violet-500/25">
                                  {m.stage}
                                </span>
                                <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md bg-black/[0.05] dark:bg-white/[0.08] text-[var(--text-muted)]">
                                  {m.license}
                                </span>
                                {hasOosAuc && (
                                  <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
                                    OOS AUC {m.metrics.oosAuc.toFixed(3)}
                                  </span>
                                )}
                                {hasPf && (
                                  <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md bg-blue-500/10 text-blue-700 dark:text-sky-300">
                                    PF {m.metrics.profitFactor.toFixed(2)}
                                  </span>
                                )}
                                {hasWr && (
                                  <span className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded-md bg-amber-500/10 text-amber-700 dark:text-amber-300">
                                    Win {m.metrics.winRatePct.toFixed(1)}%
                                  </span>
                                )}
                              </div>

                              <p className="text-xs text-[var(--text-muted)] leading-relaxed">
                                {m.role}
                              </p>
                            </div>

                            <div className="pt-2.5 border-t border-[var(--border)] flex items-center justify-between gap-2">
                              <span className="text-[10px] font-mono text-[var(--text-subtle)] truncate">
                                {m.artifact}
                              </span>
                              <TactileSwitch
                                checked={enabled}
                                onChange={(next) => toggleApexModel(m.id, next)}
                                label={enabled ? "Active" : "Paused"}
                                size="sm"
                                color="emerald"
                              />
                            </div>
                          </motion.div>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
            </AnimatedSection>
          )}

          {/* ================= 5. BACKTEST ================= */}
          {section === "backtest" && (
            <AnimatedSection sectionKey="sec-backtest" className="space-y-5">
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-7 gap-3 items-end">
                  <div className="lg:col-span-2">
                    <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1.5">
                      Market Pair (44 Instruments)
                    </label>
                    <PremiumSelect
                      value={btSymbol}
                      onChange={setBtSymbol}
                      options={marketSelectOptions}
                      searchable
                      searchPlaceholder="Search crypto, FX, metals..."
                      size="sm"
                      className="w-full"
                    />
                  </div>

                  <div className="lg:col-span-2">
                    <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1.5">
                      Strategy (All 18 Built-In)
                    </label>
                    <PremiumSelect
                      value={btStrategy}
                      onChange={setBtStrategy}
                      options={strategySelectOptions}
                      searchable
                      searchPlaceholder="Search strategies..."
                      size="sm"
                      className="w-full"
                    />
                  </div>

                  <div className="lg:col-span-2 min-w-0">
                    <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1.5">
                      Timeframe
                    </label>
                    <SegmentedControl
                      value={btTf}
                      onChange={setBtTf}
                      options={TIMEFRAMES.map((t) => ({ value: t.id, label: t.label }))}
                      fullWidth
                      size="xs"
                    />
                  </div>

                  <div>
                    <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1.5">
                      Target R:R
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={btRR}
                      onChange={(e) => setBtRR(e.target.value)}
                      className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="text-xs text-[var(--text-muted)]">Quality Filter:</span>
                    <SegmentedControl
                      value={btAiMode}
                      onChange={setBtAiMode}
                      options={[
                        { value: "a_plus", label: "Strict (76%+)" },
                        { value: "moderate", label: "Balanced (68%+)" },
                        { value: "raw", label: "All Signals" },
                      ]}
                      size="xs"
                    />
                  </div>

                  <TactileButton
                    onClick={() => runBacktest()}
                    disabled={btRunning}
                    className="h-9 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-md shadow-blue-600/25"
                  >
                    <Play className="w-3.5 h-3.5" />
                    {btRunning ? "Running Backtest..." : "Run Historical Backtest"}
                  </TactileButton>
                </div>
              </section>

              {btResult && (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-4">
                    <div className="glass-panel rounded-2xl p-4">
                      <div className="text-xs text-[var(--text-muted)]">Net Return</div>
                      <div
                        className={`text-xl font-mono font-bold mt-1 ${
                          btResult.returnPct >= 0 ? "text-emerald-500" : "text-rose-500"
                        }`}
                      >
                        {btResult.returnPct >= 0 ? "+" : ""}
                        {btResult.returnPct}%
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-subtle)]">
                        {btResult.provider} · {btResult.barsAnalyzed} bars
                      </div>
                    </div>
                    <div className="glass-panel rounded-2xl p-4">
                      <div className="text-xs text-[var(--text-muted)]">Win Rate</div>
                      <div className="text-xl font-mono font-bold mt-1">{btResult.winRatePct}%</div>
                    </div>
                    <div className="glass-panel rounded-2xl p-4">
                      <div className="text-xs text-[var(--text-muted)]">Profit Factor</div>
                      <div className="text-xl font-mono font-bold mt-1">{btResult.profitFactor}</div>
                    </div>
                    <div className="glass-panel rounded-2xl p-4">
                      <div className="text-xs text-[var(--text-muted)]">Max Drawdown</div>
                      <div className="text-xl font-mono font-bold mt-1 text-rose-500">
                        -{btResult.maxDdPct}%
                      </div>
                    </div>
                    <div className="glass-panel rounded-2xl p-4">
                      <div className="text-xs text-[var(--text-muted)]">Trades Taken</div>
                      <div className="text-xl font-mono font-bold mt-1">{btResult.tradesTaken}</div>
                    </div>
                  </div>

                  <div className="glass-panel rounded-2xl p-5">
                    <EquityChart
                      equityCurve={btResult.equityCurve}
                      drawdownCurve={btResult.drawdownCurve || []}
                      initialBalance={btResult.initialBalance || 100000}
                    />
                  </div>
                </>
              )}
            </AnimatedSection>
          )}

          {/* ================= 6. BROKERS (Multi-Broker Directory + Permissions) ================= */}
          {section === "brokers" && (
            <AnimatedSection sectionKey="sec-brokers" className="space-y-6">
              {/* Supported Broker Directory */}
              <section className="glass-panel rounded-2xl p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold">Supported Brokerages &amp; Market Feeds</h2>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Select any brokerage to connect your own encrypted keys and route signals directly through its feed.
                    </p>
                  </div>
                  <SegmentedControl
                    value={brokerCatFilter}
                    onChange={setBrokerCatFilter}
                    options={[
                      { value: "ALL", label: `All (${SUPPORTED_BROKERS.length})` },
                      { value: "Crypto Exchanges", label: "Crypto" },
                      { value: "Forex, CFD & Prop Firms", label: "Forex & Prop" },
                      { value: "Local Docker / Webhook Bridge", label: "Docker Bridge" },
                    ]}
                    size="xs"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  {SUPPORTED_BROKERS.filter(
                    (b) => brokerCatFilter === "ALL" || b.category === brokerCatFilter
                  ).map((b) => {
                    const selected = newBrokerType === b.id;
                    return (
                      <motion.button
                        key={b.id}
                        type="button"
                        whileTap={{ scale: 0.98 }}
                        onClick={() => {
                          setNewBrokerType(b.id);
                          setNewBrokerLabel(`${b.name.split(" ")[0]} ${newBrokerEnv}`);
                          setNewApiPassphrase("");
                          brokerFormRef.current?.scrollIntoView({
                            behavior: "smooth",
                            block: "center",
                          });
                        }}
                        className={`p-3.5 rounded-xl border text-left transition cursor-pointer ${
                          selected
                            ? "border-blue-500 bg-blue-600/10 shadow-sm"
                            : "border-[var(--border)] bg-black/[0.015] dark:bg-white/[0.02] hover:border-[var(--border-strong)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-bold truncate">{b.name}</span>
                          <span
                            className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded uppercase shrink-0 ${
                              b.status === "Local Docker Only"
                                ? "bg-amber-500/15 text-amber-700 dark:text-amber-300"
                                : b.status === "Live Feed + Execution"
                                ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                : "bg-blue-500/15 text-blue-600 dark:text-sky-300"
                            }`}
                          >
                            {b.status === "Local Docker Only"
                              ? "Docker"
                              : b.status === "EA Bridge Ready"
                              ? "MT4/MT5"
                              : "API"}
                          </span>
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] mt-1 truncate">
                          {b.mode}
                        </div>
                      </motion.button>
                    );
                  })}
                </div>
              </section>

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
                {/* Connect Form */}
                <section
                  ref={brokerFormRef}
                  className="lg:col-span-5 glass-panel rounded-2xl p-6 space-y-4"
                >
                  <div>
                    <h2 className="text-sm font-bold">Connect {selectedBrokerMeta.name}</h2>
                    <p className="text-xs text-[var(--text-muted)] mt-1">
                      Credentials are AES-256-GCM encrypted per user account. Use trade-only permissions with withdrawals disabled.
                    </p>
                  </div>

                  {selectedBrokerMeta.note && (
                    <div className="rounded-xl bg-amber-500/10 border border-amber-500/30 p-3 text-[11px] text-amber-800 dark:text-amber-200 flex items-start gap-2">
                      <Info className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{selectedBrokerMeta.note}</span>
                    </div>
                  )}

                  <form onSubmit={connectBrokerAccount} className="space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      <div className="min-w-0">
                        <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
                          Brokerage
                        </label>
                        <PremiumSelect
                          value={newBrokerType}
                          onChange={(val) => {
                            setNewBrokerType(val);
                          }}
                          options={brokerSelectOptions}
                          searchable
                          searchPlaceholder="Search broker..."
                          size="sm"
                          className="w-full"
                        />
                      </div>

                      <div className="min-w-0">
                        <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
                          Environment
                        </label>
                        <SegmentedControl
                          value={newBrokerEnv === "LIVE" ? "LIVE" : "DEMO"}
                          onChange={(env) => setNewBrokerEnv(env)}
                          options={[
                            { value: "DEMO", label: "Demo" },
                            { value: "LIVE", label: "Live" },
                          ]}
                          fullWidth
                          size="sm"
                        />
                      </div>
                    </div>

                    <input
                      value={newBrokerLabel}
                      onChange={(e) => setNewBrokerLabel(e.target.value)}
                      placeholder="Account label (e.g. My Funded Account)"
                      className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
                    />
                    <input
                      required
                      value={newApiKey}
                      onChange={(e) => setNewApiKey(e.target.value)}
                      placeholder={
                        selectedBrokerMeta.id === "IQ_OPTION"
                          ? "IQ Option API Token"
                          : selectedBrokerMeta.connectionType === "mt5_ea"
                          ? "MT5 Account Number / Bridge Token"
                          : selectedBrokerMeta.connectionType === "docker_bridge"
                          ? "Local Docker Bridge Token / Webhook Key"
                          : "API Key / Access Token"
                      }
                      className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                    />
                    {selectedBrokerMeta.id !== "IQ_OPTION" && (
                      <input
                        required
                        type="password"
                        value={newApiSecret}
                        onChange={(e) => setNewApiSecret(e.target.value)}
                        placeholder="API Secret"
                        className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                      />
                    )}
                    {selectedBrokerMeta.connectionType === "api_passphrase" && (
                      <input
                        required
                        type="password"
                        value={newApiPassphrase}
                        onChange={(e) => setNewApiPassphrase(e.target.value)}
                        placeholder="API Passphrase (required by OKX / Bitget / KuCoin)"
                        className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                      />
                    )}
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
                          Max Lot Cap
                        </label>
                        <input
                          type="number"
                          step="0.1"
                          value={newMaxLot}
                          onChange={(e) => setNewMaxLot(e.target.value)}
                          className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                        />
                      </div>
                      <div>
                        <label className="text-[10px] uppercase font-semibold text-[var(--text-subtle)] block mb-1">
                          Max Risk / Trade ($)
                        </label>
                        <input
                          type="number"
                          step="50"
                          value={newMaxRiskUsd}
                          onChange={(e) => setNewMaxRiskUsd(e.target.value)}
                          className="w-full h-9 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                        />
                      </div>
                    </div>

                    <TactileButton
                      type="submit"
                      disabled={savingBroker}
                      className="w-full h-10 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold cursor-pointer shadow-md shadow-blue-600/25"
                    >
                      {savingBroker ? "Encrypting & Verifying..." : "Save & Connect Brokerage"}
                    </TactileButton>
                  </form>

                  <div className="pt-3 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-[var(--text-muted)]">MetaTrader 5 Prop-Firm Bridge</span>
                    <a
                      href="/api/ea/download"
                      className="h-8 px-3 rounded-lg glass-pill text-xs font-semibold inline-flex items-center gap-1.5 hover:border-blue-500/40"
                    >
                      <Download className="w-3.5 h-3.5" />
                      Download MT5 EA (.mq5)
                    </a>
                  </div>
                </section>

                {/* Connected Accounts + Tactile Permission Switches */}
                <section className="lg:col-span-7 glass-panel rounded-2xl p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h2 className="text-sm font-bold">
                        Connected Accounts &amp; Permissions ({accounts.length})
                      </h2>
                      <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        Only <strong>one broker can be active at a time</strong> — activating one automatically silences all others.
                      </p>
                    </div>
                    {isConnected && (
                      <span className="text-[11px] font-mono text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Active: {formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)}
                      </span>
                    )}
                  </div>

                  {accounts.length === 0 ? (
                    <div className="text-xs text-[var(--text-muted)] py-4">
                      No brokerage connected yet. Connect your API key on the left to unlock manual and automated execution.
                    </div>
                  ) : (
                    <div className="space-y-3">
                      {accounts.map((acc) => (
                        <div
                          key={acc.id}
                          className={`rounded-xl border p-4 space-y-3.5 transition ${
                            acc.is_active
                              ? "border-emerald-500/45 bg-emerald-500/[0.03]"
                              : "border-[var(--border)] opacity-75"
                          }`}
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                              <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                                {formatBrokerDisplayName(acc.label, acc.broker_type)}
                                <span
                                  className={`text-[10px] font-mono uppercase px-2 py-0.5 rounded-md font-bold ${
                                    acc.is_active
                                      ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                      : "bg-slate-500/15 text-[var(--text-muted)]"
                                  }`}
                                >
                                  {acc.is_active ? "● Active" : "Silent"}
                                </span>
                                <span className="text-[10px] font-mono uppercase px-2 py-0.5 rounded-md bg-blue-600/12 text-blue-600 dark:text-sky-300">
                                  {acc.broker_type} · {acc.environment}
                                </span>
                              </div>
                              <div className="text-[11px] font-mono text-[var(--text-subtle)] mt-0.5">
                                {(() => {
                                  const accDd = extractBrokerDrawdown(acc.symbol_map);
                                  const ddLabel = !accDd.enabled
                                    ? "Daily Cap: Off"
                                    : accDd.lockedTradingDay === brokerDrawdownEval.todayKey
                                    ? `Daily Cap: Locked (${brokerDrawdownEval.resetsInLabel})`
                                    : `Daily Cap: ${accDd.limitPct}%`;
                                  return `${acc.api_key_masked || "Connected"} · Max ${acc.max_lot_cap ?? 10} lots · Max $${acc.max_risk_usd_cap ?? 2500}/trade · ${ddLabel}`;
                                })()}
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-2">
                              <TactileButton
                                onClick={() =>
                                  resetBrokerDailyCap(
                                    acc.id,
                                    formatBrokerDisplayName(acc.label, acc.broker_type)
                                  )
                                }
                                className="h-7 px-2.5 rounded-lg bg-blue-600/12 hover:bg-blue-600/22 text-blue-600 dark:text-sky-300 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                                title="Refresh today's Daily Drawdown Cap for this brokerage account"
                              >
                                <RefreshCw className="w-3 h-3" />
                                Reset Cap
                              </TactileButton>
                              <TactileSwitch
                                checked={Boolean(acc.is_active)}
                                onChange={(next) => setBrokerActive(acc.id, next)}
                                label={acc.is_active ? "Active" : "Set Active"}
                                size="sm"
                                color="emerald"
                              />
                              {acc.webhook_token && (
                                <TactileButton
                                  onClick={() => {
                                    navigator.clipboard.writeText(
                                      `${window.location.origin}/api/webhooks/tradingview/${acc.webhook_token}`
                                    );
                                    toast.success("Copied personal webhook URL");
                                  }}
                                  className="h-7 px-2.5 rounded-lg glass-pill text-[11px] inline-flex items-center gap-1 cursor-pointer"
                                >
                                  <Copy className="w-3 h-3" />
                                  Webhook
                                </TactileButton>
                              )}
                            </div>
                          </div>

                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2.5 border-t border-[var(--border)]">
                            {(
                              [
                                ["permReadBalance", acc.perm_read_balance ?? true, "Read"],
                                ["permManualTrade", acc.perm_manual_trade ?? true, "Manual"],
                                ["permBotAutoTrade", acc.perm_bot_auto_trade ?? true, "Auto-Bot"],
                                ["permAutoFlatten", acc.perm_auto_flatten ?? true, "Flatten"],
                              ] as const
                            ).map(([field, val, label]) => (
                              <TactileSwitch
                                key={field}
                                checked={Boolean(val)}
                                onChange={(next) => toggleBrokerPermission(acc.id, field, next)}
                                label={label}
                                size="sm"
                                color="emerald"
                              />
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              </div>
            </AnimatedSection>
          )}

          {/* ================= 7. COMMUNITY & PAYWALL GATE ================= */}
          {section === "community" && (
            <AnimatedSection sectionKey="sec-community" className="space-y-5">
              {/* Access & Payment Gate Card */}
              <section className="glass-panel rounded-2xl p-5 flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-1">
                  <h2 className="text-sm font-bold flex items-center gap-2">
                    <Lock className="w-4 h-4 text-blue-500" />
                    Member Access &amp; Payment Gate
                  </h2>
                  <p className="text-xs text-[var(--text-muted)] max-w-2xl">
                    Your Founder account (<strong>{initialEmail}</strong>) always has unrestricted access. External members connect their own broker API keys and can be gated behind subscription checkout before activating live bots.
                  </p>
                </div>
                {isAdmin && (
                  <TactileSwitch
                    checked={paywallEnabled}
                    onChange={async (next) => {
                      setPaywallEnabled(next);
                      await persistSettings(
                        settings,
                        buildBotStatesBlob(bots, feedSource, enabledStrategies, next)
                      );
                      toast.success(
                        next
                          ? "Payment gate armed for new external sign-ups"
                          : "Open community preview enabled"
                      );
                    }}
                    label={paywallEnabled ? "Payment Gate Armed" : "Open Invite Mode"}
                    size="md"
                    color="blue"
                  />
                )}
              </section>

              <section className="glass-panel rounded-2xl overflow-hidden">
                <div className="p-5 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-bold">Community Members &amp; Permissions</h2>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Each member executes strictly on their own encrypted brokerage connection — zero shared API keys.
                    </p>
                  </div>
                  <span className="text-xs font-mono px-2.5 py-1 rounded-lg glass-pill">
                    Your role: {initialRole} · Plan: {initialTier}
                  </span>
                </div>

                {!isAdmin ? (
                  <div className="p-6 text-xs text-[var(--text-muted)] space-y-2">
                    <p>
                      You are signed in as <strong>{initialEmail}</strong> with{" "}
                      <strong>{canTrade ? "Trader" : "View-Only"}</strong> permissions.
                    </p>
                    <p>
                      Connect your personal brokerage under <strong>Brokers</strong> to run shared strategies on your own account.
                    </p>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs">
                      <thead className="text-[10px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)]">
                        <tr>
                          <th className="text-left px-5 py-3">Member Email</th>
                          <th className="text-left px-4 py-3">Connected Brokers</th>
                          <th className="text-left px-4 py-3">Trading Permission</th>
                          <th className="text-left px-4 py-3">Admin Role</th>
                          <th className="text-right px-5 py-3">Joined</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--border)]">
                        {members.map((m) => (
                          <tr key={m.id}>
                            <td className="px-5 py-3.5 font-medium">{m.email}</td>
                            <td className="px-4 py-3.5 font-mono">{m.broker_count}</td>
                            <td className="px-4 py-3.5">
                              {m.role === "super_admin" ? (
                                <span className="text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
                                  Founder (Full Access)
                                </span>
                              ) : (
                                <PremiumSelect
                                  value={m.community_access}
                                  onChange={(val) =>
                                    updateMemberAccess(m.id, { communityAccess: val })
                                  }
                                  options={[
                                    { value: "trader", label: "Trader (Own Broker)", dotColor: "bg-emerald-500" },
                                    { value: "viewer", label: "View Only", dotColor: "bg-amber-400" },
                                    { value: "suspended", label: "Suspended", dotColor: "bg-rose-500" },
                                  ]}
                                  searchable={false}
                                  size="xs"
                                />
                              )}
                            </td>
                            <td className="px-4 py-3.5 font-mono uppercase text-[11px]">{m.role}</td>
                            <td className="px-5 py-3.5 text-right text-[var(--text-muted)]">
                              {new Date(m.created_at).toLocaleDateString()}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </AnimatedSection>
          )}

          {/* ================= 8. GLOBAL SETTINGS ================= */}
          {section === "settings" && (
            <SettingsControlPanel
              settings={settings}
              feedSource={feedSource}
              onFeedSourceChange={handleFeedSourceChange}
              onChange={setSettings}
              onSave={(next) => persistSettings(next)}
              onResetOverridesToGlobal={resetAllOverridesToGlobal}
              onEmergencyFlatten={emergencyFlatten}
              shieldLocked={shieldLocked}
              onUnlockShield={() => {
                setShieldLocked(false);
                if (activeBrokerDrawdown.lockedTradingDay) {
                  updateActiveBrokerDrawdown(
                    { lockedTradingDay: null, lockedAt: null, lockedLossUsd: null, lockedLossPct: null },
                    true
                  );
                }
                toast.success("Trading unlocked");
              }}
              activeBrokerLabel={formatBrokerDisplayName(broker?.accountLabel, broker?.brokerType)}
              activeBrokerConnected={isConnected}
              activeBrokerDrawdown={activeBrokerDrawdown}
              activeBrokerDrawdownEval={brokerDrawdownEval}
              onUpdateBrokerDrawdown={(patch) => updateActiveBrokerDrawdown(patch)}
              onResetDailyCap={() => resetBrokerDailyCap()}
              botLimits={botLimits}
              onUpdateBotLimits={updateBotLimits}
            />
          )}
        </main>
      </div>

      {/* INLINE EDIT & EXECUTE MODAL FROM WATCHLIST / SIGNALS */}
      <AnimatePresence>
        {editingSignal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-950/55 backdrop-blur-sm">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 8 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
              className="glass-panel rounded-2xl w-full max-w-md p-5 space-y-4 bg-[var(--surface-solid)] shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-bold">
                    Size &amp; Edit Setup — {editingSignal.symbol}
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    Modify lot size, Risk $, Stop Loss, and Take Profit before sending.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingSignal(null)}
                  className="p-1.5 rounded-lg hover:bg-black/5 dark:hover:bg-white/10 cursor-pointer"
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
                  rr: settings.default_rr,
                  initialEntry: editingSignal.entry,
                  initialSl: editingSignal.sl,
                  initialTp: editingSignal.tp,
                }}
                onExecuted={() => {
                  setEditingSignal(null);
                  syncBroker(true);
                }}
              />
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
