"use client";

import { useState } from "react";
import { Bell, CheckCircle2, Save, Server, Shield, Sliders, Terminal as CliIcon } from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "./ThemeProvider";
import HoldKillSwitch from "./HoldKillSwitch";
import { DATA_FEED_SOURCES } from "@/lib/markets";
import { RequestedFeedSource } from "@/lib/marketFeeds";
import {
  BrokerDailyDrawdownProfile,
  DEFAULT_BROKER_DRAWDOWN,
  EvaluatedBrokerDrawdown,
} from "@/lib/brokerDrawdown";
import {
  BotLimitsConfig,
  DEFAULT_BOT_LIMITS_CONFIG,
} from "@/lib/portfolioRiskManager";
import {
  AnimatedSection,
  PremiumSelect,
  SegmentedControl,
  TactileButton,
  TactileSwitch,
} from "@/components/ui/Controls";

export interface UserSettingsState {
  default_view: string;
  rollover_tz: string;
  hide_balances: boolean;
  sizing_mode: "risk_pct" | "risk_usd" | "fixed_lot";
  default_risk_pct: number;
  default_risk_usd: number;
  default_fixed_lot: number;
  lock_size: boolean;
  default_leverage: number;
  default_order_type: "Market" | "Limit";
  default_rr: number;
  reduce_only_default: boolean;
  prop_preset: string;
  daily_loss_limit_pct: number;
  daily_loss_limit_usd: number;
  max_drawdown_pct: number;
  max_lot_size: number;
  max_open_positions: number;
  max_daily_trades: number;
  consecutive_loss_pause: number;
  news_window_mins: number;
  bot_submission_mode: "auto" | "approve" | "notify_only";
  allow_override_entry: boolean;
  allow_override_sl: boolean;
  allow_override_tp: boolean;
  allow_override_qty: boolean;
  max_signal_lag_sec: number;
  max_slippage_pct: number;
  auto_be_trigger_r: number;
  auto_be_include_fees: boolean;
  trailing_sl_enabled: boolean;
  trailing_sl_pct: number;
  telegram_chat_id: string;
  notify_pending_approval: boolean;
  notify_fills: boolean;
  notify_sl_tp: boolean;
  notify_risk_warnings: boolean;
}

interface Props {
  settings: UserSettingsState;
  feedSource: RequestedFeedSource;
  onFeedSourceChange: (next: RequestedFeedSource) => void;
  onChange: (next: UserSettingsState) => void;
  onSave: (next: UserSettingsState) => Promise<void>;
  onResetOverridesToGlobal: () => Promise<void>;
  onEmergencyFlatten: () => Promise<void>;
  shieldLocked: boolean;
  onUnlockShield: () => void;
  activeBrokerLabel?: string;
  activeBrokerConnected?: boolean;
  activeBrokerDrawdown?: BrokerDailyDrawdownProfile;
  activeBrokerDrawdownEval?: EvaluatedBrokerDrawdown;
  onUpdateBrokerDrawdown?: (patch: Partial<BrokerDailyDrawdownProfile>) => Promise<void>;
  onResetDailyCap?: () => Promise<void>;
  botLimits?: BotLimitsConfig;
  onUpdateBotLimits?: (patch: Partial<BotLimitsConfig>) => Promise<void>;
}

type SettingsTab = "automation" | "sizing" | "risk" | "general" | "alerts";

const LEVERAGE_OPTS = [1, 2, 3, 5, 10, 15, 20, 25, 50].map((v) => ({
  value: String(v),
  label: `${v}x`,
  badge: v <= 5 ? "Conservative" : v >= 20 ? "High" : undefined,
  badgeTone: (v <= 5 ? "emerald" : "amber") as "emerald" | "amber",
}));

const LANDING_VIEWS = [
  { value: "overview", label: "Overview", subtitle: "Equity, approvals, and open positions" },
  { value: "charts", label: "Charts", subtitle: "Live market charts and order calculator" },
  { value: "watchlist", label: "Watchlist & Signals", subtitle: "Live strategy scanner across 44 pairs" },
  { value: "bots", label: "Bots & Strategies", subtitle: "Active bots, 18 strategies, and custom rules" },
];

