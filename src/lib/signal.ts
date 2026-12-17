import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { OrderFlowSummary } from "@/lib/order-flow";

// ============================================================================
// APA-ONLY ENGINE — MULTI-TIMEFRAME (HTF confluence + LTF entry mechanics)
//
//   D1   → regime filter (soft: counter-D1 setups are returned, penalized,
//           flagged d1Conflict, capped at MEDIUM confidence)
//   H4   → bias + HTF targets
//   H1   → bias + HTF sweep/BOS + targets
//   TF   → entry mechanics: sweep → BOS → retest → entry level, SL, TP
//
// All entries are simulated limit-order proposals. No market orders.
// ============================================================================

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";
export type SniperMode = "scoring" | "strict";

export type ApaPatternType = "OBR" | "OBC" | "BBR" | "BBC1" | "BBC2";
export type InvalidationXType = "type1-standard" | "type2-extended";
export type NewInvalidationType = "type1-minor" | "type2-major" | "type3-complete";
export type StructureRetestType = "main" | "major";
export type MarketRegime = "uptrend" | "downtrend" | "consolidation";

export interface FibonacciData {
  swingStart: number;
  swingEnd: number;
  range: number;
  direction: SignalDirection;
  ret_0_5: number;
  ret_0_618: number;
  ext_1_272: number;
  ext_1_618: number;
  ext_2_0: number;
  tp1: number;
  tp2: number;
  tp3: number;
}

export interface InstitutionalSweep {
  level: number;
  extreme: number;
  index: number;
}

export interface InstitutionalBreak {
  level: number;
  index: number;
}

export interface InstitutionalMeta {
  strategy: "APA_HORIZONTAL_LEVELS";
  pattern: ApaPatternType;
  strict: boolean;
  provisional: boolean;
  poiType: "horizontal-level";
  entryLevel: "limit";
  immediate: false;
  horizontalLevel: number;
  horizontalLevelType: "high" | "low";
  horizontalLevelTouches: number;
  liquiditySweep: InstitutionalSweep | null;
  breakOfStructure: InstitutionalBreak | null;
  retestIndex: number | null;
  /** Entry-timeframe structure trend (historical key name for the chart). */
  m15Trend: string;
  h1Trend: string;
  h4Trend: string;
  d1Trend: string;
  /** Higher-timeframe sweep confirmed on H1 (if any). */
  h1Sweep: InstitutionalSweep | null;
  /** Higher-timeframe BOS confirmed on H1 (if any). */
  h1Break: InstitutionalBreak | null;
  /** True when the chosen direction opposes the D1 structure trend. */
  d1Conflict: boolean;
  marketRegime: MarketRegime;
  sniperMode: SniperMode;
  orderFlow: OrderFlowSummary | null;
  simulatedOnly: true;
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
  confidence: "HIGH" | "MEDIUM";
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: InstitutionalMeta;
}

export interface UsdStrength {
  score: number;
  bias: "usd-strong" | "usd-weak" | "mixed";
  details: { pair: string; d1: string; h4: string; vote: number }[];
}

export interface LockedSetup {
  setupId: string;
  pair: string;
  direction: SignalDirection;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  zoneTop: number;
  zoneBottom: number;
  zoneType: "demand" | "supply";
  createdAt: number;
  originalNotes?: string[];
  originalInstitutional?: InstitutionalMeta;
  originalConfidence?: "HIGH" | "MEDIUM";
  originalScore?: number;
}

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
  fvgs?: any[];
  orderBlocks?: any[];
  liquiditySweeps?: any[];
  usdStrength?: UsdStrength;
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  currentPrice: number;
  mtf?: MTFContext;
  verifiedPrice?: VerifiedPrice;
  d1Candles?: Candle[];
  h4Candles?: Candle[];
  h1Candles?: Candle[];
  m15Candles?: Candle[];
  m15Overlays?: Overlays;
  m1Candles?: Candle[];
  sniperMode?: SniperMode;
  lockedSetup?: LockedSetup | null;
  orderFlow?: OrderFlowSummary | null;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

interface HorizontalLevel {
  price: number;
  kind: "high" | "low";
  index: number;
  time: number;
  touches: number;
}

