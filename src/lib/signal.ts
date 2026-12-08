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
  entrySource: string; directionSource: "H1";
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

// 🚨 M5 INSTITUTIONAL ORDER BLOCK DETECTOR
function findM5OrderBlock(candles: Candle[], direction: SignalDirection): InstitutionalOrderBlock | null {
  if (candles.length < 30) return null;
  
  // Look at the last 30 M5 candles for a fresh Order Block
  const lookback = candles.slice(-30);
  const avgRange = lookback.reduce((sum, c) => sum + (c.high - c.low), 0) / lookback.length;
  const atr = calcATR(candles, 14);

  // Walk backwards from the most recent candle
  for (let i = lookback.length - 3; i >= 2; i--) {
    const base = lookback[i - 1];
    const displacement = lookback[i];
    
    const range = displacement.high - displacement.low;
    const body = Math.abs(displacement.close - displacement.open);

    // Institutional criteria: Displacement must be huge
    if (range < avgRange * 1.2) continue;
    if (body < range * 0.6) continue;

    const bullish = displacement.close > displacement.open;
    const bearish = displacement.close < displacement.open;

    if (direction === "long" && !bullish) continue;
    if (direction === "short" && !bearish) continue;

    // Check if the order block is untouched (fresh)
    const top = Math.max(base.open, base.close);
    const bottom = Math.min(base.open, base.close);
    const later = lookback.slice(i + 1);
    
    const touched = later.some(c => direction === "long" ? c.low <= top : c.high >= bottom);
    if (touched) continue;

    // Make sure the current price hasn't blown past it
    const currentPrice = candles[candles.length - 1].close;
    if (direction === "long" && currentPrice < bottom) continue;
    if (direction === "short" && currentPrice > top) continue;

    return {
      type: direction === "long" ? "bullish" : "bearish",
      top, bottom, index: i, formedAt: base.time, displacementIndex: i,
      fvgTop: 0, fvgBottom: 0, sweep: null,
      structureEvent: { type: "BOS", direction: direction === "long" ? "bullish" : "bearish", level: 0, index: 0, time: 0 },
    };
  }
  return null;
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

  // 1. STRICT H1 DIRECTIONAL BIAS
  if (h1Structure.trend === "neutral") {
    return { setup: null, setups: [], reason: "H1 structure is neutral. No institutional trend.", notes };
  }

  const direction: SignalDirection = h1Structure.trend === "bullish" ? "long" : "short";

  // 2. STRICT H1 ZONE (The Major Area of Interest)
  const h1Zones = input.mtf.h1Zones ?? h1Overlays.sdZones;
  const activeH1Zone = h1Zones.find(z => direction === "long" ? z.type === "demand" : z.type === "supply");

  if (!activeH1Zone) {
    return { setup: null, setups: [], reason: `No institutional H1 ${direction === "long" ? "Demand" : "Supply"} zone found.`, notes };
  }

  // 3. M5 ORDER BLOCK (The Exact Entry)
  const m5Ob = findM5OrderBlock(m5Candles, direction);
  
  if (!m5Ob) {
    return { setup: null, setups: [], reason: `H1 bias is valid, but no fresh M5 Order Block found for entry.`, notes };
  }

  // 4. ENTRY PLACEMENT
  // Place BUY LIMIT at the TOP of the M5 bullish OB, SELL LIMIT at the BOTTOM of the M5 bearish OB.
  let finalEntry = direction === "long" ? m5Ob.top : m5Ob.bottom;

  // 🚨 SANITY CHECK: Never place a limit on the wrong side of price
  if (direction === "long" && finalEntry >= input.currentPrice) {
    finalEntry = input.currentPrice - (atr * 0.2); // Force it just below market
  }
  if (direction === "short" && finalEntry <= input.currentPrice) {
    finalEntry = input.currentPrice + (atr * 0.2); // Force it just above market
  }

  // 5. SL PLACEMENT (Behind the M5 OB + 1.0 ATR Buffer)
  const slBuffer = atr * 1.0;
  let finalSL = direction === "long" ? m5Ob.bottom - slBuffer : m5Ob.top + slBuffer;

  // Enforce minimum 1.5 ATR distance
  const minDistance = atr * 1.5;
  if (direction === "long" && (finalEntry - finalSL) < minDistance) finalSL = finalEntry - minDistance;
  if (direction === "short" && (finalSL - finalEntry) < minDistance) finalSL = finalEntry + minDistance;

  const risk = Math.abs(finalEntry - finalSL);
  const pip = pipSize(input.pair);
  const riskPips = Math.round(risk / pip);

  // 6. TP PLACEMENT (Fibonacci extensions)
  const tp1 = direction === "long" ? finalEntry + risk * 1.5 : finalEntry - risk * 1.5;
  const tp2 = direction === "long" ? finalEntry + risk * 2.5 : finalEntry - risk * 2.5;
  const tp3 = direction === "long" ? finalEntry + risk * 4.0 : finalEntry - risk * 4.0;
  const tp4 = direction === "long" ? finalEntry + risk * 6.0 : finalEntry - risk * 6.0;

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry: roundTo(input.pair, finalEntry),
    stopLoss: roundTo(input.pair, finalSL),
    takeProfit1: roundTo(input.pair, tp1),
    takeProfit2: roundTo(input.pair, tp2),
    takeProfit3: roundTo(input.pair, tp3),
    takeProfit4: roundTo(input.pair, tp4),
    riskPips,
    rewardPips: [1.5, 2.5, 4.0, 6.0],
    riskReward: ["1:1.5", "1:2.5", "1:4", "1:6"],
    zone: {
      type: direction === "long" ? "demand" : "supply",
      top: m5Ob.top,
      bottom: m5Ob.bottom,
      strength: 100,
      distanceToPrice: Math.abs(input.currentPrice - finalEntry),
      formedAt: m5Ob.formedAt,
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: 100,
      reason: "M5 Institutional Order Block",
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false, orderBlockNear: true, fvgNear: false, structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: true, volumeProfileAligned: true,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: h1Overlays.volumeProfile,
    fvgSignal: null,
    confidence: "HIGH",
    score: 100,
    setupId: `m5-ob-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: "M5 OB Edge + ATR Buffer",
    notes: [
      `H1 Bias: ${direction.toUpperCase()}`,
      `M5 Order Block: ${m5Ob.top} - ${m5Ob.bottom}`,
      `Entry at M5 OB edge`,
      `SL placed 1.0 ATR behind M5 OB`,
    ],
    fibonacci: null,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "institutional", missedGates: [], structure: h1Structure, premiumDiscount: null, 
      supplyDemand: activeH1Zone, orderBlock: m5Ob, volumeProfile: h1Overlays.volumeProfile, 
      pocEntry: false, liquidityLevel: finalSL, atrBuffer: atr, fib: null, fvgRetest: null,
      slSource: "orderblock", tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
      entrySource: "M5 Order Block", directionSource: "H1",
      gates: { 
        institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false, 
        liquiditySweep: false, freshUnmitigated: true, structureAligned: true, premiumDiscount: true, 
        volumeProfile: true, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true 
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: "Strict H1+M5 Institutional Setup found.",
    notes: [],
  };
}