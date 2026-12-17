
import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import {
  detectMarketStructure,
  detectSwingPoints,
} from "@/lib/market-structure";

// ============================================================================
// TRADEVAULT APA ANALYSIS ENGINE
//
// Historical and educational APA assessment.
// Horizontal levels remain the primary analytical reference.
//
// Includes:
// - Multi-timeframe market structure
// - Confirmed horizontal levels
// - Liquidity sweep observations
// - Break of structure observations
// - Retest observations
// - Fibonacci historical study
// - APA phase classification
// - Evidence-based directional assessment
// - Structured setup assessment for frontend consumption
//
// No order generation or execution.
// ============================================================================

export type AnalysisTimeframe =
  | "1m"
  | "5m"
  | "15m"
  | "30m"
  | "1H"
  | "4H"
  | "1D";

export type MarketRegime =
  | "uptrend"
  | "downtrend"
  | "consolidation";

export type StructureTrend =
  | "bullish"
  | "bearish"
  | "neutral";

export type ApaPatternType =
  | "ACCUMULATION"
  | "MANIPULATION"
  | "DISTRIBUTION"
  | "UNCONFIRMED";

export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";
export type SniperMode = "standard" | "strict";

export interface HorizontalLevel {
  price: number;
  kind: "high" | "low";
  index: number;
  time: number;
  touches: number;
  confirmed: boolean;
  strength: "weak" | "moderate" | "strong";
}

export interface ApaEvent {
  type:
    | "LIQUIDITY_SWEEP_HIGH"
    | "LIQUIDITY_SWEEP_LOW"
    | "BULLISH_BOS"
    | "BEARISH_BOS"
    | "RETEST"
    | "ACCUMULATION"
    | "MANIPULATION"
    | "DISTRIBUTION";

  index: number;
  time: number;
  price: number;
  description: string;
}

export interface FibonacciStudyLevel {
  ratio: number;
  label: string;
  price: number;
}

export interface FibonacciStudy {
  anchorA: number;
  anchorB: number;
  anchorC: number;
  direction: "bullish" | "bearish";
  levels: FibonacciStudyLevel[];
}

export interface UsdStrength {
  score: number;
  bias: "usd-strong" | "usd-weak" | "mixed";
  details: {
    pair: string;
    d1: string;
    h4: string;
    vote: number;
  }[];
}

// Compatibility types retained for existing project modules.
// They do not represent generated or executable orders.

export interface TradingSignal {
  pair: string;
  timeframe?: AnalysisTimeframe;
  direction: SignalDirection;
  orderType: OrderType;
  signalLabel: SignalLabel;
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  riskPips?: number;
  rewardPips?: number;
  riskReward?: string[];

  confidence: "LOW" | "MEDIUM" | "HIGH";
  score: number;

  zone?: {
    top: number;
    bottom: number;
    type: string;
    formedAt?: number;
    index?: number;
  } | null;

  fibonacci?: unknown;
  institutional?: Record<string, unknown> | null;
  notes: string[];
}

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  m15Structure?: any;
  usdStrength?: UsdStrength;
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays?: Overlays;
  currentPrice: number;
  mtf?: MTFContext;
  d1Candles?: Candle[];
  h4Candles?: Candle[];
  h1Candles?: Candle[];
  m15Candles?: Candle[];
}

export interface ApaSetupAssessment {
  status:
    | "CONFIRMED"
    | "DEVELOPING"
    | "WAITING_FOR_CONFIRMATION"
    | "NO_CLEAR_SETUP"
    | "INSUFFICIENT_DATA";

  direction: StructureTrend;

  pattern: ApaPatternType;

  supportingLevels: HorizontalLevel[];

  supportingEvents: ApaEvent[];

  confirmation: {
    liquiditySweep: boolean;
    structureBreak: boolean;
    retest: boolean;
    timeframeAlignment: boolean;
  };

  explanation: string;

  reasons: string[];
}

export interface ApaHistoricalAnalysis {
  pair: string;
  timeframe: AnalysisTimeframe;
  timestamp: number;
  currentPrice: number;

  regime: MarketRegime;
  bias: StructureTrend;

  structure: {
    d1: StructureTrend;
    h4: StructureTrend;
    h1: StructureTrend;
    m15: StructureTrend;
  };

  horizontalLevels: HorizontalLevel[];
  nearestSupport: HorizontalLevel | null;
  nearestResistance: HorizontalLevel | null;

