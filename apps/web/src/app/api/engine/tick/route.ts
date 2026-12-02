import crypto from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { createClient as createSupabaseAdmin, SupabaseClient } from "@supabase/supabase-js";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import {
  BybitCreds,
  BybitEnv,
  bybitPost,
  getBybitInstrumentSpec,
  roundPriceToTick,
  roundToStep,
  syncBybitAccount,
} from "@/lib/bybit";
import { decryptCredentials } from "@/lib/crypto";
import { isFounderEmail } from "@/lib/auth";
import { fetchBrokerCandles, RequestedFeedSource } from "@/lib/marketFeeds";
import { analyzeMarketWithStrategies, CustomRuleInput } from "@/lib/strategyEngine";
import { STRATEGY_CATALOG } from "@/lib/markets";

export const runtime = "nodejs";
export const preferredRegion = "fra1";
export const maxDuration = 60;

const CLOUD_SCAN_UNIVERSE = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "SUIUSDT",
  "NEARUSDT",
  "ARBUSDT",
  "OPUSDT",
  "APTUSDT",
  "UNIUSDT",
  "INJUSDT",
  "XAUTUSDT",
];

function getAdminSupabase() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabaseAdmin(url, key, { auth: { persistSession: false } });
}

function getExpectedCronSecret(): string {
  const explicit = (process.env.ENGINE_CRON_SECRET || process.env.CRON_SECRET || "").trim();
  if (explicit) return explicit;
  const seed = (
    process.env.BYBIT_DEMO_API_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    ""
  ).trim();
  if (!seed) return "";
  return crypto.createHash("sha256").update(`dashpredy-cloud-cron-v1:${seed}`).digest("hex");
}

function isAuthorizedCron(req: NextRequest): boolean {
  const secret = getExpectedCronSecret();
  if (!secret) return false;
  const auth = req.headers.get("authorization") || "";
  const bearer = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  const querySecret = req.nextUrl.searchParams.get("secret") || "";
  return bearer === secret || querySecret === secret;
}

interface UserTickReport {
  email: string;
  brokerLabel: string;
  mode: string;
  scanned: number;
  managedPositions: string[];
  executed: { symbol: string; side: string; qty: string; setup: string; confidence: number }[];
  queued: { symbol: string; side: string; setup: string; confidence: number }[];
  skipped: string[];
}

