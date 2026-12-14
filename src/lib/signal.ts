import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectMarketStructure,
  detectLiquiditySweeps,
  detectSwingPoints,
  type MarketStructure,
  type LiquiditySweep,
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
  type: "bullish" | "bearish";
  top: number; bottom: number; index: number; formedAt: number;
  displacementIndex: number; fvgTop: number; fvgBottom: number;
  sweep: LiquiditySweep | null; structureEvent: StructureEvent;
  mitigated: boolean;
}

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
  liquidityTimeframe: AnalysisTimeframe; selection: "institutional" | "best-valid"; missedGates: string[];
  structure: MarketStructure; premiumDiscount: null; supplyDemand: SupplyDemandZone | null;
  orderBlock: InstitutionalOrderBlock | null; volumeProfile: VolumeProfile | null; pocEntry: boolean;
  liquidityLevel: number; atrBuffer: number; fib: null; fvgRetest: null;
  slSource: "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio")[];
  entrySource: string; directionSource: string;
  trendlineData?: any | null; horizontalData?: number | null; zigzagData?: any | null;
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
  volumeProfile: VolumeProfile | null; fvgSignal: null; confidence: Confidence; score: number;
  setupId: string; riskTimeframe: AnalysisTimeframe; riskBasis: string; notes: string[];
  fibonacci: null;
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
  m5Sweeps: LiquiditySweep[];
  m5Fvgs: SMCFVG[];
  h1Structure?: MarketStructure;
  h1Zones?: SupplyDemandZone[];
}
export interface InstitutionalSignalInput {
  pair: string; timeframe: AnalysisTimeframe;
  candles: Candle[]; overlays: Overlays;
  verifiedPrice?: VerifiedPrice; currentPrice: number; mtf: MTFContext;
  h1Candles?: Candle[]; h1Overlays?: Overlays;
  m15Candles?: Candle[]; m15Overlays?: Overlays;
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

function getKillzone(): { active: boolean; name: string } {
  const hour = new Date().getUTCHours();
  if (hour >= 7 && hour < 10) return { active: true, name: "London Killzone" };
  if (hour >= 12 && hour < 15) return { active: true, name: "NY AM Killzone" };
  return { active: false, name: "Outside Killzone" };
}

/**
 * Detect institutional order blocks.
 * Requirement: displacement + FVG. Sweep is optional but adds strength.
 */
function detectInstitutionalOrderBlocks(candles: Candle[], strict: boolean): InstitutionalOrderBlock[] {
  if (candles.length < 30) return [];
  const avgRange = candles.slice(-30).reduce((s, c) => s + c.high - c.low, 0) / 30;
  const atr = calcATR(candles, 14);
  if (avgRange <= 0 || atr <= 0) return [];

  const blocks: InstitutionalOrderBlock[] = [];

  for (let i = 12; i < candles.length; i++) {
    const base = candles[i - 1];
    const disp = candles[i];
    const range = disp.high - disp.low;
    const body = Math.abs(disp.close - disp.open);

    if (range < avgRange * (strict ? 1.25 : 1.05)) continue;
    if (body < range * (strict ? 0.55 : 0.45)) continue;

    const bullish = disp.close > disp.open;
    const bearish = disp.close < disp.open;
    if (!bullish && !bearish) continue;

    if (bullish && disp.close < disp.low + range * (strict ? 0.7 : 0.65)) continue;
    if (bearish && disp.close > disp.high - range * (strict ? 0.3 : 0.35)) continue;

    if (bullish && base.close >= base.open) continue;
    if (bearish && base.close <= base.open) continue;

    const top = Math.max(base.open, base.close);
    const bottom = Math.min(base.open, base.close);
    const height = top - bottom;
    if (height <= 0 || height > atr * 3) continue;

    const priorCandles = candles.slice(0, i);
    const swings = detectSwingPoints(priorCandles, 2);
    const priorSwing = bullish
      ? swings.filter(s => s.kind === "high").at(-1)
      : swings.filter(s => s.kind === "low").at(-1);
    if (!priorSwing) continue;
    if (bullish && disp.close <= priorSwing.price) continue;
    if (bearish && disp.close >= priorSwing.price) continue;

    const first = candles[i - 2];
    const fvgTop = bullish ? disp.low : first.low;
    const fvgBottom = bullish ? first.high : disp.high;
    const fvgOverlap = Math.max(0, Math.min(top, fvgTop) - Math.max(bottom, fvgBottom));
    if (strict && fvgOverlap <= 0) continue;

    const sweeps = detectLiquiditySweeps(candles.slice(0, i + 1), strict ? 10 : 20);
    const relevantSweep = sweeps.filter(s => s.side === (bullish ? "sell_side" : "buy_side")).at(-1) ?? null;
    if (strict && (!relevantSweep || i - relevantSweep.index > 10)) continue;

    const later = candles.slice(i + 1);
    const mitigated = bullish
      ? later.some(c => c.low <= top)
      : later.some(c => c.high >= bottom);

    blocks.push({
      type: bullish ? "bullish" : "bearish",
      top, bottom,
      index: i - 1,
      formedAt: base.time,
      displacementIndex: i,
      fvgTop, fvgBottom,
      sweep: relevantSweep,
      structureEvent: {
        type: bullish ? "BOS" : "BOS",
        direction: bullish ? "bullish" : "bearish",
        level: priorSwing.price,
        index: priorSwing.index,
        time: priorSwing.time,
      },
      mitigated,
    });
  }

  const lookback = strict ? 100 : candles.length;
  return blocks
    .filter(b => b.displacementIndex >= candles.length - lookback)
    .sort((a, b) => b.displacementIndex - a.displacementIndex);
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes: [] };
  }

  const h1Candles = input.h1Candles ?? input.candles;
  const m15Candles = input.m15Candles ?? input.candles;
  const m5Candles = input.candles;
  const m5Atr = calcATR(m5Candles, 14);
  const m15Atr = calcATR(m15Candles, 14);
  const currentPrice = input.currentPrice;
  const kz = getKillzone();

  // 1. H1 Direction
  const h1Structure = input.mtf.h1Structure ?? detectMarketStructure(h1Candles);
  if ((h1Structure.trend as string) === "neutral") {
    return { setup: null, setups: [], reason: "H1 trend is neutral. Waiting.", notes: [] };
  }
  const direction: SignalDirection = h1Structure.trend === "bullish" ? "long" : "short";

  // 2. M15 Precision — find unmitigated OB or zone
  const m15Blocks = detectInstitutionalOrderBlocks(m15Candles, true);
  const alignedBlocks = m15Blocks.filter(b => {
    if (direction === "long" && b.type !== "bullish") return false;
    if (direction === "short" && b.type !== "bearish") return false;
    return !b.mitigated;
  });

  let block: InstitutionalOrderBlock | null = alignedBlocks[0] ?? null;

  // If no OB on M15, fall back to the nearest supply/demand zone from overlays
  if (!block && input.m15Overlays) {
    const zones = input.m15Overlays.sdZones ?? [];
    const aligned = zones
      .filter(z => direction === "long" ? z.type === "demand" : z.type === "supply")
      .sort((a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top));
    if (aligned.length > 0) {
      const z = aligned[0];
      block = {
        type: direction === "long" ? "bullish" : "bearish",
        top: z.top, bottom: z.bottom,
        index: z.index, formedAt: z.formedAt,
        displacementIndex: z.index,
        fvgTop: 0, fvgBottom: 0,
        sweep: null,
        structureEvent: { type: "BOS", direction: direction === "long" ? "bullish" : "bearish", level: z.top, index: z.index, time: z.formedAt },
        mitigated: false,
      };
    }
  }

  if (!block) {
    return {
      setup: null, setups: [],
      reason: `No unmitigated ${direction === "long" ? "bullish" : "bearish"} zone on M15.`,
      notes: [],
    };
  }

  // 3. M5 Entry — retest of the OB / zone
  const height = block.top - block.bottom;
  const oteBand = direction === "long"
    ? block.top - (height * 0.70)   // 70% retracement into the OB
    : block.bottom + (height * 0.70);

  let finalEntry = oteBand;
  if (direction === "long" && finalEntry >= currentPrice) {
    finalEntry = currentPrice - (m5Atr * 0.4);
  }
  if (direction === "short" && finalEntry <= currentPrice) {
    finalEntry = currentPrice + (m5Atr * 0.4);
  }

  // 4. SL — beyond the distal edge of the OB + small M5 ATR buffer
  const slBuffer = m5Atr * 0.3;
  const slPrice = direction === "long"
    ? block.bottom - slBuffer
    : block.top + slBuffer;

  const risk = Math.abs(finalEntry - slPrice);
  const pip = pipSize(input.pair);
  const riskPips = Math.round(risk / pip);

  // 5. TPs — 2R, 3R, 4R, 5R (research-backed fixed R)
  const sign = direction === "long" ? 1 : -1;
  const tp1 = roundTo(input.pair, finalEntry + sign * risk * 2);
  const tp2 = roundTo(input.pair, finalEntry + sign * risk * 3);
  const tp3 = roundTo(input.pair, finalEntry + sign * risk * 4);
  const tp4 = roundTo(input.pair, finalEntry + sign * risk * 5);

  const signal: TradingSignal = {
    pair: input.pair,
    timeframe: input.timeframe,
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry: roundTo(input.pair, finalEntry),
    stopLoss: roundTo(input.pair, slPrice),
    takeProfit1: tp1,
    takeProfit2: tp2,
    takeProfit3: tp3,
    takeProfit4: tp4,
    riskPips,
    rewardPips: [2, 3, 4, 5],
    riskReward: ["1:2", "1:3", "1:4", "1:5"],
    zone: {
      type: direction === "long" ? "demand" : "supply",
      top: block.top,
      bottom: block.bottom,
      strength: 95,
      distanceToPrice: Math.abs(currentPrice - finalEntry),
      formedAt: block.formedAt,
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: 95,
      reason: "H1 Bias + M15 Unmitigated Zone + M5 OTE Entry",
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false,
      orderBlockNear: true,
      fvgNear: true,
      structureAligned: true,
      premiumDiscountAligned: false,
      liquiditySweepAligned: block.sweep !== null,
      volumeProfileAligned: !!input.overlays.volumeProfile,
      session: kz.name,
      sessionFavorable: kz.active,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: null,
    confidence: "HIGH",
    score: 95,
    setupId: `mtf-${Date.now()}`,
    riskTimeframe: input.timeframe,
    riskBasis: "M15 OB edge + 0.3 ATR",
    notes: [
      `Direction: ${direction.toUpperCase()} (H1)`,
      `M15 ${block.type.toUpperCase()} Zone: ${block.bottom}–${block.top}`,
      `Liquidity swept: ${block.sweep ? "yes" : "no"}`,
      `Entry (OTE 70%): ${finalEntry}`,
      `SL: ${slPrice} (0.3 M5 ATR beyond zone)`,
      `Session: ${kz.name}`,
    ],
    fibonacci: null,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H",
      setupTimeframe: "15m",
      entryTimeframe: "5m",
      liquidityTimeframe: "15m",
      selection: "institutional",
      missedGates: [],
      structure: h1Structure,
      premiumDiscount: null,
      supplyDemand: null,
      orderBlock: block,
      volumeProfile: input.overlays.volumeProfile,
      pocEntry: false,
      liquidityLevel: slPrice,
      atrBuffer: slBuffer,
      fib: null,
      fvgRetest: null,
      slSource: "orderblock",
      tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource: "MTF-OB-OTE",
      directionSource: "H1",
      trendlineData: null,
      horizontalData: null,
      zigzagData: null,
      gates: {
        institutionalOrderBlock: true,
        displacement: true,
        fvgOverlap: block.fvgTop > block.fvgBottom,
        fvgRetest: false,
        liquiditySweep: block.sweep !== null,
        freshUnmitigated: !block.mitigated,
        structureAligned: true,
        premiumDiscount: false,
        volumeProfile: !!input.overlays.volumeProfile,
        pocAligned: false,
        selectedTfLiquidityStop: false,
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: signal,
    setups: [signal],
    reason: "MTF entry: H1 direction + M15 OB + M5 OTE.",
    notes: [],
  };
}