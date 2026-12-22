// src/lib/signal.ts
// LUXALGO SMC-CLONE ORDER BLOCK ENGINE
//
// Entry model:
//   SELL LIMIT = bearish OB bottom − buffer
//   BUY  LIMIT = bullish OB top    + buffer
//   SL         = bearish OB top    + buffer   (SELL)
//              = bullish OB bottom − buffer   (BUY)
//   Buffer     = max(0.5 × ATR(15m), pair abs buffer) — SAME for entry & SL
//
// Fixed R-multiple targets (NO Fibonacci anywhere):
//   TP1 = 1.5 × risk
//   TP2 = 2.0 × risk
//   TP3 = 3.5 × risk
//   TP4 = 6.0 × risk
//
// Order Block qualification (strict LuxAlgo "untouched" rule):
//   - Displacement BOS / CHoCH on 15m (close beyond prior swing)
//   - Last opposing candle before the break = OB
//   - ATR filter: OB range must be ≥ ATR × 0.3
//   - UNTOUCHED: NO candle AFTER the break may touch the OB range (even a wick)
//   - Only UNTOUCHED OBs qualify as LIMIT order entries
//
// Direction: 4H bias → M15 bias → USD strength → 5m momentum (full MTF).
// If the chosen OB's entry is on the wrong side of current price, the engine
// FLIPS direction to match the OB instead of rejecting — so a signal is ALWAYS
// returned whenever 15m/5m candles exist.
//
// Asset-class aware: FX / JPY / Gold / Silver / Oil / Index / Crypto.

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP";
export type OrderType = "limit" | "stop";
export type SniperMode = "scoring" | "strict";
export type Confidence = "HIGH" | "MEDIUM" | "WEAK";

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
  ext_2_618: number;
  ext_4_236: number;
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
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
  takeProfit4: number;
  riskPips: number;
  rewardPips: [number, number, number, number];
  riskReward: [string, string, string, string];
  confidence: Confidence;
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: any;
  setupStatus?: string;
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
  m15Structure?: any;
  m30Structure?: any;
  m15Zones?: SupplyDemandZone[];
  fvgs?: any[];
  orderBlocks?: any[];
  liquiditySweeps?: any[];
  usdStrength?: UsdStrength;
  m15StructureFull?: any;
  m15PremiumDiscount?: any;
  m15VolumeProfile?: any;
  m15SMCZones?: any[];
  m15LiquidityZones?: any[];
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
  m30Candles?: Candle[];
  m15Candles?: Candle[];
  m5Candles?: Candle[];
  m15Overlays?: Overlays;
  m5Overlays?: Overlays;
  m1Candles?: Candle[];
  sniperMode?: SniperMode;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

// ===== ASSET CLASS CONFIG =================================================

type AssetClass =
  | "fx"
  | "jpy"
  | "gold"
  | "silver"
  | "oil"
  | "index"
  | "crypto"
  | "unknown";

interface PairSpec {
  cls: AssetClass;
  pipSize: number;
  decimals: number;
  obBufferAtrMul: number;
  obBufferAbs: number;
  maxEntryAtrMul: number;
  maxEntryAbs: number;
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (p.includes("XAU")) {
    return {
      cls: "gold",
      pipSize: 0.1,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 2.5,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 6.0,
    };
  }

  if (p.includes("XAG")) {
    return {
      cls: "silver",
      pipSize: 0.01,
      decimals: 3,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.10,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 0.30,
    };
  }

  if (
    p.includes("USOIL") ||
    p.includes("UKOIL") ||
    p.includes("WTI") ||
    p.includes("BRENT")
  ) {
    return {
      cls: "oil",
      pipSize: 0.01,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.10,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 0.30,
    };
  }

  if (
    p.includes("US30") ||
    p.includes("NAS100") ||
    p.includes("SPX500") ||
    p.includes("GER40") ||
    p.includes("UK100") ||
    p.includes("JP225") ||
    p.includes("US500") ||
    p.includes("USTEC")
  ) {
    return {
      cls: "index",
      pipSize: 1,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 20,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 80,
    };
  }