  events: ApaEvent[];
  pattern: ApaPatternType;

  fibonacci: FibonacciStudy | null;

  evidence: {
    bullish: number;
    bearish: number;
    neutral: number;
    total: number;
  };

  confidence: "LOW" | "MEDIUM" | "HIGH";

  summary: string[];
  observations: string[];

  dataQuality: {
    sufficientCandles: boolean;
    confirmedSwings: number;
    completeStructure: boolean;
    validPrice: boolean;
  };
}

export interface InstitutionalSignalResult {
  setupAssessment: ApaSetupAssessment;
  analysis: ApaHistoricalAnalysis;
  reason: string;
  notes: string[];
}

interface SweepResult {
  index: number;
  level: number;
  extreme: number;
  kind: "high" | "low";
}

interface BreakResult {
  index: number;
  level: number;
  direction: "bullish" | "bearish";
}

interface EvidenceResult {
  bullish: number;
  bearish: number;
  neutral: number;
}

// ============================================================================
// GENERAL HELPERS
// ============================================================================

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function roundPrice(value: number): number {
  return Number(value.toFixed(8));
}

function validCandle(candle: Candle): boolean {
  return (
    finite(candle.open) &&
    finite(candle.high) &&
    finite(candle.low) &&
    finite(candle.close) &&
    candle.high >= candle.low &&
    candle.high >= Math.max(candle.open, candle.close) &&
    candle.low <= Math.min(candle.open, candle.close)
  );
}

function normalizeTrend(value: unknown): StructureTrend {
  const trend = String(value ?? "neutral").toLowerCase();

  if (
    trend === "bullish" ||
    trend === "uptrend" ||
    trend === "up"
  ) {
    return "bullish";
  }

  if (
    trend === "bearish" ||
    trend === "downtrend" ||
    trend === "down"
  ) {
    return "bearish";
  }

  return "neutral";
}

function getStructureTrend(
  candles: Candle[],
  supplied?: any,
): StructureTrend {
  if (supplied?.trend) {
    return normalizeTrend(supplied.trend);
  }

  if (!candles || candles.length < 20) {
    return "neutral";
  }

  try {
    return normalizeTrend(detectMarketStructure(candles).trend);
  } catch {
    return "neutral";
  }
}

function detectRegime(trend: StructureTrend): MarketRegime {
  if (trend === "bullish") return "uptrend";
  if (trend === "bearish") return "downtrend";
  return "consolidation";
}

// ============================================================================
// HORIZONTAL LEVELS
// ============================================================================

export function getHorizontalLevels(
  candles: Candle[],
): HorizontalLevel[] {
  if (!candles || candles.length < 10) {
    return [];
  }

  const swings = detectSwingPoints(candles, 2);
  const levels: HorizontalLevel[] = [];

  for (const swing of swings) {
    if (!finite(swing.price) || !finite(swing.index)) {
      continue;
    }

    const tolerance = Math.max(
      Math.abs(swing.price) * 0.0001,
      1e-9,
    );

    const touches = candles.filter((candle) => {
      return (
        Math.abs(candle.high - swing.price) <= tolerance ||
        Math.abs(candle.low - swing.price) <= tolerance
      );
    }).length;

    const confirmed = swing.index + 2 < candles.length;

    levels.push({
      price: roundPrice(swing.price),
      kind: swing.kind,
      index: swing.index,
      time: swing.time ?? candles[swing.index]?.time ?? 0,
      touches,
      confirmed,
      strength:
        touches >= 4
          ? "strong"
          : touches >= 2
            ? "moderate"
            : "weak",
    });
  }

  return levels.sort((a, b) => b.index - a.index);
}

function findNearestSupport(
  levels: HorizontalLevel[],
  price: number,
): HorizontalLevel | null {
  return (
    levels
      .filter(
        (level) =>
          level.kind === "low" &&
          level.price <= price &&
          level.confirmed,
      )
      .sort((a, b) => b.price - a.price)[0] ?? null
  );
}

function findNearestResistance(
  levels: HorizontalLevel[],
  price: number,
): HorizontalLevel | null {
  return (
    levels
      .filter(
        (level) =>
          level.kind === "high" &&
          level.price >= price &&
          level.confirmed,
      )
      .sort((a, b) => a.price - b.price)[0] ?? null
  );
}

