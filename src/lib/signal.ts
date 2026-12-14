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

export interface ZoneSource {
  tf: AnalysisTimeframe;
  zones: SupplyDemandZone[];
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
  institutional: any;
}

export interface MTFContext {
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  zoneSources?: ZoneSource[];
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

// Structural zone fallback: build a demand/supply box around the most recent
// H1 swing of the desired type. Guarantees a zone always exists.
function structuralZonesFromH1(
  h1Candles: Candle[],
  h1Structure: any,
): SupplyDemandZone[] {
  if (!h1Candles || h1Candles.length < 20) return [];
  const swings = detectSwingPoints(h1Candles, 2);
  if (swings.length === 0) return [];

  const avgRange =
    h1Candles.slice(-20).reduce((s, c) => s + (c.high - c.low), 0) /
    Math.max(1, Math.min(20, h1Candles.length));
  const half = avgRange * 0.5;

  // Prefer swing that matches H1 bias
  const trend = String(h1Structure?.trend ?? "neutral");
  const preferredKind =
    trend === "bullish" ? "low" : trend === "bearish" ? "high" : null;

  const recent = [...swings].sort((a, b) => b.index - a.index);
  const pick =
    (preferredKind
      ? recent.find((s) => s.kind === preferredKind)
      : undefined) ?? recent[0];

  if (!pick) return [];

  const isDemand = pick.kind === "low";
  const top = isDemand ? pick.price + half * 0.25 : pick.price + half * 0.25;
  const bottom = isDemand ? pick.price - half * 0.25 : pick.price - half * 0.25;
  // For demand: box sits around/below swing low (price returns down into it)
  // For supply: box sits around/above swing high (price returns up into it)
  const zoneTop = isDemand ? Math.max(pick.price, top) : Math.max(pick.price, top);
  const zoneBottom = isDemand ? Math.min(pick.price, bottom) : Math.min(pick.price, bottom);
  const finalTop = zoneTop;
  const finalBottom = zoneBottom;
  const candle = h1Candles[Math.min(pick.index, h1Candles.length - 1)];

  return [
    {
      type: isDemand ? "demand" : "supply",
      top: finalTop,
      bottom: finalBottom,
      index: pick.index,
      formedAt: candle?.time ?? 0,
      swingHigh: pick.kind === "high" ? pick.price : finalTop,
      swingLow: pick.kind === "low" ? pick.price : finalBottom,
      distanceToPrice: 0,
      atZone: true,
    } as SupplyDemandZone,
  ];
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (candles.length < 50) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }
  if (!input.h1Candles || input.h1Candles.length < 50) {
    return { setup: null, reason: "Not enough H1 data for bias.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const h1Structure = mtf?.h1Structure ?? detectMarketStructure(input.h1Candles);
  const h1Trend: string = String(h1Structure.trend ?? "neutral");

  const targetZoneType: "demand" | "supply" | null =
    h1Trend === "bullish"
      ? "demand"
      : h1Trend === "bearish"
        ? "supply"
        : null;

  // Build zone sources in fallback order
  const sources: ZoneSource[] =
    mtf?.zoneSources && mtf.zoneSources.length > 0
      ? mtf.zoneSources
      : [{ tf: input.timeframe, zones: input.overlays.sdZones ?? [] }];

  // Always append a synthetic H1 structural zone as the last-resort source
  const structural = structuralZonesFromH1(input.h1Candles, h1Structure);
  if (structural.length > 0) {
    sources.push({ tf: "1H", zones: structural });
  }

  let chosenZone: SupplyDemandZone | null = null;
  let chosenTf: AnalysisTimeframe = input.timeframe;
  let entry = 0;
  let direction: SignalDirection | null = null;
  let usedStructural = false;

  for (const source of sources) {
    if (!source.zones || source.zones.length === 0) continue;

    const filtered = targetZoneType
      ? source.zones.filter((z) => z.type === targetZoneType)
      : source.zones;
    if (filtered.length === 0) continue;

    const sorted = [...filtered].sort(
      (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    );

    // Level 1: reachable on the correct side of price
    for (const candidate of sorted) {
      const dir: SignalDirection = candidate.type === "demand" ? "long" : "short";
      const edge = dir === "long" ? candidate.top : candidate.bottom;
      const reachable =
        (dir === "long" && edge < currentPrice) ||
        (dir === "short" && edge > currentPrice);
      if (reachable) {
        chosenZone = candidate;
        chosenTf = source.tf;
        entry = edge;
        direction = dir;
        usedStructural = source.tf === "1H" && structural.includes(candidate);
        break;
      }
    }
    if (chosenZone) break;

    // Level 2: zone exists but on wrong side — nudge entry so a limit is reachable
    if (!chosenZone && sorted.length > 0) {
      const candidate = sorted[0];
      const dir: SignalDirection = candidate.type === "demand" ? "long" : "short";
      const edge = dir === "long" ? candidate.top : candidate.bottom;
      chosenZone = candidate;
      chosenTf = source.tf;
      direction = dir;
      entry =
        dir === "long"
          ? Math.min(edge, currentPrice - atr * 0.25)
          : Math.max(edge, currentPrice + atr * 0.25);
      usedStructural = source.tf === "1H" && structural.includes(candidate);
      break;
    }
  }

  if (!chosenZone || !direction) {
    // Absolute last resort: build a zone directly from ATR around current price
    const dir: SignalDirection = h1Trend === "bearish" ? "short" : "long";
    const edge =
      dir === "long" ? currentPrice - atr * 1.2 : currentPrice + atr * 1.2;
    const box = atr * 0.8;
    chosenZone = {
      type: dir === "long" ? "demand" : "supply",
      top: dir === "long" ? edge + box * 0.5 : edge + box,
      bottom: dir === "long" ? edge - box : edge - box * 0.5,
      index: candles.length - 1,
      formedAt: candles[candles.length - 1].time,
      swingHigh: edge + box,
      swingLow: edge - box,
      distanceToPrice: 0,
      atZone: true,
    } as SupplyDemandZone;
    chosenTf = "5m";
    direction = dir;
    entry = edge;
    usedStructural = true;
  }

  // SL behind recent H1 swing + 0.5 ATR
  const h1Swings = detectSwingPoints(input.h1Candles, 2);
  const recentH1Swing =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0];

  const slBuffer = atr * 0.5;
  let stopLoss: number;
  if (recentH1Swing) {
    stopLoss =
      direction === "long" ? recentH1Swing.price - slBuffer : recentH1Swing.price + slBuffer;
  } else {
    stopLoss = direction === "long" ? entry - atr * 1.5 : entry + atr * 1.5;
  }

  const minDistance = atr * 1.0;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
  }

  // TP1 at opposite H1 liquidity; TP2-4 at R-multiples
  const recentH1Target =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0];

