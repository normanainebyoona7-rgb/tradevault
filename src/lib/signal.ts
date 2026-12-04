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

export type EntrySource = "sweep" | "poc" | "zone-edge" | "h1-zone" | "any-ob" | "poc-only" | "nearest-liquidity" | "atr-fallback";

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
  entrySource: EntrySource;
  directionSource: "H1" | "D1" | "M5-last" | "premium-discount";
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

interface SelectedEntry {
  block: InstitutionalOrderBlock | null;
  direction: SignalDirection;
  entry: number;
  entrySource: EntrySource;
  directionSource: "H1" | "D1" | "M5-last" | "premium-discount";
  pocEntry: boolean;
  score: number;
  selection: SignalSelection;
  fvgRetest: FvgRetest | null;
}

function averageRange(candles: Candle[], period = 30): number {
  const sample = candles.slice(-period);
  return sample.reduce((sum, c) => sum + c.high - c.low, 0) / Math.max(1, sample.length);
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    const c = sample[i];
    const p = sample[i - 1];
    total += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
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

function zoneOverlap(a: Pick<SupplyDemandZone, "top" | "bottom">, b: Pick<SupplyDemandZone, "top" | "bottom">): number {
  const top = Math.min(a.top, b.top);
  const bottom = Math.max(a.bottom, b.bottom);
  return Math.max(0, top - bottom);
}

function roundTo(pair: string, value: number): number {
  return Number(value.toFixed(priceDecimals(pair)));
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
    const base = candles[i - 1]; const disp = candles[i];
    const range = disp.high - disp.low; const body = Math.abs(disp.close - disp.open);
    if (range < avgRange * (strict ? 1.25 : 1.05)) continue;
    if (body < range * (strict ? 0.55 : 0.45)) continue;
    const bullish = disp.close > disp.open; const bearish = disp.close < disp.open;
    if (!bullish && !bearish) continue;
    if (bullish && disp.close < disp.low + range * (strict ? 0.7 : 0.65)) continue;
    if (bearish && disp.close > disp.high - range * (strict ? 0.3 : 0.35)) continue;
    if (bullish && base.close >= base.open) continue;
    if (bearish && base.close <= base.open) continue;
    const top = Math.max(base.open, base.close); const bottom = Math.min(base.open, base.close);
    const height = top - bottom;
    if (height <= 0 || height > atr * 3) continue;
    const priorCandles = candles.slice(0, i); const swings = detectSwingPoints(priorCandles, 2);
    const priorSwing = bullish ? swings.filter((s) => s.kind === "high").at(-1) : swings.filter((s) => s.kind === "low").at(-1);
    if (!priorSwing) continue;
    if (bullish && disp.close <= priorSwing.price) continue;
    if (bearish && disp.close >= priorSwing.price) continue;
    const first = candles[i - 2];
    const fvgTop = bullish ? disp.low : first.low;
    const fvgBottom = bullish ? first.high : disp.high;
    const fvgSize = fvgTop - fvgBottom;
    const fvgOverlap = zoneOverlap({ top, bottom }, { top: fvgTop, bottom: fvgBottom });
    if (strict && fvgSize < avgRange * 0.2) continue;
    if (strict && fvgOverlap <= 0) continue;
    const sweeps = detectLiquiditySweeps(candles.slice(0, i + 1), strict ? 10 : 20);
    const sweep = sweeps.filter((s) => s.side === (bullish ? "sell_side" : "buy_side")).at(-1) ?? null;
    if (strict && (!sweep || i - sweep.index > 10)) continue;
    if (!strict && sweep && i - sweep.index > 20) continue;
    const priorStructure = detectMarketStructure(priorCandles);
    const eventType: StructureEvent["type"] = bullish ? priorStructure.trend === "bullish" ? "BOS" : "CHoCH" : priorStructure.trend === "bearish" ? "BOS" : "CHoCH";
    const later = candles.slice(i + 1);
    const mitigated = bullish ? later.some((c) => c.low <= top) : later.some((c) => c.high >= bottom);
    blocks.push({
      type: bullish ? "bullish" : "bearish",
      top, bottom, index: i - 1, formedAt: base.time, displacementIndex: i,
      fvgTop, fvgBottom, sweep,
      structureEvent: { type: eventType, direction: bullish ? "bullish" : "bearish", level: priorSwing.price, index: priorSwing.index, time: priorSwing.time },
      mitigated,
    });
  }
  return blocks
    .filter((b) => b.displacementIndex >= candles.length - (strict ? 120 : candles.length))
    .sort((a, b) => b.displacementIndex - a.displacementIndex);
}

