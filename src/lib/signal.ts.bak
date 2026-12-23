// src/lib/signal.ts
// ORDER BLOCK EXTREME ZONE ENGINE — TIMEFRAME-INDEPENDENT
//
// RULES:
//   1. Uses the SELECTED timeframe independently (1m/5m/15m/30m/1H/4H/1D).
//      No forced M15, no MTF bias.
//   2. Highest Order Block on that timeframe chart = SUPPLY zone -> SELL LIMIT
//      Lowest  Order Block on that timeframe chart = DEMAND zone -> BUY LIMIT
//   3. BUY  LIMIT = lowest OB top    + baseBuffer
//      SELL LIMIT = highest OB bottom − baseBuffer
//   4. SL = opposite edge of the same OB ± (baseBuffer + slExtraBuffer)
//   5. Break-and-flip:
//        Highest OB broken above price -> flips to demand -> BUY LIMIT
//        Lowest  OB broken below price -> flips to supply -> SELL LIMIT
//   6. NO STOP ORDERS. Only BUY LIMIT / SELL LIMIT.
//   7. If both a valid Buy Limit (lowest OB) and Sell Limit (highest OB) exist ->
//      2 separate signals (setups[], demandSignal, supplySignal).
//   8. TPs = 1.5R / 2.0R / 3.5R / 6.0R, rounded to MT5 decimals from rounded entry & SL.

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
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (p.includes("XAU")) return { cls: "gold", pipSize: 0.1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 2.5, slExtraAtrMul: 0.75, slExtraAbs: 3.0 };
  if (p.includes("XAG")) return { cls: "silver", pipSize: 0.01, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.10, slExtraAtrMul: 0.75, slExtraAbs: 0.15 };
  if (p.includes("USOIL") || p.includes("UKOIL") || p.includes("WTI") || p.includes("BRENT")) return { cls: "oil", pipSize: 0.01, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 0.10, slExtraAtrMul: 0.75, slExtraAbs: 0.15 };
  if (p.includes("US30") || p.includes("NAS100") || p.includes("SPX500") || p.includes("GER40") || p.includes("UK100") || p.includes("JP225") || p.includes("US500") || p.includes("USTEC")) return { cls: "index", pipSize: 1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 20, slExtraAtrMul: 0.75, slExtraAbs: 30 };
  if (p.includes("BTC") || p.includes("ETH")) return { cls: "crypto", pipSize: 1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 50, slExtraAtrMul: 0.75, slExtraAbs: 80 };
  if (p.includes("JPY")) return { cls: "jpy", pipSize: 0.01, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.015, slExtraAtrMul: 0.75, slExtraAbs: 0.020 };
  if (p.length === 6 && !/[0-9]/.test(p) && p !== "XAUUSD" && p !== "XAGUSD") return { cls: "fx", pipSize: 0.0001, decimals: 5, obBufferAtrMul: 0.5, obBufferAbs: 0.00015, slExtraAtrMul: 0.75, slExtraAbs: 0.00020 };
  return { cls: "unknown", pipSize: 0.0001, decimals: 5, obBufferAtrMul: 0.5, obBufferAbs: 0.00015, slExtraAtrMul: 0.75, slExtraAbs: 0.00020 };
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

// ===== ZONE COLLECTION (ONLY SELECTED TIMEFRAME) ===========================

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

  // Always also include overlays sdZones for the selected timeframe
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

// ===== BUILD ONE SIGNAL FROM AN EXTREME OB =================================

