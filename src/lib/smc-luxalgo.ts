// src/lib/smc-luxalgo.ts
// Faithful port of LuxAlgo "Smart Money Concepts" (Pine v5) detection logic.
// Source: Python port of the Pine v5 script (ash001/nse-bot-history).
//
// Scope:
//   - Volatility-adjusted high/low (parsedHigh/parsedLow)
//   - Leg/pivot detection (internal size=5, swing size=50)
//   - Structure breaks (BOS / CHoCH)
//   - Order block storage on every break
//   - Order block mitigation (High/Low or Close)
//
// Everything here is pure detection — no trading logic.

import type { Candle } from "@/lib/data/candles";

export type Bias = "bullish" | "bearish";

export interface OrderBlock {
  /** "demand" = bullish OB (buy zone), "supply" = bearish OB (sell zone) */
  type: "demand" | "supply";
  /** Upper boundary of the OB */
  top: number;
  /** Lower boundary of the OB */
  bottom: number;
  /** Index of the candle the OB sits on (parsedHigh/Low anchor) */
  barIndex: number;
  /** Timestamp of that candle */
  barTime: number;
  /** Was this OB created from an internal or swing structure break? */
  internal: boolean;
  /** The bias that created this OB */
  bias: Bias;
  /** Index of the break bar that created this OB */
  createdBar: number;
  /** Index of the bar that mitigated this OB, or null if still active */
  mitigatedBar: number | null;
}

export interface StructureBreak {
  type: "BOS" | "CHoCH";
  bias: Bias;
  /** The pivot level that was broken */
  level: number;
  /** Index of the break bar */
  barIndex: number;
  /** Timestamp of the break bar */
  barTime: number;
  /** Was this from internal (5) or swing (50) structure? */
  internal: boolean;
}

export interface SmcResult {
  /** Active (unmitigated) order blocks, most recent first */
  orderBlocks: OrderBlock[];
  /** All structure breaks detected */
  breaks: StructureBreak[];
  /** Internal trend bias (from size=5 structure) */
  internalTrend: Bias | null;
  /** Swing trend bias (from size=50 structure) */
  swingTrend: Bias | null;
}

// ===== CONFIG ==============================================================

export interface SmcConfig {
  /** Internal structure leg length (default 5) */
  internalLength?: number;
  /** Swing structure leg length (default 50) */
  swingLength?: number;
  /** ATR period for volatility filter (default 200) */
  atrPeriod?: number;
  /** Volatility multiplier (default 2.0) */
  atrMultiplier?: number;
  /** Mitigation source: "highlow" (default) or "close" */
  mitigation?: "highlow" | "close";
  /** Max OBs kept per side (default 100) */
  maxBlocks?: number;
}

// ===== HELPERS =============================================================

function calcATR(candles: Candle[], period: number): number[] {
  const n = candles.length;
  const atr = new Array(n).fill(NaN);
  if (n < period + 1) return atr;

  // True range for each bar
  const tr = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(
      candles[i].high - candles[i].low,
      Math.abs(candles[i].high - candles[i - 1].close),
      Math.abs(candles[i].low - candles[i - 1].close),
    );
  }

  // Wilder's smoothing
  let sum = 0;
  for (let i = 1; i <= period; i++) sum += tr[i];
  atr[period] = sum / period;
  for (let i = period + 1; i < n; i++) {
    atr[i] = (atr[i - 1] * (period - 1) + tr[i]) / period;
  }
  return atr;
}

function highest(arr: number[], from: number, to: number): number {
  let m = -Infinity;
  for (let i = from; i <= to; i++) if (arr[i] > m) m = arr[i];
  return m;
}

function lowest(arr: number[], from: number, to: number): number {
  let m = Infinity;
  for (let i = from; i <= to; i++) if (arr[i] < m) m = arr[i];
  return m;
}

// ===== MAIN DETECTION ======================================================

