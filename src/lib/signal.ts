// src/lib/signal.ts
// ADVANCED PRICE ACTION + SMC + SNIPER RETEST ENGINE
// Always returns a signal (BUY LIMIT / SELL LIMIT) — never neutral.
//
// Entry = highest PA-scored retest level (zone/FVG/OB/sweep/swing/synthetic).
//   Every candidate is scored on:
//     · Impulse departure strength (body/range, body/wick)
//     · Freshness (untested = strong, previously tapped = weaker)
//     · Liquidity sweep behind the level (sweep+MSS proximity)
//     · Confluence count (stacked FVG + OB + zone + Fib + liquidity)
//     · Range position (discount for BUY / premium for SELL)
//     · Distance vs ATR (not too far, not too tight)
//
// SL (my recommendation, Exness-MT5 safe):
//   5-candle lookback swing extreme on chosen TF (M15 → M30 → H1 by 1.5×ATR chop test)
//   + 1.0×ATR(TF) buffer (floored to pair abs)
//   Wider of that and the 5m swept extreme ± buffer
//   Clamped by floor max(1.0×ATR5, pair abs) and cap max(2.5×ATR_TF, 3×ATR5)
//
// TPs: Fibonacci trend extensions 1.272 / 1.618 / 2.618 / 4.236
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
  maxRetestAtrMul: number;
  maxRetestAbs: number;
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 4.0,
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 0.25,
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 0.25,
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 40,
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 150,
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 0.25,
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
      maxRetestAtrMul: 1.0,
      maxRetestAbs: 0.0025,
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
    maxRetestAtrMul: 1.0,
    maxRetestAbs: 0.0025,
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

// ===== 5M SWEEP + MSS DETECTOR =============================================

interface SweepMSSResult {
  found: boolean;
  sweptExtreme: number | null;
  sweptLevel: number | null;
  sweptKind: "low" | "high" | null;
  mssLevel: number | null;
  mssClose: number | null;
  mssCandleIndex: number | null;
  notes: string[];
}

