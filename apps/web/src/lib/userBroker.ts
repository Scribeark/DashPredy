import { createServerSupabaseClient } from "@/lib/supabase/server";
import { BybitCreds, BybitEnv } from "@/lib/bybit";
import { decryptCredentials } from "@/lib/crypto";
import { isFounderEmail } from "@/lib/auth";

export type BrokerPermission = "read" | "manual" | "bot" | "flatten";

export interface ResolvedUserBybit {
  ok: boolean;
  connected: boolean;
  userId?: string;
  email?: string;
  accountLabel?: string;
  accountId?: string;
  creds?: BybitCreds;
  maxLotCap: number;
  maxRiskUsdCap: number;
  permissions: {
    read: boolean;
    manual: boolean;
    bot: boolean;
    flatten: boolean;
  };
  error?: string;
}

/**
 * Resolves Bybit credentials strictly for the authenticated user:
 * 1. Checks user's own encrypted row in `public.broker_accounts` first.
 * 2. ONLY falls back to server env `BYBIT_DEMO_API_KEY` when the signed-in user IS the Founder.
 * 3. Community members NEVER inherit Founder env keys — they must connect their own broker API key.
 */
export async function resolveUserBybit(
  requiredPerm: BrokerPermission = "read"
): Promise<ResolvedUserBybit> {
  const supabase = await createServerSupabaseClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      ok: false,
      connected: false,
      maxLotCap: 0,
      maxRiskUsdCap: 0,
      permissions: { read: false, manual: false, bot: false, flatten: false },
      error: "Authentication required.",
    };
  }

  // Check if community user has viewer-only or suspended status
  const { data: prof } = await supabase
    .from("profiles")
    .select("community_access")
    .eq("id", user.id)
    .maybeSingle();

  const founder = isFounderEmail(user.email);
  if (!founder && prof?.community_access === "suspended") {
    return {
      ok: false,
      connected: false,
      maxLotCap: 0,
      maxRiskUsdCap: 0,
      permissions: { read: false, manual: false, bot: false, flatten: false },
      error: "Account access is currently paused by the workspace administrator.",
    };
  }
  if (!founder && requiredPerm !== "read" && prof?.community_access === "viewer") {
    return {
      ok: false,
      connected: false,
      maxLotCap: 0,
      maxRiskUsdCap: 0,
      permissions: { read: true, manual: false, bot: false, flatten: false },
      error: "Your account is in Viewer mode. Request Trader permissions to place orders.",
    };
  }

  // 1. Check user's own saved Bybit row in `broker_accounts`
  const { data: row } = await supabase
    .from("broker_accounts")
    .select("*")
    .eq("user_id", user.id)
    .eq("broker_type", "BYBIT")
    .eq("is_active", true)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (row && row.encrypted_credentials) {
    const decrypted = decryptCredentials(row.encrypted_credentials);
    if (decrypted?.apiKey && decrypted?.apiSecret) {
      const perms = {
        read: row.perm_read_balance !== false,
        manual: row.perm_manual_trade !== false,
        bot: row.perm_bot_auto_trade !== false,
        flatten: row.perm_auto_flatten !== false,
      };
      if (!perms[requiredPerm]) {
        return {
          ok: false,
          connected: true,
          userId: user.id,
          email: user.email,
          accountId: row.id,
          accountLabel: row.label,
          maxLotCap: Number(row.max_lot_cap || 10),
          maxRiskUsdCap: Number(row.max_risk_usd_cap || 2500),
          permissions: perms,
          error: `Permission '${requiredPerm}' is turned off for ${row.label}. Enable it under Brokers.`,
        };
      }
      const env: BybitEnv = row.environment === "LIVE" ? "LIVE" : "DEMO";
      return {
        ok: true,
        connected: true,
        userId: user.id,
        email: user.email,
        accountId: row.id,
        accountLabel: row.label,
        creds: {
          apiKey: decrypted.apiKey,
          apiSecret: decrypted.apiSecret,
          environment: env,
        },
        maxLotCap: Number(row.max_lot_cap || 10),
        maxRiskUsdCap: Number(row.max_risk_usd_cap || 2500),
        permissions: perms,
      };
    }
  }

  // 2. Founder-ONLY personal Bybit Demo key (NEVER shared with other users!)
  if (founder) {
    const apiKey = (process.env.BYBIT_DEMO_API_KEY || "").trim();
    const apiSecret = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
    if (apiKey && apiSecret) {
      return {
        ok: true,
        connected: true,
        userId: user.id,
        email: user.email,
        accountLabel: "Founder Bybit Demo",
        creds: { apiKey, apiSecret, environment: "DEMO" },
        maxLotCap: 50,
        maxRiskUsdCap: 25000,
        permissions: { read: true, manual: true, bot: true, flatten: true },
      };
    }
  }

  // 3. Community member has not connected their own broker yet -> clean disconnected state
  return {
    ok: false,
    connected: false,
    userId: user.id,
    email: user.email,
    maxLotCap: 5,
    maxRiskUsdCap: 1000,
    permissions: { read: false, manual: false, bot: false, flatten: false },
    error: "Connect your Bybit API key under Brokers to enable live balance & trading.",
  };
}
