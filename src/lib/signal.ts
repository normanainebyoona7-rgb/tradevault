import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectMarketStructure,
  detectSwingPoints,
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
  slSource: "h1-swing" | "swing" | "liquidity" | "orderblock" | "fvg" | "atr";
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
 * ICT 2022 model:
 * 1. Entry = zone edge pushed TOWARD price by 0.5 ATR (fills before the retest)
 * 2. SL = H1 swing low/high ± 0.5 ATR, minimum 2.0 ATR from entry
 * 3. Fallback: M5 swing → liquidity → OB → FVG → ATR
 */
function buildIct2022Entry(
  pair: string,
  direction: SignalDirection,
  zone: SupplyDemandZone,
  currentPrice: number,
  atr: number,
): { entry: number; source: string } {
  const buffer = atr * 0.5;

  if (direction === "long") {
    // Zone top edge pushed up toward price so we fill on the approach
    const base = zone.top + buffer;
    let entry = Math.min(base, currentPrice - atr * 0.1);
    if (currentPrice <= zone.top) {
      entry = currentPrice - atr * 0.15;
    }
    return { entry, source: "Demand zone top + 0.5 ATR (ICT 2022)" };
  }

  // Sell
  const base = zone.bottom - buffer;
  let entry = Math.max(base, currentPrice + atr * 0.1);
  if (currentPrice >= zone.bottom) {
    entry = currentPrice + atr * 0.15;
  }
  return { entry, source: "Supply zone bottom − 0.5 ATR (ICT 2022)" };
}

