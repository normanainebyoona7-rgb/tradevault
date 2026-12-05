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
export type EntrySource =
  | "m5-sweep-in-h1-ob"
  | "m5-poc-in-h1-ob"
  | "m5-edge-in-h1-ob"
  | "h1-ob-edge"
  | "m5-poc-in-h1-zone"
  | "m5-liquidity"
  | "atr-fallback";
export type SignalRole = "primary-limit" | "paired-market";
export type PairedMarketSource = "half-tp";

export interface SignalZone {
  type: "supply" | "demand";
  top: number;
  bottom: number;
  strength: number;
  distanceToPrice: number;
  formedAt: number;
  source: "order-block";
  invalidation: "close-beyond-zone";
}
export interface SignalEntryCandle {
  type: "institutional";
  direction: "bullish" | "bearish";
  probability: number;
  reason: string;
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
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio")[];
  entrySource: EntrySource;
  directionSource: "H1" | "D1" | "M5-last";
  signalRole: SignalRole;
  pairedWith?: string;
  pairedMarketSource?: PairedMarketSource;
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

interface StructuralStop {
  stopLoss: number; level: number; buffer: number; atr: number;
  source: "liquidity" | "orderblock" | "fvg" | "atr";
}
interface SelectedEntry {
  block: InstitutionalOrderBlock | null;
  direction: SignalDirection;
  entry: number;
  entrySource: EntrySource;
  directionSource: "H1" | "D1" | "M5-last";
  pocEntry: boolean;
  score: number;
  selection: SignalSelection;
  fvgRetest: FvgRetest | null;
}

function averageRange(candles: Candle[], period = 30): number {
  const sample = candles.slice(-period);
  return sample.reduce((s, c) => s + c.high - c.low, 0) / Math.max(1, sample.length);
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
function atrBuffer(candles: Candle[], pair: string, mult = 0.5, minPips = 2): number {
  const atr = calcATR(candles, 14);
  if (atr <= 0) return 0;
  const pip = pipSize(pair);
  return Math.min(atr, Math.max(atr * mult, pip * minPips));
}
function getSession(now = new Date()): { name: string; favorable: boolean } {
  const h = now.getUTCHours();
  if (h >= 12 && h < 16) return { name: "LONDON-NY OVERLAP", favorable: true };
  if ((h >= 7 && h < 11) || (h >= 17 && h < 21)) return { name: h < 11 ? "LONDON" : "NEW YORK", favorable: true };
  return { name: h < 7 ? "ASIAN" : "OFF-HOURS", favorable: false };
}
function zoneOverlap(a: Pick<SupplyDemandZone, "top" | "bottom">, b: Pick<SupplyDemandZone, "top" | "bottom">): number {
  return Math.max(0, Math.min(a.top, b.top) - Math.max(a.bottom, b.bottom));
}
function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}
function buildFibAnchors(pair: string, direction: SignalDirection, entry: number, candles: Candle[]): FibonacciAnchors | null {
  const swings = detectSwingPoints(candles, 2);
  if (swings.length < 2) return null;
  if (direction === "long") {
    const high = [...swings].reverse().find((s) => s.kind === "high");
    const low = high ? [...swings].filter((s) => s.kind === "low" && s.index < high.index).at(-1) : null;
    if (!high || !low) return null;
    const range = high.price - low.price;
    if (range <= 0) return null;
    return { swingLow: roundTo(pair, low.price), swingHigh: roundTo(pair, high.price), retracement: roundTo(pair, entry), swingLowTime: low.time, swingHighTime: high.time, range: roundTo(pair, range), direction };
  }
  const low = [...swings].reverse().find((s) => s.kind === "low");
  const high = low ? [...swings].filter((s) => s.kind === "high" && s.index < low.index).at(-1) : null;
  if (!low || !high) return null;
  const range = high.price - low.price;
  if (range <= 0) return null;
  return { swingLow: roundTo(pair, low.price), swingHigh: roundTo(pair, high.price), retracement: roundTo(pair, entry), swingLowTime: low.time, swingHighTime: high.time, range: roundTo(pair, range), direction };
}
function detectInstitutionalOrderBlocks(candles: Candle[], strict: boolean): InstitutionalOrderBlock[] {
  if (candles.length < 30) return [];
  const avgRange = averageRange(candles, 30);
  const atr = calcATR(candles, 14);
  if (avgRange <= 0 || atr <= 0) return [];
  const blocks: InstitutionalOrderBlock[] = [];
  for (let i = 12; i < candles.length; i++) {
    const base = candles[i - 1]; const disp = candles[i];
    const range = disp.high - disp.low; const body = Math.abs(disp.close - disp.open);
    if (range < avgRange * (strict ? 1.25 : 1.05)) continue;
    if (body < range * (strict ? 0.55 : 0.45)) continue;
    const bull = disp.close > disp.open; const bear = disp.close < disp.open;
    if (!bull && !bear) continue;
    if (bull && disp.close < disp.low + range * (strict ? 0.7 : 0.65)) continue;
    if (bear && disp.close > disp.high - range * (strict ? 0.3 : 0.35)) continue;
    if (bull && base.close >= base.open) continue;
    if (bear && base.close <= base.open) continue;
    const top = Math.max(base.open, base.close); const bottom = Math.min(base.open, base.close);
    const height = top - bottom;
    if (height <= 0 || height > atr * 3) continue;
    const prior = candles.slice(0, i);
    const swings = detectSwingPoints(prior, 2);
    const priorSwing = bull ? swings.filter((s) => s.kind === "high").at(-1) : swings.filter((s) => s.kind === "low").at(-1);
    if (!priorSwing) continue;
    if (bull && disp.close <= priorSwing.price) continue;
    if (bear && disp.close >= priorSwing.price) continue;
    const first = candles[i - 2];
    const fvgTop = bull ? disp.low : first.low;
    const fvgBottom = bull ? first.high : disp.high;
    if (strict && fvgTop - fvgBottom < avgRange * 0.2) continue;
    if (strict && zoneOverlap({ top, bottom }, { top: fvgTop, bottom: fvgBottom }) <= 0) continue;
    const sweeps = detectLiquiditySweeps(candles.slice(0, i + 1), strict ? 10 : 20);
    const sweep = sweeps.filter((s) => s.side === (bull ? "sell_side" : "buy_side")).at(-1) ?? null;
    if (strict && (!sweep || i - sweep.index > 10)) continue;
    const ps = detectMarketStructure(prior);
    const eventType: StructureEvent["type"] = bull ? (ps.trend === "bullish" ? "BOS" : "CHoCH") : (ps.trend === "bearish" ? "BOS" : "CHoCH");
    const later = candles.slice(i + 1);
    const mitigated = bull ? later.some((c) => c.low <= top) : later.some((c) => c.high >= bottom);
    blocks.push({
      type: bull ? "bullish" : "bearish", top, bottom, index: i - 1, formedAt: base.time,
      displacementIndex: i, fvgTop, fvgBottom, sweep,
      structureEvent: { type: eventType, direction: bull ? "bullish" : "bearish", level: priorSwing.price, index: priorSwing.index, time: priorSwing.time },
      mitigated,
    });
  }
  return blocks
    .filter((b) => b.displacementIndex >= candles.length - (strict ? 120 : candles.length))
    .sort((a, b) => b.displacementIndex - a.displacementIndex);
}

function resolveDirection(h1Structure: MarketStructure | undefined, d1Trend: "bullish" | "bearish" | "neutral", m5Candles: Candle[]): { direction: SignalDirection; source: "H1" | "D1" | "M5-last" } {
  const h1 = h1Structure?.trend ?? "neutral";
  if (h1 === "bullish") return { direction: "long", source: "H1" };
  if (h1 === "bearish") return { direction: "short", source: "H1" };
  if (d1Trend === "bullish") return { direction: "long", source: "D1" };
  if (d1Trend === "bearish") return { direction: "short", source: "D1" };
  const last = m5Candles[m5Candles.length - 1];
  return { direction: last && last.close >= last.open ? "long" : "short", source: "M5-last" };
}

function selectEntry(
  pair: string, currentPrice: number, m5Candles: Candle[], m5Overlays: Overlays,
  h1Candles: Candle[], h1Overlays: Overlays, direction: SignalDirection,
  directionSource: "H1" | "D1" | "M5-last"
): SelectedEntry {
  const m5Atr = calcATR(m5Candles, 14);
  if (!(m5Atr > 0)) throw new Error("M5 ATR unavailable");
  const pip = pipSize(pair);

  const h1Fresh = detectInstitutionalOrderBlocks(h1Candles, true).filter((b) => !b.mitigated);
  const h1FreshAligned = h1Fresh.filter((b) => direction === "long" ? b.type === "bullish" : b.type === "bearish");
  const m5Liquidity: SMCLiquidity[] = m5Overlays.liquidityZones ?? [];
  const m5Profile = m5Overlays.volumeProfile ?? null;
  const h1Zones: SupplyDemandZone[] = (h1Overlays as any).sdZones ?? [];

  const minDist = Math.max(m5Atr * 0.1, pip * 3);
  const maxDist = m5Atr * 8;
  const inRange = (p: number) => {
    const d = Math.abs(currentPrice - p);
    if (d < minDist || d > maxDist) return false;
    if (direction === "long" && p >= currentPrice) return false;
    if (direction === "short" && p <= currentPrice) return false;
    return true;
  };

  for (const block of h1FreshAligned) {
    const offset = Math.max(m5Atr * 0.08, pip * 2);
    const inside = m5Liquidity
      .filter((l) => direction === "long"
        ? l.type === "sell_side" && l.price < block.top && l.price > block.bottom
        : l.type === "buy_side" && l.price > block.bottom && l.price < block.top)
      .map((l) => l.price).sort((a, b) => Math.abs(currentPrice - a) - Math.abs(currentPrice - b));
    if (inside.length > 0) {
      const anchor = inside[0];
      const raw = direction === "long" ? anchor - offset : anchor + offset;
      const bounded = direction === "long" ? Math.max(raw, block.bottom + pip) : Math.min(raw, block.top - pip);
      if (inRange(bounded) && bounded >= block.bottom && bounded <= block.top) {
        const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, block, currentPrice);
        return { block, direction, entry: bounded, entrySource: "m5-sweep-in-h1-ob", directionSource, pocEntry: false, score: 88, selection: "institutional", fvgRetest };
      }
    }
  }

