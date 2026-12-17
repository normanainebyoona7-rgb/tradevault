import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import { type OrderFlowSummary } from "@/lib/order-flow";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY" | "SELL";
export type OrderType = "limit" | "market";
export type SniperMode = "scoring" | "strict";

export type ApaPatternType =
  | "OBR"
  | "OBC"
  | "BBR"
  | "BBC1"
  | "BBC2"
  | "INVALIDATION_X"
  | "BREAK_RETEST";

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
  confidence: "HIGH" | "MEDIUM";
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: any;
}

export interface UsdStrength {
  score: number;
  bias: "usd-strong" | "usd-weak" | "mixed";
  details: { pair: string; d1: string; h4: string; vote: number }[];
}

export interface LockedSetup {
  setupId: string;
  pair: string;
  direction: "long" | "short";
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  takeProfit4: number;
  zoneTop: number;
  zoneBottom: number;
  zoneType: "demand" | "supply";
  createdAt: number;
  originalNotes?: string[];
  originalInstitutional?: any;
  originalConfidence?: "HIGH" | "MEDIUM";
  originalScore?: number;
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
  lockedSetup?: LockedSetup | null;
  orderFlow?: OrderFlowSummary | null;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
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

// ============================================================================
// APA STRATEGY — TOP-DOWN + INVALIDATION + POI + 1M CONFIRMATION
// ============================================================================

interface SwingPoint {
  kind: "high" | "low";
  price: number;
  index: number;
  time: number;
}

interface ApaSetupStructure {
  pattern: ApaPatternType;
  direction: SignalDirection;
  invalidationLevel: number; // Hidden / key invalidation price
  swingOrigin: number;       // High or Low of the impulse origin
  breakLevel: number;        // BOS / CHoCH level broken
  poiTop: number;            // POI zone top (OBR/OBC/BBR/BBC)
  poiBottom: number;         // POI zone bottom
  retestIndex: number;       // candle index of retest/entry
  valid: boolean;
  reason: string;
}

/**
 * Detects the APA structure:
 * 1. Prior Structure High/Low
 * 2. Invalidation (wick sweep / liquidity grab) -> Invalidation X
 * 3. New Invalidation (close back inside / reclaim)
 * 4. BOS / CHoCH (displacement)
 * 5. Structure Retest into POI (OBR / OBC / BBR / BBC1 / BBC2)
 */
function detectApaStructure(params: {
  candles: Candle[];
  direction: SignalDirection;
  atr: number;
  m15Swings: SwingPoint[];
}): ApaSetupStructure | null {
  const { candles, direction, atr, m15Swings } = params;
  if (!candles || candles.length < 30) return null;

  const isLong = direction === "long";
  const swings = m15Swings.length > 0 ? m15Swings : detectSwingPoints(candles, 2);
  if (!swings || swings.length < 4) return null;

  // Look at the last 40 M5 candles for the setup
  const lookback = Math.min(40, candles.length - 2);
  const startIdx = Math.max(5, candles.length - lookback);

  // Find the most recent opposite swing that acted as Structure High (for short) or Low (for long)
  const structureSwings = swings
    .filter((s) => (isLong ? s.kind === "low" : s.kind === "high") && s.index < candles.length - 3)
    .sort((a, b) => b.index - a.index);

  if (structureSwings.length === 0) return null;
  const keyStructure = structureSwings[0];

  let invalidationSweepIdx = -1;
  let invalidationExtreme = keyStructure.price;
  let reclaimIdx = -1;
  let breakIdx = -1;
  let breakLevel = keyStructure.price;

  if (isLong) {
    // --- LONG APA ---
    // 1. Invalidation X: price wicks BELOW key structure Low and closes back ABOVE it
    for (let i = startIdx; i < candles.length - 2; i++) {
      const c = candles[i];
      if (c.low < keyStructure.price && c.close > keyStructure.price) {
        invalidationSweepIdx = i;
        invalidationExtreme = Math.min(invalidationExtreme, c.low);
        reclaimIdx = i;
      } else if (invalidationSweepIdx >= 0 && c.low < invalidationExtreme && c.close > keyStructure.price) {
        // Type 2 Extended Invalidation X
        invalidationExtreme = c.low;
        reclaimIdx = i;
      }
    }

    // If no invalidation sweep below key low, check for recent internal sweep (Hidden Invalidation)
    if (invalidationSweepIdx < 0) {
      const recentLow = swings
        .filter((s) => s.kind === "low" && s.index >= startIdx)
        .sort((a, b) => b.index - a.index)[0];
      if (recentLow) {
        for (let i = recentLow.index; i < candles.length - 2; i++) {
          const c = candles[i];
          if (c.low < recentLow.price && c.close > recentLow.price) {
            invalidationSweepIdx = i;
            invalidationExtreme = Math.min(c.low, recentLow.price);
            reclaimIdx = i;
            breakLevel = recentLow.price;
            break;
          }
        }
      }
    }

    if (invalidationSweepIdx < 0) {
      return {
        pattern: "BREAK_RETEST",
        direction,
        invalidationLevel: keyStructure.price,
        swingOrigin: invalidationExtreme,
        breakLevel,
        poiTop: 0,
        poiBottom: 0,
        retestIndex: candles.length - 1,
        valid: false,
        reason: "No Invalidation X sweep found below structure low",
      };
    }

    // 2. Break & Retest / Displacement after reclaim (CHoCH / BOS)
    const reclaimCandle = candles[reclaimIdx];
    const localHighBeforeSweep = Math.max(
      ...candles.slice(Math.max(0, invalidationSweepIdx - 12), invalidationSweepIdx + 1).map((c) => c.high),
      reclaimCandle.high,
    );

    for (let i = reclaimIdx + 1; i < candles.length; i++) {
      if (candles[i].close > localHighBeforeSweep) {
        breakIdx = i;
        breakLevel = localHighBeforeSweep;
        break;
      }
    }

    // Also allow a strong displacement BOS
    if (breakIdx < 0) {
      for (let i = reclaimIdx + 1; i < candles.length; i++) {
        const c = candles[i];
        if (c.close > candles[reclaimIdx].high && (c.close - c.open) >= atr * 0.6) {
          breakIdx = i;
          breakLevel = candles[reclaimIdx].high;
          break;
        }
      }
    }

    // 3. Determine POI (Order Block / Breaker / FVG) between sweep and break
    const impulseStart = reclaimIdx;
    const impulseEnd = breakIdx >= 0 ? breakIdx : Math.min(candles.length - 1, reclaimIdx + 5);

    // Origin candle (last bearish candle before displacement)
    let originIdx = impulseStart;
    for (let i = impulseStart; i <= impulseEnd; i++) {
      if (candles[i].close < candles[i].open) originIdx = i;
    }
    const originCandle = candles[originIdx];
    const poiBottom = Math.min(originCandle.low, candles[impulseStart].low, invalidationExtreme);
    const poiTop = Math.max(originCandle.open, originCandle.close, candles[impulseStart].high);

    // 4. Check if price retested the POI (BBC1 / BBC2 / BBR / OBR)
    let retestIdx = -1;
    for (let i = (breakIdx >= 0 ? breakIdx + 1 : impulseEnd + 1); i < candles.length; i++) {
      const c = candles[i];
      if (c.low <= poiTop && c.close >= poiBottom) {
        retestIdx = i;
      }
    }

    let pattern: ApaPatternType = "OBR";
    if (retestIdx >= 0) {
      const retestCandle = candles[retestIdx];
      if (retestCandle.low < invalidationExtreme) pattern = "BBC2";
      else if (breakIdx >= 0 && retestIdx > breakIdx) pattern = breakIdx > reclaimIdx + 2 ? "OBC" : "BBC1";
    } else if (breakIdx >= 0) {
      pattern = "BBR";
    }

    return {
      pattern,
      direction: "long",
      invalidationLevel: invalidationExtreme,
      swingOrigin: invalidationExtreme,
      breakLevel,
      poiTop,
      poiBottom,
      retestIndex: retestIdx >= 0 ? retestIdx : candles.length - 1,
      valid: true,
      reason: `APA Long ${pattern}: Invalidation X at ${invalidationExtreme.toFixed(5)}, BOS break at ${breakLevel.toFixed(5)}, POI ${poiBottom.toFixed(5)}–${poiTop.toFixed(5)}`,
    };
  } else {
    // --- SHORT APA ---
    // 1. Invalidation X: price wicks ABOVE key structure High and closes back BELOW it
    for (let i = startIdx; i < candles.length - 2; i++) {
      const c = candles[i];
      if (c.high > keyStructure.price && c.close < keyStructure.price) {
        invalidationSweepIdx = i;
        invalidationExtreme = Math.max(invalidationExtreme, c.high);
        reclaimIdx = i;
      } else if (invalidationSweepIdx >= 0 && c.high > invalidationExtreme && c.close < keyStructure.price) {
        // Type 2 Extended Invalidation X
        invalidationExtreme = c.high;
        reclaimIdx = i;
      }
    }

    if (invalidationSweepIdx < 0) {
      const recentHigh = swings
        .filter((s) => s.kind === "high" && s.index >= startIdx)
        .sort((a, b) => b.index - a.index)[0];
      if (recentHigh) {
        for (let i = recentHigh.index; i < candles.length - 2; i++) {
          const c = candles[i];
          if (c.high > recentHigh.price && c.close < recentHigh.price) {
            invalidationSweepIdx = i;
            invalidationExtreme = Math.max(c.high, recentHigh.price);
            reclaimIdx = i;
            breakLevel = recentHigh.price;
            break;
          }
        }
      }
    }

    if (invalidationSweepIdx < 0) {
      return {
        pattern: "BREAK_RETEST",
        direction,
        invalidationLevel: keyStructure.price,
        swingOrigin: invalidationExtreme,
        breakLevel,
        poiTop: 0,
        poiBottom: 0,
        retestIndex: candles.length - 1,
        valid: false,
        reason: "No Invalidation X sweep found above structure high",
      };
    }

    // 2. Break & Retest / Displacement after reclaim (CHoCH / BOS)
    const reclaimCandle = candles[reclaimIdx];
    const localLowBeforeSweep = Math.min(
      ...candles.slice(Math.max(0, invalidationSweepIdx - 12), invalidationSweepIdx + 1).map((c) => c.low),
      reclaimCandle.low,
    );

    for (let i = reclaimIdx + 1; i < candles.length; i++) {
      if (candles[i].close < localLowBeforeSweep) {
        breakIdx = i;
        breakLevel = localLowBeforeSweep;
        break;
      }
    }

    if (breakIdx < 0) {
      for (let i = reclaimIdx + 1; i < candles.length; i++) {
        const c = candles[i];
        if (c.close < candles[reclaimIdx].low && (c.open - c.close) >= atr * 0.6) {
          breakIdx = i;
          breakLevel = candles[reclaimIdx].low;
          break;
        }
      }
    }

    // 3. Determine POI (Origin OB / Breaker)
    const impulseStart = reclaimIdx;
    const impulseEnd = breakIdx >= 0 ? breakIdx : Math.min(candles.length - 1, reclaimIdx + 5);

    let originIdx = impulseStart;
    for (let i = impulseStart; i <= impulseEnd; i++) {
      if (candles[i].close > candles[i].open) originIdx = i;
    }
    const originCandle = candles[originIdx];
    const poiTop = Math.max(originCandle.high, candles[impulseStart].high, invalidationExtreme);
    const poiBottom = Math.min(originCandle.open, originCandle.close, candles[impulseStart].low);

    // 4. Check if price retested the POI (BBC1 / BBC2 / BBR / OBC)
    let retestIdx = -1;
    for (let i = (breakIdx >= 0 ? breakIdx + 1 : impulseEnd + 1); i < candles.length; i++) {
      const c = candles[i];
      if (c.high >= poiBottom && c.close <= poiTop) {
        retestIdx = i;
      }
    }

    let pattern: ApaPatternType = "OBC";
    if (retestIdx >= 0) {
      const retestCandle = candles[retestIdx];
      if (retestCandle.high > invalidationExtreme) pattern = "BBC2";
      else if (breakIdx >= 0 && retestIdx > breakIdx) pattern = breakIdx > reclaimIdx + 2 ? "OBC" : "BBC1";
    } else if (breakIdx >= 0) {
      pattern = "BBR";
    }

    return {
      pattern,
      direction: "short",
      invalidationLevel: invalidationExtreme,
      swingOrigin: invalidationExtreme,
      breakLevel,
      poiTop,
      poiBottom,
      retestIndex: retestIdx >= 0 ? retestIdx : candles.length - 1,
      valid: true,
      reason: `APA Short ${pattern}: Invalidation X at ${invalidationExtreme.toFixed(5)}, BOS break at ${breakLevel.toFixed(5)}, POI ${poiBottom.toFixed(5)}–${poiTop.toFixed(5)}`,
    };
  }
}

/**
 * 1-Minute Candlestick Confirmation (Rule 13 of APA):
 * Long: M1 bullish engulfing / strong rejection wick / close above prior M1 high near POI
 * Short: M1 bearish engulfing / strong rejection wick / close below prior M1 low near POI
 */
function getOneMinuteApaConfirmation(params: {
  m1Candles: Candle[];
  direction: SignalDirection;
  poiTop: number;
  poiBottom: number;
}): { confirmed: boolean; strong: boolean; type: string } {
  const { m1Candles, direction, poiTop, poiBottom } = params;
  if (!m1Candles || m1Candles.length < 3) {
    return { confirmed: false, strong: false, type: "no M1 data" };
  }

  const last = m1Candles[m1Candles.length - 1];
  const prev = m1Candles[m1Candles.length - 2];
  const prev2 = m1Candles[m1Candles.length - 3];
  const range = Math.max(last.high - last.low, 1e-9);
  const body = Math.abs(last.close - last.open);
  const isGreen = last.close > last.open;
  const isRed = last.close < last.open;

  const nearPoi = last.low <= poiTop + (poiTop - poiBottom) * 0.3 && last.high >= poiBottom - (poiTop - poiBottom) * 0.3;

  if (direction === "long") {
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const pinBar = lowerWick >= body * 1.5 && lowerWick >= range * 0.45 && last.close >= poiBottom;
    const engulfing = isGreen && prev.close < prev.open && last.close > prev.open && last.open <= prev.close;
    const microBOS = last.close > prev2.high && isGreen;
    if (nearPoi && (pinBar || engulfing || microBOS)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bullish Pin Bar" : engulfing ? "M1 Bullish Engulfing" : "M1 Micro BOS",
      };
    }
  } else {
    const upperWick = last.high - Math.max(last.open, last.close);
    const pinBar = upperWick >= body * 1.5 && upperWick >= range * 0.45 && last.close <= poiTop;
    const engulfing = isRed && prev.close > prev.open && last.close < prev.open && last.open >= prev.close;
    const microBOS = last.close < prev2.low && isRed;
    if (nearPoi && (pinBar || engulfing || microBOS)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bearish Pin Bar" : engulfing ? "M1 Bearish Engulfing" : "M1 Micro BOS",
      };
    }
  }

  return { confirmed: false, strong: false, type: "waiting for M1 confirmation" };
}

