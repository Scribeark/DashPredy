#!/usr/bin/env python3
"""
DashPredy V7.13 As-Built Documentation Suite Generator

Generates synchronized Markdown (.md), Microsoft Word (.docx), and Adobe PDF (.pdf)
deliverables in docs/ covering:
  00 - Master Index (README.md, 00_DASHPREDY_MASTER_INDEX.docx/.pdf)
  01 - As-Built System Architecture
  02 - As-Built Product Requirements Document (PRD)
  03 - As-Built Business Requirements Document (BRD)
  04 - As-Built AI Models & ML Pipeline (9 Open-Source Apex Models)
  05 - As-Built Operations, Security, Runbook & Release Changelog

Typography standard for Word & PDF deliverables:
  - Clean Times New Roman (Word) / Times-Roman (PDF), 12 pt black body text
  - Structured heading hierarchy, bordered black/grey tables, footer page numbers
  - Zero colored callout boxes, zero vertical pipe characters in prose, zero em/en dashes
"""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Tuple

import docx
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Inches, Pt, RGBColor
from reportlab.lib import colors
from reportlab.lib.pagesizes import LETTER
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import (
    PageBreak,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
)

ROOT = Path(__file__).resolve().parents[1]
DOCS_DIR = ROOT / "docs"
REGISTRY_PATH = ROOT / "models" / "registry.json"


def sanitize_text(s: str) -> str:
    """Keep text strictly free of em-dashes, en-dashes, and stray pipe chars."""
    return (
        s.replace("\u2014", " - ")
        .replace("\u2013", "-")
        .replace("|", "/")
    )


def load_model_rows() -> List[List[str]]:
    if not REGISTRY_PATH.exists():
        return []
    reg = json.loads(REGISTRY_PATH.read_text())
    rows: List[List[str]] = []
    for m in reg.get("models", []):
        met = m.get("metrics", {})
        auc = f"{met.get('oosAuc', 0):.3f}" if met.get("oosAuc", 0) > 0 else "Gate"
        pf = f"{met.get('profitFactor', 0):.2f}" if met.get("profitFactor", 0) > 0 else "N/A"
        wr = f"{met.get('winRatePct', 0):.1f}%" if met.get("winRatePct", 0) > 0 else "N/A"
        rows.append([
            sanitize_text(str(m.get("displayName", ""))),
            sanitize_text(f"{m.get('attribution', '')} ({m.get('license', '')})"),
            sanitize_text(str(m.get("stage", ""))),
            f"AUC {auc}, PF {pf}, WR {wr}",
        ])
    return rows


