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

export type ApaPatternType = "OBR" | "OBC" | "BBR" | "BBC1" | "BBC2";
export type InvalidationXType = "type1-standard" | "type2-extended";
export type NewInvalidationType = "type1-minor" | "type2-major" | "type3-complete";
export type StructureRetestType = "main" | "major";
export type MarketRegime = "uptrend" | "downtrend" | "consolidation";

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

interface SwingPoint {
  kind: "high" | "low";
  price: number;
  index: number;
  time: number;
}

interface ApaCompleteSetup {
  pattern: ApaPatternType;
  direction: SignalDirection;
  invalidationX: number;
  invalidationXType: InvalidationXType;
  newInvalidationType: NewInvalidationType | null;
  hiddenInvalidation: number;
  hiddenStructureLevel: number;
  structureRetestType: StructureRetestType;
  breakLevel: number;
  poiTop: number;
  poiBottom: number;
  retestIndex: number;
  strict: boolean;
  regime: MarketRegime;
  reason: string;
}

function detectRegime(candles: Candle[], atr: number): MarketRegime {
  if (!candles || candles.length < 30) return "consolidation";
  const sample = candles.slice(-50);
  const highs = sample.map((c) => c.high);
  const lows = sample.map((c) => c.low);
  const range = Math.max(...highs) - Math.min(...lows);
  const close = sample[sample.length - 1].close;
  const open = sample[0].open;
  const netMove = Math.abs(close - open) / Math.max(range, 1e-9);

  const swings = detectSwingPoints(candles, 2);
  const recent = swings.filter((s) => s.index >= candles.length - 40);
  const highSwings = recent.filter((s) => s.kind === "high");
  const lowSwings = recent.filter((s) => s.kind === "low");

  let hh = 0,
    hl = 0,
    lh = 0,
    ll = 0;
  for (let i = 1; i < highSwings.length; i++) {
    if (highSwings[i].price > highSwings[i - 1].price) hh++;
    else lh++;
  }
  for (let i = 1; i < lowSwings.length; i++) {
    if (lowSwings[i].price > lowSwings[i - 1].price) hl++;
    else ll++;
  }
  const bullScore = hh + hl;
  const bearScore = lh + ll;
  const rangeInAtr = range / Math.max(atr, 1e-9);

  if (rangeInAtr < 8 || netMove < 0.18) return "consolidation";
  if (bullScore >= bearScore + 2 && netMove > 0.25) return "uptrend";
  if (bearScore >= bullScore + 2 && netMove > 0.25) return "downtrend";
  return "consolidation";
}

