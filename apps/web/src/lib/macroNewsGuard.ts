/**
 * Live Institutional Macro Economic News Blackout Guard (Universal Across All Brokerages)
 *
 * Fetches real-time weekly economic releases (US NFP, CPI, FOMC, Unemployment, ECB, BOE, BOJ, RBA, BOC, etc.)
 * from ForexFactory's official JSON calendar feed, caches cleanly in-memory, and enforces:
 *   1. Entry Blackout Window: blocks new bot trades `windowMins` before & after any High-Impact event
 *      affecting that symbol's currency legs (with High-Impact USD releases shielding USD FX, Crypto, Metals & US Indices).
 *   2. Pre-News Defense Window: flags open profitable positions within 15 minutes BEFORE a High-Impact
 *      release so the engine automatically locks Stop Loss to Fee-Safe Break Even before the volatility spike.
 */

export interface MacroNewsEvent {
  id: string;
  title: string;
  country: string; // "USD" | "EUR" | "GBP" | "JPY" | "AUD" | "CAD" | "CHF" | "NZD" | ...
  impact: "High" | "Medium" | "Low" | "Holiday";
  dateIso: string;
  timestampMs: number;
  forecast: string;
  previous: string;
}

export interface PostNewsAdvantage {
  active: boolean;
  event: MacroNewsEvent;
  minutesSince: number;
  catalystCurrency: string;
  forecastDelta: number | null;
  reason: string;
}

export interface MacroNewsCheckResult {
  blocked: boolean;
  preNewsDefense: boolean;
  activeEvent: MacroNewsEvent | null;
  nextEvent: MacroNewsEvent | null;
  minutesToEvent: number | null;
  reason?: string;
  postNewsAdvantage?: PostNewsAdvantage | null;
}

export interface MacroNewsSummary {
  status: "CLEAR" | "UPCOMING" | "BLACKOUT";
  windowMins: number;
  fetchedAt: string;
  sourceOk: boolean;
  activeEvents: (MacroNewsEvent & { minutesDelta: number })[];
  upcomingEvents: (MacroNewsEvent & { minutesUntil: number })[];
}

const FEED_URL = "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const FAILURE_BACKOFF_MS = 3 * 60 * 1000; // avoid hammering FF on 429/timeout

let cachedEvents: MacroNewsEvent[] = [];
let cacheFetchedAt = 0;
let lastAttemptAt = 0;
let lastSourceOk = false;
let inflightFetch: Promise<MacroNewsEvent[]> | null = null;

function normalizeImpact(raw: unknown): MacroNewsEvent["impact"] {
  const s = String(raw || "").trim().toLowerCase();
  if (s === "high") return "High";
  if (s === "medium") return "Medium";
  if (s === "holiday") return "Holiday";
  return "Low";
}

/**
 * Synchronous zero-latency snapshot of cached macro events (used by sub-second manageOnly beats).
 */
export function getCachedMacroCalendarEvents(): MacroNewsEvent[] {
  return cachedEvents;
}

/**
 * Fetches & caches weekly macro calendar events. Never throws (safe fail-open with diagnostic flag).
 */
export async function getMacroCalendarEvents(forceRefresh = false): Promise<{
  events: MacroNewsEvent[];
  sourceOk: boolean;
  fetchedAt: number;
}> {
  const now = Date.now();
  if (!forceRefresh && cachedEvents.length > 0 && now - cacheFetchedAt < CACHE_TTL_MS) {
    return { events: cachedEvents, sourceOk: lastSourceOk, fetchedAt: cacheFetchedAt };
  }
  if (!forceRefresh && !lastSourceOk && lastAttemptAt > 0 && now - lastAttemptAt < FAILURE_BACKOFF_MS) {
    return { events: cachedEvents, sourceOk: false, fetchedAt: cacheFetchedAt || lastAttemptAt };
  }

  if (inflightFetch) {
    const events = await inflightFetch;
    return { events, sourceOk: lastSourceOk, fetchedAt: cacheFetchedAt || lastAttemptAt };
  }

  inflightFetch = (async () => {
    lastAttemptAt = Date.now();
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 1800);
      const res = await fetch(FEED_URL, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "User-Agent": "DashPredy-RiskEngine/6.0",
        },
        cache: "no-store",
      });
      clearTimeout(timeout);
      if (!res.ok) {
        lastSourceOk = false;
        return cachedEvents;
      }
      const raw = (await res.json()) as Array<{
        title?: string;
        country?: string;
        date?: string;
        impact?: string;
        forecast?: string;
        previous?: string;
      }>;
      if (!Array.isArray(raw)) {
        lastSourceOk = false;
        return cachedEvents;
      }
      const parsed: MacroNewsEvent[] = [];
      for (let i = 0; i < raw.length; i++) {
        const item = raw[i];
        const ts = item?.date ? Date.parse(item.date) : NaN;
        if (!Number.isFinite(ts)) continue;
        const country = String(item.country || "").trim().toUpperCase();
        const title = String(item.title || "").trim();
        if (!country || !title) continue;
        parsed.push({
          id: `${country}-${ts}-${i}`,
          title,
          country,
          impact: normalizeImpact(item.impact),
          dateIso: new Date(ts).toISOString(),
          timestampMs: ts,
          forecast: String(item.forecast || ""),
          previous: String(item.previous || ""),
        });
      }
      parsed.sort((a, b) => a.timestampMs - b.timestampMs);
      cachedEvents = parsed;
      cacheFetchedAt = Date.now();
      lastSourceOk = true;
      return parsed;
    } catch {
      lastSourceOk = false;
      return cachedEvents;
    } finally {
      inflightFetch = null;
    }
  })();

  const events = await inflightFetch;
  return { events, sourceOk: lastSourceOk, fetchedAt: cacheFetchedAt || now };
}

