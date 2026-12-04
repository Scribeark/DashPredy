/**
 * Per-Brokerage-Account Mandatory Daily Drawdown & Automatic Next-Day Release
 *
 * EVERY connected brokerage account (`broker_accounts.id`) ALWAYS has active
 * daily drawdown protection stored independently inside
 * `broker_accounts.symbol_map.__dailyDrawdown`:
 *  - Every brokerage starts automatically armed at 3.5% of THAT account's own
 *    balance (customizable per broker account; cannot be turned off).
 *  - When a specific broker account hits its daily drawdown limit on trading
 *    day `YYYY-MM-DD`, ONLY that account is locked for the rest of that day.
 *  - As soon as the trading day rolls over (`todayKey !== lockedTradingDay`),
 *    the lock automatically releases with zero manual intervention.
 */

export interface BrokerDailyDrawdownProfile {
  enabled: boolean; // Always true — mandatory protection on every brokerage
  limitPct: number;
  limitUsd: number; // 0 means auto-derive purely from limitPct of this account's balance
  lockedTradingDay: string | null; // YYYY-MM-DD in rolloverTz
  lockedAt: string | null;
  lockedLossUsd: number | null;
  lockedLossPct: number | null;
  resetTradingDay?: string | null; // YYYY-MM-DD when user manually refreshed today's cap
  resetBaselineRealizedPnl?: number | null; // Realized PnL prior to manual cap refresh
  resetAt?: string | null;
  autoResetStamp?: string | null;
}

export const DEFAULT_BROKER_DRAWDOWN: BrokerDailyDrawdownProfile = {
  enabled: true,
  limitPct: 3.5,
  limitUsd: 0,
  lockedTradingDay: null,
  lockedAt: null,
  lockedLossUsd: null,
  lockedLossPct: null,
  resetTradingDay: null,
  resetBaselineRealizedPnl: null,
  resetAt: null,
  autoResetStamp: null,
};

export interface EvaluatedBrokerDrawdown {
  configured: boolean;
  enabled: boolean;
  limitPct: number;
  effectiveCapUsd: number;
  dailyLossUsd: number;
  dailyLossPct: number;
  usedPctOfCap: number; // 0% = fresh / no drawdown used; 100% = daily drawdown limit hit
  headroomPct: number;
  isLockedToday: boolean;
  hitNow: boolean;
  autoReleased: boolean;
  todayKey: string;
  resetsInLabel: string;
  lockedLossUsd: number | null;
  lockedLossPct: number | null;
}

/**
 * Returns YYYY-MM-DD for the current trading day in `rolloverTz` (safe fallback to UTC).
 */
export function getTradingDayKey(rolloverTz = "UTC", now: Date = new Date()): string {
  const tz = rolloverTz && rolloverTz.trim() ? rolloverTz.trim() : "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(now);
    const y = parts.find((p) => p.type === "year")?.value;
    const m = parts.find((p) => p.type === "month")?.value;
    const d = parts.find((p) => p.type === "day")?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback to UTC below
  }
  return now.toISOString().slice(0, 10);
}

/**
 * Returns a concise human countdown until 00:00 of the next trading day in `rolloverTz`.
 */
export function getTimeUntilNextDayReset(rolloverTz = "UTC", now: Date = new Date()): string {
  const tz = rolloverTz && rolloverTz.trim() ? rolloverTz.trim() : "UTC";
  try {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: tz,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(now);
    const hh = Number(parts.find((p) => p.type === "hour")?.value ?? 0);
    const mm = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
    const minsElapsed = (hh % 24) * 60 + mm;
    const minsLeft = Math.max(1, 24 * 60 - minsElapsed);
    const hLeft = Math.floor(minsLeft / 60);
    const mLeft = minsLeft % 60;
    return hLeft > 0 ? `${hLeft}h ${mLeft}m` : `${mLeft}m`;
  } catch {
    const minsElapsed = now.getUTCHours() * 60 + now.getUTCMinutes();
    const minsLeft = Math.max(1, 24 * 60 - minsElapsed);
    const hLeft = Math.floor(minsLeft / 60);
    const mLeft = minsLeft % 60;
    return hLeft > 0 ? `${hLeft}h ${mLeft}m` : `${mLeft}m`;
  }
}

