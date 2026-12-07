import { createServerSupabaseClient } from "@/lib/supabase/server";
import { BybitCreds, BybitEnv } from "@/lib/bybit";
import { decryptCredentials } from "@/lib/crypto";
import { isFounderEmail } from "@/lib/auth";
import {
  BrokerDailyDrawdownProfile,
  extractBrokerDrawdown,
} from "@/lib/brokerDrawdown";

export type BrokerPermission = "read" | "manual" | "bot" | "flatten";

export interface ResolvedUserBybit {
  ok: boolean;
  connected: boolean;
  userId?: string;
  email?: string;
  accountLabel?: string;
  accountId?: string;
  brokerType?: string;
  providerTag?: string;
  environment?: string;
  savedBalance?: number;
  savedEquity?: number;
  symbolMap?: Record<string, unknown> | null;
  decryptedCreds?: { apiKey?: string; apiSecret?: string; passphrase?: string } | null;
  dailyDrawdown?: BrokerDailyDrawdownProfile;
  creds?: BybitCreds;
  iqOptionToken?: string;
  iqOptionEnv?: "DEMO" | "LIVE";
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
 * Resolves the SINGLE active broker strictly for the authenticated user:
 * 1. Fetches the user's single `is_active = true` row from `public.broker_accounts`.
 * 2. If another non-Bybit broker is currently active, Bybit goes SILENT (never 2 active brokers).
 * 3. Founder env Bybit Demo keys apply ONLY when the active broker row is Bybit (without custom keys)
 *    or when Founder has zero saved rows in `broker_accounts`.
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

  // Fetch ALL rows for user to know whether they have an explicit active broker or explicitly silenced all
  const { data: allRows } = await supabase
    .from("broker_accounts")
    .select("*")
    .eq("user_id", user.id)
    .order("is_active", { ascending: false })
    .order("created_at", { ascending: false });

  const activeRow = (allRows || []).find((r) => r.is_active === true) || null;

  if (activeRow) {
    const perms = {
      read: activeRow.perm_read_balance !== false,
      manual: activeRow.perm_manual_trade !== false,
      bot: activeRow.perm_bot_auto_trade !== false,
      flatten: activeRow.perm_auto_flatten !== false,
    };

    if (!perms[requiredPerm]) {
      return {
        ok: false,
        connected: true,
        userId: user.id,
        email: user.email,
        accountId: activeRow.id,
        accountLabel: activeRow.label,
        brokerType: activeRow.broker_type,
        maxLotCap: Number(activeRow.max_lot_cap || 10),
        maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 2500),
        permissions: perms,
        error: `Permission '${requiredPerm}' is turned off for ${activeRow.label}. Enable it under Brokers.`,
      };
    }

    const effectiveProviderTag = String(
      activeRow.provider_tag || activeRow.broker_type || ""
    ).toUpperCase();
    const savedBalance = Number(activeRow.balance || 0);
    const savedEquity = Number(activeRow.equity || activeRow.balance || 0);
    const dailyDrawdown = extractBrokerDrawdown(activeRow.symbol_map);

