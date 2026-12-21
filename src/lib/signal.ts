// src/lib/signal.ts
// Pair-aware PA + SMC MTF engine (4H bias / 15m setup / 5m trigger)
//
// SL logic (corrected):
// - BUY:  anchor = LOWEST low among the last 5 closed candles of the chosen TF
//                 that is BELOW entry.  SL = anchor − buffer
// - SELL: anchor = HIGHEST high among the last 5 closed candles of the chosen TF
//                 that is ABOVE entry.  SL = anchor + buffer
// - If no valid anchor exists on the correct side (very rare — only when all 5
//   candles are on the wrong side of entry) → escalate M15 → M30 → H1.
// - Impulse filter: if the largest candle is >40% of the 5c total range, prefer
//   the second-largest candle's extreme for the anchor (so SL sits behind pullback
//   structure, not behind a spike). Still must be on the correct side.
// - Buffer  = max(1.0 × ATR(chosen TF), pair abs buffer)
// - 5m sweep extreme is a secondary anchor; wider of (adaptive, sweep) wins
// - Floor   = max(1.0×ATR5, pair floor abs)   – never closer than this
// - Cap     = max(2.5×ATR_tf, 3×ATR5)         – never wider than this
//
// TPs: Fib extensions on the last 15m impulse leg
// TP1 = 1.272 · TP2 = 1.618 · TP3 = 2.618 · TP4 = 4.236
//
// Asset-class aware: FX / JPY / Gold / Silver / Oil / Index / Crypto

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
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
  ext_4_236: number;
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
  m30Structure?: any;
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
  m30Candles?: Candle[];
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

// ===== PAIR / ASSET CLASS CONFIG ===========================================

type AssetClass =
  | "fx"
  | "jpy"
  | "gold"
  | "silver"
  | "oil"
  | "index"
  | "crypto"
  | "unknown";

interface PairSpec {
  cls: AssetClass;
  pipSize: number;
  decimals: number;
  slFloorAtrMul: number;
  slFloorAbs: number;
  slBufferAtrMul: number;
  slBufferAbs: number;
  slCapAtrTfMul: number;
  slCapAtr5Mul: number;
  maxEntryAtrMul: number;
  maxEntryAbs: number;
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (p.includes("XAU")) {
    return {
      cls: "gold",
      pipSize: 0.1,
      decimals: 2,
      slFloorAtrMul: 1.0,
      slFloorAbs: 4.0,
      slBufferAtrMul: 1.0,
      slBufferAbs: 2.5,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 1.5,
    };
  }

  if (p.includes("XAG")) {
    return {
      cls: "silver",
      pipSize: 0.01,
      decimals: 3,
      slFloorAtrMul: 0.8,
      slFloorAbs: 0.15,
      slBufferAtrMul: 1.0,
      slBufferAbs: 0.10,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.20,
    };
  }

  if (
    p.includes("USOIL") ||
    p.includes("UKOIL") ||
    p.includes("WTI") ||
    p.includes("BRENT")
  ) {
    return {
      cls: "oil",
      pipSize: 0.01,
      decimals: 2,
      slFloorAtrMul: 0.8,
      slFloorAbs: 0.15,
      slBufferAtrMul: 1.0,
      slBufferAbs: 0.10,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.20,
    };
  }

  if (
    p.includes("US30") ||
    p.includes("NAS100") ||
    p.includes("SPX500") ||
    p.includes("GER40") ||
    p.includes("UK100") ||
    p.includes("JP225") ||
    p.includes("US500") ||
    p.includes("USTEC")
  ) {
    return {
      cls: "index",
      pipSize: 1,
      decimals: 2,
      slFloorAtrMul: 0.8,
      slFloorAbs: 30,
      slBufferAtrMul: 1.0,
      slBufferAbs: 20,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 50,
    };
  }

  if (p.includes("BTC") || p.includes("ETH")) {
    return {
      cls: "crypto",
      pipSize: 1,
      decimals: 2,
      slFloorAtrMul: 0.8,
      slFloorAbs: 80,
      slBufferAtrMul: 1.0,
      slBufferAbs: 50,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 100,
    };
  }

  if (p.includes("JPY")) {
    return {
      cls: "jpy",
      pipSize: 0.01,
      decimals: 3,
      slFloorAtrMul: 0.35,
      slFloorAbs: 0.02,
      slBufferAtrMul: 1.0,
      slBufferAbs: 0.015,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.20,
    };
  }

