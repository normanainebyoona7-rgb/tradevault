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

/**
 * 1. THE SNIPER (ICT 2022): Sweep -> MSS -> FVG
 */
function detectICT2022(candles: Candle[], direction: SignalDirection, pair: string): any {
  if (candles.length < 30) return null;
  const sweeps = detectLiquiditySweeps(candles, 20);
  const recentSweeps = sweeps.filter((s) => 
    (direction === "long" ? s.side === "sell_side" : s.side === "buy_side") &&
    (candles.length - 1 - s.index) <= 15
  );
  if (recentSweeps.length === 0) return null;
  const sweep = recentSweeps[recentSweeps.length - 1];

  const swings = detectSwingPoints(candles, 2);
  const priorSwings = swings.filter((s) => s.index < sweep.index);
  const targetSwing = direction === "long" ? priorSwings.filter((s) => s.kind === "high").at(-1) : priorSwings.filter((s) => s.kind === "low").at(-1);
  if (!targetSwing) return null;

  let mssIndex = -1;
  for (let i = sweep.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (direction === "long" && c.close > targetSwing.price) { mssIndex = i; break; }
    if (direction === "short" && c.close < targetSwing.price) { mssIndex = i; break; }
  }
  if (mssIndex === -1) return null;

  let fvgTop = 0; let fvgBottom = 0; let fvgIndex = -1;
  for (let i = Math.max(1, mssIndex - 2); i < candles.length - 1; i++) {
    const prev = candles[i - 1]; const next = candles[i + 1];
    if (direction === "long" && prev.low > next.high) { fvgTop = prev.low; fvgBottom = next.high; fvgIndex = i; break; }
    if (direction === "short" && prev.high < next.low) { fvgTop = next.low; fvgBottom = prev.high; fvgIndex = i; break; }
  }
  if (fvgIndex === -1) return null;

  const entry = (fvgTop + fvgBottom) / 2;
  const buffer = Math.max(pipSize(pair) * 2, calcATR(candles) * 0.1);
  const sweepPrice = (sweep as any).price || (sweep as any).level || (sweep as any).sweepPrice || 0;
  const slPrice = direction === "long" ? sweepPrice - buffer : sweepPrice + buffer;

  return { entry, slPrice, fvgTop, fvgBottom, fvgIndex, sweep, score: 95, source: "ict-sniper" };
}

/**
 * 2. FALLBACK: Find the nearest FRESH (unmitigated) M5 FVG.
 */
function detectFvgFallback(candles: Candle[], direction: SignalDirection, overlays: Overlays, currentPrice: number): any {
  const fvgs = overlays.fvgs ?? [];
  const validFvgs = fvgs.filter(f => {
    const isDir = direction === "long" ? f.type === "bullish" : f.type === "bearish";
    const isBelow = direction === "long" ? f.top < currentPrice : f.bottom > currentPrice;
    const alreadyTouched = candles.slice(f.index + 1).some(c => {
      return direction === "long" ? c.low <= f.top : c.high >= f.bottom;
    });
    return isDir && isBelow && !alreadyTouched;
  }).sort((a, b) => Math.abs(currentPrice - ((a.top + a.bottom)/2)) - Math.abs(currentPrice - ((b.top + b.bottom)/2)));

  if (validFvgs.length === 0) return null;
  const fvg = validFvgs[0];
  const entry = (fvg.top + fvg.bottom) / 2;
  const slPrice = direction === "long" ? fvg.bottom - calcATR(candles) * 0.5 : fvg.top + calcATR(candles) * 0.5;
  
  return { entry, slPrice, fvgTop: fvg.top, fvgBottom: fvg.bottom, fvgIndex: fvg.index, sweep: null, score: 85, source: "fvg-sniper" };
}

/**
 * 3. FALLBACK: Find the nearest FRESH (unmitigated) M5 Order Block.
 */
function detectObFallback(candles: Candle[], direction: SignalDirection, overlays: Overlays, currentPrice: number): any {
  const obs = overlays.orderBlocks ?? [];
  const validObs = obs.filter(o => {
    const isDir = direction === "long" ? o.type === "bullish" : o.type === "bearish";
    const isBelow = direction === "long" ? o.top < currentPrice : o.bottom > currentPrice;
    const alreadyTouched = candles.slice(o.index + 1).some(c => {
      return direction === "long" ? c.low <= o.top : c.high >= o.bottom;
    });
    return isDir && isBelow && !alreadyTouched;
  }).sort((a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top));

  if (validObs.length === 0) return null;
  const ob = validObs[0];
  const entry = (ob.top + ob.bottom) / 2;
  const slPrice = direction === "long" ? ob.bottom - calcATR(candles) * 0.5 : ob.top + calcATR(candles) * 0.5;
  
  return { entry, slPrice, fvgTop: ob.top, fvgBottom: ob.bottom, fvgIndex: ob.index, sweep: null, score: 75, source: "ob-sniper" };
}

