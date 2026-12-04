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
  setup: TradingSignal | null; setups: TradingSignal[]; reason: string; notes: string[];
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
function fibExtensionTp4(anchors: FibonacciAnchors | null, fallback: number): number {
  if (!anchors) return fallback;
  const r = 2.618;
  return anchors.direction === "long" ? anchors.retracement + anchors.range * r : anchors.retracement - anchors.range * r;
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

/**
 * Entry cascade:
 *   Setup = H1 unmitigated OB
 *   Entry = M5 (sweep / POC / edge inside the H1 OB)
 *
 * Guaranteed to return a limit every call.
 */
function selectEntry(
  pair: string,
  currentPrice: number,
  m5Candles: Candle[],
  m5Overlays: Overlays,
  h1Candles: Candle[],
  h1Overlays: Overlays,
  direction: SignalDirection,
  directionSource: "H1" | "D1" | "M5-last"
): SelectedEntry {
  const m5Atr = calcATR(m5Candles, 14);
  if (!(m5Atr > 0)) throw new Error("M5 ATR unavailable");
  const pip = pipSize(pair);

  const h1Fresh = detectInstitutionalOrderBlocks(h1Candles, true).filter((b) => !b.mitigated);
  const h1FreshAligned = h1Fresh.filter((b) => direction === "long" ? b.type === "bullish" : b.type === "bearish");
  const h1AnyAligned = detectInstitutionalOrderBlocks(h1Candles, false).filter((b) => direction === "long" ? b.type === "bullish" : b.type === "bearish");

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

  // ── 1. M5 sweep inside H1 unmitigated OB ────────────────────────────────
  for (const block of h1FreshAligned) {
    const offset = Math.max(m5Atr * 0.08, pip * 2);
    const inside = m5Liquidity
      .filter((l) => direction === "long"
        ? l.type === "sell_side" && l.price < block.top && l.price > block.bottom
        : l.type === "buy_side" && l.price > block.bottom && l.price < block.top)
      .map((l) => l.price)
      .sort((a, b) => Math.abs(currentPrice - a) - Math.abs(currentPrice - b));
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

  // ── 2. M5 POC inside H1 unmitigated OB (bounded 40%) ────────────────────
  for (const block of h1FreshAligned) {
    if (!m5Profile || m5Profile.poc < block.bottom || m5Profile.poc > block.top) continue;
    const height = block.top - block.bottom;
    const bounded = direction === "long"
      ? Math.max(m5Profile.poc, block.top - height * 0.4)
      : Math.min(m5Profile.poc, block.bottom + height * 0.4);
    if (inRange(bounded) && bounded >= block.bottom && bounded <= block.top) {
      const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, block, currentPrice);
      return { block, direction, entry: bounded, entrySource: "m5-poc-in-h1-ob", directionSource, pocEntry: true, score: 85, selection: "institutional", fvgRetest };
    }
  }

  // ── 3. M5 OB edge inside H1 unmitigated OB ──────────────────────────────
  const m5ObBlocks = detectInstitutionalOrderBlocks(m5Candles, true).filter((b) => direction === "long" ? b.type === "bullish" : b.type === "bearish");
  for (const h1Block of h1FreshAligned) {
    for (const m5Block of m5ObBlocks) {
      const overlapsH1 =
        m5Block.top <= h1Block.top + pip &&
        m5Block.bottom >= h1Block.bottom - pip;
      if (!overlapsH1) continue;
      const height = m5Block.top - m5Block.bottom;
      const edge = direction === "long" ? m5Block.top - height * 0.15 : m5Block.bottom + height * 0.15;
      if (inRange(edge) && edge >= h1Block.bottom && edge <= h1Block.top) {
        const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, m5Block, currentPrice);
        return { block: h1Block, direction, entry: edge, entrySource: "m5-edge-in-h1-ob", directionSource, pocEntry: false, score: 82, selection: "institutional", fvgRetest };
      }
    }
  }

  // ── 4. H1 OB edge (15% in) — fallback to HTF entry ──────────────────────
  for (const block of h1FreshAligned) {
    const height = block.top - block.bottom;
    const edge = direction === "long" ? block.top - height * 0.15 : block.bottom + height * 0.15;
    if (inRange(edge) && edge >= block.bottom && edge <= block.top) {
      const fvgRetest = findFvgRetest(direction, m5Candles, m5Overlays.fvgs, block, currentPrice);
      return { block, direction, entry: edge, entrySource: "h1-ob-edge", directionSource, pocEntry: false, score: 78, selection: "institutional", fvgRetest };
    }
  }

  // ── 5. M5 POC inside any H1 zone ────────────────────────────────────────
  for (const zone of h1Zones) {
    if (direction === "long" && zone.type !== "demand") continue;
    if (direction === "short" && zone.type !== "supply") continue;
    if (!m5Profile || m5Profile.poc < zone.bottom || m5Profile.poc > zone.top) continue;
    if (inRange(m5Profile.poc)) {
      return { block: null, direction, entry: m5Profile.poc, entrySource: "m5-poc-in-h1-zone", directionSource, pocEntry: true, score: 65, selection: "best-valid", fvgRetest: null };
    }
  }

  // ── 6. M5 liquidity beyond price ────────────────────────────────────────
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

  // ── 7. ATR fallback (guaranteed) ────────────────────────────────────────
  const fallback = roundTo(pair, currentPrice + (direction === "long" ? -m5Atr * 0.5 : m5Atr * 0.5));
  return { block: null, direction, entry: fallback, entrySource: "atr-fallback", directionSource, pocEntry: false, score: 40, selection: "best-valid", fvgRetest: null };
}

function buildStructuralStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  block: InstitutionalOrderBlock | null,
  h1Candles: Candle[],
  m5Candles: Candle[],
  m5Overlays: Overlays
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

  // Priority 1: H1 OB edge (structural anchor)
  if (block) {
    const obLevel = direction === "long" ? block.bottom : block.top;
    if ((direction === "long" && obLevel < entry) || (direction === "short" && obLevel > entry)) {
      const raw = direction === "long" ? obLevel - h1Buffer : obLevel + h1Buffer;
      return clampStop(raw, "orderblock", obLevel, h1Buffer);
    }
  }

  // Priority 2: nearest M5 liquidity (granular)
  const oppLiq = m5Liquidity
    .filter((l) => direction === "long" ? l.type === "sell_side" && l.price < entry : l.type === "buy_side" && l.price > entry)
    .map((l) => ({ price: l.price, distance: Math.abs(entry - l.price) }))
    .sort((a, b) => a.distance - b.distance);
  for (const liq of oppLiq) {
    const raw = direction === "long" ? liq.price - m5Buffer : liq.price + m5Buffer;
    return clampStop(raw, "liquidity", liq.price, m5Buffer);
  }

  // Priority 3: M5 FVG edge
  for (const f of m5Overlays.fvgs ?? []) {
    if (direction === "long" && f.type === "bullish" && f.bottom < entry) {
      return clampStop(f.bottom - m5Buffer, "fvg", f.bottom, m5Buffer);
    }
    if (direction === "short" && f.type === "bearish" && f.top > entry) {
      return clampStop(f.top + m5Buffer, "fvg", f.top, m5Buffer);
    }
  }

  // Priority 4: pure H1 ATR fallback
  const fallback = direction === "long" ? entry - h1Atr : entry + h1Atr;
  return { stopLoss: roundTo(pair, fallback), level: fallback, buffer: h1Buffer, atr: h1Atr, source: "atr" };
}

