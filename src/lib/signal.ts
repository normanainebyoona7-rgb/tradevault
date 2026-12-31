// src/lib/signal.ts
// VP + SMC + PRICE-ACTION + LIQUIDITY + ORDER-FLOW SNIPER ENGINE
// v18.3 — EDGE-ANCHOR SWEEP ENTRIES + STRUCTURAL TP LADDER + STRUCTURAL INVALIDATION SL
//   · ORDER TYPE chosen from ENTRY price vs market (limit vs stop):
//       long  + entry below price → BUY LIMIT · long  + entry above → BUY STOP
//       short + entry above price → SELL LIMIT · short + entry below → SELL STOP
//   · SWEEP-ANTICIPATION:
//       liquidity pools are TIER 0 candidates — limit sits ON the pool (0×ATR buffer)
//       supply zone (short)  → SELL LIMIT at zone.TOP    (extreme upper edge / yellow line)
//       demand zone (long)   → BUY LIMIT  at zone.BOTTOM (extreme lower edge / yellow line)
//       optional REQUIRE_SNIPER_GATE_CONFIRMATION=true → only emit after sweep+reclaim+disp+MSS
//   · STRUCTURAL TP LADDER:
//       TP1 = nearest opposing M5/M15 structure (S&D / SMC-S&D / FVG / OB / M15-M5 swing)
//       TP2 = M15 liquidity or swing level beyond TP1
//       TP3 = H1 liquidity or major swing level beyond TP2
//       (falls back to fixed 1.8R / 3.2R / 4.0R only when no structural target exists)
//   · STRUCTURAL INVALIDATION SL:
//       anchor = candidate invalidation edge (supply top / demand bottom / opposite zone edge / swing / liq pool)
//       M15/H1 context validates the anchor (pulls to deeper opposing HTF swing if needed)
//       M5 refinement tightens SL to just beyond the nearest M5 swing wick past the edge
//       final SL = anchor ± per-pair slBufferAtr × ATR, capped by minStopAtr / maxStopAtr
//   · POC VIRTUAL ZONES: POC_SUPPORT (price > POC) / POC_RESISTANCE (price < POC)
//   · MTF SNIPER CASCADE: H4/H1 trend → H1/M15 sweep → displacement → MSS → retracement
//   · SCALE-IN LADDER: 3 stacked levels (VP-aware: VAL/POC/VAH when present)
//   · minStopAtr 2.0 (FX/gold), 2.5 (crypto); maxStopAtr 7.0–10.0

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
  swingStart: number; swingEnd: number; range: number; direction: SignalDirection;
  ret_0_5: number; ret_0_618: number;
  ext_1_272: number; ext_1_618: number; ext_2_0: number; ext_2_618: number; ext_4_236: number;
  tp1: number; tp2: number; tp3: number; tp4: number;
}

export interface ScaleEntry {
  price: number;
  allocationPct: number;
  label: string;
}

export interface TradingSignal {
  pair: string; timeframe: AnalysisTimeframe; timestamp: number;
  direction: SignalDirection; orderType: OrderType; signalLabel: SignalLabel;
  entry: number; stopLoss: number;
  takeProfit1: number; takeProfit2: number; takeProfit3: number; takeProfit4: number;
  riskPips: number; rewardPips: [number, number, number, number]; riskReward: [string, string, string, string];
  confidence: Confidence; score: number; notes: string[];
  zone: SupplyDemandZone | null; fibonacci: FibonacciData; institutional: any; setupStatus?: string;
  scaleEntries?: ScaleEntry[];
}

export interface UsdStrength { score: number; bias: "usd-strong" | "usd-weak" | "mixed"; details: { pair: string; d1: string; h4: string; vote: number }[]; }

export interface MTFContext {
  d1Structure?: any; h4Structure?: any; h1Structure?: any; h1Zones?: SupplyDemandZone[];
  m15Structure?: any; m30Structure?: any; m15Zones?: SupplyDemandZone[];
  fvgs?: any[]; orderBlocks?: any[]; liquiditySweeps?: any[];
  usdStrength?: UsdStrength; m15StructureFull?: any; m15PremiumDiscount?: any; m15VolumeProfile?: any;
  m15SMCZones?: any[]; m15LiquidityZones?: any[];
  internalStructure?: any; swingStructure?: any;
  internalOrderBlocks?: any[]; swingOrderBlocks?: any[];
  internalFvgs?: any[]; swingFvgs?: any[]; eqh?: number[]; eql?: number[];
}

export interface PreviousSignalLock {
  entry: number; sl: number; tp1: number; tp2: number; tp3: number;
  direction: SignalDirection; bias: "bullish" | "bearish"; tier: string; lockedAt: number;
}

export interface InstitutionalSignalInput {
  pair: string; timeframe: AnalysisTimeframe; candles: Candle[]; overlays: Overlays;
  currentPrice: number; mtf?: MTFContext; verifiedPrice?: VerifiedPrice;
  d1Candles?: Candle[]; h4Candles?: Candle[]; h1Candles?: Candle[]; m30Candles?: Candle[];
  m15Candles?: Candle[]; m5Candles?: Candle[]; m15Overlays?: Overlays; m5Overlays?: Overlays; m1Candles?: Candle[];
  sniperMode?: SniperMode; previousSignal?: PreviousSignalLock | null;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null; reason: string; notes: string[];
  setups?: TradingSignal[]; demandSignal?: TradingSignal | null; supplySignal?: TradingSignal | null;
}

type AssetClass = "fx" | "jpy" | "gold" | "silver" | "oil" | "index" | "crypto" | "unknown";
interface PairSpec { cls: AssetClass; pipSize: number; decimals: number; }

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (p.includes("XAU")) return { cls: "gold", pipSize: 0.01, decimals: 2 };
  if (p.includes("XAG")) return { cls: "silver", pipSize: 0.01, decimals: 3 };
  if (p.includes("USOIL") || p.includes("UKOIL") || p.includes("WTI") || p.includes("BRENT") || p.includes("XTI") || p.includes("XBR")) return { cls: "oil", pipSize: 0.001, decimals: 3 };
  if (p.includes("US30") || p.includes("DOW") || p.includes("DJ")) return { cls: "index", pipSize: 1, decimals: 1 };
  if (p.includes("NAS100") || p.includes("USTEC") || p.includes("SPX500") || p.includes("US500") || p.includes("GER40") || p.includes("DE40") || p.includes("UK100") || p.includes("JP225") || p.includes("NIKKEI")) return { cls: "index", pipSize: 1, decimals: 2 };
  if (p.includes("BTC")) return { cls: "crypto", pipSize: 0.1, decimals: 2 };
  if (p.includes("ETH")) return { cls: "crypto", pipSize: 0.1, decimals: 2 };
  if (p.includes("JPY")) return { cls: "jpy", pipSize: 0.01, decimals: 3 };
  if (p.length === 6 && !/[0-9]/.test(p) && p !== "XAUUSD" && p !== "XAGUSD") return { cls: "fx", pipSize: 0.0001, decimals: 5 };
  return { cls: "unknown", pipSize: 0.0001, decimals: 5 };
}

function roundToPair(spec: PairSpec, v: number): number { return Number(v.toFixed(spec.decimals)); }