interface ApaAnalysis {
  direction: SignalDirection;
  pattern: ApaPatternType;
  strict: boolean;
  sweptLevel: number | null;
  breakLevel: number | null;
  entryLevel: number;
  levelType: "high" | "low";
  retest: boolean;
  reason: string;
}

function roundTo(pair: string, value: number): number {
  return Number(value.toFixed(priceDecimals(pair)));
}

function safePipSize(pair: string): number {
  const size = pipSize(pair);
  return Number.isFinite(size) && size > 0 ? size : 0.0001;
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;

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

  return total / period;
}

function getHorizontalLevels(candles: Candle[]): HorizontalLevel[] {
  if (candles.length < 10) return [];

  const swings = detectSwingPoints(candles, 2) as HorizontalLevel[];
  const valid = swings.filter(
    (s) =>
      Number.isFinite(s.price) &&
      Number.isFinite(s.index) &&
      (s.kind === "high" || s.kind === "low"),
  );

  const levels: HorizontalLevel[] = [];

  for (const swing of valid) {
    const tolerance = Math.max(
      Math.abs(swing.price) * 0.00005,
      1e-9,
    );

    const touches = candles.filter(
      (c) =>
        Math.abs(c.high - swing.price) <= tolerance ||
        Math.abs(c.low - swing.price) <= tolerance,
    ).length;

    levels.push({
      price: swing.price,
      kind: swing.kind,
      index: swing.index,
      time: swing.time ?? candles[swing.index]?.time ?? 0,
      touches,
    });
  }

  return levels.sort((a, b) => b.index - a.index);
}

function getStructureTrend(candles: Candle[], supplied?: any): string {
  if (supplied?.trend) return String(supplied.trend);
  if (candles.length < 20) return "neutral";

  try {
    return String(detectMarketStructure(candles).trend ?? "neutral");
  } catch {
    return "neutral";
  }
}

function detectRegime(candles: Candle[]): MarketRegime {
  if (candles.length < 30) return "consolidation";

  const trend = getStructureTrend(candles);

  if (trend === "bullish") return "uptrend";
  if (trend === "bearish") return "downtrend";

  return "consolidation";
}

function findRecentSweep(
  candles: Candle[],
  levels: HorizontalLevel[],
  direction: SignalDirection,
): { index: number; level: number; extreme: number } | null {
  const start = Math.max(2, candles.length - 30);

  for (let i = candles.length - 2; i >= start; i--) {
    const candle = candles[i];

    const candidates = levels.filter(
      (level) =>
        level.index < i &&
        (direction === "long" ? level.kind === "low" : level.kind === "high"),
    );

    for (const level of candidates) {
      if (direction === "long") {
        if (candle.low < level.price && candle.close > level.price) {
          return {
            index: i,
            level: level.price,
            extreme: candle.low,
          };
        }
      } else if (candle.high > level.price && candle.close < level.price) {
        return {
          index: i,
          level: level.price,
          extreme: candle.high,
        };
      }
    }
  }

  return null;
}

function findBreakAfterSweep(
  candles: Candle[],
  sweepIndex: number,
  direction: SignalDirection,
): { index: number; level: number } | null {
  const before = candles.slice(Math.max(0, sweepIndex - 10), sweepIndex + 1);
  if (before.length < 2) return null;

  const level = direction === "long"
    ? Math.max(...before.map((c) => c.high))
    : Math.min(...before.map((c) => c.low));

  for (let i = sweepIndex + 1; i < candles.length; i++) {
    const candle = candles[i];
    const body = Math.abs(candle.close - candle.open);

    if (direction === "long") {
      if (candle.close > level && candle.close > candle.open && body > 0) {
        return { index: i, level };
      }
    } else if (candle.close < level && candle.close < candle.open && body > 0) {
      return { index: i, level };
    }
  }

  return null;
}

function findRetest(
  candles: Candle[],
  startIndex: number,
  level: number,
  direction: SignalDirection,
  tolerance: number,
): number {
  for (let i = startIndex + 1; i < candles.length; i++) {
    const candle = candles[i];

    if (direction === "long") {
      if (
        candle.low <= level + tolerance &&
        candle.close >= level
      ) return i;
    } else if (
      candle.high >= level - tolerance &&
      candle.close <= level
    ) return i;
  }

  return -1;
}

