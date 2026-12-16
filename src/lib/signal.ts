import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import { computeOrderFlow, type OrderFlowSummary } from "@/lib/order-flow";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY" | "SELL";
export type OrderType = "limit" | "market";
export type SniperMode = "scoring" | "strict";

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

function directionFromUsdStrength(pair: string, bias: UsdStrength["bias"]): SignalDirection | null {
  if (bias === "mixed") return null;
  const role = pairHasUsd(pair);
  if (!role) return null;
  if (bias === "usd-strong") {
    return role === "quote" ? "short" : "long";
  }
  return role === "quote" ? "long" : "short";
}

// ---- DISCOUNT / PREMIUM (dealing range) ----
function getDealingRange(candles: Candle[]): {
  high: number;
  low: number;
  mid: number;
  range: number;
} | null {
  if (!candles || candles.length < 10) return null;
  const sample = candles.slice(-80);
  let high = -Infinity;
  let low = Infinity;
  for (const c of sample) {
    if (c.high > high) high = c.high;
    if (c.low < low) low = c.low;
  }
  if (!Number.isFinite(high) || !Number.isFinite(low) || high <= low) return null;
  return { high, low, mid: (high + low) / 2, range: high - low };
}

// ---- SWEEP → DISPLACEMENT → RECLAIM SEQUENCE ----
interface SequenceResult {
  ok: boolean;
  sweepIndex: number | null;
  sweepPrice: number | null;
  displacementBars: number;
  displacementAtr: number;
  reclaimed: boolean;
  reason: string;
}

function detectSweepSequence(params: {
  candles: Candle[];
  direction: SignalDirection;
  atr: number;
  lookback?: number;
}): SequenceResult {
  const { candles, direction, atr } = params;
  const lookback = params.lookback ?? 30;
  const fail = (reason: string): SequenceResult => ({
    ok: false,
    sweepIndex: null,
    sweepPrice: null,
    displacementBars: 0,
    displacementAtr: 0,
    reclaimed: false,
    reason,
  });

  if (!candles || candles.length < 12) return fail("not enough candles");
  if (!Number.isFinite(atr) || atr <= 0) return fail("atr invalid");

  const start = Math.max(5, candles.length - lookback);
  const isLong = direction === "long";

  let sweepIndex = -1;
  let sweepPrice = NaN;

  for (let i = start; i < candles.length - 1; i++) {
    const c = candles[i];
    const swingWindow = candles.slice(Math.max(0, i - 8), i);
    if (swingWindow.length < 3) continue;

    const priorHigh = Math.max(...swingWindow.map((x) => x.high));
    const priorLow = Math.min(...swingWindow.map((x) => x.low));

    if (!isLong) {
      const wickedAbove = c.high > priorHigh;
      const closedBack = c.close < priorHigh;
      if (wickedAbove && closedBack) {
        sweepIndex = i;
        sweepPrice = priorHigh;
      }
    } else {
      const wickedBelow = c.low < priorLow;
      const closedBack = c.close > priorLow;
      if (wickedBelow && closedBack) {
        sweepIndex = i;
        sweepPrice = priorLow;
      }
    }
  }

  if (sweepIndex < 0 || !Number.isFinite(sweepPrice)) {
    return fail("no recent liquidity sweep");
  }

  const after = candles.slice(sweepIndex + 1, Math.min(candles.length, sweepIndex + 4));
  if (after.length === 0) return fail("no displacement bars after sweep");

  const sweepCandle = candles[sweepIndex];
  const lastAfter = after[after.length - 1];

  let displacement = 0;
  if (!isLong) {
    displacement = sweepCandle.high - Math.min(...after.map((c) => c.low));
  } else {
    displacement = Math.max(...after.map((c) => c.high)) - sweepCandle.low;
  }
  const displacementAtr = displacement / atr;
  const hasDisplacement = displacementAtr >= 0.8;

  const lastClose = lastAfter.close;
  const reclaimed = isLong ? lastClose > sweepPrice : lastClose < sweepPrice;

  if (!hasDisplacement) {
    return {
      ok: false,
      sweepIndex,
      sweepPrice,
      displacementBars: after.length,
      displacementAtr,
      reclaimed,
      reason: `sweep found but displacement only ${displacementAtr.toFixed(2)}x ATR`,
    };
  }
  if (!reclaimed) {
    return {
      ok: false,
      sweepIndex,
      sweepPrice,
      displacementBars: after.length,
      displacementAtr,
      reclaimed,
      reason: "sweep found but price failed to reclaim the level",
    };
  }

  return {
    ok: true,
    sweepIndex,
    sweepPrice,
    displacementBars: after.length,
    displacementAtr,
    reclaimed,
    reason: "valid sweep → displacement → reclaim",
  };
}

// ---- ZONE FALLBACK CHAIN (never return null if we can synthesize one) ----
interface ZonePick {
  zone: SupplyDemandZone;
  source: "5m" | "15m" | "ob" | "fvg" | "swing" | "synthetic";
  penalty: number;
}

