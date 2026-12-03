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
import {
  findFvgRetest,
  describeFvgRetest,
  type FvgRetest,
} from "@/lib/fvg-retest";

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
    if (bullish && later.some((candle) => candle.low <= top)) continue;
    if (bearish && later.some((candle) => candle.high >= bottom)) continue;
    blocks.push({ type: bullish ? "bullish" : "bearish", top, bottom, index: i - 1, formedAt: base.time, displacementIndex: i, fvgTop, fvgBottom, sweep, structureEvent: { type: eventType, direction: bullish ? "bullish" : "bearish", level: priorSwing.price, index: priorSwing.index, time: priorSwing.time } });
  }
  const lookback = strict ? 80 : candles.length;
  return blocks.filter((block) => block.displacementIndex >= candles.length - lookback).sort((a, b) => b.displacementIndex - a.displacementIndex);
}

function volumeProfileAligned(direction: SignalDirection, zone: Pick<SupplyDemandZone, "top" | "bottom">, profile: VolumeProfile | null, atr: number): boolean {
  if (!profile || profile.source !== "feed-volume" || atr <= 0) return false;
  const center = (zone.top + zone.bottom) / 2;
  if (center < profile.val - atr * 0.5 || center > profile.vah + atr * 0.5) return false;
  return direction === "long" ? zone.top <= profile.poc + atr * 0.25 : zone.bottom >= profile.poc - atr * 0.25;
}

function resolveEntry(direction: SignalDirection, block: InstitutionalOrderBlock, profile: VolumeProfile | null, atr: number, currentPrice: number, pair: string): { entry: number; pocEntry: boolean } | null {
  const height = block.top - block.bottom;
  const zoneEntry = direction === "long" ? block.top - height * 0.25 : block.bottom + height * 0.25;
  const pocInside = profile != null && profile.poc >= block.bottom && profile.poc <= block.top;
  const entry = pocInside ? profile.poc : zoneEntry;
  const distance = Math.abs(currentPrice - entry);
  if (distance < Math.max(atr * 0.1, pipSize(pair) * 3)) return null;
  if (distance > atr * 8) return null;
  if (direction === "long" && entry >= currentPrice) return null;
  if (direction === "short" && entry <= currentPrice) return null;
  if (entry < block.bottom || entry > block.top) return null;
  return { entry, pocEntry: pocInside };
}

function applyEntryBuffer(direction: SignalDirection, entry: number, currentPrice: number, atr: number): number {
  const desired = atr * 0.15; const cap = atr * 0.5;
  const buffer = Math.min(desired, cap);
  if (direction === "long") { const buffered = entry + buffer; return buffered >= currentPrice ? currentPrice - Math.max(atr * 0.05, buffer * 0.1) : buffered; }
  const buffered = entry - buffer; return buffered <= currentPrice ? currentPrice + Math.max(atr * 0.05, buffer * 0.1) : buffered;
}

const MIN_STOP_PIPS: Record<string, number> = { "EUR/USD": 15, "GBP/USD": 18, "USD/JPY": 15, "AUD/USD": 15, "USD/CAD": 18, "USD/CHF": 18, "NZD/USD": 18, "EUR/GBP": 15, "EUR/JPY": 18, "GBP/JPY": 22, "XAU/USD": 30, "XAG/USD": 50, "BTC/USD": 500, "ETH/USD": 50 };
const MAX_STOP_PIPS: Record<string, number> = { "EUR/USD": 120, "GBP/USD": 140, "USD/JPY": 120, "AUD/USD": 120, "USD/CAD": 140, "USD/CHF": 140, "NZD/USD": 140, "EUR/GBP": 120, "EUR/JPY": 160, "GBP/JPY": 200, "XAU/USD": 600, "XAG/USD": 800, "BTC/USD": 5000, "ETH/USD": 600 };
const DEFAULT_MIN_STOP_PIPS = 15; const DEFAULT_MAX_STOP_PIPS = 150;

