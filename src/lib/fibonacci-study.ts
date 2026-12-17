
import type { Candle } from "@/lib/data/candles";
import {
  detectSwingPoints,
  type StructureSwing,
} from "@/lib/market-structure";

/**
 * Educational Trend-Based Fibonacci Extension Study.
 *
 * A = start of measured move
 * B = end of measured move
 * C = retracement point
 *
 * 0.0 = C
 * 0.5 = C + (B - A) * 0.5
 * 1.0 = C + (B - A)
 * 2.0 = C + (B - A) * 2
 */

export interface FibonacciAnchors {
  A: number;
  B: number;
  C: number;
}

export interface FibonacciStudyLevel {
  ratio: 0 | 0.5 | 1 | 2;
  label: string;
  price: number;
}

export interface FibonacciStudy {
  anchors: FibonacciAnchors;
  direction: "bullish" | "bearish";
  range: number;
  levels: FibonacciStudyLevel[];
}

export interface FibonacciStudyWithPoints extends FibonacciStudy {
  anchorPoints: {
    A: StructureSwing;
    B: StructureSwing;
    C: StructureSwing;
  };
}

export function calculateFibonacciStudy(
  anchors: FibonacciAnchors,
  decimals = 5,
): FibonacciStudy | null {
  const { A, B, C } = anchors;

  if (
    !Number.isFinite(A) ||
    !Number.isFinite(B) ||
    !Number.isFinite(C) ||
    A <= 0 ||
    B <= 0 ||
    C <= 0 ||
    A === B
  ) {
    return null;
  }

  const range = B - A;
  const round = (value: number) =>
    Number(value.toFixed(decimals));

  return {
    anchors: {
      A: round(A),
      B: round(B),
      C: round(C),
    },
    direction: range > 0 ? "bullish" : "bearish",
    range: round(Math.abs(range)),
    levels: [
      {
        ratio: 0,
        label: "0.0 — C Reference",
        price: round(C),
      },
      {
        ratio: 0.5,
        label: "0.5 Extension",
        price: round(C + range * 0.5),
      },
      {
        ratio: 1,
        label: "1.0 Extension",
        price: round(C + range),
      },
      {
        ratio: 2,
        label: "2.0 Extension",
        price: round(C + range * 2),
      },
    ],
  };
}

/**
 * Finds the latest valid three-point historical swing sequence.
 *
 * Bullish: low A -> high B -> higher low C
 * Bearish: high A -> low B -> lower high C
 *
 * Swing points are confirmed historical pivots, not predictions.
 */
export function buildFibonacciStudyFromCandles(
  candles: Candle[],
  lookback = 2,
  decimals = 5,
): FibonacciStudyWithPoints | null {
  if (candles.length < lookback * 2 + 5) {
    return null;
  }

  const swings = detectSwingPoints(candles, lookback)
    .sort((a, b) => a.index - b.index);

  if (swings.length < 3) {
    return null;
  }

  for (let i = swings.length - 1; i >= 2; i--) {
    const C = swings[i];
    const B = swings[i - 1];
    const A = swings[i - 2];

    if (
      A.kind === B.kind ||
      B.kind === C.kind ||
      A.kind !== C.kind
    ) {
      continue;
    }

    const bullish =
      A.kind === "low" &&
      B.kind === "high" &&
      C.kind === "low" &&
      C.price > A.price &&
      C.price < B.price;

    const bearish =
      A.kind === "high" &&
      B.kind === "low" &&
      C.kind === "high" &&
      C.price < A.price &&
      C.price > B.price;

    if (!bullish && !bearish) {
      continue;
    }

    const study = calculateFibonacciStudy(
      {
        A: A.price,
        B: B.price,
        C: C.price,
      },
      decimals,
    );

    if (!study) {
      continue;
    }

    return {
      ...study,
      anchorPoints: { A, B, C },
    };
  }

  return null;
}