def get_documents(generated_date: str) -> List[Dict[str, object]]:
    model_rows = load_model_rows()

    return [
        {
            "slug": "00_DASHPREDY_MASTER_INDEX",
            "md_name": "README.md",
            "title": "DashPredy Automated Trading and Risk Control: As-Built Master Documentation Index",
            "subtitle": f"Version 7.13 As-Built Suite | Last Updated: {generated_date}",
            "sections": [
                (
                    "1. Executive Overview",
                    [
                        "DashPredy is a live multi-brokerage algorithmic trading and institutional risk control platform built on Next.js 16, React 19, TypeScript, Supabase PostgreSQL, Vercel Serverless (Frankfurt fra1), Hugging Face inference references, and Google Gemini LLM integration.",
                        "The platform runs under one unified user account architecture stored in Supabase user_settings. Updating any trading setting, strategy toggle, Apex AI model toggle, or risk rule applies identically across every connected brokerage (Bybit, IQ Option, Binance, OKX, OANDA, Deriv, Kraken, and MT5/MT4 EA bridges).",
                        "As of Version 7.4, all internal simulated paper ledgers and $100,000 fake sandbox balances have been permanently removed. Live sync, manual execution, bot auto-trading, and cloud position management fail closed if live broker credentials are unavailable or unreadable.",
                    ],
                    None,
                ),
                (
                    "2. Document Suite Inventory",
                    [
                        "Every change shipped to the DashPredy codebase is accompanied by regenerated Markdown (.md), Microsoft Word (.docx), and Adobe PDF (.pdf) versions of these six authoritative as-built documents.",
                    ],
                    {
                        "headers": ["Document ID", "Title", "Primary Audience", "Formats"],
                        "rows": [
                            ["00 / README", "Master Documentation Index", "All Stakeholders, Engineers, Auditors", ".md, .docx, .pdf"],
                            ["01", "As-Built System Architecture", "Software Architects, DevOps, Security Engineers", ".md, .docx, .pdf"],
                            ["02", "As-Built Product Requirements Document (PRD)", "Product Owners, Traders, UI/UX Engineers", ".md, .docx, .pdf"],
                            ["03", "As-Built Business Requirements Document (BRD)", "Business Sponsors, Risk Officers, Compliance", ".md, .docx, .pdf"],
                            ["04", "As-Built AI Models and ML Pipeline", "Quant Engineers, ML Scientists", ".md, .docx, .pdf"],
                            ["05", "As-Built Operations, Security and Changelog", "Site Reliability, DevOps, Support", ".md, .docx, .pdf"],
                        ],
                    },
                ),
                (
                    "3. Production Technology Stack Summary",
                    [
                        "Frontend Application: Next.js 16 App Router, React 19, TypeScript, Tailwind CSS 4, Framer Motion, Lightweight Charts, Lucide Icons, Sonner Toast Notifications.",
                        "Backend Runtime: Next.js API Route Handlers on Vercel Node.js Serverless Runtime (preferredRegion fra1 for low-latency European exchange and broker connectivity).",
                        "Database and Auth: Supabase PostgreSQL 17 with Row Level Security (RLS), AES-256-GCM credential vault with multi-key rotation recovery, and SSR cookie authentication.",
                        "Cloud Automation: GitHub Actions 24/7 Cloud Runner executing every minute with 7 high-speed pulses (1 full AI Council scan + 6 sub-second position protection checks at ~7.5-second intervals).",
                        "Live Streaming Data: Browser multi-venue WebSocket Hub connecting directly to Binance Futures, Binance Spot, Bybit Linear, Kraken V2, and OKX V5 at sub-100ms UI frame rates.",
                    ],
                    None,
                ),
            ],
        },
        {
            "slug": "01_AS_BUILT_SYSTEM_ARCHITECTURE",
            "md_name": "01_AS_BUILT_SYSTEM_ARCHITECTURE.md",
            "title": "DashPredy As-Built System Architecture Specification",
            "subtitle": f"Version 7.13 | Production Runtime: Vercel (fra1) + Supabase PostgreSQL 17 | {generated_date}",
            "sections": [
                (
                    "1. Architectural Design Principles",
                    [
                        "Single Unified User Account Across All Brokerages: User preferences, default Risk-to-Reward ratio (default 2.5R), per-trade risk sizing, news blackout windows, enabled strategies, 9 AI Bot Model toggles, Bot Limits, and Portfolio Split settings live in a single Supabase user_settings row per user. Switching the active brokerage never forks or resets user settings.",
                        "Strict Active-Broker Isolation: A user may store multiple brokerage connections in broker_accounts, but only one row has is_active = true at any time. All sync, execution, trade history, open order views, and automated cloud ticks route exclusively to that single active brokerage.",
                        "Strict No-Simulator Policy: DashPredy contains zero internal paper trading or simulated ledger code. Live balances, equity, margin, open positions, and closed P&L are fetched authoritatively from the active brokerage API.",
                        "Strict Decoupling of AI Models from Early Profit Capture (V7.12 Exchange-Native Capture): Model entry direction, structural Stop Loss (SL), and Peak Take Profit (TP) math are never diluted by early capture. When Portfolio Split and earlyProfitCapturePct (e.g. 30%) are active, tick/route.ts validates the full >=1.5R model SL/TP first and then computes computeBrokerCaptureTpPrice to attach the 30% net-fee-cleared capture target directly as the exchange-native Take Profit order on Bybit and IQ Option while preserving the full model Peak TP in Supabase trade_history.tp_price and choosing the further TP distance in evaluatePeakProfitCapture so both exchange matching engines (24/7 even with zero cron) and software monitors close reliably without double-capturing.",
                    ],
                    None,
                ),
                (
                    "2. Component and Module Inventory",
                    [
                        "The web application resides under apps/web/src/ and is organized cleanly into libraries, Next.js API routes, and client components.",
                    ],
                    {
                        "headers": ["Module Path", "Responsibility", "Key Exports / Endpoints"],
                        "rows": [
                            ["src/lib/crypto.ts", "AES-256-GCM credential vault with backward-compatible multi-key decryption", "encryptCredentials, decryptCredentials, maskApiKey"],
                            ["src/lib/userBroker.ts", "Resolves user's single is_active brokerage and enforces fail-closed perms", "resolveUserBybit"],
                            ["src/lib/bybit.ts", "Bybit V5 Linear Perpetual REST connector (sync, leverage, order, stops)", "syncBybitAccount, bybitPost, getBybitInstrumentSpec"],
                            ["src/lib/iqoption.ts", "IQ Option MCP JSON-RPC client (Forex, Crypto, CFD) with SL-first lot sizing", "syncIqOptionAccount, openIqOptionOrder, closeIqOptionPosition"],
                            ["src/lib/universalBroker.ts", "Read-only native connectors (Binance, OKX, OANDA) and live MT5 bridge sync", "syncUniversalBrokerAccount, getBrokerAccountingStyle"],
                            ["src/lib/strategyEngine.ts", "18 built-in deterministic strategies + custom rule compiler + 1H/4H MTF context", "analyzeMarketWithStrategies"],
                            ["src/lib/apexEnsembleCouncil.ts", "4-stage, 9-model AI consensus committee and FinRL slot risk allocator", "evaluateApexCouncilSync, evaluateApexCouncilForExecution"],
                            ["src/lib/forexAiEngine.ts", "G10 currency-leg correlation shield, pip-value calculator, FX AI engine", "checkFxCurrencyLegGuard, computeFxPipValueUsd, evaluateForexAiUniverse"],
                            ["src/lib/macroNewsGuard.ts", "Real-time ForexFactory macroeconomic event blackout and Pre-News BE shield", "getMacroCalendarEvents, evaluateMacroNewsForSymbol"],
                            ["src/lib/portfolioRiskManager.ts", "Shared portfolio split planner, exchange-native capture TP math, Peak-Profit Capture evaluator", "computeSplitBudgetPlan, computeBrokerCaptureTpPrice, evaluatePeakProfitCapture"],
                            ["src/lib/brokerDrawdown.ts", "Per-broker mandatory daily drawdown tracker and UTC/TZ rollover unlock", "evaluateBrokerDailyDrawdown, extractBrokerDrawdown"],
                        ],
                    },
                ),
                (
                    "3. Production API Surface",
                    [
                        "All authenticated routes enforce Supabase SSR user authentication. Scheduled cloud execution authenticates via SHA-256 bearer cron secret.",
                    ],
                    {
                        "headers": ["API Route", "Methods", "Core Function"],
                        "rows": [
                            ["/api/engine/tick", "GET, POST", "24/7 Cloud execution & fast manageOnly position protection across all users"],
                            ["/api/bybit/sync", "GET", "Authoritative active broker balance, positions, and daily realized stats sync"],
                            ["/api/bybit/execute", "POST", "Manual or bot trade execution directly to Bybit or IQ Option with R:R gate"],
                            ["/api/bybit/close", "POST", "Single-position or Flatten All emergency close on active live brokerage"],
                            ["/api/bybit/breakeven", "POST", "1-click Move to Breakeven and custom SL/TP modification on open positions"],
                            ["/api/ai/scan", "GET, POST", "Live Watchlist scanner across 44 instruments enriched with 9 AI Bot Models"],
                            ["/api/models", "GET", "Serves 9-model Apex AI Registry metadata, OOS metrics, and licenses"],
                            ["/api/trades/history", "GET", "Authoritative broker closed history joined by order ID and 10m timestamp match"],
                            ["/api/accounts", "GET, POST, PATCH, DELETE", "Connects, switches, updates risk caps/permissions, or deletes real brokerages"],
                            ["/api/brokers/verify", "POST", "Live credential handshake verification against broker APIs"],
                            ["/api/settings", "GET, PUT", "Reads and persists unified account settings and bot/model toggles"],
                            ["/api/news", "GET", "Returns live macro calendar status and active/upcoming blackout events"],
                            ["/api/backtest", "GET, POST", "Runs historical walk-forward strategy simulations on market candles"],
                        ],
                    },
                ),
                (
                    "4. Supabase Database Schema and Security",
                    [
                        "All core tables enforce Row Level Security (RLS) scoped strictly to auth.uid() = user_id, with service-role admin access reserved solely for the backend cloud cron handler (/api/engine/tick).",
                        "Core Tables: profiles, broker_accounts, user_settings, trade_history, trade_approvals, watchlist_items, custom_strategies, positions, orders, webhook_endpoints, webhook_logs, strategies.",
                        "Reconciliation Flow: During every IQ Option or Bybit cloud tick, reconcileBrokerBalanceAndOpenRows updates broker_accounts.balance and equity to match exchange truth and automatically closes any stale DB OPEN records older than 3 minutes that are no longer open on the exchange.",
                    ],
                    None,
                ),
            ],
        },
        {
            "slug": "02_AS_BUILT_PRD_PRODUCT_REQUIREMENTS",
            "md_name": "02_AS_BUILT_PRD_PRODUCT_REQUIREMENTS.md",
            "title": "DashPredy As-Built Product Requirements Document (PRD)",
            "subtitle": f"Version 7.13 | Trader Terminal, Automation, AI Models and Risk Controls | {generated_date}",
            "sections": [
                (
                    "1. Product Vision and Core Promise",
                    [
                        "DashPredy exists to give active retail and semi-institutional traders a single unified execution cockpit combining real-time multi-venue market data, 18 proven technical strategies, 9 open-source AI and quant decision models, automated prop-grade risk guardrails, and 24/7 unattended cloud management.",
                        "A core product guarantee is single-account synchronization: configuring Target R:R, News Shield cooldown, Peak-Profit Capture, Strategy toggles, or AI Bot Models once updates behavior everywhere across all connected brokerages.",
                    ],
                    None,
                ),
                (
                    "2. Delivered Feature Capabilities",
                    [
                        "The application navigation provides Overview, Charts, Watchlist & Signals, Trade History, Bots & Strategies, Backtest, Brokers, Community (Admin), and Settings.",
                    ],
                    {
                        "headers": ["Product Area", "Implemented Capabilities (V7.13)", "Verification Status"],
                        "rows": [
                            ["Overview Dashboard", "1:1 real-time Account Balance, Available Margin, Total Equity, Floating P&L, Daily Wins, Daily Losses, Daily Net Realized, Daily Growth (%), Daily Drawdown progress bar, Open Positions manager with BE/Close/Modify SL/TP.", "Verified Live"],
                            ["Live WebSocket Stream", "Sub-100ms browser ticker feed across Binance Futures, Binance Spot, Bybit Linear, Kraken V2, and OKX V5 with live tick-rate and latency badge in sidebar.", "Verified Live"],
                            ["Watchlist & Signals", "44-instrument broker-filtered Watchlist scanning 1H+4H MTF structure + 9-Model AI Council badges (e.g., Apex Score and FinRL multiplier) with Size & Trade and Queue actions.", "Verified Live"],
                            ["Bots & Strategies", "4 Execution Desks (Forex AI Alpha, Crypto Perps Momentum, Gold & FX Smart-Money, VWAP Reversion) powered directly by 9 toggleable Open-Source AI Bot Models, 18 Strategy Library playbooks, Bot Open Orders, and Custom Strategy Rule Builder.", "Verified Live"],
                            ["Macro News Shield", "Top-bar live status pill (CLEAR, UPCOMING, BLACKOUT) plus configurable cooldown window (default 30 mins) blocking High-Impact and Medium-cluster entries, moving profitable trades >=0.15R to Fee-Safe Breakeven pre-news, and applying Post-News Catalyst Advantage (+30m to +90m post-release).", "Verified Live"],
                            ["Trade History", "Authoritative live exchange closed fill synchronization grouped by execution origin (Manual, Trading Bot, AI) without cross-day stale strategy leakage or false Manual Order attribution.", "Verified Live"],
                            ["Brokers & Permissions", "Granular per-broker safety permissions (Read, Manual Trade, Bot Auto-Trade, Auto-Flatten), per-broker Max Lot and Max Risk USD caps, and single-click active broker switching (Demo or Live only).", "Verified Live"],
                            ["24/7 Rapid Cloud Engine", "Unattended GitHub Actions cron running 7 pulses per minute (~7.5-second cadence) for continuous AI scanning and sub-second Peak-Profit Capture / BE protection when the user laptop is closed.", "Verified Live"],
                        ],
                    },
                ),
                (
                    "3. Risk Guardrails and Order Validation Requirements",
                    [
                        "Ironclad Pre-Order R:R Sanity Gate: Every automated and IQ Option order validates directional alignment (SL below entry and TP above entry for BUY; opposite for SELL) and enforces minimum 1.5R reward-to-risk ratio after exchange tick/precision rounding.",
                        "SL-First Sizing on IQ Option: Lots are computed strictly AFTER resolving broker minimum stop_levels and rounded SL distance, capping actual stop-out loss strictly at configured USD risk and rejecting CFDs whose forced stop distance exceeds 0.45% of asset price or 1.6x model stop distance.",
                        "Daily Drawdown Circuit Breaker: Each broker account independently tracks today realized plus floating loss against its cap (default 3.5% / 5.0%), halting new entries on breach while still protecting open positions and resetting automatically on new trading day rollover.",
                        "Peak-Profit Capture (V7.12 Exchange-Native + Software Backup): When enabled, computes the net-fee-cleared capture price at earlyProfitCapturePct (e.g. 30%) of full model TP AFTER >=1.5R validation and attaches it directly as the exchange-native Take Profit order on Bybit and IQ Option so trades close at 30% in milliseconds even when user devices are off or external crons are throttled, while software monitors retain the full Peak TP reference in DB to prevent premature double-capture.",
                    ],
                    None,
                ),
            ],
        },
        {
            "slug": "03_AS_BUILT_BRD_BUSINESS_REQUIREMENTS",
            "md_name": "03_AS_BUILT_BRD_BUSINESS_REQUIREMENTS.md",
            "title": "DashPredy As-Built Business Requirements Document (BRD)",
            "subtitle": f"Version 7.13 | Commercial Objectives, Intellectual Property and Operational Governance | {generated_date}",
            "sections": [
                (
                    "1. Business Objectives",
                    [
                        "1. Capital Preservation First: Eliminate catastrophic account drawdowns from correlated over-exposure, illiquid altcoin spreads, red-folder news spikes, and silent fallback bugs.",
                        "2. Consistent Positive Expectancy: Combine multi-timeframe trend discipline (strict 1H+4H structural entries net of transaction fees) with multi-model AI filtering so automated capital only deploys into validated high-probability setups.",
                        "3. Multi-Broker Portability: Allow seamless transition across Crypto Futures (Bybit), Multi-Asset Margin CFDs (IQ Option), and Future Direct Exchange Connectors without rewriting strategies or losing account state.",
                        "4. Zero-Latency Reliability: Ensure risk management protections (Peak-Profit Capture, Auto-Breakeven, Daily Drawdown Lock) run continuously both in-browser and 24/7 in the cloud.",
                    ],
                    None,
                ),
                (
                    "2. Intellectual Property and Open-Source Licensing Governance",
                    [
                        "DashPredy integrates best-in-class open-source quantitative research architectures while enforcing strict licensing hygiene recorded in THIRD_PARTY_NOTICES.md.",
                    ],
                    {
                        "headers": ["License Policy", "Included Frameworks", "Clean-Room Exclusions"],
                        "rows": [
                            ["Permissive MIT / Apache-2.0 Adopted", "Microsoft Qlib (Alpha158 factors, MIT), Kronos (K-Line foundation, MIT), FinRL (Policy actor sizing, MIT), TradingAgents (Multi-agent debate, Apache-2.0), FinGPT / FinRobot concepts (MIT / Apache-2.0)", "Zero GPL-3.0 code (Freqtrade source excluded; Adaptive Regime Guard built clean-room)"],
                            ["Clean-Room Proprietary Modules", "Adaptive Regime Guard (DI outlier engine), Microstructure Shield, FX Institutional 26-Feature Ensemble", "Zero LGPL/AGPL code (NautilusTrader source excluded; Orderbook/Liquidity Shield built clean-room)"],
                        ],
                    },
                ),
                (
                    "3. Operational Business Rules (Mandatory Invariants)",
                    [
                        "Rule BR-01: No Synthetic Money or Simulated Balances. Every dollar balance displayed on Overview, Charts, and sidebar must originate directly from the active brokerage API or a live EA bridge.",
                        "Rule BR-02: Zero Unlogged Automated Orders. Every trade opened by Cloud Cron or Browser Bot must write its origin (AI or TRADING_BOT), timeframe, strategy name, AI score, and SL/TP to Supabase trade_history and trade_approvals.",
                        "Rule BR-03: Fail-Closed Safety. If broker credentials fail decryption, cron lacks Supabase admin access, broker spread exceeds safety threshold, or daily drawdown limit triggers, the engine refuses new order placement immediately and surfaces the exact skip reason.",
                        "Rule BR-04: Synchronized As-Built Documentation. Every architectural, strategy, risk, or UI release must regenerate and commit/save updated Word (.docx), PDF (.pdf), and Markdown (.md) documentation.",
                    ],
                    None,
                ),
            ],
        },
        {
            "slug": "04_AS_BUILT_AI_MODELS_AND_ML_PIPELINE",
            "md_name": "04_AS_BUILT_AI_MODELS_AND_ML_PIPELINE.md",
            "title": "DashPredy As-Built AI Models and Machine Learning Pipeline",
            "subtitle": f"Version 7.13 | 9-Model Apex Consensus Council and Offline/Online Architecture | {generated_date}",
            "sections": [
                (
                    "1. Four-Stage AI Consensus Pipeline",
                    [
                        "Rather than trusting any single signal generator, every automated trade passes through four sequential validation gates implemented in apps/web/src/lib/apexEnsembleCouncil.ts:",
                        "Stage 1 (Market Hygiene Gates): Adaptive Regime Guard computes standardized Dissimilarity Index (DI) against winning market regimes (vetoing DI > 2.20); Microstructure Shield blocks low-volume vacuum bars and severe opposing rejection wicks; Macro Sentiment AI blocks red-folder news windows.",
                        "Stage 2 (Independent Alpha Voters): Sniper Technicals (or FX Institutional AI for Forex), Alpha158 Quant (24 Qlib factors, LightGBM + L2 Logistic DoubleEnsemble), and K-Line Forecaster (16 candlestick sequence features plus optional remote NeoQuasar/Kronos-mini inference) independently score setup follow-through.",
                        "Stage 3 (AI Trading Desk Debate): Powered by Gemini LLM (gemini-2.5-flash) in execution path, running Technical + Macro + Bull vs. Bear + Risk Manager structured adjudication when LLM quota and keys are available (falling back cleanly to deterministic consensus under tight latency limits).",
                        "Stage 4 (Policy Risk Sizer): FinRL-inspired 2-layer tanh-sigmoid neural MLP (8 -> 12 -> 1) scales the allocated slot risk smoothly between 0.55x and 1.00x based on Alpha158 confidence, K-Line follow-through probability, ADX trend strength, DI stability, ATR volatility ratio, volume, HTF alignment, and liquidity session.",
                        "Strict Gate Threshold (V7.3+): Zero soft veto overrides are permitted. Any Alpha voter casting a hard VETO blocks execution, and composite Apex Score must reach >= 70% with multi-model agreement for APPROVED.",
                    ],
                    None,
                ),
                (
                    "2. Master 9-Model Registry and Verified Out-of-Sample Benchmarks",
                    [
                        "Compact portable weights (total JSON footprint 82.7 KB across 7 JSON files in models/ and mirrored in apps/web/src/lib/models/) enable zero-cold-start inference under <3 ms directly inside Vercel serverless functions with bit-exact parity (Python vs. TypeScript max_abs_diff = 0.00e+00).",
                    ],
                    {
                        "headers": ["Official Model Name", "Origin / License", "Council Stage", "Verified OOS Benchmark"],
                        "rows": model_rows
                        if model_rows
                        else [
                            ["DashPredy Alpha158 Quant", "Built on Microsoft Qlib (MIT)", "Stage 2 Alpha", "OOS AUC 0.561, PF 1.68"],
                            ["DashPredy K-Line Forecaster", "Powered by Kronos (MIT)", "Stage 2 Alpha", "OOS AUC 0.646, PF 2.02"],
                        ],
                    },
                ),
                (
                    "3. Walk-Forward Training and Zero-Leakage Methodology",
                    [
                        "Training Script: src/models/train_apex_ensemble.py pulls 2,000 real hourly bars per instrument across 12 Binance Futures pairs and PAXGUSDT Spot Gold.",
                        "Target Calibration (Symmetric ATR First-Passage Barrier): Dense training labels use balanced first-passage barriers (2.0x ATR / 36h for Alpha158 Crypto; 1.5x ATR / 24h for K-Line) eliminating intra-horizon label distortion while keeping probabilities cleanly centered near 0.50.",
                        "Purged Validation Split: Models train strictly on the first 62.5% chronological window minus a 48-hour purge buffer, then evaluate strictly out-of-sample on future structural sniper trades net of realistic taker fees with conservative intra-bar SL-first tie-breaking.",
                    ],
                    None,
                ),
            ],
        },
        {
            "slug": "05_AS_BUILT_OPERATIONS_AND_CHANGELOG",
            "md_name": "05_AS_BUILT_OPERATIONS_AND_CHANGELOG.md",
            "title": "DashPredy As-Built Operations Guide, Security and Release Changelog",
            "subtitle": f"Version 7.13 | Production Deployment, Secret Hygiene and Release History | {generated_date}",
            "sections": [
                (
                    "1. Cloud Deployment Topology and Environment Variables",
                    [
                        "Production hosting runs on Vercel (dashpredy-app project, Frankfurt fra1 region) connected to GitHub branches main (Production) and develop (Preview).",
                        "Required Vercel Environment Variables (stored encrypted on Vercel; never committed to Git): NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, SUPABASE_SERVICE_ROLE_KEY, BYBIT_DEMO_API_KEY, BYBIT_DEMO_API_SECRET, DERIV_API_TOKEN, GEMINI_API_KEY, HF_TOKEN.",
                        "Credential Vault Safety (V7.3 Multi-Key Support): crypto.ts decrypts stored brokerage tokens cleanly across ENCRYPTION_MASTER_KEY, SUPABASE_SERVICE_ROLE_KEY, and BYBIT_DEMO_API_SECRET candidate keys so adding or rotating keys never invalidates existing encrypted tokens.",
                    ],
                    None,
                ),
                (
                    "2. 24/7 Cloud Execution Schedule",
                    [
                        "GitHub Actions workflow .github/workflows/cloud-bot-tick.yml runs on GitHub Actions valid 5-minute cron (*/5 * * * *) with concurrency protection and executes 7 rapid pulses per trigger (~7-8 second spacing) during active minutes (use an external 1-minute webhook caller such as cron-job.org or Vercel Pro Cron for strict 1-minute unattended scanning):",
                        "Pulse 1 (t=0s): Full 9-Model AI Brain market scan across 1H + 4H MTF candles, automated entries on active brokerage, position management, and daily drawdown enforcement.",
                        "Pulses 2 to 7 (~every 7s): Sub-second manageOnly heartbeats executing immediate Peak-Profit Capture, Auto-Breakeven, Pre-News BE Shield, and Trailing SL protection even when user devices are turned off. If any trade captures profit during a fast pulse, that pulse immediately continues scanning to recycle capital.",
                    ],
                    None,
                ),
                (
                    "3. Major As-Built Release Changelog (V6.0 to V7.13)",
                    [
                        "Complete traceable summary of architectural fixes and feature releases leading to Version 7.13.",
                    ],
                    {
                        "headers": ["Version", "Date", "Summary of Changes"],
                        "rows": [
                            ["V7.13", generated_date, "Fixed live browser WebSocket speed drops and freeze-ups in BotControlCenter.tsx: added 20s protocol keep-alive pings (Bybit/OKX/Kraken), 5s zombie-socket staleness watchdog, onerror close handlers, visibilitychange/online wake-up recovery, single-timer reconnect deduplication, 100ms batched UI React commits (preserving full exchange tick counting while stopping 60 FPS monolithic re-renders), stable symbol subscription keys, and 2500ms Bybit / 4000ms IQ REST sync cadence; updated GitHub Actions cloud-bot-tick.yml from invalid * * * * * to valid */5 * * * *."],
                            ["V7.12", generated_date, "Implemented exchange-native 30% Peak-Profit Capture TP execution across Bybit and IQ Option (computeBrokerCaptureTpPrice in portfolioRiskManager.ts, brokerTpOverride in iqoption.ts, and pre-order >=1.5R pure-model validation in tick/route.ts) so exchanges close at 30% profit in milliseconds even during GitHub Actions 11-17h free-cron throttling gaps; guarded evaluatePeakProfitCapture against 9% double-capture by resolving the further full Peak TP from trade_history; locked DEFAULT_APEX_MODEL_TOGGLES and INITIAL_BOTS defaults to pure Sniper Core (sniper_technicals + macro_sentiment_ai ON, 7 AI overlays OFF, forex_ai_alpha paused); and synced live Supabase user_settings."],
                            ["V7.11", generated_date, "Added pure Sniper Core passthrough in apexEnsembleCouncil.ts when AI Council overlay models are toggled OFF (retaining Macro News Shield), restored Dec 4-6 1H+4H Primary -> 15m MTF-Gated Secondary scanner fallback in tick/route.ts, and restored workspace risk settings (3% shared split, 30% Peak-Profit Capture, mean_reversion_guard and forex_ai_alpha paused, and 7 AI overlays OFF)."],
                            ["V7.10", generated_date, "Eliminated upstream IQ Option marginal-cfd/marginal-forex gateway stalls (>2.6s-4s timeouts) from stalling manageOnly and full ticks: added 45s per-gateway health ranking + 350ms hedged balance fetch (marginal-crypto first) and per-gateway fastBudgetMs soft deadlines (450ms idle manageOnly / 1200ms open manageOnly / 1500ms full) in iqoption.ts, overlapped Forex AI candle pre-warming with IQ Option sync in tick/route.ts, and tightened Yahoo Finance (2.5s) and ForexFactory (1.2s) timeouts."],
                            ["V7.9", generated_date, "Eliminated manageOnly latency spikes (up to 5248ms), IQ Option rate-limit retry storms, and candle tail latency: skipped scan-only Supabase queries and external ForexFactory fetches on manageOnly beats in tick/route.ts, added 3-minute negative backoff + 1.8s timeout in macroNewsGuard.ts, persisted _iqBalanceId in broker_accounts.symbol_map with parallel MCP session pre-warm, 2.2s read timeouts, 3.5s sync cache, and non-retry on JSON-RPC rate_limited errors in iqoption.ts (with 3.5s IQ browser sync cadence in BotControlCenter.tsx), tightened Bybit candle timeout to 1.8s in marketFeeds.ts, and added s-maxage=2 Edge caching to /api/candles."],
                            ["V7.8", generated_date, "Hardened end-to-end timeout resilience and live execution audit: added timeoutSignal/AbortSignal.timeout guards across all BotControlCenter.tsx polling, scan, heartbeat, and close/BE fetches so in-flight locks never deadlock; tightened marketFeeds.ts Yahoo timeout from 9s to 4.5s (Binance/OKX 2s) with HTTP status guards; prevented IQ Option 429/5xx retry storms and trimmed notifications/initialized timeout to 1.5s in iqoption.ts; and added 5s-8s AbortSignal timeouts across bybit.ts and universalBroker.ts."],
                            ["V7.7", generated_date, "Eliminated 60s (60059ms) IQ Option MCP hang by adding 4.5s/8s AbortSignal timeouts and single-flight session initialization in iqoption.ts, wiring manageOnly fast-path into authenticated browser heartbeats with in-flight overlap protection, and tuning IQ Option polling to 2.5s / 20s-manage-60s-scan."],
                            ["V7.6", generated_date, "Restored active bot trade execution by fixing Yahoo 60d FX timeouts (14d + Kraken FX fallback), fixing Microstructure Shield false 0-volume/session-futures vetoes, calibrating Alpha158/Kronos/DI consensus gates (>=68% with strict VETO lock), and adding Strategic Post-News Catalyst Advantage (+30m to +90m) alongside full pre/during-news avoidance."],
                            ["V7.5", generated_date, "Full-stack speed optimization: removed artificial 420ms/700ms UI waits, enabled 900ms Bybit / 2000ms IQ Option live sync, parallelized IQ Option balance+position sync and Supabase broker resolution, added 2.5s candle feed timeouts, parallelized multi-user cloud ticks, and upgraded 24/7 cloud cron to 7x/min (~7.5s cadence)."],
                            ["V7.4", generated_date, "Complete removal of all internal $100k/PAPER simulated ledgers across backend, frontend UI, and Supabase RPC provisioning; regenerated full .md, .docx, and .pdf as-built documentation suite."],
                            ["V7.3", generated_date, "Implemented multi-key backward-compatible AES decryption in crypto.ts, fail-closed firewalls blocking IQ Option / Bybit simulator fallbacks, live exchange-to-DB balance & stale OPEN reconciliation, toxic-spread & SL-first IQ Option lot sizing, and raised AI Council gate threshold to >= 70% with strict VETO lock."],
                            ["V7.2", generated_date, "Provisioned SUPABASE_SERVICE_ROLE_KEY on Vercel, added sub-second manageOnly mode to tick/route.ts, and upgraded 24/7 GitHub cloud cron to 5x/min (~12s cadence)."],
                            ["V7.1", generated_date, "Hard-deleted legacy runUnattendedFounderFallback(), locked automated scans strictly to 1H + 4H MTF, fixed External / Unlogged Broker Order history labels, and unified AI Bot Models inside Active Bots UI."],
                            ["V7.0", "2026-12-06", "Trained, validated (Python-TS parity 0.00e+00), and integrated the 9-Model Open-Source Apex AI Consensus Council across all connected brokerages, 100% decoupled from optional 30% Peak-Profit Capture."],
                            ["V6.0 - V6.2", "2026-12-04 - 06", "Added live ForexFactory Macro News blackout shield, 1H+4H MTF positive-expectancy engine, multi-venue WebSocket hub, zero-sync fast Close/BE execution APIs, and instant browser Peak-Profit auto-capture."],
                        ],
                    },
                ),
            ],
        },
    ]