function detectSweepAndMSS(
  m5: Candle[],
  direction: SignalDirection,
  atr5: number,
  spec: PairSpec,
): SweepMSSResult {
  const empty: SweepMSSResult = {
    found: false,
    sweptExtreme: null,
    sweptLevel: null,
    sweptKind: null,
    mssLevel: null,
    mssClose: null,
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

  return {
    found: true,
    sweptExtreme,
    sweptLevel,
    sweptKind: direction === "long" ? "low" : "high",
    mssLevel,
    mssClose,
    mssCandleIndex: mssCandleIdx,
    notes: [
      `5m SMC: swept ${direction === "long" ? "low" : "high"} @ ${roundToPair(spec, sweptLevel)} → extreme ${roundToPair(spec, sweptExtreme)} → MSS close @ ${roundToPair(spec, mssClose)}`,
    ],
  };
}

// ===== ADVANCED PRICE-ACTION RETEST SCORING ===============================

interface RetestCandidate {
  price: number;
  label: string;
  source:
    | "zone"
    | "fvg"
    | "ob"
    | "sweep"
    | "zone-mid"
    | "swing"
    | "synthetic";
  distance: number;
  fallback: boolean;
  // PA quality
  paScore: number; // 0-100
  freshness: number; // 0-1, 1 = fresh
  impulseStrength: number; // 0-1
  sweepProximity: number; // 0-1
  confluence: number; // count 0-5
  discountPremium: "discount" | "premium" | "equilibrium";
  reasons: string[];
}

function scoreRetestCandidate(
  c: {
    price: number;
    label: string;
    source: RetestCandidate["source"];
    distance: number;
    fallback: boolean;
  },
  ctx: {
    direction: SignalDirection;
    currentPrice: number;
    atr15: number;
    spec: PairSpec;
    m15Candles: Candle[];
    m15Zones: SupplyDemandZone[];
    fvgs: any[];
    orderBlocks: any[];
    sweepMSS: SweepMSSResult | null;
    fibLow: number;
    fibHigh: number;
    fibEquilibrium: number;
  },
): RetestCandidate {
  const {
    direction,
    currentPrice,
    atr15,
    spec,
    m15Candles,
    m15Zones,
    fvgs,
    orderBlocks,
    sweepMSS,
    fibLow,
    fibHigh,
    fibEquilibrium,
  } = ctx;
  const isLong = direction === "long";

  const reasons: string[] = [];

  // 1) Impulse departure strength: check the candle that created/left the level
  let impulseStrength = 0.4;
  if (m15Candles && m15Candles.length >= 5) {
    const last = m15Candles[m15Candles.length - 1];
    const range = last.high - last.low || 1e-9;
    const body = Math.abs(last.close - last.open);
    const bodyRatio = body / range;
    const upperWick = last.high - Math.max(last.open, last.close);
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const bigWick = isLong ? lowerWick : upperWick;
    const wickRatio = bigWick / range;
    const isImpulsive = isLong ? last.close > last.open : last.close < last.open;
    impulseStrength = isImpulsive
      ? Math.min(1, bodyRatio * 1.2 + wickRatio * 0.3)
      : Math.max(0.2, 0.6 - wickRatio);
    if (impulseStrength >= 0.6) {
      reasons.push(`impulse body ${(bodyRatio * 100).toFixed(0)}%`);
    }
  }

  // 2) Freshness — count how many times price has recently tapped this level
  let touches = 0;
  if (m15Candles && m15Candles.length >= 10) {
    const slice = m15Candles.slice(-20);
    for (const c2 of slice) {
      const near = Math.abs(
        (isLong ? Math.min(c2.low, c2.close) : Math.max(c2.high, c2.close)) -
          c.price,
      ) <= atr15 * 0.15;
      if (near) touches++;
    }
  }
  const freshness = touches === 0 ? 1 : touches === 1 ? 0.7 : touches === 2 ? 0.45 : 0.25;
  if (touches === 0) reasons.push("fresh (never touched)");
  else if (touches >= 3) reasons.push(`${touches} prior taps (weak)`);

  // 3) Sweep proximity — is the retest level near a recent swept level?
  let sweepProximity = 0;
  if (sweepMSS?.found && sweepMSS.sweptLevel != null) {
    const d = Math.abs(c.price - sweepMSS.sweptLevel);
    sweepProximity = Math.max(0, 1 - d / (atr15 * 0.8));
    if (sweepProximity >= 0.6) reasons.push("near swept liquidity");
  }

  // 4) Confluence — how many other levels are within 0.3×ATR15?
  const band = atr15 * 0.3;
  let confluence = 0;
  const hasZone = m15Zones.some(
    (z) =>
      c.price >= Math.min(z.top, z.bottom) - band &&
      c.price <= Math.max(z.top, z.bottom) + band,
  );
  if (hasZone) confluence++;
  const hasFvg = fvgs.some((f) => {
    const top = Math.max(f?.top ?? f?.high ?? 0, f?.bottom ?? f?.low ?? 0);
    const bottom = Math.min(f?.top ?? f?.high ?? 0, f?.bottom ?? f?.low ?? 0);
    return c.price >= bottom - band && c.price <= top + band;
  });
  if (hasFvg) confluence++;
  const hasOb = orderBlocks.some((o) => {
    const top = Math.max(o?.top ?? o?.high ?? 0, o?.bottom ?? o?.low ?? 0);
    const bottom = Math.min(o?.top ?? o?.high ?? 0, o?.bottom ?? o?.low ?? 0);
    return c.price >= bottom - band && c.price <= top + band;
  });
  if (hasOb) confluence++;
  if (sweepProximity >= 0.4) confluence++;
  if (sweepMSS?.found && sweepMSS.sweptExtreme != null) {
    if (Math.abs(c.price - sweepMSS.sweptExtreme) <= band) confluence++;
  }
  if (confluence >= 2) reasons.push(`confluence ×${confluence}`);

  // 5) Discount/Premium — retest in discount for BUY, premium for SELL
  let discountPremium: RetestCandidate["discountPremium"] = "equilibrium";
  if (fibHigh > fibLow) {
    const pos = (c.price - fibLow) / (fibHigh - fibLow);
    if (pos <= 0.4) discountPremium = "discount";
    else if (pos >= 0.6) discountPremium = "premium";
  }
  const dpBonus =
    (isLong && discountPremium === "discount") ||
    (!isLong && discountPremium === "premium")
      ? 15
      : 0;
  if (dpBonus > 0) reasons.push(`${discountPremium} zone`);

  // 6) Distance band — not too tight, not too far
  const distScore =
    c.distance <= atr15 * 0.1
      ? 5
      : c.distance <= atr15 * 0.5
        ? 15
        : c.distance <= atr15 * 1.0
          ? 10
          : 3;

  // 7) Source bonus
  const sourceBonus =
    c.source === "zone"
      ? 20
      : c.source === "fvg"
        ? 18
        : c.source === "ob"
          ? 18
          : c.source === "sweep"
            ? 16
            : c.source === "zone-mid"
              ? 10
              : c.source === "swing"
                ? 8
                : 4;

  // 8) Fallback penalty
  const fallbackPenalty = c.fallback ? -20 : 0;

  // Composite PA score (0-100)
  const paScore = Math.max(
    0,
    Math.min(
      100,
      sourceBonus +
        impulseStrength * 20 +
        freshness * 15 +
        sweepProximity * 15 +
        confluence * 5 +
        dpBonus +
        distScore +
        fallbackPenalty,
    ),
  );

  return {
    ...c,
    paScore,
    freshness,
    impulseStrength,
    sweepProximity,
    confluence,
    discountPremium,
    reasons,
  };
}

interface RetestResult {
  level: RetestCandidate;
  notes: string[];
  considered: string[];
  ranked: RetestCandidate[];
}

function findBestRetest(args: {
  direction: SignalDirection;
  currentPrice: number;
  atr5: number;
  atr15: number;
  spec: PairSpec;
  m15Candles: Candle[];
  m15Zones: SupplyDemandZone[];
  fvgs: any[];
  orderBlocks: any[];
  sweepMSS: SweepMSSResult | null;
  m5Candles: Candle[];
  fibLow: number;
  fibHigh: number;
  fibEquilibrium: number;
}): RetestResult {
  const {
    direction,
    currentPrice,
    atr5,
    atr15,
    spec,
    m15Candles,
    m15Zones,
    fvgs,
    orderBlocks,
    sweepMSS,
    m5Candles,
    fibLow,
    fibHigh,
    fibEquilibrium,
  } = args;

  const isLong = direction === "long";
  const wantZoneType = isLong ? "demand" : "supply";
  const maxDist = Math.max(atr15 * spec.maxRetestAtrMul, spec.maxRetestAbs);

  const isPullbackSide = (p: number) =>
    isLong ? p < currentPrice : p > currentPrice;

  const raw: Array<Omit<RetestCandidate, "paScore" | "freshness" | "impulseStrength" | "sweepProximity" | "confluence" | "discountPremium" | "reasons">> = [];

  // 1) 15m zone edge
  for (const z of m15Zones) {
    if (z.type !== wantZoneType) continue;
    const edge = isLong ? z.bottom : z.top;
    if (!isPullbackSide(edge)) continue;
    const d = Math.abs(currentPrice - edge);
    if (d > maxDist) continue;
    raw.push({
      price: edge,
      label: `15m ${wantZoneType} zone edge`,
      source: "zone",
      distance: d,
      fallback: false,
    });
  }

  // 2) 15m FVG
  for (const f of fvgs) {
    const top = Math.max(f?.top ?? f?.high ?? 0, f?.bottom ?? f?.low ?? 0);
    const bottom = Math.min(f?.top ?? f?.high ?? 0, f?.bottom ?? f?.low ?? 0);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom)
      continue;
    const dir = String(f?.direction ?? f?.type ?? "bullish").toLowerCase();
    const isBullFvg = dir.includes("bull") || dir === "long";
    if (isLong && !isBullFvg) continue;
    if (!isLong && isBullFvg) continue;
    const level = isLong ? top : bottom;
    if (!isPullbackSide(level)) continue;
    const d = Math.abs(currentPrice - level);
    if (d > maxDist) continue;
    raw.push({
      price: level,
      label: `15m ${isBullFvg ? "bullish" : "bearish"} FVG ${isLong ? "top" : "bottom"}`,
      source: "fvg",
      distance: d,
      fallback: false,
    });
  }

  // 3) 15m OB
  for (const o of orderBlocks) {
    const top = Math.max(o?.top ?? o?.high ?? 0, o?.bottom ?? o?.low ?? 0);
    const bottom = Math.min(o?.top ?? o?.high ?? 0, o?.bottom ?? o?.low ?? 0);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom)
      continue;
    const dir = String(o?.direction ?? o?.type ?? "bullish").toLowerCase();
    const isBullOb = dir.includes("bull") || dir === "long";
    if (isLong && !isBullOb) continue;
    if (!isLong && isBullOb) continue;
    const level = isLong ? top : bottom;
    if (!isPullbackSide(level)) continue;
    const d = Math.abs(currentPrice - level);
    if (d > maxDist) continue;
    raw.push({
      price: level,
      label: `15m ${isBullOb ? "bullish" : "bearish"} OB ${isLong ? "top" : "bottom"}`,
      source: "ob",
      distance: d,
      fallback: false,
    });
  }

  // 4) Swept 5m liquidity level
  if (sweepMSS?.found && sweepMSS.sweptLevel != null) {
    const level = sweepMSS.sweptLevel;
    if (isPullbackSide(level)) {
      const d = Math.abs(currentPrice - level);
      if (d <= maxDist) {
        raw.push({
          price: level,
          label: `swept 5m ${isLong ? "low" : "high"}`,
          source: "sweep",
          distance: d,
          fallback: false,
        });
      }
    }
  }

  // 5) 15m zone midpoint if within 0.5×ATR15
  for (const z of m15Zones) {
    if (z.type !== wantZoneType) continue;
    const mid = (z.top + z.bottom) / 2;
    if (!isPullbackSide(mid)) continue;
    const d = Math.abs(currentPrice - mid);
    if (d > atr15 * 0.5) continue;
    raw.push({
      price: mid,
      label: `15m ${wantZoneType} zone mid`,
      source: "zone-mid",
      distance: d,
      fallback: false,
    });
  }

  // Score every candidate
  const scored: RetestCandidate[] = raw.map((c) =>
    scoreRetestCandidate(c, {
      direction,
      currentPrice,
      atr15,
      spec,
      m15Candles,
      m15Zones,
      fvgs,
      orderBlocks,
      sweepMSS,
      fibLow,
      fibHigh,
      fibEquilibrium,
    }),
  );

  // Pick highest PA score
  if (scored.length > 0) {
    scored.sort((a, b) => b.paScore - a.paScore);
    const best = scored[0];
    const notes = [
      `PA retest chosen: ${best.label} @ ${roundToPair(spec, best.price)} · PA score ${best.paScore}/100`,
      `PA factors: impulse=${(best.impulseStrength * 100).toFixed(0)}% · fresh=${(best.freshness * 100).toFixed(0)}% · sweep=${(best.sweepProximity * 100).toFixed(0)}% · confluence=${best.confluence} · ${best.discountPremium}`,
      ...(best.reasons.length ? [`Why: ${best.reasons.join(", ")}`] : []),
    ];
    const considered = scored
      .slice(0, 5)
      .map(
        (c) =>
          `${c.label} @ ${roundToPair(spec, c.price)} → PA ${c.paScore} (src ${c.source}${c.fallback ? ", fallback" : ""})`,
      );
    return { level: best, notes, considered, ranked: scored };
  }

  // 6) Fallback: recent 5m swing low/high
  const m5Swings = detectSwingPoints(m5Candles.slice(-40), 2);
  const wantKind = isLong ? "low" : "high";
  const swingCandidates = m5Swings
    .filter((s) => s.kind === wantKind)
    .map((s) => s.price)
    .filter((p) => isPullbackSide(p))
    .sort((a, b) => Math.abs(currentPrice - a) - Math.abs(currentPrice - b));

  if (swingCandidates.length > 0) {
    const level = swingCandidates[0];
    const d = Math.abs(currentPrice - level);
    const fallback = scoreRetestCandidate(
      {
        price: level,
        label: `recent 5m swing ${isLong ? "low" : "high"}`,
        source: "swing",
        distance: d,
        fallback: true,
      },
      {
        direction,
        currentPrice,
        atr15,
        spec,
        m15Candles,
        m15Zones,
        fvgs,
        orderBlocks,
        sweepMSS,
        fibLow,
        fibHigh,
        fibEquilibrium,
      },
    );
    return {
      level: fallback,
      notes: [
        `PA retest (fallback): ${fallback.label} @ ${roundToPair(spec, level)} · PA ${fallback.paScore}/100 (no formal POI close enough)`,
      ],
      considered: [],
      ranked: [fallback],
    };
  }

  // 7) Last resort: 0.5×ATR5 pullback from current price
  const pullbackStep = Math.max(atr5 * 0.5, spec.maxRetestAbs * 0.25);
  const synth =
    direction === "long"
      ? currentPrice - pullbackStep
      : currentPrice + pullbackStep;
  const d = Math.abs(currentPrice - synth);
  const synthLevel = scoreRetestCandidate(
    {
      price: synth,
      label: `0.5×ATR5 pullback (synthetic)`,
      source: "synthetic",
      distance: d,
      fallback: true,
    },
    {
      direction,
      currentPrice,
      atr15,
      spec,
      m15Candles,
      m15Zones,
      fvgs,
      orderBlocks,
      sweepMSS,
      fibLow,
      fibHigh,
      fibEquilibrium,
    },
  );
  return {
    level: synthLevel,
    notes: [
      `PA retest (synthetic): 0.5×ATR5 pullback @ ${roundToPair(spec, synth)} · PA ${synthLevel.paScore}/100`,
    ],
    considered: [],
    ranked: [synthLevel],
  };
}

