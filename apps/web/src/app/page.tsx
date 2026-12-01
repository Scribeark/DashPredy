import Link from "next/link";
import { ArrowRight, Bot, CandlestickChart, Lock, Shield } from "lucide-react";
import { ThemeToggle } from "@/components/ThemeProvider";
import DashPredyLogo from "@/components/DashPredyLogo";

export default function HomePage() {
  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] relative flex flex-col">
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-[520px]"
        style={{
          background:
            "radial-gradient(ellipse 65% 50% at 50% -10%, rgba(37,99,235,0.12), rgba(14,165,233,0.06) 45%, transparent 78%)",
        }}
      />

      {/* CLEAN LIQUID GLASS HEADER */}
      <header className="sticky top-0 z-30 border-b glass-nav">
        <div className="max-w-5xl mx-auto px-5 h-16 flex items-center justify-between">
          <Link href="/" className="inline-flex items-center">
            <DashPredyLogo variant="full" size="md" />
          </Link>

          <div className="flex items-center gap-2.5">
            <ThemeToggle />
            <Link
              href="/login"
              className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs sm:text-sm inline-flex items-center gap-1.5 transition shadow-sm"
            >
              <Lock className="w-3.5 h-3.5" />
              Sign In
            </Link>
          </div>
        </div>
      </header>

      {/* CLEAN PERSONAL HERO */}
      <main className="flex-1 flex flex-col justify-center max-w-5xl w-full mx-auto px-5 py-20">
        <div className="text-center max-w-3xl mx-auto space-y-6">
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full glass-pill text-xs font-medium text-[var(--text-muted)]">
            <span className="w-2 h-2 rounded-full bg-emerald-500" />
            Private Automated Trading Desk · Bybit &amp; MetaTrader 5
          </div>

          <h1 className="text-4xl sm:text-6xl font-bold tracking-tight leading-[1.08]">
            Automated AI trading with{" "}
            <span className="bg-gradient-to-r from-blue-600 to-sky-500 dark:from-sky-400 dark:to-blue-400 bg-clip-text text-transparent">
              built-in risk protection.
            </span>
          </h1>

          <p className="text-base sm:text-lg text-[var(--text-muted)] leading-relaxed max-w-2xl mx-auto">
            Scan live markets across 12 strategies, filter low-probability chop with machine
            learning, and execute automatically or with one-tap approval — protected by strict
            daily drawdown limits.
          </p>

          <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/login"
              className="h-12 px-7 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm inline-flex items-center gap-2 transition shadow-lg shadow-blue-600/20"
            >
              Open Trading Desk
              <ArrowRight className="w-4 h-4" />
            </Link>
          </div>
        </div>

        {/* 3 CLEAN CAPABILITY CARDS */}
        <div className="mt-16 grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              icon: Bot,
              title: "Auto-Trade or Ask First",
              body: "Run your AI bots 24/7 in local Docker to enter approved setups automatically, or require one-tap confirmation before any order fires.",
            },
            {
              icon: CandlestickChart,
              title: "12 Strategies + Custom Rules",
              body: "Breakouts, pullbacks, liquidity sweeps, VWAP mean reversion, and London/NY sessions — plus your own plain-English custom rules.",
            },
            {
              icon: Shield,
              title: "Prop-Firm Risk Guard",
              body: "Automatic stop losses on every order, +1.5R break-even moves, high-impact news pauses, and daily drawdown halts for FTMO, FundedNext, and The5ers.",
            },
          ].map((c) => {
            const Icon = c.icon;
            return (
              <div key={c.title} className="glass-panel rounded-3xl p-6 space-y-3">
                <div className="w-10 h-10 rounded-xl bg-blue-600/10 dark:bg-sky-400/15 flex items-center justify-center text-blue-600 dark:text-sky-400">
                  <Icon className="w-5 h-5" />
                </div>
                <h2 className="text-base font-bold">{c.title}</h2>
                <p className="text-xs text-[var(--text-muted)] leading-relaxed">{c.body}</p>
              </div>
            );
          })}
        </div>
      </main>

      <footer className="border-t border-[var(--border)] py-6 px-5">
        <div className="max-w-5xl mx-auto flex items-center justify-between text-xs text-[var(--text-subtle)]">
          <DashPredyLogo variant="full" size="sm" />
          <span>Private Personal Trading Desk</span>
        </div>
      </footer>
    </div>
  );
}