export function extractBrokerDrawdown(
  symbolMap: unknown
): BrokerDailyDrawdownProfile {
  if (!symbolMap || typeof symbolMap !== "object") {
    return { ...DEFAULT_BROKER_DRAWDOWN };
  }
  const raw = (symbolMap as Record<string, unknown>).__dailyDrawdown;
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_BROKER_DRAWDOWN };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enabled: true, // Mandatory on every brokerage account
    limitPct: Math.min(25, Math.max(0.5, Number(obj.limitPct ?? 3.5) || 3.5)),
    limitUsd: Math.max(0, Number(obj.limitUsd ?? 0) || 0),
    lockedTradingDay:
      typeof obj.lockedTradingDay === "string" && obj.lockedTradingDay.trim()
        ? obj.lockedTradingDay.trim()
        : null,
    lockedAt: typeof obj.lockedAt === "string" ? obj.lockedAt : null,
    lockedLossUsd:
      obj.lockedLossUsd != null && Number.isFinite(Number(obj.lockedLossUsd))
        ? Number(obj.lockedLossUsd)
        : null,
    lockedLossPct:
      obj.lockedLossPct != null && Number.isFinite(Number(obj.lockedLossPct))
        ? Number(obj.lockedLossPct)
        : null,
    resetTradingDay:
      typeof obj.resetTradingDay === "string" && obj.resetTradingDay.trim()
        ? obj.resetTradingDay.trim()
        : null,
    resetBaselineRealizedPnl:
      obj.resetBaselineRealizedPnl != null && Number.isFinite(Number(obj.resetBaselineRealizedPnl))
        ? Number(obj.resetBaselineRealizedPnl)
        : null,
    resetAt: typeof obj.resetAt === "string" ? obj.resetAt : null,
    autoResetStamp: typeof obj.autoResetStamp === "string" ? obj.autoResetStamp : null,
  };
}

export function mergeBrokerDrawdownIntoSymbolMap(
  symbolMap: unknown,
  patch: Partial<BrokerDailyDrawdownProfile>
): Record<string, unknown> {
  const baseMap =
    symbolMap && typeof symbolMap === "object"
      ? { ...(symbolMap as Record<string, unknown>) }
      : {};
  const current = extractBrokerDrawdown(baseMap);
  const next: BrokerDailyDrawdownProfile = {
    ...current,
    ...patch,
    enabled: true, // Mandatory on every brokerage account
    limitPct: Math.min(
      25,
      Math.max(0.5, Number(patch.limitPct ?? current.limitPct) || 3.5)
    ),
    limitUsd: Math.max(0, Number(patch.limitUsd ?? current.limitUsd) || 0),
  };
  return {
    ...baseMap,
    __dailyDrawdown: next,
  };
}

