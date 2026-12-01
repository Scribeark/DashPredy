"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  Cpu,
  Crown,
  LogOut,
  RefreshCw,
  Server,
  Shield,
  Sliders,
  Terminal,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { createClient } from "@/lib/supabase/client";
import { ThemeToggle } from "./ThemeProvider";

interface AdminProps {
  actorEmail: string;
  actorRole: string;
  isSuperAdmin: boolean;
}

interface AdminUserRow {
  id: string;
  email: string;
  role: "user" | "admin" | "super_admin";
  subscription_tier: string;
  max_active_bots: number;
  created_at: string;
}

interface CustomStratRow {
  id: string;
  author_email: string | null;
  name: string;
  description_prompt: string;
  timeframe: string;
  symbols: string[];
  dispatch_mode: string;
  is_active: boolean;
  admin_review_status: string;
  rule_spec: { humanSummary?: string; baseEngine?: string };
  created_at: string;
}

interface ModelRow {
  id: string;
  model_name: string;
  asset_family: string;
  version: string;
  artifact_path: string;
  status: string;
  strategies_count: number;
  timeframes: string[];
  oos_net_r: number;
  oos_max_dd_pct: number;
  win_rate_pct: number;
  brier_score: number;
  psi_drift: number;
  notes: string;
  trained_at: string;
}

interface BybitSummary {
  ok: boolean;
  totalEquity?: number;
  usdtBalance?: number;
  unrealisedPnl?: number;
  latencyMs?: number;
  positions?: { symbol: string; side: string; size: number; unrealisedPnl: number }[];
}

type AdminTab = "desk" | "users" | "strategies" | "mlops";

