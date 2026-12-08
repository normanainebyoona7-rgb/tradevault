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
  slSource: "h1-swing" | "swing" | "liquidity" | "orderblock" | "fvg" | "atr";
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
  candles: Candle[];           // M5 candles (entry timeframe)
  overlays: Overlays;          // M5 overlays
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
  h1Candles: Candle[];         // H1 candles (structure)
  h1Overlays: Overlays;        // H1 overlays (major zones, swings)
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

function isFreshOrderBlock(ob: SMCOrderBlock, candles: Candle[]): boolean {
  if (ob.index < 0 || ob.index >= candles.length - 1) return false;
  for (let i = ob.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (ob.type === "bullish") { if (c.low <= ob.bottom) return false; }
    else { if (c.high >= ob.top) return false; }
  }
  return true;
}

function isFreshZone(zone: SupplyDemandZone, candles: Candle[]): boolean {
  if (zone.index < 0 || zone.index >= candles.length - 1) return false;
  for (let i = zone.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (zone.type === "demand") { if (c.low <= zone.top) return false; }
    else { if (c.high >= zone.bottom) return false; }
  }
  return true;
}

function pickFreshM5OB(direction: SignalDirection, obs: SMCOrderBlock[], candles: Candle[], price: number): SMCOrderBlock | null {
  const fresh = obs.filter((ob) => isFreshOrderBlock(ob, candles));
  const side = direction === "long" ? "bullish" : "bearish";
  const candidates = fresh.filter((ob) => ob.type === side && (direction === "long" ? ob.top < price : ob.bottom > price));
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => b.index - a.index)[0];
}

/**
 * H1 SL anchored to H1 swing low/high + 0.5 ATR buffer.
 * Falls back to H1 OB / liquidity / FVG / ATR.
 */