function calcATR(candles: Candle[], period = 14): number {
  if (!candles || candles.length < period + 1) return 0;
  const sample = candles.slice(-(period + 1)); let total = 0;
  for (let i = 1; i < sample.length; i++) total += Math.max(sample[i].high - sample[i].low, Math.abs(sample[i].high - sample[i - 1].close), Math.abs(sample[i].low - sample[i - 1].close));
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

// ===== PER-SYMBOL VOLATILITY PROFILE ======================================

interface SymbolVolProfile {
  atrMult: number;
  minStopAtr: number;
  maxStopAtr: number;
  tpLadder: [number, number, number];
  zoneBufferAtr: number;
  slWickBufferAtr: number;
  mtfLiquidityBufferAtr: number;
  slBufferAtr: number;
}

const DEFAULT_VOL_PROFILE: Record<AssetClass, SymbolVolProfile> = {
  fx:      { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.0, slBufferAtr: 2.0 },
  jpy:     { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.0, slBufferAtr: 2.0 },
  gold:    { atrMult: 1.3, minStopAtr: 2.0, maxStopAtr: 9.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5, slBufferAtr: 2.5 },
  silver:  { atrMult: 1.3, minStopAtr: 2.0, maxStopAtr: 9.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5, slBufferAtr: 2.5 },
  oil:     { atrMult: 1.2, minStopAtr: 2.0, maxStopAtr: 8.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5, slBufferAtr: 2.5 },
  index:   { atrMult: 1.2, minStopAtr: 2.0, maxStopAtr: 8.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5, slBufferAtr: 2.5 },
  crypto:  { atrMult: 1.5, minStopAtr: 2.5, maxStopAtr: 10.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 2.0, slWickBufferAtr: 3.0, mtfLiquidityBufferAtr: 4.5, slBufferAtr: 3.0 },
  unknown: { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.8, 3.2, 4.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.0, slBufferAtr: 2.0 },
};

function getVolProfile(spec: PairSpec): SymbolVolProfile {
  return DEFAULT_VOL_PROFILE[spec.cls] ?? DEFAULT_VOL_PROFILE.unknown;
}

// ===== ATR SIZING =========================================================

const ENTRY_BUFFER_ATR = 3.0;
const ZONE_ENTRY_BUFFER_ATR = 1.5;
const LIQUIDITY_ENTRY_BUFFER_ATR = 0.5;
const SL_EXTRA_ATR = 1.0;
const SL_LIQUIDITY_ATR_MULT = 1.0;
const SL_OB_ATR_MULT = 1.0;
const SL_FVG_ATR_MULT = 1.0;
const SL_ZONE_ATR_MULT = 1.0;
const SL_SWING_ATR_MULT = 1.0;
const LONG_SL_EXTRA_BUFFER_ATR = 0.0;

const SWING_WICK_LOOKBACK = 20;
const M5_REFINE_LOOKBACK = 24;

const TP1_RISK_MULTIPLIER = 1.8;
const TP1_RISK_UPPER_BOUND = 2.5;
const TP2_RISK_MULTIPLIER = 3.2;
const TP3_RISK_MULTIPLIER = 4.0;
const WEDGE_LOOKBACK_MIN = 15;
const WEDGE_LOOKBACK_MAX = 35;
const SNIPER_MIN_RR = 3.0;
const SNIPER_ZONE_TOLERANCE_ATR = 1.0;
const SNIPER_MAX_ATR_MULT = 2.0;
const SNIPER_HARD_ATR_MULT = 4.0;
const SWEEP_LOOKBACK_CANDLES = 30;
const BOS_LOOKBACK_EVENTS = 3;
const ORDER_FLOW_CANDLES = 5;

// ===== FIXED TP FALLBACKS (only when no structural target exists) =========
const FIXED_TP1_RISK_MULT = 1.8;
const FIXED_TP2_RISK_MULT = 3.2;
const FIXED_TP3_RISK_MULT = 4.0;

// ===== LIQUIDITY DEPTH SCAN ==============================================
const LIQUIDITY_MAX_TF_LOOKBACK = 300;
const LIQUIDITY_BUFFER_EXTRA_ATR = 0.5;

// ===== SNIPER GATE THRESHOLDS =============================================
const SNIPER_SWEEP_LOOKBACK = 20;
const SNIPER_DISPLACEMENT_MIN_ATR = 0.5;
const SNIPER_STRUCTURE_LOOKBACK = 10;

// ===== SWEEP-CONFIRMATION GATE ============================================
// false → anticipatory entries at liquidity pools / zone extreme edges
// true  → only emit a signal AFTER a sweep has occurred + reclaimed + displaced + MSS
const REQUIRE_SNIPER_GATE_CONFIRMATION = false;

// ===== SWEEP-ANTICIPATION: entry sits EXACTLY on the liquidity pool =======
const LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR = 0.0;

// ===== SCALE-IN LADDER ====================================================
const SCALE_ENTRY_COUNT = 3;

type RealZoneSource = "sdZones" | "smcSupplyDemand" | "internalOB" | "swingOB" | "POC_SUPPORT" | "POC_RESISTANCE";
interface RealZone { type: "demand" | "supply"; top: number; bottom: number; formedAt: number; source: RealZoneSource; obTier?: "internal" | "swing"; }

type ConceptTag =
  | "vp" | "sd" | "smc_sd" | "ob" | "fvg" | "liq" | "pa"
  | "mtf_m15_vp" | "mtf_m15_sd" | "mtf_m15_smc_sd" | "mtf_m15_ob" | "mtf_m15_fvg" | "mtf_m15_liq"
  | "mtf_m5_vp" | "mtf_m5_sd" | "mtf_m5_smc_sd" | "mtf_m5_ob" | "mtf_m5_fvg" | "mtf_m5_liq"
  | "mtf_h4" | "mtf_h1" | "internal_ob" | "swing_ob" | "internal_fvg" | "swing_fvg"
  | "sniper_wedge_zone" | "sniper_wedge_breakout";

interface CandidateLevel {
  price: number; side: "buy" | "sell"; concepts: Set<ConceptTag>; sources: string[];
  score: number; freshnessPenalty: number; zone: RealZone | null;
  liquiditySide?: "buy_side" | "sell_side" | null; sniperWedge?: WedgeInfo | null;
  vpKind?: "poc" | "vah" | "val" | null;
}

interface WedgeInfo {
  type: "falling" | "rising"; direction: "long" | "short";
  startIndex: number; endIndex: number; highLine: number; lowLine: number;
  breakoutLevel: number; wedgeLow: number; wedgeHigh: number;
  trendlineSwept: boolean; failedStructure: "failed-LH" | "failed-HL" | null;
}

function detectWedge(candles: Candle[]): WedgeInfo | null {
  const n = candles.length; if (n < WEDGE_LOOKBACK_MIN + 5) return null;
  for (let lookback = WEDGE_LOOKBACK_MAX; lookback >= WEDGE_LOOKBACK_MIN; lookback--) {
    if (n < lookback + 2) continue;
    const slice = candles.slice(-(lookback + 2), -1); const m = slice.length;
    const highs: { i: number; p: number }[] = []; const lows: { i: number; p: number }[] = [];
    for (let i = 2; i < m - 2; i++) {
      const c = slice[i];
      const isHigh = c.high >= slice[i - 1].high && c.high >= slice[i + 1].high && c.high >= slice[i - 2].high && c.high >= slice[i + 2].high;
      const isLow = c.low <= slice[i - 1].low && c.low <= slice[i + 1].low && c.low <= slice[i - 2].low && c.low <= slice[i + 2].low;
      if (isHigh) highs.push({ i, p: c.high }); if (isLow) lows.push({ i, p: c.low });
    }
    if (highs.length < 2 || lows.length < 2) continue;
    const h0 = highs[0], h1 = highs[highs.length - 1], l0 = lows[0], l1 = lows[lows.length - 1];
    const dx = h1.i - h0.i, dyl = l1.i - l0.i; if (dx < 4 || dyl < 4) continue;
    const highSlope = (h1.p - h0.p) / dx; const lowSlope = (l1.p - l0.p) / dyl;
    const last = candles[n - 1];
    const wedgeLow = Math.min(...slice.map((c) => c.low)); const wedgeHigh = Math.max(...slice.map((c) => c.high));
    if (highSlope < 0 && lowSlope < 0 && highSlope < lowSlope) {
      const breakoutLevel = h1.p + highSlope * (m - 1 - h1.i);
      const breakout = last.close > breakoutLevel;
      const lowerLineAtLast = l1.p + lowSlope * (m - l1.i);
      const sweptLower = last.low < lowerLineAtLast && last.close > lowerLineAtLast;
      const recentLows = slice.slice(-5).map((c) => c.low);
      const failedLH = recentLows.length >= 3 && recentLows[recentLows.length - 1] > Math.min(...recentLows.slice(0, -1));
      if (!breakout && !sweptLower && !failedLH) continue;
      return { type: "falling", direction: "long", startIndex: h0.i, endIndex: m - 1, highLine: highSlope, lowLine: lowSlope, breakoutLevel, wedgeLow, wedgeHigh, trendlineSwept: sweptLower, failedStructure: failedLH ? "failed-LH" : null };
    }
    if (highSlope > 0 && lowSlope > 0 && lowSlope > highSlope) {
      const breakoutLevel = l1.p + lowSlope * (m - 1 - l1.i);
      const breakout = last.close < breakoutLevel;
      const upperLineAtLast = h1.p + highSlope * (m - h1.i);
      const sweptUpper = last.high > upperLineAtLast && last.close < upperLineAtLast;
      const recentHighs = slice.slice(-5).map((c) => c.high);
      const failedHL = recentHighs.length >= 3 && recentHighs[recentHighs.length - 1] < Math.max(...recentHighs.slice(0, -1));
      if (!breakout && !sweptUpper && !failedHL) continue;
      return { type: "rising", direction: "short", startIndex: l0.i, endIndex: m - 1, highLine: highSlope, lowLine: lowSlope, breakoutLevel, wedgeLow, wedgeHigh, trendlineSwept: sweptUpper, failedStructure: failedHL ? "failed-HL" : null };
    }
  }
  return null;
}

const LIQUIDITY_CONCEPTS: ReadonlySet<ConceptTag> = new Set<ConceptTag>(["liq", "mtf_m15_liq", "mtf_m5_liq"]);
const ZONE_CONCEPTS: ReadonlySet<ConceptTag> = new Set<ConceptTag>(["sd", "smc_sd", "ob", "internal_ob", "swing_ob", "mtf_m15_sd", "mtf_m15_smc_sd", "mtf_m15_ob", "mtf_m5_sd", "mtf_m5_smc_sd", "mtf_m5_ob"]);
const SNIPER_CONCEPTS: ReadonlySet<ConceptTag> = new Set<ConceptTag>(["sniper_wedge_zone", "sniper_wedge_breakout"]);

function isSniperCandidate(c: CandidateLevel): boolean { for (const t of c.concepts) if (SNIPER_CONCEPTS.has(t)) return true; return false; }
function isVpCandidate(c: CandidateLevel): boolean {
  if (c.vpKind === "poc" || c.vpKind === "vah" || c.vpKind === "val") return true;
  for (const t of c.concepts) if (t === "vp" || t === "mtf_m15_vp" || t === "mtf_m5_vp") return true;
  return false;
}
function isLiquidityCandidate(c: CandidateLevel, currentAtr: number, currentPrice: number): boolean {
  if (c.liquiditySide === "buy_side" || c.liquiditySide === "sell_side") return true;
  for (const t of c.concepts) if (LIQUIDITY_CONCEPTS.has(t)) return true;
  if (currentAtr > 0 && c.sources.some((s) => s.toLowerCase().includes("liquidity"))) return Math.abs(c.price - currentPrice) <= currentAtr * 0.5;
  return false;
}
function isZoneCandidate(c: CandidateLevel): boolean { if (c.zone !== null) return true; for (const t of c.concepts) if (ZONE_CONCEPTS.has(t)) return true; return false; }

// ===== CANDIDATE TIERING — sweep-anticipation mode =========================
// Liquidity pools are TIER 0: we want entries that sit ON the pool so the fill
// happens as the sweep occurs. VP and sniper-wedge remain tier 0 as well.
function candidateTier(c: CandidateLevel, currentAtr: number, currentPrice: number): 0 | 1 | 2 | 3 {
  if (isLiquidityCandidate(c, currentAtr, currentPrice)) return 0;
  if (isSniperCandidate(c)) return 0;
  if (isVpCandidate(c)) return 0;
  if (isZoneCandidate(c)) return 2;
  return 3;
}

// ===== ORDER TYPE — LIMIT vs STOP based on entry side of market ===========
// long  + entry below price → BUY LIMIT
// long  + entry above price → BUY STOP
// short + entry above price → SELL LIMIT
// short + entry below price → SELL STOP
function orderTypeFor(direction: "long" | "short", candidatePrice: number, currentPrice: number): { type: OrderType; label: SignalLabel; side: "buy" | "sell" } {
  const EPS = 1e-9;
  if (direction === "long") {
    if (candidatePrice < currentPrice - EPS) return { type: "limit", label: "BUY LIMIT", side: "buy" };
    return { type: "stop", label: "BUY STOP", side: "buy" };
  }
  if (candidatePrice > currentPrice + EPS) return { type: "limit", label: "SELL LIMIT", side: "sell" };
  return { type: "stop", label: "SELL STOP", side: "sell" };
}

function pushCandidate(cands: CandidateLevel[], currentPrice: number, price: number, concept: ConceptTag, source: string, zone: RealZone | null = null, liquiditySide: "buy_side" | "sell_side" | null = null, sniperWedge: WedgeInfo | null = null, vpKind: "poc" | "vah" | "val" | null = null): void {
  if (!Number.isFinite(price) || price <= 0) return; if (Math.abs(price - currentPrice) < 1e-9) return;
  const side: "buy" | "sell" = price < currentPrice ? "buy" : "sell";
  cands.push({ price, side, concepts: new Set([concept]), sources: [source], score: 0, freshnessPenalty: 0, zone, liquiditySide, sniperWedge, vpKind });
}

function addOverlayCandidates(cands: CandidateLevel[], currentPrice: number, overlays: any, prefix: "tf" | "m15" | "m5", spec: PairSpec): void {
  if (!overlays) return; const ov = overlays;
  const tag = (c: string): ConceptTag => (prefix === "tf" ? (c as ConceptTag) : (`${prefix}_${c}` as ConceptTag));
  const label = prefix === "tf" ? "TF" : prefix === "m15" ? "M15" : "M5";
  const vp = ov.volumeProfile;
  if (vp) {
    if (Number.isFinite(vp.val) && vp.val < currentPrice) {
      pushCandidate(cands, currentPrice, vp.val, tag("vp"), `${label}.VP.VAL retest ${roundToPair(spec, vp.val)}`, null, null, null, "val");
    }
    if (Number.isFinite(vp.vah) && vp.vah > currentPrice) {
      pushCandidate(cands, currentPrice, vp.vah, tag("vp"), `${label}.VP.VAH retest ${roundToPair(spec, vp.vah)}`, null, null, null, "vah");
    }
    if (Number.isFinite(vp.poc)) {
      if (vp.poc < currentPrice) {
        pushCandidate(cands, currentPrice, vp.poc, tag("vp"), `${label}.VP.POC retest ${roundToPair(spec, vp.poc)}`, null, null, null, "poc");
      } else if (vp.poc > currentPrice) {
        pushCandidate(cands, currentPrice, vp.poc, tag("vp"), `${label}.VP.POC retest ${roundToPair(spec, vp.poc)}`, null, null, null, "poc");
      }
    }
  }
  const sdZones: any[] = Array.isArray(ov.sdZones) ? ov.sdZones : [];
  for (const z of sdZones) {
    const top = Number(z?.top), bot = Number(z?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    const type: "demand" | "supply" = z?.type === "supply" ? "supply" : "demand";
    const realZone: RealZone = { type, top, bottom: bot, formedAt: Number(z?.formedAt ?? z?.time ?? 0), source: "sdZones" };
    pushCandidate(cands, currentPrice, top, tag("sd"), `${label}.SD top (${z?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, tag("sd"), `${label}.SD bottom (${z?.type ?? "?"})`, realZone);
  }
  const smcSD: any[] = Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [];
  for (const z of smcSD) {
    const top = Number(z?.top), bot = Number(z?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    const type: "demand" | "supply" = z?.type === "supply" ? "supply" : "demand";
    const realZone: RealZone = { type, top, bottom: bot, formedAt: Number(z?.formedAt ?? z?.time ?? 0), source: "smcSupplyDemand" };
    pushCandidate(cands, currentPrice, top, tag("smc_sd"), `${label}.SMC-SD top (${z?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, tag("smc_sd"), `${label}.SMC-SD bottom (${z?.type ?? "?"})`, realZone);
  }
  const obs: any[] = Array.isArray(ov.orderBlocks) ? ov.orderBlocks : [];
  for (const o of obs) {
    const top = Number(o?.top), bot = Number(o?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    const type: "demand" | "supply" = o?.type === "bearish" ? "supply" : "demand";
    const realZone: RealZone = { type, top, bottom: bot, formedAt: Number(o?.formedAt ?? o?.time ?? 0), source: "internalOB", obTier: o?.tier === "swing" ? "swing" : "internal" };
    pushCandidate(cands, currentPrice, top, tag("ob"), `${label}.OB top (${o?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, tag("ob"), `${label}.OB bottom (${o?.type ?? "?"})`, realZone);
  }
  const fvgs: any[] = Array.isArray(ov.fvgs) ? ov.fvgs : [];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, tag("fvg"), `${label}.FVG top (${f?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, tag("fvg"), `${label}.FVG bottom (${f?.type ?? "?"})`);
  }
  const liq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  for (const l of liq) {
    const price = Number(l?.price); if (!Number.isFinite(price)) continue;
    const lside: "buy_side" | "sell_side" | null = l?.type === "buy_side" ? "buy_side" : l?.type === "sell_side" ? "sell_side" : null;
    pushCandidate(cands, currentPrice, price, tag("liq"), `${label}.Liquidity (${l?.type ?? "?"})`, null, lside);
  }
}

function addStructureCandidates(cands: CandidateLevel[], currentPrice: number, structure: any, tag: "mtf_h4" | "mtf_h1", label: string, spec: PairSpec): void {
  if (!structure) return;
  const hi = structure.lastSwingHigh, lo = structure.lastSwingLow;
  if (hi && Number.isFinite(Number(hi.price))) pushCandidate(cands, currentPrice, Number(hi.price), tag, `${label} lastSwingHigh ${roundToPair(spec, Number(hi.price))}`);
  if (lo && Number.isFinite(Number(lo.price))) pushCandidate(cands, currentPrice, Number(lo.price), tag, `${label} lastSwingLow ${roundToPair(spec, Number(lo.price))}`);
  const events: any[] = Array.isArray(structure.events) ? structure.events : [];
  for (const ev of events.slice(-3)) { const lvl = Number(ev?.level); if (Number.isFinite(lvl)) pushCandidate(cands, currentPrice, lvl, tag, `${label} event ${ev?.kind ?? "?"} @ ${roundToPair(spec, lvl)}`); }
}

function addSniperCandidates(cands: CandidateLevel[], currentPrice: number, atrTf: number, candles: Candle[], overlays: any, bias: "bullish" | "bearish", spec: PairSpec, profile: SymbolVolProfile): void {
  const wedge = detectWedge(candles); if (!wedge) return;
  if ((bias === "bullish" && wedge.direction !== "long") || (bias === "bearish" && wedge.direction !== "short")) return;
  if (!wedge.trendlineSwept && !wedge.failedStructure) {
    const last = candles[candles.length - 1];
    const breakout = wedge.direction === "long" ? last.close > wedge.breakoutLevel : last.close < wedge.breakoutLevel;
    if (!breakout) return;
  }
  const ov: any = overlays ?? {};
  const zones: any[] = [...(Array.isArray(ov.sdZones) ? ov.sdZones : []), ...(Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [])];
  const wantType = wedge.direction === "long" ? "demand" : "supply"; const tolerance = atrTf * SNIPER_ZONE_TOLERANCE_ATR;
  for (const z of zones) {
    const ztype = z?.type === "supply" ? "supply" : "demand"; if (ztype !== wantType) continue;
    const top = Number(z?.top), bot = Number(z?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    const nearZone = wedge.direction === "long" ? wedge.wedgeLow <= top + tolerance && wedge.wedgeLow >= bot - tolerance : wedge.wedgeHigh >= bot - tolerance && wedge.wedgeHigh <= top + tolerance;
    if (!nearZone) continue;
    const realZone: RealZone = { type: ztype, top, bottom: bot, formedAt: Number(z?.formedAt ?? z?.time ?? 0), source: "sdZones" };
    const zoneEntry = wedge.direction === "long" ? top : bot;
    pushCandidate(cands, currentPrice, zoneEntry, "sniper_wedge_zone", `SNIPER.Zone (${wedge.type} wedge @ ${roundToPair(spec, zoneEntry)})`, realZone, null, wedge);
    pushCandidate(cands, currentPrice, wedge.breakoutLevel, "sniper_wedge_breakout", `SNIPER.Breakout (${wedge.type} wedge @ ${roundToPair(spec, wedge.breakoutLevel)})`, realZone, null, wedge);
  }
}

function buildCandidates(args: { input: InstitutionalSignalInput; currentPrice: number; candles: Candle[]; spec: PairSpec; bias: "bullish" | "bearish"; atrTf: number; profile: SymbolVolProfile }): CandidateLevel[] {
  const { input, currentPrice, candles, spec, bias, atrTf, profile } = args;
  const cands: CandidateLevel[] = [];
  addOverlayCandidates(cands, currentPrice, input.overlays, "tf", spec);
  if (input.m15Overlays) addOverlayCandidates(cands, currentPrice, input.m15Overlays, "m15", spec);
  if (input.m5Overlays && input.m5Overlays !== input.overlays) addOverlayCandidates(cands, currentPrice, input.m5Overlays, "m5", spec);
  addStructureCandidates(cands, currentPrice, input.mtf?.h4Structure, "mtf_h4", "H4", spec);
  addStructureCandidates(cands, currentPrice, input.mtf?.h1Structure, "mtf_h1", "H1", spec);
  const internalObs: any[] = Array.isArray(input.mtf?.internalOrderBlocks) ? input.mtf!.internalOrderBlocks! : [];
  for (const o of internalObs) {
    const top = Number(o?.top), bot = Number(o?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    const type: "demand" | "supply" = o?.type === "bearish" ? "supply" : "demand";
    const realZone: RealZone = { type, top, bottom: bot, formedAt: Number(o?.formedAt ?? o?.time ?? 0), source: "internalOB", obTier: "internal" };
    pushCandidate(cands, currentPrice, top, "internal_ob", `Internal.OB top (${o?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, "internal_ob", `Internal.OB bottom (${o?.type ?? "?"})`, realZone);
  }
  const swingObs: any[] = Array.isArray(input.mtf?.swingOrderBlocks) ? input.mtf!.swingOrderBlocks! : [];
  for (const o of swingObs) {
    const top = Number(o?.top), bot = Number(o?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    const type: "demand" | "supply" = o?.type === "bearish" ? "supply" : "demand";
    const realZone: RealZone = { type, top, bottom: bot, formedAt: Number(o?.formedAt ?? o?.time ?? 0), source: "swingOB", obTier: "swing" };
    pushCandidate(cands, currentPrice, top, "swing_ob", `Swing.OB top (${o?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, "swing_ob", `Swing.OB bottom (${o?.type ?? "?"})`, realZone);
  }
  const internalFvgs: any[] = Array.isArray(input.mtf?.internalFvgs) ? input.mtf!.internalFvgs! : [];
  for (const f of internalFvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, "internal_fvg", `Internal.FVG top (${f?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, "internal_fvg", `Internal.FVG bottom (${f?.type ?? "?"})`);
  }
  const swingFvgs: any[] = Array.isArray(input.mtf?.swingFvgs) ? input.mtf!.swingFvgs! : [];
  for (const f of swingFvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, "swing_fvg", `Swing.FVG top (${f?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, "swing_fvg", `Swing.FVG bottom (${f?.type ?? "?"})`);
  }
  const mtfLiq: any[] = [...(Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : []), ...(Array.isArray((input.overlays as any)?.liquidityZones) ? (input.overlays as any).liquidityZones : [])];
  for (const l of mtfLiq) {
    const price = Number(l?.price); if (!Number.isFinite(price)) continue;
    const lside: "buy_side" | "sell_side" | null = l?.type === "buy_side" ? "buy_side" : l?.type === "sell_side" ? "sell_side" : null;
    pushCandidate(cands, currentPrice, price, "liq", `MTF.Liquidity (${l?.type ?? "?"})`, null, lside);
  }
  const last = candles[candles.length - 1];
  if (last) { pushCandidate(cands, currentPrice, last.high, "pa", "PA last-candle high"); pushCandidate(cands, currentPrice, last.low, "pa", "PA last-candle low"); }
  addSniperCandidates(cands, currentPrice, atrTf, candles, input.overlays, bias, spec, profile);
  return cands;
}

function mergeCandidates(cands: CandidateLevel[], tolerance: number): CandidateLevel[] {
  if (!cands.length) return [];
  const sorted = cands.slice().sort((a, b) => a.price - b.price); const merged: CandidateLevel[] = [];
  let cur: CandidateLevel = { ...sorted[0], concepts: new Set(sorted[0].concepts), sources: [...sorted[0].sources], liquiditySide: sorted[0].liquiditySide ?? null, sniperWedge: sorted[0].sniperWedge ?? null, vpKind: sorted[0].vpKind ?? null };
  let curSum = sorted[0].price, curCount = 1; let curZone: RealZone | null = sorted[0].zone;
  let curZoneEdgeDist = sorted[0].zone ? Math.min(Math.abs(sorted[0].price - sorted[0].zone.top), Math.abs(sorted[0].price - sorted[0].zone.bottom)) : Number.POSITIVE_INFINITY;
  const flush = () => { cur.price = curSum / curCount; cur.score = cur.concepts.size - cur.freshnessPenalty; cur.zone = curZone; merged.push(cur); };
  for (let i = 1; i < sorted.length; i++) {
    const c = sorted[i];
    if (c.price - cur.price <= tolerance) {
      for (const t of c.concepts) cur.concepts.add(t); cur.sources.push(...c.sources); cur.freshnessPenalty += c.freshnessPenalty;
      if (!cur.liquiditySide && c.liquiditySide) cur.liquiditySide = c.liquiditySide;
      if (!cur.sniperWedge && c.sniperWedge) cur.sniperWedge = c.sniperWedge;
      if (!cur.vpKind && c.vpKind) cur.vpKind = c.vpKind;
      curSum += c.price; curCount += 1;
      if (c.zone) { const edgeDist = Math.min(Math.abs(c.price - c.zone.top), Math.abs(c.price - c.zone.bottom)); if (edgeDist < curZoneEdgeDist) { curZone = c.zone; curZoneEdgeDist = edgeDist; } }
    } else {
      flush(); cur = { ...c, concepts: new Set(c.concepts), sources: [...c.sources], liquiditySide: c.liquiditySide ?? null, sniperWedge: c.sniperWedge ?? null, vpKind: c.vpKind ?? null };
      curSum = c.price; curCount = 1; curZone = c.zone;
      curZoneEdgeDist = c.zone ? Math.min(Math.abs(c.price - c.zone.top), Math.abs(c.price - c.zone.bottom)) : Number.POSITIVE_INFINITY;
    }
  }
  flush();
  for (const m of merged) { if (!m.zone) { const contributors = cands.filter((c) => Math.abs(c.price - m.price) <= tolerance); const withZone = contributors.find((c) => c.zone); if (withZone) m.zone = withZone.zone; } }
  return merged;
}

interface MtfBiasResult { bias: "bullish" | "bearish"; source: string; alignment: "full" | "partial" | "conflict" | "single-tf"; detail: { h4: string; h1: string; m15: string; m5: string }; swingAlignment?: "full" | "partial" | "conflict" | "single-tf"; internalAlignment?: "full" | "partial" | "conflict" | "single-tf"; }

function resolveMtfBias(args: { input: InstitutionalSignalInput; currentPrice: number; candles: Candle[] }): MtfBiasResult {
  const { input, currentPrice, candles } = args;
  const h4 = String(input.mtf?.h4Structure?.trend ?? "neutral").toLowerCase();
  const h1 = String(input.mtf?.h1Structure?.trend ?? "neutral").toLowerCase();
  const m15 = String(input.mtf?.m15Structure?.trend ?? "neutral").toLowerCase();
  const last = candles[candles.length - 1]; const m5 = last ? (last.is_green ? "bullish" : "bearish") : "neutral";
  const detail = { h4, h1, m15, m5 };
  let bull = 0, bear = 0; const weight = { h4: 4, h1: 3, m15: 2, m5: 1 };
  for (const [k, w] of Object.entries(weight) as [keyof typeof weight, number][]) { const v = detail[k]; if (v === "bullish") bull += w; else if (v === "bearish") bear += w; }
  if (bull + bear === 0) return resolveBiasFallback({ currentPrice, overlays: input.overlays, candles });
  const bias: "bullish" | "bearish" = bull >= bear ? "bullish" : "bearish";
  const htfAllAgree = (h4 === bias && h1 === bias && m15 === bias) || (h4 === bias && h1 === bias) || (h4 === bias && m15 === bias);
  const anyOppose = (h4 !== "neutral" && h4 !== bias) || (h1 !== "neutral" && h1 !== bias) || (m15 !== "neutral" && m15 !== bias);
  let alignment: MtfBiasResult["alignment"] = "partial";
  if (htfAllAgree && !anyOppose) alignment = "full"; else if (anyOppose) alignment = "conflict"; else if (h4 !== "neutral" || h1 !== "neutral") alignment = "partial"; else alignment = "single-tf";
  const swingTrend = String(input.mtf?.swingStructure?.trend ?? h4).toLowerCase(); const internalTrend = String(input.mtf?.internalStructure?.trend ?? m15).toLowerCase();
  const swingAlignment = swingTrend === bias ? "full" : (swingTrend === "neutral" ? "single-tf" : "conflict");
  const internalAlignment = internalTrend === bias ? "full" : (internalTrend === "neutral" ? "single-tf" : "conflict");
  const sourceParts: string[] = [];
  if (h4 !== "neutral") sourceParts.push(`H4 ${h4}`); if (h1 !== "neutral") sourceParts.push(`H1 ${h1}`); if (m15 !== "neutral") sourceParts.push(`M15 ${m15}`); sourceParts.push(`M5 ${m5}`);
  if (input.mtf?.swingStructure) sourceParts.push(`Swing ${swingTrend}`); if (input.mtf?.internalStructure) sourceParts.push(`Internal ${internalTrend}`);
  return { bias, source: `MTF vote bull=${bull} bear=${bear} (${sourceParts.join(" · ")})`, alignment, detail, swingAlignment, internalAlignment };
}

function resolveBiasFallback(args: { currentPrice: number; overlays: any; candles: Candle[] }): MtfBiasResult {
  const { currentPrice, overlays, candles } = args; const vp = overlays?.volumeProfile;
  if (vp) {
    const vah = Number(vp.vah), val = Number(vp.val);
    if (Number.isFinite(vah) && currentPrice > vah) return { bias: "bullish", source: "price > VAH (VP fallback)", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
    if (Number.isFinite(val) && currentPrice < val) return { bias: "bearish", source: "price < VAL (VP fallback)", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
    const last = candles[candles.length - 1];
    if (last) return { bias: last.is_green ? "bullish" : "bearish", source: "inside value area → last candle direction", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
  }
  const last = candles[candles.length - 1];
  if (last) return { bias: last.is_green ? "bullish" : "bearish", source: "last candle direction (no VP)", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
  return { bias: "bullish", source: "default", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
}

function isZoneMitigated(zone: { type: "demand" | "supply"; top: number; bottom: number; formedAt: number }, candles: Candle[], useHighLow = false): boolean {
  if (!candles.length) return false;
  const rawFormed = Number(zone.formedAt ?? 0); const formedAt = rawFormed > 1e9 ? rawFormed : 0;
  const after = formedAt > 0 ? candles.filter((c) => c.time > formedAt) : candles; if (after.length === 0) return false;
  if (zone.type === "demand") return after.some((c) => (useHighLow ? c.low < zone.bottom : c.close < zone.bottom));
  return after.some((c) => (useHighLow ? c.high > zone.top : c.close > zone.top));
}

function isFvgFilled(fvg: { top: number; bottom: number; index: number }, candles: Candle[]): boolean {
  if (!candles.length) return false; const from = Math.max(0, Number(fvg.index) + 1);
  for (let i = from; i < candles.length; i++) { const c = candles[i]; if (c.low <= fvg.top && c.high >= fvg.bottom) return true; }
  return false;
}

type CheckAdjustment = { label: string; delta: number; reason: string; };
interface ProfessionalChecks {
  premiumDiscount: { zone: string; position: number; aligned: boolean; delta: number; reason: string };
  structure: { trend: string; lastEventKind: string | null; lastEventDir: string | null; aligned: boolean; delta: number; reason: string };
  liquiditySweep: { hasSweep: boolean; side: "buy_side" | "sell_side" | null; reclaimed: boolean; candlesAgo: number | null; delta: number; reason: string };
  proxyOrderFlow: { net: number; aligned: boolean; delta: number; reason: string };
  vpOrderFlow: { buyVol: number; sellVol: number; aligned: boolean; delta: number; reason: string };
  allAdjustments: CheckAdjustment[];
}

function valueToConfidence(v: number): Confidence { if (v >= 2) return "HIGH"; if (v >= 1) return "MEDIUM"; return "WEAK"; }

function runProfessionalChecks(args: { direction: "long" | "short"; entry: number; currentPrice: number; candles: Candle[]; overlays: any; spec: PairSpec }): ProfessionalChecks {
  const { direction, entry, currentPrice, candles, overlays, spec } = args;
  const ov: any = overlays ?? {}; const adjustments: CheckAdjustment[] = [];
  let pd = { zone: "equilibrium", position: 0.5, aligned: true, delta: 0, reason: "no premium/discount data" };
  const pdRaw = ov.premiumDiscount;
  if (pdRaw && Number.isFinite(Number(pdRaw.position))) {
    const position = Number(pdRaw.position); const zone = String(pdRaw.zone ?? "equilibrium");
    let aligned = true, delta = 0, reason = `zone=${zone} position=${position.toFixed(2)}`;
    if (direction === "long") { if (zone === "premium") { aligned = false; delta = -1; reason += " — LONG in premium"; } else if (zone === "discount") { aligned = true; delta = +1; reason += " — LONG in discount ✓"; } }
    else { if (zone === "discount") { aligned = false; delta = -1; reason += " — SHORT in discount"; } else if (zone === "premium") { aligned = true; delta = +1; reason += " — SHORT in premium ✓"; } }
    pd = { zone, position, aligned, delta, reason }; if (delta !== 0) adjustments.push({ label: "premiumDiscount", delta, reason });
  }
  let structureCheck = { trend: "neutral", lastEventKind: null as string | null, lastEventDir: null as string | null, aligned: false, delta: 0, reason: "no structure events" };
  const structure = ov.structure;
  if (structure) {
    const trend = String(structure.trend ?? "neutral").toLowerCase();
    const events: any[] = Array.isArray(structure.events) ? structure.events : [];
    const recent = events.slice(-BOS_LOOKBACK_EVENTS); const lastEv = recent[recent.length - 1];
    let lastKind: string | null = null, lastDir: string | null = null, aligned = false, delta = 0, reason = `trend=${trend}`;
    if (lastEv) {
      lastKind = String(lastEv.kind ?? "").toLowerCase() || null; lastDir = String(lastEv.direction ?? lastEv.bias ?? "").toLowerCase() || null;
      if (!lastDir) { if (lastKind?.includes("bullish") || lastKind?.includes("up")) lastDir = "bullish"; else if (lastKind?.includes("bearish") || lastKind?.includes("down")) lastDir = "bearish"; }
    }
    if (lastDir) { if ((direction === "long" && lastDir === "bullish") || (direction === "short" && lastDir === "bearish")) { aligned = true; delta = 0; reason += ` · last ${lastKind} ${lastDir} ✓`; } else { aligned = false; delta = -1; reason += ` · last ${lastKind} ${lastDir} ✗ opposes`; } }
    else if (recent.length === 0) { delta = -1; reason += " · no recent BOS/CHoCH"; }
    structureCheck = { trend, lastEventKind: lastKind, lastEventDir: lastDir, aligned, delta, reason };
    if (delta !== 0) adjustments.push({ label: "structure", delta, reason });
  }
  let sweepCheck = { hasSweep: false, side: null as "buy_side" | "sell_side" | null, reclaimed: false, candlesAgo: null as number | null, delta: 0, reason: "no sweep data" };
  const sweeps: any[] = Array.isArray(ov.liquiditySweeps) ? ov.liquiditySweeps : [];
  if (sweeps.length > 0 && candles.length > 0) {
    const lastIdx = candles.length - 1; const wantSide: "buy_side" | "sell_side" = direction === "long" ? "sell_side" : "buy_side";
    let best: any = null, bestAgo: number | null = null;
    for (const s of sweeps) {
      if (s?.side !== wantSide) continue; if (!s?.reclaimed) continue;
      const idx = Number(s?.index ?? -1); if (!Number.isFinite(idx) || idx < 0) continue;
      const ago = lastIdx - idx; if (ago < 0 || ago > SWEEP_LOOKBACK_CANDLES) continue;
      if (bestAgo == null || ago < bestAgo) { best = s; bestAgo = ago; }
    }
    if (best) { sweepCheck = { hasSweep: true, side: best.side, reclaimed: true, candlesAgo: bestAgo, delta: +1, reason: `reclaimed ${best.side} sweep ${bestAgo} candles ago ✓` }; adjustments.push({ label: "liquiditySweep", delta: +1, reason: sweepCheck.reason }); }
    else { sweepCheck.delta = -1; sweepCheck.reason = `no recent reclaimed ${wantSide} sweep`; adjustments.push({ label: "liquiditySweep", delta: -1, reason: sweepCheck.reason }); }
  }
  let proxyCheck = { net: 0, aligned: true, delta: 0, reason: "no candles" };
  if (candles.length >= ORDER_FLOW_CANDLES) {
    const slice = candles.slice(-ORDER_FLOW_CANDLES); let net = 0;
    for (const c of slice) { const range = c.high - c.low; if (range > 0) { const vol = Number(c.volume ?? 0) || 1; net += ((c.close - c.open) / range) * vol; } }
    const aligned = (direction === "long" && net >= 0) || (direction === "short" && net <= 0);
    const delta = aligned ? 0 : -1; const reason = `net delta=${net.toFixed(2)} over last ${ORDER_FLOW_CANDLES} candles ${aligned ? "✓" : "✗ opposes"}`;
    proxyCheck = { net, aligned, delta, reason }; if (delta !== 0) adjustments.push({ label: "proxyOrderFlow", delta, reason });
  }
  let vpFlowCheck = { buyVol: 0, sellVol: 0, aligned: true, delta: 0, reason: "no VP bins" };
  const bins: any[] = Array.isArray(ov?.volumeProfile?.bins) ? ov.volumeProfile.bins : [];
  if (bins.length > 0) {
    let nearestBin: any = null, bestDist = Number.POSITIVE_INFINITY;
    for (const b of bins) { const p = Number(b?.price); if (!Number.isFinite(p)) continue; const d = Math.abs(p - entry); if (d < bestDist) { bestDist = d; nearestBin = b; } }
    if (nearestBin) {
      const buyVol = Number(nearestBin.buyVolume ?? 0), sellVol = Number(nearestBin.sellVolume ?? 0);
      const aligned = (direction === "long" && buyVol >= sellVol) || (direction === "short" && sellVol >= buyVol);
      const delta = aligned ? 0 : -1; const reason = `bin@${roundToPair(spec, Number(nearestBin.price))} buy=${buyVol.toFixed(1)} sell=${sellVol.toFixed(1)} ${aligned ? "✓" : "✗ opposes"}`;
      vpFlowCheck = { buyVol, sellVol, aligned, delta, reason }; if (delta !== 0) adjustments.push({ label: "vpOrderFlow", delta, reason });
    }
  }
  return { premiumDiscount: pd, structure: structureCheck, liquiditySweep: sweepCheck, proxyOrderFlow: proxyCheck, vpOrderFlow: vpFlowCheck, allAdjustments: adjustments };
}

function pickSniperLevel(args: { candidates: CandidateLevel[]; currentPrice: number; currentAtr: number; m15Atr: number; bias: "bullish" | "bearish" }): { picked: CandidateLevel; mode: "sniper" | "nearest" | "counter-stop-fallback" | "hard-fallback" } {
  const { candidates, currentPrice, currentAtr, m15Atr, bias } = args;
  const maxDist = m15Atr > 0 ? Math.min(currentAtr * SNIPER_MAX_ATR_MULT, m15Atr * SNIPER_MAX_ATR_MULT) : currentAtr * SNIPER_MAX_ATR_MULT;
  const hardCap = currentAtr * SNIPER_HARD_ATR_MULT;
  const biasSide: "buy" | "sell" = bias === "bullish" ? "buy" : "sell";
  const sorter = (a: CandidateLevel, b: CandidateLevel) => {
    const at = candidateTier(a, currentAtr, currentPrice); const bt = candidateTier(b, currentAtr, currentPrice);
    if (at !== bt) return at - bt;
    const vpRank = (x: CandidateLevel) => {
      let r = 0;
      if (x.vpKind === "val" || x.vpKind === "vah") r += 3;
      if (x.vpKind === "poc") r += 2;
      if ([...x.concepts].some((t) => t === "mtf_m15_vp")) r += 2;
      if ([...x.concepts].some((t) => t === "vp")) r += 1;
      if (isLiquidityCandidate(x, currentAtr, currentPrice)) r += 4;
      return r;
    };
    const vr = vpRank(b) - vpRank(a); if (vr !== 0) return vr;
    if (b.score !== a.score) return b.score - a.score;
    return Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice);
  };
  const biasInRange = candidates.filter((c) => c.side === biasSide && Math.abs(c.price - currentPrice) <= maxDist);
  if (biasInRange.length) return { picked: biasInRange.slice().sort(sorter)[0], mode: "sniper" };
  const biasAnywhere = candidates.filter((c) => c.side === biasSide);
  if (biasAnywhere.length) {
    const sorted = biasAnywhere.slice().sort((a, b) => { const d = Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice); if (Math.abs(d) > 1e-9) return d; return b.score - a.score; });
    const nearest = sorted[0]; if (Math.abs(nearest.price - currentPrice) <= hardCap) return { picked: nearest, mode: "nearest" };
  }
  const counterSide = candidates.filter((c) => c.side !== biasSide);
  if (counterSide.length) return { picked: counterSide.slice().sort(sorter)[0], mode: "counter-stop-fallback" };
  const fallback: CandidateLevel = { price: currentPrice, side: biasSide, concepts: new Set<ConceptTag>(), sources: ["market-anchored fallback (zero candidates)"], score: 0, freshnessPenalty: 0, zone: null, liquiditySide: null, sniperWedge: null, vpKind: null };
  return { picked: fallback, mode: "hard-fallback" };
}

// ===== TP TARGETS WITH EXPLICIT TF TAG ===================================
type TpTimeframe = "M5" | "M15" | "H1" | "H4" | "TF";
interface TpTarget { price: number; label: string; source: string; tf: TpTimeframe; }

function collectUnmitigatedTargets(args: { input: InstitutionalSignalInput; candles: Candle[]; side: "buy" | "sell"; entry: number; spec: PairSpec }): TpTarget[] {
  const { input, candles, side, entry, spec } = args;
  const out: TpTarget[] = [];
  const ov: any = input.overlays ?? {};
  const m15: any = input.m15Overlays ?? input.mtf ?? {};
  const m5: any = input.m5Overlays ?? {};
  const inDir = (price: number) => (side === "buy" ? price > entry + 1e-9 : price < entry - 1e-9);
  const push = (price: number, label: string, source: string, tf: TpTimeframe) => {
    if (!Number.isFinite(price) || !inDir(price)) return;
    out.push({ price, label, source, tf });
  };

  const tfLiq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  for (const l of tfLiq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const t = l?.type === "buy_side" ? "buy-side" : l?.type === "sell_side" ? "sell-side" : "?";
    push(p, `TF Liquidity ${t}`, "liquidityZones", "TF");
  }
  const m15Liq: any[] = [
    ...(Array.isArray(m15.liquidityZones) ? m15.liquidityZones : []),
    ...(Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : []),
  ];
  for (const l of m15Liq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const t = l?.type === "buy_side" ? "buy-side" : l?.type === "sell_side" ? "sell-side" : "?";
    push(p, `M15 Liquidity ${t}`, "m15LiquidityZones", "M15");
  }
  const m5Liq: any[] = Array.isArray(m5.liquidityZones) ? m5.liquidityZones : [];
  for (const l of m5Liq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const t = l?.type === "buy_side" ? "buy-side" : l?.type === "sell_side" ? "sell-side" : "?";
    push(p, `M5 Liquidity ${t}`, "m5LiquidityZones", "M5");
  }

  const pushSdArr = (arr: any[], tf: TpTimeframe, src: string) => {
    for (const z of arr) {
      const top = Number(z?.top), bot = Number(z?.bottom), formedAt = Number(z?.formedAt ?? z?.time ?? 0);
      const type = z?.type === "supply" ? "supply" : "demand";
      if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
      if (isZoneMitigated({ type, top, bottom: bot, formedAt }, candles, false)) continue;
      push(top, `${tf} S&D ${type} top`, src, tf);
      push(bot, `${tf} S&D ${type} bottom`, src, tf);
    }
  };
  pushSdArr(Array.isArray(ov.sdZones) ? ov.sdZones : [], "TF", "sdZones");
  pushSdArr(Array.isArray(m15.sdZones) ? m15.sdZones : [], "M15", "m15SdZones");
  pushSdArr(Array.isArray(m5.sdZones) ? m5.sdZones : [], "M5", "m5SdZones");

  const pushSmcArr = (arr: any[], tf: TpTimeframe, src: string) => {
    for (const z of arr) {
      const top = Number(z?.top), bot = Number(z?.bottom), formedAt = Number(z?.formedAt ?? z?.time ?? 0);
      const type = z?.type === "supply" ? "supply" : "demand";
      if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
      if (isZoneMitigated({ type, top, bottom: bot, formedAt }, candles, false)) continue;
      push(top, `${tf} SMC-SD ${type} top`, src, tf);
      push(bot, `${tf} SMC-SD ${type} bottom`, src, tf);
    }
  };
  pushSmcArr(Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [], "TF", "smcSupplyDemand");
  pushSmcArr(Array.isArray(m15.smcSupplyDemand) ? m15.smcSupplyDemand : [], "M15", "m15SmcSupplyDemand");
  pushSmcArr(Array.isArray(m5.smcSupplyDemand) ? m5.smcSupplyDemand : [], "M5", "m5SmcSupplyDemand");

  const pushFvgArr = (arr: any[], tf: TpTimeframe, src: string) => {
    for (const f of arr) {
      const top = Number(f?.top), bot = Number(f?.bottom), idx = Number(f?.index ?? 0);
      if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
      if (isFvgFilled({ top, bottom: bot, index: idx }, candles)) continue;
      push(top, `${tf} FVG ${f?.type ?? "?"} top`, src, tf);
      push(bot, `${tf} FVG ${f?.type ?? "?"} bottom`, src, tf);
    }
  };
  pushFvgArr(Array.isArray(ov.fvgs) ? ov.fvgs : [], "TF", "fvgs");
  pushFvgArr(Array.isArray(m15.fvgs) ? m15.fvgs : [], "M15", "m15Fvgs");
  pushFvgArr(Array.isArray(m5.fvgs) ? m5.fvgs : [], "M5", "m5Fvgs");
  pushFvgArr(Array.isArray(input.mtf?.internalFvgs) ? input.mtf!.internalFvgs! : [], "M15", "internalFvgs");
  pushFvgArr(Array.isArray(input.mtf?.swingFvgs) ? input.mtf!.swingFvgs! : [], "H1", "swingFvgs");

  const vps: { vp: any; tf: TpTimeframe; src: string }[] = [
    { vp: ov.volumeProfile, tf: "TF", src: "vpTF" },
    { vp: m15.volumeProfile, tf: "M15", src: "vpM15" },
  ];
  for (const { vp, tf, src } of vps) {
    if (!vp) continue;
    if (Number.isFinite(Number(vp?.vah))) push(Number(vp.vah), `${tf} VP VAH`, src, tf);
    if (Number.isFinite(Number(vp?.poc))) push(Number(vp.poc), `${tf} VP POC`, src, tf);
    if (Number.isFinite(Number(vp?.val))) push(Number(vp.val), `${tf} VP VAL`, src, tf);
  }

  const swingSources: [string, any, TpTimeframe][] = [
    ["H1", input.mtf?.h1Structure, "H1"],
    ["H4", input.mtf?.h4Structure, "H4"],
  ];
  for (const [label, struct, tf] of swingSources) {
    if (!struct) continue;
    const hi = struct.lastSwingHigh, lo = struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price))) push(Number(hi.price), `${label} swing high`, `mtf.${label.toLowerCase()}`, tf);
    if (lo && Number.isFinite(Number(lo.price))) push(Number(lo.price), `${label} swing low`, `mtf.${label.toLowerCase()}`, tf);
    const events: any[] = Array.isArray(struct.events) ? struct.events : [];
    for (const ev of events.slice(-3)) {
      const lvl = Number(ev?.level); if (!Number.isFinite(lvl)) continue;
      push(lvl, `${label} event ${ev?.kind ?? "?"}`, `mtf.${label.toLowerCase()}`, tf);
    }
  }

  const m15Struct: any = input.mtf?.m15Structure;
  if (m15Struct) {
    const hi = m15Struct.lastSwingHigh, lo = m15Struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price))) push(Number(hi.price), `M15 swing high`, "mtf.m15Structure", "M15");
    if (lo && Number.isFinite(Number(lo.price))) push(Number(lo.price), `M15 swing low`, "mtf.m15Structure", "M15");
    const events: any[] = Array.isArray(m15Struct.events) ? m15Struct.events : [];
    for (const ev of events.slice(-3)) {
      const lvl = Number(ev?.level); if (!Number.isFinite(lvl)) continue;
      push(lvl, `M15 event ${ev?.kind ?? "?"}`, "mtf.m15Structure", "M15");
    }
  }

  const m5Struct: any = (m5 as any).structure;
  if (m5Struct) {
    const hi = m5Struct.lastSwingHigh, lo = m5Struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price))) push(Number(hi.price), `M5 swing high`, "m5Structure", "M5");
    if (lo && Number.isFinite(Number(lo.price))) push(Number(lo.price), `M5 swing low`, "m5Structure", "M5");
  }

  const tolerance = Math.max((entry || 1) * 0.00005, (entry || 1) * 0.0001);
  const sorted = out.slice().sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  const deduped: TpTarget[] = [];
  for (const t of sorted) {
    const dup = deduped.find((d) => Math.abs(d.price - t.price) <= tolerance);
    if (!dup) deduped.push(t);
  }
  return deduped.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
}

interface TpLadder { tp1: number; tp2: number; tp3: number; tp4: number; tp1Source: string; tp2Source: string; tp3Source: string; }

// ===== STRUCTURAL TP LADDER ===============================================
function buildTpLadder(args: {
  input: InstitutionalSignalInput;
  candles: Candle[];
  side: "buy" | "sell";
  entry: number;
  risk: number;
  spec: PairSpec;
  preferStructural?: boolean;
  profile: SymbolVolProfile;
}): TpLadder {
  const { input, candles, side, entry, risk, spec } = args;
  const dirSign = side === "buy" ? 1 : -1;
  const isLong = side === "buy";
  const minGap = Math.max(risk * 0.25, entry * 0.00002);

  const structural = collectUnmitigatedTargets({ input, candles, side, entry, spec });
  const inDir = (p: number) => (isLong ? p > entry + minGap : p < entry - minGap);
  const beyond = (p: number, ref: number) => (isLong ? p > ref + minGap : p < ref - minGap);
  const dist = (p: number) => Math.abs(p - entry);

  const tp1Pool = structural
    .filter((t) => inDir(t.price) && (t.tf === "M5" || t.tf === "M15"))
    .sort((a, b) => dist(a.price) - dist(b.price));
  let tp1: number | undefined;
  let tp1Source: string;
  if (tp1Pool.length) {
    tp1 = tp1Pool[0].price;
    tp1Source = `${tp1Pool[0].tf} · ${tp1Pool[0].label}`;
  } else {
    const anyStruct = structural.filter((t) => inDir(t.price)).sort((a, b) => dist(a.price) - dist(b.price))[0];
    if (anyStruct) {
      tp1 = anyStruct.price;
      tp1Source = `${anyStruct.tf} · ${anyStruct.label} (fallback: no M5/M15 structure)`;
    } else {
      tp1 = entry + dirSign * risk * FIXED_TP1_RISK_MULT;
      tp1Source = `${FIXED_TP1_RISK_MULT}× risk (fallback: no structure)`;
    }
  }

  const tp2Pool = structural
    .filter((t) => inDir(t.price) && beyond(t.price, tp1!) && t.tf === "M15")
    .sort((a, b) => dist(a.price) - dist(b.price));
  let tp2: number;
  let tp2Source: string;
  if (tp2Pool.length) {
    tp2 = tp2Pool[0].price;
    tp2Source = `M15 · ${tp2Pool[0].label}`;
  } else {
    const anyBeyond = structural
      .filter((t) => inDir(t.price) && beyond(t.price, tp1!))
      .sort((a, b) => dist(a.price) - dist(b.price))[0];
    if (anyBeyond) {
      tp2 = anyBeyond.price;
      tp2Source = `${anyBeyond.tf} · ${anyBeyond.label} (fallback: no M15 liq/swing)`;
    } else {
      tp2 = entry + dirSign * risk * FIXED_TP2_RISK_MULT;
      tp2Source = `${FIXED_TP2_RISK_MULT}× risk (fallback)`;
    }
  }

  const tp3Pool = structural
    .filter((t) => inDir(t.price) && beyond(t.price, tp2) && (t.tf === "H1" || t.tf === "H4"))
    .sort((a, b) => dist(a.price) - dist(b.price));
  let tp3: number;
  let tp3Source: string;
  if (tp3Pool.length) {
    tp3 = tp3Pool[0].price;
    tp3Source = `${tp3Pool[0].tf} · ${tp3Pool[0].label}`;
  } else {
    const anyBeyond = structural
      .filter((t) => inDir(t.price) && beyond(t.price, tp2))
      .sort((a, b) => dist(a.price) - dist(b.price))[0];
    if (anyBeyond) {
      tp3 = anyBeyond.price;
      tp3Source = `${anyBeyond.tf} · ${anyBeyond.label} (fallback: no H1 liq/swing)`;
    } else {
      tp3 = entry + dirSign * risk * FIXED_TP3_RISK_MULT;
      tp3Source = `${FIXED_TP3_RISK_MULT}× risk (fallback)`;
    }
  }

  const ordered = isLong ? [tp1!, tp2, tp3].sort((a, b) => a - b) : [tp1!, tp2, tp3].sort((a, b) => b - a);
  tp1 = ordered[0]; tp2 = ordered[1]; tp3 = ordered[2];
  const tp4 = tp3;

  return {
    tp1: roundToPair(spec, tp1),
    tp2: roundToPair(spec, tp2),
    tp3: roundToPair(spec, tp3),
    tp4: roundToPair(spec, tp4),
    tp1Source,
    tp2Source,
    tp3Source,
  };
}

// ===== MTF LIQUIDITY ======================================================

interface MtfLiquidityPool {
  price: number;
  side: "buy_side" | "sell_side";
  tf: "M5" | "M15" | "H1" | "H4" | "TF";
  source: string;
}

function collectAllTimeframeLiquidity(args: { input: InstitutionalSignalInput; currentPrice: number; }): MtfLiquidityPool[] {
  const { input, currentPrice } = args;
  const out: MtfLiquidityPool[] = [];
  const pushPool = (price: number, side: "buy_side" | "sell_side", tf: MtfLiquidityPool["tf"], source: string) => {
    if (!Number.isFinite(price) || price <= 0) return;
    out.push({ price, side, tf, source });
  };

  const ov: any = input.overlays ?? {};
  const tfLiq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  for (const l of tfLiq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const side: "buy_side" | "sell_side" | null = l?.type === "buy_side" ? "buy_side" : l?.type === "sell_side" ? "sell_side" : null;
    if (side) pushPool(p, side, "TF", `TF.Liquidity (${l?.type})`);
  }

  const m15Ov: any = input.m15Overlays ?? {};
  const m15Liq: any[] = [
    ...(Array.isArray(m15Ov.liquidityZones) ? m15Ov.liquidityZones : []),
    ...(Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : []),
  ];
  for (const l of m15Liq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const side: "buy_side" | "sell_side" | null = l?.type === "buy_side" ? "buy_side" : l?.type === "sell_side" ? "sell_side" : null;
    if (side) pushPool(p, side, "M15", `M15.Liquidity (${l?.type})`);
  }

  const m5Ov: any = input.m5Overlays ?? {};
  const m5Liq: any[] = Array.isArray(m5Ov.liquidityZones) ? m5Ov.liquidityZones : [];
  for (const l of m5Liq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const side: "buy_side" | "sell_side" | null = l?.type === "buy_side" ? "buy_side" : l?.type === "sell_side" ? "sell_side" : null;
    if (side) pushPool(p, side, "M5", `M5.Liquidity (${l?.type})`);
  }

  const h1Struct: any = input.mtf?.h1Structure;
  if (h1Struct) {
    const hi = h1Struct.lastSwingHigh, lo = h1Struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price)) && Number(hi.price) > currentPrice) pushPool(Number(hi.price), "buy_side", "H1", "H1 lastSwingHigh");
    if (lo && Number.isFinite(Number(lo.price)) && Number(lo.price) < currentPrice) pushPool(Number(lo.price), "sell_side", "H1", "H1 lastSwingLow");
    const events: any[] = Array.isArray(h1Struct.events) ? h1Struct.events : [];
    for (const ev of events.slice(-5)) {
      const lvl = Number(ev?.level); if (!Number.isFinite(lvl)) continue;
      if (lvl > currentPrice) pushPool(lvl, "buy_side", "H1", `H1 event ${ev?.kind ?? "?"}`);
      else if (lvl < currentPrice) pushPool(lvl, "sell_side", "H1", `H1 event ${ev?.kind ?? "?"}`);
    }
  }

  const h4Struct: any = input.mtf?.h4Structure;
  if (h4Struct) {
    const hi = h4Struct.lastSwingHigh, lo = h4Struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price)) && Number(hi.price) > currentPrice) pushPool(Number(hi.price), "buy_side", "H4", "H4 lastSwingHigh");
    if (lo && Number.isFinite(Number(lo.price)) && Number(lo.price) < currentPrice) pushPool(Number(lo.price), "sell_side", "H4", "H4 lastSwingLow");
    const events: any[] = Array.isArray(h4Struct.events) ? h4Struct.events : [];
    for (const ev of events.slice(-5)) {
      const lvl = Number(ev?.level); if (!Number.isFinite(lvl)) continue;
      if (lvl > currentPrice) pushPool(lvl, "buy_side", "H4", `H4 event ${ev?.kind ?? "?"}`);
      else if (lvl < currentPrice) pushPool(lvl, "sell_side", "H4", `H4 event ${ev?.kind ?? "?"}`);
    }
  }

  return out;
}

