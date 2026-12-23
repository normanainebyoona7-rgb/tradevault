// src/lib/signal.ts
// SIMPLIFIED OB ENGINE — always returns BUY LIMIT + SELL LIMIT when candles exist
// SL: 5-candle M5 lookback (last 5 M5 candles), fallback to 5-candle M15 lookback,
//     then zone edge, + slExtraBuffer. Max 3×ATR(M5) guard.
// TP: ONE target — TP1 = entry + 1 × risk. TP2=TP3=TP4=TP1.

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import { detectSwingPoints } from "@/lib/market-structure";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";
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
    pushAll(ov5.supplyDemandZones, "m5Overlays.supplyDemandZones");
    pushAll(ov5.orderBlocks, "m5Overlays.orderBlocks");
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  } else if (tf === "15m") {
    pushAll(mtf.m15Zones, "mtf.m15Zones");
    pushAll(mtf.m15SMCZones, "mtf.m15SMCZones");
    pushAll(ov15.sdZones, "m15Overlays.sdZones");
    pushAll(ov15.supplyDemandZones, "m15Overlays.supplyDemandZones");
    pushAll(ov15.orderBlocks, "m15Overlays.orderBlocks");
  } else if (tf === "1H") {
    pushAll(mtf.h1Zones, "mtf.h1Zones");
    pushAll(mtf.orderBlocks, "mtf.orderBlocks");
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.orderBlocks, "overlays.orderBlocks");
  } else {
    pushAll(ov.sdZones, "overlays.sdZones");
    pushAll(ov.supplyDemandZones, "overlays.supplyDemandZones");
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

// ===== 1× RISK TP ==========================================================

function buildOneToRiskFib(direction: SignalDirection, entry: number, stopLoss: number): FibonacciData {
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = direction === "long" ? 1 : -1;
  const tp1 = entry + dirSign * risk * 1.0;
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

  // ---- SL: 5-candle M5 lookback → fallback 5-candle M15 lookback → zone edge ----
  const M5_LOOKBACK = 5;
  const M15_LOOKBACK = 5;
  const maxStopDist = atrTf * spec.maxStopAtrMul;

  const m5Slice = tfCandles.slice(-M5_LOOKBACK - 1);
  const m15CandlesForSl =
    input.m15Candles && input.m15Candles.length >= M15_LOOKBACK + 1
      ? input.m15Candles.slice(-(M15_LOOKBACK + 1))
      : [];

  let stopLossRaw: number;
  let slBasis: "m5-5lookback" | "m15-5lookback" | "zone-edge";
  let slSourceLevel: number | null = null;

  if (side === "buy") {
    // Try M5 5-candle low
    const m5Low = m5Slice.length > 0 ? Math.min(...m5Slice.map((c) => c.low)) : NaN;
    const m5Stop = Number.isFinite(m5Low) ? m5Low - slExtraBuffer : NaN;
    const m5Valid =
      Number.isFinite(m5Stop) &&
      entryRaw - m5Stop >= spec.minStopDistance &&
      entryRaw - m5Stop <= maxStopDist;

    if (m5Valid) {
      stopLossRaw = m5Stop;
      slBasis = "m5-5lookback";
      slSourceLevel = m5Low;
    } else {
      // Fallback: M15 5-candle low
      const m15Low = m15CandlesForSl.length > 0 ? Math.min(...m15CandlesForSl.map((c) => c.low)) : NaN;
      const m15Stop = Number.isFinite(m15Low) ? m15Low - slExtraBuffer : NaN;
      const m15Valid =
        Number.isFinite(m15Stop) &&
        entryRaw - m15Stop >= spec.minStopDistance &&
        entryRaw - m15Stop <= maxStopDist;
      if (m15Valid) {
        stopLossRaw = m15Stop;
        slBasis = "m15-5lookback";
        slSourceLevel = m15Low;
      } else {
        stopLossRaw = zone.bottom - slExtraBuffer;
        slBasis = "zone-edge";
      }
    }
  } else {
    // SELL — mirror
    const m5High = m5Slice.length > 0 ? Math.max(...m5Slice.map((c) => c.high)) : NaN;
    const m5Stop = Number.isFinite(m5High) ? m5High + slExtraBuffer : NaN;
    const m5Valid =
      Number.isFinite(m5Stop) &&
      m5Stop - entryRaw >= spec.minStopDistance &&
      m5Stop - entryRaw <= maxStopDist;

    if (m5Valid) {
      stopLossRaw = m5Stop;
      slBasis = "m5-5lookback";
      slSourceLevel = m5High;
    } else {
      const m15High = m15CandlesForSl.length > 0 ? Math.max(...m15CandlesForSl.map((c) => c.high)) : NaN;
      const m15Stop = Number.isFinite(m15High) ? m15High + slExtraBuffer : NaN;
      const m15Valid =
        Number.isFinite(m15Stop) &&
        m15Stop - entryRaw >= spec.minStopDistance &&
        m15Stop - entryRaw <= maxStopDist;
      if (m15Valid) {
        stopLossRaw = m15Stop;
        slBasis = "m15-5lookback";
        slSourceLevel = m15High;
      } else {
        stopLossRaw = zone.top + slExtraBuffer;
        slBasis = "zone-edge";
      }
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

  // ---- TP: ONE target — 1× risk ----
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

  const slNote =
    slBasis === "m5-5lookback"
      ? `SL = 5-candle M5 low/high (${slSourceLevel != null ? roundToPair(spec, slSourceLevel) : "—"}) + slExtra (${roundToPair(spec, slExtraBuffer)})`
      : slBasis === "m15-5lookback"
        ? `SL = 5-candle M15 low/high (${slSourceLevel != null ? roundToPair(spec, slSourceLevel) : "—"}) + slExtra (${roundToPair(spec, slExtraBuffer)}) [M5 5-candle range invalid]`
        : `SL = zone opposite edge ± slExtra (${roundToPair(spec, slExtraBuffer)}) — no valid lookback in range`;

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
      `TP1 = entry + 1× risk (${tp1})`,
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
      engine: "ob-simple-1tp-5lookback-m5-m15",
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
      slSourceLevel: slSourceLevel != null ? roundToPair(spec, slSourceLevel) : null,
      direction,
      orderType,
      signalLabel,
      slExact: stopLossE,
      sniperMode: mode,
      tpMethod: "one-r",
      tpMultiples: [1.0, 1.0, 1.0, 1.0],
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

  const buyZone = demandZones
    .filter((z) => z.top < currentPrice || z.bottom < currentPrice)
    .sort((a, b) => Math.abs(currentPrice - b.top) - Math.abs(currentPrice - a.top))[0];

  const sellZone = supplyZones
    .filter((z) => z.bottom > currentPrice || z.top > currentPrice)
    .sort((a, b) => Math.abs(a.bottom - currentPrice) - Math.abs(b.bottom - currentPrice))[0];

  const buyLimit = buyZone
    ? buildOrderFromZone({ zone: buyZone, side: "buy", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
    : null;

  const sellLimit = sellZone
    ? buildOrderFromZone({ zone: sellZone, side: "sell", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
    : null;

  const setups: TradingSignal[] = [];
  if (buyLimit) setups.push(buyLimit);
  if (sellLimit) setups.push(sellLimit);

  if (!setups.length) {
    const highest = zones.slice().sort((a, b) => b.top - a.top)[0];
    const lowest = zones.slice().sort((a, b) => a.bottom - b.bottom)[0];
    const fallbackBuy = lowest && lowest.type === "demand"
      ? buildOrderFromZone({ zone: lowest, side: "buy", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
      : null;
    const fallbackSell = highest && highest.type === "supply"
      ? buildOrderFromZone({ zone: highest, side: "sell", input, spec, atrTf, tfCandles: candles, mode, h1Trend })
      : null;
    if (fallbackBuy) setups.push(fallbackBuy);
    if (fallbackSell) setups.push(fallbackSell);
  }

  if (!setups.length) {
    return {
      setup: null,
      reason: `${timeframe}: no demand zone below price or supply zone above price for a LIMIT order (price ${roundToPair(spec, currentPrice)}).`,
      notes: [],
      setups: [],
      demandSignal: null,
      supplySignal: null,
    };
  }

  const buy = setups.find((s) => s.direction === "long") ?? null;
  const sell = setups.find((s) => s.direction === "short") ?? null;
  const primary = buy ?? sell!;

  const parts: string[] = [];
  if (buy) parts.push(`BUY LIMIT @ ${buy.entry} (SL ${buy.stopLoss}, TP ${buy.takeProfit1})`);
  if (sell) parts.push(`SELL LIMIT @ ${sell.entry} (SL ${sell.stopLoss}, TP ${sell.takeProfit1})`);

  const notes: string[] = [];
  if (buy) notes.push(`BUY LIMIT @ ${buy.entry} · SL ${buy.stopLoss} · TP1 ${buy.takeProfit1} (1× risk)`);
  if (sell) notes.push(`SELL LIMIT @ ${sell.entry} · SL ${sell.stopLoss} · TP1 ${sell.takeProfit1} (1× risk)`);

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