export default function AdminPortal({ actorEmail, actorRole, isSuperAdmin }: AdminProps) {
  const router = useRouter();
  const supabase = createClient();

  const [tab, setTab] = useState<AdminTab>("desk");
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [brokerCount, setBrokerCount] = useState(0);
  const [strategies, setStrategies] = useState<CustomStratRow[]>([]);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [approvalsCount, setApprovalsCount] = useState(0);
  const [bybit, setBybit] = useState<BybitSummary | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [govRes, bybitRes] = await Promise.all([
        fetch("/api/admin/overview", { cache: "no-store" }),
        fetch("/api/bybit/sync", { cache: "no-store" }),
      ]);
      const gov = await govRes.json();
      const bb = await bybitRes.json();
      if (gov.ok) {
        setUsers(gov.users || []);
        setBrokerCount((gov.brokerAccounts || []).length);
        setStrategies(gov.customStrategies || []);
        setModels(gov.models || []);
        setApprovalsCount((gov.approvals || []).length);
      }
      setBybit(bb);
    } catch {
      toast.error("Failed to refresh admin telemetry");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const updateUserRole = async (userId: string, role: "user" | "admin" | "super_admin") => {
    const res = await fetch("/api/admin/overview", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "user_role", userId, role }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast.error(data.error || "Could not update role");
      return;
    }
    toast.success(`Role updated to ${role}`);
    loadAll();
  };

  const moderateStrategy = async (id: string, adminReviewStatus: string) => {
    const res = await fetch("/api/admin/overview", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "custom_strategy", id, adminReviewStatus }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast.error(data.error || "Moderation failed");
      return;
    }
    toast.success(`Strategy marked ${adminReviewStatus}`);
    loadAll();
  };

  const promoteModel = async (id: string, assetFamily: string) => {
    const res = await fetch("/api/admin/overview", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "promote_model", id, assetFamily }),
    });
    const data = await res.json();
    if (!data.ok) {
      toast.error(data.error || "Promotion failed");
      return;
    }
    toast.success("Model promoted to Champion");
    loadAll();
  };

  const fmtUsd = (n?: number) =>
    Number(n || 0).toLocaleString("en-US", { style: "currency", currency: "USD" });

  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] flex">
      {/* LIQUID GLASS ADMIN SIDEBAR */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r glass-nav sticky top-0 h-dvh">
        <div className="h-16 px-5 flex items-center justify-between border-b border-[var(--border)]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-indigo-600 to-blue-500 flex items-center justify-center shadow-md shadow-indigo-600/20">
              <Crown className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="font-bold text-sm leading-none">DashPredy Admin</div>
              <div className="text-[10px] font-semibold uppercase tracking-wider text-blue-600 dark:text-sky-400 mt-0.5">
                {isSuperAdmin ? "Super-Admin" : "Admin"}
              </div>
            </div>
          </div>
        </div>

        <nav className="flex-1 p-3 space-y-1">
          {[
            { id: "desk", label: "Founder Desk", icon: Activity },
            { id: "users", label: "Users & Admins", icon: Users, badge: String(users.length) },
            { id: "strategies", label: "Strategy Governance", icon: Sliders, badge: String(strategies.length) },
            { id: "mlops", label: "ML Ops & Retraining", icon: Cpu, badge: String(models.length) },
          ].map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => setTab(item.id as AdminTab)}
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
                    className={`text-[10px] font-mono px-1.5 py-0.5 rounded-md ${
                      active ? "bg-white/20 text-white" : "bg-black/[0.05] dark:bg-white/[0.08]"
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-2">
          <Link
            href="/app"
            className="w-full h-10 px-3 rounded-xl glass-pill hover:border-blue-500/40 text-xs font-semibold flex items-center justify-between transition"
          >
            <span>Open Customer App (/app)</span>
            <ArrowUpRight className="w-3.5 h-3.5 text-blue-600 dark:text-sky-400" />
          </Link>
          <button
            onClick={async () => {
              await supabase.auth.signOut();
              router.push("/login");
              router.refresh();
            }}
            className="w-full h-9 px-3 rounded-xl text-xs text-[var(--text-muted)] hover:text-rose-600 flex items-center justify-between cursor-pointer"
          >
            <span className="truncate max-w-[160px]">{actorEmail}</span>
            <LogOut className="w-3.5 h-3.5" />
          </button>
        </div>
      </aside>

      {/* MAIN ADMIN CANVAS */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-16 border-b glass-nav px-5 sm:px-8 flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-xs text-[var(--text-subtle)]">Governance /</span>
              <h1 className="text-base font-bold capitalize">{tab}</h1>
            </div>
            <p className="text-xs text-[var(--text-muted)] hidden sm:block">
              Role: <strong className="font-mono uppercase">{actorRole}</strong> · Global oversight over users, custom strategies, and AI models.
            </p>
          </div>
          <div className="flex items-center gap-2.5">
            <div className="flex lg:hidden gap-1">
              {(["desk", "users", "strategies", "mlops"] as AdminTab[]).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold capitalize ${
                    tab === t ? "bg-blue-600 text-white" : "glass-pill"
                  }`}
                >
                  {t}
                </button>
              ))}
            </div>
            <button
              onClick={loadAll}
              disabled={loading}
              className="h-9 px-3 rounded-xl glass-pill text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh
            </button>
            <ThemeToggle />
          </div>
        </header>

        <main className="flex-1 max-w-[1320px] w-full mx-auto px-5 sm:px-8 py-6 space-y-6">
          {/* TAB 1: FOUNDER DESK */}
          {tab === "desk" && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">Founder Bybit Demo Equity</div>
                  <div className="text-2xl font-mono font-bold mt-1.5 tabular-nums">
                    {bybit?.ok ? fmtUsd(bybit.totalEquity) : "—"}
                  </div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1 font-mono">
                    {bybit?.latencyMs ? `${bybit.latencyMs}ms EU` : "Syncing..."} ·{" "}
                    {bybit?.positions?.length || 0} open
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">Registered Platform Users</div>
                  <div className="text-2xl font-mono font-bold mt-1.5">{users.length}</div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    {brokerCount} connected broker account(s)
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">User Custom Strategies</div>
                  <div className="text-2xl font-mono font-bold mt-1.5">{strategies.length}</div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    Visible &amp; governable in real time
                  </div>
                </div>
                <div className="glass-panel rounded-2xl p-5">
                  <div className="text-xs text-[var(--text-muted)]">Queued / Decided Approvals</div>
                  <div className="text-2xl font-mono font-bold mt-1.5">{approvalsCount}</div>
                  <div className="text-xs text-[var(--text-subtle)] mt-1">
                    Active Champion Models: {models.filter((m) => m.status === "champion").length}
                  </div>
                </div>
              </div>

              {/* Local 24/7 Docker Engine Strip */}
              <section className="glass-panel rounded-3xl p-6 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold flex items-center gap-2">
                      <Server className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                      Local 24/7 Docker AI Engine (Zero Monthly VPS Cost)
                    </h2>
                    <p className="text-xs text-[var(--text-muted)] mt-0.5">
                      Run these commands in your laptop terminal to keep the Python LightGBM Auto-Execute &amp; Approval engine online permanently.
                    </p>
                  </div>
                  <Link
                    href="/app"
                    className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5"
                  >
                    Launch Live Trading Desk <ArrowUpRight className="w-3.5 h-3.5" />
                  </Link>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div className="rounded-2xl bg-slate-900 text-slate-100 p-4 font-mono text-xs space-y-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-sky-400 flex items-center gap-1.5">
                      <Terminal className="w-3.5 h-3.5" /> Start 24/7 Trading Engine (Docker)
                    </div>
                    <div className="select-all">docker compose up -d --build dashpredy-engine</div>
                    <div className="text-slate-400 text-[11px]">
                      View live AI scan logs: docker logs -f dashpredy-engine
                    </div>
                  </div>
                  <div className="rounded-2xl bg-slate-900 text-slate-100 p-4 font-mono text-xs space-y-1.5">
                    <div className="text-[10px] uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
                      <Cpu className="w-3.5 h-3.5" /> Run Champion-Challenger ML Retraining
                    </div>
                    <div className="select-all">
                      docker compose --profile train run --rm dashpredy-trainer
                    </div>
                    <div className="text-slate-400 text-[11px]">
                      Runs purged walk-forward across 11+ strategies &amp; updates registry.
                    </div>
                  </div>
                </div>
              </section>
            </>
          )}

          {/* TAB 2: USERS & ADMINS GOVERNANCE */}
          {tab === "users" && (
            <section className="glass-panel rounded-3xl overflow-hidden">
              <div className="p-6 border-b border-[var(--border)]">
                <h2 className="text-base font-bold">Users, Subscriptions &amp; Admin Role Governance</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Only <code className="font-mono">super_admin</code> can promote or revoke <code className="font-mono">admin</code> clearance (enforced by PostgreSQL trigger).
                </p>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="text-[11px] uppercase text-[var(--text-subtle)] border-b border-[var(--border)]">
                    <tr>
                      <th className="text-left px-6 py-3.5">Email</th>
                      <th className="text-left px-4 py-3.5">Role</th>
                      <th className="text-left px-4 py-3.5">Plan Tier</th>
                      <th className="text-left px-4 py-3.5">Joined</th>
                      {isSuperAdmin && <th className="text-right px-6 py-3.5">Manage Clearance</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {users.map((u) => (
                      <tr key={u.id}>
                        <td className="px-6 py-4 font-medium">{u.email}</td>
                        <td className="px-4 py-4">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              u.role === "super_admin"
                                ? "bg-indigo-600/15 text-indigo-600 dark:text-indigo-300"
                                : u.role === "admin"
                                ? "bg-blue-600/15 text-blue-600 dark:text-sky-300"
                                : "bg-slate-500/10 text-[var(--text-muted)]"
                            }`}
                          >
                            {u.role}
                          </span>
                        </td>
                        <td className="px-4 py-4 font-mono uppercase">{u.subscription_tier}</td>
                        <td className="px-4 py-4 text-[var(--text-muted)]">
                          {new Date(u.created_at).toLocaleDateString()}
                        </td>
                        {isSuperAdmin && (
                          <td className="px-6 py-4 text-right space-x-2">
                            {u.role !== "super_admin" && (
                              <>
                                {u.role !== "admin" ? (
                                  <button
                                    onClick={() => updateUserRole(u.id, "admin")}
                                    className="px-2.5 py-1 rounded-lg bg-blue-600/10 hover:bg-blue-600/20 text-blue-600 dark:text-sky-300 font-semibold cursor-pointer"
                                  >
                                    Grant Admin
                                  </button>
                                ) : (
                                  <button
                                    onClick={() => updateUserRole(u.id, "user")}
                                    className="px-2.5 py-1 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-600 dark:text-rose-400 font-semibold cursor-pointer"
                                  >
                                    Revoke Admin
                                  </button>
                                )}
                              </>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* TAB 3: CUSTOM STRATEGY GOVERNANCE */}
          {tab === "strategies" && (
            <section className="glass-panel rounded-3xl overflow-hidden">
              <div className="p-6 border-b border-[var(--border)]">
                <h2 className="text-base font-bold">User Custom Strategies Oversight</h2>
                <p className="text-xs text-[var(--text-muted)] mt-0.5">
                  Every strategy authored or tweaked by customers is automatically visible here for safety review and governance.
                </p>
              </div>
              <div className="divide-y divide-[var(--border)]">
                {strategies.length === 0 ? (
                  <div className="p-8 text-center text-xs text-[var(--text-muted)]">
                    No custom user strategies compiled yet. Users can create them inside /app → AI Bots → Custom Strategy Builder.
                  </div>
                ) : (
                  strategies.map((s) => (
                    <div key={s.id} className="p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-sm">{s.name}</span>
                          <span className="text-[11px] font-mono text-[var(--text-muted)]">
                            by {s.author_email || "user"} · {s.timeframe} · {s.dispatch_mode.toUpperCase()}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-blue-600/10 text-blue-600 dark:text-sky-300">
                            {s.admin_review_status}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--text-muted)]">{s.description_prompt}</p>
                        {s.rule_spec?.humanSummary && (
                          <p className="text-[11px] font-mono text-blue-600 dark:text-sky-400">
                            {s.rule_spec.humanSummary}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <button
                          onClick={() => moderateStrategy(s.id, "approved")}
                          className="px-3 py-1.5 rounded-lg bg-emerald-600/15 hover:bg-emerald-600/25 text-emerald-700 dark:text-emerald-300 text-xs font-semibold cursor-pointer"
                        >
                          Approve
                        </button>
                        <button
                          onClick={() => moderateStrategy(s.id, "suspended")}
                          className="px-3 py-1.5 rounded-lg bg-rose-600/15 hover:bg-rose-600/25 text-rose-700 dark:text-rose-300 text-xs font-semibold cursor-pointer"
                        >
                          Suspend
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </section>
          )}

          {/* TAB 4: ML OPS & RETRAINING */}
          {tab === "mlops" && (
            <section className="glass-panel rounded-3xl overflow-hidden">
              <div className="p-6 border-b border-[var(--border)] flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold flex items-center gap-2">
                    <Shield className="w-4 h-4 text-blue-600 dark:text-sky-400" />
                    ML Model Registry (Champion vs. Challenger)
                  </h2>
                  <p className="text-xs text-[var(--text-muted)] mt-0.5">
                    Tracks LightGBM Gatekeeper versions, out-of-sample Net R, Max Drawdown, and PSI feature drift.
                  </p>
                </div>
              </div>

              <div className="divide-y divide-[var(--border)]">
                {models.map((m) => (
                  <div key={m.id} className="p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-bold text-sm">
                          {m.model_name} ({m.version})
                        </span>
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            m.status === "champion"
                              ? "bg-emerald-600/15 text-emerald-700 dark:text-emerald-300"
                              : "bg-slate-500/15 text-[var(--text-muted)]"
                          }`}
                        >
                          {m.status === "champion" ? "● Champion Live" : m.status}
                        </span>
                        <span className="text-[11px] font-mono text-[var(--text-muted)]">
                          {m.asset_family} · {m.strategies_count} strategies · {m.timeframes?.join("/")}
                        </span>
                      </div>
                      <p className="text-xs text-[var(--text-muted)]">{m.notes}</p>
                      <div className="flex flex-wrap gap-4 text-xs font-mono pt-1">
                        <span className="text-emerald-600 dark:text-emerald-400 font-bold">
                          OOS: +{m.oos_net_r}R
                        </span>
                        <span>Max DD: {m.oos_max_dd_pct}%</span>
                        <span>Win Rate: {m.win_rate_pct}%</span>
                        <span>Brier: {m.brier_score}</span>
                        <span>PSI Drift: {m.psi_drift}</span>
                      </div>
                    </div>

                    {isSuperAdmin && m.status !== "champion" && (
                      <button
                        onClick={() => promoteModel(m.id, m.asset_family)}
                        className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        Promote to Champion
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}
