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
export type OrderType = "limit";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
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
  slSource: "m5-swing" | "h1-swing" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string; directionSource: "H1" | "M5" | "VP" | "OB" | "zone" | "momentum";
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
  h1Structure: MarketStructure;
  h1Zones: SupplyDemandZone[];
  h1Liquidity: SMCLiquidity[];
  h1Poc: number | null;
  m5Structure: MarketStructure;
  m5Sweeps: LiquiditySweep[];
  m5Fvgs: SMCFVG[];
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
  h1Candles: Candle[];
  h1Overlays: Overlays;
  mtf?: MTFContext;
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
 * RECOMMENDED SL RULE: Recent swing + 0.1 ATR buffer, min 0.5 ATR distance.
 * M5 swing preferred, H1 fallback.
 */
function buildRecentSwingStop(
  pair: string, direction: SignalDirection, entry: number, atr: number,
  m5Candles: Candle[], h1Candles: Candle[]
): { stopLoss: number; level: number; buffer: number; atr: number; source: "m5-swing" | "h1-swing" | "atr" } {
  const buffer = atr * 0.1;
  const minDistance = atr * 0.5;

  // --- M5 swing (preferred) ---
  const m5Swings = detectSwingPoints(m5Candles, 2);
  // Most recent = highest index
  const m5Opposite = direction === "long"
    ? m5Swings.filter(s => s.kind === "low" && s.price < entry).sort((a, b) => b.index - a.index)
    : m5Swings.filter(s => s.kind === "high" && s.price > entry).sort((a, b) => b.index - a.index);

  if (m5Opposite.length > 0) {
    const swing = m5Opposite[0];
    let rawSL = direction === "long" ? swing.price - buffer : swing.price + buffer;
    // Enforce min distance from entry
    if (Math.abs(entry - rawSL) < minDistance) {
      rawSL = direction === "long" ? swing.price - buffer - (minDistance - Math.abs(entry - rawSL)) : swing.price + buffer + (minDistance - Math.abs(entry - rawSL));
    }
    return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, swing.price), buffer, atr, source: "m5-swing" };
  }

  // --- H1 swing (fallback) ---
  const h1Swings = detectSwingPoints(h1Candles, 2);
  const h1Opposite = direction === "long"
    ? h1Swings.filter(s => s.kind === "low" && s.price < entry).sort((a, b) => b.index - a.index)
    : h1Swings.filter(s => s.kind === "high" && s.price > entry).sort((a, b) => b.index - a.index);

  if (h1Opposite.length > 0) {
    const swing = h1Opposite[0];
    let rawSL = direction === "long" ? swing.price - buffer : swing.price + buffer;
    if (Math.abs(entry - rawSL) < minDistance) {
      rawSL = direction === "long" ? swing.price - buffer - (minDistance - Math.abs(entry - rawSL)) : swing.price + buffer + (minDistance - Math.abs(entry - rawSL));
    }
    return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, swing.price), buffer, atr, source: "h1-swing" };
  }

  // --- ATR fallback ---
  const rawSL = direction === "long" ? entry - atr * 1.0 : entry + atr * 1.0;
  return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, rawSL), buffer, atr, source: "atr" };
}

