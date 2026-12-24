// src/lib/data/candles.ts
// Hybrid candle source:
//   - Dukascopy for forex + crypto (free, no API key, real institutional data)
//   - biquote for spot metals (XAU, XAG) — MT5 feed, matches broker prices
//   - Yahoo fallback for anything neither covers
// Single source of truth for OHLC candles.
// Used by BOTH the chart widget AND the AI signal engine.

import { getHistoricalRates } from "dukascopy-node";
import { getSwissquoteQuote } from "@/lib/data/quotes";

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  is_green: boolean;
}

export type CandleSource = "dukascopy" | "yahoo" | "biquote";

export interface CandleDataset {
  candles: Candle[];
  source: CandleSource;
  fetchedAt: number;
  basisAdjustment?: {
    source: "swissquote";
    rawPrice: number;
    quotePrice: number;
    basis: number;
  };
}

export const TIMEFRAME_SECONDS: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1H": 3600,
  "4H": 14400,
  "1D": 86400,
};

export function getClosedCandles(
  candles: Candle[],
  timeframe: string,
  now: number = Date.now()
): Candle[] {
  const seconds = TIMEFRAME_SECONDS[timeframe];
  if (!seconds) return [];

  const seen = new Set<number>();
  return candles.filter((candle) => {
    if (
      !Number.isFinite(candle.time) ||
      !Number.isFinite(candle.open) ||
      !Number.isFinite(candle.high) ||
      !Number.isFinite(candle.low) ||
      !Number.isFinite(candle.close) ||
      candle.time % seconds !== 0 ||
      candle.open <= 0 ||
      candle.close <= 0 ||
      candle.low <= 0 ||
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) ||
      (candle.time + seconds) * 1000 > now ||
      seen.has(candle.time)
    ) {
      return false;
    }
    seen.add(candle.time);
    return true;
  });
}

// ===== SYMBOL MAPPING =====

// Metals go to biquote (MT5 feed — spot gold, not futures).
const METALS = ["XAU", "XAG"];

function isMetalPair(pair: string): boolean {
  const upper = pair.toUpperCase();
  return METALS.some((m) => upper.includes(m));
}

function toDukascopySymbol(pair: string): string {
  return pair.replace("/", "").toLowerCase();
}

export function toYahooSymbol(pair: string): string {
  const upper = pair.toUpperCase();

  if (upper.includes("XAU")) return "GC=F";
  if (upper.includes("XAG")) return "SI=F";
  if (upper.startsWith("BTC")) return "BTC-USD";
  if (upper.startsWith("ETH")) return "ETH-USD";

  const [base, quote] = upper.split("/");
  if (base && quote) return `${base}${quote}=X`;

  return "EURUSD=X";
}

// biquote uses no slash: EURUSD, XAUUSD. Intervals: 1m,5m,15m,30m,1h,4h,1d.
function toBiquoteSymbol(pair: string): string {
  return pair.replace("/", "").toUpperCase();
}

function toBiquoteInterval(timeframe: string): string {
  switch (timeframe) {
    case "1m": return "1m";
    case "5m": return "5m";
    case "15m": return "15m";
    case "30m": return "30m";
    case "1H": return "1h";
    case "4H": return "4h";
    case "1D": return "1d";
    default: return "1h";
  }
}

// ===== TIMEFRAME MAPPING =====

type DukascopyTimeframe =
  | "m1"
  | "m5"
  | "m15"
  | "m30"
  | "h1"
  | "h4"
  | "d1"
  | "mn1";

interface DukascopyTfConfig {
  dukascopyTimeframe: DukascopyTimeframe;
  lookbackHours: number;
}

