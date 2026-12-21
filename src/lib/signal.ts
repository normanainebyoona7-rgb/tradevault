// src/lib/signal.ts
// SMC + price-action + MTF signal engine — 4H bias / 15m setup / 5m trigger
// - Direction from 4H structure (USD strength as tie-breaker only)
// - Setup zones/FVG/OB read from 15m
// - Entry trigger: 5m liquidity sweep + market structure shift (MSS)
//   → entry at MSS close (close to price), SL at swept extreme ± 0.3×ATR(5m)
// - Fallback: 15m zone edge closest to price (never midpoint far away)
// - TPs at next opposing liquidity: TP1 = 5m swing, TP2 = 15m swing, TP3/TP4 = 4H swing
// - Order type chosen by side: LIMIT (pullback) or STOP (breakout)
// - Always returns a signal when candles exist (WEAK fallback if nothing structural)

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP";
export type OrderType = "limit" | "stop";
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
  m5Candles?: Candle[];
  m15Overlays?: Overlays;
  m5Overlays?: Overlays;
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
  if (bias === "usd-strong") return role === "quote" ? "short" : "long";
  return role === "quote" ? "long" : "short";
}

function directionFromTrend(trend: string): SignalDirection | null {
  if (trend === "bullish") return "long";
  if (trend === "bearish") return "short";
  return null;
}

function isLimitSideCorrect(
  direction: SignalDirection,
  entry: number,
  currentPrice: number,
): boolean {
  if (!Number.isFinite(entry) || !Number.isFinite(currentPrice)) return false;
  return direction === "long" ? entry < currentPrice : entry > currentPrice;
}

function isStopSideCorrect(
  direction: SignalDirection,
  entry: number,
  currentPrice: number,
): boolean {
  if (!Number.isFinite(entry) || !Number.isFinite(currentPrice)) return false;
  return direction === "long" ? entry > currentPrice : entry < currentPrice;
}

// ===== M5 SWEEP + MSS DETECTOR =============================================

interface SweepMSSResult {
  found: boolean;
  entry: number | null;
  stopLoss: number | null;
  sweptExtreme: number | null;
  sweptKind: "low" | "high" | null;
  mssCandleIndex: number | null;
  notes: string[];
}

