"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import {
  ArrowUpRight,
  CalendarClock,
  Clock,
  Newspaper,
  RefreshCw,
  AlertTriangle,
  Volume2,
  VolumeX,
  TrendingUp,
  TrendingDown,
  Pause,
} from "lucide-react";
import { useSpeechSynthesis, type VoiceGender } from "@/hooks/useSpeechSynthesis";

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

interface NewsRecommendation {
  verdict: "BUY" | "SELL" | "WAIT" | "AVOID";
  currencies: string[];
  pairs: string[];
  timing: string;
  reason: string;
  spoken: string;
  confidence: "high" | "medium" | "low";
  event: EconomicEvent | null;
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

function verdictTone(v: NewsRecommendation["verdict"]) {
  if (v === "BUY")
    return {
      bg: "bg-emerald-500/10 border-emerald-500/40",
      text: "text-emerald-700 dark:text-emerald-400",
      icon: TrendingUp,
      label: "BUY",
    };
  if (v === "SELL")
    return {
      bg: "bg-rose-500/10 border-rose-500/40",
      text: "text-rose-700 dark:text-rose-400",
      icon: TrendingDown,
      label: "SELL",
    };
  if (v === "AVOID")
    return {
      bg: "bg-amber-500/10 border-amber-500/40",
      text: "text-amber-700 dark:text-amber-400",
      icon: AlertTriangle,
      label: "AVOID",
    };
  return {
    bg: "bg-muted/60 border-border",
    text: "text-muted-foreground",
    icon: Pause,
    label: "WAIT",
  };
}

export default function NewsPage() {
  const [events, setEvents] = useState<EconomicEvent[]>([]);
  const [headlines, setHeadlines] = useState<Headline[]>([]);
  const [recommendation, setRecommendation] = useState<NewsRecommendation | null>(null);
  const [loadingCalendar, setLoadingCalendar] = useState(true);
  const [loadingHeadlines, setLoadingHeadlines] = useState(true);
  const [calendarError, setCalendarError] = useState<string | null>(null);
  const [impactFilter, setImpactFilter] = useState<"high" | "medium" | "low">("high");

  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const voiceEnabledRef = useRef(false);
  const lastSpokenRef = useRef<string>("");

  const {
    supported: voiceSupported,
    speak: speakVoice,
    stop: stopVoice,
    speaking: voiceSpeaking,
    gender: voiceGender,
    setGender: setVoiceGender,
  } = useSpeechSynthesis("female");

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
  }, [voiceEnabled]);

  const speakRecommendation = useCallback(
    (rec: NewsRecommendation | null) => {
      if (!rec || !voiceEnabledRef.current || !voiceSupported) return;
      const key = `${rec.verdict}|${rec.pairs.join(",")}|${rec.timing}`;
      if (key === lastSpokenRef.current) return;
      lastSpokenRef.current = key;
      speakVoice(rec.spoken, { rate: 1.05 });
    },
    [voiceSupported, speakVoice],
  );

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
        setRecommendation(null);
      } else {
        setEvents(Array.isArray(data.events) ? data.events : []);
        setRecommendation(data.recommendation ?? null);
        speakRecommendation(data.recommendation ?? null);
      }
    } catch (e: any) {
      setCalendarError(e?.message || "Could not reach calendar service");
      setEvents([]);
      setRecommendation(null);
    } finally {
      setLoadingCalendar(false);
    }
  }, [speakRecommendation]);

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

  // Auto-refresh calendar every 5 minutes so a new release gets analyzed + spoken
  useEffect(() => {
    const t = setInterval(() => {
      fetchCalendar(impactFilter);
    }, 5 * 60 * 1000);
    return () => clearInterval(t);
  }, [impactFilter, fetchCalendar]);

  const refreshAll = () => {
    lastSpokenRef.current = "";
    fetchCalendar(impactFilter);
    fetchHeadlines();
  };

  const recTone = recommendation ? verdictTone(recommendation.verdict) : null;
  const RecIcon = recTone?.icon ?? Pause;

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">News & economic calendar</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            High-impact economic events + AI trade recommendation + latest forex headlines
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {voiceSupported && (
            <>
              <button
                onClick={() => {
                  setVoiceEnabled((v) => {
                    const next = !v;
                    if (next) {
                      const greeting = recommendation
                        ? `TradeVault AI news narration activated with ${voiceGender} voice. ${recommendation.spoken.replace(/^TradeVault AI:\s*/, "")}`
                        : `TradeVault AI news narration activated with ${voiceGender} voice. I will read out high-impact economic events and give trade recommendations.`;
                      speakVoice(greeting, { rate: 1.05 });
                    } else {
                      stopVoice();
                    }
                    return next;
                  });
                }}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition ${
                  voiceEnabled
                    ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                    : "border-border text-foreground hover:bg-accent"
                }`}
                title={voiceEnabled ? "TradeVault AI news narration ON" : "Click to activate news narration"}
              >
                {voiceEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
                <span
                  className={`h-2 w-2 rounded-full ${
                    voiceEnabled
                      ? voiceSpeaking
                        ? "bg-emerald-500 animate-pulse"
                        : "bg-emerald-500"
                      : "bg-muted-foreground"
                  }`}
                />
                {voiceEnabled ? (voiceSpeaking ? "Speaking…" : "AI ON") : "AI OFF"}
              </button>

              {voiceEnabled && (
                <div className="inline-flex overflow-hidden rounded-lg border border-border">
                  <button
                    onClick={() => setVoiceGender("female")}
                    className={`px-2.5 py-1.5 text-xs font-semibold transition ${
                      voiceGender === "female"
                        ? "bg-primary text-primary-foreground"
                        : "bg-background text-foreground hover:bg-accent"
                    }`}
                  >
                    ♀ Female
                  </button>
                  <button
                    onClick={() => setVoiceGender("male")}
                    className={`px-2.5 py-1.5 text-xs font-semibold transition ${
                      voiceGender === "male"
                        ? "bg-primary text-primary-foreground"
                        : "bg-background text-foreground hover:bg-accent"
                    }`}
                  >
                    ♂ Male
                  </button>
                </div>
              )}
            </>
          )}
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
      </div>

      {recommendation && recTone && (
        <section className={`rounded-2xl border-2 ${recTone.bg} p-5 shadow-card`}>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <RecIcon className={`h-5 w-5 ${recTone.text}`} />
              <h2 className={`text-base font-bold tracking-tight ${recTone.text}`}>
                TradeVault AI news recommendation: {recTone.label}
              </h2>
              <span
                className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                  recommendation.confidence === "high"
                    ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400"
                    : recommendation.confidence === "medium"
                      ? "bg-amber-500/15 text-amber-700 dark:text-amber-400"
                      : "bg-muted text-muted-foreground"
                }`}
              >
                {recommendation.confidence.toUpperCase()} confidence
              </span>
            </div>
            {voiceSupported && (
              <button
                onClick={() => speakVoice(recommendation.spoken, { rate: 1.05 })}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground transition hover:bg-accent"
              >
                <Volume2 className="h-3.5 w-3.5" />
                Speak now
              </button>
            )}
          </div>

          <p className="text-sm font-medium text-foreground">{recommendation.reason}</p>

          <div className="mt-3 grid gap-2 text-xs sm:grid-cols-3">
            {recommendation.event && (
              <div className="rounded-lg border border-border bg-card px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Event
                </p>
                <p className="font-semibold">
                  {recommendation.event.name}
                </p>
                <p className="text-muted-foreground">
                  {recommendation.event.currency} ·{" "}
                  {recommendation.event.actual != null
                    ? `actual ${recommendation.event.actual}`
                    : "pending"}{" "}
                  · forecast {recommendation.event.forecast ?? "—"}
                </p>
              </div>
            )}
            {recommendation.pairs.length > 0 && (
              <div className="rounded-lg border border-border bg-card px-3 py-2">
                <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                  Pairs to watch
                </p>
                <p className="font-semibold">{recommendation.pairs.slice(0, 4).join(" · ")}</p>
              </div>
            )}
            <div className="rounded-lg border border-border bg-card px-3 py-2">
              <p className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                When
              </p>
              <p className="font-semibold">
                {new Date(recommendation.timing).toLocaleString()}
              </p>
            </div>
          </div>

          <div className="mt-3 rounded-lg border border-border bg-card/60 px-3 py-2 text-[11px] italic text-muted-foreground">
            🗣 {recommendation.spoken}
          </div>
        </section>
      )}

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