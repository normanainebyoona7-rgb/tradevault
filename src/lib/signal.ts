// src/lib/signal.ts
// Full replacement — MTF institutional signal engine
// - Correct-side limit entries (BUY LIMIT below price, SELL LIMIT above price)
// - SL behind previous liquidity (0.5×ATR buffer, 0.75×ATR floor)
// - One TP at next liquidity (TP2 = TP3 = TP4 = TP1)
// - Always returns a signal when candles exist (WEAK fallback if no structural zone)
// - SMC / VP / Fibonacci remain as scoring-only factors
// - Locked-setup branch removed — no persistent locking behaviour

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";
export type SniperMode = "scoring" | "strict";
export type Confidence = "HIGH" | "MEDIUM" | "WEAK";

export interface FibonacciData {
  swingStart: number;
  swingEnd: number;
  range: number;
  direction: SignalDirection;
  ret_0_5: number;
  ret_0_618: number;
  ext_1_272: number;
  ext_1_618: number;
  ext_2_0: number;
  ext_2_618: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
}

export interface TradingSignal {
  pair: string;
  timeframe: AnalysisTimeframe;
  timestamp: number;
  direction: SignalDirection;
  orderType: OrderType;
  signalLabel: SignalLabel;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  takeProfit4: number;
  riskPips: number;
  rewardPips: [number, number, number, number];
  riskReward: [string, string, string, string];
  confidence: Confidence;
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: any;
  setupStatus?: string;
}

export interface UsdStrength {
  score: number;
  bias: "usd-strong" | "usd-weak" | "mixed";
  details: { pair: string; d1: string; h4: string; vote: number }[];
}

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
  fvgs?: any[];
  orderBlocks?: any[];
  liquiditySweeps?: any[];
  h1OrderBlocks?: any[];
  h4OrderBlocks?: any[];
  d1OrderBlocks?: any[];
  h1Fvgs?: any[];
  h4Fvgs?: any[];
  d1Fvgs?: any[];
  h1LiquiditySweeps?: any[];
  h4LiquiditySweeps?: any[];
  d1LiquiditySweeps?: any[];
  usdStrength?: UsdStrength;

  m15StructureFull?: any;
  m15PremiumDiscount?: any;
  m15VolumeProfile?: any;
  m15SMCZones?: any[];
  m15LiquidityZones?: any[];
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  currentPrice: number;
  mtf?: MTFContext;
  verifiedPrice?: VerifiedPrice;
  d1Candles?: Candle[];
  h4Candles?: Candle[];
  h1Candles?: Candle[];
  m15Candles?: Candle[];
  m15Overlays?: Overlays;
  m1Candles?: Candle[];
  sniperMode?: SniperMode;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

// ===== UTILS ===============================================================

function calcATR(candles: Candle[], period = 14): number {
  if (!candles || candles.length < period + 1) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    total += Math.max(
      sample[i].high - sample[i].low,
      Math.abs(sample[i].high - sample[i - 1].close),
      Math.abs(sample[i].low - sample[i - 1].close),
    );
  }
  return total / period;
}

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

function syntheticZone(
  direction: SignalDirection,
  entry: number,
  atr: number,
  lastCandle: Candle,
): SupplyDemandZone {
  const half = atr * 0.75;
  const top = direction === "long" ? entry + half * 0.5 : entry + half;
  const bottom = direction === "long" ? entry - half : entry - half * 0.5;
  return {
    type: direction === "long" ? "demand" : "supply",
    top,
    bottom,
    index: 0,
    formedAt: lastCandle?.time ?? 0,
    swingHigh: top,
    swingLow: bottom,
    distanceToPrice: 0,
    atZone: true,
  } as SupplyDemandZone;
}

