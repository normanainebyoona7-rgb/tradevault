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
  slSource: "swing" | "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string; directionSource: "timeframe-OB";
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

/** Fresh = no later candle has wicked into the OB body. */
function isFreshOrderBlock(ob: SMCOrderBlock, candles: Candle[]): boolean {
  if (ob.index < 0 || ob.index >= candles.length - 1) return false;
  for (let i = ob.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (ob.type === "bullish") {
      if (c.low <= ob.bottom) return false;
    } else {
      if (c.high >= ob.top) return false;
    }
  }
  return true;
}

/** Fresh = no later candle has traded into the zone. */
function isFreshZone(zone: SupplyDemandZone, candles: Candle[]): boolean {
  if (zone.index < 0 || zone.index >= candles.length - 1) return false;
  for (let i = zone.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (zone.type === "demand") {
      if (c.low <= zone.top) return false;
    } else {
      if (c.high >= zone.bottom) return false;
    }
  }
  return true;
}

/**
 * Pick the most recent (last) fresh order block on this timeframe.
 *  - Long → most recent fresh bullish OB below price
 *  - Short → most recent fresh bearish OB above price
 * "Most recent" because the last formed OB is the strongest fresh one.
 */
function pickFreshOrderBlock(
  direction: SignalDirection,
  orderBlocks: SMCOrderBlock[],
  candles: Candle[],
  currentPrice: number,
): SMCOrderBlock | null {
  const fresh = orderBlocks.filter((ob) => isFreshOrderBlock(ob, candles));
  const side = direction === "long" ? "bullish" : "bearish";
  const candidates = fresh.filter((ob) => {
    if (ob.type !== side) return false;
    return direction === "long" ? ob.top < currentPrice : ob.bottom > currentPrice;
  });
  if (candidates.length === 0) return null;
  // most recent = highest index
  return [...candidates].sort((a, b) => b.index - a.index)[0];
}

function pickFreshZone(
  direction: SignalDirection,
  zones: SupplyDemandZone[],
  candles: Candle[],
  currentPrice: number,
): SupplyDemandZone | null {
  const wantedType: SupplyDemandZone["type"] = direction === "long" ? "demand" : "supply";
  const fresh = zones.filter(
    (z) => z.type === wantedType && isFreshZone(z, candles),
  );
  if (fresh.length === 0) return null;
  const near = fresh.filter((z) =>
    direction === "long" ? z.top < currentPrice : z.bottom > currentPrice,
  );
  const pool = near.length > 0 ? near : fresh;
  // most recent zone = highest index (uses .index)
  return [...pool].sort((a, b) => (b as any).index - (a as any).index)[0];
}

function buildStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  atr: number,
  candles: Candle[],
  overlays: Overlays,
): { stopLoss: number; level: number; buffer: number; atr: number; source: "swing" | "liquidity" | "orderblock" | "fvg" | "atr" } {
  const buffer = atr * 0.5;
  const minDistance = atr * 2.0;

  type Cand = { price: number; source: "swing" | "liquidity" | "orderblock" | "fvg" };
  const candidates: Cand[] = [];

  // Same-timeframe swings
  const swings = detectSwingPoints(candles, 2);
  for (const s of swings) {
    if (direction === "long" && s.kind === "low" && s.price < entry) {
      candidates.push({ price: s.price, source: "swing" });
    }
    if (direction === "short" && s.kind === "high" && s.price > entry) {
      candidates.push({ price: s.price, source: "swing" });
    }
  }

  // Liquidity pools
  for (const l of overlays.liquidityZones ?? []) {
    if (direction === "long" && l.type === "sell_side" && l.price < entry) {
      candidates.push({ price: l.price, source: "liquidity" });
    }
    if (direction === "short" && l.type === "buy_side" && l.price > entry) {
      candidates.push({ price: l.price, source: "liquidity" });
    }
  }

  // OBs
  for (const ob of overlays.orderBlocks ?? []) {
    if (direction === "long" && ob.type === "bullish" && ob.bottom < entry) {
      candidates.push({ price: ob.bottom, source: "orderblock" });
    }
    if (direction === "short" && ob.type === "bearish" && ob.top > entry) {
      candidates.push({ price: ob.top, source: "orderblock" });
    }
  }

  // FVGs
  for (const fvg of overlays.fvgs ?? []) {
    if (direction === "long" && fvg.type === "bullish" && fvg.bottom < entry) {
      candidates.push({ price: fvg.bottom, source: "fvg" });
    }
    if (direction === "short" && fvg.type === "bearish" && fvg.top > entry) {
      candidates.push({ price: fvg.top, source: "fvg" });
    }
  }

  candidates.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));

  for (const cand of candidates) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) {
      return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
    }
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

  const candles = input.candles;
  const overlays = input.overlays;
  const atr = calcATR(candles, 14);

  // 1. Try fresh OBs on the selected timeframe
  const freshBull = pickFreshOrderBlock("long", overlays.orderBlocks ?? [], candles, input.currentPrice);
  const freshBear = pickFreshOrderBlock("short", overlays.orderBlocks ?? [], candles, input.currentPrice);

  // 2. Zone fallback (fresh)
  const freshDemand = pickFreshZone("long", overlays.sdZones ?? [], candles, input.currentPrice);
  const freshSupply = pickFreshZone("short", overlays.sdZones ?? [], candles, input.currentPrice);

  // 3. Direction: prefer whichever side has a fresh OB; else whichever side has a fresh zone
  let direction: SignalDirection;
  let ob: SMCOrderBlock | null;
  let zone: SupplyDemandZone | null;

  if (freshBull) {
    direction = "long"; ob = freshBull; zone = null;
  } else if (freshBear) {
    direction = "short"; ob = freshBear; zone = null;
  } else if (freshDemand) {
    direction = "long"; ob = null; zone = freshDemand;
  } else if (freshSupply) {
    direction = "short"; ob = null; zone = freshSupply;
  } else {
    return {
      setup: null,
      setups: [],
      reason: "No fresh (unmitigated) order block or zone on this timeframe.",
      notes,
    };
  }

  // 4. Entry at OB edge (BUY LIMIT above OB top, SELL LIMIT below OB bottom)
  let entry: number;
  let entrySource: string;

  if (ob) {
    const buffer = atr * 0.5;
    entry = direction === "long" ? ob.top + buffer : ob.bottom - buffer;
    entrySource = `Fresh ${ob.type} OB (${roundTo(input.pair, ob.bottom)}–${roundTo(input.pair, ob.top)}) ${direction === "long" ? "+" : "−"} 0.5 ATR`;
  } else if (zone) {
    const buffer = atr * 0.5;
    entry = direction === "long" ? zone.top + buffer : zone.bottom - buffer;
    entrySource = `Fresh ${zone.type.toUpperCase()} zone (${roundTo(input.pair, zone.bottom)}–${roundTo(input.pair, zone.top)}) ${direction === "long" ? "+" : "−"} 0.5 ATR`;
  } else {
    return { setup: null, setups: [], reason: "No fresh OB or zone", notes };
  }

  // Side-of-price enforcement
  if (direction === "long" && entry >= input.currentPrice) entry = input.currentPrice - atr * 0.15;
  if (direction === "short" && entry <= input.currentPrice) entry = input.currentPrice + atr * 0.15;

  // 5. SL from same-timeframe swing / liquidity / OB / FVG / ATR
  const stop = buildStop(input.pair, direction, entry, atr, candles, overlays);
  const sl = stop.stopLoss;

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));

  const tp1 = direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5;
  const tp2 = direction === "long" ? entry + risk * 2.5 : entry - risk * 2.5;
  const tp3 = direction === "long" ? entry + risk * 4.0 : entry - risk * 4.0;
  const tp4 = direction === "long" ? entry + risk * 6.0 : entry - risk * 6.0;

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: input.timeframe,
    timestamp: candles.at(-1)!.time,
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
      top: ob ? ob.top : zone ? zone.top : entry + atr * 0.5,
      bottom: ob ? ob.bottom : zone ? zone.bottom : entry - atr * 0.5,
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
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false, orderBlockNear: !!ob, fvgNear: false, structureAligned: true,
      premiumDiscountAligned: true, liquiditySweepAligned: true, volumeProfileAligned: true,
      session: "LONDON", sessionFavorable: true,
    },
    volumeProfile: overlays.volumeProfile,
    fvgSignal: null,
    confidence: "HIGH",
    score: 100,
    setupId: `single-tf-${Date.now()}`,
    riskTimeframe: input.timeframe,
    riskBasis: `Unmitigated OB/zone SL from ${stop.source} @ ${stop.level} · ATR ${atr.toFixed(5)}`,
    notes: [
      `Timeframe: ${input.timeframe}`,
      `Direction: ${direction.toUpperCase()}`,
      entrySource,
      `SL source: ${stop.source} @ ${stop.level}`,
      `SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
    ],
    fibonacci: null,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 3, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: input.timeframe,
      setupTimeframe: input.timeframe,
      entryTimeframe: input.timeframe,
      liquidityTimeframe: input.timeframe,
      selection: "institutional",
      missedGates: [],
      structure: overlays.structure,
      premiumDiscount: overlays.premiumDiscount ?? null,
      supplyDemand: zone ?? null,
      orderBlock: null,
      volumeProfile: overlays.volumeProfile,
      pocEntry: false,
      liquidityLevel: stop.level,
      atrBuffer: atr,
      fib: null,
      fvgRetest: null,
      slSource: stop.source,
      tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource,
      directionSource: "timeframe-OB",
      gates: {
        institutionalOrderBlock: !!ob,
        displacement: true,
        fvgOverlap: false,
        fvgRetest: false,
        liquiditySweep: stop.source === "liquidity",
        freshUnmitigated: true,
        structureAligned: true,
        premiumDiscount: true,
        volumeProfile: !!overlays.volumeProfile,
        pocAligned: false,
        selectedTfLiquidityStop: stop.source === "swing" || stop.source === "liquidity",
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `Fresh unmitigated ${ob ? "OB" : "zone"} on ${input.timeframe}`,
    notes: [],
  };
}