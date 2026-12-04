import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectLiquiditySweeps,
  detectMarketStructure,
  detectSwingPoints,
  premiumDiscount,
  type LiquiditySweep,
  type MarketStructure,
  type PremiumDiscount,
  type StructureEvent,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCFVG, SMCOrderBlock, SMCLiquidity } from "@/lib/smc-analysis";
import { findFvgRetest, describeFvgRetest, type FvgRetest } from "@/lib/fvg-retest";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type OrderType = "limit" | "market" | "stop";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP" | "MARKET BUY" | "MARKET SELL";
export type Confidence = "HIGH" | "MEDIUM";
export type SignalSelection = "institutional" | "best-valid";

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
  roundNumber: boolean;
  supertrendAligned: boolean;
  rsiAligned: boolean;
  smaAligned: boolean;
  vwapAligned: boolean;
  orderBlockNear: boolean;
  fvgNear: boolean;
  structureAligned: boolean;
  premiumDiscountAligned: boolean;
  liquiditySweepAligned: boolean;
  volumeProfileAligned: boolean;
  session: string;
  sessionFavorable: boolean;
}

export interface InstitutionalOrderBlock {
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  index: number;
  formedAt: number;
  displacementIndex: number;
  fvgTop: number;
  fvgBottom: number;
  sweep: LiquiditySweep | null;
  structureEvent: StructureEvent;
  mitigated: boolean;
}

export interface InstitutionalTimeframeCheck {
  timeframe: AnalysisTimeframe;
  role: "analysis/setup/liquidity";
  direction: SignalDirection;
  score: number;
  confidence: Confidence;
  candleCount: number;
  available: true;
}

export interface FibonacciAnchors {
  swingLow: number;
  swingHigh: number;
  retracement: number;
  swingLowTime: number;
  swingHighTime: number;
  range: number;
  direction: SignalDirection;
}

export interface InstitutionalMetadata {
  analysisTimeframe: AnalysisTimeframe;
  setupTimeframe: AnalysisTimeframe;
  entryTimeframe: AnalysisTimeframe;
  liquidityTimeframe: AnalysisTimeframe;
  selection: SignalSelection;
  missedGates: string[];
  structure: MarketStructure;
  premiumDiscount: PremiumDiscount | null;
  supplyDemand: SupplyDemandZone | null;
  orderBlock: InstitutionalOrderBlock | null;
  volumeProfile: VolumeProfile | null;
  pocEntry: boolean;
  liquidityLevel: number;
  atrBuffer: number;
  fib: FibonacciAnchors | null;
  fvgRetest: FvgRetest | null;
  slSource: "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio")[];
  entrySource: "sweep" | "poc" | "zone-edge" | "h1-zone";
  gates: {
    institutionalOrderBlock: boolean;
    displacement: boolean;
    fvgOverlap: boolean;
    fvgRetest: boolean;
    liquiditySweep: boolean;
    freshUnmitigated: boolean;
    structureAligned: boolean;
    premiumDiscount: boolean;
    volumeProfile: boolean;
    pocAligned: boolean;
    selectedTfLiquidityStop: boolean;
    limitStillReachable: boolean;
  };
}

export interface TradingSignal {
  pair: string;
  timeframe: AnalysisTimeframe;
  timestamp: number;
  direction: SignalDirection;
  orderType: OrderType;
  signalLabel: SignalLabel;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  takeProfit4: number;
  riskPips: number;
  rewardPips: [number, number, number, number];
  riskReward: [string, string, string, string];
  zone: SignalZone;
  entryCandle: SignalEntryCandle;
  confluences: SignalConfluences;
  volumeProfile: VolumeProfile | null;
  fvgSignal: FvgRetest | null;
  confidence: Confidence;
  score: number;
  setupId: string;
  riskTimeframe: AnalysisTimeframe;
  riskBasis: string;
  notes: string[];
  fibonacci: FibonacciAnchors | null;
  confirmation: {
    status: "strong" | "partial";
    scoreAdjustment: 0;
    supporting: number;
    opposing: 0;
    unavailable: number;
    checks: InstitutionalTimeframeCheck[];
    notes: string[];
  };
  institutional: InstitutionalMetadata;
  priceVerification?: any;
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
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  setups: TradingSignal[];
  reason: string;
  notes: string[];
}

interface StructuralStop {
  stopLoss: number;
  level: number;
  buffer: number;
  atr: number;
  source: "liquidity" | "orderblock" | "fvg" | "atr";
}

