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
  originalConfidence?: "HIGH" | "MEDIUM" | "LOW";
  originalScore?: number;
  originalNotes?: string[];
  originalInstitutional?: any;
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
  lockedSetup?: LockedSetup | null;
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

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];
  if (!Number.isFinite(atr) || atr <= 0 || !Number.isFinite(currentPrice)) {
    return {
      setup: null,
      reason: "Price data is insufficient to calculate valid risk levels.",
      notes: [],
    };
  }

  // ---- LOCKED SETUP BYPASS ----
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
          `Same direction/entry/SL/TP as original analyze — cannot flip until TP1, SL, or zone invalidation`,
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

  const fibSourceCandles =
    zoneSource === "1H" && input.h1Candles && input.h1Candles.length >= 20
      ? input.h1Candles
      : zoneSource === "15m" && input.m15Candles && input.m15Candles.length >= 20
        ? input.m15Candles
        : candles;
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
  const rrOk = rewardPips[0] >= riskPips * 2;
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
    rrOk,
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
    gates.rrOk &&
    gates.usdAligned;
  const strictFallback = mode === "strict" && !strictPassed;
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
    [gates.rrOk, 4],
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
  const score = strictFallback ? Math.min(rawScore, 49) : rawScore;

  const highProfile =
    score >= 75 &&
    gates.biasAligned &&
    gates.m15Aligned &&
    gates.zoneFound &&
    gates.rrOk &&
    (gates.liquiditySweep || gates.structureEventAligned);
  const confidence: "HIGH" | "MEDIUM" | "LOW" = strictFallback
    ? "LOW"
    : highProfile
      ? "HIGH"
      : score >= 45
        ? "MEDIUM"
        : "LOW";

  const slNote =
    slBasis === "m15-swing"
      ? "nearest M15 swing beyond zone + 0.75 M15 ATR"
      : slBasis === "zone-edge"
        ? "zone opposite edge + 0.75 M15 ATR buffer"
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
  const strictFallbackNote = strictFallback
    ? "Strict filters were not met; returning a LOW-confidence fallback candidate as requested."
    : null;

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
      takeProfit4: roundTo(pair, takeProfit4),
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
        `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
        `SL: ${roundTo(pair, stopLoss)} (${slNote})`,
        `TP1 ${roundTo(pair, takeProfit1)} (1.272) · TP2 ${roundTo(pair, takeProfit2)} (1.618) · TP3 ${roundTo(pair, takeProfit3)} (2.0) · TP4 ${roundTo(pair, takeProfit4)} (2.618)`,
        ...(strictFallbackNote ? [strictFallbackNote] : []),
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