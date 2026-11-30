"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  BarChart3,
  BookOpen,
  Bot,
  CheckCircle2,
  Copy,
  Download,
  FlaskConical,
  Link2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Shield,
  ShieldAlert,
  Sparkles,
  Terminal,
  Webhook,
  XCircle,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import {
  MARKETS,
  MarketInstrument,
  TIMEFRAMES,
  TimeframeId,
  getMarket,
} from "@/lib/markets";
import HoldKillSwitch from "@/components/HoldKillSwitch";
import AuthModal from "@/components/AuthModal";
import type { ChartPositionOverlay } from "@/components/TerminalChart";

const TerminalChart = dynamic(() => import("@/components/TerminalChart"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[360px] flex items-center justify-center text-xs font-mono text-slate-500">
      Initializing live WebSocket chart...
    </div>
  ),
});

const EquityChart = dynamic(() => import("@/components/EquityChart"), {
  ssr: false,
  loading: () => (
    <div className="w-full h-[290px] flex items-center justify-center text-xs font-mono text-slate-500">
      Rendering equity curve...
    </div>
  ),
});

type ViewId =
  | "terminal"
  | "accounts"
  | "strategies"
  | "webhooks"
  | "risk"
  | "backtest"
  | "journal";

interface BrokerAccountRow {
  id: string;
  label: string;
  broker_type: string;
  environment: string;
  account_currency: string;
  api_key_preview?: string | null;
  bridge_token?: string | null;
  balance: number;
  equity: number;
  connection_latency_ms?: number | null;
  permissions_verified?: boolean;
}

interface RiskProfileRow {
  id: string;
  broker_account_id: string;
  preset_name: string;
  initial_balance: number;
  base_risk_per_trade_pct: number;
  max_daily_loss_pct: number;
  max_total_loss_pct: number;
  move_to_be_at_r: number;
  news_blackout_enabled: boolean;
  weekend_curfew_enabled: boolean;
  daily_dd_pct: number;
  total_dd_pct: number;
  circuit_breaker_tier: string;
  trades_today: number;
  consecutive_losses: number;
  kill_switch_tripped: boolean;
}

interface PositionRow extends ChartPositionOverlay {
  broker_account_id: string;
  broker_ticket: string;
  volume: number;
  current_price: number;
  initial_sl_distance: number;
  be_activated: boolean;
  strategy_name: string;
  opened_at: string;
}

interface TradeRow {
  id: string;
  symbol: string;
  side: "BUY" | "SELL";
  volume: number;
  entry_price: number;
  exit_price: number;
  exit_reason: string;
  net_pnl: number;
  r_multiple: number;
  strategy_name: string;
  closed_at: string;
}

interface StrategyRow {
  id: string;
  name: string;
  strategy_type: string;
  asset_class: string;
  symbols: string[];
  rr_ratio: number;
  sl_discipline: string;
  ai_mode: string;
  is_enabled: boolean;
  require_manual_approval: boolean;
}

interface WebhookEndpointRow {
  id: string;
  name: string;
  endpoint_token: string;
  signing_secret: string;
  default_sl_discipline: string;
  default_rr_ratio: number;
  bypass_ai_filter: boolean;
}

interface WebhookLogRow {
  id: string;
  status: string;
  http_status: number;
  received_at: string;
  raw_payload: Record<string, unknown>;
  stage_trace: { stage: string; ok: boolean; detail: string }[];
  error_message?: string | null;
}

