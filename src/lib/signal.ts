// src/lib/signal.ts
// Pair-aware PA + SMC MTF engine (4H bias / 15m setup / 5m trigger)
// - Correct pip size, price decimals, SL buffer, SL floor, min entry distance per asset class
// - FX majors/minors: 5-digit pip (0.0001; 0.01 for JPY)
// - XAU/USD (Gold): 2-dec, $0.10 pip, gold-tuned SL buffer ($2.50 / 1.2×ATR5), floor ($4.00 / 1.0×ATR5)
// - XAG/USD (Silver): 3-dec, $0.01 pip, silver-tuned SL
// - Oil / indices / crypto: asset-class SL buffer + floor
// - TP1=1.272, TP2=1.618, TP3=2.618, TP4=4.236 Fib extensions
// - Order type = LIMIT (pullback) or STOP (breakout) on correct side of live price

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { priceDecimals } from "@/lib/pairs";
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

// ===== PAIR / ASSET CLASS CONFIG ===========================================

type AssetClass = "fx" | "jpy" | "gold" | "silver" | "oil" | "index" | "crypto" | "unknown";

interface PairSpec {
  cls: AssetClass;
  pipSize: number;         // value of 1 pip for risk calc
  decimals: number;        // rounding
  slFloorAtrMul: number;   // minimum SL distance = this * ATR5
  slFloorAbs: number;      // minimum SL distance = this absolute value
  slBufferAtrMul: number;  // SL buffer beyond swept extreme = this * ATR5
  slBufferAbs: number;     // SL buffer beyond swept extreme = this absolute value
  maxEntryAtrMul: number;  // max entry distance from current price = this * ATR5
  maxEntryAbs: number;     // max entry distance = this absolute value
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");

  // Gold
  if (p.includes("XAU")) {
    return {
      cls: "gold",
      pipSize: 0.1,
      decimals: 2,
      slFloorAtrMul: 1.0,
      slFloorAbs: 4.0,
      slBufferAtrMul: 1.2,
      slBufferAbs: 2.5,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 1.5,
    };
  }

  // Silver
  if (p.includes("XAG")) {
    return {
      cls: "silver",
      pipSize: 0.01,
      decimals: 3,
      slFloorAtrMul: 0.8,
      slFloorAbs: 0.15,
      slBufferAtrMul: 1.0,
      slBufferAbs: 0.10,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.20,
    };
  }

  // Oil
  if (p.includes("USOIL") || p.includes("UKOIL") || p.includes("WTI") || p.includes("BRENT")) {
    return {
      cls: "oil",
      pipSize: 0.01,
      decimals: 2,
      slFloorAtrMul: 0.8,
      slFloorAbs: 0.15,
      slBufferAtrMul: 1.0,
      slBufferAbs: 0.10,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.20,
    };
  }

  // Indices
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
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 50,
    };
  }

  // Crypto
  if (p.includes("BTC") || p.includes("ETH")) {
    return {
      cls: "crypto",
      pipSize: 1,
      decimals: 2,
      slFloorAtrMul: 0.8,
      slFloorAbs: 80,
      slBufferAtrMul: 1.0,
      slBufferAbs: 50,
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 100,
    };
  }

  // JPY pairs (USD/JPY, EUR/JPY, GBP/JPY, etc.)
  if (p.includes("JPY")) {
    return {
      cls: "jpy",
      pipSize: 0.01,
      decimals: 3,
      slFloorAtrMul: 0.35,
      slFloorAbs: 0.02, // 2 pips
      slBufferAtrMul: 0.2,
      slBufferAbs: 0.015, // 1.5 pips
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.20, // 20 pips
    };
  }

  // FX majors / minors — 5-digit pricing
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
      slFloorAbs: 0.0002, // 2 pips
      slBufferAtrMul: 0.2,
      slBufferAbs: 0.00015, // 1.5 pips
      maxEntryAtrMul: 0.45,
      maxEntryAbs: 0.0020, // 20 pips
    };
  }

  // Unknown — fallback to FX 5-digit
  return {
    cls: "unknown",
    pipSize: 0.0001,
    decimals: 5,
    slFloorAtrMul: 0.35,
    slFloorAbs: 0.0002,
    slBufferAtrMul: 0.2,
    slBufferAbs: 0.00015,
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

// ===== 5M SWEEP + MSS DETECTOR =============================================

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
  spec: PairSpec,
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

  // Entry distance from current price — use asset-class cap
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

  // SL buffer beyond the swept extreme — asset-class-aware
  const slBuffer = Math.max(atr5 * spec.slBufferAtrMul, spec.slBufferAbs);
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
): { entry: number; stopLoss: number; note: string } {
  const last = m5[m5.length - 1];
  const prev = m5[m5.length - 2] ?? last;
  const microLow = Math.min(last.low, prev.low);
  const microHigh = Math.max(last.high, prev.high);

  const pullbackStep = Math.max(atr5 * 0.15, spec.maxEntryAbs * 0.25);
  const slBuffer = Math.max(atr5 * spec.slBufferAtrMul, spec.slBufferAbs);

  if (direction === "long") {
    const entry = currentPrice - pullbackStep;
    const sl = Math.min(microLow, entry) - slBuffer;
    return {
      entry,
      stopLoss: sl,
      note: "5m live PA micro-pullback (no full sweep+MSS yet)",
    };
  }
  const entry = currentPrice + pullbackStep;
  const sl = Math.max(microHigh, entry) + slBuffer;
  return {
    entry,
    stopLoss: sl,
    note: "5m live PA micro-rally (no full sweep+MSS yet)",
  };
}

