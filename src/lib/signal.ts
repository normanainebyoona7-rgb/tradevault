import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectMarketStructure,
  detectSwingPoints,
  type LiquiditySweep,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCLiquidity } from "@/lib/smc-analysis";
import {
  MIN_CRYPTO_CORRELATION,
  MIN_CRYPTO_RETURN_SAMPLES,
  type CryptoCorrelationContext,
} from "@/lib/crypto-correlation";
import {
  analyzeApaFramework,
  type ApaFrameworkAnalysis,
} from "@/lib/apa-framework";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";
export type SniperMode = "scoring" | "strict";

export interface FibonacciData {
  swingStart: number;
  swingEnd: number;
  range: number;
  direction: SignalDirection;
  source: "confirmed-swing" | "range-fallback";
  ret_0_5: number;
  ret_0_618: number;
  ext_1_272: number;
  ext_1_618: number;
  ext_2_0: number;
  ext_2_618: number;
}

export interface TradingSignal {
  pair: string;
  timeframe: AnalysisTimeframe;
  timestamp: number;
  setupStatus?: "confirmed" | "provisional";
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
  confidence: "HIGH" | "MEDIUM" | "LOW";
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: any;
}

export interface UsdStrength {
  score: number;
  bias: "usd-strong" | "usd-weak" | "mixed";
  details: { pair: string; d1: string; h4: string; vote: number }[];
}

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  h1OrderBlocks?: any[];
  h1Fvgs?: any[];
  h1LiquidityZones?: SMCLiquidity[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
  m15OrderBlocks?: any[];
  m15Fvgs?: any[];
  m15LiquidityZones?: SMCLiquidity[];
  fvgs?: any[];
  orderBlocks?: any[];
  liquiditySweeps?: LiquiditySweep[];
  usdStrength?: UsdStrength;
  cryptoCorrelation?: CryptoCorrelationContext;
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
  allowProvisionalSignal?: boolean;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

export interface LiquidityTargetCandidate {
  price: number;
  source: string;
}

export const MIN_LIQUIDITY_TARGET_R = 1.5;
const STOP_LOSS_ATR_PERIOD = 14;
const STOP_LOSS_ATR_BUFFER_MULTIPLE = 0.25;
const STOP_LOSS_MIN_ATR_MULTIPLE = 0.75;
const STOP_LOSS_SWING_LOOKBACK = 5;

export function selectLiquidityTarget(
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
  candidates: LiquidityTargetCandidate[],
): LiquidityTargetCandidate | null {
  const risk = Math.abs(entry - stopLoss);
  if (!Number.isFinite(risk) || risk <= 0) return null;

  return candidates
    .map((candidate, index) => ({
      ...candidate,
      index,
      reward: direction === "long" ? candidate.price - entry : entry - candidate.price,
    }))
    .filter(
      (candidate) =>
        Number.isFinite(candidate.price) &&
        candidate.price > 0 &&
        candidate.reward > 0 &&
        candidate.reward / risk >= MIN_LIQUIDITY_TARGET_R,
    )
    .sort((a, b) => a.reward - b.reward || a.index - b.index)
    .map(({ price, source }) => ({ price, source }))[0] ?? null;
}

function swingLiquidityCandidates(
  candles: Candle[] | undefined,
  timeframe: string,
  direction: SignalDirection,
  entry: number,
  pair: string,
): LiquidityTargetCandidate[] {
  if (!candles || candles.length < 10) return [];

  const tolerance = Math.max(calcATR(candles, 14) * 0.1, pipSize(pair) * 2);
  const kind = direction === "long" ? "high" : "low";
  const recentBarsByTimeframe: Record<string, number> = {
    D1: 90,
    H4: 120,
    H1: 72,
    M15: 96,
    M5: 120,
  };
  const recentBars = recentBarsByTimeframe[timeframe] ?? 120;

  return detectSwingPoints(candles, 2)
    .filter((swing) => swing.kind === kind)
    .filter((swing) => swing.index >= candles.length - recentBars)
    .filter((swing) =>
      direction === "long" ? swing.price > entry : swing.price < entry,
    )
    .filter((swing) => {
      const laterCandles = candles.slice(swing.index + 1);
      return !laterCandles.some((candle) =>
        swing.kind === "high"
          ? candle.high > swing.price + tolerance
          : candle.low < swing.price - tolerance,
      );
    })
    .map((swing) => ({
      price: swing.price,
      source: `${timeframe} unmitigated swing ${kind} liquidity`,
    }));
}

function isRecentLiquidity(
  level: SMCLiquidity,
  candles: Candle[] | undefined,
  recentBars: number,
): boolean {
  return !candles || level.index >= candles.length - recentBars;
}

export interface M15LiquidityStopSelection {
  stopLoss: number;
  referencePrice: number;
  liquiditySide: SMCLiquidity["type"];
  basis: "liquidity-pool" | "swing-liquidity";
  minimumDistanceApplied: boolean;
}

export function selectM15LiquidityAtrStop(
  direction: SignalDirection,
  entry: number,
  zoneBoundary: number,
  candles: Candle[],
  atr: number,
  pair: string,
  liquidityZones: SMCLiquidity[] = [],
): M15LiquidityStopSelection | null {
  if (
    !Number.isFinite(entry) ||
    entry <= 0 ||
    !Number.isFinite(zoneBoundary) ||
    !Number.isFinite(atr) ||
    atr <= 0 ||
    (direction === "long" ? zoneBoundary > entry : zoneBoundary < entry)
  ) {
    return null;
  }

  const liquiditySide =
    direction === "long" ? "sell_side" : "buy_side";
  const isBeyondZone =
    direction === "long"
      ? (price: number) => price < zoneBoundary
      : (price: number) => price > zoneBoundary;
  const liquidityPool = liquidityZones
    .filter(
      (level) =>
        level.type === liquiditySide &&
        Number.isFinite(level.price) &&
        level.price > 0 &&
        level.index >= 0 &&
        level.index < candles.length &&
        isRecentLiquidity(level, candles, 96) &&
        isBeyondZone(level.price),
    )
    .sort((a, b) =>
      direction === "long" ? b.price - a.price : a.price - b.price,
    )[0];

  const swingKind = direction === "long" ? "low" : "high";
  const swingLiquidity = detectSwingPoints(
    candles,
    STOP_LOSS_SWING_LOOKBACK,
  )
    .filter(
      (swing) =>
        swing.kind === swingKind &&
        swing.index >= candles.length - 96 &&
        isBeyondZone(swing.price),
    )
    .filter((swing) => {
      const tolerance = Math.max(atr * 0.1, pipSize(pair) * 2);
      return !candles.slice(swing.index + 1).some((candle) =>
        direction === "long"
          ? candle.low < swing.price - tolerance
          : candle.high > swing.price + tolerance,
      );
    })
    .sort((a, b) => b.index - a.index)[0];
  const referencePrice = liquidityPool?.price ?? swingLiquidity?.price;
  if (referencePrice == null) return null;
  const basis: M15LiquidityStopSelection["basis"] = liquidityPool
    ? "liquidity-pool"
    : "swing-liquidity";
  const buffer = Math.max(
    atr * STOP_LOSS_ATR_BUFFER_MULTIPLE,
    pipSize(pair) * 2,
  );
  let stopLoss =
    direction === "long"
      ? referencePrice - buffer
      : referencePrice + buffer;
  const minimumDistance = Math.max(
    atr * STOP_LOSS_MIN_ATR_MULTIPLE,
    pipSize(pair) * 2,
  );
  let minimumDistanceApplied = false;
  if (Math.abs(entry - stopLoss) < minimumDistance) {
    stopLoss =
      direction === "long"
        ? entry - minimumDistance
        : entry + minimumDistance;
    minimumDistanceApplied = true;
  }
  stopLoss = roundTo(pair, stopLoss);
  if (
    !Number.isFinite(stopLoss) ||
    (direction === "long" ? stopLoss >= entry : stopLoss <= entry)
  ) {
    return null;
  }

  return {
    stopLoss,
    referencePrice,
    liquiditySide,
    basis,
    minimumDistanceApplied,
  };
}

function describeM15LiquidityStop(
  selection: M15LiquidityStopSelection,
  pair: string,
): { source: string; basis: string } {
  const side = selection.liquiditySide.replace("_", "-");
  const reference =
    selection.basis === "liquidity-pool"
      ? `${side} liquidity pool`
      : `${side} swing-liquidity fallback`;
  return {
    source: `m15-${side}-${selection.basis}-atr-buffer`,
    basis: `M15 ${reference} at ${roundTo(pair, selection.referencePrice)} + max(${STOP_LOSS_ATR_BUFFER_MULTIPLE} M15 ATR(14), 2 pips) buffer; ${STOP_LOSS_MIN_ATR_MULTIPLE} ATR minimum distance and 2-pip floor${selection.minimumDistanceApplied ? " applied" : ""}`,
  };
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    total += Math.max(
      sample[i].high - sample[i].low,
      Math.abs(sample[i].high - sample[i - 1].close),
      Math.abs(sample[i].low - sample[i - 1].close),
    );
  }
  return total / period;
}

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