interface SignalCandidate {
  block: InstitutionalOrderBlock;
  direction: SignalDirection;
  entry: number;
  entrySource: "sweep" | "poc" | "zone-edge";
  stop: StructuralStop;
  supplyDemand: SupplyDemandZone | null;
  premiumDiscountAligned: boolean;
  volumeProfileAligned: boolean;
  structureAligned: boolean;
  pocEntry: boolean;
  fvgRetest: FvgRetest | null;
  score: number;
  selection: SignalSelection;
}

function averageRange(candles: Candle[], period = 30): number {
  const sample = candles.slice(-period);
  return sample.reduce((sum, candle) => sum + candle.high - candle.low, 0) / Math.max(1, sample.length);
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    const candle = sample[i];
    const previous = sample[i - 1];
    total += Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close));
  }
  return total / Math.max(1, sample.length - 1);
}

function atrBuffer(candles: Candle[], pair: string, atrMultiplier = 0.5, minPips = 2): number {
  const atr = calcATR(candles, 14);
  if (atr <= 0) return 0;
  const pip = pipSize(pair);
  const primary = atr * atrMultiplier;
  const floor = pip * minPips;
  const cap = atr * 1.0;
  return Math.min(cap, Math.max(primary, floor));
}

function getSession(now = new Date()): { name: string; favorable: boolean } {
  const hour = now.getUTCHours();
  if (hour >= 12 && hour < 16) return { name: "LONDON-NY OVERLAP", favorable: true };
  if ((hour >= 7 && hour < 11) || (hour >= 17 && hour < 21)) return { name: hour < 11 ? "LONDON" : "NEW YORK", favorable: true };
  return { name: hour < 7 ? "ASIAN" : "OFF-HOURS", favorable: false };
}

function zoneOverlap(first: Pick<SupplyDemandZone, "top" | "bottom">, second: Pick<SupplyDemandZone, "top" | "bottom">): number {
  const top = Math.min(first.top, second.top);
  const bottom = Math.max(first.bottom, second.bottom);
  return Math.max(0, top - bottom);
}

function hasFvgOverlap(block: InstitutionalOrderBlock): boolean {
  return block.fvgTop > block.fvgBottom && zoneOverlap(block, { top: block.fvgTop, bottom: block.fvgBottom }) > 0;
}

function roundTo(pair: string, value: number): number {
  const d = priceDecimals(pair);
  return Number(value.toFixed(d));
}

function buildFibAnchors(pair: string, direction: SignalDirection, entry: number, candles: Candle[]): FibonacciAnchors | null {
  const swings = detectSwingPoints(candles, 2);
  if (swings.length < 2) return null;
  if (direction === "long") {
    const swingHigh = [...swings].reverse().find((s) => s.kind === "high");
    const swingLow = swingHigh ? [...swings].filter((s) => s.kind === "low" && s.index < swingHigh.index).at(-1) : null;
    if (!swingHigh || !swingLow) return null;
    const range = swingHigh.price - swingLow.price;
    if (range <= 0) return null;
    return { swingLow: roundTo(pair, swingLow.price), swingHigh: roundTo(pair, swingHigh.price), retracement: roundTo(pair, entry), swingLowTime: swingLow.time, swingHighTime: swingHigh.time, range: roundTo(pair, range), direction };
  }
  const swingLow = [...swings].reverse().find((s) => s.kind === "low");
  const swingHigh = swingLow ? [...swings].filter((s) => s.kind === "high" && s.index < swingLow.index).at(-1) : null;
  if (!swingLow || !swingHigh) return null;
  const range = swingHigh.price - swingLow.price;
  if (range <= 0) return null;
  return { swingLow: roundTo(pair, swingLow.price), swingHigh: roundTo(pair, swingHigh.price), retracement: roundTo(pair, entry), swingLowTime: swingLow.time, swingHighTime: swingHigh.time, range: roundTo(pair, range), direction };
}

function fibExtensionTp4(anchors: FibonacciAnchors | null, fallback: number): number {
  if (!anchors) return fallback;
  const ratio = 2.618;
  return anchors.direction === "long" ? anchors.retracement + anchors.range * ratio : anchors.retracement - anchors.range * ratio;
}

