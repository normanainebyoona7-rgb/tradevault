// src/lib/signal.ts
// M15 S&D ZONE LIMIT ENGINE — EXACT OB-STYLE EDGE PLACEMENT
//
// S&D SUPPLY zone -> SELL LIMIT at zone.bottom − buffer (below supply zone)
// S&D DEMAND zone -> BUY  LIMIT at zone.top    + buffer (above demand zone)
// Buffer = max(0.5 × ATR(15m), pair abs buffer) — SAME buffer on SL.
// SL: recent M15 swing high + buffer (sell) / swing low − buffer (buy)
//     fallback to zone top + buffer / zone bottom − buffer if swing invalid.
// If BOTH demand and supply zones exist on M15 -> return BOTH signals.
// Always signal when an S&D zone exists (no rejection for touched wick).
// TPs: 1.5R / 2.0R / 3.5R / 6.0R, rounded to MT5 decimals from rounded entry & SL.
// M15 only. No STOP orders. No MTF bias.

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP";
export type OrderType = "limit" | "stop";
export type SniperMode = "scoring" | "strict";
export type Confidence = "HIGH" | "MEDIUM" | "WEAK";

export interface FibonacciData {
  swingStart: number; swingEnd: number; range: number;
  direction: SignalDirection;
  ret_0_5: number; ret_0_618: number;
  ext_1_272: number; ext_1_618: number; ext_2_0: number;
  ext_2_618: number; ext_4_236: number;
  tp1: number; tp2: number; tp3: number; tp4: number;
}

export interface TradingSignal {
  pair: string; timeframe: AnalysisTimeframe; timestamp: number;
  direction: SignalDirection; orderType: OrderType; signalLabel: SignalLabel;
  entry: number; stopLoss: number;
  takeProfit1: number; takeProfit2: number; takeProfit3: number; takeProfit4: number;
  riskPips: number;
  rewardPips: [number, number, number, number];
  riskReward: [string, string, string, string];
  confidence: Confidence; score: number; notes: string[];
  zone: SupplyDemandZone | null; fibonacci: FibonacciData;
  institutional: any; setupStatus?: string;
}

export interface UsdStrength {
  score: number; bias: "usd-strong" | "usd-weak" | "mixed";
  details: { pair: string; d1: string; h4: string; vote: number }[];
}

export interface MTFContext {
  d1Structure?: any; h4Structure?: any; h1Structure?: any;
  h1Zones?: SupplyDemandZone[]; m15Structure?: any; m30Structure?: any;
  m15Zones?: SupplyDemandZone[]; fvgs?: any[]; orderBlocks?: any[];
  liquiditySweeps?: any[]; usdStrength?: UsdStrength;
  m15StructureFull?: any; m15PremiumDiscount?: any; m15VolumeProfile?: any;
  m15SMCZones?: any[]; m15LiquidityZones?: any[];
}

export interface InstitutionalSignalInput {
  pair: string; timeframe: AnalysisTimeframe; candles: Candle[];
  overlays: Overlays; currentPrice: number; mtf?: MTFContext;
  verifiedPrice?: VerifiedPrice;
  d1Candles?: Candle[]; h4Candles?: Candle[]; h1Candles?: Candle[];
  m30Candles?: Candle[]; m15Candles?: Candle[]; m5Candles?: Candle[];
  m15Overlays?: Overlays; m5Overlays?: Overlays;
  m1Candles?: Candle[]; sniperMode?: SniperMode;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null; reason: string; notes: string[];
  setups?: TradingSignal[];
  demandSignal?: TradingSignal | null;
  supplySignal?: TradingSignal | null;
}

// ===== ASSET CLASS CONFIG =================================================

