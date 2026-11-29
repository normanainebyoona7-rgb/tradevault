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

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type OrderType = "limit";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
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
  orderBlock: InstitutionalOrderBlock;
  volumeProfile: VolumeProfile | null;
  pocEntry: boolean;
  liquidityLevel: number;
  atrBuffer: number;
  gates: {
    institutionalOrderBlock: true;
    displacement: true;
    fvgOverlap: boolean;
    liquiditySweep: boolean;
    freshUnmitigated: true;
    structureAligned: boolean;
    premiumDiscount: boolean;
    volumeProfile: boolean;
    pocAligned: boolean;
    selectedTfLiquidityStop: true;
    limitStillReachable: true;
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
  riskPips: number;
  rewardPips: [number, number, number];
  riskReward: [string, string, string];
  zone: SignalZone;
  entryCandle: SignalEntryCandle;
  confluences: SignalConfluences;
  volumeProfile: VolumeProfile | null;
  confidence: Confidence;
  score: number;
  setupId: string;
  riskTimeframe: AnalysisTimeframe;
  riskBasis: string;
  notes: string[];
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
  priceVerification?: {
    chartPrice: number;
    comparisonPrice: number | null;
    yahooPrice: number | null;
    dukascopyPrice: number | null;
    swissquotePrice: number | null;
    primarySource: string;
    comparisonSource: string | null;
    comparisonTime: number | null;
    diffPct: number;
    tolerance: number;
    verified: boolean;
  };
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
  setup: TradingSignal | null;
  setups: TradingSignal[];
  reason: string;
  notes: string[];
}

interface LiquidityStop {
  stopLoss: number;
  level: number;
  buffer: number;
  atr: number;
  source: "sweep" | "swing";
}

interface SignalCandidate {
  block: InstitutionalOrderBlock;
  direction: SignalDirection;
  entry: number;
  stop: LiquidityStop;
  supplyDemand: SupplyDemandZone | null;
  premiumDiscountAligned: boolean;
  volumeProfileAligned: boolean;
  structureAligned: boolean;
  pocEntry: boolean;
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
    total += Math.max(
      candle.high - candle.low,
      Math.abs(candle.high - previous.close),
      Math.abs(candle.low - previous.close),
    );
  }
  return total / Math.max(1, sample.length - 1);
}

function getSession(now = new Date()): { name: string; favorable: boolean } {
  const hour = now.getUTCHours();
  if (hour >= 12 && hour < 16) return { name: "LONDON-NY OVERLAP", favorable: true };
  if ((hour >= 7 && hour < 11) || (hour >= 17 && hour < 21)) {
    return { name: hour < 11 ? "LONDON" : "NEW YORK", favorable: true };
  }
  return { name: hour < 7 ? "ASIAN" : "OFF-HOURS", favorable: false };
}

function zoneOverlap(
  first: Pick<SupplyDemandZone, "top" | "bottom">,
  second: Pick<SupplyDemandZone, "top" | "bottom">,
): number {
  const top = Math.min(first.top, second.top);
  const bottom = Math.max(first.bottom, second.bottom);
  return Math.max(0, top - bottom);
}

function hasFvgOverlap(block: InstitutionalOrderBlock): boolean {
  return block.fvgTop > block.fvgBottom &&
    zoneOverlap(block, { top: block.fvgTop, bottom: block.fvgBottom }) > 0;
}

// =====================================================================
// ROUNDING + SANITY — the fix for "SL/TP not measured well"
// =====================================================================
function roundTo(pair: string, value: number): number {
  const d = priceDecimals(pair);
  return Number(value.toFixed(d));
}

/**
 * Snap entry, SL, and TPs to the pair's decimals, then enforce strict ordering.
 * Guarantees the levels sent to the broker are valid for MT5:
 *   long:  SL < entry < TP1 < TP2 < TP3
 *   short: SL > entry > TP1 > TP2 > TP3
 */