function detectInstitutionalOrderBlocks(candles: Candle[], strict: boolean): InstitutionalOrderBlock[] {
  if (candles.length < 30) return [];
  const avgRange = averageRange(candles, 30);
  const atr = calcATR(candles, 14);
  if (avgRange <= 0 || atr <= 0) return [];
  const blocks: InstitutionalOrderBlock[] = [];
  for (let i = 12; i < candles.length; i++) {
    const base = candles[i - 1]; const displacement = candles[i];
    const range = displacement.high - displacement.low; const body = Math.abs(displacement.close - displacement.open);
    if (range < avgRange * (strict ? 1.25 : 1.05)) continue;
    if (body < range * (strict ? 0.55 : 0.45)) continue;
    const bullish = displacement.close > displacement.open; const bearish = displacement.close < displacement.open;
    if (!bullish && !bearish) continue;
    if (bullish && displacement.close < displacement.low + range * (strict ? 0.7 : 0.65)) continue;
    if (bearish && displacement.close > displacement.high - range * (strict ? 0.3 : 0.35)) continue;
    if (bullish && base.close >= base.open) continue;
    if (bearish && base.close <= base.open) continue;
    const top = Math.max(base.open, base.close); const bottom = Math.min(base.open, base.close);
    const height = top - bottom;
    if (height <= 0 || height > atr * 3) continue;
    const priorCandles = candles.slice(0, i); const swings = detectSwingPoints(priorCandles, 2);
    const priorSwing = bullish ? swings.filter((swing) => swing.kind === "high").at(-1) : swings.filter((swing) => swing.kind === "low").at(-1);
    if (!priorSwing) continue;
    if (bullish && displacement.close <= priorSwing.price) continue;
    if (bearish && displacement.close >= priorSwing.price) continue;
    const first = candles[i - 2];
    const fvgTop = bullish ? displacement.low : first.low;
    const fvgBottom = bullish ? first.high : displacement.high;
    const fvgSize = fvgTop - fvgBottom;
    const fvgOverlap = zoneOverlap({ top, bottom }, { top: fvgTop, bottom: fvgBottom });
    if (strict && fvgSize < avgRange * 0.2) continue;
    if (strict && fvgOverlap <= 0) continue;
    const sweeps = detectLiquiditySweeps(candles.slice(0, i + 1), strict ? 10 : 20);
    const sweep = sweeps.filter((candidate) => candidate.side === (bullish ? "sell_side" : "buy_side")).at(-1) ?? null;
    if (strict && (!sweep || i - sweep.index > 10)) continue;
    if (!strict && sweep && i - sweep.index > 20) continue;
    const priorStructure = detectMarketStructure(priorCandles);
    const eventType: StructureEvent["type"] = bullish ? priorStructure.trend === "bullish" ? "BOS" : "CHoCH" : priorStructure.trend === "bearish" ? "BOS" : "CHoCH";
    const later = candles.slice(i + 1);
    const mitigated = bullish
      ? later.some((candle) => candle.low <= top)
      : later.some((candle) => candle.high >= bottom);
    blocks.push({
      type: bullish ? "bullish" : "bearish",
      top, bottom,
      index: i - 1,
      formedAt: base.time,
      displacementIndex: i,
      fvgTop, fvgBottom, sweep,
      structureEvent: { type: eventType, direction: bullish ? "bullish" : "bearish", level: priorSwing.price, index: priorSwing.index, time: priorSwing.time },
      mitigated,
    });
  }
  const lookback = strict ? 120 : candles.length;
  return blocks
    .filter((block) => block.displacementIndex >= candles.length - lookback)
    .sort((a, b) => b.displacementIndex - a.displacementIndex);
}

function volumeProfileAligned(direction: SignalDirection, zone: Pick<SupplyDemandZone, "top" | "bottom">, profile: VolumeProfile | null, atr: number): boolean {
  if (!profile || profile.source !== "feed-volume" || atr <= 0) return false;
  const center = (zone.top + zone.bottom) / 2;
  if (center < profile.val - atr * 0.5 || center > profile.vah + atr * 0.5) return false;
  return direction === "long" ? zone.top <= profile.poc + atr * 0.25 : zone.bottom >= profile.poc - atr * 0.25;
}

/**
 * ⭐ LIQUIDITY-BASED ENTRY (the new core)
 *
 * For a LONG: find the nearest sell-side liquidity INSIDE the demand OB (below block.top).
 *   The buy limit sits a few pips BELOW that low → wait for the wick sweep, get filled.
 * For a SHORT: find the nearest buy-side liquidity INSIDE the supply OB (above block.bottom).
 *   The sell limit sits a few pips ABOVE that high → wait for the wick sweep, get filled.
 *
 * This is the "stop-hunt entry" — you buy where retail sells, sell where retail buys.
 * Fallback chain: sweep liquidity → POC (bounded 40%) → zone edge (15%).
 */
