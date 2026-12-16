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

// Cache for 1 hour so we don't hit biquote on every request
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
    // Return stale cache if available, otherwise empty
    if (cache) return cache.data;
    return { events: [], fetchedAt: now };
  }
}

/**
 * Returns high-impact events for the given currencies within ±windowMinutes of now.
 */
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