function detectSweepAndMSS(
  m5: Candle[],
  direction: SignalDirection,
  atr5: number,
): SweepMSSResult {
  const empty: SweepMSSResult = {
    found: false,
    entry: null,
    stopLoss: null,
    sweptExtreme: null,
    sweptKind: null,
    mssCandleIndex: null,
    notes: [],
  };
  if (!m5 || m5.length < 25 || !Number.isFinite(atr5) || atr5 <= 0) return empty;

  const swings = detectSwingPoints(m5.slice(-40), 2);
  if (!swings.length) return empty;

  const oppositeKind = direction === "long" ? "low" : "high";
  const oppositeSwing = swings
    .filter((s) => s.kind === oppositeKind)
    .sort((a, b) => b.index - a.index)
    .find((s) => m5.length - s.index <= 40);

  if (!oppositeSwing) return empty;

  const swingPrice = oppositeSwing.price;
  const swingIndexInM5 = m5.length - 40 + oppositeSwing.index;
  const fromIndex = Math.max(0, swingIndexInM5);

  let sweepCandleIdx: number | null = null;
  let sweptExtreme: number | null = null;

  for (let i = fromIndex + 1; i < m5.length; i++) {
    const c = m5[i];
    if (direction === "long") {
      if (c.low < swingPrice && c.close > swingPrice) {
        sweepCandleIdx = i;
        sweptExtreme = c.low;
        break;
      }
    } else {
      if (c.high > swingPrice && c.close < swingPrice) {
        sweepCandleIdx = i;
        sweptExtreme = c.high;
        break;
      }
    }
  }

  if (sweepCandleIdx == null || sweptExtreme == null) return empty;

  const mssKind = direction === "long" ? "high" : "low";
  const mssSwing = swings
    .filter((s) => s.kind === mssKind)
    .sort((a, b) => b.index - a.index)
    .find((s) => {
      const idx = m5.length - 40 + s.index;
      return idx > sweepCandleIdx! - 2;
    });

  if (!mssSwing) return empty;

  let mssCandleIdx: number | null = null;
  for (let i = sweepCandleIdx + 1; i < m5.length; i++) {
    const c = m5[i];
    if (direction === "long" && c.close > mssSwing.price) {
      mssCandleIdx = i;
      break;
    }
    if (direction === "short" && c.close < mssSwing.price) {
      mssCandleIdx = i;
      break;
    }
  }

  if (mssCandleIdx == null) return empty;

  const mssCandle = m5[mssCandleIdx];
  const lastCandle = m5[m5.length - 1];
  const mssClose = mssCandle.close;

  let entry: number;
  if (direction === "long") {
    entry = Math.min(mssClose, lastCandle.close);
    if (lastCandle.close - mssClose > atr5 * 0.5) entry = lastCandle.close;
  } else {
    entry = Math.max(mssClose, lastCandle.close);
    if (mssClose - lastCandle.close > atr5 * 0.5) entry = lastCandle.close;
  }

  const slBuffer = atr5 * 0.3;
  const stopLoss =
    direction === "long" ? sweptExtreme - slBuffer : sweptExtreme + slBuffer;

  return {
    found: true,
    entry,
    stopLoss,
    sweptExtreme,
    sweptKind: direction === "long" ? "low" : "high",
    mssCandleIndex: mssCandleIdx,
    notes: [
      `5m sweep + MSS: swept ${direction === "long" ? "swing low" : "swing high"} @ ${swingPrice.toFixed(5)}, MSS close @ ${mssClose.toFixed(5)}, entry @ ${entry.toFixed(5)}`,
    ],
  };
}

// ===== NEXT LIQUIDITY TARGET ===============================================

function findNextOpposingSwing(
  candles: Candle[],
  direction: SignalDirection,
  entry: number,
  minDistance: number,
): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const wantKind = direction === "long" ? "high" : "low";
  const candidates = swings
    .filter((s) => s.kind === wantKind)
    .map((s) => s.price)
    .filter((p) =>
      direction === "long" ? p > entry + minDistance : p < entry - minDistance,
    )
    .sort((a, b) => Math.abs(a - entry) - Math.abs(b - entry));
  return candidates[0] ?? null;
}

function findNextLiquidityLevel(
  pools: any[],
  direction: SignalDirection,
  entry: number,
  minDistance: number,
): number | null {
  let best: number | null = null;
  for (const z of pools) {
    const p =
      typeof z.price === "number"
        ? z.price
        : typeof z.top === "number" && typeof z.bottom === "number"
          ? (z.top + z.bottom) / 2
          : null;
    if (p == null || !Number.isFinite(p)) continue;
    const ok =
      direction === "long" ? p > entry + minDistance : p < entry - minDistance;
    if (!ok) continue;
    if (best == null || Math.abs(p - entry) < Math.abs(best - entry)) best = p;
  }
  return best;
}

// ===== ZONE FALLBACK =======================================================

function zoneEntryClosestToPrice(
  zone: SupplyDemandZone,
  direction: SignalDirection,
  currentPrice: number,
  atr: number,
): { entry: number; level: "edge-near" | "mid" } {
  const isLong = direction === "long";
  const nearEdge = isLong ? zone.bottom : zone.top;
  const mid = (zone.top + zone.bottom) / 2;

  if (isLong) {
    if (mid < currentPrice && currentPrice - mid <= atr * 1.5) {
      return { entry: mid, level: "mid" };
    }
    return { entry: Math.min(nearEdge, currentPrice - atr * 0.15), level: "edge-near" };
  } else {
    if (mid > currentPrice && mid - currentPrice <= atr * 1.5) {
      return { entry: mid, level: "mid" };
    }
    return { entry: Math.max(nearEdge, currentPrice + atr * 0.15), level: "edge-near" };
  }
}