const TIMEZONES = [
  { value: "Europe/Prague", label: "CET / Europe (Prague)", subtitle: "FTMO & European prop rollover" },
  { value: "America/New_York", label: "EST / New York", subtitle: "US equity & NY session close" },
  { value: "UTC", label: "UTC (00:00)", subtitle: "Crypto perpetuals daily reset" },
  { value: "Africa/Lagos", label: "WAT / Lagos (UTC+1)", subtitle: "West Africa local time" },
  { value: "Europe/London", label: "GMT / London", subtitle: "London session baseline" },
];

export default function SettingsControlPanel({
  settings,
  feedSource,
  onFeedSourceChange,
  onChange,
  onSave,
  onResetOverridesToGlobal,
  onEmergencyFlatten,
  shieldLocked,
  onUnlockShield,
  activeBrokerLabel,
  activeBrokerConnected,
  activeBrokerDrawdown = DEFAULT_BROKER_DRAWDOWN,
  activeBrokerDrawdownEval,
  onUpdateBrokerDrawdown,
  onResetDailyCap,
  botLimits = DEFAULT_BOT_LIMITS_CONFIG,
  onUpdateBotLimits,
}: Props) {
  const { theme, setTheme } = useTheme();
  const [tab, setTab] = useState<SettingsTab>("automation");
  const [saving, setSaving] = useState(false);

  const update = <K extends keyof UserSettingsState>(key: K, val: UserSettingsState[K]) => {
    onChange({ ...settings, [key]: val });
  };

  const applyRiskPreset = (preset: string) => {
    if (preset === "Conservative") {
      onChange({
        ...settings,
        prop_preset: preset,
        daily_loss_limit_pct: 2.0,
        max_drawdown_pct: 5.0,
      });
      if (activeBrokerConnected && onUpdateBrokerDrawdown) {
        onUpdateBrokerDrawdown({ limitPct: 2.0 });
      }
    } else if (preset === "Balanced") {
      onChange({
        ...settings,
        prop_preset: preset,
        daily_loss_limit_pct: 3.5,
        max_drawdown_pct: 8.0,
      });
      if (activeBrokerConnected && onUpdateBrokerDrawdown) {
        onUpdateBrokerDrawdown({ limitPct: 3.5 });
      }
    } else if (preset === "Aggressive") {
      onChange({
        ...settings,
        prop_preset: preset,
        daily_loss_limit_pct: 5.0,
        max_drawdown_pct: 10.0,
      });
      if (activeBrokerConnected && onUpdateBrokerDrawdown) {
        onUpdateBrokerDrawdown({ limitPct: 5.0 });
      }
    } else {
      onChange({ ...settings, prop_preset: preset });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(settings);
      toast.success("Global settings saved and synced across workspace");
    } finally {
      setSaving(false);
    }
  };

  const modeLabel =
    settings.bot_submission_mode === "auto"
      ? "Auto-Trade"
      : settings.bot_submission_mode === "notify_only"
      ? "Alerts Only"
      : "Ask Permission";

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Global Settings</h2>
          <p className="text-xs text-[var(--text-muted)]">
            Single source of truth for execution mode, sizing defaults, risk caps, and broker market feeds.
          </p>
        </div>
        <TactileButton
          onClick={handleSave}
          disabled={saving}
          className="h-10 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer shadow-md shadow-blue-600/25 disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {saving ? "Saving..." : "Save Global Settings"}
        </TactileButton>
      </div>

      {/* Animated Category Tabs */}
      <SegmentedControl
        value={tab}
        onChange={(v) => setTab(v as SettingsTab)}
        options={[
          { value: "automation", label: "Bot & Signal Rules", dotColor: "bg-blue-500" },
          { value: "sizing", label: "Order & Sizing" },
          { value: "risk", label: "Risk Guardrails" },
          { value: "general", label: "Workspace & Feeds" },
          { value: "alerts", label: "Alerts & Docker" },
        ]}
        size="md"
        className="flex-wrap"
      />

      {/* TAB 1: BOT & SIGNAL RULES (Global Cascade Control) */}
      {tab === "automation" && (
        <AnimatedSection sectionKey="tab-auto" className="glass-panel rounded-2xl p-6 space-y-6">
          <div className="rounded-2xl bg-blue-600/8 border border-blue-500/20 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <Server className="w-4 h-4 text-blue-500" />
                  Global Execution Mode
                </h3>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Every Watchlist pair and Bot set to <strong>Follow Global</strong> automatically runs in{" "}
                  <strong className="text-blue-600 dark:text-sky-400">{modeLabel}</strong> mode.
                </p>
              </div>
              <TactileButton
                onClick={onResetOverridesToGlobal}
                className="h-8 px-3 rounded-xl glass-pill text-[11px] font-semibold hover:border-blue-500/50 cursor-pointer inline-flex items-center gap-1.5"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                Sync All Pairs &amp; Bots to Global
              </TactileButton>
            </div>

            <SegmentedControl
              value={settings.bot_submission_mode}
              onChange={(v) => {
                const next = { ...settings, bot_submission_mode: v };
                onChange(next);
                onSave(next);
                toast.success(
                  `Global execution switched to ${
                    v === "auto" ? "Auto-Trade" : v === "notify_only" ? "Alerts Only" : "Ask Permission"
                  }`
                );
              }}
              options={[
                { value: "approve", label: "Ask Permission First", dotColor: "bg-amber-400" },
                { value: "auto", label: "Auto-Trade", dotColor: "bg-emerald-500" },
                { value: "notify_only", label: "Alerts Only", dotColor: "bg-slate-400" },
              ]}
              fullWidth
              size="md"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Max Signal Lag (sec)</label>
              <input
                type="number"
                value={settings.max_signal_lag_sec}
                onChange={(e) => update("max_signal_lag_sec", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Max Slippage (%)</label>
              <input
                type="number"
                step="0.05"
                value={settings.max_slippage_pct}
                onChange={(e) => update("max_slippage_pct", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Auto-Breakeven (+R)</label>
              <input
                type="number"
                step="0.1"
                value={settings.auto_be_trigger_r}
                onChange={(e) => update("auto_be_trigger_r", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Trailing SL Distance (%)</label>
              <input
                type="number"
                step="0.1"
                value={settings.trailing_sl_pct}
                onChange={(e) => update("trailing_sl_pct", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-2 border-t border-[var(--border)]">
            <TactileSwitch
              checked={settings.allow_override_sl}
              onChange={(v) => update("allow_override_sl", v)}
              label="Allow inline Stop Loss edits"
              description="Edit stops directly on Watchlist rows, signals, and open positions"
              color="emerald"
            />
            <TactileSwitch
              checked={settings.allow_override_tp}
              onChange={(v) => update("allow_override_tp", v)}
              label="Allow inline Take Profit edits"
              description="Adjust targets before approving or executing any setup"
              color="emerald"
            />
            <TactileSwitch
              checked={settings.allow_override_qty}
              onChange={(v) => update("allow_override_qty", v)}
              label="Allow custom Lot / Risk overrides"
              description="Override default position sizing on individual setups"
              color="blue"
            />
            <TactileSwitch
              checked={settings.auto_be_include_fees}
              onChange={(v) => update("auto_be_include_fees", v)}
              label="Include broker fees in Breakeven"
              description="Offsets breakeven slightly in profit to cover round-trip fees"
              color="blue"
            />
            <TactileSwitch
              checked={settings.trailing_sl_enabled}
              onChange={(v) => update("trailing_sl_enabled", v)}
              label="Enable Trailing Stop Loss"
              description="Automatically trail stops once a trade moves in profit"
              color="amber"
            />
          </div>
        </AnimatedSection>
      )}

      {/* TAB 2: ORDER & SIZING DEFAULTS */}
      {tab === "sizing" && (
        <AnimatedSection sectionKey="tab-sizing" className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Sizing Mode</label>
              <SegmentedControl
                value={settings.sizing_mode}
                onChange={(v) => update("sizing_mode", v)}
                options={[
                  { value: "risk_pct", label: "Risk %" },
                  { value: "risk_usd", label: "Risk $" },
                  { value: "fixed_lot", label: "Fixed Lot" },
                ]}
                fullWidth
                size="md"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Order Type</label>
              <SegmentedControl
                value={settings.default_order_type}
                onChange={(v) => update("default_order_type", v)}
                options={[
                  { value: "Market", label: "Market Order" },
                  { value: "Limit", label: "Limit Order" },
                ]}
                fullWidth
                size="md"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Risk (%)</label>
              <input
                type="number"
                step="0.05"
                value={settings.default_risk_pct}
                onChange={(e) => update("default_risk_pct", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Dollar Risk ($)</label>
              <input
                type="number"
                step="10"
                value={settings.default_risk_usd}
                onChange={(e) => update("default_risk_usd", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Fixed Lot / Qty</label>
              <input
                type="number"
                step="0.01"
                value={settings.default_fixed_lot}
                onChange={(e) => update("default_fixed_lot", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Leverage</label>
              <PremiumSelect
                value={String(settings.default_leverage)}
                onChange={(v) => update("default_leverage", Number(v))}
                options={LEVERAGE_OPTS}
                searchable={false}
                size="md"
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[var(--border)] items-center">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Target Reward-to-Risk (R:R)</label>
              <input
                type="number"
                step="0.1"
                value={settings.default_rr}
                onChange={(e) => update("default_rr", Number(e.target.value))}
                className="w-full max-w-xs h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div className="space-y-3">
              <TactileSwitch
                checked={settings.lock_size}
                onChange={(v) => update("lock_size", v)}
                label="Lock Quantity by default"
                description="Editing Stop Loss recalculates Risk $ instead of changing lot size"
                color="amber"
              />
              <TactileSwitch
                checked={settings.reduce_only_default}
                onChange={(v) => update("reduce_only_default", v)}
                label="Reduce-Only on Take Profit orders"
                description="Prevents TP orders from accidentally flipping into reverse positions"
                color="emerald"
              />
            </div>
          </div>
        </AnimatedSection>
      )}

      {/* TAB 3: RISK GUARDRAILS */}
      {tab === "risk" && (
        <AnimatedSection sectionKey="tab-risk" className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold flex items-center gap-2">
                <Shield className="w-4 h-4 text-blue-500" />
                Account Risk Safety Limits
              </h3>
              <p className="text-xs text-[var(--text-muted)]">
                Hard limits enforced before any manual or automated order is routed.
              </p>
            </div>
            <SegmentedControl
              value={
                ["Conservative", "Balanced", "Aggressive", "Custom"].includes(settings.prop_preset)
                  ? settings.prop_preset
                  : "Balanced"
              }
              onChange={(p) => applyRiskPreset(p)}
              options={[
                { value: "Conservative", label: "Conservative" },
                { value: "Balanced", label: "Balanced" },
                { value: "Aggressive", label: "Aggressive" },
                { value: "Custom", label: "Custom" },
              ]}
              size="sm"
            />
          </div>

          {/* Per-Brokerage Mandatory Daily Drawdown Control (strictly tied to active connected broker, auto-releases next day) */}
          <div className="rounded-xl p-4 border border-[var(--border)] bg-black/[0.015] dark:bg-white/[0.02] space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-bold flex flex-wrap items-center gap-2">
                  <span>
                    Daily Drawdown Cap for{" "}
                    <span className="text-blue-600 dark:text-sky-400">
                      {activeBrokerConnected ? activeBrokerLabel || "Active Broker" : "No Active Broker"}
                    </span>
                  </span>
                  <span
                    className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                      activeBrokerDrawdownEval?.isLockedToday
                        ? "bg-rose-500/15 border-rose-500/35 text-rose-600 dark:text-rose-300"
                        : "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                    }`}
                  >
                    {activeBrokerDrawdownEval?.isLockedToday
                      ? `Locked Today · Auto-releases in ${activeBrokerDrawdownEval.resetsInLabel}`
                      : `Mandatory · Resets 00:00 (${settings.rollover_tz})`}
                  </span>
                </div>
                <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                  Required on every connected brokerage account. If hit, only this account&apos;s bots stop for the day and automatically release when the next trading day begins.
                </p>
              </div>
              <div className="flex items-center gap-2">
                {activeBrokerConnected && onResetDailyCap && (
                  <TactileButton
                    onClick={onResetDailyCap}
                    className="h-7 px-2.5 rounded-lg bg-blue-600/15 hover:bg-blue-600/25 border border-blue-500/35 text-blue-600 dark:text-sky-300 text-[11px] font-semibold cursor-pointer"
                  >
                    Reset Today&apos;s Cap
                  </TactileButton>
                )}
                <span className="text-[10px] font-mono font-semibold uppercase px-2.5 py-1 rounded-lg bg-emerald-500/12 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300">
                  Always Active
                </span>
              </div>
            </div>

            {activeBrokerConnected && onUpdateBrokerDrawdown && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="text-xs font-semibold block mb-1.5">
                    Account Daily Drawdown Limit (%)
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.5"
                    max="25"
                    value={activeBrokerDrawdown.limitPct}
                    onChange={(e) =>
                      onUpdateBrokerDrawdown({
                        limitPct: Number(e.target.value) || 3.5,
                      })
                    }
                    className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="text-xs font-semibold block mb-1.5">
                    Optional Hard $ Cap (0 = auto from % of balance)
                  </label>
                  <input
                    type="number"
                    step="50"
                    min="0"
                    value={activeBrokerDrawdown.limitUsd}
                    onChange={(e) =>
                      onUpdateBrokerDrawdown({
                        limitUsd: Math.max(0, Number(e.target.value) || 0),
                      })
                    }
                    className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                  />
                </div>
              </div>
            )}
          </div>

          {/* Optional Bot Trading Limits (All OFF / Unlimited by default — individual + master control toggles) */}
          {(() => {
            const anyLimitOn =
              botLimits.enforceMaxDailyTrades ||
              botLimits.enforceConsecutiveLossPause ||
              botLimits.enforceMaxOpenPositions ||
              botLimits.enforceCorrelationGuard;
            return (
              <div className="rounded-xl p-4 border border-[var(--border)] bg-black/[0.015] dark:bg-white/[0.02] space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold flex flex-wrap items-center gap-2">
                      <span>Optional Bot Trading Limits</span>
                      <span
                        className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
                          anyLimitOn
                            ? "bg-amber-500/15 border-amber-500/30 text-amber-700 dark:text-amber-300"
                            : "bg-emerald-500/15 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                        }`}
                      >
                        {anyLimitOn ? "Custom Limits Active" : "All Limits OFF · Unlimited"}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-muted)] mt-0.5">
                      Turn any optional bot cap OFF to let bots trade freely without restrictions, or switch individual limits ON anytime.
                    </p>
                  </div>
                  {onUpdateBotLimits && (
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] font-semibold text-[var(--text-muted)]">
                        {anyLimitOn ? "Turn All Off" : "Turn All On"}
                      </span>
                      <TactileSwitch
                        checked={anyLimitOn}
                        onChange={(on) =>
                          onUpdateBotLimits({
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
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">Max Daily Bot Trades</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {botLimits.enforceMaxDailyTrades
                            ? `Stops after ${settings.max_daily_trades} bot trades/day`
                            : "OFF — Unlimited trades per day"}
                        </div>
                      </div>
                      <TactileSwitch
                        checked={botLimits.enforceMaxDailyTrades}
                        onChange={(on) => onUpdateBotLimits?.({ enforceMaxDailyTrades: on })}
                        size="sm"
                        color="blue"
                      />
                    </div>
                    {botLimits.enforceMaxDailyTrades && (
                      <input
                        type="number"
                        min="1"
                        value={settings.max_daily_trades}
                        onChange={(e) => update("max_daily_trades", Number(e.target.value))}
                        className="w-full h-9 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                      />
                    )}
                  </div>

                  <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">Consecutive Loss Pause</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {botLimits.enforceConsecutiveLossPause
                            ? `Pauses after ${settings.consecutive_loss_pause} losses in a row`
                            : "OFF — Bots keep scanning after losses"}
                        </div>
                      </div>
                      <TactileSwitch
                        checked={botLimits.enforceConsecutiveLossPause}
                        onChange={(on) => onUpdateBotLimits?.({ enforceConsecutiveLossPause: on })}
                        size="sm"
                        color="blue"
                      />
                    </div>
                    {botLimits.enforceConsecutiveLossPause && (
                      <input
                        type="number"
                        min="1"
                        value={settings.consecutive_loss_pause}
                        onChange={(e) => update("consecutive_loss_pause", Number(e.target.value))}
                        className="w-full h-9 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                      />
                    )}
                  </div>

                  <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">Max Open Positions Cap</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {botLimits.enforceMaxOpenPositions
                            ? `Caps concurrent open trades at ${settings.max_open_positions}`
                            : "OFF — Unlimited concurrent open positions"}
                        </div>
                      </div>
                      <TactileSwitch
                        checked={botLimits.enforceMaxOpenPositions}
                        onChange={(on) => onUpdateBotLimits?.({ enforceMaxOpenPositions: on })}
                        size="sm"
                        color="blue"
                      />
                    </div>
                    {botLimits.enforceMaxOpenPositions && (
                      <input
                        type="number"
                        min="1"
                        value={settings.max_open_positions}
                        onChange={(e) => update("max_open_positions", Number(e.target.value))}
                        className="w-full h-9 rounded-lg bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                      />
                    )}
                  </div>

                  <div className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-semibold">Correlation &amp; Currency-Leg Guard</div>
                        <div className="text-[10px] text-[var(--text-muted)]">
                          {botLimits.enforceCorrelationGuard
                            ? "ON — Caps same-direction correlated & currency pairs"
                            : "OFF — Unrestricted across all pairs"}
                        </div>
                      </div>
                      <TactileSwitch
                        checked={botLimits.enforceCorrelationGuard}
                        onChange={(on) => onUpdateBotLimits?.({ enforceCorrelationGuard: on })}
                        size="sm"
                        color="blue"
                      />
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Max Total Drawdown (%)</label>
              <input
                type="number"
                step="0.5"
                value={settings.max_drawdown_pct}
                onChange={(e) => update("max_drawdown_pct", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">Max Lot / Quantity Cap</label>
              <input
                type="number"
                step="0.1"
                value={settings.max_lot_size}
                onChange={(e) => update("max_lot_size", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div>
              <label className="text-xs font-semibold block mb-1.5">News Cooldown (mins)</label>
              <input
                type="number"
                value={settings.news_window_mins}
                onChange={(e) => update("news_window_mins", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
          </div>

          <div className="pt-4 border-t border-[var(--border)] flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold text-rose-600 dark:text-rose-400">
                Emergency Flatten &amp; Bot Kill-Switch
              </div>
              <div className="text-[11px] text-[var(--text-muted)]">
                Closes all open positions on your connected broker and pauses every active bot.
              </div>
            </div>
            <div className="flex items-center gap-2">
              {shieldLocked && (
                <TactileButton
                  onClick={onUnlockShield}
                  className="h-9 px-3 rounded-xl glass-pill text-xs font-semibold cursor-pointer"
                >
                  Unlock Trading
                </TactileButton>
              )}
              <HoldKillSwitch onConfirm={onEmergencyFlatten} />
            </div>
          </div>
        </AnimatedSection>
      )}

      {/* TAB 4: WORKSPACE & BROKER DATA FEEDS */}
      {tab === "general" && (
        <AnimatedSection sectionKey="tab-general" className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Landing View</label>
              <PremiumSelect
                value={settings.default_view === "terminal" ? "charts" : settings.default_view}
                onChange={(v) => update("default_view", v)}
                options={LANDING_VIEWS}
                searchable={false}
                size="md"
                className="w-full"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Preferred Market Data Feed</label>
              <PremiumSelect
                value={feedSource}
                onChange={(v) => onFeedSourceChange(v as RequestedFeedSource)}
                options={DATA_FEED_SOURCES.map((f) => ({
                  value: f.id,
                  label: f.label,
                  subtitle: f.subtitle,
                }))}
                searchable={false}
                size="md"
                className="w-full"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Daily Rollover Timezone</label>
              <PremiumSelect
                value={settings.rollover_tz}
                onChange={(v) => update("rollover_tz", v)}
                options={TIMEZONES}
                searchable={false}
                size="md"
                className="w-full"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-[var(--border)] items-center">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Appearance</label>
              <SegmentedControl
                value={theme}
                onChange={(v) => setTheme(v as "light" | "dark")}
                options={[
                  { value: "light", label: "Light Mode" },
                  { value: "dark", label: "Dark Mode" },
                ]}
                size="md"
              />
            </div>
            <TactileSwitch
              checked={settings.hide_balances}
              onChange={(v) => update("hide_balances", v)}
              label="Hide Account Balances (Privacy Mode)"
              description="Masks equity and P&L figures across the workspace"
              color="blue"
            />
          </div>
        </AnimatedSection>
      )}

      {/* TAB 5: ALERTS & LOCAL DOCKER ENGINE */}
      {tab === "alerts" && (
        <AnimatedSection sectionKey="tab-alerts" className="space-y-4">
          <section className="glass-panel rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <Bell className="w-4 h-4 text-blue-500" />
              Notifications
            </h3>
            <div className="max-w-md">
              <label className="text-xs font-semibold block mb-1.5">Telegram Chat ID</label>
              <input
                type="text"
                placeholder="e.g. 123456789"
                value={settings.telegram_chat_id || ""}
                onChange={(e) => update("telegram_chat_id", e.target.value)}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 pt-1">
              <TactileSwitch
                checked={settings.notify_pending_approval}
                onChange={(v) => update("notify_pending_approval", v)}
                label="Pending approval alerts"
                color="blue"
              />
              <TactileSwitch
                checked={settings.notify_fills}
                onChange={(v) => update("notify_fills", v)}
                label="Order fills & executions"
                color="emerald"
              />
              <TactileSwitch
                checked={settings.notify_sl_tp}
                onChange={(v) => update("notify_sl_tp", v)}
                label="Stop Loss & Take Profit hits"
                color="amber"
              />
              <TactileSwitch
                checked={settings.notify_risk_warnings}
                onChange={(v) => update("notify_risk_warnings", v)}
                label="Daily loss & risk cap warnings"
                color="rose"
              />
            </div>
          </section>

          <section className="glass-panel rounded-2xl p-6 space-y-4">
            <h3 className="text-sm font-bold flex items-center gap-2">
              <CliIcon className="w-4 h-4 text-blue-500" />
              Local 24/7 Background Engine (Native Python or Docker)
            </h3>
            <p className="text-xs text-[var(--text-muted)]">
              Both options automatically sync with your Global Settings and broker keys. Use{" "}
              <strong>Native Python</strong> on days you don&apos;t want Docker Desktop open (zero extra RAM/disk), or{" "}
              <strong>Docker</strong> for container auto-restart.
            </p>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              <div className="rounded-xl bg-slate-950 text-slate-100 p-4 font-mono text-xs space-y-1.5 overflow-x-auto">
                <div className="text-[10px] uppercase tracking-wider text-emerald-400">
                  Option A · Native Python (No Docker Required)
                </div>
                <div className="text-sky-300 select-all">
                  ~/Documents/DASHPREDY/scripts/start_python_engine.sh
                </div>
                <div className="text-slate-400 text-[11px] select-all">
                  Background mode: ~/Documents/DASHPREDY/scripts/start_python_engine.sh --bg
                </div>
                <div className="text-slate-500 text-[11px] select-all">
                  Stop background: ~/Documents/DASHPREDY/scripts/stop_python_engine.sh
                </div>
              </div>
              <div className="rounded-xl bg-slate-950 text-slate-100 p-4 font-mono text-xs space-y-1.5 overflow-x-auto">
                <div className="text-[10px] uppercase tracking-wider text-sky-400">
                  Option B · Docker Desktop (24/7 Container)
                </div>
                <div className="text-sky-300 select-all">
                  ~/Documents/DASHPREDY/scripts/start_docker_engine.sh
                </div>
                <div className="text-slate-400 text-[11px] select-all">
                  Live logs: docker logs -f dashpredy-engine
                </div>
              </div>
            </div>
          </section>
        </AnimatedSection>
      )}
    </div>
  );
}
