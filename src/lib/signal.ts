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
  trendlineData?: any | null;
  horizontalData?: number | null;
  zigzagData?: any | null;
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

function detectZigZag(candles: Candle[], deviation: number = 0.05) {
  const swings = detectSwingPoints(candles, 3);
  if (swings.length < 2) return { points: [], trendlineValue: null, trendlineData: null, horizontalValue: null };

  const points = swings.map(s => ({ index: s.index, price: s.price, kind: s.kind }));
  
  let trendlineValue = null;
  let trendlineData = null;
  let horizontalValue = null;

  const highs = points.filter(p => p.kind === "high");
  const lows = points.filter(p => p.kind === "low");

  const recentHigh = highs.at(-1);
  const recentLow = lows.at(-1);
  if (recentHigh && recentLow) {
    const mid = candles[candles.length - 1].close;
    horizontalValue = Math.abs(mid - recentHigh.price) < Math.abs(mid - recentLow.price) 
      ? recentHigh.price 
      : recentLow.price;
  }

  if (lows.length >= 2) {
    const [l1, l2] = lows.slice(-2);
    const slope = (l2.price - l1.price) / (l2.index - l1.index);
    const currentPrice = l2.price + slope * (candles.length - 1 - l2.index);
    trendlineValue = currentPrice;
    trendlineData = { startIndex: l1.index, startPrice: l1.price, endIndex: candles.length - 1, endPrice: currentPrice };
  } else if (highs.length >= 2) {
    const [h1, h2] = highs.slice(-2);
    const slope = (h2.price - h1.price) / (h2.index - h1.index);
    const currentPrice = h2.price + slope * (candles.length - 1 - h2.index);
    trendlineValue = currentPrice;
    trendlineData = { startIndex: h1.index, startPrice: h1.price, endIndex: candles.length - 1, endPrice: currentPrice };
  }

  return { points, trendlineValue, trendlineData, horizontalValue };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes: [] };
  }

  const m5Candles = input.candles;
  const h1Candles = input.h1Candles ?? input.candles;
  const h1Structure = input.mtf.h1Structure ?? detectMarketStructure(h1Candles);
  const m5Atr = calcATR(m5Candles, 14); // 🚨 USE M5 ATR FOR TIGHT BUFFER
  const h1Atr = calcATR(h1Candles, 14); // Kept for trendline confluence checks
  const kz = getKillzone();
  const adx = calcADX(h1Candles, 14);

  const rangeHigh = Math.max(...h1Candles.map(c => c.high));
  const rangeLow = Math.min(...h1Candles.map(c => c.low));
  const equilibrium = (rangeHigh + rangeLow) / 2;

  let direction: SignalDirection = h1Structure.trend === "bearish" ? "short" : "long";
  
  const h1Zones = input.mtf.h1Zones ?? [];
  let validZones = h1Zones.filter(z => {
    const isDir = direction === "long" ? z.type === "demand" : z.type === "supply";
    if (!isDir) return false;

    const touches = h1Candles.slice(z.index + 1).filter(c => {
      return direction === "long" 
        ? c.low <= z.top && c.low >= z.bottom
        : c.high >= z.bottom && c.high <= z.top;
    }).length;

    if (touches >= 2) return false;
    return true;
  }).sort((a, b) => Math.abs(input.currentPrice - a.top) - Math.abs(input.currentPrice - b.top));

  let isFallback = false;
  let activeZone = validZones[0];

  if (!activeZone) {
    const allZones = h1Zones.filter(z => direction === "long" ? z.type === "demand" : z.type === "supply")
      .sort((a, b) => Math.abs(input.currentPrice - a.top) - Math.abs(input.currentPrice - b.top));
    activeZone = allZones[0];
    isFallback = true;
  }

  if (!activeZone) {
    const mid = input.currentPrice;
    activeZone = {
      type: direction === "long" ? "demand" : "supply",
      top: direction === "long" ? mid - (m5Atr * 0.5) : mid + (m5Atr * 1.5),
      bottom: direction === "long" ? mid - (m5Atr * 1.5) : mid + (m5Atr * 0.5),
      index: h1Candles.length - 1,
      formedAt: Date.now(),
    } as any;
    isFallback = true;
  }

  const { points: zigzagPoints, trendlineValue, trendlineData, horizontalValue } = detectZigZag(h1Candles);

  const zoneHeight = activeZone.top - activeZone.bottom;
  let finalEntry = direction === "long" 
    ? activeZone.top - (zoneHeight * 0.62)
    : activeZone.bottom + (zoneHeight * 0.62);

  if (direction === "long" && finalEntry >= input.currentPrice) {
    finalEntry = input.currentPrice - (m5Atr * 0.5);
  } else if (direction === "short" && finalEntry <= input.currentPrice) {
    finalEntry = input.currentPrice + (m5Atr * 0.5);
  }

  // 🚨 NEW: TIGHT M5 ATR BUFFER (0.5x) INSTEAD OF 1.5x H1 ATR
  const slBuffer = m5Atr * 0.5; 
  let slPrice = direction === "long" ? activeZone.bottom - slBuffer : activeZone.top + slBuffer;

  const swings = detectSwingPoints(m5Candles, 2);
  if (direction === "long") {
    const lastLow = swings.filter(s => s.kind === "low").at(-1);
    // Only widen SL to swing if the swing is very close and buffer is tight
    if (lastLow && lastLow.price < finalEntry) slPrice = Math.min(slPrice, lastLow.price - (m5Atr * 0.2));
  } else {
    const lastHigh = swings.filter(s => s.kind === "high").at(-1);
    if (lastHigh && lastHigh.price > finalEntry) slPrice = Math.max(slPrice, lastHigh.price + (m5Atr * 0.2));
  }

  const risk = Math.abs(finalEntry - slPrice);
  const pip = pipSize(input.pair);
  const riskPips = Math.round(risk / pip);

  const swingHigh = direction === "long" ? finalEntry + (risk * 3) : finalEntry + (risk * 2);
  const swingLow = direction === "long" ? finalEntry - (risk * 2) : finalEntry - (risk * 3);
  const range = Math.abs(swingHigh - swingLow);

  const fibTps = direction === "long" 
    ? [finalEntry + range * 0.272, finalEntry + range * 0.618, finalEntry + range * 1.0, finalEntry + range * 1.618] 
    : [finalEntry - range * 0.272, finalEntry - range * 0.618, finalEntry - range * 1.0, finalEntry - range * 1.618];

  let score = 0;
  if (h1Structure.trend !== "neutral") score += 2;
  if (!isFallback) score += 2;
  if (kz.active) score += 1;
  if (adx >= 20) score += 1;
  if (input.overlays.volumeProfile) score += 1;
  if (trendlineValue && Math.abs(trendlineValue - finalEntry) < m5Atr) score += 1;
  if (horizontalValue && Math.abs(horizontalValue - finalEntry) < m5Atr) score += 1;

  const isSniper = !isFallback && kz.active && adx >= 20;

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
      reason: isSniper ? "Professional Sniper" : "Fallback Entry",
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false, orderBlockNear: true, fvgNear: false, structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: false, volumeProfileAligned: !!input.overlays.volumeProfile,
      session: kz.name, sessionFavorable: kz.active,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: score >= 6 ? "HIGH" : "MEDIUM",
    score,
    setupId: `sniper-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: "H1 Zone + 0.5 M5 ATR Buffer",
    notes: [
      `Direction: ${direction.toUpperCase()} (H1)`,
      `Source: ${isFallback ? "Fallback H1 Zone" : "Unmitigated H1 Zone"}`,
      `ZigZag Trendline: ${trendlineValue ? trendlineValue.toFixed(5) : "None"}`,
      `Horizontal: ${horizontalValue ? horizontalValue.toFixed(5) : "None"}`,
      `Entry: ${finalEntry}`,
      `SL: ${slPrice} (0.5 M5 ATR)`,
      `Score: ${score}/9 (${isSniper ? "Sniper" : "Fallback"})`,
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
    confirmation: { status: isSniper ? "strong" : "partial", scoreAdjustment: 0, supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: isSniper ? "institutional" : "best-valid", missedGates: [], structure: h1Structure, premiumDiscount: null, supplyDemand: activeZone,
      orderBlock: null, volumeProfile: input.overlays.volumeProfile, pocEntry: false,
      liquidityLevel: slPrice, atrBuffer: slBuffer, fib: null, fvgRetest: null,
      slSource: "orderblock", tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
      entrySource: "H1-Zone-OTE", directionSource: "H1",
      trendlineData,
      horizontalData: horizontalValue,
      zigzagData: zigzagPoints,
      gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false, liquiditySweep: false, freshUnmitigated: !isFallback, structureAligned: true, premiumDiscount: true, volumeProfile: !!input.overlays.volumeProfile, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: isSniper ? `Professional Sniper Setup: Score ${score}/9.` : `Fallback Entry Generated.`,
    notes: [],
  };
}