  for (const block of h1FreshAligned) {
    if (!m5Profile || m5Profile.poc < block.bottom || m5Profile.poc > block.top) continue;
    const height = block.top - block.bottom;
    const bounded = direction === "long" ? Math.max(m5Profile.poc, block.top - height * 0.4) : Math.min(m5Profile.poc, block.bottom + height * 0.4);
    if (inRange(bounded) && bounded >= block.bottom && bounded <= block.top) {
      const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, block, currentPrice);
      return { block, direction, entry: bounded, entrySource: "m5-poc-in-h1-ob", directionSource, pocEntry: true, score: 85, selection: "institutional", fvgRetest };
    }
  }

  const m5ObBlocks = detectInstitutionalOrderBlocks(m5Candles, true).filter((b) => direction === "long" ? b.type === "bullish" : b.type === "bearish");
  for (const h1Block of h1FreshAligned) {
    for (const m5Block of m5ObBlocks) {
      if (m5Block.top > h1Block.top + pip || m5Block.bottom < h1Block.bottom - pip) continue;
      const height = m5Block.top - m5Block.bottom;
      const edge = direction === "long" ? m5Block.top - height * 0.15 : m5Block.bottom + height * 0.15;
      if (inRange(edge) && edge >= h1Block.bottom && edge <= h1Block.top) {
        const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, m5Block, currentPrice);
        return { block: h1Block, direction, entry: edge, entrySource: "m5-edge-in-h1-ob", directionSource, pocEntry: false, score: 82, selection: "institutional", fvgRetest };
      }
    }
  }

  for (const block of h1FreshAligned) {
    const height = block.top - block.bottom;
    const edge = direction === "long" ? block.top - height * 0.15 : block.bottom + height * 0.15;
    if (inRange(edge) && edge >= block.bottom && edge <= block.top) {
      const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, block, currentPrice);
      return { block, direction, entry: edge, entrySource: "h1-ob-edge", directionSource, pocEntry: false, score: 78, selection: "institutional", fvgRetest };
    }
  }

  for (const zone of h1Zones) {
    if (direction === "long" && zone.type !== "demand") continue;
    if (direction === "short" && zone.type !== "supply") continue;
    if (!m5Profile || m5Profile.poc < zone.bottom || m5Profile.poc > zone.top) continue;
    if (inRange(m5Profile.poc)) {
      return { block: null, direction, entry: m5Profile.poc, entrySource: "m5-poc-in-h1-zone", directionSource, pocEntry: true, score: 65, selection: "best-valid", fvgRetest: null };
    }
  }

  const oppLiq = m5Liquidity
    .filter((l) => direction === "long" ? l.type === "sell_side" && l.price < currentPrice : l.type === "buy_side" && l.price > currentPrice)
    .map((l) => ({ price: l.price, distance: Math.abs(currentPrice - l.price) }))
    .filter((x) => x.distance >= minDist && x.distance <= maxDist)
    .sort((a, b) => a.distance - b.distance);
  if (oppLiq.length > 0) {
    const offset = Math.max(m5Atr * 0.08, pip * 2);
    const entry = direction === "long" ? oppLiq[0].price - offset : oppLiq[0].price + offset;
    if (inRange(entry)) {
      return { block: null, direction, entry, entrySource: "m5-liquidity", directionSource, pocEntry: false, score: 50, selection: "best-valid", fvgRetest: null };
    }
  }

  const fallback = roundTo(pair, currentPrice + (direction === "long" ? -m5Atr * 0.5 : m5Atr * 0.5));
  return { block: null, direction, entry: fallback, entrySource: "atr-fallback", directionSource, pocEntry: false, score: 40, selection: "best-valid", fvgRetest: null };
}