// ===== ADAPTIVE 5-CANDLE LOOKBACK SL =======================================

interface FiveCandleSl {
  tf: "M15" | "M30" | "H1";
  anchor: number | null;
  rawAnchor: number | null;
  atr: number;
  buffer: number;
  candidate: number | null;
  distance: number;
  passesChopTest: boolean;
  available: boolean;
  impulseExcluded: boolean;
  impulseRatio: number;
}

function computeFiveCandleSl(
  tf: "M15" | "M30" | "H1",
  tfCandles: Candle[],
  direction: SignalDirection,
  entry: number,
  spec: PairSpec,
): FiveCandleSl {
  const empty: FiveCandleSl = {
    tf,
    anchor: null,
    rawAnchor: null,
    atr: 0,
    buffer: 0,
    candidate: null,
    distance: 0,
    passesChopTest: false,
    available: false,
    impulseExcluded: false,
    impulseRatio: 0,
  };
  if (!tfCandles || tfCandles.length < 5) return empty;

  const window = tfCandles.slice(-5);

  const rawAnchor =
    direction === "long"
      ? Math.min(...window.map((c) => c.low))
      : Math.max(...window.map((c) => c.high));

  const ranges = window.map((c) => c.high - c.low);
  const totalRange = ranges.reduce((s, r) => s + r, 0);
  const maxIdx = ranges.reduce(
    (best, r, i) => (r > ranges[best] ? i : best),
    0,
  );
  const maxRange = ranges[maxIdx] ?? 0;
  const impulseRatio = totalRange > 0 ? maxRange / totalRange : 0;

  let anchor = rawAnchor;
  let impulseExcluded = false;
  if (impulseRatio > 0.40) {
    const remaining = window.filter((_, i) => i !== maxIdx);
    if (remaining.length >= 4) {
      anchor =
        direction === "long"
          ? Math.min(...remaining.map((c) => c.low))
          : Math.max(...remaining.map((c) => c.high));
      impulseExcluded = true;
    }
  }

  const atr = calcATR(tfCandles, 14);
  const buffer = Math.max(atr * spec.slBufferAtrMul, spec.slBufferAbs);
  const candidate =
    direction === "long" ? anchor - buffer : anchor + buffer;
  const distance = Math.abs(entry - candidate);
  const passesChopTest = atr > 0 && distance >= atr * 1.5;

  return {
    tf,
    anchor,
    rawAnchor,
    atr,
    buffer,
    candidate,
    distance,
    passesChopTest,
    available: true,
    impulseExcluded,
    impulseRatio,
  };
}