function detectApaComplete(params: {
  candles: Candle[];
  direction: SignalDirection;
  atr: number;
  m15Swings: SwingPoint[];
}): ApaCompleteSetup | null {
  const { candles, direction, atr, m15Swings } = params;
  if (candles.length < 40) return null;

  const isLong = direction === "long";
  const swings = m15Swings.length >= 4 ? m15Swings : (detectSwingPoints(candles, 2) as SwingPoint[]);
  if (!swings || swings.length < 4) return null;

  const regime = detectRegime(candles, atr);

  const lookback = Math.min(50, candles.length - 3);
  const startIdx = Math.max(5, candles.length - lookback);

  const keyStructure = swings
    .filter((s) => (isLong ? s.kind === "low" : s.kind === "high") && s.index < candles.length - 3)
    .sort((a, b) => b.index - a.index)[0];
  if (!keyStructure) return null;

  let invIdx = -1;
  let invExtreme = keyStructure.price;
  let invCount = 0;

  for (let i = startIdx; i < candles.length - 1; i++) {
    const c = candles[i];
    if (isLong) {
      if (c.low < keyStructure.price && c.close > keyStructure.price) {
        invIdx = i;
        invExtreme = Math.min(invExtreme, c.low);
        invCount++;
      } else if (invIdx >= 0 && c.low < invExtreme && c.close > keyStructure.price) {
        invExtreme = c.low;
        invCount++;
      }
    } else {
      if (c.high > keyStructure.price && c.close < keyStructure.price) {
        invIdx = i;
        invExtreme = Math.max(invExtreme, c.high);
        invCount++;
      } else if (invIdx >= 0 && c.high > invExtreme && c.close < keyStructure.price) {
        invExtreme = c.high;
        invCount++;
      }
    }
  }
  if (invIdx < 0) return null;

  const invalidationXType: InvalidationXType = invCount >= 2 ? "type2-extended" : "type1-standard";

  const reclaimCandle = candles[invIdx];
  const reclaimDist = isLong
    ? reclaimCandle.close - keyStructure.price
    : keyStructure.price - reclaimCandle.close;
  const sweepRange = isLong ? keyStructure.price - invExtreme : invExtreme - keyStructure.price;

  let newInvalidationType: NewInvalidationType;
  if (reclaimDist >= sweepRange) newInvalidationType = "type3-complete";
  else if (reclaimDist >= atr) newInvalidationType = "type2-major";
  else newInvalidationType = "type1-minor";

  let breakIdx = -1;
  let breakLevel = keyStructure.price;

  if (isLong) {
    const localHigh = Math.max(
      ...candles.slice(Math.max(0, invIdx - 10), invIdx + 1).map((c) => c.high),
      reclaimCandle.high,
    );
    for (let i = invIdx + 1; i < candles.length; i++) {
      const c = candles[i];
      if (c.close > localHigh && c.close - c.open >= atr * 0.5) {
        breakIdx = i;
        breakLevel = localHigh;
        break;
      }
    }
  } else {
    const localLow = Math.min(
      ...candles.slice(Math.max(0, invIdx - 10), invIdx + 1).map((c) => c.low),
      reclaimCandle.low,
    );
    for (let i = invIdx + 1; i < candles.length; i++) {
      const c = candles[i];
      if (c.close < localLow && c.open - c.close >= atr * 0.5) {
        breakIdx = i;
        breakLevel = localLow;
        break;
      }
    }
  }
  if (breakIdx < 0) return null;

  const hiddenInvalidation = invExtreme;
  const hiddenStructureCandle = candles[invIdx];
  const hiddenStructureLevel = isLong
    ? Math.min(hiddenStructureCandle.open, hiddenStructureCandle.close)
    : Math.max(hiddenStructureCandle.open, hiddenStructureCandle.close);

  const impulseStart = invIdx;
  const impulseEnd = breakIdx;
  let originIdx = impulseStart;
  for (let i = impulseStart; i <= impulseEnd; i++) {
    if (isLong ? candles[i].close < candles[i].open : candles[i].close > candles[i].open) {
      originIdx = i;
    }
  }
  const origin = candles[originIdx];
  const invCandle = candles[invIdx];

  const poiBottom = isLong
    ? Math.min(origin.low, invCandle.low, invExtreme)
    : Math.min(origin.open, origin.close, invCandle.low);
  const poiTop = isLong
    ? Math.max(origin.open, origin.close, invCandle.high)
    : Math.max(origin.high, invCandle.high, invExtreme);

  if (!Number.isFinite(poiTop) || !Number.isFinite(poiBottom) || poiTop <= poiBottom) return null;

  let retestIdx = -1;
  let retestCount = 0;
  for (let i = breakIdx + 1; i < candles.length; i++) {
    const c = candles[i];
    if (isLong ? c.low <= poiTop && c.close >= poiBottom : c.high >= poiBottom && c.close <= poiTop) {
      retestIdx = i;
      retestCount++;
    }
  }
  if (retestIdx < 0) return null;

  const structureRetestType: StructureRetestType = retestCount === 1 ? "main" : "major";

  const retestCandle = candles[retestIdx];
  const brokeInvalidation = isLong
    ? retestCandle.low < invExtreme
    : retestCandle.high > invExtreme;

  let pattern: ApaPatternType;
  if (brokeInvalidation) pattern = "BBC2";
  else if (breakIdx - invIdx > 3) pattern = "OBC";
  else pattern = "BBC1";

  return {
    pattern,
    direction,
    invalidationX: invExtreme,
    invalidationXType,
    newInvalidationType,
    hiddenInvalidation,
    hiddenStructureLevel,
    structureRetestType,
    breakLevel,
    poiTop,
    poiBottom,
    retestIndex: retestIdx,
    strict: true,
    regime,
    reason: `APA ${pattern} · ${invalidationXType} Inv X · ${newInvalidationType} New Inv · ${structureRetestType} Retest · Regime ${regime.toUpperCase()}`,
  };
}