function buildTrendFibonacci(
  candles: Candle[],
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
): FibonacciData {
  const swings = detectSwingPoints(candles, 2);

  let swingStart = 0;
  let swingEnd = 0;

  if (direction === "long") {
    const lowSwing = [...swings]
      .filter((s) => s.kind === "low" && s.price <= entry)
      .sort((a, b) => b.index - a.index)[0];
    const highSwing = [...swings]
      .filter((s) => s.kind === "high" && s.price >= entry)
      .sort((a, b) => b.index - a.index)[0];

    swingStart = lowSwing?.price ?? Math.min(...candles.slice(-40).map((c) => c.low));
    swingEnd =
      highSwing?.price ??
      Math.max(
        ...candles.slice(-40).map((c) => c.high),
        entry + Math.abs(entry - stopLoss) * 2,
      );
  } else {
    const highSwing = [...swings]
      .filter((s) => s.kind === "high" && s.price >= entry)
      .sort((a, b) => b.index - a.index)[0];
    const lowSwing = [...swings]
      .filter((s) => s.kind === "low" && s.price <= entry)
      .sort((a, b) => b.index - a.index)[0];

    swingStart = highSwing?.price ?? Math.max(...candles.slice(-40).map((c) => c.high));
    swingEnd =
      lowSwing?.price ??
      Math.min(
        ...candles.slice(-40).map((c) => c.low),
        entry - Math.abs(entry - stopLoss) * 2,
      );
  }

  if (direction === "long" && swingEnd <= swingStart) {
    swingEnd = swingStart + Math.abs(entry - stopLoss) * 2;
  }
  if (direction === "short" && swingEnd >= swingStart) {
    swingEnd = swingStart - Math.abs(entry - stopLoss) * 2;
  }

  const range = Math.abs(swingEnd - swingStart);
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = direction === "long" ? 1 : -1;

  const ret_0_5 = swingEnd - dirSign * range * 0.5;
  const ret_0_618 = swingEnd - dirSign * range * 0.618;

  const ext_1_272 = swingStart + dirSign * range * 1.272;
  const ext_1_618 = swingStart + dirSign * range * 1.618;
  const ext_2_0 = swingStart + dirSign * range * 2.0;
  const ext_2_618 = swingStart + dirSign * range * 2.618;

  const minTp1 = entry + dirSign * risk * 1.5;
  const minTp2 = entry + dirSign * risk * 2.5;
  const minTp3 = entry + dirSign * risk * 4.0;
  const minTp4 = entry + dirSign * risk * 6.0;

  const pick = (fibLevel: number, minR: number) =>
    direction === "long" ? Math.max(fibLevel, minR) : Math.min(fibLevel, minR);

  const tp1 = pick(ext_1_272, minTp1);
  const tp2 = pick(ext_1_618, minTp2);
  const tp3 = pick(ext_2_0, minTp3);
  const tp4 = pick(ext_2_618, minTp4);

  return {
    swingStart,
    swingEnd,
    range,
    direction,
    ret_0_5,
    ret_0_618,
    ext_1_272,
    ext_1_618,
    ext_2_0,
    ext_2_618,
    tp1,
    tp2,
    tp3,
    tp4,
  };
}

function getCandleConfirmation(
  entryCandles: Candle[],
  direction: SignalDirection,
  entry: number,
  atr: number,
): { confirmed: boolean; strong: boolean; type: string } {
  if (!entryCandles || entryCandles.length < 2) {
    return { confirmed: false, strong: false, type: "insufficient candles" };
  }
  const last = entryCandles[entryCandles.length - 1];
  const prev = entryCandles[entryCandles.length - 2];
  const range = last.high - last.low;
  if (range <= 0) return { confirmed: false, strong: false, type: "doji" };

  const body = Math.abs(last.close - last.open);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  const isGreen = last.close > last.open;
  const isRed = last.close < last.open;

  if (direction === "long") {
    const strongPin = lowerWick >= body * 2 && lowerWick >= range * 0.5;
    const engulfing =
      isGreen && prev.close < prev.open && last.close > prev.open && last.open < prev.close;
    const closeTop25 = (last.close - last.low) / range >= 0.75;
    const nearEntry = last.low <= entry + atr * 0.5;
    if (nearEntry && (strongPin || engulfing)) {
      return {
        confirmed: true,
        strong: strongPin || (engulfing && closeTop25),
        type: strongPin ? "bullish pin bar" : "bullish engulfing",
      };
    }
  } else {
    const strongPin = upperWick >= body * 2 && upperWick >= range * 0.5;
    const engulfing =
      isRed && prev.close > prev.open && last.close < prev.open && last.open > prev.close;
    const closeBottom25 = (last.close - last.low) / range <= 0.25;
    const nearEntry = last.high >= entry - atr * 0.5;
    if (nearEntry && (strongPin || engulfing)) {
      return {
        confirmed: true,
        strong: strongPin || (engulfing && closeBottom25),
        type: strongPin ? "bearish pin bar" : "bearish engulfing",
      };
    }
  }

  return { confirmed: false, strong: false, type: "no rejection at zone" };
}

function getSession(): "london" | "ny" | "overlap" | "asian" | "other" {
  const hour = new Date().getUTCHours();
  if (hour >= 12 && hour < 16) return "overlap";
  if (hour >= 7 && hour < 10) return "london";
  if (hour >= 17 && hour < 21) return "ny";
  if (hour >= 0 && hour < 7) return "asian";
  return "other";
}

function pairHasUsd(pair: string): "base" | "quote" | null {
  const [base, quote] = pair.split("/");
  if (quote === "USD") return "quote";
  if (base === "USD") return "base";
  return null;
}

function directionFromUsdStrength(
  pair: string,
  bias: UsdStrength["bias"],
): SignalDirection | null {
  if (bias === "mixed") return null;
  const role = pairHasUsd(pair);
  if (!role) return null;
  if (bias === "usd-strong") {
    return role === "quote" ? "short" : "long";
  }
  return role === "quote" ? "long" : "short";
}

interface StructureSummary {
  aligned: boolean;
  kind: "BOS" | "CHoCH" | "none";
  direction: "bullish" | "bearish" | "none";
  level: number | null;
  ageCandles: number | null;
}

function summarizeStructure(
  structure: any,
  direction: SignalDirection,
  candleCount: number,
  maxAgeCandles = 30,
): StructureSummary {
  if (!structure || !Array.isArray(structure.events) || structure.events.length === 0) {
    return { aligned: false, kind: "none", direction: "none", level: null, ageCandles: null };
  }
  const sorted = [...structure.events].sort(
    (a: any, b: any) => (b.index ?? 0) - (a.index ?? 0),
  );
  const recent = sorted.find(
    (e: any) => typeof e.index === "number" && candleCount - e.index <= maxAgeCandles,
  );
  if (!recent) {
    return { aligned: false, kind: "none", direction: "none", level: null, ageCandles: null };
  }
  const eventDir = recent.direction === "bullish" ? "long" : "short";
  return {
    aligned: eventDir === direction,
    kind: recent.type ?? "BOS",
    direction: recent.direction ?? "none",
    level: typeof recent.level === "number" ? recent.level : null,
    ageCandles: typeof recent.index === "number" ? candleCount - recent.index : null,
  };
}