// ===== SNIPER GATE — SWEEP → RECLAIM → DISPLACEMENT → MSS =================

interface SniperGateResult {
  sweepDetected: boolean;
  sweepSide: "buy_side" | "sell_side" | null;
  sweepPrice: number | null;
  reclaimed: boolean;
  displacementDetected: boolean;
  displacementDirection: "bullish" | "bearish" | null;
  displacementAtrRatio: number;
  structureShifted: boolean;
  structureShiftDirection: "bullish" | "bearish" | null;
  structureBrokenLevel: number | null;
  confirmed: boolean;
}

function runSniperGate(candles: Candle[], atrTf: number, direction: "long" | "short"): SniperGateResult {
  const empty: SniperGateResult = {
    sweepDetected: false, sweepSide: null, sweepPrice: null, reclaimed: false,
    displacementDetected: false, displacementDirection: null, displacementAtrRatio: 0,
    structureShifted: false, structureShiftDirection: null, structureBrokenLevel: null,
    confirmed: false,
  };
  if (candles.length < SNIPER_SWEEP_LOOKBACK + 3 || atrTf <= 0) return empty;

  const lookback = SNIPER_SWEEP_LOOKBACK;
  const slice = candles.slice(-(lookback + 2), -1);
  let swingHigh = -Infinity, swingLow = Infinity;
  for (let i = 2; i < slice.length - 2; i++) {
    const c = slice[i];
    if (c.high >= slice[i - 1].high && c.high >= slice[i + 1].high && c.high >= slice[i - 2].high && c.high >= slice[i + 2].high) {
      if (c.high > swingHigh) swingHigh = c.high;
    }
    if (c.low <= slice[i - 1].low && c.low <= slice[i + 1].low && c.low <= slice[i - 2].low && c.low <= slice[i + 2].low) {
      if (c.low < swingLow) swingLow = c.low;
    }
  }
  const prev = candles[candles.length - 2];
  const last = candles[candles.length - 1];

  let sweepDetected = false;
  let sweepSide: "buy_side" | "sell_side" | null = null;
  let sweepPrice: number | null = null;
  let reclaimed = false;

  if (Number.isFinite(swingHigh) && prev.high > swingHigh && prev.close < swingHigh) {
    sweepDetected = true; sweepSide = "buy_side"; sweepPrice = prev.high; reclaimed = true;
  }
  if (Number.isFinite(swingLow) && prev.low < swingLow && prev.close > swingLow) {
    sweepDetected = true; sweepSide = "sell_side"; sweepPrice = prev.low; reclaimed = true;
  }

  const body = Math.abs(last.close - last.open);
  const ratio = body / atrTf;
  const displacementDetected = ratio >= SNIPER_DISPLACEMENT_MIN_ATR;
  const displacementDirection: "bullish" | "bearish" | null = displacementDetected ? (last.close > last.open ? "bullish" : "bearish") : null;

  let structureShifted = false;
  let structureShiftDirection: "bullish" | "bearish" | null = null;
  let structureBrokenLevel: number | null = null;
  if (sweepDetected && sweepSide) {
    const recent = candles.slice(-SNIPER_STRUCTURE_LOOKBACK);
    if (sweepSide === "sell_side") {
      let recentHigh = -Infinity;
      for (let i = 0; i < recent.length - 1; i++) if (recent[i].high > recentHigh) recentHigh = recent[i].high;
      if (last.close > recentHigh) { structureShifted = true; structureShiftDirection = "bullish"; structureBrokenLevel = recentHigh; }
    } else if (sweepSide === "buy_side") {
      let recentLow = Infinity;
      for (let i = 0; i < recent.length - 1; i++) if (recent[i].low < recentLow) recentLow = recent[i].low;
      if (last.close < recentLow) { structureShifted = true; structureShiftDirection = "bearish"; structureBrokenLevel = recentLow; }
    }
  }

  const directionOK =
    (direction === "long" && sweepSide === "sell_side" && displacementDirection === "bullish" && structureShiftDirection === "bullish") ||
    (direction === "short" && sweepSide === "buy_side" && displacementDirection === "bearish" && structureShiftDirection === "bearish");

  const confirmed = sweepDetected && reclaimed && displacementDetected && structureShifted && directionOK;

  return {
    sweepDetected, sweepSide, sweepPrice, reclaimed,
    displacementDetected, displacementDirection, displacementAtrRatio: ratio,
    structureShifted, structureShiftDirection, structureBrokenLevel,
    confirmed,
  };
}

