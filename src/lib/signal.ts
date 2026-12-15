import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import { computeOrderFlow, type OrderFlowSummary } from "@/lib/order-flow";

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

function syntheticZone(
  direction: SignalDirection,
  entry: number,
  atr: number,
  lastCandle: Candle,
): SupplyDemandZone {
  const half = atr * 0.5;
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

// ---- STOP LOSS: beyond furthest structural invalidation level ----
interface StructuralLevel {
  price: number;
  basis: string;
}

function pickStopLoss(params: {
  direction: SignalDirection;
  entry: number;
  chosenZone: SupplyDemandZone;
  m15Swings: { kind: string; price: number; index: number }[];
  m15Atr: number;
  orderBlocks: any[];
  fvgs: any[];
  liquiditySweeps: any[];
}): { stopLoss: number; slBasis: string; slSource: string } {
  const {
    direction,
    entry,
    chosenZone,
    m15Swings,
    m15Atr,
    orderBlocks,
    fvgs,
    liquiditySweeps,
  } = params;

  const buffer = m15Atr * 0.5;
  const candidates: StructuralLevel[] = [];

  // 1. Order blocks strictly on the invalidation side of the zone
  for (const ob of orderBlocks) {
    if (typeof ob?.bottom !== "number" || typeof ob?.top !== "number") continue;
    const obBottom = Math.min(ob.bottom, ob.top);
    const obTop = Math.max(ob.bottom, ob.top);
    if (direction === "long" && obBottom < chosenZone.bottom) {
      candidates.push({ price: obBottom, basis: "orderBlock" });
    }
    if (direction === "short" && obTop > chosenZone.top) {
      candidates.push({ price: obTop, basis: "orderBlock" });
    }
  }

  // 2. FVGs strictly on the invalidation side of the zone
  for (const f of fvgs) {
    if (typeof f?.bottom !== "number" || typeof f?.top !== "number") continue;
    const fBottom = Math.min(f.bottom, f.top);
    const fTop = Math.max(f.bottom, f.top);
    if (direction === "long" && fBottom < chosenZone.bottom) {
      candidates.push({ price: fBottom, basis: "fvg" });
    }
    if (direction === "short" && fTop > chosenZone.top) {
      candidates.push({ price: fTop, basis: "fvg" });
    }
  }

  // 3. Liquidity sweeps — beyond the sweep extreme
  for (const sw of liquiditySweeps) {
    const swPrice = typeof sw?.price === "number" ? sw.price : null;
    const swLow = typeof sw?.low === "number" ? sw.low : swPrice;
    const swHigh = typeof sw?.high === "number" ? sw.high : swPrice;
    if (direction === "long" && typeof swLow === "number" && swLow < chosenZone.bottom) {
      candidates.push({ price: swLow, basis: "liquiditySweep" });
    }
    if (direction === "short" && typeof swHigh === "number" && swHigh > chosenZone.top) {
      candidates.push({ price: swHigh, basis: "liquiditySweep" });
    }
  }

  // 4. M15 swing — current logic
  const recentSwing =
    direction === "long"
      ? [...m15Swings]
          .filter((s) => s.kind === "low" && s.price < chosenZone.bottom)
          .sort((a, b) => b.index - a.index)[0]
      : [...m15Swings]
          .filter((s) => s.kind === "high" && s.price > chosenZone.top)
          .sort((a, b) => b.index - a.index)[0];
  if (recentSwing) {
    candidates.push({ price: recentSwing.price, basis: "m15Swing" });
  }

  // 5. Zone edge fallback
  candidates.push({
    price: direction === "long" ? chosenZone.bottom : chosenZone.top,
    basis: "zoneEdge",
  });

  // Pick the FURTHEST structural level from entry (most conservative SL)
  const furthest =
    direction === "long"
      ? candidates.reduce((a, b) => (a.price < b.price ? a : b))
      : candidates.reduce((a, b) => (a.price > b.price ? a : b));

  let stopLoss = direction === "long" ? furthest.price - buffer : furthest.price + buffer;
  let slBasis = furthest.basis;

  // Min ATR floor
  const minDistance = m15Atr * 1.25;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
    slBasis = "min-atr-floor";
  }

  return { stopLoss, slBasis, slSource: furthest.basis };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];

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
  const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];

  const pickClosest = (zones: SupplyDemandZone[]) =>
    [...zones].sort(
      (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    )[0];

  let chosenZone: SupplyDemandZone | null = null;
  let zoneSource: "5m" | "15m" | "synthetic" = "5m";
  let biasOverride = false;

  const m5Match = m5Zones.filter((z) => z.type === targetZoneType);
  const m15Match = m15Zones.filter((z) => z.type === targetZoneType);

  if (m5Match.length > 0) {
    chosenZone = pickClosest(m5Match);
    zoneSource = "5m";
  } else if (m15Match.length > 0) {
    chosenZone = pickClosest(m15Match);
    zoneSource = "15m";
  } else if (m5Zones.length > 0) {
    chosenZone = pickClosest(m5Zones);
    zoneSource = "5m";
    biasOverride = true;
  } else if (m15Zones.length > 0) {
    chosenZone = pickClosest(m15Zones);
    zoneSource = "15m";
    biasOverride = true;
  }

  if (chosenZone && !usdDirection) {
    const zoneDir: SignalDirection = chosenZone.type === "demand" ? "long" : "short";
    if (zoneDir !== direction) {
      direction = zoneDir;
      biasOverride = true;
    }
  }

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
  const confirmation = getCandleConfirmation(confirmationCandles, direction, entry, atr);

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

  // Structural overlays (used for BOTH SL placement and confluence gates)
  const fvgs = (input.overlays as any)?.fvgs ?? mtf?.fvgs ?? [];
  const obs = (input.overlays as any)?.orderBlocks ?? mtf?.orderBlocks ?? [];
  const sweeps = (input.overlays as any)?.liquiditySweeps ?? mtf?.liquiditySweeps ?? [];

  // ---- STOP LOSS: furthest structural invalidation level ----
  const slResult = pickStopLoss({
    direction,
    entry,
    chosenZone: chosenZone!,
    m15Swings,
    m15Atr,
    orderBlocks: obs,
    fvgs,
    liquiditySweeps: sweeps,
  });
  const stopLoss = slResult.stopLoss;
  const slBasis = slResult.slBasis;
  const slSource = slResult.slSource;

  const fibSourceCandles =
    zoneSource === "15m" && input.m15Candles && input.m15Candles.length >= 20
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

  const midEntry = entryLevel === "mid" || entryLevel === "poc";

  // ---- Order flow gates (candle-proxy delta/CVD/absorption) ----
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
    pocAligned,
    rrOk: rewardPips[0] >= riskPips * 2,
    deltaAligned,
    cvdAligned,
    absorptionAligned,
    stackedAligned,
    divergenceAgainst,
  };

  if (mode === "strict" && usdRole && usdStrength && usdStrength.bias !== "mixed" && !usdAligned) {
    return {
      setup: null,
      reason: `Strict mode blocked — ${pair} contradicts global USD strength (${usdStrength.bias}).`,
      notes: [],
    };
  }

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
  if (gates.pocAligned) score += 5;
  if (gates.rrOk) score += 5;
  if (gates.deltaAligned) score += 5;
  if (gates.cvdAligned) score += 5;
  if (gates.absorptionAligned) score += 10;
  if (gates.stackedAligned) score += 5;
  if (gates.divergenceAgainst) score -= 10;
  score = Math.max(0, Math.min(100, score));

  const highProfile = gates.midEntry && gates.confirmation && gates.sessionGood;
  const confidence: "HIGH" | "MEDIUM" = highProfile && score >= 80 ? "HIGH" : "MEDIUM";

  const slNote =
    slBasis === "orderBlock"
      ? "beyond furthest order block + 0.5 M15 ATR"
      : slBasis === "fvg"
        ? "beyond furthest FVG + 0.5 M15 ATR"
        : slBasis === "liquiditySweep"
          ? "beyond liquidity sweep extreme + 0.5 M15 ATR"
          : slBasis === "m15Swing"
            ? "nearest M15 swing beyond zone + 0.5 M15 ATR"
            : slBasis === "zoneEdge"
              ? "zone opposite edge + M15 ATR buffer"
              : "1.25 M15 ATR min-distance floor";

  const entryNote =
    entryLevel === "poc"
      ? "POC inside zone (sniper)"
      : entryLevel === "mid"
        ? "50% zone equilibrium"
        : "zone edge fallback";

  const usdNote = usdStrength
    ? `USD strength: score ${usdStrength.score} (${usdStrength.bias})${usdRole ? ` · pair ${usdAligned ? "aligned" : "conflicts"}` : ""}`
    : "USD strength: n/a";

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
        `Mode: ${mode.toUpperCase()} · score ${score}/100 · ${confidence}`,
        `Direction source: ${directionSource}${biasOverride ? " (zone override)" : ""}`,
        usdNote,
        `D1: ${d1Trend.toUpperCase()} · H4: ${h4Trend.toUpperCase()} · H1: ${h1Trend.toUpperCase()} · M15: ${m15Trend.toUpperCase()}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone!.bottom)} – ${roundTo(pair, chosenZone!.top)}`,
        poc != null
          ? `Volume Profile: POC ${roundTo(pair, poc)} · VAH ${vah != null ? roundTo(pair, vah) : "—"} · VAL ${val != null ? roundTo(pair, val) : "—"}`
          : "Volume Profile: n/a",
        `Entry: ${roundTo(pair, entry)} (limit · ${entryNote})`,
        `Candle confirmation (${confirmationTf}): ${confirmation.confirmed ? confirmation.type : "none"}${confirmation.strong ? " (strong)" : ""}`,
        `Session: ${session}${sessionGood ? " ✓" : " ✗"} · Sweep: ${recentSweep ? "yes" : "no"} · FVG: ${hasFvgOverlap ? "yes" : "no"} · OB: ${hasObOverlap ? "yes" : "no"} · Vol: ${volumeStrong ? "yes" : "no"}`,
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
        entryTimeframe: "5m",
        slSource,
        slBasis,
        entryLevel,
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
        pocAligned,
        volumeProfile: vp,
        sniperMode: mode,
        gates,
        candleConfirmation: {
          tf: confirmationTf,
          confirmed: confirmation.confirmed,
          strong: confirmation.strong,
          type: confirmation.type,
        },
        orderFlow: of,
      },
    },
    reason: `MTF Sniper (${mode}): ${direction.toUpperCase()} (${directionSource}) score=${score}${usdStrength ? ` · USD ${usdStrength.bias}` : ""} · entry=${entryNote} · ${slNote}.`,
    notes: [],
  };
}