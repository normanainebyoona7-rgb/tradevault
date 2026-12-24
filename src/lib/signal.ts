// src/lib/signal.ts
// SIMPLIFIED OB ENGINE — always returns BUY LIMIT + SELL LIMIT when candles exist
// - Zone pick: MOST RECENT UNMITIGATED zone (formedAt desc), not "closest to price".
// - Mitigation: candle CLOSE beyond the zone's protective edge invalidates the zone.
// - Lookback window: last 50 candles for mitigation check; whole-array fallback.
// - SL: anchored at the ENTRY candle, 15 candles back (unchanged).
// - TP: ONE target — TP1 = entry + 1.5 × risk. TP2=TP3=TP4=TP1 (was 1×).
// - Equalization: shorter SL/TP widened to match the longer one (1.5× TP).
// - H1-BIAS CONVERSION: counter-bias LIMIT becomes a STOP in the bias
//   direction, at the same entry price, with SL/TP mirrored to the new side.
//   Bullish H1 → SELL LIMIT becomes BUY STOP.
//   Bearish H1 → BUY LIMIT becomes SELL STOP.
//   Neutral H1 → no change.
// - ZONE SOURCE FIX: overlays.supplyDemandZones → overlays.smcSupplyDemand.
// - formedAt GUARD: rejects small-integer (candle-index) fallbacks.

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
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
  setups?: TradingSignal[];
  demandSignal?: TradingSignal | null;
  supplySignal?: TradingSignal | null;
}

// ===== ASSET CLASS CONFIG =================================================

type AssetClass = "fx" | "jpy" | "gold" | "silver" | "oil" | "index" | "crypto" | "unknown";

interface PairSpec {
  cls: AssetClass;
  pipSize: number;
  decimals: number;
  obBufferAtrMul: number;
  obBufferAbs: number;
  slExtraAtrMul: number;
  slExtraAbs: number;
  minStopDistance: number;
  maxStopAtrMul: number;
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (p.includes("XAU")) {
    return { cls: "gold", pipSize: 0.01, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 2.5, slExtraAtrMul: 0.75, slExtraAbs: 3.0, minStopDistance: 0.5, maxStopAtrMul: 3.0 };
  }
  if (p.includes("XAG")) {
    return { cls: "silver", pipSize: 0.01, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.10, slExtraAtrMul: 0.75, slExtraAbs: 0.15, minStopDistance: 0.05, maxStopAtrMul: 3.0 };
  }
  if (p.includes("USOIL") || p.includes("UKOIL") || p.includes("WTI") || p.includes("BRENT") || p.includes("XTI") || p.includes("XBR")) {
    return { cls: "oil", pipSize: 0.001, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.10, slExtraAtrMul: 0.75, slExtraAbs: 0.15, minStopDistance: 0.05, maxStopAtrMul: 3.0 };
  }
  if (p.includes("US30") || p.includes("DOW") || p.includes("DJ")) {
    return { cls: "index", pipSize: 1, decimals: 1, obBufferAtrMul: 0.5, obBufferAbs: 20, slExtraAtrMul: 0.75, slExtraAbs: 30, minStopDistance: 100, maxStopAtrMul: 3.0 };
  }
  if (p.includes("NAS100") || p.includes("USTEC") || p.includes("SPX500") || p.includes("US500") || p.includes("GER40") || p.includes("DE40") || p.includes("UK100") || p.includes("JP225") || p.includes("NIKKEI")) {
    return { cls: "index", pipSize: 1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 20, slExtraAtrMul: 0.75, slExtraAbs: 30, minStopDistance: 100, maxStopAtrMul: 3.0 };
  }
  if (p.includes("BTC")) {
    return { cls: "crypto", pipSize: 0.1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 50, slExtraAtrMul: 0.75, slExtraAbs: 80, minStopDistance: 100, maxStopAtrMul: 3.0 };
  }
  if (p.includes("ETH")) {
    return { cls: "crypto", pipSize: 0.1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 50, slExtraAtrMul: 0.75, slExtraAbs: 80, minStopDistance: 100, maxStopAtrMul: 3.0 };
  }
  if (p.includes("JPY")) {
    return { cls: "jpy", pipSize: 0.01, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.015, slExtraAtrMul: 0.75, slExtraAbs: 0.020, minStopDistance: 0.05, maxStopAtrMul: 3.0 };
  }
  if (p.length === 6 && !/[0-9]/.test(p) && p !== "XAUUSD" && p !== "XAGUSD") {
    return { cls: "fx", pipSize: 0.0001, decimals: 5, obBufferAtrMul: 0.5, obBufferAbs: 0.00015, slExtraAtrMul: 0.75, slExtraAbs: 0.00020, minStopDistance: 0.00010, maxStopAtrMul: 3.0 };
  }
  return { cls: "unknown", pipSize: 0.0001, decimals: 5, obBufferAtrMul: 0.5, obBufferAbs: 0.00015, slExtraAtrMul: 0.75, slExtraAbs: 0.00020, minStopDistance: 0.00010, maxStopAtrMul: 3.0 };
}

