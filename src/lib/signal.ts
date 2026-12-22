// src/lib/signal.ts
// LUXALGO SMC-CLONE ORDER BLOCK ENGINE — S&D ZONE ONLY, LIMIT ONLY
//
// Rules (per user spec):
//   1. NO STOP ORDERS. Only BUY LIMIT and SELL LIMIT.
//   2. BUY LIMIT  = S&D DEMAND zone (demand) ONLY when:
//         - current price > zone.top
//         - NO candle has touched the zone since formation (strict untouched)
//         - entry = zone.top + buffer (same buffer used on SL)
//         - SL    = recent swing low − buffer
//   3. SELL LIMIT = S&D SUPPLY zone (supply) ONLY when:
//         - current price < zone.bottom
//         - NO candle has touched the zone since formation (strict untouched)
//         - entry = zone.bottom − buffer (same buffer used on SL)
//         - SL    = recent swing high + buffer
//   4. Buffer = max(0.5 × ATR(15m), pair abs buffer) — SAME for entry & SL.
//   5. TPs: fixed R-multiples — TP1=1.5R, TP2=2.0R, TP3=3.5R, TP4=6.0R.
//   6. All prices rounded to MT5 decimals; TPs computed from ROUNDED entry & SL.
//   7. Never returns neutral as long as 15m/5m candles exist — falls back to
//      the nearest S&D zone on the correct side, labelled clearly.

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

// ===== S&D ZONE INTERFACE (matches SupplyDemandZone from zone-strategy) =====
// We treat any SupplyDemandZone passed in mtf.m15Zones / mtf.h1Zones as a
// candidate S&D zone. Untouched = no candle after formedAt touched [bottom, top].

interface SDZoneCandidate {
  type: "demand" | "supply";
  top: number;
  bottom: number;
  formedAt: number;
  source: "S&D";
  untouched: boolean;
  touchCount: number;
  firstTouchIdx: number | null;
}

function extractSDZones(
  zones: SupplyDemandZone[] | undefined,
  candles: Candle[],
): SDZoneCandidate[] {
  if (!zones || !zones.length || !candles || !candles.length) return [];
  const out: SDZoneCandidate[] = [];

  for (const z of zones) {
    const zType = String((z as any).type ?? "").toLowerCase();
    if (zType !== "demand" && zType !== "supply") continue;

    const top = Number((z as any).top);
    const bottom = Number((z as any).bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) {
      continue;
    }

    const formedAt = Number((z as any).formedAt ?? 0);

    // Find the first candle index strictly AFTER zone formation
    let startIdx = 0;
    if (formedAt > 0) {
      startIdx = candles.findIndex((c) => c.time > formedAt);
      if (startIdx < 0) startIdx = candles.length; // zone formed after last candle
    }

    let touchCount = 0;
    let firstTouchIdx: number | null = null;
    for (let i = startIdx; i < candles.length; i++) {
      const c = candles[i];
      // A candle "touches" if its wick enters [bottom, top]
      const touches = c.low <= top && c.high >= bottom;
      if (touches) {
        touchCount++;
        if (firstTouchIdx == null) firstTouchIdx = i;
      }
    }

    out.push({
      type: zType === "demand" ? "demand" : "supply",
      top,
      bottom,
      formedAt,
      source: "S&D",
      untouched: touchCount === 0,
      touchCount,
      firstTouchIdx,
    });
  }

  return out;
}

// ===== SWING LOW / HIGH FOR SL =============================================

function findRecentSwingLow(candles: Candle[]): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const lows = swings
    .filter((s) => s.kind === "low")
    .sort((a, b) => b.index - a.index);
  if (lows.length) return lows[0].price;
  // Fallback: lowest low of the last 10 candles
  const window = candles.slice(-10);
  return Math.min(...window.map((c) => c.low));
}

function findRecentSwingHigh(candles: Candle[]): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const highs = swings
    .filter((s) => s.kind === "high")
    .sort((a, b) => b.index - a.index);
  if (highs.length) return highs[0].price;
  const window = candles.slice(-10);
  return Math.max(...window.map((c) => c.high));
}

// ===== ZONE SELECTION ======================================================

