"use client";

import { useState, useEffect, useCallback } from "react";
import { ArrowUpRight, CalendarClock, Clock, Newspaper, RefreshCw, AlertTriangle } from "lucide-react";

interface EconomicEvent {
  eventId: string;
  time: string;
  currency: string;
  name: string;
  importance: "low" | "medium" | "high";
  actual: number | null;
  forecast: number | null;
  previous: number | null;
}

interface Headline {
  title: string;
  desc: string;
  url?: string;
  time: string;
  source: string;
  category: string;
}

function fmtVal(v: number | null | undefined): string {
  if (v == null) return "—";
  return String(v);
}

function impactBadge(importance: string) {
  if (importance === "high")
    return "bg-rose-500/15 text-rose-700 dark:text-rose-400";
  if (importance === "medium")
    return "bg-amber-500/15 text-amber-700 dark:text-amber-400";
  return "bg-muted text-muted-foreground";
}

function timeBadge(time: string): { text: string; soon: boolean; past: boolean } {
  const t = new Date(time).getTime();
  if (!Number.isFinite(t)) return { text: "—", soon: false, past: false };
  const diffMin = (t - Date.now()) / 60000;
  const d = new Date(t);
  const clock = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (diffMin < 0) return { text: `${clock} · past`, soon: false, past: true };
  if (diffMin < 60) return { text: `${clock} · in ${Math.round(diffMin)}m`, soon: true, past: false };
  if (diffMin < 24 * 60) return { text: `${clock} · in ${Math.floor(diffMin / 60)}h`, soon: false, past: false };
  return { text: `${d.toLocaleDateString()} ${clock}`, soon: false, past: false };
}