  if (
    p.length === 6 &&
    !/[0-9]/.test(p) &&
    p !== "XAUUSD" &&
    p !== "XAGUSD"
  ) {
    return {
      cls: "fx",
      pipSize: 0.0001,
      decimals: 5,
      slFloorAtrMul: 0.35,
      slFloorAbs: 0.0002,
      slBufferAtrMul: 1.0,
      slBufferAbs: 0.00015,
      slCapAtrTfMul: 2.5,
      slCapAtr5Mul: 3.0,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.0020,
    };
  }

  return {
    cls: "unknown",
    pipSize: 0.0001,
    decimals: 5,
    slFloorAtrMul: 0.35,
    slFloorAbs: 0.0002,
    slBufferAtrMul: 1.0,
    slBufferAbs: 0.00015,
    slCapAtrTfMul: 2.5,
    slCapAtr5Mul: 3.0,
    maxEntryAtrMul: 0.45,
    maxEntryAbs: 0.0020,
  };
}

function roundToPair(spec: PairSpec, v: number): number {
  return Number(v.toFixed(spec.decimals));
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

// ===== ADAPTIVE 5-CANDLE LOOKBACK SL =======================================

interface TfLookback {
  tf: "M15" | "M30" | "H1";
  extreme: number | null;
  atr: number;
  buffer: number;
  candidate: number | null;
  distance: number;
  passesChopTest: boolean;
  available: boolean;
  impulseExcluded: boolean;
  impulseRatio: number;
  rawExtreme: number | null;
  validAnchor: boolean;
}

function computeTfLookback(
  candles: Candle[],
  tf: "M15" | "M30" | "H1",
  direction: SignalDirection,
  entry: number,
  spec: PairSpec,
): TfLookback {
  const empty: TfLookback = {
    tf,
    extreme: null,
    atr: 0,
    buffer: 0,
    candidate: null,
    distance: 0,
    passesChopTest: false,
    available: false,
    impulseExcluded: false,
    impulseRatio: 0,
    rawExtreme: null,
    validAnchor: false,
  };
  if (!candles || candles.length < 5) return empty;

  const window = candles.slice(-5);
  const ranges = window.map((c) => c.high - c.low);
  const total5Range = ranges.reduce((s, r) => s + r, 0);
  const maxRangeIdx = ranges.reduce(
    (bestIdx, r, i) => (r > ranges[bestIdx] ? i : bestIdx),
    0,
  );
  const maxRange = ranges[maxRangeIdx] ?? 0;
  const impulseRatio = total5Range > 0 ? maxRange / total5Range : 0;

  // Raw extremes across all 5 candles
  const rawExtreme =
    direction === "long"
      ? Math.min(...window.map((c) => c.low))
      : Math.max(...window.map((c) => c.high));

  // Filtered window (exclude dominant impulse candle if >40%)
  let filteredWindow = window;
  let impulseExcluded = false;
  if (impulseRatio > 0.40 && window.length > 2) {
    const f = window.filter((_, i) => i !== maxRangeIdx);
    if (f.length >= 2) {
      filteredWindow = f;
      impulseExcluded = true;
    }
  }

  // Candidate anchor: LOWEST low (BUY) / HIGHEST high (SELL) that is strictly
  // on the correct side of entry (below entry for BUY, above entry for SELL).
  const pickAnchor = (list: Candle[]): number | null => {
    if (direction === "long") {
      const candidates = list.map((c) => c.low).filter((v) => v < entry);
      if (candidates.length === 0) return null;
      return Math.max(...candidates); // nearest low below entry
    }
    const candidates = list.map((c) => c.high).filter((v) => v > entry);
    if (candidates.length === 0) return null;
    return Math.min(...candidates); // nearest high above entry
  };

  // Prefer the filtered window anchor (impulse-candle removed) if available.
  let extreme: number | null = pickAnchor(filteredWindow);
  let validAnchor = extreme != null;

  // If the filtered window has no anchor on the correct side, fall back to raw
  if (extreme == null) {
    extreme = pickAnchor(window);
    validAnchor = extreme != null;
    if (validAnchor) impulseExcluded = false; // we used raw, not filtered
  }

  // If still no anchor (all 5 candles are on wrong side of entry) →
  // fall back to the raw extreme (will still be on the correct side after buffer
  // in most cases, otherwise floor/cap will fix it).
  if (extreme == null) {
    extreme = rawExtreme;
    validAnchor = false;
  }

  const atr = calcATR(candles, 14);
  const buffer = Math.max(atr * spec.slBufferAtrMul, spec.slBufferAbs);
  const candidate =
    direction === "long" ? extreme - buffer : extreme + buffer;
  const distance = Math.abs(entry - candidate);
  const passesChopTest = atr > 0 && distance >= atr * 1.5;

  return {
    tf,
    extreme,
    atr,
    buffer,
    candidate,
    distance,
    passesChopTest,
    available: true,
    impulseExcluded,
    impulseRatio,
    rawExtreme,
    validAnchor,
  };
}

interface AdaptiveSlResult {
  candidate: number | null;
  chosenTf: "M15" | "M30" | "H1" | null;
  chosenAtr: number;
  chosenExtreme: number | null;
  buffer: number;
  allChoppy: boolean;
  fallthroughLog: string[];
  m15: TfLookback;
  m30: TfLookback;
  h1: TfLookback;
}

function chooseAdaptiveSl(
  m15: Candle[],
  m30: Candle[],
  h1: Candle[],
  direction: SignalDirection,
  entry: number,
  spec: PairSpec,
): AdaptiveSlResult {
  const l15 = computeTfLookback(m15, "M15", direction, entry, spec);
  const l30 = computeTfLookback(m30, "M30", direction, entry, spec);
  const l1h = computeTfLookback(h1, "H1", direction, entry, spec);

  const log: string[] = [];
  let chosen: TfLookback | null = null;
  let allChoppy = false;

  const swingLabel = direction === "long" ? "low" : "high";
  const fmt = (lb: TfLookback, label: string) => {
    const imp = lb.impulseExcluded
      ? ` · impulse-excluded (${(lb.impulseRatio * 100).toFixed(0)}% > 40%)`
      : "";
    const valid = lb.validAnchor ? "" : " · no anchor on correct side";
    return `${label} 5c-${swingLabel}=${roundToPair(spec, lb.extreme!)} · dist ${roundToPair(spec, lb.distance)}${imp}${valid}`;
  };

  // Order: M15 → M30 → H1, but require validAnchor AND chop test.
  const tryPick = (lb: TfLookback, name: string): boolean => {
    if (!lb.available) return false;
    if (lb.validAnchor && lb.passesChopTest) {
      chosen = lb;
      log.push(
        `${fmt(lb, `${name} clean`)} ≥ 1.5×ATR ${roundToPair(spec, lb.atr * 1.5)} → using ${name}`,
      );
      return true;
    }
    if (lb.available) {
      if (!lb.validAnchor) {
        log.push(`${fmt(lb, `${name} no-anchor`)} → escalate`);
      } else {
        log.push(
          `${fmt(lb, `${name} choppy`)} < 1.5×ATR ${roundToPair(spec, lb.atr * 1.5)} → escalate`,
        );
      }
    }
    return false;
  };

  if (!tryPick(l15, "M15")) {
    if (!tryPick(l30, "M30")) {
      if (!tryPick(l1h, "H1")) {
        // All three failed → use the widest validAnchor candidate, else widest
        const avail = [l15, l30, l1h].filter((x) => x.available && x.validAnchor);
        const pool = avail.length ? avail : [l15, l30, l1h].filter((x) => x.available);
        if (pool.length) {
          chosen = pool.reduce((a, b) => (a.distance >= b.distance ? a : b));
          allChoppy = true;
          log.push(
            `All TF choppy/invalid → using widest (${fmt(chosen, chosen.tf)})`,
          );
        }
      }
    }
  }

  if (!chosen) {
    return {
      candidate: null,
      chosenTf: null,
      chosenAtr: 0,
      chosenExtreme: null,
      buffer: 0,
      allChoppy: false,
      fallthroughLog: log,
      m15: l15,
      m30: l30,
      h1: l1h,
    };
  }

  return {
    candidate: chosen.candidate,
    chosenTf: chosen.tf,
    chosenAtr: chosen.atr,
    chosenExtreme: chosen.extreme,
    buffer: chosen.buffer,
    allChoppy,
    fallthroughLog: log,
    m15: l15,
    m30: l30,
    h1: l1h,
  };
}

// ===== 5M SWEEP + MSS DETECTOR =============================================

interface SweepMSSResult {
  found: boolean;
  entry: number | null;
  stopLossAnchor: number | null;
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
  spec: PairSpec,
): SweepMSSResult {
  const empty: SweepMSSResult = {
    found: false,
    entry: null,
    stopLossAnchor: null,
    sweptExtreme: null,
    sweptLevel: null,
    sweptKind: null,
    mssLevel: null,
    mssCandleIndex: null,
    notes: [],
  };
  if (!m5 || m5.length < 20 || !Number.isFinite(atr5) || atr5 <= 0) return empty;

  const windowStart = Math.max(0, m5.length - 25);
  const slice = m5.slice(windowStart);
  const swings = detectSwingPoints(slice, 2);
  if (!swings.length) return empty;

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
    if (swIdx >= m5.length - 2) continue;
    const level = sw.price;

    for (let i = swIdx + 1; i < m5.length; i++) {
      const c = m5[i];
      if (direction === "long") {
        if (c.low < level && c.close > level) {
          sweepCandleIdx = i;
          sweptExtreme = Math.min(
            c.low,
            ...m5.slice(swIdx, i + 1).map((x) => x.low),
          );
          sweptLevel = level;
          break;
        }
      } else {
        if (c.high > level && c.close < level) {
          sweepCandleIdx = i;
          sweptExtreme = Math.max(
            c.high,
            ...m5.slice(swIdx, i + 1).map((x) => x.high),
          );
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

  const mssKind = direction === "long" ? "high" : "low";
  const mssSwings = swings
    .filter((s) => s.kind === mssKind)
    .map((s) => ({ ...s, absIdx: windowStart + s.index }))
    .filter((s) => s.absIdx <= sweepCandleIdx!)
    .sort((a, b) => b.absIdx - a.absIdx);
  if (!mssSwings.length) return empty;

  const mssLevel = mssSwings[0].price;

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
  const maxDist = Math.max(atr5 * spec.maxEntryAtrMul, spec.maxEntryAbs);
  let entry: number;

  if (direction === "long") {
    const pullback = Math.min(
      currentPrice,
      Math.max(mssClose, currentPrice - atr5 * 0.15),
    );
    entry =
      Math.abs(currentPrice - mssClose) <= maxDist ? pullback : currentPrice;
    if (currentPrice - entry > maxDist) entry = currentPrice - maxDist * 0.5;
  } else {
    const pullback = Math.max(
      currentPrice,
      Math.min(mssClose, currentPrice + atr5 * 0.15),
    );
    entry =
      Math.abs(currentPrice - mssClose) <= maxDist ? pullback : currentPrice;
    if (entry - currentPrice > maxDist) entry = currentPrice + maxDist * 0.5;
  }

  return {
    found: true,
    entry,
    stopLossAnchor: sweptExtreme,
    sweptExtreme,
    sweptLevel,
    sweptKind: direction === "long" ? "low" : "high",
    mssLevel,
    mssCandleIndex: mssCandleIdx,
    notes: [
      `5m SMC: swept ${direction === "long" ? "low" : "high"} @ ${roundToPair(spec, sweptLevel)} → extreme ${roundToPair(spec, sweptExtreme)} → MSS close @ ${roundToPair(spec, mssClose)}`,
    ],
  };
}

// ===== LIVE PA FALLBACK =====================================================

function buildNearbyEntry(
  m5: Candle[],
  direction: SignalDirection,
  currentPrice: number,
  atr5: number,
  spec: PairSpec,
): { entry: number; note: string } {
  const pullbackStep = Math.max(atr5 * 0.15, spec.maxEntryAbs * 0.25);
  const entry =
    direction === "long"
      ? currentPrice - pullbackStep
      : currentPrice + pullbackStep;
  return {
    entry,
    note: "5m live PA micro-entry (no full sweep+MSS yet)",
  };
}

// ===== FIBONACCI TREND TARGETS ==============================================

function buildTrendFibonacci(
  candles: Candle[],
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
  minTpDistance: number,
): FibonacciData {
  const swings = detectSwingPoints(candles.slice(-60), 2);
  const dirSign = direction === "long" ? 1 : -1;

  let swingStart = 0;
  let swingEnd = 0;

  if (direction === "long") {
    const lowSwings = swings
      .filter((s) => s.kind === "low")
      .sort((a, b) => b.index - a.index);
    const highSwings = swings
      .filter((s) => s.kind === "high")
      .sort((a, b) => b.index - a.index);
    const startSwing =
      lowSwings.find((s) => highSwings.some((h) => h.index > s.index)) ??
      lowSwings[0];
    const endSwing =
      highSwings.find((h) => startSwing && h.index > startSwing.index) ??
      highSwings[0];
    swingStart =
      startSwing?.price ?? Math.min(...candles.slice(-40).map((c) => c.low));
    swingEnd =
      endSwing?.price ?? Math.max(...candles.slice(-40).map((c) => c.high));
  } else {
    const highSwings = swings
      .filter((s) => s.kind === "high")
      .sort((a, b) => b.index - a.index);
    const lowSwings = swings
      .filter((s) => s.kind === "low")
      .sort((a, b) => b.index - a.index);
    const startSwing =
      highSwings.find((s) => lowSwings.some((l) => l.index > s.index)) ??
      highSwings[0];
    const endSwing =
      lowSwings.find((l) => startSwing && l.index > startSwing.index) ??
      lowSwings[0];
    swingStart =
      startSwing?.price ?? Math.max(...candles.slice(-40).map((c) => c.high));
    swingEnd =
      endSwing?.price ?? Math.min(...candles.slice(-40).map((c) => c.low));
  }

  if (direction === "long" && swingEnd <= swingStart) {
    swingEnd =
      swingStart + Math.max(Math.abs(entry - stopLoss) * 2, minTpDistance * 2);
  }
  if (direction === "short" && swingEnd >= swingStart) {
    swingEnd =
      swingStart - Math.max(Math.abs(entry - stopLoss) * 2, minTpDistance * 2);
  }

  const range =
    Math.abs(swingEnd - swingStart) || Math.abs(entry - stopLoss) * 2;

  const ret_0_5 = swingEnd - dirSign * range * 0.5;
  const ret_0_618 = swingEnd - dirSign * range * 0.618;

  const extRaw = (ratio: number) => swingStart + dirSign * range * ratio;

  const ensureBeyond = (raw: number, minRatio: number) => {
    const fallback =
      entry + dirSign * Math.max(range * minRatio, minTpDistance);
    if (direction === "long") return raw > entry + minTpDistance ? raw : fallback;
    return raw < entry - minTpDistance ? raw : fallback;
  };

  const ext_1_272 = ensureBeyond(extRaw(1.272), 1.272);
  const ext_1_618 = ensureBeyond(extRaw(1.618), 1.618);
  const ext_2_0 = ensureBeyond(extRaw(2.0), 2.0);
  const ext_2_618 = ensureBeyond(extRaw(2.618), 2.618);
  const ext_4_236 = ensureBeyond(extRaw(4.236), 4.236);

  const ordered = (vals: number[]) => {
    const sorted =
      direction === "long"
        ? [...vals].sort((a, b) => a - b)
        : [...vals].sort((a, b) => b - a);
    return sorted;
  };
  const [tp1, tp2, tp3, tp4] = ordered([
    ext_1_272,
    ext_1_618,
    ext_2_618,
    ext_4_236,
  ]);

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
    ext_4_236,
    tp1,
    tp2,
    tp3,
    tp4,
  };
}

// ===== MAIN =================================================================

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const { currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";
  const spec = classifyPair(pair);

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
  const m30 =
    input.m30Candles && input.m30Candles.length >= 20
      ? input.m30Candles
      : input.timeframe === "30m"
        ? input.candles
        : [];
  const h1 = input.h1Candles && input.h1Candles.length >= 20 ? input.h1Candles : [];
  const h4 = input.h4Candles && input.h4Candles.length >= 20 ? input.h4Candles : [];

  if (!m5.length && !m15.length) {
    return {
      setup: null,
      reason: "Not enough candles (need 5m or 15m).",
      notes: [],
    };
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
    ? String(
        (mtf?.m15Structure ?? detectMarketStructure(m15)).trend ?? "neutral",
      )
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
  const refAtr5 = atr5 || atr15 || calcATR(input.candles, 14);
  const refAtr15 = atr15 || atr5 || calcATR(input.candles, 14);

  // -------- ENTRY --------
  const sweepMSS = m5.length
    ? detectSweepAndMSS(m5, direction, refAtr5, currentPrice, spec)
    : null;

  let entryE: number;
  let entryLevel: "sweep-mss" | "pa-micro" = "pa-micro";
  const warnings: string[] = [];

  if (sweepMSS && sweepMSS.found && sweepMSS.entry != null) {
    entryE = sweepMSS.entry;
    entryLevel = "sweep-mss";
  } else {
    const nearby = buildNearbyEntry(
      m5.length ? m5 : m15,
      direction,
      currentPrice,
      refAtr5,
      spec,
    );
    entryE = nearby.entry;
    entryLevel = "pa-micro";
    warnings.push(`ℹ️ ${nearby.note}`);
  }

  // -------- ADAPTIVE SL: 5-candle structural anchor on the correct side --------
  const adaptive = chooseAdaptiveSl(m15, m30, h1, direction, entryE, spec);
  warnings.push(`ℹ️ SL adaptive: ${adaptive.fallthroughLog.join(" · ")}`);

  let adaptiveCandidate = adaptive.candidate;
  let chosenTf = adaptive.chosenTf;
  let chosenAtr = adaptive.chosenAtr;
  let buffer = adaptive.buffer;

  // Secondary anchor: 5m sweep extreme
  let sweepCandidate: number | null = null;
  if (sweepMSS && sweepMSS.found && sweepMSS.stopLossAnchor != null) {
    const sweepBuffer = Math.max(
      refAtr15 * spec.slBufferAtrMul,
      spec.slBufferAbs,
    );
    sweepCandidate =
      direction === "long"
        ? sweepMSS.stopLossAnchor - sweepBuffer
        : sweepMSS.stopLossAnchor + sweepBuffer;
  }

  let stopLossE: number;
  let slBasis:
    | "m15-5c-swing"
    | "m30-5c-swing"
    | "h1-5c-swing"
    | "adaptive+sweep5m"
    | "sweep5m"
    | "floor"
    | "cap";

  const candidates: { price: number; basis: "adaptive" | "sweep5m" }[] = [];
  if (adaptiveCandidate != null) {
    candidates.push({ price: adaptiveCandidate, basis: "adaptive" });
  }
  if (sweepCandidate != null) {
    candidates.push({ price: sweepCandidate, basis: "sweep5m" });
  }

  if (candidates.length === 0) {
    const floor0 = Math.max(refAtr5 * spec.slFloorAtrMul, spec.slFloorAbs);
    stopLossE = direction === "long" ? entryE - floor0 : entryE + floor0;
    slBasis = "floor";
    warnings.push("⚠️ No adaptive SL available — using ATR5 floor");
  } else if (candidates.length === 1) {
    stopLossE = candidates[0].price;
    if (candidates[0].basis === "adaptive") {
      slBasis =
        chosenTf === "M15"
          ? "m15-5c-swing"
          : chosenTf === "M30"
            ? "m30-5c-swing"
            : "h1-5c-swing";
    } else {
      slBasis = "sweep5m";
    }
  } else {
    const a = candidates[0].price;
    const b = candidates[1].price;
    if (direction === "long") {
      stopLossE = Math.min(a, b);
    } else {
      stopLossE = Math.max(a, b);
    }
    slBasis = "adaptive+sweep5m";
  }

  // Floor & cap
  const floorDist = Math.max(refAtr5 * spec.slFloorAtrMul, spec.slFloorAbs);
  const capTfAtr = chosenAtr || refAtr15;
  const capDist = Math.max(
    capTfAtr * spec.slCapAtrTfMul,
    refAtr5 * spec.slCapAtr5Mul,
  );

  const dist = Math.abs(entryE - stopLossE);
  if (dist < floorDist) {
    stopLossE =
      direction === "long" ? entryE - floorDist : entryE + floorDist;
    slBasis = "floor";
    warnings.push(
      `⚠️ SL widened to floor max(${spec.slFloorAtrMul}×ATR5, ${spec.slFloorAbs}) = ${roundToPair(spec, floorDist)}`,
    );
  } else if (dist > capDist) {
    stopLossE = direction === "long" ? entryE - capDist : entryE + capDist;
    slBasis = "cap";
    warnings.push(
      `⚠️ SL tightened to cap max(${spec.slCapAtrTfMul}×ATR_${chosenTf ?? "TF"}, ${spec.slCapAtr5Mul}×ATR5) = ${roundToPair(spec, capDist)}`,
    );
  }

  if (
    (direction === "long" && stopLossE >= entryE) ||
    (direction === "short" && stopLossE <= entryE)
  ) {
    stopLossE =
      direction === "long" ? entryE - floorDist : entryE + floorDist;
    slBasis = "floor";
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
    entryE =
      direction === "long"
        ? currentPrice - Math.max(refAtr5 * 0.1, spec.slFloorAbs)
        : currentPrice + Math.max(refAtr5 * 0.1, spec.slFloorAbs);
    orderType = "limit";
    signalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  }

  // -------- TARGETS: Fibonacci trend extensions --------
  const risk = Math.abs(entryE - stopLossE);
  const minTpDist = Math.max(refAtr5 * 0.4, risk * 0.8);
  const fibCandles =
    m15.length >= 30 ? m15 : m5.length >= 30 ? m5 : input.candles;
  const fib = buildTrendFibonacci(
    fibCandles,
    direction,
    entryE,
    stopLossE,
    minTpDist,
  );

  const tp1 = fib.tp1;
  const tp2 = fib.tp2;
  const tp3 = fib.tp3;
  const tp4 = fib.tp4;

  const toPips = (p: number) =>
    Math.round(Math.abs(p - entryE) / spec.pipSize);
  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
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
  if (
    slBasis === "m15-5c-swing" ||
    slBasis === "m30-5c-swing" ||
    slBasis === "h1-5c-swing" ||
    slBasis === "adaptive+sweep5m"
  ) {
    score += 10;
  }
  if (sessionGood) score += 5;
  if (entryLevel === "pa-micro") score -= 10;
  if (adaptive.allChoppy) score -= 10;

  score = Math.max(0, Math.min(100, score));

  let confidence: Confidence;
  if (entryLevel === "sweep-mss" && m15Aligned && !adaptive.allChoppy) {
    confidence = "HIGH";
  } else if (entryLevel === "sweep-mss" || m15Aligned) {
    confidence = "MEDIUM";
  } else {
    confidence = "WEAK";
  }

  if (confidence === "WEAK") {
    warnings.push(
      "⚠️ WEAK — no 5m sweep+MSS yet, using live 5m price-action micro-entry",
    );
  }
  if (adaptive.allChoppy) {
    warnings.push(
      "⚠️ All SL timeframes (M15/M30/H1) choppy — using widest anchor; consider skipping or reducing size",
    );
  }
  if (directionSource !== "H4") {
    warnings.push(`ℹ️ Bias source: ${directionSource}`);
  }

  const entryNote =
    entryLevel === "sweep-mss"
      ? "5m SMC sweep + MSS close (right at live structure)"
      : "5m live price action micro-entry (close to current candle)";

  const slNote =
    slBasis === "m15-5c-swing"
      ? `M15 5c structural swing ${direction === "long" ? "low below entry" : "high above entry"} ± max(${spec.slBufferAtrMul}×ATR15, ${spec.slBufferAbs})`
      : slBasis === "m30-5c-swing"
        ? `M30 5c structural swing ${direction === "long" ? "low below entry" : "high above entry"} ± max(${spec.slBufferAtrMul}×ATR30, ${spec.slBufferAbs})`
        : slBasis === "h1-5c-swing"
          ? `H1 5c structural swing ${direction === "long" ? "low below entry" : "high above entry"} ± max(${spec.slBufferAtrMul}×ATR60, ${spec.slBufferAbs})`
          : slBasis === "adaptive+sweep5m"
            ? `wider of ${chosenTf}-5c swing and 5m sweep extreme ± buffer`
            : slBasis === "sweep5m"
              ? `5m sweep extreme ± buffer`
              : slBasis === "floor"
                ? `floor max(${spec.slFloorAtrMul}×ATR5, ${spec.slFloorAbs})`
                : `cap max(${spec.slCapAtrTfMul}×ATR_${chosenTf ?? "TF"}, ${spec.slCapAtr5Mul}×ATR5)`;

  const lastTimeCandle = m5.length
    ? m5[m5.length - 1]
    : input.candles[input.candles.length - 1];

  // Live micro POI box near entry
  const microZoneHalf = Math.max(refAtr5 * 0.35, spec.slFloorAbs);
  const microZone: SupplyDemandZone = {
    type: direction === "long" ? "demand" : "supply",
    top:
      entryE +
      (direction === "long" ? microZoneHalf * 0.4 : microZoneHalf),
    bottom:
      entryE -
      (direction === "long" ? microZoneHalf : microZoneHalf * 0.4),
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
      entry: roundToPair(spec, entryE),
      stopLoss: roundToPair(spec, stopLossE),
      takeProfit1: roundToPair(spec, tp1),
      takeProfit2: roundToPair(spec, tp2),
      takeProfit3: roundToPair(spec, tp3),
      takeProfit4: roundToPair(spec, tp4),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `Asset class: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
        `Bias: 4H ${h4Trend.toUpperCase()} (${directionSource}) · M15 ${m15Trend.toUpperCase()}${m15Aligned ? " ✓" : " ✗"} · Session ${session}${sessionGood ? " ✓" : " ✗"}`,
        `Entry: ${roundToPair(spec, entryE)} · ${signalLabel} · ${entryNote}`,
        ...(sweepMSS?.notes ?? []),
        `SL adaptive: ${adaptive.fallthroughLog.join(" · ")}`,
        `SL anchors: chosen=${chosenTf ?? "none"} 5c-${direction === "long" ? "low" : "high"}=${adaptive.chosenExtreme != null ? roundToPair(spec, adaptive.chosenExtreme) : "—"} · swept5m=${sweepMSS?.sweptExtreme != null ? roundToPair(spec, sweepMSS.sweptExtreme) : "—"} · buffer=${roundToPair(spec, buffer)}`,
        `SL: ${roundToPair(spec, stopLossE)} (${slBasis} · ${slNote})`,
        `Fib anchors: ${roundToPair(spec, fib.swingStart)} → ${roundToPair(spec, fib.swingEnd)} (range ${roundToPair(spec, fib.range)})`,
        `TP1: ${roundToPair(spec, tp1)} (1.272 ext) · TP2: ${roundToPair(spec, tp2)} (1.618 ext) · TP3: ${roundToPair(spec, tp3)} (2.618 ext) · TP4: ${roundToPair(spec, tp4)} (4.236 ext)`,
        `R:R → TP1 ${riskReward[0]} · TP2 ${riskReward[1]} · TP3 ${riskReward[2]} · TP4 ${riskReward[3]}`,
        ...warnings,
      ],
      zone: microZone,
      fibonacci: {
        ...fib,
        swingStart: roundToPair(spec, fib.swingStart),
        swingEnd: roundToPair(spec, fib.swingEnd),
        range: roundToPair(spec, fib.range),
        ret_0_5: roundToPair(spec, fib.ret_0_5),
        ret_0_618: roundToPair(spec, fib.ret_0_618),
        ext_1_272: roundToPair(spec, fib.ext_1_272),
        ext_1_618: roundToPair(spec, fib.ext_1_618),
        ext_2_0: roundToPair(spec, fib.ext_2_0),
        ext_2_618: roundToPair(spec, fib.ext_2_618),
        ext_4_236: roundToPair(spec, fib.ext_4_236),
        tp1: roundToPair(spec, tp1),
        tp2: roundToPair(spec, tp2),
        tp3: roundToPair(spec, tp3),
        tp4: roundToPair(spec, tp4),
      },
      setupStatus: "ready",
      institutional: {
        assetClass: spec.cls,
        pipSize: spec.pipSize,
        decimals: spec.decimals,
        analysisTimeframe: "4H",
        setupTimeframe: "15m",
        entryTimeframe: "5m",
        entryLevel,
        zoneSource: "micro-live",
        slBasis,
        slChosenTf: chosenTf,
        slAllChoppy: adaptive.allChoppy,
        directionSource,
        h4Trend,
        m15Trend,
        m15Aligned,
        usdAligned,
        sniperMode: mode,
        slAdaptive: {
          m15: {
            extreme: adaptive.m15.extreme,
            rawExtreme: adaptive.m15.rawExtreme,
            impulseExcluded: adaptive.m15.impulseExcluded,
            impulseRatio: adaptive.m15.impulseRatio,
            validAnchor: adaptive.m15.validAnchor,
            atr: adaptive.m15.atr,
            buffer: adaptive.m15.buffer,
            candidate: adaptive.m15.candidate,
            distance: adaptive.m15.distance,
            passes: adaptive.m15.passesChopTest,
            available: adaptive.m15.available,
          },
          m30: {
            extreme: adaptive.m30.extreme,
            rawExtreme: adaptive.m30.rawExtreme,
            impulseExcluded: adaptive.m30.impulseExcluded,
            impulseRatio: adaptive.m30.impulseRatio,
            validAnchor: adaptive.m30.validAnchor,
            atr: adaptive.m30.atr,
            buffer: adaptive.m30.buffer,
            candidate: adaptive.m30.candidate,
            distance: adaptive.m30.distance,
            passes: adaptive.m30.passesChopTest,
            available: adaptive.m30.available,
          },
          h1: {
            extreme: adaptive.h1.extreme,
            rawExtreme: adaptive.h1.rawExtreme,
            impulseExcluded: adaptive.h1.impulseExcluded,
            impulseRatio: adaptive.h1.impulseRatio,
            validAnchor: adaptive.h1.validAnchor,
            atr: adaptive.h1.atr,
            buffer: adaptive.h1.buffer,
            candidate: adaptive.h1.candidate,
            distance: adaptive.h1.distance,
            passes: adaptive.h1.passesChopTest,
            available: adaptive.h1.available,
          },
          chosenTf,
          allChoppy: adaptive.allChoppy,
        },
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
        tpMethod: "fibonacci-trend-extension",
        tpRatios: [1.272, 1.618, 2.618, 4.236],
        confidenceFactors: {
          h4Bias: directionSource === "H4",
          m15Aligned,
          sweepMSS: entryLevel === "sweep-mss",
          slBehindLiquidity:
            slBasis === "m15-5c-swing" ||
            slBasis === "m30-5c-swing" ||
            slBasis === "h1-5c-swing" ||
            slBasis === "adaptive+sweep5m" ||
            slBasis === "sweep5m",
          sessionGood,
          allChoppy: adaptive.allChoppy,
        },
      },
    },
    reason: `PA+SMC+Fib [${spec.cls.toUpperCase()}]: 4H ${h4Trend.toUpperCase()} → ${direction.toUpperCase()} · ${signalLabel} @ ${roundToPair(spec, entryE)} · SL ${roundToPair(spec, stopLossE)} (${slBasis}) · TP1 ${roundToPair(spec, tp1)} / TP2 ${roundToPair(spec, tp2)} / TP3 ${roundToPair(spec, tp3)} · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}