function selectEntryLevel(
  levels: HorizontalLevel[],
  direction: SignalDirection,
  currentPrice: number,
  fallback: number,
): HorizontalLevel {
  const candidates = levels.filter((level) =>
    direction === "long"
      ? level.kind === "low" && level.price < currentPrice
      : level.kind === "high" && level.price > currentPrice,
  );

  candidates.sort((a, b) =>
    Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice),
  );

  if (candidates.length > 0) return candidates[0];

  return {
    price: fallback,
    kind: direction === "long" ? "low" : "high",
    index: 0,
    time: 0,
    touches: 0,
  };
}

function getOpposingTargets(
  levels: HorizontalLevel[],
  direction: SignalDirection,
  entry: number,
  risk: number,
): number[] {
  const targets = levels
    .filter((level) =>
      direction === "long"
        ? level.kind === "high" && level.price > entry
        : level.kind === "low" && level.price < entry,
    )
    .map((level) => level.price)
    .filter((price) => Math.abs(price - entry) >= risk)
    .sort((a, b) =>
      direction === "long" ? a - b : b - a,
    );

  return Array.from(new Set(targets.map((v) => Number(v.toFixed(8)))));
}

function makeZone(
  direction: SignalDirection,
  top: number,
  bottom: number,
  index: number,
  time: number,
  currentPrice: number,
  invalidation: number,
): SupplyDemandZone {
  const high = Math.max(top, bottom);
  const low = Math.min(top, bottom);

  return {
    type: direction === "long" ? "demand" : "supply",
    top: high,
    bottom: low,
    index,
    formedAt: time * 1000,
    swingHigh: direction === "long" ? invalidation : high,
    swingLow: direction === "long" ? low : invalidation,
    distanceToPrice: Math.abs(currentPrice - (high + low) / 2),
    atZone: currentPrice >= low && currentPrice <= high,
  } as unknown as SupplyDemandZone;
}

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (
    !candles ||
    candles.length < 20 ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    return {
      setup: null,
      reason: "Insufficient valid candle or price data.",
      notes: [],
    };
  }

  // ------------------------------------------------------------------
  // Entry-timeframe candle set.
  //
  // The APA entry mechanics (sweep / BOS / retest / entry level) run on
  // the SELECTED analysis timeframe — not on a hardcoded M15 series.
  // ------------------------------------------------------------------
  const entryCandles = candles;

  const h1Candles = input.h1Candles && input.h1Candles.length >= 20
    ? input.h1Candles
    : [];

  const h4Candles = input.h4Candles && input.h4Candles.length >= 20
    ? input.h4Candles
    : [];

  const d1Candles = input.d1Candles && input.d1Candles.length >= 20
    ? input.d1Candles
    : [];

  const lastCandle = entryCandles[entryCandles.length - 1];
  const atr =
    calcATR(entryCandles) ||
    Math.max(lastCandle.high - lastCandle.low, safePipSize(pair));
  const atrEntry = atr;
  const pip = safePipSize(pair);

  const levels = getHorizontalLevels(entryCandles);
  const h1Levels = h1Candles.length >= 20 ? getHorizontalLevels(h1Candles) : [];
  const h4Levels = h4Candles.length >= 20 ? getHorizontalLevels(h4Candles) : [];

  const recent = entryCandles.slice(-40);
  const recentHigh = Math.max(...recent.map((c) => c.high));
  const recentLow = Math.min(...recent.map((c) => c.low));

  const entryTrend = getStructureTrend(entryCandles, mtf?.m15Structure);
  const h1Trend = getStructureTrend(h1Candles, mtf?.h1Structure);
  const h4Trend = getStructureTrend(h4Candles, mtf?.h4Structure);
  const d1Trend = getStructureTrend(d1Candles, mtf?.d1Structure);

  // ------------------------------------------------------------------
  // Direction selection — entry TF → H1 → H4 cascade, last candle fallback.
  // ------------------------------------------------------------------
  let direction: SignalDirection;

  if (entryTrend === "bullish" && h1Trend !== "bearish") {
    direction = "long";
  } else if (entryTrend === "bearish" && h1Trend !== "bullish") {
    direction = "short";
  } else if (h1Trend === "bullish" && h4Trend !== "bearish") {
    direction = "long";
  } else if (h1Trend === "bearish" && h4Trend !== "bullish") {
    direction = "short";
  } else {
    direction = lastCandle.close >= lastCandle.open ? "long" : "short";
  }

  // ------------------------------------------------------------------
  // D1 regime filter — SOFT.
  //
  // A counter-D1 setup is still produced, but flagged d1Conflict and
  // penalized on the score. It can never reach HIGH confidence.
  // ------------------------------------------------------------------
  const d1Expected = direction === "long" ? "bullish" : "bearish";
  const d1Opposite = direction === "long" ? "bearish" : "bullish";
  const d1Conflict = d1Trend === d1Opposite;

  // ------------------------------------------------------------------
  // Entry-TF sweep / BOS / retest.
  // ------------------------------------------------------------------
  const sweep = findRecentSweep(entryCandles, levels, direction);
  const breakData = sweep
    ? findBreakAfterSweep(entryCandles, sweep.index, direction)
    : null;

  const entryLevel = selectEntryLevel(
    levels,
    direction,
    currentPrice,
    direction === "long" ? recentLow : recentHigh,
  );

  const tolerance = Math.max(atrEntry * 0.15, pip * 2);

  const retestIndex = breakData
    ? findRetest(
        entryCandles,
        breakData.index,
        breakData.level,
        direction,
        tolerance,
      )
    : -1;

  // ------------------------------------------------------------------
  // H1 confirmation — a higher-timeframe sweep and/or BOS.
  // ------------------------------------------------------------------
  const h1Sweep = h1Candles.length >= 20
    ? findRecentSweep(h1Candles, h1Levels, direction)
    : null;

  const h1Break = h1Sweep
    ? findBreakAfterSweep(h1Candles, h1Sweep.index, direction)
    : null;

  const entryStrict = Boolean(sweep && breakData && retestIndex >= 0);
  const h1Confirmed = Boolean(h1Sweep && h1Break);
  const strict = entryStrict || h1Confirmed;

  const pattern: ApaPatternType = strict
    ? direction === "long" ? "OBR" : "OBC"
    : direction === "long" ? "BBR" : "BBC1";

  // ------------------------------------------------------------------
  // Limit entry — must be on the correct side of current price.
  // ------------------------------------------------------------------
  let entry = entryLevel.price;

  if (direction === "long" && entry >= currentPrice) {
    entry = currentPrice - Math.max(atrEntry * 0.25, pip * 2);
  }

  if (direction === "short" && entry <= currentPrice) {
    entry = currentPrice + Math.max(atrEntry * 0.25, pip * 2);
  }

  const zoneHalfWidth = Math.max(atrEntry * 0.08, pip);
  const zoneTop = entry + zoneHalfWidth;
  const zoneBottom = entry - zoneHalfWidth;

  // ------------------------------------------------------------------
  // Invalidation — nearest adverse extreme on the entry TF, plus the
  // H1 sweep extreme if present.
  // ------------------------------------------------------------------
  const invalidationParts: number[] = [];

  if (sweep) invalidationParts.push(sweep.extreme);
  if (h1Sweep) invalidationParts.push(h1Sweep.extreme);
  invalidationParts.push(direction === "long" ? recentLow : recentHigh);
  invalidationParts.push(direction === "long" ? entry - pip : entry + pip);

  const invalidation = direction === "long"
    ? Math.min(...invalidationParts)
    : Math.max(...invalidationParts);

  const stopBuffer = Math.max(atrEntry * 0.2, pip * 2);
  let stopLoss = direction === "long"
    ? invalidation - stopBuffer
    : invalidation + stopBuffer;

  let risk = Math.abs(entry - stopLoss);

  if (!Number.isFinite(risk) || risk < pip * 2) {
    risk = Math.max(atrEntry, pip * 5);
    stopLoss = direction === "long" ? entry - risk : entry + risk;
  }

  // ------------------------------------------------------------------
  // HTF target pool — H4 + H1 + entry-TF opposing swings.
  // ------------------------------------------------------------------
  const targetPool = [...h4Levels, ...h1Levels, ...levels];

  const structuralTargets = getOpposingTargets(
    targetPool,
    direction,
    entry,
    risk,
  );

  const sign = direction === "long" ? 1 : -1;

  const target1 = structuralTargets[0] ??
    entry + sign * risk * 1.5;

  const target2 = structuralTargets.find(
    (price) => sign * (price - target1) >= risk * 0.5,
  ) ?? entry + sign * risk * 2.5;

  const target3 = structuralTargets.find(
    (price) => sign * (price - target2) >= risk * 0.5,
  ) ?? entry + sign * risk * 3.5;

  const tp1 = direction === "long"
    ? Math.max(target1, entry + risk)
    : Math.min(target1, entry - risk);

  const tp2 = direction === "long"
    ? Math.max(target2, tp1 + risk * 0.5)
    : Math.min(target2, tp1 - risk * 0.5);

  const tp3 = direction === "long"
    ? Math.max(target3, tp2 + risk * 0.5)
    : Math.min(target3, tp2 - risk * 0.5);

  const riskPips = Math.max(1, Math.round(risk / pip));
  const toPips = (price: number) =>
    Math.max(1, Math.round(Math.abs(price - entry) / pip));

  const rewardPips: [number, number, number] = [
    toPips(tp1),
    toPips(tp2),
    toPips(tp3),
  ];

  const rr = (reward: number) =>
    `1:${(reward / riskPips).toFixed(2)}`;

  const riskReward: [string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[1]),
    rr(rewardPips[2]),
  ];

  // ------------------------------------------------------------------
  // HTF-weighted score (soft D1).
  //
  //   base                                 45
  //   entry-TF sweep                        15
  //   entry-TF BOS                          15
  //   entry-TF retest                       10
  //   entry-TF touches >= 2                  5
  //   entry-TF trend agrees                  5
  //   H1 trend agrees                        5
  //   H4 trend agrees                       10
  //   D1 trend agrees  (only if !d1Conflict) 10
  //   H1 sweep                              15
  //   H1 BOS                                15
  //   d1Conflict penalty                   -20
  //                                       -----
  //   theoretical max                      150  → clamped to 100
  //   counter-D1 ceiling (penalty)         130  → still clamps at 100
  //
  // The -20 penalty is what distinguishes a counter-D1 setup from an
  // aligned one when both otherwise score the same. d1Conflict also
  // forces confidence to MEDIUM (see below).
  // ------------------------------------------------------------------
  const expectedEntry = direction === "long" ? "bullish" : "bearish";

  const scoreRaw =
    45 +
    (sweep ? 15 : 0) +
    (breakData ? 15 : 0) +
    (retestIndex >= 0 ? 10 : 0) +
    (entryLevel.touches >= 2 ? 5 : 0) +
    (entryTrend === expectedEntry ? 5 : 0) +
    (h1Trend === expectedEntry ? 5 : 0) +
    (h4Trend === expectedEntry ? 10 : 0) +
    (d1Trend === d1Expected ? 10 : 0) +
    (h1Sweep ? 15 : 0) +
    (h1Break ? 15 : 0) -
    (d1Conflict ? 20 : 0);

  const score = Math.min(100, Math.max(0, scoreRaw));

  // Confidence — HIGH requires strict AND no D1 conflict AND score >= 85.
  const confidence: "HIGH" | "MEDIUM" =
    strict && !d1Conflict && score >= 85 ? "HIGH" : "MEDIUM";

  const signalLabel: SignalLabel =
    direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  const zone = makeZone(
    direction,
    zoneTop,
    zoneBottom,
    entryLevel.index,
    entryLevel.time || lastCandle.time,
    currentPrice,
    invalidation,
  );

  // ------------------------------------------------------------------
  // Fibonacci — derived from the final stop / TP3 range.
  // ------------------------------------------------------------------
  const swingStart = stopLoss;
  const swingEnd = tp3;
  const fibRange = Math.abs(swingEnd - swingStart);

  const fibonacci: FibonacciData = {
    swingStart: roundTo(pair, swingStart),
    swingEnd: roundTo(pair, swingEnd),
    range: roundTo(pair, fibRange),
    direction,
    ret_0_5: roundTo(pair, swingEnd - sign * fibRange * 0.5),
    ret_0_618: roundTo(pair, swingEnd - sign * fibRange * 0.618),
    ext_1_272: roundTo(pair, tp1),
    ext_1_618: roundTo(pair, tp2),
    ext_2_0: roundTo(pair, tp3),
    tp1: roundTo(pair, tp1),
    tp2: roundTo(pair, tp2),
    tp3: roundTo(pair, tp3),
  };

  const notes = [
    "APA multi-timeframe analysis; simulated limit-order proposal only.",
    `Direction: ${direction.toUpperCase()}.`,
    `D1: ${d1Trend}. H4: ${h4Trend}. H1: ${h1Trend}. Entry-TF (${input.timeframe}): ${entryTrend}.`,
    d1Conflict
      ? `D1 regime: CONFLICT — entry is ${direction.toUpperCase()} but D1 is ${d1Trend}; score penalized −20, confidence capped at MEDIUM.`
      : `D1 regime: passed (D1 ${d1Trend}; ${d1Trend === d1Expected ? "aligned" : "neutral"}).`,
    `Entry-TF horizontal ${entryLevel.kind} level: ${roundTo(pair, entryLevel.price)}.`,
    `Entry-TF level touches: ${entryLevel.touches}.`,
    `Entry-TF liquidity sweep: ${sweep ? "detected" : "not confirmed"}.`,
    `Entry-TF break of structure: ${breakData ? "detected" : "not confirmed"}.`,
    `Entry-TF retest: ${retestIndex >= 0 ? "detected" : "not confirmed"}.`,
    `H1 sweep: ${h1Sweep ? "detected" : "not confirmed"}.`,
    `H1 BOS: ${h1Break ? "detected" : "not confirmed"}.`,
    `APA classification: ${strict ? "confirmed sequence" : "provisional scenario"}.`,
    `Entry: ${roundTo(pair, entry)}. Stop: ${roundTo(pair, stopLoss)}.`,
    `TP1: ${roundTo(pair, tp1)}. TP2: ${roundTo(pair, tp2)}. TP3: ${roundTo(pair, tp3)}.`,
    `Target pool: H4 swings (${h4Levels.length}) + H1 swings (${h1Levels.length}) + entry-TF swings (${levels.length}).`,
    "Targets are structural HTF/entry-TF references or clearly identified fallback estimates, not validated forecasts.",
  ];

  const institutional: InstitutionalMeta = {
    strategy: "APA_HORIZONTAL_LEVELS",
    pattern,
    strict,
    provisional: !strict,
    poiType: "horizontal-level",
    entryLevel: "limit",
    immediate: false,
    horizontalLevel: roundTo(pair, entryLevel.price),
    horizontalLevelType: entryLevel.kind,
    horizontalLevelTouches: entryLevel.touches,
    liquiditySweep: sweep
      ? {
          level: roundTo(pair, sweep.level),
          extreme: roundTo(pair, sweep.extreme),
          index: sweep.index,
        }
      : null,
    breakOfStructure: breakData
      ? {
          level: roundTo(pair, breakData.level),
          index: breakData.index,
        }
      : null,
    retestIndex: retestIndex >= 0 ? retestIndex : null,
    // Kept under the historical key for the chart component:
    m15Trend: entryTrend,
    h1Trend,
    h4Trend,
    d1Trend,
    h1Sweep: h1Sweep
      ? {
          level: roundTo(pair, h1Sweep.level),
          extreme: roundTo(pair, h1Sweep.extreme),
          index: h1Sweep.index,
        }
      : null,
    h1Break: h1Break
      ? {
          level: roundTo(pair, h1Break.level),
          index: h1Break.index,
        }
      : null,
    d1Conflict,
    marketRegime: detectRegime(entryCandles),
    sniperMode: input.sniperMode ?? "scoring",
    orderFlow: input.orderFlow ?? null,
    simulatedOnly: true,
  };

  const setup: TradingSignal = {
    pair,
    timeframe: input.timeframe,
    timestamp: lastCandle.time,
    direction,
    orderType: "limit",
    signalLabel,
    entry: roundTo(pair, entry),
    stopLoss: roundTo(pair, stopLoss),
    takeProfit1: roundTo(pair, tp1),
    takeProfit2: roundTo(pair, tp2),
    takeProfit3: roundTo(pair, tp3),
    riskPips,
    rewardPips,
    riskReward,
    confidence,
    score,
    notes,
    zone,
    fibonacci,
    institutional,
  };

  const reasonPrefix = d1Conflict
    ? "Counter-D1 provisional scenario"
    : strict
      ? "APA sequence identified"
      : "Provisional APA scenario";

  return {
    setup,
    reason: `${reasonPrefix}: ${signalLabel} at ${roundTo(pair, entry)}. This is a paper-analysis proposal, not a live execution instruction.`,
    notes: [],
  };
}