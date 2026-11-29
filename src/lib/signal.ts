import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize } from "@/lib/pairs";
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

export type SignalDirection = "long" | "short";
export type OrderType = "limit";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type Confidence = "HIGH" | "MEDIUM";
export type InstitutionalTimeframe = "4H" | "1H" | "15m";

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
  sweep: LiquiditySweep;
  structureEvent: StructureEvent;
}

export interface InstitutionalTimeframeCheck {
  timeframe: InstitutionalTimeframe;
  role: "bias" | "setup/liquidity" | "entry confirmation";
  direction: SignalDirection;
  score: number;
  confidence: Confidence;
  candleCount: number;
  available: true;
}

export interface InstitutionalMetadata {
  biasTimeframe: "4H";
  setupTimeframe: "1H";
  entryTimeframe: "15m";
  liquidityTimeframe: "1H";
  h4Structure: MarketStructure;
  h4PremiumDiscount: PremiumDiscount;
  h4SupplyDemand: SupplyDemandZone;
  orderBlock: InstitutionalOrderBlock;
  h1PremiumDiscount: PremiumDiscount;
  m15Confirmation: {
    type: "BOS" | "CHoCH" | "liquidity_sweep";
    event: StructureEvent | null;
    sweep: LiquiditySweep | null;
  };
  liquidityLevel: number;
  atrBuffer: number;
  gates: {
    h4Bias: true;
    h4SupplyDemand: true;
    institutionalOrderBlock: true;
    displacement: true;
    fvgOverlap: true;
    liquiditySweep: true;
    freshUnmitigated: true;
    premiumDiscount: true;
    volumeProfile: true;
    m15Confirmation: true;
    h1LiquidityStop: true;
    limitStillReachable: true;
  };
}

