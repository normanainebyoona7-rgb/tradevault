// src/lib/signal.ts
// ORDER BLOCK EXTREME ZONE ENGINE — ALWAYS RETURNS 2 ORDERS (BUY LIMIT + SELL LIMIT)
// SL = recent M15 swing low (buy) / recent M15 swing high (sell), with buffer.
// Falls back to zone opposite edge if no swing in range.

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import { detectSwingPoints } from "@/lib/market-structure";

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
  /** Maximum stop distance, in ATR(M15) multiples. If a swing-based SL is
   *  farther than this from entry, fall back to the zone edge. */
  maxStopAtrMul: number;
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (p.includes("XAU")) {
    return {
      cls: "gold",
      pipSize: 0.01,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 2.5,
      slExtraAtrMul: 0.75,
      slExtraAbs: 3.0,
      minStopDistance: 0.5,
      maxStopAtrMul: 3.0,
    };
  }
  if (p.includes("XAG")) {
    return {
      cls: "silver",
      pipSize: 0.01,
      decimals: 3,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.10,
      slExtraAtrMul: 0.75,
      slExtraAbs: 0.15,
      minStopDistance: 0.05,
      maxStopAtrMul: 3.0,
    };
  }
  if (
    p.includes("USOIL") ||
    p.includes("UKOIL") ||
    p.includes("WTI") ||
    p.includes("BRENT") ||
    p.includes("XTI") ||
    p.includes("XBR")
  ) {
    return {
      cls: "oil",
      pipSize: 0.001,
      decimals: 3,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.10,
      slExtraAtrMul: 0.75,
      slExtraAbs: 0.15,
      minStopDistance: 0.05,
      maxStopAtrMul: 3.0,
    };
  }
  if (p.includes("US30") || p.includes("DOW") || p.includes("DJ")) {
    return {
      cls: "index",
      pipSize: 1,
      decimals: 1,
      obBufferAtrMul: 0.5,
      obBufferAbs: 20,
      slExtraAtrMul: 0.75,
      slExtraAbs: 30,
      minStopDistance: 100,
      maxStopAtrMul: 3.0,
    };
  }
  if (
    p.includes("NAS100") ||
    p.includes("USTEC") ||
    p.includes("SPX500") ||
    p.includes("US500") ||
    p.includes("GER40") ||
    p.includes("DE40") ||
    p.includes("UK100") ||
    p.includes("JP225") ||
    p.includes("NIKKEI")
  ) {
    return {
      cls: "index",
      pipSize: 1,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 20,
      slExtraAtrMul: 0.75,
      slExtraAbs: 30,
      minStopDistance: 100,
      maxStopAtrMul: 3.0,
    };
  }
  if (p.includes("BTC")) {
    return {
      cls: "crypto",
      pipSize: 0.1,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 50,
      slExtraAtrMul: 0.75,
      slExtraAbs: 80,
      minStopDistance: 100,
      maxStopAtrMul: 3.0,
    };
  }
  if (p.includes("ETH")) {
    return {
      cls: "crypto",
      pipSize: 0.1,
      decimals: 2,
      obBufferAtrMul: 0.5,
      obBufferAbs: 50,
      slExtraAtrMul: 0.75,
      slExtraAbs: 80,
      minStopDistance: 100,
      maxStopAtrMul: 3.0,
    };
  }
  if (p.includes("JPY")) {
    return {
      cls: "jpy",
      pipSize: 0.01,
      decimals: 3,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.015,
      slExtraAtrMul: 0.75,
      slExtraAbs: 0.020,
      minStopDistance: 0.05,
      maxStopAtrMul: 3.0,
    };
  }
  if (p.length === 6 && !/[0-9]/.test(p) && p !== "XAUUSD" && p !== "XAGUSD") {
    return {
      cls: "fx",
      pipSize: 0.0001,
      decimals: 5,
      obBufferAtrMul: 0.5,
      obBufferAbs: 0.00015,
      slExtraAtrMul: 0.75,
      slExtraAbs: 0.00020,
      minStopDistance: 0.00010,
      maxStopAtrMul: 3.0,
    };
  }
  return {
    cls: "unknown",
    pipSize: 0.0001,
    decimals: 5,
    obBufferAtrMul: 0.5,
    obBufferAbs: 0.00015,
    slExtraAtrMul: 0.75,
    slExtraAbs: 0.00020,
    minStopDistance: 0.00010,
    maxStopAtrMul: 3.0,
  };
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

  if (tf === "15m") {
    pushAll(mtf.m15Zones, "mtf.m15Zones");
    pushAll(mtf.m15SMCZones, "mtf.m15SMCZones");
    pushAll(mtf.m15LiquidityZones, "mtf.m15LiquidityZones");
    pushAll(ov15.sdZones, "m15Overlays.sdZones");
    pushAll(ov15.supplyDemandZones, "m15Overlays.supplyDemandZones");
    pushAll(ov15.orderBlocks, "m15Overlays.orderBlocks");
  } else if (tf === "5m") {
    pushAll(ov5.sdZones, "m5Overlays.sdZones");
    pushAll(ov5.supplyDemandZones, "m5Overlays.supplyDemandZones");
    pushAll(ov5.orderBlocks, "m5Overlays.orderBlocks");
  } else if (tf === "1H") {
    pushAll(mtf.h1Zones, "mtf.h1Zones");
    pushAll(mtf.orderBlocks, "mtf.orderBlocks");
  } else {
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.supplyDemandZones, "overlays.supplyDemandZones");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  }

  if (tf !== "15m" && tf !== "5m") {
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  }

  const out: OBZoneCandidate[] = [];
  for (const z of raw) {
    const { type, rawLabel } = classifyZone(z);
    if (!type) continue;
    const top = Number(z.top ?? z.high ?? z.upper);
    const bottom = Number(z.bottom ?? z.low ?? z.lower);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;
    out.push({
      type,
      top,
      bottom,
      formedAt: Number(z.formedAt ?? z.time ?? 0),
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

// ===== FIXED R-MULTIPLE TARGETS ============================================

function buildRMultipleData(direction: SignalDirection, entry: number, stopLoss: number): FibonacciData {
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
    swingStart, swingEnd, range, direction,
    ret_0_5: entry - dirSign * risk * 0.5,
    ret_0_618: entry - dirSign * risk * 0.618,
    ext_1_272: tp1, ext_1_618: tp2, ext_2_0: tp3, ext_2_618: tp3, ext_4_236: tp4,
    tp1, tp2, tp3, tp4,
  };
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
}): TradingSignal | null {
  const { zone, side, input, spec, atrTf, tfCandles, mode } = args;
  const { currentPrice, pair } = input;

  const baseBuffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);
  const slExtraBuffer = Math.max(atrTf * spec.slExtraAtrMul, spec.slExtraAbs);

  const direction: SignalDirection = side === "buy" ? "long" : "short";
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = side === "buy" ? "BUY LIMIT" : "SELL LIMIT";

  // Entry must be on the correct side of current price for a LIMIT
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

  // ---- SL: recent swing low (buy) / recent swing high (sell) ----
  // Uses detectSwingPoints on the selected-timeframe candles. If no swing is
  // found in range, or the swing is more than maxStopAtrMul×ATR away, we fall
  // back to the zone opposite edge.
  const swings = detectSwingPoints(tfCandles, 2);
  const maxStopDist = atrTf * spec.maxStopAtrMul;

  let stopLossRaw: number;
  let slBasis: "swing-low" | "swing-high" | "zone-edge";

  if (side === "buy") {
    // Find the most recent swing LOW that is below the entry
    const swingLow = swings
      .filter((s) => s.kind === "low" && s.price < entryRaw)
      .sort((a, b) => b.index - a.index)[0];
    const swingStop = swingLow ? swingLow.price - slExtraBuffer : NaN;
    const zoneStop = zone.bottom - slExtraBuffer;
    if (
      Number.isFinite(swingStop) &&
      entryRaw - swingStop > 0 &&
      entryRaw - swingStop <= maxStopDist
    ) {
      stopLossRaw = swingStop;
      slBasis = "swing-low";
    } else {
      stopLossRaw = zoneStop;
      slBasis = "zone-edge";
    }
  } else {
    const swingHigh = swings
      .filter((s) => s.kind === "high" && s.price > entryRaw)
      .sort((a, b) => b.index - a.index)[0];
    const swingStop = swingHigh ? swingHigh.price + slExtraBuffer : NaN;
    const zoneStop = zone.top + slExtraBuffer;
    if (
      Number.isFinite(swingStop) &&
      swingStop - entryRaw > 0 &&
      swingStop - entryRaw <= maxStopDist
    ) {
      stopLossRaw = swingStop;
      slBasis = "swing-high";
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

  const rData = buildRMultipleData(direction, entryE, stopLossE);
  let tp1 = roundToPair(spec, rData.tp1);
  let tp2 = roundToPair(spec, rData.tp2);
  let tp3 = roundToPair(spec, rData.tp3);
  let tp4 = roundToPair(spec, rData.tp4);

  if (Math.abs(tp1 - entryE) < minStop) {
    tp1 = roundToPair(spec, side === "buy" ? entryE + minStop : entryE - minStop);
  }
  if (Math.abs(tp2 - entryE) < minStop) {
    tp2 = roundToPair(spec, side === "buy" ? entryE + minStop * 1.5 : entryE - minStop * 1.5);
  }
  if (Math.abs(tp3 - entryE) < minStop) {
    tp3 = roundToPair(spec, side === "buy" ? entryE + minStop * 2 : entryE - minStop * 2);
  }
  if (Math.abs(tp4 - entryE) < minStop) {
    tp4 = roundToPair(spec, side === "buy" ? entryE + minStop * 3 : entryE - minStop * 3);
  }

  const risk = Math.abs(entryE - stopLossE);
  const toPips = (p: number) => Math.round(Math.abs(p - entryE) / spec.pipSize);
  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const rewardPips: [number, number, number, number] = [toPips(tp1), toPips(tp2), toPips(tp3), toPips(tp4)];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rr(rewardPips[0]), rr(rewardPips[1]), rr(rewardPips[2]), rr(rewardPips[3])];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";
  const lastCandle = tfCandles[tfCandles.length - 1];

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

  const slNote =
    slBasis === "swing-low"
      ? `SL below recent swing low + slExtra (${roundToPair(spec, slExtraBuffer)})`
      : slBasis === "swing-high"
        ? `SL above recent swing high + slExtra (${roundToPair(spec, slExtraBuffer)})`
        : `SL at zone opposite edge ± slExtra (${roundToPair(spec, slExtraBuffer)}) — no swing in range`;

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
    confidence: "HIGH",
    score: 90,
    notes: [
      `${input.timeframe} EXTREME OB — ${signalLabel} from ${zone.type.toUpperCase()} zone`,
      `Targets: TP1=1.5R · TP2=2.0R · TP3=3.5R · TP4=6.0R`,
      `Asset: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals} · minStop=${spec.minStopDistance} · maxStop=${roundToPair(spec, maxStopDist)}`,
      `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
      `Zone (${zone.type.toUpperCase()}): ${roundToPair(spec, zone.bottom)} – ${roundToPair(spec, zone.top)} · source=${zone.tag} · label="${zone.rawLabel}"`,
      `Current price: ${roundToPair(spec, currentPrice)}`,
      `Entry = ${side === "buy" ? "zone + baseBuffer" : "zone − baseBuffer"} = ${entryE}`,
      `SL = ${stopLossE} · ${slNote} · basis=${slBasis}`,
      `TP1=${tp1} · TP2=${tp2} · TP3=${tp3} · TP4=${tp4}`,
      `R:R → ${riskReward[0]} / ${riskReward[1]} / ${riskReward[2]} / ${riskReward[3]}`,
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
      tp1, tp2, tp3, tp4,
    },
    setupStatus: "ready",
    institutional: {
      engine: "ob-extreme-tf-engine-dual-v3",
      timeframe: input.timeframe,
      side,
      zoneSource: zone.tag,
      zoneLabel: zone.rawLabel,
      originalZoneType: zone.type,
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
      direction,
      orderType,
      signalLabel,
      slExact: stopLossE,
      sniperMode: mode,
      tpMethod: "fixed-r-multiple",
      tpMultiples: [1.5, 2.0, 3.5, 6.0],
      currentPrice: roundToPair(spec, currentPrice),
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

  if (!zones.length) {
    return { setup: null, reason: `No OB / Supply / Demand zones found on ${timeframe} chart.`, notes: [], setups: [], demandSignal: null, supplySignal: null };
  }

  const highest = zones.slice().sort((a, b) => b.top - a.top)[0];
  const lowest = zones.slice().sort((a, b) => a.bottom - b.bottom)[0];

  const buyLimit = buildOrderFromZone({
    zone: lowest,
    side: "buy",
    input,
    spec,
    atrTf,
    tfCandles: candles,
    mode,
  });

  const sellLimit = buildOrderFromZone({
    zone: highest,
    side: "sell",
    input,
    spec,
    atrTf,
    tfCandles: candles,
    mode,
  });

  const setups: TradingSignal[] = [];
  if (buyLimit) setups.push(buyLimit);
  if (sellLimit) setups.push(sellLimit);

  if (!setups.length) {
    return {
      setup: null,
      reason: `${timeframe}: zones exist but neither side is valid for a LIMIT order given current price (${roundToPair(spec, currentPrice)}).`,
      notes: [],
      setups: [],
      demandSignal: null,
      supplySignal: null,
    };
  }

  const primary = buyLimit ?? sellLimit!;

  const parts: string[] = [];
  if (buyLimit) parts.push(`BUY LIMIT @ ${buyLimit.entry} (SL ${buyLimit.stopLoss})`);
  if (sellLimit) parts.push(`SELL LIMIT @ ${sellLimit.entry} (SL ${sellLimit.stopLoss})`);

  const notes: string[] = [];
  if (buyLimit) {
    notes.push(`BUY LIMIT  @ ${buyLimit.entry} · SL ${buyLimit.stopLoss} · TP1 ${buyLimit.takeProfit1} / TP2 ${buyLimit.takeProfit2} / TP3 ${buyLimit.takeProfit3} / TP4 ${buyLimit.takeProfit4}`);
  }
  if (sellLimit) {
    notes.push(`SELL LIMIT @ ${sellLimit.entry} · SL ${sellLimit.stopLoss} · TP1 ${sellLimit.takeProfit1} / TP2 ${sellLimit.takeProfit2} / TP3 ${sellLimit.takeProfit3} / TP4 ${sellLimit.takeProfit4}`);
  }

  return {
    setup: primary,
    reason: `${timeframe} EXTREME OB [${spec.cls.toUpperCase()}]: ${parts.join(" | ")}`,
    notes,
    setups,
    demandSignal: buyLimit,
    supplySignal: sellLimit,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}