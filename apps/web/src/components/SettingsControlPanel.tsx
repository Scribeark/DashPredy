"use client";

import { useState } from "react";
import { Bell, Save, Server, Shield, Sliders, Terminal } from "lucide-react";
import { toast } from "sonner";
import { useTheme } from "./ThemeProvider";
import HoldKillSwitch from "./HoldKillSwitch";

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
  onChange: (next: UserSettingsState) => void;
  onSave: (next: UserSettingsState) => Promise<void>;
  onEmergencyFlatten: () => Promise<void>;
  shieldLocked: boolean;
  onUnlockShield: () => void;
}

type SettingsTab = "general" | "sizing" | "risk" | "automation" | "alerts";

export default function SettingsControlPanel({
  settings,
  onChange,
  onSave,
  onEmergencyFlatten,
  shieldLocked,
  onUnlockShield,
}: Props) {
  const { theme, setTheme } = useTheme();
  const [tab, setTab] = useState<SettingsTab>("sizing");
  const [saving, setSaving] = useState(false);

  const update = <K extends keyof UserSettingsState>(key: K, val: UserSettingsState[K]) => {
    onChange({ ...settings, [key]: val });
  };

  const applyPropPreset = (preset: string) => {
    if (preset === "FTMO" || preset === "FundedNext") {
      onChange({
        ...settings,
        prop_preset: preset,
        daily_loss_limit_pct: 3.5,
        max_drawdown_pct: 8.0,
      });
    } else if (preset === "The5ers") {
      onChange({
        ...settings,
        prop_preset: preset,
        daily_loss_limit_pct: 3.2,
        max_drawdown_pct: 6.5,
      });
    } else {
      onChange({ ...settings, prop_preset: preset });
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      await onSave(settings);
      toast.success("Settings saved to your account");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">Global Settings</h2>
          <p className="text-xs text-[var(--text-muted)]">
            All sizing defaults, risk caps, and bot execution rules persist to your account across devices.
          </p>
        </div>
        <button
          type="button"
          onClick={handleSave}
          disabled={saving}
          className="h-10 px-5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-2 cursor-pointer shadow-sm disabled:opacity-50"
        >
          <Save className="w-4 h-4" />
          {saving ? "Saving..." : "Save Changes"}
        </button>
      </div>

      {/* Category Tabs */}
      <div className="flex flex-wrap gap-1.5 p-1.5 rounded-2xl glass-panel">
        {[
          { id: "sizing", label: "Order & Sizing Defaults", icon: Sliders },
          { id: "risk", label: "Risk Guardrails", icon: Shield },
          { id: "automation", label: "Bot & Signal Rules", icon: Server },
          { id: "general", label: "Display & Workspace", icon: Sliders },
          { id: "alerts", label: "Alerts & Local Engine", icon: Bell },
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id as SettingsTab)}
            className={`px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer transition ${
              tab === t.id ? "bg-blue-600 text-white" : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* TAB 1: ORDER & SIZING DEFAULTS */}
      {tab === "sizing" && (
        <section className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Sizing Mode</label>
              <select
                value={settings.sizing_mode}
                onChange={(e) => update("sizing_mode", e.target.value as UserSettingsState["sizing_mode"])}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
              >
                <option value="risk_pct">Risk % of Equity</option>
                <option value="risk_usd">Fixed Dollar Risk ($)</option>
                <option value="fixed_lot">Fixed Lot / Quantity</option>
              </select>
            </div>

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
              <select
                value={settings.default_leverage}
                onChange={(e) => update("default_leverage", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              >
                {[1, 2, 3, 5, 10, 15, 20, 25, 50].map((lv) => (
                  <option key={lv} value={lv}>
                    {lv}x
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Target R:R</label>
              <input
                type="number"
                step="0.1"
                value={settings.default_rr}
                onChange={(e) => update("default_rr", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Order Type</label>
              <select
                value={settings.default_order_type}
                onChange={(e) => update("default_order_type", e.target.value as "Market" | "Limit")}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
              >
                <option value="Market">Market</option>
                <option value="Limit">Limit</option>
              </select>
            </div>

            <label className="flex items-center gap-2.5 text-xs font-medium pt-6 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.lock_size}
                onChange={(e) => update("lock_size", e.target.checked)}
                className="w-4 h-4 accent-blue-600"
              />
              Lock Quantity by default when dragging Stop Loss
            </label>

            <label className="flex items-center gap-2.5 text-xs font-medium pt-6 cursor-pointer">
              <input
                type="checkbox"
                checked={settings.reduce_only_default}
                onChange={(e) => update("reduce_only_default", e.target.checked)}
                className="w-4 h-4 accent-blue-600"
              />
              Attach Reduce-Only on all protective exit legs
            </label>
          </div>
        </section>
      )}

      {/* TAB 2: RISK GUARDRAILS */}
      {tab === "risk" && (
        <div className="space-y-5">
          <section className="glass-panel rounded-2xl p-6 space-y-5">
            <div className="flex flex-wrap gap-2">
              {["FTMO", "FundedNext", "The5ers", "Custom"].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyPropPreset(p)}
                  className={`px-3.5 py-1.5 rounded-xl text-xs font-semibold border cursor-pointer ${
                    settings.prop_preset === p
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-[var(--input-bg)] border-[var(--border)]"
                  }`}
                >
                  {p} Preset
                </button>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div>
                <label className="text-xs font-semibold block mb-1.5">Daily Loss Halt (%)</label>
                <input
                  type="number"
                  step="0.1"
                  value={settings.daily_loss_limit_pct}
                  onChange={(e) => update("daily_loss_limit_pct", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold block mb-1.5">Daily Loss Halt ($)</label>
                <input
                  type="number"
                  step="50"
                  value={settings.daily_loss_limit_usd}
                  onChange={(e) => update("daily_loss_limit_usd", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                />
              </div>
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
                <label className="text-xs font-semibold block mb-1.5">Max Lot / Qty Cap</label>
                <input
                  type="number"
                  step="0.1"
                  value={settings.max_lot_size}
                  onChange={(e) => update("max_lot_size", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold block mb-1.5">Max Open Positions</label>
                <input
                  type="number"
                  min="1"
                  value={settings.max_open_positions}
                  onChange={(e) => update("max_open_positions", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold block mb-1.5">Max Daily Trades</label>
                <input
                  type="number"
                  min="1"
                  value={settings.max_daily_trades}
                  onChange={(e) => update("max_daily_trades", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold block mb-1.5">Loss-Streak Pause</label>
                <input
                  type="number"
                  min="1"
                  value={settings.consecutive_loss_pause}
                  onChange={(e) => update("consecutive_loss_pause", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                />
              </div>
              <div>
                <label className="text-xs font-semibold block mb-1.5">News Pause Window</label>
                <select
                  value={settings.news_window_mins}
                  onChange={(e) => update("news_window_mins", Number(e.target.value))}
                  className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
                >
                  <option value={0}>Disabled</option>
                  <option value={15}>±15 min</option>
                  <option value={30}>±30 min</option>
                  <option value={60}>±60 min</option>
                </select>
              </div>
            </div>
          </section>

          <section className="glass-panel rounded-2xl p-5 border-rose-500/35 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div>
              <div className="text-sm font-bold text-rose-600 dark:text-rose-400">
                Emergency Flatten All Positions
              </div>
              <p className="text-xs text-[var(--text-muted)] mt-0.5">
                Closes all open positions on your connected account and locks bot execution until unlocked.
              </p>
            </div>
            <div className="w-full sm:w-60 shrink-0">
              {shieldLocked ? (
                <button
                  type="button"
                  onClick={onUnlockShield}
                  className="w-full h-10 rounded-xl bg-blue-600 text-white font-bold text-xs uppercase cursor-pointer"
                >
                  Unlock Trading
                </button>
              ) : (
                <HoldKillSwitch onConfirm={onEmergencyFlatten} />
              )}
            </div>
          </section>
        </div>
      )}

      {/* TAB 3: BOT & SIGNAL AUTOMATION */}
      {tab === "automation" && (
        <section className="glass-panel rounded-2xl p-6 space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Default Bot Submission</label>
              <select
                value={settings.bot_submission_mode}
                onChange={(e) =>
                  update("bot_submission_mode", e.target.value as UserSettingsState["bot_submission_mode"])
                }
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
              >
                <option value="approve">Ask Permission Before Entry</option>
                <option value="auto">Auto-Trade Immediately</option>
                <option value="notify_only">Alert Notification Only</option>
              </select>
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Auto-Breakeven Trigger (R)</label>
              <input
                type="number"
                step="0.1"
                value={settings.auto_be_trigger_r}
                onChange={(e) => update("auto_be_trigger_r", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Max Signal Age (sec)</label>
              <input
                type="number"
                step="10"
                value={settings.max_signal_lag_sec}
                onChange={(e) => update("max_signal_lag_sec", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Max Entry Slippage (%)</label>
              <input
                type="number"
                step="0.05"
                value={settings.max_slippage_pct}
                onChange={(e) => update("max_slippage_pct", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>

            <div>
              <label className="text-xs font-semibold block mb-1.5">Trailing Stop Distance (%)</label>
              <input
                type="number"
                step="0.1"
                value={settings.trailing_sl_pct}
                onChange={(e) => update("trailing_sl_pct", Number(e.target.value))}
                className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>
          </div>

          <div className="pt-2 border-t border-[var(--border)] grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
            {[
              { k: "allow_override_entry", label: "Allow Signal Entry Override" },
              { k: "allow_override_sl", label: "Allow Signal Stop-Loss Override" },
              { k: "allow_override_tp", label: "Allow Signal Take-Profit Override" },
              { k: "allow_override_qty", label: "Allow Signal Quantity Override" },
              { k: "auto_be_include_fees", label: "Include Fees in Breakeven Offset" },
              { k: "trailing_sl_enabled", label: "Enable Trailing Stop After +1R" },
            ].map((item) => (
              <label key={item.k} className="flex items-center gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(settings[item.k as keyof UserSettingsState])}
                  onChange={(e) =>
                    update(item.k as keyof UserSettingsState, e.target.checked as never)
                  }
                  className="w-4 h-4 accent-blue-600"
                />
                {item.label}
              </label>
            ))}
          </div>
        </section>
      )}

      {/* TAB 4: DISPLAY & WORKSPACE */}
      {tab === "general" && (
        <section className="glass-panel rounded-2xl p-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div>
            <label className="text-xs font-semibold block mb-1.5">Appearance</label>
            <select
              value={theme}
              onChange={(e) => setTheme(e.target.value as "light" | "dark")}
              className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
            >
              <option value="light">Light Mode</option>
              <option value="dark">Dark Mode</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-semibold block mb-1.5">Default Startup View</label>
            <select
              value={settings.default_view}
              onChange={(e) => update("default_view", e.target.value)}
              className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
            >
              <option value="overview">Overview</option>
              <option value="terminal">Terminal</option>
              <option value="watchlist">Watchlist &amp; Signals</option>
              <option value="bots">Bots</option>
            </select>
          </div>

          <div>
            <label className="text-xs font-semibold block mb-1.5">Daily Drawdown Reset Clock</label>
            <select
              value={settings.rollover_tz}
              onChange={(e) => update("rollover_tz", e.target.value)}
              className="w-full h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs"
            >
              <option value="Europe/Prague">Prague CE(S)T — FTMO</option>
              <option value="UTC">UTC 00:00</option>
              <option value="America/New_York">New York 17:00 Close</option>
              <option value="Africa/Lagos">Lagos WAT (UTC+1)</option>
            </select>
          </div>

          <label className="flex items-center gap-2.5 text-xs font-medium pt-2 cursor-pointer">
            <input
              type="checkbox"
              checked={settings.hide_balances}
              onChange={(e) => update("hide_balances", e.target.checked)}
              className="w-4 h-4 accent-blue-600"
            />
            Mask dollar balances when sharing screen
          </label>
        </section>
      )}

      {/* TAB 5: ALERTS & LOCAL DOCKER ENGINE */}
      {tab === "alerts" && (
        <div className="space-y-5">
          <section className="glass-panel rounded-2xl p-6 space-y-4">
            <div>
              <label className="text-xs font-semibold block mb-1.5">Telegram Chat ID</label>
              <input
                type="text"
                placeholder="e.g. 612940281"
                value={settings.telegram_chat_id || ""}
                onChange={(e) => update("telegram_chat_id", e.target.value)}
                className="w-full max-w-md h-10 rounded-xl bg-[var(--input-bg)] border border-[var(--border)] px-3 text-xs font-mono"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-2">
              {[
                { k: "notify_pending_approval", label: "Pending Approval Requests" },
                { k: "notify_fills", label: "Order Entry Fills" },
                { k: "notify_sl_tp", label: "Stop-Loss & Take-Profit Triggers" },
                { k: "notify_risk_warnings", label: "Daily Drawdown Warnings" },
              ].map((item) => (
                <label key={item.k} className="flex items-center gap-2.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(settings[item.k as keyof UserSettingsState])}
                    onChange={(e) =>
                      update(item.k as keyof UserSettingsState, e.target.checked as never)
                    }
                    className="w-4 h-4 accent-blue-600"
                  />
                  {item.label}
                </label>
              ))}
            </div>
          </section>

          <section className="glass-panel rounded-2xl p-6 space-y-3">
            <div className="text-sm font-bold flex items-center gap-2">
              <Terminal className="w-4 h-4 text-blue-600 dark:text-sky-400" />
              Local Background Engine (macOS Docker)
            </div>
            <p className="text-xs text-[var(--text-muted)]">
              Works from any folder in Terminal (including <code className="font-mono">~</code>):
            </p>
            <div className="rounded-xl bg-slate-900 text-slate-100 p-4 font-mono text-xs space-y-1.5 select-all">
              <div>~/Documents/DASHPREDY/scripts/start_docker_engine.sh</div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