// ===== FIBONACCI (display-only) =============================================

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
      Math.max(...candles.slice(-40).map((c) => c.high), entry + Math.abs(entry - stopLoss) * 2);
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
      Math.min(...candles.slice(-40).map((c) => c.low), entry - Math.abs(entry - stopLoss) * 2);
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

  return {
    swingStart,
    swingEnd,
    range,
    direction,
    ret_0_5: swingEnd - dirSign * range * 0.5,
    ret_0_618: swingEnd - dirSign * range * 0.618,
    ext_1_272: swingStart + dirSign * range * 1.272,
    ext_1_618: swingStart + dirSign * range * 1.618,
    ext_2_0: swingStart + dirSign * range * 2.0,
    ext_2_618: swingStart + dirSign * range * 2.618,
    tp1: entry + dirSign * risk * 1.5,
    tp2: entry + dirSign * risk * 2.5,
    tp3: entry + dirSign * risk * 4.0,
    tp4: entry + dirSign * risk * 4.0,
  };
}

// ===== MAIN =================================================================

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const { currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  const m5 =
    input.m5Candles && input.m5Candles.length >= 20
      ? input.m5Candles
      : input.timeframe === "5m"
        ? input.candles
        : [];
  const m15 =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : input.timeframe === "15m"
        ? input.candles
        : [];
  const h4 = input.h4Candles && input.h4Candles.length >= 20 ? input.h4Candles : [];

  if (!m5.length && !m15.length) {
    return { setup: null, reason: "Not enough candles (need 5m or 15m).", notes: [] };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { setup: null, reason: "Current price is not valid.", notes: [] };
  }

  // -------- 4H BIAS --------
  let h4Trend = "neutral";
  if (h4.length) {
    h4Trend = String(
      (mtf?.h4Structure ?? detectMarketStructure(h4)).trend ?? "neutral",
    );
  }

  const usdStrength = mtf?.usdStrength ?? null;
  const usdRole = pairHasUsd(pair);
  const usdDirection = usdStrength
    ? directionFromUsdStrength(pair, usdStrength.bias)
    : null;

  let direction: SignalDirection;
  let directionSource: "H4" | "usd-strength" | "M5-momentum";

  const h4Dir = directionFromTrend(h4Trend);
  if (h4Dir) {
    direction = h4Dir;
    directionSource = "H4";
  } else if (usdDirection) {
    direction = usdDirection;
    directionSource = "usd-strength";
  } else {
    const ref = m5.length ? m5 : m15;
    const last = ref[ref.length - 1];
    direction = last.close >= last.open ? "long" : "short";
    directionSource = "M5-momentum";
  }

  // -------- ATRs --------
  const atr5 = m5.length ? calcATR(m5, 14) : 0;
  const atr15 = m15.length ? calcATR(m15, 14) : 0;
  const refAtr = atr5 || atr15 || calcATR(input.candles, 14);

  const sweepMSS = m5.length ? detectSweepAndMSS(m5, direction, atr5 || refAtr) : null;

  // -------- ENTRY + SL --------
  let entryFinal: number | null = null;
  let stopLoss: number | null = null;
  let entryLevel: "sweep-mss" | "zone-mid" | "zone-edge" | "synthetic" = "synthetic";
  let slBasis: "swept-extreme" | "zone-edge" | "atr-floor" = "atr-floor";
  let chosenZone: SupplyDemandZone | null = null;
  let zoneSource: "m15-zone" | "m15-fvg" | "m15-ob" | "m15-pool" | "synthetic" =
    "synthetic";
  const warnings: string[] = [];

  if (sweepMSS && sweepMSS.found && sweepMSS.entry != null && sweepMSS.stopLoss != null) {
    entryFinal = sweepMSS.entry;
    stopLoss = sweepMSS.stopLoss;
    entryLevel = "sweep-mss";
    slBasis = "swept-extreme";
  } else {
    const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];
    const wantType = direction === "long" ? "demand" : "supply";
    const filtered = m15Zones.filter((z) => z.type === wantType);
    const sorted = [...filtered].sort(
      (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    );

    for (const z of sorted) {
      const pick = zoneEntryClosestToPrice(z, direction, currentPrice, atr15 || refAtr);
      if (isLimitSideCorrect(direction, pick.entry, currentPrice)) {
        entryFinal = pick.entry;
        chosenZone = z;
        entryLevel = pick.level === "mid" ? "zone-mid" : "zone-edge";
        zoneSource = "m15-zone";
        break;
      }
    }

    if (entryFinal == null) {
      const fvgs: any[] =
        input.m15Overlays?.fvgs ?? (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [];
      for (const f of fvgs) {
        const top = Math.max(f.top ?? 0, f.bottom ?? 0);
        const bottom = Math.min(f.top ?? 0, f.bottom ?? 0);
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;
        const cand = direction === "long" ? top : bottom;
        if (isLimitSideCorrect(direction, cand, currentPrice)) {
          entryFinal = cand;
          entryLevel = "zone-edge";
          zoneSource = "m15-fvg";
          break;
        }
      }
    }

    if (entryFinal == null) {
      const obs: any[] =
        input.m15Overlays?.orderBlocks ??
        (input.overlays as any)?.orderBlocks ??
        mtf?.orderBlocks ??
        [];
      for (const o of obs) {
        const top = Math.max(o.top ?? 0, o.bottom ?? 0);
        const bottom = Math.min(o.top ?? 0, o.bottom ?? 0);
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;
        const cand = direction === "long" ? top : bottom;
        if (isLimitSideCorrect(direction, cand, currentPrice)) {
          entryFinal = cand;
          entryLevel = "zone-edge";
          zoneSource = "m15-ob";
          break;
        }
      }
    }

    if (entryFinal == null) {
      const pools: any[] = [
        ...((mtf as any)?.m15LiquidityZones ?? []),
        ...((input.overlays as any)?.liquidityZones ?? []),
      ];
      for (const z of pools) {
        const p =
          typeof z.price === "number"
            ? z.price
            : typeof z.top === "number" && typeof z.bottom === "number"
              ? (z.top + z.bottom) / 2
              : null;
        if (p == null || !Number.isFinite(p)) continue;
        if (isLimitSideCorrect(direction, p, currentPrice)) {
          entryFinal = p;
          entryLevel = "zone-edge";
          zoneSource = "m15-pool";
          break;
        }
      }
    }

    if (entryFinal == null) {
      entryFinal =
        direction === "long" ? currentPrice - refAtr * 0.5 : currentPrice + refAtr * 0.5;
      entryLevel = "synthetic";
      zoneSource = "synthetic";
    }

    const slBuffer = (atr15 || refAtr) * 0.5;
    const protectiveBoundary =
      direction === "long"
        ? chosenZone
          ? chosenZone.bottom
          : entryFinal
        : chosenZone
          ? chosenZone.top
          : entryFinal;
    stopLoss =
      direction === "long"
        ? protectiveBoundary - slBuffer
        : protectiveBoundary + slBuffer;
    slBasis = chosenZone ? "zone-edge" : "atr-floor";
  }

  if (!Number.isFinite(entryFinal as number) || !Number.isFinite(stopLoss as number)) {
    return { setup: null, reason: "Could not derive entry/SL.", notes: [] };
  }
  const entryE = entryFinal as number;
  let stopLossE = stopLoss as number;

  const slFloor = (atr5 || refAtr) * 0.75;
  if (Math.abs(entryE - stopLossE) < slFloor) {
    stopLossE = direction === "long" ? entryE - slFloor : entryE + slFloor;
    if (slBasis === "swept-extreme") {
      warnings.push("⚠️ SL widened to 0.75×ATR(5m) floor — swept extreme too close");
    }
  }

  if (
    (direction === "long" && stopLossE >= entryE) ||
    (direction === "short" && stopLossE <= entryE)
  ) {
    stopLossE = direction === "long" ? entryE - slFloor : entryE + slFloor;
    slBasis = "atr-floor";
  }

  // -------- ORDER TYPE --------
  let orderType: OrderType;
  let signalLabel: SignalLabel;
  if (isLimitSideCorrect(direction, entryE, currentPrice)) {
    orderType = "limit";
    signalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  } else if (isStopSideCorrect(direction, entryE, currentPrice)) {
    orderType = "stop";
    signalLabel = direction === "long" ? "BUY STOP" : "SELL STOP";
  } else {
    return {
      setup: null,
      reason: "Entry is neither a valid limit nor a valid stop side.",
      notes: warnings,
    };
  }

  // -------- TPs: next opposing liquidity (structure-based) --------
  const risk = Math.abs(entryE - stopLossE);
  const dirSign = direction === "long" ? 1 : -1;
  const minTp = (atr5 || refAtr) * 0.5;

  let tp1 = findNextOpposingSwing(m5, direction, entryE, minTp);
  if (tp1 == null) tp1 = findNextOpposingSwing(m15, direction, entryE, minTp);
  if (tp1 == null) tp1 = entryE + dirSign * risk * 1.5;

  const poolsM15: any[] = [
    ...((mtf as any)?.m15LiquidityZones ?? []),
    ...((input.overlays as any)?.liquidityZones ?? []),
  ];
  let tp2 = findNextOpposingSwing(m15, direction, entryE, Math.abs(tp1 - entryE));
  if (tp2 == null) tp2 = findNextLiquidityLevel(poolsM15, direction, entryE, Math.abs(tp1 - entryE));
  if (tp2 == null) tp2 = entryE + dirSign * risk * 2.5;

  let tp3 = findNextOpposingSwing(h4, direction, entryE, Math.abs(tp2 - entryE));
  if (tp3 == null) tp3 = entryE + dirSign * risk * 4.0;

  let tp4 = tp3;
  if (h4.length >= 30) {
    const larger = findNextOpposingSwing(h4, direction, entryE, Math.abs(tp3 - entryE));
    if (larger != null) tp4 = larger;
  }

  const toPips = (p: number) => Math.round(Math.abs(p - entryE) / pipSize(pair));
  const riskPips = Math.round(risk / pipSize(pair));
  const rewardPips: [number, number, number, number] = [
    toPips(tp1),
    toPips(tp2),
    toPips(tp3),
    toPips(tp4),
  ];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[1]),
    rr(rewardPips[2]),
    rr(rewardPips[3]),
  ];

  // -------- CONFIRMATION + SCORING --------
  const session = getSession();
  const sessionGood =
    session === "london" || session === "ny" || session === "overlap";

  const m15Trend = m15.length
    ? String((mtf?.m15Structure ?? detectMarketStructure(m15)).trend ?? "neutral")
    : "neutral";
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  const usdAligned =
    !usdRole || !usdStrength
      ? true
      : usdDirection != null && usdDirection === direction;

  let score = 50;
  if (directionSource === "H4") score += 15;
  if (m15Aligned) score += 15;
  if (usdAligned) score += 5;
  if (entryLevel === "sweep-mss") score += 20;
  if (slBasis === "swept-extreme") score += 10;
  if (sessionGood) score += 5;
  if (entryLevel === "zone-edge") score += 5;
  if (entryLevel === "zone-mid") score += 3;
  if (entryLevel === "synthetic") score -= 20;

  score = Math.max(0, Math.min(100, score));

  let confidence: Confidence;
  if (entryLevel === "sweep-mss" && m15Aligned) confidence = "HIGH";
  else if (entryLevel === "sweep-mss" || entryLevel === "zone-edge" || entryLevel === "zone-mid")
    confidence = "MEDIUM";
  else confidence = "WEAK";

  if (confidence === "WEAK") {
    warnings.push(
      "⚠️ WEAK — no structural trigger (no M5 sweep+MSS, no valid 15m zone close to price)",
    );
  }
  if (directionSource !== "H4") {
    warnings.push(`ℹ️ Direction from ${directionSource}, not 4H`);
  }

  const entryNote =
    entryLevel === "sweep-mss"
      ? "5m liquidity sweep + MSS close (entry right at structure)"
      : entryLevel === "zone-mid"
        ? "15m zone midpoint (close to price)"
        : entryLevel === "zone-edge"
          ? `15m ${zoneSource.replace("m15-", "").toUpperCase()} edge closest to price`
          : `⚠️ synthetic ${direction === "long" ? "pullback" : "rally"} 0.5×ATR — no structural trigger`;

  const slNote =
    slBasis === "swept-extreme"
      ? "swept 5m swing extreme ± 0.3×ATR(5m)"
      : slBasis === "zone-edge"
        ? "15m zone opposite edge + 0.5×ATR(15m)"
        : "0.75×ATR(5m) floor";

  const fib = buildTrendFibonacci(
    m15.length ? m15 : input.candles,
    direction,
    entryE,
    stopLossE,
  );
  fib.tp1 = tp1;
  fib.tp2 = tp2;
  fib.tp3 = tp3;
  fib.tp4 = tp4;

  const lastTimeCandle = m5.length ? m5[m5.length - 1] : input.candles[input.candles.length - 1];

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastTimeCandle.time,
      direction,
      orderType,
      signalLabel,
      entry: roundTo(pair, entryE),
      stopLoss: roundTo(pair, stopLossE),
      takeProfit1: roundTo(pair, tp1),
      takeProfit2: roundTo(pair, tp2),
      takeProfit3: roundTo(pair, tp3),
      takeProfit4: roundTo(pair, tp4),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `Bias: 4H ${h4Trend.toUpperCase()} (${directionSource}) · M15 ${m15Trend.toUpperCase()}${m15Aligned ? " ✓" : " ✗"} · Session ${session}${sessionGood ? " ✓" : " ✗"}`,
        `Entry: ${roundTo(pair, entryE)} · ${signalLabel} · ${entryNote}`,
        ...(sweepMSS?.notes ?? []),
        `SL: ${roundTo(pair, stopLossE)} (${slNote})`,
        `TP1: ${roundTo(pair, tp1)} (${riskReward[0]}) · TP2: ${roundTo(pair, tp2)} (${riskReward[1]}) · TP3: ${roundTo(pair, tp3)} (${riskReward[2]}) · TP4: ${roundTo(pair, tp4)} (${riskReward[3]})`,
        ...warnings,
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
        tp1: roundTo(pair, tp1),
        tp2: roundTo(pair, tp2),
        tp3: roundTo(pair, tp3),
        tp4: roundTo(pair, tp4),
      },
      setupStatus: "ready",
      institutional: {
        analysisTimeframe: "4H",
        setupTimeframe: "15m",
        entryTimeframe: "5m",
        entryLevel,
        zoneSource,
        slBasis,
        directionSource,
        h4Trend,
        m15Trend,
        m15Aligned,
        usdAligned,
        sniperMode: mode,
        sweepMSS: sweepMSS
          ? {
              found: sweepMSS.found,
              sweptExtreme: sweepMSS.sweptExtreme,
              sweptKind: sweepMSS.sweptKind,
              mssCandleIndex: sweepMSS.mssCandleIndex,
            }
          : null,
        tpSources: ["5m-swing", "15m-swing", "4H-swing", "4H-swing-extended"],
        confidenceFactors: {
          h4Bias: directionSource === "H4",
          m15Aligned,
          sweepMSS: entryLevel === "sweep-mss",
          slBehindLiquidity: slBasis === "swept-extreme",
          sessionGood,
        },
      },
    },
    reason: `SMC MTF: 4H ${h4Trend.toUpperCase()} → ${direction.toUpperCase()} · ${signalLabel} @ ${roundTo(pair, entryE)} · ${entryLevel} · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}