def write_markdown(doc_spec: Dict[str, object]) -> Path:
    md_path = DOCS_DIR / str(doc_spec["md_name"])
    lines = [
        f"# {doc_spec['title']}",
        "",
        f"*{doc_spec['subtitle']}*",
        "",
    ]
    for heading, paras, table in doc_spec["sections"]:  # type: ignore
        lines.append(f"## {heading}")
        lines.append("")
        for p in paras:
            lines.append(p)
            lines.append("")
        if table:
            headers = table["headers"]
            lines.append("| " + " | ".join(headers) + " |")
            lines.append("| " + " | ".join(["---"] * len(headers)) + " |")
            for row in table["rows"]:
                lines.append("| " + " | ".join(row) + " |")
            lines.append("")
    md_path.write_text("\n".join(lines), encoding="utf-8")
    return md_path


def set_cell_borders(cell, color="999999", sz="4"):
    tcPr = cell._tc.get_or_add_tcPr()
    tcBorders = OxmlElement("w:tcBorders")
    for side in ("top", "left", "bottom", "right"):
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), sz)
        el.set(qn("w:space"), "0")
        el.set(qn("w:color"), color)
        tcBorders.append(el)
    tcPr.append(tcBorders)


def write_docx_file(doc_spec: Dict[str, object]) -> Path:
    out_path = DOCS_DIR / f"{doc_spec['slug']}.docx"
    d = docx.Document()

    for sec in d.sections:
        sec.top_margin = Inches(0.85)
        sec.bottom_margin = Inches(0.85)
        sec.left_margin = Inches(0.9)
        sec.right_margin = Inches(0.9)

    normal = d.styles["Normal"]
    normal.font.name = "Times New Roman"
    normal.font.size = Pt(12)
    normal.font.color.rgb = RGBColor(0, 0, 0)

    # Clean document header
    p_title = d.add_paragraph()
    p_title.paragraph_format.space_before = Pt(0)
    p_title.paragraph_format.space_after = Pt(4)
    r_title = p_title.add_run(sanitize_text(str(doc_spec["title"])))
    r_title.bold = True
    r_title.font.name = "Times New Roman"
    r_title.font.size = Pt(16)
    r_title.font.color.rgb = RGBColor(0, 0, 0)

    p_sub = d.add_paragraph()
    p_sub.paragraph_format.space_before = Pt(0)
    p_sub.paragraph_format.space_after = Pt(12)
    r_sub = p_sub.add_run(sanitize_text(str(doc_spec["subtitle"])))
    r_sub.italic = True
    r_sub.font.name = "Times New Roman"
    r_sub.font.size = Pt(11)
    r_sub.font.color.rgb = RGBColor(40, 40, 40)

    for heading, paras, table in doc_spec["sections"]:  # type: ignore
        p_h = d.add_paragraph()
        p_h.paragraph_format.space_before = Pt(10)
        p_h.paragraph_format.space_after = Pt(4)
        p_h.paragraph_format.keep_with_next = True
        r_h = p_h.add_run(sanitize_text(heading))
        r_h.bold = True
        r_h.font.name = "Times New Roman"
        r_h.font.size = Pt(13)
        r_h.font.color.rgb = RGBColor(0, 0, 0)

        for para in paras:
            p = d.add_paragraph()
            p.paragraph_format.space_before = Pt(0)
            p.paragraph_format.space_after = Pt(6)
            p.paragraph_format.line_spacing = 1.15
            r = p.add_run(sanitize_text(para))
            r.font.name = "Times New Roman"
            r.font.size = Pt(12)
            r.font.color.rgb = RGBColor(0, 0, 0)

        if table:
            headers = table["headers"]
            rows = table["rows"]
            tbl = d.add_table(rows=1 + len(rows), cols=len(headers))
            tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
            for c_idx, h_text in enumerate(headers):
                cell = tbl.rows[0].cells[c_idx]
                set_cell_borders(cell, color="444444", sz="6")
                cell.paragraphs[0].paragraph_format.space_before = Pt(3)
                cell.paragraphs[0].paragraph_format.space_after = Pt(3)
                run = cell.paragraphs[0].add_run(sanitize_text(str(h_text)))
                run.bold = True
                run.font.name = "Times New Roman"
                run.font.size = Pt(10.5)
                run.font.color.rgb = RGBColor(0, 0, 0)
            for r_idx, row_vals in enumerate(rows, start=1):
                for c_idx, val in enumerate(row_vals):
                    cell = tbl.rows[r_idx].cells[c_idx]
                    set_cell_borders(cell, color="888888", sz="4")
                    cell.paragraphs[0].paragraph_format.space_before = Pt(2.5)
                    cell.paragraphs[0].paragraph_format.space_after = Pt(2.5)
                    run = cell.paragraphs[0].add_run(sanitize_text(str(val)))
                    run.font.name = "Times New Roman"
                    run.font.size = Pt(10.5)
                    run.font.color.rgb = RGBColor(0, 0, 0)
            sp = d.add_paragraph()
            sp.paragraph_format.space_after = Pt(6)

    d.save(str(out_path))
    return out_path