// ============================================================================
// HISTORICAL LIQUIDITY SWEEPS
// ============================================================================

function findHistoricalSweeps(
  candles: Candle[],
  levels: HorizontalLevel[],
): SweepResult[] {
  const results: SweepResult[] = [];
  const start = Math.max(2, candles.length - 100);

  for (let i = start; i < candles.length; i++) {
    const candle = candles[i];

    for (const level of levels) {
      if (!level.confirmed || level.index >= i) {
        continue;
      }

      if (
        level.kind === "high" &&
        candle.high > level.price &&
        candle.close < level.price
      ) {
        results.push({
          index: i,
          level: level.price,
          extreme: candle.high,
          kind: "high",
        });
      }

      if (
        level.kind === "low" &&
        candle.low < level.price &&
        candle.close > level.price
      ) {
        results.push({
          index: i,
          level: level.price,
          extreme: candle.low,
          kind: "low",
        });
      }
    }
  }

  return results;
}

// ============================================================================
// HISTORICAL STRUCTURE BREAKS
// ============================================================================

function findHistoricalBreaks(
  candles: Candle[],
  levels: HorizontalLevel[],
): BreakResult[] {
  const results: BreakResult[] = [];

  for (let i = 2; i < candles.length; i++) {
    const candle = candles[i];

    const earlierHighs = levels.filter(
      (level) =>
        level.kind === "high" &&
        level.confirmed &&
        level.index < i,
    );

    const earlierLows = levels.filter(
      (level) =>
        level.kind === "low" &&
        level.confirmed &&
        level.index < i,
    );

    const latestHigh = earlierHighs[0];
    const latestLow = earlierLows[0];

    if (
      latestHigh &&
      candle.close > latestHigh.price &&
      candle.close > candle.open
    ) {
      results.push({
        index: i,
        level: latestHigh.price,
        direction: "bullish",
      });
    }

    if (
      latestLow &&
      candle.close < latestLow.price &&
      candle.close < candle.open
    ) {
      results.push({
        index: i,
        level: latestLow.price,
        direction: "bearish",
      });
    }
  }

  return results;
}

// ============================================================================
// RETEST OBSERVATIONS
// ============================================================================

function findRetests(
  candles: Candle[],
  breaks: BreakResult[],
): number[] {
  const results: number[] = [];

  for (const item of breaks) {
    for (let i = item.index + 1; i < candles.length; i++) {
      const candle = candles[i];

      const range = Math.max(candle.high - candle.low, 1e-9);
      const tolerance = range * 0.15;

      if (
        item.direction === "bullish" &&
        candle.low <= item.level + tolerance &&
        candle.close >= item.level
      ) {
        results.push(i);
        break;
      }

      if (
        item.direction === "bearish" &&
        candle.high >= item.level - tolerance &&
        candle.close <= item.level
      ) {
        results.push(i);
        break;
      }
    }
  }

  return [...new Set(results)];
}

// ============================================================================
// FIBONACCI HISTORICAL STUDY
// ============================================================================

export function calculateHistoricalFibonacci(
  anchors: {
    A: number;
    B: number;
    C: number;
  },
): FibonacciStudy | null {
  const { A, B, C } = anchors;

  if (
    !finite(A) ||
    !finite(B) ||
    !finite(C) ||
    A <= 0 ||
    B <= 0 ||
    C <= 0 ||
    A === B
  ) {
    return null;
  }

  const range = B - A;
  const direction = range > 0 ? "bullish" : "bearish";

  const levels: FibonacciStudyLevel[] = [
    {
      ratio: 0,
      label: "0.0 Reference",
      price: roundPrice(C),
    },
    {
      ratio: 0.382,
      label: "0.382 Extension",
      price: roundPrice(C + range * 0.382),
    },
    {
      ratio: 0.5,
      label: "0.5 Extension",
      price: roundPrice(C + range * 0.5),
    },
    {
      ratio: 0.618,
      label: "0.618 Extension",
      price: roundPrice(C + range * 0.618),
    },
    {
      ratio: 1,
      label: "1.0 Extension",
      price: roundPrice(C + range),
    },
    {
      ratio: 1.618,
      label: "1.618 Extension",
      price: roundPrice(C + range * 1.618),
    },
    {
      ratio: 2,
      label: "2.0 Extension",
      price: roundPrice(C + range * 2),
    },
  ];

  return {
    anchorA: roundPrice(A),
    anchorB: roundPrice(B),
    anchorC: roundPrice(C),
    direction,
    levels,
  };
}

