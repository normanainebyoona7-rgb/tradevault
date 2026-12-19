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

export interface FibonacciData {
  swingStart: number;
  swingEnd: number;
  range: number;
  direction: SignalDirection;
  source: "confirmed-swing" | "range-fallback";
  ret_0_5: number;
  ret_0_618: number;
  ext_1_272: number;
  ext_1_618: number;
  ext_2_0: number;
  ext_2_618: number;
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
  riskPips: number;
  rewardPips: [number, number, number];
  riskReward: [string, string, string];
  confidence: "HIGH" | "MEDIUM" | "LOW";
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

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  h1OrderBlocks?: any[];
  h1Fvgs?: any[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
  m15OrderBlocks?: any[];
  m15Fvgs?: any[];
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

function distanceToZone(price: number, zone: SupplyDemandZone): number {
  if (price >= zone.bottom && price <= zone.top) return 0;
  return Math.min(Math.abs(price - zone.bottom), Math.abs(price - zone.top));
}

function zonesOverlap(a: SupplyDemandZone, b: SupplyDemandZone): boolean {
  return a.bottom <= b.top && b.bottom <= a.top;
}

function isNearTrendline(
  candles: Candle[],
  direction: SignalDirection,
  atr: number,
): boolean {
  if (candles.length < 10 || atr <= 0) return false;

  const kind = direction === "long" ? "low" : "high";
  const pivots = detectSwingPoints(candles, 2)
    .filter((point) => point.kind === kind)
    .slice(-2);
  if (pivots.length < 2) return false;

  const [first, second] = pivots;
  const indexDistance = second.index - first.index;
  if (indexDistance <= 0) return false;

  const rising = second.price > first.price;
  if ((direction === "long" && !rising) || (direction === "short" && rising)) {
    return false;
  }

  const projected =
    second.price +
    ((second.price - first.price) / indexDistance) *
      (candles.length - 1 - second.index);
  return Math.abs(candles[candles.length - 1].close - projected) <= atr * 0.4;
}

export function buildTrendFibonacci(
  candles: Candle[],
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
  pair: string,
): FibonacciData {
  const swings = detectSwingPoints(candles, 2);
  const minimumTargetGap = 2 * 10 ** -priceDecimals(pair);
  const minimumSwingRange = minimumTargetGap / (1.618 - 1.272);
  let swingStart: number | undefined;
  let swingEnd: number | undefined;

  if (direction === "long") {
    const highs = swings
      .filter((swing) => swing.kind === "high" && swing.price >= entry)
      .sort((a, b) => b.index - a.index);

    for (const high of highs) {
      const low = swings
        .filter(
          (swing) =>
            swing.kind === "low" &&
            swing.index < high.index &&
            swing.price <= entry &&
            high.price - swing.price >= minimumSwingRange,
        )
        .sort((a, b) => b.index - a.index)[0];

      if (low) {
        swingStart = low.price;
        swingEnd = high.price;
        break;
      }
    }
  } else {
    const lows = swings
      .filter((swing) => swing.kind === "low" && swing.price <= entry)
      .sort((a, b) => b.index - a.index);

    for (const low of lows) {
      const high = swings
        .filter(
          (swing) =>
            swing.kind === "high" &&
            swing.index < low.index &&
            swing.price >= entry &&
            swing.price - low.price >= minimumSwingRange,
        )
        .sort((a, b) => b.index - a.index)[0];

      if (high) {
        swingStart = high.price;
        swingEnd = low.price;
        break;
      }
    }
  }

  let source: FibonacciData["source"] = "confirmed-swing";
  if (swingStart == null || swingEnd == null) {
    const recent = candles.slice(-40);
    const recentHigh = Math.max(...recent.map((candle) => candle.high));
    const recentLow = Math.min(...recent.map((candle) => candle.low));
    const range = Math.max(
      recentHigh - recentLow,
      Math.abs(entry - stopLoss),
      minimumSwingRange,
    );

    source = "range-fallback";
    if (direction === "long") {
      swingStart = entry - range * 0.25;
      swingEnd = entry + range * 0.75;
    } else {
      swingStart = entry + range * 0.25;
      swingEnd = entry - range * 0.75;
    }
  }

  const range = Math.abs(swingEnd - swingStart);
  const dirSign = direction === "long" ? 1 : -1;

  const ret_0_5 = swingEnd - dirSign * range * 0.5;
  const ret_0_618 = swingEnd - dirSign * range * 0.618;

  const ext_1_272 = swingStart + dirSign * range * 1.272;
  const ext_1_618 = swingStart + dirSign * range * 1.618;
  const ext_2_0 = swingStart + dirSign * range * 2.0;
  const ext_2_618 = swingStart + dirSign * range * 2.618;

  return {
    swingStart,
    swingEnd,
    range,
    direction,
    source,
    ret_0_5,
    ret_0_618,
    ext_1_272,
    ext_1_618,
    ext_2_0,
    ext_2_618,
  };
}

export function buildRiskRewardTargets(
  entry: number,
  stopLoss: number,
  direction: SignalDirection,
  pair: string,
): [number, number, number] {
  const roundedEntry = roundTo(pair, entry);
  const roundedStopLoss = roundTo(pair, stopLoss);
  const risk = Math.abs(roundedEntry - roundedStopLoss);
  const directionSign = direction === "long" ? 1 : -1;
  const targetAtRiskMultiple = (multiple: number) =>
    roundTo(pair, roundedEntry + directionSign * risk * multiple);

  return [
    targetAtRiskMultiple(1.5),
    targetAtRiskMultiple(3),
    targetAtRiskMultiple(6),
  ];
}

export function validatePendingLimitSetup(
  direction: SignalDirection,
  currentPrice: number,
  entry: number,
  takeProfit1: number,
): string | null {
  if (
    !Number.isFinite(currentPrice) ||
    !Number.isFinite(entry) ||
    !Number.isFinite(takeProfit1)
  ) {
    return "The entry, current price, or first target is invalid; no setup was generated.";
  }

  if (direction === "long" && entry >= currentPrice) {
    return "The BUY LIMIT entry is not below current price; wait for price to return to the entry zone.";
  }
  if (direction === "short" && entry <= currentPrice) {
    return "The SELL LIMIT entry is not above current price; wait for price to return to the entry zone.";
  }
  if (direction === "long" && currentPrice >= takeProfit1) {
    return "TP1 has already been reached before the BUY LIMIT entry; this setup is stale.";
  }
  if (direction === "short" && currentPrice <= takeProfit1) {
    return "TP1 has already been reached before the SELL LIMIT entry; this setup is stale.";
  }

  return null;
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

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (candles.length < 20) {
    return {
      setup: null,
      reason: `Need at least 20 closed 5-minute candles; received ${candles.length}.`,
      notes: [],
    };
  }

  const m5Atr = calcATR(candles, 14);
  const m15AtrFallback =
    input.m15Candles && input.m15Candles.length >= 15
      ? calcATR(input.m15Candles, 14)
      : 0;
  const h1AtrFallback =
    input.h1Candles && input.h1Candles.length >= 15
      ? calcATR(input.h1Candles, 14)
      : 0;
  const atrSource =
    Number.isFinite(m5Atr) && m5Atr > 0
      ? "M5"
      : Number.isFinite(m15AtrFallback) && m15AtrFallback > 0
        ? "M15"
        : Number.isFinite(h1AtrFallback) && h1AtrFallback > 0
          ? "H1"
          : null;
  const atr =
    atrSource === "M5"
      ? m5Atr
      : atrSource === "M15"
        ? m15AtrFallback
        : atrSource === "H1"
          ? h1AtrFallback
          : 0;
  const lastCandle = candles[candles.length - 1];
  if (atrSource == null) {
    return {
      setup: null,
      reason:
        "Cannot size a valid stop: closed M5 candles have no measurable range and usable M15/H1 volatility data is unavailable. Wait for fresh price data; no setup was generated.",
      notes: [],
    };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return {
      setup: null,
      reason:
        "The latest closed 5-minute price is invalid; refresh the feed before analyzing. No setup was generated.",
      notes: [],
    };
  }

  // ---- Normal Analysis ----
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

  let m15Trend = "unknown";
  if (mtf?.m15Structure?.trend) {
    m15Trend = String(mtf.m15Structure.trend);
  } else if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String(detectMarketStructure(input.m15Candles).trend ?? "neutral");
  }

  const usdStrength = mtf?.usdStrength ?? null;
  const usdRole = pairHasUsd(pair);
  const usdDirection = usdStrength ? directionFromUsdStrength(pair, usdStrength.bias) : null;

  let direction: SignalDirection;
  let directionSource: "HTF-consensus" | "M15" | "usd-strength" | "momentum";
  const macroVote =
    (d1Trend === "bullish" ? 3 : d1Trend === "bearish" ? -3 : 0) +
    (h4Trend === "bullish" ? 2 : h4Trend === "bearish" ? -2 : 0) +
    (h1Trend === "bullish" ? 1 : h1Trend === "bearish" ? -1 : 0);

  if (macroVote !== 0) {
    direction = macroVote > 0 ? "long" : "short";
    directionSource = "HTF-consensus";
  } else if (m15Trend === "bullish" || m15Trend === "bearish") {
    direction = m15Trend === "bullish" ? "long" : "short";
    directionSource = "M15";
  } else if (usdDirection) {
    direction = usdDirection;
    directionSource = "usd-strength";
  } else {
    direction = lastCandle.close >= lastCandle.open ? "long" : "short";
    directionSource = "momentum";
  }

  const vp = input.overlays?.volumeProfile ?? null;
  const poc = vp?.poc ?? null;
  const vah = vp?.vah ?? null;
  const val = vp?.val ?? null;

  const m5Zones = input.overlays?.sdZones ?? [];
  const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];
  const h1Zones = mtf?.h1Zones ?? [];