function roundToPair(spec: PairSpec, v: number): number {
  return Number(v.toFixed(spec.decimals));
}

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

// ===== ENTRY ANCHOR ========================================================

function findEntryAnchorIndex(
  candles: Candle[],
  entry: number,
  side: "buy" | "sell",
): number {
  if (!candles.length) return -1;
  for (let i = candles.length - 1; i >= 0; i--) {
    if (side === "buy" && candles[i].low <= entry) return i;
    if (side === "sell" && candles[i].high >= entry) return i;
  }
  return -1;
}

// ===== ZONE COLLECTION =====================================================

interface OBZoneCandidate {
  type: "demand" | "supply";
  top: number;
  bottom: number;
  formedAt: number;
  tag: string;
  rawLabel: string;
}

function classifyZone(z: any): { type: "demand" | "supply" | null; rawLabel: string } {
  const fields = [z?.label, z?.name, z?.title, z?.tag, z?.kind, z?.side, z?.type]
    .filter(Boolean)
    .map((x: any) => String(x));
  const rawLabel = fields.join(" | ");
  const L = rawLabel.toLowerCase();

  if (L.includes("supply") || L.includes("bear") || L.includes("sell")) return { type: "supply", rawLabel };
  if (L.includes("demand") || L.includes("bull") || L.includes("buy")) return { type: "demand", rawLabel };
  return { type: null, rawLabel };
}