function timeframeToDukascopyConfig(timeframe: string): DukascopyTfConfig {
  const map: Record<string, DukascopyTfConfig> = {
    "1m": { dukascopyTimeframe: "m1", lookbackHours: 300 },
    "5m": { dukascopyTimeframe: "m5", lookbackHours: 1500 },
    "15m": { dukascopyTimeframe: "m15", lookbackHours: 4500 },
    "30m": { dukascopyTimeframe: "m30", lookbackHours: 9000 },
    "1H": { dukascopyTimeframe: "h1", lookbackHours: 18000 },
    "4H": { dukascopyTimeframe: "h4", lookbackHours: 72000 },
    "1D": { dukascopyTimeframe: "d1", lookbackHours: 7200 },
    "1W": { dukascopyTimeframe: "mn1", lookbackHours: 86400 },
  };
  return map[timeframe] || map["1H"];
}

type YahooInterval = "1m" | "5m" | "15m" | "30m" | "60m" | "1d" | "1wk";

interface YahooTfConfig {
  yahooInterval: YahooInterval;
  resampleFactor: number;
  range: string;
}

function timeframeToYahooConfig(timeframe: string): YahooTfConfig {
  const map: Record<string, YahooTfConfig> = {
    "1m": { yahooInterval: "1m", resampleFactor: 1, range: "5d" },
    "5m": { yahooInterval: "5m", resampleFactor: 1, range: "1mo" },
    "15m": { yahooInterval: "15m", resampleFactor: 1, range: "1mo" },
    "30m": { yahooInterval: "30m", resampleFactor: 1, range: "1mo" },
    "1H": { yahooInterval: "60m", resampleFactor: 1, range: "3mo" },
    "4H": { yahooInterval: "60m", resampleFactor: 4, range: "6mo" },
    "1D": { yahooInterval: "1d", resampleFactor: 1, range: "2y" },
    "1W": { yahooInterval: "1wk", resampleFactor: 1, range: "5y" },
  };
  return map[timeframe] || map["1H"];
}

// ===== RESAMPLE (4H from 60m) =====

function resampleCandles(candles: Candle[], factor: number): Candle[] {
  if (factor <= 1) return candles;

  const bucketSeconds = 3600 * factor;
  const groups = new Map<number, Candle[]>();
  for (const candle of candles) {
    const bucket = Math.floor(candle.time / bucketSeconds) * bucketSeconds;
    const group = groups.get(bucket);
    if (group) group.push(candle);
    else groups.set(bucket, [candle]);
  }

  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([time, group]) => ({
      time,
      open: group[0].open,
      close: group[group.length - 1].close,
      high: Math.max(...group.map((c) => c.high)),
      low: Math.min(...group.map((c) => c.low)),
      volume: group.reduce((sum, c) => sum + c.volume, 0),
      is_green: group[group.length - 1].close >= group[0].open,
    }));
}

// ===== DUKASCOPY FETCH =====

async function getCandlesFromDukascopy(
  pair: string,
  timeframe: string,
  count: number
): Promise<Candle[]> {
  const config = timeframeToDukascopyConfig(timeframe);
  const instrument = toDukascopySymbol(pair);

  const now = new Date();
  const from = new Date(now.getTime() - config.lookbackHours * 60 * 60 * 1000);

  try {
    const rawData: any = await Promise.race([
      getHistoricalRates({
        instrument: instrument as any,
        dates: { from, to: now },
        timeframe: config.dukascopyTimeframe as any,
        format: "json",
      }),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error("Dukascopy fetch timeout (8s)")),
          8000
        )
      ),
    ]);

    if (!rawData || !Array.isArray(rawData) || rawData.length === 0) {
      console.error(`[candles] Dukascopy: no data for ${pair} ${timeframe}`);
      return [];
    }

    const candles: Candle[] = rawData
      .filter(
        (d: any) =>
          d.open != null && d.high != null && d.low != null && d.close != null
      )
      .map((d: any) => {
        const open = Number(d.open);
        const close = Number(d.close);
        return {
          time: Math.floor(Number(d.timestamp) / 1000),
          open,
          high: Number(d.high),
          low: Number(d.low),
          close,
          volume: Number(d.volume ?? 0),
          is_green: close > open,
        };
      });

    if (candles.length === 0) {
      console.error(`[candles] Dukascopy: zero valid candles ${pair} ${timeframe}`);
      return [];
    }

    return candles.slice(-count);
  } catch (e: any) {
    console.error(
      `[candles] Dukascopy fetch failed ${pair} ${timeframe}: ${e?.message}`
    );
    return [];
  }
}