// Always-signal fallback: build an APA POI setup from current structure when strict APA isn't fully present
function buildApaFromStructure(params: {
  candles: Candle[];
  currentPrice: number;
  direction: SignalDirection;
  atr: number;
  m15Swings: SwingPoint[];
  orderBlocks: any[];
  fvgs: any[];
}): ApaCompleteSetup {
  const { candles, currentPrice, direction, atr, m15Swings, orderBlocks, fvgs } = params;
  const isLong = direction === "long";

  const sample = candles.slice(-40);
  const recentHigh = Math.max(...sample.map((c) => c.high));
  const recentLow = Math.min(...sample.map((c) => c.low));
  const regime = detectRegime(candles, atr);

  const swings = m15Swings.length >= 2 ? m15Swings : (detectSwingPoints(candles, 2) as SwingPoint[]);
  const targetSwing = swings
    .filter((s) => (isLong ? s.kind === "low" : s.kind === "high"))
    .sort((a, b) => b.index - a.index)[0];

  const obCandidates = (orderBlocks ?? []).filter((o: any) => {
    if (typeof o?.top !== "number" || typeof o?.bottom !== "number") return false;
    const top = Math.max(o.top, o.bottom);
    const bot = Math.min(o.top, o.bottom);
    return isLong ? top <= currentPrice : bot >= currentPrice;
  });
  const fvgCandidates = (fvgs ?? []).filter((f: any) => {
    if (typeof f?.top !== "number" || typeof f?.bottom !== "number") return false;
    const top = Math.max(f.top, f.bottom);
    const bot = Math.min(f.top, f.bottom);
    return isLong ? top <= currentPrice : bot >= currentPrice;
  });

  let poiTop = 0;
  let poiBottom = 0;
  let pattern: ApaPatternType = isLong ? "OBR" : "OBC";
  let breakLevel = isLong ? recentHigh : recentLow;
  let invalidationX = isLong ? recentLow : recentHigh;

  if (obCandidates.length > 0) {
    const ob: any = [...obCandidates].sort(
      (a: any, b: any) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    )[0];
    poiTop = Math.max(ob.top, ob.bottom);
    poiBottom = Math.min(ob.top, ob.bottom);
    pattern = isLong ? "OBR" : "OBC";
  } else if (fvgCandidates.length > 0) {
    const fv: any = [...fvgCandidates].sort(
      (a: any, b: any) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    )[0];
    poiTop = Math.max(fv.top, fv.bottom);
    poiBottom = Math.min(fv.top, fv.bottom);
    pattern = isLong ? "BBR" : "BBC1";
  } else if (targetSwing) {
    const lvl = targetSwing.price;
    const pad = Math.max((recentHigh - recentLow) * 0.1, atr * 0.4);
    poiTop = lvl + pad;
    poiBottom = lvl - pad;
    pattern = isLong ? "BBR" : "BBC1";
  } else {
    const mid = (recentHigh + recentLow) / 2;
    const pad = Math.max((recentHigh - recentLow) * 0.1, atr * 0.4);
    poiTop = mid + pad;
    poiBottom = mid - pad;
    pattern = isLong ? "OBR" : "OBC";
  }

  invalidationX = isLong ? Math.min(recentLow, poiBottom) : Math.max(recentHigh, poiTop);

  return {
    pattern,
    direction,
    invalidationX,
    invalidationXType: "type1-standard",
    newInvalidationType: "type1-minor",
    hiddenInvalidation: invalidationX,
    hiddenStructureLevel: isLong ? poiBottom : poiTop,
    structureRetestType: "main",
    breakLevel,
    poiTop,
    poiBottom,
    retestIndex: candles.length - 1,
    strict: false,
    regime,
    reason: `APA ${pattern} structure-based POI ${poiBottom.toFixed(5)} – ${poiTop.toFixed(5)} · Regime ${regime.toUpperCase()}`,
  };
}