function snapLevels(
  pair: string,
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
): { entry: number; stopLoss: number; tps: [number, number, number] } {
  const d = priceDecimals(pair);
  const tick = Number((10 ** -d).toFixed(d));

  const e = roundTo(pair, entry);
  let sl = roundTo(pair, stopLoss);
  const sign = direction === "long" ? 1 : -1;

  if (direction === "long" && sl >= e) sl = roundTo(pair, e - tick);
  if (direction === "short" && sl <= e) sl = roundTo(pair, e + tick);

  const riskTicks = Math.round(Math.abs(e - sl) / tick);
  if (riskTicks % 2 === 1) {
    sl = roundTo(pair, e - sign * (riskTicks + 1) * tick);
  }

  const finalRisk = Math.abs(e - sl);
  let [t1, t2, t3] = [
    roundTo(pair, e + sign * finalRisk),
    roundTo(pair, e + sign * finalRisk * 1.5),
    roundTo(pair, e + sign * finalRisk * 3),
  ];

  if (direction === "long") {
    if (t1 <= e) t1 = roundTo(pair, e + tick);
    if (t2 <= t1) t2 = roundTo(pair, t1 + tick);
    if (t3 <= t2) t3 = roundTo(pair, t2 + tick);
  } else {
    if (t1 >= e) t1 = roundTo(pair, e - tick);
    if (t2 >= t1) t2 = roundTo(pair, t1 - tick);
    if (t3 >= t2) t3 = roundTo(pair, t2 - tick);
  }

  return { entry: e, stopLoss: sl, tps: [t1, t2, t3] };
}

function detectInstitutionalOrderBlocks(
  candles: Candle[],
  strict: boolean,
): InstitutionalOrderBlock[] {
  if (candles.length < 30) return [];
  const avgRange = averageRange(candles, 30);
  const atr = calcATR(candles, 14);
  if (avgRange <= 0 || atr <= 0) return [];

  const blocks: InstitutionalOrderBlock[] = [];
  for (let i = 12; i < candles.length; i++) {
    const base = candles[i - 1];
    const displacement = candles[i];
    const range = displacement.high - displacement.low;
    const body = Math.abs(displacement.close - displacement.open);
    if (range < avgRange * (strict ? 1.25 : 1.05)) continue;
    if (body < range * (strict ? 0.55 : 0.45)) continue;

    const bullish = displacement.close > displacement.open;
    const bearish = displacement.close < displacement.open;
    if (!bullish && !bearish) continue;
    if (bullish && displacement.close < displacement.low + range * (strict ? 0.7 : 0.65)) continue;
    if (bearish && displacement.close > displacement.high - range * (strict ? 0.3 : 0.35)) continue;
    if (bullish && base.close >= base.open) continue;
    if (bearish && base.close <= base.open) continue;

    const top = Math.max(base.open, base.close);
    const bottom = Math.min(base.open, base.close);
    const height = top - bottom;
    if (height <= 0 || height > atr * 3) continue;

    const priorCandles = candles.slice(0, i);
    const swings = detectSwingPoints(priorCandles, 2);
    const priorSwing = bullish
      ? swings.filter((swing) => swing.kind === "high").at(-1)
      : swings.filter((swing) => swing.kind === "low").at(-1);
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
    const sweep = sweeps
      .filter((candidate) => candidate.side === (bullish ? "sell_side" : "buy_side"))
      .at(-1) ?? null;
    if (strict && (!sweep || i - sweep.index > 10)) continue;
    if (!strict && sweep && i - sweep.index > 20) continue;

    const priorStructure = detectMarketStructure(priorCandles);
    const eventType: StructureEvent["type"] = bullish
      ? priorStructure.trend === "bullish" ? "BOS" : "CHoCH"
      : priorStructure.trend === "bearish" ? "BOS" : "CHoCH";

    const later = candles.slice(i + 1);
    if (bullish && later.some((candle) => candle.low <= top)) continue;
    if (bearish && later.some((candle) => candle.high >= bottom)) continue;

    blocks.push({
      type: bullish ? "bullish" : "bearish",
      top,
      bottom,
      index: i - 1,
      formedAt: base.time,
      displacementIndex: i,
      fvgTop,
      fvgBottom,
      sweep,
      structureEvent: {
        type: eventType,
        direction: bullish ? "bullish" : "bearish",
        level: priorSwing.price,
        index: priorSwing.index,
        time: priorSwing.time,
      },
    });
  }

  const lookback = strict ? 80 : candles.length;
  return blocks
    .filter((block) => block.displacementIndex >= candles.length - lookback)
    .sort((a, b) => b.displacementIndex - a.displacementIndex);
}