export interface TradingSignal {
  pair: string;
  timeframe: "15m";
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
  volumeProfile: VolumeProfile;
  confidence: Confidence;
  score: number;
  setupId: string;
  riskTimeframe: "1H";
  riskBasis: string;
  notes: string[];
  confirmation: {
    status: "strong";
    scoreAdjustment: 0;
    supporting: 3;
    opposing: 0;
    unavailable: 0;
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
  candles: Record<InstitutionalTimeframe, Candle[]>;
  overlays: Record<InstitutionalTimeframe, Overlays>;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

interface H4Bias {
  direction: SignalDirection;
  structure: MarketStructure;
  premiumDiscount: PremiumDiscount;
  event: StructureEvent;
  smaAligned: boolean;
}

interface M15Confirmation {
  type: "BOS" | "CHoCH" | "liquidity_sweep";
  event: StructureEvent | null;
  sweep: LiquiditySweep | null;
}

interface LiquidityStop {
  stopLoss: number;
  level: number;
  buffer: number;
  atr: number;
  source: "sweep" | "swing";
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

function evaluateH4Bias(input: InstitutionalSignalInput): H4Bias | null {
  const candles = input.candles["4H"];
  const overlays = input.overlays["4H"];
  const structure = detectMarketStructure(candles);
  const pd = premiumDiscount(candles, 60);
  const event = structure.lastEvent;
  if (!pd || !event || structure.trend === "neutral" || event.index < candles.length - 20) {
    return null;
  }

  const direction: SignalDirection | null =
    structure.trend === "bullish" && event.direction === "bullish"
      ? "long"
      : structure.trend === "bearish" && event.direction === "bearish"
        ? "short"
        : null;
  if (direction === null) return null;
  if (direction === "long" && pd.position > 0.55) return null;
  if (direction === "short" && pd.position < 0.45) return null;

  const sma9 = overlays.sma9.at(-1)?.value;
  const sma21 = overlays.sma21.at(-1)?.value;
  const smaAligned =
    sma9 != null &&
    sma21 != null &&
    (direction === "long" ? sma9 > sma21 : sma9 < sma21);
  if (!smaAligned) return null;

  return { direction, structure, premiumDiscount: pd, event, smaAligned };
}

function detectInstitutionalOrderBlocks(candles: Candle[]): InstitutionalOrderBlock[] {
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
    if (range < avgRange * 1.25 || body < range * 0.55) continue;

    const bullish = displacement.close > displacement.open;
    const bearish = displacement.close < displacement.open;
    if (!bullish && !bearish) continue;
    if (bullish && displacement.close < displacement.low + range * 0.7) continue;
    if (bearish && displacement.close > displacement.high - range * 0.3) continue;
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
    if (fvgSize < avgRange * 0.2) continue;
    if (zoneOverlap({ top, bottom }, { top: fvgTop, bottom: fvgBottom }) <= 0) continue;

    const sweeps = detectLiquiditySweeps(candles.slice(0, i + 1), 10);
    const sweep = sweeps
      .filter((candidate) => candidate.side === (bullish ? "sell_side" : "buy_side"))
      .at(-1);
    if (!sweep || i - sweep.index > 10) continue;

    const priorStructure = detectMarketStructure(priorCandles);
    const eventType: StructureEvent["type"] = bullish
      ? priorStructure.trend === "bullish"
        ? "BOS"
        : "CHoCH"
      : priorStructure.trend === "bearish"
        ? "BOS"
        : "CHoCH";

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

  return blocks
    .filter((block) => block.displacementIndex >= candles.length - 40)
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

function evaluateM15Confirmation(
  candles: Candle[],
  direction: SignalDirection,
  zone: Pick<SupplyDemandZone, "top" | "bottom">,
): M15Confirmation | null {
  if (candles.length < 30) return null;
  const latest = candles.at(-1)!;
  if (direction === "long" && latest.close <= zone.top) return null;
  if (direction === "short" && latest.close >= zone.bottom) return null;

  const structure = detectMarketStructure(candles);
  const matchingEvent = structure.events
    .filter((event) => event.direction === (direction === "long" ? "bullish" : "bearish"))
    .at(-1);
  const recentMatching =
    matchingEvent != null && matchingEvent.index >= candles.length - 12 ? matchingEvent : null;
  const opposingEvent = structure.events
    .filter((event) => event.direction === (direction === "long" ? "bearish" : "bullish"))
    .at(-1);
  if (opposingEvent && opposingEvent.index >= candles.length - 6) return null;

  const sweeps = detectLiquiditySweeps(candles, 20);
  const matchingSweep = sweeps
    .filter((sweep) => sweep.side === (direction === "long" ? "sell_side" : "buy_side"))
    .at(-1);
  const recentSweep =
    matchingSweep != null && matchingSweep.index >= candles.length - 12 ? matchingSweep : null;
  const opposingSweep = sweeps
    .filter((sweep) => sweep.side === (direction === "long" ? "buy_side" : "sell_side"))
    .at(-1);
  if (opposingSweep && opposingSweep.index >= candles.length - 6) return null;

  if (!recentMatching && !recentSweep) return null;
  return {
    type: recentMatching?.type ?? "liquidity_sweep",
    event: recentMatching,
    sweep: recentSweep,
  };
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

  const sweepCandle = candles[block.sweep.index];
  if (sweepCandle) {
    candidates.push({
      price: direction === "long" ? sweepCandle.low : sweepCandle.high,
      source: "sweep",
      index: block.sweep.index,
    });
  }

  for (const swing of detectSwingPoints(candles, 2)) {
    if (swing.index > block.displacementIndex || swing.index < candles.length - 50) continue;
    if (direction === "long" && swing.kind !== "low") continue;
    if (direction === "short" && swing.kind !== "high") continue;
    candidates.push({ price: swing.price, source: "swing", index: swing.index });
  }

  const valid = candidates
    .filter((candidate) =>
      direction === "long" ? candidate.price < entry : candidate.price > entry,
    )
    .map((candidate) => ({
      ...candidate,
      distance: Math.abs(entry - candidate.price) + buffer,
    }))
    .filter((candidate) => candidate.distance >= atr * 0.75 && candidate.distance <= atr * 6)
    .sort((a, b) =>
      direction === "long"
        ? b.price - a.price
        : a.price - b.price,
    );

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

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, reason: "A verified live price is required.", notes };
  }
  if (input.verifiedPrice && !input.verifiedPrice.ok) {
    return {
      setup: null,
      reason: input.verifiedPrice.reason || "Price could not be cross-validated.",
      notes,
    };
  }
  if (
    input.candles["4H"].length < 120 ||
    input.candles["1H"].length < 100 ||
    input.candles["15m"].length < 100
  ) {
    return {
      setup: null,
      reason: "Insufficient closed H4, H1, or M15 market data for an institutional setup.",
      notes,
    };
  }

  const bias = evaluateH4Bias(input);
  if (!bias) {
    return {
      setup: null,
      reason: "H4 structure, premium/discount, and SMA bias do not agree on a directional setup.",
      notes,
    };
  }

  const blocks = detectInstitutionalOrderBlocks(input.candles["1H"]);
  const h4Zones = input.overlays["4H"].sdZones.filter((zone) =>
    bias.direction === "long" ? zone.type === "demand" : zone.type === "supply",
  );
  if (blocks.length === 0 || h4Zones.length === 0) {
    return {
      setup: null,
      reason: "No fresh H1 institutional order block overlaps an H4 supply/demand zone.",
      notes,
    };
  }

  const h1PremiumDiscount = premiumDiscount(input.candles["1H"], 60);
  const h1Profile = input.overlays["1H"].volumeProfile;
  const h1Atr = calcATR(input.candles["1H"], 14);
  if (!h1PremiumDiscount || h1Atr <= 0 || !h1Profile) {
    return {
      setup: null,
      reason: "H1 premium/discount, ATR, or volume-profile data is unavailable.",
      notes,
    };
  }

  const candidates: {
    block: InstitutionalOrderBlock;
    h4Zone: SupplyDemandZone;
    entry: number;
    stop: LiquidityStop;
    m15: M15Confirmation;
    score: number;
    overlapRatio: number;
  }[] = [];

  for (const block of blocks) {
    if (bias.direction === "long" && block.type !== "bullish") continue;
    if (bias.direction === "short" && block.type !== "bearish") continue;

    const center = (block.top + block.bottom) / 2;
    if (bias.direction === "long" && center > h1PremiumDiscount.equilibrium) continue;
    if (bias.direction === "short" && center < h1PremiumDiscount.equilibrium) continue;
    if (!volumeProfileAligned(bias.direction, block, h1Profile, h1Atr)) continue;

    const h4Zone = h4Zones
      .map((zone) => ({
        zone,
        overlap: zoneOverlap(zone, block),
      }))
      .filter(({ zone, overlap }) =>
        overlap > 0 && zone.formedAt <= block.formedAt,
      )
      .sort((a, b) =>
        b.overlap / Math.min(b.zone.top - b.zone.bottom, block.top - block.bottom) -
        a.overlap / Math.min(a.zone.top - a.zone.bottom, block.top - block.bottom),
      )[0]?.zone;
    if (!h4Zone) continue;
    const overlapRatio =
      zoneOverlap(h4Zone, block) /
      Math.min(h4Zone.top - h4Zone.bottom, block.top - block.bottom);
    if (overlapRatio < 0.25) continue;

    const height = block.top - block.bottom;
    const entry =
      bias.direction === "long"
        ? block.top - height * 0.25
        : block.bottom + height * 0.25;
    const distance = Math.abs(input.currentPrice - entry);
    if (distance < Math.max(h1Atr * 0.1, pipSize(input.pair) * 3)) continue;
    if (distance > h1Atr * 6) continue;
    if (bias.direction === "long" && entry >= input.currentPrice) continue;
    if (bias.direction === "short" && entry <= input.currentPrice) continue;
    if (entry < block.bottom || entry > block.top) continue;

    const m15 = evaluateM15Confirmation(input.candles["15m"], bias.direction, block);
    if (!m15) continue;
    const stop = buildLiquidityStop(input.pair, bias.direction, entry, input.candles["1H"], block);
    if (!stop) continue;

    let score = 80;
    if (bias.event.type === "BOS") score += 3;
    if (overlapRatio >= 0.5) score += 3;
    if (block.displacementIndex - block.sweep.index <= 3) score += 2;
    if (block.fvgTop - block.fvgBottom >= averageRange(input.candles["1H"], 30) * 0.5) score += 2;
    if (Math.abs(center - h1Profile.poc) <= h1Atr * 0.5) score += 3;
    if (m15.event && m15.sweep) score += 3;
    const h4Profile = input.overlays["4H"].volumeProfile;
    if (
      h4Profile?.source === "feed-volume" &&
      center >= h4Profile.val &&
      center <= h4Profile.vah
    ) {
      score += 2;
    }

    candidates.push({
      block,
      h4Zone,
      entry,
      stop,
      m15,
      score: Math.min(96, score),
      overlapRatio,
    });
  }

  if (candidates.length === 0) {
    return {
      setup: null,
      reason: "No H1 zone passes freshness, FVG, sweep, volume-profile, M15 confirmation, and reachable-limit checks.",
      notes,
    };
  }

  candidates.sort((a, b) =>
    b.score - a.score || Math.abs(input.currentPrice - a.entry) - Math.abs(input.currentPrice - b.entry),
  );
  const selected = candidates[0];
  const direction = bias.direction;
  const sign = direction === "long" ? 1 : -1;
  const riskDistance = Math.abs(selected.entry - selected.stop.stopLoss);
  const takeProfits: [number, number, number] = [
    selected.entry + sign * riskDistance,
    selected.entry + sign * riskDistance * 1.5,
    selected.entry + sign * riskDistance * 3,
  ];
  const unit = pipSize(input.pair);
  const riskPips = Math.round(riskDistance / unit);
  const rewardPips: [number, number, number] = [
    Math.round(Math.abs(takeProfits[0] - selected.entry) / unit),
    Math.round(Math.abs(takeProfits[1] - selected.entry) / unit),
    Math.round(Math.abs(takeProfits[2] - selected.entry) / unit),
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
    distanceToPrice: Math.abs(input.currentPrice - selected.entry),
    formedAt: selected.block.formedAt,
    source: "order-block",
    invalidation: "close-beyond-zone",
  };

  notes.push(
    `H4 ${direction.toUpperCase()} bias: ${bias.event.type} ${bias.event.direction}, ${(bias.premiumDiscount.position * 100).toFixed(0)}% of dealing range`,
    `H1 institutional ${zone.type}: ${zone.bottom.toFixed(5)} - ${zone.top.toFixed(5)}`,
    `H1 displacement broke ${selected.block.structureEvent.level.toFixed(5)} and overlaps a ${(selected.block.fvgTop - selected.block.fvgBottom).toFixed(5)} FVG`,
    `H1 ${direction === "long" ? "sell-side" : "buy-side"} liquidity sweep reclaimed before displacement`,
    `H4 supply/demand overlap: ${(selected.overlapRatio * 100).toFixed(0)}%`,
    `H1 volume profile (${h1Profile.source}): POC ${h1Profile.poc.toFixed(5)}, VAH ${h1Profile.vah.toFixed(5)}, VAL ${h1Profile.val.toFixed(5)}`,
    `M15 confirmation: ${selected.m15.type}`,
    `H1 SL beyond ${selected.stop.source} liquidity ${selected.stop.level.toFixed(5)} with ${selected.stop.buffer.toFixed(5)} ATR buffer`,
    `${signalLabel}: ${selected.entry.toFixed(5)}; no market-order conversion`,
    `TPs: ${takeProfits[0].toFixed(5)} / ${takeProfits[1].toFixed(5)} / ${takeProfits[2].toFixed(5)} (1.0R / 1.5R / 3.0R)`,
  );

  const checks: InstitutionalTimeframeCheck[] = [
    {
      timeframe: "4H",
      role: "bias",
      direction,
      score: selected.score,
      confidence,
      candleCount: input.candles["4H"].length,
      available: true,
    },
    {
      timeframe: "1H",
      role: "setup/liquidity",
      direction,
      score: selected.score,
      confidence,
      candleCount: input.candles["1H"].length,
      available: true,
    },
    {
      timeframe: "15m",
      role: "entry confirmation",
      direction,
      score: selected.score,
      confidence,
      candleCount: input.candles["15m"].length,
      available: true,
    },
  ];

  return {
    setup: {
      pair: input.pair,
      timeframe: "15m",
      timestamp: input.candles["15m"].at(-1)!.time,
      direction,
      orderType: "limit",
      signalLabel,
      entry: selected.entry,
      stopLoss: selected.stop.stopLoss,
      takeProfit1: takeProfits[0],
      takeProfit2: takeProfits[1],
      takeProfit3: takeProfits[2],
      riskPips,
      rewardPips,
      riskReward,
      zone,
      entryCandle: {
        type: "institutional",
        direction: direction === "long" ? "bullish" : "bearish",
        probability: selected.score,
        reason: `Validated H1 order block with ${selected.m15.type} M15 confirmation`,
      },
      confluences: {
        roundNumber: false,
        supertrendAligned: false,
        rsiAligned: false,
        smaAligned: bias.smaAligned,
        vwapAligned: false,
        orderBlockNear: true,
        fvgNear: true,
        structureAligned: true,
        premiumDiscountAligned: true,
        liquiditySweepAligned: true,
        volumeProfileAligned: true,
        session: session.name,
        sessionFavorable: session.favorable,
      },
      volumeProfile: h1Profile,
      confidence,
      score: selected.score,
      setupId: [
        "sniper",
        input.pair,
        direction,
        "H1",
        selected.block.formedAt,
        selected.block.bottom.toFixed(8),
        selected.block.top.toFixed(8),
      ].join(":"),
      riskTimeframe: "1H",
      riskBasis: "H1 liquidity SL + ATR buffer + 1.0R / 1.5R / 3.0R TPs",
      notes,
      confirmation: {
        status: "strong",
        scoreAdjustment: 0,
        supporting: 3,
        opposing: 0,
        unavailable: 0,
        checks,
        notes: [
          "H4 bias: aligned",
          "H1 setup and liquidity: validated",
          "M15 entry confirmation: aligned",
        ],
      },
      institutional: {
        biasTimeframe: "4H",
        setupTimeframe: "1H",
        entryTimeframe: "15m",
        liquidityTimeframe: "1H",
        h4Structure: bias.structure,
        h4PremiumDiscount: bias.premiumDiscount,
        h4SupplyDemand: selected.h4Zone,
        orderBlock: selected.block,
        h1PremiumDiscount,
        m15Confirmation: selected.m15,
        liquidityLevel: selected.stop.level,
        atrBuffer: selected.stop.buffer,
        gates: {
          h4Bias: true,
          h4SupplyDemand: true,
          institutionalOrderBlock: true,
          displacement: true,
          fvgOverlap: true,
          liquiditySweep: true,
          freshUnmitigated: true,
          premiumDiscount: true,
          volumeProfile: true,
          m15Confirmation: true,
          h1LiquidityStop: true,
          limitStillReachable: true,
        },
      },
      priceVerification: priceVerification(input.verifiedPrice),
    },
    reason: "",
    notes,
  };
}