interface VpSummary {
  hasRealVolume: boolean;
  hvnNearEntry: boolean;
  lvnClearToTp1: boolean;
  secondNodePrice: number | null;
}

function summarizeVolumeProfile(
  vp: any,
  entry: number,
  tp1: number,
  atr: number,
): VpSummary {
  if (!vp || !Array.isArray(vp.bins) || vp.bins.length === 0) {
    return { hasRealVolume: false, hvnNearEntry: false, lvnClearToTp1: false, secondNodePrice: null };
  }
  const src = String(vp.source ?? "");
  const hasRealVolume =
    src === "feed-volume" || src === "ohlcv-estimate" || src === "bar-count-proxy";
  const bins: { price: number; volume: number }[] = vp.bins;
  const maxVol = Math.max(...bins.map((b) => b.volume));
  if (!Number.isFinite(maxVol) || maxVol <= 0) {
    return { hasRealVolume, hvnNearEntry: false, lvnClearToTp1: false, secondNodePrice: null };
  }

  const pocPrice = typeof vp.poc === "number" ? vp.poc : 0;
  const withoutPoc = bins.filter(
    (b) => Math.abs(b.price - pocPrice) > (atr * 0.05 || 1e-9),
  );
  const sortedByVol = [...withoutPoc].sort((a, b) => b.volume - a.volume);
  const second = sortedByVol[0] ?? null;
  const secondNodePrice = second?.price ?? null;

  const nearEntry = (price: number) => Math.abs(price - entry) <= atr * 0.75;
  const hvnNearEntry =
    nearEntry(pocPrice) || (secondNodePrice != null && nearEntry(secondNodePrice));

  const lo = Math.min(entry, tp1);
  const hi = Math.max(entry, tp1);
  const between = bins.filter((b) => b.price >= lo && b.price <= hi);
  const lvnClearToTp1 = between.every((b) => b.volume < maxVol * 0.5);

  return { hasRealVolume, hvnNearEntry, lvnClearToTp1, secondNodePrice };
}

// ===== HELPERS for correct-side limit / SL / TP system =====================

interface ZoneCandidate {
  zone: SupplyDemandZone;
  source: "5m" | "15m" | "h1" | "fvg" | "ob" | "pool" | "synthetic";
  entry: number;
  isCorrectSide: boolean;
}

function zoneEntryForDirection(
  zone: SupplyDemandZone,
  direction: SignalDirection,
  currentPrice: number,
  poc: number | null,
  atr: number,
): { entry: number; level: "poc" | "mid" | "edge-fallback" } {
  const isLong = direction === "long";
  const edge = isLong ? zone.top : zone.bottom;
  const mid = (zone.top + zone.bottom) / 2;
  const reachable = isLong ? mid < currentPrice : mid > currentPrice;

  if (poc != null && poc >= zone.bottom && poc <= zone.top) {
    return { entry: poc, level: "poc" };
  }
  if (reachable) {
    return { entry: mid, level: "mid" };
  }
  const pulled = isLong
    ? Math.max(zone.bottom, Math.min(edge, currentPrice - atr * 0.25))
    : Math.min(zone.top, Math.max(edge, currentPrice + atr * 0.25));
  return { entry: pulled, level: "edge-fallback" };
}

function isLimitSideCorrect(
  direction: SignalDirection,
  entry: number,
  currentPrice: number,
): boolean {
  if (!Number.isFinite(entry) || !Number.isFinite(currentPrice)) return false;
  return direction === "long" ? entry < currentPrice : entry > currentPrice;
}