function volumeProfileAligned(
  direction: SignalDirection,
  zone: Pick<SupplyDemandZone, "top" | "bottom">,
  profile: VolumeProfile | null,
  atr: number,
): boolean {
  if (!profile || profile.source !== "feed-volume" || atr <= 0) return false;
  const center = (zone.top + zone.bottom) / 2;
  if (center < profile.val - atr * 0.5 || center > profile.vah + atr * 0.5) return false;
  return direction === "long"
    ? zone.top <= profile.poc + atr * 0.25
    : zone.bottom >= profile.poc - atr * 0.25;
}

function resolveEntry(
  direction: SignalDirection,
  block: InstitutionalOrderBlock,
  profile: VolumeProfile | null,
  atr: number,
  currentPrice: number,
  pair: string,
): { entry: number; pocEntry: boolean } | null {
  const height = block.top - block.bottom;
  const zoneEntry = direction === "long"
    ? block.top - height * 0.25
    : block.bottom + height * 0.25;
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

function buildLiquidityStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  candles: Candle[],
  block: InstitutionalOrderBlock,
): LiquidityStop | null {
  const atr = calcATR(candles, 14);
  if (atr <= 0) return null;
  const buffer = Math.max(atr * 0.35, pipSize(pair) * 2);
  const candidates: { price: number; source: "sweep" | "swing"; index: number }[] = [];

  if (block.sweep) {
    const sweepCandle = candles[block.sweep.index];
    if (sweepCandle) {
      candidates.push({
        price: direction === "long" ? sweepCandle.low : sweepCandle.high,
        source: "sweep",
        index: block.sweep.index,
      });
    }
  }

  for (const swing of detectSwingPoints(candles, 2)) {
    if (swing.index > block.displacementIndex || swing.index < candles.length - 80) continue;
    if (direction === "long" && swing.kind !== "low") continue;
    if (direction === "short" && swing.kind !== "high") continue;
    candidates.push({ price: swing.price, source: "swing", index: swing.index });
  }

  const valid = candidates
    .filter((candidate) => direction === "long" ? candidate.price < entry : candidate.price > entry)
    .map((candidate) => ({
      ...candidate,
      distance: Math.abs(entry - candidate.price) + buffer,
    }))
    .filter((candidate) => candidate.distance >= atr * 0.75 && candidate.distance <= atr * 6)
    .sort((a, b) => direction === "long" ? b.price - a.price : a.price - b.price);

  const selected = valid.find((candidate) => candidate.source === "sweep") ?? valid[0];
  if (!selected) return null;
  return {
    stopLoss: direction === "long" ? selected.price - buffer : selected.price + buffer,
    level: selected.price,
    buffer,
    atr,
    source: selected.source,
  };
}

function priceVerification(verifiedPrice: VerifiedPrice | undefined): TradingSignal["priceVerification"] {
  if (!verifiedPrice) return undefined;
  return {
    chartPrice: verifiedPrice.chartPrice,
    comparisonPrice: verifiedPrice.comparisonPrice,
    yahooPrice: verifiedPrice.yahooPrice,
    dukascopyPrice: verifiedPrice.dukascopyPrice,
    swissquotePrice: verifiedPrice.swissquotePrice,
    primarySource: verifiedPrice.primarySource,
    comparisonSource: verifiedPrice.comparisonSource,
    comparisonTime: verifiedPrice.comparisonTime,
    diffPct: verifiedPrice.diffPct,
    tolerance: verifiedPrice.tolerance,
    verified: verifiedPrice.ok,
  };
}