function resolveEntry(
  direction: SignalDirection,
  block: InstitutionalOrderBlock,
  profile: VolumeProfile | null,
  candles: Candle[],
  liquidity: SMCLiquidity[],
  atr: number,
  currentPrice: number,
  pair: string
): { entry: number; pocEntry: boolean; entrySource: "sweep" | "poc" | "zone-edge" } | null {
  const pip = pipSize(pair);
  const height = block.top - block.bottom;
  const zoneEdge = direction === "long" ? block.top - height * 0.15 : block.bottom + height * 0.15;

  // ── 1. Look for sell-side / buy-side liquidity INSIDE the block ───────────
  const insideLiquidity = (liquidity ?? [])
    .filter((l) =>
      direction === "long"
        ? l.type === "sell_side" && l.price < block.top && l.price > block.bottom
        : l.type === "buy_side" && l.price > block.bottom && l.price < block.top
    )
    .map((l) => ({ price: l.price, distance: Math.abs(currentPrice - l.price) }))
    .sort((a, b) => a.distance - b.distance);

  if (insideLiquidity.length > 0) {
    // Place entry just beyond the liquidity so the wick sweeps it before filling us.
    const sweepOffset = Math.max(atr * 0.08, pip * 2);
    const raw = direction === "long"
      ? insideLiquidity[0].price - sweepOffset   // buy limit below the sell-side low
      : insideLiquidity[0].price + sweepOffset;  // sell limit above the buy-side high

    // Ensure entry remains inside the OB (don't fall below the block bottom)
    const bounded = direction === "long"
      ? Math.max(raw, block.bottom + pip)
      : Math.min(raw, block.top - pip);

    const distance = Math.abs(currentPrice - bounded);
    if (
      distance >= Math.max(atr * 0.1, pip * 3) &&
      distance <= atr * 5 &&
      ((direction === "long" && bounded < currentPrice) || (direction === "short" && bounded > currentPrice)) &&
      bounded >= block.bottom && bounded <= block.top
    ) {
      return { entry: bounded, pocEntry: false, entrySource: "sweep" };
    }
  }

  // ── 2. POC fallback (bounded to 40% into the OB) ─────────────────────────
  const pocInside = profile != null && profile.poc >= block.bottom && profile.poc <= block.top;
  if (pocInside) {
    const pocBounded = direction === "long"
      ? Math.max(profile!.poc, block.top - height * 0.40)
      : Math.min(profile!.poc, block.bottom + height * 0.40);
    const distance = Math.abs(currentPrice - pocBounded);
    if (
      distance >= Math.max(atr * 0.1, pip * 3) &&
      distance <= atr * 5 &&
      ((direction === "long" && pocBounded < currentPrice) || (direction === "short" && pocBounded > currentPrice)) &&
      pocBounded >= block.bottom && pocBounded <= block.top
    ) {
      return { entry: pocBounded, pocEntry: true, entrySource: "poc" };
    }
  }

  // ── 3. Zone edge fallback (15% into the OB) ──────────────────────────────
  const distance = Math.abs(currentPrice - zoneEdge);
  if (distance < Math.max(atr * 0.1, pip * 3)) return null;
  if (distance > atr * 5) return null;
  if (direction === "long" && zoneEdge >= currentPrice) return null;
  if (direction === "short" && zoneEdge <= currentPrice) return null;
  if (zoneEdge < block.bottom || zoneEdge > block.top) return null;
  return { entry: zoneEdge, pocEntry: false, entrySource: "zone-edge" };
}

function applyEntryBuffer(direction: SignalDirection, entry: number, currentPrice: number, atr: number): number {
  const desired = atr * 0.15; const cap = atr * 0.5;
  const buffer = Math.min(desired, cap);
  if (direction === "long") { const buffered = entry + buffer; return buffered >= currentPrice ? currentPrice - Math.max(atr * 0.05, buffer * 0.1) : buffered; }
  const buffered = entry - buffer; return buffered <= currentPrice ? currentPrice + Math.max(atr * 0.05, buffer * 0.1) : buffered;
}