  const pickClosest = (zones: SupplyDemandZone[]) =>
    [...zones].sort(
      (a, b) => distanceToZone(currentPrice, a) - distanceToZone(currentPrice, b),
    )[0];

  let chosenZone: SupplyDemandZone | null = null;
  let zoneSource: "1H" | "15m" | "5m" | "synthetic" = "5m";
  let biasOverride = false;

  const preferredZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";
  const h1Match = h1Zones.filter((zone) => zone.type === preferredZoneType);
  const m15Match = m15Zones.filter((zone) => zone.type === preferredZoneType);
  const m5Match = m5Zones.filter((zone) => zone.type === preferredZoneType);

  if (m15Match.length > 0) {
    chosenZone = pickClosest(m15Match);
    zoneSource = "15m";
  } else if (m5Match.length > 0) {
    chosenZone = pickClosest(m5Match);
    zoneSource = "5m";
  } else if (h1Match.length > 0) {
    chosenZone = pickClosest(h1Match);
    zoneSource = "1H";
  } else {
    const oppositeType = preferredZoneType === "demand" ? "supply" : "demand";
    const oppositeZones = [
      { source: "15m" as const, zones: m15Zones },
      { source: "5m" as const, zones: m5Zones },
      { source: "1H" as const, zones: h1Zones },
    ]
      .map(({ source, zones }) => ({
        source,
        zone: pickClosest(zones.filter((zone) => zone.type === oppositeType)),
      }))
      .filter((item) => item.zone)
      .sort(
        (a, b) =>
          distanceToZone(currentPrice, a.zone!) -
          distanceToZone(currentPrice, b.zone!),
      )[0];

    if (oppositeZones) {
      chosenZone = oppositeZones.zone!;
      zoneSource = oppositeZones.source;
      biasOverride = true;
      direction = chosenZone.type === "demand" ? "long" : "short";
    }
  }

