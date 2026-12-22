// src/lib/signal.ts
// S&D ZONE LIMIT-ONLY ENGINE — M15 ONLY (no MTF bias)
//
// HARD RULES:
//   BUY LIMIT  = DEMAND zone ONLY when:
//       currentPrice > zone.top
//       entry = zone.top + buffer < currentPrice   (must be below price)
//       NO candle touched the zone after it formed (M15)
//       SL = recent M15 swing low − buffer
//
//   SELL LIMIT = SUPPLY zone ONLY when:
//       currentPrice < zone.bottom
//       entry = zone.bottom − buffer > currentPrice (must be above price)
//       NO candle touched the zone after it formed (M15)
//       SL = recent M15 swing high + buffer
//
//   NO STOP ORDERS. Never BUY STOP / SELL STOP.
//   Buffer = max(0.5 × ATR(15m), pair abs buffer) — SAME for entry & SL.
//   TPs = 1.5R / 2.0R / 3.5R / 6.0R, rounded to MT5 decimals from rounded entry & SL.
//   Only M15 is used for structure, ATR, swings and zones.
//   If no valid untouched zone exists on the correct side, return null with a reason.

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

type AssetClass = "fx" | "jpy" | "gold" | "silver" | "oil" | "index" | "crypto" | "unknown";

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

// ===== S&D ZONE EXTRACTION =================================================

interface SDZoneCandidate {
  type: "demand" | "supply";
  top: number;
  bottom: number;
  formedAt: number;
  untouched: boolean;
  touchCount: number;
  firstTouchIdx: number | null;
}

function extractSDZones(zones: SupplyDemandZone[] | undefined, candles: Candle[]): SDZoneCandidate[] {
  if (!zones || !zones.length || !candles || !candles.length) return [];
  const out: SDZoneCandidate[] = [];

  for (const z of zones) {
    const zType = String((z as any).type ?? "").toLowerCase();
    if (zType !== "demand" && zType !== "supply") continue;

    const top = Number((z as any).top);
    const bottom = Number((z as any).bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) continue;

    const formedAt = Number((z as any).formedAt ?? 0);

    let startIdx = 0;
    if (formedAt > 0) {
      startIdx = candles.findIndex((c) => c.time > formedAt);
      if (startIdx < 0) startIdx = candles.length;
    }

    let touchCount = 0;
    let firstTouchIdx: number | null = null;
    for (let i = startIdx; i < candles.length; i++) {
      const c = candles[i];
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
      untouched: touchCount === 0,
      touchCount,
      firstTouchIdx,
    });
  }

  return out;
}

// ===== M15 SWING LOW / HIGH ================================================

function findRecentSwingLow(candles: Candle[]): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const lows = swings.filter((s) => s.kind === "low").sort((a, b) => b.index - a.index);
  if (lows.length) return lows[0].price;
  const window = candles.slice(-10);
  return Math.min(...window.map((c) => c.low));
}

function findRecentSwingHigh(candles: Candle[]): number | null {
  if (!candles || candles.length < 5) return null;
  const swings = detectSwingPoints(candles, 2);
  const highs = swings.filter((s) => s.kind === "high").sort((a, b) => b.index - a.index);
  if (highs.length) return highs[0].price;
  const window = candles.slice(-10);
  return Math.max(...window.map((c) => c.high));
}

// ===== STRICT ZONE SELECTION (M15 ONLY) ====================================

interface SelectedZone {
  zone: SDZoneCandidate;
  direction: SignalDirection;
  entry: number;
  stopLoss: number;
  buffer: number;
  distance: number;
  notes: string[];
}