async function runTickForUser(
  adminSb: SupabaseClient,
  userId: string,
  email: string
): Promise<UserTickReport> {
  const report: UserTickReport = {
    email,
    brokerLabel: "None",
    mode: "approve",
    scanned: 0,
    managedPositions: [],
    executed: [],
    queued: [],
    skipped: [],
  };

  // 1. Load user_settings, active broker (strictly single active), watchlist, custom rules, recent approvals
  const [
    { data: settings },
    { data: brokerRows },
    { data: wlRows },
    { data: customRules },
    { data: recentApprovals },
  ] = await Promise.all([
    adminSb.from("user_settings").select("*").eq("user_id", userId).maybeSingle(),
    adminSb
      .from("broker_accounts")
      .select("*")
      .eq("user_id", userId)
      .eq("is_active", true)
      .limit(1),
    adminSb.from("watchlist_items").select("*").eq("user_id", userId),
    adminSb
      .from("custom_strategies")
      .select("id,name,timeframe,symbols,dispatch_mode,is_active,rule_spec")
      .eq("user_id", userId)
      .eq("is_active", true),
    adminSb
      .from("trade_approvals")
      .select("symbol,status,created_at")
      .eq("user_id", userId)
      .gte("created_at", new Date(Date.now() - 35 * 60 * 1000).toISOString()),
  ]);

  const activeBroker = brokerRows?.[0] || null;
  const founder = isFounderEmail(email);

  const globalMode: string = settings?.bot_submission_mode || "approve";
  report.mode = globalMode;

  // Check if user has any auto-trade intent (either global auto, or at least 1 pair set to auto, or approve)
  const wlMap = new Map<string, { routing_mode: string; custom_sl_price?: number; custom_tp_price?: number }>();
  for (const w of wlRows || []) {
    wlMap.set(String(w.symbol).toUpperCase(), w);
  }

  // Resolve single active Bybit credentials (if active broker is non-Bybit, Bybit stays silent!)
  let creds: BybitCreds | null = null;
  let maxLotCap = Number(settings?.max_lot_size || 5);
  let maxRiskUsdCap = 2500;
  let botPermAllowed = true;

  if (activeBroker) {
    report.brokerLabel = activeBroker.label;
    maxLotCap = Math.min(maxLotCap, Number(activeBroker.max_lot_cap || 10));
    maxRiskUsdCap = Number(activeBroker.max_risk_usd_cap || 2500);
    botPermAllowed = activeBroker.perm_bot_auto_trade !== false;

    if (activeBroker.broker_type === "BYBIT") {
      if (activeBroker.encrypted_credentials) {
        const dec = decryptCredentials(activeBroker.encrypted_credentials);
        if (dec?.apiKey && dec?.apiSecret) {
          creds = {
            apiKey: dec.apiKey,
            apiSecret: dec.apiSecret,
            environment: (activeBroker.environment === "LIVE" ? "LIVE" : "DEMO") as BybitEnv,
          };
        }
      } else if (founder && activeBroker.environment !== "LIVE") {
        const k = (process.env.BYBIT_DEMO_API_KEY || "").trim();
        const s = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
        if (k && s) creds = { apiKey: k, apiSecret: s, environment: "DEMO" };
      }
    }
  } else if (founder) {
    // Only if founder has ZERO broker rows at all
    const { count } = await adminSb
      .from("broker_accounts")
      .select("id", { count: "exact", head: true })
      .eq("user_id", userId);
    if (!count) {
      const k = (process.env.BYBIT_DEMO_API_KEY || "").trim();
      const s = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
      if (k && s) {
        creds = { apiKey: k, apiSecret: s, environment: "DEMO" };
        report.brokerLabel = "Bybit Demo";
      }
    }
  }

  if (!creds) {
    report.skipped.push(
      activeBroker
        ? `Active broker ${activeBroker.label} (${activeBroker.broker_type}) is not a direct cloud Bybit connection.`
        : "No active broker connected."
    );
    return report;
  }

  // 2. Sync live broker account & manage existing open positions (Auto-BE & Trailing SL)
  const snapshot = await syncBybitAccount(creds);
  const equity = snapshot.usdtBalance > 0 ? snapshot.usdtBalance : snapshot.totalEquity;
  const openPositions = snapshot.positions || [];
  const openSymbols = new Set(openPositions.map((p) => p.symbol.toUpperCase()));

  const autoBeR = Number(settings?.auto_be_trigger_r ?? 1.5);
  const beFeeOffset = settings?.auto_be_include_fees !== false ? 0.0008 : 0;
  const trailingOn = Boolean(settings?.trailing_sl_enabled);
  const trailingPct = Number(settings?.trailing_sl_pct ?? 0.8) / 100;

  for (const pos of openPositions) {
    try {
      const isLong = pos.side === "BUY";
      const stopDist = pos.stopLoss > 0 ? Math.abs(pos.entryPrice - pos.stopLoss) : pos.entryPrice * 0.008;
      const favorable = isLong ? pos.markPrice - pos.entryPrice : pos.entryPrice - pos.markPrice;
      const spec = await getBybitInstrumentSpec(pos.symbol, creds.environment);

      // A) Auto-Breakeven management when profit >= autoBeR * stopDist
      if (autoBeR > 0 && stopDist > 0 && favorable >= stopDist * autoBeR) {
        const targetBe = isLong
          ? pos.entryPrice * (1 + beFeeOffset)
          : pos.entryPrice * (1 - beFeeOffset);
        const needsBe =
          pos.stopLoss === 0 || (isLong ? pos.stopLoss < targetBe : pos.stopLoss > targetBe);
        if (needsBe) {
          const slStr = roundPriceToTick(targetBe, spec.tickSize);
          await bybitPost(
            "/v5/position/trading-stop",
            { category: "linear", symbol: pos.symbol, stopLoss: slStr, positionIdx: 0 },
            creds
          );
          report.managedPositions.push(`${pos.symbol}: moved SL to Breakeven (${slStr})`);
          continue;
        }
      }

      // B) Optional Trailing Stop management
      if (trailingOn && favorable > pos.entryPrice * trailingPct) {
        const trailSl = isLong
          ? pos.markPrice * (1 - trailingPct)
          : pos.markPrice * (1 + trailingPct);
        const improves =
          pos.stopLoss === 0 || (isLong ? trailSl > pos.stopLoss : trailSl < pos.stopLoss);
        if (improves) {
          const slStr = roundPriceToTick(trailSl, spec.tickSize);
          await bybitPost(
            "/v5/position/trading-stop",
            { category: "linear", symbol: pos.symbol, stopLoss: slStr, positionIdx: 0 },
            creds
          );
          report.managedPositions.push(`${pos.symbol}: trailed SL to ${slStr}`);
        }
      }
    } catch {}
  }

  // 3. Enforce account daily loss cap & max open positions before taking new trades
  const maxDailyLossPct = Number(settings?.daily_loss_limit_pct ?? 3.5);
  const maxDailyLossUsd = Number(settings?.daily_loss_limit_usd ?? 3500);
  const maxOpenPos = Number(settings?.max_open_positions ?? 4);
  const floatingLossUsd = snapshot.unrealisedPnl < 0 ? Math.abs(snapshot.unrealisedPnl) : 0;
  const floatingLossPct = equity > 0 ? (floatingLossUsd / equity) * 100 : 0;

  if (floatingLossPct >= maxDailyLossPct || floatingLossUsd >= maxDailyLossUsd) {
    report.skipped.push(`Daily loss guardrail reached (-$${floatingLossUsd.toFixed(0)} / -${floatingLossPct.toFixed(2)}%).`);
    return report;
  }

  // 4. Scan live markets across all enabled strategies + user's custom rules
  const botStates = (settings?.bot_states || {}) as Record<string, unknown>;
  const enabledStrategies = Array.isArray(botStates._enabledStrategies) && botStates._enabledStrategies.length
    ? botStates._enabledStrategies.map(String)
    : STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id);
  const feedSource = (
    typeof botStates._feedSource === "string" ? botStates._feedSource : "auto"
  ) as RequestedFeedSource;

  // Check if at least one bot is active (default true if not explicitly paused)
  const cryptoBot = botStates.crypto_momentum as { state?: string } | undefined;
  const goldBot = botStates.gold_fx_smc as { state?: string } | undefined;
  const revBot = botStates.mean_reversion_guard as { state?: string } | undefined;
  const allPaused =
    cryptoBot?.state === "paused" &&
    goldBot?.state === "paused" &&
    revBot?.state === "paused";

  if (allPaused) {
    report.skipped.push("All bots are currently Paused.");
    return report;
  }

  const recentSymbols = new Set(
    (recentApprovals || []).map((r) => String(r.symbol).toUpperCase())
  );
  const targetRR = Number(settings?.default_rr ?? 2.5);

  const scanResults = await Promise.all(
    CLOUD_SCAN_UNIVERSE.map(async (sym) => {
      try {
        const { bars, source } = await fetchBrokerCandles(sym, "15", 130, feedSource);
        if (bars.length < 35) return null;
        return analyzeMarketWithStrategies(sym, source, bars, {
          aiMode: "a_plus",
          targetRR,
          enabledStrategyIds: enabledStrategies,
          customRules: (customRules || []) as CustomRuleInput[],
        });
      } catch {
        return null;
      }
    })
  );

  const validSignals = scanResults
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.aiConfidence - a.aiConfidence);

  report.scanned = validSignals.length;
  let currentOpenCount = openPositions.length;

  for (const sig of validSignals) {
    if (sig.verdict !== "APPROVED" || sig.side === "NEUTRAL") continue;

    const wl = wlMap.get(sig.symbol);
    const rawRouting = wl?.routing_mode || "inherit";
    const effectiveMode = rawRouting === "inherit" ? globalMode : rawRouting;

    if (effectiveMode === "muted" || effectiveMode === "notify_only") continue;
    if (openSymbols.has(sig.symbol)) {
      report.skipped.push(`${sig.symbol}: already has open position`);
      continue;
    }
    if (recentSymbols.has(sig.symbol)) {
      report.skipped.push(`${sig.symbol}: 35m cooldown active`);
      continue;
    }

    const slPrice = wl?.custom_sl_price || sig.stopLoss;
    const tpPrice = wl?.custom_tp_price || sig.takeProfit;

    if (effectiveMode === "auto") {
      if (!botPermAllowed) {
        report.skipped.push(`${sig.symbol}: Bot Auto-Trade permission disabled on ${report.brokerLabel}`);
        continue;
      }
      if (currentOpenCount >= maxOpenPos) {
        report.skipped.push(`Max open positions (${maxOpenPos}) reached`);
        break;
      }
      // Execute max 2 new trades per 5-minute cloud tick to prevent burst risk
      if (report.executed.length >= 2) break;

      try {
        const spec = await getBybitInstrumentSpec(sig.symbol, creds.environment);
        const leverage = Math.min(25, Math.max(1, Number(settings?.default_leverage || 10)));
        try {
          await bybitPost(
            "/v5/position/set-leverage",
            {
              category: "linear",
              symbol: sig.symbol,
              buyLeverage: String(leverage),
              sellLeverage: String(leverage),
            },
            creds
          );
        } catch {}

        const rawStopDist = Math.max(Math.abs(sig.entry - slPrice), spec.lastPrice * 0.004);
        const safeSlPrice =
          sig.side === "BUY"
            ? slPrice < spec.lastPrice
              ? slPrice
              : spec.lastPrice - rawStopDist
            : slPrice > spec.lastPrice
            ? slPrice
            : spec.lastPrice + rawStopDist;
        const stopDist = Math.max(Math.abs(spec.lastPrice - safeSlPrice), spec.tickSize * 2);
        const safeTpPrice =
          sig.side === "BUY"
            ? tpPrice > spec.lastPrice
              ? tpPrice
              : spec.lastPrice + stopDist * targetRR
            : tpPrice < spec.lastPrice
            ? tpPrice
            : spec.lastPrice - stopDist * targetRR;

        let rawQty = 0;
        if (settings?.sizing_mode === "fixed_lot") {
          rawQty = Number(settings?.default_fixed_lot || 0.05);
        } else if (settings?.sizing_mode === "risk_usd") {
          const cappedUsd = Math.min(Number(settings?.default_risk_usd || 250), maxRiskUsdCap);
          rawQty = cappedUsd / stopDist;
        } else {
          const riskPct = Math.min(3, Math.max(0.1, Number(settings?.default_risk_pct || 0.5)));
          const riskUsd = Math.min(equity * (riskPct / 100), maxRiskUsdCap);
          rawQty = riskUsd / stopDist;
        }

        // For sub-$50 coins (XRP, ADA, DOGE, APT), cap by notional value rather than raw 5-coin lot cap
        const notionalCapQty = spec.lastPrice > 0 ? (equity * 0.25) / spec.lastPrice : maxLotCap;
        const effectiveQtyCap = spec.lastPrice < 50 ? Math.max(maxLotCap, notionalCapQty) : maxLotCap;
        const minNotionalQty = spec.lastPrice > 0 ? 10 / spec.lastPrice : spec.minOrderQty;
        const boundedQty = Math.min(
          effectiveQtyCap,
          spec.maxOrderQty,
          Math.max(spec.minOrderQty, minNotionalQty, rawQty)
        );
        const qty = roundToStep(boundedQty, spec.qtyStep);
        const slStr = roundPriceToTick(safeSlPrice, spec.tickSize);
        const tpStr = roundPriceToTick(safeTpPrice, spec.tickSize);

        const { data } = await bybitPost(
          "/v5/order/create",
          {
            category: "linear",
            symbol: sig.symbol,
            side: sig.side === "BUY" ? "Buy" : "Sell",
            orderType: "Market",
            qty,
            timeInForce: "IOC",
            tpslMode: "Full",
            stopLoss: slStr,
            takeProfit: tpStr,
            slOrderType: "Market",
            tpOrderType: "Market",
          },
          creds
        );

        if (data.retCode === 0) {
          currentOpenCount++;
          openSymbols.add(sig.symbol);
          recentSymbols.add(sig.symbol);
          report.executed.push({
            symbol: sig.symbol,
            side: sig.side,
            qty,
            setup: sig.setup,
            confidence: sig.aiConfidence,
          });
          await Promise.all([
            adminSb.from("trade_approvals").insert({
              user_id: userId,
              symbol: sig.symbol,
              side: sig.side,
              strategy_name: sig.setup,
              timeframe: "15m",
              entry_price: spec.lastPrice,
              sl_price: Number(slStr),
              tp_price: Number(tpStr),
              risk_pct: Number(settings?.default_risk_pct || 0.5) / 100,
              ai_confidence: sig.aiConfidence,
              reason: `Cloud Auto-Trade executed (${qty} qty) · ${sig.reason}`,
              status: "executed",
              execution_venue: activeBroker?.label || "BYBIT_DEMO",
              execution_order_id: data.result?.orderId || null,
            }),
            adminSb.from("trade_history").insert({
              user_id: userId,
              broker_account_id: activeBroker?.id || null,
              broker_label: activeBroker?.label || "Bybit Demo",
              broker_type: activeBroker?.broker_type || "BYBIT",
              broker_order_id: data.result?.orderId || null,
              symbol: sig.symbol,
              side: sig.side,
              status: "OPEN",
              origin: "TRADING_BOT",
              strategy_name: sig.setup,
              qty: Number(qty),
              entry_price: spec.lastPrice,
              sl_price: Number(slStr),
              tp_price: Number(tpStr),
              ai_confidence: sig.aiConfidence,
              notes: sig.reason,
            }),
          ]);
        } else {
          report.skipped.push(`${sig.symbol}: broker rejected (${data.retMsg})`);
        }
      } catch (err) {
        report.skipped.push(`${sig.symbol}: ${err instanceof Error ? err.message : "execution error"}`);
      }
    } else if (effectiveMode === "approve" && report.queued.length < 3) {
      recentSymbols.add(sig.symbol);
      await adminSb.from("trade_approvals").insert({
        user_id: userId,
        symbol: sig.symbol,
        side: sig.side,
        strategy_name: sig.setup,
        timeframe: "15m",
        entry_price: sig.entry,
        sl_price: slPrice,
        tp_price: tpPrice,
        risk_pct: Number(settings?.default_risk_pct || 0.5) / 100,
        ai_confidence: sig.aiConfidence,
        reason: sig.reason,
        status: "pending",
        execution_venue: activeBroker?.label || "BYBIT_DEMO",
      });
      report.queued.push({
        symbol: sig.symbol,
        side: sig.side,
        setup: sig.setup,
        confidence: sig.aiConfidence,
      });
    }
  }

  return report;
}