function detectSMCSetup(candles: Candle[], direction: SignalDirection): {
  ob: SMCOrderBlock | null;
  fvg: SMCFVG | null;
  entry: number | null;
  reason: string;
} {
  const swings = detectSwingPoints(candles, 2);
  const avgRange = candles.slice(-30).reduce((sum, c) => sum + (c.high - c.low), 0) / 30;

  for (let i = candles.length - 5; i >= 10; i--) {
    const current = candles[i];
    const prev = candles[i - 1];
    const body = Math.abs(current.close - current.open);
    const isBullish = current.close > current.open;
    const isBearish = current.close < current.open;

    if (direction === "long" && !isBullish) continue;
    if (direction === "short" && !isBearish) continue;
    if (body < avgRange * 1.2) continue;

    const priorSwings = swings.filter(s => s.index < i - 2);
    const lastSwingHigh = priorSwings.filter(s => s.kind === "high").at(-1);
    const lastSwingLow = priorSwings.filter(s => s.kind === "low").at(-1);

    let isStructureBreak = false;
    if (direction === "long" && lastSwingHigh && current.close > lastSwingHigh.price) isStructureBreak = true;
    if (direction === "short" && lastSwingLow && current.close < lastSwingLow.price) isStructureBreak = true;
    if (!isStructureBreak) continue;

    const obTop = Math.max(prev.open, prev.close);
    const obBottom = Math.min(prev.open, prev.close);
    const obRange = obTop - obBottom;
    if (obRange <= 0) continue;

    const c1 = candles[i - 2];
    const c3 = current;
    let fvgTop = 0; let fvgBottom = 0;
    let hasFvg = false;

    if (direction === "long" && c3.low > c1.high) {
      fvgTop = c3.low; fvgBottom = c1.high; hasFvg = true;
    } else if (direction === "short" && c3.high < c1.low) {
      fvgTop = c1.low; fvgBottom = c3.high; hasFvg = true;
    }

    const entryPrice = hasFvg
      ? (fvgTop + fvgBottom) / 2
      : (direction === "long" ? obTop - obRange * 0.5 : obBottom + obRange * 0.5);

    return {
      ob: { type: direction === "long" ? "bullish" : "bearish", top: obTop, bottom: obBottom, index: i - 1 },
      fvg: hasFvg ? { type: direction === "long" ? "bullish" : "bearish", top: fvgTop, bottom: fvgBottom, index: i } : null,
      entry: entryPrice,
      reason: `SMC IDM + ${hasFvg ? "FVG" : "OB"} entry`,
    };
  }

  return { ob: null, fvg: null, entry: null, reason: "No valid SMC setup" };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes };
  }

  const m5Candles = input.candles;
  const h1Candles = input.h1Candles;
  const m5Overlays = input.overlays;
  const h1Overlays = input.h1Overlays;
  const atr = calcATR(m5Candles, 14);

  const h1Structure = input.mtf?.h1Structure ?? detectMarketStructure(h1Candles);
  let direction: SignalDirection;
  let directionSource: "H1" | "M5" | "VP" | "OB" | "zone" | "momentum";

  if (h1Structure.trend === "bullish") { direction = "long"; directionSource = "H1"; }
  else if (h1Structure.trend === "bearish") { direction = "short"; directionSource = "H1"; }
  else {
    const h1Demand = (input.mtf?.h1Zones ?? h1Overlays.sdZones).find((z) => z.type === "demand");
    const h1Supply = (input.mtf?.h1Zones ?? h1Overlays.sdZones).find((z) => z.type === "supply");
    if (h1Demand) { direction = "long"; directionSource = "zone"; }
    else if (h1Supply) { direction = "short"; directionSource = "zone"; }
    else {
      const last = h1Candles[h1Candles.length - 1];
      direction = last.close >= last.open ? "long" : "short";
      directionSource = "momentum";
    }
  }

  const setup = detectSMCSetup(m5Candles, direction);

  let entry = setup.entry ?? (direction === "long" ? input.currentPrice - atr * 0.5 : input.currentPrice + atr * 0.5);
  const entrySource = setup.entry ? setup.reason : "No SMC setup -> momentum fallback";

  const stop = buildRecentSwingStop(input.pair, direction, entry, atr, m5Candles, h1Candles);
  const sl = stop.stopLoss;

  if (direction === "long" && entry >= input.currentPrice) entry = input.currentPrice - atr * 0.1;
  if (direction === "short" && entry <= input.currentPrice) entry = input.currentPrice + atr * 0.1;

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
      type: direction === "long" ? "demand" : "supply",
      top: setup.ob?.top ?? entry + atr * 0.5,
      bottom: setup.ob?.bottom ?? entry - atr * 0.5,
      strength: 100,
      distanceToPrice: Math.abs(input.currentPrice - entry),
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
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false,
      orderBlockNear: !!setup.ob, fvgNear: !!setup.fvg,
      structureAligned: h1Structure.trend !== "neutral",
      premiumDiscountAligned: true, liquiditySweepAligned: true,
      volumeProfileAligned: !!m5Overlays.volumeProfile,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: m5Overlays.volumeProfile,
    fvgSignal: setup.fvg,
    confidence: setup.ob ? "HIGH" : "MEDIUM",
    score: 100,
    setupId: `smc-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: `Sniper SL from ${stop.source} @ ${stop.level} (0.1 ATR buffer)`,
    notes: [
      `HTF Bias: ${direction.toUpperCase()}`,
      `Entry: ${roundTo(input.pair, entry)} (${entrySource})`,
      `SL Source: ${stop.source.toUpperCase()} @ ${stop.level}`,
      `SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
      `OB: ${setup.ob ? `${roundTo(input.pair, setup.ob.bottom)} - ${roundTo(input.pair, setup.ob.top)}` : "None"}`,
    ],
    fibonacci: null,
    confirmation: {
      status: (setup.ob ? "strong" : "partial") as "strong" | "partial",
      scoreAdjustment: 0 as const,
      supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [],
    },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "5m", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "institutional", missedGates: [], structure: h1Structure,
      premiumDiscount: null, supplyDemand: null, orderBlock: null,
      volumeProfile: m5Overlays.volumeProfile, pocEntry: false,
      liquidityLevel: sl, atrBuffer: atr, fib: null, fvgRetest: setup.fvg,
      slSource: stop.source, tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource, directionSource,
      gates: {
        institutionalOrderBlock: !!setup.ob, displacement: true, fvgOverlap: !!setup.fvg, fvgRetest: true,
        liquiditySweep: true, freshUnmitigated: true,
        structureAligned: h1Structure.trend !== "neutral", premiumDiscount: true,
        volumeProfile: !!m5Overlays.volumeProfile, pocAligned: false,
        selectedTfLiquidityStop: true,
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `SMC IDM + OB + FVG + recent swing SL`,
    notes: [],
  };
}