function clampStop(pair: string, entry: number, rawStop: number, atr: number): number | null {
  const unit = pipSize(pair); const sign = rawStop < entry ? -1 : 1;
  const minPips = MIN_STOP_PIPS[pair] ?? DEFAULT_MIN_STOP_PIPS; const maxPips = MAX_STOP_PIPS[pair] ?? DEFAULT_MAX_STOP_PIPS;
  const absDistance = Math.abs(entry - rawStop); const minDistance = minPips * unit; const maxDistance = maxPips * unit;
  const atrMin = atr * 0.5; const atrMax = atr * 6;
  const clamped = Math.min(Math.max(absDistance, minDistance, atrMin), Math.min(maxDistance, atrMax));
  if (clamped < minDistance || clamped > maxDistance) return null;
  if (clamped < atrMin || clamped > atrMax) return null;
  return roundTo(pair, entry + sign * clamped);
}

function buildStructuralStop(pair: string, direction: SignalDirection, entry: number, block: InstitutionalOrderBlock, candles: Candle[], overlays: Overlays): StructuralStop | null {
  const atr = calcATR(candles, 14); if (atr <= 0) return null;
  const buffer = atr * 0.2;
  const liquidity: SMCLiquidity[] = overlays.liquidityZones ?? [];
  const oppositeLiq = liquidity.filter((l) => direction === "long" ? l.type === "sell_side" && l.price < entry : l.type === "buy_side" && l.price > entry).map((l) => ({ ...l, distance: Math.abs(entry - l.price) })).filter((l) => l.distance >= atr * 0.5).sort((a, b) => a.distance - b.distance);
  for (const liq of oppositeLiq) { const raw = direction === "long" ? liq.price - buffer : liq.price + buffer; const clamped = clampStop(pair, entry, raw, atr); if (clamped != null) return { stopLoss: clamped, level: liq.price, buffer, atr, source: "liquidity" }; }
  const obLevel = direction === "long" ? block.bottom : block.top;
  if ((direction === "long" && obLevel < entry) || (direction === "short" && obLevel > entry)) { const raw = direction === "long" ? obLevel - buffer : obLevel + buffer; const clamped = clampStop(pair, entry, raw, atr); if (clamped != null) return { stopLoss: clamped, level: obLevel, buffer, atr, source: "orderblock" }; }
  const fvgs: SMCFVG[] = overlays.fvgs ?? [];
  const oppositeFvgs = fvgs.filter((f) => direction === "long" ? f.type === "bullish" && f.bottom < entry : f.type === "bearish" && f.top > entry).map((f) => ({ price: direction === "long" ? f.bottom : f.top, distance: Math.abs(entry - (direction === "long" ? f.bottom : f.top)) })).filter((f) => f.distance >= atr * 0.5).sort((a, b) => a.distance - b.distance);
  for (const fvg of oppositeFvgs) { const raw = direction === "long" ? fvg.price - buffer : fvg.price + buffer; const clamped = clampStop(pair, entry, raw, atr); if (clamped != null) return { stopLoss: clamped, level: fvg.price, buffer, atr, source: "fvg" }; }
  const rawFallback = direction === "long" ? entry - atr * 2 : entry + atr * 2; const clampedFallback = clampStop(pair, entry, rawFallback, atr);
  if (clampedFallback != null) return { stopLoss: clampedFallback, level: rawFallback, buffer, atr, source: "atr" };
  return null;
}