function getM1Confirmation(params: {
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

  const nearPoi =
    last.low <= poiTop + (poiTop - poiBottom) * 0.35 &&
    last.high >= poiBottom - (poiTop - poiBottom) * 0.35;

  if (direction === "long") {
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const pinBar = lowerWick >= body * 1.5 && lowerWick >= range * 0.45 && last.close >= poiBottom;
    const engulfing = isGreen && prev.close < prev.open && last.close > prev.open && last.open <= prev.close;
    const microBos = isGreen && last.close > prev2.high;
    if (nearPoi && (pinBar || engulfing || microBos)) {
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
    const microBos = isRed && last.close < prev2.low;
    if (nearPoi && (pinBar || engulfing || microBos)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bearish Pin Bar" : engulfing ? "M1 Bearish Engulfing" : "M1 Micro BOS",
      };
    }
  }
  return { confirmed: false, strong: false, type: "awaiting M1 confirmation" };
}

function buildApaTargets(params: {
  candles: Candle[];
  direction: SignalDirection;
  entry: number;
  stopLoss: number;
  invalidationX: number;
  breakLevel: number;
}): { fib: FibonacciData; tp1: number; tp2: number; tp3: number; tp4: number } {
  const { candles, direction, entry, stopLoss, invalidationX, breakLevel } = params;
  const isLong = direction === "long";
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = isLong ? 1 : -1;

  const sample = candles.slice(-40);
  const highest = Math.max(...sample.map((c) => c.high));
  const lowest = Math.min(...sample.map((c) => c.low));

  let swingStart = invalidationX;
  let swingEnd = breakLevel;

  if (isLong) {
    if (!Number.isFinite(swingEnd) || swingEnd <= entry) {
      swingEnd = highest > entry ? highest : entry + risk * 3;
    }
    swingStart = Math.min(swingStart, entry - risk);
  } else {
    if (!Number.isFinite(swingEnd) || swingEnd >= entry) {
      swingEnd = lowest < entry ? lowest : entry - risk * 3;
    }
    swingStart = Math.max(swingStart, entry + risk);
  }

  const range = Math.max(Math.abs(swingEnd - swingStart), risk * 2);

  const ext_1_272 = swingEnd + dirSign * range * 0.272;
  const ext_1_618 = swingEnd + dirSign * range * 0.618;
  const ext_2_0 = swingEnd + dirSign * range * 1.0;
  const ext_2_618 = swingEnd + dirSign * range * 1.618;

  const minTp1 = entry + dirSign * risk * 3.0;
  const minTp2 = entry + dirSign * risk * 4.5;
  const minTp3 = entry + dirSign * risk * 6.0;
  const minTp4 = entry + dirSign * risk * 8.0;

  const pick = (target: number, minR: number) => (isLong ? Math.max(target, minR) : Math.min(target, minR));

  const tp1 = pick(ext_1_272, minTp1);
  const tp2 = pick(ext_1_618, minTp2);
  const tp3 = pick(ext_2_0, minTp3);
  const tp4 = pick(ext_2_618, minTp4);

  return {
    tp1,
    tp2,
    tp3,
    tp4,
    fib: {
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
    },
  };
}

function apaToZone(params: {
  poiTop: number;
  poiBottom: number;
  direction: SignalDirection;
  formedAt: number;
  index: number;
  currentPrice: number;
  invalidationX: number;
}): SupplyDemandZone {
  const { poiTop, poiBottom, direction, formedAt, index, currentPrice, invalidationX } = params;
  const top = Math.max(poiTop, poiBottom);
  const bottom = Math.min(poiTop, poiBottom);
  return {
    type: direction === "long" ? "demand" : "supply",
    top,
    bottom,
    index,
    formedAt,
    swingHigh: direction === "long" ? invalidationX : top,
    swingLow: direction === "long" ? bottom : invalidationX,
    distanceToPrice: Math.abs(currentPrice - top),
    atZone: currentPrice >= bottom && currentPrice <= top,
  } as unknown as SupplyDemandZone;
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 candles for APA structure.", notes: [] };
  }

  const atr = calcATR(candles, 14) || candles[candles.length - 1].high - candles[candles.length - 1].low;
  const m15Atr = input.m15Candles && input.m15Candles.length >= 20 ? calcATR(input.m15Candles, 14) : atr;
  const lastCandle = candles[candles.length - 1];

  let d1Trend = "neutral",
    h4Trend = "neutral",
    h1Trend = "neutral",
    m15Trend = "neutral";
  if (input.d1Candles && input.d1Candles.length >= 20)
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  if (input.h4Candles && input.h4Candles.length >= 20)
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  if (input.h1Candles && input.h1Candles.length >= 20)
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  if (input.m15Candles && input.m15Candles.length >= 20)
    m15Trend = String((mtf?.m15Structure ?? detectMarketStructure(input.m15Candles)).trend ?? "neutral");

  let dailyConfirmsLong = true,
    dailyConfirmsShort = true;
  if (input.d1Candles && input.d1Candles.length >= 3) {
    const d1Last = input.d1Candles[input.d1Candles.length - 1];
    dailyConfirmsLong = d1Last.close >= d1Last.open || d1Trend === "bullish";
    dailyConfirmsShort = d1Last.close <= d1Last.open || d1Trend === "bearish";
  }

  const usd = mtf?.usdStrength ?? null;
  let direction: SignalDirection = lastCandle.close >= lastCandle.open ? "long" : "short";
  let directionSource = "M5";
  if (h1Trend === "bullish" || m15Trend === "bullish") {
    direction = "long";
    directionSource = "H1/M15";
  } else if (h1Trend === "bearish" || m15Trend === "bearish") {
    direction = "short";
    directionSource = "H1/M15";
  }
  if (usd && usd.bias !== "mixed" && (pair.endsWith("/USD") || pair.startsWith("USD/"))) {
    direction =
      usd.bias === "usd-strong"
        ? pair.startsWith("USD/")
          ? "long"
          : "short"
        : pair.startsWith("USD/")
          ? "short"
          : "long";
    directionSource = "USD-strength";
  }

  const m15CandlesForSwings = input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;
  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2) as SwingPoint[];
  if (m15Swings.length === 0) m15Swings = detectSwingPoints(m15CandlesForSwings, 1) as SwingPoint[];

  let apa = detectApaComplete({ candles, direction, atr, m15Swings });

  if (!apa) {
    apa = buildApaFromStructure({
      candles,
      currentPrice,
      direction,
      atr,
      m15Swings,
      orderBlocks: (input.overlays as any)?.orderBlocks ?? mtf?.orderBlocks ?? [],
      fvgs: (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [],
    });
  }

  const isLong = direction === "long";
  const poiTop = Math.max(apa.poiTop, apa.poiBottom);
  const poiBottom = Math.min(apa.poiTop, apa.poiBottom);

  const m1Conf = getM1Confirmation({
    m1Candles: input.m1Candles ?? candles.slice(-5),
    direction,
    poiTop,
    poiBottom,
  });

  const slBuffer = m15Atr * 0.5;
  let stopLoss = isLong
    ? Math.min(apa.invalidationX, poiBottom, apa.hiddenInvalidation) - slBuffer
    : Math.max(apa.invalidationX, poiTop, apa.hiddenInvalidation) + slBuffer;

  let entry: number;
  let orderType: OrderType;
  let signalLabel: SignalLabel;

  if (isLong) {
    if (currentPrice > poiTop) {
      entry = poiTop;
      orderType = "limit";
      signalLabel = "BUY LIMIT";
    } else if (currentPrice >= poiBottom && currentPrice <= poiTop) {
      entry = currentPrice;
      orderType = "market";
      signalLabel = "BUY";
    } else {
      entry = poiTop;
      orderType = "limit";
      signalLabel = "BUY LIMIT";
    }
  } else {
    if (currentPrice < poiBottom) {
      entry = poiBottom;
      orderType = "limit";
      signalLabel = "SELL LIMIT";
    } else if (currentPrice <= poiTop && currentPrice >= poiBottom) {
      entry = currentPrice;
      orderType = "market";
      signalLabel = "SELL";
    } else {
      entry = poiBottom;
      orderType = "limit";
      signalLabel = "SELL LIMIT";
    }
  }

  if (isLong && stopLoss >= entry - atr * 0.15) {
    stopLoss = Math.min(apa.invalidationX, entry) - Math.max(slBuffer, atr * 0.8);
  }
  if (!isLong && stopLoss <= entry + atr * 0.15) {
    stopLoss = Math.max(apa.invalidationX, entry) + Math.max(slBuffer, atr * 0.8);
  }

  const minRisk = Math.max(atr * 0.5, pipSize(pair) * 5);
  if (Math.abs(entry - stopLoss) < minRisk) {
    stopLoss = isLong ? entry - minRisk : entry + minRisk;
  }

  const { fib, tp1, tp2, tp3, tp4 } = buildApaTargets({
    candles,
    direction,
    entry,
    stopLoss,
    invalidationX: apa.invalidationX,
    breakLevel: apa.breakLevel,
  });

  const risk = Math.abs(entry - stopLoss);
  const riskPips = Math.max(1, Math.round(risk / pipSize(pair)));
  const toPips = (p: number) => Math.max(0, Math.round(Math.abs(p - entry) / pipSize(pair)));
  const rewardPips: [number, number, number, number] = [toPips(tp1), toPips(tp2), toPips(tp3), toPips(tp4)];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(2)}`;
  const riskReward: [string, string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[1]),
    rr(rewardPips[2]),
    rr(rewardPips[3]),
  ];

  let score = apa.strict ? 85 : 65;
  if (m1Conf.confirmed) score += 8;
  if (m1Conf.strong) score += 4;
  if (directionSource !== "M5") score += 3;
  if (apa.invalidationXType === "type2-extended") score += 3;
  if (apa.newInvalidationType === "type3-complete") score += 3;
  if (apa.structureRetestType === "main") score += 3;
  score = Math.max(0, Math.min(100, score));

  const confidence: "HIGH" | "MEDIUM" = apa.strict && m1Conf.confirmed && score >= 92 ? "HIGH" : "MEDIUM";

  const zone = apaToZone({
    poiTop,
    poiBottom,
    direction,
    formedAt: candles[apa.retestIndex]?.time ? candles[apa.retestIndex].time * 1000 : lastCandle.time * 1000,
    index: apa.retestIndex,
    currentPrice,
    invalidationX: apa.invalidationX,
  });

  const setup: TradingSignal = {
    pair,
    timeframe: input.timeframe,
    timestamp: lastCandle.time,
    direction,
    orderType,
    signalLabel,
    entry: roundTo(pair, entry),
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
      `APA ${apa.strict ? "COMPLETE" : "STRUCTURE"} · Pattern: ${apa.pattern} · Inv X: ${apa.invalidationXType} · New Inv: ${apa.newInvalidationType ?? "n/a"} · Retest: ${apa.structureRetestType} · Regime: ${apa.regime.toUpperCase()}`,
      apa.reason,
      `Invalidation X: ${roundTo(pair, apa.invalidationX)} · Hidden Inv: ${roundTo(pair, apa.hiddenInvalidation)} · Hidden Structure: ${roundTo(pair, apa.hiddenStructureLevel)}`,
      `POI: ${roundTo(pair, poiBottom)} – ${roundTo(pair, poiTop)} · Break level: ${roundTo(pair, apa.breakLevel)}`,
      `Top-Down: D1 ${d1Trend.toUpperCase()} · H4 ${h4Trend.toUpperCase()} · H1 ${h1Trend.toUpperCase()} · M15 ${m15Trend.toUpperCase()}`,
      `Daily Confirmation: ${(isLong ? dailyConfirmsLong : dailyConfirmsShort) ? "✓" : "✗"}`,
      `M1 Confirmation: ${m1Conf.confirmed ? m1Conf.type : "pending"}`,
      `SL: ${roundTo(pair, stopLoss)} (beyond Hidden Invalidation + 0.5 M15 ATR)`,
      `TP1 ${roundTo(pair, tp1)} (1:3) · TP2 ${roundTo(pair, tp2)} (1:4.5) · TP3 ${roundTo(pair, tp3)} (1:6) · TP4 ${roundTo(pair, tp4)} (1:8)`,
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
      strategy: "APA_COMPLETE",
      pattern: apa.pattern,
      invalidationX: roundTo(pair, apa.invalidationX),
      invalidationXType: apa.invalidationXType,
      newInvalidationType: apa.newInvalidationType,
      hiddenInvalidation: roundTo(pair, apa.hiddenInvalidation),
      hiddenStructureLevel: roundTo(pair, apa.hiddenStructureLevel),
      structureRetestType: apa.structureRetestType,
      breakLevel: roundTo(pair, apa.breakLevel),
      poiTop: roundTo(pair, poiTop),
      poiBottom: roundTo(pair, poiBottom),
      zoneTimeframe: "5m",
      entryTimeframe: "1m",
      entryLevel: orderType === "market" ? "market-retest" : "limit-near-edge",
      immediate: orderType === "market",
      m1Confirmation: m1Conf,
      d1Trend,
      h4Trend,
      h1Trend,
      m15Trend,
      dailyConfirmation: isLong ? dailyConfirmsLong : dailyConfirmsShort,
      directionSource,
      sniperMode: input.sniperMode ?? "scoring",
      marketRegime: apa.regime,
      apaStrict: apa.strict,
      orderFlow: input.orderFlow ?? null,
    },
  };

  return {
    setup,
    reason: `APA ${apa.strict ? "COMPLETE" : "STRUCTURE"} ${apa.pattern} · ${apa.invalidationXType} Inv X · ${apa.structureRetestType} retest · ${apa.regime}: ${signalLabel} @ ${roundTo(pair, entry)} · SL ${roundTo(pair, stopLoss)} · TP1 ${roundTo(pair, tp1)} · R:R ${riskReward[0]}`,
    notes: [],
  };
}