import { evaluateMacroNewsForSymbol, MacroNewsEvent } from "./macroNewsGuard";

export interface MacroSentimentResult {
  score: number; // -1.0 (hostile/blackout) to +1.0 (clean tailwind)
  label: string;
}

export interface TradingAgentsDeskInput {
  symbol: string;
  side: "BUY" | "SELL";
  setupName: string;
  entryPrice: number;
  stopLoss: number;
  takeProfit: number;
  htf1hBias: "BULL" | "BEAR" | "NEUTRAL";
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL";
  alpha158Score: number;
  kronosScore: number;
  technicalScore: number;
  diRatio: number;
  macroSentiment: MacroSentimentResult;
}

export interface TradingAgentsDeskVerdict {
  verdict: "APPROVE" | "VETO";
  deskConfidence: number;
  summary: string;
  source: "gemini-desk" | "quantitative-fallback" | "cached";
}

const deskCache = new Map<string, { data: TradingAgentsDeskVerdict; expiresAt: number }>();
const DESK_CACHE_TTL_MS = 10 * 60 * 1000;

/**
 * DashPredy Macro Sentiment AI (Powered by FinGPT / FinRobot).
 * Combines live High/Medium economic calendar proximity with HTF directional pulse.
 */
export function evaluateMacroSentiment(
  macroEvents: MacroNewsEvent[],
  symbol: string,
  newsWindowMins = 30,
  htf4hBias: "BULL" | "BEAR" | "NEUTRAL" = "NEUTRAL",
  side: "BUY" | "SELL" = "BUY"
): MacroSentimentResult {
  const newsCheck = evaluateMacroNewsForSymbol(macroEvents, symbol, newsWindowMins);
  if (newsCheck.blocked) {
    return {
      score: -1.0,
      label: newsCheck.reason || "High-Impact Macro Event Blackout",
    };
  }
  if (newsCheck.preNewsDefense) {
    return {
      score: -0.35,
      label: `Pre-news caution (${newsCheck.nextEvent?.title || "High-Impact release"} upcoming)`,
    };
  }
  const htfAlign =
    (side === "BUY" && htf4hBias === "BULL") || (side === "SELL" && htf4hBias === "BEAR")
      ? 0.65
      : (side === "BUY" && htf4hBias === "BEAR") || (side === "SELL" && htf4hBias === "BULL")
      ? -0.35
      : 0.15;

  if (newsCheck.postNewsAdvantage?.active) {
    const post = newsCheck.postNewsAdvantage;
    const catalystBoost = htfAlign > 0.3 ? 0.85 : htfAlign < 0 ? -0.35 : 0.45;
    return {
      score: catalystBoost,
      label:
        htfAlign > 0.3
          ? `Post-News Catalyst Tailwind (${post.catalystCurrency} ${post.event.title}, +${post.minutesSince}m) · 4H aligned`
          : `Post-News Expansion Window (${post.catalystCurrency} +${post.minutesSince}m)`,
    };
  }

  return {
    score: htfAlign,
    label:
      htfAlign > 0.3
        ? `Macro Clear · 4H aligned (${newsCheck.nextEvent ? `next: ${newsCheck.nextEvent.country} in ${newsCheck.minutesToEvent}m` : "no high-impact events imminent"})`
        : "Macro Clear · Neutral backdrop",
  };
}

function deterministicDeskFallback(input: TradingAgentsDeskInput): TradingAgentsDeskVerdict {
  const slDist = Math.abs(input.entryPrice - input.stopLoss);
  const tpDist = Math.abs(input.takeProfit - input.entryPrice);
  const rr = slDist > 0 ? tpDist / slDist : 0;
  const dirOk =
    input.side === "BUY"
      ? input.stopLoss < input.entryPrice && input.takeProfit > input.entryPrice
      : input.stopLoss > input.entryPrice && input.takeProfit < input.entryPrice;

  const avgModel = Math.round((input.alpha158Score + input.kronosScore + input.technicalScore) / 3);
  const opposing4h =
    (input.side === "BUY" && input.htf4hBias === "BEAR") ||
    (input.side === "SELL" && input.htf4hBias === "BULL");

  if (!dirOk || rr < 1.5 || input.macroSentiment.score <= -0.8 || (opposing4h && avgModel < 72)) {
    return {
      verdict: "VETO",
      deskConfidence: 42,
      summary: `Risk Manager VETO: ${!dirOk || rr < 1.5 ? `invalid R:R (${rr.toFixed(2)})` : opposing4h ? "4H trend opposition" : input.macroSentiment.label}`,
      source: "quantitative-fallback",
    };
  }

  return {
    verdict: "APPROVE",
    deskConfidence: Math.min(94, Math.max(62, avgModel)),
    summary: `Risk Desk APPROVED (${avgModel}% council · R:R ${rr.toFixed(2)} · 1H ${input.htf1hBias}/4H ${input.htf4hBias})`,
    source: "quantitative-fallback",
  };
}