function collectTimeframeZones(input: InstitutionalSignalInput): OBZoneCandidate[] {
  const tf = input.timeframe;
  const raw: any[] = [];
  const ov: any = input.overlays ?? {};
  const mtf: any = input.mtf ?? {};
  const ov15: any = input.m15Overlays ?? {};
  const ov5: any = input.m5Overlays ?? {};

  const pushAll = (arr: any[] | undefined, tag: string) => {
    if (Array.isArray(arr)) for (const z of arr) if (z) raw.push({ ...z, __tag: tag });
  };

  if (tf === "5m") {
    pushAll(ov5.sdZones, "m5Overlays.sdZones");
    pushAll(ov5.smcSupplyDemand, "m5Overlays.smcSupplyDemand");
    pushAll(ov5.orderBlocks, "m5Overlays.orderBlocks");
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.smcSupplyDemand, "overlays.smcSupplyDemand");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  } else if (tf === "15m") {
    pushAll(mtf.m15Zones, "mtf.m15Zones");
    pushAll(mtf.m15SMCZones, "mtf.m15SMCZones");
    pushAll(ov15.sdZones, "m15Overlays.sdZones");
    pushAll(ov15.smcSupplyDemand, "m15Overlays.smcSupplyDemand");
    pushAll(ov15.orderBlocks, "m15Overlays.orderBlocks");
  } else if (tf === "1H") {
    pushAll(mtf.h1Zones, "mtf.h1Zones");
    pushAll(mtf.orderBlocks, "mtf.orderBlocks");
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.smcSupplyDemand, "overlays.smcSupplyDemand");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  } else {
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.smcSupplyDemand, "overlays.smcSupplyDemand");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  }

  const out: OBZoneCandidate[] = [];
  for (const z of raw) {
    const { type, rawLabel } = classifyZone(z);
    if (!type) continue;
    const top = Number(z.top ?? z.high ?? z.upper);
    const bottom = Number(z.bottom ?? z.low ?? z.lower);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;

    // formedAt guard: reject small-integer (candle-index) fallbacks
    const rawFormed = Number(z.formedAt ?? z.time ?? 0);
    const formedAt = rawFormed > 1e9 ? rawFormed : 0;

    out.push({
      type,
      top,
      bottom,
      formedAt,
      tag: String(z.__tag ?? "unknown"),
      rawLabel,
    });
  }

  const seen = new Set<string>();
  return out.filter((z) => {
    const key = `${z.type}-${z.top.toFixed(4)}-${z.bottom.toFixed(4)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ===== MITIGATION CHECK ====================================================

function isZoneMitigated(
  zone: OBZoneCandidate,
  candles: Candle[],
): boolean {
  if (!candles.length) return false;
  const after = candles.filter((c) => c.time > zone.formedAt);
  if (after.length === 0) return false;
  if (zone.type === "demand") {
    return after.some((c) => c.close < zone.bottom);
  }
  return after.some((c) => c.close > zone.top);
}

// ===== TP RATIO =====
// TP is now 1.5 × risk (was 1.0 × risk). Change this constant only.
const TP_RISK_MULTIPLIER = 1.5;

// ===== FIBONACCI TP BUILDER ===============================================

function buildOneToRiskFib(direction: SignalDirection, entry: number, stopLoss: number): FibonacciData {
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = direction === "long" ? 1 : -1;
  const tp1 = entry + dirSign * risk * TP_RISK_MULTIPLIER;
  const swingStart = direction === "long" ? entry - risk * 2 : entry + risk * 2;
  const swingEnd = entry;
  const range = Math.abs(swingEnd - swingStart) || risk * 2;
  return {
    swingStart, swingEnd, range, direction,
    ret_0_5: entry - dirSign * risk * 0.5,
    ret_0_618: entry - dirSign * risk * 0.618,
    ext_1_272: tp1, ext_1_618: tp1, ext_2_0: tp1, ext_2_618: tp1, ext_4_236: tp1,
    tp1, tp2: tp1, tp3: tp1, tp4: tp1,
  };
}

// ===== H1-BIAS ORDER-TYPE CONVERSION ======================================

function convertCounterBiasLimitToStop(
  order: TradingSignal,
  h1Trend: string,
  spec: PairSpec,
): TradingSignal {
  const isBull = h1Trend === "bullish";
  const isBear = h1Trend === "bearish";
  if (!isBull && !isBear) return order;

  const tpPipsFromRisk = (risk: number) =>
    Math.max(1, Math.round((risk * TP_RISK_MULTIPLIER) / spec.pipSize));
  const rrLabel = `1:${TP_RISK_MULTIPLIER.toFixed(1)}`;

  // ── Bullish H1 + SELL LIMIT → BUY STOP ──
  if (isBull && order.signalLabel === "SELL LIMIT") {
    const entry = order.entry;
    const risk = Math.abs(entry - order.stopLoss) || spec.minStopDistance;
    const newSL = roundToPair(spec, entry - risk);
    const newTP = roundToPair(spec, entry + risk * TP_RISK_MULTIPLIER);
    const tpPips = tpPipsFromRisk(risk);

    return {
      ...order,
      direction: "long",
      orderType: "stop",
      signalLabel: "BUY STOP",
      stopLoss: newSL,
      takeProfit1: newTP,
      takeProfit2: newTP,
      takeProfit3: newTP,
      takeProfit4: newTP,
      riskPips: Math.max(1, Math.round(risk / spec.pipSize)),
      rewardPips: [tpPips, tpPips, tpPips, tpPips],
      riskReward: [rrLabel, rrLabel, rrLabel, rrLabel],
      fibonacci: {
        ...order.fibonacci,
        direction: "long",
        swingStart: roundToPair(spec, entry - risk * 2),
        swingEnd: entry,
        range: roundToPair(spec, risk * 2),
        ret_0_5: roundToPair(spec, entry - risk * 0.5),
        ret_0_618: roundToPair(spec, entry - risk * 0.618),
        ext_1_272: newTP,
        ext_1_618: newTP,
        ext_2_0: newTP,
        ext_2_618: newTP,
        ext_4_236: newTP,
        tp1: newTP,
        tp2: newTP,
        tp3: newTP,
        tp4: newTP,
      },
      notes: [
        ...order.notes,
        `H1 BULLISH → counter-bias SELL LIMIT converted to BUY STOP @ ${entry} (entry preserved, SL/TP mirrored to long, TP = ${TP_RISK_MULTIPLIER}× risk)`,
      ],
      institutional: {
        ...(order.institutional ?? {}),
        orderType: "stop",
        signalLabel: "BUY STOP",
        direction: "long",
        h1BiasConversion: "sell-limit→buy-stop",
        h1BiasEntryPreserved: entry,
        h1BiasRiskPreserved: roundToPair(spec, risk),
        tpMultiplier: TP_RISK_MULTIPLIER,
      },
    };
  }

  // ── Bearish H1 + BUY LIMIT → SELL STOP ──
  if (isBear && order.signalLabel === "BUY LIMIT") {
    const entry = order.entry;
    const risk = Math.abs(entry - order.stopLoss) || spec.minStopDistance;
    const newSL = roundToPair(spec, entry + risk);
    const newTP = roundToPair(spec, entry - risk * TP_RISK_MULTIPLIER);
    const tpPips = tpPipsFromRisk(risk);

    return {
      ...order,
      direction: "short",
      orderType: "stop",
      signalLabel: "SELL STOP",
      stopLoss: newSL,
      takeProfit1: newTP,
      takeProfit2: newTP,
      takeProfit3: newTP,
      takeProfit4: newTP,
      riskPips: Math.max(1, Math.round(risk / spec.pipSize)),
      rewardPips: [tpPips, tpPips, tpPips, tpPips],
      riskReward: [rrLabel, rrLabel, rrLabel, rrLabel],
      fibonacci: {
        ...order.fibonacci,
        direction: "short",
        swingStart: entry + risk * 2,
        swingEnd: entry,
        range: roundToPair(spec, risk * 2),
        ret_0_5: roundToPair(spec, entry + risk * 0.5),
        ret_0_618: roundToPair(spec, entry + risk * 0.618),
        ext_1_272: newTP,
        ext_1_618: newTP,
        ext_2_0: newTP,
        ext_2_618: newTP,
        ext_4_236: newTP,
        tp1: newTP,
        tp2: newTP,
        tp3: newTP,
        tp4: newTP,
      },
      notes: [
        ...order.notes,
        `H1 BEARISH → counter-bias BUY LIMIT converted to SELL STOP @ ${entry} (entry preserved, SL/TP mirrored to short, TP = ${TP_RISK_MULTIPLIER}× risk)`,
      ],
      institutional: {
        ...(order.institutional ?? {}),
        orderType: "stop",
        signalLabel: "SELL STOP",
        direction: "short",
        h1BiasConversion: "buy-limit→sell-stop",
        h1BiasEntryPreserved: entry,
        h1BiasRiskPreserved: roundToPair(spec, risk),
        tpMultiplier: TP_RISK_MULTIPLIER,
      },
    };
  }

  return order;
}

// ===== BUILD ONE ORDER FROM A ZONE =========================================

function buildOrderFromZone(args: {
  zone: OBZoneCandidate;
  side: "buy" | "sell";
  input: InstitutionalSignalInput;
  spec: PairSpec;
  atrTf: number;
  tfCandles: Candle[];
  mode: SniperMode;
  h1Trend: string;
}): TradingSignal | null {
  const { zone, side, input, spec, atrTf, tfCandles, mode, h1Trend } = args;
  const { currentPrice, pair } = input;

  const baseBuffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);
  const slExtraBuffer = Math.max(atrTf * spec.slExtraAtrMul, spec.slExtraAbs);

  const direction: SignalDirection = side === "buy" ? "long" : "short";
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = side === "buy" ? "BUY LIMIT" : "SELL LIMIT";

  let entryRaw: number;
  if (side === "buy") {
    const candTop = zone.top + baseBuffer;
    const candBottom = zone.bottom + baseBuffer;
    if (candTop < currentPrice) entryRaw = candTop;
    else if (candBottom < currentPrice) entryRaw = candBottom;
    else return null;
  } else {
    const candBottom = zone.bottom - baseBuffer;
    const candTop = zone.top - baseBuffer;
    if (candBottom > currentPrice) entryRaw = candBottom;
    else if (candTop > currentPrice) entryRaw = candTop;
    else return null;
  }

  // ---- SL anchored at the entry candle, 15 candles back ----
  const LOOKBACK = 15;
  const anchorIdx = findEntryAnchorIndex(tfCandles, entryRaw, side);
  const anchor = anchorIdx >= 0 ? anchorIdx : tfCandles.length - 1;
  const startIdx = Math.max(0, anchor - LOOKBACK);
  const lookbackCandles = tfCandles.slice(startIdx, anchor);

  const maxStopDist = atrTf * spec.maxStopAtrMul;

  let stopLossRaw: number;
  let slBasis: "lookback-low" | "lookback-high" | "zone-edge";
  let slSourceLevel: number | null = null;

  if (side === "buy") {
    const lowestLow = lookbackCandles.length > 0
      ? Math.min(...lookbackCandles.map((c) => c.low))
      : NaN;
    const lookbackStop = Number.isFinite(lowestLow) ? lowestLow - slExtraBuffer : NaN;
    const zoneStop = zone.bottom - slExtraBuffer;
    if (
      Number.isFinite(lookbackStop) &&
      entryRaw - lookbackStop > 0 &&
      entryRaw - lookbackStop <= maxStopDist
    ) {
      stopLossRaw = lookbackStop;
      slBasis = "lookback-low";
      slSourceLevel = lowestLow;
    } else {
      stopLossRaw = zoneStop;
      slBasis = "zone-edge";
    }
  } else {
    const highestHigh = lookbackCandles.length > 0
      ? Math.max(...lookbackCandles.map((c) => c.high))
      : NaN;
    const lookbackStop = Number.isFinite(highestHigh) ? highestHigh + slExtraBuffer : NaN;
    const zoneStop = zone.top + slExtraBuffer;
    if (
      Number.isFinite(lookbackStop) &&
      lookbackStop - entryRaw > 0 &&
      lookbackStop - entryRaw <= maxStopDist
    ) {
      stopLossRaw = lookbackStop;
      slBasis = "lookback-high";
      slSourceLevel = highestHigh;
    } else {
      stopLossRaw = zoneStop;
      slBasis = "zone-edge";
    }
  }

  const entryE = roundToPair(spec, entryRaw);
  let stopLossE = roundToPair(spec, stopLossRaw);

  const minStop = spec.minStopDistance;
  if (Math.abs(entryE - stopLossE) < minStop) {
    stopLossE = roundToPair(spec, side === "buy" ? entryE - minStop : entryE + minStop);
  }
  if (
    (direction === "long" && stopLossE >= entryE) ||
    (direction === "short" && stopLossE <= entryE)
  ) {
    stopLossE = roundToPair(spec, side === "buy" ? entryE - minStop : entryE + minStop);
  }

  // ---- TP: TP_RISK_MULTIPLIER × risk (currently 1.5×) ----
  const rData = buildOneToRiskFib(direction, entryE, stopLossE);
  const tp1 = roundToPair(spec, rData.tp1);
  const tp2 = tp1, tp3 = tp1, tp4 = tp1;

  const fibData: FibonacciData = {
    swingStart: roundToPair(spec, rData.swingStart),
    swingEnd: roundToPair(spec, rData.swingEnd),
    range: roundToPair(spec, rData.range),
    direction,
    ret_0_5: roundToPair(spec, rData.ret_0_5),
    ret_0_618: roundToPair(spec, rData.ret_0_618),
    ext_1_272: tp1, ext_1_618: tp1, ext_2_0: tp1, ext_2_618: tp1, ext_4_236: tp1,
    tp1, tp2, tp3, tp4,
  };

  const risk = Math.abs(entryE - stopLossE);
  const toPips = (p: number) => Math.round(Math.abs(p - entryE) / spec.pipSize);
  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const tpPips = toPips(tp1);
  const rewardPips: [number, number, number, number] = [tpPips, tpPips, tpPips, tpPips];
  const rr = `1:${(tpPips / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rr, rr, rr, rr];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";
  const lastCandle = tfCandles[tfCandles.length - 1];

  const htfAligned =
    (direction === "long" && h1Trend === "bullish") ||
    (direction === "short" && h1Trend === "bearish");
  const htfCounterTrend =
    (direction === "long" && h1Trend === "bearish") ||
    (direction === "short" && h1Trend === "bullish");

  const confidence: Confidence = htfCounterTrend ? "MEDIUM" : "HIGH";

  const microZone: SupplyDemandZone = {
    type: side === "buy" ? "demand" : "supply",
    top: roundToPair(spec, zone.top),
    bottom: roundToPair(spec, zone.bottom),
    index: 0,
    formedAt: zone.formedAt,
    swingHigh: zone.top,
    swingLow: zone.bottom,
    distanceToPrice: 0,
    atZone: true,
  } as SupplyDemandZone;

  const anchorNote = anchorIdx >= 0
    ? `anchor candle #${anchorIdx} (${anchorIdx} back)`
    : `anchor = chart end (entry not reached yet)`;

  const slNote =
    slBasis === "lookback-low"
      ? `SL = 15-candle low before anchor (${slSourceLevel != null ? roundToPair(spec, slSourceLevel) : "—"}) − slExtra (${roundToPair(spec, slExtraBuffer)}) · ${anchorNote}`
      : slBasis === "lookback-high"
        ? `SL = 15-candle high before anchor (${slSourceLevel != null ? roundToPair(spec, slSourceLevel) : "—"}) + slExtra (${roundToPair(spec, slExtraBuffer)}) · ${anchorNote}`
        : `SL = zone opposite edge ± slExtra (${roundToPair(spec, slExtraBuffer)}) · ${anchorNote}`;

  return {
    pair,
    timeframe: input.timeframe,
    timestamp: lastCandle.time,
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
    score: 90,
    notes: [
      `${input.timeframe} ${signalLabel} from ${zone.type.toUpperCase()} zone`,
      `Zone picked: MOST RECENT UNMITIGATED ${zone.type.toUpperCase()} (formedAt=${new Date(zone.formedAt * 1000).toISOString()})`,
      `${TP_RISK_MULTIPLIER}× risk TP: TP1 = entry + ${TP_RISK_MULTIPLIER}× risk (${tp1})`,
      `Asset: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals} · minStop=${spec.minStopDistance}`,
      `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
      `Zone (${zone.type.toUpperCase()}): ${roundToPair(spec, zone.bottom)} – ${roundToPair(spec, zone.top)} · source=${zone.tag} · label="${zone.rawLabel}"`,
      `Current price: ${roundToPair(spec, currentPrice)}`,
      `Entry = ${side === "buy" ? "zone + baseBuffer" : "zone − baseBuffer"} = ${entryE}`,
      `SL = ${stopLossE} · ${slNote} · basis=${slBasis}`,
      `TP1 = ${tp1} · R:R = ${rr}`,
      `H1 trend: ${h1Trend.toUpperCase()}${htfAligned ? " ✓ aligned" : htfCounterTrend ? " ⚠ counter-trend" : ""}`,
    ],
    zone: microZone,
    fibonacci: fibData,
    setupStatus: "ready",
    institutional: {
      engine: "ob-simple-tp1.5r-15lookback-unmitigated-h1bias",
      timeframe: input.timeframe,
      side,
      zoneSource: zone.tag,
      zoneLabel: zone.rawLabel,
      originalZoneType: zone.type,
      zoneFormedAt: zone.formedAt,
      assetClass: spec.cls,
      pipSize: spec.pipSize,
      decimals: spec.decimals,
      minStopDistance: spec.minStopDistance,
      maxStopDistance: roundToPair(spec, maxStopDist),
      zone: {
        type: zone.type,
        top: roundToPair(spec, zone.top),
        bottom: roundToPair(spec, zone.bottom),
        formedAt: zone.formedAt,
      },
      baseBuffer: roundToPair(spec, baseBuffer),
      slExtraBuffer: roundToPair(spec, slExtraBuffer),
      slBasis,
      slSourceLevel: slSourceLevel != null ? roundToPair(spec, slSourceLevel) : null,
      slAnchorIdx: anchorIdx,
      direction,
      orderType,
      signalLabel,
      slExact: stopLossE,
      sniperMode: mode,
      tpMethod: "one-point-five-r",
      tpMultiples: [TP_RISK_MULTIPLIER, TP_RISK_MULTIPLIER, TP_RISK_MULTIPLIER, TP_RISK_MULTIPLIER],
      currentPrice: roundToPair(spec, currentPrice),
      h1Trend,
      htfAligned,
      htfCounterTrend,
    },
  };
}

// ===== PUBLIC ENTRY ========================================================

export function buildInstitutionalSignals(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { currentPrice, pair, timeframe } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";
  const spec = classifyPair(pair);

  const candles = input.candles && input.candles.length
    ? input.candles
    : timeframe === "15m" && input.m15Candles
      ? input.m15Candles
      : timeframe === "5m" && input.m5Candles
        ? input.m5Candles
        : [];

  if (!candles.length) {
    return { setup: null, reason: `No candles for timeframe ${timeframe}.`, notes: [], setups: [], demandSignal: null, supplySignal: null };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { setup: null, reason: "Current price is not valid.", notes: [], setups: [], demandSignal: null, supplySignal: null };
  }

  const atrTf = calcATR(candles, 14);
  const zones = collectTimeframeZones(input);
  const h1Trend = String((input.mtf?.h1Structure as any)?.trend ?? "neutral").toLowerCase();

  const demandZones = zones.filter((z) => z.type === "demand");
  const supplyZones = zones.filter((z) => z.type === "supply");

  const MITIGATION_WINDOW = 50;
  const windowCandles = candles.slice(-MITIGATION_WINDOW);

  const pickZone = (
    list: OBZoneCandidate[],
    side: "buy" | "sell",
    window: Candle[],
  ): OBZoneCandidate | undefined => {
    const priceFilter =
      side === "buy"
        ? (z: OBZoneCandidate) => z.top < currentPrice || z.bottom < currentPrice
        : (z: OBZoneCandidate) => z.bottom > currentPrice || z.top > currentPrice;
    return list
      .filter(priceFilter)
      .filter((z) => !isZoneMitigated(z, window))
      .sort((a, b) => b.formedAt - a.formedAt)[0];
  };

  let buyZone = pickZone(demandZones, "buy", windowCandles);
  let sellZone = pickZone(supplyZones, "sell", windowCandles);

  if (!buyZone) buyZone = pickZone(demandZones, "buy", candles);
  if (!sellZone) sellZone = pickZone(supplyZones, "sell", candles);

  const buyLimitRaw = buyZone
    ? buildOrderFromZone({ zone: buyZone, side: "buy", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
    : null;

  const sellLimitRaw = sellZone
    ? buildOrderFromZone({ zone: sellZone, side: "sell", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
    : null;

  const buyLimit = buyLimitRaw
    ? convertCounterBiasLimitToStop(buyLimitRaw, h1Trend, spec)
    : null;
  const sellLimit = sellLimitRaw
    ? convertCounterBiasLimitToStop(sellLimitRaw, h1Trend, spec)
    : null;

  const setups: TradingSignal[] = [];
  if (buyLimit) setups.push(buyLimit);
  if (sellLimit) setups.push(sellLimit);

  if (!setups.length) {
    const highest = zones.slice().sort((a, b) => b.top - a.top)[0];
    const lowest = zones.slice().sort((a, b) => a.bottom - b.bottom)[0];
    const fbBuyRaw = lowest && lowest.type === "demand"
      ? buildOrderFromZone({ zone: lowest, side: "buy", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
      : null;
    const fbSellRaw = highest && highest.type === "supply"
      ? buildOrderFromZone({ zone: highest, side: "sell", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
      : null;
    const fbBuy = fbBuyRaw ? convertCounterBiasLimitToStop(fbBuyRaw, h1Trend, spec) : null;
    const fbSell = fbSellRaw ? convertCounterBiasLimitToStop(fbSellRaw, h1Trend, spec) : null;
    if (fbBuy) setups.push(fbBuy);
    if (fbSell) setups.push(fbSell);
  }

  if (!setups.length) {
    return {
      setup: null,
      reason: `${timeframe}: no demand zone below price or supply zone above price for a pending order (price ${roundToPair(spec, currentPrice)}).`,
      notes: [],
      setups: [],
      demandSignal: null,
      supplySignal: null,
    };
  }

  const buy = setups.find((s) => s.direction === "long") ?? null;
  const sell = setups.find((s) => s.direction === "short") ?? null;

  // ---- EQUALIZE SL/TP DISTANCES (TP = 1.5 × max risk) ----
  if (buy && sell) {
    const riskBuy = Math.abs(buy.entry - buy.stopLoss);
    const riskSell = Math.abs(sell.entry - sell.stopLoss);
    const maxRisk = Math.max(riskBuy, riskSell);

    const widenBuy = riskBuy < maxRisk - 1e-9;
    const widenSell = riskSell < maxRisk - 1e-9;

    const dirSignBuy = buy.direction === "long" ? 1 : -1;
    const dirSignSell = sell.direction === "long" ? 1 : -1;

    const tpDist = maxRisk * TP_RISK_MULTIPLIER;
    const tpPips = Math.max(1, Math.round(tpDist / spec.pipSize));
    const rrLabel = `1:${TP_RISK_MULTIPLIER.toFixed(1)}`;

    if (widenBuy) {
      const newSL = roundToPair(spec, buy.entry - dirSignBuy * maxRisk);
      const newTP = roundToPair(spec, buy.entry + dirSignBuy * tpDist);
      buy.stopLoss = newSL;
      buy.takeProfit1 = newTP;
      buy.takeProfit2 = newTP;
      buy.takeProfit3 = newTP;
      buy.takeProfit4 = newTP;
      buy.riskPips = Math.max(1, Math.round(maxRisk / spec.pipSize));
      buy.rewardPips = [tpPips, tpPips, tpPips, tpPips];
      buy.riskReward = [rrLabel, rrLabel, rrLabel, rrLabel];
      buy.fibonacci.tp1 = newTP;
      buy.fibonacci.tp2 = newTP;
      buy.fibonacci.tp3 = newTP;
      buy.fibonacci.tp4 = newTP;
      buy.fibonacci.ext_1_272 = newTP;
      buy.fibonacci.ext_1_618 = newTP;
      buy.fibonacci.ext_2_0 = newTP;
      buy.fibonacci.ext_2_618 = newTP;
      buy.fibonacci.ext_4_236 = newTP;
      buy.notes.push(`SL widened to match SELL LIMIT risk (${roundToPair(spec, maxRisk)}) · TP = ${TP_RISK_MULTIPLIER}× risk`);
    }
    if (widenSell) {
      const newSL = roundToPair(spec, sell.entry - dirSignSell * maxRisk);
      const newTP = roundToPair(spec, sell.entry + dirSignSell * tpDist);
      sell.stopLoss = newSL;
      sell.takeProfit1 = newTP;
      sell.takeProfit2 = newTP;
      sell.takeProfit3 = newTP;
      sell.takeProfit4 = newTP;
      sell.riskPips = Math.max(1, Math.round(maxRisk / spec.pipSize));
      sell.rewardPips = [tpPips, tpPips, tpPips, tpPips];
      sell.riskReward = [rrLabel, rrLabel, rrLabel, rrLabel];
      sell.fibonacci.tp1 = newTP;
      sell.fibonacci.tp2 = newTP;
      sell.fibonacci.tp3 = newTP;
      sell.fibonacci.tp4 = newTP;
      sell.fibonacci.ext_1_272 = newTP;
      sell.fibonacci.ext_1_618 = newTP;
      sell.fibonacci.ext_2_0 = newTP;
      sell.fibonacci.ext_2_618 = newTP;
      sell.fibonacci.ext_4_236 = newTP;
      sell.notes.push(`SL widened to match BUY LIMIT risk (${roundToPair(spec, maxRisk)}) · TP = ${TP_RISK_MULTIPLIER}× risk`);
    }
  }

  const primary = buy ?? sell!;

  const parts: string[] = [];
  if (buy) parts.push(`${buy.signalLabel} @ ${buy.entry} (SL ${buy.stopLoss}, TP ${buy.takeProfit1})`);
  if (sell) parts.push(`${sell.signalLabel} @ ${sell.entry} (SL ${sell.stopLoss}, TP ${sell.takeProfit1})`);

  const notes: string[] = [];
  if (buy) notes.push(`${buy.signalLabel} @ ${buy.entry} · SL ${buy.stopLoss} · TP1 ${buy.takeProfit1} (${TP_RISK_MULTIPLIER}× risk)`);
  if (sell) notes.push(`${sell.signalLabel} @ ${sell.entry} · SL ${sell.stopLoss} · TP1 ${sell.takeProfit1} (${TP_RISK_MULTIPLIER}× risk)`);

  return {
    setup: primary,
    reason: `${timeframe} OB [H1 ${h1Trend.toUpperCase()}]: ${parts.join(" | ")}`,
    notes,
    setups,
    demandSignal: buy,
    supplySignal: sell,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}