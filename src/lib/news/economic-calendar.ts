// src/lib/news/economic-calendar.ts
import Biquote from "biquote";

const bq = new Biquote();

export interface EconomicEvent {
  eventId: string;
  time: string;
  countryCode: string;
  currency: string;
  name: string;
  importance: "low" | "medium" | "high";
  actual: number | null;
  forecast: number | null;
  previous: number | null;
  revisedPrevious?: number | null;
  unit?: string;
  multiplier?: string;
  timeMode?: string;
}

export interface CalendarResult {
  events: EconomicEvent[];
  fetchedAt: number;
}

export interface NewsRecommendation {
  verdict: "BUY" | "SELL" | "WAIT" | "AVOID";
  currencies: string[];
  pairs: string[];
  timing: string;
  reason: string;
  spoken: string;
  confidence: "high" | "medium" | "low";
  event: EconomicEvent | null;
}

let cache: { data: CalendarResult; expiresAt: number } | null = null;
const CACHE_MS = 60 * 60 * 1000;

export async function getEconomicCalendar(params?: {
  importance?: "low" | "medium" | "high";
  countries?: string;
}): Promise<CalendarResult> {
  const now = Date.now();
  if (cache && cache.expiresAt > now) {
    return cache.data;
  }

  try {
    const raw = await bq.calendar({
      importance: params?.importance ?? "high",
      countries: params?.countries ?? "US,EU,GB,JP,AU,NZ,CA,CH",
    });

    const events: EconomicEvent[] = (raw as any[]).map((e) => ({
      eventId: String(e.eventId ?? ""),
      time: String(e.time ?? ""),
      countryCode: String(e.countryCode ?? ""),
      currency: String(e.currency ?? ""),
      name: String(e.name ?? ""),
      importance: (e.importance ?? "low") as "low" | "medium" | "high",
      actual: e.actual ?? null,
      forecast: e.forecast ?? null,
      previous: e.previous ?? null,
      revisedPrevious: e.revisedPrevious ?? null,
      unit: e.unit,
      multiplier: e.multiplier,
      timeMode: e.timeMode,
    }));

    const result: CalendarResult = { events, fetchedAt: now };
    cache = { data: result, expiresAt: now + CACHE_MS };
    return result;
  } catch (error) {
    console.error("[economic-calendar] biquote fetch failed:", error);
    if (cache) return cache.data;
    return { events: [], fetchedAt: now };
  }
}

export function getUpcomingHighImpact(params: {
  events: EconomicEvent[];
  currencies: string[];
  windowMinutes?: number;
}): EconomicEvent[] {
  const { events, currencies, windowMinutes = 30 } = params;
  const now = Date.now();
  const windowMs = windowMinutes * 60 * 1000;

  return events.filter((e) => {
    if (e.importance !== "high") return false;
    if (!currencies.includes(e.currency)) return false;
    const t = new Date(e.time).getTime();
    if (!Number.isFinite(t)) return false;
    return Math.abs(t - now) <= windowMs;
  });
}

// ---- NEWS ANALYSIS ENGINE ----
// Maps currency strength/weakness from an economic surprise to tradeable pairs
const CURRENCY_TO_USD_PAIRS: Record<string, { base: string; quote: string }[]> = {
  USD: [
    { base: "EUR", quote: "USD" },
    { base: "GBP", quote: "USD" },
    { base: "AUD", quote: "USD" },
    { base: "NZD", quote: "USD" },
    { base: "USD", quote: "JPY" },
    { base: "USD", quote: "CHF" },
    { base: "USD", quote: "CAD" },
    { base: "XAU", quote: "USD" },
  ],
  EUR: [{ base: "EUR", quote: "USD" }, { base: "EUR", quote: "GBP" }, { base: "EUR", quote: "JPY" }],
  GBP: [{ base: "GBP", quote: "USD" }, { base: "EUR", quote: "GBP" }, { base: "GBP", quote: "JPY" }],
  JPY: [{ base: "USD", quote: "JPY" }, { base: "EUR", quote: "JPY" }, { base: "GBP", quote: "JPY" }],
  AUD: [{ base: "AUD", quote: "USD" }],
  NZD: [{ base: "NZD", quote: "USD" }],
  CAD: [{ base: "USD", quote: "CAD" }],
  CHF: [{ base: "USD", quote: "CHF" }],
};