function buildFibonacciStudy(
  candles: Candle[],
): FibonacciStudy | null {
  if (candles.length < 20) return null;

  try {
    const swings = detectSwingPoints(candles, 2);

    if (swings.length < 3) return null;

    const ordered = [...swings].sort(
      (a, b) => a.index - b.index,
    );

    const last = ordered[ordered.length - 1];
    const previous = ordered[ordered.length - 2];
    const first = ordered[ordered.length - 3];

    if (
      !finite(first.price) ||
      !finite(previous.price) ||
      !finite(last.price)
    ) {
      return null;
    }

    return calculateHistoricalFibonacci({
      A: first.price,
      B: previous.price,
      C: last.price,
    });
  } catch {
    return null;
  }
}

// ============================================================================
// APA CLASSIFICATION
// ============================================================================

function classifyApaPattern(
  sweeps: SweepResult[],
  breaks: BreakResult[],
  retests: number[],
): ApaPatternType {
  const latestSweep = sweeps[sweeps.length - 1];
  const latestBreak = breaks[breaks.length - 1];

  if (!latestSweep) {
    return "UNCONFIRMED";
  }

  if (!latestBreak || latestBreak.index < latestSweep.index) {
    return "MANIPULATION";
  }

  const hasRetest = retests.some(
    (index) => index > latestBreak.index,
  );

  if (!hasRetest) {
    return "UNCONFIRMED";
  }

  if (
    latestSweep.kind === "low" &&
    latestBreak.direction === "bullish"
  ) {
    return "ACCUMULATION";
  }

  if (
    latestSweep.kind === "high" &&
    latestBreak.direction === "bearish"
  ) {
    return "DISTRIBUTION";
  }

  return "UNCONFIRMED";
}

// ============================================================================
// EVIDENCE ASSESSMENT
// ============================================================================

function calculateEvidence(
  structure: {
    d1: StructureTrend;
    h4: StructureTrend;
    h1: StructureTrend;
    m15: StructureTrend;
  },
  breaks: BreakResult[],
  sweeps: SweepResult[],
  retests: number[],
): EvidenceResult {
  const result: EvidenceResult = {
    bullish: 0,
    bearish: 0,
    neutral: 0,
  };

  for (const trend of Object.values(structure)) {
    if (trend === "bullish") result.bullish += 1;
    else if (trend === "bearish") result.bearish += 1;
    else result.neutral += 1;
  }

  for (const item of breaks.slice(-10)) {
    if (item.direction === "bullish") {
      result.bullish += 2;
    } else {
      result.bearish += 2;
    }
  }

  for (const item of sweeps.slice(-10)) {
    if (item.kind === "low") {
      result.bullish += 1;
    } else {
      result.bearish += 1;
    }
  }

  result.bullish += retests.length * 0.5;
  result.bearish += retests.length * 0.5;

  return result;
}

function calculateBias(
  evidence: EvidenceResult,
): StructureTrend {
  const difference = evidence.bullish - evidence.bearish;

  if (difference >= 2) return "bullish";
  if (difference <= -2) return "bearish";

  return "neutral";
}

function calculateConfidence(
  evidence: EvidenceResult,
  confirmedSwings: number,
): "LOW" | "MEDIUM" | "HIGH" {
  const total =
    evidence.bullish +
    evidence.bearish +
    evidence.neutral;

  if (total < 8 || confirmedSwings < 3) {
    return "LOW";
  }

  const directional =
    Math.abs(evidence.bullish - evidence.bearish);

  if (directional >= 8 && confirmedSwings >= 6) {
    return "HIGH";
  }

  if (directional >= 3 && confirmedSwings >= 4) {
    return "MEDIUM";
  }

  return "LOW";
}

// ============================================================================
// STRUCTURED APA SETUP ASSESSMENT
// ============================================================================