function buildStructuralTps(
  pair: string,
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
  h1Overlays: Overlays,
  m5Overlays: Overlays
): { tps: [number, number, number]; sources: ("liquidity" | "fvg" | "orderblock" | "ratio")[] } {
  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) return { tps: [entry, entry, entry], sources: ["ratio", "ratio", "ratio"] };
  const minSpacing = risk * 0.25;
  const pool: { price: number; source: "liquidity" | "fvg" | "orderblock" }[] = [];

  // H1 pools first (bigger targets)
  for (const l of h1Overlays.liquidityZones ?? []) {
    const d = Math.abs(l.price - entry); if (d < risk) continue;
    if (direction === "long" && l.type === "buy_side" && l.price > entry) pool.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "sell_side" && l.price < entry) pool.push({ price: l.price, source: "liquidity" });
  }
  for (const f of h1Overlays.fvgs ?? []) {
    const d = direction === "long" ? f.bottom - entry : entry - f.top; if (d < risk) continue;
    if (direction === "long" && f.type === "bearish" && f.bottom > entry) pool.push({ price: f.bottom, source: "fvg" });
    if (direction === "short" && f.type === "bullish" && f.top < entry) pool.push({ price: f.top, source: "fvg" });
  }
  for (const o of h1Overlays.orderBlocks ?? []) {
    const d = direction === "long" ? o.bottom - entry : entry - o.top; if (d < risk) continue;
    if (direction === "long" && o.type === "bearish" && o.bottom > entry) pool.push({ price: o.bottom, source: "orderblock" });
    if (direction === "short" && o.type === "bullish" && o.top < entry) pool.push({ price: o.top, source: "orderblock" });
  }
  // M5 pools as finer fallbacks
  for (const l of m5Overlays.liquidityZones ?? []) {
    const d = Math.abs(l.price - entry); if (d < risk) continue;
    if (direction === "long" && l.type === "buy_side" && l.price > entry) pool.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "sell_side" && l.price < entry) pool.push({ price: l.price, source: "liquidity" });
  }

  pool.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  const chosen: { price: number; source: "liquidity" | "fvg" | "orderblock" | "ratio" }[] = [];
  const ok = (p: number) => {
    if (direction === "long" && p <= entry) return false;
    if (direction === "short" && p >= entry) return false;
    if (chosen.length === 0) return true;
    const prev = chosen[chosen.length - 1].price;
    return direction === "long" ? p >= prev + minSpacing : p <= prev - minSpacing;
  };
  for (const c of pool) {
    if (chosen.length >= 3) break;
    if (!ok(c.price)) continue;
    chosen.push({ price: roundTo(pair, c.price), source: c.source });
  }
  const sign = direction === "long" ? 1 : -1;
  while (chosen.length < 3) {
    const idx = chosen.length;
    const r = idx === 0 ? 1.5 : idx === 1 ? 2.5 : 4.0;
    let p = roundTo(pair, entry + sign * risk * r);
    if (chosen.length > 0) {
      const prev = chosen[chosen.length - 1].price;
      if ((direction === "long" && p <= prev) || (direction === "short" && p >= prev)) {
        p = roundTo(pair, direction === "long" ? prev + minSpacing : prev - minSpacing);
      }
    }
    chosen.push({ price: p, source: "ratio" });
  }
  return { tps: [chosen[0].price, chosen[1].price, chosen[2].price], sources: [chosen[0].source, chosen[1].source, chosen[2].source] };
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
  const tps = buildStructuralTps(input.pair, direction, entry, stop.stopLoss, h1Overlays, m5Overlays);
  const fib = buildFibAnchors(input.pair, direction, entry, h1Candles);
  const fallbackTp4 = entry + (direction === "long" ? 1 : -1) * Math.abs(entry - stop.stopLoss) * 4;
  const tp4 = roundTo(input.pair, fibExtensionTp4(fib, fallbackTp4));
  const riskPips = Math.round(Math.abs(entry - stop.stopLoss) / pipSize(input.pair));

  const zoneTop = block ? block.top : entry + h1Atr * 0.5;
  const zoneBottom = block ? block.bottom : entry - h1Atr * 0.5;
  const zoneFormedAt = block ? block.formedAt : Date.now() - 60_000;

  const notes: string[] = [
    `Direction: ${direction.toUpperCase()} (from ${directionSource})`,
    `Entry via ${entrySource}: ${entry}`,
    `SL from ${stop.source} at ${stop.level} (buffer ${stop.buffer}, clamped 1–3 H1 ATR)`,
    `H1 ATR: ${h1Atr.toFixed(5)} · Risk: ${riskPips} pips`,
  ];
  if (block) notes.push(`H1 OB: ${block.type} ${block.bottom}–${block.top}${block.mitigated ? " (mitigated)" : " (fresh/unmitigated)"}`);
  if (pocEntry) notes.push("Entry anchored at volume-profile POC");
  if (fvgRetest) notes.push(`FVG retest score: ${fvgRetest.score}/100`);

  const signal: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry,
    stopLoss: stop.stopLoss,
    takeProfit1: tps.tps[0],
    takeProfit2: tps.tps[1],
    takeProfit3: tps.tps[2],
    takeProfit4: tp4,
    riskPips,
    rewardPips: [1, 1.5, 2, 3],
    riskReward: ["1:1", "1:1.5", "1:2", "1:3"],
    zone: {
      type: direction === "long" ? "demand" : "supply",
      top: zoneTop, bottom: zoneBottom, strength: score,
      distanceToPrice: Math.abs(input.currentPrice - entry),
      formedAt: zoneFormedAt, source: "order-block", invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: score,
      reason: `${entrySource} entry`,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false,
      vwapAligned: false,
      orderBlockNear: !!block,
      fvgNear: !!fvgRetest,
      structureAligned: h1Structure.trend !== "neutral",
      premiumDiscountAligned: false,
      liquiditySweepAligned: entrySource === "m5-sweep-in-h1-ob",
      volumeProfileAligned: !!m5Overlays.volumeProfile,
      session: getSession().name,
      sessionFavorable: true,
    },
    volumeProfile: m5Overlays.volumeProfile,
    fvgSignal: fvgRetest,
    confidence: score >= 70 ? "HIGH" : "MEDIUM",
    score,
    setupId: `auto-${Date.now()}`,
    riskTimeframe: "5m",
    riskBasis: `H1 OB structural SL (${stop.source}, 1–3 ATR)`,
    notes,
    fibonacci: fib,
    confirmation: {
      status: score >= 70 ? "strong" : "partial",
      scoreAdjustment: 0,
      supporting: score >= 70 ? 2 : 1,
      opposing: 0, unavailable: 0, checks: [], notes: [],
    },
    institutional: {
      analysisTimeframe: "1H",
      setupTimeframe: "1H",
      entryTimeframe: "5m",
      liquidityTimeframe: "5m",
      selection,
      missedGates: [],
      structure: h1Structure,
      premiumDiscount: null,
      supplyDemand: null,
      orderBlock: block,
      volumeProfile: m5Overlays.volumeProfile,
      pocEntry,
      liquidityLevel: stop.level,
      atrBuffer: stop.buffer,
      fib,
      fvgRetest,
      slSource: stop.source,
      tpSources: tps.sources,
      entrySource,
      directionSource,
      gates: {
        institutionalOrderBlock: !!block,
        displacement: !!block,
        fvgOverlap: !!(block && block.fvgTop > block.fvgBottom),
        fvgRetest: !!fvgRetest,
        liquiditySweep: entrySource === "m5-sweep-in-h1-ob",
        freshUnmitigated: !!(block && !block.mitigated),
        structureAligned: h1Structure.trend !== "neutral",
        premiumDiscount: false,
        volumeProfile: !!m5Overlays.volumeProfile,
        pocAligned: pocEntry,
        selectedTfLiquidityStop: stop.source === "liquidity",
        limitStillReachable: Math.abs(input.currentPrice - entry) <= h1Atr * 6,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return { setup: signal, setups: [], reason: `Guaranteed ${signal.signalLabel} via ${entrySource} (direction from ${directionSource})`, notes: [] };
}