  const targetZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  let entry: number;
  let pocAligned = false;
  let entryLevel: "poc" | "mid" | "edge-fallback" = "mid";

  if (chosenZone) {
    const edge = direction === "long" ? chosenZone.top : chosenZone.bottom;
    const mid = (chosenZone.top + chosenZone.bottom) / 2;
    const reachable =
      (direction === "long" && mid < currentPrice) ||
      (direction === "short" && mid > currentPrice);

    if (poc != null && poc >= chosenZone.bottom && poc <= chosenZone.top) {
      entry = poc;
      pocAligned = true;
      entryLevel = "poc";
    } else if (reachable) {
      entry = mid;
      entryLevel = "mid";
    } else {
      entry =
        direction === "long"
          ? Math.max(chosenZone.bottom, Math.min(edge, currentPrice - atr * 0.25))
          : Math.min(chosenZone.top, Math.max(edge, currentPrice + atr * 0.25));
      entryLevel = "edge-fallback";
    }
  } else {
    entry = direction === "long" ? currentPrice - atr * 1.0 : currentPrice + atr * 1.0;
    chosenZone = syntheticZone(direction, entry, atr, lastCandle);
    zoneSource = "synthetic";
    biasOverride = true;
    entryLevel = "edge-fallback";
  }

  const confirmationCandles =
    input.m1Candles && input.m1Candles.length >= 10
      ? input.m1Candles
      : candles;
  const confirmationTf = input.m1Candles && input.m1Candles.length >= 10 ? "1m" : "5m";
  const confirmationAtr =
    confirmationTf === "1m" ? calcATR(confirmationCandles, 14) || atr : atr;
  const confirmation = getCandleConfirmation(
    confirmationCandles,
    direction,
    entry,
    confirmationAtr,
  );