/**
 * Analyze a single economic event and produce a trade recommendation.
 * Uses "actual vs forecast" surprise → currency strength → directional bias on pairs.
 */
export function analyzeEvent(ev: EconomicEvent): NewsRecommendation | null {
  if (!ev || ev.importance === "low") return null;

  const currency = ev.currency?.toUpperCase();
  if (!currency) return null;

  const hasActual = ev.actual != null;
  const hasForecast = ev.forecast != null;
  const when = new Date(ev.time);
  const now = Date.now();
  const minutesTo = (when.getTime() - now) / 60000;

  // Before release
  if (!hasActual) {
    if (minutesTo < 0) return null; // event passed without actual
    const pre =
      minutesTo < 5
        ? `releases in ${Math.round(minutesTo)} minutes`
        : minutesTo < 60
          ? `releases in ${Math.round(minutesTo)} minutes`
          : `releases in ${Math.round(minutesTo / 60)} hours`;
    const pairs = (CURRENCY_TO_USD_PAIRS[currency] ?? []).map((p) => `${p.base}/${p.quote}`).slice(0, 3);
    const spoken = `TradeVault AI: high impact ${ev.name} for ${currency} ${pre}. Avoid new positions until after the release. Watch ${pairs.join(", ")}.`;
    return {
      verdict: "AVOID",
      currencies: [currency],
      pairs,
      timing: when.toUTCString(),
      reason: `${ev.importance}-impact ${ev.name} on ${currency} due ${pre}. Do not enter — wait for the spike to settle.`,
      spoken,
      confidence: "high",
      event: ev,
    };
  }

  // After release — compute surprise
  if (!hasForecast) {
    const spoken = `TradeVault AI: ${ev.name} on ${currency} just released at ${ev.actual}. No forecast available — wait for price reaction before entering.`;
    return {
      verdict: "WAIT",
      currencies: [currency],
      pairs: [],
      timing: when.toUTCString(),
      reason: `${ev.name} actual ${ev.actual} on ${currency} — no forecast for comparison.`,
      spoken,
      confidence: "low",
      event: ev,
    };
  }

  const actual = Number(ev.actual);
  const forecast = Number(ev.forecast);
  const diff = actual - forecast;
  const surprisePct = forecast !== 0 ? (diff / Math.abs(forecast)) * 100 : diff;
  const isStrong = diff > 0;
  const isWeak = diff < 0;
  const isBigSurprise = Math.abs(surprisePct) >= 5 || Math.abs(diff) > Math.max(Math.abs(forecast) * 0.1, 0.1);

  const directionWord = isStrong ? "stronger than expected" : isWeak ? "weaker than expected" : "in line with forecast";
  const confidence: "high" | "medium" | "low" = isBigSurprise ? "high" : "medium";

  // Currency strength → pair direction
  // If USD is stronger than forecast → USD bullish → short EUR/USD, GBP/USD, AUD/USD, NZD/USD; long USD/JPY, USD/CHF, USD/CAD
  // If USD weaker → opposite
  const pairsForCurrency = CURRENCY_TO_USD_PAIRS[currency] ?? [];
  const pairs: string[] = [];
  let verdict: "BUY" | "SELL" | "WAIT" = "WAIT";

  for (const p of pairsForCurrency) {
    const pair = `${p.base}/${p.quote}`;
    const usdIsBase = p.base === "USD";
    // Determine direction of the pair given currency strength
    let pairDirection: "BUY" | "SELL";
    if (currency === "USD") {
      pairDirection = isStrong
        ? usdIsBase
          ? "BUY" // USD stronger → long USD/JPY etc.
          : "SELL" // USD stronger → short EUR/USD etc.
        : usdIsBase
          ? "SELL"
          : "BUY";
    } else {
      // Non-USD event: pair contains that currency + USD
      const baseIsEventCurrency = p.base === currency;
      pairDirection = isStrong === baseIsEventCurrency ? "BUY" : "SELL";
    }
    pairs.push(pair);
    if (verdict === "WAIT") verdict = pairDirection;
  }

  if (!isBigSurprise) {
    const spoken = `TradeVault AI: ${ev.name} on ${currency} came in ${directionWord}, actual ${actual} versus forecast ${forecast}. Not a big surprise. Wait for structure before entering.`;
    return {
      verdict: "WAIT",
      currencies: [currency],
      pairs,
      timing: when.toUTCString(),
      reason: `${ev.name} ${directionWord} (${actual} vs ${forecast}) — small surprise, no clear edge.`,
      spoken,
      confidence: "low",
      event: ev,
    };
  }

  const dirWord = verdict === "BUY" ? "buy" : "sell";
  const spoken = `TradeVault AI: ${ev.name} on ${currency} came in ${directionWord}, actual ${actual} versus forecast ${forecast}. ${currency} is ${isStrong ? "stronger" : "weaker"} than expected. Look to ${dirWord} ${pairs.slice(0, 2).join(" and ")} on the retest. Wait for the first spike to settle before entering.`;

  return {
    verdict,
    currencies: [currency],
    pairs,
    timing: when.toUTCString(),
    reason: `${ev.name} ${directionWord} — ${currency} ${isStrong ? "bullish" : "bearish"} bias. Trade ${pairs.slice(0, 2).join(" or ")} in direction of strength after the spike settles.`,
    spoken,
    confidence,
    event: ev,
  };
}

