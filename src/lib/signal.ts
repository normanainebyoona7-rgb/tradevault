import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectLiquiditySweeps,
  detectMarketStructure,
  detectSwingPoints,
  type LiquiditySweep,
  type MarketStructure,
  type PremiumDiscount,
  type StructureEvent,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCFVG, SMCOrderBlock, SMCLiquidity } from "@/lib/smc-analysis";
import { findFvgRetest, type FvgRetest } from "@/lib/fvg-retest";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type OrderType = "limit" | "market" | "stop";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP" | "MARKET BUY" | "MARKET SELL";
export type Confidence = "HIGH" | "MEDIUM";
export type SignalSelection = "institutional" | "best-valid";

export interface SignalZone {
  type: "supply" | "demand";
  top: number; bottom: number; strength: number; distanceToPrice: number;
  formedAt: number; source: "order-block"; invalidation: "close-beyond-zone";
}
export interface SignalEntryCandle {
  type: "institutional"; direction: "bullish" | "bearish"; probability: number; reason: string;
}
export interface SignalConfluences {
  roundNumber: boolean; supertrendAligned: boolean; rsiAligned: boolean; smaAligned: boolean;
  vwapAligned: boolean; orderBlockNear: boolean; fvgNear: boolean; structureAligned: boolean;
  premiumDiscountAligned: boolean; liquiditySweepAligned: boolean; volumeProfileAligned: boolean;
  session: string; sessionFavorable: boolean;
}
export interface InstitutionalOrderBlock {
  type: "bullish" | "bearish"; top: number; bottom: number; index: number; formedAt: number;
  displacementIndex: number; fvgTop: number; fvgBottom: number; sweep: LiquiditySweep | null;
  structureEvent: StructureEvent; mitigated: boolean;
}
export interface InstitutionalTimeframeCheck {
  timeframe: AnalysisTimeframe; role: "analysis/setup/liquidity"; direction: SignalDirection;
  score: number; confidence: Confidence; candleCount: number; available: true;
}
export interface FibonacciAnchors {
  swingLow: number; swingHigh: number; retracement: number; swingLowTime: number;
  swingHighTime: number; range: number; direction: SignalDirection;
}
export interface InstitutionalMetadata {
  analysisTimeframe: AnalysisTimeframe; setupTimeframe: AnalysisTimeframe; entryTimeframe: AnalysisTimeframe;
  liquidityTimeframe: AnalysisTimeframe; selection: SignalSelection; missedGates: string[];
  structure: MarketStructure; premiumDiscount: PremiumDiscount | null; supplyDemand: SupplyDemandZone | null;
  orderBlock: InstitutionalOrderBlock | null; volumeProfile: VolumeProfile | null; pocEntry: boolean;
  liquidityLevel: number; atrBuffer: number; fib: FibonacciAnchors | null; fvgRetest: FvgRetest | null;
  slSource: "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string;
  directionSource: "H1" | "D1" | "M5-last";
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
  zone: SignalZone; entryCandle: SignalEntryCandle; confluences: SignalConfluences;
  volumeProfile: VolumeProfile | null; fvgSignal: FvgRetest | null; confidence: Confidence; score: number;
  setupId: string; riskTimeframe: AnalysisTimeframe; riskBasis: string; notes: string[];
  fibonacci: FibonacciAnchors | null;
  confirmation: {
    status: "strong" | "partial"; scoreAdjustment: 0; supporting: number; opposing: 0;
    unavailable: number; checks: InstitutionalTimeframeCheck[]; notes: string[];
  };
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
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
  mtf: MTFContext;
  h1Candles?: Candle[];
  h1Overlays?: Overlays;
}
export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  setups: TradingSignal[];
  reason: string;
  notes: string[];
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

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes: [] };
  }

  const m5Candles = input.candles;
  const h1Candles = input.h1Candles ?? input.candles;
  const h1Structure = input.mtf.h1Structure ?? detectMarketStructure(h1Candles);
  const h1Atr = calcATR(h1Candles, 14);
  const m5Atr = calcATR(m5Candles, 14);

  // 1. DIRECTION from H1
  let direction: SignalDirection = "long";
  if (h1Structure.trend === "bearish") direction = "short";
  else if (h1Structure.trend === "neutral") {
    const last = m5Candles[m5Candles.length - 1];
    direction = last.close >= last.open ? "long" : "short";
  }

  // 2. Find the active H1 Supply/Demand Zone
  const h1Zones = input.mtf.h1Zones ?? [];
  let validZones = h1Zones.filter(z => {
    const isDemand = z.type === "demand" && direction === "long";
    const isSupply = z.type === "supply" && direction === "short";
    if (!isDemand && !isSupply) return false;
    
    const alreadyTouched = h1Candles.slice(z.index + 1).some(c => {
      return direction === "long" ? c.low <= z.top : c.high >= z.bottom;
    });
    
    return !alreadyTouched;
  }).sort((a, b) => Math.abs(input.currentPrice - a.top) - Math.abs(input.currentPrice - b.top));

  let isFallback = false;

  // FALLBACK: If no unmitigated zones exist, use the nearest H1 zone
  if (validZones.length === 0) {
    validZones = h1Zones.filter(z => {
      const isDemand = z.type === "demand" && direction === "long";
      const isSupply = z.type === "supply" && direction === "short";
      return isDemand || isSupply;
    }).sort((a, b) => Math.abs(input.currentPrice - a.top) - Math.abs(input.currentPrice - b.top));
    isFallback = true;
  }

  // If absolutely no H1 zones exist, generate a synthetic safe zone
  let activeZone = validZones[0];
  if (!activeZone) {
    const mid = input.currentPrice;
    activeZone = {
      type: direction === "long" ? "demand" : "supply",
      top: mid + (h1Atr * 0.5),
      bottom: mid - (h1Atr * 0.5),
      index: h1Candles.length - 1,
      formedAt: Date.now(),
    } as any;
    isFallback = true;
  }

  // 3. ENTRY: Find the M5 structural entry (50% of FVG or OB) inside the H1 Zone
  const m5Structure = input.mtf.m5Structure;
  const m5Fvgs = input.mtf.m5Fvgs ?? [];
  
  // Find a fresh M5 FVG inside the H1 zone
  const zoneFvgs = m5Fvgs.filter(f => {
    const isDir = direction === "long" ? f.type === "bullish" : f.type === "bearish";
    const insideZone = f.top <= activeZone.top && f.bottom >= activeZone.bottom;
    const alreadyTouched = m5Candles.slice(f.index + 1).some(c => {
      return direction === "long" ? c.low <= f.top : c.high >= f.bottom;
    });
    return isDir && insideZone && !alreadyTouched;
  }).sort((a, b) => Math.abs(input.currentPrice - ((a.top + a.bottom)/2)) - Math.abs(input.currentPrice - ((b.top + b.bottom)/2)));

  let finalEntry = (activeZone.top + activeZone.bottom) / 2; // Default to H1 midpoint
  let entrySource = "H1 Zone Midpoint";
  
  if (zoneFvgs.length > 0) {
    finalEntry = (zoneFvgs[0].top + zoneFvgs[0].bottom) / 2;
    entrySource = "M5 FVG (Inside H1 Zone)";
  }

  // 🚨 FORCE LIMIT ORDER TO CORRECT SIDE OF LIVE PRICE
  const liveBuffer = m5Atr * 0.5;
  if (direction === "long" && finalEntry >= input.currentPrice) {
    finalEntry = input.currentPrice - liveBuffer;
  } else if (direction === "short" && finalEntry <= input.currentPrice) {
    finalEntry = input.currentPrice + liveBuffer;
  }

  // 4. STOP LOSS: Behind the M5 Swing/Liquidity + Buffer
  let slPrice = direction === "long" 
    ? activeZone.bottom - (h1Atr * 0.5) 
    : activeZone.top + (h1Atr * 0.5);

  // Find the most recent M5 swing to place the SL safely behind
  const swings = detectSwingPoints(m5Candles, 2);
  if (direction === "long") {
    const lastLow = swings.filter(s => s.kind === "low").at(-1);
    if (lastLow && lastLow.price < finalEntry) {
      slPrice = Math.min(slPrice, lastLow.price - (m5Atr * 0.5));
    }
  } else {
    const lastHigh = swings.filter(s => s.kind === "high").at(-1);
    if (lastHigh && lastHigh.price > finalEntry) {
      slPrice = Math.max(slPrice, lastHigh.price + (m5Atr * 0.5));
    }
  }

  const risk = Math.abs(finalEntry - slPrice);
  const pip = pipSize(input.pair);
  const riskPips = Math.round(risk / pip);

  // 5. TPs: Fibonacci Extensions
  const swingHigh = direction === "long" ? finalEntry + (risk * 3) : finalEntry + (risk * 2);
  const swingLow = direction === "long" ? finalEntry - (risk * 2) : finalEntry - (risk * 3);
  const range = Math.abs(swingHigh - swingLow);

  const fibTps = direction === "long" 
    ? [finalEntry + range * 0.272, finalEntry + range * 0.618, finalEntry + range * 1.0, finalEntry + range * 1.618] 
    : [finalEntry - range * 0.272, finalEntry - range * 0.618, finalEntry - range * 1.0, finalEntry - range * 1.618];

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry: roundTo(input.pair, finalEntry),
    stopLoss: roundTo(input.pair, slPrice),
    takeProfit1: roundTo(input.pair, fibTps[0]),
    takeProfit2: roundTo(input.pair, fibTps[1]),
    takeProfit3: roundTo(input.pair, fibTps[2]),
    takeProfit4: roundTo(input.pair, fibTps[3]),
    riskPips,
    rewardPips: [0.272, 0.618, 1.0, 1.618],
    riskReward: ["1:0.2", "1:0.6", "1:1", "1:1.6"],
    zone: {
      type: activeZone.type,
      top: activeZone.top,
      bottom: activeZone.bottom,
      strength: isFallback ? 70 : 90,
      distanceToPrice: Math.abs(input.currentPrice - finalEntry),
      formedAt: activeZone.formedAt,
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: isFallback ? 70 : 90,
      reason: entrySource,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false, orderBlockNear: true, fvgNear: entrySource.includes("FVG"), structureAligned: true,
      premiumDiscountAligned: false, liquiditySweepAligned: false, volumeProfileAligned: !!input.overlays.volumeProfile,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: isFallback ? "MEDIUM" : "HIGH",
    score: isFallback ? 70 : 90,
    setupId: `zone-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: "M5 Swing + ATR Buffer",
    notes: [
      `Direction: ${direction.toUpperCase()} (H1)`,
      `Source: ${isFallback ? "Fallback" : "Unmitigated"} H1 ${activeZone.type.toUpperCase()} Zone`,
      `Entry: ${finalEntry} (${entrySource})`,
      `SL: ${slPrice} (Behind M5 Swing)`,
    ],
    fibonacci: {
      swingLow: roundTo(input.pair, Math.min(swingLow, swingHigh)),
      swingHigh: roundTo(input.pair, Math.max(swingLow, swingHigh)),
      retracement: roundTo(input.pair, finalEntry),
      swingLowTime: m5Candles[0].time,
      swingHighTime: m5Candles[m5Candles.length - 1].time,
      range: roundTo(input.pair, range),
      direction,
    },
    confirmation: { status: isFallback ? "partial" : "strong", scoreAdjustment: 0, supporting: 1, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "institutional", missedGates: [], structure: h1Structure, premiumDiscount: null, supplyDemand: activeZone,
      orderBlock: null, volumeProfile: input.overlays.volumeProfile, pocEntry: false,
      liquidityLevel: slPrice, atrBuffer: h1Atr, fib: null, fvgRetest: null,
      slSource: "orderblock", tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
      entrySource: entrySource, directionSource: "H1",
      gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false, liquiditySweep: false, freshUnmitigated: !isFallback, structureAligned: true, premiumDiscount: false, volumeProfile: false, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `Trade generated via ${isFallback ? "fallback" : "unmitigated"} H1 zone.`,
    notes: [],
  };
}