// ===== BIQUOTE FETCH (METALS — MT5 FEED) =====

async function getCandlesFromBiquote(
  pair: string,
  timeframe: string,
  count: number
): Promise<Candle[]> {
  const symbol = toBiquoteSymbol(pair);
  const interval = toBiquoteInterval(timeframe);
  const limit = Math.min(1000, Math.max(count, 100));

  const url =
    `https://biquote.io/api/${encodeURIComponent(symbol)}/ohlc` +
    `?interval=${interval}&limit=${limit}`;

  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      console.error(`[candles] biquote HTTP ${res.status} for ${pair} ${timeframe}`);
      return [];
    }

    const json: any = await res.json();
    const bars: any[] = Array.isArray(json?.bars) ? json.bars : [];

    if (bars.length === 0) {
      console.error(`[candles] biquote: empty bars for ${pair} ${timeframe}`);
      return [];
    }

    // biquote: { openTime, open, high, low, close, volume, tickVolume, isOpen }
    // Candle:  { time (unix seconds), open, high, low, close, volume, is_green }
    const candles: Candle[] = bars
      .filter((b) => !b.isOpen)
      .map((b) => {
        const t = Math.floor(new Date(b.openTime).getTime() / 1000);
        const open = Number(b.open);
        const close = Number(b.close);
        return {
          time: t,
          open,
          high: Number(b.high),
          low: Number(b.low),
          close,
          volume: Number(b.tickVolume ?? b.volume ?? 0),
          is_green: close >= open,
        };
      })
      .filter(
        (c) =>
          Number.isFinite(c.time) &&
          Number.isFinite(c.open) &&
          Number.isFinite(c.close) &&
          c.open > 0 &&
          c.close > 0
      )
      .sort((a, b) => a.time - b.time);

    if (candles.length === 0) {
      console.error(`[candles] biquote: zero valid candles ${pair} ${timeframe}`);
      return [];
    }

    return candles.slice(-count);
  } catch (e: any) {
    console.error(
      `[candles] biquote fetch failed ${pair} ${timeframe}: ${e?.message}`
    );
    return [];
  }
}

// ===== YAHOO FETCH =====

export async function getCandlesFromYahoo(
  pair: string,
  timeframe: string,
  count: number
): Promise<Candle[]> {
  const config = timeframeToYahooConfig(timeframe);
  const symbol = toYahooSymbol(pair);

  const url =
    `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}` +
    `?interval=${config.yahooInterval}&range=${config.range}`;

  try {
    const res = await fetch(url, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
        Accept: "application/json",
      },
      cache: "no-store",
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      console.error(`[candles] Yahoo HTTP ${res.status} for ${pair} ${timeframe}`);
      return [];
    }

    const json: any = await res.json();
    const result = json?.chart?.result?.[0];
    if (!result) {
      console.error(`[candles] Yahoo: no chart result for ${pair} ${timeframe}`);
      return [];
    }

    const timestamps: number[] = result.timestamp ?? [];
    const quote = result.indicators?.quote?.[0] ?? {};

    const opens: (number | null)[] = quote.open ?? [];
    const highs: (number | null)[] = quote.high ?? [];
    const lows: (number | null)[] = quote.low ?? [];
    const closes: (number | null)[] = quote.close ?? [];
    const volumes: (number | null)[] = quote.volume ?? [];

    if (timestamps.length === 0) {
      console.error(`[candles] Yahoo: empty timestamps ${pair} ${timeframe}`);
      return [];
    }

    const candles: Candle[] = [];
    const bucketSeconds = TIMEFRAME_SECONDS[timeframe] ?? 604800;
    for (let i = 0; i < timestamps.length; i++) {
      const o = opens[i];
      const h = highs[i];
      const l = lows[i];
      const c = closes[i];
      if (o == null || h == null || l == null || c == null) continue;

      const open = Number(o);
      const close = Number(c);
      candles.push({
        time: Math.floor(Number(timestamps[i]) / bucketSeconds) * bucketSeconds,
        open,
        high: Number(h),
        low: Number(l),
        close,
        volume: Number(volumes[i] ?? 0),
        is_green: close > open,
      });
    }

    if (candles.length === 0) {
      console.error(`[candles] Yahoo: zero valid candles ${pair} ${timeframe}`);
      return [];
    }

    const resampled = resampleCandles(candles, config.resampleFactor);
    return resampled.slice(-count);
  } catch (e: any) {
    console.error(
      `[candles] Yahoo fetch failed ${pair} ${timeframe}: ${e?.message}`
    );
    return [];
  }
}

