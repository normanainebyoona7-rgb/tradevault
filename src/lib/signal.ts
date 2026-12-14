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
  institutional: any;
}

export interface MTFContext {
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  currentPrice: number;
  mtf?: MTFContext;
  verifiedPrice?: VerifiedPrice;
  h1Candles?: Candle[];
  m15Candles?: Candle[];
  m15Overlays?: Overlays;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

// TP R-multiples
const TP1_MULT = 1.5;
const TP2_MULT = 2.0;
const TP3_MULT = 3.0;
const TP4_MULT = 3.5;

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

// --- PURE SUPPLY & DEMAND ENGINE ---
// Guaranteed signal every analyze:
//   H1 bias -> M15 confirmation -> M5 zone -> M15 zone -> any M5 zone -> any M15 zone -> synthetic ATR zone.
// Entry = proximal zone edge (nudged if past price). SL = behind H1 swing + 0.5 ATR (fallback 1.5 ATR).
// TPs: TP1 = 1.5R (or opposite H1 liquidity if further), TP2 = 2R, TP3 = 3R, TP4 = 3.5R.

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];

  // 1. H1 bias
  let h1Trend = "neutral";
  let h1Structure: any = { trend: "neutral" };
  if (input.h1Candles && input.h1Candles.length >= 20) {
    h1Structure = mtf?.h1Structure ?? detectMarketStructure(input.h1Candles);
    h1Trend = String(h1Structure.trend ?? "neutral");
  }

  let direction: SignalDirection =
    h1Trend === "bearish"
      ? "short"
      : h1Trend === "bullish"
        ? "long"
        : lastCandle.close >= lastCandle.open
          ? "long"
          : "short";

  const targetZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";

  // 2. M15 confirmation
  let m15Trend = "unknown";
  if (mtf?.m15Structure?.trend) {
    m15Trend = String(mtf.m15Structure.trend);
  } else if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String(detectMarketStructure(input.m15Candles).trend ?? "neutral");
  }
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  // 3. Zone cascade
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

  if (chosenZone) {
    const zoneDir: SignalDirection = chosenZone.type === "demand" ? "long" : "short";
    if (zoneDir !== direction) {
      direction = zoneDir;
      biasOverride = true;
    }
  }

  // 4. Entry
  let entry: number;
  if (chosenZone) {
    const edge = direction === "long" ? chosenZone.top : chosenZone.bottom;
    const reachable =
      (direction === "long" && edge < currentPrice) ||
      (direction === "short" && edge > currentPrice);
    entry = reachable
      ? edge
      : direction === "long"
        ? Math.min(edge, currentPrice - atr * 0.25)
        : Math.max(edge, currentPrice + atr * 0.25);
  } else {
    entry =
      direction === "long"
        ? currentPrice - atr * 1.0
        : currentPrice + atr * 1.0;
    chosenZone = syntheticZone(direction, entry, atr, lastCandle);
    zoneSource = "synthetic";
    biasOverride = true;
  }

  // 5. SL behind H1 swing + 0.5 ATR (fallback 1.5 ATR)
  const h1Swings =
    input.h1Candles && input.h1Candles.length >= 20
      ? detectSwingPoints(input.h1Candles, 2)
      : [];

  const recentH1Swing =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0];

  let stopLoss: number;
  if (recentH1Swing) {
    const buffer = atr * 0.5;
    stopLoss =
      direction === "long"
        ? recentH1Swing.price - buffer
        : recentH1Swing.price + buffer;
  } else {
    stopLoss = direction === "long" ? entry - atr * 1.5 : entry + atr * 1.5;
  }

  const minDistance = atr * 1.0;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
  }

  // 6. TPs: TP1 = max(1.5R, opposite H1 liquidity) ; TP2 = 2R ; TP3 = 3R ; TP4 = 3.5R
  const recentH1Target =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0];

  const risk = Math.abs(entry - stopLoss);
  const sign = direction === "long" ? 1 : -1;

  const tp1Min = entry + sign * risk * TP1_MULT;
  const tp1Liquidity = recentH1Target?.price;
  // If H1 liquidity target is beyond 1.5R, use it for TP1; otherwise use 1.5R.
  const takeProfit1 =
    tp1Liquidity != null &&
    ((direction === "long" && tp1Liquidity > tp1Min) ||
      (direction === "short" && tp1Liquidity < tp1Min))
      ? tp1Liquidity
      : tp1Min;

  const takeProfit2 = entry + sign * risk * TP2_MULT;
  const takeProfit3 = entry + sign * risk * TP3_MULT;
  const takeProfit4 = entry + sign * risk * TP4_MULT;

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

  const biasAligned = !biasOverride && m15Aligned;
  const confidence: "HIGH" | "MEDIUM" = biasAligned ? "HIGH" : "MEDIUM";
  const score = confidence === "HIGH" ? 100 : 75;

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
        `H1 bias: ${h1Trend.toUpperCase()}${biasOverride ? " (overridden)" : ""}`,
        `M15: ${m15Trend.toUpperCase()}${m15Aligned ? " (aligned)" : ""}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone!.bottom)} – ${roundTo(pair, chosenZone!.top)}`,
        `Entry: ${roundTo(pair, entry)} (limit)`,
        `SL: ${roundTo(pair, stopLoss)} (${recentH1Swing ? "H1 swing + 0.5 ATR" : "1.5 ATR fallback"})`,
        `TP1: ${roundTo(pair, takeProfit1)} · TP2: ${roundTo(pair, takeProfit2)} · TP3: ${roundTo(pair, takeProfit3)} · TP4: ${roundTo(pair, takeProfit4)}`,
      ],
      zone: chosenZone,
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: recentH1Swing ? "h1-swing" : "atr",
        tpSources: [
          recentH1Target ? "liquidity" : "ratio",
          "ratio",
          "ratio",
          "ratio",
        ],
        directionSource: biasOverride ? "zone" : "H1",
        m15Aligned,
        biasOverride,
      },
    },
    reason: `Signal: ${direction.toUpperCase()} (${zoneSource} zone${biasOverride ? ", bias override" : ""}, ${confidence}).`,
    notes: [],
  };
}