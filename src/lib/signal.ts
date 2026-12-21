// src/lib/signal.ts
// Pure Price Action + SMC Multi-Timeframe Engine
// - Bias: 4H structure
// - Context / POI: 15m structure, FVG, OB, Liquidity
// - Execution / Trigger: 5m Liquidity Sweep + Market Structure Shift (MSS/BOS)
// - Entry is ALWAYS near live 5m price action (within ~0.35-0.5x ATR(5m)), never floating in far zones
// - SL: behind the 5m swept swing extreme +/- 0.2x ATR(5m)
// - TP1: next opposing 5m swing/liquidity (real price action)
// - TP2: next opposing 15m swing/liquidity
// - TP3 & TP4: 4H opposing swing / liquidity extension
// - Order type: BUY/SELL STOP (breakout) or BUY/SELL LIMIT (micro-pullback) based on side of live price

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
  h1OrderBlocks?: any[];
  h4OrderBlocks?: any[];
  d1OrderBlocks?: any[];
  h1Fvgs?: any[];
  h4Fvgs?: any[];
  d1Fvgs?: any[];
  h1LiquiditySweeps?: any[];
  h4LiquiditySweeps?: any[];
  d1LiquiditySweeps?: any[];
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

// ===== SMC 5M SWEEP + MSS DETECTOR =========================================

interface SweepMSSResult {
  found: boolean;
  entry: number | null;
  stopLoss: number | null;
  sweptExtreme: number | null;
  sweptLevel: number | null;
  sweptKind: "low" | "high" | null;
  mssLevel: number | null;
  mssCandleIndex: number | null;
  notes: string[];
}