// ===== MAIN =================================================================

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (!candles || candles.length < 20) {
    return { setup: null, reason: "Not enough candles.", notes: [] };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { setup: null, reason: "Current price is not valid.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];

  // -------- TRENDS: D1 → H4 → H1 --------
  let d1Trend = "neutral";
  let h4Trend = "neutral";
  let h1Trend = "neutral";

  if (input.d1Candles && input.d1Candles.length >= 20) {
    d1Trend = String(
      (mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral",
    );
  }
  if (input.h4Candles && input.h4Candles.length >= 20) {
    h4Trend = String(
      (mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral",
    );
  }
  if (input.h1Candles && input.h1Candles.length >= 20) {
    h1Trend = String(
      (mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral",
    );
  }

  // -------- USD STRENGTH --------
  const usdStrength = mtf?.usdStrength ?? null;
  const usdRole = pairHasUsd(pair);
  const usdDirection = usdStrength
    ? directionFromUsdStrength(pair, usdStrength.bias)
    : null;

  let direction: SignalDirection;
  let directionSource: "usd-strength" | "H1" | "H4" | "D1" | "momentum";

  if (usdDirection) {
    direction = usdDirection;
    directionSource = "usd-strength";
  } else {
    direction =
      h1Trend === "bearish"
        ? "short"
        : h1Trend === "bullish"
          ? "long"
          : h4Trend === "bearish"
            ? "short"
            : h4Trend === "bullish"
              ? "long"
              : d1Trend === "bearish"
                ? "short"
                : d1Trend === "bullish"
                  ? "long"
                  : lastCandle.close >= lastCandle.open
                    ? "long"
                    : "short";
    directionSource =
      h1Trend !== "neutral"
        ? "H1"
        : h4Trend !== "neutral"
          ? "H4"
          : d1Trend !== "neutral"
            ? "D1"
            : "momentum";
  }

  const targetZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";

  // -------- M15 trend --------
  let m15Trend = "unknown";
  if (mtf?.m15Structure?.trend) {
    m15Trend = String(mtf.m15Structure.trend);
  } else if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String(detectMarketStructure(input.m15Candles).trend ?? "neutral");
  }
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  const vp = input.overlays?.volumeProfile ?? null;
  const poc = vp?.poc ?? null;
  const vah = vp?.vah ?? null;
  const val = vp?.val ?? null;

  const m5Zones = input.overlays?.sdZones ?? [];
  const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];
  const h1Zones = mtf?.h1Zones ?? [];

  // -------- ENTRY: correct-side scan --------
  let chosenZone: SupplyDemandZone | null = null;
  let zoneSource: "5m" | "15m" | "h1" | "fvg" | "ob" | "pool" | "synthetic" = "5m";
  let biasOverride = false;
  let entry: number | null = null;
  let entryLevel: "poc" | "mid" | "edge-fallback" | "synthetic" = "edge-fallback";
  let pocAligned = false;

  const tryZones = (
    list: SupplyDemandZone[],
    source: "5m" | "15m" | "h1",
    matchType: boolean,
  ): ZoneCandidate | null => {
    const filtered = matchType
      ? list.filter((z) => z.type === targetZoneType)
      : list;
    const sorted = [...filtered].sort(
      (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    );
    for (const z of sorted) {
      const pick = zoneEntryForDirection(z, direction, currentPrice, poc, atr);
      if (isLimitSideCorrect(direction, pick.entry, currentPrice)) {
        return { zone: z, source, entry: pick.entry, isCorrectSide: true };
      }
    }
    return null;
  };

  let candidate: ZoneCandidate | null = null;
  candidate =
    tryZones(m5Zones, "5m", true) ??
    tryZones(m15Zones, "15m", true) ??
    tryZones(h1Zones, "h1", true);

  if (candidate) {
    chosenZone = candidate.zone;
    zoneSource = candidate.source;
    entry = candidate.entry;
    if (poc != null && poc >= chosenZone.bottom && poc <= chosenZone.top && entry === poc) {
      pocAligned = true;
      entryLevel = "poc";
    } else if (Math.abs(entry - (chosenZone.top + chosenZone.bottom) / 2) < 1e-9) {
      entryLevel = "mid";
    } else {
      entryLevel = "edge-fallback";
    }
  } else {
    const fvgsAll: any[] = (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [];
    const fvgEntry = ((): number | null => {
      for (const f of fvgsAll) {
        const top = Math.max(f.top ?? 0, f.bottom ?? 0);
        const bottom = Math.min(f.top ?? 0, f.bottom ?? 0);
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;
        const candidateEntry = direction === "long" ? top : bottom;
        if (isLimitSideCorrect(direction, candidateEntry, currentPrice)) {
          return candidateEntry;
        }
      }
      return null;
    })();
    if (fvgEntry != null) {
      entry = fvgEntry;
      entryLevel = "edge-fallback";
      zoneSource = "fvg";
      chosenZone = syntheticZone(direction, entry, atr, lastCandle);
      biasOverride = true;
    } else {
      const obsAll: any[] = (input.overlays as any)?.orderBlocks ?? mtf?.orderBlocks ?? [];
      const obEntry = ((): number | null => {
        for (const o of obsAll) {
          const top = Math.max(o.top ?? 0, o.bottom ?? 0);
          const bottom = Math.min(o.top ?? 0, o.bottom ?? 0);
          if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;
          const candidateEntry = direction === "long" ? top : bottom;
          if (isLimitSideCorrect(direction, candidateEntry, currentPrice)) {
            return candidateEntry;
          }
        }
        return null;
      })();
      if (obEntry != null) {
        entry = obEntry;
        entryLevel = "edge-fallback";
        zoneSource = "ob";
        chosenZone = syntheticZone(direction, entry, atr, lastCandle);
        biasOverride = true;
      } else {
        const poolsAll: any[] = [
          ...((mtf as any)?.m15LiquidityZones ?? []),
          ...((input.overlays as any)?.liquidityZones ?? []),
        ];
        const poolEntry = ((): number | null => {
          let best: number | null = null;
          for (const z of poolsAll) {
            const p =
              typeof z.price === "number"
                ? z.price
                : typeof z.top === "number" && typeof z.bottom === "number"
                  ? (z.top + z.bottom) / 2
                  : null;
            if (p == null || !Number.isFinite(p)) continue;
            if (!isLimitSideCorrect(direction, p, currentPrice)) continue;
            if (
              best == null ||
              Math.abs(p - currentPrice) < Math.abs(best - currentPrice)
            ) {
              best = p;
            }
          }
          return best;
        })();
        if (poolEntry != null) {
          entry = poolEntry;
          entryLevel = "edge-fallback";
          zoneSource = "pool";
          chosenZone = syntheticZone(direction, entry, atr, lastCandle);
          biasOverride = true;
        } else {
          entry = direction === "long" ? currentPrice - atr : currentPrice + atr;
          entryLevel = "synthetic";
          zoneSource = "synthetic";
          chosenZone = syntheticZone(direction, entry, atr, lastCandle);
          biasOverride = true;
        }
      }
    }
  }

  if (!Number.isFinite(entry as number)) {
    return { setup: null, reason: "Could not derive an entry.", notes: [] };
  }
  const entryFinal = entry as number;

  // -------- Candle confirmation --------
  const confirmationCandles =
    input.m1Candles && input.m1Candles.length >= 10
      ? input.m1Candles
      : candles;
  const confirmationTf =
    input.m1Candles && input.m1Candles.length >= 10 ? "1m" : "5m";
  const confirmation = getCandleConfirmation(
    confirmationCandles,
    direction,
    entryFinal,
    atr,
  );

  // -------- SL: previous liquidity --------
  const m15CandlesForSwings =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : candles;

  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2);
  if (m15Swings.length === 0) {
    m15Swings = detectSwingPoints(m15CandlesForSwings, 1);
  }

  const m15Atr =
    input.m15Candles && input.m15Candles.length >= 20
      ? calcATR(input.m15Candles, 14)
      : atr;

  const protectiveBoundary =
    direction === "long"
      ? (chosenZone ? chosenZone.bottom : entryFinal)
      : (chosenZone ? chosenZone.top : entryFinal);

  const recentSwingBehind =
    direction === "long"
      ? m15Swings
          .filter((s) => s.kind === "low" && s.price < protectiveBoundary)
          .sort((a, b) => b.index - a.index)[0]
      : m15Swings
          .filter((s) => s.kind === "high" && s.price > protectiveBoundary)
          .sort((a, b) => b.index - a.index)[0];

  const slBuffer = m15Atr * 0.5;
  let stopLoss: number;
  let slBasis: "m15-liquidity" | "zone-edge" | "atr-floor";

  if (recentSwingBehind) {
    stopLoss =
      direction === "long"
        ? recentSwingBehind.price - slBuffer
        : recentSwingBehind.price + slBuffer;
    slBasis = "m15-liquidity";
  } else {
    stopLoss =
      direction === "long"
        ? protectiveBoundary - slBuffer
        : protectiveBoundary + slBuffer;
    slBasis = "zone-edge";
  }

  const minDistance = m15Atr * 0.75;
  if (!Number.isFinite(stopLoss) || Math.abs(entryFinal - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entryFinal - minDistance : entryFinal + minDistance;
    slBasis = "atr-floor";
  }

  if (
    !Number.isFinite(stopLoss) ||
    (direction === "long" && stopLoss >= entryFinal) ||
    (direction === "short" && stopLoss <= entryFinal)
  ) {
    stopLoss =
      direction === "long"
        ? entryFinal - minDistance
        : entryFinal + minDistance;
    slBasis = "atr-floor";
  }

  // -------- TP1: next liquidity --------
  const liquidityCandidates: number[] = [];
  const poolsAll: any[] = [
    ...((mtf as any)?.m15LiquidityZones ?? []),
    ...((input.overlays as any)?.liquidityZones ?? []),
  ];
  for (const z of poolsAll) {
    const p =
      typeof z.price === "number"
        ? z.price
        : typeof z.top === "number" && typeof z.bottom === "number"
          ? (z.top + z.bottom) / 2
          : null;
    if (p != null && Number.isFinite(p)) liquidityCandidates.push(p);
  }
  const sweepsAll: any[] = [
    ...((mtf as any)?.liquiditySweeps ?? []),
    ...((input.overlays as any)?.liquiditySweeps ?? []),
  ];
  for (const s of sweepsAll) {
    const lvl = Number(s.level ?? s.price ?? 0);
    if (Number.isFinite(lvl) && lvl > 0) liquidityCandidates.push(lvl);
  }
  for (const s of m15Swings) {
    if (s.kind === (direction === "long" ? "high" : "low")) {
      liquidityCandidates.push(s.price);
    }
  }

  const minTpDistance = m15Atr * 0.5;
  const tpCandidates = liquidityCandidates
    .filter((p) => {
      if (direction === "long") {
        return p > entryFinal + minTpDistance;
      }
      return p < entryFinal - minTpDistance;
    })
    .sort((a, b) => Math.abs(a - entryFinal) - Math.abs(b - entryFinal));

  let takeProfit1: number;
  let tpBasis: "liquidity-pool" | "liquidity-sweep" | "swing-high" | "swing-low" | "atr-fallback";

  if (tpCandidates.length > 0) {
    takeProfit1 = tpCandidates[0];
    const poolMatch = poolsAll.some((z) => {
      const p =
        typeof z.price === "number"
          ? z.price
          : typeof z.top === "number" && typeof z.bottom === "number"
            ? (z.top + z.bottom) / 2
            : null;
      return p != null && Math.abs(p - takeProfit1) < 1e-9;
    });
    const sweepMatch = sweepsAll.some(
      (s) => Math.abs(Number(s.level ?? s.price ?? 0) - takeProfit1) < 1e-9,
    );
    if (poolMatch) tpBasis = "liquidity-pool";
    else if (sweepMatch) tpBasis = "liquidity-sweep";
    else tpBasis = direction === "long" ? "swing-high" : "swing-low";
  } else {
    const rangeSlice = m15CandlesForSwings.slice(-40);
    const highest = Math.max(...rangeSlice.map((c) => c.high));
    const lowest = Math.min(...rangeSlice.map((c) => c.low));
    if (direction === "long" && highest > entryFinal + minTpDistance) {
      takeProfit1 = highest;
      tpBasis = "swing-high";
    } else if (direction === "short" && lowest < entryFinal - minTpDistance) {
      takeProfit1 = lowest;
      tpBasis = "swing-low";
    } else {
      takeProfit1 =
        direction === "long" ? entryFinal + m15Atr * 2 : entryFinal - m15Atr * 2;
      tpBasis = "atr-fallback";
    }
  }

  const takeProfit2 = takeProfit1;
  const takeProfit3 = takeProfit1;
  const takeProfit4 = takeProfit1;

  const fibSourceCandles =
    zoneSource === "15m" && input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : candles;
  const fib = buildTrendFibonacci(fibSourceCandles, direction, entryFinal, stopLoss);
  fib.tp1 = takeProfit1;
  fib.tp2 = takeProfit1;
  fib.tp3 = takeProfit1;
  fib.tp4 = takeProfit1;

  const risk = Math.abs(entryFinal - stopLoss);
  const riskPips = Math.round(risk / pipSize(pair));
  const toPips = (p: number) =>
    Math.round(Math.abs(p - entryFinal) / pipSize(pair));
  const tpPips = toPips(takeProfit1);
  const rewardPips: [number, number, number, number] = [
    tpPips,
    tpPips,
    tpPips,
    tpPips,
  ];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[0]),
    rr(rewardPips[0]),
    rr(rewardPips[0]),
  ];

  // -------- Session & alignment --------
  const session = getSession();
  const sessionGood =
    session === "london" || session === "ny" || session === "overlap";

  const macroAligned =
    (direction === "long" &&
      (h1Trend === "bullish" ||
        h4Trend === "bullish" ||
        d1Trend === "bullish")) ||
    (direction === "short" &&
      (h1Trend === "bearish" ||
        h4Trend === "bearish" ||
        d1Trend === "bearish"));

  const usdAligned =
    !usdRole || !usdStrength
      ? true
      : usdDirection != null && usdDirection === direction;

  const biasAligned =
    !biasOverride && m15Aligned && (usdRole ? usdAligned : macroAligned);

  // -------- SMC / VP gates (scoring only) --------
  const fvgs = (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [];
  const obs = (input.overlays as any)?.orderBlocks ?? mtf?.orderBlocks ?? [];
  const hasFvgOverlap = fvgs.some(
    (f: any) =>
      entryFinal >= Math.min(f.bottom, f.top) &&
      entryFinal <= Math.max(f.bottom, f.top),
  );
  const hasObOverlap = obs.some(
    (o: any) =>
      entryFinal >= Math.min(o.bottom, o.top) &&
      entryFinal <= Math.max(o.bottom, o.top),
  );

  const recentSweep = sweepsAll.some(
    (s: any) =>
      typeof s.index === "number" && s.index >= candles.length - 15,
  );

  const confLast = confirmationCandles[confirmationCandles.length - 1];
  const avgVol =
    confirmationCandles
      .slice(-20)
      .reduce((s, c) => s + (c.volume ?? 0), 0) / 20;
  const volumeStrong =
    confLast && avgVol > 0 && (confLast.volume ?? 0) >= avgVol * 1.5;

  const midEntry = entryLevel === "mid" || entryLevel === "poc";

  const structureAny = (input.overlays as any)?.structure ?? null;
  const mtfStructureFull = (mtf as any)?.m15StructureFull ?? null;

  const structureSummaryM5 = summarizeStructure(
    structureAny,
    direction,
    candles.length,
    30,
  );
  const structureSummaryM15 = summarizeStructure(
    mtfStructureFull,
    direction,
    Array.isArray(input.m15Candles) ? input.m15Candles.length : 0,
    30,
  );
  const bosChochAligned =
    structureSummaryM5.aligned || structureSummaryM15.aligned;

  const pdAny =
    (input.overlays as any)?.premiumDiscount ??
    (mtf as any)?.m15PremiumDiscount ??
    null;
  const pdZone: "premium" | "discount" | "equilibrium" | "none" =
    pdAny?.zone ?? "none";
  const discountForLong =
    direction === "long" && pdZone === "discount";
  const premiumForShort =
    direction === "short" && pdZone === "premium";

  const liquidityPoolTarget = liquidityCandidates.some((price) => {
    if (direction === "long") {
      return price > entryFinal && price <= entryFinal + atr * 2;
    }
    return price < entryFinal && price >= entryFinal - atr * 2;
  });

  const vpForSummary =
    (input.overlays as any)?.volumeProfile ??
    (mtf as any)?.m15VolumeProfile ??
    null;
  const vpSummary = summarizeVolumeProfile(vpForSummary, entryFinal, takeProfit1, atr);

  const gates = {
    biasAligned,
    m15Aligned,
    usdAligned,
    midEntry,
    confirmation: confirmation.confirmed,
    strongConfirmation: confirmation.strong,
    sessionGood,
    fvgOverlap: hasFvgOverlap,
    obOverlap: hasObOverlap,
    liquiditySweep: recentSweep,
    volumeStrong,
    pocAligned,
    bosChochAligned,
    discountForLong,
    premiumForShort,
    liquidityPoolTarget,
    hvnConfluence: vpSummary.hvnNearEntry,
    lvnPathClear: vpSummary.lvnClearToTp1,
    vpRealVolume: vpSummary.hasRealVolume,
  };

  // -------- Strict mode (scanner only) --------
  if (
    mode === "strict" &&
    usdRole &&
    usdStrength &&
    usdStrength.bias !== "mixed" &&
    !usdAligned
  ) {
    return {
      setup: null,
      reason: `Strict mode blocked — ${pair} contradicts global USD strength (${usdStrength.bias}).`,
      notes: [],
    };
  }

  const strictPassed =
    gates.biasAligned &&
    gates.m15Aligned &&
    gates.midEntry &&
    gates.confirmation &&
    gates.strongConfirmation &&
    gates.sessionGood &&
    (gates.fvgOverlap || gates.obOverlap) &&
    gates.liquiditySweep &&
    gates.volumeStrong &&
    gates.usdAligned;

  if (mode === "strict" && !strictPassed) {
    const missed = Object.entries(gates)
      .filter(([, v]) => !v)
      .map(([k]) => k)
      .join(", ");
    return {
      setup: null,
      reason: `Strict mode blocked entry — missing gates: ${missed}.`,
      notes: [],
    };
  }

  // -------- Scoring --------
  let score = 50;
  if (gates.biasAligned) score += 10;
  if (gates.m15Aligned) score += 10;
  if (gates.usdAligned) score += 10;
  if (gates.midEntry) score += 10;
  if (gates.confirmation) score += 10;
  if (gates.strongConfirmation) score += 5;
  if (gates.sessionGood) score += 5;
  if (gates.fvgOverlap) score += 5;
  if (gates.obOverlap) score += 5;
  if (gates.liquiditySweep) score += 10;
  if (gates.volumeStrong) score += 5;
  if (gates.pocAligned) score += 5;
  if (gates.bosChochAligned) score += 5;
  if (gates.discountForLong || gates.premiumForShort) score += 5;
  if (gates.liquidityPoolTarget) score += 5;
  if (gates.hvnConfluence && gates.vpRealVolume) score += 5;
  if (gates.lvnPathClear) score += 3;

  if (entryLevel === "synthetic") score -= 25;
  if (zoneSource === "synthetic" || zoneSource === "pool") score -= 10;
  if (tpBasis === "atr-fallback") score -= 10;
  if (slBasis === "atr-floor") score -= 5;

  score = Math.max(0, Math.min(100, score));

  let confidence: Confidence;
  if (entryLevel === "synthetic" || zoneSource === "synthetic") {
    confidence = "WEAK";
  } else if (score >= 75 && (gates.midEntry || gates.pocAligned) && gates.confirmation) {
    confidence = "HIGH";
  } else {
    confidence = "MEDIUM";
  }

  const slNote =
    slBasis === "m15-liquidity"
      ? "previous M15 swing behind zone + 0.5×ATR(M15)"
      : slBasis === "zone-edge"
        ? "zone opposite edge + 0.5×ATR(M15)"
        : "0.75×ATR(M15) floor (no structural swing behind entry)";

  const tpNote =
    tpBasis === "liquidity-pool"
      ? "next liquidity pool"
      : tpBasis === "liquidity-sweep"
        ? "next liquidity sweep level"
        : tpBasis === "swing-high"
          ? "next swing high"
          : tpBasis === "swing-low"
            ? "next swing low"
            : "⚠️ 2×ATR(M15) fallback — no liquidity level found";

  const entryNote =
    entryLevel === "poc"
      ? "POC inside zone (sniper)"
      : entryLevel === "mid"
        ? "50% zone equilibrium"
        : entryLevel === "synthetic"
          ? "⚠️ synthetic 1×ATR(M15) pullback — no structural zone on the correct side"
          : `zone edge fallback (${zoneSource.toUpperCase()})`;

  const usdNote = usdStrength
    ? `USD strength: score ${usdStrength.score} (${usdStrength.bias})${usdRole ? ` · pair ${usdAligned ? "aligned" : "conflicts"}` : ""}`
    : "USD strength: n/a";

  const bosLabel = gates.bosChochAligned
    ? `${structureSummaryM5.aligned ? structureSummaryM5.kind : structureSummaryM15.kind} ${
        structureSummaryM5.aligned
          ? structureSummaryM5.direction
          : structureSummaryM15.direction
      }`
    : "—";

  const counterTrend =
    (direction === "long" && (h4Trend === "bearish" || h1Trend === "bearish")) ||
    (direction === "short" && (h4Trend === "bullish" || h1Trend === "bullish"));

  const warnings: string[] = [];
  if (confidence === "WEAK") warnings.push("⚠️ WEAK confidence — fallback entry, no structural zone");
  if (counterTrend) warnings.push("⚠️ Counter-trend: H4/H1 against this direction");
  if (slBasis === "atr-floor") warnings.push("⚠️ SL widened to 0.75×ATR floor — no structural swing behind entry");
  if (tpBasis === "atr-fallback") warnings.push("⚠️ TP placed at 2×ATR — no liquidity level beyond entry");

  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  if (!isLimitSideCorrect(direction, entryFinal, currentPrice)) {
    return {
      setup: null,
      reason: `Entry ${roundTo(pair, entryFinal)} is on the wrong side for a ${signalLabel} (price ${roundTo(pair, currentPrice)}).`,
      notes: [],
    };
  }

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastCandle.time,
      direction,
      orderType: "limit",
      signalLabel,
      entry: roundTo(pair, entryFinal),
      stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, takeProfit1),
      takeProfit2: roundTo(pair, takeProfit1),
      takeProfit3: roundTo(pair, takeProfit1),
      takeProfit4: roundTo(pair, takeProfit1),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `Mode: ${mode.toUpperCase()} · score ${score}/100 · ${confidence}`,
        `Direction source: ${directionSource}${biasOverride ? " (zone override)" : ""}`,
        usdNote,
        `D1: ${d1Trend.toUpperCase()} · H4: ${h4Trend.toUpperCase()} · H1: ${h1Trend.toUpperCase()} · M15: ${m15Trend.toUpperCase()}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${chosenZone ? `${roundTo(pair, chosenZone.bottom)} – ${roundTo(pair, chosenZone.top)}` : "—"}`,
        poc != null
          ? `Volume Profile: POC ${roundTo(pair, poc)} · VAH ${vah != null ? roundTo(pair, vah) : "—"} · VAL ${val != null ? roundTo(pair, val) : "—"}`
          : "Volume Profile: n/a",
        `Entry: ${roundTo(pair, entryFinal)} · ${signalLabel} · ${entryNote}`,
        `Candle confirmation (${confirmationTf}): ${confirmation.confirmed ? confirmation.type : "none"}${confirmation.strong ? " (strong)" : ""}`,
        `Session: ${session}${sessionGood ? " ✓" : " ✗"} · Sweep: ${recentSweep ? "yes" : "no"} · FVG: ${hasFvgOverlap ? "yes" : "no"} · OB: ${hasObOverlap ? "yes" : "no"} · Vol: ${volumeStrong ? "yes" : "no"}`,
        `SMC: BOS/CHoCH ${bosLabel} · PD ${pdZone} · pool ${gates.liquidityPoolTarget ? "yes" : "no"} · HVN ${gates.hvnConfluence ? "yes" : "no"} · LVN-path ${gates.lvnPathClear ? "yes" : "no"} · VP ${gates.vpRealVolume ? "real" : "proxy"}`,
        `SL: ${roundTo(pair, stopLoss)} (${slNote})`,
        `TP1: ${roundTo(pair, takeProfit1)} (${tpNote}) · R:R ${riskReward[0]}`,
        ...(warnings.length > 0 ? warnings : []),
      ],
      zone: chosenZone,
      fibonacci: {
        ...fib,
        swingStart: roundTo(pair, fib.swingStart),
        swingEnd: roundTo(pair, fib.swingEnd),
        range: roundTo(pair, fib.range),
        ret_0_5: roundTo(pair, fib.ret_0_5),
        ret_0_618: roundTo(pair, fib.ret_0_618),
        ext_1_272: roundTo(pair, fib.ext_1_272),
        ext_1_618: roundTo(pair, fib.ext_1_618),
        ext_2_0: roundTo(pair, fib.ext_2_0),
        ext_2_618: roundTo(pair, fib.ext_2_618),
        tp1: roundTo(pair, takeProfit1),
        tp2: roundTo(pair, takeProfit1),
        tp3: roundTo(pair, takeProfit1),
        tp4: roundTo(pair, takeProfit1),
      },
      setupStatus: "ready",
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: slBasis,
        slBasis,
        entryLevel,
        zoneSource,
        tpSources: [tpBasis, tpBasis, tpBasis, tpBasis],
        directionSource,
        d1Trend,
        h4Trend,
        h1Trend,
        m15Aligned,
        usdRole,
        usdStrength,
        usdAligned,
        biasOverride,
        pocAligned,
        volumeProfile: vp,
        sniperMode: mode,
        gates,
        candleConfirmation: {
          tf: confirmationTf,
          confirmed: confirmation.confirmed,
          strong: confirmation.strong,
          type: confirmation.type,
        },
        smc: {
          structureM5: structureSummaryM5,
          structureM15: structureSummaryM15,
          premiumDiscount: pdAny,
          liquidityPoolTarget: gates.liquidityPoolTarget,
          vpSummary,
        },
        newSystem: {
          correctSideLimit: true,
          slBehindLiquidity: slBasis === "m15-liquidity",
          tpAtNextLiquidity: tpBasis !== "atr-fallback",
          weakFallback: confidence === "WEAK",
        },
      },
    },
    reason: `MTF Sniper (${mode}): ${direction.toUpperCase()} (${directionSource}) · ${signalLabel} @ ${roundTo(pair, entryFinal)} · score=${score} · ${confidence}${usdStrength ? ` · USD ${usdStrength.bias}` : ""}.`,
    notes: warnings,
  };
}