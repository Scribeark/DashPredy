import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { encryptCredentials, maskApiKey } from "@/lib/crypto";
import { mergeBrokerDrawdownIntoSymbolMap } from "@/lib/brokerDrawdown";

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

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("broker_accounts")
    .select(SELECT_COLS)
    .eq("user_id", user.id)
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: false });

  if (error) return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, accounts: data || [] });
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
    (body.dailyDrawdown && typeof body.dailyDrawdown === "object") ||
    (body.brokerConfig && typeof body.brokerConfig === "object")
  ) {
    const { data: existing } = await supabase
      .from("broker_accounts")
      .select("symbol_map")
      .eq("id", id)
      .eq("user_id", user.id)
      .maybeSingle();
    let nextMap: Record<string, unknown> =
      existing?.symbol_map && typeof existing.symbol_map === "object"
        ? { ...(existing.symbol_map as Record<string, unknown>) }
        : {};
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