function detectSweepAndMSS(
  m5: Candle[],
  direction: SignalDirection,
  atr5: number,
  currentPrice: number,
): SweepMSSResult {
  const empty: SweepMSSResult = {
    found: false,
    entry: null,
    stopLoss: null,
    sweptExtreme: null,
    sweptLevel: null,
    sweptKind: null,
    mssLevel: null,
    mssCandleIndex: null,
    notes: [],
  };
  if (!m5 || m5.length < 20 || !Number.isFinite(atr5) || atr5 <= 0) return empty;

  // Look at last 25 M5 candles for the trigger
  const windowStart = Math.max(0, m5.length - 25);
  const slice = m5.slice(windowStart);
  const swings = detectSwingPoints(slice, 2);
  if (!swings.length) return empty;

  // Step 1: Find a recent swing in the opposite direction of our trade that got swept
  const oppositeKind = direction === "long" ? "low" : "high";
  const oppSwings = swings
    .filter((s) => s.kind === oppositeKind)
    .sort((a, b) => b.index - a.index);

  if (!oppSwings.length) return empty;

  let sweepCandleIdx: number | null = null;
  let sweptExtreme: number | null = null;
  let sweptLevel: number | null = null;

  for (const sw of oppSwings) {
    const swIdx = windowStart + sw.index;
    // Must be at least 2 candles before the end
    if (swIdx >= m5.length - 2) continue;
    const level = sw.price;

    for (let i = swIdx + 1; i < m5.length; i++) {
      const c = m5[i];
      if (direction === "long") {
        // Swept low: wick below swing low, but closed back above it
        if (c.low < level && c.close > level) {
          sweepCandleIdx = i;
          sweptExtreme = Math.min(c.low, ...m5.slice(swIdx, i + 1).map((x) => x.low));
          sweptLevel = level;
          break;
        }
      } else {
        // Swept high: wick above swing high, closed back below it
        if (c.high > level && c.close < level) {
          sweepCandleIdx = i;
          sweptExtreme = Math.max(c.high, ...m5.slice(swIdx, i + 1).map((x) => x.high));
          sweptLevel = level;
          break;
        }
      }
    }
    if (sweepCandleIdx != null) break;
  }

  if (sweepCandleIdx == null || sweptExtreme == null || sweptLevel == null) {
    return empty;
  }

  // Step 2: Find MSS / BOS level — a minor opposing swing formed BEFORE or AT the sweep
  const mssKind = direction === "long" ? "high" : "low";
  const mssSwings = swings
    .filter((s) => s.kind === mssKind)
    .map((s) => ({ ...s, absIdx: windowStart + s.index }))
    .filter((s) => s.absIdx <= sweepCandleIdx!)
    .sort((a, b) => b.absIdx - a.absIdx);

  if (!mssSwings.length) return empty;

  // Use the nearest swing high/low formed before the sweep as MSS level
  const mssTarget = mssSwings[0];
  const mssLevel = mssTarget.price;

  // Step 3: Require a close beyond the MSS level AFTER the sweep candle
  let mssCandleIdx: number | null = null;
  for (let i = sweepCandleIdx + 1; i < m5.length; i++) {
    const c = m5[i];
    if (direction === "long" && c.close > mssLevel) {
      mssCandleIdx = i;
      break;
    }
    if (direction === "short" && c.close < mssLevel) {
      mssCandleIdx = i;
      break;
    }
  }

  if (mssCandleIdx == null) {
    // No close beyond MSS yet — check if the sweep candle itself closed with strong rejection
    // and the very last candle is pushing in direction
    const last = m5[m5.length - 1];
    const sweepC = m5[sweepCandleIdx];
    const rejection =
      direction === "long"
        ? last.close > sweepC.close && last.close > sweptLevel
        : last.close < sweepC.close && last.close < sweptLevel;
    if (!rejection) return empty;
    mssCandleIdx = m5.length - 1;
  }

  const mssClose = m5[mssCandleIdx].close;
  const lastCandle = m5[m5.length - 1];

  // Step 4: Entry must stay very close to current price (max 0.45x ATR5 away)
  // If price already moved too far past MSS, entry = current price (market/stop entry close by)
  const maxDist = atr5 * 0.45;
  let entry: number;

  if (direction === "long") {
    // Prefer pulling slightly below current price for BUY LIMIT if price is just above MSS
    const pullback = Math.min(currentPrice, Math.max(mssClose, currentPrice - atr5 * 0.15));
    entry = Math.abs(currentPrice - mssClose) <= maxDist ? pullback : currentPrice;
    // Ensure entry is not too far from current price
    if (currentPrice - entry > maxDist) entry = currentPrice - maxDist * 0.5;
  } else {
    const pullback = Math.max(currentPrice, Math.min(mssClose, currentPrice + atr5 * 0.15));
    entry = Math.abs(currentPrice - mssClose) <= maxDist ? pullback : currentPrice;
    if (entry - currentPrice > maxDist) entry = currentPrice + maxDist * 0.5;
  }

  // Step 5: Stop loss behind swept extreme + 0.2x ATR5 buffer
  const slBuffer = Math.max(atr5 * 0.2, pipSize("EUR/USD") * 2);
  const stopLoss =
    direction === "long" ? sweptExtreme - slBuffer : sweptExtreme + slBuffer;

  return {
    found: true,
    entry,
    stopLoss,
    sweptExtreme,
    sweptLevel,
    sweptKind: direction === "long" ? "low" : "high",
    mssLevel,
    mssCandleIndex: mssCandleIdx,
    notes: [
      `5m SMC: swept ${direction === "long" ? "low" : "high"} @ ${roundTo("EUR/USD", sweptLevel)} → extreme ${roundTo("EUR/USD", sweptExtreme)} → MSS close @ ${roundTo("EUR/USD", mssClose)}`,
    ],
  };
}

// ===== LIVE PRICE-ACTION FALLBACK (ALWAYS CLOSE TO PRICE) ==================

function buildNearbyEntry(
  m5: Candle[],
  direction: SignalDirection,
  currentPrice: number,
  atr5: number,
): { entry: number; stopLoss: number; note: string } {
  const last = m5[m5.length - 1];
  const prev = m5[m5.length - 2] ?? last;

  // Use the most recent 5m candle range as micro structure
  const microLow = Math.min(last.low, prev.low);
  const microHigh = Math.max(last.high, prev.high);

  if (direction === "long") {
    // Entry slightly below current price (micro pullback), SL under micro low
    const entry = currentPrice - atr5 * 0.15;
    const sl = Math.min(microLow, entry) - atr5 * 0.25;
    return {
      entry,
      stopLoss: sl,
      note: "5m live PA micro-pullback (no full sweep+MSS yet)",
    };
  } else {
    const entry = currentPrice + atr5 * 0.15;
    const sl = Math.max(microHigh, entry) + atr5 * 0.25;
    return {
      entry,
      stopLoss: sl,
      note: "5m live PA micro-rally (no full sweep+MSS yet)",
    };
  }
}

