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

// --- PURE SUPPLY & DEMAND ENGINE ---
// Rule: trade the fresh (unmitigated) M5 zone that is marked on the chart.
// - zone.type "demand" -> long, zone.type "supply" -> short
// - H1 bias is informational only; the zone decides direction
// - Entry at proximal edge (top of demand / bottom of supply)
// - SL behind recent H1 swing (liquidity) + ATR buffer
// - TP1 = opposite H1 swing (liquidity), TP2-4 = R-multiples

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (candles.length < 50) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }
  if (!input.h1Candles || input.h1Candles.length < 50) {
    return { setup: null, reason: "Not enough H1 data for SL/TP anchoring.", notes: [] };
  }

  const atr = calcATR(candles, 14);

  // 1. Take every fresh zone the chart shows (detectZones already filters mitigated ones)
  const zones = input.overlays.sdZones ?? [];
  if (zones.length === 0) {
    return { setup: null, reason: "No fresh S&D zones marked on the chart.", notes: [] };
  }

  // 2. Pick the zone closest to current price (most actionable)
  const zone = [...zones].sort(
    (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
  )[0];

  const direction: SignalDirection = zone.type === "demand" ? "long" : "short";
  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  // 3. Entry at the proximal edge of the zone (top of demand, bottom of supply)
  const entry = direction === "long" ? zone.top : zone.bottom;

  // Limit must still be reachable (price on the correct side)
  if (direction === "long" && entry >= currentPrice) {
    return {
      setup: null,
      reason: `Demand zone top (${roundTo(pair, entry)}) is at/above current price (${roundTo(pair, currentPrice)}) — limit not reachable.`,
      notes: [],
    };
  }
  if (direction === "short" && entry <= currentPrice) {
    return {
      setup: null,
      reason: `Supply zone bottom (${roundTo(pair, entry)}) is at/below current price (${roundTo(pair, currentPrice)}) — limit not reachable.`,
      notes: [],
    };
  }

  // 4. Stop Loss behind recent H1 swing (liquidity)
  const h1Swings = detectSwingPoints(input.h1Candles, 2);
  const recentH1Swing =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0];

  if (!recentH1Swing) {
    return { setup: null, reason: "No valid H1 liquidity swing to anchor SL.", notes: [] };
  }

  const slBuffer = atr * 0.5;
  let stopLoss =
    direction === "long" ? recentH1Swing.price - slBuffer : recentH1Swing.price + slBuffer;

  // Min distance 1 ATR from entry
  const minDistance = atr * 1.0;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
  }

  // 5. TP1 at opposite H1 liquidity (or min 1:1.5R), TP2-4 at R-multiples
  const recentH1Target =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0];

  const risk = Math.abs(entry - stopLoss);
  let takeProfit1 = recentH1Target?.price ?? (direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5);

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

  const h1Structure = mtf?.h1Structure ?? detectMarketStructure(input.h1Candles);
  const biasAligned =
    (direction === "long" && h1Structure.trend === "bullish") ||
    (direction === "short" && h1Structure.trend === "bearish");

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
      confidence: biasAligned ? "HIGH" : "MEDIUM",
      score: biasAligned ? 100 : 75,
      notes: [
        `Zone: M5 ${zone.type.toUpperCase()} ${roundTo(pair, zone.bottom)} – ${roundTo(pair, zone.top)}`,
        `H1 bias: ${String(h1Structure.trend).toUpperCase()}${biasAligned ? " (aligned)" : " (counter-trend — zone override)"}`,
        `Entry: ${roundTo(pair, entry)} (limit at zone edge)`,
        `SL: ${roundTo(pair, stopLoss)} (behind H1 liquidity + 0.5 ATR)`,
        `TP1: ${roundTo(pair, takeProfit1)} (opposite H1 liquidity)`,
      ],
      zone,
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: "5m",
        entryTimeframe: "5m",
        slSource: "h1-swing",
        tpSources: ["liquidity", "ratio", "ratio", "ratio"],
        directionSource: "zone",
      },
    },
    reason: `Pure S&D: fresh M5 ${zone.type} zone (${direction}).`,
    notes: [],
  };
}