// ===== STRUCTURAL INVALIDATION SL ========================================
// 1. Anchor = structural invalidation edge (supply top / demand bottom = yellow line)
// 2. M15/H1 context validates the anchor (pulls to deeper opposing HTF swing if needed)
// 3. M5 refinement tightens SL to just beyond the nearest M5 swing wick past the edge
// 4. Per-pair ATR buffer applied on top; min/max stop caps enforced

interface ProSlResult {
  sl: number;
  basis: string;
  levelsUsed: { label: string; price: number; used: boolean; reason: string }[];
  capped: "exact" | "maxStop cap applied" | "minStop floor applied";
}

function computeProfessionalSl(args: {
  direction: "long" | "short";
  entry: number;
  atrTf: number;
  candidate: CandidateLevel;
  overlays: any;
  candles: Candle[];
  spec: PairSpec;
  mtfLiquidity?: MtfLiquidityPool[];
  profile: SymbolVolProfile;
  input?: InstitutionalSignalInput;
}): ProSlResult {
  const { direction, entry, atrTf, candidate, spec, profile, input } = args;
  const minStop = atrTf * profile.minStopAtr;
  const maxStop = atrTf * profile.maxStopAtr;
  const isLong = direction === "long";
  const entryR = roundToPair(spec, entry);
  const slBuffer = atrTf * profile.slBufferAtr;

  // --- Step 1: resolve the structural invalidation anchor ---
  let anchor: number | null = null;
  let anchorBasis = "";
  let anchorLabel = "";

  if (candidate.zone) {
    const z = candidate.zone;
    // Entry is at the near edge (yellow line) → SL anchor is the OPPOSITE edge of the zone
    // (the far side of the green box), plus the per-pair ATR buffer.
    anchor = isLong ? z.bottom : z.top;
    anchorBasis = `zone-${isLong ? "bottom" : "top"}`;
    anchorLabel = `${candidate.zone.source} ${isLong ? "bottom" : "top"}`;
  } else if (isSniperCandidate(candidate) && candidate.sniperWedge) {
    const w = candidate.sniperWedge;
    anchor = isLong ? w.wedgeLow : w.wedgeHigh;
    anchorBasis = "sniper-wedge";
    anchorLabel = `wedge ${isLong ? "low" : "high"}`;
  } else if (isLiquidityCandidate(candidate, atrTf, entry)) {
    // Sweep-anticipation: invalidation is the pool itself — a wick beyond the pool
    // means the sweep ran further than expected. SL sits slBufferAtr beyond the pool.
    anchor = candidate.price;
    anchorBasis = candidate.liquiditySide === "sell_side" ? "liq-sell-side" : "liq-buy-side";
    anchorLabel = `liquidity pool`;
  } else {
    const h1Struct: any = input?.mtf?.h1Structure;
    const m15Struct: any = input?.mtf?.m15Structure;
    const swingCandidates: { price: number; label: string }[] = [];
    if (h1Struct) {
      const lo = Number(h1Struct.lastSwingLow?.price), hi = Number(h1Struct.lastSwingHigh?.price);
      if (isLong && Number.isFinite(lo) && lo < entry) swingCandidates.push({ price: lo, label: "H1 swing low" });
      if (!isLong && Number.isFinite(hi) && hi > entry) swingCandidates.push({ price: hi, label: "H1 swing high" });
    }
    if (m15Struct) {
      const lo = Number(m15Struct.lastSwingLow?.price), hi = Number(m15Struct.lastSwingHigh?.price);
      if (isLong && Number.isFinite(lo) && lo < entry) swingCandidates.push({ price: lo, label: "M15 swing low" });
      if (!isLong && Number.isFinite(hi) && hi > entry) swingCandidates.push({ price: hi, label: "M15 swing high" });
    }
    if (swingCandidates.length) {
      swingCandidates.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
      anchor = swingCandidates[0].price;
      anchorBasis = "htf-swing";
      anchorLabel = swingCandidates[0].label;
    } else {
      anchor = isLong ? candidate.price - atrTf : candidate.price + atrTf;
      anchorBasis = "candidate-price-fallback";
      anchorLabel = "candidate price ± 1×ATR";
    }
  }

  // --- Step 2: M15/H1 context validation ---
  const contextLevels: { label: string; price: number; used: boolean; reason: string }[] = [];
  const m15Struct: any = input?.mtf?.m15Structure;
  const h1Struct: any = input?.mtf?.h1Structure;
  if (isLong) {
    const opposingLows: { price: number; label: string }[] = [];
    const m15Low = Number(m15Struct?.lastSwingLow?.price);
    const h1Low = Number(h1Struct?.lastSwingLow?.price);
    if (Number.isFinite(m15Low) && m15Low < entry) opposingLows.push({ price: m15Low, label: "M15 swing low" });
    if (Number.isFinite(h1Low) && h1Low < entry) opposingLows.push({ price: h1Low, label: "H1 swing low" });
    for (const o of opposingLows) {
      if (o.price < anchor!) {
        contextLevels.push({ label: o.label, price: o.price, used: true, reason: `M15/H1 context: ${o.label} @ ${roundToPair(spec, o.price)} is deeper than anchor, pulled SL to it` });
        anchor = o.price;
        anchorBasis = `htf-context-${o.label.replace(/\s/g, "-")}`;
        anchorLabel = o.label;
      }
    }
  } else {
    const opposingHighs: { price: number; label: string }[] = [];
    const m15High = Number(m15Struct?.lastSwingHigh?.price);
    const h1High = Number(h1Struct?.lastSwingHigh?.price);
    if (Number.isFinite(m15High) && m15High > entry) opposingHighs.push({ price: m15High, label: "M15 swing high" });
    if (Number.isFinite(h1High) && h1High > entry) opposingHighs.push({ price: h1High, label: "H1 swing high" });
    for (const o of opposingHighs) {
      if (o.price > anchor!) {
        contextLevels.push({ label: o.label, price: o.price, used: true, reason: `M15/H1 context: ${o.label} @ ${roundToPair(spec, o.price)} is deeper than anchor, pulled SL to it` });
        anchor = o.price;
        anchorBasis = `htf-context-${o.label.replace(/\s/g, "-")}`;
        anchorLabel = o.label;
      }
    }
  }

  // --- Step 3: M5 refinement ---
  const m5Candles: Candle[] = input?.m5Candles ?? [];
  const refineWindow = m5Candles.length >= 8 ? m5Candles.slice(-M5_REFINE_LOOKBACK) : args.candles.slice(-M5_REFINE_LOOKBACK);
  let m5Refined = false;
  let m5RefineLevel: number | null = null;
  if (refineWindow.length >= 5) {
    if (isLong) {
      const between = refineWindow.map((c) => c.low).filter((l) => Number.isFinite(l) && l > anchor! && l < entry);
      if (between.length) {
        m5RefineLevel = Math.min(...between);
        if (m5RefineLevel > anchor! + minStop * 0.25) {
          anchor = m5RefineLevel;
          anchorBasis = "m5-refined";
          anchorLabel = `M5 swing low ${roundToPair(spec, m5RefineLevel)}`;
          m5Refined = true;
        }
      }
    } else {
      const between = refineWindow.map((c) => c.high).filter((h) => Number.isFinite(h) && h < anchor! && h > entry);
      if (between.length) {
        m5RefineLevel = Math.max(...between);
        if (m5RefineLevel < anchor! - minStop * 0.25) {
          anchor = m5RefineLevel;
          anchorBasis = "m5-refined";
          anchorLabel = `M5 swing high ${roundToPair(spec, m5RefineLevel)}`;
          m5Refined = true;
        }
      }
    }
  }

  // --- Step 4: apply per-pair ATR buffer + min/max stop caps ---
  const slRaw = isLong ? anchor! - slBuffer : anchor! + slBuffer;
  let sl = roundToPair(spec, slRaw);
  let capped: ProSlResult["capped"] = "exact";
  const dist = Math.abs(entryR - sl);
  if (dist < minStop) {
    sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop);
    capped = "minStop floor applied";
  } else if (dist > maxStop) {
    sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop);
    capped = "maxStop cap applied";
  }
  if ((isLong && sl >= entryR) || (!isLong && sl <= entryR)) {
    sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop);
    capped = "minStop floor applied";
  }

  const levelsUsed: ProSlResult["levelsUsed"] = [
    {
      label: anchorLabel || anchorBasis,
      price: roundToPair(spec, anchor!),
      used: true,
      reason: `${isLong ? "BUY" : "SELL"} ${"LIMIT/STOP"} — invalidation anchor (${anchorBasis}) ± ${profile.slBufferAtr}× ATR (${spec.cls} profile)${m5Refined ? " · M5 refined" : ""}`,
    },
    ...contextLevels,
  ];

  return {
    sl,
    basis: anchorBasis,
    levelsUsed,
    capped,
  };
}