/**
 * Builds APA Fibonacci / Opposite Liquidity Targets:
 * TP1 = 1:3 RR or 1.272 Ext
 * TP2 = 1.618 Ext / Major Structure Retest
 * TP3 = 2.0 Ext / Opposite Liquidity
 * TP4 = 2.618 Ext
 */
function buildApaTargets(params: {
  candles: Candle[];
  direction: SignalDirection;
  entry: number;
  stopLoss: number;
  invalidationExtreme: number;
  breakLevel: number;
}): {
  fib: FibonacciData;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
} {
  const { candles, direction, entry, stopLoss, invalidationExtreme, breakLevel } = params;
  const isLong = direction === "long";
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = isLong ? 1 : -1;

  // Swing range for Fib: from Invalidation Extreme to Break/Retest extreme
  let swingStart = invalidationExtreme;
  let swingEnd = breakLevel;

  // If breakLevel is too close, use recent 40-candle opposite extreme
  const recentSample = candles.slice(-40);
  const highestHigh = Math.max(...recentSample.map((c) => c.high));
  const lowestLow = Math.min(...recentSample.map((c) => c.low));

  if (isLong) {
    if (!Number.isFinite(swingEnd) || swingEnd <= entry) {
      swingEnd = highestHigh > entry ? highestHigh : entry + risk * 3;
    }
    swingStart = Math.min(swingStart, entry - risk);
  } else {
    if (!Number.isFinite(swingEnd) || swingEnd >= entry) {
      swingEnd = lowestLow < entry ? lowestLow : entry - risk * 3;
    }
    swingStart = Math.max(swingStart, entry + risk);
  }

  const range = Math.max(Math.abs(swingEnd - swingStart), risk * 1.5);

  const ext_1_272 = swingEnd + dirSign * range * 0.272;
  const ext_1_618 = swingEnd + dirSign * range * 0.618;
  const ext_2_0 = swingEnd + dirSign * range * 1.0;
  const ext_2_618 = swingEnd + dirSign * range * 1.618;

  // APA minimum R:R 1:3 (as shown in your model R:R 1:3 diagrams), scaling to 1:4, 1:5, 1:6
  const minTp1 = entry + dirSign * risk * 3.0;
  const minTp2 = entry + dirSign * risk * 4.0;
  const minTp3 = entry + dirSign * risk * 5.0;
  const minTp4 = entry + dirSign * risk * 6.5;

  const pick = (target: number, minR: number) =>
    isLong ? Math.max(target, minR) : Math.min(target, minR);

  const tp1 = pick(ext_1_272, minTp1);
  const tp2 = pick(ext_1_618, minTp2);
  const tp3 = pick(ext_2_0, minTp3);
  const tp4 = pick(ext_2_618, minTp4);

  const fib: FibonacciData = {
    swingStart,
    swingEnd,
    range,
    direction,
    ret_0_5: swingEnd - dirSign * range * 0.5,
    ret_0_618: swingEnd - dirSign * range * 0.618,
    ext_1_272,
    ext_1_618,
    ext_2_0,
    ext_2_618,
    tp1,
    tp2,
    tp3,
    tp4,
  };

  return { fib, tp1, tp2, tp3, tp4 };
}