export function detectSmc(
  candles: Candle[],
  config: SmcConfig = {},
): SmcResult {
  const internalLength = config.internalLength ?? 5;
  const swingLength = config.swingLength ?? 50;
  const atrPeriod = config.atrPeriod ?? 200;
  const atrMult = config.atrMultiplier ?? 2.0;
  const useCloseMitigation = config.mitigation === "close";
  const maxBlocks = config.maxBlocks ?? 100;

  const n = candles.length;
  const highs = candles.map((c) => c.high);
  const lows = candles.map((c) => c.low);
  const closes = candles.map((c) => c.close);
  const times = candles.map((c) => c.time);

  // ---- 1. Volatility-adjusted high/low ----
  const atr = calcATR(candles, atrPeriod);
  const parsedHigh = new Array(n);
  const parsedLow = new Array(n);

  for (let i = 0; i < n; i++) {
    const volMeas = atr[i];
    const highVol =
      Number.isFinite(volMeas) && volMeas > 0
        ? highs[i] - lows[i] >= atrMult * volMeas
        : false;
    parsedHigh[i] = highVol ? lows[i] : highs[i];
    parsedLow[i] = highVol ? highs[i] : lows[i];
  }

  // ---- 2. Structure state (internal + swing) ----
  interface StructureState {
    size: number;
    internal: boolean;
    leg: number; // 0 = none, 1 = bullish, -1 = bearish
    pivotHighLevel: number;
    pivotHighIndex: number;
    pivotHighCrossed: boolean;
    pivotLowLevel: number;
    pivotLowIndex: number;
    pivotLowCrossed: boolean;
    trendBias: Bias | null;
  }

  const makeState = (size: number, internal: boolean): StructureState => ({
    size,
    internal,
    leg: 0,
    pivotHighLevel: NaN,
    pivotHighIndex: -1,
    pivotHighCrossed: true,
    pivotLowLevel: NaN,
    pivotLowIndex: -1,
    pivotLowCrossed: true,
    trendBias: null,
  });

  const states: StructureState[] = [
    makeState(internalLength, true),
    makeState(swingLength, false),
  ];

  const orderBlocks: OrderBlock[] = [];
  const breaks: StructureBreak[] = [];

  // ---- 3. Walk every bar ----
  for (let i = 0; i < n; i++) {
    for (const st of states) {
      const size = st.size;
      if (i < size) continue;

      // --- Leg detection ---
      const newLegHigh = highs[i - size] > highest(highs, i - size * 2, i - size - 1);
      const newLegLow = lows[i - size] < lowest(lows, i - size * 2, i - size - 1);

      if (newLegHigh && st.leg !== -1) {
        // startOfBearishLeg → new pivot HIGH at i - size
        st.pivotHighLevel = highs[i - size];
        st.pivotHighIndex = i - size;
        st.pivotHighCrossed = false;
        st.leg = -1;
      } else if (newLegLow && st.leg !== 1) {
        // startOfBullishLeg → new pivot LOW at i - size
        st.pivotLowLevel = lows[i - size];
        st.pivotLowIndex = i - size;
        st.pivotLowCrossed = false;
        st.leg = 1;
      }

      // --- Structure break: bullish (close > pivot high) ---
      if (
        !st.pivotHighCrossed &&
        Number.isFinite(st.pivotHighLevel) &&
        closes[i] > st.pivotHighLevel
      ) {
        const isChoch = st.trendBias === "bearish";
        const breakType: "BOS" | "CHoCH" = isChoch ? "CHoCH" : "BOS";
        st.pivotHighCrossed = true;
        st.trendBias = "bullish";

        breaks.push({
          type: breakType,
          bias: "bullish",
          level: st.pivotHighLevel,
          barIndex: i,
          barTime: times[i],
          internal: st.internal,
        });

        // Store demand OB: lowest parsedLow between pivot and break bar
        const lo = st.pivotHighIndex;
        const hi = i; // exclusive
        if (hi > lo) {
          let parsedIndex = lo;
          let best = parsedLow[lo];
          for (let k = lo + 1; k < hi; k++) {
            if (parsedLow[k] < best) {
              best = parsedLow[k];
              parsedIndex = k;
            }
          }
          orderBlocks.unshift({
            type: "demand",
            top: parsedHigh[parsedIndex],
            bottom: parsedLow[parsedIndex],
            barIndex: parsedIndex,
            barTime: times[parsedIndex],
            internal: st.internal,
            bias: "bullish",
            createdBar: i,
            mitigatedBar: null,
          });
        }
      }

      // --- Structure break: bearish (close < pivot low) ---
      if (
        !st.pivotLowCrossed &&
        Number.isFinite(st.pivotLowLevel) &&
        closes[i] < st.pivotLowLevel
      ) {
        const isChoch = st.trendBias === "bullish";
        const breakType: "BOS" | "CHoCH" = isChoch ? "CHoCH" : "BOS";
        st.pivotLowCrossed = true;
        st.trendBias = "bearish";

        breaks.push({
          type: breakType,
          bias: "bearish",
          level: st.pivotLowLevel,
          barIndex: i,
          barTime: times[i],
          internal: st.internal,
        });

        // Store supply OB: highest parsedHigh between pivot and break bar
        const lo = st.pivotLowIndex;
        const hi = i;
        if (hi > lo) {
          let parsedIndex = lo;
          let best = parsedHigh[lo];
          for (let k = lo + 1; k < hi; k++) {
            if (parsedHigh[k] > best) {
              best = parsedHigh[k];
              parsedIndex = k;
            }
          }
          orderBlocks.unshift({
            type: "supply",
            top: parsedHigh[parsedIndex],
            bottom: parsedLow[parsedIndex],
            barIndex: parsedIndex,
            barTime: times[parsedIndex],
            internal: st.internal,
            bias: "bearish",
            createdBar: i,
            mitigatedBar: null,
          });
        }
      }
    }

    // ---- 4. Mitigation (remove broken OBs) ----
    for (let j = orderBlocks.length - 1; j >= 0; j--) {
      const ob = orderBlocks[j];
      if (ob.mitigatedBar !== null) continue;
      if (ob.createdBar >= i) continue; // don't mitigate on the creation bar

      const priceHigh = useCloseMitigation ? closes[i] : highs[i];
      const priceLow = useCloseMitigation ? closes[i] : lows[i];

      if (ob.type === "demand" && priceLow < ob.bottom) {
        ob.mitigatedBar = i;
      } else if (ob.type === "supply" && priceHigh > ob.top) {
        ob.mitigatedBar = i;
      }
    }
  }

  // ---- 5. Filter active (unmitigated) OBs, cap per side ----
  const active = orderBlocks.filter((ob) => ob.mitigatedBar === null);
  const demand = active.filter((ob) => ob.type === "demand").slice(0, maxBlocks);
  const supply = active.filter((ob) => ob.type === "supply").slice(0, maxBlocks);
  const capped = [...demand, ...supply].sort((a, b) => b.createdBar - a.createdBar);

  // ---- 6. Trend bias from internal + swing ----
  const internalState = states[0];
  const swingState = states[1];

  return {
    orderBlocks: capped,
    breaks,
    internalTrend: internalState.trendBias,
    swingTrend: swingState.trendBias,
  };
}

// ===== CONVENIENCE: get active OBs for a specific side =====================

export function getActiveOrderBlocks(
  candles: Candle[],
  side: "demand" | "supply",
  config?: SmcConfig,
): OrderBlock[] {
  const result = detectSmc(candles, config);
  return result.orderBlocks.filter((ob) => ob.type === side);
}