function buildStructuralStop(
  pair: string, direction: SignalDirection, entry: number, block: InstitutionalOrderBlock | null,
  h1Candles: Candle[], m5Candles: Candle[], m5Overlays: Overlays
): StructuralStop {
  const h1Atr = calcATR(h1Candles, 14);
  const h1Buffer = atrBuffer(h1Candles, pair, 0.5, 2);
  const m5Buffer = atrBuffer(m5Candles, pair, 0.5, 2);
  const m5Liquidity: SMCLiquidity[] = m5Overlays.liquidityZones ?? [];

  const minSL = h1Atr * 1.0;
  const maxSL = h1Atr * 3.0;

  const clampStop = (rawStop: number, source: StructuralStop["source"], level: number, buffer: number): StructuralStop => {
    const dist = Math.abs(entry - rawStop);
    let final = rawStop;
    if (dist < minSL) final = direction === "long" ? entry - minSL : entry + minSL;
    else if (dist > maxSL) final = direction === "long" ? entry - maxSL : entry + maxSL;
    return { stopLoss: roundTo(pair, final), level, buffer, atr: h1Atr, source };
  };

  if (block) {
    const obLevel = direction === "long" ? block.bottom : block.top;
    if ((direction === "long" && obLevel < entry) || (direction === "short" && obLevel > entry)) {
      const raw = direction === "long" ? obLevel - h1Buffer : obLevel + h1Buffer;
      return clampStop(raw, "orderblock", obLevel, h1Buffer);
    }
  }

  const oppLiq = m5Liquidity
    .filter((l) => direction === "long" ? l.type === "sell_side" && l.price < entry : l.type === "buy_side" && l.price > entry)
    .map((l) => ({ price: l.price, distance: Math.abs(entry - l.price) })).sort((a, b) => a.distance - b.distance);
  for (const liq of oppLiq) {
    const raw = direction === "long" ? liq.price - m5Buffer : liq.price + m5Buffer;
    return clampStop(raw, "liquidity", liq.price, m5Buffer);
  }

  for (const f of m5Overlays.fvgs ?? []) {
    if (direction === "long" && f.type === "bullish" && f.bottom < entry) return clampStop(f.bottom - m5Buffer, "fvg", f.bottom, m5Buffer);
    if (direction === "short" && f.type === "bearish" && f.top > entry) return clampStop(f.top + m5Buffer, "fvg", f.top, m5Buffer);
  }

  const fallback = direction === "long" ? entry - h1Atr : entry + h1Atr;
  return { stopLoss: roundTo(pair, fallback), level: fallback, buffer: h1Buffer, atr: h1Atr, source: "atr" };
}

