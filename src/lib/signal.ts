
import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import {
  detectMarketStructure,
  detectSwingPoints,
} from "@/lib/market-structure";

// ============================================================================
// APA HISTORICAL ANALYSIS ENGINE
//
// Historical chart study:
// - Confirmed historical swing points
// - Horizontal support and resistance
// - Liquidity sweep observations
// - Break of structure
// - Retest observations
// - Multi-timeframe structural context
//
// This module does not generate trading orders.
// TradingSignal below is retained only as a legacy compatibility type.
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

export interface HorizontalLevel {
  price: number;
  kind: "high" | "low";
  index: number;
  time: number;
  touches: number;
  confirmed: boolean;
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

// Legacy compatibility types.
// These describe old simulated setup data; they do not create setups.

export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";
export type SniperMode = "standard" | "strict";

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

export interface ApaHistoricalAnalysis {
  pair: string;
  timeframe: AnalysisTimeframe;
  timestamp: number;
  currentPrice: number;

  regime: MarketRegime;

  structure: {
    d1: StructureTrend;
    h4: StructureTrend;
    h1: StructureTrend;
    m15: StructureTrend;
  };

  horizontalLevels: HorizontalLevel[];
  events: ApaEvent[];
  pattern: ApaPatternType;
  fibonacci: FibonacciStudy | null;
  summary: string[];

  dataQuality: {
    sufficientCandles: boolean;
    confirmedSwings: number;
    completeStructure: boolean;
  };
}

export interface InstitutionalSignalResult {
  setup: null;
  analysis: ApaHistoricalAnalysis | null;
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

// ============================================================================
// HELPERS
// ============================================================================

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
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

function roundPrice(value: number): number {
  return Number(value.toFixed(8));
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
      Math.abs(swing.price) * 0.00005,
      1e-9,
    );

    const touches = candles.filter((candle) => {
      return (
        Math.abs(candle.high - swing.price) <= tolerance ||
        Math.abs(candle.low - swing.price) <= tolerance
      );
    }).length;

    levels.push({
      price: roundPrice(swing.price),
      kind: swing.kind,
      index: swing.index,
      time: swing.time ?? candles[swing.index]?.time ?? 0,
      touches,
      confirmed: swing.index + 2 < candles.length,
    });
  }

  return levels.sort((a, b) => b.index - a.index);
}

// ============================================================================
// HISTORICAL LIQUIDITY SWEEPS
// ============================================================================

