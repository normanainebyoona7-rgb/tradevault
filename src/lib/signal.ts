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

interface ApaSetup {
  pattern: ApaPatternType;
  direction: SignalDirection;
  invalidationX: number;
  originExtreme: number;
  breakLevel: number;
  poiTop: number;
  poiBottom: number;
  retestIndex: number;
  invalidationType: "type1" | "type2" | "extended";
  reason: string;
}

// ============================================================================
// APA STRATEGY CORE — STRICT SNIPER LIMIT ENTRY AT POI
// ============================================================================
function detectApaSetup(params: {
  candles: Candle[];
  direction: SignalDirection;
  atr: number;
  m15Swings: SwingPoint[];
}): ApaSetup | null {
  const { candles, direction, atr, m15Swings } = params;
  if (candles.length < 30) return null;

  const isLong = direction === "long";
  const swings = m15Swings.length >= 4 ? m15Swings : (detectSwingPoints(candles, 2) as SwingPoint[]);
  if (!swings || swings.length < 4) return null;

  const lookback = Math.min(45, candles.length - 2);
  const startIdx = Math.max(5, candles.length - lookback);

  const keyStructure = swings
    .filter((s) => (isLong ? s.kind === "low" : s.kind === "high") && s.index < candles.length - 3)
    .sort((a, b) => b.index - a.index)[0];
  if (!keyStructure) return null;

  // 1) Invalidation X — wick beyond key structure and close back inside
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

  // Hidden Invalidation fallback
  if (invIdx < 0) {
    const recentSwing = swings
      .filter((s) => (isLong ? s.kind === "low" : s.kind === "high") && s.index >= startIdx)
      .sort((a, b) => b.index - a.index)[0];
    if (recentSwing) {
      for (let i = recentSwing.index; i < candles.length - 1; i++) {
        const c = candles[i];
        if (isLong ? c.low < recentSwing.price && c.close > recentSwing.price : c.high > recentSwing.price && c.close < recentSwing.price) {
          invIdx = i;
          invExtreme = isLong ? Math.min(c.low, recentSwing.price) : Math.max(c.high, recentSwing.price);
          invCount = 1;
          break;
        }
      }
    }
  }

  if (invIdx < 0) return null;

  const invalidationType: "type1" | "type2" | "extended" =
    invCount >= 2 ? "extended" : invCount === 1 ? "type1" : "type2";

  // 2) Break & Retest Structure (BOS / CHoCH) after invalidation
  const reclaimCandle = candles[invIdx];
  let breakIdx = -1;
  let breakLevel = keyStructure.price;

  if (isLong) {
    const localHigh = Math.max(
      ...candles.slice(Math.max(0, invIdx - 10), invIdx + 1).map((c) => c.high),
      reclaimCandle.high,
    );
    for (let i = invIdx + 1; i < candles.length; i++) {
      const c = candles[i];
      if (c.close > localHigh || (c.close > reclaimCandle.high && c.close - c.open >= atr * 0.6)) {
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
      if (c.close < localLow || (c.close < reclaimCandle.low && c.open - c.close >= atr * 0.6)) {
        breakIdx = i;
        breakLevel = localLow;
        break;
      }
    }
  }

  // 3) POI (Origin Order Block / Breaker / FVG between invalidation and break)
  const impulseStart = invIdx;
  const impulseEnd = breakIdx >= 0 ? breakIdx : Math.min(candles.length - 1, invIdx + 6);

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

  // 4) Retest classification: OBR / OBC / BBR / BBC1 / BBC2
  let retestIdx = -1;
  for (let i = (breakIdx >= 0 ? breakIdx + 1 : impulseEnd + 1); i < candles.length; i++) {
    const c = candles[i];
    if (isLong ? c.low <= poiTop && c.close >= poiBottom : c.high >= poiBottom && c.close <= poiTop) {
      retestIdx = i;
    }
  }

  let pattern: ApaPatternType;
  if (retestIdx >= 0) {
    const r = candles[retestIdx];
    const brokeInvalidation = isLong ? r.low < invExtreme : r.high > invExtreme;
    if (brokeInvalidation) pattern = "BBC2";
    else if (breakIdx >= 0 && retestIdx > breakIdx) {
      pattern = breakIdx - invIdx > 3 ? "OBC" : "BBC1";
    } else {
      pattern = "OBR";
    }
  } else {
    pattern = breakIdx >= 0 ? "BBR" : "OBR";
  }

  return {
    pattern,
    direction,
    invalidationX: invExtreme,
    originExtreme: invExtreme,
    breakLevel,
    poiTop,
    poiBottom,
    retestIndex: retestIdx >= 0 ? retestIdx : candles.length - 1,
    invalidationType,
    reason: `APA ${pattern} (${invalidationType} Invalidation X @ ${invExtreme.toFixed(5)} → BOS @ ${breakLevel.toFixed(5)})`,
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
    if (nearPoi && (pinBar || engulfing)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bullish Pin Bar" : "M1 Bullish Engulfing",
      };
    }
  } else {
    const upperWick = last.high - Math.max(last.open, last.close);
    const pinBar = upperWick >= body * 1.5 && upperWick >= range * 0.45 && last.close <= poiTop;
    const engulfing = isRed && prev.close > prev.open && last.close < prev.open && last.open >= prev.close;
    if (nearPoi && (pinBar || engulfing)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bearish Pin Bar" : "M1 Bearish Engulfing",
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
    if (!Number.isFinite(swingEnd) || swingEnd <= entry) swingEnd = highest > entry ? highest : entry + risk * 3;
    swingStart = Math.min(swingStart, entry - risk);
  } else {
    if (!Number.isFinite(swingEnd) || swingEnd >= entry) swingEnd = lowest < entry ? lowest : entry - risk * 3;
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
    tp1, tp2, tp3, tp4,
    fib: {
      swingStart, swingEnd, range, direction,
      ret_0_5: swingEnd - dirSign * range * 0.5,
      ret_0_618: swingEnd - dirSign * range * 0.618,
      ext_1_272, ext_1_618, ext_2_0, ext_2_618,
      tp1, tp2, tp3, tp4,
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
  if (candles.length < 25) {
    return { setup: null, reason: "Not enough M5 candles for APA structure.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const m15Atr = input.m15Candles && input.m15Candles.length >= 20 ? calcATR(input.m15Candles, 14) : atr;
  const lastCandle = candles[candles.length - 1];

  let d1Trend = "neutral", h4Trend = "neutral", h1Trend = "neutral", m15Trend = "neutral";
  if (input.d1Candles && input.d1Candles.length >= 20)
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  if (input.h4Candles && input.h4Candles.length >= 20)
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  if (input.h1Candles && input.h1Candles.length >= 20)
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  if (input.m15Candles && input.m15Candles.length >= 20)
    m15Trend = String((mtf?.m15Structure ?? detectMarketStructure(input.m15Candles)).trend ?? "neutral");

  let dailyConfirmsLong = true, dailyConfirmsShort = true;
  if (input.d1Candles && input.d1Candles.length >= 3) {
    const d1Last = input.d1Candles[input.d1Candles.length - 1];
    dailyConfirmsLong = d1Last.close >= d1Last.open || d1Trend === "bullish";
    dailyConfirmsShort = d1Last.close <= d1Last.open || d1Trend === "bearish";
  }

  const usd = mtf?.usdStrength ?? null;
  let direction: SignalDirection = lastCandle.close >= lastCandle.open ? "long" : "short";
  let directionSource = "M5";
  if (h1Trend === "bullish" || m15Trend === "bullish") { direction = "long"; directionSource = "H1/M15"; }
  else if (h1Trend === "bearish" || m15Trend === "bearish") { direction = "short"; directionSource = "H1/M15"; }
  if (usd && usd.bias !== "mixed" && (pair.endsWith("/USD") || pair.startsWith("USD/"))) {
    direction = usd.bias === "usd-strong"
      ? (pair.startsWith("USD/") ? "long" : "short")
      : (pair.startsWith("USD/") ? "short" : "long");
    directionSource = "USD-strength";
  }

  const m15CandlesForSwings = input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;
  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2) as SwingPoint[];
  if (m15Swings.length === 0) m15Swings = detectSwingPoints(m15CandlesForSwings, 1) as SwingPoint[];

  let apa = detectApaSetup({ candles, direction, atr, m15Swings });
  if (!apa) {
    const opp: SignalDirection = direction === "long" ? "short" : "long";
    const apaOpp = detectApaSetup({ candles, direction: opp, atr, m15Swings });
    if (apaOpp) { apa = apaOpp; direction = opp; directionSource += " (flipped to APA)"; }
  }

  if (!apa) {
    return { setup: null, reason: "No valid APA structure (no Invalidation X + Break + POI retest).", notes: [] };
  }

  const m1Conf = getM1Confirmation({
    m1Candles: input.m1Candles ?? candles.slice(-5),
    direction,
    poiTop: Math.max(apa.poiTop, apa.poiBottom),
    poiBottom: Math.min(apa.poiTop, apa.poiBottom),
  });

  if (input.sniperMode === "strict" && !m1Conf.confirmed) {
    return {
      setup: null,
      reason: `Strict APA mode: ${apa.pattern} found but M1 confirmation missing (${m1Conf.type}).`,
      notes: [],
    };
  }

  const isLong = direction === "long";
  const poiTop = Math.max(apa.poiTop, apa.poiBottom);
  const poiBottom = Math.min(apa.poiTop, apa.poiBottom);
  const slBuffer = m15Atr * 0.5;

  // SL strictly beyond Invalidation X / POI extreme + 0.5 M15 ATR
  let stopLoss = isLong
    ? Math.min(apa.invalidationX, poiBottom) - slBuffer
    : Math.max(apa.invalidationX, poiTop) + slBuffer;

  // =========================================================================
  // STRICT APA SNIPER LIMIT ENTRY
  // - SELL LIMIT must sit at/above POI bottom AND strictly ABOVE current price
  // - BUY LIMIT must sit at/below POI top AND strictly BELOW current price
  // - If price is already inside the POI on the correct side -> market entry
  // =========================================================================
  let entry: number;
  let orderType: OrderType;
  let signalLabel: SignalLabel;

  if (isLong) {
    // Buy side: limit sits at POI top (or slightly into POI)
    if (currentPrice > poiTop) {
      // Price above POI -> BUY LIMIT at POI top (below price = valid)
      entry = poiTop;
      orderType = "limit";
      signalLabel = "BUY LIMIT";
    } else if (currentPrice >= poiBottom && currentPrice <= poiTop) {
      // Price inside POI -> immediate BUY on M1 confirmation
      entry = currentPrice;
      orderType = "market";
      signalLabel = "BUY";
    } else {
      // Price already below POI (deep sweep) -> BUY LIMIT at POI bottom (above price? no)
      // Put BUY LIMIT at current price with market fallback — price is at demand
      entry = currentPrice;
      orderType = "market";
      signalLabel = "BUY";
    }
  } else {
    // Sell side: limit sits at POI bottom (or slightly into POI)
    if (currentPrice < poiBottom) {
      // Price below POI -> SELL LIMIT at POI bottom (above price = valid)
      entry = poiBottom;
      orderType = "limit";
      signalLabel = "SELL LIMIT";
    } else if (currentPrice <= poiTop && currentPrice >= poiBottom) {
      // Price inside POI -> immediate SELL on M1 confirmation
      entry = currentPrice;
      orderType = "market";
      signalLabel = "SELL";
    } else {
      // Price already above POI (deep sweep) -> SELL at market
      entry = currentPrice;
      orderType = "market";
      signalLabel = "SELL";
    }
  }

  // Final guarantee: SL must be strictly on correct side of entry
  if (isLong && stopLoss >= entry - atr * 0.15) {
    stopLoss = Math.min(apa.invalidationX, entry) - Math.max(slBuffer, atr * 0.8);
  }
  if (!isLong && stopLoss <= entry + atr * 0.15) {
    stopLoss = Math.max(apa.invalidationX, entry) + Math.max(slBuffer, atr * 0.8);
  }

  const { fib, tp1, tp2, tp3, tp4 } = buildApaTargets({
    candles, direction, entry, stopLoss,
    invalidationX: apa.invalidationX,
    breakLevel: apa.breakLevel,
  });

  const risk = Math.abs(entry - stopLoss);
  const riskPips = Math.max(1, Math.round(risk / pipSize(pair)));
  const toPips = (p: number) => Math.max(0, Math.round(Math.abs(p - entry) / pipSize(pair)));
  const rewardPips: [number, number, number, number] = [toPips(tp1), toPips(tp2), toPips(tp3), toPips(tp4)];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(2)}`;
  const riskReward: [string, string, string, string] = [rr(rewardPips[0]), rr(rewardPips[1]), rr(rewardPips[2]), rr(rewardPips[3])];

  let score = 70;
  if (m1Conf.confirmed) score += 10;
  if (m1Conf.strong) score += 5;
  if ((isLong && dailyConfirmsLong) || (!isLong && dailyConfirmsShort)) score += 5;
  if (directionSource !== "M5") score += 5;
  score = Math.max(0, Math.min(100, score));

  const confidence: "HIGH" | "MEDIUM" =
    m1Conf.confirmed && apa.pattern !== "OBR" && score >= 85 ? "HIGH" : "MEDIUM";

  const zone = apaToZone({
    poiTop, poiBottom, direction,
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
      `APA STRATEGY · Pattern: ${apa.pattern} · ${apa.invalidationType} Invalidation X · R:R ${riskReward[0]} → ${riskReward[3]}`,
      apa.reason,
      `POI: ${roundTo(pair, poiBottom)} – ${roundTo(pair, poiTop)} · Break level: ${roundTo(pair, apa.breakLevel)}`,
      `Top-Down: D1 ${d1Trend.toUpperCase()} · H4 ${h4Trend.toUpperCase()} · H1 ${h1Trend.toUpperCase()} · M15 ${m15Trend.toUpperCase()}`,
      `Daily confirmation: ${(isLong ? dailyConfirmsLong : dailyConfirmsShort) ? "✓" : "✗"}`,
      `M1 Confirmation: ${m1Conf.confirmed ? m1Conf.type : "pending"}`,
      `SL: ${roundTo(pair, stopLoss)} (beyond Invalidation X + 0.5 M15 ATR)`,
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
      strategy: "APA_SNIPER",
      pattern: apa.pattern,
      invalidationX: roundTo(pair, apa.invalidationX),
      invalidationType: apa.invalidationType,
      breakLevel: roundTo(pair, apa.breakLevel),
      poiTop: roundTo(pair, poiTop),
      poiBottom: roundTo(pair, poiBottom),
      zoneTimeframe: "5m",
      entryTimeframe: "1m",
      entryLevel: orderType === "market" ? "market-retest" : "limit-near-edge",
      immediate: orderType === "market",
      m1Confirmation: m1Conf,
      d1Trend, h4Trend, h1Trend, m15Trend,
      dailyConfirmation: isLong ? dailyConfirmsLong : dailyConfirmsShort,
      directionSource,
      sniperMode: input.sniperMode ?? "scoring",
      orderFlow: input.orderFlow ?? null,
    },
  };

  return {
    setup,
    reason: `APA ${apa.pattern} (${apa.invalidationType} Inv X): ${signalLabel} @ ${roundTo(pair, entry)} · SL ${roundTo(pair, stopLoss)} · TP1 ${roundTo(pair, tp1)} · R:R ${riskReward[0]}`,
    notes: [],
  };
}