function findSupplyDemand(
  direction: SignalDirection,
  block: InstitutionalOrderBlock,
  zones: SupplyDemandZone[],
): SupplyDemandZone | null {
  return zones
    .filter((zone) => zone.type === (direction === "long" ? "demand" : "supply"))
    .map((zone) => ({ zone, overlap: zoneOverlap(zone, block) }))
    .filter(({ zone, overlap }) => overlap > 0 && zone.formedAt <= block.formedAt)
    .sort((a, b) => b.overlap - a.overlap)[0]?.zone ?? null;
}

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "A verified live price is required.", notes };
  }
  if (input.verifiedPrice && !input.verifiedPrice.ok) {
    return {
      setup: null,
      setups: [],
      reason: input.verifiedPrice.reason || "Price could not be cross-validated.",
      notes,
    };
  }
  if (input.candles.length < 120) {
    return {
      setup: null,
      setups: [],
      reason: `Insufficient closed ${input.timeframe} candles for a valid order-block setup.`,
      notes,
    };
  }

  const structure = input.overlays.structure;
  const pd = input.overlays.premiumDiscount ?? premiumDiscount(input.candles, 60);
  const profile = input.overlays.volumeProfile;
  const atr = calcATR(input.candles, 14);
  if (atr <= 0) {
    return { setup: null, setups: [], reason: `${input.timeframe} ATR is unavailable.`, notes };
  }

  const strictBlocks = detectInstitutionalOrderBlocks(input.candles, true);
  const fallbackBlocks = detectInstitutionalOrderBlocks(input.candles, false);
  const collectCandidates = (
    blocks: InstitutionalOrderBlock[],
    selection: SignalSelection,
    requireInstitutionalConfluence: boolean,
  ): SignalCandidate[] => {
    const collected: SignalCandidate[] = [];
    for (const block of blocks) {
      const direction: SignalDirection = block.type === "bullish" ? "long" : "short";
      const resolved = resolveEntry(direction, block, profile, atr, input.currentPrice, input.pair);
      if (!resolved) continue;

      const stop = buildLiquidityStop(input.pair, direction, resolved.entry, input.candles, block);
      if (!stop) continue;

      const center = (block.top + block.bottom) / 2;
      const structureAligned =
        (direction === "long" && structure.trend === "bullish") ||
        (direction === "short" && structure.trend === "bearish") ||
        (direction === "long" && structure.lastEvent?.direction === "bullish") ||
        (direction === "short" && structure.lastEvent?.direction === "bearish");
      const premiumDiscountAligned =
        pd != null && (direction === "long" ? center <= pd.equilibrium : center >= pd.equilibrium);
      const volumeAligned = volumeProfileAligned(direction, block, profile, atr);
      if (requireInstitutionalConfluence && (!structureAligned || !volumeAligned || !block.sweep)) {
        continue;
      }
      const supplyDemand = findSupplyDemand(direction, block, input.overlays.sdZones);

      let score = selection === "institutional" ? 72 : 54;
      if (structureAligned) score += selection === "institutional" ? 8 : 7;
      if (premiumDiscountAligned) score += 4;
      if (volumeAligned) score += 8;
      if (resolved.pocEntry) score += 4;
      if (supplyDemand) score += 4;
      if (block.sweep) score += 4;
      if (block.structureEvent.type === "BOS") score += 3;
      if (block.fvgTop - block.fvgBottom >= averageRange(input.candles, 30) * 0.5) score += 2;
      if (selection === "best-valid") score = Math.min(84, score);

      collected.push({
        block, direction,
        entry: resolved.entry,
        stop,
        supplyDemand,
        premiumDiscountAligned,
        volumeProfileAligned: volumeAligned,
        structureAligned,
        pocEntry: resolved.pocEntry,
        score: Math.min(96, score),
        selection,
      });
    }
    return collected;
  };

  const strictCandidates = collectCandidates(strictBlocks, "institutional", true);
  const fallbackCandidates = collectCandidates(fallbackBlocks, "best-valid", false);
  const selectedCandidates: SignalCandidate[] = [];
  for (const direction of ["long", "short"] as const) {
    const institutional = strictCandidates.filter((candidate) => candidate.direction === direction);
    const valid = institutional.length > 0
      ? institutional
      : fallbackCandidates.filter((candidate) => candidate.direction === direction);
    valid.sort((a, b) =>
      b.score - a.score || Math.abs(input.currentPrice - a.entry) - Math.abs(input.currentPrice - b.entry),
    );
    if (valid[0]) selectedCandidates.push(valid[0]);
  }
  if (strictBlocks.length === 0 && fallbackBlocks.length === 0) {
    return {
      setup: null,
      setups: [],
      reason: `No fresh, unmitigated ${input.timeframe} order block with displacement and a structural break is available.`,
      notes,
    };
  }
  if (selectedCandidates.length === 0) {
    return {
      setup: null,
      setups: [],
      reason: `No reachable ${input.timeframe} order-block limit has valid liquidity for an ATR-protected stop.`,
      notes,
    };
  }

  selectedCandidates.sort((a, b) =>
    b.score - a.score ||
    Math.abs(input.currentPrice - a.entry) - Math.abs(input.currentPrice - b.entry) ||
    (a.direction === b.direction ? 0 : a.direction === "long" ? -1 : 1),
  );
  const dualEligible = selectedCandidates.length === 2 && selectedCandidates.every((candidate) =>
    candidate.selection === "institutional" && hasFvgOverlap(candidate.block),
  );
  if (!dualEligible) selectedCandidates.splice(1);
  const setups = selectedCandidates.map((selected): { setup: TradingSignal; reason: string; notes: string[] } => {
    const setupNotes: string[] = [];
    const direction = selected.direction;
  const sign = direction === "long" ? 1 : -1;
  const snapped = snapLevels(input.pair, direction, selected.entry, selected.stop.stopLoss);
  const entry = snapped.entry;
  const stopLoss = snapped.stopLoss;
  const takeProfits = snapped.tps;
  const finalRisk = Math.abs(entry - stopLoss);

  const unit = pipSize(input.pair);
  const riskPips = Math.round(finalRisk / unit);
  const rewardPips: [number, number, number] = [
    Math.round(Math.abs(takeProfits[0] - entry) / unit),
    Math.round(Math.abs(takeProfits[1] - entry) / unit),
    Math.round(Math.abs(takeProfits[2] - entry) / unit),
  ];
  const riskReward: [string, string, string] = [
    riskPips > 0 ? (rewardPips[0] / riskPips).toFixed(1) : "0",
    riskPips > 0 ? (rewardPips[1] / riskPips).toFixed(1) : "0",
    riskPips > 0 ? (rewardPips[2] / riskPips).toFixed(1) : "0",
  ];
  const session = getSession();
  const confidence: Confidence = selected.score >= 88 ? "HIGH" : "MEDIUM";
  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  const zone: SignalZone = {
    type: direction === "long" ? "demand" : "supply",
    top: selected.block.top,
    bottom: selected.block.bottom,
    strength: selected.score,
    distanceToPrice: Math.abs(input.currentPrice - entry),
    formedAt: selected.block.formedAt,
    source: "order-block",
    invalidation: "close-beyond-zone",
  };
  const missedGates: string[] = [];
  const fvgOverlap = hasFvgOverlap(selected.block);
  if (!fvgOverlap) missedGates.push("FVG overlap");
  if (!selected.structureAligned) missedGates.push("SMC structure");
  if (!selected.premiumDiscountAligned) missedGates.push("premium/discount");
  if (!selected.volumeProfileAligned) missedGates.push("feed volume profile");
  if (!selected.pocEntry) missedGates.push("POC inside order block");
  if (!selected.supplyDemand) missedGates.push("supply/demand overlap");
  if (!selected.block.sweep) missedGates.push("liquidity sweep");

  setupNotes.push(
    `${input.timeframe} ${selected.selection === "institutional" ? "institutional" : "best-valid"} ${zone.type} order block: ${zone.bottom.toFixed(priceDecimals(input.pair))} - ${zone.top.toFixed(priceDecimals(input.pair))}`,
    fvgOverlap
      ? `${input.timeframe} displacement broke ${selected.block.structureEvent.level.toFixed(priceDecimals(input.pair))} and overlaps a ${(selected.block.fvgTop - selected.block.fvgBottom).toFixed(priceDecimals(input.pair))} FVG`
      : `${input.timeframe} displacement broke ${selected.block.structureEvent.level.toFixed(priceDecimals(input.pair))}; no FVG overlap is available`,
    selected.block.sweep
      ? `${input.timeframe} ${direction === "long" ? "sell-side" : "buy-side"} liquidity sweep reclaimed before displacement`
      : `${input.timeframe} swing liquidity used because no fresh same-direction sweep is available`,
    selected.pocEntry
      ? `Entry pinned to ${input.timeframe} volume-profile POC ${profile!.poc.toFixed(priceDecimals(input.pair))}`
      : `Entry placed 25% inside the ${input.timeframe} order block; POC is outside the zone`,
    selected.supplyDemand
      ? `${input.timeframe} supply/demand overlap confirmed`
      : `${input.timeframe} supply/demand overlap unavailable; order-block validity retained`,
    `${input.timeframe} SL beyond ${selected.stop.source} liquidity ${selected.stop.level.toFixed(priceDecimals(input.pair))} with ${selected.stop.buffer.toFixed(priceDecimals(input.pair))} ATR buffer`,
    `${signalLabel}: ${entry.toFixed(priceDecimals(input.pair))}; no market-order conversion`,
    `TPs: ${takeProfits[0].toFixed(priceDecimals(input.pair))} / ${takeProfits[1].toFixed(priceDecimals(input.pair))} / ${takeProfits[2].toFixed(priceDecimals(input.pair))} (1.0R / 1.5R / 3.0R)`,
  );
  if (selected.selection === "best-valid") {
    setupNotes.push(`Best-valid fallback selected; missing optional confluence: ${missedGates.join(", ") || "none"}`);
  }

  const supporting = selected.structureAligned ? 1 : 0;
  const checks: InstitutionalTimeframeCheck[] = [
    {
      timeframe: input.timeframe,
      role: "analysis/setup/liquidity",
      direction,
      score: selected.score,
      confidence,
      candleCount: input.candles.length,
      available: true,
    },
  ];

  return {
    setup: {
      pair: input.pair,
      timeframe: input.timeframe,
      timestamp: input.candles.at(-1)!.time,
      direction,
      orderType: "limit" as const,
      signalLabel,
      entry,
      stopLoss,
      takeProfit1: takeProfits[0],
      takeProfit2: takeProfits[1],
      takeProfit3: takeProfits[2],
      riskPips,
      rewardPips,
      riskReward,
      zone,
      entryCandle: {
        type: "institutional" as const,
        direction: (direction === "long" ? "bullish" : "bearish") as "bullish" | "bearish",
        probability: selected.score,
        reason: selected.pocEntry
          ? `Validated ${input.timeframe} order block with POC entry`
          : `Validated ${input.timeframe} order block with a 25% zone entry`,
      },
      confluences: {
        roundNumber: false,
        supertrendAligned: false,
        rsiAligned: false,
        smaAligned: false,
        vwapAligned: false,
        orderBlockNear: true,
        fvgNear: fvgOverlap,
        structureAligned: selected.structureAligned,
        premiumDiscountAligned: selected.premiumDiscountAligned,
        liquiditySweepAligned: selected.block.sweep != null,
        volumeProfileAligned: selected.volumeProfileAligned,
        session: session.name,
        sessionFavorable: session.favorable,
      },
      volumeProfile: profile,
      confidence,
      score: selected.score,
      setupId: [
        selected.selection,
        input.pair,
        input.timeframe,
        direction,
        selected.block.formedAt,
        selected.block.bottom.toFixed(8),
        selected.block.top.toFixed(8),
      ].join(":"),
      riskTimeframe: input.timeframe,
      riskBasis: `${input.timeframe} liquidity SL + ATR buffer + 1.0R / 1.5R / 3.0R TPs`,
      notes: setupNotes,
      confirmation: {
        status: selected.selection === "institutional" && selected.structureAligned ? "strong" : "partial",
        scoreAdjustment: 0,
        supporting,
        opposing: 0,
        unavailable: 1 - supporting,
        checks,
        notes: [
          selected.structureAligned
            ? `${input.timeframe} SMC structure: aligned`
            : `${input.timeframe} SMC structure: not aligned; valid order block used`,
          `${input.timeframe} setup and liquidity: validated`,
          `${input.timeframe} limit entry: ${selected.pocEntry ? "POC" : "25% inside order block"}`,
        ],
      },
      institutional: {
        analysisTimeframe: input.timeframe,
        setupTimeframe: input.timeframe,
        entryTimeframe: input.timeframe,
        liquidityTimeframe: input.timeframe,
        selection: selected.selection,
        missedGates,
        structure,
        premiumDiscount: pd,
        supplyDemand: selected.supplyDemand,
        orderBlock: selected.block,
        volumeProfile: profile,
        pocEntry: selected.pocEntry,
        liquidityLevel: selected.stop.level,
        atrBuffer: selected.stop.buffer,
        gates: {
          institutionalOrderBlock: true,
          displacement: true,
          fvgOverlap,
          liquiditySweep: selected.block.sweep != null,
          freshUnmitigated: true,
          structureAligned: selected.structureAligned,
          premiumDiscount: selected.premiumDiscountAligned,
          volumeProfile: selected.volumeProfileAligned,
          pocAligned: selected.pocEntry,
          selectedTfLiquidityStop: true,
          limitStillReachable: true,
        },
      },
      priceVerification: priceVerification(input.verifiedPrice),
    },
    reason: "",
    notes: setupNotes,
  };
  });

  return {
    setup: setups[0]?.setup ?? null,
    setups: setups.map((result) => result.setup),
    reason: "",
    notes: setups.flatMap((result) => result.notes),
  };
}