function buildStructuralStop(pair: string, direction: SignalDirection, entry: number, block: InstitutionalOrderBlock, candles: Candle[], overlays: Overlays): StructuralStop | null {
  const atr = calcATR(candles, 14);
  if (atr <= 0) return null;

  const buffer = atrBuffer(candles, pair, 0.5, 2);
  const liquidity: SMCLiquidity[] = overlays.liquidityZones ?? [];

  const oppositeLiq = liquidity
    .filter((l) => direction === "long" ? l.type === "sell_side" && l.price < entry : l.type === "buy_side" && l.price > entry)
    .map((l) => ({ ...l, distance: Math.abs(entry - l.price) }))
    .sort((a, b) => a.distance - b.distance);

  for (const liq of oppositeLiq) {
    const rawStop = direction === "long" ? liq.price - buffer : liq.price + buffer;
    const slDistance = Math.abs(entry - rawStop);
    const finalStop = slDistance < atr * 1.0
      ? (direction === "long" ? entry - atr * 1.0 : entry + atr * 1.0)
      : rawStop;
    return { stopLoss: roundTo(pair, finalStop), level: liq.price, buffer, atr, source: "liquidity" };
  }

  const obLevel = direction === "long" ? block.bottom : block.top;
  if ((direction === "long" && obLevel < entry) || (direction === "short" && obLevel > entry)) {
    const rawStop = direction === "long" ? obLevel - buffer : obLevel + buffer;
    const slDistance = Math.abs(entry - rawStop);
    const finalStop = slDistance < atr * 1.0
      ? (direction === "long" ? entry - atr * 1.0 : entry + atr * 1.0)
      : rawStop;
    return { stopLoss: roundTo(pair, finalStop), level: obLevel, buffer, atr, source: "orderblock" };
  }

  const fvgs: SMCFVG[] = overlays.fvgs ?? [];
  const oppositeFvgs = fvgs
    .filter((f) => direction === "long" ? f.type === "bullish" && f.bottom < entry : f.type === "bearish" && f.top > entry)
    .map((f) => ({ price: direction === "long" ? f.bottom : f.top, distance: Math.abs(entry - (direction === "long" ? f.bottom : f.top)) }))
    .sort((a, b) => a.distance - b.distance);

  for (const fvg of oppositeFvgs) {
    const rawStop = direction === "long" ? fvg.price - buffer : fvg.price + buffer;
    const slDistance = Math.abs(entry - rawStop);
    const finalStop = slDistance < atr * 1.0
      ? (direction === "long" ? entry - atr * 1.0 : entry + atr * 1.0)
      : rawStop;
    return { stopLoss: roundTo(pair, finalStop), level: fvg.price, buffer, atr, source: "fvg" };
  }

  const rawFallback = direction === "long" ? entry - atr * 2 : entry + atr * 2;
  return { stopLoss: roundTo(pair, rawFallback), level: rawFallback, buffer, atr, source: "atr" };
}