/**
 * HYBRID TP: Try liquidity levels first, fall back to fixed R-multiples.
 * This is the recommendation: real institutional targets when they exist,
 * deterministic R:R floor when they don't.
 */
function buildHybridTps(
  pair: string, direction: SignalDirection, entry: number, stopLoss: number, m5Overlays: Overlays
): { tps: [number, number, number, number]; sources: ("liquidity" | "ratio")[] } {
  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) return { tps: [entry, entry, entry, entry], sources: ["ratio", "ratio", "ratio", "ratio"] };

  const minSpacing = risk * 0.25;
  const liquidity = m5Overlays.liquidityZones ?? [];

  // Pool of opposing liquidity beyond entry, sorted by distance
  const pool = liquidity
    .filter((l) => direction === "long" ? l.type === "buy_side" && l.price > entry : l.type === "sell_side" && l.price < entry)
    .map((l) => ({ price: l.price, distance: Math.abs(l.price - entry) }))
    .sort((a, b) => a.distance - b.distance);

  const chosen: { price: number; source: "liquidity" | "ratio" }[] = [];
  const rMultiples = [1.5, 2.5, 3.0, 4.0];
  const sign = direction === "long" ? 1 : -1;

  for (let i = 0; i < 4; i++) {
    const minPrice = roundTo(pair, entry + sign * risk * rMultiples[i]);

    // Try to find a liquidity level at or beyond the minimum R for this slot
    const liqCandidates = pool.filter((l) => {
      const beyondMin = direction === "long" ? l.price >= minPrice : l.price <= minPrice;
      if (!beyondMin) return false;
      if (chosen.length === 0) return true;
      const prev = chosen[chosen.length - 1].price;
      return direction === "long" ? l.price >= prev + minSpacing : l.price <= prev - minSpacing;
    });

    if (liqCandidates.length > 0) {
      chosen.push({ price: roundTo(pair, liqCandidates[0].price), source: "liquidity" });
      // Remove used liquidity to avoid duplicate TPs
      const usedPrice = liqCandidates[0].price;
      const idx = pool.findIndex((l) => l.price === usedPrice);
      if (idx >= 0) pool.splice(idx, 1);
    } else {
      // Fallback to fixed R-multiple
      let price = minPrice;
      if (chosen.length > 0) {
        const prev = chosen[chosen.length - 1].price;
        if ((direction === "long" && price <= prev) || (direction === "short" && price >= prev)) {
          price = roundTo(pair, direction === "long" ? prev + minSpacing : prev - minSpacing);
        }
      }
      chosen.push({ price, source: "ratio" });
    }
  }

  return {
    tps: [chosen[0].price, chosen[1].price, chosen[2].price, chosen[3].price],
    sources: [chosen[0].source, chosen[1].source, chosen[2].source, chosen[3].source],
  };
}