function distanceToZone(price: number, zone: SupplyDemandZone): number {
  if (price >= zone.bottom && price <= zone.top) return 0;
  return Math.min(Math.abs(price - zone.bottom), Math.abs(price - zone.top));
}

function zonesOverlap(a: SupplyDemandZone, b: SupplyDemandZone): boolean {
  return a.bottom <= b.top && b.bottom <= a.top;
}

function isNearTrendline(
  candles: Candle[],
  direction: SignalDirection,
  atr: number,
): boolean {
  if (candles.length < 10 || atr <= 0) return false;

  const kind = direction === "long" ? "low" : "high";
  const pivots = detectSwingPoints(candles, 2)
    .filter((point) => point.kind === kind)
    .slice(-2);
  if (pivots.length < 2) return false;

  const [first, second] = pivots;
  const indexDistance = second.index - first.index;
  if (indexDistance <= 0) return false;

  const rising = second.price > first.price;
  if ((direction === "long" && !rising) || (direction === "short" && rising)) {
    return false;
  }

  const projected =
    second.price +
    ((second.price - first.price) / indexDistance) *
      (candles.length - 1 - second.index);
  return Math.abs(candles[candles.length - 1].close - projected) <= atr * 0.4;
}

export function buildTrendFibonacci(
  candles: Candle[],
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
  pair: string,
): FibonacciData {
  const swings = detectSwingPoints(candles, 2);
  const minimumTargetGap = 2 * 10 ** -priceDecimals(pair);
  const minimumSwingRange = minimumTargetGap / (1.618 - 1.272);
  let swingStart: number | undefined;
  let swingEnd: number | undefined;

  if (direction === "long") {
    const highs = swings
      .filter((swing) => swing.kind === "high" && swing.price >= entry)
      .sort((a, b) => b.index - a.index);

    for (const high of highs) {
      const low = swings
        .filter(
          (swing) =>
            swing.kind === "low" &&
            swing.index < high.index &&
            swing.price <= entry &&
            high.price - swing.price >= minimumSwingRange,
        )
        .sort((a, b) => b.index - a.index)[0];

      if (low) {
        swingStart = low.price;
        swingEnd = high.price;
        break;
      }
    }
  } else {
    const lows = swings
      .filter((swing) => swing.kind === "low" && swing.price <= entry)
      .sort((a, b) => b.index - a.index);

    for (const low of lows) {
      const high = swings
        .filter(
          (swing) =>
            swing.kind === "high" &&
            swing.index < low.index &&
            swing.price >= entry &&
            swing.price - low.price >= minimumSwingRange,
        )
        .sort((a, b) => b.index - a.index)[0];

      if (high) {
        swingStart = high.price;
        swingEnd = low.price;
        break;
      }
    }
  }

  let source: FibonacciData["source"] = "confirmed-swing";
  if (swingStart == null || swingEnd == null) {
    const recent = candles.slice(-40);
    const recentHigh = Math.max(...recent.map((candle) => candle.high));
    const recentLow = Math.min(...recent.map((candle) => candle.low));
    const range = Math.max(
      recentHigh - recentLow,
      Math.abs(entry - stopLoss),
      minimumSwingRange,
    );

    source = "range-fallback";
    if (direction === "long") {
      swingStart = entry - range * 0.25;
      swingEnd = entry + range * 0.75;
    } else {
      swingStart = entry + range * 0.25;
      swingEnd = entry - range * 0.75;
    }
  }

  const range = Math.abs(swingEnd - swingStart);
  const dirSign = direction === "long" ? 1 : -1;

  const ret_0_5 = swingEnd - dirSign * range * 0.5;
  const ret_0_618 = swingEnd - dirSign * range * 0.618;

  const ext_1_272 = swingStart + dirSign * range * 1.272;
  const ext_1_618 = swingStart + dirSign * range * 1.618;
  const ext_2_0 = swingStart + dirSign * range * 2.0;
  const ext_2_618 = swingStart + dirSign * range * 2.618;

  return {
    swingStart,
    swingEnd,
    range,
    direction,
    source,
    ret_0_5,
    ret_0_618,
    ext_1_272,
    ext_1_618,
    ext_2_0,
    ext_2_618,
  };
}

export function buildRiskRewardTargets(
  entry: number,
  stopLoss: number,
  direction: SignalDirection,
  pair: string,
): [number, number, number] {
  const roundedEntry = roundTo(pair, entry);
  const roundedStopLoss = roundTo(pair, stopLoss);
  const risk = Math.abs(roundedEntry - roundedStopLoss);
  const directionSign = direction === "long" ? 1 : -1;
  const targetAtRiskMultiple = (multiple: number) =>
    roundTo(pair, roundedEntry + directionSign * risk * multiple);

  return [
    targetAtRiskMultiple(1.5),
    targetAtRiskMultiple(3),
    targetAtRiskMultiple(6),
  ];
}

export function validatePendingLimitSetup(
  direction: SignalDirection,
  currentPrice: number,
  entry: number,
  takeProfit1: number,
): string | null {
  if (
    !Number.isFinite(currentPrice) ||
    !Number.isFinite(entry) ||
    !Number.isFinite(takeProfit1)
  ) {
    return "The entry, current price, or first target is invalid; no setup was generated.";
  }

  if (direction === "long" && entry >= currentPrice) {
    return "The BUY LIMIT entry is not below current price; wait for price to return to the entry zone.";
  }
  if (direction === "short" && entry <= currentPrice) {
    return "The SELL LIMIT entry is not above current price; wait for price to return to the entry zone.";
  }
  if (direction === "long" && currentPrice >= takeProfit1) {
    return "TP1 has already been reached before the BUY LIMIT entry; this setup is stale.";
  }
  if (direction === "short" && currentPrice <= takeProfit1) {
    return "TP1 has already been reached before the SELL LIMIT entry; this setup is stale.";
  }

  return null;
}

function getCandleConfirmation(
  entryCandles: Candle[],
  direction: SignalDirection,
  entry: number,
  atr: number,
): { confirmed: boolean; strong: boolean; type: string } {
  if (!entryCandles || entryCandles.length < 2) {
    return { confirmed: false, strong: false, type: "insufficient candles" };
  }
  const last = entryCandles[entryCandles.length - 1];
  const prev = entryCandles[entryCandles.length - 2];
  const range = last.high - last.low;
  if (range <= 0) return { confirmed: false, strong: false, type: "doji" };

  const body = Math.abs(last.close - last.open);
  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  const isGreen = last.close > last.open;
  const isRed = last.close < last.open;

  if (direction === "long") {
    const strongPin = lowerWick >= body * 2 && lowerWick >= range * 0.5;
    const engulfing =
      isGreen && prev.close < prev.open && last.close > prev.open && last.open < prev.close;
    const closeTop25 = (last.close - last.low) / range >= 0.75;
    const nearEntry = last.low <= entry + atr * 0.5;
    if (nearEntry && (strongPin || engulfing)) {
      return {
        confirmed: true,
        strong: strongPin || (engulfing && closeTop25),
        type: strongPin ? "bullish pin bar" : "bullish engulfing",
      };
    }
  } else {
    const strongPin = upperWick >= body * 2 && upperWick >= range * 0.5;
    const engulfing =
      isRed && prev.close > prev.open && last.close < prev.open && last.open > prev.close;
    const closeBottom25 = (last.close - last.low) / range <= 0.25;
    const nearEntry = last.high >= entry - atr * 0.5;
    if (nearEntry && (strongPin || engulfing)) {
      return {
        confirmed: true,
        strong: strongPin || (engulfing && closeBottom25),
        type: strongPin ? "bearish pin bar" : "bearish engulfing",
      };
    }
  }

  return { confirmed: false, strong: false, type: "no rejection at zone" };
}

function getSession(): "london" | "ny" | "overlap" | "asian" | "other" {
  const hour = new Date().getUTCHours();
  if (hour >= 12 && hour < 16) return "overlap";
  if (hour >= 7 && hour < 10) return "london";
  if (hour >= 17 && hour < 21) return "ny";
  if (hour >= 0 && hour < 7) return "asian";
  return "other";
}