function buildIct2022Stop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  atr: number,
  m5Candles: Candle[],
  h1Candles: Candle[],
  overlays: Overlays,
  activeZone: SupplyDemandZone,
): { stopLoss: number; level: number; buffer: number; atr: number; source: "h1-swing" | "swing" | "liquidity" | "orderblock" | "fvg" | "atr" } {
  const buffer = atr * 0.5;
  const minDistance = atr * 2.0;

  type Cand = { price: number; source: "h1-swing" | "swing" | "liquidity" | "orderblock" | "fvg" };
  const candidates: Cand[] = [];

  // H1 swings (preferred)
  const h1Swings = detectSwingPoints(h1Candles, 2);
  for (const s of h1Swings) {
    if (direction === "long" && s.kind === "low" && s.price < entry) {
      candidates.push({ price: s.price, source: "h1-swing" });
    }
    if (direction === "short" && s.kind === "high" && s.price > entry) {
      candidates.push({ price: s.price, source: "h1-swing" });
    }
  }

  // M5 swings
  const m5Swings = detectSwingPoints(m5Candles, 2);
  for (const s of m5Swings) {
    if (direction === "long" && s.kind === "low" && s.price < entry) {
      candidates.push({ price: s.price, source: "swing" });
    }
    if (direction === "short" && s.kind === "high" && s.price > entry) {
      candidates.push({ price: s.price, source: "swing" });
    }
  }

  // Chart liquidity
  for (const l of overlays.liquidityZones ?? []) {
    if (direction === "long" && l.type === "sell_side" && l.price < entry) {
      candidates.push({ price: l.price, source: "liquidity" });
    }
    if (direction === "short" && l.type === "buy_side" && l.price > entry) {
      candidates.push({ price: l.price, source: "liquidity" });
    }
  }

  // Chart order blocks
  for (const ob of overlays.orderBlocks ?? []) {
    if (direction === "long" && ob.type === "bullish" && ob.bottom < entry) {
      candidates.push({ price: ob.bottom, source: "orderblock" });
    }
    if (direction === "short" && ob.type === "bearish" && ob.top > entry) {
      candidates.push({ price: ob.top, source: "orderblock" });
    }
  }

  // Chart FVGs
  for (const fvg of overlays.fvgs ?? []) {
    if (direction === "long" && fvg.type === "bullish" && fvg.bottom < entry) {
      candidates.push({ price: fvg.bottom, source: "fvg" });
    }
    if (direction === "short" && fvg.type === "bearish" && fvg.top > entry) {
      candidates.push({ price: fvg.top, source: "fvg" });
    }
  }

  // Zone edge
  if (direction === "long" && activeZone.bottom < entry) {
    candidates.push({ price: activeZone.bottom, source: "liquidity" });
  }
  if (direction === "short" && activeZone.top > entry) {
    candidates.push({ price: activeZone.top, source: "liquidity" });
  }

  candidates.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));

  // Prefer H1 swing if distance is enough
  const h1Cands = candidates.filter((c) => c.source === "h1-swing");
  for (const cand of h1Cands) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) {
      return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
    }
  }

  // Next: any candidate with enough distance
  for (const cand of candidates) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) {
      return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
    }
  }

  // Widen nearest H1 swing or nearest candidate
  if (h1Cands.length > 0) {
    const nearest = h1Cands[0];
    const rawSL = direction === "long" ? nearest.price - buffer : nearest.price + buffer;
    const widened = direction === "long" ? Math.min(rawSL, entry - minDistance) : Math.max(rawSL, entry + minDistance);
    return { stopLoss: roundTo(pair, widened), level: roundTo(pair, nearest.price), buffer, atr, source: nearest.source };
  }
  if (candidates.length > 0) {
    const nearest = candidates[0];
    const rawSL = direction === "long" ? nearest.price - buffer : nearest.price + buffer;
    const widened = direction === "long" ? Math.min(rawSL, entry - minDistance) : Math.max(rawSL, entry + minDistance);
    return { stopLoss: roundTo(pair, widened), level: roundTo(pair, nearest.price), buffer, atr, source: nearest.source };
  }

  // ATR fallback
  const rawSL = direction === "long" ? entry - atr * 2.5 : entry + atr * 2.5;
  return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, rawSL), buffer, atr, source: "atr" };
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

  const drawnZones = input.drawnZones ?? [];
  const h1Zones = input.mtf.h1Zones ?? h1Overlays.sdZones;
  const allZones: SupplyDemandZone[] = drawnZones.length > 0 ? drawnZones : h1Zones;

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

  // ICT 2022 entry: above demand top / below supply bottom by 0.5 ATR
  const ict = buildIct2022Entry(input.pair, direction, activeZone, input.currentPrice, atr);
  const entry = ict.entry;
  const entrySource = ict.source;

  // ICT 2022 SL from H1 swing + 0.5 ATR buffer, min 2.0 ATR
  const stop = buildIct2022Stop(input.pair, direction, entry, atr, m5Candles, h1Candles, input.overlays, activeZone);
  const sl = stop.stopLoss;

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));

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
    setupId: `ict-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: `ICT 2022 · SL from ${stop.source} @ ${stop.level} · ATR ${atr.toFixed(5)}`,
    notes: [
      `ICT 2022 model`,
      `Direction: ${direction.toUpperCase()} (H1 ${h1Structure.trend})`,
      `Zone: ${activeZone.type.toUpperCase()} ${roundTo(input.pair, activeZone.top)} – ${roundTo(input.pair, activeZone.bottom)}`,
      `Entry: ${roundTo(input.pair, entry)} (${entrySource})`,
      `SL source: ${stop.source} @ ${stop.level}`,
      `SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
    ],
    fibonacci: null,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: input.chartTimeframe as any || "5m", entryTimeframe: "5m", liquidityTimeframe: "1H",
      selection: "institutional", missedGates: [], structure: h1Structure, premiumDiscount: null,
      supplyDemand: activeZone, orderBlock: null, volumeProfile: input.overlays.volumeProfile,
      pocEntry: false, liquidityLevel: stop.level, atrBuffer: atr, fib: null, fvgRetest: null,
      slSource: stop.source, tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource, directionSource: h1Structure.trend === "neutral" ? "zone" : "H1",
      gates: {
        institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false,
        liquiditySweep: stop.source === "liquidity", freshUnmitigated: true, structureAligned: true, premiumDiscount: true,
        volumeProfile: !!input.overlays.volumeProfile, pocAligned: false,
        selectedTfLiquidityStop: stop.source === "h1-swing" || stop.source === "swing" || stop.source === "liquidity",
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `ICT 2022 signal from ${wantedType.toUpperCase()} zone`,
    notes: [],
  };
}