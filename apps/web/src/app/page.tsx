import Link from "next/link";
import {
  ArrowRight,
  Bot,
  Check,
  Layers,
  Shield,
  Sparkles,
  Webhook,
  Zap,
} from "lucide-react";

export default function LandingPage() {
  return (
    <div className="min-h-dvh bg-[#060911] text-slate-100 selection:bg-sky-500/30">
      {/* Subtle Ambient Top Glow */}
      <div
        className="pointer-events-none fixed inset-x-0 top-0 h-[520px] opacity-60"
        style={{
          background:
            "radial-gradient(ellipse 65% 50% at 50% -10%, rgba(14,165,233,0.18), rgba(16,185,129,0.08) 45%, transparent 75%)",
        }}
      />

      {/* TOP NAVBAR */}
      <header className="sticky top-0 z-30 border-b border-white/[0.06] bg-[#060911]/80 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-5 h-16 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <img src="/icon.svg" alt="DashPredy" className="w-8 h-8 rounded-lg" />
            <span className="font-bold text-base tracking-tight">DashPredy</span>
            <span className="hidden sm:inline-flex text-[10px] font-mono uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
              Live Engine v2
            </span>
          </div>

          <nav className="hidden md:flex items-center gap-7 text-sm text-slate-400">
            <a href="#how-it-works" className="hover:text-slate-100 transition">
              Architecture
            </a>
            <a href="#verified-edge" className="hover:text-slate-100 transition">
              Verified Proof
            </a>
            <a href="#pricing" className="hover:text-slate-100 transition">
              Pricing
            </a>
          </nav>

          <div className="flex items-center gap-3">
            <Link
              href="/app"
              className="h-9 px-4 rounded-lg bg-white text-slate-950 hover:bg-slate-200 font-semibold text-xs sm:text-sm inline-flex items-center gap-1.5 transition shadow-sm"
            >
              Launch Control Center
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>
      </header>

      {/* HERO SECTION */}
      <section className="relative max-w-6xl mx-auto px-5 pt-20 pb-20 text-center">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-white/[0.04] border border-white/[0.08] text-xs text-slate-300 mb-7">
          <span className="w-2 h-2 rounded-full bg-emerald-400 shadow-[0_0_8px_#22c55e]" />
          Connected to Bybit V5 · MetaTrader 5 EA Bridge · TradingView Webhooks
        </div>

        <h1 className="max-w-4xl mx-auto text-4xl sm:text-6xl font-bold tracking-tight leading-[1.08] text-white">
          Automated AI Execution &amp;{" "}
          <span className="bg-gradient-to-r from-sky-400 via-emerald-400 to-teal-300 bg-clip-text text-transparent">
            Prop-Firm Protection
          </span>{" "}
          in One Control Center.
        </h1>

        <p className="max-w-2xl mx-auto mt-6 text-base sm:text-lg text-slate-400 leading-relaxed">
          Connect your Bybit, MetaTrader 5, or TradingView strategies. DashPredy
          filters low-probability market chop with walk-forward AI, calculates exact
          risk-normalized lot sizes with hard Stop Losses, and auto-locks your
          account before prop-firm drawdown breaches.
        </p>

        <div className="mt-9 flex flex-wrap items-center justify-center gap-3.5">
          <Link
            href="/app"
            className="h-12 px-6 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-400 hover:brightness-110 text-slate-950 font-bold text-sm inline-flex items-center gap-2 transition shadow-lg shadow-emerald-500/20"
          >
            Open Live Bot Control Center
            <ArrowRight className="w-4 h-4" />
          </Link>
          <a
            href="#verified-edge"
            className="h-12 px-6 rounded-xl bg-white/[0.04] hover:bg-white/[0.08] border border-white/[0.1] text-slate-200 font-semibold text-sm inline-flex items-center gap-2 transition"
          >
            View Walk-Forward Proof
          </a>
        </div>

        {/* Metrics Strip */}
        <div className="mt-16 grid grid-cols-2 md:grid-cols-4 gap-3 max-w-4xl mx-auto">
          {[
            { label: "Out-of-Sample Edge", val: "+20.4R", sub: "Crypto + Gold/FX combined" },
            { label: "Drawdown Reduction", val: "-83%", sub: "63.1% → 10.4% via AI Filter" },
            { label: "Webhook Ingress", val: "<150ms", sub: "Frankfurt EU Edge (fra1)" },
            { label: "Custody Risk", val: "Zero", sub: "Trade-only keys · No withdrawals" },
          ].map((m) => (
            <div
              key={m.label}
              className="rounded-2xl bg-[#0b1120]/90 border border-white/[0.07] p-5 text-left"
            >
              <div className="text-[11px] uppercase tracking-wider text-slate-400 font-medium">
                {m.label}
              </div>
              <div className="text-2xl sm:text-3xl font-mono font-bold text-white mt-1.5 tabular-nums">
                {m.val}
              </div>
              <div className="text-xs text-slate-500 mt-1">{m.sub}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 3-LAYER ARCHITECTURE BENTO */}
      <section id="how-it-works" className="max-w-6xl mx-auto px-5 py-20 border-t border-white/[0.06]">
        <div className="max-w-2xl mb-12">
          <div className="text-xs font-mono uppercase tracking-widest text-sky-400 mb-2">
            3-Layer Institutional Pipeline
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold text-white tracking-tight">
            Built for traders who refuse to blow funded accounts.
          </h2>
          <p className="text-slate-400 mt-3 text-sm sm:text-base">
            Most retail bots blindly fire every candle signal until spreads and choppy sessions
            drain the balance. DashPredy splits trading into three disciplined automated layers.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
            <div className="w-10 h-10 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
              <Webhook className="w-5 h-5" />
            </div>
            <h3 className="text-lg font-bold text-white">1. Multi-Broker Execution</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              Route TradingView Pine Script alerts or built-in Vol Squeeze, Trend Pullback, and
              SMC Liquidity Sweep setups directly into <strong>Bybit Demo/Live</strong> and{" "}
              <strong>MetaTrader 5</strong> (FTMO, FundedNext, The5ers, Exness) with exact
              exchange precision.
            </p>
          </div>

          <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
              <Sparkles className="w-5 h-5" />
            </div>
            <h3 className="text-lg font-bold text-white">2. AI Meta-Labeling Gatekeeper</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              LightGBM Classifier + Expected-R Regressor trained via purged walk-forward splits
              evaluates volatility compression, market regime, and stop-width fee drag — approving
              only top-decile A+ setups and blocking choppy noise.
            </p>
          </div>

          <div className="rounded-2xl bg-[#0b1120] border border-white/[0.07] p-6 space-y-4">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-400">
              <Shield className="w-5 h-5" />
            </div>
            <h3 className="text-lg font-bold text-white">3. Automated Prop-Firm Shield</h3>
            <p className="text-sm text-slate-400 leading-relaxed">
              Tracks 00:00 equity high-water-mark rollovers, enforces hard Stop Losses &amp; +1.5R
              break-even shifts automatically, blocks Tier-1 USD/EUR news windows, and triggers an
              emergency flatten lock before a 4%–5% prop breach.
            </p>
          </div>
        </div>
      </section>

      {/* VERIFIED WALK-FORWARD PROOF */}
      <section id="verified-edge" className="max-w-6xl mx-auto px-5 py-20 border-t border-white/[0.06]">
        <div className="rounded-3xl bg-gradient-to-b from-[#0d1527] to-[#080d18] border border-white/[0.08] p-7 sm:p-10">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-8">
            <div>
              <div className="text-xs font-mono uppercase tracking-widest text-emerald-400 mb-2">
                Honest Out-of-Sample Research (Net of Fees &amp; Spreads)
              </div>
              <h2 className="text-2xl sm:text-3xl font-bold text-white">
                Why the AI Gatekeeper matters
              </h2>
            </div>
            <Link
              href="/app"
              className="text-xs font-semibold text-sky-400 hover:text-sky-300 inline-flex items-center gap-1"
            >
              Run your own live-candle backtest in /app <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-sm font-mono tabular-nums">
              <thead className="text-[11px] uppercase text-slate-500 border-b border-white/[0.08]">
                <tr>
                  <th className="text-left py-3 pr-4">Walk-Forward Suite</th>
                  <th className="text-right py-3 px-4">OOS Trades</th>
                  <th className="text-right py-3 px-4">Avg Net R</th>
                  <th className="text-right py-3 px-4">Total Net R</th>
                  <th className="text-right py-3 px-4">$100K Sim (0.5%/R)</th>
                  <th className="text-right py-3 pl-4">Max Drawdown</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                <tr className="text-slate-400">
                  <td className="py-3.5 pr-4 font-sans">Crypto Raw Rules (Unfiltered)</td>
                  <td className="py-3.5 px-4 text-right">2,726</td>
                  <td className="py-3.5 px-4 text-right text-rose-400">-0.059R</td>
                  <td className="py-3.5 px-4 text-right text-rose-400">-159.9R</td>
                  <td className="py-3.5 px-4 text-right">$42,064</td>
                  <td className="py-3.5 pl-4 text-right text-rose-400">63.14%</td>
                </tr>
                <tr className="bg-emerald-500/[0.05] text-white">
                  <td className="py-3.5 pr-4 font-sans font-semibold flex items-center gap-2">
                    <Bot className="w-4 h-4 text-emerald-400" />
                    Crypto + AI A+ Gatekeeper (9 Folds)
                  </td>
                  <td className="py-3.5 px-4 text-right">340</td>
                  <td className="py-3.5 px-4 text-right text-emerald-400 font-bold">+0.048R</td>
                  <td className="py-3.5 px-4 text-right text-emerald-400 font-bold">+16.3R</td>
                  <td className="py-3.5 px-4 text-right font-bold text-emerald-400">$107,572</td>
                  <td className="py-3.5 pl-4 text-right text-sky-400">10.45%</td>
                </tr>
                <tr className="text-slate-400">
                  <td className="py-3.5 pr-4 font-sans">Gold / FX / NAS100 Raw Rules</td>
                  <td className="py-3.5 px-4 text-right">1,426</td>
                  <td className="py-3.5 px-4 text-right text-rose-400">-0.095R</td>
                  <td className="py-3.5 px-4 text-right text-rose-400">-134.8R</td>
                  <td className="py-3.5 px-4 text-right">$49,210</td>
                  <td className="py-3.5 pl-4 text-right text-rose-400">52.97%</td>
                </tr>
                <tr className="bg-emerald-500/[0.05] text-white">
                  <td className="py-3.5 pr-4 font-sans font-semibold flex items-center gap-2">
                    <Layers className="w-4 h-4 text-emerald-400" />
                    Gold / FX / NAS100 + AI A+ Gatekeeper (6 Folds)
                  </td>
                  <td className="py-3.5 px-4 text-right">319</td>
                  <td className="py-3.5 px-4 text-right text-emerald-400 font-bold">+0.013R</td>
                  <td className="py-3.5 px-4 text-right text-emerald-400 font-bold">+4.1R</td>
                  <td className="py-3.5 px-4 text-right font-bold text-emerald-400">$101,246</td>
                  <td className="py-3.5 pl-4 text-right text-sky-400">11.90%</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="text-[11px] text-slate-500 mt-5">
            Past simulated out-of-sample performance does not guarantee live trading profits. DashPredy is non-custodial trading automation software, not financial advice.
          </p>
        </div>
      </section>

      {/* PRICING SECTION */}
      <section id="pricing" className="max-w-6xl mx-auto px-5 py-20 border-t border-white/[0.06]">
        <div className="text-center max-w-2xl mx-auto mb-12">
          <div className="text-xs font-mono uppercase tracking-widest text-sky-400 mb-2">
            Transparent SaaS Model
          </div>
          <h2 className="text-2xl sm:text-4xl font-bold text-white tracking-tight">
            Start free on Demo. Upgrade when you automate live.
          </h2>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {[
            {
              name: "Sandbox",
              priceUsd: "$0",
              priceNgn: "₦0 / month",
              desc: "Test live Bybit Demo execution, streaming charts, and strategy backtests.",
              features: [
                "1 Connected Demo Account (Bybit / Paper)",
                "Live Bybit & Gold/FX Backtest Lab",
                "Auto SL / TP & Position Size Calculator",
                "Auto-Synced Trade Journal",
              ],
              cta: "Start Free Demo",
              highlight: false,
            },
            {
              name: "Pro Automator",
              priceUsd: "$39",
              priceNgn: "₦55,000 / month",
              desc: "For active crypto & prop-firm traders automating execution with AI guardrails.",
              features: [
                "Up to 3 Accounts (Bybit + MT5 EA Bridge)",
                "Unlimited TradingView Webhooks (<150ms)",
                "AI A+ Meta-Filter & Prop-Firm Shield",
                "Instant Telegram Trade & Drawdown Alerts",
              ],
              cta: "Launch Pro Workspace",
              highlight: true,
            },
            {
              name: "Prop Desk",
              priceUsd: "$89",
              priceNgn: "₦125,000 / month",
              desc: "Multi-account prop-firm execution with independent per-account risk offsets.",
              features: [
                "Up to 10 Connected Broker / Prop Accounts",
                "Anti-Copying Per-Account SL/TP Micro-Offset",
                "Custom AI Strategy Tuning & API Access",
                "Priority EU / Singapore Execution Routing",
              ],
              cta: "Open Prop Desk",
              highlight: false,
            },
          ].map((tier) => (
            <div
              key={tier.name}
              className={`rounded-2xl p-6 flex flex-col justify-between border ${
                tier.highlight
                  ? "bg-[#0e172c] border-sky-500/50 shadow-xl shadow-sky-500/10"
                  : "bg-[#0b1120] border-white/[0.07]"
              }`}
            >
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-bold text-white">{tier.name}</span>
                  {tier.highlight && (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded-full bg-sky-500/15 text-sky-400">
                      Most Popular
                    </span>
                  )}
                </div>
                <div className="mt-4 flex items-baseline gap-2">
                  <span className="text-4xl font-mono font-bold text-white">{tier.priceUsd}</span>
                  <span className="text-xs text-slate-400">/mo · {tier.priceNgn}</span>
                </div>
                <p className="text-xs text-slate-400 mt-3 leading-relaxed">{tier.desc}</p>
                <ul className="mt-6 space-y-2.5 text-xs text-slate-300">
                  {tier.features.map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <Check className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                      <span>{f}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <Link
                href="/app"
                className={`mt-8 h-10 rounded-xl font-semibold text-xs flex items-center justify-center gap-1.5 transition ${
                  tier.highlight
                    ? "bg-sky-500 hover:bg-sky-400 text-slate-950 font-bold"
                    : "bg-white/[0.06] hover:bg-white/[0.11] text-white"
                }`}
              >
                <Zap className="w-3.5 h-3.5" />
                {tier.cta}
              </Link>
            </div>
          ))}
        </div>
      </section>

      <footer className="border-t border-white/[0.06] py-8 text-center text-xs text-slate-500">
        DashPredy · Non-Custodial AI Trading Automation &amp; Prop-Firm Risk Infrastructure
      </footer>
    </div>
  );
}