export function evaluateBrokerDailyDrawdown(params: {
  profile: BrokerDailyDrawdownProfile;
  equity: number;
  walletBalance: number;
  dailyRealizedPnl: number;
  unrealisedPnl: number;
  rolloverTz?: string;
  now?: Date;
}): EvaluatedBrokerDrawdown {
  const {
    profile,
    equity,
    walletBalance,
    dailyRealizedPnl,
    unrealisedPnl,
    rolloverTz = "UTC",
    now = new Date(),
  } = params;

  const todayKey = getTradingDayKey(rolloverTz, now);
  const resetsInLabel = getTimeUntilNextDayReset(rolloverTz, now);
  const baseEquity = equity > 0 ? equity : walletBalance;

  const pctCapUsd =
    baseEquity > 0 ? Number((baseEquity * (profile.limitPct / 100)).toFixed(2)) : 0;
  const effectiveCapUsd =
    profile.limitUsd > 0 && pctCapUsd > 0
      ? Math.min(profile.limitUsd, pctCapUsd)
      : profile.limitUsd > 0
      ? profile.limitUsd
      : pctCapUsd;

  // Honor manual same-day Daily Cap refresh: baseline out realized losses incurred before reset
  const hasTodayReset =
    Boolean(profile.resetTradingDay && profile.resetTradingDay === todayKey) &&
    profile.resetBaselineRealizedPnl != null;
  const adjustedRealizedPnl = hasTodayReset
    ? (dailyRealizedPnl || 0) - Number(profile.resetBaselineRealizedPnl || 0)
    : dailyRealizedPnl || 0;

  const netDailyPnl = adjustedRealizedPnl + (unrealisedPnl || 0);
  const netDailyLossUsd = netDailyPnl < 0 ? Math.abs(netDailyPnl) : 0;
  const openDrawdownUsd = (unrealisedPnl || 0) < 0 ? Math.abs(unrealisedPnl) : 0;
  // Reflect true live account drawdown since start-of-day (or since manual cap refresh)
  const dailyLossUsd = Number(Math.max(netDailyLossUsd, openDrawdownUsd).toFixed(2));
  const dailyLossPct =
    baseEquity > 0 ? Number(((dailyLossUsd / baseEquity) * 100).toFixed(2)) : 0;

  if (!profile.enabled) {
    return {
      configured: false,
      enabled: false,
      limitPct: profile.limitPct,
      effectiveCapUsd,
      dailyLossUsd,
      dailyLossPct,
      usedPctOfCap: 0,
      headroomPct: 100,
      isLockedToday: false,
      hitNow: false,
      autoReleased: Boolean(profile.lockedTradingDay && profile.lockedTradingDay !== todayKey),
      todayKey,
      resetsInLabel,
      lockedLossUsd: null,
      lockedLossPct: null,
    };
  }

  // Check if a lock from a previous trading day has now expired (auto-release!)
  const hadPriorDayLock = Boolean(
    profile.lockedTradingDay && profile.lockedTradingDay !== todayKey
  );
  const lockPredatesReset =
    Boolean(profile.resetAt && profile.lockedAt && profile.lockedAt <= profile.resetAt);
  const lockedEarlierToday = Boolean(
    profile.lockedTradingDay && profile.lockedTradingDay === todayKey && !lockPredatesReset
  );

  const hitNow =
    baseEquity > 0 &&
    (dailyLossPct >= profile.limitPct ||
      (effectiveCapUsd > 0 && dailyLossUsd >= effectiveCapUsd));

  const isLockedToday = lockedEarlierToday || hitNow;

  const pctUsed = profile.limitPct > 0 ? (dailyLossPct / profile.limitPct) * 100 : 0;
  const usdUsed = effectiveCapUsd > 0 ? (dailyLossUsd / effectiveCapUsd) * 100 : 0;
  const usedPctOfCap = isLockedToday
    ? 100
    : Math.min(100, Math.max(0, Number(Math.max(pctUsed, usdUsed).toFixed(1))));
  const headroomPct = Number(Math.max(0, 100 - usedPctOfCap).toFixed(1));

  return {
    configured: true,
    enabled: true,
    limitPct: profile.limitPct,
    effectiveCapUsd,
    dailyLossUsd,
    dailyLossPct,
    usedPctOfCap,
    headroomPct,
    isLockedToday,
    hitNow,
    autoReleased: hadPriorDayLock && !hitNow,
    todayKey,
    resetsInLabel,
    lockedLossUsd: isLockedToday ? profile.lockedLossUsd ?? dailyLossUsd : null,
    lockedLossPct: isLockedToday ? profile.lockedLossPct ?? dailyLossPct : null,
  };
}
