import Link from "next/link";
import {
  Activity,
  ArrowRight,
  Bot,
  Check,
  Layers,
  Lock,
  Shield,
  Sliders,
  Sparkles,
  Zap,
} from "lucide-react";
import { ThemeToggle } from "@/components/ThemeProvider";

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-[var(--canvas)] text-[var(--text-primary)] relative overflow-x-hidden">
      {/* Subtle Ambient Daylight / Night Aura */}
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-[560px]"
        style={{
          background:
            "radial-gradient(ellipse 68% 52% at 50% -10%, rgba(37,99,235,0.14), rgba(14,165,233,0.08) 45%, transparent 78%)",
        }}
      />

      {/* LIQUID GLASS TOP NAVBAR */}
      <header className="sticky top-0 z-30 border-b glass-nav">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between">
          <Link href="/" className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-gradient-to-br from-blue-600 to-sky-500 flex items-center justify-center shadow-md shadow-blue-600/20">
              <Activity className="w-4 h-4 text-white" />
            </div>
            <span className="font-bold text-base tracking-tight">DashPredy</span>
            <span className="hidden sm:inline-flex text-[10px] font-semibold uppercase tracking-wider px-2.5 py-0.5 rounded-full bg-blue-600/10 text-blue-700 dark:bg-sky-400/15 dark:text-sky-300">
              AI Trading OS
            </span>
          </Link>

          <nav className="hidden md:flex items-center gap-7 text-sm font-medium text-[var(--text-muted)]">
            <a href="#how-it-works" className="hover:text-[var(--text-primary)] transition">
              How It Works
            </a>
            <a href="#verified-edge" className="hover:text-[var(--text-primary)] transition">
              Verified Proof
            </a>
            <a href="#pricing" className="hover:text-[var(--text-primary)] transition">
              Pricing
            </a>
          </nav>

          <div className="flex items-center gap-2.5">
            <ThemeToggle />
            <Link
              href="/login"
              className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-xs sm:text-sm inline-flex items-center gap-1.5 transition shadow-md shadow-blue-600/20"
            >
              <Lock className="w-3.5 h-3.5" />
              Sign In
            </Link>
          </div>
        </div>
      </header>

      {/* HERO SECTION */}
      <section className="relative max-w-6xl mx-auto px-5 pt-20 pb-20 text-center">
        <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full glass-pill text-xs font-medium text-[var(--text-muted)] mb-7">
          <span className="w-2 h-2 rounded-full bg-blue-600 dark:bg-sky-400" />
          Bybit V5 · MetaTrader 5 Prop Bridge · Binance · OKX · cTrader · TradingView
        </div>

        <h1 className="max-w-4xl mx-auto text-4xl sm:text-6xl font-bold tracking-tight leading-[1.07]">
          Automated AI Trading Bots with{" "}
          <span className="bg-gradient-to-r from-blue-600 via-sky-500 to-indigo-500 dark:from-sky-400 dark:via-blue-400 dark:to-indigo-400 bg-clip-text text-transparent">
            Prop-Firm Protection
          </span>
        </h1>

        <p className="max-w-2xl mx-auto mt-6 text-base sm:text-lg text-[var(--text-muted)] leading-relaxed">
          Connect your own trading accounts securely with trade-only APIs. Run 12 institutional
          strategies — or compile your own custom rules — filtered by walk-forward AI in{" "}
          <strong className="text-[var(--text-primary)]">Full Auto-Execute</strong> or{" "}
          <strong className="text-[var(--text-primary)]">Ask-Permission</strong> mode.
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-3.5">
          <Link
            href="/login"
            className="h-12 px-7 rounded-2xl bg-blue-600 hover:bg-blue-500 text-white font-semibold text-sm inline-flex items-center gap-2 transition shadow-lg shadow-blue-600/25"
          >
            Sign In with Google or Email
            <ArrowRight className="w-4 h-4" />
          </Link>
          <a
            href="#verified-edge"
            className="h-12 px-6 rounded-2xl glass-pill hover:border-blue-500/40 font-semibold text-sm inline-flex items-center gap-2 transition"
          >
            View Walk-Forward Proof
          </a>
        </div>

        {/* Metrics Strip */}
        <div className="mt-16 grid grid-cols-2 md:grid-cols-4 gap-4 max-w-4xl mx-auto">
          {[
            { label: "Out-of-Sample Edge", val: "+20.4R", sub: "Crypto + Gold/FX combined" },
            { label: "Drawdown Cut", val: "-83%", sub: "63.1% → 10.4% via AI Gatekeeper" },
            { label: "Strategy Engines", val: "12+", sub: "Multi-timeframe + Custom Builder" },
            { label: "Custody Risk", val: "Zero", sub: "Trade-only keys · No withdrawals" },
          ].map((m) => (
            <div key={m.label} className="glass-panel rounded-2xl p-5 text-left">
              <div className="text-[11px] uppercase tracking-wider text-[var(--text-subtle)] font-semibold">
                {m.label}
              </div>
              <div className="text-2xl sm:text-3xl font-mono font-bold mt-1.5 tabular-nums">
                {m.val}
              </div>
              <div className="text-xs text-[var(--text-muted)] mt-1">{m.sub}</div>
            </div>
          ))}
        </div>
      </section>

      {/* HOW IT WORKS */}
      <section id="how-it-works" className="max-w-6xl mx-auto px-5 py-20 border-t border-[var(--border)]">
        <div className="max-w-2xl mb-12">
          <div className="text-xs font-semibold uppercase tracking-widest text-blue-600 dark:text-sky-400 mb-2">
            Built for Serious Traders &amp; Funded Accounts
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight">
            One unified engine. Full autonomy or one-tap approval.
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              icon: Bot,
              title: "1. Auto-Execute or Ask Permission",
              body: "Let the AI execute A+ setups automatically 24/7 with mandatory hard SL/TP, or toggle Ask-Permission mode to receive instant notifications and approve trades with one tap.",
            },
            {
              icon: Sliders,
              title: "2. 12 Strategies + Custom Builder",
              body: "Run multi-timeframe Breakout, Pullback, SMC Sweep, VWAP, Donchian, and Killzone strategies — or describe your own rules and compile them safely into your bot.",
            },
            {
              icon: Shield,
              title: "3. Automated Prop-Firm Risk Shield",
              body: "Pre-trade daily loss halts (FTMO, FundedNext, The5ers), automatic +1.5R break-even moves, red-folder news pauses, and an emergency Flatten All kill-switch.",
            },
          ].map((card) => {
            const Icon = card.icon;
            return (
              <div key={card.title} className="glass-panel rounded-3xl p-7 space-y-4">
                <div className="w-11 h-11 rounded-2xl bg-blue-600/10 dark:bg-sky-400/15 flex items-center justify-center text-blue-600 dark:text-sky-400">
                  <Icon className="w-5 h-5" />
                </div>
                <h3 className="text-lg font-bold">{card.title}</h3>
                <p className="text-sm text-[var(--text-muted)] leading-relaxed">{card.body}</p>
              </div>
            );
          })}
        </div>
      </section>

      {/* VERIFIED WALK-FORWARD PROOF */}
      <section id="verified-edge" className="max-w-6xl mx-auto px-5 py-20 border-t border-[var(--border)]">
        <div className="max-w-2xl mb-10">
          <div className="text-xs font-semibold uppercase tracking-widest text-blue-600 dark:text-sky-400 mb-2">
            Strictly Out-of-Sample · Purged Walk-Forward
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight">
            Verified Proof: Unfiltered Rules vs. DashPredy AI Gatekeeper
          </h2>
          <p className="text-sm text-[var(--text-muted)] mt-2">
            Simulated net of realistic exchange fees, bid/ask spreads, and slippage across multi-year purged walk-forward folds.
          </p>
        </div>

        <div className="glass-panel rounded-3xl overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm font-mono tabular-nums">
              <thead className="text-xs uppercase text-[var(--text-subtle)] border-b border-[var(--border)] bg-slate-50/70 dark:bg-white/[0.02]">
                <tr>
                  <th className="text-left px-6 py-4 font-sans">Asset Family</th>
                  <th className="text-right px-5 py-4 font-sans">Unfiltered Rules (OOS)</th>
                  <th className="text-right px-5 py-4 font-sans">With AI Gatekeeper</th>
                  <th className="text-right px-5 py-4 font-sans">Max Drawdown</th>
                  <th className="text-right px-6 py-4 font-sans">$100k Sim Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                <tr>
                  <td className="px-6 py-4 font-sans font-semibold">Crypto (BTC / ETH / SOL · 9 Folds)</td>
                  <td className="px-5 py-4 text-right text-rose-600 dark:text-rose-400">-159.9R</td>
                  <td className="px-5 py-4 text-right font-bold text-emerald-600 dark:text-emerald-400">+16.3R</td>
                  <td className="px-5 py-4 text-right text-blue-600 dark:text-sky-400">10.45% (vs 63.1%)</td>
                  <td className="px-6 py-4 text-right font-bold">$107,572</td>
                </tr>
                <tr>
                  <td className="px-6 py-4 font-sans font-semibold">TradFi (Gold / EURUSD / NAS100 · 6 Folds)</td>
                  <td className="px-5 py-4 text-right text-rose-600 dark:text-rose-400">-134.8R</td>
                  <td className="px-5 py-4 text-right font-bold text-emerald-600 dark:text-emerald-400">+4.1R</td>
                  <td className="px-5 py-4 text-right text-blue-600 dark:text-sky-400">11.90% (vs 58.4%)</td>
                  <td className="px-6 py-4 text-right font-bold">$101,246</td>
                </tr>
              </tbody>
            </table>
          </div>
          <div className="px-6 py-3.5 text-[11px] text-[var(--text-subtle)] border-t border-[var(--border)]">
            Disclosure: Historical walk-forward backtests and demo trading results do not guarantee future live performance. Always validate on Demo accounts before live deployment.
          </div>
        </div>
      </section>

      {/* PRICING */}
      <section id="pricing" className="max-w-6xl mx-auto px-5 py-20 border-t border-[var(--border)]">
        <div className="text-center max-w-2xl mx-auto mb-12">
          <div className="text-xs font-semibold uppercase tracking-widest text-blue-600 dark:text-sky-400 mb-2">
            Transparent SaaS Plans
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold tracking-tight">
            Start free on Demo. Scale when ready.
          </h2>
          <p className="text-sm text-[var(--text-muted)] mt-2">
            Localized billing in USD (Stripe) and NGN (Paystack).
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              name: "Sandbox",
              usd: "$0",
              ngn: "₦0 / mo",
              desc: "Validate strategies on Demo accounts with zero risk.",
              items: ["1 Demo Broker Connection", "Live AI Gatekeeper Scanner", "Strategy Lab Backtester"],
              popular: false,
            },
            {
              name: "Pro Automator",
              usd: "$39",
              ngn: "₦55,000 / mo",
              desc: "Full automation for Bybit, MT5 & TradingView traders.",
              items: [
                "Up to 3 Live/Demo Accounts",
                "Auto-Execute & Ask-Permission Modes",
                "12 Strategies + Custom Rule Builder",
                "Prop-Firm Shield + Telegram Alerts",
              ],
              popular: true,
            },
            {
              name: "Prop Desk",
              usd: "$89",
              ngn: "₦125,000 / mo",
              desc: "Multi-account execution for funded traders & desks.",
              items: [
                "Unlimited MT5 & Exchange Bridges",
                "Multi-Account Signal Copier",
                "Unlimited Custom Strategies",
                "Priority EU Execution Queue",
              ],
              popular: false,
            },
          ].map((tier) => (
            <div
              key={tier.name}
              className={`glass-panel rounded-3xl p-7 flex flex-col justify-between gap-6 ${
                tier.popular ? "ring-2 ring-blue-600 dark:ring-sky-400" : ""
              }`}
            >
              <div className="space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-base font-bold">{tier.name}</h3>
                  {tier.popular && (
                    <span className="text-[10px] font-bold uppercase px-2.5 py-0.5 rounded-full bg-blue-600 text-white">
                      Most Popular
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-4xl font-mono font-bold">{tier.usd}</span>
                  <span className="text-xs text-[var(--text-muted)]"> / mo</span>
                  <div className="text-xs font-mono text-blue-600 dark:text-sky-400 mt-1">
                    {tier.ngn}
                  </div>
                </div>
                <p className="text-xs text-[var(--text-muted)]">{tier.desc}</p>
                <ul className="space-y-2.5 pt-2 text-xs">
                  {tier.items.map((item) => (
                    <li key={item} className="flex items-center gap-2">
                      <Check className="w-4 h-4 text-blue-600 dark:text-sky-400 shrink-0" />
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              </div>

              <Link
                href="/login"
                className={`w-full h-11 rounded-xl font-semibold text-xs flex items-center justify-center gap-1.5 transition ${
                  tier.popular
                    ? "bg-blue-600 hover:bg-blue-500 text-white shadow-md shadow-blue-600/20"
                    : "glass-pill hover:border-blue-500/40"
                }`}
              >
                Get Started
                <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          ))}
        </div>
      </section>

      {/* FOOTER */}
      <footer className="border-t border-[var(--border)] py-10 px-5">
        <div className="max-w-6xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-xs text-[var(--text-subtle)]">
          <div className="flex items-center gap-2 font-semibold text-[var(--text-primary)]">
            <Activity className="w-4 h-4 text-blue-600 dark:text-sky-400" />
            DashPredy AI Trading OS
          </div>
          <div className="flex items-center gap-5">
            <span className="inline-flex items-center gap-1">
              <Layers className="w-3.5 h-3.5" /> Non-Custodial
            </span>
            <span className="inline-flex items-center gap-1">
              <Sparkles className="w-3.5 h-3.5" /> Walk-Forward AI
            </span>
            <span className="inline-flex items-center gap-1">
              <Zap className="w-3.5 h-3.5" /> Frankfurt EU Edge
            </span>
          </div>
        </div>
      </footer>
    </div>
  );
}