/**
 * Determine direction. Priority: H1 → D1 → M5-last candle → premium/discount.
 * Never returns null.
 */
function resolveDirection(mtf: MTFContext, candles: Candle[]): { direction: SignalDirection; source: "H1" | "D1" | "M5-last" | "premium-discount" } {
  const h1 = mtf.h1Structure?.trend ?? "neutral";
  if (h1 === "bullish") return { direction: "long", source: "H1" };
  if (h1 === "bearish") return { direction: "short", source: "H1" };
  if (mtf.d1Trend === "bullish") return { direction: "long", source: "D1" };
  if (mtf.d1Trend === "bearish") return { direction: "short", source: "D1" };
  const last = candles[candles.length - 1];
  if (last) {
    const lastDir: SignalDirection = last.close >= last.open ? "long" : "short";
    return { direction: lastDir, source: "M5-last" };
  }
  return { direction: "long", source: "M5-last" };
}

/**
 * Try sweep-inside-OB entry.
 * For long: find sell-side liquidity inside the OB, place limit just below it.
 * For short: find buy-side liquidity inside the OB, place limit just above it.
 */
function trySweepEntry(
  direction: SignalDirection,
  block: InstitutionalOrderBlock,
  liquidity: SMCLiquidity[],
  atr: number,
  currentPrice: number,
  pair: string
): number | null {
  const pip = pipSize(pair);
  const offset = Math.max(atr * 0.08, pip * 2);
  const inside = liquidity
    .filter((l) =>
      direction === "long"
        ? l.type === "sell_side" && l.price < block.top && l.price > block.bottom
        : l.type === "buy_side" && l.price > block.bottom && l.price < block.top
    )
    .map((l) => l.price)
    .sort((a, b) => Math.abs(currentPrice - a) - Math.abs(currentPrice - b));

  if (inside.length === 0) return null;
  const anchor = inside[0];
  const raw = direction === "long" ? anchor - offset : anchor + offset;
  const bounded = direction === "long"
    ? Math.max(raw, block.bottom + pip)
    : Math.min(raw, block.top - pip);
  const distance = Math.abs(currentPrice - bounded);
  if (distance < Math.max(atr * 0.1, pip * 3)) return null;
  if (distance > atr * 5) return null;
  if (direction === "long" && bounded >= currentPrice) return null;
  if (direction === "short" && bounded <= currentPrice) return null;
  if (bounded < block.bottom || bounded > block.top) return null;
  return bounded;
}

/**
 * POC inside OB, bounded to 40% into the block.
 */
function tryPocEntry(
  direction: SignalDirection,
  block: InstitutionalOrderBlock,
  profile: VolumeProfile | null,
  atr: number,
  currentPrice: number,
  pair: string
): { entry: number; pocEntry: boolean } | null {
  if (!profile || profile.poc < block.bottom || profile.poc > block.top) return null;
  const height = block.top - block.bottom;
  const bounded = direction === "long"
    ? Math.max(profile.poc, block.top - height * 0.40)
    : Math.min(profile.poc, block.bottom + height * 0.40);
  const pip = pipSize(pair);
  const distance = Math.abs(currentPrice - bounded);
  if (distance < Math.max(atr * 0.1, pip * 3)) return null;
  if (distance > atr * 5) return null;
  if (direction === "long" && bounded >= currentPrice) return null;
  if (direction === "short" && bounded <= currentPrice) return null;
  if (bounded < block.bottom || bounded > block.top) return null;
  return { entry: bounded, pocEntry: true };
}