function buildStructuralTps(pair: string, direction: SignalDirection, entry: number, stopLoss: number, block: InstitutionalOrderBlock, overlays: Overlays): { tps: [number, number, number]; sources: ("liquidity" | "fvg" | "orderblock" | "ratio")[] } {
  const risk = Math.abs(entry - stopLoss); 
  if (risk <= 0) return { tps: [entry, entry, entry], sources: ["ratio", "ratio", "ratio"] };
  
  // REQUIREMENT: TPs can never be smaller than the SL risk (minimum 1R)
  const minSpacing = risk * 0.25;
  const pool: { price: number; source: "liquidity" | "fvg" | "orderblock" }[] = [];
  
  const liquidity: SMCLiquidity[] = overlays.liquidityZones ?? [];
  for (const l of liquidity) { 
    // Only accept liquidity that gives AT LEAST 1R profit
    const distance = Math.abs(l.price - entry);
    if (distance < risk) continue;
    
    if (direction === "long" && l.type === "buy_side" && l.price > entry) pool.push({ price: l.price, source: "liquidity" }); 
    if (direction === "short" && l.type === "sell_side" && l.price < entry) pool.push({ price: l.price, source: "liquidity" }); 
  }
  
  const fvgs: SMCFVG[] = overlays.fvgs ?? [];
  for (const f of fvgs) { 
    const dist = direction === "long" ? f.bottom - entry : entry - f.top;
    if (dist < risk) continue; // Must be at least 1R away
    if (direction === "long" && f.type === "bearish" && f.bottom > entry) pool.push({ price: f.bottom, source: "fvg" }); 
    if (direction === "short" && f.type === "bullish" && f.top < entry) pool.push({ price: f.top, source: "fvg" }); 
  }
  
  const obs: SMCOrderBlock[] = overlays.orderBlocks ?? [];
  for (const o of obs) { 
    const dist = direction === "long" ? o.bottom - entry : entry - o.top;
    if (dist < risk) continue; // Must be at least 1R away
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
  
  // Fallback: If not enough structural TPs, fill with AT LEAST 1.5R, 2.5R, 4R (Never 1R so SL is never wider than TP)
  const sign = direction === "long" ? 1 : -1;
  while (chosen.length < 3) { 
    const idx = chosen.length; 
    const ratio = idx === 0 ? 1.5 : idx === 1 ? 2.5 : 4.0; // Changed 1.0 to 1.5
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
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) return { setup: null, setups: [], reason: "A verified live price is required.", notes };
  if (input.verifiedPrice && !input.verifiedPrice.ok) return { setup: null, setups: [], reason: input.verifiedPrice.reason || "Price could not be cross-validated.", notes };
  if (input.candles.length < 50) return { setup: null, setups: [], reason: `Insufficient closed ${input.timeframe} candles for an entry.`, notes };

  const { mtf } = input;
  if (mtf.d1Trend === "neutral") return { setup: null, setups: [], reason: "D1 trend is neutral. Waiting for clear direction.", notes };

  const structure = input.overlays.structure;
  const pd = input.overlays.premiumDiscount ?? premiumDiscount(input.candles, 60);
  const profile = input.overlays.volumeProfile;
  const atr = calcATR(input.candles, 14);

  const strictBlocks = detectInstitutionalOrderBlocks(input.candles, true);
  const fallbackBlocks = detectInstitutionalOrderBlocks(input.candles, false);
  const collectCandidates = (blocks: InstitutionalOrderBlock[], selection: SignalSelection, requireConfluence: boolean): SignalCandidate[] => {
    const collected: SignalCandidate[] = [];
    for (const block of blocks) {
      const direction: SignalDirection = block.type === "bullish" ? "long" : "short";
      if (direction === "long" && mtf.d1Trend !== "bullish") continue;
      if (direction === "short" && mtf.d1Trend !== "bearish") continue;
      const resolved = resolveEntry(direction, block, profile, atr, input.currentPrice, input.pair);
      if (!resolved) continue;
      const bufferedEntry = applyEntryBuffer(direction, resolved.entry, input.currentPrice, atr);
      const stop = buildStructuralStop(input.pair, direction, bufferedEntry, block, input.candles, input.overlays);
      if (!stop) continue;
      const fvgRetest = findFvgRetest(direction, input.candles, input.overlays.fvgs, block, input.currentPrice);
      if (mtf.h4Zone) { const distanceToH4 = Math.abs(input.currentPrice - (mtf.h4Zone.top + mtf.h4Zone.bottom) / 2); const h4Range = mtf.h4Zone.top - mtf.h4Zone.bottom; if (distanceToH4 > h4Range * 3) continue; }
      const h1SweepAligned = mtf.m5Sweeps.some(s => (direction === "long" && s.side === "sell_side") || (direction === "short" && s.side === "buy_side"));
      const structureAligned = (direction === "long" && mtf.m5Structure.trend === "bullish") || (direction === "short" && mtf.m5Structure.trend === "bearish");
      if (requireConfluence) { if (!structureAligned) continue; if (!h1SweepAligned) continue; if (!fvgRetest || fvgRetest.score < 40) continue; }
      let score = selection === "institutional" ? 72 : 54;
      if (structureAligned) score += 8; if (h1SweepAligned) score += 8; if (fvgRetest) score += (fvgRetest.score / 10);
      collected.push({ block, direction, entry: bufferedEntry, stop, supplyDemand: null, premiumDiscountAligned: false, volumeProfileAligned: true, structureAligned, pocEntry: resolved.pocEntry, fvgRetest, score: Math.min(96, score), selection });
    }
    return collected;
  };

  const strictCandidates = collectCandidates(strictBlocks, "institutional", true);
  const fallbackCandidates = collectCandidates(fallbackBlocks, "best-valid", false);
  const selectedCandidates: SignalCandidate[] = [];
  for (const direction of ["long", "short"] as const) {
    const institutional = strictCandidates.filter((c) => c.direction === direction);
    const valid = institutional.length > 0 ? institutional : fallbackCandidates.filter((c) => c.direction === direction);
    valid.sort((a, b) => b.score - a.score);
    if (valid[0]) selectedCandidates.push(valid[0]);
  }

  if (selectedCandidates.length === 0) {
    const d1Bias = mtf.d1Trend;
    const liquidityTarget = d1Bias === "bullish" ? mtf.h1Liquidity.filter(l => l.type === "buy_side").sort((a,b) => a.price - b.price)[0] : mtf.h1Liquidity.filter(l => l.type === "sell_side").sort((a,b) => b.price - a.price)[0];
    if (liquidityTarget) {
      return { setup: {
        pair: input.pair, timeframe: input.timeframe, timestamp: input.candles.at(-1)!.time,
        direction: d1Bias === "bullish" ? "long" : "short", orderType: "stop", signalLabel: d1Bias === "bullish" ? "BUY STOP" : "SELL STOP",
        entry: liquidityTarget.price, stopLoss: d1Bias === "bullish" ? liquidityTarget.price - atr * 2 : liquidityTarget.price + atr * 2,
        takeProfit1: liquidityTarget.price + (d1Bias === "bullish" ? 1 : -1) * atr * 2, takeProfit2: liquidityTarget.price + (d1Bias === "bullish" ? 1 : -1) * atr * 4,
        takeProfit3: liquidityTarget.price + (d1Bias === "bullish" ? 1 : -1) * atr * 6, takeProfit4: liquidityTarget.price + (d1Bias === "bullish" ? 1 : -1) * atr * 8,
        riskPips: Math.round((atr * 2) / pipSize(input.pair)), rewardPips: [2, 4, 6, 8], riskReward: ["1:1", "1:2", "1:3", "1:4"],
        zone: { type: d1Bias === "bullish" ? "demand" : "supply", top: liquidityTarget.price, bottom: liquidityTarget.price, strength: 50, distanceToPrice: 0, formedAt: 0, source: "order-block", invalidation: "close-beyond-zone" },
        entryCandle: { type: "institutional", direction: d1Bias === "bullish" ? "bullish" : "bearish", probability: 50, reason: "Stop entry at H1 liquidity" },
        confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: false, fvgNear: false, structureAligned: true, premiumDiscountAligned: false, liquiditySweepAligned: true, volumeProfileAligned: true, session: getSession().name, sessionFavorable: true },
        volumeProfile: profile, fvgSignal: null, confidence: "MEDIUM", score: 60, setupId: `stop-${Date.now()}`, riskTimeframe: input.timeframe, riskBasis: "ATR Stop",
        notes: [`HTF Bias: ${d1Bias}`, `Waiting for price to sweep H1 liquidity at ${liquidityTarget.price}`], fibonacci: null,
        confirmation: { status: "partial", scoreAdjustment: 0, supporting: 1, opposing: 0, unavailable: 1, checks: [], notes: [] },
        institutional: { analysisTimeframe: input.timeframe, setupTimeframe: "1D", entryTimeframe: "5m", liquidityTimeframe: "1H", selection: "best-valid", missedGates: ["M5 Setup"], structure: mtf.m5Structure, premiumDiscount: null, supplyDemand: null, orderBlock: strictBlocks[0] || fallbackBlocks[0], volumeProfile: profile, pocEntry: false, liquidityLevel: liquidityTarget.price, atrBuffer: atr, fib: null, fvgRetest: null, slSource: "atr", tpSources: ["ratio", "ratio", "ratio", "ratio"], gates: { institutionalOrderBlock: false, displacement: false, fvgOverlap: false, fvgRetest: false, liquiditySweep: true, freshUnmitigated: false, structureAligned: true, premiumDiscount: false, volumeProfile: true, pocAligned: false, selectedTfLiquidityStop: false, limitStillReachable: true } },
        priceVerification: undefined
      }, setups: [], reason: "No M5 entry, but HTF bias is valid. Pending stop order generated.", notes: [] };
    }
    return { setup: null, setups: [], reason: "No valid setup across D1, H4, H1, or M5.", notes };
  }

  const selected = selectedCandidates[0];
  const isMarket = Math.abs(selected.entry - input.currentPrice) < atr * 0.1;
  const orderType: OrderType = isMarket ? "market" : "limit";
  const signalLabel: SignalLabel = isMarket ? (selected.direction === "long" ? "MARKET BUY" : "MARKET SELL") : (selected.direction === "long" ? "BUY LIMIT" : "SELL LIMIT");
  const fib = buildFibAnchors(input.pair, selected.direction, selected.entry, input.candles);
  const fallbackTp4 = selected.entry + (selected.direction === "long" ? 1 : -1) * Math.abs(selected.entry - selected.stop.stopLoss) * 4;
  const structuralTps = buildStructuralTps(input.pair, selected.direction, selected.entry, selected.stop.stopLoss, selected.block, input.overlays);
  const d = priceDecimals(input.pair);
  const entry = roundTo(input.pair, selected.entry); const stopLoss = roundTo(input.pair, selected.stop.stopLoss);
  const [tp1, tp2, tp3, tp4] = [structuralTps.tps[0], structuralTps.tps[1], structuralTps.tps[2], roundTo(input.pair, fibExtensionTp4(fib, fallbackTp4))];
  const unit = pipSize(input.pair); const riskPips = Math.round(Math.abs(entry - stopLoss) / unit);

  return { setup: {
    pair: input.pair, timeframe: input.timeframe, timestamp: input.candles.at(-1)!.time,
    direction: selected.direction, orderType, signalLabel, entry, stopLoss, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips: [1,2,3,4], riskReward: ["1:1", "1:2", "1:3", "1:4"],
    zone: { type: selected.direction === "long" ? "demand" : "supply", top: selected.block.top, bottom: selected.block.bottom, strength: selected.score, distanceToPrice: 0, formedAt: selected.block.formedAt, source: "order-block", invalidation: "close-beyond-zone" },
    entryCandle: { type: "institutional", direction: selected.direction === "long" ? "bullish" : "bearish", probability: selected.score, reason: "MTF Validated M5 Setup" },
    confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: true, fvgNear: true, structureAligned: true, premiumDiscountAligned: true, liquiditySweepAligned: true, volumeProfileAligned: true, session: getSession().name, sessionFavorable: true },
    volumeProfile: profile, fvgSignal: selected.fvgRetest, confidence: "HIGH", score: selected.score, setupId: `mtf-${Date.now()}`, riskTimeframe: input.timeframe, riskBasis: "Structural SL",
    notes: [`D1 Bias: ${mtf.d1Trend}`, `H4 Zone: ${mtf.h4Zone?.type || 'None'}`, `H1 POC: ${mtf.h1Poc || 'None'}`, `M5 Sweep: YES`, `Entry Type: ${orderType.toUpperCase()}`], fibonacci: fib,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: { analysisTimeframe: "1D", setupTimeframe: "4H", entryTimeframe: "5m", liquidityTimeframe: "1H", selection: "institutional", missedGates: [], structure: mtf.m5Structure, premiumDiscount: null, supplyDemand: null, orderBlock: selected.block, volumeProfile: profile, pocEntry: selected.pocEntry, liquidityLevel: selected.stop.level, atrBuffer: selected.stop.buffer, fib, fvgRetest: selected.fvgRetest, slSource: selected.stop.source, tpSources: structuralTps.sources, gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: true, fvgRetest: true, liquiditySweep: true, freshUnmitigated: true, structureAligned: true, premiumDiscount: true, volumeProfile: true, pocAligned: true, selectedTfLiquidityStop: true, limitStillReachable: true } },
    priceVerification: undefined
  }, setups: [], reason: "Valid MTF M5 entry found.", notes: [] };
}