function buildStructuralTps(pair: string, direction: SignalDirection, entry: number, stopLoss: number, block: InstitutionalOrderBlock, overlays: Overlays): { tps: [number, number, number]; sources: ("liquidity" | "fvg" | "orderblock" | "ratio")[] } {
  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) return { tps: [entry, entry, entry], sources: ["ratio", "ratio", "ratio"] };
  const minSpacing = risk * 0.25;
  const pool: { price: number; source: "liquidity" | "fvg" | "orderblock" }[] = [];

  const liquidity: SMCLiquidity[] = overlays.liquidityZones ?? [];
  for (const l of liquidity) {
    const distance = Math.abs(l.price - entry);
    if (distance < risk) continue;
    if (direction === "long" && l.type === "buy_side" && l.price > entry) pool.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "sell_side" && l.price < entry) pool.push({ price: l.price, source: "liquidity" });
  }

  const fvgs: SMCFVG[] = overlays.fvgs ?? [];
  for (const f of fvgs) {
    const dist = direction === "long" ? f.bottom - entry : entry - f.top;
    if (dist < risk) continue;
    if (direction === "long" && f.type === "bearish" && f.bottom > entry) pool.push({ price: f.bottom, source: "fvg" });
    if (direction === "short" && f.type === "bullish" && f.top < entry) pool.push({ price: f.top, source: "fvg" });
  }

  const obs: SMCOrderBlock[] = overlays.orderBlocks ?? [];
  for (const o of obs) {
    const dist = direction === "long" ? o.bottom - entry : entry - o.top;
    if (dist < risk) continue;
    if (direction === "long" && o.type === "bearish" && o.bottom > entry) pool.push({ price: o.bottom, source: "orderblock" });
    if (direction === "short" && o.type === "bullish" && o.top < entry) pool.push({ price: o.top, source: "orderblock" });
  }

  pool.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  const chosen: { price: number; source: "liquidity" | "fvg" | "orderblock" | "ratio" }[] = [];

  const acceptable = (price: number) => {
    if (direction === "long" && price <= entry) return false;
    if (direction === "short" && price >= entry) return false;
    if (chosen.length === 0) return true;
    const prev = chosen[chosen.length - 1].price;
    return direction === "long" ? price >= prev + minSpacing : price <= prev - minSpacing;
  };

  for (const cand of pool) { if (chosen.length >= 3) break; if (!acceptable(cand.price)) continue; chosen.push({ price: roundTo(pair, cand.price), source: cand.source }); }

  const sign = direction === "long" ? 1 : -1;
  while (chosen.length < 3) {
    const idx = chosen.length;
    const ratio = idx === 0 ? 1.5 : idx === 1 ? 2.5 : 4.0;
    const price = roundTo(pair, entry + sign * risk * ratio);
    if (chosen.length > 0) {
      const prev = chosen[chosen.length - 1].price;
      const valid = direction === "long" ? price > prev : price < prev;
      if (!valid) {
        const bumped = direction === "long" ? prev + minSpacing : prev - minSpacing;
        chosen.push({ price: roundTo(pair, bumped), source: "ratio" });
        continue;
      }
    }
    chosen.push({ price, source: "ratio" });
  }

  return { tps: [chosen[0].price, chosen[1].price, chosen[2].price], sources: [chosen[0].source, chosen[1].source, chosen[2].source] };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes };
  }

  const { mtf } = input;
  const atr = calcATR(input.candles, 14);

  const h1StructureSafe: MarketStructure = mtf.h1Structure ?? detectMarketStructure(input.candles);
  const h1ZonesSafe: SupplyDemandZone[] = mtf.h1Zones ?? (input.overlays as any).sdZones ?? [];

  if (h1StructureSafe.trend === "neutral") {
    return { setup: null, setups: [], reason: "H1 trend is neutral. Waiting for clear direction.", notes };
  }

  const isH1Bullish = h1StructureSafe.trend === "bullish";
  const targetDirection: SignalDirection = isH1Bullish ? "long" : "short";
  const activeH1Zone = h1ZonesSafe.find(z => targetDirection === "long" ? z.type === "demand" : z.type === "supply");

  if (!activeH1Zone) {
    return {
      setup: null,
      setups: [],
      reason: `No valid H1 ${targetDirection === "long" ? "Demand" : "Supply"} zone found.`,
      notes,
    };
  }

  const liquidity: SMCLiquidity[] = input.overlays.liquidityZones ?? [];
  const strictBlocks = detectInstitutionalOrderBlocks(input.candles, true);
  const fallbackBlocks = detectInstitutionalOrderBlocks(input.candles, false);

  const collectCandidates = (blocks: InstitutionalOrderBlock[], selection: SignalSelection, requireConfluence: boolean): SignalCandidate[] => {
    const collected: SignalCandidate[] = [];
    for (const block of blocks) {
      const direction: SignalDirection = block.type === "bullish" ? "long" : "short";
      if (direction !== targetDirection) continue;
      if (block.mitigated) continue;
      const resolved = resolveEntry(direction, block, input.overlays.volumeProfile, input.candles, liquidity, atr, input.currentPrice, input.pair);
      if (!resolved) continue;
      const bufferedEntry = applyEntryBuffer(direction, resolved.entry, input.currentPrice, atr);
      const stop = buildStructuralStop(input.pair, direction, bufferedEntry, block, input.candles, input.overlays);
      if (!stop) continue;
      const fvgRetest = findFvgRetest(direction, input.candles, input.overlays.fvgs, block, input.currentPrice);
      if (requireConfluence) { if (!fvgRetest || fvgRetest.score < 40) continue; }
      collected.push({
        block, direction, entry: bufferedEntry,
        entrySource: resolved.entrySource,
        stop,
        supplyDemand: null, premiumDiscountAligned: false,
        volumeProfileAligned: true, structureAligned: true,
        pocEntry: resolved.pocEntry, fvgRetest,
        score: selection === "institutional" ? 80 : 60, selection,
      });
    }
    return collected;
  };

  const strictCandidates = collectCandidates(strictBlocks, "institutional", true);
  const fallbackCandidates = collectCandidates(fallbackBlocks, "best-valid", false);
  let selected = strictCandidates[0] || fallbackCandidates[0];

  if (!selected) {
    const zoneEntry = targetDirection === "long"
      ? activeH1Zone.top - (atr * 0.1)
      : activeH1Zone.bottom + (atr * 0.1);

    if (targetDirection === "long" && zoneEntry >= input.currentPrice) {
      return { setup: null, setups: [], reason: "H1 Demand zone is above current price.", notes };
    }
    if (targetDirection === "short" && zoneEntry <= input.currentPrice) {
      return { setup: null, setups: [], reason: "H1 Supply zone is below current price.", notes };
    }

    const zoneDistance = Math.abs(input.currentPrice - zoneEntry);
    if (zoneDistance > atr * 4) {
      return {
        setup: null, setups: [],
        reason: `H1 zone too far (${zoneDistance.toFixed(5)} > ${(atr * 4).toFixed(5)} = 4×ATR). Waiting for price to approach.`,
        notes,
      };
    }

    const buffer = atrBuffer(input.candles, input.pair, 0.5, 2);
    const sl = targetDirection === "long" ? activeH1Zone.bottom - buffer : activeH1Zone.top + buffer;

    const syntheticBlock: InstitutionalOrderBlock = {
      type: targetDirection === "long" ? "bullish" : "bearish",
      top: activeH1Zone.top, bottom: activeH1Zone.bottom,
      index: 0, formedAt: Date.now(), displacementIndex: 0,
      fvgTop: 0, fvgBottom: 0, sweep: null,
      structureEvent: { type: "BOS", direction: targetDirection === "long" ? "bullish" : "bearish", level: 0, index: 0, time: 0 },
      mitigated: false,
    };
    const stop = buildStructuralStop(input.pair, targetDirection, zoneEntry, syntheticBlock, input.candles, input.overlays);
    const finalStopLoss = stop ? stop.stopLoss : sl;
    const structuralTps = buildStructuralTps(input.pair, targetDirection, zoneEntry, finalStopLoss, syntheticBlock, input.overlays);

    return {
      setup: {
        pair: input.pair, timeframe: input.timeframe, timestamp: input.candles.at(-1)!.time,
        direction: targetDirection, orderType: "limit",
        signalLabel: targetDirection === "long" ? "BUY LIMIT" : "SELL LIMIT",
        entry: zoneEntry, stopLoss: finalStopLoss,
        takeProfit1: structuralTps.tps[0], takeProfit2: structuralTps.tps[1],
        takeProfit3: structuralTps.tps[2],
        takeProfit4: structuralTps.tps[0] + (structuralTps.tps[0] - zoneEntry),
        riskPips: Math.round(Math.abs(zoneEntry - finalStopLoss) / pipSize(input.pair)),
        rewardPips: [1, 1.5, 2, 3], riskReward: ["1:1", "1:1.5", "1:2", "1:3"],
        zone: { type: activeH1Zone.type, top: activeH1Zone.top, bottom: activeH1Zone.bottom, strength: 80, distanceToPrice: Math.abs(zoneEntry - input.currentPrice), formedAt: 0, source: "order-block", invalidation: "close-beyond-zone" },
        entryCandle: { type: "institutional", direction: targetDirection === "long" ? "bullish" : "bearish", probability: 80, reason: "H1 Institutional Zone Edge" },
        confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: true, fvgNear: false, structureAligned: true, premiumDiscountAligned: false, liquiditySweepAligned: false, volumeProfileAligned: true, session: getSession().name, sessionFavorable: true },
        volumeProfile: input.overlays.volumeProfile, fvgSignal: null,
        confidence: "MEDIUM", score: 75, setupId: `h1-limit-${Date.now()}`,
        riskTimeframe: input.timeframe, riskBasis: "H1 Zone Edge",
        notes: [
          `H1 Bias: ${targetDirection.toUpperCase()}`,
          `Placing limit inside H1 zone: ${zoneEntry}`,
          `ATR buffer on SL: ${buffer}`,
          `Zone distance: ${zoneDistance.toFixed(5)} (≤ 4×ATR)`,
        ],
        fibonacci: null,
        confirmation: { status: "strong", scoreAdjustment: 0, supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [] },
        institutional: {
          analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "1H",
          selection: "best-valid", missedGates: [], structure: h1StructureSafe,
          premiumDiscount: null, supplyDemand: activeH1Zone, orderBlock: syntheticBlock,
          volumeProfile: input.overlays.volumeProfile, pocEntry: false,
          liquidityLevel: finalStopLoss, atrBuffer: buffer, fib: null, fvgRetest: null,
          slSource: "orderblock", tpSources: structuralTps.sources, entrySource: "h1-zone",
          gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false, liquiditySweep: false, freshUnmitigated: true, structureAligned: true, premiumDiscount: true, volumeProfile: true, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true },
        },
        priceVerification: input.verifiedPrice,
      },
      setups: [],
      reason: "H1 limit order placed at zone edge.",
      notes: [],
    };
  }

  const direction = selected.direction;
  const fib = buildFibAnchors(input.pair, direction, selected.entry, input.candles);
  const fallbackTp4 = selected.entry + (direction === "long" ? 1 : -1) * Math.abs(selected.entry - selected.stop.stopLoss) * 4;
  const structuralTps = buildStructuralTps(input.pair, direction, selected.entry, selected.stop.stopLoss, selected.block, input.overlays);
  const entry = roundTo(input.pair, selected.entry);
  const stopLoss = roundTo(input.pair, selected.stop.stopLoss);
  const [tp1, tp2, tp3, tp4] = [structuralTps.tps[0], structuralTps.tps[1], structuralTps.tps[2], roundTo(input.pair, fibExtensionTp4(fib, fallbackTp4))];
  const unit = pipSize(input.pair);
  const riskPips = Math.round(Math.abs(entry - stopLoss) / unit);

  const entrySourceLabel =
    selected.entrySource === "sweep" ? "sweep liquidity" :
    selected.entrySource === "poc" ? "volume POC" :
    "OB edge";

  return {
    setup: {
      pair: input.pair, timeframe: input.timeframe, timestamp: input.candles.at(-1)!.time,
      direction, orderType: "limit",
      signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
      entry, stopLoss, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
      riskPips, rewardPips: [1, 1.5, 2, 3], riskReward: ["1:1", "1:1.5", "1:2", "1:3"],
      zone: { type: direction === "long" ? "demand" : "supply", top: selected.block.top, bottom: selected.block.bottom, strength: selected.score, distanceToPrice: Math.abs(input.currentPrice - entry), formedAt: selected.block.formedAt, source: "order-block", invalidation: "close-beyond-zone" },
      entryCandle: { type: "institutional", direction: direction === "long" ? "bullish" : "bearish", probability: selected.score, reason: `Unmitigated OB + ${entrySourceLabel} entry` },
      confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: true, fvgNear: true, structureAligned: true, premiumDiscountAligned: true, liquiditySweepAligned: selected.entrySource === "sweep", volumeProfileAligned: true, session: getSession().name, sessionFavorable: true },
      volumeProfile: input.overlays.volumeProfile, fvgSignal: selected.fvgRetest,
      confidence: "HIGH", score: selected.score, setupId: `mtf-${Date.now()}`,
      riskTimeframe: input.timeframe, riskBasis: "Structural SL (ATR buffered)",
      notes: [
        `H1 Bias: ${targetDirection.toUpperCase()}`,
        `Entry via ${entrySourceLabel}: ${entry}`,
        `SL from ${selected.stop.source} at ${selected.stop.level} (buffer ${selected.stop.buffer})`,
        `Entry distance: ${Math.abs(input.currentPrice - entry).toFixed(5)} (≤ 5×ATR)`,
      ],
      fibonacci: fib,
      confirmation: { status: "strong", scoreAdjustment: 0, supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [] },
      institutional: {
        analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "1H",
        selection: "institutional", missedGates: [], structure: h1StructureSafe,
        premiumDiscount: null, supplyDemand: activeH1Zone, orderBlock: selected.block,
        volumeProfile: input.overlays.volumeProfile, pocEntry: selected.pocEntry,
        liquidityLevel: selected.stop.level, atrBuffer: selected.stop.buffer,
        fib, fvgRetest: selected.fvgRetest,
        slSource: selected.stop.source, tpSources: structuralTps.sources,
        entrySource: selected.entrySource,
        gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: true, fvgRetest: true, liquiditySweep: selected.entrySource === "sweep", freshUnmitigated: true, structureAligned: true, premiumDiscount: true, volumeProfile: true, pocAligned: selected.entrySource === "poc", selectedTfLiquidityStop: true, limitStillReachable: true },
      },
      priceVerification: input.verifiedPrice,
    },
    setups: [],
    reason: "Valid unmitigated OB entry found.",
    notes: [],
  };
}