// ===== SCALE-IN LADDER ====================================================
function buildScaleEntries(args: {
  direction: "long" | "short";
  entry: number;
  zone: { top: number; bottom: number } | null;
  spec: PairSpec;
  atrTf: number;
  vp?: { poc?: number | null; vah?: number | null; val?: number | null } | null;
}): ScaleEntry[] {
  const { direction, entry, zone, spec, vp } = args;
  const entries: ScaleEntry[] = [];
  const isLong = direction === "long";

  const poc = Number(vp?.poc);
  const vah = Number(vp?.vah);
  const val = Number(vp?.val);
  const hasPoc = Number.isFinite(poc);
  const hasVah = Number.isFinite(vah);
  const hasVal = Number.isFinite(val);

  if (hasPoc || hasVah || hasVal) {
    const primary = entry;
    const secondary = isLong
      ? (hasPoc && Math.abs(poc - primary) > 1e-9 ? poc : hasVal ? val : null)
      : (hasPoc && Math.abs(poc - primary) > 1e-9 ? poc : hasVah ? vah : null);
    const far = zone
      ? (isLong ? zone.bottom : zone.top)
      : (isLong ? (hasVal ? val : primary) : (hasVah ? vah : primary));

    const pts: Array<{ price: number; pct: number; label: string }> = [
      { price: primary, pct: 40, label: "limit-1-vp-retest" },
    ];
    if (secondary != null && Number.isFinite(secondary)) {
      if (isLong ? secondary <= primary + 1e-9 : secondary >= primary - 1e-9) {
        pts.push({ price: secondary, pct: 35, label: "limit-2-vp-poc" });
      }
    }
    if (far != null && Number.isFinite(far) && Math.abs(far - primary) > 1e-9) {
      if (isLong ? far <= primary + 1e-9 : far >= primary - 1e-9) {
        pts.push({ price: far, pct: 25, label: "limit-3-vp-or-zone-far" });
      }
    }
    const sum = pts.reduce((s, p) => s + p.pct, 0) || 100;
    for (const p of pts) {
      entries.push({ price: roundToPair(spec, p.price), allocationPct: Math.round((p.pct / sum) * 100), label: p.label });
    }
    if (entries.length) return entries;
  }

  if (!zone) {
    entries.push({ price: roundToPair(spec, entry), allocationPct: 100, label: "single-limit" });
    return entries;
  }
  const edge1 = isLong ? zone.top : zone.bottom;
  const mid = (zone.top + zone.bottom) / 2;
  const edge2 = isLong ? zone.bottom : zone.top;
  const pts2 = [
    { price: edge1, pct: 40, label: "limit-1-zone-edge" },
    { price: mid, pct: 35, label: "limit-2-zone-mid" },
    { price: edge2, pct: 25, label: "limit-3-zone-far" },
  ];
  for (const p of pts2) {
    if (isLong && p.price > entry) continue;
    if (!isLong && p.price < entry) continue;
    entries.push({ price: roundToPair(spec, p.price), allocationPct: p.pct, label: p.label });
  }
  if (!entries.length) entries.push({ price: roundToPair(spec, entry), allocationPct: 100, label: "single-limit" });
  return entries;
}