function buildSetupAssessment(args: {
  enoughData: boolean;
  bias: StructureTrend;
  pattern: ApaPatternType;
  structure: {
    d1: StructureTrend;
    h4: StructureTrend;
    h1: StructureTrend;
    m15: StructureTrend;
  };
  levels: HorizontalLevel[];
  support: HorizontalLevel | null;
  resistance: HorizontalLevel | null;
  sweeps: SweepResult[];
  breaks: BreakResult[];
  retests: number[];
  events: ApaEvent[];
}): ApaSetupAssessment {
  const {
    enoughData,
    bias,
    pattern,
    structure,
    levels,
    support,
    resistance,
    sweeps,
    breaks,
    retests,
    events,
  } = args;

  const reasons: string[] = [];

  const latestSweep = sweeps[sweeps.length - 1];
  const latestBreak = breaks[breaks.length - 1];

  const bullishSweep = latestSweep?.kind === "low";
  const bearishSweep = latestSweep?.kind === "high";

  const bullishBreak = latestBreak?.direction === "bullish";
  const bearishBreak = latestBreak?.direction === "bearish";

  const latestRetest =
    retests.length > 0
      ? retests[retests.length - 1]
      : null;

  const retestAfterBreak =
    latestRetest !== null &&
    latestBreak !== undefined &&
    latestRetest > latestBreak.index;

  const bullishAlignment =
    structure.h4 === "bullish" &&
    structure.h1 === "bullish";

  const bearishAlignment =
    structure.h4 === "bearish" &&
    structure.h1 === "bearish";

  const timeframeAlignment =
    bullishAlignment || bearishAlignment;

  const confirmation = {
    liquiditySweep: Boolean(latestSweep),
    structureBreak: Boolean(latestBreak),
    retest: retestAfterBreak,
    timeframeAlignment,
  };

  if (!enoughData) {
    return {
      status: "INSUFFICIENT_DATA",
      direction: "neutral",
      pattern: "UNCONFIRMED",
      supportingLevels: [],
      supportingEvents: [],
      confirmation,
      explanation:
        "There are not enough valid candles to assess the APA structure reliably.",
      reasons: [
        "At least 30 valid candles are required for the full analysis.",
      ],
    };
  }

  if (support) {
    reasons.push(
      `A confirmed historical support level exists at ${support.price}.`,
    );
  }

  if (resistance) {
    reasons.push(
      `A confirmed historical resistance level exists at ${resistance.price}.`,
    );
  }

  if (latestSweep) {
    reasons.push(
      `The latest detected historical liquidity sweep is on the ${latestSweep.kind} side.`,
    );
  }

  if (latestBreak) {
    reasons.push(
      `The latest detected historical structure break is ${latestBreak.direction}.`,
    );
  }

  if (retestAfterBreak) {
    reasons.push(
      "A historical retest was detected after the latest structure break.",
    );
  }

  if (bullishAlignment) {
    reasons.push(
      "H4 and H1 structures are both bullish.",
    );
  } else if (bearishAlignment) {
    reasons.push(
      "H4 and H1 structures are both bearish.",
    );
  } else {
    reasons.push(
      "H4 and H1 structures are not aligned.",
    );
  }

  let status: ApaSetupAssessment["status"] =
    "NO_CLEAR_SETUP";

  let direction: StructureTrend = bias;

  if (bias === "neutral") {
    status = "NO_CLEAR_SETUP";
    direction = "neutral";
  } else {
    const directionalSweep =
      bias === "bullish" ? bullishSweep : bearishSweep;

    const directionalBreak =
      bias === "bullish" ? bullishBreak : bearishBreak;

    const directionalAlignment =
      bias === "bullish"
        ? bullishAlignment
        : bearishAlignment;

    if (
      directionalSweep &&
      directionalBreak &&
      retestAfterBreak &&
      directionalAlignment
    ) {
      status = "CONFIRMED";
    } else if (
      directionalSweep &&
      directionalBreak
    ) {
      status = "DEVELOPING";
    } else if (
      directionalSweep ||
      directionalBreak
    ) {
      status = "WAITING_FOR_CONFIRMATION";
    } else {
      status = "NO_CLEAR_SETUP";
    }
  }

  if (pattern === "UNCONFIRMED") {
    reasons.push(
      "The APA phase has not reached a confirmed classification.",
    );
  } else {
    reasons.push(
      `The detected APA phase is ${pattern}.`,
    );
  }

  const supportingLevels = levels
    .filter((level) => level.confirmed)
    .slice(0, 8);

  const supportingEvents = events.slice(-10);

  const explanations: Record<
    ApaSetupAssessment["status"],
    string
  > = {
    CONFIRMED:
      "The historical APA evidence shows a directional sweep, structure break, subsequent retest and aligned higher-timeframe structure.",
    DEVELOPING:
      "Historical APA evidence shows a directional liquidity sweep and structure break, but additional confirmation remains absent.",
    WAITING_FOR_CONFIRMATION:
      "Some APA conditions have appeared, but the available historical evidence does not yet establish a complete sequence.",
    NO_CLEAR_SETUP:
      "The available evidence does not establish a sufficiently clear directional APA structure.",
    INSUFFICIENT_DATA:
      "Insufficient candle data is available for a reliable APA assessment.",
  };

  return {
    status,
    direction,
    pattern,
    supportingLevels,
    supportingEvents,
    confirmation,
    explanation: explanations[status],
    reasons,
  };
}

