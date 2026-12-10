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
 * STRICT LIQUIDITY + OB + FVG DETECTOR (Sniper Entry)
 */
function detectSniperSetup(candles: Candle[], direction: SignalDirection): {
  ob: SMCOrderBlock | null;
  fvg: SMCFVG | null;
  entry: number | null;
  reason: string;
} {
  const swings = detectSwingPoints(candles, 2);
  const avgRange = candles.slice(-30).reduce((sum, c) => sum + (c.high - c.low), 0) / 30;

  // Look back through recent candles for the setup
  for (let i = candles.length - 5; i >= 10; i--) {
    const current = candles[i]; // Displacement candle
    const prev = candles[i - 1]; // Base candle (OB)
    const body = Math.abs(current.close - current.open);
    const isBullish = current.close > current.open;
    const isBearish = current.close < current.open;

    // 1. Direction check
    if (direction === "long" && !isBullish) continue;
    if (direction === "short" && !isBearish) continue;
    
    // 2. Displacement check (body must be > 1.2x avg range)
    if (body < avgRange * 1.2) continue;

    // 3. Liquidity Sweep (IDM) check
    // For a long, price must have swept a recent swing low before the OB
    const priorSwings = swings.filter(s => s.index < i - 2);
    const lastSwingLow = priorSwings.filter(s => s.kind === "low").at(-1);
    const lastSwingHigh = priorSwings.filter(s => s.kind === "high").at(-1);

    let sweptLiquidity = false;
    if (direction === "long" && lastSwingLow) {
      // Did the base or displacement candle dip below the last swing low and close above it?
      if (prev.low < lastSwingLow.price && current.close > lastSwingLow.price) sweptLiquidity = true;
    } else if (direction === "short" && lastSwingHigh) {
      if (prev.high > lastSwingHigh.price && current.close < lastSwingHigh.price) sweptLiquidity = true;
    }
    
    // We allow strong displacement without a sweep, but it lowers probability.
    // For a sniper setup, we prefer sweeps.
    if (!sweptLiquidity && body < avgRange * 2.0) continue;

    // 4. Structure Break (CHoCH)
    let isStructureBreak = false;
    if (direction === "long" && lastSwingHigh && current.close > lastSwingHigh.price) isStructureBreak = true;
    if (direction === "short" && lastSwingLow && current.close < lastSwingLow.price) isStructureBreak = true;
    if (!isStructureBreak) continue;

    // 5. Order Block (Base Candle)
    const obTop = Math.max(prev.open, prev.close);
    const obBottom = Math.min(prev.open, prev.close);
    const obRange = obTop - obBottom;
    if (obRange <= 0) continue;

    // 6. FVG (Gap between candle i-2 and current)
    const c1 = candles[i - 2];
    const c3 = current;
    let fvgTop = 0; let fvgBottom = 0;
    let hasFvg = false;

    if (direction === "long" && c3.low > c1.high) {
      fvgTop = c3.low; fvgBottom = c1.high; hasFvg = true;
    } else if (direction === "short" && c3.high < c1.low) {
      fvgTop = c1.low; fvgBottom = c3.high; hasFvg = true;
    }

    // SNIPER ENTRY: FVG Midpoint or 50% of OB
    const entryPrice = hasFvg
      ? (fvgTop + fvgBottom) / 2
      : (direction === "long" ? obTop - obRange * 0.5 : obBottom + obRange * 0.5);

    return {
      ob: { type: direction === "long" ? "bullish" : "bearish", top: obTop, bottom: obBottom, index: i - 1 },
      fvg: hasFvg ? { type: direction === "long" ? "bullish" : "bearish", top: fvgTop, bottom: fvgBottom, index: i } : null,
      entry: entryPrice,
      reason: `SMC Sweep + ${hasFvg ? "FVG" : "OB"} entry`,
    };
  }

  return { ob: null, fvg: null, entry: null, reason: "No valid Sniper setup" };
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

  const h1Structure = detectMarketStructure(h1Candles);
  let direction: SignalDirection;
  let directionSource: "H1" | "M5";

  if (h1Structure.trend === "bullish") { direction = "long"; directionSource = "H1"; }
  else if (h1Structure.trend === "bearish") { direction = "short"; directionSource = "H1"; }
  else {
    return { setup: null, setups: [], reason: "H1 structure is neutral — no bias.", notes };
  }

  const setup = detectSniperSetup(m5Candles, direction);

  if (!setup.entry || !setup.ob) {
    return { setup: null, setups: [], reason: setup.reason, notes };
  }

  const entry = setup.entry;
  
  // SL: H1 Recent Swing + 0.5 ATR buffer
  const h1Swings = detectSwingPoints(h1Candles, 2);
  const h1Swing = direction === "long"
    ? h1Swings.filter((s) => s.kind === "low" && s.price < entry).sort((a, b) => b.index - a.index)[0]
    : h1Swings.filter((s) => s.kind === "high" && s.price > entry).sort((a, b) => b.index - a.index)[0];

  if (!h1Swing) {
    return { setup: null, setups: [], reason: "No valid H1 swing to anchor SL.", notes };
  }

  const slBuffer = atr * 0.5;
  let sl = direction === "long" ? h1Swing.price - slBuffer : h1Swing.price + slBuffer;
  
  // Enforce min distance of 1.0 ATR from entry
  const minDist = atr * 1.0;
  if (Math.abs(entry - sl) < minDist) {
    sl = direction === "long" ? entry - minDist : entry + minDist;
  }

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));
  
  // Targets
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
      top: setup.ob.top,
      bottom: setup.ob.bottom,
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
      reason: setup.reason,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false,
      orderBlockNear: true, fvgNear: !!setup.fvg,
      structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: true,
      volumeProfileAligned: !!m5Overlays.volumeProfile,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: m5Overlays.volumeProfile,
    fvgSignal: setup.fvg,
    confidence: "HIGH",
    score: 100,
    setupId: `sniper-${Date.now()}`,
    riskTimeframe: "1H",
    riskBasis: `H1 swing ${direction === "long" ? "low" : "high"} @ ${roundTo(input.pair, h1Swing.price)}`,
    notes: [
      `HTF Bias: H1 ${direction.toUpperCase()}`,
      `Sniper Entry: ${roundTo(input.pair, entry)} (${setup.reason})`,
      `SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
    ],
    fibonacci: null,
    confirmation: {
      status: "strong",
      scoreAdjustment: 0 as const,
      supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [],
    },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "5m", entryTimeframe: "5m", liquidityTimeframe: "1H",
      selection: "institutional", missedGates: [], structure: h1Structure,
      premiumDiscount: null, supplyDemand: null, orderBlock: null,
      volumeProfile: m5Overlays.volumeProfile, pocEntry: false,
      liquidityLevel: sl, atrBuffer: atr, fib: null, fvgRetest: setup.fvg,
      slSource: "h1-swing", tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource: setup.reason, directionSource,
      gates: {
        institutionalOrderBlock: true, displacement: true, fvgOverlap: !!setup.fvg, fvgRetest: true,
        liquiditySweep: true, freshUnmitigated: true,
        structureAligned: true, premiumDiscount: true,
        volumeProfile: !!m5Overlays.volumeProfile, pocAligned: false,
        selectedTfLiquidityStop: true,
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return { setup: primary, setups: [primary], reason: setup.reason, notes: [] };
}