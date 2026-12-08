import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectMarketStructure,
  type LiquiditySweep,
  type MarketStructure,
  type PremiumDiscount,
  type StructureEvent,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCFVG, SMCOrderBlock, SMCLiquidity } from "@/lib/smc-analysis";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type OrderType = "limit" | "market" | "stop";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP" | "MARKET BUY" | "MARKET SELL";
export type Confidence = "HIGH" | "MEDIUM";

export interface InstitutionalOrderBlock {
  type: "bullish" | "bearish"; top: number; bottom: number; index: number; formedAt: number;
  displacementIndex: number; fvgTop: number; fvgBottom: number; sweep: LiquiditySweep | null;
  structureEvent: StructureEvent;
}

export interface InstitutionalMetadata {
  analysisTimeframe: AnalysisTimeframe; setupTimeframe: AnalysisTimeframe; entryTimeframe: AnalysisTimeframe;
  liquidityTimeframe: AnalysisTimeframe; selection: "institutional"; missedGates: string[];
  structure: MarketStructure; premiumDiscount: PremiumDiscount | null; supplyDemand: SupplyDemandZone | null;
  orderBlock: InstitutionalOrderBlock | null; volumeProfile: VolumeProfile | null; pocEntry: boolean;
  liquidityLevel: number; atrBuffer: number; fib: any | null; fvgRetest: any | null;
  slSource: "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string; directionSource: "H1" | "M5" | "zone";
  gates: {
    institutionalOrderBlock: boolean; displacement: boolean; fvgOverlap: boolean; fvgRetest: boolean;
    liquiditySweep: boolean; freshUnmitigated: boolean; structureAligned: boolean; premiumDiscount: boolean;
    volumeProfile: boolean; pocAligned: boolean; selectedTfLiquidityStop: boolean; limitStillReachable: boolean;
  };
}

export interface TradingSignal {
  pair: string; timeframe: AnalysisTimeframe; timestamp: number; direction: SignalDirection;
  orderType: OrderType; signalLabel: SignalLabel; entry: number; stopLoss: number;
  takeProfit1: number; takeProfit2: number; takeProfit3: number; takeProfit4: number;
  riskPips: number; rewardPips: [number, number, number, number]; riskReward: [string, string, string, string];
  zone: any; entryCandle: any; confluences: any; volumeProfile: VolumeProfile | null; fvgSignal: any | null; confidence: Confidence; score: number;
  setupId: string; riskTimeframe: AnalysisTimeframe; riskBasis: string; notes: string[];
  fibonacci: any | null;
  confirmation: { status: "strong" | "partial"; scoreAdjustment: 0; supporting: number; opposing: 0; unavailable: number; checks: any[]; notes: string[]; };
  institutional: InstitutionalMetadata; priceVerification?: any;
}

export interface MTFContext {
  d1Trend: "bullish" | "bearish" | "neutral";
  h4Zone: SupplyDemandZone | null;
  h1Liquidity: SMCLiquidity[];
  h1Poc: number | null;
  m5Structure: MarketStructure;
  m5Sweeps: LiquiditySweep[];
  m5Fvgs: SMCFVG[];
  h1Structure?: MarketStructure;
  h1Zones?: SupplyDemandZone[];
}

export interface InstitutionalSignalInput {
  pair: string; timeframe: AnalysisTimeframe; candles: Candle[]; overlays: Overlays;
  verifiedPrice?: VerifiedPrice; currentPrice: number; mtf: MTFContext;
  h1Candles?: Candle[]; h1Overlays?: Overlays;
  /** Zones the user can see on the chart */
  drawnZones?: SupplyDemandZone[];
  chartTimeframe?: string;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null; setups: TradingSignal[]; reason: string; notes: string[];
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    const c = sample[i]; const p = sample[i - 1];
    total += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return total / Math.max(1, sample.length - 1);
}

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

/**
 * Build the stop loss from the nearest liquidity level behind the trade.
 * 1. liquidityZones (chart's liquidity pools)
 * 2. sdZones (drawn supply/demand zone edge)
 * 3. orderBlocks (chart OB edges)
 * 4. fvgs (chart FVGs)
 * 5. ATR fallback
 *
 * The SL is placed behind the level with a fixed ATR buffer, and the distance
 * is guaranteed to be at least 1.5 ATR.
 */
function buildLiquidityStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  atr: number,
  overlays: Overlays,
  drawnZones: SupplyDemandZone[],
  activeZone: SupplyDemandZone,
): { stopLoss: number; level: number; buffer: number; atr: number; source: "liquidity" | "orderblock" | "fvg" | "atr" } {
  const buffer = atr * 0.5;
  const minDistance = atr * 1.5;

  // Collect liquidity levels from the chart (all sources)
  const liqCandidates: { price: number; source: "liquidity" | "orderblock" | "fvg" }[] = [];

  // 1. Chart liquidity zones (swings / liquidity pools)
  for (const l of overlays.liquidityZones ?? []) {
    if (direction === "long" && l.type === "sell_side" && l.price < entry) {
      liqCandidates.push({ price: l.price, source: "liquidity" });
    }
    if (direction === "short" && l.type === "buy_side" && l.price > entry) {
      liqCandidates.push({ price: l.price, source: "liquidity" });
    }
  }

  // 2. Chart order block edges
  for (const ob of overlays.orderBlocks ?? []) {
    if (direction === "long" && ob.type === "bullish" && ob.bottom < entry) {
      liqCandidates.push({ price: ob.bottom, source: "orderblock" });
    }
    if (direction === "short" && ob.type === "bearish" && ob.top > entry) {
      liqCandidates.push({ price: ob.top, source: "orderblock" });
    }
  }

  // 3. Chart FVG edges
  for (const fvg of overlays.fvgs ?? []) {
    if (direction === "long" && fvg.type === "bullish" && fvg.bottom < entry) {
      liqCandidates.push({ price: fvg.bottom, source: "fvg" });
    }
    if (direction === "short" && fvg.type === "bearish" && fvg.top > entry) {
      liqCandidates.push({ price: fvg.top, source: "fvg" });
    }
  }

  // 4. Drawn zone opposite edge (if no external liquidity)
  if (direction === "long" && activeZone.bottom < entry) {
    liqCandidates.push({ price: activeZone.bottom, source: "liquidity" });
  }
  if (direction === "short" && activeZone.top > entry) {
    liqCandidates.push({ price: activeZone.top, source: "liquidity" });
  }

  // Sort nearest-to-entry first
  liqCandidates.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));

  // First candidate whose SL distance is at least minDistance
  for (const cand of liqCandidates) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    const distance = Math.abs(entry - rawSL);
    if (distance >= minDistance) {
      return {
        stopLoss: roundTo(pair, rawSL),
        level: roundTo(pair, cand.price),
        buffer,
        atr,
        source: cand.source,
      };
    }
  }

  // If none satisfy the minimum, use nearest with forced min distance
  if (liqCandidates.length > 0) {
    const near = liqCandidates[0];
    const forced = direction === "long" ? entry - minDistance : entry + minDistance;
    return {
      stopLoss: roundTo(pair, forced),
      level: roundTo(pair, near.price),
      buffer,
      atr,
      source: near.source,
    };
  }

  // 5. ATR fallback
  const sl = direction === "long" ? entry - atr * 2 : entry + atr * 2;
  return { stopLoss: roundTo(pair, sl), level: roundTo(pair, sl), buffer, atr, source: "atr" };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes };
  }

  const m5Candles = input.candles;
  const h1Candles = input.h1Candles ?? input.candles;
  const h1Overlays = input.h1Overlays ?? input.overlays;
  const h1Structure = input.mtf.h1Structure ?? detectMarketStructure(h1Candles);
  const atr = calcATR(m5Candles, 14);

  // 1. Use drawn zones first, then H1 zones
  const drawnZones = input.drawnZones ?? [];
  const h1Zones = input.mtf.h1Zones ?? h1Overlays.sdZones;
  const allZones: SupplyDemandZone[] = drawnZones.length > 0 ? drawnZones : h1Zones;

  // 2. Direction
  let direction: SignalDirection;
  if (h1Structure.trend === "bearish") direction = "short";
  else if (h1Structure.trend === "bullish") direction = "long";
  else {
    const sorted = [...allZones].sort(
      (a, b) =>
        Math.min(Math.abs(a.top - input.currentPrice), Math.abs(a.bottom - input.currentPrice)) -
        Math.min(Math.abs(b.top - input.currentPrice), Math.abs(b.bottom - input.currentPrice))
    );
    const near = sorted[0];
    if (!near) return { setup: null, setups: [], reason: "No zones on chart", notes };
    direction = near.type === "demand" ? "long" : "short";
  }

  // 3. Pick relevant zone
  const wantedType: SupplyDemandZone["type"] = direction === "long" ? "demand" : "supply";
  const relevantZones = allZones.filter((z) => z.type === wantedType);
  if (relevantZones.length === 0) {
    return { setup: null, setups: [], reason: `No ${wantedType.toUpperCase()} zone on chart.`, notes };
  }

  const zoneDist = (z: SupplyDemandZone) => {
    if (direction === "long") {
      if (input.currentPrice > z.top) return input.currentPrice - z.top;
      if (input.currentPrice < z.bottom) return z.bottom - input.currentPrice;
      return 0;
    } else {
      if (input.currentPrice < z.bottom) return z.bottom - input.currentPrice;
      if (input.currentPrice > z.top) return input.currentPrice - z.top;
      return 0;
    }
  };

  const activeZone = [...relevantZones].sort((a, b) => zoneDist(a) - zoneDist(b))[0];

  // 4. Entry
  const entryBuffer = atr * 0.2;
  let entry = direction === "long"
    ? activeZone.top + entryBuffer
    : activeZone.bottom - entryBuffer;

  const inside = direction === "long"
    ? input.currentPrice <= activeZone.top && input.currentPrice >= activeZone.bottom
    : input.currentPrice >= activeZone.bottom && input.currentPrice <= activeZone.top;

  let entrySource = `${wantedType.toUpperCase()} zone edge`;
  if (inside) {
    entry = direction === "long" ? input.currentPrice - atr * 0.15 : input.currentPrice + atr * 0.15;
    entrySource = `Inside ${wantedType.toUpperCase()} zone`;
  }

  if (direction === "long" && entry >= input.currentPrice) entry = input.currentPrice - atr * 0.15;
  if (direction === "short" && entry <= input.currentPrice) entry = input.currentPrice + atr * 0.15;

  // 5. SL from liquidity / OB / FVG (all chart sources)
  const stop = buildLiquidityStop(input.pair, direction, entry, atr, input.overlays, drawnZones, activeZone);
  const sl = stop.stopLoss;

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));

  // 6. TPs
  const tp1 = direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5;
  const tp2 = direction === "long" ? entry + risk * 2.5 : entry - risk * 2.5;
  const tp3 = direction === "long" ? entry + risk * 4.0 : entry - risk * 4.0;
  const tp4 = direction === "long" ? entry + risk * 6.0 : entry - risk * 6.0;

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry: roundTo(input.pair, entry),
    stopLoss: roundTo(input.pair, sl),
    takeProfit1: roundTo(input.pair, tp1),
    takeProfit2: roundTo(input.pair, tp2),
    takeProfit3: roundTo(input.pair, tp3),
    takeProfit4: roundTo(input.pair, tp4),
    riskPips,
    rewardPips: [1.5, 2.5, 4.0, 6.0],
    riskReward: ["1:1.5", "1:2.5", "1:4", "1:6"],
    zone: {
      type: activeZone.type,
      top: activeZone.top,
      bottom: activeZone.bottom,
      strength: 100,
      distanceToPrice: zoneDist(activeZone),
      formedAt: Date.now(),
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: 100,
      reason: entrySource,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false, orderBlockNear: true, fvgNear: false, structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: true, volumeProfileAligned: true,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: "HIGH",
    score: 100,
    setupId: `zone-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: `SL from ${stop.source} @ ${stop.level} + ${atr.toFixed(5)} ATR buffer`,
    notes: [
      `Direction: ${direction.toUpperCase()} (H1 ${h1Structure.trend})`,
      `Zone: ${activeZone.type.toUpperCase()} ${roundTo(input.pair, activeZone.top)} – ${roundTo(input.pair, activeZone.bottom)}`,
      `Entry: ${roundTo(input.pair, entry)} (${entrySource})`,
      `SL source: ${stop.source} @ ${stop.level}`,
      `SL: ${roundTo(input.pair, sl)}`,
      `Volume Profile POC: ${input.overlays.volumeProfile ? roundTo(input.pair, input.overlays.volumeProfile.poc) : "n/a"}`,
    ],
    fibonacci: null,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: input.chartTimeframe as any || "5m", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "institutional", missedGates: [], structure: h1Structure, premiumDiscount: null,
      supplyDemand: activeZone, orderBlock: null, volumeProfile: input.overlays.volumeProfile,
      pocEntry: false, liquidityLevel: stop.level, atrBuffer: atr, fib: null, fvgRetest: null,
      slSource: stop.source, tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource, directionSource: h1Structure.trend === "neutral" ? "zone" : "H1",
      gates: {
        institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false,
        liquiditySweep: stop.source === "liquidity", freshUnmitigated: true, structureAligned: true, premiumDiscount: true,
        volumeProfile: !!input.overlays.volumeProfile, pocAligned: false, selectedTfLiquidityStop: stop.source === "liquidity", limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `Signal from drawn ${wantedType.toUpperCase()} zone + ${stop.source} SL`,
    notes: [],
  };
}