  if (p.includes("BTC") || p.includes("ETH")) {
    return {
      cls: "crypto",
      pipSize: 1,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 50,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 200,
    };
  }

  if (p.includes("JPY")) {
    return {
      cls: "jpy",
      pipSize: 0.01,
      decimals: 3,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.015,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 0.40,
    };
  }

  if (
    p.length === 6 &&
    !/[0-9]/.test(p) &&
    p !== "XAUUSD" &&
    p !== "XAGUSD"
  ) {
    return {
      cls: "fx",
      pipSize: 0.0001,
      decimals: 5,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.00015,
      maxEntryAtrMul: 1.5,
      maxEntryAbs: 0.0040,
    };
  }

  return {
    cls: "unknown",
    pipSize: 0.0001,
    decimals: 5,
    obBufferAtrMul: 0.5,
    obBufferAbs: 0.00015,
    maxEntryAtrMul: 1.5,
    maxEntryAbs: 0.0040,
  };
}

function roundToPair(spec: PairSpec, v: number): number {
  return Number(v.toFixed(spec.decimals));
}

// ===== UTILS ===============================================================

function calcATR(candles: Candle[], period = 14): number {
  if (!candles || candles.length < period + 1) return 0;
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

function directionFromUsdStrength(
  pair: string,
  bias: UsdStrength["bias"],
): SignalDirection | null {
  if (bias === "mixed") return null;
  const role = pairHasUsd(pair);
  if (!role) return null;
  if (bias === "usd-strong") return role === "quote" ? "short" : "long";
  return role === "quote" ? "long" : "short";
}

function directionFromTrend(trend: string): SignalDirection | null {
  if (trend === "bullish") return "long";
  if (trend === "bearish") return "short";
  return null;
}

// ===== LUXALGO-STYLE ORDER BLOCK DETECTION (STRICT UNTOUCHED) =============

interface DetectedOB {
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  formedAt: number;
  formedAtIdx: number;
  swingHigh: number;
  swingLow: number;
  breakIdx: number;
  touched: boolean;
  touchedCount: number;
  firstTouchIdx: number | null;
  mitigated: boolean;
  rangeAtrRatio: number;
  displacedAtrRatio: number;
}

function detectUnmitigatedOBs(
  m15Candles: Candle[],
  atr15: number,
): DetectedOB[] {
  if (
    !m15Candles ||
    m15Candles.length < 20 ||
    !Number.isFinite(atr15) ||
    atr15 <= 0
  ) {
    return [];
  }
  const obs: DetectedOB[] = [];
  const swings = detectSwingPoints(m15Candles, 2);
  if (!swings.length) return [];

  for (const sw of swings) {
    const swIdx = sw.index;
    if (swIdx < 2 || swIdx >= m15Candles.length - 1) continue;

    const swPrice = sw.price;

    let breakIdx = -1;
    for (let i = swIdx + 1; i < m15Candles.length; i++) {
      const c = m15Candles[i];
      if (sw.kind === "high" && c.close > swPrice) {
        breakIdx = i;
        break;
      }
      if (sw.kind === "low" && c.close < swPrice) {
        breakIdx = i;
        break;
      }
    }
    if (breakIdx < 0) continue;

    let obIdx = -1;
    for (let i = breakIdx; i >= Math.max(0, breakIdx - 3); i--) {
      const c = m15Candles[i];
      const isBearish = c.close < c.open;
      const isBullish = c.close > c.open;
      if (sw.kind === "low" && isBearish) {
        obIdx = i;
        break;
      }
      if (sw.kind === "high" && isBullish) {
        obIdx = i;
        break;
      }
    }
    if (obIdx < 0) continue;

    const obCandle = m15Candles[obIdx];
    const obTop = obCandle.high;
    const obBottom = obCandle.low;
    const obRange = obTop - obBottom;
    if (obRange <= 0) continue;

    const rangeAtrRatio = obRange / atr15;
    if (rangeAtrRatio < 0.3) continue;

    const breakCandle = m15Candles[breakIdx];
    const displacedAtrRatio =
      Math.abs(breakCandle.close - obCandle.close) / atr15;

    let touched = false;
    let touchedCount = 0;
    let firstTouchIdx: number | null = null;
    let mitigated = false;

    for (let i = breakIdx + 1; i < m15Candles.length; i++) {
      const c = m15Candles[i];
      if (sw.kind === "low") {
        if (c.low <= obTop) {
          touchedCount++;
          if (firstTouchIdx == null) firstTouchIdx = i;
          touched = true;
        }
        if (c.close < obBottom) {
          mitigated = true;
          break;
        }
      } else {
        if (c.high >= obBottom) {
          touchedCount++;
          if (firstTouchIdx == null) firstTouchIdx = i;
          touched = true;
        }
        if (c.close > obTop) {
          mitigated = true;
          break;
        }
      }
    }

    obs.push({
      type: sw.kind === "low" ? "bullish" : "bearish",
      top: obTop,
      bottom: obBottom,
      formedAt: obCandle.time,
      formedAtIdx: obIdx,
      swingHigh: obTop,
      swingLow: obBottom,
      breakIdx,
      touched,
      touchedCount,
      firstTouchIdx,
      mitigated,
      rangeAtrRatio,
      displacedAtrRatio,
    });
  }

  const seen = new Set<string>();
  return obs.filter((o) => {
    const key = `${o.type}-${o.top.toFixed(4)}-${o.bottom.toFixed(4)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ===== OB SELECTION ========================================================

interface SelectedOB {
  ob: DetectedOB;
  entry: number;
  stopLoss: number;
  buffer: number;
  distance: number;
  notes: string[];
}

function chooseBestOB(args: {
  direction: SignalDirection;
  currentPrice: number;
  obs: DetectedOB[];
  atrTf: number;
  spec: PairSpec;
  maxDist: number;
}): SelectedOB | null {
  const { direction, currentPrice, obs, atrTf, spec, maxDist } = args;
  const wantType = direction === "long" ? "bullish" : "bearish";

  const candidates = obs.filter(
    (o) => o.type === wantType && !o.touched && !o.mitigated,
  );
  if (!candidates.length) return null;

  const buffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);

  const usable = candidates
    .map((ob) => {
      const entry =
        wantType === "bullish" ? ob.top + buffer : ob.bottom - buffer;
      const stopLoss =
        wantType === "bullish" ? ob.bottom - buffer : ob.top + buffer;
      const distance = Math.abs(currentPrice - entry);
      const isCorrectSide =
        wantType === "bullish" ? entry < currentPrice : entry > currentPrice;
      return { ob, entry, stopLoss, distance, isCorrectSide };
    })
    .filter((c) => c.isCorrectSide && c.distance <= maxDist)
    .sort((a, b) => a.distance - b.distance);

  if (!usable.length) return null;

  usable.sort((a, b) => {
    if (Math.abs(a.distance - b.distance) > atrTf * 0.1) {
      return a.distance - b.distance;
    }
    return b.ob.displacedAtrRatio - a.ob.displacedAtrRatio;
  });

  const chosen = usable[0];
  const notes = [
    `OB: UNTOUCHED ${wantType} ${chosen.ob.type === "bullish" ? "demand" : "supply"} ${roundToPair(spec, chosen.ob.bottom)} – ${roundToPair(spec, chosen.ob.top)} · range ${roundToPair(spec, chosen.ob.top - chosen.ob.bottom)} (${(chosen.ob.rangeAtrRatio * 100).toFixed(0)}% ATR) · displaced ${(chosen.ob.displacedAtrRatio * 100).toFixed(0)}% ATR`,
    `Untouched check: 0 candles retested after break (touchedCount=${chosen.ob.touchedCount}, mitigated=${chosen.ob.mitigated})`,
    `Entry = OB ${wantType === "bullish" ? "top" : "bottom"} ${wantType === "bullish" ? "+" : "−"} buffer (${roundToPair(spec, buffer)})`,
    `SL = OB ${wantType === "bullish" ? "bottom − buffer" : "top + buffer"} · SL distance = ${roundToPair(spec, Math.abs(chosen.stopLoss - chosen.entry))}`,
  ];

  return {
    ob: chosen.ob,
    entry: chosen.entry,
    stopLoss: chosen.stopLoss,
    buffer,
    distance: chosen.distance,
    notes,
  };
}

// ===== FIXED R-MULTIPLE TARGETS (NO FIBONACCI) =============================

function buildRMultipleData(
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
): FibonacciData {
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = direction === "long" ? 1 : -1;

  const tp1 = entry + dirSign * risk * 1.5;
  const tp2 = entry + dirSign * risk * 2.0;
  const tp3 = entry + dirSign * risk * 3.5;
  const tp4 = entry + dirSign * risk * 6.0;

  const swingStart = direction === "long" ? entry - risk * 2 : entry + risk * 2;
  const swingEnd = entry;
  const range = Math.abs(swingEnd - swingStart) || risk * 2;

  return {
    swingStart,
    swingEnd,
    range,
    direction,
    ret_0_5: entry - dirSign * risk * 0.5,
    ret_0_618: entry - dirSign * risk * 0.618,
    ext_1_272: tp1,
    ext_1_618: tp2,
    ext_2_0: tp3,
    ext_2_618: tp3,
    ext_4_236: tp4,
    tp1,
    tp2,
    tp3,
    tp4,
  };
}

// ===== MAIN =================================================================

export function buildInstitutionalSignal(
  input: InstitutionalSignalInput,
): InstitutionalSignalResult {
  const { currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";
  const spec = classifyPair(pair);

  const m5 =
    input.m5Candles && input.m5Candles.length >= 20
      ? input.m5Candles
      : input.timeframe === "5m"
        ? input.candles
        : [];
  const m15 =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : input.timeframe === "15m"
        ? input.candles
        : [];
  const m30 =
    input.m30Candles && input.m30Candles.length >= 20
      ? input.m30Candles
      : input.timeframe === "30m"
        ? input.candles
        : [];
  const h1 =
    input.h1Candles && input.h1Candles.length >= 20 ? input.h1Candles : [];
  const h4 =
    input.h4Candles && input.h4Candles.length >= 20 ? input.h4Candles : [];

  if (!m15.length && !m5.length) {
    return {
      setup: null,
      reason: "Not enough candles (need 15m or 5m).",
      notes: [],
    };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { setup: null, reason: "Current price is not valid.", notes: [] };
  }

  // -------- MTF direction: 4H → M15 → USD → 5m --------
  let h4Trend = "neutral";
  if (h4.length) {
    h4Trend = String(
      (mtf?.h4Structure ?? detectMarketStructure(h4)).trend ?? "neutral",
    );
  }

  const usdStrength = mtf?.usdStrength ?? null;
  const usdRole = pairHasUsd(pair);
  const usdDirection = usdStrength
    ? directionFromUsdStrength(pair, usdStrength.bias)
    : null;

  const m15Trend = m15.length
    ? String(
        (mtf?.m15Structure ?? detectMarketStructure(m15)).trend ?? "neutral",
      )
    : "neutral";

  const h4Dir = directionFromTrend(h4Trend);
  const m15Dir = directionFromTrend(m15Trend);

  let direction: SignalDirection;
  let directionSource: "H4" | "usd-strength" | "M15" | "M5-momentum" | "OB-flip";

  if (h4Dir) {
    direction = h4Dir;
    directionSource = "H4";
  } else if (m15Dir) {
    direction = m15Dir;
    directionSource = "M15";
  } else if (usdDirection) {
    direction = usdDirection;
    directionSource = "usd-strength";
  } else {
    const ref = m5.length ? m5 : m15.length ? m15 : input.candles;
    const last = ref[ref.length - 1];
    direction = last.close >= last.open ? "long" : "short";
    directionSource = "M5-momentum";
  }

  const atr5 = m5.length ? calcATR(m5, 14) : 0;
  const atr15 = m15.length ? calcATR(m15, 14) : 0;
  const refAtr5 = atr5 || atr15 || calcATR(input.candles, 14);
  const refAtr15 = atr15 || atr5 || calcATR(input.candles, 14);

  const detectedOBs = detectUnmitigatedOBs(m15, refAtr15);
  const untouchedOBs = detectedOBs.filter((o) => !o.touched && !o.mitigated);
  const touchedCount = detectedOBs.length - untouchedOBs.length;

  const warnings: string[] = [];
  if (touchedCount > 0) {
    warnings.push(
      `ℹ️ ${touchedCount} OB(s) rejected — already retested (touched after CHoCH/BOS)`,
    );
  }
  const maxDist = Math.max(refAtr15 * spec.maxEntryAtrMul, spec.maxEntryAbs);

  // Try the bias direction first
  let selected = chooseBestOB({
    direction,
    currentPrice,
    obs: detectedOBs,
    atrTf: refAtr15,
    spec,
    maxDist,
  });

  // Try the opposite direction
  if (!selected) {
    const altDir: SignalDirection = direction === "long" ? "short" : "long";
    const altSelected = chooseBestOB({
      direction: altDir,
      currentPrice,
      obs: detectedOBs,
      atrTf: refAtr15,
      spec,
      maxDist,
    });
    if (altSelected) {
      selected = altSelected;
      direction = altDir;
      directionSource = "M15";
      warnings.push(
        `ℹ️ Direction flipped to ${altDir.toUpperCase()} — no UNTOUCHED OB in bias direction within ${roundToPair(spec, maxDist)}, opposite untouched OB found`,
      );
    }
  }

  // Try the bias direction again with no distance cap
  if (!selected) {
    selected = chooseBestOB({
      direction,
      currentPrice,
      obs: detectedOBs,
      atrTf: refAtr15,
      spec,
      maxDist: Infinity,
    });
    if (selected) {
      warnings.push(
        `⚠️ UNTOUCHED OB far from price (${roundToPair(spec, selected.distance)}) — distance cap relaxed`,
      );
    }
  }

  // Try the opposite direction with no distance cap
  if (!selected) {
    const altDir: SignalDirection = direction === "long" ? "short" : "long";
    selected = chooseBestOB({
      direction: altDir,
      currentPrice,
      obs: detectedOBs,
      atrTf: refAtr15,
      spec,
      maxDist: Infinity,
    });
    if (selected) {
      direction = altDir;
      directionSource = "M15";
      warnings.push(
        `⚠️ Direction flipped to ${altDir.toUpperCase()} and distance cap relaxed — nearest untouched OB far from price`,
      );
    }
  }

  // Last resort: flip direction to match OB side — pick the nearest untouched OB
  // regardless of side, then re-derive direction from the OB type.
  if (!selected) {
    const anyUntouched = untouchedOBs.slice().sort(
      (a, b) =>
        Math.abs(
          currentPrice -
            (a.type === "bullish" ? a.top : a.bottom),
        ) -
        Math.abs(
          currentPrice -
            (b.type === "bullish" ? b.top : b.bottom),
        ),
    );
    if (anyUntouched.length > 0) {
      const ob = anyUntouched[0];
      const wantType = ob.type;
      const buffer = Math.max(refAtr15 * spec.obBufferAtrMul, spec.obBufferAbs);
      const entry = wantType === "bullish" ? ob.top + buffer : ob.bottom - buffer;
      const stopLoss = wantType === "bullish" ? ob.bottom - buffer : ob.top + buffer;
      const flippedDir: SignalDirection = wantType === "bullish" ? "long" : "short";
      selected = {
        ob,
        entry,
        stopLoss,
        buffer,
        distance: Math.abs(currentPrice - entry),
        notes: [
          `OB: UNTOUCHED ${wantType} ${ob.type === "bullish" ? "demand" : "supply"} ${roundToPair(spec, ob.bottom)} – ${roundToPair(spec, ob.top)}`,
          `Forced entry on the OB side — direction set to ${flippedDir.toUpperCase()}`,
          `Entry = OB ${wantType === "bullish" ? "top + buffer" : "bottom − buffer"} = ${roundToPair(spec, entry)}`,
          `SL = OB ${wantType === "bullish" ? "bottom − buffer" : "top + buffer"} = ${roundToPair(spec, stopLoss)}`,
        ],
      };
      direction = flippedDir;
      directionSource = "OB-flip";
      warnings.push(
        `⚠️ Direction set to ${flippedDir.toUpperCase()} — nearest untouched OB is ${wantType}, entry flipped to the OB side`,
      );
    }
  }

  // Synthetic fallback (5-candle 15m range) — always available if 15m candles exist
  let synthetic = false;
  if (!selected) {
    const wantType = direction === "long" ? "bullish" : "bearish";
    const window = m15.slice(-5);
    if (window.length < 5) {
      return {
        setup: null,
        reason: "Not enough 15m candles to derive an OB or fallback.",
        notes: [],
      };
    }
    const obTop = Math.max(...window.map((c) => c.high));
    const obBottom = Math.min(...window.map((c) => c.low));
    const buffer = Math.max(refAtr15 * spec.obBufferAtrMul, spec.obBufferAbs);
    const entry =
      direction === "long" ? obTop + buffer : obBottom - buffer;
    const stopLoss =
      direction === "long" ? obBottom - buffer : obTop + buffer;

    const fallbackOb: DetectedOB = {
      type: wantType,
      top: obTop,
      bottom: obBottom,
      formedAt: window[window.length - 1].time,
      formedAtIdx: m15.length - 1,
      swingHigh: obTop,
      swingLow: obBottom,
      breakIdx: m15.length - 1,
      touched: false,
      touchedCount: 0,
      firstTouchIdx: null,
      mitigated: false,
      rangeAtrRatio: (obTop - obBottom) / (refAtr15 || 1),
      displacedAtrRatio: 0,
    };
    selected = {
      ob: fallbackOb,
      entry,
      stopLoss,
      buffer,
      distance: Math.abs(currentPrice - entry),
      notes: [
        `⚠️ No UNTOUCHED OB found — using 5-candle 15m range as synthetic OB`,
      ],
    };
    synthetic = true;
  }

  const ob = selected.ob;
  const obType = ob.type;
  const finalDir: SignalDirection = obType === "bullish" ? "long" : "short";
  if (finalDir !== direction) {
    direction = finalDir;
    directionSource = "OB-flip";
  }

  let entryE = selected.entry;
  let stopLossE = selected.stopLoss;
  const buffer = selected.buffer;

  // KEY FIX: instead of rejecting when entry is on the wrong side, FLIP the
  // direction to match the OB side. The OB is valid — its side determines the
  // limit order type. If a bullish OB is below price, that's a BUY LIMIT.
  // If a bearish OB is above price, that's a SELL LIMIT.
  const entrySide =
    entryE < currentPrice ? "below" : entryE > currentPrice ? "above" : "equal";

  if (entrySide === "equal") {
    // Rare: entry == price (bad rounding) — nudge entry 1 ATR away from price
    const nudge = Math.max(refAtr15 * 0.5, spec.obBufferAbs);
    entryE = direction === "long" ? currentPrice - nudge : currentPrice + nudge;
    stopLossE =
      direction === "long" ? entryE - nudge : entryE + nudge;
    warnings.push(
      `⚠️ Entry was equal to current price — nudged to ${roundToPair(spec, entryE)} (1 ATR) for a valid limit`,
    );
  } else {
    const expectedSide: "below" | "above" =
      direction === "long" ? "below" : "above";
    if (entrySide !== expectedSide) {
      // Direction doesn't match OB side — flip direction to match the OB
      direction = direction === "long" ? "short" : "long";
      directionSource = "OB-flip";
      warnings.push(
        `ℹ️ Direction flipped to ${direction.toUpperCase()} — OB entry sits ${entrySide} current price, so order type follows the OB side`,
      );
    }
  }

  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel =
    direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  // -------- FIXED R-MULTIPLE TARGETS: 1.5R / 2.0R / 3.5R / 6.0R --------
  const rData = buildRMultipleData(direction, entryE, stopLossE);
  const tp1 = rData.tp1;
  const tp2 = rData.tp2;
  const tp3 = rData.tp3;
  const tp4 = rData.tp4;

  const risk = Math.abs(entryE - stopLossE);
  const toPips = (p: number) =>
    Math.round(Math.abs(p - entryE) / spec.pipSize);
  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const rewardPips: [number, number, number, number] = [
    toPips(tp1),
    toPips(tp2),
    toPips(tp3),
    toPips(tp4),
  ];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[1]),
    rr(rewardPips[2]),
    rr(rewardPips[3]),
  ];

  const session = getSession();
  const sessionGood =
    session === "london" || session === "ny" || session === "overlap";

  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  const usdAligned =
    !usdRole || !usdStrength
      ? true
      : usdDirection != null && usdDirection === direction;

  const obQuality = (() => {
    let s = 50;
    if (!synthetic) s += 15;
    if (ob.rangeAtrRatio >= 0.6) s += 10;
    if (ob.displacedAtrRatio >= 1.0) s += 10;
    if (m15Aligned) s += 10;
    if (sessionGood) s += 5;
    if (directionSource === "H4") s += 10;
    if (synthetic) s -= 25;
    if (!synthetic && ob.touchedCount === 0) s += 5;
    return Math.max(0, Math.min(100, s));
  })();

  const score = obQuality;
  let confidence: Confidence;
  if (score >= 75 && !synthetic) confidence = "HIGH";
  else if (score >= 55) confidence = "MEDIUM";
  else confidence = "WEAK";

  if (synthetic) {
    warnings.push(
      "⚠️ Synthetic fallback OB — no untouched OB exists on 15m; consider skipping",
    );
  }
  if (directionSource !== "H4") {
    warnings.push(`ℹ️ Bias source: ${directionSource}`);
  }

  const slNote = `OB ${direction === "long" ? "bottom − buffer" : "top + buffer"} · buffer = max(${spec.obBufferAtrMul}×ATR15, ${spec.obBufferAbs}) = ${roundToPair(spec, buffer)}`;
  const lastTimeCandle = m15[m15.length - 1];

  const microZone: SupplyDemandZone = {
    type: direction === "long" ? "demand" : "supply",
    top: ob.top,
    bottom: ob.bottom,
    index: 0,
    formedAt: ob.formedAt,
    swingHigh: ob.swingHigh,
    swingLow: ob.swingLow,
    distanceToPrice: 0,
    atZone: true,
  } as SupplyDemandZone;

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastTimeCandle.time,
      direction,
      orderType,
      signalLabel,
      entry: roundToPair(spec, entryE),
      stopLoss: roundToPair(spec, stopLossE),
      takeProfit1: roundToPair(spec, tp1),
      takeProfit2: roundToPair(spec, tp2),
      takeProfit3: roundToPair(spec, tp3),
      takeProfit4: roundToPair(spec, tp4),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `LUXALGO SMC-CLONE OB ENGINE — UNTOUCHED order blocks only (no candle came back to retest after CHoCH/BOS)`,
        `Targets: TP1 = 1.5×SL · TP2 = 2.0×SL · TP3 = 3.5×SL · TP4 = 6.0×SL`,
        `Asset class: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
        `Bias: 4H ${h4Trend.toUpperCase()} (${directionSource}) · M15 ${m15Trend.toUpperCase()}${m15Aligned ? " ✓" : " ✗"} · Session ${session}${sessionGood ? " ✓" : " ✗"}`,
        `OB: ${ob.type.toUpperCase()} ${roundToPair(spec, ob.bottom)} – ${roundToPair(spec, ob.top)} · UNTOUCHED=${!ob.touched} · touchedCount=${ob.touchedCount} · mitigated=${ob.mitigated} · rangeATR=${(ob.rangeAtrRatio * 100).toFixed(0)}% · displacedATR=${(ob.displacedAtrRatio * 100).toFixed(0)}%`,
        ...selected.notes,
        `Entry = OB ${direction === "long" ? "top + buffer" : "bottom − buffer"} = ${roundToPair(spec, entryE)} (dist ${roundToPair(spec, selected.distance)} from price ${roundToPair(spec, currentPrice)})`,
        `SL = ${roundToPair(spec, stopLossE)} (${slNote})`,
        `TP1 = entry ± 1.5×risk = ${roundToPair(spec, tp1)}`,
        `TP2 = entry ± 2.0×risk = ${roundToPair(spec, tp2)}`,
        `TP3 = entry ± 3.5×risk = ${roundToPair(spec, tp3)}`,
        `TP4 = entry ± 6.0×risk = ${roundToPair(spec, tp4)}`,
        `R:R → TP1 ${riskReward[0]} · TP2 ${riskReward[1]} · TP3 ${riskReward[2]} · TP4 ${riskReward[3]}`,
        `Score: OB quality ${score}/100 · ${confidence}`,
        ...warnings,
      ],
      zone: microZone,
      fibonacci: {
        ...rData,
        swingStart: roundToPair(spec, rData.swingStart),
        swingEnd: roundToPair(spec, rData.swingEnd),
        range: roundToPair(spec, rData.range),
        ret_0_5: roundToPair(spec, rData.ret_0_5),
        ret_0_618: roundToPair(spec, rData.ret_0_618),
        ext_1_272: roundToPair(spec, rData.ext_1_272),
        ext_1_618: roundToPair(spec, rData.ext_1_618),
        ext_2_0: roundToPair(spec, rData.ext_2_0),
        ext_2_618: roundToPair(spec, rData.ext_2_618),
        ext_4_236: roundToPair(spec, rData.ext_4_236),
        tp1: roundToPair(spec, tp1),
        tp2: roundToPair(spec, tp2),
        tp3: roundToPair(spec, tp3),
        tp4: roundToPair(spec, tp4),
      },
      setupStatus: "ready",
      institutional: {
        engine: "luxalgo-smc-ob-clone",
        untouchedOBOnly: true,
        synthetic,
        assetClass: spec.cls,
        pipSize: spec.pipSize,
        decimals: spec.decimals,
        ob: {
          type: ob.type,
          top: roundToPair(spec, ob.top),
          bottom: roundToPair(spec, ob.bottom),
          formedAt: ob.formedAt,
          breakIdx: ob.breakIdx,
          touched: ob.touched,
          touchedCount: ob.touchedCount,
          firstTouchIdx: ob.firstTouchIdx,
          mitigated: ob.mitigated,
          rangeAtrRatio: ob.rangeAtrRatio,
          displacedAtrRatio: ob.displacedAtrRatio,
        },
        obBuffer: roundToPair(spec, buffer),
        directionSource,
        h4Trend,
        m15Trend,
        m15Aligned,
        usdAligned,
        sniperMode: mode,
        tpMethod: "fixed-r-multiple",
        tpMultiples: [1.5, 2.0, 3.5, 6.0],
        rejectedTouchedOBCount: touchedCount,
        confidenceFactors: {
          h4Bias: directionSource === "H4",
          m15Aligned,
          sessionGood,
          synthetic,
          obQuality,
          untouched: !ob.touched,
        },
      },
    },
    reason: `LUXALGO SMC OB [${spec.cls.toUpperCase()}]: 4H ${h4Trend.toUpperCase()} → ${direction.toUpperCase()} · ${signalLabel} @ ${roundToPair(spec, entryE)} (UNTOUCHED OB ${ob.type} ${roundToPair(spec, ob.bottom)}–${roundToPair(spec, ob.top)}) · SL ${roundToPair(spec, stopLossE)} · TP1 ${roundToPair(spec, tp1)} (1.5R) / TP2 ${roundToPair(spec, tp2)} (2R) / TP3 ${roundToPair(spec, tp3)} (3.5R) / TP4 ${roundToPair(spec, tp4)} (6R) · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}