type AssetClass = "fx" | "jpy" | "gold" | "silver" | "oil" | "index" | "crypto" | "unknown";
interface PairSpec {
  cls: AssetClass; pipSize: number; decimals: number;
  obBufferAtrMul: number; obBufferAbs: number;
  maxEntryAtrMul: number; maxEntryAbs: number;
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (p.includes("XAU")) return { cls: "gold", pipSize: 0.1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 2.5, maxEntryAtrMul: 1.5, maxEntryAbs: 6.0 };
  if (p.includes("XAG")) return { cls: "silver", pipSize: 0.01, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.10, maxEntryAtrMul: 1.5, maxEntryAbs: 0.30 };
  if (p.includes("USOIL") || p.includes("UKOIL") || p.includes("WTI") || p.includes("BRENT")) return { cls: "oil", pipSize: 0.01, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 0.10, maxEntryAtrMul: 1.5, maxEntryAbs: 0.30 };
  if (p.includes("US30") || p.includes("NAS100") || p.includes("SPX500") || p.includes("GER40") || p.includes("UK100") || p.includes("JP225") || p.includes("US500") || p.includes("USTEC")) return { cls: "index", pipSize: 1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 20, maxEntryAtrMul: 1.5, maxEntryAbs: 80 };
  if (p.includes("BTC") || p.includes("ETH")) return { cls: "crypto", pipSize: 1, decimals: 2, obBufferAtrMul: 0.5, obBufferAbs: 50, maxEntryAtrMul: 1.5, maxEntryAbs: 200 };
  if (p.includes("JPY")) return { cls: "jpy", pipSize: 0.01, decimals: 3, obBufferAtrMul: 0.5, obBufferAbs: 0.015, maxEntryAtrMul: 1.5, maxEntryAbs: 0.40 };
  if (p.length === 6 && !/[0-9]/.test(p) && p !== "XAUUSD" && p !== "XAGUSD") return { cls: "fx", pipSize: 0.0001, decimals: 5, obBufferAtrMul: 0.5, obBufferAbs: 0.00015, maxEntryAtrMul: 1.5, maxEntryAbs: 0.0040 };
  return { cls: "unknown", pipSize: 0.0001, decimals: 5, obBufferAtrMul: 0.5, obBufferAbs: 0.00015, maxEntryAtrMul: 1.5, maxEntryAbs: 0.0040 };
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

interface SDZoneCandidate {
  type: "demand" | "supply";
  top: number; bottom: number;
  formedAt: number;
  untouched: boolean; touchCount: number; firstTouchIdx: number | null;
  tag: string;
}

function normalizeZoneType(z: any): "demand" | "supply" | null {
  const t = String(z?.type ?? z?.kind ?? z?.side ?? z?.label ?? "").toLowerCase();
  if (t.includes("demand") || t.includes("bull") || t.includes("buy")) return "demand";
  if (t.includes("supply") || t.includes("bear") || t.includes("sell")) return "supply";
  return null;
}

function collectRawZones(input: InstitutionalSignalInput): { top: number; bottom: number; type: "demand" | "supply"; formedAt: number; tag: string }[] {
  const raw: any[] = [];
  const mtf = input.mtf;
  const ov: any = input.overlays ?? {};
  const pushAll = (arr: any[] | undefined, tag: string) => {
    if (Array.isArray(arr)) for (const z of arr) if (z) raw.push({ ...z, __tag: tag });
  };
  pushAll(mtf?.m15Zones, "mtf.m15Zones");
  pushAll(mtf?.m15SMCZones, "mtf.m15SMCZones");
  pushAll(mtf?.m15LiquidityZones, "mtf.m15LiquidityZones");
  pushAll(mtf?.h1Zones, "mtf.h1Zones");
  pushAll(mtf?.orderBlocks, "mtf.orderBlocks");
  pushAll(ov.zones, "overlays.zones");
  pushAll(ov.supplyDemandZones, "overlays.supplyDemandZones");
  pushAll(ov.sdZones, "overlays.sdZones");
  pushAll(ov.orderBlocks, "overlays.orderBlocks");
  pushAll(ov.zonesSMC, "overlays.zonesSMC");
  pushAll(ov.smcZones, "overlays.smcZones");

  const out: { top: number; bottom: number; type: "demand" | "supply"; formedAt: number; tag: string }[] = [];
  for (const z of raw) {
    const type = normalizeZoneType(z);
    if (!type) continue;
    const top = Number(z.top ?? z.high ?? z.upper);
    const bottom = Number(z.bottom ?? z.low ?? z.lower);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;
    out.push({ top, bottom, type, formedAt: Number(z.formedAt ?? z.time ?? 0), tag: String(z.__tag ?? "unknown") });
  }
  const seen = new Set<string>();
  return out.filter((z) => {
    const key = `${z.type}-${z.top.toFixed(3)}-${z.bottom.toFixed(3)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function annotateTouches(
  zones: { top: number; bottom: number; type: "demand" | "supply"; formedAt: number; tag: string }[],
  candles: Candle[],
): SDZoneCandidate[] {
  return zones.map((z) => {
    let startIdx = 0;
    if (z.formedAt > 0 && candles.length) {
      const i = candles.findIndex((c) => c.time > z.formedAt);
      startIdx = i >= 0 ? i : candles.length;
    }
    let touchCount = 0;
    let firstTouchIdx: number | null = null;
    for (let i = startIdx; i < candles.length; i++) {
      const c = candles[i];
      if (c.low <= z.top && c.high >= z.bottom) {
        touchCount++;
        if (firstTouchIdx == null) firstTouchIdx = i;
      }
    }
    return {
      type: z.type, top: z.top, bottom: z.bottom, formedAt: z.formedAt,
      untouched: touchCount === 0, touchCount, firstTouchIdx, tag: z.tag,
    };
  });
}

// ===== M15 SWINGS ==========================================================

function findRecentSwingLow(candles: Candle[]): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const lows = swings.filter((s) => s.kind === "low").sort((a, b) => b.index - a.index);
  if (lows.length) return lows[0].price;
  return Math.min(...candles.slice(-10).map((c) => c.low));
}

function findRecentSwingHigh(candles: Candle[]): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const highs = swings.filter((s) => s.kind === "high").sort((a, b) => b.index - a.index);
  if (highs.length) return highs[0].price;
  return Math.max(...candles.slice(-10).map((c) => c.high));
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

// ===== BUILD SIGNAL FROM ONE S&D ZONE ======================================

function buildSignalFromZone(args: {
  zone: SDZoneCandidate;
  input: InstitutionalSignalInput;
  spec: PairSpec;
  atrTf: number;
  tfCandles: Candle[];
  timeframeUsed: "M15" | "M5";
  mode: SniperMode;
}): TradingSignal | null {
  const { zone, input, spec, atrTf, tfCandles, timeframeUsed, mode } = args;
  const { currentPrice, pair } = input;

  const buffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);
  const direction: SignalDirection = zone.type === "demand" ? "long" : "short";
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  // EXACT OB-style edge placement:
  //   S&D DEMAND -> BUY  LIMIT at zone.top    + buffer (above demand zone)
  //   S&D SUPPLY -> SELL LIMIT at zone.bottom − buffer (below supply zone)
  const entryRaw = direction === "long" ? zone.top + buffer : zone.bottom - buffer;

  // SL from recent M15 swing ± buffer; fallback to OB-style opposite edge ± buffer
  const swingLow = findRecentSwingLow(tfCandles);
  const swingHigh = findRecentSwingHigh(tfCandles);
  let slBase: number;
  let slSource: string;
  if (direction === "long") {
    if (swingLow != null && swingLow - buffer < entryRaw) { slBase = swingLow; slSource = "M15 swing low"; }
    else { slBase = zone.bottom; slSource = "demand bottom (fallback)"; }
  } else {
    if (swingHigh != null && swingHigh + buffer > entryRaw) { slBase = swingHigh; slSource = "M15 swing high"; }
    else { slBase = zone.top; slSource = "supply top (fallback)"; }
  }
  const stopLossRaw = direction === "long" ? slBase - buffer : slBase + buffer;

  const entryE = roundToPair(spec, entryRaw);
  const stopLossE = roundToPair(spec, stopLossRaw);
  if (!(Math.abs(entryE - stopLossE) > 0)) return null;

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

  const zoneQuality = (() => {
    let s = 55;
    if (zone.untouched) s += 20;
    if (sessionGood) s += 10;
    return Math.max(0, Math.min(100, s));
  })();
  const score = zoneQuality;
  const confidence: Confidence = score >= 75 ? "HIGH" : score >= 55 ? "MEDIUM" : "WEAK";

  const sideNote =
    direction === "long"
      ? `entry ${entryE} ${entryE < currentPrice ? "<" : "≥"} price ${roundToPair(spec, currentPrice)} (${entryE < currentPrice ? "valid BUY LIMIT" : "above price — BUY LIMIT sits above current price"})`
      : `entry ${entryE} ${entryE > currentPrice ? ">" : "≤"} price ${roundToPair(spec, currentPrice)} (${entryE > currentPrice ? "valid SELL LIMIT" : "below price — SELL LIMIT sits below current price"})`;

  const lastCandle = tfCandles[tfCandles.length - 1];

  const microZone: SupplyDemandZone = {
    type: zone.type, top: roundToPair(spec, zone.top), bottom: roundToPair(spec, zone.bottom),
    index: 0, formedAt: zone.formedAt,
    swingHigh: zone.top, swingLow: zone.bottom,
    distanceToPrice: 0, atZone: true,
  } as SupplyDemandZone;

  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time,
    direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE,
    takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence, score,
    notes: [
      `M15 S&D LIMIT ENGINE — ${zone.type.toUpperCase()} zone · OB-style edge placement · SL = ${slSource} ± buffer`,
      `Targets: TP1=1.5R · TP2=2.0R · TP3=3.5R · TP4=6.0R`,
      `Timeframe: ${timeframeUsed} · ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
      `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
      `Zone (${zone.type.toUpperCase()}): ${roundToPair(spec, zone.bottom)} – ${roundToPair(spec, zone.top)} · untouched=${zone.untouched} · touchCount=${zone.touchCount} · source=${zone.tag}`,
      `Entry = zone ${direction === "long" ? "top + buffer" : "bottom − buffer"} = ${entryE} · ${sideNote}`,
      `SL = ${stopLossE} (${slSource} ${direction === "long" ? "− buffer" : "+ buffer"} · buffer=${roundToPair(spec, buffer)})`,
      `TP1=${tp1} · TP2=${tp2} · TP3=${tp3} · TP4=${tp4}`,
      `R:R → ${riskReward[0]} / ${riskReward[1]} / ${riskReward[2]} / ${riskReward[3]}`,
      `Score: ${score}/100 · ${confidence}`,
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
      engine: "sd-zone-limit-ob-edge-m15",
      timeframeUsed,
      zoneSource: zone.tag,
      untouchedZoneOnly: false,
      synthetic: false,
      assetClass: spec.cls, pipSize: spec.pipSize, decimals: spec.decimals,
      zone: {
        type: zone.type, top: roundToPair(spec, zone.top), bottom: roundToPair(spec, zone.bottom),
        formedAt: zone.formedAt, untouched: zone.untouched, touchCount: zone.touchCount,
        firstTouchIdx: zone.firstTouchIdx,
      },
      obBuffer: roundToPair(spec, buffer),
      direction, orderType, signalLabel,
      slExact: stopLossE,
      slSource,
      sniperMode: mode,
      tpMethod: "fixed-r-multiple",
      tpMultiples: [1.5, 2.0, 3.5, 6.0],
      confidenceFactors: { sessionGood, synthetic: false, zoneQuality, untouched: zone.untouched },
    },
  };
}

// ===== PUBLIC ENTRY: BOTH SIGNALS ==========================================

export function buildInstitutionalSignals(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { currentPrice, pair } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";
  const spec = classifyPair(pair);

  // M15 only (5m fallback only if 15m missing)
  const m15 = input.m15Candles && input.m15Candles.length >= 20
    ? input.m15Candles
    : input.timeframe === "15m" ? input.candles : [];
  const m5 = input.m5Candles && input.m5Candles.length >= 20
    ? input.m5Candles
    : input.timeframe === "5m" ? input.candles : [];
  const tfCandles = m15.length ? m15 : m5;
  const timeframeUsed: "M15" | "M5" = m15.length ? "M15" : "M5";

  if (!tfCandles.length) {
    return { setup: null, reason: "Not enough candles (need 15m).", notes: [], setups: [], demandSignal: null, supplySignal: null };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { setup: null, reason: "Current price is not valid.", notes: [], setups: [], demandSignal: null, supplySignal: null };
  }

  const atrTf = calcATR(tfCandles, 14);
  const zones = annotateTouches(collectRawZones(input), tfCandles);

  if (!zones.length) {
    return { setup: null, reason: "No S&D zones on M15 chart.", notes: [], setups: [], demandSignal: null, supplySignal: null };
  }

  const demandZones = zones.filter((z) => z.type === "demand");
  const supplyZones = zones.filter((z) => z.type === "supply");

  // Pick zone per side: nearest edge to price (untouched tie-break)
  const pickBest = (arr: SDZoneCandidate[]): SDZoneCandidate | null => {
    if (!arr.length) return null;
    return arr.slice().sort((a, b) => {
      const ea = a.type === "demand" ? a.top : a.bottom;
      const eb = b.type === "demand" ? b.top : b.bottom;
      const ua = a.untouched ? 0 : 1;
      const ub = b.untouched ? 0 : 1;
      if (ua !== ub) return ua - ub;
      return Math.abs(currentPrice - ea) - Math.abs(currentPrice - eb);
    })[0];
  };

  const demandSignal = demandZones.length
    ? buildSignalFromZone({ zone: pickBest(demandZones)!, input, spec, atrTf, tfCandles, timeframeUsed, mode })
    : null;
  const supplySignal = supplyZones.length
    ? buildSignalFromZone({ zone: pickBest(supplyZones)!, input, spec, atrTf, tfCandles, timeframeUsed, mode })
    : null;

  const setups: TradingSignal[] = [];
  if (demandSignal) setups.push(demandSignal);
  if (supplySignal) setups.push(supplySignal);

  if (!setups.length) {
    return { setup: null, reason: "S&D zones found but signals could not be built.", notes: [], setups: [], demandSignal: null, supplySignal: null };
  }

  const primary = demandSignal ?? supplySignal ?? setups[0];
  const reasonParts: string[] = [];
  if (demandSignal) reasonParts.push(`DEMAND → ${demandSignal.signalLabel} @ ${demandSignal.entry} (SL ${demandSignal.stopLoss})`);
  if (supplySignal) reasonParts.push(`SUPPLY → ${supplySignal.signalLabel} @ ${supplySignal.entry} (SL ${supplySignal.stopLoss})`);

  return {
    setup: primary,
    reason: `M15 S&D [${spec.cls.toUpperCase()}]: ${reasonParts.join(" | ")}`,
    notes: reasonParts,
    setups,
    demandSignal,
    supplySignal,
  };
}

// Compatibility: existing callers using buildInstitutionalSignal still work
export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}