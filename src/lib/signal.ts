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
  riskPips: number;
  rewardPips: number;
  riskReward: string;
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
// HTF bias: H1 structure (bullish -> longs only, bearish -> shorts only)
// Entry: M5 fresh S&D zone (limit order on the correct side of price)
// SL: behind H1 recent swing (liquidity) + ATR buffer
// TP: opposite H1 swing (liquidity target), min 1:1.5 RR

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (candles.length < 50) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }
  if (!input.h1Candles || input.h1Candles.length < 50) {
    return { setup: null, reason: "Not enough H1 data for bias.", notes: [] };
  }

  const atr = calcATR(candles, 14);

  // 1. HIGHER TIMEFRAME BIAS (H1)
  const h1Structure = mtf?.h1Structure ?? detectMarketStructure(input.h1Candles);
  let direction: SignalDirection | null = null;

  if (h1Structure.trend === "bullish") direction = "long";
  else if (h1Structure.trend === "bearish") direction = "short";

  if (!direction) {
    return { setup: null, reason: "H1 structure is neutral — no clear HTF bias.", notes: [] };
  }

  // 2. FRESH SUPPLY/DEMAND ZONE ON M5
  // computeOverlays() -> detectZones() already strips out broken/mitigated zones.
  const zones = input.overlays.sdZones ?? [];
  const targetZoneType = direction === "long" ? "demand" : "supply";
  const validZones = zones.filter((z) => z.type === targetZoneType);

  if (validZones.length === 0) {
    return { setup: null, reason: `No fresh M5 ${targetZoneType} zone available.`, notes: [] };
  }

  // Pick the zone closest to current price (fresh, relevant)
  const zone = [...validZones].sort(
    (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
  )[0];

  // Entry at the proximal edge of the zone: top of demand, bottom of supply
  let entry = direction === "long" ? zone.top : zone.bottom;

  // 3. STOP LOSS BEHIND H1 LIQUIDITY (recent H1 swing)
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

  // Never tighter than 1 ATR from entry
  const minDistance = atr * 1.0;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
  }

  // 4. SINGLE TAKE PROFIT AT OPPOSITE H1 LIQUIDITY
  const recentH1Target =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0];

  if (!recentH1Target) {
    return { setup: null, reason: "No H1 liquidity target available for TP.", notes: [] };
  }

  let takeProfit1 = recentH1Target.price;

  // Enforce minimum 1:1.5 RR
  const risk = Math.abs(entry - stopLoss);
  const minReward = risk * 1.5;
  if (direction === "long" && takeProfit1 - entry < minReward) {
    takeProfit1 = entry + minReward;
  } else if (direction === "short" && entry - takeProfit1 < minReward) {
    takeProfit1 = entry - minReward;
  }

  // 5. LIMIT ORDER MUST STILL BE REACHABLE
  if (direction === "long" && entry >= currentPrice) {
    return { setup: null, reason: "Price already above demand entry — limit missed.", notes: [] };
  }
  if (direction === "short" && entry <= currentPrice) {
    return { setup: null, reason: "Price already below supply entry — limit missed.", notes: [] };
  }

  const riskPips = Math.round(risk / pipSize(pair));
  const rewardPips = Math.round(Math.abs(entry - takeProfit1) / pipSize(pair));
  const rr = `1:${(rewardPips / (riskPips || 1)).toFixed(1)}`;

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: candles[candles.length - 1].time,
      direction,
      orderType: "limit",
      signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
      entry: roundTo(pair, entry),
      stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, takeProfit1),
      riskPips,
      rewardPips,
      riskReward: rr,
      confidence: "HIGH",
      score: 100,
      notes: [
        `HTF bias: H1 ${direction.toUpperCase()}`,
        `M5 ${targetZoneType.toUpperCase()} zone: ${roundTo(pair, zone.bottom)} – ${roundTo(pair, zone.top)}`,
        `Entry: ${roundTo(pair, entry)} (limit at zone edge)`,
        `SL: ${roundTo(pair, stopLoss)} (behind H1 liquidity + 0.5 ATR)`,
        `TP: ${roundTo(pair, takeProfit1)} (opposite H1 liquidity)`,
      ],
      zone,
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: "5m",
        entryTimeframe: "5m",
        slSource: "h1-swing",
        tpSources: ["liquidity"],
        directionSource: "H1",
      },
    },
    reason: `Pure S&D: H1 ${direction} bias, fresh M5 ${targetZoneType} zone.`,
    notes: [],
  };
}