/**
 * Analyze all events and pick the single most important recommendation.
 * Priority: AVOID upcoming high-impact > BUY/SELL on released high-impact > WAIT.
 */
export function analyzeNews(events: EconomicEvent[]): NewsRecommendation | null {
  const now = Date.now();

  // 1. Upcoming high-impact events in next 60 minutes → AVOID
  const upcoming = events
    .filter((e) => {
      if (e.importance !== "high") return false;
      const t = new Date(e.time).getTime();
      if (!Number.isFinite(t)) return false;
      const diffMin = (t - now) / 60000;
      return diffMin >= 0 && diffMin <= 60;
    })
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime());

  if (upcoming.length > 0) {
    const ev = upcoming[0];
    const rec = analyzeEvent(ev);
    if (rec) return rec;
  }

  // 2. Recently released high-impact events (last 30 minutes) → BUY/SELL/WAIT
  const recent = events
    .filter((e) => {
      if (e.importance !== "high") return false;
      if (e.actual == null) return false;
      const t = new Date(e.time).getTime();
      if (!Number.isFinite(t)) return false;
      const diffMin = (now - t) / 60000;
      return diffMin >= 0 && diffMin <= 30;
    })
    .sort((a, b) => new Date(b.time).getTime() - new Date(a.time).getTime());

  if (recent.length > 0) {
    for (const ev of recent) {
      const rec = analyzeEvent(ev);
      if (rec && rec.verdict !== "WAIT") return rec;
    }
    const rec = analyzeEvent(recent[0]);
    if (rec) return rec;
  }

  // 3. Next upcoming high-impact event within 24 hours → informational
  const next = events
    .filter((e) => {
      if (e.importance !== "high") return false;
      const t = new Date(e.time).getTime();
      if (!Number.isFinite(t)) return false;
      const diffMin = (t - now) / 60000;
      return diffMin > 60 && diffMin <= 24 * 60;
    })
    .sort((a, b) => new Date(a.time).getTime() - new Date(b.time).getTime())[0];

  if (next) {
    const rec = analyzeEvent(next);
    if (rec) return rec;
  }

  return null;
}