// ===== MULTI-TIMEFRAME SNIPER CASCADE SCAN ================================
function scanMtfSniperCascade(input: InstitutionalSignalInput, candles: Candle[], atrTf: number): {
  h1Sweep: boolean;
  h1Displacement: boolean;
  m15Sweep: boolean;
  m15Displacement: boolean;
  cascade: boolean;
} {
  const h1 = input.h1Candles ?? [];
  const m15 = input.m15Candles ?? [];
  const check = (arr: Candle[]) => {
    if (arr.length < 15) return { sweep: false, disp: false };
    const last = arr[arr.length - 1];
    const prev = arr[arr.length - 2];
    const highs = arr.slice(-15, -1).map((c) => c.high);
    const lows = arr.slice(-15, -1).map((c) => c.low);
    const sh = Math.max(...highs), sl = Math.min(...lows);
    const sweep = (prev.high > sh && prev.close < sh) || (prev.low < sl && prev.close > sl);
    const body = Math.abs(last.close - last.open);
    const disp = body >= atrTf * 0.6;
    return { sweep, disp };
  };
  const h1Res = check(h1);
  const m15Res = check(m15);
  return {
    h1Sweep: h1Res.sweep,
    h1Displacement: h1Res.disp,
    m15Sweep: m15Res.sweep,
    m15Displacement: m15Res.disp,
    cascade: (h1Res.sweep || m15Res.sweep) && (h1Res.disp || m15Res.disp),
  };
}