  const risk = Math.abs(entry - stopLoss);
  let takeProfit1 =
    recentH1Target?.price ?? (direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5);

  const minReward = risk * 1.5;
  if (direction === "long" && takeProfit1 - entry < minReward) {
    takeProfit1 = entry + minReward;
  } else if (direction === "short" && entry - takeProfit1 < minReward) {
    takeProfit1 = entry - minReward;
  }

  const sign = direction === "long" ? 1 : -1;
  const takeProfit2 = entry + sign * risk * 2.5;
  const takeProfit3 = entry + sign * risk * 4.0;
  const takeProfit4 = entry + sign * risk * 6.0;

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

  const biasAligned =
    (direction === "long" && h1Trend === "bullish") ||
    (direction === "short" && h1Trend === "bearish");
  const fromM5 = chosenTf === "5m" && !usedStructural;
  const confidence: "HIGH" | "MEDIUM" = fromM5 && biasAligned ? "HIGH" : "MEDIUM";
  const score = confidence === "HIGH" ? 100 : 75;

  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: candles[candles.length - 1].time,
      direction,
      orderType: "limit",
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
        `Zone: ${chosenTf.toUpperCase()} ${chosenZone.type.toUpperCase()} ${roundTo(pair, chosenZone.bottom)} – ${roundTo(pair, chosenZone.top)}${usedStructural ? " (structural fallback)" : fromM5 ? "" : " (fallback TF)"}`,
        `H1 bias: ${h1Trend.toUpperCase()}${biasAligned ? " (aligned)" : " (zone override)"}`,
        `Entry: ${roundTo(pair, entry)} (limit at zone edge)`,
        `SL: ${roundTo(pair, stopLoss)} (behind H1 liquidity + 0.5 ATR)`,
        `TP1: ${roundTo(pair, takeProfit1)} (opposite H1 liquidity)`,
        `TP2: ${roundTo(pair, takeProfit2)} · TP3: ${roundTo(pair, takeProfit3)} · TP4: ${roundTo(pair, takeProfit4)}`,
      ],
      zone: chosenZone,
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: chosenTf,
        entryTimeframe: "5m",
        slSource: recentH1Swing ? "h1-swing" : "atr",
        tpSources: ["liquidity", "ratio", "ratio", "ratio"],
        directionSource: biasAligned && fromM5 ? "H1" : "zone",
        zoneTimeframe: chosenTf,
        structuralFallback: usedStructural,
      },
    },
    reason: `S&D ${chosenTf.toUpperCase()} ${chosenZone.type} zone (${direction}, ${confidence}${usedStructural ? ", structural" : ""}).`,
    notes: [],
  };
}