function buildSignalFromExtreme(args: {
  zone: OBZoneCandidate;
  role: "highest-supply" | "lowest-demand";
  input: InstitutionalSignalInput;
  spec: PairSpec;
  atrTf: number;
  tfCandles: Candle[];
  mode: SniperMode;
}): { signal: TradingSignal | null; reason: string } {
  const { zone, role, input, spec, atrTf, tfCandles, mode } = args;
  const { currentPrice, pair } = input;

  const baseBuffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);
  const slExtraBuffer = Math.max(atrTf * spec.slExtraAtrMul, spec.slExtraAbs);
  const slBuffer = baseBuffer + slExtraBuffer;

  let effectiveType: "demand" | "supply" = role === "highest-supply" ? "supply" : "demand";
  let broken = false;
  let flipNote = "";

  if (role === "highest-supply") {
    if (!(currentPrice < zone.bottom)) {
      effectiveType = "demand";
      broken = true;
      flipNote = `HIGHEST OB broken above price → flipped to DEMAND → BUY LIMIT`;
    }
  } else {
    if (!(currentPrice > zone.top)) {
      effectiveType = "supply";
      broken = true;
      flipNote = `LOWEST OB broken below price → flipped to SUPPLY → SELL LIMIT`;
    }
  }

  const direction: SignalDirection = effectiveType === "supply" ? "short" : "long";
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = direction === "short" ? "SELL LIMIT" : "BUY LIMIT";

  const entryRaw = effectiveType === "supply" ? zone.bottom - baseBuffer : zone.top + baseBuffer;
  const stopLossRaw = effectiveType === "supply" ? zone.top + slBuffer : zone.bottom - slBuffer;

  const entryE = roundToPair(spec, entryRaw);
  const stopLossE = roundToPair(spec, stopLossRaw);

  if (direction === "short" && !(entryE > currentPrice)) {
    return { signal: null, reason: `${role} SELL LIMIT entry ${entryE} not above price ${roundToPair(spec, currentPrice)} — rejected` };
  }
  if (direction === "long" && !(entryE < currentPrice)) {
    return { signal: null, reason: `${role} BUY LIMIT entry ${entryE} not below price ${roundToPair(spec, currentPrice)} — rejected` };
  }
  if (!(Math.abs(entryE - stopLossE) > 0)) {
    return { signal: null, reason: `${role} SL equals entry — rejected` };
  }

  const rData = buildRMultipleData(direction, entryE, stopLossE);
  const tp1 = roundToPair(spec, rData.tp1);
  const tp2 = roundToPair(spec, rData.tp2);
  const tp3 = roundToPair(spec, rData.tp3);
  const tp4 = roundToPair(spec, rData.tp4);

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
    type: effectiveType,
    top: roundToPair(spec, zone.top),
    bottom: roundToPair(spec, zone.bottom),
    index: 0,
    formedAt: zone.formedAt,
    swingHigh: zone.top,
    swingLow: zone.bottom,
    distanceToPrice: 0,
    atZone: true,
  } as SupplyDemandZone;

  return {
    signal: {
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
        `${input.timeframe} EXTREME OB ENGINE — ${role} · effective ${effectiveType.toUpperCase()} · ${signalLabel}`,
        `Targets: TP1=1.5R · TP2=2.0R · TP3=3.5R · TP4=6.0R`,
        `Asset: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
        `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
        `OB (${zone.type.toUpperCase()}): ${roundToPair(spec, zone.bottom)} – ${roundToPair(spec, zone.top)} · source=${zone.tag} · label="${zone.rawLabel}"`,
        `Break check: price ${roundToPair(spec, currentPrice)} vs OB → ${broken ? "BROKEN (flipped)" : "INTACT"}`,
        ...(flipNote ? [flipNote] : []),
        `Entry = ${effectiveType === "supply" ? "OB bottom − baseBuffer" : "OB top + baseBuffer"} = ${entryE}`,
        `SL = ${effectiveType === "supply" ? "OB top + slBuffer" : "OB bottom − slBuffer"} = ${stopLossE} (slBuffer=${roundToPair(spec, slBuffer)} = base ${roundToPair(spec, baseBuffer)} + extra ${roundToPair(spec, slExtraBuffer)})`,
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
        engine: "ob-extreme-tf-engine",
        timeframe: input.timeframe,
        role,
        zoneSource: zone.tag,
        zoneLabel: zone.rawLabel,
        originalZoneType: zone.type,
        effectiveZoneType: effectiveType,
        broken,
        assetClass: spec.cls,
        pipSize: spec.pipSize,
        decimals: spec.decimals,
        zone: {
          type: effectiveType,
          originalType: zone.type,
          top: roundToPair(spec, zone.top),
          bottom: roundToPair(spec, zone.bottom),
          formedAt: zone.formedAt,
        },
        baseBuffer: roundToPair(spec, baseBuffer),
        slExtraBuffer: roundToPair(spec, slExtraBuffer),
        slBufferTotal: roundToPair(spec, slBuffer),
        direction,
        orderType,
        signalLabel,
        slExact: stopLossE,
        sniperMode: mode,
        tpMethod: "fixed-r-multiple",
        tpMultiples: [1.5, 2.0, 3.5, 6.0],
        currentPrice: roundToPair(spec, currentPrice),
      },
    },
    reason: `${role} → ${signalLabel} @ ${entryE}`,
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

  const notes: string[] = [];
  const setups: TradingSignal[] = [];
  let demandSignal: TradingSignal | null = null;
  let supplySignal: TradingSignal | null = null;

  if (highest) {
    const r = buildSignalFromExtreme({ zone: highest, role: "highest-supply", input, spec, atrTf, tfCandles: candles, mode });
    if (r.signal) {
      if (r.signal.direction === "short") supplySignal = r.signal;
      else demandSignal = r.signal;
      setups.push(r.signal);
      notes.push(`✓ HIGHEST OB: ${r.reason}`);
    } else {
      notes.push(`✗ HIGHEST OB: ${r.reason}`);
    }
  }

  if (lowest && (!highest || Math.abs(lowest.top - highest.top) > 1e-9 || Math.abs(lowest.bottom - highest.bottom) > 1e-9)) {
    const r = buildSignalFromExtreme({ zone: lowest, role: "lowest-demand", input, spec, atrTf, tfCandles: candles, mode });
    if (r.signal) {
      if (r.signal.direction === "short") supplySignal = r.signal;
      else demandSignal = r.signal;
      setups.push(r.signal);
      notes.push(`✓ LOWEST OB: ${r.reason}`);
    } else {
      notes.push(`✗ LOWEST OB: ${r.reason}`);
    }
  }

  if (!setups.length) {
    return { setup: null, reason: `Zones exist on ${timeframe} but extremes produced no valid LIMIT signal.`, notes, setups: [], demandSignal: null, supplySignal: null };
  }

  const primary = supplySignal ?? demandSignal ?? setups[0];
  const reasonParts: string[] = [];
  if (supplySignal) reasonParts.push(`HIGHEST OB → ${supplySignal.signalLabel} @ ${supplySignal.entry} · SL ${supplySignal.stopLoss}`);
  if (demandSignal) reasonParts.push(`LOWEST OB → ${demandSignal.signalLabel} @ ${demandSignal.entry} · SL ${demandSignal.stopLoss}`);

  return {
    setup: primary,
    reason: `${timeframe} EXTREME OB [${spec.cls.toUpperCase()}]: ${reasonParts.join(" | ")}`,
    notes: [...reasonParts, ...notes],
    setups,
    demandSignal,
    supplySignal,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}