function pickClosestByTop(zones: SupplyDemandZone[], price: number): SupplyDemandZone | null {
  if (!zones || zones.length === 0) return null;
  return [...zones].sort(
    (a, b) => Math.abs(price - a.top) - Math.abs(price - b.top),
  )[0];
}

function zoneFromStructure(
  candles: Candle[],
  type: "demand" | "supply",
): SupplyDemandZone | null {
  if (!candles || candles.length < 10) return null;
  const sample = candles.slice(-40);
  const last = candles[candles.length - 1];
  const isDemand = type === "demand";

  if (isDemand) {
    let lowIdx = -1;
    for (let i = sample.length - 3; i >= 2; i--) {
      const c = sample[i];
      const prev = sample[i - 1];
      const next = sample[i + 1];
      if (c.low < prev.low && c.low < next.low && c.low < last.close) {
        lowIdx = candles.length - sample.length + i;
        break;
      }
    }
    const lvl =
      lowIdx >= 0
        ? candles[lowIdx].low
        : Math.min(...sample.map((c) => c.low));
    const top = lvl + Math.max((last.high - last.low) * 0.25, 1e-9);
    return {
      type: "demand",
      top,
      bottom: lvl,
      index: lowIdx >= 0 ? lowIdx : candles.length - 1,
      formedAt: (lowIdx >= 0 ? candles[lowIdx].time : last.time) * 1000,
      swingHigh: top,
      swingLow: lvl,
      distanceToPrice: Math.abs(last.close - top),
      atZone: last.close >= lvl && last.close <= top,
    } as unknown as SupplyDemandZone;
  }

  let highIdx = -1;
  for (let i = sample.length - 3; i >= 2; i--) {
    const c = sample[i];
    const prev = sample[i - 1];
    const next = sample[i + 1];
    if (c.high > prev.high && c.high > next.high && c.high > last.close) {
      highIdx = candles.length - sample.length + i;
      break;
    }
  }
  const lvl =
    highIdx >= 0
      ? candles[highIdx].high
      : Math.max(...sample.map((c) => c.high));
  const bottom = lvl - Math.max((last.high - last.low) * 0.25, 1e-9);
  return {
    type: "supply",
    top: lvl,
    bottom,
    index: highIdx >= 0 ? highIdx : candles.length - 1,
    formedAt: (highIdx >= 0 ? candles[highIdx].time : last.time) * 1000,
    swingHigh: lvl,
    swingLow: bottom,
    distanceToPrice: Math.abs(last.close - bottom),
    atZone: last.close >= bottom && last.close <= lvl,
  } as unknown as SupplyDemandZone;
}

function syntheticZone(candles: Candle[], type: "demand" | "supply"): SupplyDemandZone {
  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2] ?? last;
  const isDemand = type === "demand";
  const low = Math.min(prev.low, last.low);
  const high = Math.max(prev.high, last.high);
  const pad = Math.max((high - low) * 0.25, 1e-9);
  const top = isDemand ? low + pad : high;
  const bottom = isDemand ? low : high - pad;
  return {
    type,
    top,
    bottom,
    index: candles.length - 1,
    formedAt: last.time * 1000,
    swingHigh: top,
    swingLow: bottom,
    distanceToPrice: Math.abs(last.close - top),
    atZone: true,
  } as unknown as SupplyDemandZone;
}

function resolveZone(params: {
  targetType: "demand" | "supply";
  currentPrice: number;
  m5Zones: SupplyDemandZone[];
  m15Zones: SupplyDemandZone[];
  obs: any[];
  fvgs: any[];
  candles: Candle[];
}): ZonePick {
  const { targetType, currentPrice, m5Zones, m15Zones, obs, fvgs, candles } = params;

  const m5Match = (m5Zones ?? []).filter((z) => z.type === targetType);
  const m5Pick = pickClosestByTop(m5Match, currentPrice);
  if (m5Pick) return { zone: m5Pick, source: "5m", penalty: 0 };

  const m15Match = (m15Zones ?? []).filter((z) => z.type === targetType);
  const m15Pick = pickClosestByTop(m15Match, currentPrice);
  if (m15Pick) return { zone: m15Pick, source: "15m", penalty: 5 };

  const obCandidates = (obs ?? []).filter((o: any) => {
    if (typeof o?.top !== "number" || typeof o?.bottom !== "number") return false;
    const top = Math.max(o.top, o.bottom);
    const bot = Math.min(o.top, o.bottom);
    const below = top < currentPrice;
    const above = bot > currentPrice;
    return targetType === "demand" ? below : above;
  });
  if (obCandidates.length > 0) {
    const ob = [...obCandidates].sort(
      (a: any, b: any) =>
        Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    )[0] as any;
    const top = Math.max(ob.top, ob.bottom);
    const bot = Math.min(ob.top, ob.bottom);
    return {
      zone: {
        type: targetType,
        top,
        bottom: bot,
        index: typeof ob.index === "number" ? ob.index : candles.length - 1,
        formedAt:
          typeof ob.formedAt === "number"
            ? ob.formedAt
            : candles[candles.length - 1].time * 1000,
        swingHigh: top,
        swingLow: bot,
        distanceToPrice: Math.abs(currentPrice - top),
        atZone: currentPrice >= bot && currentPrice <= top,
      } as unknown as SupplyDemandZone,
      source: "ob",
      penalty: 8,
    };
  }

  const fvgCandidates = (fvgs ?? []).filter((f: any) => {
    if (typeof f?.top !== "number" || typeof f?.bottom !== "number") return false;
    const top = Math.max(f.top, f.bottom);
    const bot = Math.min(f.top, f.bottom);
    const below = top < currentPrice;
    const above = bot > currentPrice;
    return targetType === "demand" ? below : above;
  });
  if (fvgCandidates.length > 0) {
    const fv = [...fvgCandidates].sort(
      (a: any, b: any) =>
        Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    )[0] as any;
    const top = Math.max(fv.top, fv.bottom);
    const bot = Math.min(fv.top, fv.bottom);
    return {
      zone: {
        type: targetType,
        top,
        bottom: bot,
        index: typeof fv.index === "number" ? fv.index : candles.length - 1,
        formedAt:
          typeof fv.formedAt === "number"
            ? fv.formedAt
            : candles[candles.length - 1].time * 1000,
        swingHigh: top,
        swingLow: bot,
        distanceToPrice: Math.abs(currentPrice - top),
        atZone: currentPrice >= bot && currentPrice <= top,
      } as unknown as SupplyDemandZone,
      source: "fvg",
      penalty: 10,
    };
  }

  const sw = zoneFromStructure(candles, targetType);
  if (sw) return { zone: sw, source: "swing", penalty: 15 };

  return { zone: syntheticZone(candles, targetType), source: "synthetic", penalty: 25 };
}

