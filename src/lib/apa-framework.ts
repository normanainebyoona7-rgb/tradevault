import type { Candle } from "@/lib/data/candles";
import {
  detectLiquiditySweeps,
  detectMarketStructure,
  detectSwingPoints,
} from "@/lib/market-structure";

export type ApaDirection = "long" | "short";
export type ApaRegime =
  | "uptrend"
  | "downtrend"
  | "consolidation"
  | "transition"
  | "unavailable";

export interface ApaBacktestSummary {
  barsTested: number;
  trades: number;
  wins: number;
  losses: number;
  timeouts: number;
  winRate: number | null;
  expectancyR: number | null;
  maxDrawdownR: number | null;
  sampleStatus: "insufficient-sample" | "sampled";
}

export interface ApaFrameworkAnalysis {
  topDownVote: number;
  topDownBias: "bullish" | "bearish" | "mixed";
  regime: ApaRegime;
  dailyCandleDirection: "bullish" | "bearish" | "neutral";
  dailyConfirmation: boolean;
  structureBreakDirection: "bullish" | "bearish" | "none";
  structureRetest: "main" | "major" | "none";
  structureRetestConfirmed: boolean;
  structureRetestCount: number;
  minorInvalidationLevel: number | null;
  majorInvalidationLevel: number | null;
  completeInvalidationLevel: number | null;
  standardInvalidationLevel: number | null;
  extendedInvalidationLevel: number | null;
  minorInvalidated: boolean;
  majorInvalidated: boolean;
  completeInvalidated: boolean;
  standardInvalidated: boolean;
  extendedInvalidated: boolean;
  hiddenInvalidation: boolean;
  hiddenStructure: "bullish" | "bearish" | "neutral";
  reentryCandidate: boolean;
  backtest: ApaBacktestSummary;
}

function calculateAtr(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let index = 1; index < sample.length; index++) {
    total += Math.max(
      sample[index].high - sample[index].low,
      Math.abs(sample[index].high - sample[index - 1].close),
      Math.abs(sample[index].low - sample[index - 1].close),
    );
  }
  return total / period;
}

function getTrend(candles?: Candle[]): "bullish" | "bearish" | "neutral" {
  if (!candles || candles.length < 20) return "neutral";
  return detectMarketStructure(candles).trend;
}

function getProtectedLevel(
  candles: Candle[] | undefined,
  direction: ApaDirection,
  lookback: number,
): number | null {
  if (!candles || candles.length < lookback * 2 + 5) return null;
  const kind = direction === "long" ? "low" : "high";
  const swing = detectSwingPoints(candles, lookback)
    .filter((point) => point.kind === kind)
    .at(-1);
  return swing?.price ?? null;
}

function detectRegime(candles: Candle[]): ApaRegime {
  if (candles.length < 20) return "unavailable";
  const sample = candles.slice(-30);
  const atr = calculateAtr(sample);
  if (atr <= 0) return "unavailable";

  let pathLength = 0;
  for (let index = 1; index < sample.length; index++) {
    pathLength += Math.abs(sample[index].close - sample[index - 1].close);
  }
  const efficiency =
    pathLength > 0
      ? Math.abs(sample[sample.length - 1].close - sample[0].close) /
        pathLength
      : 0;
  const structure = detectMarketStructure(sample);

  if (efficiency <= 0.25) return "consolidation";
  if (efficiency >= 0.4 && structure.trend === "bullish") return "uptrend";
  if (efficiency >= 0.4 && structure.trend === "bearish") return "downtrend";
  return "transition";
}

function detectHiddenStructure(candles: Candle[]): "bullish" | "bearish" | "neutral" {
  const highs = detectSwingPoints(candles, 1)
    .filter((point) => point.kind === "high")
    .slice(-2);
  const lows = detectSwingPoints(candles, 1)
    .filter((point) => point.kind === "low")
    .slice(-2);
  if (highs.length < 2 || lows.length < 2) return "neutral";

  const higherHighs = highs[1].price > highs[0].price;
  const higherLows = lows[1].price > lows[0].price;
  const lowerHighs = highs[1].price < highs[0].price;
  const lowerLows = lows[1].price < lows[0].price;
  if (higherHighs && higherLows) return "bullish";
  if (lowerHighs && lowerLows) return "bearish";
  return "neutral";
}