// ============================================================================
// OBSERVATIONS
// ============================================================================

function buildObservations(
  bias: StructureTrend,
  pattern: ApaPatternType,
  support: HorizontalLevel | null,
  resistance: HorizontalLevel | null,
  fibonacci: FibonacciStudy | null,
  events: ApaEvent[],
  confidence: "LOW" | "MEDIUM" | "HIGH",
): string[] {
  const observations: string[] = [];

  observations.push(
    `Directional market bias: ${bias.toUpperCase()}.`,
  );

  observations.push(
    `APA classification: ${pattern}.`,
  );

  if (support) {
    observations.push(
      `Nearest historical support: ${support.price}. Strength: ${support.strength}.`,
    );
  } else {
    observations.push(
      "No confirmed horizontal support below the current price was identified.",
    );
  }

  if (resistance) {
    observations.push(
      `Nearest historical resistance: ${resistance.price}. Strength: ${resistance.strength}.`,
    );
  } else {
    observations.push(
      "No confirmed horizontal resistance above the current price was identified.",
    );
  }

  if (fibonacci) {
    observations.push(
      `Historical Fibonacci study direction: ${fibonacci.direction}.`,
    );
  } else {
    observations.push(
      "Insufficient confirmed swing anchors for a Fibonacci study.",
    );
  }

  const bullishBreaks = events.filter(
    (event) => event.type === "BULLISH_BOS",
  ).length;

  const bearishBreaks = events.filter(
    (event) => event.type === "BEARISH_BOS",
  ).length;

  observations.push(
    `Historical bullish structure breaks: ${bullishBreaks}.`,
  );

  observations.push(
    `Historical bearish structure breaks: ${bearishBreaks}.`,
  );

  observations.push(
    `Historical events identified: ${events.length}.`,
  );

  observations.push(
    `Evidence confidence: ${confidence}.`,
  );

  observations.push(
    "This report describes historical chart evidence, not a guaranteed future market direction.",
  );

  return observations;
}