async function runUnattendedFounderFallback(): Promise<UserTickReport> {
  const report: UserTickReport = {
    email: "mabinuoridare@gmail.com",
    brokerLabel: "Bybit Demo",
    mode: "auto",
    scanned: 0,
    managedPositions: [],
    executed: [],
    queued: [],
    skipped: [],
  };
  const apiKey = (process.env.BYBIT_DEMO_API_KEY || "").trim();
  const apiSecret = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
  if (!apiKey || !apiSecret) {
    report.skipped.push("Missing BYBIT_DEMO_API_KEY / SECRET on server.");
    return report;
  }
  const creds: BybitCreds = { apiKey, apiSecret, environment: "DEMO" };
  const snapshot = await syncBybitAccount(creds);
  const equity = snapshot.usdtBalance > 0 ? snapshot.usdtBalance : snapshot.totalEquity;
  const openPositions = snapshot.positions || [];
  const openSymbols = new Set(openPositions.map((p) => p.symbol.toUpperCase()));

  // 1. Auto-Breakeven management (+1.5R) on all open positions
  for (const pos of openPositions) {
    try {
      const isLong = pos.side === "BUY";
      const stopDist = pos.stopLoss > 0 ? Math.abs(pos.entryPrice - pos.stopLoss) : pos.entryPrice * 0.008;
      const favorable = isLong ? pos.markPrice - pos.entryPrice : pos.entryPrice - pos.markPrice;
      if (stopDist > 0 && favorable >= stopDist * 1.5) {
        const targetBe = isLong ? pos.entryPrice * 1.0008 : pos.entryPrice * 0.9992;
        const needsBe = pos.stopLoss === 0 || (isLong ? pos.stopLoss < targetBe : pos.stopLoss > targetBe);
        if (needsBe) {
          const spec = await getBybitInstrumentSpec(pos.symbol, "DEMO");
          const slStr = roundPriceToTick(targetBe, spec.tickSize);
          await bybitPost(
            "/v5/position/trading-stop",
            { category: "linear", symbol: pos.symbol, stopLoss: slStr, positionIdx: 0 },
            creds
          );
          report.managedPositions.push(`${pos.symbol}: moved SL to Breakeven (${slStr})`);
        }
      }
    } catch {}
  }

  // 2. Daily risk cap (3.5%) & max open positions (4)
  const floatingLossUsd = snapshot.unrealisedPnl < 0 ? Math.abs(snapshot.unrealisedPnl) : 0;
  const floatingLossPct = equity > 0 ? (floatingLossUsd / equity) * 100 : 0;
  if (floatingLossPct >= 3.5 || floatingLossUsd >= 3500) {
    report.skipped.push(`Daily loss cap reached (-${floatingLossPct.toFixed(2)}%).`);
    return report;
  }
  if (openPositions.length >= 4) {
    report.skipped.push("Max open positions (4) active.");
    return report;
  }

  // 3. Scan 16 liquid crypto pairs across all default active strategies
  const enabledStrategies = STRATEGY_CATALOG.filter((s) => s.defaultActive).map((s) => s.id);
  const scanResults = await Promise.all(
    CLOUD_SCAN_UNIVERSE.map(async (sym) => {
      try {
        const { bars, source } = await fetchBrokerCandles(sym, "15", 130, "bybit");
        if (bars.length < 35) return null;
        return analyzeMarketWithStrategies(sym, source, bars, {
          aiMode: "a_plus",
          targetRR: 2.5,
          enabledStrategyIds: enabledStrategies,
        });
      } catch {
        return null;
      }
    })
  );
  const valid = scanResults
    .filter((s): s is NonNullable<typeof s> => s !== null)
    .sort((a, b) => b.aiConfidence - a.aiConfidence);
  report.scanned = valid.length;

  let currentOpen = openPositions.length;
  for (const sig of valid) {
    if (sig.verdict !== "APPROVED" || sig.side === "NEUTRAL" || sig.aiConfidence < 80) continue;
    if (openSymbols.has(sig.symbol)) continue;
    if (currentOpen >= 4 || report.executed.length >= 1) break;
    try {
      const spec = await getBybitInstrumentSpec(sig.symbol, "DEMO");
      const rawStopDist = Math.max(Math.abs(sig.entry - sig.stopLoss), spec.lastPrice * 0.005);
      const safeSl = sig.side === "BUY" ? spec.lastPrice - rawStopDist : spec.lastPrice + rawStopDist;
      const safeTp = sig.side === "BUY" ? spec.lastPrice + rawStopDist * 2.5 : spec.lastPrice - rawStopDist * 2.5;
      const riskUsd = Math.min(equity * 0.005, 2500);
      const notionalCapQty = spec.lastPrice > 0 ? (equity * 0.25) / spec.lastPrice : 5;
      const effectiveQtyCap = spec.lastPrice < 50 ? Math.max(5, notionalCapQty) : 5;
      const minNotionalQty = spec.lastPrice > 0 ? 10 / spec.lastPrice : spec.minOrderQty;
      const qty = roundToStep(
        Math.min(effectiveQtyCap, spec.maxOrderQty, Math.max(spec.minOrderQty, minNotionalQty, riskUsd / rawStopDist)),
        spec.qtyStep
      );
      const slStr = roundPriceToTick(safeSl, spec.tickSize);
      const tpStr = roundPriceToTick(safeTp, spec.tickSize);
      const { data } = await bybitPost(
        "/v5/order/create",
        {
          category: "linear",
          symbol: sig.symbol,
          side: sig.side === "BUY" ? "Buy" : "Sell",
          orderType: "Market",
          qty,
          timeInForce: "IOC",
          tpslMode: "Full",
          stopLoss: slStr,
          takeProfit: tpStr,
          slOrderType: "Market",
          tpOrderType: "Market",
        },
        creds
      );
      if (data.retCode === 0) {
        currentOpen++;
        openSymbols.add(sig.symbol);
        report.executed.push({
          symbol: sig.symbol,
          side: sig.side,
          qty,
          setup: sig.setup,
          confidence: sig.aiConfidence,
        });
      } else {
        report.skipped.push(`${sig.symbol}: ${data.retMsg}`);
      }
    } catch (err) {
      report.skipped.push(`${sig.symbol}: ${err instanceof Error ? err.message : "err"}`);
    }
  }
  return report;
}