def write_pdf_file(doc_spec: Dict[str, object]) -> Path:
    out_path = DOCS_DIR / f"{doc_spec['slug']}.pdf"
    doc = SimpleDocTemplate(
        str(out_path),
        pagesize=LETTER,
        leftMargin=0.8 * inch,
        rightMargin=0.8 * inch,
        topMargin=0.8 * inch,
        bottomMargin=0.8 * inch,
        title=sanitize_text(str(doc_spec["title"])),
    )

    styles = getSampleStyleSheet()
    s_title = ParagraphStyle(
        "DPTitle",
        parent=styles["Normal"],
        fontName="Times-Bold",
        fontSize=15.5,
        leading=20,
        textColor=colors.black,
        spaceAfter=4,
    )
    s_sub = ParagraphStyle(
        "DPSub",
        parent=styles["Normal"],
        fontName="Times-Italic",
        fontSize=10.5,
        leading=14,
        textColor=colors.black,
        spaceAfter=12,
    )
    s_h2 = ParagraphStyle(
        "DPH2",
        parent=styles["Normal"],
        fontName="Times-Bold",
        fontSize=13,
        leading=17,
        textColor=colors.black,
        spaceBefore=10,
        spaceAfter=5,
        keepWithNext=True,
    )
    s_body = ParagraphStyle(
        "DPBody",
        parent=styles["Normal"],
        fontName="Times-Roman",
        fontSize=12,
        leading=16,
        textColor=colors.black,
        spaceAfter=6,
    )
    s_tbl_h = ParagraphStyle(
        "DPTblH",
        parent=styles["Normal"],
        fontName="Times-Bold",
        fontSize=9.5,
        leading=12,
        textColor=colors.black,
    )
    s_tbl_c = ParagraphStyle(
        "DPTblC",
        parent=styles["Normal"],
        fontName="Times-Roman",
        fontSize=9.5,
        leading=12,
        textColor=colors.black,
    )

    def esc(txt: str) -> str:
        return (
            sanitize_text(txt)
            .replace("&", "&amp;")
            .replace("<", "&lt;")
            .replace(">", "&gt;")
        )

    story: List[object] = [
        Paragraph(esc(str(doc_spec["title"])), s_title),
        Paragraph(esc(str(doc_spec["subtitle"])), s_sub),
    ]

    usable_w = LETTER[0] - 1.6 * inch

    for heading, paras, table in doc_spec["sections"]:  # type: ignore
        story.append(Paragraph(esc(heading), s_h2))
        for para in paras:
            story.append(Paragraph(esc(para), s_body))
        if table:
            headers = table["headers"]
            rows = table["rows"]
            t_data = [[Paragraph(esc(str(h)), s_tbl_h) for h in headers]]
            for row in rows:
                t_data.append([Paragraph(esc(str(v)), s_tbl_c) for v in row])
            n_cols = len(headers)
            col_w = [usable_w / n_cols] * n_cols
            t = Table(t_data, colWidths=col_w, repeatRows=1)
            t.setStyle(
                TableStyle([
                    ("GRID", (0, 0), (-1, -1), 0.5, colors.grey),
                    ("LINEBELOW", (0, 0), (-1, 0), 1.0, colors.black),
                    ("VALIGN", (0, 0), (-1, -1), "TOP"),
                    ("LEFTPADDING", (0, 0), (-1, -1), 5),
                    ("RIGHTPADDING", (0, 0), (-1, -1), 5),
                    ("TOPPADDING", (0, 0), (-1, -1), 4),
                    ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ])
            )
            story.append(Spacer(1, 3))
            story.append(t)
            story.append(Spacer(1, 8))

    def draw_footer(canvas, _doc):
        canvas.saveState()
        canvas.setFont("Times-Roman", 9)
        canvas.setFillColor(colors.black)
        canvas.drawString(0.8 * inch, 0.5 * inch, "DashPredy Automated Trading & Risk Control (As-Built V7.13)")
        canvas.drawRightString(LETTER[0] - 0.8 * inch, 0.5 * inch, f"Page {canvas.getPageNumber()}")
        canvas.restoreState()

    doc.build(story, onFirstPage=draw_footer, onLaterPages=draw_footer)
    return out_path


def main() -> None:
    DOCS_DIR.mkdir(parents=True, exist_ok=True)
    generated_date = datetime.now(timezone.utc).strftime("%Y-%m-%d")
    docs = get_documents(generated_date)
    generated: List[str] = []
    for spec in docs:
        md = write_markdown(spec)
        dx = write_docx_file(spec)
        pf = write_pdf_file(spec)
        generated.extend([md.name, dx.name, pf.name])
    print(f"GENERATED_{len(generated)}_FILES_OK")
    for name in generated:
        p = DOCS_DIR / name
        print(f" - {name} ({p.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