interface AdaptiveSlResult {
  candidate: number | null;
  chosenTf: "M15" | "M30" | "H1" | null;
  chosenAtr: number;
  chosenAnchor: number | null;
  buffer: number;
  allChoppy: boolean;
  fallthroughLog: string[];
  m15: FiveCandleSl;
  m30: FiveCandleSl;
  h1: FiveCandleSl;
}

function chooseAdaptiveSl(
  m15: Candle[],
  m30: Candle[],
  h1: Candle[],
  direction: SignalDirection,
  entry: number,
  spec: PairSpec,
): AdaptiveSlResult {
  const l15 = computeFiveCandleSl("M15", m15, direction, entry, spec);
  const l30 = computeFiveCandleSl("M30", m30, direction, entry, spec);
  const l1h = computeFiveCandleSl("H1", h1, direction, entry, spec);

  const log: string[] = [];
  let chosen: FiveCandleSl | null = null;
  let allChoppy = false;

  const swingLabel = direction === "long" ? "low" : "high";
  const fmt = (lb: FiveCandleSl, label: string) => {
    const imp = lb.impulseExcluded
      ? ` · impulse-excluded (${(lb.impulseRatio * 100).toFixed(0)}% > 40%)`
      : "";
    return `${label} 5c-${swingLabel}=${roundToPair(spec, lb.anchor!)} (raw ${roundToPair(spec, lb.rawAnchor!)}) · dist ${roundToPair(spec, lb.distance)}${imp}`;
  };

  const tryPick = (lb: FiveCandleSl, name: string): boolean => {
    if (!lb.available) return false;
    if (lb.passesChopTest) {
      chosen = lb;
      log.push(
        `${fmt(lb, `${name} clean`)} ≥ 1.5×ATR_${name} ${roundToPair(spec, lb.atr * 1.5)} → using ${name}`,
      );
      return true;
    }
    log.push(
      `${fmt(lb, `${name} choppy`)} < 1.5×ATR_${name} ${roundToPair(spec, lb.atr * 1.5)} → escalate`,
    );
    return false;
  };

  if (!tryPick(l15, "M15")) {
    if (!tryPick(l30, "M30")) {
      if (!tryPick(l1h, "H1")) {
        const avail = [l15, l30, l1h].filter((x) => x.available);
        if (avail.length) {
          chosen = avail.reduce((a, b) => (a.distance >= b.distance ? a : b));
          allChoppy = true;
          log.push(`All TF choppy → using widest (${fmt(chosen, chosen.tf)})`);
        }
      }
    }
  }

  if (!chosen) {
    return {
      candidate: null,
      chosenTf: null,
      chosenAtr: 0,
      chosenAnchor: null,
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
    chosenAnchor: chosen.anchor,
    buffer: chosen.buffer,
    allChoppy,
    fallthroughLog: log,
    m15: l15,
    m30: l30,
    h1: l1h,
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
  const h1 =
    input.h1Candles && input.h1Candles.length >= 20 ? input.h1Candles : [];
  const h4 =
    input.h4Candles && input.h4Candles.length >= 20 ? input.h4Candles : [];

  if (!m5.length && !m15.length && !m30.length) {
    return {
      setup: null,
      reason: "Not enough candles (need 5m, 15m, or 30m).",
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
    const ref = m5.length ? m5 : m15.length ? m15 : input.candles;
    const last = ref[ref.length - 1];
    direction = last.close >= last.open ? "long" : "short";
    directionSource = "M5-momentum";
  }

  // -------- ATRs --------
  const atr5 = m5.length ? calcATR(m5, 14) : 0;
  const atr15 = m15.length ? calcATR(m15, 14) : 0;
  const refAtr5 = atr5 || atr15 || calcATR(input.candles, 14);
  const refAtr15 = atr15 || atr5 || calcATR(input.candles, 14);

  // -------- TRIGGER --------
  const sweepMSS = m5.length
    ? detectSweepAndMSS(m5, direction, refAtr5, spec)
    : null;

  const warnings: string[] = [];

  // -------- Fibonacci context (for discount/premium check) --------
  const fibCandles =
    m15.length >= 30 ? m15 : m5.length >= 30 ? m5 : input.candles;
  const fibPre = buildTrendFibonacci(
    fibCandles,
    direction,
    currentPrice,
    currentPrice + (direction === "long" ? -refAtr5 : refAtr5),
    refAtr5 * 0.4,
  );
  const fibLow = Math.min(fibPre.swingStart, fibPre.swingEnd);
  const fibHigh = Math.max(fibPre.swingStart, fibPre.swingEnd);
  const fibEquilibrium = (fibLow + fibHigh) / 2;

  // -------- RETEST LEVEL via advanced PA scoring --------
  const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];
  const fvgs: any[] =
    input.m15Overlays?.fvgs ?? (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [];
  const orderBlocks: any[] =
    input.m15Overlays?.orderBlocks ??
    (input.overlays as any)?.orderBlocks ??
    mtf?.orderBlocks ??
    [];

  const retest = findBestRetest({
    direction,
    currentPrice,
    atr5: refAtr5,
    atr15: refAtr15,
    spec,
    m15Candles: m15.length ? m15 : input.candles,
    m15Zones,
    fvgs,
    orderBlocks,
    sweepMSS,
    m5Candles: m5.length ? m5 : input.candles,
    fibLow,
    fibHigh,
    fibEquilibrium,
  });

  const entryE = retest.level.price;
  const entryLevel: "retest" = "retest";
  const zoneSource = retest.level.source;

  // -------- ADAPTIVE SL: M15 → M30 → H1 exact 5-candle lookback --------
  const adaptive = chooseAdaptiveSl(m15, m30, h1, direction, entryE, spec);
  warnings.push(`ℹ️ SL adaptive: ${adaptive.fallthroughLog.join(" · ")}`);

  const chosenTf = adaptive.chosenTf;
  const chosenAtr = adaptive.chosenAtr;
  const chosenAnchor = adaptive.chosenAnchor;
  const buffer = adaptive.buffer;
  const adaptiveCandidate = adaptive.candidate;

  let sweepCandidate: number | null = null;
  if (sweepMSS && sweepMSS.found && sweepMSS.sweptExtreme != null) {
    sweepCandidate =
      direction === "long"
        ? sweepMSS.sweptExtreme - buffer
        : sweepMSS.sweptExtreme + buffer;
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
    stopLossE = direction === "long" ? Math.min(a, b) : Math.max(a, b);
    slBasis = "adaptive+sweep5m";
  }

  const floorDist = Math.max(refAtr5 * spec.slFloorAtrMul, spec.slFloorAbs);
  const capTfAtr = chosenAtr || refAtr15;
  const capDist = Math.max(
    capTfAtr * spec.slCapAtrTfMul,
    refAtr5 * spec.slCapAtr5Mul,
  );

  const dist = Math.abs(entryE - stopLossE);
  if (dist < floorDist) {
    stopLossE = direction === "long" ? entryE - floorDist : entryE + floorDist;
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
    stopLossE = direction === "long" ? entryE - floorDist : entryE + floorDist;
    slBasis = "floor";
  }

  // -------- ORDER TYPE: always LIMIT --------
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel =
    direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  // -------- TARGETS: Fibonacci on the chosen TF's impulse leg --------
  const risk = Math.abs(entryE - stopLossE);
  const minTpDist = Math.max(refAtr5 * 0.4, risk * 0.8);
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

  // Composite final score = 50% PA retest quality + 50% context
  const contextScore = (() => {
    let s = 40;
    if (directionSource === "H4") s += 15;
    if (m15Aligned) s += 15;
    if (usdAligned) s += 5;
    if (sweepMSS?.found) s += 15;
    if (
      slBasis === "m15-5c-swing" ||
      slBasis === "m30-5c-swing" ||
      slBasis === "h1-5c-swing" ||
      slBasis === "adaptive+sweep5m"
    ) {
      s += 10;
    }
    if (sessionGood) s += 5;
    if (adaptive.allChoppy) s -= 10;
    return Math.max(0, Math.min(100, s));
  })();

  const finalScore = Math.round(
    contextScore * 0.5 + retest.level.paScore * 0.5,
  );
  const score = Math.max(0, Math.min(100, finalScore));

  let confidence: Confidence;
  if (score >= 80 && !retest.level.fallback && sweepMSS?.found && m15Aligned) {
    confidence = "HIGH";
  } else if (score >= 55 && !retest.level.fallback) {
    confidence = "MEDIUM";
  } else if (score >= 55) {
    confidence = "MEDIUM";
  } else {
    confidence = "WEAK";
  }

  // NEVER reject — always return the signal
  if (retest.level.fallback) {
    warnings.push(
      `⚠️ Fallback retest level (${retest.level.label}) — no formal 15m POI/FVG/OB/sweep on the pullback side`,
    );
  }
  if (adaptive.allChoppy) {
    warnings.push(
      "⚠️ All SL timeframes (M15/M30/H1) choppy — using widest anchor; consider reducing size",
    );
  }
  if (directionSource !== "H4") {
    warnings.push(`ℹ️ Bias source: ${directionSource}`);
  }

  const entryNote = `PA RETEST: ${retest.level.label}`;

  const slNote =
    slBasis === "m15-5c-swing"
      ? `M15 last-5-candle ${direction === "long" ? "low" : "high"} ± max(${spec.slBufferAtrMul}×ATR_M15, ${spec.slBufferAbs})`
      : slBasis === "m30-5c-swing"
        ? `M30 last-5-candle ${direction === "long" ? "low" : "high"} ± max(${spec.slBufferAtrMul}×ATR_M30, ${spec.slBufferAbs})`
        : slBasis === "h1-5c-swing"
          ? `H1 last-5-candle ${direction === "long" ? "low" : "high"} ± max(${spec.slBufferAtrMul}×ATR_H1, ${spec.slBufferAbs})`
          : slBasis === "adaptive+sweep5m"
            ? `wider of ${chosenTf}-last-5c and 5m sweep extreme ± buffer`
            : slBasis === "sweep5m"
              ? `5m sweep extreme ± buffer`
              : slBasis === "floor"
                ? `floor max(${spec.slFloorAtrMul}×ATR5, ${spec.slFloorAbs})`
                : `cap max(${spec.slCapAtrTfMul}×ATR_${chosenTf ?? "TF"}, ${spec.slCapAtr5Mul}×ATR5)`;

  const lastTimeCandle = m5.length
    ? m5[m5.length - 1]
    : input.candles[input.candles.length - 1];

  const microZoneHalf = Math.max(refAtr5 * 0.35, spec.slFloorAbs);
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
        `PA+SMC SNIPER RETEST — always returns a LIMIT entry`,
        `Asset class: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
        `Bias: 4H ${h4Trend.toUpperCase()} (${directionSource}) · M15 ${m15Trend.toUpperCase()}${m15Aligned ? " ✓" : " ✗"} · Session ${session}${sessionGood ? " ✓" : " ✗"}`,
        `Entry: ${roundToPair(spec, entryE)} · ${signalLabel} · ${entryNote} (${roundToPair(spec, retest.level.distance)} from current price ${roundToPair(spec, currentPrice)})`,
        ...(sweepMSS?.notes ?? []),
        ...retest.notes,
        ...(retest.considered.length ? [`Top retest candidates: ${retest.considered.join(" | ")}`] : []),
        `SL adaptive: ${adaptive.fallthroughLog.join(" · ")}`,
        `SL anchors: chosen=${chosenTf ?? "none"} last-5c-${direction === "long" ? "low" : "high"}=${chosenAnchor != null ? roundToPair(spec, chosenAnchor) : "—"} · swept5m=${sweepMSS?.sweptExtreme != null ? roundToPair(spec, sweepMSS.sweptExtreme) : "—"} · buffer=${roundToPair(spec, buffer)}`,
        `SL: ${roundToPair(spec, stopLossE)} (${slBasis} · ${slNote})`,
        `Fib anchors: ${roundToPair(spec, fib.swingStart)} → ${roundToPair(spec, fib.swingEnd)} (range ${roundToPair(spec, fib.range)})`,
        `TP1: ${roundToPair(spec, tp1)} (1.272 ext) · TP2: ${roundToPair(spec, tp2)} (1.618 ext) · TP3: ${roundToPair(spec, tp3)} (2.618 ext) · TP4: ${roundToPair(spec, tp4)} (4.236 ext)`,
        `R:R → TP1 ${riskReward[0]} · TP2 ${riskReward[1]} · TP3 ${riskReward[2]} · TP4 ${riskReward[3]}`,
        `Score: context=${contextScore}/100 · PA retest=${retest.level.paScore}/100 · final=${score}/100`,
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
        alwaysSignal: true,
        paScoredRetest: true,
        assetClass: spec.cls,
        pipSize: spec.pipSize,
        decimals: spec.decimals,
        analysisTimeframe: "4H",
        setupTimeframe: chosenTf ?? "M15",
        entryTimeframe: "5m",
        entryLevel,
        zoneSource,
        retestLevel: {
          price: retest.level.price,
          label: retest.level.label,
          source: retest.level.source,
          distance: retest.level.distance,
          fallback: retest.level.fallback,
          paScore: retest.level.paScore,
          freshness: retest.level.freshness,
          impulseStrength: retest.level.impulseStrength,
          sweepProximity: retest.level.sweepProximity,
          confluence: retest.level.confluence,
          discountPremium: retest.level.discountPremium,
          reasons: retest.level.reasons,
          candidates: retest.considered,
        },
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
            anchor: adaptive.m15.anchor,
            rawAnchor: adaptive.m15.rawAnchor,
            impulseExcluded: adaptive.m15.impulseExcluded,
            impulseRatio: adaptive.m15.impulseRatio,
            atr: adaptive.m15.atr,
            buffer: adaptive.m15.buffer,
            candidate: adaptive.m15.candidate,
            distance: adaptive.m15.distance,
            passes: adaptive.m15.passesChopTest,
            available: adaptive.m15.available,
          },
          m30: {
            anchor: adaptive.m30.anchor,
            rawAnchor: adaptive.m30.rawAnchor,
            impulseExcluded: adaptive.m30.impulseExcluded,
            impulseRatio: adaptive.m30.impulseRatio,
            atr: adaptive.m30.atr,
            buffer: adaptive.m30.buffer,
            candidate: adaptive.m30.candidate,
            distance: adaptive.m30.distance,
            passes: adaptive.m30.passesChopTest,
            available: adaptive.m30.available,
          },
          h1: {
            anchor: adaptive.h1.anchor,
            rawAnchor: adaptive.h1.rawAnchor,
            impulseExcluded: adaptive.h1.impulseExcluded,
            impulseRatio: adaptive.h1.impulseRatio,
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
          sweepMSS: !!sweepMSS?.found,
          slBehindLiquidity:
            slBasis === "m15-5c-swing" ||
            slBasis === "m30-5c-swing" ||
            slBasis === "h1-5c-swing" ||
            slBasis === "adaptive+sweep5m" ||
            slBasis === "sweep5m",
          sessionGood,
          allChoppy: adaptive.allChoppy,
          fallbackRetest: retest.level.fallback,
          contextScore,
          paScore: retest.level.paScore,
          finalScore: score,
        },
      },
    },
    reason: `PA+SMC SNIPER [${spec.cls.toUpperCase()}]: 4H ${h4Trend.toUpperCase()} → ${direction.toUpperCase()} · ${signalLabel} @ ${roundToPair(spec, entryE)} (${retest.level.label} · PA ${retest.level.paScore}/100${retest.level.fallback ? " · fallback" : ""}) · SL ${roundToPair(spec, stopLossE)} (${slBasis}, ${chosenTf ?? "—"}) · TP1 ${roundToPair(spec, tp1)} / TP2 ${roundToPair(spec, tp2)} / TP3 ${roundToPair(spec, tp3)} · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}