    // If active broker is BYBIT -> use its encrypted keys (or Founder env Demo keys if this is Founder's built-in Bybit Demo row)
    if (activeRow.broker_type === "BYBIT") {
      if (activeRow.encrypted_credentials) {
        const decrypted = decryptCredentials(activeRow.encrypted_credentials);
        if (decrypted?.apiKey && decrypted?.apiSecret) {
          const env: BybitEnv = activeRow.environment === "LIVE" ? "LIVE" : "DEMO";
          return {
            ok: true,
            connected: true,
            userId: user.id,
            email: user.email,
            accountId: activeRow.id,
            accountLabel: activeRow.label,
            brokerType: "BYBIT",
            providerTag: effectiveProviderTag,
            environment: env,
            savedBalance,
            savedEquity,
            dailyDrawdown,
            creds: {
              apiKey: decrypted.apiKey,
              apiSecret: decrypted.apiSecret,
              environment: env,
            },
            maxLotCap: Number(activeRow.max_lot_cap || 10),
            maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 2500),
            permissions: perms,
          };
        }
      } else if (founder && activeRow.environment !== "LIVE") {
        const apiKey = (process.env.BYBIT_DEMO_API_KEY || "").trim();
        const apiSecret = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
        if (apiKey && apiSecret) {
          return {
            ok: true,
            connected: true,
            userId: user.id,
            email: user.email,
            accountId: activeRow.id,
            accountLabel: activeRow.label || "Bybit Demo",
            brokerType: "BYBIT",
            providerTag: effectiveProviderTag,
            environment: "DEMO",
            savedBalance,
            savedEquity,
            dailyDrawdown,
            creds: { apiKey, apiSecret, environment: "DEMO" },
            maxLotCap: Number(activeRow.max_lot_cap || 50),
            maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 25000),
            permissions: perms,
          };
        }
      }
      return {
        ok: false,
        connected: false,
        userId: user.id,
        email: user.email,
        accountId: activeRow.id,
        accountLabel: activeRow.label || "Bybit",
        brokerType: "BYBIT",
        providerTag: effectiveProviderTag,
        maxLotCap: Number(activeRow.max_lot_cap || 10),
        maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 2500),
        permissions: perms,
        error: "Bybit credentials could not be read. Re-verify your Bybit API keys under Brokers.",
      };
    }

    // If active broker is IQ_OPTION -> resolve user's encrypted IQ Option MCP token (Bybit stays strictly SILENT!)
    if (activeRow.broker_type === "IQ_OPTION") {
      let token = "";
      if (activeRow.encrypted_credentials) {
        const decrypted = decryptCredentials(activeRow.encrypted_credentials);
        token = (decrypted?.apiKey || decrypted?.token || "").trim();
      }
      if (!token && founder) {
        token = (process.env.IQ_OPTION_MCP_TOKEN || "").trim();
      }
      if (token) {
        const iqEnv: "DEMO" | "LIVE" = activeRow.environment === "LIVE" ? "LIVE" : "DEMO";
        return {
          ok: true,
          connected: true,
          userId: user.id,
          email: user.email,
          accountId: activeRow.id,
          accountLabel:
            activeRow.label && !/mcp/i.test(activeRow.label) ? activeRow.label : "IQ Option",
          brokerType: "IQ_OPTION",
          providerTag: "IQ_OPTION",
          environment: iqEnv,
          savedBalance,
          savedEquity,
          dailyDrawdown,
          iqOptionToken: token,
          iqOptionEnv: iqEnv,
          maxLotCap: Number(activeRow.max_lot_cap || 10),
          maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 2500),
          permissions: perms,
        };
      }
      return {
        ok: false,
        connected: false,
        userId: user.id,
        email: user.email,
        accountId: activeRow.id,
        accountLabel:
          activeRow.label && !/mcp/i.test(activeRow.label) ? activeRow.label : "IQ Option",
        brokerType: "IQ_OPTION",
        providerTag: "IQ_OPTION",
        maxLotCap: Number(activeRow.max_lot_cap || 10),
        maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 2500),
        permissions: perms,
        error: "IQ Option credentials could not be read. Re-enter your IQ Option token under Brokers.",
      };
    }

    // Active broker is any other supported brokerage (Binance, OKX, OANDA, Deriv, MT5/MT4, cTrader, TradeLocker, Bitget, KuCoin, Kraken, Paper, etc.)
    // Bybit stays strictly SILENT, while Universal Broker Engine powers this active brokerage cleanly!
    const decGeneric = activeRow.encrypted_credentials
      ? decryptCredentials(activeRow.encrypted_credentials)
      : null;
    return {
      ok: true,
      connected: true,
      userId: user.id,
      email: user.email,
      accountId: activeRow.id,
      accountLabel: activeRow.label,
      brokerType: activeRow.broker_type,
      providerTag: effectiveProviderTag,
      environment: activeRow.environment || "DEMO",
      savedBalance,
      savedEquity,
      symbolMap:
        activeRow.symbol_map && typeof activeRow.symbol_map === "object"
          ? (activeRow.symbol_map as Record<string, unknown>)
          : null,
      decryptedCreds: decGeneric,
      dailyDrawdown,
      maxLotCap: Number(activeRow.max_lot_cap || 10),
      maxRiskUsdCap: Number(activeRow.max_risk_usd_cap || 2500),
      permissions: perms,
    };
  }

  // Only fall back to Founder env Bybit Demo if Founder has ZERO broker_accounts rows at all
  if (founder && (!allRows || allRows.length === 0)) {
    const apiKey = (process.env.BYBIT_DEMO_API_KEY || "").trim();
    const apiSecret = (process.env.BYBIT_DEMO_API_SECRET || "").trim();
    if (apiKey && apiSecret) {
      return {
        ok: true,
        connected: true,
        userId: user.id,
        email: user.email,
        accountLabel: "Bybit Demo",
        brokerType: "BYBIT",
        creds: { apiKey, apiSecret, environment: "DEMO" },
        maxLotCap: 50,
        maxRiskUsdCap: 25000,
        permissions: { read: true, manual: true, bot: true, flatten: true },
      };
    }
  }

  return {
    ok: false,
    connected: false,
    userId: user.id,
    email: user.email,
    maxLotCap: 5,
    maxRiskUsdCap: 1000,
    permissions: { read: false, manual: false, bot: false, flatten: false },
    error: "No active broker selected. Activate a brokerage under Brokers.",
  };
}