// ===== TARGET FINDERS (REAL PRICE ACTION SWINGS) ===========================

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
  let directionSource: "H4" | "usd-strength" | "M15" | "M5-momentum";

  const h4Dir = directionFromTrend(h4Trend);
  const m15Trend = m15.length
    ? String((mtf?.m15Structure ?? detectMarketStructure(m15)).trend ?? "neutral")
    : "neutral";
  const m15Dir = directionFromTrend(m15Trend);

  if (h4Dir) {
    direction = h4Dir;
    directionSource = "H4";
  } else if (m15Dir) {
    direction = m15Dir;
    directionSource = "M15";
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

  // -------- ENTRY & SL: 5m SMC Sweep+MSS first, then nearby PA fallback --------
  const sweepMSS = m5.length
    ? detectSweepAndMSS(m5, direction, atr5 || refAtr, currentPrice)
    : null;

  let entryE: number;
  let stopLossE: number;
  let entryLevel: "sweep-mss" | "pa-micro" = "pa-micro";
  let slBasis: "swept-extreme" | "micro-structure" = "micro-structure";
  const warnings: string[] = [];

  if (sweepMSS && sweepMSS.found && sweepMSS.entry != null && sweepMSS.stopLoss != null) {
    entryE = sweepMSS.entry;
    stopLossE = sweepMSS.stopLoss;
    entryLevel = "sweep-mss";
    slBasis = "swept-extreme";
  } else {
    // Pure live price action nearby entry (NEVER a far zone)
    const nearby = buildNearbyEntry(m5.length ? m5 : m15, direction, currentPrice, atr5 || refAtr);
    entryE = nearby.entry;
    stopLossE = nearby.stopLoss;
    entryLevel = "pa-micro";
    slBasis = "micro-structure";
    warnings.push(`ℹ️ ${nearby.note}`);
  }

  // -------- SL sanity / floor --------
  const slFloor = (atr5 || refAtr) * 0.35;
  if (Math.abs(entryE - stopLossE) < slFloor) {
    stopLossE = direction === "long" ? entryE - slFloor : entryE + slFloor;
    warnings.push("⚠️ SL widened to 0.35×ATR(5m) floor");
  }

  if (
    (direction === "long" && stopLossE >= entryE) ||
    (direction === "short" && stopLossE <= entryE)
  ) {
    stopLossE = direction === "long" ? entryE - slFloor : entryE + slFloor;
    slBasis = "micro-structure";
  }

  // -------- ORDER TYPE: LIMIT if pullback side, STOP if breakout side --------
  let orderType: OrderType;
  let signalLabel: SignalLabel;

  // Force entry to sit on the correct side & very close to price:
  // For LIMIT (pullback): long entry slightly below current price, short slightly above.
  // For STOP (breakout): long entry slightly above current price, short slightly below.
  // We prefer LIMIT micro-pullback when entry is already on pullback side, otherwise STOP.
  if (isLimitSideCorrect(direction, entryE, currentPrice)) {
    orderType = "limit";
    signalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  } else if (isStopSideCorrect(direction, entryE, currentPrice)) {
    orderType = "stop";
    signalLabel = direction === "long" ? "BUY STOP" : "SELL STOP";
  } else {
    // fallback: nudge entry to pullback side at 0.1x ATR
    entryE =
      direction === "long" ? currentPrice - refAtr * 0.1 : currentPrice + refAtr * 0.1;
    orderType = "limit";
    signalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  }

  // -------- TPs: real price action swings, closest first --------
  const risk = Math.abs(entryE - stopLossE);
  const dirSign = direction === "long" ? 1 : -1;
  const minTp = Math.max((atr5 || refAtr) * 0.35, risk * 0.6);

  // TP1: nearest opposing 5m swing (or pool)
  let tp1 = findNextOpposingSwing(m5, direction, entryE, minTp);
  if (tp1 == null) tp1 = findNextOpposingSwing(m15, direction, entryE, minTp);
  if (tp1 == null) tp1 = entryE + dirSign * risk * 1.5;

  // TP2: nearest 15m opposing swing beyond TP1
  const tp2Min = Math.max(Math.abs(tp1 - entryE) * 1.2, risk * 1.2);
  let tp2 = findNextOpposingSwing(m15, direction, entryE, tp2Min);
  if (tp2 == null) tp2 = entryE + dirSign * risk * 2.5;

  // TP3: 4H opposing swing beyond TP2
  const tp3Min = Math.max(Math.abs(tp2 - entryE) * 1.2, risk * 2.0);
  let tp3 = findNextOpposingSwing(h4, direction, entryE, tp3Min);
  if (tp3 == null) tp3 = entryE + dirSign * risk * 4.0;

  // TP4: extended 4H swing or 6R
  let tp4 = findNextOpposingSwing(h4, direction, entryE, Math.abs(tp3 - entryE) * 1.15);
  if (tp4 == null) tp4 = entryE + dirSign * risk * 6.0;

  const toPips = (p: number) => Math.round(Math.abs(p - entryE) / pipSize(pair));
  const riskPips = Math.max(1, Math.round(risk / pipSize(pair)));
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

  // -------- SCORING & CONFIDENCE --------
  const session = getSession();
  const sessionGood =
    session === "london" || session === "ny" || session === "overlap";

  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  const usdAligned =
    !usdRole || !usdStrength
      ? true
      : usdDirection != null && usdDirection === direction;

  let score = 55;
  if (directionSource === "H4") score += 15;
  if (m15Aligned) score += 15;
  if (usdAligned) score += 5;
  if (entryLevel === "sweep-mss") score += 15;
  if (slBasis === "swept-extreme") score += 10;
  if (sessionGood) score += 5;
  if (entryLevel === "pa-micro") score -= 10;

  score = Math.max(0, Math.min(100, score));

  let confidence: Confidence;
  if (entryLevel === "sweep-mss" && m15Aligned) confidence = "HIGH";
  else if (entryLevel === "sweep-mss" || m15Aligned) confidence = "MEDIUM";
  else confidence = "WEAK";

  if (confidence === "WEAK") {
    warnings.push("⚠️ WEAK — no 5m sweep+MSS yet, using live 5m price-action micro-entry");
  }
  if (directionSource !== "H4") {
    warnings.push(`ℹ️ Bias source: ${directionSource}`);
  }

  const entryNote =
    entryLevel === "sweep-mss"
      ? "5m SMC sweep + MSS close (right at live structure)"
      : "5m live price action micro-entry (close to current candle)";

  const slNote =
    slBasis === "swept-extreme"
      ? "5m swept extreme ± 0.2×ATR(5m)"
      : "5m micro swing ± 0.25×ATR(5m)";

  const fib = buildTrendFibonacci(
    m5.length ? m5 : m15,
    direction,
    entryE,
    stopLossE,
  );
  fib.tp1 = tp1;
  fib.tp2 = tp2;
  fib.tp3 = tp3;
  fib.tp4 = tp4;

  const lastTimeCandle = m5.length
    ? m5[m5.length - 1]
    : input.candles[input.candles.length - 1];

  // Build a live micro POI box near entry for the chart
  const microZoneHalf = (atr5 || refAtr) * 0.35;
  const microZone: SupplyDemandZone = {
    type: direction === "long" ? "demand" : "supply",
    top: entryE + (direction === "long" ? microZoneHalf * 0.4 : microZoneHalf),
    bottom: entryE - (direction === "long" ? microZoneHalf : microZoneHalf * 0.4),
    index: 0,
    formedAt: lastTimeCandle.time,
    swingHigh: entryE + microZoneHalf,
    swingLow: entryE - microZoneHalf,
    distanceToPrice: 0,
    atZone: true,
  } as SupplyDemandZone;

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
      zone: microZone,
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
        zoneSource: "micro-live",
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
              sweptLevel: sweepMSS.sweptLevel,
              sweptKind: sweepMSS.sweptKind,
              mssLevel: sweepMSS.mssLevel,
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
    reason: `SMC PA MTF: 4H ${h4Trend.toUpperCase()} → ${direction.toUpperCase()} · ${signalLabel} @ ${roundTo(pair, entryE)} · ${entryLevel} · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}