// ============================================================================
// MAIN APA ANALYSIS ENGINE
// ============================================================================

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const {
    candles,
    currentPrice,
    pair,
    timeframe,
    mtf,
  } = input;

  const validCandles = (candles ?? []).filter(validCandle);

  const priceIsValid =
    finite(currentPrice) && currentPrice > 0;

  const effectivePrice = priceIsValid
    ? currentPrice
    : validCandles[validCandles.length - 1]?.close ?? 0;

  const enoughData = validCandles.length >= 30;

  const studyCandles =
    input.m15Candles && input.m15Candles.length >= 10
      ? input.m15Candles.filter(validCandle)
      : validCandles;

  const studyHasEnoughData = studyCandles.length >= 30;

  const levels = studyHasEnoughData
    ? getHorizontalLevels(studyCandles)
    : [];

  const sweeps = studyHasEnoughData
    ? findHistoricalSweeps(studyCandles, levels)
    : [];

  const breaks = studyHasEnoughData
    ? findHistoricalBreaks(studyCandles, levels)
    : [];

  const retests = studyHasEnoughData
    ? findRetests(studyCandles, breaks)
    : [];

  const d1 = getStructureTrend(
    input.d1Candles ?? [],
    mtf?.d1Structure,
  );

  const h4 = getStructureTrend(
    input.h4Candles ?? [],
    mtf?.h4Structure,
  );

  const h1 = getStructureTrend(
    input.h1Candles ?? [],
    mtf?.h1Structure,
  );

  const m15 = getStructureTrend(
    studyCandles,
    mtf?.m15Structure,
  );

  const events: ApaEvent[] = [];

  for (const sweep of sweeps) {
    events.push({
      type:
        sweep.kind === "high"
          ? "LIQUIDITY_SWEEP_HIGH"
          : "LIQUIDITY_SWEEP_LOW",
      index: sweep.index,
      time: studyCandles[sweep.index]?.time ?? 0,
      price: roundPrice(sweep.level),
      description:
        sweep.kind === "high"
          ? "Historical high-side liquidity sweep observation."
          : "Historical low-side liquidity sweep observation.",
    });
  }

  for (const item of breaks) {
    events.push({
      type:
        item.direction === "bullish"
          ? "BULLISH_BOS"
          : "BEARISH_BOS",
      index: item.index,
      time: studyCandles[item.index]?.time ?? 0,
      price: roundPrice(item.level),
      description:
        item.direction === "bullish"
          ? "Historical bullish structure break observation."
          : "Historical bearish structure break observation.",
    });
  }

  for (const index of retests) {
    events.push({
      type: "RETEST",
      index,
      time: studyCandles[index]?.time ?? 0,
      price: roundPrice(studyCandles[index].close),
      description:
        "Historical retest observation of a previously broken level.",
    });
  }

  events.sort((a, b) => a.index - b.index);

  const pattern = classifyApaPattern(
    sweeps,
    breaks,
    retests,
  );

  const structure = { d1, h4, h1, m15 };

  const evidence = calculateEvidence(
    structure,
    breaks,
    sweeps,
    retests,
  );

  const bias = calculateBias(evidence);
  const regime = detectRegime(bias);

  const confirmedSwings = levels.filter(
    (level) => level.confirmed,
  ).length;

  const confidence = calculateConfidence(
    evidence,
    confirmedSwings,
  );

  const support = priceIsValid
    ? findNearestSupport(levels, effectivePrice)
    : null;

  const resistance = priceIsValid
    ? findNearestResistance(levels, effectivePrice)
    : null;

  const fibonacci = studyHasEnoughData
    ? buildFibonacciStudy(studyCandles)
    : null;

  const observations = buildObservations(
    bias,
    pattern,
    support,
    resistance,
    fibonacci,
    events,
    confidence,
  );

  const summary = [
    `Pair: ${pair}.`,
    `Analysis timeframe: ${timeframe}.`,
    `Market bias: ${bias}.`,
    `Market regime: ${regime}.`,
    `D1 structure: ${d1}.`,
    `H4 structure: ${h4}.`,
    `H1 structure: ${h1}.`,
    `M15 structure: ${m15}.`,
    `Historical horizontal levels: ${levels.length}.`,
    `Historical liquidity sweeps: ${sweeps.length}.`,
    `Historical structure breaks: ${breaks.length}.`,
    `Historical retests: ${retests.length}.`,
    `APA classification: ${pattern}.`,
    `Evidence confidence: ${confidence}.`,
  ];

  if (!enoughData) {
    summary.push(
      `Limited historical data: ${validCandles.length} valid candles received; 30 are required for the full study.`,
    );
  }

  const analysis: ApaHistoricalAnalysis = {
    pair,
    timeframe,
    timestamp:
      validCandles[validCandles.length - 1]?.time ??
      Math.floor(Date.now() / 1000),

    currentPrice: effectivePrice,

    regime,
    bias,
    structure,

    horizontalLevels: levels,
    nearestSupport: support,
    nearestResistance: resistance,

    events,
    pattern,
    fibonacci,

    evidence: {
      ...evidence,
      total:
        evidence.bullish +
        evidence.bearish +
        evidence.neutral,
    },

    confidence,
    summary,
    observations,

    dataQuality: {
      sufficientCandles: enoughData && studyHasEnoughData,
      confirmedSwings,
      completeStructure:
        d1 !== "neutral" &&
        h4 !== "neutral" &&
        h1 !== "neutral",
      validPrice: priceIsValid,
    },
  };

  const setupAssessment = buildSetupAssessment({
    enoughData: enoughData && studyHasEnoughData,
    bias,
    pattern,
    structure,
    levels,
    support,
    resistance,
    sweeps,
    breaks,
    retests,
    events,
  });

  return {
    setupAssessment,
    analysis,

    reason: setupAssessment.explanation,

    notes: [
      ...summary,
      ...observations,
      ...setupAssessment.reasons,
    ],
  };
}
