import { NextRequest, NextResponse } from "next/server";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import { encryptCredentials, maskApiKey } from "@/lib/crypto";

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
]);

export async function GET() {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const { data, error } = await supabase
    .from("broker_accounts")
    .select(
      "id, label, broker_type, provider_tag, environment, account_currency, api_key_preview, permissions_verified, bridge_token, balance, equity, unrealized_pnl, connection_latency_ms, is_active, last_synced_at, created_at"
    )
    .eq("user_id", user.id)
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
    const environment = ["PAPER", "DEMO", "LIVE"].includes(String(body.environment || "DEMO").toUpperCase())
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
        permissions_verified: Boolean(body.verified),
        balance: Number(body.balance || 0),
        equity: Number(body.equity || 0),
        connection_latency_ms: body.latencyMs ? Number(body.latencyMs) : null,
      })
      .select(
        "id, label, broker_type, provider_tag, environment, api_key_preview, permissions_verified, bridge_token, balance, equity, is_active, created_at"
      )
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