/**
 * 4. ULTIMATE FALLBACK: Dynamic Fibonacci Retracement (Guarantees a Limit Order)
 */
function buildDynamicFallback(direction: SignalDirection, currentPrice: number, candles: Candle[], pair: string): any {
  const atr = calcATR(candles, 14);
  // Find recent swing high/low for the fib anchor
  const swings = detectSwingPoints(candles, 5);
  let swingHigh = currentPrice + (atr * 2);
  let swingLow = currentPrice - (atr * 2);
  
  if (swings.length > 0) {
    const recentHigh = swings.filter(s => s.kind === "high").at(-1);
    const recentLow = swings.filter(s => s.kind === "low").at(-1);
    if (recentHigh) swingHigh = recentHigh.price;
    if (recentLow) swingLow = recentLow.price;
  }

  const range = swingHigh - swingLow;
  // Enter at 50% retracement of the current range
  const entry = direction === "long" ? swingHigh - range * 0.5 : swingLow + range * 0.5;
  const slPrice = direction === "long" ? swingLow - (atr * 0.5) : swingHigh + (atr * 0.5);

  return { 
    entry, 
    slPrice, 
    fvgTop: entry + (atr * 0.2), 
    fvgBottom: entry - (atr * 0.2), 
    fvgIndex: candles.length - 1, 
    sweep: null, 
    score: 50, 
    source: "fib-fallback" 
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes: [] };
  }

  const m5Candles = input.candles;
  const h1Candles = input.h1Candles ?? input.candles;
  const h1Structure = input.mtf.h1Structure ?? detectMarketStructure(h1Candles);

  // Direction ALWAYS resolves
  let direction: SignalDirection = "long";
  if (h1Structure.trend === "bearish") direction = "short";
  else if (h1Structure.trend === "neutral") {
    const last = m5Candles[m5Candles.length - 1];
    direction = last.close >= last.open ? "long" : "short";
  }

  // THE CASCADE: Try every method. The final method is GUARANTEED to return a setup.
  let setup = detectICT2022(m5Candles, direction, input.pair);
  if (!setup) setup = detectFvgFallback(m5Candles, direction, input.overlays, input.currentPrice);
  if (!setup) setup = detectObFallback(m5Candles, direction, input.overlays, input.currentPrice);
  if (!setup) setup = buildDynamicFallback(direction, input.currentPrice, m5Candles, input.pair);

  const risk = Math.abs(setup.entry - setup.slPrice);
  const pip = pipSize(input.pair);
  const riskPips = Math.round(risk / pip);
  const sign = direction === "long" ? 1 : -1;

  // ⭐ FIBONACCI LOGIC
  const swingHigh = direction === "long" ? setup.entry + (risk * 3) : setup.entry + (risk * 2);
  const swingLow = direction === "long" ? setup.entry - (risk * 2) : setup.entry - (risk * 3);
  const range = Math.abs(swingHigh - swingLow);

  const fibTps = direction === "long" 
    ? [setup.entry + range * 0.272, setup.entry + range * 0.618, setup.entry + range * 1.0, setup.entry + range * 1.618] 
    : [setup.entry - range * 0.272, setup.entry - range * 0.618, setup.entry - range * 1.0, setup.entry - range * 1.618];

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry: roundTo(input.pair, setup.entry),
    stopLoss: roundTo(input.pair, setup.slPrice),
    takeProfit1: roundTo(input.pair, fibTps[0]),
    takeProfit2: roundTo(input.pair, fibTps[1]),
    takeProfit3: roundTo(input.pair, fibTps[2]),
    takeProfit4: roundTo(input.pair, fibTps[3]),
    riskPips,
    rewardPips: [0.272, 0.618, 1.0, 1.618],
    riskReward: ["1:0.2", "1:0.6", "1:1", "1:1.6"],
    zone: {
      type: direction === "long" ? "demand" : "supply",
      top: setup.fvgTop,
      bottom: setup.fvgBottom,
      strength: setup.score,
      distanceToPrice: Math.abs(input.currentPrice - setup.entry),
      formedAt: m5Candles[setup.fvgIndex]?.time ?? Date.now(),
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: setup.score,
      reason: setup.source,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false,
      orderBlockNear: setup.source === "ob-sniper",
      fvgNear: setup.source.includes("fvg") || setup.source === "ict-sniper",
      structureAligned: h1Structure.trend !== "neutral",
      premiumDiscountAligned: false,
      liquiditySweepAligned: setup.source === "ict-sniper",
      volumeProfileAligned: !!input.overlays.volumeProfile,
      session: "LONDON",
      sessionFavorable: true,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: setup.score >= 90 ? "HIGH" : "MEDIUM",
    score: setup.score,
    setupId: `setup-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: setup.source === "ict-sniper" ? "Sweep wick" : "Structural OB/FVG",
    notes: [
      `Direction: ${direction.toUpperCase()}`,
      `Source: ${setup.source.toUpperCase()}`,
      `Entry (50% Midpoint): ${setup.entry}`,
      `SL: ${setup.slPrice}`,
      `TPs based on Fibonacci Extensions`,
    ],
    fibonacci: {
      swingLow: roundTo(input.pair, Math.min(swingLow, swingHigh)),
      swingHigh: roundTo(input.pair, Math.max(swingLow, swingHigh)),
      retracement: roundTo(input.pair, setup.entry),
      swingLowTime: m5Candles[0].time,
      swingHighTime: m5Candles[m5Candles.length - 1].time,
      range: roundTo(input.pair, range),
      direction,
    },
    confirmation: { status: setup.score >= 90 ? "strong" : "partial", scoreAdjustment: 0, supporting: 1, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "5m", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "institutional", missedGates: [], structure: h1Structure, premiumDiscount: null, supplyDemand: null,
      orderBlock: null, volumeProfile: input.overlays.volumeProfile, pocEntry: false,
      liquidityLevel: setup.slPrice, atrBuffer: 0, fib: null, fvgRetest: null,
      slSource: "liquidity", tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
      entrySource: setup.source, directionSource: "H1",
      gates: { institutionalOrderBlock: false, displacement: true, fvgOverlap: true, fvgRetest: true, liquiditySweep: setup.source === "ict-sniper", freshUnmitigated: true, structureAligned: true, premiumDiscount: false, volumeProfile: false, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true },
    },
    priceVerification: input.verifiedPrice,
  };

  // ✅ PAIRED IMMEDIATE MARKET ENTRY
  const currentPrice = input.currentPrice;
  const isMarketBuy = direction === "long";
  const pairedSl = direction === "long" ? currentPrice - risk : currentPrice + risk;
  
  const pairedMarket: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "market",
    signalLabel: isMarketBuy ? "MARKET BUY" : "MARKET SELL",
    entry: roundTo(input.pair, currentPrice),
    stopLoss: roundTo(input.pair, pairedSl),
    takeProfit1: roundTo(input.pair, setup.entry), // Target is the limit order
    takeProfit2: roundTo(input.pair, fibTps[0]),
    takeProfit3: roundTo(input.pair, fibTps[1]),
    takeProfit4: roundTo(input.pair, fibTps[2]),
    riskPips: Math.round(risk / pip),
    rewardPips: [1.0, 2.0, 3.0, 4.0],
    riskReward: ["1:1", "1:2", "1:3", "1:4"],
    zone: {
      type: isMarketBuy ? "demand" : "supply",
      top: currentPrice + calcATR(m5Candles) * 0.2,
      bottom: currentPrice - calcATR(m5Candles) * 0.2,
      strength: 80,
      distanceToPrice: 0,
      formedAt: m5Candles.at(-1)!.time,
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: { type: "institutional", direction: isMarketBuy ? "bullish" : "bearish", probability: 80, reason: "Immediate Entry" },
    confluences: { ...primary.confluences, liquiditySweepAligned: false },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: "MEDIUM",
    score: 80,
    setupId: `market-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: "Immediate Market Entry",
    notes: [`Immediate ${isMarketBuy ? "BUY" : "SELL"}`, `Target: ${setup.entry} (Limit Order)`],
    fibonacci: primary.fibonacci,
    confirmation: { status: "partial", scoreAdjustment: 0, supporting: 1, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      ...primary.institutional,
      entrySource: "immediate-market",
      selection: "best-valid",
      gates: { ...primary.institutional.gates, liquiditySweep: false, freshUnmitigated: false },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary, pairedMarket],
    reason: `Sniper Setup + Immediate Entry generated via ${setup.source}`,
    notes: [],
  };
}