function chooseStrictZone(args: {
  currentPrice: number;
  zones: SDZoneCandidate[];
  atrTf: number;
  spec: PairSpec;
  m15: Candle[];
}): SelectedZone | null {
  const { currentPrice, zones, atrTf, spec, m15 } = args;
  if (!zones.length) return null;

  const buffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);
  const swingLow = findRecentSwingLow(m15);
  const swingHigh = findRecentSwingHigh(m15);

  // DEMAND → BUY LIMIT: price ABOVE zone, entry = zone.top + buffer < price, untouched
  const buySide = zones
    .filter((z) => z.type === "demand")
    .filter((z) => z.untouched)
    .filter((z) => currentPrice > z.top)
    .map((z) => {
      const entry = z.top + buffer;
      if (!(entry < currentPrice)) return null;
      const slBase = swingLow != null ? swingLow : z.bottom;
      const stopLoss = slBase - buffer;
      if (!(stopLoss < entry)) return null;
      return { zone: z, direction: "long" as SignalDirection, entry, stopLoss, distance: Math.abs(currentPrice - entry) };
    })
    .filter((x): x is NonNullable<typeof x> => x != null);

  // SUPPLY → SELL LIMIT: price BELOW zone, entry = zone.bottom − buffer > price, untouched
  const sellSide = zones
    .filter((z) => z.type === "supply")
    .filter((z) => z.untouched)
    .filter((z) => currentPrice < z.bottom)
    .map((z) => {
      const entry = z.bottom - buffer;
      if (!(entry > currentPrice)) return null;
      const slBase = swingHigh != null ? swingHigh : z.top;
      const stopLoss = slBase + buffer;
      if (!(stopLoss > entry)) return null;
      return { zone: z, direction: "short" as SignalDirection, entry, stopLoss, distance: Math.abs(currentPrice - entry) };
    })
    .filter((x): x is NonNullable<typeof x> => x != null);

  const all = [...buySide, ...sellSide];
  if (!all.length) return null;

  all.sort((a, b) => a.distance - b.distance);
  const chosen = all[0];
  const z = chosen.zone;

  const notes = [
    `M15 S&D ZONE: ${z.type.toUpperCase()} ${roundToPair(spec, z.bottom)} – ${roundToPair(spec, z.top)} · UNTOUCHED=true · touchCount=0`,
    `Side check (M15 only): ${chosen.direction === "long"
      ? `price ${roundToPair(spec, currentPrice)} ABOVE demand top ${roundToPair(spec, z.top)}`
      : `price ${roundToPair(spec, currentPrice)} BELOW supply bottom ${roundToPair(spec, z.bottom)}`}`,
    `Entry = zone ${chosen.direction === "long" ? "top + buffer" : "bottom − buffer"} = ${roundToPair(spec, chosen.entry)} (${chosen.direction === "long" ? "<" : ">"} price ✓)`,
    `SL = M15 swing ${chosen.direction === "long" ? "low − buffer" : "high + buffer"} = ${roundToPair(spec, chosen.stopLoss)}`,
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

// ===== MAIN =================================================================

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { currentPrice, pair, mtf } = input;
  const mode: SniperMode = input.sniperMode ?? "scoring";
  const spec = classifyPair(pair);

  // M15 ONLY — 5m used only if 15m is unavailable
  const m15 =
    input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : input.timeframe === "15m" ? input.candles : [];
  const m5 =
    input.m5Candles && input.m5Candles.length >= 20
      ? input.m5Candles
      : input.timeframe === "5m" ? input.candles : [];

  const tfCandles = m15.length ? m15 : m5;
  const timeframeUsed: "M15" | "M5" = m15.length ? "M15" : "M5";

  if (!tfCandles.length) {
    return { setup: null, reason: "Not enough candles (need 15m).", notes: [] };
  }
  if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
    return { setup: null, reason: "Current price is not valid.", notes: [] };
  }

  const atrTf = calcATR(tfCandles, 14);

  // S&D zones from M15 only
  const zones = extractSDZones(mtf?.m15Zones, tfCandles);

  const warnings: string[] = [];

  const selected = chooseStrictZone({
    currentPrice,
    zones,
    atrTf,
    spec,
    m15: tfCandles,
  });

  if (!selected) {
    return {
      setup: null,
      reason: `No valid M15 S&D zone: need untouched DEMAND below price ${roundToPair(spec, currentPrice)} (BUY LIMIT) or untouched SUPPLY above price (SELL LIMIT).`,
      notes: warnings,
    };
  }

  const direction = selected.direction;
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

  const entryE = roundToPair(spec, selected.entry);
  const stopLossE = roundToPair(spec, selected.stopLoss);
  const buffer = selected.buffer;

  // Post-rounding side safety check
  if (direction === "long" && !(entryE < currentPrice)) {
    return {
      setup: null,
      reason: `Post-rounding BUY LIMIT entry ${entryE} is not below current price ${roundToPair(spec, currentPrice)} — rejected.`,
      notes: warnings,
    };
  }
  if (direction === "short" && !(entryE > currentPrice)) {
    return {
      setup: null,
      reason: `Post-rounding SELL LIMIT entry ${entryE} is not above current price ${roundToPair(spec, currentPrice)} — rejected.`,
      notes: warnings,
    };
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

  const z = selected.zone;
  const zoneQuality = (() => {
    let s = 60;
    if (z.untouched) s += 20;
    if (sessionGood) s += 10;
    return Math.max(0, Math.min(100, s));
  })();

  const score = zoneQuality;
  const confidence: Confidence = score >= 75 ? "HIGH" : score >= 55 ? "MEDIUM" : "WEAK";

  const slNote = `SL = M15 swing ${direction === "long" ? "low − buffer" : "high + buffer"} · buffer = max(${spec.obBufferAtrMul}×ATR15, ${spec.obBufferAbs}) = ${roundToPair(spec, buffer)}`;
  const lastCandle = tfCandles[tfCandles.length - 1];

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
      score,
      notes: [
        `M15-ONLY S&D LIMIT ENGINE — untouched zone · SL = M15 swing ± buffer · no STOP · no MTF bias`,
        `Targets: TP1 = 1.5×SL · TP2 = 2.0×SL · TP3 = 3.5×SL · TP4 = 6.0×SL`,
        `Timeframe used: ${timeframeUsed} · Asset class: ${spec.cls.toUpperCase()} · pip=${spec.pipSize} · decimals=${spec.decimals}`,
        `Session: ${session}${sessionGood ? " ✓" : " ✗"}`,
        `Zone: ${z.type.toUpperCase()} ${roundToPair(spec, z.bottom)} – ${roundToPair(spec, z.top)} · UNTOUCHED=${z.untouched} · touchCount=${z.touchCount}`,
        ...selected.notes,
        `Entry = ${entryE} (dist ${roundToPair(spec, selected.distance)} from price ${roundToPair(spec, currentPrice)})`,
        `SL = ${stopLossE} (${slNote})`,
        `TP1 = entry ± 1.5×risk = ${tp1}`,
        `TP2 = entry ± 2.0×risk = ${tp2}`,
        `TP3 = entry ± 3.5×risk = ${tp3}`,
        `TP4 = entry ± 6.0×risk = ${tp4}`,
        `R:R → TP1 ${riskReward[0]} · TP2 ${riskReward[1]} · TP3 ${riskReward[2]} · TP4 ${riskReward[3]}`,
        `Score: M15 S&D zone quality ${score}/100 · ${confidence}`,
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
        tp1, tp2, tp3, tp4,
      },
      setupStatus: "ready",
      institutional: {
        engine: "sd-zone-limit-only-m15",
        timeframeUsed,
        zoneSource: "S&D",
        untouchedZoneOnly: true,
        synthetic: false,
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
        sniperMode: mode,
        tpMethod: "fixed-r-multiple",
        tpMultiples: [1.5, 2.0, 3.5, 6.0],
        confidenceFactors: {
          sessionGood,
          synthetic: false,
          zoneQuality,
          untouched: z.untouched,
        },
      },
    },
    reason: `M15 S&D [${spec.cls.toUpperCase()}]: ${direction.toUpperCase()} · ${signalLabel} @ ${entryE} (${z.type} ${roundToPair(spec, z.bottom)}–${roundToPair(spec, z.top)}, UNTOUCHED=true) · SL ${stopLossE} (M15 swing ± buffer) · TP1 ${tp1} (1.5R) / TP2 ${tp2} (2R) / TP3 ${tp3} (3.5R) / TP4 ${tp4} (6R) · ${confidence} (${score}/100)`,
    notes: warnings,
  };
}