function backtestSweepBreakRetests(candles: Candle[]): ApaBacktestSummary {
  const startIndex = Math.max(42, candles.length - 250);
  const trades: number[] = [];

  for (let breakIndex = startIndex; breakIndex < candles.length - 8; breakIndex++) {
    const history = candles.slice(0, breakIndex + 1);
    const structure = detectMarketStructure(history);
    const event = structure.events.find((item) => item.index === breakIndex);
    if (!event) continue;

    const direction: ApaDirection =
      event.direction === "bullish" ? "long" : "short";
    const regime = detectRegime(history);
    if (
      (regime === "uptrend" && direction !== "long") ||
      (regime === "downtrend" && direction !== "short") ||
      regime === "unavailable"
    ) {
      continue;
    }

    const requiredSweep = direction === "long" ? "sell_side" : "buy_side";
    const sweep = detectLiquiditySweeps(history, 40)
      .filter(
        (item) =>
          item.side === requiredSweep &&
          item.reclaimed &&
          item.index < breakIndex &&
          item.index >= breakIndex - 15,
      )
      .at(-1);
    if (!sweep) continue;

    const atr = calculateAtr(history);
    if (atr <= 0) continue;
    const sweepCandle = history[sweep.index];
    const stopBuffer = atr * 0.1;
    const stop =
      direction === "long"
        ? sweepCandle.low - stopBuffer
        : sweepCandle.high + stopBuffer;
    const risk = Math.abs(event.level - stop);
    if (risk <= 0) continue;

    let retestIndex = -1;
    for (
      let index = breakIndex + 1;
      index < Math.min(candles.length, breakIndex + 9);
      index++
    ) {
      const candle = candles[index];
      const tolerance = atr * 0.75;
      const touches =
        direction === "long"
          ? candle.low <= event.level + tolerance &&
            candle.low >= event.level - tolerance
          : candle.high >= event.level - tolerance &&
            candle.high <= event.level + tolerance;
      const closesInDirection =
        direction === "long"
          ? candle.close > event.level
          : candle.close < event.level;
      if (touches && closesInDirection) {
        retestIndex = index;
        break;
      }
    }
    if (retestIndex < 0) continue;

    const target =
      event.level + (direction === "long" ? 1 : -1) * risk * 1.5;
    let outcome: number | null = null;
    const horizon = Math.min(candles.length, retestIndex + 25);
    for (let index = retestIndex; index < horizon; index++) {
      const candle = candles[index];
      const stopHit =
        direction === "long" ? candle.low <= stop : candle.high >= stop;
      const targetHit =
        direction === "long" ? candle.high >= target : candle.low <= target;
      if (stopHit) {
        outcome = -1;
        break;
      }
      if (targetHit) {
        outcome = 1.5;
        break;
      }
    }
    trades.push(outcome ?? 0);
  }

  let equity = 0;
  let peak = 0;
  let maxDrawdownR = 0;
  for (const result of trades) {
    equity += result;
    peak = Math.max(peak, equity);
    maxDrawdownR = Math.max(maxDrawdownR, peak - equity);
  }
  const wins = trades.filter((result) => result > 0).length;
  const losses = trades.filter((result) => result < 0).length;
  const timeouts = trades.filter((result) => result === 0).length;

  return {
    barsTested: Math.max(0, candles.length - startIndex),
    trades: trades.length,
    wins,
    losses,
    timeouts,
    winRate: trades.length > 0 ? wins / trades.length : null,
    expectancyR:
      trades.length > 0
        ? trades.reduce((sum, result) => sum + result, 0) / trades.length
        : null,
    maxDrawdownR: trades.length > 0 ? maxDrawdownR : null,
    sampleStatus: trades.length >= 30 ? "sampled" : "insufficient-sample",
  };
}