export default function NewsPage() {
  const [events, setEvents] = useState<EconomicEvent[]>([]);
  const [headlines, setHeadlines] = useState<Headline[]>([]);
  const [loadingCalendar, setLoadingCalendar] = useState(true);
  const [loadingHeadlines, setLoadingHeadlines] = useState(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [impactFilter, setImpactFilter] = useState<"high" | "medium" | "low">("high");

  const fetchCalendar = useCallback(async (importance: "high" | "medium" | "low") => {
    setLoadingCalendar(true);
    setCalendarError(null);
    try {
      const res = await fetch(
        `/api/news/calendar?importance=${importance}&countries=US,EU,GB,JP,AU,NZ,CA,CH`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) {
        setCalendarError(data?.error || "Calendar service unavailable");
        setEvents([]);
      } else {
        setEvents(Array.isArray(data.events) ? data.events : []);
      }
    } catch (e: any) {
      setCalendarError(e?.message || "Could not reach calendar service");
      setEvents([]);
    } finally {
      setLoadingCalendar(false);
    }
  }, []);

  const fetchHeadlines = useCallback(async () => {
    setLoadingHeadlines(true);
    try {
      const res = await fetch(
        "https://min-api.cryptocompare.com/data/v2/news/?lang=EN&categories=FOREX",
      );
      const data = await res.json();
      if (data.Data && data.Data.length > 0) {
        setHeadlines(
          data.Data.slice(0, 9).map((item: any) => ({
            title: item.title,
            desc: item.body ? item.body.slice(0, 180) + "..." : "No description available",
            url: item.url,
            time: new Date(item.published_on * 1000).toLocaleString(),
            source: item.source,
            category: "Forex News",
          })),
        );
      } else {
        setHeadlines([]);
      }
    } catch {
      setHeadlines([]);
    } finally {
      setLoadingHeadlines(false);
    }
  }, []);

  useEffect(() => {
    fetchCalendar(impactFilter);
  }, [impactFilter, fetchCalendar]);

  useEffect(() => {
    fetchHeadlines();
  }, [fetchHeadlines]);

  const refreshAll = () => {
    fetchCalendar(impactFilter);
    fetchHeadlines();
  };

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">News & economic calendar</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            High-impact economic events + latest forex headlines
          </p>
        </div>
        <button
          onClick={refreshAll}
          disabled={loadingCalendar || loadingHeadlines}
          className="inline-flex items-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-semibold text-foreground transition hover:bg-accent disabled:opacity-60"
        >
          <RefreshCw
            className={`h-4 w-4 ${
              loadingCalendar || loadingHeadlines ? "animate-spin" : ""
            }`}
          />
          Refresh
        </button>
      </div>

      <section className="rounded-2xl border border-border bg-card p-5 shadow-card">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CalendarClock className="h-4 w-4 text-primary" />
            <h2 className="text-base font-bold tracking-tight">Economic calendar</h2>
          </div>
          <div className="inline-flex overflow-hidden rounded-lg border border-border">
            {(["high", "medium", "low"] as const).map((level) => (
              <button
                key={level}
                onClick={() => setImpactFilter(level)}
                className={`px-3 py-1.5 text-xs font-semibold capitalize transition ${
                  impactFilter === level
                    ? "bg-primary text-primary-foreground"
                    : "bg-background text-foreground hover:bg-accent"
                }`}
              >
                {level} impact
              </button>
            ))}
          </div>
        </div>

        {loadingCalendar ? (
          <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
            Loading calendar…
          </div>
        ) : calendarError ? (
          <div className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-3 text-sm font-medium text-rose-700 dark:text-rose-400">
            <AlertTriangle className="mr-1.5 inline h-4 w-4" />
            {calendarError}
          </div>
        ) : events.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
            No {impactFilter}-impact events scheduled right now.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-border bg-surface text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="whitespace-nowrap px-3 py-3 text-left">When</th>
                  <th className="whitespace-nowrap px-3 py-3 text-left">Currency</th>
                  <th className="whitespace-nowrap px-3 py-3 text-left">Event</th>
                  <th className="whitespace-nowrap px-3 py-3 text-left">Impact</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Actual</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Forecast</th>
                  <th className="whitespace-nowrap px-3 py-3 text-right">Previous</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev) => {
                  const { text: whenText, soon, past } = timeBadge(ev.time);
                  return (
                    <tr
                      key={`${ev.eventId}-${ev.time}`}
                      className="border-b border-border last:border-0"
                    >
                      <td className="whitespace-nowrap px-3 py-3 text-xs">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-semibold ${
                            soon
                              ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                              : past
                                ? "bg-muted text-muted-foreground"
                                : "text-muted-foreground"
                          }`}
                        >
                          <Clock className="h-3 w-3" />
                          {whenText}
                        </span>
                      </td>
                      <td className="px-3 py-3 font-bold">{ev.currency}</td>
                      <td className="px-3 py-3">{ev.name}</td>
                      <td className="px-3 py-3">
                        <span
                          className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-semibold capitalize ${impactBadge(ev.importance)}`}
                        >
                          {ev.importance}
                        </span>
                      </td>
                      <td className="px-3 py-3 text-right font-bold tabular-nums">
                        {ev.actual != null ? fmtVal(ev.actual) : "—"}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                        {fmtVal(ev.forecast)}
                      </td>
                      <td className="px-3 py-3 text-right tabular-nums text-muted-foreground">
                        {fmtVal(ev.previous)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="rounded-2xl border border-border bg-card p-5 shadow-card">
        <div className="mb-4 flex items-center gap-2">
          <Newspaper className="h-4 w-4 text-primary" />
          <h2 className="text-base font-bold tracking-tight">Market headlines</h2>
        </div>

        {loadingHeadlines ? (
          <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
            Loading headlines…
          </div>
        ) : headlines.length === 0 ? (
          <div className="rounded-xl border border-dashed border-border px-6 py-10 text-center text-sm text-muted-foreground">
            No headlines available right now.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {headlines.map((item, i) => (
              <div
                key={i}
                className={`rounded-xl border border-border bg-card p-4 ${
                  item.url ? "hover-lift cursor-pointer hover:shadow-card-hover" : ""
                }`}
                onClick={() => {
                  if (item.url) window.open(item.url, "_blank");
                }}
              >
                <div className="mb-3 flex items-center justify-between gap-2">
                  <span className="rounded-full bg-accent px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-accent-foreground">
                    {item.category}
                  </span>
                  {item.url && (
                    <ArrowUpRight className="h-4 w-4 text-muted-foreground" />
                  )}
                </div>
                <h3 className="text-sm font-semibold leading-snug">{item.title}</h3>
                <p className="mt-2 line-clamp-3 text-xs leading-relaxed text-muted-foreground">
                  {item.desc}
                </p>
                <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3 text-[11px] text-muted-foreground">
                  <span className="rounded-full bg-muted px-2 py-0.5 font-semibold">
                    {item.source}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3 w-3" />
                    {item.time}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}