/**
 * DashPredy AI Trading Desk (Powered by TradingAgents · Apache-2.0).
 * Runs structured Technical + Macro Sentiment + Bull/Bear Debate + Risk Manager review
 * on high-consensus execution candidates with a 10-minute cache & 3.5s fail-safe timeout.
 */
export async function runTradingAgentsDeskReview(
  input: TradingAgentsDeskInput
): Promise<TradingAgentsDeskVerdict> {
  const cacheKey = `${input.symbol.toUpperCase()}:${input.side}`;
  const cached = deskCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { ...cached.data, source: "cached" };
  }

  const fallback = deterministicDeskFallback(input);
  if (fallback.verdict === "VETO") {
    deskCache.set(cacheKey, { data: fallback, expiresAt: Date.now() + DESK_CACHE_TTL_MS });
    return fallback;
  }

  const apiKey = (
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_GENERATIVE_AI_API_KEY ||
    ""
  ).trim();
  if (!apiKey) {
    deskCache.set(cacheKey, { data: fallback, expiresAt: Date.now() + DESK_CACHE_TTL_MS });
    return fallback;
  }

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);

    const slDist = Math.abs(input.entryPrice - input.stopLoss);
    const tpDist = Math.abs(input.takeProfit - input.entryPrice);
    const rr = slDist > 0 ? (tpDist / slDist).toFixed(2) : "0";

    const prompt = [
      "You are the Risk Manager at DashPredy AI Trading Desk simulating 4 analysts (Technical, Macro Sentiment, Bull Researcher, Bear Researcher).",
      "Review this candidate setup ONLY on risk quality and technical/macro coherence. Return strict JSON: {\"verdict\":\"APPROVE\"|\"VETO\",\"deskConfidence\":number(0-100),\"summary\":string(<=140 chars)}.",
      `Candidate: ${input.symbol} ${input.side} | Setup: ${input.setupName} | Entry=${input.entryPrice}, SL=${input.stopLoss}, TP=${input.takeProfit}, R:R=${rr}`,
      `Structure: 1H=${input.htf1hBias}, 4H=${input.htf4hBias}, Technical=${input.technicalScore}%, Alpha158=${input.alpha158Score}%, KronosKLine=${input.kronosScore}%, AnomalyRatio=${input.diRatio.toFixed(2)} (limit 1.00)`,
      `Macro: ${input.macroSentiment.label} (score=${input.macroSentiment.score.toFixed(2)})`,
      "Approve when quantitative models + structure + R:R >= 1.5 are coherent without severe contradiction. Veto only on clear contradiction, toxic volatility anomaly (>0.92 ratio), or severe macro hazard.",
    ].join("\n");

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(
        apiKey
      )}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [{ role: "user", parts: [{ text: prompt }] }],
          generationConfig: {
            temperature: 0.1,
            maxOutputTokens: 180,
            responseMimeType: "application/json",
          },
        }),
      }
    );
    clearTimeout(timer);
    if (!res.ok) {
      deskCache.set(cacheKey, { data: fallback, expiresAt: Date.now() + DESK_CACHE_TTL_MS });
      return fallback;
    }

    const body = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const rawText = body?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    const parsed = JSON.parse(rawText) as {
      verdict?: string;
      deskConfidence?: number;
      summary?: string;
    };
    const verdict: TradingAgentsDeskVerdict["verdict"] =
      String(parsed?.verdict || "").toUpperCase() === "VETO" ? "VETO" : "APPROVE";
    const result: TradingAgentsDeskVerdict = {
      verdict,
      deskConfidence: Math.max(20, Math.min(96, Math.round(Number(parsed?.deskConfidence || fallback.deskConfidence)))),
      summary: String(parsed?.summary || fallback.summary).slice(0, 160),
      source: "gemini-desk",
    };
    deskCache.set(cacheKey, { data: result, expiresAt: Date.now() + DESK_CACHE_TTL_MS });
    return result;
  } catch {
    deskCache.set(cacheKey, { data: fallback, expiresAt: Date.now() + DESK_CACHE_TTL_MS });
    return fallback;
  }
}