/**
 * Maps any trading symbol across Crypto, Forex, Metals, and Indices to the macro currencies
 * whose High-Impact economic releases directly drive sudden liquidity gaps & whipsaws.
 */
export function getAffectedCurrenciesForSymbol(symbol: string): Set<string> {
  const sym = symbol.toUpperCase().replace(/[^A-Z0-9]/g, "");
  const out = new Set<string>();

  // Crypto perpetuals & USD-quoted digital assets react strongly to High-Impact USD macro shocks (NFP/CPI/FOMC)
  if (sym.endsWith("USDT") || sym.endsWith("USDC") || sym.endsWith("USD")) {
    out.add("USD");
  }

  // Metals & US Equity Indices are directly priced against USD liquidity
  if (
    sym.startsWith("XAU") ||
    sym.startsWith("XAG") ||
    sym.includes("NAS100") ||
    sym.includes("US30") ||
    sym.includes("SPX500") ||
    sym.includes("USTEC") ||
    sym.includes("US500") ||
    sym.includes("WTI") ||
    sym.includes("USOIL")
  ) {
    out.add("USD");
  }

  // Standard 6-letter G10 Forex pairs (e.g., EURUSD, GBPJPY, AUDCAD, USDCHF)
  const G10 = new Set(["USD", "EUR", "GBP", "JPY", "AUD", "CAD", "CHF", "NZD"]);
  if (sym.length === 6) {
    const base = sym.slice(0, 3);
    const quote = sym.slice(3, 6);
    if (G10.has(base)) out.add(base);
    if (G10.has(quote)) out.add(quote);
  }

  // Default safety: if nothing matched, at least guard against US macro shocks
  if (out.size === 0) out.add("USD");
  return out;
}

/**
 * Evaluates whether a symbol is currently inside a High-Impact Macro News Blackout Window
 * (or within the 15-minute Pre-News Defense Window for open profitable positions).
 */