async function handleTick(req: NextRequest) {
  const started = Date.now();
  const adminSb = getAdminSupabase();

  // Path 1: 24/7 Cloud Cron (runs for all active auto-trading users even when laptops are off)
  if (isAuthorizedCron(req)) {
    if (!adminSb) {
      const founderReport = await runUnattendedFounderFallback();
      return NextResponse.json({
        ok: true,
        trigger: "cloud_cron_founder",
        ranAt: new Date().toISOString(),
        latencyMs: Date.now() - started,
        usersProcessed: 1,
        reports: [founderReport],
      });
    }
    const { data: profiles } = await adminSb
      .from("profiles")
      .select("id, email, community_access")
      .neq("community_access", "suspended");

    const reports: UserTickReport[] = [];
    for (const p of profiles || []) {
      const r = await runTickForUser(adminSb, p.id, p.email || "");
      reports.push(r);
    }

    return NextResponse.json({
      ok: true,
      trigger: "cloud_cron",
      ranAt: new Date().toISOString(),
      latencyMs: Date.now() - started,
      usersProcessed: reports.length,
      reports,
    });
  }

  // Path 2: Authenticated Signed-In User Heartbeat / Manual Run
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const clientToUse = adminSb || (supabase as unknown as SupabaseClient);
  const report = await runTickForUser(clientToUse, user.id, user.email || "");
  return NextResponse.json({
    ok: true,
    trigger: "user_session",
    ranAt: new Date().toISOString(),
    latencyMs: Date.now() - started,
    report,
  });
}

export async function GET(req: NextRequest) {
  return handleTick(req);
}

export async function POST(req: NextRequest) {
  return handleTick(req);
}