function findHistoricalSweeps(
  candles: Candle[],
  levels: HorizontalLevel[],
): SweepResult[] {
  const results: SweepResult[] = [];
  const start = Math.max(2, candles.length - 60);

  for (let i = start; i < candles.length - 1; i++) {
    const candle = candles[i];

    for (const level of levels) {
      if (level.index >= i) continue;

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
// BREAK OF STRUCTURE
// ============================================================================

function findHistoricalBreaks(
  candles: Candle[],
  levels: HorizontalLevel[],
): BreakResult[] {
  const results: BreakResult[] = [];

  for (let i = 2; i < candles.length; i++) {
    const candle = candles[i];

    const earlierHighs = levels.filter(
      (level) => level.kind === "high" && level.index < i,
    );

    const earlierLows = levels.filter(
      (level) => level.kind === "low" && level.index < i,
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

      if (item.direction === "bullish") {
        if (
          candle.low <= item.level + tolerance &&
          candle.close >= item.level
        ) {
          results.push(i);
          break;
        }
      } else if (
        candle.high >= item.level - tolerance &&
        candle.close <= item.level
      ) {
        results.push(i);
        break;
      }
    }
  }

  return results;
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
      ratio: 0.5,
      label: "0.5 Extension",
      price: roundPrice(C + range * 0.5),
    },
    {
      ratio: 1,
      label: "1.0 Extension",
      price: roundPrice(C + range),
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

// ============================================================================
// APA EVENT CLASSIFICATION
// ============================================================================

function classifyApaPattern(
  sweeps: SweepResult[],
  breaks: BreakResult[],
  retests: number[],
): ApaPatternType {
  if (sweeps.length === 0) {
    return "UNCONFIRMED";
  }

  if (breaks.length === 0) {
    return "MANIPULATION";
  }

  if (retests.length === 0) {
    return "UNCONFIRMED";
  }

  const latestBreak = breaks[breaks.length - 1];
  const latestSweep = sweeps[sweeps.length - 1];

  if (latestSweep.index < latestBreak.index) {
    return "DISTRIBUTION";
  }

  return "UNCONFIRMED";
}

// ============================================================================
// MAIN HISTORICAL ANALYSIS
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

  if (
    !candles ||
    candles.length < 30 ||
    !finite(currentPrice) ||
    currentPrice <= 0
  ) {
    return {
      setup: null,
      analysis: null,
      reason:
        "Insufficient historical candle data for APA analysis.",
      notes: [],
    };
  }

  const m15Candles =
    input.m15Candles && input.m15Candles.length >= 30
      ? input.m15Candles
      : candles;

  const levels = getHorizontalLevels(m15Candles);
  const sweeps = findHistoricalSweeps(m15Candles, levels);
  const breaks = findHistoricalBreaks(m15Candles, levels);
  const retests = findRetests(m15Candles, breaks);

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
    m15Candles,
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
      time: m15Candles[sweep.index]?.time ?? 0,
      price: roundPrice(sweep.level),
      description:
        sweep.kind === "high"
          ? "Historical high-side liquidity sweep observed."
          : "Historical low-side liquidity sweep observed.",
    });
  }

  for (const item of breaks) {
    events.push({
      type:
        item.direction === "bullish"
          ? "BULLISH_BOS"
          : "BEARISH_BOS",
      index: item.index,
      time: m15Candles[item.index]?.time ?? 0,
      price: roundPrice(item.level),
      description:
        item.direction === "bullish"
          ? "Historical bullish structure break observed."
          : "Historical bearish structure break observed.",
    });
  }

  for (const index of retests) {
    events.push({
      type: "RETEST",
      index,
      time: m15Candles[index]?.time ?? 0,
      price: roundPrice(m15Candles[index].close),
      description:
        "Historical retest of a previously broken structure level.",
    });
  }

  events.sort((a, b) => a.index - b.index);

  const pattern = classifyApaPattern(sweeps, breaks, retests);
  const regime = detectRegime(m15);

  const summary = [
    `Pair: ${pair}.`,
    `Study timeframe: ${timeframe}.`,
    `D1 structure: ${d1}.`,
    `H4 structure: ${h4}.`,
    `H1 structure: ${h1}.`,
    `M15 structure: ${m15}.`,
    `Market regime: ${regime}.`,
    `Historical horizontal levels: ${levels.length}.`,
    `Liquidity sweeps observed: ${sweeps.length}.`,
    `Structure breaks observed: ${breaks.length}.`,
    `Historical retests observed: ${retests.length}.`,
    `APA classification: ${pattern}.`,
  ];

  const analysis: ApaHistoricalAnalysis = {
    pair,
    timeframe,
    timestamp: candles[candles.length - 1].time,
    currentPrice,
    regime,
    structure: {
      d1,
      h4,
      h1,
      m15,
    },
    horizontalLevels: levels,
    events,
    pattern,
    fibonacci: null,
    summary,
    dataQuality: {
      sufficientCandles: true,
      confirmedSwings: levels.filter(
        (level) => level.confirmed,
      ).length,
      completeStructure:
        d1 !== "neutral" &&
        h4 !== "neutral" &&
        h1 !== "neutral",
    },
  };

  return {
    setup: null,
    analysis,
    reason:
      "Historical APA chart study completed. No trading order has been generated.",
    notes: summary,
  };
}