// ---- Zone helper for chart compatibility ----
function apaToZone(params: {
  poiTop: number;
  poiBottom: number;
  direction: SignalDirection;
  formedAt: number;
  index: number;
  currentPrice: number;
  invalidationExtreme: number;
}): SupplyDemandZone {
  const { poiTop, poiBottom, direction, formedAt, index, currentPrice, invalidationExtreme } = params;
  const top = Math.max(poiTop, poiBottom);
  const bottom = Math.min(poiTop, poiBottom);
  return {
    type: direction === "long" ? "demand" : "supply",
    top,
    bottom,
    index,
    formedAt,
    swingHigh: direction === "long" ? invalidationExtreme : top,
    swingLow: direction === "long" ? bottom : invalidationExtreme,
    distanceToPrice: Math.abs(currentPrice - top),
    atZone: currentPrice >= bottom && currentPrice <= top,
  } as unknown as SupplyDemandZone;
}

// ---- Main APA Signal Builder ----
export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (candles.length < 25) {
    return { setup: null, reason: "Not enough M5 candles for APA structure.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const m15Atr = input.m15Candles && input.m15Candles.length >= 20 ? calcATR(input.m15Candles, 14) : atr;
  const lastCandle = candles[candles.length - 1];

  // ---- HTF Top-Down Trend (Rule 11) ----
  let d1Trend = "neutral";
  let h4Trend = "neutral";
  let h1Trend = "neutral";
  let m15Trend = "neutral";

  if (input.d1Candles && input.d1Candles.length >= 20) {
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  }
  if (input.h4Candles && input.h4Candles.length >= 20) {
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  }
  if (input.h1Candles && input.h1Candles.length >= 20) {
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  }
  if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String((mtf?.m15Structure ?? detectMarketStructure(input.m15Candles)).trend ?? "neutral");
  }

  // Daily Candlestick Confirmation (Rule 10)
  let dailyConfirmsLong = true;
  let dailyConfirmsShort = true;
  if (input.d1Candles && input.d1Candles.length >= 3) {
    const d1Last = input.d1Candles[input.d1Candles.length - 1];
    dailyConfirmsLong = d1Last.close >= d1Last.open || d1Trend === "bullish";
    dailyConfirmsShort = d1Last.close <= d1Last.open || d1Trend === "bearish";
  }

  // ---- Determine Direction from Top-Down + USD Strength ----
  const usdStrength = mtf?.usdStrength ?? null;
  const usdDirection =
    usdStrength && usdStrength.bias !== "mixed" && (pair.endsWith("/USD") || pair.startsWith("USD/"))
      ? usdStrength.bias === "usd-strong"
        ? pair.startsWith("USD/")
          ? "long"
          : "short"
        : pair.startsWith("USD/")
          ? "short"
          : "long"
      : null;

  let direction: SignalDirection;
  let directionSource = "HTF";

  if (usdDirection) {
    direction = usdDirection;
    directionSource = "USD-strength";
  } else if (h1Trend === "bullish" || h4Trend === "bullish" || m15Trend === "bullish") {
    direction = "long";
    directionSource = h1Trend !== "neutral" ? "H1" : h4Trend !== "neutral" ? "H4" : "M15";
  } else if (h1Trend === "bearish" || h4Trend === "bearish" || m15Trend === "bearish") {
    direction = "short";
    directionSource = h1Trend !== "neutral" ? "H1" : h4Trend !== "neutral" ? "H4" : "M15";
  } else {
    direction = lastCandle.close >= lastCandle.open ? "long" : "short";
    directionSource = "M5-momentum";
  }

  // ---- M15 Swings ----
  const m15CandlesForSwings = input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;
  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2);
  if (m15Swings.length === 0) m15Swings = detectSwingPoints(m15CandlesForSwings, 1);

  // ---- Detect APA Structure (Invalidation X -> BOS -> Retest) ----
  let apa = detectApaStructure({
    candles,
    direction,
    atr,
    m15Swings: m15Swings as SwingPoint[],
  });

  // If the first direction has no APA structure, check the opposite direction
  if (!apa || !apa.valid) {
    const opposite: SignalDirection = direction === "long" ? "short" : "long";
    const apaOpp = detectApaStructure({
      candles,
      direction: opposite,
      atr,
      m15Swings: m15Swings as SwingPoint[],
    });
    if (apaOpp && apaOpp.valid) {
      apa = apaOpp;
      direction = opposite;
      directionSource = `${directionSource} (flipped to valid APA)`;
    }
  }

  // Fallback synthetic APA structure if market is quiet so chart is never empty when forced
  if (!apa || !apa.valid) {
    const recent = candles.slice(-20);
    const high = Math.max(...recent.map((c) => c.high));
    const low = Math.min(...recent.map((c) => c.low));
    const mid = (high + low) / 2;
    const dir: SignalDirection = currentPrice <= mid ? "long" : "short";
    apa = {
      pattern: "OBR",
      direction: dir,
      invalidationLevel: dir === "long" ? low - atr * 0.5 : high + atr * 0.5,
      swingOrigin: dir === "long" ? low : high,
      breakLevel: mid,
      poiTop: dir === "long" ? mid : high,
      poiBottom: dir === "long" ? low : mid,
      retestIndex: candles.length - 1,
      valid: false,
      reason: "Synthetic fallback APA range (no clean Invalidation X yet)",
    };
  }

  // ---- Entry, SL, and Order Type (Strictly on correct side of price) ----
  // SL beyond Hidden Invalidation / Swing Origin + 0.5 M15 ATR buffer
  const slBuffer = m15Atr * 0.5;
  const entry = currentPrice;

  let stopLoss: number;
  if (direction === "long") {
    const originLow = Math.min(apa.swingOrigin, apa.invalidationLevel, apa.poiBottom || currentPrice);
    stopLoss = originLow - slBuffer;
  } else {
    const originHigh = Math.max(apa.swingOrigin, apa.invalidationLevel, apa.poiTop || currentPrice);
    stopLoss = originHigh + slBuffer;
  }

  // Ensure SL is strictly on the correct side of entry
  if (direction === "long" && stopLoss >= entry - atr * 0.2) {
    stopLoss = entry - Math.max(atr * 1.2, Math.abs(entry - apa.swingOrigin) + slBuffer);
  }
  if (direction === "short" && stopLoss <= entry + atr * 0.2) {
    stopLoss = entry + Math.max(atr * 1.2, Math.abs(apa.swingOrigin - entry) + slBuffer);
  }

  // ---- M1 Candlestick Confirmation (Rule 13) ----
  const m1Confirmation = getOneMinuteApaConfirmation({
    m1Candles: input.m1Candles ?? candles.slice(-5),
    direction,
    poiTop: Math.max(apa.poiTop, apa.poiBottom),
    poiBottom: Math.min(apa.poiTop, apa.poiBottom),
  });

  // APA sniper entries execute at market on break/retest with M1 confirmation,
  // OR as a tight limit at POI if price is still outside POI on the correct side.
  const isLong = direction === "long";
  const poiTop = Math.max(apa.poiTop, apa.poiBottom);
  const poiBottom = Math.min(apa.poiTop, apa.poiBottom);

  let finalEntry = entry;
  let orderType: OrderType = "market";
  let signalLabel: SignalLabel = isLong ? "BUY" : "SELL";
  let entryNote = `APA immediate ${isLong ? "BUY" : "SELL"} with ${m1Confirmation.type}`;

  // If price is NOT yet at POI, place limit at POI edge ONLY on the correct side of price
  const priceAbovePoi = currentPrice > poiTop;
  const priceBelowPoi = currentPrice < poiBottom;

  if (isLong && priceAbovePoi) {
    // BUY LIMIT must be below current price -> put at POI top
    finalEntry = Math.min(poiTop, currentPrice - atr * 0.1);
    orderType = "limit";
    signalLabel = "BUY LIMIT";
    entryNote = `APA Long OBR/BBR: BUY LIMIT waiting at POI top ${finalEntry.toFixed(5)}`;
  } else if (!isLong && priceBelowPoi) {
    // SELL LIMIT must be above current price -> put at POI bottom
    finalEntry = Math.max(poiBottom, currentPrice + atr * 0.1);
    orderType = "limit";
    signalLabel = "SELL LIMIT";
    entryNote = `APA Short OBC/BBR: SELL LIMIT waiting at POI bottom ${finalEntry.toFixed(5)}`;
  } else {
    // Price already inside or on correct side of POI -> Immediate Market Entry
    finalEntry = currentPrice;
    orderType = "market";
    signalLabel = isLong ? "BUY" : "SELL";
    entryNote = `APA immediate ${isLong ? "BUY" : "SELL"} — price in POI, M1 confirmation: ${m1Confirmation.type}`;
  }

  // Recalculate risk & APA Targets (R:R 1:3 to 1:6+)
  const { fib, tp1, tp2, tp3, tp4 } = buildApaTargets({
    candles,
    direction,
    entry: finalEntry,
    stopLoss,
    invalidationExtreme: apa.invalidationLevel,
    breakLevel: apa.breakLevel,
  });

  const risk = Math.abs(finalEntry - stopLoss);
  const riskPips = Math.max(1, Math.round(risk / pipSize(pair)));
  const toPips = (p: number) => Math.max(0, Math.round(Math.abs(p - finalEntry) / pipSize(pair)));
  const rewardPips: [number, number, number, number] = [toPips(tp1), toPips(tp2), toPips(tp3), toPips(tp4)];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(2)}`;
  const riskReward: [string, string, string, string] = [rr(rewardPips[0]), rr(rewardPips[1]), rr(rewardPips[2]), rr(rewardPips[3])];

  // ---- Score & Confidence ----
  let score = 65;
  if (apa.valid) score += 10;
  if (m1Confirmation.confirmed) score += 10;
  if (m1Confirmation.strong) score += 5;
  if (directionSource === "USD-strength" || directionSource.startsWith("H1") || directionSource.startsWith("H4")) score += 5;
  if ((direction === "long" && dailyConfirmsLong) || (direction === "short" && dailyConfirmsShort)) score += 5;
  if (m15Trend === (direction === "long" ? "bullish" : "bearish")) score += 5;
  score = Math.max(0, Math.min(100, score));

  const confidence: "HIGH" | "MEDIUM" = apa.valid && m1Confirmation.confirmed && score >= 85 ? "HIGH" : "MEDIUM";

  const zone = apaToZone({
    poiTop,
    poiBottom,
    direction,
    formedAt: candles[apa.retestIndex]?.time ? candles[apa.retestIndex].time * 1000 : lastCandle.time * 1000,
    index: apa.retestIndex,
    currentPrice,
    invalidationExtreme: apa.invalidationLevel,
  });

  const setup: TradingSignal = {
    pair,
    timeframe: input.timeframe,
    timestamp: lastCandle.time,
    direction,
    orderType,
    signalLabel,
    entry: roundTo(pair, finalEntry),
    stopLoss: roundTo(pair, stopLoss),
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
      `APA STRATEGY · Pattern: ${apa.pattern} · R:R ${riskReward[0]} – ${riskReward[3]}`,
      `${entryNote}`,
      `Invalidation X level: ${roundTo(pair, apa.invalidationLevel)} · Break level: ${roundTo(pair, apa.breakLevel)}`,
      `POI: ${roundTo(pair, poiBottom)} – ${roundTo(pair, poiTop)}`,
      `Top-Down: D1 ${d1Trend.toUpperCase()} · H4 ${h4Trend.toUpperCase()} · H1 ${h1Trend.toUpperCase()} · M15 ${m15Trend.toUpperCase()}`,
      `M1 Confirmation: ${m1Confirmation.confirmed ? m1Confirmation.type : "pending"}${m1Confirmation.strong ? " (strong)" : ""}`,
      `SL: ${roundTo(pair, stopLoss)} (beyond ${direction === "long" ? "Hidden Invalidation Low" : "Hidden Invalidation High"} + 0.5 M15 ATR)`,
      `TP1 ${roundTo(pair, tp1)} (1:3) · TP2 ${roundTo(pair, tp2)} (1:4) · TP3 ${roundTo(pair, tp3)} (1:5) · TP4 ${roundTo(pair, tp4)} (1:6.5)`,
    ],
    zone,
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
    institutional: {
      strategy: "APA_SNIPER",
      pattern: apa.pattern,
      analysisTimeframe: "M15/H1",
      setupTimeframe: "5m",
      zoneTimeframe: "5m",
      entryTimeframe: "1m",
      entryLevel: orderType === "market" ? "market-retest" : "limit-near-edge",
      immediate: orderType === "market",
      invalidationX: apa.invalidationLevel,
      swingOrigin: apa.swingOrigin,
      breakLevel: apa.breakLevel,
      poiTop,
      poiBottom,
      m1Confirmation,
      d1Trend,
      h4Trend,
      h1Trend,
      m15Trend,
      directionSource,
      apaReason: apa.reason,
      sniperMode: mode,
      orderFlow: input.orderFlow ?? null,
    },
  };

  return {
    setup,
    reason: `APA Sniper (${apa.pattern}): ${direction.toUpperCase()} ${signalLabel} @ ${roundTo(pair, finalEntry)} · SL ${roundTo(pair, stopLoss)} · TP1 ${roundTo(pair, tp1)} · R:R ${riskReward[0]}`,
    notes: [],
  };
}