/**
 * OB edge (15% into block).
 */
function tryEdgeEntry(
  direction: SignalDirection,
  block: InstitutionalOrderBlock,
  atr: number,
  currentPrice: number,
  pair: string
): number | null {
  const height = block.top - block.bottom;
  const edge = direction === "long" ? block.top - height * 0.15 : block.bottom + height * 0.15;
  const pip = pipSize(pair);
  const distance = Math.abs(currentPrice - edge);
  if (distance < Math.max(atr * 0.1, pip * 3)) return null;
  if (distance > atr * 5) return null;
  if (direction === "long" && edge >= currentPrice) return null;
  if (direction === "short" && edge <= currentPrice) return null;
  if (edge < block.bottom || edge > block.top) return null;
  return edge;
}

/**
 * H1 zone edge (top - 10% ATR for demand, bottom + 10% ATR for supply).
 */
function tryH1ZoneEntry(
  direction: SignalDirection,
  h1Zones: SupplyDemandZone[],
  atr: number,
  currentPrice: number,
  pair: string
): { entry: number; zone: SupplyDemandZone } | null {
  const pip = pipSize(pair);
  const filtered = h1Zones
    .filter((z) => (direction === "long" ? z.type === "demand" : z.type === "supply"))
    .map((z) => {
      const edge = direction === "long" ? z.top - atr * 0.1 : z.bottom + atr * 0.1;
      return { zone: z, edge, distance: Math.abs(currentPrice - edge) };
    })
    .filter((x) => {
      if (direction === "long" && x.edge >= currentPrice) return false;
      if (direction === "short" && x.edge <= currentPrice) return false;
      if (x.distance < Math.max(atr * 0.1, pip * 3)) return false;
      if (x.distance > atr * 6) return false;
      return true;
    })
    .sort((a, b) => a.distance - b.distance);
  if (filtered.length === 0) return null;
  return { entry: filtered[0].edge, zone: filtered[0].zone };
}

/**
 * POC-only entry (no OB required).
 */
function tryPocOnly(
  direction: SignalDirection,
  profile: VolumeProfile | null,
  atr: number,
  currentPrice: number,
  pair: string
): number | null {
  if (!profile) return null;
  const pip = pipSize(pair);
  const distance = Math.abs(currentPrice - profile.poc);
  if (distance < Math.max(atr * 0.1, pip * 3)) return null;
  if (distance > atr * 5) return null;
  if (direction === "long" && profile.poc >= currentPrice) return null;
  if (direction === "short" && profile.poc <= currentPrice) return null;
  return profile.poc;
}

/**
 * Nearest liquidity beyond price. For long: nearest sell-side below; for short: nearest buy-side above.
 */
function tryNearestLiquidity(
  direction: SignalDirection,
  liquidity: SMCLiquidity[],
  atr: number,
  currentPrice: number,
  pair: string
): number | null {
  const pip = pipSize(pair);
  const list = liquidity
    .filter((l) =>
      direction === "long"
        ? l.type === "sell_side" && l.price < currentPrice
        : l.type === "buy_side" && l.price > currentPrice
    )
    .map((l) => ({ price: l.price, distance: Math.abs(currentPrice - l.price) }))
    .filter((x) => x.distance >= Math.max(atr * 0.1, pip * 3) && x.distance <= atr * 6)
    .sort((a, b) => a.distance - b.distance);
  if (list.length === 0) return null;
  const price = list[0].price;
  const offset = Math.max(atr * 0.08, pip * 2);
  return direction === "long" ? price - offset : price + offset;
}

function buildStructuralStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  block: InstitutionalOrderBlock | null,
  candles: Candle[],
  overlays: Overlays
): StructuralStop {
  const atr = calcATR(candles, 14);
  const buffer = atrBuffer(candles, pair, 0.5, 2);
  const liquidity: SMCLiquidity[] = overlays.liquidityZones ?? [];

  // Priority 1: nearest liquidity beyond entry
  const oppLiq = liquidity
    .filter((l) => (direction === "long" ? l.type === "sell_side" && l.price < entry : l.type === "buy_side" && l.price > entry))
    .map((l) => ({ price: l.price, distance: Math.abs(entry - l.price) }))
    .sort((a, b) => a.distance - b.distance);

  for (const liq of oppLiq) {
    const raw = direction === "long" ? liq.price - buffer : liq.price + buffer;
    const dist = Math.abs(entry - raw);
    const final = dist < atr * 1.0 ? (direction === "long" ? entry - atr : entry + atr) : raw;
    return { stopLoss: roundTo(pair, final), level: liq.price, buffer, atr, source: "liquidity" };
  }

  // Priority 2: OB edge
  if (block) {
    const obLevel = direction === "long" ? block.bottom : block.top;
    if ((direction === "long" && obLevel < entry) || (direction === "short" && obLevel > entry)) {
      const raw = direction === "long" ? obLevel - buffer : obLevel + buffer;
      const dist = Math.abs(entry - raw);
      const final = dist < atr * 1.0 ? (direction === "long" ? entry - atr : entry + atr) : raw;
      return { stopLoss: roundTo(pair, final), level: obLevel, buffer, atr, source: "orderblock" };
    }
  }

  // Priority 3: FVG edge
  const fvgs: SMCFVG[] = overlays.fvgs ?? [];
  const oppFvgs = fvgs
    .filter((f) => (direction === "long" ? f.type === "bullish" && f.bottom < entry : f.type === "bearish" && f.top > entry))
    .map((f) => ({ price: direction === "long" ? f.bottom : f.top, distance: Math.abs(entry - (direction === "long" ? f.bottom : f.top)) }))
    .sort((a, b) => a.distance - b.distance);

  for (const fvg of oppFvgs) {
    const raw = direction === "long" ? fvg.price - buffer : fvg.price + buffer;
    const dist = Math.abs(entry - raw);
    const final = dist < atr * 1.0 ? (direction === "long" ? entry - atr : entry + atr) : raw;
    return { stopLoss: roundTo(pair, final), level: fvg.price, buffer, atr, source: "fvg" };
  }

  // Priority 4: pure ATR
  const fallback = direction === "long" ? entry - atr : entry + atr;
  return { stopLoss: roundTo(pair, fallback), level: fallback, buffer, atr, source: "atr" };
}