  // SL: nearest M15 swing strictly beyond zone + 0.75 M15 ATR, min 1.5 M15 ATR floor
  const m15CandlesForSwings =
    input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;

  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2);
  if (m15Swings.length === 0) {
    m15Swings = detectSwingPoints(m15CandlesForSwings, 1);
  }

  const m15Atr =
    input.m15Candles && input.m15Candles.length >= 20
      ? calcATR(input.m15Candles, 14) || atr
      : atr;

  const zoneBoundary =
    direction === "long" ? chosenZone.bottom : chosenZone.top;

  const recentM15Swing =
    direction === "long"
      ? m15Swings
          .filter((s) => s.kind === "low" && s.price < zoneBoundary)
          .sort((a, b) => b.index - a.index)[0]
      : m15Swings
          .filter((s) => s.kind === "high" && s.price > zoneBoundary)
          .sort((a, b) => b.index - a.index)[0];

  const slBuffer = m15Atr * 0.75;
  let stopLoss: number;
  let slBasis = "fallback";
  if (recentM15Swing) {
    stopLoss =
      direction === "long"
        ? recentM15Swing.price - slBuffer
        : recentM15Swing.price + slBuffer;
    slBasis = "m15-swing";
  } else {
    stopLoss =
      direction === "long"
        ? chosenZone.bottom - slBuffer
        : chosenZone.top + slBuffer;
    slBasis = "zone-edge";
  }

  const minDistance = m15Atr * 1.5;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
    slBasis = "min-atr-floor";
  }
  if (
    (direction === "long" && stopLoss >= entry) ||
    (direction === "short" && stopLoss <= entry)
  ) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
    slBasis = "directional-atr-fallback";
  }

  const fibSourceCandles =
    zoneSource === "1H" && input.h1Candles && input.h1Candles.length >= 20
      ? input.h1Candles
      : zoneSource === "15m" && input.m15Candles && input.m15Candles.length >= 20
        ? input.m15Candles
        : candles;
  const fib = buildTrendFibonacci(
    fibSourceCandles,
    direction,
    entry,
    stopLoss,
    pair,
  );

  const [takeProfit1, takeProfit2, takeProfit3] = buildRiskRewardTargets(
    entry,
    stopLoss,
    direction,
    pair,
  );
  const pendingLimitIssue = validatePendingLimitSetup(
    direction,
    currentPrice,
    roundTo(pair, entry),
    takeProfit1,
  );
  if (pendingLimitIssue) {
    return { setup: null, reason: pendingLimitIssue, notes: [] };
  }
  const roundedEntry = roundTo(pair, entry);
  const roundedStopLoss = roundTo(pair, stopLoss);
  const risk = Math.abs(roundedEntry - roundedStopLoss);
  const riskPips = Math.round(risk / pipSize(pair));
  const toPips = (p: number) =>
    Math.round(Math.abs(p - roundedEntry) / pipSize(pair));
  const rewardPips: [number, number, number] = [
    toPips(takeProfit1),
    toPips(takeProfit2),
    toPips(takeProfit3),
  ];
  const rr = (target: number) =>
    `1:${(Math.abs(target - roundedEntry) / risk).toFixed(1)}`;
  const riskReward: [string, string, string] = [
    rr(takeProfit1),
    rr(takeProfit2),
    rr(takeProfit3),
  ];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";

  const macroAligned =
    macroVote !== 0 &&
    ((direction === "long" && macroVote > 0) ||
      (direction === "short" && macroVote < 0));
  const usdAligned =
    !usdRole || !usdStrength || !usdDirection || usdDirection === direction;
  const biasAligned =
    !biasOverride &&
    (macroVote === 0 || macroAligned) &&
    m15Aligned &&
    usdAligned;

  const m5Structure = input.overlays?.structure ?? detectMarketStructure(candles);
  const m5StructureAligned =
    (direction === "long" && m5Structure.trend === "bullish") ||
    (direction === "short" && m5Structure.trend === "bearish");
  const expectedStructureDirection = direction === "long" ? "bullish" : "bearish";
  const structureEventAligned = [
    {
      event: m5Structure.lastEvent,
      length: candles.length,
      window: 15,
    },
    {
      event: mtf?.m15Structure?.lastEvent,
      length: input.m15Candles?.length ?? 0,
      window: 8,
    },
    {
      event: mtf?.h1Structure?.lastEvent,
      length: input.h1Candles?.length ?? 0,
      window: 3,
    },
  ].some(
    ({ event, length, window }) =>
      event?.direction === expectedStructureDirection &&
      typeof event.index === "number" &&
      event.index >= length - window,
  );

  const higherTfZoneAligned = h1Zones.some(
    (zone) =>
      zone.type === targetZoneType &&
      (zonesOverlap(zone, chosenZone!) ||
        distanceToZone(currentPrice, zone) <= m15Atr * 0.5),
  );
  const zoneFound = zoneSource !== "synthetic";
  const trendlineCandles =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : candles;
  const trendlineAligned = isNearTrendline(
    trendlineCandles,
    direction,
    m15Atr,
  );

  const swingLevels = [
    ...(input.h1Candles && input.h1Candles.length >= 10
      ? detectSwingPoints(input.h1Candles, 2)
      : []),
    ...(input.m15Candles && input.m15Candles.length >= 10
      ? detectSwingPoints(input.m15Candles, 2)
      : []),
  ];
  const supportLevels = swingLevels
    .filter((swing) => swing.kind === "low" && swing.price < entry)
    .map((swing) => swing.price);
  const resistanceLevels = swingLevels
    .filter((swing) => swing.kind === "high" && swing.price > entry)
    .map((swing) => swing.price);
  const nearestSupport = Math.max(
    ...supportLevels,
    Number.NEGATIVE_INFINITY,
  );
  const nearestResistance = Math.min(
    ...resistanceLevels,
    Number.POSITIVE_INFINITY,
  );
  const supportingLevel = direction === "long" ? nearestSupport : nearestResistance;
  const opposingLevel = direction === "long" ? nearestResistance : nearestSupport;
  const supportResistanceAligned =
    Number.isFinite(supportingLevel) &&
    Math.abs(entry - supportingLevel) <= m15Atr * 0.75;
  const srClear =
    !Number.isFinite(opposingLevel) ||
    Math.abs(opposingLevel - entry) >= risk * 1.5;

  const fvgs = [
    ...(input.overlays?.fvgs ?? []),
    ...(mtf?.m15Fvgs ?? []),
    ...(mtf?.h1Fvgs ?? []),
  ];
  const obs = [
    ...(input.overlays?.orderBlocks ?? []),
    ...(mtf?.m15OrderBlocks ?? []),
    ...(mtf?.h1OrderBlocks ?? []),
  ];
  const hasFvgOverlap = fvgs.some(
    (f: any) =>
      f.type === expectedStructureDirection &&
      entry >= Math.min(f.bottom, f.top) &&
      entry <= Math.max(f.bottom, f.top),
  );
  const hasObOverlap = obs.some(
    (o: any) =>
      o.type === expectedStructureDirection &&
      entry >= Math.min(o.bottom, o.top) &&
      entry <= Math.max(o.bottom, o.top),
  );

  const sweeps = [
    ...(input.overlays?.liquiditySweeps ?? []),
    ...(mtf?.liquiditySweeps ?? []),
  ];
  const expectedSweepSide = direction === "long" ? "sell_side" : "buy_side";
  const recentSweep = sweeps.some(
    (s: any) =>
      s.side === expectedSweepSide &&
      typeof s.index === "number" &&
      s.index >= candles.length - 15,
  );

  const confLast = confirmationCandles[confirmationCandles.length - 1];
  const volumeSample = confirmationCandles
    .slice(-20)
    .map((c) => c.volume ?? 0)
    .filter((volume) => Number.isFinite(volume) && volume > 0);
  const avgVol =
    volumeSample.length > 0
      ? volumeSample.reduce((sum, volume) => sum + volume, 0) /
        volumeSample.length
      : 0;
  const volumeStrong =
    !!confLast &&
    avgVol > 0 &&
    confLast.volume >= avgVol * 1.5 &&
    (direction === "long"
      ? confLast.close > confLast.open
      : confLast.close < confLast.open);

  const premiumDiscountZone =
    input.m15Overlays?.premiumDiscount?.zone ??
    input.overlays?.premiumDiscount?.zone;
  const premiumDiscountAligned =
    (direction === "long" && premiumDiscountZone === "discount") ||
    (direction === "short" && premiumDiscountZone === "premium");
  const midEntry = entryLevel === "mid" || entryLevel === "poc";
  const gates = {
    biasAligned,
    macroAligned,
    m15Aligned,
    m5StructureAligned,
    structureEventAligned,
    higherTfZoneAligned,
    zoneFound,
    supportResistanceAligned,
    srClear,
    trendlineAligned,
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
    premiumDiscountAligned,
  };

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
  const failedStrictGates = [
    ["aligned directional bias", gates.biasAligned],
    ["M15 trend alignment", gates.m15Aligned],
    ["confirmed mid-zone/POC entry", gates.midEntry],
    ["M1/M5 candle confirmation", gates.confirmation],
    ["strong candle confirmation", gates.strongConfirmation],
    ["London/New York session", gates.sessionGood],
    ["order-block/FVG confluence", gates.fvgOverlap || gates.obOverlap],
    ["recent liquidity sweep", gates.liquiditySweep],
    ["supporting volume", gates.volumeStrong],
    ["USD alignment", gates.usdAligned],
  ]
    .filter(([, passed]) => !passed)
    .map(([name]) => name);
  const weightedEvidence = [
    [gates.macroAligned, 14],
    [gates.m15Aligned, 8],
    [gates.m5StructureAligned, 6],
    [gates.structureEventAligned, 6],
    [gates.zoneFound, 8],
    [gates.higherTfZoneAligned, 5],
    [gates.supportResistanceAligned, 6],
    [gates.obOverlap, 6],
    [gates.fvgOverlap, 5],
    [gates.liquiditySweep, 10],
    [gates.pocAligned, 8],
    [gates.premiumDiscountAligned, 4],
    [gates.confirmation, 6],
    [gates.strongConfirmation, 3],
    [gates.volumeStrong, 4],
    [gates.trendlineAligned, 3],
    [gates.srClear, 4],
    [gates.sessionGood, 2],
    [gates.usdAligned, 2],
  ] as const;
  const maximumScore = weightedEvidence.reduce(
    (sum, [, weight]) => sum + weight,
    0,
  );
  const rawScore = Math.round(
    (weightedEvidence.reduce(
      (sum, [present, weight]) => sum + (present ? weight : 0),
      0,
    ) /
      maximumScore) *
      100,
  );
  const score = rawScore;

  if (mode === "strict" && !strictPassed) {
    return {
      setup: null,
      reason: `Strict sniper filters not met (${failedStrictGates.join(", ")}); no setup was generated. Confluence score: ${score}/100.`,
      notes: [
        "Use scoring mode only if you want to review lower-confluence candidates.",
      ],
    };
  }

  const highProfile =
    score >= 75 &&
    gates.biasAligned &&
    gates.m15Aligned &&
    gates.zoneFound &&
    (gates.liquiditySweep || gates.structureEventAligned);
  const confidence: "HIGH" | "MEDIUM" | "LOW" = highProfile
      ? "HIGH"
      : score >= 45
        ? "MEDIUM"
        : "LOW";

  const slNote =
    slBasis === "m15-swing"
      ? "nearest M15 swing beyond zone + 0.75 M15 ATR"
      : slBasis === "zone-edge"
        ? "zone opposite edge + 0.75 M15 ATR buffer"
        : slBasis === "directional-atr-fallback"
          ? "1.5 M15 ATR fallback on the invalidation side of entry"
        : "1.5 M15 ATR min-distance floor";

  const entryNote =
    entryLevel === "poc"
      ? "POC inside zone (sniper)"
      : entryLevel === "mid"
        ? "50% zone equilibrium"
        : "zone edge fallback";

  const usdNote = usdStrength
    ? `USD strength: score ${usdStrength.score} (${usdStrength.bias})${usdRole ? ` · pair ${usdAligned ? "aligned" : "conflicts"}` : ""}`
    : "USD strength: n/a";
  const volumeProfileNote = vp
    ? `Volume Profile (${vp.timeframe ?? "OHLCV"} ${vp.source === "ohlcv-estimate" ? "bar-volume estimate" : "bar-count proxy"}): POC ${roundTo(pair, vp.poc)} · VAH ${vah != null ? roundTo(pair, vah) : "—"} · VAL ${val != null ? roundTo(pair, val) : "—"}`
    : "Volume Profile: unavailable";
  const supportResistanceNote =
    `Swing S/R: ${Number.isFinite(nearestSupport) ? roundTo(pair, nearestSupport) : "n/a"} / ${Number.isFinite(nearestResistance) ? roundTo(pair, nearestResistance) : "n/a"} · ${srClear ? "room to opposing level" : "near opposing level"}`;
  const structureEvent = [
    m5Structure.lastEvent,
    mtf?.m15Structure?.lastEvent,
    mtf?.h1Structure?.lastEvent,
  ].find((event) => event?.direction === expectedStructureDirection);
  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastCandle.time,
      direction,
      orderType: "limit",
      signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
      entry: roundTo(pair, entry),
      stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, takeProfit1),
      takeProfit2: roundTo(pair, takeProfit2),
      takeProfit3: roundTo(pair, takeProfit3),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `Confluence: ${score}/100 · ${confidence} · heuristic score, not a win probability`,
        `Direction source: ${directionSource}${biasOverride ? " (zone override)" : ""}`,
        usdNote,
        `D1: ${d1Trend.toUpperCase()} · H4: ${h4Trend.toUpperCase()} · H1: ${h1Trend.toUpperCase()} · M15: ${m15Trend.toUpperCase()}`,
        `Structure: M5 ${m5Structure.trend.toUpperCase()} · aligned CHoCH/BOS: ${structureEvent ? `${structureEvent.type} ${structureEvent.direction}` : "none"}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone!.bottom)} – ${roundTo(pair, chosenZone!.top)}`,
        volumeProfileNote,
        supportResistanceNote,
        `Trendline: ${trendlineAligned ? "aligned" : "no confirmed confluence"} · Premium/discount: ${premiumDiscountZone ?? "n/a"}${premiumDiscountAligned ? " aligned" : ""}`,
        `Entry: ${roundTo(pair, entry)} (limit · ${entryNote})`,
        `Candle confirmation (${confirmationTf}): ${confirmation.confirmed ? confirmation.type : "none"}${confirmation.strong ? " (strong)" : ""}`,
        `Confluence: HTF ${macroAligned ? "yes" : "no"} · M15 ${m15Aligned ? "yes" : "no"} · sweep ${recentSweep ? "yes" : "no"} · FVG ${hasFvgOverlap ? "yes" : "no"} · OB ${hasObOverlap ? "yes" : "no"} · volume ${volumeStrong ? "yes" : "no"} · POC-in-zone ${pocAligned ? "yes" : "no"}`,
        `Risk volatility source: ${atrSource} ATR${atrSource === "M5" ? "" : " fallback"}; stop placement still uses M15 structure where available.`,
        `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
        `SL: ${roundTo(pair, stopLoss)} (${slNote})`,
        `Risk/reward targets: TP1 ${roundTo(pair, takeProfit1)} (${riskReward[0]}) · TP2 ${roundTo(pair, takeProfit2)} (${riskReward[1]}) · TP3 ${roundTo(pair, takeProfit3)} (${riskReward[2]})`,
        ...(fib.source === "range-fallback"
          ? ["Fibonacci levels use a precision-safe recent-range fallback because no sufficiently wide confirmed directional swing pair was available."]
          : []),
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
      },
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: recentM15Swing ? "m15-liquidity" : "zone-edge",
        slBasis,
        entryLevel,
        tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
        directionSource,
        d1Trend,
        h4Trend,
        h1Trend,
        m15Aligned,
        macroVote,
        macroAligned,
        m5Structure: m5Structure.trend,
        usdRole,
        usdStrength,
        usdAligned,
        biasOverride,
        pocAligned,
        volumeProfile: vp,
        sniperMode: mode,
        strictPassed,
        gates,
        candleConfirmation: {
          tf: confirmationTf,
          confirmed: confirmation.confirmed,
          strong: confirmation.strong,
          type: confirmation.type,
        },
      },
    },
    reason: `${confidence}-confidence MTF SMC/APA candidate: ${direction.toUpperCase()} (${directionSource}), confluence=${score}/100${usdStrength ? `, USD ${usdStrength.bias}` : ""}; entry=${entryNote}; ${slNote}.`,
    notes: [],
  };
}