// ---- ZONE-ANCHORED ENTRY + SL ----
interface ZoneEntrySLResult {
  entry: number;
  stopLoss: number;
  entryLevel: "limit-near-edge" | "market-retest" | "market-soft-fail" | "synthetic";
  immediate: boolean;
  entryNote: string;
  slBasis: string;
  slNote: string;
}

function computeZoneEntrySL(params: {
  direction: SignalDirection;
  chosenZone: SupplyDemandZone;
  currentPrice: number;
  atr: number;
  m15Atr: number;
  lastCandle: Candle;
  recentCandles: Candle[];
  m15Swings: { kind: "high" | "low"; price: number; index: number }[];
}): ZoneEntrySLResult {
  const { direction, chosenZone, currentPrice, atr, m15Atr, recentCandles, m15Swings } = params;
  const zoneBottom = Math.min(chosenZone.bottom, chosenZone.top);
  const zoneTop = Math.max(chosenZone.bottom, chosenZone.top);

  // Entry buffer: small offset inside the zone so limit fills when price touches the zone
  const entryBuffer = atr * 0.05;
  const slBuffer = m15Atr * 0.5;
  const retestBuffer = atr * 0.5;

  const last3 = recentCandles.slice(-3);

  const zoneIndex =
    typeof chosenZone.index === "number" ? chosenZone.index : recentCandles.length - 1;

  const swingsBeforeZone = (m15Swings ?? []).filter((s) => s.index < zoneIndex);

  const priorSwingHigh = [...swingsBeforeZone]
    .filter((s) => s.kind === "high")
    .sort((a, b) => b.index - a.index)[0];
  const priorSwingLow = [...swingsBeforeZone]
    .filter((s) => s.kind === "low")
    .sort((a, b) => b.index - a.index)[0];

  if (direction === "short") {
    let limitEntry = zoneBottom - entryBuffer;

    // ---- PRICE-SIDE GUARD: a SELL limit must sit ABOVE current price ----
    // If the computed entry is at/below current price, the limit cannot fill as a
    // sell limit (it would fill immediately as a market sell). Fall back to an
    // immediate market entry at the current price.
    if (limitEntry <= currentPrice) {
      const slPrice =
        (priorSwingHigh && priorSwingHigh.price > currentPrice
          ? priorSwingHigh.price
          : Math.max(zoneTop, currentPrice)) + slBuffer;
      return {
        entry: currentPrice,
        stopLoss: slPrice,
        entryLevel: "market-retest",
        immediate: true,
        entryNote: "immediate SELL — price already at/below zone bottom, executing at market",
        slBasis: "zoneTop+0.5M15ATR",
        slNote: "above supply zone top + 0.5 M15 ATR",
      };
    }

    // SL above prior M15 swing high before zone, else zone top, + buffer
    const useSwing = !!(priorSwingHigh && priorSwingHigh.price > zoneTop);
    const swingAnchor = useSwing ? priorSwingHigh!.price : zoneTop;
    const slPrice = swingAnchor + slBuffer;
    const slBasis = useSwing ? "priorSwingHigh+0.5M15ATR" : "zoneTop+0.5M15ATR";
    const slNote = useSwing
      ? "above prior M15 swing high before supply + 0.5 M15 ATR buffer"
      : "above supply zone top + 0.5 M15 ATR";

    const brokeBelowSoft =
      currentPrice < zoneBottom && currentPrice > zoneBottom - retestBuffer;

    const wickedAndRejected = last3.some((c) => {
      const wickedIn = c.high >= zoneBottom && c.low <= zoneTop;
      const closedBelow = c.close < zoneBottom;
      return wickedIn && closedBelow;
    });

    if (brokeBelowSoft || wickedAndRejected) {
      return {
        entry: currentPrice,
        stopLoss: slPrice,
        entryLevel: "market-retest",
        immediate: true,
        entryNote: brokeBelowSoft
          ? "immediate SELL — price broke below supply within 0.5 ATR buffer (zone soft-fail)"
          : "immediate SELL — price wicked into supply and rejected (retest confirmed)",
        slBasis,
        slNote,
      };
    }

    return {
      entry: limitEntry,
      stopLoss: slPrice,
      entryLevel: "limit-near-edge",
      immediate: false,
      entryNote: "SELL LIMIT at supply zone bottom + 0.05 ATR buffer",
      slBasis,
      slNote,
    };
  }

  // LONG
  let limitEntry = zoneTop + entryBuffer;

  // ---- PRICE-SIDE GUARD: a BUY limit must sit BELOW current price ----
  if (limitEntry >= currentPrice) {
    const slPrice =
      (priorSwingLow && priorSwingLow.price < currentPrice
        ? priorSwingLow.price
        : Math.min(zoneBottom, currentPrice)) - slBuffer;
    return {
      entry: currentPrice,
      stopLoss: slPrice,
      entryLevel: "market-retest",
      immediate: true,
      entryNote: "immediate BUY — price already at/above zone top, executing at market",
      slBasis: "zoneBottom-0.5M15ATR",
      slNote: "below demand zone bottom + 0.5 M15 ATR",
    };
  }

  const useSwing = !!(priorSwingLow && priorSwingLow.price < zoneBottom);
  const swingAnchor = useSwing ? priorSwingLow!.price : zoneBottom;
  const slPrice = swingAnchor - slBuffer;
  const slBasis = useSwing ? "priorSwingLow-0.5M15ATR" : "zoneBottom-0.5M15ATR";
  const slNote = useSwing
    ? "below prior M15 swing low before demand − 0.5 M15 ATR buffer"
    : "below demand zone bottom + 0.5 M15 ATR";

  const brokeAboveSoft =
    currentPrice > zoneTop && currentPrice < zoneTop + retestBuffer;

  const wickedAndRejected = last3.some((c) => {
    const wickedIn = c.low <= zoneTop && c.high >= zoneBottom;
    const closedAbove = c.close > zoneTop;
    return wickedIn && closedAbove;
  });

  if (brokeAboveSoft || wickedAndRejected) {
    return {
      entry: currentPrice,
      stopLoss: slPrice,
      entryLevel: "market-retest",
      immediate: true,
      entryNote: brokeAboveSoft
        ? "immediate BUY — price broke above demand within 0.5 ATR buffer (zone soft-fail)"
        : "immediate BUY — price wicked into demand and rejected (retest confirmed)",
      slBasis,
      slNote,
    };
  }

  return {
    entry: limitEntry,
    stopLoss: slPrice,
    entryLevel: "limit-near-edge",
    immediate: false,
    entryNote: "BUY LIMIT above demand zone top + 0.05 ATR buffer",
    slBasis,
    slNote,
  };
}