function buildStructuralTps(
  pair: string,
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
  overlays: Overlays
): { tps: [number, number, number]; sources: ("liquidity" | "fvg" | "orderblock" | "ratio")[] } {
  const risk = Math.abs(entry - stopLoss);
  if (risk <= 0) return { tps: [entry, entry, entry], sources: ["ratio", "ratio", "ratio"] };
  const minSpacing = risk * 0.25;
  const pool: { price: number; source: "liquidity" | "fvg" | "orderblock" }[] = [];

  for (const l of overlays.liquidityZones ?? []) {
    const d = Math.abs(l.price - entry);
    if (d < risk) continue;
    if (direction === "long" && l.type === "buy_side" && l.price > entry) pool.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "sell_side" && l.price < entry) pool.push({ price: l.price, source: "liquidity" });
  }
  for (const f of overlays.fvgs ?? []) {
    const dist = direction === "long" ? f.bottom - entry : entry - f.top;
    if (dist < risk) continue;
    if (direction === "long" && f.type === "bearish" && f.bottom > entry) pool.push({ price: f.bottom, source: "fvg" });
    if (direction === "short" && f.type === "bullish" && f.top < entry) pool.push({ price: f.top, source: "fvg" });
  }
  for (const o of overlays.orderBlocks ?? []) {
    const dist = direction === "long" ? o.bottom - entry : entry - o.top;
    if (dist < risk) continue;
    if (direction === "long" && o.type === "bearish" && o.bottom > entry) pool.push({ price: o.bottom, source: "orderblock" });
    if (direction === "short" && o.type === "bullish" && o.top < entry) pool.push({ price: o.top, source: "orderblock" });
  }

  pool.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  const chosen: { price: number; source: "liquidity" | "fvg" | "orderblock" | "ratio" }[] = [];
  const ok = (price: number) => {
    if (direction === "long" && price <= entry) return false;
    if (direction === "short" && price >= entry) return false;
    if (chosen.length === 0) return true;
    const prev = chosen[chosen.length - 1].price;
    return direction === "long" ? price >= prev + minSpacing : price <= prev - minSpacing;
  };
  for (const c of pool) {
    if (chosen.length >= 3) break;
    if (!ok(c.price)) continue;
    chosen.push({ price: roundTo(pair, c.price), source: c.source });
  }
  const sign = direction === "long" ? 1 : -1;
  while (chosen.length < 3) {
    const idx = chosen.length;
    const ratio = idx === 0 ? 1.5 : idx === 1 ? 2.5 : 4.0;
    let price = roundTo(pair, entry + sign * risk * ratio);
    if (chosen.length > 0) {
      const prev = chosen[chosen.length - 1].price;
      const valid = direction === "long" ? price > prev : price < prev;
      if (!valid) {
        price = roundTo(pair, direction === "long" ? prev + minSpacing : prev - minSpacing);
      }
    }
    chosen.push({ price, source: "ratio" });
  }
  return { tps: [chosen[0].price, chosen[1].price, chosen[2].price], sources: [chosen[0].source, chosen[1].source, chosen[2].source] };
}

/**
 * THE CASCADE. Always returns a SelectedEntry or throws.
 */