function pairHasUsd(pair: string): "base" | "quote" | null {
  const [base, quote] = pair.split("/");
  if (quote === "USD") return "quote";
  if (base === "USD") return "base";
  return null;
}

function correlatedCryptoBias(
  pair: string,
  mtf: MTFContext | undefined,
): CryptoCorrelationContext | null {
  const peerPair =
    pair === "BTC/USD"
      ? "ETH/USD"
      : pair === "ETH/USD"
        ? "BTC/USD"
        : null;
  const context = mtf?.cryptoCorrelation;

  if (
    !peerPair ||
    context?.peerPair !== peerPair ||
    context.direction == null ||
    context.correlation == null ||
    Math.abs(context.correlation) < MIN_CRYPTO_CORRELATION ||
    context.sampleCount < MIN_CRYPTO_RETURN_SAMPLES
  ) {
    return null;
  }

  return context;
}

function cryptoCorrelationNote(
  pair: string,
  mtf: MTFContext | undefined,
): string | null {
  const context = mtf?.cryptoCorrelation;
  const expectedPeer =
    pair === "BTC/USD"
      ? "ETH/USD"
      : pair === "ETH/USD"
        ? "BTC/USD"
        : null;
  if (!expectedPeer || context?.peerPair !== expectedPeer) return null;

  const correlation =
    context.correlation == null ? "unavailable" : context.correlation.toFixed(2);
  const applied =
    context.direction == null
      ? "no shared directional bias applied"
      : `shared ${context.direction.toUpperCase()} bias applied`;

  return `BTC/ETH H1 co-movement with ${expectedPeer}: correlation ${correlation} across ${context.sampleCount} hourly returns; ${applied}.`;
}

function directionFromUsdStrength(pair: string, bias: UsdStrength["bias"]): SignalDirection | null {
  if (bias === "mixed") return null;
  const role = pairHasUsd(pair);
  if (!role) return null;
  if (bias === "usd-strong") {
    return role === "quote" ? "short" : "long";
  }
  return role === "quote" ? "long" : "short";
}

function apaBacktestNote(analysis: ApaFrameworkAnalysis): string {
  const { backtest } = analysis;
  if (backtest.sampleStatus === "insufficient-sample") {
    return `Walk-forward sweep/break/retest replay: ${backtest.trades} trades; insufficient sample to infer an edge.`;
  }
  return `Walk-forward sweep/break/retest replay: ${backtest.trades} trades, ${Math.round(
    (backtest.winRate ?? 0) * 100,
  )}% wins, ${backtest.expectancyR?.toFixed(2)}R expectancy, ${backtest.maxDrawdownR?.toFixed(
    2,
  )}R max drawdown; OHLCV-only and excludes spread, fees, and slippage.`;
}

function apaFrameworkNotes(
  pair: string,
  analysis: ApaFrameworkAnalysis,
): string[] {
  const price = (value: number | null) =>
    value == null ? "n/a" : roundTo(pair, value);
  const state = (invalidated: boolean) =>
    invalidated ? "breached" : "intact";

  return [
    `APA framework: regime ${analysis.regime}; D1 candle ${analysis.dailyCandleDirection} (${analysis.dailyConfirmation ? "confirmed" : "not confirmed"}); structure retest ${analysis.structureRetest} (${analysis.structureRetestCount} distinct touches).`,
    `Invalidation X: standard ${price(analysis.standardInvalidationLevel)} (${state(analysis.standardInvalidated)}) · extended ${price(analysis.extendedInvalidationLevel)} (${state(analysis.extendedInvalidated)}).`,
    `New invalidation: minor ${price(analysis.minorInvalidationLevel)} (${state(analysis.minorInvalidated)}) · major ${price(analysis.majorInvalidationLevel)} (${state(analysis.majorInvalidated)}) · complete ${price(analysis.completeInvalidationLevel)} (${state(analysis.completeInvalidated)}).`,
    `Hidden structure: ${analysis.hiddenStructure} · hidden invalidation: ${analysis.hiddenInvalidation ? "detected" : "not detected"} · re-entry candidate: ${analysis.reentryCandidate ? "yes" : "no"}.`,
    apaBacktestNote(analysis),
  ];
}

function buildConfirmedInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";

  if (candles.length < 20) {
    return {
      setup: null,
      reason: `Need at least 20 closed 5-minute candles; received ${candles.length}.`,
      notes: [],
    };
  }

  const m5Atr = calcATR(candles, STOP_LOSS_ATR_PERIOD);
  const m15AtrFallback =
    input.m15Candles && input.m15Candles.length >= 15
      ? calcATR(input.m15Candles, STOP_LOSS_ATR_PERIOD)
      : 0;
  const h1AtrFallback =
    input.h1Candles && input.h1Candles.length >= 15
      ? calcATR(input.h1Candles, STOP_LOSS_ATR_PERIOD)
      : 0;
  const atrSource =
    Number.isFinite(m5Atr) && m5Atr > 0
      ? "M5"
      : Number.isFinite(m15AtrFallback) && m15AtrFallback > 0
        ? "M15"
        : Number.isFinite(h1AtrFallback) && h1AtrFallback > 0
          ? "H1"
          : null;
  const atr =
    atrSource === "M5"
      ? m5Atr
      : atrSource === "M15"
        ? m15AtrFallback
        : atrSource === "H1"
          ? h1AtrFallback
          : 0;
  const lastCandle = candles[candles.length - 1];
  if (atrSource == null) {
    return {
      setup: null,
      reason:
        "Cannot size a valid stop: closed M5 candles have no measurable range and usable M15/H1 volatility data is unavailable. Wait for fresh price data; no setup was generated.",
      notes: [],
    };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return {
      setup: null,
      reason:
        "The latest closed 5-minute price is invalid; refresh the feed before analyzing. No setup was generated.",
      notes: [],
    };
  }

  // ---- Normal Analysis ----
  let d1Trend = "neutral";
  let h4Trend = "neutral";
  let h1Trend = "neutral";

  if (input.d1Candles && input.d1Candles.length >= 20) {
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  }
  if (input.h4Candles && input.h4Candles.length >= 20) {
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  }
  if (input.h1Candles && input.h1Candles.length >= 20) {
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  }

  let m15Trend = "unknown";
  if (mtf?.m15Structure?.trend) {
    m15Trend = String(mtf.m15Structure.trend);
  } else if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String(detectMarketStructure(input.m15Candles).trend ?? "neutral");
  }

  const usdStrength = mtf?.usdStrength ?? null;
  const usdRole = pairHasUsd(pair);
  const usdDirection = usdStrength ? directionFromUsdStrength(pair, usdStrength.bias) : null;

  let direction: SignalDirection;
  let directionSource:
    | "HTF-consensus"
    | "M15"
    | "usd-strength"
    | "momentum"
    | "crypto-co-movement";
  const macroVote =
    (d1Trend === "bullish" ? 3 : d1Trend === "bearish" ? -3 : 0) +
    (h4Trend === "bullish" ? 2 : h4Trend === "bearish" ? -2 : 0) +
    (h1Trend === "bullish" ? 1 : h1Trend === "bearish" ? -1 : 0);

  if (macroVote !== 0) {
    direction = macroVote > 0 ? "long" : "short";
    directionSource = "HTF-consensus";
  } else if (m15Trend === "bullish" || m15Trend === "bearish") {
    direction = m15Trend === "bullish" ? "long" : "short";
    directionSource = "M15";
  } else if (usdDirection) {
    direction = usdDirection;
    directionSource = "usd-strength";
  } else {
    direction = lastCandle.close >= lastCandle.open ? "long" : "short";
    directionSource = "momentum";
  }
  const cryptoBias = correlatedCryptoBias(pair, mtf);
  if (cryptoBias?.direction) {
    direction = cryptoBias.direction;
    directionSource = "crypto-co-movement";
  }
  const cryptoNote = cryptoCorrelationNote(pair, mtf);

  const apaFramework = analyzeApaFramework({
    candles,
    direction,
    d1Candles: input.d1Candles,
    h4Candles: input.h4Candles,
    h1Candles: input.h1Candles,
    m15Candles: input.m15Candles,
  });
  const expectedApaBias = direction === "long" ? "bullish" : "bearish";
  const apaRegimeAligned =
    apaFramework.regime === "consolidation" ||
    (direction === "long" && apaFramework.regime === "uptrend") ||
    (direction === "short" && apaFramework.regime === "downtrend") ||
    (apaFramework.regime === "transition" &&
      apaFramework.topDownBias === expectedApaBias &&
      apaFramework.structureRetestConfirmed);
  const apaInvalidationClear =
    !apaFramework.standardInvalidated && !apaFramework.extendedInvalidated;

  const vp = input.overlays?.volumeProfile ?? null;
  const poc = vp?.poc ?? null;
  const vah = vp?.vah ?? null;
  const val = vp?.val ?? null;

  const m5Zones = input.overlays?.sdZones ?? [];
  const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];
  const h1Zones = mtf?.h1Zones ?? [];
  const targetZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");
  const expectedSweepSide = direction === "long" ? "sell_side" : "buy_side";
  const latestSweep = [
    ...(input.overlays?.liquiditySweeps ?? []),
    ...(mtf?.liquiditySweeps ?? []),
  ]
    .filter(
      (sweep) =>
        sweep.side === expectedSweepSide &&
        sweep.reclaimed === true &&
        sweep.index >= candles.length - 15 &&
        sweep.index < candles.length,
    )
    .sort((a, b) => b.index - a.index)[0];

  if (!latestSweep) {
    return {
      setup: null,
      reason: `No recent reclaimed ${expectedSweepSide.replace("_", "-")} liquidity sweep on M5; no entry was generated.`,
      notes: [],
    };
  }

  const m5Structure = input.overlays?.structure ?? detectMarketStructure(candles);
  const expectedStructureDirection = direction === "long" ? "bullish" : "bearish";
  const postSweepStructureEvent = [...(m5Structure.events ?? [])]
    .filter(
      (event) =>
        event.direction === expectedStructureDirection &&
        event.index > latestSweep.index &&
        event.index >= candles.length - 15,
    )
    .sort((a, b) => b.index - a.index)[0];

  if (!postSweepStructureEvent) {
    return {
      setup: null,
      reason:
        "A reclaimed liquidity sweep was found, but there is no later M5 structure shift in the trade direction; wait for confirmation.",
      notes: [],
    };
  }

  const preferredZoneType: "demand" | "supply" = targetZoneType;
  const zoneCandidates = [
    { source: "15m" as const, zones: m15Zones },
    { source: "5m" as const, zones: m5Zones },
    { source: "1H" as const, zones: h1Zones },
  ]
    .flatMap(({ source, zones }) =>
      zones
        .filter(
          (zone) =>
            zone.type === preferredZoneType && zone.formedAt > latestSweep.time,
        )
        .map((zone) => ({ source, zone })),
    )
    .sort(
      (a, b) =>
        distanceToZone(currentPrice, a.zone) -
        distanceToZone(currentPrice, b.zone),
    );
  const selectedZone = zoneCandidates[0];

  if (!selectedZone) {
    return {
      setup: null,
      reason:
        "The sweep has no fresh, direction-aligned supply/demand zone formed afterward; no entry was generated.",
      notes: [],
    };
  }

  const chosenZone: SupplyDemandZone = selectedZone.zone;
  const zoneSource = selectedZone.source;
  const biasOverride = false;

  let entry: number;
  let pocAligned = false;
  let entryLevel: "poc" | "mid" | "edge-fallback" = "mid";

  const mid = (chosenZone.top + chosenZone.bottom) / 2;
  const reachable =
    (direction === "long" && mid < currentPrice) ||
    (direction === "short" && mid > currentPrice);

  if (poc != null && poc >= chosenZone.bottom && poc <= chosenZone.top) {
    entry = poc;
    pocAligned = true;
    entryLevel = "poc";
  } else if (reachable) {
    entry = mid;
    entryLevel = "mid";
  } else {
    entry = mid;
    entryLevel = "edge-fallback";
  }

  if (!m15Aligned || !(macroVote === 0 || (direction === "long" ? macroVote > 0 : macroVote < 0))) {
    return {
      setup: null,
      reason:
        "The higher-timeframe and M15 structure are not aligned with the swept-liquidity reversal; no entry was generated.",
      notes: [],
    };
  }

  const confirmationCandles =
    input.m1Candles && input.m1Candles.length >= 10
      ? input.m1Candles
      : candles;
  const confirmationTf = input.m1Candles && input.m1Candles.length >= 10 ? "1m" : "5m";
  const confirmationAtr =
    confirmationTf === "1m" ? calcATR(confirmationCandles, 14) || atr : atr;
  const confirmation = getCandleConfirmation(
    confirmationCandles,
    direction,
    entry,
    confirmationAtr,
  );

  const stopCandles = input.m15Candles;
  if (!stopCandles || stopCandles.length < 20) {
    return {
      setup: null,
      reason: "Need at least 20 closed M15 candles for the liquidity-based stop.",
      notes: [],
    };
  }
  const stopAtr = calcATR(stopCandles, STOP_LOSS_ATR_PERIOD);
  if (!Number.isFinite(stopAtr) || stopAtr <= 0) {
    return {
      setup: null,
      reason: "M15 candles do not have a measurable 14-period ATR for the stop.",
      notes: [],
    };
  }
  const zoneBoundary =
    direction === "long" ? chosenZone.bottom : chosenZone.top;
  const stopLiquidityZones =
    mtf?.m15LiquidityZones?.length
      ? mtf.m15LiquidityZones
      : input.m15Overlays?.liquidityZones ?? [];
  const stopSelection = selectM15LiquidityAtrStop(
    direction,
    entry,
    zoneBoundary,
    stopCandles,
    stopAtr,
    pair,
    stopLiquidityZones,
  );
  if (!stopSelection) {
    return {
      setup: null,
      reason: "Could not derive a valid M15 liquidity-based stop beyond the POI.",
      notes: [],
    };
  }
  const stopLoss = stopSelection.stopLoss;
  const stopDescription = describeM15LiquidityStop(stopSelection, pair);
  const slBasis = stopDescription.basis;

  const fibSourceCandles =
    zoneSource === "1H" && input.h1Candles && input.h1Candles.length >= 20
      ? input.h1Candles
      : zoneSource === "15m" && input.m15Candles && input.m15Candles.length >= 20
        ? input.m15Candles
        : candles;
  const fib = buildTrendFibonacci(
    fibSourceCandles,
    direction,
    entry,
    stopLoss,
    pair,
  );

  const targetLiquiditySide = direction === "long" ? "buy_side" : "sell_side";
  const liquidityCandidates: LiquidityTargetCandidate[] = [
    ...swingLiquidityCandidates(input.d1Candles, "D1", direction, entry, pair),
    ...swingLiquidityCandidates(input.h4Candles, "H4", direction, entry, pair),
    ...(mtf?.h1LiquidityZones ?? [])
      .filter(
        (level) =>
          level.type === targetLiquiditySide &&
          isRecentLiquidity(level, input.h1Candles, 72),
      )
      .map((level) => ({
        price: level.price,
        source: `H1 ${targetLiquiditySide.replace("_", "-")} liquidity pool`,
      })),
    ...swingLiquidityCandidates(input.h1Candles, "H1", direction, entry, pair),
    ...(mtf?.m15LiquidityZones ?? input.m15Overlays?.liquidityZones ?? [])
      .filter(
        (level) =>
          level.type === targetLiquiditySide &&
          isRecentLiquidity(level, input.m15Candles, 96),
      )
      .map((level) => ({
        price: level.price,
        source: `M15 ${targetLiquiditySide.replace("_", "-")} liquidity pool`,
      })),
    ...swingLiquidityCandidates(input.m15Candles, "M15", direction, entry, pair),
    ...(input.overlays?.liquidityZones ?? [])
      .filter(
        (level) =>
          level.type === targetLiquiditySide &&
          isRecentLiquidity(level, candles, 120),
      )
      .map((level) => ({
        price: level.price,
        source: `M5 ${targetLiquiditySide.replace("_", "-")} liquidity pool`,
      })),
    ...swingLiquidityCandidates(candles, "M5", direction, entry, pair),
  ];
  const roundedEntry = roundTo(pair, entry);
  const roundedStopLoss = roundTo(pair, stopLoss);
  const liquidityTarget = selectLiquidityTarget(
    direction,
    roundedEntry,
    roundedStopLoss,
    liquidityCandidates.map((candidate) => ({
      ...candidate,
      price: roundTo(pair, candidate.price),
    })),
  );

  if (!liquidityTarget) {
    return {
      setup: null,
      reason: `No unmitigated opposing liquidity target offers at least 1:${MIN_LIQUIDITY_TARGET_R.toFixed(1)} reward-to-risk; no trade was generated.`,
      notes: [],
    };
  }

  const takeProfit1 = roundTo(pair, liquidityTarget.price);
  const takeProfit2 = 0;
  const takeProfit3 = 0;
  const pendingLimitIssue = validatePendingLimitSetup(
    direction,
    currentPrice,
    roundedEntry,
    takeProfit1,
  );
  if (pendingLimitIssue) {
    return { setup: null, reason: pendingLimitIssue, notes: [] };
  }
  const risk = Math.abs(roundedEntry - roundedStopLoss);
  const riskPips = Math.round(risk / pipSize(pair));
  const toPips = (p: number) =>
    Math.round(Math.abs(p - roundedEntry) / pipSize(pair));
  const rewardPips: [number, number, number] = [toPips(takeProfit1), 0, 0];
  const rr = (target: number) =>
    `1:${(Math.abs(target - roundedEntry) / risk).toFixed(1)}`;
  const riskReward: [string, string, string] = [rr(takeProfit1), "", ""];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";
  const m15CandlesForSwings =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : candles;
  const m15Atr = calcATR(m15CandlesForSwings, 14) || atr;

  const macroAligned =
    macroVote !== 0 &&
    ((direction === "long" && macroVote > 0) ||
      (direction === "short" && macroVote < 0));
  const usdAligned =
    !usdRole || !usdStrength || !usdDirection || usdDirection === direction;
  const biasAligned =
    !biasOverride &&
    (macroVote === 0 || macroAligned) &&
    m15Aligned &&
    usdAligned;

  const m5StructureAligned =
    (direction === "long" && m5Structure.trend === "bullish") ||
    (direction === "short" && m5Structure.trend === "bearish");
  const structureEventAligned = [
    {
      event: m5Structure.lastEvent,
      length: candles.length,
      window: 15,
    },
    {
      event: mtf?.m15Structure?.lastEvent,
      length: input.m15Candles?.length ?? 0,
      window: 8,
    },
    {
      event: mtf?.h1Structure?.lastEvent,
      length: input.h1Candles?.length ?? 0,
      window: 3,
    },
  ].some(
    ({ event, length, window }) =>
      event?.direction === expectedStructureDirection &&
      typeof event.index === "number" &&
      event.index >= length - window,
  );

  const higherTfZoneAligned = h1Zones.some(
    (zone) =>
      zone.type === targetZoneType &&
      (zonesOverlap(zone, chosenZone) ||
        distanceToZone(currentPrice, zone) <= m15Atr * 0.5),
  );
  const zoneFound = Boolean(chosenZone);
  const trendlineCandles =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : candles;
  const trendlineAligned = isNearTrendline(
    trendlineCandles,
    direction,
    m15Atr,
  );

  const swingLevels = [
    ...(input.h1Candles && input.h1Candles.length >= 10
      ? detectSwingPoints(input.h1Candles, 2)
      : []),
    ...(input.m15Candles && input.m15Candles.length >= 10
      ? detectSwingPoints(input.m15Candles, 2)
      : []),
  ];
  const supportLevels = swingLevels
    .filter((swing) => swing.kind === "low" && swing.price < entry)
    .map((swing) => swing.price);
  const resistanceLevels = swingLevels
    .filter((swing) => swing.kind === "high" && swing.price > entry)
    .map((swing) => swing.price);
  const nearestSupport = Math.max(
    ...supportLevels,
    Number.NEGATIVE_INFINITY,
  );
  const nearestResistance = Math.min(
    ...resistanceLevels,
    Number.POSITIVE_INFINITY,
  );
  const supportingLevel = direction === "long" ? nearestSupport : nearestResistance;
  const opposingLevel = direction === "long" ? nearestResistance : nearestSupport;
  const supportResistanceAligned =
    Number.isFinite(supportingLevel) &&
    Math.abs(entry - supportingLevel) <= m15Atr * 0.75;
  const srClear =
    !Number.isFinite(opposingLevel) ||
    Math.abs(opposingLevel - entry) >= risk * 1.5;

  const fvgs = [
    ...(input.overlays?.fvgs ?? []),
    ...(mtf?.m15Fvgs ?? []),
    ...(mtf?.h1Fvgs ?? []),
  ];
  const obs = [
    ...(input.overlays?.orderBlocks ?? []),
    ...(mtf?.m15OrderBlocks ?? []),
    ...(mtf?.h1OrderBlocks ?? []),
  ];
  const hasFvgOverlap = fvgs.some(
    (f: any) =>
      f.type === expectedStructureDirection &&
      entry >= Math.min(f.bottom, f.top) &&
      entry <= Math.max(f.bottom, f.top),
  );
  const hasObOverlap = obs.some(
    (o: any) =>
      o.type === expectedStructureDirection &&
      entry >= Math.min(o.bottom, o.top) &&
      entry <= Math.max(o.bottom, o.top),
  );

  const recentSweep = Boolean(latestSweep);
  const postSweepStructure = Boolean(postSweepStructureEvent);
  const postSweepZone = chosenZone.formedAt > latestSweep.time;

  const confLast = confirmationCandles[confirmationCandles.length - 1];
  const volumeSample = confirmationCandles
    .slice(-20)
    .map((c) => c.volume ?? 0)
    .filter((volume) => Number.isFinite(volume) && volume > 0);
  const avgVol =
    volumeSample.length > 0
      ? volumeSample.reduce((sum, volume) => sum + volume, 0) /
        volumeSample.length
      : 0;
  const volumeStrong =
    !!confLast &&
    avgVol > 0 &&
    confLast.volume >= avgVol * 1.5 &&
    (direction === "long"
      ? confLast.close > confLast.open
      : confLast.close < confLast.open);

  const premiumDiscountZone =
    input.m15Overlays?.premiumDiscount?.zone ??
    input.overlays?.premiumDiscount?.zone;
  const premiumDiscountAligned =
    (direction === "long" && premiumDiscountZone === "discount") ||
    (direction === "short" && premiumDiscountZone === "premium");
  const midEntry = entryLevel === "mid" || entryLevel === "poc";
  const gates = {
    biasAligned,
    macroAligned,
    m15Aligned,
    m5StructureAligned,
    structureEventAligned,
    higherTfZoneAligned,
    zoneFound,
    supportResistanceAligned,
    srClear,
    trendlineAligned,
    usdAligned,
    midEntry,
    confirmation: confirmation.confirmed,
    strongConfirmation: confirmation.strong,
    sessionGood,
    fvgOverlap: hasFvgOverlap,
    obOverlap: hasObOverlap,
    liquiditySweep: recentSweep,
    postSweepStructure,
    postSweepZone,
    liquidityTarget: true,
    volumeStrong,
    pocAligned,
    premiumDiscountAligned,
    dailyCandleConfirmation: apaFramework.dailyConfirmation,
    structureBreakRetest: apaFramework.structureRetestConfirmed,
    invalidationClear: apaInvalidationClear,
    regimeAligned: apaRegimeAligned,
    hiddenStructureAligned:
      apaFramework.hiddenStructure === "neutral" ||
      apaFramework.hiddenStructure === expectedApaBias,
  };

  const requiredGates = [
    ["aligned directional bias", gates.biasAligned],
    ["M15 trend alignment", gates.m15Aligned],
    ["reclaimed opposing liquidity sweep", gates.liquiditySweep],
    ["M5 structure shift after sweep", gates.postSweepStructure],
    ["fresh POI formed after sweep", gates.postSweepZone],
    ["confirmed mid-zone/POC retest", gates.midEntry],
    ["confirmed rejection candle", gates.confirmation],
    ["strong rejection candle", gates.strongConfirmation],
    ["order-block/FVG confluence", gates.fvgOverlap || gates.obOverlap],
    ["opposing liquidity target at or above 1.5R", gates.liquidityTarget],
    ["standard/extended invalidation clear", gates.invalidationClear],
    ["trend or consolidation regime aligned", gates.regimeAligned],
  ];
  const failedRequiredGates = requiredGates
    .filter(([, passed]) => !passed)
    .map(([name]) => name);

  if (failedRequiredGates.length > 0) {
    return {
      setup: null,
      reason: `No confirmed liquidity setup (${failedRequiredGates.join(", ")}); no entry was generated.`,
      notes: [],
    };
  }

  const strictPassed =
    gates.biasAligned &&
    gates.m15Aligned &&
    gates.midEntry &&
    gates.confirmation &&
    gates.strongConfirmation &&
    gates.sessionGood &&
    (gates.fvgOverlap || gates.obOverlap) &&
    gates.liquiditySweep &&
    gates.volumeStrong &&
    gates.usdAligned &&
    gates.dailyCandleConfirmation &&
    gates.structureBreakRetest &&
    gates.invalidationClear &&
    gates.regimeAligned;
  const failedStrictGates = [
    ["aligned directional bias", gates.biasAligned],
    ["M15 trend alignment", gates.m15Aligned],
    ["confirmed mid-zone/POC entry", gates.midEntry],
    ["M1/M5 candle confirmation", gates.confirmation],
    ["strong candle confirmation", gates.strongConfirmation],
    ["London/New York session", gates.sessionGood],
    ["order-block/FVG confluence", gates.fvgOverlap || gates.obOverlap],
    ["recent liquidity sweep", gates.liquiditySweep],
    ["M5 structure shift after sweep", gates.postSweepStructure],
    ["fresh post-sweep POI", gates.postSweepZone],
    ["opposing liquidity target at or above 1.5R", gates.liquidityTarget],
    ["supporting volume", gates.volumeStrong],
    ["USD alignment", gates.usdAligned],
    ["daily candlestick confirmation", gates.dailyCandleConfirmation],
    ["main/major structure retest", gates.structureBreakRetest],
    ["standard and extended invalidation", gates.invalidationClear],
    ["market regime alignment", gates.regimeAligned],
  ]
    .filter(([, passed]) => !passed)
    .map(([name]) => name);
  const weightedEvidence = [
    [gates.macroAligned, 14],
    [gates.m15Aligned, 8],
    [gates.m5StructureAligned, 6],
    [gates.structureEventAligned, 6],
    [gates.zoneFound, 8],
    [gates.higherTfZoneAligned, 5],
    [gates.supportResistanceAligned, 6],
    [gates.obOverlap, 6],
    [gates.fvgOverlap, 5],
    [gates.liquiditySweep, 10],
    [gates.pocAligned, 8],
    [gates.premiumDiscountAligned, 4],
    [gates.confirmation, 6],
    [gates.strongConfirmation, 3],
    [gates.volumeStrong, 4],
    [gates.trendlineAligned, 3],
    [gates.srClear, 4],
    [gates.sessionGood, 2],
    [gates.usdAligned, 2],
    [gates.dailyCandleConfirmation, 5],
    [gates.structureBreakRetest, 5],
    [gates.invalidationClear, 6],
    [gates.regimeAligned, 4],
    [gates.hiddenStructureAligned, 3],
  ] as const;
  const maximumScore = weightedEvidence.reduce(
    (sum, [, weight]) => sum + weight,
    0,
  );
  const rawScore = Math.round(
    (weightedEvidence.reduce(
      (sum, [present, weight]) => sum + (present ? weight : 0),
      0,
    ) /
      maximumScore) *
      100,
  );
  const score = rawScore;

  if (mode === "strict" && !strictPassed) {
    return {
      setup: null,
      reason: `Strict sniper filters not met (${failedStrictGates.join(", ")}); no setup was generated. Confluence score: ${score}/100.`,
      notes: [
        "Use scoring mode to review setups that miss the extra session or volume filters.",
      ],
    };
  }

  const highProfile =
    score >= 75 &&
    gates.biasAligned &&
    gates.m15Aligned &&
    gates.zoneFound &&
    gates.dailyCandleConfirmation &&
    gates.structureBreakRetest &&
    gates.invalidationClear &&
    (gates.liquiditySweep || gates.structureEventAligned);
  const confidence: "HIGH" | "MEDIUM" | "LOW" = highProfile
      ? "HIGH"
      : score >= 45
        ? "MEDIUM"
        : "LOW";

  const slNote = stopDescription.basis;

  const entryNote =
    entryLevel === "poc"
      ? "POC inside zone (sniper)"
      : entryLevel === "mid"
        ? "50% zone equilibrium"
        : "zone edge fallback";

  const usdNote = usdStrength
    ? `USD strength: score ${usdStrength.score} (${usdStrength.bias})${usdRole ? ` Â· pair ${usdAligned ? "aligned" : "conflicts"}` : ""}`
    : "USD strength: n/a";
  const volumeProfileNote = vp
    ? `Volume Profile (${vp.timeframe ?? "OHLCV"} ${vp.source === "ohlcv-estimate" ? "bar-volume estimate" : "bar-count proxy"}): POC ${roundTo(pair, vp.poc)} Â· VAH ${vah != null ? roundTo(pair, vah) : "â€”"} Â· VAL ${val != null ? roundTo(pair, val) : "â€”"}`
    : "Volume Profile: unavailable";
  const supportResistanceNote =
    `Swing S/R: ${Number.isFinite(nearestSupport) ? roundTo(pair, nearestSupport) : "n/a"} / ${Number.isFinite(nearestResistance) ? roundTo(pair, nearestResistance) : "n/a"} Â· ${srClear ? "room to opposing level" : "near opposing level"}`;
  const structureEvent = postSweepStructureEvent;
  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastCandle.time,
      setupStatus: "confirmed",
      direction,
      orderType: "limit",
      signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
      entry: roundTo(pair, entry),
      stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, takeProfit1),
      takeProfit2: roundTo(pair, takeProfit2),
      takeProfit3: roundTo(pair, takeProfit3),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `Confluence: ${score}/100 Â· ${confidence} Â· heuristic score, not a win probability`,
        `Direction source: ${directionSource}`,
        usdNote,
        ...(cryptoNote ? [cryptoNote] : []),
        `D1: ${d1Trend.toUpperCase()} Â· H4: ${h4Trend.toUpperCase()} Â· H1: ${h1Trend.toUpperCase()} Â· M15: ${m15Trend.toUpperCase()}`,
        `Structure: M5 ${m5Structure.trend.toUpperCase()} Â· post-sweep ${structureEvent.type} ${structureEvent.direction}`,
        ...apaFrameworkNotes(pair, apaFramework),
        `Liquidity sweep: ${expectedSweepSide.replace("_", "-")} at ${roundTo(pair, latestSweep.level)} Â· reclaimed before the structure shift`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone.bottom)} â€“ ${roundTo(pair, chosenZone.top)} Â· formed after sweep`,
        volumeProfileNote,
        supportResistanceNote,
        `Trendline: ${trendlineAligned ? "aligned" : "no confirmed confluence"} Â· Premium/discount: ${premiumDiscountZone ?? "n/a"}${premiumDiscountAligned ? " aligned" : ""}`,
        `Entry: ${roundTo(pair, entry)} (limit Â· ${entryNote})`,
        `Candle confirmation (${confirmationTf}): ${confirmation.confirmed ? confirmation.type : "none"}${confirmation.strong ? " (strong)" : ""}`,
        `Confluence: HTF ${macroAligned ? "yes" : "no"} Â· M15 ${m15Aligned ? "yes" : "no"} Â· sweep ${recentSweep ? "yes" : "no"} Â· FVG ${hasFvgOverlap ? "yes" : "no"} Â· OB ${hasObOverlap ? "yes" : "no"} Â· volume ${volumeStrong ? "yes" : "no"} Â· POC-in-zone ${pocAligned ? "yes" : "no"}`,
        `Professional stop model: ${stopDescription.basis} beyond the POI. The swing-liquidity fallback uses ${STOP_LOSS_SWING_LOOKBACK}-candle pivots; the stop is never pulled inside invalidation.`,
        `Session: ${session}${sessionGood ? " âœ“" : " âœ—"}`,
        `SL: ${roundTo(pair, stopLoss)} (${slNote})`,
        `TP1 (single exit): ${roundTo(pair, takeProfit1)} (${riskReward[0]}) at ${liquidityTarget.source}; minimum reward-to-risk is 1:${MIN_LIQUIDITY_TARGET_R.toFixed(1)}.`,
        "Target selection uses the nearest unmitigated opposing swing or liquidity pool across D1, H4, H1, M15, and M5 that meets the minimum reward-to-risk.",
        "Liquidity and volume-profile levels are OHLCV-based estimates, not exchange order-book or institutional order data.",
        ...(fib.source === "range-fallback"
          ? ["Fibonacci levels use a precision-safe recent-range fallback because no sufficiently wide confirmed directional swing pair was available."]
          : []),
      ],
      zone: chosenZone,
      fibonacci: {
        ...fib,
        swingStart: roundTo(pair, fib.swingStart),
        swingEnd: roundTo(pair, fib.swingEnd),
        range: roundTo(pair, fib.range),
        ret_0_5: roundTo(pair, fib.ret_0_5),
        ret_0_618: roundTo(pair, fib.ret_0_618),
        ext_1_272: roundTo(pair, fib.ext_1_272),
        ext_1_618: roundTo(pair, fib.ext_1_618),
        ext_2_0: roundTo(pair, fib.ext_2_0),
        ext_2_618: roundTo(pair, fib.ext_2_618),
      },
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: stopDescription.source,
        slBasis,
        entryLevel,
        tpSources: [liquidityTarget.source],
        targetRewardRisk: riskReward[0],
        targetMinimumR: MIN_LIQUIDITY_TARGET_R,
        directionSource,
        d1Trend,
        h4Trend,
        h1Trend,
        m15Aligned,
        macroVote,
        macroAligned,
        m5Structure: m5Structure.trend,
        usdRole,
        usdStrength,
        usdAligned,
        cryptoCorrelation: mtf?.cryptoCorrelation ?? null,
        biasOverride,
        pocAligned,
        volumeProfile: vp,
        sniperMode: mode,
        strictPassed,
        gates,
        candleConfirmation: {
          tf: confirmationTf,
          confirmed: confirmation.confirmed,
          strong: confirmation.strong,
          type: confirmation.type,
        },
        apaFramework,
      },
    },
    reason: `${confidence}-confidence MTF liquidity setup: ${direction.toUpperCase()} (${directionSource}), confluence=${score}/100${usdStrength ? `, USD ${usdStrength.bias}` : ""}; entry=${entryNote}; single TP at ${liquidityTarget.source} (${riskReward[0]}).`,
    notes: [],
  };
}

function buildProvisionalDirectionalSignal(
  input: InstitutionalSignalInput,
  rejectionReason: string,
): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (
    candles.length < 20 ||
    !Number.isFinite(currentPrice) ||
    currentPrice <= 0
  ) {
    return { setup: null, reason: rejectionReason, notes: [] };
  }

  const m5Atr = calcATR(candles, STOP_LOSS_ATR_PERIOD);
  const m15Atr =
    input.m15Candles && input.m15Candles.length >= 15
      ? calcATR(input.m15Candles, STOP_LOSS_ATR_PERIOD)
      : 0;
  const h1Atr =
    input.h1Candles && input.h1Candles.length >= 15
      ? calcATR(input.h1Candles, STOP_LOSS_ATR_PERIOD)
      : 0;
  const atrSource = [
    { timeframe: "M5", value: m5Atr },
    { timeframe: "M15", value: m15Atr },
    { timeframe: "H1", value: h1Atr },
  ].find(({ value }) => Number.isFinite(value) && value > 0);

  if (!atrSource) {
    return { setup: null, reason: rejectionReason, notes: [] };
  }
  const { timeframe: atrTimeframe, value: atr } = atrSource;

  const trend = (value: unknown): string =>
    typeof value === "string" ? value.toLowerCase() : "neutral";
  const d1Trend = trend(
    mtf?.d1Structure?.trend ??
      (input.d1Candles && input.d1Candles.length >= 20
        ? detectMarketStructure(input.d1Candles).trend
        : "neutral"),
  );
  const h4Trend = trend(
    mtf?.h4Structure?.trend ??
      (input.h4Candles && input.h4Candles.length >= 20
        ? detectMarketStructure(input.h4Candles).trend
        : "neutral"),
  );
  const h1Trend = trend(
    mtf?.h1Structure?.trend ??
      (input.h1Candles && input.h1Candles.length >= 20
        ? detectMarketStructure(input.h1Candles).trend
        : "neutral"),
  );
  const m15Trend = trend(
    mtf?.m15Structure?.trend ??
      (input.m15Candles && input.m15Candles.length >= 20
        ? detectMarketStructure(input.m15Candles).trend
        : "neutral"),
  );
  const m5Structure =
    input.overlays?.structure ?? detectMarketStructure(candles);
  const m5Trend = trend(m5Structure.trend);
  const trendVotes = [
    [d1Trend, 3],
    [h4Trend, 2],
    [h1Trend, 1],
    [m15Trend, 1],
    [m5Trend, 1],
  ] as const;
  const weightedVote = trendVotes.reduce(
    (sum, [value, weight]) =>
      sum + (value === "bullish" ? weight : value === "bearish" ? -weight : 0),
    0,
  );

  let direction: SignalDirection;
  let directionSource: string;
  if (weightedVote !== 0) {
    direction = weightedVote > 0 ? "long" : "short";
    directionSource = "weighted multi-timeframe trend";
  } else {
    const lastCandle = candles[candles.length - 1];
    const momentumCandle = candles[Math.max(0, candles.length - 4)];
    const momentum = lastCandle.close - momentumCandle.close;
    if (momentum !== 0) {
      direction = momentum > 0 ? "long" : "short";
      directionSource = "recent M5 momentum tie-break";
    } else if (lastCandle.close !== lastCandle.open) {
      direction = lastCandle.close > lastCandle.open ? "long" : "short";
      directionSource = "last M5 candle tie-break";
    } else {
      const candleRange = lastCandle.high - lastCandle.low;
      const closeLocation =
        candleRange > 0
          ? (lastCandle.close - lastCandle.low) / candleRange
          : 0.5;
      direction = closeLocation >= 0.5 ? "long" : "short";
      directionSource = "M5 close-location tie-break";
    }
  }
  const cryptoBias = correlatedCryptoBias(pair, mtf);
  if (cryptoBias?.direction) {
    direction = cryptoBias.direction;
    directionSource = "BTC/ETH H1 co-movement";
  }
  const cryptoNote = cryptoCorrelationNote(pair, mtf);

  const lastCandle = candles[candles.length - 1];
  const directionSign = direction === "long" ? 1 : -1;
  const apaFramework = analyzeApaFramework({
    candles,
    direction,
    d1Candles: input.d1Candles,
    h4Candles: input.h4Candles,
    h1Candles: input.h1Candles,
    m15Candles: input.m15Candles,
  });
  const minOffset = pipSize(pair) * 2;
  const entryOffset = Math.max(atr * 0.15, minOffset);
  const volumeProfile = input.overlays?.volumeProfile ?? null;
  const targetZoneType = direction === "long" ? "demand" : "supply";
  const entryZone = [
    ...(input.overlays?.sdZones ?? []),
    ...(mtf?.m15Zones ?? []),
    ...(mtf?.h1Zones ?? []),
  ]
    .filter((zone) => zone.type === targetZoneType)
    .map((zone) => {
      const midpoint = (zone.top + zone.bottom) / 2;
      const poc = volumeProfile?.poc;
      const pocInZone =
        poc != null && poc >= zone.bottom && poc <= zone.top;
      const level =
        pocInZone && (direction === "long" ? poc < currentPrice : poc > currentPrice)
          ? poc
          : midpoint;
      return { zone, level, pocAligned: pocInZone && level === poc };
    })
    .filter(({ level }) =>
      direction === "long" ? level < currentPrice : level > currentPrice,
    )
    .sort(
      (a, b) =>
        Math.abs(currentPrice - a.level) - Math.abs(currentPrice - b.level),
    )[0];
  const entryModel = entryZone
    ? entryZone.pocAligned
      ? "POC-in-zone"
      : "zone-midpoint"
    : "ATR-pullback";
  let entry = roundTo(
    pair,
    entryZone?.level ?? currentPrice - directionSign * entryOffset,
  );
  if (direction === "long" && entry >= currentPrice) {
    entry = roundTo(pair, currentPrice - minOffset);
  } else if (direction === "short" && entry <= currentPrice) {
    entry = roundTo(pair, currentPrice + minOffset);
  }

  const stopCandles = input.m15Candles;
  if (!stopCandles || stopCandles.length < 20) {
    return {
      setup: null,
      reason: "Need at least 20 closed M15 candles for the liquidity-based stop.",
      notes: [],
    };
  }
  const stopAtr = calcATR(stopCandles, STOP_LOSS_ATR_PERIOD);
  if (!Number.isFinite(stopAtr) || stopAtr <= 0) {
    return {
      setup: null,
      reason: "M15 candles do not have a measurable 14-period ATR for the stop.",
      notes: [],
    };
  }
  const zoneBoundary =
    direction === "long"
      ? entryZone?.zone.bottom ?? entry
      : entryZone?.zone.top ?? entry;
  const stopLiquidityZones =
    mtf?.m15LiquidityZones?.length
      ? mtf.m15LiquidityZones
      : input.m15Overlays?.liquidityZones ?? [];
  const stopSelection = selectM15LiquidityAtrStop(
    direction,
    entry,
    zoneBoundary,
    stopCandles,
    stopAtr,
    pair,
    stopLiquidityZones,
  );
  if (!stopSelection) {
    return {
      setup: null,
      reason: "Could not derive a valid M15 liquidity-based stop beyond the entry zone.",
      notes: [],
    };
  }
  const stopLoss = stopSelection.stopLoss;
  const stopDescription = describeM15LiquidityStop(stopSelection, pair);
  const risk = Math.abs(entry - stopLoss);

  if (
    !Number.isFinite(entry) ||
    !Number.isFinite(stopLoss) ||
    risk <= 0 ||
    (direction === "long" && stopLoss >= entry) ||
    (direction === "short" && stopLoss <= entry)
  ) {
    return { setup: null, reason: rejectionReason, notes: [] };
  }

  const fibCandles =
    input.h1Candles && input.h1Candles.length >= 20
      ? input.h1Candles
      : input.m15Candles && input.m15Candles.length >= 20
        ? input.m15Candles
        : candles;
  const fib = buildTrendFibonacci(
    fibCandles,
    direction,
    entry,
    stopLoss,
    pair,
  );
  const targetLiquiditySide = direction === "long" ? "buy_side" : "sell_side";
  const liquidityCandidates: LiquidityTargetCandidate[] = [
    ...swingLiquidityCandidates(input.d1Candles, "D1", direction, entry, pair),
    ...swingLiquidityCandidates(input.h4Candles, "H4", direction, entry, pair),
    ...(mtf?.h1LiquidityZones ?? [])
      .filter(
        (level) =>
          level.type === targetLiquiditySide &&
          isRecentLiquidity(level, input.h1Candles, 72),
      )
      .map((level) => ({
        price: level.price,
        source: `H1 ${targetLiquiditySide.replace("_", "-")} liquidity`,
      })),
    ...swingLiquidityCandidates(input.h1Candles, "H1", direction, entry, pair),
    ...(mtf?.m15LiquidityZones ?? [])
      .filter(
        (level) =>
          level.type === targetLiquiditySide &&
          isRecentLiquidity(level, input.m15Candles, 96),
      )
      .map((level) => ({
        price: level.price,
        source: `M15 ${targetLiquiditySide.replace("_", "-")} liquidity`,
      })),
    ...swingLiquidityCandidates(input.m15Candles, "M15", direction, entry, pair),
    ...(input.overlays?.liquidityZones ?? [])
      .filter(
        (level) =>
          level.type === targetLiquiditySide &&
          isRecentLiquidity(level, candles, 120),
      )
      .map((level) => ({
        price: level.price,
        source: `M5 ${targetLiquiditySide.replace("_", "-")} liquidity`,
      })),
    ...swingLiquidityCandidates(candles, "M5", direction, entry, pair),
  ];
  const secondaryTargetCandidates: LiquidityTargetCandidate[] = [
      ...(volumeProfile
        ? [
            ...(direction === "long" && volumeProfile.vah > entry
              ? [{ price: volumeProfile.vah, source: "volume profile VAH estimate" }]
              : []),
            ...(direction === "short" && volumeProfile.val < entry
              ? [{ price: volumeProfile.val, source: "volume profile VAL estimate" }]
              : []),
          ]
        : []),
    ...[
      ["1.272", fib.ext_1_272],
      ["1.618", fib.ext_1_618],
      ["2.0", fib.ext_2_0],
      ["2.618", fib.ext_2_618],
    ].map(([extension, price]) => ({
      price: Number(price),
      source: `trend Fibonacci ${extension} extension`,
    })),
  ];
  const roundedEntry = roundTo(pair, entry);
  const roundedStopLoss = roundTo(pair, stopLoss);
  const nearestLiquidityTarget = selectLiquidityTarget(
    direction,
    roundedEntry,
    roundedStopLoss,
    liquidityCandidates.map((candidate) => ({
      ...candidate,
      price: roundTo(pair, candidate.price),
    })),
  );
  const secondaryTarget = selectLiquidityTarget(
    direction,
    roundedEntry,
    roundedStopLoss,
    secondaryTargetCandidates.map((candidate) => ({
      ...candidate,
      price: roundTo(pair, candidate.price),
    })),
  );
  const selectedTarget = nearestLiquidityTarget ?? secondaryTarget;
  const targetFallback = buildRiskRewardTargets(
    entry,
    stopLoss,
    direction,
    pair,
  )[0];
  const takeProfit1 = roundTo(
    pair,
    selectedTarget?.price ?? targetFallback,
  );
  const targetSource =
    selectedTarget?.source ??
    "1.5R reference target (no qualifying liquidity, volume-profile, or Fibonacci level)";
  const pendingLimitIssue = validatePendingLimitSetup(
    direction,
    currentPrice,
    entry,
    takeProfit1,
  );

  if (pendingLimitIssue) {
    return { setup: null, reason: rejectionReason, notes: [] };
  }

  const riskPips = Math.max(1, Math.round(risk / pipSize(pair)));
  const rewardPips = Math.round(Math.abs(takeProfit1 - entry) / pipSize(pair));
  const riskReward = `1:${(Math.abs(takeProfit1 - entry) / risk).toFixed(1)}`;
  const alignedTrendCount = trendVotes.filter(
    ([value]) =>
      value === (direction === "long" ? "bullish" : "bearish"),
  ).length;
  const confidenceScore = Math.min(40, alignedTrendCount * 8);
  const roundedFib = {
    ...fib,
    swingStart: roundTo(pair, fib.swingStart),
    swingEnd: roundTo(pair, fib.swingEnd),
    range: roundTo(pair, fib.range),
    ret_0_5: roundTo(pair, fib.ret_0_5),
    ret_0_618: roundTo(pair, fib.ret_0_618),
    ext_1_272: roundTo(pair, fib.ext_1_272),
    ext_1_618: roundTo(pair, fib.ext_1_618),
    ext_2_0: roundTo(pair, fib.ext_2_0),
    ext_2_618: roundTo(pair, fib.ext_2_618),
  };

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastCandle.time,
      setupStatus: "provisional",
      direction,
      orderType: "limit",
      signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
      entry,
      stopLoss,
      takeProfit1,
      takeProfit2: 0,
      takeProfit3: 0,
      riskPips,
      rewardPips: [rewardPips, 0, 0],
      riskReward: [riskReward, "", ""],
      confidence: "LOW",
      score: confidenceScore,
      notes: [
        `PROVISIONAL candidate only: confirmed setup filters were not met (${rejectionReason}). This is not a confirmed entry.`,
        `Directional bias: ${direction.toUpperCase()} from ${directionSource}; weighted HTF/M15/M5 trend vote ${weightedVote}.`,
        ...(cryptoNote ? [cryptoNote] : []),
        ...apaFrameworkNotes(pair, apaFramework),
        `Entry: ${entry} limit order using ${entryModel}; the order may not fill.`,
        `Stop loss: ${stopLoss}, ${stopDescription.basis} beyond the zone.`,
        `Single TP: ${takeProfit1} (${riskReward}) using ${targetSource}. The 1.5R fallback is a reference level, not a forecast.`,
        `Professional stop model: ${stopDescription.basis} beyond the zone. The swing-liquidity fallback uses ${STOP_LOSS_SWING_LOOKBACK}-candle pivots; the stop is never pulled inside invalidation.`,
        "Target selection uses the nearest unmitigated opposing swing or liquidity pool across D1, H4, H1, M15, and M5 that meets the minimum reward-to-risk.",
        `Confluence score ${confidenceScore}/100 is heuristic, not a probability or profitability estimate.`,
        "Analysis only: no order is placed. Liquidity and volume-profile levels are OHLCV estimates, not actual order-book or institutional order data.",
      ],
      zone: entryZone?.zone ?? null,
      fibonacci: roundedFib,
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: "provisional",
        entryTimeframe: "5m",
        slSource: stopDescription.source,
        slBasis: stopDescription.basis,
        tpSources: [targetSource],
        targetRewardRisk: riskReward,
        targetMinimumR: MIN_LIQUIDITY_TARGET_R,
        directionSource,
        d1Trend,
        h4Trend,
        h1Trend,
        m15Trend,
        m5Structure: m5Trend,
        weightedTrendVote: weightedVote,
        entryModel,
        sniperMode: input.sniperMode ?? "scoring",
        confirmationStatus: "provisional",
        rejectionReason,
        cryptoCorrelation: mtf?.cryptoCorrelation ?? null,
        apaFramework,
        volumeProfile: input.overlays?.volumeProfile ?? null,
      },
    },
    reason: `Provisional ${direction.toUpperCase()} candidate (${confidenceScore}/100 heuristic confluence); not confirmed. ${rejectionReason}`,
    notes: [],
  };
}

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const confirmedResult = buildConfirmedInstitutionalSignal(input);
  if (!input.allowProvisionalSignal || confirmedResult.setup) {
    return confirmedResult;
  }
  return buildProvisionalDirectionalSignal(input, confirmedResult.reason);
}
