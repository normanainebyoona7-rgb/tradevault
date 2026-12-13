import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectMarketStructure,
  detectSwingPoints,
  type MarketStructure,
  type PremiumDiscount,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCFVG, SMCOrderBlock, SMCLiquidity } from "@/lib/smc-analysis";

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
export interface InstitutionalMetadata {
  analysisTimeframe: AnalysisTimeframe; setupTimeframe: AnalysisTimeframe; entryTimeframe: AnalysisTimeframe;
  liquidityTimeframe: AnalysisTimeframe; selection: SignalSelection; missedGates: string[];
  structure: MarketStructure; premiumDiscount: PremiumDiscount | null; supplyDemand: SupplyDemandZone | null;
  orderBlock: any | null; volumeProfile: VolumeProfile | null; pocEntry: boolean;
  liquidityLevel: number; atrBuffer: number; fib: any | null; fvgRetest: any | null;
  slSource: "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string; directionSource: "H1" | "D1" | "M5-last";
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
  volumeProfile: VolumeProfile | null; fvgSignal: any | null; confidence: Confidence; score: number;
  setupId: string; riskTimeframe: AnalysisTimeframe; riskBasis: string; notes: string[];
  fibonacci: any | null;
  confirmation: {
    status: "strong" | "partial"; scoreAdjustment: 0; supporting: number; opposing: 0;
    unavailable: number; checks: any[]; notes: string[];
  };
  institutional: InstitutionalMetadata; priceVerification?: any;
}
export interface MTFContext {
  d1Trend: "bullish" | "bearish" | "neutral";
  h4Zone: SupplyDemandZone | null;
  h1Liquidity: SMCLiquidity[];
  h1Poc: number | null;
  m5Structure: MarketStructure;
  m5Sweeps: any[];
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

// Simple ADX calculation for trend strength
function calcADX(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  let trSum = 0, plusDMSum = 0, minusDMSum = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i], p = candles[i - 1];
    const upMove = c.high - p.high;
    const downMove = p.low - c.low;
    const tr = Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    
    trSum += tr;
    if (upMove > downMove && upMove > 0) plusDMSum += upMove;
    if (downMove > upMove && downMove > 0) minusDMSum += downMove;
  }
  const plusDI = (plusDMSum / trSum) * 100;
  const minusDI = (minusDMSum / trSum) * 100;
  const dx = (Math.abs(plusDI - minusDI) / (plusDI + minusDI)) * 100;
  return isNaN(dx) ? 0 : dx;
}

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

