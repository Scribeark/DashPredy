import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { decryptCredentials, encryptCredentials, maskApiKey } from "@/lib/crypto";
import {
  extractBrokerDrawdown,
  getTradingDayKey,
  mergeBrokerDrawdownIntoSymbolMap,
} from "@/lib/brokerDrawdown";
import { BybitEnv, syncBybitAccount } from "@/lib/bybit";
import { fetchIqOptionClosedHistory } from "@/lib/iqoption";
import { isFounderEmail } from "@/lib/auth";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

const ALLOWED_DB_TYPES = new Set([
  "PAPER",
  "BYBIT",
  "BINANCE",
  "OKX",
  "DERIV",
  "MT5_EA",
  "CTRADER",
  "IQ_OPTION",
]);

const SELECT_COLS =
  "id, label, broker_type, provider_tag, environment, account_currency, api_key_preview, permissions_verified, bridge_token, balance, equity, is_active, perm_read_balance, perm_manual_trade, perm_bot_auto_trade, perm_auto_flatten, max_lot_cap, max_risk_usd_cap, symbol_map, created_at";

async function computeCurrentRealizedTodayUsd(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  userId: string,
  accRow: {
    id?: string;
    broker_type?: string;
    environment?: string;
    encrypted_credentials?: string | null;
  },
  isFounder: boolean
): Promise<number> {
  try {
    const startMs = Date.UTC(
      new Date().getUTCFullYear(),
      new Date().getUTCMonth(),
      new Date().getUTCDate()
    );
    if (accRow.broker_type === "BYBIT") {
      let apiKey = "";
      let apiSecret = "";
      const environment: BybitEnv = accRow.environment === "LIVE" ? "LIVE" : "DEMO";
      if (accRow.encrypted_credentials) {
        const dec = decryptCredentials(accRow.encrypted_credentials);
        if (dec?.apiKey && dec?.apiSecret) {
          apiKey = dec.apiKey;
          apiSecret = dec.apiSecret;
        }
      } else if (isFounder && environment === "DEMO") {
        apiKey = (process.env.BYBIT_DEMO_API_KEY || "").trim();
        apiSecret = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
      }
      if (apiKey && apiSecret) {
        const snap = await syncBybitAccount({ apiKey, apiSecret, environment });
        return Number(snap.dailyRealizedPnl || 0);
      }
    } else if (accRow.broker_type === "IQ_OPTION") {
      let token = "";
      const env = accRow.environment === "LIVE" ? "LIVE" : "DEMO";
      if (accRow.encrypted_credentials) {
        const dec = decryptCredentials(accRow.encrypted_credentials);
        if (dec?.apiKey) token = dec.apiKey;
      } else if (isFounder && process.env.IQ_OPTION_MCP_TOKEN) {
        token = process.env.IQ_OPTION_MCP_TOKEN.trim();
      }
      if (token) {
        const closed = await fetchIqOptionClosedHistory(token, env);
        return closed
          .filter((c) => new Date(c.closedAt).getTime() >= startMs)
          .reduce((a, c) => a + Number(c.realizedPnl || 0), 0);
      }
    } else if (accRow.id) {
      const { data: closedRows } = await supabase
        .from("trade_history")
        .select("realized_pnl")
        .eq("user_id", userId)
        .eq("broker_account_id", accRow.id)
        .eq("status", "CLOSED")
        .gte("closed_at", new Date(startMs).toISOString());
      return (closedRows || []).reduce((a, r) => a + Number(r.realized_pnl || 0), 0);
    }
  } catch {}
  return 0;
}

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("broker_accounts")
    .select(`${SELECT_COLS}, encrypted_credentials`)
    .eq("user_id", user.id)
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });

  const founder = isFounderEmail(user.email || "");
  const todayUtc = getTradingDayKey("UTC");
  const accountsOut = [];

  for (const row of data || []) {
    let symbolMap = row.symbol_map;
    const dd = extractBrokerDrawdown(symbolMap);
    // Requested one-time founder Bybit Daily Cap refresh for live testing on 2026-12-04
    if (
      founder &&
      row.broker_type === "BYBIT" &&
      todayUtc === "2026-12-04" &&
      dd.autoResetStamp !== "2026-12-04-v53-refresh"
    ) {
      const realizedToday = await computeCurrentRealizedTodayUsd(supabase, user.id, row, founder);
      symbolMap = mergeBrokerDrawdownIntoSymbolMap(symbolMap, {
        lockedTradingDay: null,
        lockedAt: null,
        lockedLossUsd: null,
        lockedLossPct: null,
        resetTradingDay: todayUtc,
        resetBaselineRealizedPnl: realizedToday,
        resetAt: new Date().toISOString(),
        autoResetStamp: "2026-12-04-v53-refresh",
      });
      await supabase
        .from("broker_accounts")
        .update({ symbol_map: symbolMap, updated_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("user_id", user.id);
    }
    const { encrypted_credentials: _omit, ...safeRow } = row;
    void _omit;
    accountsOut.push({ ...safeRow, symbol_map: symbolMap });
  }

  return NextResponse.json({ ok: true, accounts: accountsOut });
}

export async function POST(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  try {
    const body = await req.json();
    const rawProvider = String(body.brokerType || "BYBIT").toUpperCase();
    const dbBrokerType = ALLOWED_DB_TYPES.has(rawProvider) ? rawProvider : "MT5_EA";
    const providerTag = String(body.providerTag || rawProvider);
    const environment = ["PAPER", "DEMO", "LIVE"].includes(
      String(body.environment || "DEMO").toUpperCase()
    )
      ? String(body.environment || "DEMO").toUpperCase()
      : "DEMO";
    const label = String(body.label || `${providerTag} ${environment}`).slice(0, 64);
    const apiKey = String(body.apiKey || "").trim();
    const apiSecret = String(body.apiSecret || "").trim();
    const passphrase = String(body.passphrase || "").trim();

    let encrypted: string | null = null;
    let preview: string | null = null;

    if (apiKey) {
      const creds: Record<string, string> = { apiKey };
      if (apiSecret) creds.apiSecret = apiSecret;
      if (passphrase) creds.passphrase = passphrase;
      encrypted = encryptCredentials(creds);
      preview = maskApiKey(apiKey);
    }

    // Strict Single Active Broker Rule: silence all other connected brokers before activating the new one
    await supabase
      .from("broker_accounts")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("user_id", user.id)
      .eq("is_active", true);

    const { data, error } = await supabase
      .from("broker_accounts")
      .insert({
        user_id: user.id,
        label,
        broker_type: dbBrokerType,
        provider_tag: providerTag,
        environment,
        api_key_preview: preview,
        encrypted_credentials: encrypted,
        permissions_verified: Boolean(apiKey),
        is_active: true,
        perm_read_balance: body.permReadBalance !== false,
        perm_manual_trade: body.permManualTrade !== false,
        perm_bot_auto_trade: body.permBotAutoTrade !== false,
        perm_auto_flatten: body.permAutoFlatten !== false,
        max_lot_cap: Number(body.maxLotCap || 10),
        max_risk_usd_cap: Number(body.maxRiskUsdCap || 2500),
        symbol_map: mergeBrokerDrawdownIntoSymbolMap(
          {},
          {
            enabled: true,
            limitPct: Number(body.dailyLossLimitPct || 3.5),
            limitUsd: Number(body.dailyLossLimitUsd || 0),
          }
        ),
      })
      .select(SELECT_COLS)
      .single();

    if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    return NextResponse.json({ ok: true, account: data });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to save account" },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const body = await req.json();
  const id = String(body.id || "");
  if (!id) return NextResponse.json({ ok: false, error: "Missing account id" }, { status: 400 });

  // Strict Single Active Broker Rule: when activating this broker, silence all other brokers first
  if (body.isActive === true) {
    await supabase
      .from("broker_accounts")
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq("user_id", user.id)
      .neq("id", id)
      .eq("is_active", true);
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (typeof body.isActive === "boolean") patch.is_active = body.isActive;
  if (typeof body.permReadBalance === "boolean") patch.perm_read_balance = body.permReadBalance;
  if (typeof body.permManualTrade === "boolean") patch.perm_manual_trade = body.permManualTrade;
  if (typeof body.permBotAutoTrade === "boolean") patch.perm_bot_auto_trade = body.permBotAutoTrade;
  if (typeof body.permAutoFlatten === "boolean") patch.perm_auto_flatten = body.permAutoFlatten;
  if (body.maxLotCap != null) patch.max_lot_cap = Number(body.maxLotCap);
  if (body.maxRiskUsdCap != null) patch.max_risk_usd_cap = Number(body.maxRiskUsdCap);
  if (body.symbolMap != null) patch.symbol_map = body.symbolMap;

  if (
    body.action === "resetDailyCap" ||
    (body.dailyDrawdown && typeof body.dailyDrawdown === "object") ||
    (body.brokerConfig && typeof body.brokerConfig === "object")
  ) {
    const { data: existing } = await supabase
      .from("broker_accounts")
      .select("id, symbol_map, broker_type, environment, encrypted_credentials")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle();
    let nextMap: Record<string, unknown> =
      existing?.symbol_map && typeof existing.symbol_map === "object"
        ? { ...(existing.symbol_map as Record<string, unknown>) }
        : {};
    if (body.action === "resetDailyCap") {
      const rolloverTz = typeof body.rolloverTz === "string" ? body.rolloverTz : "UTC";
      const todayKey = getTradingDayKey(rolloverTz);
      const realizedToday =
        body.currentDailyRealizedPnl != null && Number.isFinite(Number(body.currentDailyRealizedPnl))
          ? Number(body.currentDailyRealizedPnl)
          : existing
          ? await computeCurrentRealizedTodayUsd(supabase, user.id, existing, isFounderEmail(user.email || ""))
          : 0;
      nextMap = mergeBrokerDrawdownIntoSymbolMap(nextMap, {
        lockedTradingDay: null,
        lockedAt: null,
        lockedLossUsd: null,
        lockedLossPct: null,
        resetTradingDay: todayKey,
        resetBaselineRealizedPnl: realizedToday,
        resetAt: new Date().toISOString(),
      });
    }
    if (body.dailyDrawdown && typeof body.dailyDrawdown === "object") {
      nextMap = mergeBrokerDrawdownIntoSymbolMap(nextMap, body.dailyDrawdown);
    }
    if (body.brokerConfig && typeof body.brokerConfig === "object") {
      const prevCfg =
        nextMap._brokerConfig && typeof nextMap._brokerConfig === "object"
          ? (nextMap._brokerConfig as Record<string, unknown>)
          : {};
      nextMap._brokerConfig = {
        ...prevCfg,
        ...(body.brokerConfig as Record<string, unknown>),
      };
    }
    patch.symbol_map = nextMap;
  }

  const { data, error } = await supabase
    .from("broker_accounts")
    .update(patch)
    .eq("id", id)
    .eq("user_id", user.id)
    .select(SELECT_COLS)
    .single();

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, account: data });
}

export async function DELETE(req: NextRequest) {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const id = req.nextUrl.searchParams.get("id");
  if (!id) return NextResponse.json({ ok: false, error: "Missing account id" }, { status: 400 });

  const { error } = await supabase
    .from("broker_accounts")
    .delete()
    .eq("id", id)
    .eq("user_id", user.id);

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true });
}