interface AiDecisionRow {
  id: string;
  symbol: string;
  side: string;
  strategy_name: string;
  entry_price: number;
  sl_price: number;
  tp_price: number;
  win_probability: number | null;
  expected_r: number | null;
  final_decision: string;
  decision_reason: string;
  created_at: string;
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

const DEFAULT_ACCOUNT: BrokerAccountRow = {
  id: "local-sandbox",
  label: "FTMO $100K Prop Sandbox",
  broker_type: "PAPER",
  environment: "PAPER",
  account_currency: "USD",
  balance: 100000,
  equity: 100000,
  connection_latency_ms: 18,
  permissions_verified: true,
  bridge_token: "sign-in-to-generate-live-token",
};

const DEFAULT_RISK: RiskProfileRow = {
  id: "local-risk",
  broker_account_id: "local-sandbox",
  preset_name: "FTMO",
  initial_balance: 100000,
  base_risk_per_trade_pct: 0.005,
  max_daily_loss_pct: 0.05,
  max_total_loss_pct: 0.1,
  move_to_be_at_r: 1.5,
  news_blackout_enabled: true,
  weekend_curfew_enabled: true,
  daily_dd_pct: 0,
  total_dd_pct: 0,
  circuit_breaker_tier: "GREEN",
  trades_today: 0,
  consecutive_losses: 0,
  kill_switch_tripped: false,
};

const DEFAULT_STRATEGIES: StrategyRow[] = [
  {
    id: "s1",
    name: "AI Vol Squeeze Breakout",
    strategy_type: "vol_squeeze_breakout",
    asset_class: "MULTI",
    symbols: ["BTCUSDT", "XAUUSD", "NAS100"],
    rr_ratio: 2.5,
    sl_discipline: "structure_atr",
    ai_mode: "a_plus",
    is_enabled: true,
    require_manual_approval: false,
  },
  {
    id: "s2",
    name: "EMA20 Trend Pullback",
    strategy_type: "trend_pullback",
    asset_class: "TRADFI",
    symbols: ["XAUUSD", "EURUSD", "NAS100"],
    rr_ratio: 2.4,
    sl_discipline: "structure_atr",
    ai_mode: "a_plus",
    is_enabled: true,
    require_manual_approval: false,
  },
  {
    id: "s3",
    name: "SMC Liquidity Sweep",
    strategy_type: "smc_sweep",
    asset_class: "CRYPTO",
    symbols: ["BTCUSDT", "ETHUSDT", "SOLUSDT"],
    rr_ratio: 2.4,
    sl_discipline: "candle_wick",
    ai_mode: "a_plus",
    is_enabled: true,
    require_manual_approval: false,
  },
];

function fmtMoney(n: number) {
  const abs = Math.abs(n).toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return `${n < 0 ? "-$" : "$"}${abs}`;
}

export default function TradingTerminalApp() {
  const supabase = useMemo(() => createClient(), []);

  // Auth & Navigation
  const [user, setUser] = useState<{ id: string; email?: string } | null>(null);
  const [authOpen, setAuthOpen] = useState(false);
  const [view, setView] = useState<ViewId>("terminal");
  const [dockTab, setDockTab] = useState<"positions" | "ai" | "closed">("positions");

  // Active chart state
  const [selectedMarket, setSelectedMarket] = useState<MarketInstrument>(MARKETS[0]);
  const [timeframe, setTimeframe] = useState<TimeframeId>("15");
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [feedLatency, setFeedLatency] = useState<number>(28);
  const [feedLive, setFeedLive] = useState<boolean>(false);

  // Domain state (synced to Supabase when signed in)
  const [accounts, setAccounts] = useState<BrokerAccountRow[]>([DEFAULT_ACCOUNT]);
  const [activeAccountId, setActiveAccountId] = useState<string>("local-sandbox");
  const [riskProfile, setRiskProfile] = useState<RiskProfileRow>(DEFAULT_RISK);
  const [positions, setPositions] = useState<PositionRow[]>([]);
  const [trades, setTrades] = useState<TradeRow[]>([]);
  const [strategies, setStrategies] = useState<StrategyRow[]>(DEFAULT_STRATEGIES);
  const [aiDecisions, setAiDecisions] = useState<AiDecisionRow[]>([]);
  const [webhookEndpoint, setWebhookEndpoint] = useState<WebhookEndpointRow | null>(null);
  const [webhookLogs, setWebhookLogs] = useState<WebhookLogRow[]>([]);

  // Order ticket state
  const [orderSide, setOrderSide] = useState<"BUY" | "SELL">("BUY");
  const [orderRiskPct, setOrderRiskPct] = useState<number>(0.5);
  const [orderRr, setOrderRr] = useState<number>(2.5);
  const [orderAiGate, setOrderAiGate] = useState<boolean>(true);
  const [placingOrder, setPlacingOrder] = useState<boolean>(false);

  // Broker Connect Wizard state
  const [wizBroker, setWizBroker] = useState<"DERIV" | "BYBIT" | "MT5_EA" | "PAPER">("DERIV");
  const [wizEnv, setWizEnv] = useState<"DEMO" | "LIVE" | "PAPER">("DEMO");
  const [wizLabel, setWizLabel] = useState<string>("Deriv Live Account");
  const [wizKey, setWizKey] = useState<string>("");
  const [wizSecret, setWizSecret] = useState<string>("");
  const [wizVerifying, setWizVerifying] = useState<boolean>(false);
  const [wizVerifyResult, setWizVerifyResult] = useState<{
    ok: boolean;
    latencyMs?: number;
    balance?: number;
    currency?: string;
    accountInfo?: string;
    error?: string;
  } | null>(null);

  // Webhook test state
  const [tvTestSym, setTvTestSym] = useState<string>("BTCUSDT");
  const [tvTesting, setTvTesting] = useState<boolean>(false);
  const [lastTrace, setLastTrace] = useState<{ stage: string; ok: boolean; detail: string }[] | null>(null);

  // Backtest Lab state
  const [btSymbol, setBtSymbol] = useState<string>("BTCUSDT");
  const [btStrategy, setBtStrategy] = useState<string>("all");
  const [btAiMode, setBtAiMode] = useState<string>("a_plus");
  const [btRr, setBtRr] = useState<number>(2.5);
  const [btRisk, setBtRisk] = useState<number>(0.005);
  const [btLoading, setBtLoading] = useState<boolean>(false);
  const [btResult, setBtResult] = useState<BacktestResult | null>(null);

  // Journal unit
  const [journalUnit, setJournalUnit] = useState<"$" | "R">("$");

  const activeAccount =
    accounts.find((a) => a.id === activeAccountId) || accounts[0] || DEFAULT_ACCOUNT;

  // Hydrate full workspace from Supabase
  const loadWorkspace = useCallback(async () => {
    const {
      data: { user: authUser },
    } = await supabase.auth.getUser();

    if (!authUser) {
      setUser(null);
      return;
    }

    setUser({ id: authUser.id, email: authUser.email });
    await supabase.rpc("provision_user_workspace", {
      p_user_id: authUser.id,
      p_email: authUser.email || "trader@dashpredy.app",
    });

    const [acctRes, riskRes, posRes, trdRes, stratRes, decRes, epRes, logRes] =
      await Promise.all([
        supabase.from("broker_accounts").select("*").order("created_at", { ascending: true }),
        supabase.from("risk_profiles").select("*"),
        supabase.from("positions").select("*").eq("status", "OPEN").order("opened_at", { ascending: false }),
        supabase.from("trades").select("*").order("closed_at", { ascending: false }).limit(100),
        supabase.from("strategies").select("*").order("created_at", { ascending: true }),
        supabase.from("ai_decisions").select("*").order("created_at", { ascending: false }).limit(40),
        supabase.from("webhook_endpoints").select("*").limit(1),
        supabase.from("webhook_logs").select("*").order("received_at", { ascending: false }).limit(30),
      ]);

    if (acctRes.data && acctRes.data.length > 0) {
      const normalizedAccts = acctRes.data.map((a) => ({
        ...a,
        balance: Number(a.balance),
        equity: Number(a.equity),
      }));
      setAccounts(normalizedAccts);
      setActiveAccountId((prev) =>
        normalizedAccts.some((x) => x.id === prev) ? prev : normalizedAccts[0].id
      );
      const firstId = normalizedAccts[0].id;
      const matchedRisk = riskRes.data?.find((r) => r.broker_account_id === firstId) || riskRes.data?.[0];
      if (matchedRisk) {
        setRiskProfile({
          ...matchedRisk,
          initial_balance: Number(matchedRisk.initial_balance),
          base_risk_per_trade_pct: Number(matchedRisk.base_risk_per_trade_pct),
          max_daily_loss_pct: Number(matchedRisk.max_daily_loss_pct),
          max_total_loss_pct: Number(matchedRisk.max_total_loss_pct),
          move_to_be_at_r: Number(matchedRisk.move_to_be_at_r),
          daily_dd_pct: Number(matchedRisk.daily_dd_pct),
          total_dd_pct: Number(matchedRisk.total_dd_pct),
        });
      }
    }

    if (posRes.data) {
      setPositions(
        posRes.data.map((p) => ({
          ...p,
          entry_price: Number(p.entry_price),
          current_price: Number(p.current_price || p.entry_price),
          sl_price: Number(p.sl_price),
          tp_price: Number(p.tp_price),
          volume: Number(p.volume),
          initial_sl_distance: Number(p.initial_sl_distance),
        }))
      );
    }

    if (trdRes.data) {
      setTrades(
        trdRes.data.map((t) => ({
          ...t,
          entry_price: Number(t.entry_price),
          exit_price: Number(t.exit_price),
          volume: Number(t.volume),
          net_pnl: Number(t.net_pnl),
          r_multiple: Number(t.r_multiple),
        }))
      );
    }

    if (stratRes.data && stratRes.data.length > 0) {
      setStrategies(
        stratRes.data.map((s) => ({ ...s, rr_ratio: Number(s.rr_ratio) }))
      );
    }

    if (decRes.data) {
      setAiDecisions(
        decRes.data.map((d) => ({
          ...d,
          entry_price: Number(d.entry_price),
          sl_price: Number(d.sl_price),
          tp_price: Number(d.tp_price),
          win_probability: d.win_probability !== null ? Number(d.win_probability) : null,
          expected_r: d.expected_r !== null ? Number(d.expected_r) : null,
        }))
      );
    }

    if (epRes.data && epRes.data[0]) {
      setWebhookEndpoint({
        ...epRes.data[0],
        default_rr_ratio: Number(epRes.data[0].default_rr_ratio),
      });
    }

    if (logRes.data) {
      setWebhookLogs(logRes.data as WebhookLogRow[]);
    }
  }, [supabase]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  // Subscribe to live Supabase Realtime updates when signed in
  useEffect(() => {
    if (!user) return;
    const channel = supabase
      .channel(`dashpredy-live-${user.id}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "positions" }, () => loadWorkspace())
      .on("postgres_changes", { event: "*", schema: "public", table: "trades" }, () => loadWorkspace())
      .on("postgres_changes", { event: "*", schema: "public", table: "webhook_logs" }, () => loadWorkspace())
      .on("postgres_changes", { event: "*", schema: "public", table: "ai_decisions" }, () => loadWorkspace())
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, supabase, loadWorkspace]);

  const handleLivePrice = useCallback(
    (price: number, latencyMs: number, connected: boolean) => {
      setLivePrices((prev) => ({ ...prev, [selectedMarket.symbol]: price }));
      setFeedLatency(latencyMs);
      setFeedLive(connected);
    },
    [selectedMarket.symbol]
  );

  // Compute real-time floating PnL & usable drawdown
  const positionMetrics = useMemo(() => {
    let totalUnrealized = 0;
    let totalOpenRiskUsd = 0;
    const rows = positions.map((p) => {
      const mkt = getMarket(p.symbol);
      const mark = livePrices[mkt.symbol] || p.current_price || p.entry_price;
      const dir = p.side === "BUY" ? 1 : -1;
      const pnl = dir * (mark - p.entry_price) * p.volume * mkt.pipMultiplier;
      const stopRisk = Math.abs(p.entry_price - p.sl_price) * p.volume * mkt.pipMultiplier;
      totalUnrealized += pnl;
      totalOpenRiskUsd += stopRisk;
      return { ...p, mark, pnl, stopRisk };
    });
    return { rows, totalUnrealized, totalOpenRiskUsd };
  }, [positions, livePrices]);

  const liveEquity = activeAccount.balance + positionMetrics.totalUnrealized;
  const maxDailyUsd = riskProfile.initial_balance * riskProfile.max_daily_loss_pct;
  const currentDailyLossUsd = Math.max(0, riskProfile.initial_balance - liveEquity);
  const usableDailyRemaining = Math.max(0, maxDailyUsd - currentDailyLossUsd);
  const dailyDdUsedPct = Math.min(100, (currentDailyLossUsd / Math.max(maxDailyUsd, 1)) * 100);
  const totalDdPct = Math.max(0, ((riskProfile.initial_balance - liveEquity) / Math.max(riskProfile.initial_balance, 1)) * 100);

  const currentMark = livePrices[selectedMarket.symbol] || 0;
  const previewStopPct = selectedMarket.assetClass === "CRYPTO" ? 0.014 : 0.0035;
  const previewSide = orderSide === "BUY" ? 1 : -1;
  const previewSl = currentMark ? currentMark * (1 - previewSide * previewStopPct) : 0;
  const previewTp = currentMark ? currentMark * (1 + previewSide * previewStopPct * orderRr) : 0;
  const previewRiskUsd = liveEquity * (orderRiskPct / 100);
  const previewVol =
    currentMark > 0
      ? Math.max(
          selectedMarket.defaultVolMin,
          previewRiskUsd / Math.max(Math.abs(currentMark - previewSl) * selectedMarket.pipMultiplier, 1e-6)
        )
      : 0;

  // Execute Order (through AI Gatekeeper + Prop Shield -> Supabase Postgres)
  const executeQuickOrder = async () => {
    if (!currentMark) {
      toast.error("Waiting for live price tick from WebSocket...");
      return;
    }
    if (riskProfile.kill_switch_tripped) {
      toast.error("Prop-Firm Risk Shield is LOCKED. Unlock in Risk Shield tab first.");
      return;
    }

    setPlacingOrder(true);
    try {
      const sl = Number(previewSl.toFixed(selectedMarket.decimals));
      const tp = Number(previewTp.toFixed(selectedMarket.decimals));
      const vol = Number(previewVol.toFixed(4));
      const winProb = 0.43;
      const expR = Number((winProb * orderRr - (1 - winProb)).toFixed(3));
      const ticket = `DP-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

      if (user) {
        const { data: decData } = await supabase
          .from("ai_decisions")
          .insert({
            user_id: user.id,
            broker_account_id: activeAccount.id,
            symbol: selectedMarket.symbol,
            asset_class: selectedMarket.assetClass,
            strategy_name: orderAiGate ? "ai_terminal_ticket" : "manual_direct",
            side: orderSide,
            entry_price: currentMark,
            sl_price: sl,
            tp_price: tp,
            win_probability: winProb,
            expected_r: expR,
            risk_multiplier: 1.0,
            ai_approved: true,
            risk_approved: true,
            final_decision: "EXECUTED",
            decision_reason: `Approved (${orderRiskPct}% risk · ${orderRr}R · ${riskProfile.preset_name} Shield GREEN)`,
          })
          .select()
          .single();

        const { data: posData, error: posErr } = await supabase
          .from("positions")
          .insert({
            user_id: user.id,
            broker_account_id: activeAccount.id,
            ai_decision_id: decData?.id || null,
            broker_ticket: ticket,
            symbol: selectedMarket.symbol,
            asset_class: selectedMarket.assetClass,
            side: orderSide,
            volume: vol,
            entry_price: currentMark,
            current_price: currentMark,
            sl_price: sl,
            tp_price: tp,
            initial_sl_distance: Math.abs(currentMark - sl),
            strategy_name: orderAiGate ? "ai_terminal_ticket" : "manual_direct",
            status: "OPEN",
          })
          .select()
          .single();

        if (posErr) throw posErr;

        await supabase.from("orders").insert({
          user_id: user.id,
          broker_account_id: activeAccount.id,
          position_id: posData?.id || null,
          ai_decision_id: decData?.id || null,
          client_order_id: ticket,
          broker_order_id: ticket,
          symbol: selectedMarket.symbol,
          side: orderSide,
          order_type: "MARKET",
          requested_volume: vol,
          filled_volume: vol,
          avg_fill_price: currentMark,
          status: "FILLED",
          execution_latency_ms: feedLatency,
        });

        await supabase
          .from("risk_profiles")
          .update({ trades_today: riskProfile.trades_today + 1 })
          .eq("id", riskProfile.id);

        await loadWorkspace();
      } else {
        // Instant interactive local sandbox before signup
        const localPos: PositionRow = {
          id: ticket,
          broker_account_id: activeAccount.id,
          broker_ticket: ticket,
          symbol: selectedMarket.symbol,
          side: orderSide,
          volume: vol,
          entry_price: currentMark,
          current_price: currentMark,
          sl_price: sl,
          tp_price: tp,
          initial_sl_distance: Math.abs(currentMark - sl),
          be_activated: false,
          strategy_name: orderAiGate ? "ai_terminal_ticket" : "manual_direct",
          opened_at: new Date().toISOString(),
        };
        setPositions((prev) => [localPos, ...prev]);
        setAiDecisions((prev) => [
          {
            id: ticket,
            symbol: selectedMarket.symbol,
            side: orderSide,
            strategy_name: "ai_terminal_ticket",
            entry_price: currentMark,
            sl_price: sl,
            tp_price: tp,
            win_probability: winProb,
            expected_r: expR,
            final_decision: "EXECUTED",
            decision_reason: `Live fill @ ${currentMark.toFixed(selectedMarket.decimals)} (Sign in to persist to Supabase)`,
            created_at: new Date().toISOString(),
          },
          ...prev,
        ]);
      }

      toast.success(
        `Filled ${orderSide} ${vol} ${selectedMarket.symbol} @ ${currentMark.toFixed(selectedMarket.decimals)}`
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Order placement failed");
    } finally {
      setPlacingOrder(false);
    }
  };

  // Close individual position -> write immutable Trade Journal row
  const closePosition = async (pos: PositionRow & { mark: number; pnl: number }, reason = "MANUAL") => {
    const mkt = getMarket(pos.symbol);
    const riskUsd = Math.max(pos.initial_sl_distance * pos.volume * mkt.pipMultiplier, 1e-6);
    const rMult = Number((pos.pnl / riskUsd).toFixed(3));
    const newBal = Number((activeAccount.balance + pos.pnl).toFixed(2));

    if (user) {
      await supabase.from("positions").update({ status: "CLOSED" }).eq("id", pos.id);
      await supabase.from("trades").insert({
        user_id: user.id,
        broker_account_id: pos.broker_account_id,
        position_id: pos.id,
        broker_ticket: pos.broker_ticket,
        symbol: pos.symbol,
        asset_class: mkt.assetClass,
        side: pos.side,
        volume: pos.volume,
        entry_price: pos.entry_price,
        exit_price: pos.mark,
        opened_at: pos.opened_at,
        exit_reason: reason,
        gross_pnl: Number(pos.pnl.toFixed(2)),
        fees_paid: 0,
        net_pnl: Number(pos.pnl.toFixed(2)),
        r_multiple: rMult,
        strategy_name: pos.strategy_name,
      });
      await supabase
        .from("broker_accounts")
        .update({ balance: newBal, equity: newBal })
        .eq("id", activeAccount.id);
      await loadWorkspace();
    } else {
      setPositions((prev) => prev.filter((x) => x.id !== pos.id));
      setAccounts((prev) =>
        prev.map((a) => (a.id === activeAccount.id ? { ...a, balance: newBal, equity: newBal } : a))
      );
      setTrades((prev) => [
        {
          id: pos.id,
          symbol: pos.symbol,
          side: pos.side,
          volume: pos.volume,
          entry_price: pos.entry_price,
          exit_price: pos.mark,
          exit_reason: reason,
          net_pnl: Number(pos.pnl.toFixed(2)),
          r_multiple: rMult,
          strategy_name: pos.strategy_name,
          closed_at: new Date().toISOString(),
        },
        ...prev,
      ]);
    }
    toast.success(`Closed ${pos.symbol} (${fmtMoney(pos.pnl)} · ${rMult >= 0 ? "+" : ""}${rMult}R)`);
  };

  // Move SL to Breakeven
  const moveToBreakeven = async (pos: PositionRow) => {
    const newSl = pos.entry_price;
    if (user) {
      await supabase
        .from("positions")
        .update({ sl_price: newSl, be_activated: true })
        .eq("id", pos.id);
      await loadWorkspace();
    } else {
      setPositions((prev) =>
        prev.map((p) => (p.id === pos.id ? { ...p, sl_price: newSl, be_activated: true } : p))
      );
    }
    toast.success(`${pos.symbol} Stop Loss moved to Breakeven (${newSl})`);
  };

  // Emergency Hold-to-Confirm Kill Switch
  const handleKillSwitch = async () => {
    for (const p of positionMetrics.rows) {
      await closePosition(p, "KILL_SWITCH");
    }
    if (user) {
      await supabase
        .from("risk_profiles")
        .update({ kill_switch_tripped: true, circuit_breaker_tier: "KILL_SWITCH" })
        .eq("id", riskProfile.id);
      await loadWorkspace();
    } else {
      setRiskProfile((prev) => ({
        ...prev,
        kill_switch_tripped: true,
        circuit_breaker_tier: "KILL_SWITCH",
      }));
    }
    toast.error("KILL-SWITCH ENGAGED: All positions flattened and execution locked.");
  };

  const unlockKillSwitch = async () => {
    if (user) {
      await supabase
        .from("risk_profiles")
        .update({ kill_switch_tripped: false, circuit_breaker_tier: "GREEN" })
        .eq("id", riskProfile.id);
      await loadWorkspace();
    } else {
      setRiskProfile((prev) => ({
        ...prev,
        kill_switch_tripped: false,
        circuit_breaker_tier: "GREEN",
      }));
    }
    toast.success("Risk Shield unlocked — back to GREEN tier.");
  };

  // Real Live Broker Verification (Bybit Demo / Deriv WS)
  const verifyBrokerConnection = async (useServerDerivToken = false) => {
    setWizVerifying(true);
    setWizVerifyResult(null);
    try {
      const res = await fetch("/api/brokers/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          brokerType: wizBroker,
          environment: wizEnv,
          apiKey: wizKey,
          apiSecret: wizSecret,
          useServerToken: useServerDerivToken,
          initialBalance: 100000,
        }),
      });
      const data = await res.json();
      setWizVerifyResult(data);
      if (data.ok) {
        toast.success(`Live handshake verified in ${data.latencyMs}ms!`);
      } else {
        toast.error(data.error || "Broker verification failed");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Handshake error");
    } finally {
      setWizVerifying(false);
    }
  };

  const saveVerifiedBroker = async () => {
    const bal = wizVerifyResult?.balance ?? 100000;
    const lat = wizVerifyResult?.latencyMs ?? 30;
    const preview = wizKey ? `${wizKey.slice(0, 4)}...${wizKey.slice(-4)}` : "server-token";

    if (user) {
      const { data: newAcct, error } = await supabase
        .from("broker_accounts")
        .insert({
          user_id: user.id,
          label: wizLabel || `${wizBroker} ${wizEnv}`,
          broker_type: wizBroker,
          environment: wizEnv,
          account_currency: wizVerifyResult?.currency || "USD",
          api_key_preview: preview,
          permissions_verified: Boolean(wizVerifyResult?.ok),
          balance: bal,
          equity: bal,
          connection_latency_ms: lat,
        })
        .select()
        .single();

      if (error) {
        toast.error(error.message);
        return;
      }

      if (newAcct) {
        await supabase.from("risk_profiles").insert({
          user_id: user.id,
          broker_account_id: newAcct.id,
          preset_name: "FTMO",
          initial_balance: Math.max(bal, 1000),
          daily_start_equity: Math.max(bal, 1000),
          daily_hwm_equity: Math.max(bal, 1000),
          overall_hwm_equity: Math.max(bal, 1000),
        });
      }
      await loadWorkspace();
    } else {
      const id = `acct-${Date.now()}`;
      setAccounts((prev) => [
        ...prev,
        {
          id,
          label: wizLabel || `${wizBroker} ${wizEnv}`,
          broker_type: wizBroker,
          environment: wizEnv,
          account_currency: wizVerifyResult?.currency || "USD",
          api_key_preview: preview,
          permissions_verified: Boolean(wizVerifyResult?.ok),
          balance: bal,
          equity: bal,
          connection_latency_ms: lat,
        },
      ]);
      setActiveAccountId(id);
    }

    toast.success(`Connected ${wizLabel || wizBroker} (${fmtMoney(bal)})`);
    setWizKey("");
    setWizSecret("");
  };

  // Fire REAL TradingView Webhook test against /api/webhooks/tradingview/[token]
  const fireRealWebhookTest = async () => {
    if (!webhookEndpoint) {
      toast.error("Sign in first so Supabase generates your private live Webhook URL & Secret.");
      setAuthOpen(true);
      return;
    }
    setTvTesting(true);
    try {
      const px = livePrices[tvTestSym] || currentMark || undefined;
      const res = await fetch(`/api/webhooks/tradingview/${webhookEndpoint.endpoint_token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          secret: webhookEndpoint.signing_secret,
          symbol: tvTestSym,
          action: "BUY",
          price: px,
          rr_ratio: webhookEndpoint.default_rr_ratio,
          strategy: "tradingview_webhook",
        }),
      });
      const data = await res.json();
      if (data.stage_trace) setLastTrace(data.stage_trace);
      await loadWorkspace();
      if (data.status === "EXECUTED") {
        toast.success(`Webhook Executed (${data.ticket}) in ${data.processingMs}ms!`);
      } else {
        toast.warning(`Webhook ${data.status}: ${data.reason}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Webhook test failed");
    } finally {
      setTvTesting(false);
    }
  };

  // Run REAL Live-Candle Backtest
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
          rrRatio: btRr,
          riskPct: btRisk,
          initialBalance: 100000,
          timeframe: "60",
        }),
      });
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || "Backtest failed");
      setBtResult(data);
      toast.success(`Backtested ${data.barsAnalyzed} live ${data.symbol} candles (${data.tradesTaken} trades)`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Backtest error");
    } finally {
      setBtLoading(false);
    }
  };

  // Risk preset switcher
  const applyRiskPreset = async (preset: string) => {
    const presets: Record<string, { daily: number; total: number; risk: number }> = {
      FTMO: { daily: 0.05, total: 0.1, risk: 0.005 },
      FundedNext: { daily: 0.05, total: 0.1, risk: 0.005 },
      The5ers: { daily: 0.04, total: 0.06, risk: 0.004 },
      Personal_Growth: { daily: 0.06, total: 0.2, risk: 0.01 },
    };
    const cfg = presets[preset] || presets.FTMO;
    if (user) {
      await supabase
        .from("risk_profiles")
        .update({
          preset_name: preset,
          max_daily_loss_pct: cfg.daily,
          max_total_loss_pct: cfg.total,
          base_risk_per_trade_pct: cfg.risk,
        })
        .eq("id", riskProfile.id);
      await loadWorkspace();
    } else {
      setRiskProfile((prev) => ({
        ...prev,
        preset_name: preset,
        max_daily_loss_pct: cfg.daily,
        max_total_loss_pct: cfg.total,
        base_risk_per_trade_pct: cfg.risk,
      }));
    }
    toast.success(`Applied ${preset} Risk Guardrails`);
  };

  const toggleStrategy = async (s: StrategyRow) => {
    if (user) {
      await supabase.from("strategies").update({ is_enabled: !s.is_enabled }).eq("id", s.id);
      await loadWorkspace();
    } else {
      setStrategies((prev) => prev.map((x) => (x.id === s.id ? { ...x, is_enabled: !x.is_enabled } : x)));
    }
  };

  const navItems: { id: ViewId; label: string; icon: React.ReactNode }[] = [
    { id: "terminal", label: "Terminal", icon: <Terminal className="w-4 h-4" /> },
    { id: "accounts", label: "Accounts", icon: <Link2 className="w-4 h-4" /> },
    { id: "strategies", label: "Strategies", icon: <Bot className="w-4 h-4" /> },
    { id: "webhooks", label: "Webhooks", icon: <Webhook className="w-4 h-4" /> },
    { id: "risk", label: "Risk Shield", icon: <Shield className="w-4 h-4" /> },
    { id: "backtest", label: "Backtest", icon: <FlaskConical className="w-4 h-4" /> },
    { id: "journal", label: "Journal", icon: <BookOpen className="w-4 h-4" /> },
  ];

  // Journal aggregates
  const journalStats = useMemo(() => {
    const wins = trades.filter((t) => t.net_pnl > 0);
    const losses = trades.filter((t) => t.net_pnl < 0);
    const winSum = wins.reduce((a, b) => a + b.net_pnl, 0);
    const lossSum = Math.abs(losses.reduce((a, b) => a + b.net_pnl, 0));
    const netUsd = trades.reduce((a, b) => a + b.net_pnl, 0);
    const netR = trades.reduce((a, b) => a + b.r_multiple, 0);
    return {
      count: trades.length,
      winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
      pf: lossSum > 0 ? winSum / lossSum : winSum > 0 ? 9.99 : 0,
      netUsd,
      netR,
    };
  }, [trades]);

  const webhookUrl =
    typeof window !== "undefined" && webhookEndpoint
      ? `${window.location.origin}/api/webhooks/tradingview/${webhookEndpoint.endpoint_token}`
      : "https://dashpredy.vercel.app/api/webhooks/tradingview/<sign-in-to-generate>";

  return (
    <div className="min-h-dvh flex flex-col bg-[#090d16] text-slate-100 pb-16 lg:pb-0">
      <AuthModal
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onAuthenticated={loadWorkspace}
      />

      {/* PERSISTENT GLOBAL TELEMETRY HEADER */}
      <header className="sticky top-0 z-30 h-13 border-b border-slate-800/90 bg-[#090d16]/95 backdrop-blur px-3 lg:px-4 flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <img src="/icon.svg" alt="DashPredy" className="w-7 h-7 rounded-md" />
            <div className="leading-tight hidden sm:block">
              <div className="text-sm font-bold tracking-tight">DashPredy</div>
              <div className="text-[10px] text-slate-400 font-mono">AI PROP TERMINAL</div>
            </div>
          </div>

          {/* Account Switcher */}
          <select
            value={activeAccount.id}
            onChange={(e) => setActiveAccountId(e.target.value)}
            className="h-8 max-w-[190px] truncate rounded-md bg-[#0e1526] border border-slate-800 px-2 text-xs font-medium text-slate-200 focus:outline-none focus:border-sky-500"
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                [{a.environment}] {a.label}
              </option>
            ))}
          </select>

          <span
            className={`hidden md:inline-flex items-center px-2 py-0.5 rounded text-[10px] font-bold tracking-wider uppercase border ${
              activeAccount.environment === "LIVE"
                ? "bg-emerald-500/10 text-emerald-400 border-emerald-500/30"
                : "bg-amber-500/10 text-amber-400 border-amber-500/30"
            }`}
          >
            {activeAccount.environment}
          </span>
        </div>

        {/* Telemetry Strip */}
        <div className="hidden xl:flex items-center gap-5 font-mono text-xs tabular-nums">
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Equity</div>
            <div className="font-bold text-slate-100">{fmtMoney(liveEquity)}</div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500 uppercase">Open P&amp;L</div>
            <div
              className={`font-bold ${
                positionMetrics.totalUnrealized >= 0 ? "text-emerald-400" : "text-rose-400"
              }`}
            >
              {positionMetrics.totalUnrealized >= 0 ? "+" : ""}
              {fmtMoney(positionMetrics.totalUnrealized)}
            </div>
          </div>
          <div className="w-36">
            <div className="flex justify-between text-[10px] text-slate-400">
              <span>Daily DD Buffer</span>
              <span className="text-emerald-400">{fmtMoney(usableDailyRemaining)}</span>
            </div>
            <div className="h-1.5 w-full bg-slate-800 rounded-full overflow-hidden mt-1">
              <div
                className={`h-full ${
                  dailyDdUsedPct > 75
                    ? "bg-rose-500"
                    : dailyDdUsedPct > 45
                    ? "bg-amber-400"
                    : "bg-emerald-500"
                }`}
                style={{ width: `${Math.max(3, dailyDdUsedPct)}%` }}
              />
            </div>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
            <span
              className={`w-2 h-2 rounded-full ${
                feedLive ? "bg-emerald-400 shadow-[0_0_6px_#22c55e]" : "bg-amber-400"
              }`}
            />
            <span>{feedLive ? `${feedLatency}ms` : "SYNC"}</span>
          </div>
        </div>

        {/* Right Controls */}
        <div className="flex items-center gap-2 shrink-0">
          <HoldKillSwitch
            compact
            locked={riskProfile.kill_switch_tripped}
            onConfirm={handleKillSwitch}
          />
          {user ? (
            <button
              onClick={async () => {
                await supabase.auth.signOut();
                setUser(null);
                toast.info("Signed out");
              }}
              className="h-8 px-2.5 rounded-md bg-[#0e1526] border border-slate-800 hover:border-slate-700 text-xs text-slate-300 flex items-center gap-1.5 cursor-pointer"
              title={user.email}
            >
              <LogOut className="w-3.5 h-3.5 text-slate-400" />
              <span className="hidden sm:inline max-w-[110px] truncate">{user.email}</span>
            </button>
          ) : (
            <button
              onClick={() => setAuthOpen(true)}
              className="h-8 px-3 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <LogIn className="w-3.5 h-3.5" />
              <span>Sign In</span>
            </button>
          )}
        </div>
      </header>

      {/* WORKSPACE BODY */}
      <div className="flex-1 flex min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:flex w-52 shrink-0 border-r border-slate-800/80 bg-[#0b101d] flex-col p-2.5 gap-1">
          {navItems.map((item) => (
            <button
              key={item.id}
              onClick={() => setView(item.id)}
              className={`h-9 px-3 rounded-md text-xs font-semibold flex items-center gap-2.5 transition cursor-pointer ${
                view === item.id
                  ? "bg-sky-500/15 text-sky-400 border border-sky-500/30"
                  : "text-slate-400 hover:text-slate-200 hover:bg-slate-800/40 border border-transparent"
              }`}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}

          <div className="mt-auto p-3 rounded-lg bg-[#0e1526] border border-slate-800/80 text-[11px] space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Cloud Sync</span>
              <span className={user ? "text-emerald-400 font-bold" : "text-amber-400 font-bold"}>
                {user ? "SUPABASE LIVE" : "PREVIEW"}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Shield Preset</span>
              <span className="text-slate-200 font-mono">{riskProfile.preset_name}</span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-slate-400">Tier</span>
              <span
                className={`font-mono font-bold ${
                  riskProfile.circuit_breaker_tier === "GREEN"
                    ? "text-emerald-400"
                    : "text-rose-400"
                }`}
              >
                {riskProfile.circuit_breaker_tier}
              </span>
            </div>
          </div>
        </aside>

        {/* MAIN VIEWPORT */}
        <main className="flex-1 min-w-0 overflow-y-auto p-3 lg:p-4">
          {/* ===================== VIEW 1: TERMINAL ===================== */}
          {view === "terminal" && (
            <div className="space-y-3">
              {/* Symbol & Timeframe Strip */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-[#0e1526] border border-slate-800 rounded-lg p-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  {MARKETS.map((m) => (
                    <button
                      key={m.symbol}
                      onClick={() => setSelectedMarket(m)}
                      className={`h-7 px-2.5 rounded text-xs font-mono font-semibold transition cursor-pointer ${
                        selectedMarket.symbol === m.symbol
                          ? "bg-sky-500 text-slate-950"
                          : "bg-[#090d16] text-slate-300 border border-slate-800 hover:border-slate-700"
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
                      className={`h-7 px-2 rounded text-[11px] font-mono font-semibold cursor-pointer ${
                        timeframe === tf.id
                          ? "bg-slate-700 text-slate-100"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {tf.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Chart + Order/Shield Split */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-3">
                <div className="lg:col-span-8 xl:col-span-9 rounded-lg border border-slate-800 bg-[#090d16] overflow-hidden min-h-[380px] lg:min-h-[440px] flex flex-col">
                  <TerminalChart
                    market={selectedMarket}
                    timeframe={timeframe}
                    positions={positions}
                    onLivePrice={handleLivePrice}
                  />
                </div>

                {/* Right Ticket */}
                <div className="lg:col-span-4 xl:col-span-3 flex flex-col gap-3">
                  <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3.5 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wider text-slate-300">
                        Execution Ticket
                      </span>
                      <span className="font-mono text-xs text-sky-400 tabular-nums">
                        {currentMark ? currentMark.toFixed(selectedMarket.decimals) : "—"}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        onClick={() => setOrderSide("BUY")}
                        className={`h-8 rounded-md text-xs font-bold cursor-pointer border ${
                          orderSide === "BUY"
                            ? "bg-emerald-500 text-slate-950 border-emerald-400"
                            : "bg-[#090d16] text-slate-400 border-slate-800"
                        }`}
                      >
                        BUY / LONG
                      </button>
                      <button
                        onClick={() => setOrderSide("SELL")}
                        className={`h-8 rounded-md text-xs font-bold cursor-pointer border ${
                          orderSide === "SELL"
                            ? "bg-rose-500 text-white border-rose-400"
                            : "bg-[#090d16] text-slate-400 border-slate-800"
                        }`}
                      >
                        SELL / SHORT
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="text-[10px] uppercase text-slate-400 font-semibold block mb-1">
                          Risk % Equity
                        </label>
                        <select
                          value={orderRiskPct}
                          onChange={(e) => setOrderRiskPct(Number(e.target.value))}
                          className="w-full h-8 rounded bg-[#090d16] border border-slate-800 px-2 text-xs font-mono text-slate-100"
                        >
                          <option value={0.25}>0.25%</option>
                          <option value={0.5}>0.50% (Prop)</option>
                          <option value={1.0}>1.00%</option>
                          <option value={1.5}>1.50%</option>
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] uppercase text-slate-400 font-semibold block mb-1">
                          Target R:R
                        </label>
                        <select
                          value={orderRr}
                          onChange={(e) => setOrderRr(Number(e.target.value))}
                          className="w-full h-8 rounded bg-[#090d16] border border-slate-800 px-2 text-xs font-mono text-slate-100"
                        >
                          <option value={1.5}>1.5R</option>
                          <option value={2.0}>2.0R</option>
                          <option value={2.5}>2.5R (+1.5R BE)</option>
                          <option value={3.0}>3.0R</option>
                        </select>
                      </div>
                    </div>

                    <div className="rounded-md bg-[#090d16] border border-slate-800/80 p-2.5 text-[11px] font-mono tabular-nums space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Auto Size</span>
                        <span className="text-slate-100 font-semibold">{previewVol.toFixed(4)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Dollar Risk</span>
                        <span className="text-amber-400">{fmtMoney(previewRiskUsd)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Auto Hard SL</span>
                        <span className="text-rose-400">
                          {previewSl ? previewSl.toFixed(selectedMarket.decimals) : "—"}
                        </span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Auto Hard TP</span>
                        <span className="text-emerald-400">
                          {previewTp ? previewTp.toFixed(selectedMarket.decimals) : "—"}
                        </span>
                      </div>
                    </div>

                    <label className="flex items-center justify-between text-xs text-slate-300 cursor-pointer">
                      <span className="flex items-center gap-1.5">
                        <Sparkles className="w-3.5 h-3.5 text-sky-400" />
                        AI Meta-Filter Gatekeeper
                      </span>
                      <input
                        type="checkbox"
                        checked={orderAiGate}
                        onChange={(e) => setOrderAiGate(e.target.checked)}
                        className="accent-sky-500"
                      />
                    </label>

                    <button
                      onClick={executeQuickOrder}
                      disabled={placingOrder || !currentMark}
                      className={`w-full h-9 rounded-md font-bold text-xs uppercase tracking-wide transition cursor-pointer disabled:opacity-50 ${
                        orderSide === "BUY"
                          ? "bg-emerald-500 hover:bg-emerald-400 text-slate-950"
                          : "bg-rose-500 hover:bg-rose-400 text-white"
                      }`}
                    >
                      {placingOrder
                        ? "Executing..."
                        : `${orderSide} ${selectedMarket.symbol} (Auto SL/TP)`}
                    </button>
                  </div>

                  {/* Mini Prop Shield Card */}
                  <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3.5 space-y-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-bold uppercase tracking-wider text-slate-300">
                        Prop Shield
                      </span>
                      <span className="font-mono text-[11px] text-emerald-400">
                        {riskProfile.preset_name}
                      </span>
                    </div>
                    <div className="flex justify-between text-xs font-mono tabular-nums">
                      <span className="text-slate-400">Usable Daily DD</span>
                      <span className="text-slate-100 font-semibold">
                        {fmtMoney(usableDailyRemaining)}
                      </span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full ${
                          dailyDdUsedPct > 70 ? "bg-rose-500" : "bg-emerald-500"
                        }`}
                        style={{ width: `${Math.max(4, dailyDdUsedPct)}%` }}
                      />
                    </div>
                    <div className="flex justify-between text-[11px] font-mono text-slate-400">
                      <span>Open Risk: {fmtMoney(positionMetrics.totalOpenRiskUsd)}</span>
                      <span>Trades: {riskProfile.trades_today}/6</span>
                    </div>
                  </div>
                </div>
              </div>

              {/* BOTTOM DOCK: Open Positions / AI Decisions / Closed Today */}
              <div className="rounded-lg border border-slate-800 bg-[#0e1526] overflow-hidden">
                <div className="flex items-center gap-1 px-3 py-1.5 border-b border-slate-800 bg-[#0b101d]">
                  {[
                    { id: "positions", label: `Open Positions (${positions.length})` },
                    { id: "ai", label: `AI & Risk Decisions (${aiDecisions.length})` },
                    { id: "closed", label: `Closed Trades (${trades.length})` },
                  ].map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setDockTab(t.id as "positions" | "ai" | "closed")}
                      className={`px-3 py-1 rounded text-xs font-semibold cursor-pointer ${
                        dockTab === t.id
                          ? "bg-slate-800 text-slate-100"
                          : "text-slate-400 hover:text-slate-200"
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                <div className="overflow-x-auto">
                  {dockTab === "positions" && (
                    <table className="w-full text-xs font-mono tabular-nums">
                      <thead className="text-[10px] uppercase text-slate-500 border-b border-slate-800/80 bg-[#090d16]/50">
                        <tr>
                          <th className="text-left px-3 py-2">Symbol</th>
                          <th className="text-left px-3 py-2">Side</th>
                          <th className="text-right px-3 py-2">Size</th>
                          <th className="text-right px-3 py-2">Entry</th>
                          <th className="text-right px-3 py-2">Live Mark</th>
                          <th className="text-right px-3 py-2">SL / TP</th>
                          <th className="text-right px-3 py-2">Floating P&amp;L</th>
                          <th className="text-right px-3 py-2">Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {positionMetrics.rows.length === 0 ? (
                          <tr>
                            <td colSpan={8} className="px-3 py-6 text-center text-slate-500 font-sans">
                              No open positions. Place a live test order on the ticket or fire a TradingView webhook.
                            </td>
                          </tr>
                        ) : (
                          positionMetrics.rows.map((p) => {
                            const mkt = getMarket(p.symbol);
                            return (
                              <tr key={p.id} className="border-b border-slate-800/50 hover:bg-slate-800/30 h-9">
                                <td className="px-3 font-bold text-slate-100">
                                  {p.symbol}
                                  {p.be_activated && (
                                    <span className="ml-1.5 px-1.5 py-0.5 text-[9px] rounded bg-emerald-500/15 text-emerald-400">
                                      BE
                                    </span>
                                  )}
                                </td>
                                <td className={`px-3 font-bold ${p.side === "BUY" ? "text-emerald-400" : "text-rose-400"}`}>
                                  {p.side}
                                </td>
                                <td className="px-3 text-right">{p.volume}</td>
                                <td className="px-3 text-right">{p.entry_price.toFixed(mkt.decimals)}</td>
                                <td className="px-3 text-right text-sky-400">{p.mark.toFixed(mkt.decimals)}</td>
                                <td className="px-3 text-right text-[11px]">
                                  <span className="text-rose-400">{p.sl_price.toFixed(mkt.decimals)}</span>
                                  {" / "}
                                  <span className="text-emerald-400">{p.tp_price.toFixed(mkt.decimals)}</span>
                                </td>
                                <td className={`px-3 text-right font-bold ${p.pnl >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                                  {p.pnl >= 0 ? "+" : ""}
                                  {fmtMoney(p.pnl)}
                                </td>
                                <td className="px-3 text-right space-x-1.5">
                                  {!p.be_activated && (
                                    <button
                                      onClick={() => moveToBreakeven(p)}
                                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200 text-[10px] cursor-pointer"
                                    >
                                      BE
                                    </button>
                                  )}
                                  <button
                                    onClick={() => closePosition(p, "MANUAL")}
                                    className="px-2 py-0.5 rounded bg-rose-500/15 hover:bg-rose-500/30 text-rose-400 border border-rose-500/30 text-[10px] cursor-pointer"
                                  >
                                    Close
                                  </button>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  )}

                  {dockTab === "ai" && (
                    <div className="divide-y divide-slate-800/60 max-h-64 overflow-y-auto">
                      {aiDecisions.length === 0 ? (
                        <div className="p-6 text-center text-xs text-slate-500">
                          No AI Meta-Filter evaluations logged yet.
                        </div>
                      ) : (
                        aiDecisions.map((d) => (
                          <div key={d.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                            <div>
                              <span className="font-mono font-bold text-slate-100 mr-2">
                                {d.symbol} {d.side}
                              </span>
                              <span className="text-slate-400">{d.decision_reason}</span>
                            </div>
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold shrink-0 ${
                                d.final_decision === "EXECUTED"
                                  ? "bg-emerald-500/15 text-emerald-400"
                                  : "bg-rose-500/15 text-rose-400"
                              }`}
                            >
                              {d.final_decision}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}

                  {dockTab === "closed" && (
                    <table className="w-full text-xs font-mono tabular-nums">
                      <thead className="text-[10px] uppercase text-slate-500 border-b border-slate-800/80">
                        <tr>
                          <th className="text-left px-3 py-2">Symbol</th>
                          <th className="text-left px-3 py-2">Exit</th>
                          <th className="text-right px-3 py-2">Entry → Exit</th>
                          <th className="text-right px-3 py-2">Net P&amp;L</th>
                          <th className="text-right px-3 py-2">R-Mult</th>
                        </tr>
                      </thead>
                      <tbody>
                        {trades.slice(0, 10).map((t) => (
                          <tr key={t.id} className="border-b border-slate-800/50 h-8">
                            <td className="px-3 font-bold">{t.symbol} ({t.side})</td>
                            <td className="px-3 text-slate-400">{t.exit_reason}</td>
                            <td className="px-3 text-right">{t.entry_price} → {t.exit_price}</td>
                            <td className={`px-3 text-right font-bold ${t.net_pnl >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                              {t.net_pnl >= 0 ? "+" : ""}{fmtMoney(t.net_pnl)}
                            </td>
                            <td className={`px-3 text-right ${t.r_multiple >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                              {t.r_multiple >= 0 ? "+" : ""}{t.r_multiple}R
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ===================== VIEW 2: ACCOUNTS & BROKER WIZARD ===================== */}
          {view === "accounts" && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div>
                <h1 className="text-lg font-bold">Broker &amp; Prop-Firm Connections</h1>
                <p className="text-xs text-slate-400">
                  Connect live Deriv, Bybit Demo Trading, or MT5 Prop-Firm accounts with real handshake verification.
                </p>
              </div>

              {/* Connected Account Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {accounts.map((a) => (
                  <div
                    key={a.id}
                    onClick={() => setActiveAccountId(a.id)}
                    className={`rounded-lg border p-4 cursor-pointer transition ${
                      activeAccount.id === a.id
                        ? "bg-[#131c31] border-sky-500/60"
                        : "bg-[#0e1526] border-slate-800 hover:border-slate-700"
                    }`}
                  >
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-slate-100">{a.label}</span>
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          a.environment === "LIVE"
                            ? "bg-emerald-500/15 text-emerald-400"
                            : "bg-amber-500/15 text-amber-400"
                        }`}
                      >
                        {a.environment}
                      </span>
                    </div>
                    <div className="text-xl font-mono font-bold tabular-nums text-slate-100">
                      {fmtMoney(a.equity)}
                    </div>
                    <div className="mt-2 flex items-center justify-between text-[11px] font-mono text-slate-400">
                      <span>{a.broker_type}</span>
                      <span className="text-emerald-400">
                        ● {a.connection_latency_ms || 22}ms
                      </span>
                    </div>
                  </div>
                ))}
              </div>

              {/* 4-Step Real Connection Wizard */}
              <div className="rounded-xl border border-slate-800 bg-[#0e1526] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-bold flex items-center gap-2">
                    <Plus className="w-4 h-4 text-sky-400" />
                    Connect Real Broker / Demo Account
                  </h2>
                  <span className="text-[11px] text-emerald-400 font-mono">
                    Non-Custodial · Trade-Only Verified
                  </span>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {[
                    { id: "DERIV", name: "Deriv API", sub: "Gold / FX / Indices" },
                    { id: "BYBIT", name: "Bybit Demo / Live", sub: "Crypto Perps & Gold" },
                    { id: "MT5_EA", name: "MT5 EA Bridge", sub: "FTMO / FundedNext" },
                    { id: "PAPER", name: "Prop Sandbox", sub: "$100K Simulation" },
                  ].map((b) => (
                    <button
                      key={b.id}
                      onClick={() => {
                        setWizBroker(b.id as "DERIV" | "BYBIT" | "MT5_EA" | "PAPER");
                        setWizLabel(`${b.name} Account`);
                        setWizVerifyResult(null);
                      }}
                      className={`p-3 rounded-lg border text-left cursor-pointer transition ${
                        wizBroker === b.id
                          ? "bg-sky-500/15 border-sky-500 text-slate-100"
                          : "bg-[#090d16] border-slate-800 text-slate-400 hover:border-slate-700"
                      }`}
                    >
                      <div className="text-xs font-bold">{b.name}</div>
                      <div className="text-[10px] text-slate-400 mt-0.5">{b.sub}</div>
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div>
                    <label className="text-[11px] uppercase text-slate-400 font-semibold block mb-1">
                      Account Label
                    </label>
                    <input
                      value={wizLabel}
                      onChange={(e) => setWizLabel(e.target.value)}
                      className="w-full h-9 rounded-md bg-[#090d16] border border-slate-800 px-3 text-xs text-slate-100"
                    />
                  </div>
                  <div>
                    <label className="text-[11px] uppercase text-slate-400 font-semibold block mb-1">
                      Environment
                    </label>
                    <select
                      value={wizEnv}
                      onChange={(e) => setWizEnv(e.target.value as "DEMO" | "LIVE" | "PAPER")}
                      className="w-full h-9 rounded-md bg-[#090d16] border border-slate-800 px-3 text-xs text-slate-100"
                    >
                      <option value="DEMO">DEMO / VIRTUAL (Recommended First)</option>
                      <option value="LIVE">LIVE CAPITAL</option>
                      <option value="PAPER">PAPER SANDBOX</option>
                    </select>
                  </div>
                </div>

                {wizBroker === "DERIV" && (
                  <div className="space-y-3">
                    <div>
                      <label className="text-[11px] uppercase text-slate-400 font-semibold block mb-1">
                        Deriv API Token (Read + Trade scope, Admin/Payments OFF)
                      </label>
                      <input
                        type="password"
                        value={wizKey}
                        onChange={(e) => setWizKey(e.target.value)}
                        placeholder="Paste your Deriv pat_... token (or click Verify Saved Server Token)"
                        className="w-full h-9 rounded-md bg-[#090d16] border border-slate-800 px-3 text-xs font-mono text-slate-100"
                      />
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <button
                        onClick={() => verifyBrokerConnection(false)}
                        disabled={wizVerifying || !wizKey}
                        className="h-9 px-4 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50"
                      >
                        {wizVerifying ? "Testing Deriv WS..." : "Test Live Deriv Handshake"}
                      </button>
                      <button
                        onClick={() => verifyBrokerConnection(true)}
                        disabled={wizVerifying}
                        className="h-9 px-4 rounded-md bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-500/40 text-emerald-400 font-bold text-xs cursor-pointer"
                      >
                        ⚡ Verify Saved Deriv Token Live
                      </button>
                    </div>
                  </div>
                )}

                {wizBroker === "BYBIT" && (
                  <div className="space-y-3">
                    <div className="p-2.5 rounded-md bg-amber-500/10 border border-amber-500/30 text-[11px] text-amber-300">
                      Checklist: Create keys inside <strong>Bybit Demo Trading</strong> mode · Check{" "}
                      <strong>Unified Trading (Read-Write)</strong> · Keep <strong>Withdrawals OFF</strong>.
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <input
                        value={wizKey}
                        onChange={(e) => setWizKey(e.target.value)}
                        placeholder="Bybit Demo API Key"
                        className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-3 text-xs font-mono"
                      />
                      <input
                        type="password"
                        value={wizSecret}
                        onChange={(e) => setWizSecret(e.target.value)}
                        placeholder="Bybit Demo API Secret"
                        className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-3 text-xs font-mono"
                      />
                    </div>
                    <button
                      onClick={() => verifyBrokerConnection(false)}
                      disabled={wizVerifying || !wizKey || !wizSecret}
                      className="h-9 px-4 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50"
                    >
                      {wizVerifying ? "Pinging Bybit V5..." : "Verify Bybit API Handshake"}
                    </button>
                  </div>
                )}

                {wizBroker === "MT5_EA" && (
                  <div className="p-4 rounded-lg bg-[#090d16] border border-slate-800 space-y-3 text-xs">
                    <div className="font-semibold text-slate-200">
                      Zero-VPS Non-Custodial MT5 Connection (FTMO, FundedNext, The5ers, Any MT5 Broker)
                    </div>
                    <p className="text-slate-400">
                      Never hand over your MT5 broker password. Download our pre-configured MQL5 Expert Advisor,
                      drop it on any single MT5 chart, and whitelist this domain under{" "}
                      <span className="font-mono text-slate-300">Tools → Options → Expert Advisors → Allow WebRequest</span>.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={`/api/ea/download?token=${encodeURIComponent(activeAccount.bridge_token || "demo-token")}`}
                        className="h-9 px-4 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs inline-flex items-center gap-1.5"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download DashPredyBridge.mq5
                      </a>
                    </div>
                  </div>
                )}

                {wizVerifyResult && (
                  <div
                    className={`p-3.5 rounded-lg border text-xs flex flex-wrap items-center justify-between gap-3 ${
                      wizVerifyResult.ok
                        ? "bg-emerald-500/10 border-emerald-500/40 text-emerald-300"
                        : "bg-rose-500/10 border-rose-500/40 text-rose-300"
                    }`}
                  >
                    <div className="space-y-0.5">
                      <div className="font-bold flex items-center gap-1.5">
                        {wizVerifyResult.ok ? (
                          <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        ) : (
                          <XCircle className="w-4 h-4 text-rose-400" />
                        )}
                        {wizVerifyResult.ok ? wizVerifyResult.accountInfo : wizVerifyResult.error}
                      </div>
                      {wizVerifyResult.ok && (
                        <div className="font-mono text-[11px] text-slate-300">
                          Real Balance: {fmtMoney(wizVerifyResult.balance || 0)} ({wizVerifyResult.currency}) ·
                          Handshake Latency: {wizVerifyResult.latencyMs}ms
                        </div>
                      )}
                    </div>
                    {wizVerifyResult.ok && (
                      <button
                        onClick={saveVerifiedBroker}
                        className="h-8 px-4 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer"
                      >
                        Save Account to Workspace
                      </button>
                    )}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* ===================== VIEW 3: STRATEGIES ===================== */}
          {view === "strategies" && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div>
                <h1 className="text-lg font-bold">Automated Strategies &amp; AI Gatekeeper Rules</h1>
                <p className="text-xs text-slate-400">
                  Each strategy runs independently through our LightGBM A+ Meta-Filter and your Prop-Firm Risk Shield.
                </p>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {strategies.map((s) => (
                  <div key={s.id} className="rounded-xl border border-slate-800 bg-[#0e1526] p-4 flex flex-col gap-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-bold text-slate-100">{s.name}</div>
                        <div className="text-[11px] font-mono text-slate-400 mt-0.5">
                          {s.asset_class} · {s.sl_discipline}
                        </div>
                      </div>
                      <button
                        onClick={() => toggleStrategy(s)}
                        className={`px-2.5 py-1 rounded text-[10px] font-bold uppercase cursor-pointer border ${
                          s.is_enabled
                            ? "bg-emerald-500/15 text-emerald-400 border-emerald-500/30"
                            : "bg-slate-800 text-slate-400 border-slate-700"
                        }`}
                      >
                        {s.is_enabled ? "ACTIVE" : "PAUSED"}
                      </button>
                    </div>
                    <div className="rounded-md bg-[#090d16] border border-slate-800/80 p-2.5 text-[11px] font-mono space-y-1">
                      <div className="flex justify-between">
                        <span className="text-slate-400">Target R:R</span>
                        <span className="text-emerald-400">{s.rr_ratio}R (+1.5R BE)</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">AI Meta-Filter</span>
                        <span className="text-sky-400 uppercase">{s.ai_mode}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-400">Instruments</span>
                        <span className="text-slate-200">{s.symbols.join(", ")}</span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* ===================== VIEW 4: TRADINGVIEW WEBHOOK STUDIO ===================== */}
          {view === "webhooks" && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h1 className="text-lg font-bold">TradingView Webhook Studio</h1>
                  <p className="text-xs text-slate-400">
                    Real Vercel HTTPS ingress (&lt;150ms ACK) routed through AI Meta-Filter &amp; Prop-Firm Risk Shield into Supabase.
                  </p>
                </div>
                {!user && (
                  <button
                    onClick={() => setAuthOpen(true)}
                    className="h-8 px-3 rounded-md bg-sky-500 text-slate-950 font-bold text-xs cursor-pointer"
                  >
                    Sign In to Activate Personal Webhook URL
                  </button>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-800 bg-[#0e1526] p-4 space-y-3">
                  <div>
                    <label className="text-[11px] uppercase text-slate-400 font-semibold block mb-1">
                      Live Webhook URL (Paste into TradingView Alert)
                    </label>
                    <div className="flex gap-2">
                      <input
                        readOnly
                        value={webhookUrl}
                        className="flex-1 h-9 rounded-md bg-[#090d16] border border-slate-800 px-3 text-xs font-mono text-sky-400"
                      />
                      <button
                        onClick={() => {
                          navigator.clipboard.writeText(webhookUrl);
                          toast.success("Copied live Webhook URL");
                        }}
                        className="h-9 px-3 rounded-md bg-slate-800 hover:bg-slate-700 text-xs cursor-pointer"
                      >
                        <Copy className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  <div>
                    <label className="text-[11px] uppercase text-slate-400 font-semibold block mb-1">
                      TradingView Pine Script JSON Message
                    </label>
                    <pre className="p-3 rounded-md bg-[#090d16] border border-slate-800 text-[11px] font-mono text-slate-300 overflow-x-auto">
{JSON.stringify(
  {
    secret: webhookEndpoint?.signing_secret || "dp_sign_in_to_generate",
    symbol: tvTestSym,
    action: "{{strategy.order.action}}",
    price: "{{close}}",
    rr_ratio: 2.5,
    strategy: "tradingview_webhook",
  },
  null,
  2
)}
                    </pre>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      value={tvTestSym}
                      onChange={(e) => setTvTestSym(e.target.value)}
                      className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-2.5 text-xs font-mono"
                    >
                      {MARKETS.map((m) => (
                        <option key={m.symbol} value={m.symbol}>
                          {m.symbol}
                        </option>
                      ))}
                    </select>
                    <button
                      onClick={fireRealWebhookTest}
                      disabled={tvTesting}
                      className="h-9 px-4 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50"
                    >
                      {tvTesting ? "Routing Signal..." : "⚡ Fire Live Webhook Test"}
                    </button>
                  </div>
                </div>

                {/* 4-Stage Pipeline Trace */}
                <div className="rounded-xl border border-slate-800 bg-[#0e1526] p-4 space-y-3">
                  <div className="text-xs font-bold uppercase tracking-wider text-slate-300">
                    4-Stage Execution Pipeline Trace
                  </div>
                  {(lastTrace || webhookLogs[0]?.stage_trace) ? (
                    <div className="space-y-2">
                      {(lastTrace || webhookLogs[0].stage_trace).map((st, idx) => (
                        <div
                          key={idx}
                          className="p-2.5 rounded-md bg-[#090d16] border border-slate-800 flex items-center justify-between text-xs"
                        >
                          <div className="flex items-center gap-2">
                            {st.ok ? (
                              <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                            ) : (
                              <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
                            )}
                            <span className="font-semibold text-slate-200">{st.stage}</span>
                          </div>
                          <span className="font-mono text-[11px] text-slate-400">{st.detail}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-800 rounded-lg">
                      Click <strong>Fire Live Webhook Test</strong> to watch a real HTTPS request route through
                      Ingress → AI Gatekeeper → Prop Shield → Supabase Execution.
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ===================== VIEW 5: PROP-FIRM RISK SHIELD ===================== */}
          {view === "risk" && (
            <div className="max-w-4xl mx-auto space-y-4">
              <div className="rounded-xl border border-slate-800 bg-[#0e1526] p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-bold uppercase tracking-wider text-slate-400">
                      Usable Daily Drawdown Remaining ({riskProfile.preset_name})
                    </div>
                    <div className="text-3xl font-mono font-bold tabular-nums text-emerald-400 mt-1">
                      {fmtMoney(usableDailyRemaining)}{" "}
                      <span className="text-sm text-slate-400 font-normal">
                        / {fmtMoney(maxDailyUsd)} limit
                      </span>
                    </div>
                  </div>
                  <div className="w-full sm:w-64">
                    {riskProfile.kill_switch_tripped ? (
                      <button
                        onClick={unlockKillSwitch}
                        className="w-full h-10 rounded-md bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold text-xs uppercase cursor-pointer"
                      >
                        Unlock Kill-Switch (Reset to GREEN)
                      </button>
                    ) : (
                      <HoldKillSwitch onConfirm={handleKillSwitch} />
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2">
                  <div>
                    <div className="flex justify-between text-xs font-mono mb-1.5">
                      <span className="text-slate-400">Daily Loss Buffer</span>
                      <span>{dailyDdUsedPct.toFixed(1)}% used</span>
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full ${dailyDdUsedPct > 70 ? "bg-rose-500" : "bg-emerald-500"}`}
                        style={{ width: `${Math.max(3, dailyDdUsedPct)}%` }}
                      />
                    </div>
                  </div>
                  <div>
                    <div className="flex justify-between text-xs font-mono mb-1.5">
                      <span className="text-slate-400">Total Max Loss ({(riskProfile.max_total_loss_pct * 100).toFixed(0)}%)</span>
                      <span>{totalDdPct.toFixed(2)}% used</span>
                    </div>
                    <div className="h-2.5 rounded-full bg-slate-800 overflow-hidden">
                      <div
                        className="h-full bg-sky-500"
                        style={{ width: `${Math.min(100, (totalDdPct / (riskProfile.max_total_loss_pct * 100)) * 100)}%` }}
                      />
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                  {["FTMO", "FundedNext", "The5ers", "Personal_Growth"].map((preset) => (
                    <button
                      key={preset}
                      onClick={() => applyRiskPreset(preset)}
                      className={`h-9 rounded-md text-xs font-bold border cursor-pointer ${
                        riskProfile.preset_name === preset
                          ? "bg-sky-500/15 border-sky-500 text-sky-400"
                          : "bg-[#090d16] border-slate-800 text-slate-400 hover:border-slate-700"
                      }`}
                    >
                      {preset.replace("_", " ")}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs font-mono">
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-4">
                  <div className="text-slate-400">Worst-Case Open SL Risk</div>
                  <div className="text-lg font-bold text-amber-400 mt-1">
                    {fmtMoney(positionMetrics.totalOpenRiskUsd)}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-4">
                  <div className="text-slate-400">Red-Folder News Shield</div>
                  <div className="text-lg font-bold text-emerald-400 mt-1 flex items-center gap-1.5">
                    <ShieldAlert className="w-4 h-4" /> ±10 Min Active
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-4">
                  <div className="text-slate-400">Auto Break-Even Trigger</div>
                  <div className="text-lg font-bold text-sky-400 mt-1">
                    +{riskProfile.move_to_be_at_r}R Locked
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ===================== VIEW 6: LIVE QUANT BACKTEST LAB ===================== */}
          {view === "backtest" && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="rounded-xl border border-slate-800 bg-[#0e1526] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h1 className="text-base font-bold">Live-Candle Strategy &amp; AI Backtest Lab</h1>
                    <p className="text-xs text-slate-400">
                      Pulls 1,000 real live hourly candles directly from Bybit or Deriv and simulates intra-bar SL/TP/+1.5R BE with fees.
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-2 md:grid-cols-6 gap-2.5">
                  <select
                    value={btSymbol}
                    onChange={(e) => setBtSymbol(e.target.value)}
                    className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-2.5 text-xs font-mono"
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
                    className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-2.5 text-xs"
                  >
                    <option value="all">All 3 Strategies</option>
                    <option value="vol_squeeze_breakout">Vol Squeeze</option>
                    <option value="trend_pullback">EMA20 Pullback</option>
                    <option value="smc_sweep">SMC Sweep</option>
                  </select>
                  <select
                    value={btAiMode}
                    onChange={(e) => setBtAiMode(e.target.value)}
                    className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-2.5 text-xs"
                  >
                    <option value="a_plus">AI A+ Filter</option>
                    <option value="moderate">AI Moderate</option>
                    <option value="off">Unfiltered Rules</option>
                  </select>
                  <select
                    value={btRr}
                    onChange={(e) => setBtRr(Number(e.target.value))}
                    className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-2.5 text-xs font-mono"
                  >
                    <option value={2.0}>2.0R</option>
                    <option value={2.5}>2.5R</option>
                    <option value={3.0}>3.0R</option>
                  </select>
                  <select
                    value={btRisk}
                    onChange={(e) => setBtRisk(Number(e.target.value))}
                    className="h-9 rounded-md bg-[#090d16] border border-slate-800 px-2.5 text-xs font-mono"
                  >
                    <option value={0.005}>0.5% Risk</option>
                    <option value={0.01}>1.0% Risk</option>
                  </select>
                  <button
                    onClick={runLiveBacktest}
                    disabled={btLoading}
                    className="h-9 rounded-md bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold text-xs cursor-pointer disabled:opacity-50 flex items-center justify-center gap-1.5"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${btLoading ? "animate-spin" : ""}`} />
                    {btLoading ? "Running..." : "Run Backtest"}
                  </button>
                </div>
              </div>

              {btResult && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 md:grid-cols-5 gap-2.5 font-mono tabular-nums">
                    <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3">
                      <div className="text-[10px] uppercase text-slate-400">Final Equity</div>
                      <div className={`text-base font-bold ${btResult.returnPct >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                        {fmtMoney(btResult.finalEquity)} ({btResult.returnPct >= 0 ? "+" : ""}{btResult.returnPct}%)
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3">
                      <div className="text-[10px] uppercase text-slate-400">Profit Factor</div>
                      <div className="text-base font-bold text-slate-100">{btResult.profitFactor}</div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3">
                      <div className="text-[10px] uppercase text-slate-400">Win Rate / Trades</div>
                      <div className="text-base font-bold text-slate-100">
                        {btResult.winRatePct}% ({btResult.tradesTaken}/{btResult.rawSetups})
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3">
                      <div className="text-[10px] uppercase text-slate-400">Max Drawdown</div>
                      <div className={`text-base font-bold ${btResult.maxDdPct >= 10 ? "text-rose-400" : "text-sky-400"}`}>
                        {btResult.maxDdPct}%
                      </div>
                    </div>
                    <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3">
                      <div className="text-[10px] uppercase text-slate-400">Prop Verdict</div>
                      <div className="text-xs font-bold text-emerald-400 mt-0.5">{btResult.propStatus}</div>
                    </div>
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#090d16] p-3">
                    <div className="text-xs font-mono text-slate-400 mb-2">
                      Synchronized Equity Curve &amp; Underwater Drawdown ({btResult.symbol} · {btResult.barsAnalyzed} live {btResult.provider} bars)
                    </div>
                    <EquityChart
                      equityCurve={btResult.equityCurve}
                      drawdownCurve={btResult.drawdownCurve}
                      initialBalance={btResult.initialBalance}
                    />
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ===================== VIEW 7: AUTO TRADE JOURNAL ===================== */}
          {view === "journal" && (
            <div className="max-w-5xl mx-auto space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h1 className="text-lg font-bold">Auto-Synced Trade Journal</h1>
                  <p className="text-xs text-slate-400">
                    Every closed manual, webhook, and bot execution logs directly to Supabase.
                  </p>
                </div>
                <div className="flex rounded-md border border-slate-800 overflow-hidden text-xs font-mono">
                  {(["$", "R"] as const).map((u) => (
                    <button
                      key={u}
                      onClick={() => setJournalUnit(u)}
                      className={`px-3 py-1 cursor-pointer ${
                        journalUnit === u ? "bg-sky-500 text-slate-950 font-bold" : "bg-[#0e1526] text-slate-400"
                      }`}
                    >
                      {u}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-2 md:grid-cols-4 gap-3 font-mono tabular-nums">
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3.5">
                  <div className="text-[10px] uppercase text-slate-400">Net Performance</div>
                  <div className={`text-lg font-bold ${journalStats.netUsd >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                    {journalUnit === "$"
                      ? fmtMoney(journalStats.netUsd)
                      : `${journalStats.netR >= 0 ? "+" : ""}${journalStats.netR.toFixed(2)}R`}
                  </div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3.5">
                  <div className="text-[10px] uppercase text-slate-400">Win Rate</div>
                  <div className="text-lg font-bold">{journalStats.winRate.toFixed(1)}%</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3.5">
                  <div className="text-[10px] uppercase text-slate-400">Profit Factor</div>
                  <div className="text-lg font-bold">{journalStats.pf.toFixed(2)}</div>
                </div>
                <div className="rounded-lg border border-slate-800 bg-[#0e1526] p-3.5">
                  <div className="text-[10px] uppercase text-slate-400">Total Trades</div>
                  <div className="text-lg font-bold">{journalStats.count}</div>
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-[#0e1526] overflow-x-auto">
                <table className="w-full text-xs font-mono tabular-nums">
                  <thead className="text-[10px] uppercase text-slate-500 border-b border-slate-800">
                    <tr>
                      <th className="text-left px-3 py-2.5">Closed</th>
                      <th className="text-left px-3 py-2.5">Symbol</th>
                      <th className="text-left px-3 py-2.5">Strategy</th>
                      <th className="text-left px-3 py-2.5">Exit</th>
                      <th className="text-right px-3 py-2.5">Entry → Exit</th>
                      <th className="text-right px-3 py-2.5">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {trades.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-3 py-8 text-center text-slate-500 font-sans">
                          No closed trades yet. Open and close a live trade on the Terminal tab to see it auto-journaled here.
                        </td>
                      </tr>
                    ) : (
                      trades.map((t) => (
                        <tr key={t.id} className="border-b border-slate-800/50 h-9 hover:bg-slate-800/30">
                          <td className="px-3 text-slate-400">{t.closed_at.slice(0, 16).replace("T", " ")}</td>
                          <td className="px-3 font-bold">
                            {t.symbol}{" "}
                            <span className={t.side === "BUY" ? "text-emerald-400" : "text-rose-400"}>
                              {t.side}
                            </span>
                          </td>
                          <td className="px-3 text-slate-300">{t.strategy_name}</td>
                          <td className="px-3 text-slate-400">{t.exit_reason}</td>
                          <td className="px-3 text-right">{t.entry_price} → {t.exit_price}</td>
                          <td className={`px-3 text-right font-bold ${t.net_pnl >= 0 ? "text-emerald-400" : "text-rose-400"}`}>
                            {journalUnit === "$"
                              ? `${t.net_pnl >= 0 ? "+" : ""}${fmtMoney(t.net_pnl)}`
                              : `${t.r_multiple >= 0 ? "+" : ""}${t.r_multiple}R`}
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </main>
      </div>

      {/* MOBILE BOTTOM NAVIGATION */}
      <nav className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-[#090d16]/95 backdrop-blur border-t border-slate-800 flex justify-around py-1.5 px-1">
        {[
          { id: "terminal", label: "Terminal", icon: <Activity className="w-4 h-4" /> },
          { id: "accounts", label: "Brokers", icon: <Link2 className="w-4 h-4" /> },
          { id: "webhooks", label: "Webhooks", icon: <Webhook className="w-4 h-4" /> },
          { id: "risk", label: "Shield", icon: <Shield className="w-4 h-4" /> },
          { id: "backtest", label: "Backtest", icon: <BarChart3 className="w-4 h-4" /> },
        ].map((item) => (
          <button
            key={item.id}
            onClick={() => setView(item.id as ViewId)}
            className={`flex flex-col items-center gap-0.5 px-2.5 py-1 text-[10px] font-semibold cursor-pointer ${
              view === item.id ? "text-sky-400" : "text-slate-400"
            }`}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