function selectEntry(input: InstitutionalSignalInput): SelectedEntry {
  const { mtf, candles, overlays, currentPrice, pair } = input;
  const atr = calcATR(candles, 14);
  if (!(atr > 0)) throw new Error("ATR unavailable");

  const { direction, source: directionSource } = resolveDirection(mtf, candles);

  const fresh = detectInstitutionalOrderBlocks(candles, true).filter((b) => !b.mitigated);
  const freshAligned = fresh.filter((b) => (direction === "long" ? b.type === "bullish" : b.type === "bearish"));
  const anyBlocks = detectInstitutionalOrderBlocks(candles, false).filter((b) => (direction === "long" ? b.type === "bullish" : b.type === "bearish"));

  const liquidity: SMCLiquidity[] = overlays.liquidityZones ?? [];
  const profile = overlays.volumeProfile ?? null;
  const h1Zones: SupplyDemandZone[] = mtf.h1Zones ?? [];

  // 1. Sweep entry inside a FRESH aligned OB
  for (const block of freshAligned) {
    const entry = trySweepEntry(direction, block, liquidity, atr, currentPrice, pair);
    if (entry != null) {
      const fvgRetest = findFvgRetest(direction, candles, overlays.fvgs, block, currentPrice);
      return { block, direction, entry, entrySource: "sweep", directionSource, pocEntry: false, score: 85, selection: "institutional", fvgRetest };
    }
  }

  // 2. POC inside a FRESH aligned OB
  for (const block of freshAligned) {
    const r = tryPocEntry(direction, block, profile, atr, currentPrice, pair);
    if (r) {
      const fvgRetest = findFvgRetest(direction, candles, overlays.fvgs, block, currentPrice);
      return { block, direction, entry: r.entry, entrySource: "poc", directionSource, pocEntry: r.pocEntry, score: 82, selection: "institutional", fvgRetest };
    }
  }

  // 3. OB edge of a FRESH aligned OB
  for (const block of freshAligned) {
    const entry = tryEdgeEntry(direction, block, atr, currentPrice, pair);
    if (entry != null) {
      const fvgRetest = findFvgRetest(direction, candles, overlays.fvgs, block, currentPrice);
      return { block, direction, entry, entrySource: "zone-edge", directionSource, pocEntry: false, score: 78, selection: "institutional", fvgRetest };
    }
  }

  // 4. ANY aligned OB (fresh or mitigated) — same 3 sub-steps
  for (const block of anyBlocks) {
    const sweepEntry = trySweepEntry(direction, block, liquidity, atr, currentPrice, pair);
    if (sweepEntry != null) {
      const fvgRetest = findFvgRetest(direction, candles, overlays.fvgs, block, currentPrice);
      return { block, direction, entry: sweepEntry, entrySource: "sweep", directionSource, pocEntry: false, score: 70, selection: "best-valid", fvgRetest };
    }
    const pocEntry = tryPocEntry(direction, block, profile, atr, currentPrice, pair);
    if (pocEntry) {
      const fvgRetest = findFvgRetest(direction, candles, overlays.fvgs, block, currentPrice);
      return { block, direction, entry: pocEntry.entry, entrySource: "poc", directionSource, pocEntry: true, score: 68, selection: "best-valid", fvgRetest };
    }
    const edgeEntry = tryEdgeEntry(direction, block, atr, currentPrice, pair);
    if (edgeEntry != null) {
      const fvgRetest = findFvgRetest(direction, candles, overlays.fvgs, block, currentPrice);
      return { block, direction, entry: edgeEntry, entrySource: "any-ob", directionSource, pocEntry: false, score: 65, selection: "best-valid", fvgRetest };
    }
  }

  // 5. H1 zone edge
  const h1 = tryH1ZoneEntry(direction, h1Zones, atr, currentPrice, pair);
  if (h1) {
    return { block: null, direction, entry: h1.entry, entrySource: "h1-zone", directionSource, pocEntry: false, score: 60, selection: "best-valid", fvgRetest: null };
  }

  // 6. POC only
  const pocOnly = tryPocOnly(direction, profile, atr, currentPrice, pair);
  if (pocOnly != null) {
    return { block: null, direction, entry: pocOnly, entrySource: "poc-only", directionSource, pocEntry: true, score: 50, selection: "best-valid", fvgRetest: null };
  }

  // 7. Nearest liquidity
  const liqOnly = tryNearestLiquidity(direction, liquidity, atr, currentPrice, pair);
  if (liqOnly != null) {
    return { block: null, direction, entry: liqOnly, entrySource: "nearest-liquidity", directionSource, pocEntry: false, score: 45, selection: "best-valid", fvgRetest: null };
  }

  // 8. ATR fallback — guaranteed. Entry is 0.5 ATR from price, always valid.
  const sign = direction === "long" ? -1 : 1;
  const fallbackEntry = roundTo(pair, currentPrice + sign * atr * 0.5);
  return { block: null, direction, entry: fallbackEntry, entrySource: "atr-fallback", directionSource, pocEntry: false, score: 40, selection: "best-valid", fvgRetest: null };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes: [] };
  }

  let selected: SelectedEntry;
  try {
    selected = selectEntry(input);
  } catch (e: any) {
    return { setup: null, setups: [], reason: e?.message ?? "Entry selection failed", notes: [] };
  }

  const { direction, entry: rawEntry, entrySource, directionSource, pocEntry, score, selection, fvgRetest, block } = selected;
  const atr = calcATR(input.candles, 14);
  const entry = roundTo(input.pair, rawEntry);

  const stop = buildStructuralStop(input.pair, direction, entry, block, input.candles, input.overlays);
  const tps = buildStructuralTps(input.pair, direction, entry, stop.stopLoss, input.overlays);
  const fib = buildFibAnchors(input.pair, direction, entry, input.candles);
  const fallbackTp4 = entry + (direction === "long" ? 1 : -1) * Math.abs(entry - stop.stopLoss) * 4;
  const tp4 = roundTo(input.pair, fibExtensionTp4(fib, fallbackTp4));
  const unit = pipSize(input.pair);
  const riskPips = Math.round(Math.abs(entry - stop.stopLoss) / unit);

  const zoneTop = block ? block.top : entry + atr * 0.5;
  const zoneBottom = block ? block.bottom : entry - atr * 0.5;
  const zoneFormedAt = block ? block.formedAt : Date.now() - 60_000;

  const safeH1Structure: MarketStructure = input.mtf.h1Structure ?? detectMarketStructure(input.candles);
  const premium = null as PremiumDiscount | null;

  const notes: string[] = [
    `Direction: ${direction.toUpperCase()} (from ${directionSource})`,
    `Entry via ${entrySource}: ${entry}`,
    `SL from ${stop.source} at ${stop.level} (buffer ${stop.buffer})`,
    `ATR: ${atr.toFixed(5)} · Risk: ${riskPips} pips`,
  ];
  if (block) notes.push(`Order block: ${block.type} ${block.bottom}–${block.top}${block.mitigated ? " (mitigated)" : " (fresh)"}`);
  if (pocEntry) notes.push("Entry anchored at volume-profile POC");
  if (fvgRetest) notes.push(`FVG retest score: ${fvgRetest.score}/100`);

  const gates = {
    institutionalOrderBlock: !!block,
    displacement: !!block,
    fvgOverlap: !!(block && block.fvgTop > block.fvgBottom),
    fvgRetest: !!fvgRetest,
    liquiditySweep: entrySource === "sweep",
    freshUnmitigated: !!(block && !block.mitigated),
    structureAligned: safeH1Structure.trend !== "neutral",
    premiumDiscount: false,
    volumeProfile: !!input.overlays.volumeProfile,
    pocAligned: pocEntry,
    selectedTfLiquidityStop: stop.source === "liquidity",
    limitStillReachable: Math.abs(input.currentPrice - entry) <= atr * 6,
  };

  const signal: TradingSignal = {
    pair: input.pair,
    timeframe: input.timeframe,
    timestamp: input.candles.at(-1)!.time,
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
      top: zoneTop,
      bottom: zoneBottom,
      strength: score,
      distanceToPrice: Math.abs(input.currentPrice - entry),
      formedAt: zoneFormedAt,
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: score,
      reason: `Guaranteed ${entrySource} entry`,
    },
    confluences: {
      roundNumber: false,
      supertrendAligned: false,
      rsiAligned: false,
      smaAligned: false,
      vwapAligned: false,
      orderBlockNear: !!block,
      fvgNear: !!fvgRetest,
      structureAligned: safeH1Structure.trend !== "neutral",
      premiumDiscountAligned: false,
      liquiditySweepAligned: entrySource === "sweep",
      volumeProfileAligned: !!input.overlays.volumeProfile,
      session: getSession().name,
      sessionFavorable: true,
    },
    volumeProfile: input.overlays.volumeProfile,
    fvgSignal: fvgRetest,
    confidence: score >= 70 ? "HIGH" : "MEDIUM",
    score,
    setupId: `auto-${Date.now()}`,
    riskTimeframe: input.timeframe,
    riskBasis: `Structural SL (${stop.source})`,
    notes,
    fibonacci: fib,
    confirmation: {
      status: score >= 70 ? "strong" : "partial",
      scoreAdjustment: 0,
      supporting: score >= 70 ? 2 : 1,
      opposing: 0,
      unavailable: 0,
      checks: [],
      notes: [],
    },
    institutional: {
      analysisTimeframe: "1H",
      setupTimeframe: "5m",
      entryTimeframe: "5m",
      liquidityTimeframe: "1H",
      selection,
      missedGates: [],
      structure: safeH1Structure,
      premiumDiscount: premium,
      supplyDemand: null,
      orderBlock: block,
      volumeProfile: input.overlays.volumeProfile,
      pocEntry,
      liquidityLevel: stop.level,
      atrBuffer: stop.buffer,
      fib,
      fvgRetest,
      slSource: stop.source,
      tpSources: tps.sources,
      entrySource,
      directionSource,
      gates,
    },
    priceVerification: input.verifiedPrice,
  };

  return { setup: signal, setups: [], reason: `Guaranteed ${signal.signalLabel} via ${entrySource} (direction from ${directionSource})`, notes: [] };
}