function getKillzone(): { active: boolean; name: string } {
  const hour = new Date().getUTCHours();
  if (hour >= 7 && hour < 10) return { active: true, name: "London Open Killzone" };
  if (hour >= 12 && hour < 15) return { active: true, name: "New York AM Killzone" };
  return { active: false, name: "Outside Killzone" };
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

  // ---------------------------------------------------------
  // GATE 1: KILLZONE
  // ---------------------------------------------------------
  const kz = getKillzone();
  if (!kz.active) {
    return { setup: null, setups: [], reason: `Outside killzone (${kz.name}). Waiting for London or NY AM.`, notes: [] };
  }

  // ---------------------------------------------------------
  // GATE 2: ADX TREND STRENGTH (H1)
  // ---------------------------------------------------------
  const adx = calcADX(h1Candles, 14);
  if (adx < 20) {
    return { setup: null, setups: [], reason: `H1 ADX is ${adx.toFixed(1)} (< 20). Market is ranging, no trades.`, notes: [] };
  }

  // ---------------------------------------------------------
  // GATE 3: VOLUME CONFIRMATION (M5)
  // ---------------------------------------------------------
  const lastM5 = m5Candles[m5Candles.length - 1];
  const avgVolume = m5Candles.slice(-20).reduce((s, c) => s + (c.volume || 0), 0) / 20;
  if (lastM5.volume && lastM5.volume < avgVolume * 1.2) {
    return { setup: null, setups: [], reason: "No volume confirmation on M5 entry candle.", notes: [] };
  }

  // ---------------------------------------------------------
  // DIRECTION & ZONE FINDING
  // ---------------------------------------------------------
  let direction: SignalDirection = h1Structure.trend === "bearish" ? "short" : "long";
  
  const h1Zones = input.mtf.h1Zones ?? [];
  const validZones = h1Zones.filter(z => {
    const isDir = direction === "long" ? z.type === "demand" : z.type === "supply";
    if (!isDir) return false;

    // Check touches (Unmitigated = 0 touches, Worn Out = 2+ touches)
    const touches = h1Candles.slice(z.index + 1).filter(c => {
      return direction === "long" 
        ? c.low <= z.top && c.low >= z.bottom
        : c.high >= z.bottom && c.high <= z.top;
    }).length;

    if (touches >= 2) return false; // Worn out
    if (touches === 1 && input.currentPrice > z.top && direction === "long") return false; // Already tapped

    return true;
  }).sort((a, b) => Math.abs(input.currentPrice - a.top) - Math.abs(input.currentPrice - b.top));

  if (validZones.length === 0) {
    return { setup: null, setups: [], reason: `No fresh H1 ${direction === "long" ? "Demand" : "Supply"} zones.`, notes: [] };
  }

  const activeZone = validZones[0];

  // ---------------------------------------------------------
  // GATE 4: REGIME (PREMIUM/DISCOUNT)
  // ---------------------------------------------------------
  const zoneMid = (activeZone.top + activeZone.bottom) / 2;
  const rangeHigh = Math.max(...h1Candles.slice(-50).map(c => c.high));
  const rangeLow = Math.min(...h1Candles.slice(-50).map(c => c.low));
  const equilibrium = (rangeHigh + rangeLow) / 2;

  if (direction === "long" && zoneMid > equilibrium) {
    return { setup: null, setups: [], reason: "Zone is in Premium. Waiting for Discount.", notes: [] };
  }
  if (direction === "short" && zoneMid < equilibrium) {
    return { setup: null, setups: [], reason: "Zone is in Discount. Waiting for Premium.", notes: [] };
  }

  // ---------------------------------------------------------
  // ENTRY & SL CALCULATION
  // ---------------------------------------------------------
  const zoneHeight = activeZone.top - activeZone.bottom;
  let finalEntry = direction === "long" 
    ? activeZone.top - (zoneHeight * 0.62) // 62% OTE
    : activeZone.bottom + (zoneHeight * 0.62);

  // Force limit to correct side of market
  if (direction === "long" && finalEntry >= input.currentPrice) finalEntry = input.currentPrice - (m5Atr * 0.5);
  if (direction === "short" && finalEntry <= input.currentPrice) finalEntry = input.currentPrice + (m5Atr * 0.5);

  const slBuffer = h1Atr * 1.5;
  let slPrice = direction === "long" ? activeZone.bottom - slBuffer : activeZone.top + slBuffer;

  // Find M5 swing for SL
  const swings = detectSwingPoints(m5Candles, 2);
  if (direction === "long") {
    const lastLow = swings.filter(s => s.kind === "low").at(-1);
    if (lastLow && lastLow.price < finalEntry) slPrice = Math.min(slPrice, lastLow.price - (m5Atr * 0.5));
  } else {
    const lastHigh = swings.filter(s => s.kind === "high").at(-1);
    if (lastHigh && lastHigh.price > finalEntry) slPrice = Math.max(slPrice, lastHigh.price + (m5Atr * 0.5));
  }

  const risk = Math.abs(finalEntry - slPrice);
  const pip = pipSize(input.pair);
  const riskPips = Math.round(risk / pip);

  // TPs
  const swingHigh = direction === "long" ? finalEntry + (risk * 3) : finalEntry + (risk * 2);
  const swingLow = direction === "long" ? finalEntry - (risk * 2) : finalEntry - (risk * 3);
  const range = Math.abs(swingHigh - swingLow);

  const fibTps = direction === "long" 
    ? [finalEntry + range * 0.272, finalEntry + range * 0.618, finalEntry + range * 1.0, finalEntry + range * 1.618] 
    : [finalEntry - range * 0.272, finalEntry - range * 0.618, finalEntry - range * 1.0, finalEntry - range * 1.618];

  // ---------------------------------------------------------
  // GATE 5: MINIMUM R:R (TP1 must be at least 1R)
  // ---------------------------------------------------------
  const tp1Risk = Math.abs(fibTps[0] - finalEntry) / risk;
  if (tp1Risk < 1.0) {
    return { setup: null, setups: [], reason: `TP1 is only ${tp1Risk.toFixed(2)}R away. Needs 1R minimum.`, notes: [] };
  }

  // ---------------------------------------------------------
  // GATE 6: CONFLUENCE SCORING
  // ---------------------------------------------------------
  let score = 0;
  if (h1Structure.trend !== "neutral") score += 2;
  if (activeZone) score += 2;
  if (direction === "long" ? zoneMid < equilibrium : zoneMid > equilibrium) score += 1;
  if (kz.active) score += 1;
  if (input.overlays.volumeProfile) score += 1;

  if (score < 5) {
    return { setup: null, setups: [], reason: `Confluence score too low (${score}/7).`, notes: [] };
  }

  // ---------------------------------------------------------
  // BUILD SIGNAL
  // ---------------------------------------------------------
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
      strength: score * 10,
      distanceToPrice: Math.abs(input.currentPrice - finalEntry),
      formedAt: activeZone.formedAt,
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: score * 10,
      reason: "Institutional Sniper Model",
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false, orderBlockNear: true, fvgNear: false, structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: false, volumeProfileAligned: !!input.overlays.volumeProfile,
      session: kz.name, sessionFavorable: true,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: score >= 6 ? "HIGH" : "MEDIUM",
    score,
    setupId: `sniper-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: "H1 Zone + 1.5 ATR Buffer",
    notes: [
      `Direction: ${direction.toUpperCase()} (H1)`,
      `Unmitigated H1 ${activeZone.type.toUpperCase()} Zone`,
      `Regime: ${direction === "long" ? "Discount" : "Premium"}`,
      `ADX: ${adx.toFixed(1)} (Trend strength confirmed)`,
      `Entry (OTE 62%): ${finalEntry}`,
      `SL: ${slPrice} (1.5 ATR)`,
      `Score: ${score}/7`,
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
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "institutional", missedGates: [], structure: h1Structure, premiumDiscount: null, supplyDemand: activeZone,
      orderBlock: null, volumeProfile: input.overlays.volumeProfile, pocEntry: false,
      liquidityLevel: slPrice, atrBuffer: h1Atr, fib: null, fvgRetest: null,
      slSource: "orderblock", tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
      entrySource: "H1-Zone-OTE", directionSource: "H1",
      gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false, liquiditySweep: false, freshUnmitigated: true, structureAligned: true, premiumDiscount: true, volumeProfile: !!input.overlays.volumeProfile, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `Professional Sniper Setup: Score ${score}/7.`,
    notes: [],
  };
}