/**
 * Paired market trade — UNCHANGED from your current version.
 * TP1 = primary entry, SL = half TP distance, TP2-4 = fixed R-multiples.
 */
function buildPairedMarket(pair: string, primary: TradingSignal, m5Candles: Candle[]): TradingSignal {
  const pip = pipSize(pair);
  const currentPrice = m5Candles[m5Candles.length - 1].close;
  const buffer = atrBuffer(m5Candles, pair, 0.5, 2);
  const m5Atr = calcATR(m5Candles, 14);

  const isMarketBuy = primary.direction === "short";
  const direction: SignalDirection = isMarketBuy ? "long" : "short";
  const signalLabel: SignalLabel = isMarketBuy ? "MARKET BUY" : "MARKET SELL";

  const takeProfit1 = roundTo(pair, primary.entry);
  const tpDistance = Math.abs(takeProfit1 - currentPrice);
  const halfDistance = tpDistance * 0.5;
  let stopLoss = isMarketBuy ? roundTo(pair, currentPrice - halfDistance) : roundTo(pair, currentPrice + halfDistance);

  if (!Number.isFinite(halfDistance) || halfDistance <= 0) {
    stopLoss = isMarketBuy ? roundTo(pair, currentPrice - m5Atr) : roundTo(pair, currentPrice + m5Atr);
  }
  if (isMarketBuy && stopLoss >= currentPrice) stopLoss = roundTo(pair, currentPrice - m5Atr);
  if (!isMarketBuy && stopLoss <= currentPrice) stopLoss = roundTo(pair, currentPrice + m5Atr);

  const risk = Math.abs(currentPrice - stopLoss);
  const sign = isMarketBuy ? 1 : -1;
  const takeProfit2 = roundTo(pair, currentPrice + sign * risk * 2.5);
  const takeProfit3 = roundTo(pair, currentPrice + sign * risk * 3.0);
  const takeProfit4 = roundTo(pair, currentPrice + sign * risk * 4.0);
  const riskPips = Math.round(risk / pip);

  const now = m5Candles[m5Candles.length - 1].time;

  return {
    pair, timeframe: "5m", timestamp: now, direction, orderType: "market", signalLabel,
    entry: roundTo(pair, currentPrice), stopLoss, takeProfit1, takeProfit2, takeProfit3, takeProfit4,
    riskPips, rewardPips: [2.0, 2.5, 3.0, 4.0], riskReward: ["1:2", "1:2.5", "1:3", "1:4"],
    zone: { type: isMarketBuy ? "demand" : "supply", top: currentPrice + m5Atr * 0.3, bottom: currentPrice - m5Atr * 0.3, strength: primary.score, distanceToPrice: 0, formedAt: now - 60_000, source: "order-block", invalidation: "close-beyond-zone" },
    entryCandle: { type: "institutional", direction: isMarketBuy ? "bullish" : "bearish", probability: primary.score, reason: `Paired market ${direction} — ride toward limit at ${primary.entry}` },
    confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: false, fvgNear: false, structureAligned: true, premiumDiscountAligned: false, liquiditySweepAligned: false, volumeProfileAligned: false, session: getSession().name, sessionFavorable: true },
    volumeProfile: null, fvgSignal: null, confidence: "MEDIUM", score: primary.score - 10,
    setupId: `paired-${Date.now()}`, riskTimeframe: "5m", riskBasis: "Paired market SL (half-TP, R:R 1:2 on TP1)",
    notes: [
      `Paired ${signalLabel} with primary ${primary.signalLabel}`,
      `Entry: ${roundTo(pair, currentPrice)} (market now)`,
      `TP1: ${takeProfit1} (primary limit entry — R:R 1:2)`,
      `SL: ${stopLoss} (half of TP1 distance)`,
    ],
    fibonacci: null,
    confirmation: { status: "partial", scoreAdjustment: 0, supporting: 1, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "5m", setupTimeframe: "5m", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection: "best-valid", missedGates: [], structure: { trend: isMarketBuy ? "bullish" : "bearish", events: [] } as any,
      premiumDiscount: null, supplyDemand: null, orderBlock: null, volumeProfile: null, pocEntry: false,
      liquidityLevel: stopLoss, atrBuffer: buffer, fib: null, fvgRetest: null,
      slSource: "atr", tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource: "atr-fallback", directionSource: "M5-last",
      signalRole: "paired-market", pairedWith: primary.setupId, pairedMarketSource: "half-tp",
      gates: { institutionalOrderBlock: false, displacement: false, fvgOverlap: false, fvgRetest: false, liquiditySweep: false, freshUnmitigated: false, structureAligned: true, premiumDiscount: false, volumeProfile: false, pocAligned: false, selectedTfLiquidityStop: false, limitStillReachable: true },
    },
    priceVerification: undefined,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes: [] };
  }

  const h1Candles = input.h1Candles ?? input.candles;
  const h1Overlays = input.h1Overlays ?? input.overlays;
  const m5Candles = input.candles;
  const m5Overlays = input.overlays;
  const h1Structure = input.mtf.h1Structure ?? detectMarketStructure(h1Candles);
  const { direction, source: directionSource } = resolveDirection(h1Structure, input.mtf.d1Trend, m5Candles);

  let selected: SelectedEntry;
  try {
    selected = selectEntry(input.pair, input.currentPrice, m5Candles, m5Overlays, h1Candles, h1Overlays, direction, directionSource);
  } catch (e: any) {
    return { setup: null, setups: [], reason: e?.message ?? "Entry selection failed", notes: [] };
  }

  const entrySource = selected.entrySource;
  const pocEntry = selected.pocEntry;
  const score = selected.score;
  const selection = selected.selection;
  const fvgRetest = selected.fvgRetest;
  const block = selected.block;

  const h1Atr = calcATR(h1Candles, 14);
  const entry = roundTo(input.pair, selected.entry);
  const stop = buildStructuralStop(input.pair, direction, entry, block, h1Candles, m5Candles, m5Overlays);

  // HYBRID TPs: liquidity first, R-multiple fallback
  const hybridTps = buildHybridTps(input.pair, direction, entry, stop.stopLoss, m5Overlays);

  const fib = buildFibAnchors(input.pair, direction, entry, h1Candles);
  const riskPips = Math.round(Math.abs(entry - stop.stopLoss) / pipSize(input.pair));

  const zoneTop = block ? block.top : entry + h1Atr * 0.5;
  const zoneBottom = block ? block.bottom : entry - h1Atr * 0.5;
  const zoneFormedAt = block ? block.formedAt : Date.now() - 60_000;

  const notes: string[] = [
    `Direction: ${direction.toUpperCase()} (from ${directionSource})`,
    `Entry via ${entrySource}: ${entry}`,
    `SL from ${stop.source} at ${stop.level} (buffer ${stop.buffer})`,
    `Risk: ${riskPips} pips`,
    `TP sources: ${hybridTps.sources.join(", ")}`,
  ];
  if (block) notes.push(`H1 OB: ${block.type} ${block.bottom}–${block.top}${block.mitigated ? " (mitigated)" : " (fresh)"}`);
  if (pocEntry) notes.push("Entry anchored at volume-profile POC");
  if (fvgRetest) notes.push(`FVG retest score: ${fvgRetest.score}/100`);

  const primary: TradingSignal = {
    pair: input.pair, timeframe: "5m", timestamp: m5Candles.at(-1)!.time, direction, orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry, stopLoss: stop.stopLoss,
    takeProfit1: hybridTps.tps[0], takeProfit2: hybridTps.tps[1], takeProfit3: hybridTps.tps[2], takeProfit4: hybridTps.tps[3],
    riskPips,
    rewardPips: [
      Math.abs(hybridTps.tps[0] - entry) / Math.abs(entry - stop.stopLoss),
      Math.abs(hybridTps.tps[1] - entry) / Math.abs(entry - stop.stopLoss),
      Math.abs(hybridTps.tps[2] - entry) / Math.abs(entry - stop.stopLoss),
      Math.abs(hybridTps.tps[3] - entry) / Math.abs(entry - stop.stopLoss),
    ],
    riskReward: ["1:1.5", "1:2.5", "1:3", "1:4"],
    zone: { type: direction === "long" ? "demand" : "supply", top: zoneTop, bottom: zoneBottom, strength: score, distanceToPrice: Math.abs(input.currentPrice - entry), formedAt: zoneFormedAt, source: "order-block", invalidation: "close-beyond-zone" },
    entryCandle: { type: "institutional", direction: direction === "long" ? "bullish" : "bearish", probability: score, reason: `${entrySource} entry` },
    confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: !!block, fvgNear: !!fvgRetest, structureAligned: h1Structure.trend !== "neutral", premiumDiscountAligned: false, liquiditySweepAligned: entrySource === "m5-sweep-in-h1-ob", volumeProfileAligned: !!m5Overlays.volumeProfile, session: getSession().name, sessionFavorable: true },
    volumeProfile: m5Overlays.volumeProfile, fvgSignal: fvgRetest, confidence: score >= 70 ? "HIGH" : "MEDIUM", score,
    setupId: `auto-${Date.now()}`, riskTimeframe: "5m", riskBasis: `H1 OB structural SL (${stop.source})`,
    notes, fibonacci: fib,
    confirmation: { status: score >= 70 ? "strong" : "partial", scoreAdjustment: 0, supporting: score >= 70 ? 2 : 1, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "5m",
      selection, missedGates: [], structure: h1Structure, premiumDiscount: null, supplyDemand: null,
      orderBlock: block, volumeProfile: m5Overlays.volumeProfile, pocEntry,
      liquidityLevel: stop.level, atrBuffer: stop.buffer, fib, fvgRetest,
      slSource: stop.source, tpSources: hybridTps.sources as any,
      entrySource, directionSource, signalRole: "primary-limit",
      gates: { institutionalOrderBlock: !!block, displacement: !!block, fvgOverlap: !!(block && block.fvgTop > block.fvgBottom), fvgRetest: !!fvgRetest, liquiditySweep: entrySource === "m5-sweep-in-h1-ob", freshUnmitigated: !!(block && !block.mitigated), structureAligned: h1Structure.trend !== "neutral", premiumDiscount: false, volumeProfile: !!m5Overlays.volumeProfile, pocAligned: pocEntry, selectedTfLiquidityStop: stop.source === "liquidity", limitStillReachable: Math.abs(input.currentPrice - entry) <= h1Atr * 6 },
    },
    priceVerification: input.verifiedPrice,
  };

  const pairedMarket = buildPairedMarket(input.pair, primary, m5Candles);

  return { setup: primary, setups: [primary, pairedMarket], reason: `${primary.signalLabel} + paired ${pairedMarket.signalLabel}`, notes: [] };
}