// ---- Zone confidence (%) ----
function computeZoneConfidence(params: {
  chosenZone: SupplyDemandZone;
  direction: SignalDirection;
  d1Trend: string;
  h4Trend: string;
  h1Trend: string;
  m15Trend: string;
  usdAligned: boolean;
  hasFvgOverlap: boolean;
  hasObOverlap: boolean;
  recentSweep: boolean;
  volumeStrong: boolean;
  pocAligned: boolean;
  deltaAligned: boolean;
  cvdAligned: boolean;
  recentCandles: Candle[];
}): { confidence: number; breakdown: string[] } {
  const {
    chosenZone, direction, d1Trend, h4Trend, h1Trend, m15Trend,
    usdAligned, hasFvgOverlap, hasObOverlap, recentSweep,
    volumeStrong, pocAligned, deltaAligned, cvdAligned,
  } = params;

  let conf = 40;
  const breakdown: string[] = ["base=40"];

  const zoneTop = Math.max(chosenZone.top, chosenZone.bottom);
  const zoneBottom = Math.min(chosenZone.top, chosenZone.bottom);
  const touches = params.recentCandles.slice(-100).filter((c) => {
    const overlaps = c.high >= zoneBottom && c.low <= zoneTop;
    return overlaps;
  }).length;

  if (touches <= 2) { conf += 10; breakdown.push("fresh(+10)"); }
  else if (touches <= 5) { conf += 5; breakdown.push("tested few(+5)"); }
  else { conf -= 5; breakdown.push("heavily tested(-5)"); }

  const dirLong = direction === "long";
  const d1Aligned = (dirLong && d1Trend === "bullish") || (!dirLong && d1Trend === "bearish");
  const h4Aligned = (dirLong && h4Trend === "bullish") || (!dirLong && h4Trend === "bearish");
  const h1Aligned = (dirLong && h1Trend === "bullish") || (!dirLong && h1Trend === "bearish");
  const m15Aligned = (dirLong && m15Trend === "bullish") || (!dirLong && m15Trend === "bearish");

  if (d1Aligned) { conf += 10; breakdown.push("D1 aligned(+10)"); }
  if (h4Aligned) { conf += 8; breakdown.push("H4 aligned(+8)"); }
  if (h1Aligned) { conf += 5; breakdown.push("H1 aligned(+5)"); }
  if (m15Aligned) { conf += 5; breakdown.push("M15 aligned(+5)"); }

  if (usdAligned) { conf += 8; breakdown.push("USD aligned(+8)"); }
  if (hasFvgOverlap) { conf += 5; breakdown.push("FVG overlap(+5)"); }
  if (hasObOverlap) { conf += 5; breakdown.push("OB overlap(+5)"); }
  if (recentSweep) { conf += 5; breakdown.push("liquidity sweep(+5)"); }
  if (volumeStrong) { conf += 5; breakdown.push("volume strong(+5)"); }
  if (pocAligned) { conf += 5; breakdown.push("POC in zone(+5)"); }
  if (deltaAligned) { conf += 3; breakdown.push("delta aligned(+3)"); }
  if (cvdAligned) { conf += 3; breakdown.push("CVD aligned(+3)"); }

  conf = Math.max(0, Math.min(95, conf));
  return { confidence: conf, breakdown };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];

  if (input.lockedSetup) {
    const ls = input.lockedSetup;
    const zone: SupplyDemandZone = {
      type: ls.zoneType,
      top: ls.zoneTop,
      bottom: ls.zoneBottom,
      index: 0,
      formedAt: ls.createdAt,
      swingHigh: ls.zoneTop,
      swingLow: ls.zoneBottom,
      distanceToPrice: Math.abs(currentPrice - ls.entry),
      atZone: currentPrice >= ls.zoneBottom && currentPrice <= ls.zoneTop,
    } as SupplyDemandZone;

    const risk = Math.abs(ls.entry - ls.stopLoss);
    const riskPips = Math.round(risk / pipSize(pair));
    const toPips = (p: number) => Math.round(Math.abs(p - ls.entry) / pipSize(pair));
    const rewardPips: [number, number, number, number] = [
      toPips(ls.takeProfit1),
      toPips(ls.takeProfit2),
      toPips(ls.takeProfit3),
      toPips(ls.takeProfit4),
    ];
    const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
    const riskReward: [string, string, string, string] = [
      rr(rewardPips[0]),
      rr(rewardPips[1]),
      rr(rewardPips[2]),
      rr(rewardPips[3]),
    ];

    const fib: FibonacciData = {
      swingStart: ls.entry,
      swingEnd: ls.takeProfit4,
      range: Math.abs(ls.takeProfit4 - ls.entry),
      direction: ls.direction,
      ret_0_5: ls.entry,
      ret_0_618: ls.entry,
      ext_1_272: ls.takeProfit1,
      ext_1_618: ls.takeProfit2,
      ext_2_0: ls.takeProfit3,
      ext_2_618: ls.takeProfit4,
      tp1: ls.takeProfit1,
      tp2: ls.takeProfit2,
      tp3: ls.takeProfit3,
      tp4: ls.takeProfit4,
    };

    const created = new Date(ls.createdAt);
    const hhmm = `${String(created.getUTCHours()).padStart(2, "0")}:${String(created.getUTCMinutes()).padStart(2, "0")} UTC`;

    return {
      setup: {
        pair,
        timeframe: input.timeframe,
        timestamp: lastCandle.time,
        direction: ls.direction,
        orderType: "limit",
        signalLabel: ls.direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
        entry: ls.entry,
        stopLoss: ls.stopLoss,
        takeProfit1: ls.takeProfit1,
        takeProfit2: ls.takeProfit2,
        takeProfit3: ls.takeProfit3,
        takeProfit4: ls.takeProfit4,
        riskPips,
        rewardPips,
        riskReward,
        confidence: ls.originalConfidence ?? "MEDIUM",
        score: ls.originalScore ?? 75,
        notes: [
          `🔒 LOCKED SETUP — active since ${hhmm}`,
          `Same direction/entry/SL/TP as the original analyze — cannot flip until TP1, SL, or zone invalidation`,
          `Setup ID: ${ls.setupId}`,
          `Entry: ${roundTo(pair, ls.entry)} (limit)`,
          `SL: ${roundTo(pair, ls.stopLoss)}`,
          `TP1 ${roundTo(pair, ls.takeProfit1)} · TP2 ${roundTo(pair, ls.takeProfit2)} · TP3 ${roundTo(pair, ls.takeProfit3)} · TP4 ${roundTo(pair, ls.takeProfit4)}`,
          ...(ls.originalNotes ?? []),
        ],
        zone,
        fibonacci: fib,
        institutional: {
          ...(ls.originalInstitutional ?? {}),
          locked: true,
          lockedSince: ls.createdAt,
          lockedSetupId: ls.setupId,
          sniperMode: mode,
        },
      },
      reason: `Locked setup (${ls.direction}) from ${hhmm} — waiting for TP1 or SL.`,
      notes: [],
    };
  }

  let d1Trend = "neutral";
  let h4Trend = "neutral";
  let h1Trend = "neutral";

  if (input.d1Candles && input.d1Candles.length >= 20) {
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  }
  if (input.h4Candles && input.h4Candles.length >= 20) {
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  }
  if (input.h1Candles && input.h1Candles.length >= 20) {
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  }

  const usdStrength = mtf?.usdStrength ?? null;
  const usdRole = pairHasUsd(pair);
  const usdDirection = usdStrength ? directionFromUsdStrength(pair, usdStrength.bias) : null;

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
  const m15Zones = (input.m15Overlays as any)?.sdZones ?? mtf?.m15Zones ?? [];
  const allObs = (input.overlays as any)?.orderBlocks ?? mtf?.orderBlocks ?? [];
  const allFvgs = (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [];

  let biasOverride = false;

  const zonePick = resolveZone({
    targetType: targetZoneType,
    currentPrice,
    m5Zones,
    m15Zones,
    obs: allObs,
    fvgs: allFvgs,
    candles,
  });

  const chosenZone: SupplyDemandZone = zonePick.zone;
  const zoneSource: "5m" | "15m" | "ob" | "fvg" | "swing" | "synthetic" = zonePick.source;
  const zonePenalty = zonePick.penalty;

  if (chosenZone && !usdDirection) {
    const zoneDir: SignalDirection = chosenZone.type === "demand" ? "long" : "short";
    if (zoneDir !== direction) {
      direction = zoneDir;
      biasOverride = true;
    }
  }

  const confirmationCandles =
    input.m1Candles && input.m1Candles.length >= 10
      ? input.m1Candles
      : candles;
  const confirmationTf = input.m1Candles && input.m1Candles.length >= 10 ? "1m" : "5m";

  const m15CandlesForSwings =
    input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;
  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2);
  if (m15Swings.length === 0) {
    m15Swings = detectSwingPoints(m15CandlesForSwings, 1);
  }
  const m15Atr =
    input.m15Candles && input.m15Candles.length >= 20
      ? calcATR(input.m15Candles, 14)
      : atr;

  const zoneEntrySL = computeZoneEntrySL({
    direction,
    chosenZone,
    currentPrice,
    atr,
    m15Atr,
    lastCandle,
    recentCandles: candles,
    m15Swings,
  });

  const entry = zoneEntrySL.entry;
  const stopLoss = zoneEntrySL.stopLoss;
  const isImmediate = zoneEntrySL.immediate;
  const orderType: OrderType = isImmediate ? "market" : "limit";
  const signalLabel: SignalLabel = isImmediate
    ? direction === "long" ? "BUY" : "SELL"
    : direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  const entryLevel = zoneEntrySL.entryLevel;
  const entryNote = zoneEntrySL.entryNote;
  const slBasis = zoneEntrySL.slBasis;
  const slNote = zoneEntrySL.slNote;

  const fvgs = allFvgs;
  const obs = allObs;
  const sweeps = (input.overlays as any)?.liquiditySweeps ?? mtf?.liquiditySweeps ?? [];

  const confirmation = getCandleConfirmation(confirmationCandles, direction, entry, atr);

  const fibSourceCandles = candles;
  const fib = buildTrendFibonacci(fibSourceCandles, direction, entry, stopLoss);

  const takeProfit1 = fib.tp1;
  const takeProfit2 = fib.tp2;
  const takeProfit3 = fib.tp3;
  const takeProfit4 = fib.tp4;

  const risk = Math.abs(entry - stopLoss);
  const riskPips = Math.round(risk / pipSize(pair));
  const toPips = (p: number) => Math.round(Math.abs(p - entry) / pipSize(pair));
  const rewardPips: [number, number, number, number] = [
    toPips(takeProfit1),
    toPips(takeProfit2),
    toPips(takeProfit3),
    toPips(takeProfit4),
  ];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[1]),
    rr(rewardPips[2]),
    rr(rewardPips[3]),
  ];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";

  const macroAligned =
    (direction === "long" && (h1Trend === "bullish" || h4Trend === "bullish" || d1Trend === "bullish")) ||
    (direction === "short" && (h1Trend === "bearish" || h4Trend === "bearish" || d1Trend === "bearish"));

  const usdAligned =
    !usdRole || !usdStrength
      ? true
      : usdDirection != null && usdDirection === direction;

  const biasAligned = !biasOverride && m15Aligned && (usdRole ? usdAligned : macroAligned);

  const hasFvgOverlap = fvgs.some(
    (f: any) =>
      typeof f?.bottom === "number" &&
      typeof f?.top === "number" &&
      entry >= Math.min(f.bottom, f.top) &&
      entry <= Math.max(f.bottom, f.top),
  );
  const hasObOverlap = obs.some(
    (o: any) =>
      typeof o?.bottom === "number" &&
      typeof o?.top === "number" &&
      entry >= Math.min(o.bottom, o.top) &&
      entry <= Math.max(o.bottom, o.top),
  );

  const recentSweep = sweeps.some(
    (s: any) => typeof s?.index === "number" && s.index >= candles.length - 15,
  );

  const confLast = confirmationCandles[confirmationCandles.length - 1];
  const avgVol =
    confirmationCandles.slice(-20).reduce((s, c) => s + (c.volume ?? 0), 0) / 20;
  const volumeStrong = confLast && avgVol > 0 && (confLast.volume ?? 0) >= avgVol * 1.5;

  const of = input.orderFlow ?? null;
  const deltaAligned = of
    ? (direction === "long" && of.lastDelta > 0) ||
      (direction === "short" && of.lastDelta < 0)
    : true;
  const cvdAligned = of
    ? (direction === "long" && of.cvdSlope > 0) ||
      (direction === "short" && of.cvdSlope < 0)
    : true;
  const absorptionAligned = of
    ? (direction === "long" && of.absorption === "buy") ||
      (direction === "short" && of.absorption === "sell")
    : false;
  const stackedAligned = of
    ? (direction === "long" && of.stackedImbalance === "buy") ||
      (direction === "short" && of.stackedImbalance === "sell")
    : false;
  const divergenceAgainst = of
    ? (direction === "long" && of.divergence === "bearish") ||
      (direction === "short" && of.divergence === "bullish")
    : false;

  const midEntry = entryLevel === "limit-near-edge";

  const dealingRangeM15 = getDealingRange(m15CandlesForSwings);
  const dealingRangeM5 = getDealingRange(candles);
  const dealing = dealingRangeM15 ?? dealingRangeM5;
  const inDiscount = dealing ? currentPrice < dealing.mid : true;
  const inPremium = dealing ? currentPrice > dealing.mid : true;
  const discountPremiumOk = direction === "long" ? inDiscount : inPremium;

  const sequence = detectSweepSequence({
    candles,
    direction,
    atr,
    lookback: 30,
  });

  const swingPointsForTp = detectSwingPoints(candles, 2);
  const nextOppositeSwing = swingPointsForTp
    .filter((s) =>
      direction === "long"
        ? s.kind === "high" && s.price > entry
        : s.kind === "low" && s.price < entry,
    )
    .sort((a, b) =>
      direction === "long" ? a.price - b.price : b.price - a.price,
    )[0];
  const tp1BlockedByLiquidity =
    !!nextOppositeSwing &&
    (direction === "long"
      ? takeProfit1 > nextOppositeSwing.price
      : takeProfit1 < nextOppositeSwing.price);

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
    pocAligned: false,
    rrOk: rewardPips[0] >= riskPips * 2,
    deltaAligned,
    cvdAligned,
    absorptionAligned,
    stackedAligned,
    divergenceAgainst,
    discountPremiumOk,
    sweepSequence: sequence.ok,
    sweepDisplacement: sequence.displacementAtr >= 0.8,
    sweepReclaimed: sequence.reclaimed,
    tp1ClearOfLiquidity: !tp1BlockedByLiquidity,
  };

  if (mode === "strict" && usdRole && usdStrength && usdStrength.bias !== "mixed" && !usdAligned) {
    return {
      setup: null,
      reason: `Strict mode blocked — ${pair} contradicts global USD strength (${usdStrength.bias}).`,
      notes: [],
    };
  }

  const strictPassed = isImmediate
    ? gates.biasAligned &&
      gates.m15Aligned &&
      gates.usdAligned &&
      gates.discountPremiumOk &&
      gates.sweepSequence &&
      !gates.divergenceAgainst
    : gates.biasAligned &&
      gates.m15Aligned &&
      gates.midEntry &&
      gates.confirmation &&
      gates.strongConfirmation &&
      gates.sessionGood &&
      gates.discountPremiumOk &&
      gates.sweepSequence &&
      gates.tp1ClearOfLiquidity &&
      (gates.fvgOverlap || gates.obOverlap) &&
      gates.liquiditySweep &&
      gates.volumeStrong &&
      gates.rrOk &&
      gates.usdAligned &&
      gates.deltaAligned &&
      gates.cvdAligned &&
      !gates.divergenceAgainst;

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
  if (gates.rrOk) score += 5;
  if (gates.deltaAligned) score += 5;
  if (gates.cvdAligned) score += 5;
  if (gates.absorptionAligned) score += 10;
  if (gates.stackedAligned) score += 5;
  if (gates.divergenceAgainst) score -= 10;
  if (isImmediate) score += 5;
  if (gates.discountPremiumOk) score += 8;
  else score -= 5;
  if (gates.sweepSequence) score += 12;
  if (gates.sweepDisplacement) score += 5;
  if (gates.tp1ClearOfLiquidity) score += 5;
  score -= zonePenalty;
  score = Math.max(0, Math.min(100, score));

  const highProfile = gates.midEntry && gates.confirmation && gates.sessionGood;
  const confidence: "HIGH" | "MEDIUM" = highProfile && score >= 80 ? "HIGH" : "MEDIUM";

  const zoneConf = computeZoneConfidence({
    chosenZone,
    direction,
    d1Trend,
    h4Trend,
    h1Trend,
    m15Trend,
    usdAligned,
    hasFvgOverlap,
    hasObOverlap,
    recentSweep,
    volumeStrong,
    pocAligned: poc != null && poc >= chosenZone.bottom && poc <= chosenZone.top,
    deltaAligned,
    cvdAligned,
    recentCandles: candles,
  });

  const usdNote = usdStrength
    ? `USD strength: score ${usdStrength.score} (${usdStrength.bias})${usdRole ? ` · pair ${usdAligned ? "aligned" : "conflicts"}` : ""}`
    : "USD strength: n/a";

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastCandle.time,
      direction,
      orderType,
      signalLabel,
      entry: roundTo(pair, entry),
      stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, takeProfit1),
      takeProfit2: roundTo(pair, takeProfit2),
      takeProfit3: roundTo(pair, takeProfit3),
      takeProfit4: roundTo(pair, takeProfit4),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `Mode: ${mode.toUpperCase()} · score ${score}/100 · ${confidence}`,
        `Zone confidence: ${zoneConf.confidence}% · [${zoneConf.breakdown.join(", ")}]`,
        `Order: ${signalLabel} (${orderType.toUpperCase()})${isImmediate ? " — IMMEDIATE" : " — pending"}`,
        `Direction source: ${directionSource}${biasOverride ? " (zone override)" : ""}`,
        usdNote,
        `D1: ${d1Trend.toUpperCase()} · H4: ${h4Trend.toUpperCase()} · H1: ${h1Trend.toUpperCase()} · M15: ${m15Trend.toUpperCase()}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone.bottom)} – ${roundTo(pair, chosenZone.top)}`,
        poc != null
          ? `Volume Profile: POC ${roundTo(pair, poc)} · VAH ${vah != null ? roundTo(pair, vah) : "—"} · VAL ${val != null ? roundTo(pair, val) : "—"}`
          : "Volume Profile: n/a",
        `Entry: ${roundTo(pair, entry)} (${entryNote})`,
        `Candle confirmation (${confirmationTf}): ${confirmation.confirmed ? confirmation.type : "none"}${confirmation.strong ? " (strong)" : ""}`,
        `Session: ${session}${sessionGood ? " ✓" : " ✗"} · Sweep: ${recentSweep ? "yes" : "no"} · FVG: ${hasFvgOverlap ? "yes" : "no"} · OB: ${hasObOverlap ? "yes" : "no"} · Vol: ${volumeStrong ? "yes" : "no"}`,
        `Sweep sequence: ${sequence.ok ? "✓" : "✗"} · ${sequence.reason} · displacement ${sequence.displacementAtr.toFixed(2)}x ATR`,
        `Dealing range: ${dealing ? `${roundTo(pair, dealing.low)} – ${roundTo(pair, dealing.high)} (mid ${roundTo(pair, dealing.mid)})` : "n/a"} · ${direction === "long" ? (inDiscount ? "discount ✓" : "premium ✗") : (inPremium ? "premium ✓" : "discount ✗")}`,
        `Zone source: ${zoneSource.toUpperCase()}${zonePenalty > 0 ? ` (fallback −${zonePenalty} score)` : ""}`,
        of
          ? `Order Flow: Δ ${of.lastDeltaPct >= 0 ? "+" : ""}${of.lastDeltaPct.toFixed(0)}% · CVD ${of.cvdSlope >= 0 ? "↗" : "↘"} · Absorb ${of.absorption ?? "—"} · Diverg ${of.divergence ?? "—"} · Stack ${of.stackedImbalance ?? "—"}`
          : "Order Flow: n/a",
        `SL: ${roundTo(pair, stopLoss)} (${slNote})`,
        `TP1 ${roundTo(pair, takeProfit1)} (1.272) · TP2 ${roundTo(pair, takeProfit2)} (1.618) · TP3 ${roundTo(pair, takeProfit3)} (2.0) · TP4 ${roundTo(pair, takeProfit4)} (2.618)`,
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
        tp1: roundTo(pair, fib.tp1),
        tp2: roundTo(pair, fib.tp2),
        tp3: roundTo(pair, fib.tp3),
        tp4: roundTo(pair, fib.tp4),
      },
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        zoneTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: slBasis,
        slBasis,
        entryLevel,
        immediate: isImmediate,
        tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
        directionSource,
        d1Trend,
        h4Trend,
        h1Trend,
        m15Aligned,
        usdRole,
        usdStrength,
        usdAligned,
        biasOverride,
        zoneConfidence: zoneConf.confidence,
        zoneConfidenceBreakdown: zoneConf.breakdown,
        zoneSource,
        zonePenalty,
        volumeProfile: vp,
        sniperMode: mode,
        gates,
        sequence,
        dealingRange: dealing,
        discountPremiumOk,
        tp1BlockedByLiquidity,
        candleConfirmation: {
          tf: confirmationTf,
          confirmed: confirmation.confirmed,
          strong: confirmation.strong,
          type: confirmation.type,
        },
        orderFlow: of,
      },
    },
    reason: `MTF Sniper (${mode}): ${direction.toUpperCase()} (${directionSource}) score=${score} · zoneConf=${zoneConf.confidence}% · zone=${zoneSource}${isImmediate ? " · IMMEDIATE" : ""}${usdStrength ? ` · USD ${usdStrength.bias}` : ""} · ${slNote}.`,
    notes: [],
  };
}