export function evaluateMacroNewsForSymbol(
  events: MacroNewsEvent[],
  symbol: string,
  windowMins = 30,
  nowMs = Date.now()
): MacroNewsCheckResult {
  const safeWindowMins = Math.max(0, Math.min(180, Number(windowMins) || 0));
  if (safeWindowMins === 0 || events.length === 0) {
    return {
      blocked: false,
      preNewsDefense: false,
      activeEvent: null,
      nextEvent: null,
      minutesToEvent: null,
      postNewsAdvantage: null,
    };
  }

  const affected = getAffectedCurrenciesForSymbol(symbol);
  const windowMs = safeWindowMins * 60 * 1000;
  const preDefenseMs = Math.max(15, Math.min(safeWindowMins, 30)) * 60 * 1000;
  const postWindowMaxMs = Math.max(90, safeWindowMins + 60) * 60 * 1000;

  let activeEvent: MacroNewsEvent | null = null;
  let activeDeltaMins: number | null = null;
  let preNewsDefense = false;
  let nextEvent: MacroNewsEvent | null = null;
  let nextMins: number | null = null;
  let recentPostEvent: MacroNewsEvent | null = null;
  let recentPostMins = Infinity;
  let mediumClusterCount = 0;
  let mediumClusterEvent: MacroNewsEvent | null = null;

  const parseMacroNum = (s: string): number | null => {
    const m = String(s || "").replace(/,/g, "").match(/-?\d+(\.\d+)?/);
    if (!m) return null;
    const n = Number(m[0]);
    return Number.isFinite(n) ? n : null;
  };

  for (const ev of events) {
    if (!affected.has(ev.country)) continue;

    const deltaMs = ev.timestampMs - nowMs; // >0 = upcoming, <0 = just happened
    const absDeltaMs = Math.abs(deltaMs);

    // Guard against clustered Medium-Impact macro drops (>=2 simultaneous Medium releases within ±15m)
    if (ev.impact === "Medium" && absDeltaMs <= 15 * 60 * 1000) {
      mediumClusterCount++;
      if (!mediumClusterEvent) mediumClusterEvent = ev;
      continue;
    }

    if (ev.impact !== "High") continue;

    if (absDeltaMs <= windowMs) {
      if (!activeEvent || absDeltaMs < Math.abs(activeEvent.timestampMs - nowMs)) {
        activeEvent = ev;
        activeDeltaMins = Math.round(deltaMs / 60000);
      }
    }

    // Strategic Post-News Advantage Window: right after the High-Impact blackout clears (+windowMins to +90m)
    if (deltaMs < -windowMs && Math.abs(deltaMs) <= postWindowMaxMs) {
      const minsSince = Math.round(Math.abs(deltaMs) / 60000);
      if (minsSince < recentPostMins) {
        recentPostMins = minsSince;
        recentPostEvent = ev;
      }
    }

    // Pre-news defense window: 0 to 15-30m BEFORE release (protect open profits before spike!)
    if (deltaMs > 0 && deltaMs <= preDefenseMs) {
      preNewsDefense = true;
    }

    if (deltaMs > 0 && !nextEvent) {
      nextEvent = ev;
      nextMins = Math.round(deltaMs / 60000);
    }
  }

  if (activeEvent) {
    const timingLabel =
      activeDeltaMins !== null && activeDeltaMins > 0
        ? `in ${activeDeltaMins}m`
        : activeDeltaMins !== null && activeDeltaMins < 0
        ? `${Math.abs(activeDeltaMins)}m ago`
        : "NOW";
    return {
      blocked: true,
      preNewsDefense,
      activeEvent,
      nextEvent,
      minutesToEvent: activeDeltaMins,
      reason: `Macro News Blackout (${activeEvent.country} ${activeEvent.title} · ${timingLabel}, ±${safeWindowMins}m shield)`,
      postNewsAdvantage: null,
    };
  }

  if (mediumClusterCount >= 2 && mediumClusterEvent) {
    return {
      blocked: true,
      preNewsDefense: true,
      activeEvent: mediumClusterEvent,
      nextEvent,
      minutesToEvent: Math.round((mediumClusterEvent.timestampMs - nowMs) / 60000),
      reason: `Macro Cluster Shield (${mediumClusterCount}× ${mediumClusterEvent.country} Medium releases within ±15m)`,
      postNewsAdvantage: null,
    };
  }

  let postNewsAdvantage: PostNewsAdvantage | null = null;
  if (recentPostEvent) {
    const fVal = parseMacroNum(recentPostEvent.forecast);
    const pVal = parseMacroNum(recentPostEvent.previous);
    const delta = fVal !== null && pVal !== null ? Number((fVal - pVal).toFixed(3)) : null;
    postNewsAdvantage = {
      active: true,
      event: recentPostEvent,
      minutesSince: recentPostMins,
      catalystCurrency: recentPostEvent.country,
      forecastDelta: delta,
      reason: `Post-News Catalyst Window (${recentPostEvent.country} ${recentPostEvent.title} cleared ${recentPostMins}m ago)`,
    };
  }

  return {
    blocked: false,
    preNewsDefense,
    activeEvent: null,
    nextEvent,
    minutesToEvent: nextMins,
    postNewsAdvantage,
  };
}

/**
 * Builds a concise UI-ready summary of today's & upcoming High-Impact macro releases.
 */
export async function getMacroNewsSummary(
  windowMins = 30,
  nowMs = Date.now()
): Promise<MacroNewsSummary> {
  const { events, sourceOk, fetchedAt } = await getMacroCalendarEvents();
  const safeWindowMins = Math.max(5, Math.min(180, Number(windowMins) || 30));
  const windowMs = safeWindowMins * 60 * 1000;
  const horizonMs = 36 * 60 * 60 * 1000; // next 36 hours

  const highEvents = events.filter((e) => e.impact === "High");
  const activeEvents: (MacroNewsEvent & { minutesDelta: number })[] = [];
  const upcomingEvents: (MacroNewsEvent & { minutesUntil: number })[] = [];

  for (const ev of highEvents) {
    const deltaMs = ev.timestampMs - nowMs;
    if (Math.abs(deltaMs) <= windowMs) {
      activeEvents.push({ ...ev, minutesDelta: Math.round(deltaMs / 60000) });
    } else if (deltaMs > windowMs && deltaMs <= horizonMs) {
      upcomingEvents.push({ ...ev, minutesUntil: Math.round(deltaMs / 60000) });
    }
  }

  const status: MacroNewsSummary["status"] =
    activeEvents.length > 0
      ? "BLACKOUT"
      : upcomingEvents.length > 0 && upcomingEvents[0].minutesUntil <= 120
      ? "UPCOMING"
      : "CLEAR";

  return {
    status,
    windowMins: safeWindowMins,
    fetchedAt: new Date(fetchedAt || nowMs).toISOString(),
    sourceOk,
    activeEvents: activeEvents.slice(0, 6),
    upcomingEvents: upcomingEvents.slice(0, 8),
  };
}
