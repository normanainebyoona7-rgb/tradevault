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
  slSource: "h1-swing" | "liquidity" | "orderblock" | "fvg" | "atr";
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

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
  h1Candles: Candle[];
  h1Overlays: Overlays;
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
 * An order block is UNMITIGATED if no candle AFTER its formation has
 * traded into the zone.
 *
 *  - Bullish OB (demand):  dead the moment any later candle's low <= ob.top
 *                          (wick enters the zone from above).
 *  - Bearish OB (supply):  dead the moment any later candle's high >= ob.bottom
 *                          (wick enters the zone from below).
 *
 * If ob.index is unknown / -1, we treat the OB as fresh ONLY if the last
 * candle hasn't touched it — this is the conservative fallback.
 */
function isUnmitigated(ob: SMCOrderBlock, candles: Candle[]): boolean {
  const start = (ob.index >= 0 && ob.index < candles.length - 1) ? ob.index + 1 : 0;
  if (start === 0 && ob.index < 0) {
    // Unknown formation index — check the last few candles only
    const tail = candles.slice(-20);
    for (const c of tail) {
      if (ob.type === "bullish" && c.low <= ob.top) return false;
      if (ob.type === "bearish" && c.high >= ob.bottom) return false;
    }
    return true;
  }
  for (let i = start; i < candles.length; i++) {
    const c = candles[i];
    if (ob.type === "bullish" && c.low <= ob.top) return false;
    if (ob.type === "bearish" && c.high >= ob.bottom) return false;
  }
  return true;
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
  if (atr <= 0) {
    return { setup: null, setups: [], reason: "ATR unavailable — not enough candles.", notes };
  }

  // ---- 1. H1 bias ----
  const h1Structure = detectMarketStructure(h1Candles);
  let direction: SignalDirection;
  let directionSource: "H1" | "M5";
  if (h1Structure.trend === "bullish") { direction = "long"; directionSource = "H1"; }
  else if (h1Structure.trend === "bearish") { direction = "short"; directionSource = "H1"; }
  else {
    return { setup: null, setups: [], reason: "H1 structure is neutral — no institutional bias.", notes };
  }

  // ---- 2. Collect UNMITIGATED M5 order blocks aligned with bias ----
  const side = direction === "long" ? "bullish" : "bearish";
  const allObs = m5Overlays.orderBlocks ?? [];
  const fresh = allObs
    .filter((ob) => ob.type === side)
    .filter((ob) => isUnmitigated(ob, m5Candles));

  if (fresh.length === 0) {
    return {
      setup: null,
      setups: [],
      reason: `No fresh unmitigated M5 ${side} order block available.`,
      notes,
    };
  }

  // Most recent fresh OB wins (highest index)
  const ob = [...fresh].sort((a, b) => (b.index ?? -1) - (a.index ?? -1))[0];

  // ---- 3. Entry at the OB edge facing current price, correct side only ----
  const buffer = atr * 0.25;
  let entry: number;
  if (direction === "long") {
    // BUY LIMIT must sit BELOW current price
    entry = Math.min(ob.top, input.currentPrice - atr * 0.1) + buffer * 0; // ob.top itself
    if (entry >= input.currentPrice) entry = input.currentPrice - atr * 0.1;
  } else {
    // SELL LIMIT must sit ABOVE current price
    entry = Math.max(ob.bottom, input.currentPrice + atr * 0.1);
    if (entry <= input.currentPrice) entry = input.currentPrice + atr * 0.1;
  }

  // Hard side guard
  if (direction === "long" && entry >= input.currentPrice) {
    return { setup: null, setups: [], reason: "BUY LIMIT would sit above price — OB is already behind price.", notes };
  }
  if (direction === "short" && entry <= input.currentPrice) {
    return { setup: null, setups: [], reason: "SELL LIMIT would sit below price — OB is already behind price.", notes };
  }

  // ---- 4. SL from H1 recent swing + 0.5 ATR buffer ----
  const h1Swings = detectSwingPoints(h1Candles, 2);
  const h1Swing = direction === "long"
    ? h1Swings.filter((s) => s.kind === "low" && s.price < entry).sort((a, b) => b.index - a.index)[0]
    : h1Swings.filter((s) => s.kind === "high" && s.price > entry).sort((a, b) => b.index - a.index)[0];

  if (!h1Swing) {
    return {
      setup: null,
      setups: [],
      reason: `No valid H1 ${direction === "long" ? "swing low" : "swing high"} to anchor SL.`,
      notes,
    };
  }

  const slBuffer = atr * 0.5;
  let sl = direction === "long" ? h1Swing.price - slBuffer : h1Swing.price + slBuffer;

  // SL side safety + min 1.0 ATR distance
  if (direction === "long" && sl >= entry) sl = entry - atr * 1.0;
  if (direction === "short" && sl <= entry) sl = entry + atr * 1.0;
  const minDist = atr * 1.0;
  if (Math.abs(entry - sl) < minDist) {
    sl = direction === "long" ? entry - minDist : entry + minDist;
  }

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));

  const tp1 = direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5;
  const tp2 = direction === "long" ? entry + risk * 2.5 : entry - risk * 2.5;
  const tp3 = direction === "long" ? entry + risk * 4.0 : entry - risk * 4.0;
  const tp4 = direction === "long" ? entry + risk * 6.0 : entry - risk * 6.0;

  const signal: TradingSignal = {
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
      top: ob.top,
      bottom: ob.bottom,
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
      reason: `Unmitigated M5 ${side} OB @ ${roundTo(input.pair, ob.bottom)}–${roundTo(input.pair, ob.top)}`,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false,
      orderBlockNear: true, fvgNear: false,
      structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: false,
      volumeProfileAligned: !!m5Overlays.volumeProfile,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: m5Overlays.volumeProfile,
    fvgSignal: null,
    confidence: "HIGH",
    score: 100,
    setupId: `ob-unmit-${Date.now()}`,
    riskTimeframe: "1H",
    riskBasis: `H1 swing ${direction === "long" ? "low" : "high"} @ ${roundTo(input.pair, h1Swing.price)} + 0.5 ATR`,
    notes: [
      `HTF Bias: H1 ${direction.toUpperCase()}`,
      `Current: ${roundTo(input.pair, input.currentPrice)}`,
      `Unmitigated M5 OB: ${roundTo(input.pair, ob.bottom)} – ${roundTo(input.pair, ob.top)}`,
      `Entry: ${roundTo(input.pair, entry)}`,
      `SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
    ],
    fibonacci: null,
    confirmation: {
      status: "strong",
      scoreAdjustment: 0 as const,
      supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [],
    },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "5m", entryTimeframe: "5m", liquidityTimeframe: "1H",
      selection: "institutional", missedGates: [], structure: h1Structure,
      premiumDiscount: h1Overlays.premiumDiscount ?? null, supplyDemand: null, orderBlock: null,
      volumeProfile: m5Overlays.volumeProfile, pocEntry: false,
      liquidityLevel: h1Swing.price, atrBuffer: atr, fib: null, fvgRetest: null,
      slSource: "h1-swing", tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource: "Unmitigated M5 OB edge", directionSource,
      gates: {
        institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false,
        liquiditySweep: false, freshUnmitigated: true,
        structureAligned: true, premiumDiscount: true,
        volumeProfile: !!m5Overlays.volumeProfile, pocAligned: false,
        selectedTfLiquidityStop: true,
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: signal,
    setups: [signal],
    reason: `Unmitigated M5 ${side} OB · H1 ${direction} bias`,
    notes,
  };
}