export function analyzeApaFramework(input: {
  candles: Candle[];
  direction: ApaDirection;
  d1Candles?: Candle[];
  h4Candles?: Candle[];
  h1Candles?: Candle[];
  m15Candles?: Candle[];
}): ApaFrameworkAnalysis {
  const {
    candles,
    direction,
    d1Candles,
    h4Candles,
    h1Candles,
    m15Candles,
  } = input;
  const d1Trend = getTrend(d1Candles);
  const h4Trend = getTrend(h4Candles);
  const h1Trend = getTrend(h1Candles);
  const m15Trend = getTrend(m15Candles);
  const m5Trend = getTrend(candles);
  const topDownVote =
    (d1Trend === "bullish" ? 3 : d1Trend === "bearish" ? -3 : 0) +
    (h4Trend === "bullish" ? 2 : h4Trend === "bearish" ? -2 : 0) +
    (h1Trend === "bullish" ? 1 : h1Trend === "bearish" ? -1 : 0) +
    (m15Trend === "bullish" ? 1 : m15Trend === "bearish" ? -1 : 0) +
    (m5Trend === "bullish" ? 1 : m5Trend === "bearish" ? -1 : 0);
  const topDownBias =
    topDownVote > 0 ? "bullish" : topDownVote < 0 ? "bearish" : "mixed";
  const dailyCandle = d1Candles?.at(-1);
  const dailyRange = dailyCandle
    ? dailyCandle.high - dailyCandle.low
    : 0;
  const dailyBodyRatio =
    dailyCandle && dailyRange > 0
      ? Math.abs(dailyCandle.close - dailyCandle.open) / dailyRange
      : 0;
  const dailyCandleDirection =
    !dailyCandle || dailyBodyRatio < 0.5
      ? "neutral"
      : dailyCandle.close > dailyCandle.open
        ? "bullish"
        : "bearish";
  const dailyConfirmation =
    dailyCandleDirection ===
    (direction === "long" ? "bullish" : "bearish");

  const atr = calculateAtr(candles);
  const structure = detectMarketStructure(candles);
  const matchingEvent = [...structure.events]
    .reverse()
    .find(
      (event) =>
        event.direction ===
          (direction === "long" ? "bullish" : "bearish") &&
        event.index >= candles.length - 20,
    );
  const matchingRetests = matchingEvent
    ? candles
        .map((candle, index) => ({ candle, index }))
        .filter(({ candle, index }) => {
          if (index <= matchingEvent.index || atr <= 0) return false;
          const price =
            direction === "long" ? candle.low : candle.high;
          const distance = Math.abs(price - matchingEvent.level);
          const closesInDirection =
            direction === "long"
              ? candle.close > matchingEvent.level
              : candle.close < matchingEvent.level;
          return distance <= atr * 0.75 && closesInDirection;
        })
    : [];
  const distinctRetests = matchingRetests.reduce<
    { candle: Candle; index: number }[]
  >((retests, retest) => {
    const previousRetest = retests[retests.length - 1];
    if (!previousRetest || retest.index - previousRetest.index >= 3) {
      retests.push(retest);
    }
    return retests;
  }, []);
  const latestRetest = matchingRetests.at(-1);
  const retestDistance = latestRetest
    ? Math.abs(
        (direction === "long"
          ? latestRetest.candle.low
          : latestRetest.candle.high) - (matchingEvent?.level ?? 0),
      )
    : Number.POSITIVE_INFINITY;
  const structureRetest =
    retestDistance <= atr * 0.25
      ? "main"
      : retestDistance <= atr * 0.75
        ? "major"
        : "none";

  const minorInvalidationLevel = getProtectedLevel(candles, direction, 1);
  const majorInvalidationLevel = getProtectedLevel(candles, direction, 2);
  const completeInvalidationLevel =
    getProtectedLevel(h1Candles ?? h4Candles, direction, 3);
  const standardInvalidationLevel = majorInvalidationLevel;
  const extendedInvalidationLevel = completeInvalidationLevel;
  const latest = candles.at(-1);
  const invalidationBuffer = atr * 0.1;
  const closeInvalidates = (level: number | null) =>
    level != null &&
    !!latest &&
    (direction === "long"
      ? latest.close < level - invalidationBuffer
      : latest.close > level + invalidationBuffer);
  const minorInvalidated = closeInvalidates(minorInvalidationLevel);
  const majorInvalidated = closeInvalidates(majorInvalidationLevel);
  const completeInvalidated = closeInvalidates(completeInvalidationLevel);
  const standardInvalidated = majorInvalidated;
  const extendedInvalidated = completeInvalidated;
  const hiddenInvalidation = minorInvalidated && !standardInvalidated;
  const hiddenStructure = detectHiddenStructure(candles);
  const reentryCandidate =
    distinctRetests.length >= 2 &&
    !!latestRetest &&
    (direction === "long"
      ? latestRetest.candle.close > (matchingEvent?.level ?? Infinity)
      : latestRetest.candle.close < (matchingEvent?.level ?? -Infinity)) &&
    !standardInvalidated;
  const regime = detectRegime(m15Candles ?? candles);

  return {
    topDownVote,
    topDownBias,
    regime,
    dailyCandleDirection,
    dailyConfirmation,
    structureBreakDirection: matchingEvent?.direction ?? "none",
    structureRetest,
    structureRetestConfirmed: !!latestRetest,
    structureRetestCount: distinctRetests.length,
    minorInvalidationLevel,
    majorInvalidationLevel,
    completeInvalidationLevel,
    standardInvalidationLevel,
    extendedInvalidationLevel,
    minorInvalidated,
    majorInvalidated,
    completeInvalidated,
    standardInvalidated,
    extendedInvalidated,
    hiddenInvalidation,
    hiddenStructure,
    reentryCandidate,
    backtest: backtestSweepBreakRetests(candles),
  };
}