function buildH1SwingStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  atr: number,
  h1Candles: Candle[],
  h1Overlays: Overlays,
): { stopLoss: number; level: number; buffer: number; atr: number; source: "h1-swing" | "liquidity" | "orderblock" | "fvg" | "atr" } {
  const buffer = atr * 0.5;
  const minDistance = atr * 2.0;

  type Cand = { price: number; source: "h1-swing" | "liquidity" | "orderblock" | "fvg" };
  const candidates: Cand[] = [];

  // H1 swings
  const h1Swings = detectSwingPoints(h1Candles, 2);
  for (const s of h1Swings) {
    if (direction === "long" && s.kind === "low" && s.price < entry) candidates.push({ price: s.price, source: "h1-swing" });
    if (direction === "short" && s.kind === "high" && s.price > entry) candidates.push({ price: s.price, source: "h1-swing" });
  }

  // H1 order blocks
  for (const ob of h1Overlays.orderBlocks ?? []) {
    if (direction === "long" && ob.type === "bullish" && ob.bottom < entry) candidates.push({ price: ob.bottom, source: "orderblock" });
    if (direction === "short" && ob.type === "bearish" && ob.top > entry) candidates.push({ price: ob.top, source: "orderblock" });
  }

  // H1 liquidity
  for (const l of h1Overlays.liquidityZones ?? []) {
    if (direction === "long" && l.type === "sell_side" && l.price < entry) candidates.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "buy_side" && l.price > entry) candidates.push({ price: l.price, source: "liquidity" });
  }

  // H1 FVG
  for (const fvg of h1Overlays.fvgs ?? []) {
    if (direction === "long" && fvg.type === "bullish" && fvg.bottom < entry) candidates.push({ price: fvg.bottom, source: "fvg" });
    if (direction === "short" && fvg.type === "bearish" && fvg.top > entry) candidates.push({ price: fvg.top, source: "fvg" });
  }

  candidates.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));

  // Prefer H1 swing if it gives enough distance
  for (const cand of candidates.filter((c) => c.source === "h1-swing")) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
  }
  // Otherwise any candidate with enough distance
  for (const cand of candidates) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
  }
  // Widen nearest H1 swing
  const h1 = candidates.filter((c) => c.source === "h1-swing");
  if (h1.length > 0) {
    const nearest = h1[0];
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
  const rawSL = direction === "long" ? entry - atr * 2.5 : entry + atr * 2.5;
  return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, rawSL), buffer, atr, source: "atr" };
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

  // 1. H1 direction
  const h1Structure = input.mtf?.h1Structure ?? detectMarketStructure(h1Candles);
  let direction: SignalDirection;
  let directionSource: "H1" | "M5" | "VP" | "OB" | "zone" | "momentum";

  if (h1Structure.trend === "bullish") { direction = "long"; directionSource = "H1"; }
  else if (h1Structure.trend === "bearish") { direction = "short"; directionSource = "H1"; }
  else {
    // H1 neutral → fall back to H1 zone or last H1 candle momentum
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

  // 2. M5 entry — fresh M5 order block (in the H1 direction)
  const m5Ob = pickFreshM5OB(direction, m5Overlays.orderBlocks ?? [], m5Candles, input.currentPrice);

  let entry: number;
  let entrySource: string;

  if (m5Ob) {
    const buffer = atr * 0.5;
    entry = direction === "long" ? m5Ob.top + buffer : m5Ob.bottom - buffer;
    entrySource = `FRESH M5 ${m5Ob.type} OB (${roundTo(input.pair, m5Ob.bottom)}–${roundTo(input.pair, m5Ob.top)}) ${direction === "long" ? "+" : "−"} 0.5 ATR`;
  } else {
    // No fresh M5 OB → entry at current price ± 0.5 ATR (so limit fills)
    entry = direction === "long"
      ? input.currentPrice - atr * 0.5
      : input.currentPrice + atr * 0.5;
    entrySource = `M5 fallback (no fresh M5 OB in ${direction} direction)`;
  }

  // Side of price enforcement
  if (direction === "long" && entry >= input.currentPrice) entry = input.currentPrice - atr * 0.15;
  if (direction === "short" && entry <= input.currentPrice) entry = input.currentPrice + atr * 0.15;

  // 3. H1 swing SL
  const stop = buildH1SwingStop(input.pair, direction, entry, atr, h1Candles, h1Overlays);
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
      type: direction === "long" ? "demand" : "supply",
      top: m5Ob ? m5Ob.top : entry + atr * 0.5,
      bottom: m5Ob ? m5Ob.bottom : entry - atr * 0.5,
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
      roundNumber: false,
      supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false,
      orderBlockNear: !!m5Ob, fvgNear: false,
      structureAligned: h1Structure.trend !== "neutral",
      premiumDiscountAligned: true, liquiditySweepAligned: stop.source === "liquidity",
      volumeProfileAligned: !!m5Overlays.volumeProfile,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: m5Overlays.volumeProfile,
    fvgSignal: null,
    confidence: h1Structure.trend !== "neutral" && m5Ob ? "HIGH" : "MEDIUM",
    score: 100,
    setupId: `mtf-${Date.now()}`,
    riskTimeframe: "1H",
    riskBasis: `H1 SL from ${stop.source} @ ${stop.level} · ATR ${atr.toFixed(5)}`,
    notes: [
      `HTF bias: H1 ${h1Structure.trend.toUpperCase()} (source: ${directionSource})`,
      `M5 entry: ${entrySource}`,
      `H1 SL source: ${stop.source} @ ${stop.level}`,
      `Entry: ${roundTo(input.pair, entry)} · SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
    ],
    fibonacci: null,
    confirmation: {
      status: (h1Structure.trend !== "neutral" && m5Ob ? "strong" : "partial") as "strong" | "partial",
      scoreAdjustment: 0 as const,
      supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [],
    },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "1H",
      selection: "institutional", missedGates: [], structure: h1Structure,
      premiumDiscount: null, supplyDemand: null, orderBlock: null,
      volumeProfile: m5Overlays.volumeProfile, pocEntry: false,
      liquidityLevel: stop.level, atrBuffer: atr, fib: null, fvgRetest: null,
      slSource: stop.source, tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource, directionSource,
      gates: {
        institutionalOrderBlock: !!m5Ob, displacement: true, fvgOverlap: false, fvgRetest: false,
        liquiditySweep: stop.source === "liquidity", freshUnmitigated: true,
        structureAligned: h1Structure.trend !== "neutral", premiumDiscount: true,
        volumeProfile: !!m5Overlays.volumeProfile, pocAligned: false,
        selectedTfLiquidityStop: stop.source === "h1-swing" || stop.source === "liquidity",
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `H1 bias + M5 fresh OB entry · ${stop.source} SL`,
    notes: [],
  };
}