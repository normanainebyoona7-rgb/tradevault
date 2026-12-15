// src/lib/order-flow.ts
// Candle-based order flow proxies — NOT true exchange bid/ask data.
// Delta = estimated buy volume minus estimated sell volume using close position in range.
// Reference: standard retail footprint reconstruction (close-position method).

import type { Candle } from "@/lib/data/candles";

export interface BarDelta {
  time: number;
  buyVol: number;
  sellVol: number;
  delta: number;
  deltaPct: number;
  volume: number;
  range: number;
  bodyPct: number;
}

export interface OrderFlowSummary {
  bars: BarDelta[];
  cvd: number[];
  cvdSlope: number;
  lastDelta: number;
  lastDeltaPct: number;
  avgDelta: number;
  absorption: "buy" | "sell" | null;
  divergence: "bullish" | "bearish" | null;
  stackedImbalance: "buy" | "sell" | null;
}

const DEFAULT_LOOKBACK = 20;
const CVD_SLOPE_BARS = 5;

function calcBarDelta(c: Candle): BarDelta {
  const range = c.high - c.low;
  const vol = c.volume ?? 0;

  if (range <= 0 || vol <= 0) {
    return {
      time: c.time,
      buyVol: 0,
      sellVol: 0,
      delta: 0,
      deltaPct: 0,
      volume: vol,
      range: 0,
      bodyPct: 0,
    };
  }

  const buyShare = (c.close - c.low) / range;
  const buyVol = vol * buyShare;
  const sellVol = vol * (1 - buyShare);
  const delta = buyVol - sellVol;

  return {
    time: c.time,
    buyVol,
    sellVol,
    delta,
    deltaPct: (delta / vol) * 100,
    volume: vol,
    range,
    bodyPct: Math.abs(c.close - c.open) / range,
  };
}

export function computeOrderFlow(
  candles: Candle[],
  lookback: number = DEFAULT_LOOKBACK,
): OrderFlowSummary {
  const bars = candles.map(calcBarDelta);
  if (bars.length === 0) {
    return {
      bars: [],
      cvd: [],
      cvdSlope: 0,
      lastDelta: 0,
      lastDeltaPct: 0,
      avgDelta: 0,
      absorption: null,
      divergence: null,
      stackedImbalance: null,
    };
  }

  const cvd: number[] = [];
  let running = 0;
  for (const b of bars) {
    running += b.delta;
    cvd.push(running);
  }

  const slopeStart = Math.max(0, cvd.length - CVD_SLOPE_BARS - 1);
  const slopeEnd = cvd.length - 1;
  const cvdSlope =
    slopeEnd > slopeStart
      ? (cvd[slopeEnd] - cvd[slopeStart]) / (slopeEnd - slopeStart)
      : 0;

  const last = bars[bars.length - 1];
  const recent = bars.slice(-lookback);
  const avgDelta = recent.reduce((s, b) => s + b.delta, 0) / recent.length;
  const avgVol = recent.reduce((s, b) => s + b.volume, 0) / recent.length;

  let absorption: "buy" | "sell" | null = null;
  if (last && avgVol > 0) {
    const volMultiple = last.volume / avgVol;
    const smallMove = last.bodyPct < 0.25;
    const strongDelta = Math.abs(last.delta) > Math.abs(avgDelta) * 1.5;

    if (volMultiple >= 1.5 && smallMove && strongDelta) {
      if (last.delta < 0) absorption = "buy";
      else if (last.delta > 0) absorption = "sell";
    }
  }

  let divergence: "bullish" | "bearish" | null = null;
  if (bars.length >= 6) {
    const prev = bars[bars.length - 6];
    const priceUp = candles[candles.length - 1].high > candles[candles.length - 6].high;
    const priceDown = candles[candles.length - 1].low < candles[candles.length - 6].low;
    const deltaWeaker = last.delta < prev.delta;
    const deltaStronger = last.delta > prev.delta;

    if (priceUp && deltaWeaker) divergence = "bearish";
    else if (priceDown && deltaStronger) divergence = "bullish";
  }

  let stackedImbalance: "buy" | "sell" | null = null;
  if (bars.length >= 3) {
    const last3 = bars.slice(-3);
    const allPositive = last3.every((b) => b.delta > 0 && b.deltaPct > 20);
    const allNegative = last3.every((b) => b.delta < 0 && b.deltaPct < -20);
    if (allPositive) stackedImbalance = "buy";
    else if (allNegative) stackedImbalance = "sell";
  }

  return {
    bars,
    cvd,
    cvdSlope,
    lastDelta: last?.delta ?? 0,
    lastDeltaPct: last?.deltaPct ?? 0,
    avgDelta,
    absorption,
    divergence,
    stackedImbalance,
  };
}