// ===== FIBONACCI TREND TARGETS (1.272 / 1.618 / 2.618 / 4.236) ============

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
    const fallback = entry + dirSign * Math.max(range * minRatio, minTpDistance);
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
  const refAtr = atr5 || atr15 || calcATR(input.candles, 14);

  // -------- ENTRY & SL --------
  const sweepMSS = m5.length
    ? detectSweepAndMSS(m5, direction, atr5 || refAtr, currentPrice, spec)
    : null;

  let entryE: number;
  let stopLossE: number;
  let entryLevel: "sweep-mss" | "pa-micro" = "pa-micro";
  let slBasis: "swept-extreme" | "micro-structure" = "micro-structure";
  const warnings: string[] = [];

  if (
    sweepMSS &&
    sweepMSS.found &&
    sweepMSS.entry != null &&
    sweepMSS.stopLoss != null
  ) {
    entryE = sweepMSS.entry;
    stopLossE = sweepMSS.stopLoss;
    entryLevel = "sweep-mss";
    slBasis = "swept-extreme";
  } else {
    const nearby = buildNearbyEntry(
      m5.length ? m5 : m15,
      direction,
      currentPrice,
      atr5 || refAtr,
      spec,
    );
    entryE = nearby.entry;
    stopLossE = nearby.stopLoss;
    entryLevel = "pa-micro";
    slBasis = "micro-structure";
    warnings.push(`ℹ️ ${nearby.note}`);
  }

  // SL floor — asset-class-aware so Exness MT5 never rejects the SL
  const slFloor = Math.max(
    (atr5 || refAtr) * spec.slFloorAtrMul,
    spec.slFloorAbs,
  );
  if (Math.abs(entryE - stopLossE) < slFloor) {
    stopLossE = direction === "long" ? entryE - slFloor : entryE + slFloor;
    warnings.push(
      `⚠️ SL widened to floor (${roundToPair(spec, slFloor)} = max(${spec.slFloorAtrMul}×ATR5, ${spec.slFloorAbs}))`,
    );
  }

  if (
    (direction === "long" && stopLossE >= entryE) ||
    (direction === "short" && stopLossE <= entryE)
  ) {
    stopLossE = direction === "long" ? entryE - slFloor : entryE + slFloor;
    slBasis = "micro-structure";
  }

  // -------- ORDER TYPE (correct side of live price) --------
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
        ? currentPrice - Math.max(refAtr * 0.1, spec.slFloorAbs)
        : currentPrice + Math.max(refAtr * 0.1, spec.slFloorAbs);
    orderType = "limit";
    signalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  }

  // -------- TARGETS: Fibonacci trend extensions --------
  const risk = Math.abs(entryE - stopLossE);
  const minTpDist = Math.max((atr5 || refAtr) * 0.4, risk * 0.8);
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
  if (slBasis === "swept-extreme") score += 10;
  if (sessionGood) score += 5;
  if (entryLevel === "pa-micro") score -= 10;

  score = Math.max(0, Math.min(100, score));

  let confidence: Confidence;
  if (entryLevel === "sweep-mss" && m15Aligned) confidence = "HIGH";
  else if (entryLevel === "sweep-mss" || m15Aligned) confidence = "MEDIUM";
  else confidence = "WEAK";

  if (confidence === "WEAK") {
    warnings.push(
      "⚠️ WEAK — no 5m sweep+MSS yet, using live 5m price-action micro-entry",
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
    slBasis === "swept-extreme"
      ? `5m swept extreme ± max(${spec.slBufferAtrMul}×ATR5, ${spec.slBufferAbs})`
      : `5m micro swing ± max(${spec.slBufferAtrMul}×ATR5, ${spec.slBufferAbs})`;

  const lastTimeCandle = m5.length
    ? m5[m5.length - 1]
    : input.candles[input.candles.length - 1];

  // Live micro POI box near entry
  const microZoneHalf = Math.max(
    (atr5 || refAtr) * 0.35,
    spec.slFloorAbs,
  );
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
        `SL: ${roundToPair(spec, stopLossE)} (${slNote})`,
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
        tpMethod: "fibonacci-trend-extension",
        tpRatios: [1.272, 1.618, 2.618, 4.236],
        confidenceFactors: {
          h4Bias: directionSource === "H4",
          m15Aligned,
          sweepMSS: entryLevel === "sweep-mss",
          slBehindLiquidity: slBasis === "swept-extreme",
          sessionGood,
        },
      },
    },
    reason: `PA+SMC+Fib [${spec.cls.toUpperCase()}]: 4H ${h4Trend.toUpperCase()} → ${direction.toUpperCase()} · ${signalLabel} @ ${roundToPair(spec, entryE)} · TP1 ${roundToPair(spec, tp1)} / TP2 ${roundToPair(spec, tp2)} / TP3 ${roundToPair(spec, tp3)} · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}