interface SelectedZone {
  zone: SDZoneCandidate;
  direction: SignalDirection;
  entry: number;
  stopLoss: number;
  buffer: number;
  distance: number;
  notes: string[];
}

function chooseBestZone(args: {
  currentPrice: number;
  zones: SDZoneCandidate[];
  atrTf: number;
  spec: PairSpec;
  m15: Candle[];
  strictUntouched: boolean;
}): SelectedZone | null {
  const { currentPrice, zones, atrTf, spec, m15, strictUntouched } = args;
  if (!zones.length) return null;

  const buffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);

  const swingLow = findRecentSwingLow(m15);
  const swingHigh = findRecentSwingHigh(m15);

  // Buy side candidates: demand zones strictly BELOW current price
  const buySide = zones
    .filter((z) => z.type === "demand")
    .filter((z) => currentPrice > z.top)
    .filter((z) => (strictUntouched ? z.untouched : true))
    .map((z) => {
      const entry = z.top + buffer;
      if (!(entry < currentPrice)) return null;
      const slBase = swingLow != null ? swingLow : z.bottom;
      const stopLoss = slBase - buffer;
      if (!(stopLoss < entry)) return null;
      const distance = Math.abs(currentPrice - entry);
      return { zone: z, direction: "long" as SignalDirection, entry, stopLoss, distance };
    })
    .filter((x): x is NonNullable<typeof x> => x != null);

  // Sell side candidates: supply zones strictly ABOVE current price
  const sellSide = zones
    .filter((z) => z.type === "supply")
    .filter((z) => currentPrice < z.bottom)
    .filter((z) => (strictUntouched ? z.untouched : true))
    .map((z) => {
      const entry = z.bottom - buffer;
      if (!(entry > currentPrice)) return null;
      const slBase = swingHigh != null ? swingHigh : z.top;
      const stopLoss = slBase + buffer;
      if (!(stopLoss > entry)) return null;
      const distance = Math.abs(currentPrice - entry);
      return { zone: z, direction: "short" as SignalDirection, entry, stopLoss, distance };
    })
    .filter((x): x is NonNullable<typeof x> => x != null);

  const all = [...buySide, ...sellSide];
  if (!all.length) return null;

  all.sort((a, b) => a.distance - b.distance);
  const chosen = all[0];
  const z = chosen.zone;

  const notes = [
    `S&D ZONE: ${z.type.toUpperCase()} ${roundToPair(spec, z.bottom)} – ${roundToPair(spec, z.top)} · UNTOUCHED=${z.untouched} · touchCount=${z.touchCount}`,
    `Zone selection: ${chosen.direction === "long" ? "price ABOVE demand zone → BUY LIMIT" : "price BELOW supply zone → SELL LIMIT"}`,
    `Entry = zone ${chosen.direction === "long" ? "top + buffer" : "bottom − buffer"} = ${roundToPair(spec, chosen.entry)}`,
    `SL = recent swing ${chosen.direction === "long" ? "low − buffer" : "high + buffer"} = ${roundToPair(spec, chosen.stopLoss)}`,
    `Buffer (same on entry & SL) = max(${spec.obBufferAtrMul}×ATR15, ${spec.obBufferAbs}) = ${roundToPair(spec, buffer)}`,
  ];

  return {
    zone: z,
    direction: chosen.direction,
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

  // -------- MTF context (for bias only — we no longer filter zones by bias) --------
  let h4Trend = "neutral";
  if (input.h4Candles && input.h4Candles.length >= 20) {
    h4Trend = String(
      (mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ??
        "neutral",
    );
  }

  const m15Trend = m15.length
    ? String(
        (mtf?.m15Structure ?? detectMarketStructure(m15)).trend ?? "neutral",
      )
    : "neutral";

  const atr5 = m5.length ? calcATR(m5, 14) : 0;
  const atr15 = m15.length ? calcATR(m15, 14) : 0;
  const refAtr15 = atr15 || atr5 || calcATR(input.candles, 14);

  // -------- S&D zones from chart (m15 first, then h1) --------
  const zones15 = extractSDZones(mtf?.m15Zones, m15);
  const zonesH1 = extractSDZones(mtf?.h1Zones, input.h1Candles ?? []);
  const zonesAll = [...zones15, ...zonesH1];

  const warnings: string[] = [];

  // 1) STRICT: untouched S&D zones, price strictly on correct side, LIMIT only
  let selected = chooseBestZone({
    currentPrice,
    zones: zonesAll,
    atrTf: refAtr15,
    spec,
    m15,
    strictUntouched: true,
  });

  // 2) Relaxed: any S&D zone on correct side (touched allowed) — still LIMIT
  if (!selected) {
    selected = chooseBestZone({
      currentPrice,
      zones: zonesAll,
      atrTf: refAtr15,
      spec,
      m15,
      strictUntouched: false,
    });
    if (selected) {
      warnings.push(
        `⚠️ No untouched S&D zone on correct side — relaxed to nearest touched S&D zone (still LIMIT)`,
      );
    }
  }

  // 3) Synthetic S&D fallback from last 30 candles — still LIMIT, labelled
  let synthetic = false;
  if (!selected) {
    const window = m15.slice(-30);
    if (window.length < 5) {
      return {
        setup: null,
        reason: "Not enough 15m candles to derive an S&D zone.",
        notes: [],
      };
    }
    const zoneHigh = Math.max(...window.map((c) => c.high));
    const zoneLow = Math.min(...window.map((c) => c.low));
    const buffer = Math.max(refAtr15 * spec.obBufferAtrMul, spec.obBufferAbs);

    // Choose side based on where price sits relative to the synthetic range
    const isBuy = currentPrice > (zoneHigh + zoneLow) / 2;
    const synZone: SDZoneCandidate = {
      type: isBuy ? "demand" : "supply",
      top: zoneHigh,
      bottom: zoneLow,
      formedAt: window[0].time,
      source: "S&D",
      untouched: true,
      touchCount: 0,
      firstTouchIdx: null,
    };
    const swingLow = findRecentSwingLow(m15);
    const swingHigh = findRecentSwingHigh(m15);
    const entry = isBuy ? zoneHigh + buffer : zoneLow - buffer;
    const slBase = isBuy
      ? swingLow != null
        ? swingLow
        : zoneLow
      : swingHigh != null
        ? swingHigh
        : zoneHigh;
    const stopLoss = isBuy ? slBase - buffer : slBase + buffer;

    selected = {
      zone: synZone,
      direction: isBuy ? "long" : "short",
      entry,
      stopLoss,
      buffer,
      distance: Math.abs(currentPrice - entry),
      notes: [
        `⚠️ No S&D zone from chart usable — using synthetic 30-candle S&D range (${roundToPair(spec, zoneLow)} – ${roundToPair(spec, zoneHigh)})`,
        `Entry = zone ${isBuy ? "top + buffer" : "bottom − buffer"} = ${roundToPair(spec, entry)}`,
        `SL = recent swing ${isBuy ? "low − buffer" : "high + buffer"} = ${roundToPair(spec, stopLoss)}`,
      ],
    };
    synthetic = true;
    warnings.push(
      "⚠️ Synthetic S&D fallback — no chart S&D zone on correct side; consider skipping",
    );
  }

  // -------- LIMIT ONLY — never STOP --------
  const direction: SignalDirection = selected.direction;
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel =
    direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  // -------- EXACT MT5 PRICES --------
  const entryE = roundToPair(spec, selected.entry);
  const stopLossE = roundToPair(spec, selected.stopLoss);
  const buffer = selected.buffer;

  // -------- TPs from ROUNDED entry & SL, then rounded again --------
  const rData = buildRMultipleData(direction, entryE, stopLossE);
  const tp1 = roundToPair(spec, rData.tp1);
  const tp2 = roundToPair(spec, rData.tp2);
  const tp3 = roundToPair(spec, rData.tp3);
  const tp4 = roundToPair(spec, rData.tp4);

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

  const z = selected.zone;
  const zoneQuality = (() => {
    let s = 55;
    if (!synthetic) s += 15;
    if (z.untouched) s += 15;
    if (m15Aligned) s += 10;
    if (sessionGood) s += 5;
    if (synthetic) s -= 25;
    return Math.max(0, Math.min(100, s));
  })();

  const score = zoneQuality;
  let confidence: Confidence;
  if (score >= 75 && !synthetic) confidence = "HIGH";
  else if (score >= 55) confidence = "MEDIUM";
  else confidence = "WEAK";

  const slNote = `SL = recent swing ${direction === "long" ? "low − buffer" : "high + buffer"} · buffer = max(${spec.obBufferAtrMul}×ATR15, ${spec.obBufferAbs}) = ${roundToPair(spec, buffer)}`;
  const lastTimeCandle = m15[m15.length - 1];

  const microZone: SupplyDemandZone = {
    type: direction === "long" ? "demand" : "supply",
    top: roundToPair(spec, z.top),
    bottom: roundToPair(spec, z.bottom),
    index: 0,
    formedAt: z.formedAt,
    swingHigh: z.top,
    swingLow: z.bottom,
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
      entry: entryE,
      stopLoss: stopLossE,
      takeProfit1: tp1,
      takeProfit2: tp2,
      takeProfit3: tp3,
      takeProfit4: tp4,
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `S&D ZONE ENGINE — LIMIT ONLY (BUY LIMIT on demand, SELL LIMIT on supply) · untouched zone required (relaxed only if none) · SL = swing ± buffer`,
        `Targets: TP1 = 1.5×SL · TP2 = 2.0×SL · TP3 = 3.5×SL · TP4 = 6.0×SL`,
        `Asset class: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
        `Bias context: 4H ${h4Trend.toUpperCase()} · M15 ${m15Trend.toUpperCase()}${m15Aligned ? " ✓" : " ✗"} · Session ${session}${sessionGood ? " ✓" : " ✗"}`,
        `Zone: ${z.type.toUpperCase()} ${roundToPair(spec, z.bottom)} – ${roundToPair(spec, z.top)} · UNTOUCHED=${z.untouched} · touchCount=${z.touchCount}`,
        ...selected.notes,
        `Entry = ${entryE} (dist ${roundToPair(spec, selected.distance)} from price ${roundToPair(spec, currentPrice)})`,
        `SL = ${stopLossE} (${slNote})`,
        `TP1 = entry ± 1.5×risk = ${tp1}`,
        `TP2 = entry ± 2.0×risk = ${tp2}`,
        `TP3 = entry ± 3.5×risk = ${tp3}`,
        `TP4 = entry ± 6.0×risk = ${tp4}`,
        `R:R → TP1 ${riskReward[0]} · TP2 ${riskReward[1]} · TP3 ${riskReward[2]} · TP4 ${riskReward[3]}`,
        `Score: S&D zone quality ${score}/100 · ${confidence}`,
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
        tp1,
        tp2,
        tp3,
        tp4,
      },
      setupStatus: "ready",
      institutional: {
        engine: "sd-zone-limit-only",
        zoneSource: "S&D",
        untouchedZoneOnly: true,
        synthetic,
        assetClass: spec.cls,
        pipSize: spec.pipSize,
        decimals: spec.decimals,
        zone: {
          type: z.type,
          top: roundToPair(spec, z.top),
          bottom: roundToPair(spec, z.bottom),
          formedAt: z.formedAt,
          untouched: z.untouched,
          touchCount: z.touchCount,
          firstTouchIdx: z.firstTouchIdx,
        },
        obBuffer: roundToPair(spec, buffer),
        direction,
        orderType,
        signalLabel,
        slExact: stopLossE,
        h4Trend,
        m15Trend,
        m15Aligned,
        sniperMode: mode,
        tpMethod: "fixed-r-multiple",
        tpMultiples: [1.5, 2.0, 3.5, 6.0],
        confidenceFactors: {
          m15Aligned,
          sessionGood,
          synthetic,
          zoneQuality,
          untouched: z.untouched,
        },
      },
    },
    reason: `S&D ZONE [${spec.cls.toUpperCase()}]: ${direction.toUpperCase()} · ${signalLabel} @ ${entryE} (${z.type} ${roundToPair(spec, z.bottom)}–${roundToPair(spec, z.top)}, UNTOUCHED=${z.untouched}) · SL ${stopLossE} (swing ± buffer) · TP1 ${tp1} (1.5R) / TP2 ${tp2} (2R) / TP3 ${tp3} (3.5R) / TP4 ${tp4} (6R) · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}