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

// --- PURE SUPPLY & DEMAND ENGINE ---
// 1) H1 bias filters direction (bullish -> demand only, bearish -> supply only, neutral -> any fresh zone).
// 2) MTF fallback: M5 -> M15 -> H1 -> H4 so a fresh zone is always found if one exists anywhere.
// 3) Entry = proximal zone edge (limit). Must be on the correct side of price.
// 4) SL = behind recent H1 swing (liquidity) + 0.5 ATR, min 1 ATR from entry.
// 5) TP1 = opposite H1 swing (liquidity target); min 1.5R if none. TP2-4 = 2.5R / 4R / 6R.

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

  // Direction filter: bullish -> demand, bearish -> supply, neutral -> any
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

  // Try each TF in order (M5 -> M15 -> H1 -> H4)
  let chosenZone: SupplyDemandZone | null = null;
  let chosenTf: AnalysisTimeframe = input.timeframe;
  let entry = 0;
  let direction: SignalDirection | null = null;

  for (const source of sources) {
    if (!source.zones || source.zones.length === 0) continue;

    // Apply H1 bias filter if bias is directional; neutral accepts any type
    const filtered = targetZoneType
      ? source.zones.filter((z) => z.type === targetZoneType)
      : source.zones;
    if (filtered.length === 0) continue;

    // Closest to current price first
    const sorted = [...filtered].sort(
      (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    );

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
        break;
      }
    }
    if (chosenZone) break;
  }

  if (!chosenZone || !direction) {
    const breakdown = sources
      .map((s) => {
        const total = (s.zones || []).length;
        const match = targetZoneType
          ? (s.zones || []).filter((z) => z.type === targetZoneType).length
          : total;
        return `${s.tf}: ${total} zones (${match} ${targetZoneType ?? "any"} match)`;
      })
      .join(" · ");
    return {
      setup: null,
      reason: `No reachable ${targetZoneType ?? "any"} S&D zone across timeframes — ${breakdown}. Price ${roundTo(pair, currentPrice)}, H1 ${h1Trend}.`,
      notes: [],
    };
  }

  // SL behind recent H1 swing (liquidity) + 0.5 ATR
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
  const fromM5 = chosenTf === "5m";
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
        `Zone: ${chosenTf.toUpperCase()} ${chosenZone.type.toUpperCase()} ${roundTo(pair, chosenZone.bottom)} – ${roundTo(pair, chosenZone.top)}${fromM5 ? "" : " (fallback TF)"}`,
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
        slSource: "h1-swing",
        tpSources: ["liquidity", "ratio", "ratio", "ratio"],
        directionSource: biasAligned && fromM5 ? "H1" : "zone",
        zoneTimeframe: chosenTf,
      },
    },
    reason: `Pure S&D: ${chosenTf.toUpperCase()} ${chosenZone.type} zone (${direction}, ${confidence}).`,
    notes: [],
  };
}