function buildSignalFromCandidate(args: { candidate: CandidateLevel; input: InstitutionalSignalInput; spec: PairSpec; atrTf: number; m15Atr: number; tfCandles: Candle[]; biasInfo: MtfBiasResult; mode: "sniper" | "nearest" | "counter-stop-fallback" | "hard-fallback"; profile: SymbolVolProfile }): TradingSignal {
  const { candidate, input, spec, atrTf, tfCandles, biasInfo, mode, profile } = args;
  const { currentPrice, pair } = input; const bias = biasInfo.bias;
  const direction: SignalDirection = bias === "bullish" ? "long" : "short";

  // Classify candidate tier
  const isLiqPick = isLiquidityCandidate(candidate, atrTf, currentPrice);
  const isSniperPick = isSniperCandidate(candidate);
  const isVpPick = isVpCandidate(candidate);
  const isZonePick = !isLiqPick && !isSniperPick && !isVpPick && candidate.zone !== null;
  const zoneBuf = profile.zoneBufferAtr;

  // Sweep-anticipation: liquidity entry sits ON the pool (LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR = 0)
  const entryBufferAtr = isVpPick ? 0.05
    : isSniperPick ? zoneBuf
    : isLiqPick ? LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR
    : isZonePick ? 0.0   // zone entry sits ON the extreme edge (yellow line)
    : ENTRY_BUFFER_ATR;
  const baseBuffer = atrTf * entryBufferAtr;

  // --- compute entry FIRST ---
  let entryRaw: number;
  const pickedZone = candidate.zone;
  const isSupplyZoneShort = pickedZone && direction === "short" && pickedZone.type === "supply";
  const isDemandZoneLong = pickedZone && direction === "long" && pickedZone.type === "demand";
  if (isZonePick && isSupplyZoneShort) {
    // SELL LIMIT at the TOP edge of the supply zone (yellow line)
    entryRaw = pickedZone.top;
  } else if (isZonePick && isDemandZoneLong) {
    // BUY LIMIT at the BOTTOM edge of the demand zone (yellow line)
    entryRaw = pickedZone.bottom;
  } else if (isLiqPick) {
    // Sweep-anticipation: limit sits exactly ON the liquidity pool
    entryRaw = candidate.price;
  } else {
    if (direction === "long") { entryRaw = candidate.price + baseBuffer; }
    else { entryRaw = candidate.price - baseBuffer; }
  }
  const entryE = roundToPair(spec, entryRaw);

  // --- decide order type from ACTUAL entry price vs market ---
  const oType = orderTypeFor(direction, entryE, currentPrice);
  const orderType: OrderType = oType.type;
  const signalLabel: SignalLabel = oType.label;
  const side: "buy" | "sell" = oType.side;

  const mtfLiquidity = collectAllTimeframeLiquidity({ input, currentPrice });
  const proSl = computeProfessionalSl({ direction, entry: entryE, atrTf, candidate, overlays: input.overlays, candles: tfCandles, spec, mtfLiquidity, profile, input });

  const stopLossE = proSl.sl; const risk = Math.abs(entryE - stopLossE);
  const ladder = buildTpLadder({ input, candles: tfCandles, side, entry: entryE, risk, spec, preferStructural: isSniperPick, profile });
  const tp1 = ladder.tp1, tp2 = ladder.tp2, tp3 = ladder.tp3, tp4 = ladder.tp4;

  const vpForScale = (input.overlays as any)?.volumeProfile ?? (input.m15Overlays as any)?.volumeProfile ?? null;
  const scaleEntries = buildScaleEntries({ direction, entry: entryE, zone: candidate.zone ? { top: candidate.zone.top, bottom: candidate.zone.bottom } : null, spec, atrTf, vp: vpForScale });

  const dirSign = direction === "long" ? 1 : -1;
  const fibData: FibonacciData = {
    swingStart: roundToPair(spec, entryE - dirSign * risk * 2), swingEnd: entryE, range: roundToPair(spec, risk * 2), direction,
    ret_0_5: roundToPair(spec, entryE - dirSign * risk * 0.5), ret_0_618: roundToPair(spec, entryE - dirSign * risk * 0.618),
    ext_1_272: tp1, ext_1_618: tp2, ext_2_0: tp2, ext_2_618: tp3, ext_4_236: tp4, tp1, tp2, tp3, tp4,
  };

  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const pipsOf = (p: number) => Math.max(1, Math.round(Math.abs(p - entryE) / spec.pipSize));
  const tp1Pips = pipsOf(tp1), tp2Pips = pipsOf(tp2), tp3Pips = pipsOf(tp3);
  const rewardPips: [number, number, number, number] = [tp1Pips, tp2Pips, tp3Pips, tp3Pips];
  const rrOf = (p: number) => `1:${(p / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rrOf(tp1Pips), rrOf(tp2Pips), rrOf(tp3Pips), rrOf(tp3Pips)];

  const session = getSession(); const sessionGood = session === "london" || session === "ny" || session === "overlap";
  const lastCandle = tfCandles[tfCandles.length - 1];
  const htfAligned = (direction === "long" && bias === "bullish") || (direction === "short" && bias === "bearish");
  const baseConfidenceValue = biasInfo.alignment === "full" ? 2 : biasInfo.alignment === "partial" ? 1 : 0;
  const baseConfidence: Confidence = valueToConfidence(baseConfidenceValue);
  const checks = runProfessionalChecks({ direction, entry: entryE, currentPrice, candles: tfCandles, overlays: input.overlays, spec });
  const adjustments: CheckAdjustment[] = [];
  if (biasInfo.alignment === "conflict") adjustments.push({ label: "mtfConflict", delta: -1, reason: `MTF alignment=conflict (${biasInfo.source})` });
  for (const adj of checks.allAdjustments) adjustments.push(adj);
  const mtfCascade = scanMtfSniperCascade(input, tfCandles, atrTf);
  if (mtfCascade.cascade) adjustments.push({ label: "mtfCascade", delta: +1, reason: `H1/M15 sweep+displacement confirmed (H1=${mtfCascade.h1Sweep}/${mtfCascade.h1Displacement}, M15=${mtfCascade.m15Sweep}/${mtfCascade.m15Displacement})` });
  let confValue = baseConfidenceValue; for (const a of adjustments) confValue += a.delta;
  confValue = Math.max(0, Math.min(2, confValue)); const finalConfidence = valueToConfidence(confValue);

  const realZone = candidate.zone;
  const signalZone: SupplyDemandZone = realZone
    ? ({ type: realZone.type, top: roundToPair(spec, realZone.top), bottom: roundToPair(spec, realZone.bottom), index: 0, formedAt: realZone.formedAt, swingHigh: realZone.top, swingLow: realZone.bottom, distanceToPrice: Math.abs((realZone.top + realZone.bottom) / 2 - currentPrice), atZone: currentPrice >= realZone.bottom && currentPrice <= realZone.top } as SupplyDemandZone)
    : ({ type: side === "buy" ? "demand" : "supply", top: roundToPair(spec, candidate.price + baseBuffer), bottom: roundToPair(spec, candidate.price - baseBuffer), index: 0, formedAt: 0, swingHigh: candidate.price + baseBuffer, swingLow: candidate.price - baseBuffer, distanceToPrice: Math.abs(candidate.price - currentPrice), atZone: Math.abs(candidate.price - currentPrice) <= baseBuffer } as SupplyDemandZone);

  const conceptList = Array.from(candidate.concepts).join(", ") || "none";
  const lowConfluenceWarning = candidate.score < 2 ? "⚠ LOW CONFLUENCE — using nearest available level" : null;
  const entryModeNote = isLiqPick
    ? `Entry mode: SWEEP-ANTICIPATION ${orderType.toUpperCase()} — limit ON the liquidity pool @ ${roundToPair(spec, candidate.price)} (${candidate.liquiditySide ?? "?"})`
    : isVpPick
      ? `Entry mode: VP RETEST ${orderType.toUpperCase()} (vpKind=${candidate.vpKind ?? "vp"} · ${entryBufferAtr}× ATR buffer — sits ON the level)`
      : isZonePick && (isSupplyZoneShort || isDemandZoneLong)
        ? `Entry mode: ZONE-EDGE ${orderType.toUpperCase()} (ON the extreme ${isSupplyZoneShort ? "TOP" : "BOTTOM"} edge of the ${pickedZone!.type} zone — the yellow line)`
        : `Entry mode: ${isSniperPick ? "SNIPER-WEDGE" : "GENERIC"} ${orderType.toUpperCase()} @ ${entryBufferAtr}× ATR from candidate`;

  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: finalConfidence,
    score: Math.min(100, 60 + Math.min(candidate.score, 6) * 10),
    scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — MTF VP SNIPER ENGINE v18.3 (Edge-Anchor Sweep: zone limit ON extreme edge / liquidity pool · Structural TP · Structural Invalidation SL · Order type from entry side)`,
      `Bias: ${bias.toUpperCase()} · alignment=${biasInfo.alignment} (${biasInfo.source})`,
      `Asset class: ${spec.cls} · vol profile: atrMult=${profile.atrMult} · minStop=${profile.minStopAtr} · maxStop=${profile.maxStopAtr} · slBuffer=${profile.slBufferAtr} · zoneBuf=${profile.zoneBufferAtr}`,
      `MTF detail: H4=${biasInfo.detail.h4} · H1=${biasInfo.detail.h1} · M15=${biasInfo.detail.m15} · M5=${biasInfo.detail.m5}`,
      `SMC alignment: swing=${biasInfo.swingAlignment ?? "n/a"} · internal=${biasInfo.internalAlignment ?? "n/a"}`,
      `Entry tier: ${isLiqPick ? "LIQUIDITY-SWEEP (tier 0)" : isVpPick ? `VP(${candidate.vpKind ?? "vp"})` : isSniperPick ? "SNIPER WEDGE" : isZonePick ? "ZONE-EDGE" : "OTHER"}`,
      entryModeNote,
      `Candidate level: ${roundToPair(spec, candidate.price)} · side=${side}${candidate.liquiditySide ? ` · liquiditySide=${candidate.liquiditySide}` : ""}`,
      `Confluence score: ${candidate.score} (capped at 6) · concepts: [${conceptList}]`,
      `Sources: ${candidate.sources.join(" | ")}`,
      `ATR(${input.timeframe}) = ${roundToPair(spec, atrTf)} · ATR% = ${(atrTf / currentPrice * 100).toFixed(3)}%`,
      `Entry = ${entryE} (buffer ${entryBufferAtr}× ATR = ${roundToPair(spec, baseBuffer)}) · ${orderType.toUpperCase()} (entry ${entryE < currentPrice ? "below" : "above"} currentPrice ${roundToPair(spec, currentPrice)})`,
      `SL = ${stopLossE} · basis=${proSl.basis} · ${proSl.capped}`,
      `SL anchor: ${proSl.levelsUsed.filter((l) => l.used).map((l) => `${l.label}@${l.price}`).join(" | ") || "zone-edge"}`,
      `Scale entries: ${scaleEntries.map((e) => `${e.price}@${e.allocationPct}%`).join(" | ")}`,
      `TP1 = ${tp1} [${ladder.tp1Source}]`,
      `TP2 = ${tp2} [${ladder.tp2Source}]`,
      `TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
      `Sniper-gate confirmation: ${REQUIRE_SNIPER_GATE_CONFIRMATION ? "REQUIRED (confirmed before emit)" : "OFF (anticipatory entry)"}`,
      `Professional checks:`,
      ...adjustments.map((a) => `  · ${a.label} ${a.delta > 0 ? "+" : ""}${a.delta} — ${a.reason}`),
      `Confidence: ${baseConfidence} → ${finalConfidence}`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: signalZone, fibonacci: fibData, setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-mtf-atr-bias-locked-v18.3-edge-anchor-sweep",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias,
      biasSource: biasInfo.source, directionLock: `bias ${bias} → ${direction}`,
      mtfAlignment: biasInfo.alignment, mtfDetail: biasInfo.detail,
      swingAlignment: biasInfo.swingAlignment ?? "n/a", internalAlignment: biasInfo.internalAlignment ?? "n/a",
      pickMode: mode, entryTier: isLiqPick ? "liquidity-sweep-tier0" : isVpPick ? `vp-${candidate.vpKind ?? "vp"}` : isSniperPick ? "sniper-wedge" : isZonePick ? "zone-edge" : "other",
      entryMode: isLiqPick ? "sweep-anticipation-on-pool" : isVpPick ? "vp-retest-on-level" : isZonePick && (isSupplyZoneShort || isDemandZoneLong) ? "zone-extreme-edge" : "buffer-away-limit",
      vpKind: candidate.vpKind ?? null,
      entryBufferAtr, candidateLevel: roundToPair(spec, candidate.price),
      candidateDistance: roundToPair(spec, Math.abs(candidate.price - currentPrice)),
      candidateDistanceAtr: Number((Math.abs(candidate.price - currentPrice) / (atrTf || 1)).toFixed(3)),
      liquiditySide: candidate.liquiditySide ?? null,
      sweepAnticipation: isLiqPick || (isZonePick && (isSupplyZoneShort || isDemandZoneLong)),
      sniperGateRequired: REQUIRE_SNIPER_GATE_CONFIRMATION,
      liquiditySweepEntryBufferAtr: LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR,
      sniperWedge: candidate.sniperWedge ? { type: candidate.sniperWedge.type, direction: candidate.sniperWedge.direction, breakoutLevel: roundToPair(spec, candidate.sniperWedge.breakoutLevel), wedgeLow: roundToPair(spec, candidate.sniperWedge.wedgeLow), wedgeHigh: roundToPair(spec, candidate.sniperWedge.wedgeHigh), trendlineSwept: candidate.sniperWedge.trendlineSwept, failedStructure: candidate.sniperWedge.failedStructure } : null,
      confluenceScore: candidate.score, concepts: Array.from(candidate.concepts), sources: candidate.sources,
      assetClass: spec.cls, pipSize: spec.pipSize, decimals: spec.decimals,
      volProfile: { atrMult: profile.atrMult, minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr, tpLadder: profile.tpLadder, zoneBufferAtr: profile.zoneBufferAtr, slWickBufferAtr: profile.slWickBufferAtr, mtfLiquidityBufferAtr: profile.mtfLiquidityBufferAtr, slBufferAtr: profile.slBufferAtr },
      currentAtr: roundToPair(spec, atrTf), m15Atr: roundToPair(spec, args.m15Atr),
      atrPct: Number((atrTf / currentPrice * 100).toFixed(3)),
      entryBufferAtrConst: ENTRY_BUFFER_ATR, zoneEntryBufferAtr: zoneBuf, liquidityEntryBufferAtr: LIQUIDITY_ENTRY_BUFFER_ATR, sweepEntryBufferAtr: LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR, vpEntryBufferAtr: 0.05,
      slExtraAtr: SL_EXTRA_ATR, minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr,
      slBufferAtr: profile.slBufferAtr,
      swingWickLookback: SWING_WICK_LOOKBACK, slWickBufferAtr: profile.slWickBufferAtr,
      mtfLiquidityPoolCount: mtfLiquidity.length,
      baseBuffer: roundToPair(spec, baseBuffer),
      slBasis: proSl.basis, slCapped: proSl.capped, slExact: stopLossE, slLevelsUsed: proSl.levelsUsed,
      slZoneSource: realZone?.source ?? null, slZoneTop: realZone ? roundToPair(spec, realZone.top) : null, slZoneBottom: realZone ? roundToPair(spec, realZone.bottom) : null,
      slAnchor: { mode: proSl.basis, zoneTop: realZone ? roundToPair(spec, realZone.top) : null, zoneBottom: realZone ? roundToPair(spec, realZone.bottom) : null, bufferAtr: profile.slBufferAtr },
      scaleEntries,
      mtfCascade,
      tpMethod: "structural-m5m15 → m15-liq-swing → h1-liq-swing",
      tp1Source: ladder.tp1Source, tp2Source: ladder.tp2Source, tp3Source: ladder.tp3Source,
      tpMultiplier: FIXED_TP1_RISK_MULT,
      tpMultiples: [FIXED_TP1_RISK_MULT, FIXED_TP2_RISK_MULT, FIXED_TP3_RISK_MULT, FIXED_TP3_RISK_MULT],
      tp1UpperBound: TP1_RISK_UPPER_BOUND, sniperMinRR: SNIPER_MIN_RR,
      currentPrice: roundToPair(spec, currentPrice),
      h1Trend: input.mtf?.h1Structure?.trend ?? "n/a", h4Trend: input.mtf?.h4Structure?.trend ?? "n/a",
      htfAligned, htfCounterTrend: !htfAligned, lowConfluence: candidate.score < 2,
      professionalChecks: checks,
      confidenceBreakdown: { start: baseConfidence, startValue: baseConfidenceValue, baseSource: `mtfAlignment=${biasInfo.alignment} → ${baseConfidence}`, adjustments, finalValue: confValue, final: finalConfidence },
    },
  };
}

// ===== PREVIOUS SIGNAL LOCK ================================================
function isLockStillValid(lock: PreviousSignalLock | null, currentBias: "bullish" | "bearish", currentPrice: number): boolean {
  if (!lock) return false;
  if (lock.bias !== currentBias) return false;
  const ageMs = Date.now() - lock.lockedAt;
  if (ageMs > 60 * 60 * 1000) return false;
  if (lock.direction === "long" && currentPrice <= lock.sl) return false;
  if (lock.direction === "short" && currentPrice >= lock.sl) return false;
  return true;
}

function buildLockedSignal(args: { lock: PreviousSignalLock; input: InstitutionalSignalInput; spec: PairSpec; atrTf: number; m15Atr: number; tfCandles: Candle[]; biasInfo: MtfBiasResult; profile: SymbolVolProfile }): TradingSignal {
  const { lock, input, spec, atrTf, m15Atr, tfCandles, biasInfo, profile } = args;
  const { currentPrice, pair } = input;
  const direction = lock.direction;
  const entryE = roundToPair(spec, lock.entry);
  const stopLossE = roundToPair(spec, lock.sl);

  const oType = orderTypeFor(direction, entryE, currentPrice);
  const orderType: OrderType = oType.type;
  const signalLabel: SignalLabel = oType.label;
  const side: "buy" | "sell" = oType.side;

  const tp1 = roundToPair(spec, lock.tp1), tp2 = roundToPair(spec, lock.tp2), tp3 = roundToPair(spec, lock.tp3), tp4 = tp3;
  const risk = Math.abs(entryE - stopLossE);
  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const pipsOf = (p: number) => Math.max(1, Math.round(Math.abs(p - entryE) / spec.pipSize));
  const tp1Pips = pipsOf(tp1), tp2Pips = pipsOf(tp2), tp3Pips = pipsOf(tp3);
  const rewardPips: [number, number, number, number] = [tp1Pips, tp2Pips, tp3Pips, tp3Pips];
  const rrOf = (p: number) => `1:${(p / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rrOf(tp1Pips), rrOf(tp2Pips), rrOf(tp3Pips), rrOf(tp3Pips)];
  const dirSign = direction === "long" ? 1 : -1;
  const fibData: FibonacciData = {
    swingStart: roundToPair(spec, entryE - dirSign * risk * 2), swingEnd: entryE, range: roundToPair(spec, risk * 2), direction,
    ret_0_5: roundToPair(spec, entryE - dirSign * risk * 0.5), ret_0_618: roundToPair(spec, entryE - dirSign * risk * 0.618),
    ext_1_272: tp1, ext_1_618: tp2, ext_2_0: tp2, ext_2_618: tp3, ext_4_236: tp4, tp1, tp2, tp3, tp4,
  };
  const lastCandle = tfCandles[tfCandles.length - 1];
  const scaleEntries = buildScaleEntries({ direction, entry: entryE, zone: null, spec, atrTf });
  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: "MEDIUM", score: 70, scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — LOCKED from previous signal (tier=${lock.tier})`,
      `Bias: ${biasInfo.bias.toUpperCase()} · alignment=${biasInfo.alignment}`,
      `Entry = ${entryE} · SL = ${stopLossE} · risk = ${roundToPair(spec, risk)} · order=${orderType.toUpperCase()}`,
      `TP1 = ${tp1} · TP2 = ${tp2} · TP3 = ${tp3}`,
      `R:R = ${riskReward.join(" / ")}`,
    ],
    zone: null, fibonacci: fibData, setupStatus: "locked",
    institutional: {
      engine: "vp-sniper-mtf-atr-bias-locked-v18.3-edge-anchor-sweep",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias: biasInfo.bias,
      biasSource: biasInfo.source, mtfAlignment: biasInfo.alignment,
      pickMode: "previous-signal-lock", entryTier: lock.tier,
      lock, atrTf: roundToPair(spec, atrTf), m15Atr: roundToPair(spec, m15Atr),
      volProfile: profile, currentPrice: roundToPair(spec, currentPrice),
      htfAligned: (direction === "long" && biasInfo.bias === "bullish") || (direction === "short" && biasInfo.bias === "bearish"),
      htfCounterTrend: false, lowConfluence: false,
    },
  };
}

// ===== UNMITIGATED ZONE COLLECTION (POC virtual zones bypass mitigation) =====

interface UnmitigatedZone { type: "demand" | "supply"; top: number; bottom: number; formedAt: number; source: string; }

function collectUnmitigatedZones(input: InstitutionalSignalInput, candles: Candle[]): UnmitigatedZone[] {
  const zones: UnmitigatedZone[] = [];
  const pushZone = (type: "demand" | "supply", top: number, bottom: number, formedAt: number, source: string) => {
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) return;
    if (isZoneMitigated({ type, top, bottom, formedAt }, candles, false)) return;
    zones.push({ type, top, bottom, formedAt, source });
  };

  const ov: any = input.overlays ?? {};
  const ov15: any = input.m15Overlays ?? {};
  const mtf: any = input.mtf ?? {};

  const pushSd = (arr: any[], source: string) => {
    for (const z of arr) {
      const t = Number(z?.top), b = Number(z?.bottom);
      if (!Number.isFinite(t) || !Number.isFinite(b) || t <= b) continue;
      const type: "demand" | "supply" = z?.type === "supply" ? "supply" : "demand";
      pushZone(type, t, b, Number(z?.formedAt ?? z?.time ?? 0), source);
    }
  };

  pushSd(Array.isArray(ov.sdZones) ? ov.sdZones : [], "overlays.sdZones");
  pushSd(Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [], "overlays.smcSupplyDemand");
  pushSd(Array.isArray(ov.orderBlocks) ? ov.orderBlocks : [], "overlays.orderBlocks");
  pushSd(Array.isArray(ov15.sdZones) ? ov15.sdZones : [], "m15Overlays.sdZones");
  pushSd(Array.isArray(ov15.smcSupplyDemand) ? ov15.smcSupplyDemand : [], "m15Overlays.smcSupplyDemand");
  pushSd(Array.isArray(mtf.m15Zones) ? mtf.m15Zones : [], "mtf.m15Zones");
  pushSd(Array.isArray(mtf.m15SMCZones) ? mtf.m15SMCZones : [], "mtf.m15SMCZones");
  pushSd(Array.isArray(mtf.internalOrderBlocks) ? mtf.internalOrderBlocks : [], "mtf.internalOrderBlocks");
  pushSd(Array.isArray(mtf.swingOrderBlocks) ? mtf.swingOrderBlocks : [], "mtf.swingOrderBlocks");
  pushSd(Array.isArray(mtf.h1Zones) ? mtf.h1Zones : [], "mtf.h1Zones");

  // ===== POC virtual zones — bypass mitigation so POC retest always fires =====
  {
    const vp: any = (input.overlays as any)?.volumeProfile;
    const poc = Number(vp?.poc);
    if (Number.isFinite(poc) && poc > 0) {
      const hvnTop = Number(vp?.hvnBands?.[0]?.top);
      const hvnBot = Number(vp?.hvnBands?.[0]?.bottom);
      const binStep = Number(vp?.binStep ?? 0);
      const fallbackHalf = binStep > 0 ? binStep * 1.2 : poc * 0.0005;
      const hasHvn = Number.isFinite(hvnTop) && Number.isFinite(hvnBot) && hvnTop > hvnBot;
      const top = hasHvn ? hvnTop : poc + fallbackHalf;
      const bottom = hasHvn ? hvnBot : poc - fallbackHalf;
      const pocSide = String(vp?.pocSide ?? (input.currentPrice >= poc ? "above" : "below"));
      if (pocSide === "above") {
        zones.push({ type: "demand", top, bottom, formedAt: 0, source: "POC_SUPPORT" });
      } else {
        zones.push({ type: "supply", top, bottom, formedAt: 0, source: "POC_RESISTANCE" });
      }
    }
  }

  const seen = new Set<string>();
  const out = zones.filter((z) => {
    const key = `${z.type}-${z.top.toFixed(4)}-${z.bottom.toFixed(4)}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return out.sort((a, b) => {
    const aPoc = a.source === "POC_SUPPORT" || a.source === "POC_RESISTANCE";
    const bPoc = b.source === "POC_SUPPORT" || b.source === "POC_RESISTANCE";
    if (aPoc !== bPoc) return aPoc ? -1 : 1;
    if (b.formedAt !== a.formedAt) return b.formedAt - a.formedAt;
    return (b.top - b.bottom) - (a.top - a.bottom);
  });
}

// ===== ZONE SIGNAL ========================================================
function buildZoneSignal(args: {
  zone: UnmitigatedZone;
  input: InstitutionalSignalInput;
  candles: Candle[];
  spec: PairSpec;
  profile: SymbolVolProfile;
  atrTf: number;
  biasInfo: MtfBiasResult;
}): TradingSignal | null {
  const { zone, input, candles, spec, profile, atrTf, biasInfo } = args;
  const { currentPrice, pair } = input;

  const isDemand = zone.type === "demand";
  const direction: SignalDirection = isDemand ? "long" : "short";

  // Zone entry sits ON the extreme edge (yellow line): demand bottom / supply top
  const entryRaw = isDemand ? zone.bottom : zone.top;
  const entryE = roundToPair(spec, entryRaw);

  // Zone signals are retest-only: skip if entry is on the wrong side
  if (isDemand && entryE >= currentPrice) return null;
  if (!isDemand && entryE <= currentPrice) return null;

  const oType = orderTypeFor(direction, entryE, currentPrice);
  const orderType: OrderType = oType.type;
  const signalLabel: SignalLabel = oType.label;
  const side: "buy" | "sell" = oType.side;

  const zoneSource: RealZoneSource =
    zone.source === "POC_SUPPORT" || zone.source === "POC_RESISTANCE"
      ? zone.source
      : "sdZones";

  const candidateForSl: CandidateLevel = {
    price: isDemand ? zone.bottom : zone.top,
    side, concepts: new Set<ConceptTag>(["sd"]),
    sources: [zone.source], score: 0, freshnessPenalty: 0,
    zone: { type: zone.type, top: zone.top, bottom: zone.bottom, formedAt: zone.formedAt, source: zoneSource },
    liquiditySide: null, sniperWedge: null, vpKind: null,
  };

  const proSl = computeProfessionalSl({
    direction, entry: entryE, atrTf, candidate: candidateForSl,
    overlays: input.overlays, candles, spec, profile, input,
  });
  const stopLossE = proSl.sl;
  const risk = Math.abs(entryE - stopLossE);

  const ladder = buildTpLadder({ input, candles, side, entry: entryE, risk, spec, preferStructural: false, profile });
  const tp1 = ladder.tp1, tp2 = ladder.tp2, tp3 = ladder.tp3, tp4 = ladder.tp4;

  const vpForScale = (input.overlays as any)?.volumeProfile ?? (input.m15Overlays as any)?.volumeProfile ?? null;
  const scaleEntries = buildScaleEntries({
    direction, entry: entryE,
    zone: { top: zone.top, bottom: zone.bottom },
    spec, atrTf, vp: vpForScale,
  });

  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const pipsOf = (p: number) => Math.max(1, Math.round(Math.abs(p - entryE) / spec.pipSize));
  const tp1Pips = pipsOf(tp1), tp2Pips = pipsOf(tp2), tp3Pips = pipsOf(tp3);
  const rewardPips: [number, number, number, number] = [tp1Pips, tp2Pips, tp3Pips, tp3Pips];
  const rrOf = (p: number) => `1:${(p / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rrOf(tp1Pips), rrOf(tp2Pips), rrOf(tp3Pips), rrOf(tp3Pips)];

  const dirSign = direction === "long" ? 1 : -1;
  const fibData: FibonacciData = {
    swingStart: roundToPair(spec, entryE - dirSign * risk * 2), swingEnd: entryE, range: roundToPair(spec, risk * 2), direction,
    ret_0_5: roundToPair(spec, entryE - dirSign * risk * 0.5), ret_0_618: roundToPair(spec, entryE - dirSign * risk * 0.618),
    ext_1_272: tp1, ext_1_618: tp2, ext_2_0: tp2, ext_2_618: tp3, ext_4_236: tp4, tp1, tp2, tp3, tp4,
  };

  const lastCandle = candles[candles.length - 1];
  const htfAligned = (direction === "long" && biasInfo.bias === "bullish") || (direction === "short" && biasInfo.bias === "bearish");

  const signalZone: SupplyDemandZone = {
    type: zone.type, top: roundToPair(spec, zone.top), bottom: roundToPair(spec, zone.bottom),
    index: 0, formedAt: zone.formedAt, swingHigh: zone.top, swingLow: zone.bottom,
    distanceToPrice: Math.abs((zone.top + zone.bottom) / 2 - currentPrice),
    atZone: currentPrice >= zone.bottom && currentPrice <= zone.top,
  } as SupplyDemandZone;

  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: "MEDIUM", score: 70, scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — v18.3 ZONE SIGNAL (${zone.source}) — entry ON extreme edge`,
      `Bias: ${biasInfo.bias.toUpperCase()} · alignment=${biasInfo.alignment}`,
      `Zone: ${zone.type} [${roundToPair(spec, zone.bottom)} – ${roundToPair(spec, zone.top)}]`,
      `Entry = ${entryE} (extreme ${isDemand ? "bottom" : "top"} edge) · SL = ${stopLossE} (basis=${proSl.basis} · ${proSl.capped}) · order=${orderType.toUpperCase()}`,
      `TP1 = ${tp1} [${ladder.tp1Source}]`,
      `TP2 = ${tp2} [${ladder.tp2Source}]`,
      `TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
    ],
    zone: signalZone, fibonacci: fibData, setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-mtf-atr-bias-locked-v18.3-edge-anchor-sweep",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias: biasInfo.bias,
      biasSource: biasInfo.source, mtfAlignment: biasInfo.alignment,
      pickMode: "zone-scan", entryTier: zone.source,
      volProfile: profile, currentPrice: roundToPair(spec, currentPrice),
      atrTf: roundToPair(spec, atrTf),
      slBasis: proSl.basis, slCapped: proSl.capped, slLevelsUsed: proSl.levelsUsed,
      tpMethod: "structural-m5m15 → m15-liq-swing → h1-liq-swing",
      tp1Source: ladder.tp1Source, tp2Source: ladder.tp2Source, tp3Source: ladder.tp3Source,
      scaleEntries,
      htfAligned, htfCounterTrend: !htfAligned,
    },
  };
}

// ===== STRICT MODE GATE ====================================================
function shouldSkipInStrictMode(signal: TradingSignal, mode: SniperMode): boolean {
  if (mode !== "strict") return false;
  if (signal.confidence === "WEAK") return true;
  const inst = signal.institutional ?? {};
  if (inst.lowConfluence === true) return true;
  return false;
}

// ===== BUILD INSTITUTIONAL SIGNALS ========================================
function buildInstitutionalSignals(args: { input: InstitutionalSignalInput; setupOverride?: TradingSignal | null }): InstitutionalSignalResult {
  const { input } = args;
  const { pair, timeframe, candles, currentPrice } = input;
  const notes: string[] = [];
  if (!candles || candles.length < 30) {
    return { setup: null, reason: "insufficient candles", notes: ["need >= 30 candles"] };
  }

  const spec = classifyPair(pair);
  const profile = getVolProfile(spec);
  const atrTf = calcATR(candles, 14);
  if (atrTf <= 0) {
    return { setup: null, reason: "ATR=0", notes: ["ATR could not be computed"] };
  }
  const m15Candles = input.m15Candles ?? [];
  const m15Atr = m15Candles.length >= 15 ? calcATR(m15Candles, 14) : atrTf;
  const sniperMode: SniperMode = input.sniperMode ?? "scoring";

  const biasInfo = resolveMtfBias({ input, currentPrice, candles });

  if (input.previousSignal && isLockStillValid(input.previousSignal, biasInfo.bias, currentPrice)) {
    const locked = buildLockedSignal({ lock: input.previousSignal, input, spec, atrTf, m15Atr, tfCandles: candles, biasInfo, profile });
    return { setup: locked, reason: "previous signal still valid (locked)", notes: locked.notes };
  }

  const rawCandidates = buildCandidates({ input, currentPrice, candles, spec, bias: biasInfo.bias, atrTf, profile });
  const tolerance = Math.max(atrTf * 0.1, currentPrice * 0.00002);
  const merged = mergeCandidates(rawCandidates, tolerance);
  notes.push(`Candidates: ${rawCandidates.length} raw → ${merged.length} merged (tolerance=${roundToPair(spec, tolerance)})`);
  const liqCount = merged.filter((c) => isLiquidityCandidate(c, atrTf, currentPrice)).length;
  notes.push(`Liquidity candidates (tier 0 sweep-anticipation): ${liqCount}`);

  if (merged.length === 0) {
    return { setup: null, reason: "no candidates", notes: [...notes, "no structural candidates found"] };
  }

  const { picked, mode } = pickSniperLevel({ candidates: merged, currentPrice, currentAtr: atrTf, m15Atr, bias: biasInfo.bias });
  notes.push(`Picked: ${picked.sources[0] ?? "candidate"} @ ${roundToPair(spec, picked.price)} (mode=${mode})`);

  if (REQUIRE_SNIPER_GATE_CONFIRMATION) {
    const gateDir: "long" | "short" = biasInfo.bias === "bullish" ? "long" : "short";
    const gate = runSniperGate(candles, atrTf, gateDir);
    if (!gate.confirmed) {
      return {
        setup: null,
        reason: `sniper gate not confirmed (sweep=${gate.sweepDetected} reclaim=${gate.reclaimed} disp=${gate.displacementDetected} mss=${gate.structureShifted})`,
        notes: [...notes, "REQUIRE_SNIPER_GATE_CONFIRMATION=true → no signal until sweep is confirmed"],
      };
    }
    notes.push(`Sniper gate confirmed (sweep=${gate.sweepDetected} reclaim=${gate.reclaimed} disp=${gate.displacementDetected} mss=${gate.structureShifted})`);
  }

  const signal = buildSignalFromCandidate({
    candidate: picked, input, spec, atrTf, m15Atr, tfCandles: candles,
    biasInfo, mode, profile,
  });

  if (shouldSkipInStrictMode(signal, sniperMode)) {
    return { setup: null, reason: "strict mode: weak confidence or low confluence", notes: [...notes, ...signal.notes] };
  }

  return {
    setup: signal,
    reason: `Signal built from ${picked.sources[0] ?? "candidate"} (mode=${mode})`,
    notes: signal.notes,
  };
}

// ===== PUBLIC EXPORT ======================================================
export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals({ input });
}