// ===== MAIN FETCH =====

export async function getCandlesWithSource(
  pair: string,
  timeframe: string,
  count: number = 300
): Promise<CandleDataset> {
  if (!TIMEFRAME_SECONDS[timeframe]) {
    throw new Error("Unsupported timeframe");
  }

  // ---- Metals: biquote first (MT5 feed, spot gold/silver) ----
  if (isMetalPair(pair)) {
    const bq = await getCandlesFromBiquote(pair, timeframe, count);
    if (bq.length > 0) {
      return { candles: bq, source: "biquote", fetchedAt: Date.now() };
    }
    console.log(`[candles] ${pair} biquote empty → Yahoo fallback`);
  }

  // ---- FX + crypto: Dukascopy first, Yahoo fallback ----
  if (!isMetalPair(pair)) {
    const duka = await getCandlesFromDukascopy(pair, timeframe, count);
    if (duka.length > 0) {
      return { candles: duka, source: "dukascopy", fetchedAt: Date.now() };
    }
    console.log(`[candles] ${pair} Dukascopy empty → Yahoo fallback`);
  }

  // ---- Yahoo fallback (also the final fallback for metals) ----
  const yahoo = await getCandlesFromYahoo(pair, timeframe, count);
  if (yahoo.length > 0 && isMetalPair(pair)) {
    // Keep the Swissquote basis adjustment for the rare case where biquote
    // failed and we fell back to Yahoo futures for metals.
    const quote = await getSwissquoteQuote(pair);
    const rawPrice = yahoo[yahoo.length - 1].close;
    if (quote && Number.isFinite(rawPrice) && rawPrice > 0) {
      const basis = quote.price - rawPrice;
      if (Math.abs(basis / quote.price) <= 0.05) {
        return {
          candles: yahoo.map((candle) => ({
            ...candle,
            open: candle.open + basis,
            high: candle.high + basis,
            low: candle.low + basis,
            close: candle.close + basis,
            is_green: candle.close >= candle.open,
          })),
          source: "yahoo",
          fetchedAt: Date.now(),
          basisAdjustment: {
            source: "swissquote",
            rawPrice,
            quotePrice: quote.price,
            basis,
          },
        };
      }
    }
  }
  return { candles: yahoo, source: "yahoo", fetchedAt: Date.now() };
}

export async function getCandles(
  pair: string,
  timeframe: string,
  count: number = 300
): Promise<Candle[]> {
  const dataset = await getCandlesWithSource(pair, timeframe, count);
  return dataset.candles;
}

// ===== HELPER: latest price only =====

export async function getLatestPrice(pair: string): Promise<number | null> {
  const candles = await getCandles(pair, "1H", 1);
  if (candles.length === 0) return null;
  return candles[candles.length - 1].close;
}