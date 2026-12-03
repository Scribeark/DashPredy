import { NextResponse } from "next/server";
import { resolveUserBybit } from "@/lib/userBroker";
import { getMarketsForBroker, MarketInstrument } from "@/lib/markets";
import { callIqOptionMcpTool } from "@/lib/iqoption";

export const runtime = "nodejs";
export const preferredRegion = "fra1";

function normalizeTickerKey(raw: string): string {
  return String(raw || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .replace(/OTC$/, "")
    .replace(/USD$/, "USDT");
}

/**
 * Returns ONLY the tradable instruments accessible on the user's currently active
 * connected brokerage — verified against the broker's live symbol catalog when
 * available, with clean instant fallback to the broker's scoped catalog.
 */
export async function GET() {
  const resolved = await resolveUserBybit("read");
  const brokerType = resolved.connected
    ? String(resolved.providerTag || resolved.brokerType || "BYBIT").toUpperCase()
    : null;
  const baseline = getMarketsForBroker(brokerType);

  if (!resolved.connected || !brokerType) {
    return NextResponse.json({
      ok: true,
      brokerType: null,
      brokerLabel: "No Active Broker",
      liveVerified: false,
      instruments: baseline,
    });
  }

  // Live verify against OKX SWAP instruments
  if (brokerType === "OKX") {
    try {
      const res = await fetch("https://www.okx.com/api/v5/public/instruments?instType=SWAP", {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      const data = await res.json();
      const list: { instId?: string; state?: string }[] = data?.data || [];
      const activeBases = new Set(
        list
          .filter((i) => i.state === "live" && i.instId?.endsWith("-USDT-SWAP"))
          .map((i) => String(i.instId).replace("-USDT-SWAP", "USDT").toUpperCase())
      );
      if (activeBases.size > 0) {
        const filtered = baseline.filter((m) =>
          activeBases.has(m.symbol.replace(/^1000/, "").toUpperCase())
        );
        return NextResponse.json({
          ok: true,
          brokerType,
          brokerLabel: resolved.accountLabel || "OKX",
          liveVerified: true,
          brokerTotalSymbols: activeBases.size,
          instruments: filtered.length > 0 ? filtered : baseline,
        });
      }
    } catch {}
  }

  // Live verify against Binance USDT-M Futures symbols
  if (brokerType === "BINANCE") {
    try {
      const res = await fetch("https://fapi.binance.com/fapi/v1/exchangeInfo", {
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      });
      const data = await res.json();
      const list: { symbol?: string; status?: string }[] = data?.symbols || [];
      const activeSet = new Set(
        list
          .filter((i) => i.status === "TRADING" && i.symbol)
          .map((i) => String(i.symbol).toUpperCase())
      );
      if (activeSet.size > 0) {
        const filtered = baseline.filter((m) => activeSet.has(m.symbol.toUpperCase()));
        return NextResponse.json({
          ok: true,
          brokerType,
          brokerLabel: resolved.accountLabel || "Binance",
          liveVerified: true,
          brokerTotalSymbols: activeSet.size,
          instruments: filtered.length > 0 ? filtered : baseline,
        });
      }
    } catch {}
  }

  // Live verify against Bybit's active linear USDT perpetual contracts
  if (brokerType === "BYBIT" && resolved.creds) {
    try {
      const base =
        resolved.creds.environment === "LIVE"
          ? "https://api.bybit.com"
          : "https://api-demo.bybit.com";
      const res = await fetch(
        `${base}/v5/market/instruments-info?category=linear&limit=500`,
        { cache: "no-store", signal: AbortSignal.timeout(5000) }
      );
      const data = await res.json();
      const list: { symbol?: string; status?: string }[] = data?.result?.list || [];
      const activeSet = new Set(
        list
          .filter((item) => item.status === "Trading" && item.symbol)
          .map((item) => String(item.symbol).toUpperCase())
      );

      if (activeSet.size > 0) {
        const filtered = baseline.filter((m) => activeSet.has(m.symbol.toUpperCase()));
        return NextResponse.json({
          ok: true,
          brokerType,
          brokerLabel: resolved.accountLabel || "Bybit",
          liveVerified: true,
          brokerTotalSymbols: activeSet.size,
          instruments: filtered.length > 0 ? filtered : baseline,
        });
      }
    } catch {
      // Fall back cleanly to Bybit-scoped catalog
    }
  }

  // Live verify against IQ Option's official MCP gateways (Forex, Crypto, CFD)
  if (brokerType === "IQ_OPTION" && resolved.iqOptionToken) {
    try {
      const [fxRes, cryptoRes, cfdRes] = await Promise.all([
        callIqOptionMcpTool("marginal-forex", resolved.iqOptionToken, "list_assets", {}).catch(
          () => ({})
        ),
        callIqOptionMcpTool("marginal-crypto", resolved.iqOptionToken, "list_assets", {}).catch(
          () => ({})
        ),
        callIqOptionMcpTool("marginal-cfd", resolved.iqOptionToken, "list_assets", {}).catch(
          () => ({})
        ),
      ]);

      const rawAssets = [
        ...(((fxRes as Record<string, unknown>).assets as Record<string, unknown>[]) || []),
        ...(((cryptoRes as Record<string, unknown>).assets as Record<string, unknown>[]) || []),
        ...(((cfdRes as Record<string, unknown>).assets as Record<string, unknown>[]) || []),
      ];

      if (rawAssets.length > 0) {
        const iqKeys = new Set<string>();
        const CFD_NAME_MAP: Record<string, string> = {
          GOLD: "XAUUSD",
          SILVER: "XAGUSD",
          US100: "NAS100",
          NASDAQ: "NAS100",
          NASDAQ100: "NAS100",
          USTECH100: "NAS100",
          US30: "US30",
          DOWJONES: "US30",
          WALLSTREET30: "US30",
          US500: "SPX500",
          SP500: "SPX500",
          CRUDEOIL: "USOIL",
          WTI: "USOIL",
        };
        for (const a of rawAssets) {
          const name = String(a.ticker || a.name || a.symbol || "");
          const clean = name.toUpperCase().replace(/[^A-Z0-9]/g, "");
          const base = String(a.base_currency || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
          const quote = String(a.quote_currency || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
          if (clean) {
            iqKeys.add(clean);
            iqKeys.add(normalizeTickerKey(clean));
            for (const [alias, canonical] of Object.entries(CFD_NAME_MAP)) {
              if (clean === alias || clean.includes(alias)) iqKeys.add(canonical);
            }
          }
          if (base && quote) {
            iqKeys.add(`${base}${quote}`);
            if (quote === "USD") iqKeys.add(`${base}USDT`);
          }
          if (base) {
            iqKeys.add(base);
            iqKeys.add(`${base}USDT`);
            iqKeys.add(`${base}USD`);
          }
        }

        const matched: MarketInstrument[] = baseline.filter((m) => {
          const sym = m.symbol.toUpperCase();
          const altUsd = sym.endsWith("USDT") ? sym.replace(/USDT$/, "USD") : sym;
          const baseOnly = sym.replace(/^1000/, "").replace(/USDT$/, "");
          return (
            iqKeys.has(sym) ||
            iqKeys.has(altUsd) ||
            iqKeys.has(baseOnly) ||
            iqKeys.has(normalizeTickerKey(sym))
          );
        });

        return NextResponse.json({
          ok: true,
          brokerType,
          brokerLabel: resolved.accountLabel || "IQ Option",
          liveVerified: true,
          brokerTotalSymbols: rawAssets.length,
          instruments: matched.length >= 6 ? matched : baseline,
        });
      }
    } catch {
      // Fall back cleanly to IQ Option-scoped catalog
    }
  }

  return NextResponse.json({
    ok: true,
    brokerType,
    brokerLabel: resolved.accountLabel || brokerType,
    liveVerified: false,
    instruments: baseline,
  });
}
