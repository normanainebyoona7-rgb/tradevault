// src/lib/signal.ts
// VP + SMC + PRICE-ACTION + LIQUIDITY + ORDER-FLOW SNIPER ENGINE
// v17 — POC-FIRST SNIPER + VP-PRIORITY DIRECTIONAL RETEST
//   · LIMIT ORDERS ONLY (BUY LIMIT / SELL LIMIT)
//   · FIXED TP LADDER 1.5R / 3R / 5R (stretches to HTF liquidity)
//   · POC VIRTUAL ZONES: POC_SUPPORT (price > POC) / POC_RESISTANCE (price < POC)
//   · VP CANDIDATES: VAL below market → BUY retest · VAH above → SELL retest · POC either side (tier 0)
//   · POC/VP SL: tight M5-local anchor (nearest M5 swing / nearest M5 liquidity / POC-HVN band edge / last M5 wick)
//                — NOT the 300-bar deepest liquidity (that stays for wide S&D zones only)
//   · MTF SNIPER CASCADE: H4/H1 trend → H1/M15 sweep → displacement → MSS → retracement limit
//   · SCALE-IN LADDER: 3 stacked limit levels (VP-aware: VAL/POC/VAH when present)
//   · DEEP-LIQUIDITY SL ANCHOR for zone entries across TF/M5/M15/H1/H4 + overlays + pools (+ 3.0× ATR buffer)
//   · minStopAtr 2.0 (FX/gold), 2.5 (crypto); maxStopAtr 8.0–10.0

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

// ===== PER-SYMBOL VOLATILITY PROFILE — LEVEL 6 =============================

interface SymbolVolProfile {
  atrMult: number;
  minStopAtr: number;
  maxStopAtr: number;
  tpLadder: [number, number, number];
  zoneBufferAtr: number;
  slWickBufferAtr: number;
  mtfLiquidityBufferAtr: number;
}

const DEFAULT_VOL_PROFILE: Record<AssetClass, SymbolVolProfile> = {
  fx:      { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.0 },
  jpy:     { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.0 },
  gold:    { atrMult: 1.3, minStopAtr: 2.0, maxStopAtr: 9.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5 },
  silver:  { atrMult: 1.3, minStopAtr: 2.0, maxStopAtr: 9.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5 },
  oil:     { atrMult: 1.2, minStopAtr: 2.0, maxStopAtr: 8.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5 },
  index:   { atrMult: 1.2, minStopAtr: 2.0, maxStopAtr: 8.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.5 },
  crypto:  { atrMult: 1.5, minStopAtr: 2.5, maxStopAtr: 10.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 2.0, slWickBufferAtr: 3.0, mtfLiquidityBufferAtr: 4.5 },
  unknown: { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.5, 3.0, 5.0], zoneBufferAtr: 1.5, slWickBufferAtr: 2.5, mtfLiquidityBufferAtr: 3.0 },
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

const TP1_RISK_MULTIPLIER = 1.5;
const TP1_RISK_UPPER_BOUND = 2.5;
const TP2_RISK_MULTIPLIER = 3.0;
const TP3_RISK_MULTIPLIER = 5.0;
const WEDGE_LOOKBACK_MIN = 15;
const WEDGE_LOOKBACK_MAX = 35;
const SNIPER_MIN_RR = 3.0;
const SNIPER_ZONE_TOLERANCE_ATR = 1.0;
const SNIPER_MAX_ATR_MULT = 2.0;
const SNIPER_HARD_ATR_MULT = 4.0;
const SWEEP_LOOKBACK_CANDLES = 30;
const BOS_LOOKBACK_EVENTS = 3;
const ORDER_FLOW_CANDLES = 5;

// ===== FIXED TP LADDER — 1.5R / 3R / 5R ==================================
const FIXED_TP1_RISK_MULT = 1.5;
const FIXED_TP2_RISK_MULT = 3.0;
const FIXED_TP3_RISK_MULT = 5.0;

// ===== LIQUIDITY DEPTH SCAN — v16.2 ======================================
const LIQUIDITY_MAX_TF_LOOKBACK = 300;
const LIQUIDITY_BUFFER_EXTRA_ATR = 0.5;

// ===== SNIPER GATE THRESHOLDS =============================================
const SNIPER_SWEEP_LOOKBACK = 20;
const SNIPER_DISPLACEMENT_MIN_ATR = 0.5;
const SNIPER_STRUCTURE_LOOKBACK = 10;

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
function candidateTier(c: CandidateLevel, currentAtr: number, currentPrice: number): 0 | 1 | 2 | 3 {
  if (isSniperCandidate(c)) return 0;
  if (isVpCandidate(c)) return 0;
  if (isLiquidityCandidate(c, currentAtr, currentPrice)) return 1;
  if (isZoneCandidate(c)) return 2;
  return 3;
}

// ===== v16 — LIMIT ORDERS ONLY =============================================
function orderTypeFor(direction: "long" | "short", _candidatePrice: number, _currentPrice: number): { type: OrderType; label: SignalLabel; side: "buy" | "sell" } {
  if (direction === "long") return { type: "limit", label: "BUY LIMIT", side: "buy" };
  return { type: "limit", label: "SELL LIMIT", side: "sell" };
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
    // Directional VP retest only:
    //   VAL below market → BUY LIMIT retest
    //   VAH above market → SELL LIMIT retest
    //   POC on either side → retest in that direction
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

interface TpTarget { price: number; label: string; source: string; }

function collectUnmitigatedTargets(args: { input: InstitutionalSignalInput; candles: Candle[]; side: "buy" | "sell"; entry: number; spec: PairSpec }): TpTarget[] {
  const { input, candles, side, entry, spec } = args;
  const out: TpTarget[] = []; const ov: any = input.overlays ?? {}; const m15: any = input.m15Overlays ?? input.mtf ?? {};
  const inDir = (price: number) => (side === "buy" ? price > entry + 1e-9 : price < entry - 1e-9);
  const push = (price: number, label: string, source: string) => { if (!Number.isFinite(price) || !inDir(price)) return; out.push({ price, label, source }); };
  const liq: any[] = [...(Array.isArray(ov.liquidityZones) ? ov.liquidityZones : []), ...(Array.isArray(m15.liquidityZones) ? m15.liquidityZones : []), ...(Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : [])];
  for (const l of liq) { const p = Number(l?.price); if (!Number.isFinite(p)) continue; const t = l?.type === "buy_side" ? "buy-side" : l?.type === "sell_side" ? "sell-side" : "?"; push(p, `Liquidity ${t}`, "liquidityZones"); }
  const sdZones: any[] = [...(Array.isArray(ov.sdZones) ? ov.sdZones : []), ...(Array.isArray(m15.sdZones) ? m15.sdZones : [])];
  for (const z of sdZones) {
    const top = Number(z?.top), bot = Number(z?.bottom), formedAt = Number(z?.formedAt ?? z?.time ?? 0), type = z?.type === "supply" ? "supply" : "demand";
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    if (isZoneMitigated({ type, top, bottom: bot, formedAt }, candles, false)) continue;
    push(top, `S&D ${type} top`, "sdZones"); push(bot, `S&D ${type} bottom`, "sdZones");
  }
  const smcSD: any[] = [...(Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : []), ...(Array.isArray(m15.smcSupplyDemand) ? m15.smcSupplyDemand : [])];
  for (const z of smcSD) {
    const top = Number(z?.top), bot = Number(z?.bottom), formedAt = Number(z?.formedAt ?? z?.time ?? 0), type = z?.type === "supply" ? "supply" : "demand";
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    if (isZoneMitigated({ type, top, bottom: bot, formedAt }, candles, false)) continue;
    push(top, `SMC-SD ${type} top`, "smcSupplyDemand"); push(bot, `SMC-SD ${type} bottom`, "smcSupplyDemand");
  }
  const fvgs: any[] = [...(Array.isArray(ov.fvgs) ? ov.fvgs : []), ...(Array.isArray(m15.fvgs) ? m15.fvgs : []), ...(Array.isArray(input.mtf?.internalFvgs) ? input.mtf!.internalFvgs! : []), ...(Array.isArray(input.mtf?.swingFvgs) ? input.mtf!.swingFvgs! : [])];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom), idx = Number(f?.index ?? 0);
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    if (isFvgFilled({ top, bottom: bot, index: idx }, candles)) continue;
    push(top, `FVG ${f?.type ?? "?"} top`, "fvgs"); push(bot, `FVG ${f?.type ?? "?"} bottom`, "fvgs");
  }
  const vps: any[] = [ov.volumeProfile, m15.volumeProfile].filter(Boolean);
  for (const vp of vps) {
    if (Number.isFinite(Number(vp?.vah))) push(Number(vp.vah), "VP VAH", "volumeProfile");
    if (Number.isFinite(Number(vp?.poc))) push(Number(vp.poc), "VP POC", "volumeProfile");
    if (Number.isFinite(Number(vp?.val))) push(Number(vp.val), "VP VAL", "volumeProfile");
  }
  for (const [label, struct] of [["H4", input.mtf?.h4Structure], ["H1", input.mtf?.h1Structure]] as [string, any][]) {
    if (!struct) continue;
    const hi = struct.lastSwingHigh, lo = struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price))) push(Number(hi.price), `${label} swing high`, `mtf.${label.toLowerCase()}`);
    if (lo && Number.isFinite(Number(lo.price))) push(Number(lo.price), `${label} swing low`, `mtf.${label.toLowerCase()}`);
    const events: any[] = Array.isArray(struct.events) ? struct.events : [];
    for (const ev of events.slice(-3)) { const lvl = Number(ev?.level); if (Number.isFinite(lvl)) push(lvl, `${label} event ${ev?.kind ?? "?"}`, `mtf.${label.toLowerCase()}`); }
  }
  const tolerance = Math.max((entry || 1) * 0.00005, (entry || 1) * 0.0001);
  const sorted = out.slice().sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  const deduped: TpTarget[] = [];
  for (const t of sorted) { const dup = deduped.find((d) => Math.abs(d.price - t.price) <= tolerance); if (!dup) deduped.push(t); }
  return deduped.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
}

interface TpLadder { tp1: number; tp2: number; tp3: number; tp4: number; tp1Source: string; tp2Source: string; tp3Source: string; }

// ===== FIXED TP LADDER — 1.5R / 3R / 5R ==================================
function buildTpLadder(args: { input: InstitutionalSignalInput; candles: Candle[]; side: "buy" | "sell"; entry: number; risk: number; spec: PairSpec; preferStructural?: boolean; profile: SymbolVolProfile }): TpLadder {
  const { side, entry, risk, spec } = args;
  const dirSign = side === "buy" ? 1 : -1;
  const tp1 = roundToPair(spec, entry + dirSign * risk * FIXED_TP1_RISK_MULT);
  const tp2 = roundToPair(spec, entry + dirSign * risk * FIXED_TP2_RISK_MULT);
  const tp3 = roundToPair(spec, entry + dirSign * risk * FIXED_TP3_RISK_MULT);
  const tp4 = tp3;
  return {
    tp1, tp2, tp3, tp4,
    tp1Source: `${FIXED_TP1_RISK_MULT}× risk (fixed)`,
    tp2Source: `${FIXED_TP2_RISK_MULT}× risk (fixed)`,
    tp3Source: `${FIXED_TP3_RISK_MULT}× risk (fixed)`,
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

// ===== DEEPEST LIQUIDITY SCAN — v16.2 ====================================

interface LiquidityCandidate {
  price: number;
  source: string;
  tf: string;
  kind: "swing" | "pool" | "zone-edge" | "tf-extreme";
}

function collectDeepestLiquidityBehindZone(args: {
  direction: "long" | "short";
  zone: RealZone;
  input: InstitutionalSignalInput;
  atrTf: number;
}): LiquidityCandidate[] {
  const { direction, zone, input } = args;
  const isLong = direction === "long";
  const behindFilter = (price: number): boolean => {
    if (!Number.isFinite(price)) return false;
    if (isLong) return price < zone.bottom;
    return price > zone.top;
  };
  const out: LiquidityCandidate[] = [];

  out.push({
    price: isLong ? zone.bottom : zone.top,
    source: "zone-opposite-edge",
    tf: "TF",
    kind: "zone-edge",
  });

  const tfCandles = (input.candles ?? []).slice(-LIQUIDITY_MAX_TF_LOOKBACK);
  const tfHighsAbove = tfCandles.filter((c) => c.high > zone.top).map((c) => c.high);
  if (!isLong && tfHighsAbove.length > 0) {
    const deepest = Math.max(...tfHighsAbove);
    out.push({ price: deepest, source: "TF deepest high above zone", tf: "TF", kind: "tf-extreme" });
  }
  const tfLowsBelow = tfCandles.filter((c) => c.low < zone.bottom).map((c) => c.low);
  if (isLong && tfLowsBelow.length > 0) {
    const deepest = Math.min(...tfLowsBelow);
    out.push({ price: deepest, source: "TF deepest low below zone", tf: "TF", kind: "tf-extreme" });
  }

  const m5Swings = detectSwingPoints(input.candles ?? [], 2);
  for (const s of m5Swings) {
    if (isLong && s.kind === "low" && behindFilter(s.price)) {
      out.push({ price: s.price, source: `M5 swing low #${s.index}`, tf: "M5", kind: "swing" });
    } else if (!isLong && s.kind === "high" && behindFilter(s.price)) {
      out.push({ price: s.price, source: `M5 swing high #${s.index}`, tf: "M5", kind: "swing" });
    }
  }

  const m15Candles = (input.m15Candles ?? []).slice(-LIQUIDITY_MAX_TF_LOOKBACK);
  if (m15Candles.length >= 20) {
    const m15Swings = detectSwingPoints(m15Candles, 2);
    for (const s of m15Swings) {
      if (isLong && s.kind === "low" && behindFilter(s.price)) {
        out.push({ price: s.price, source: `M15 swing low #${s.index}`, tf: "M15", kind: "swing" });
      } else if (!isLong && s.kind === "high" && behindFilter(s.price)) {
        out.push({ price: s.price, source: `M15 swing high #${s.index}`, tf: "M15", kind: "swing" });
      }
    }
    const m15HighsAbove = m15Candles.filter((c) => c.high > zone.top).map((c) => c.high);
    if (!isLong && m15HighsAbove.length > 0) {
      const deepest = Math.max(...m15HighsAbove);
      out.push({ price: deepest, source: "M15 deepest high above zone", tf: "M15", kind: "tf-extreme" });
    }
    const m15LowsBelow = m15Candles.filter((c) => c.low < zone.bottom).map((c) => c.low);
    if (isLong && m15LowsBelow.length > 0) {
      const deepest = Math.min(...m15LowsBelow);
      out.push({ price: deepest, source: "M15 deepest low below zone", tf: "M15", kind: "tf-extreme" });
    }
  }

  const h1 = input.mtf?.h1Structure;
  if (h1) {
    const lo = Number(h1?.lastSwingLow?.price);
    const hi = Number(h1?.lastSwingHigh?.price);
    if (isLong && Number.isFinite(lo) && behindFilter(lo)) {
      out.push({ price: lo, source: "H1 lastSwingLow", tf: "H1", kind: "swing" });
    } else if (!isLong && Number.isFinite(hi) && behindFilter(hi)) {
      out.push({ price: hi, source: "H1 lastSwingHigh", tf: "H1", kind: "swing" });
    }
    const events: any[] = Array.isArray(h1.events) ? h1.events : [];
    for (const ev of events.slice(-10)) {
      const lvl = Number(ev?.level);
      if (!Number.isFinite(lvl)) continue;
      if (behindFilter(lvl)) {
        out.push({ price: lvl, source: `H1 event ${ev?.kind ?? "?"}`, tf: "H1", kind: "swing" });
      }
    }
  }

  const h4 = input.mtf?.h4Structure;
  if (h4) {
    const lo = Number(h4?.lastSwingLow?.price);
    const hi = Number(h4?.lastSwingHigh?.price);
    if (isLong && Number.isFinite(lo) && behindFilter(lo)) {
      out.push({ price: lo, source: "H4 lastSwingLow", tf: "H4", kind: "swing" });
    } else if (!isLong && Number.isFinite(hi) && behindFilter(hi)) {
      out.push({ price: hi, source: "H4 lastSwingHigh", tf: "H4", kind: "swing" });
    }
    const events: any[] = Array.isArray(h4.events) ? h4.events : [];
    for (const ev of events.slice(-10)) {
      const lvl = Number(ev?.level);
      if (!Number.isFinite(lvl)) continue;
      if (behindFilter(lvl)) {
        out.push({ price: lvl, source: `H4 event ${ev?.kind ?? "?"}`, tf: "H4", kind: "swing" });
      }
    }
  }

  const h1Candles = (input.h1Candles ?? []).slice(-LIQUIDITY_MAX_TF_LOOKBACK);
  if (h1Candles.length > 0) {
    const h1HighsAbove = h1Candles.filter((c) => c.high > zone.top).map((c) => c.high);
    if (!isLong && h1HighsAbove.length > 0) {
      const deepest = Math.max(...h1HighsAbove);
      out.push({ price: deepest, source: "H1 deepest high above zone", tf: "H1", kind: "tf-extreme" });
    }
    const h1LowsBelow = h1Candles.filter((c) => c.low < zone.bottom).map((c) => c.low);
    if (isLong && h1LowsBelow.length > 0) {
      const deepest = Math.min(...h1LowsBelow);
      out.push({ price: deepest, source: "H1 deepest low below zone", tf: "H1", kind: "tf-extreme" });
    }
  }
  const h4Candles = (input.h4Candles ?? []).slice(-LIQUIDITY_MAX_TF_LOOKBACK);
  if (h4Candles.length > 0) {
    const h4HighsAbove = h4Candles.filter((c) => c.high > zone.top).map((c) => c.high);
    if (!isLong && h4HighsAbove.length > 0) {
      const deepest = Math.max(...h4HighsAbove);
      out.push({ price: deepest, source: "H4 deepest high above zone", tf: "H4", kind: "tf-extreme" });
    }
    const h4LowsBelow = h4Candles.filter((c) => c.low < zone.bottom).map((c) => c.low);
    if (isLong && h4LowsBelow.length > 0) {
      const deepest = Math.min(...h4LowsBelow);
      out.push({ price: deepest, source: "H4 deepest low below zone", tf: "H4", kind: "tf-extreme" });
    }
  }

  const ov: any = input.overlays ?? {};
  const m15Ov: any = input.m15Overlays ?? {};
  const wantPoolSide = isLong ? "sell_side" : "buy_side";
  const poolSources: Array<{ arr: any[]; tf: string }> = [
    { arr: Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [], tf: "TF" },
    { arr: Array.isArray(m15Ov.liquidityZones) ? m15Ov.liquidityZones : [], tf: "M15" },
    { arr: Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : [], tf: "M15" },
  ];
  for (const { arr, tf } of poolSources) {
    for (const l of arr) {
      const p = Number(l?.price);
      if (!Number.isFinite(p)) continue;
      const side = String(l?.type ?? l?.side ?? "").toLowerCase();
      if (side !== wantPoolSide) continue;
      if (!behindFilter(p)) continue;
      out.push({ price: p, source: `${tf} liquidity pool (${side})`, tf, kind: "pool" });
    }
  }

  return out;
}

// ===== v16 SNIPER GATE — SWEEP → RECLAIM → DISPLACEMENT → MSS =============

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

interface ProSlResult { sl: number; basis: string; levelsUsed: { label: string; price: number; used: boolean; reason: string }[]; capped: "exact" | "maxStop cap applied" | "minStop floor applied"; }

function computeProfessionalSl(args: { direction: "long" | "short"; entry: number; atrTf: number; candidate: CandidateLevel; overlays: any; candles: Candle[]; spec: PairSpec; mtfLiquidity?: MtfLiquidityPool[]; profile: SymbolVolProfile; input?: InstitutionalSignalInput; }): ProSlResult {
  const { direction, entry, atrTf, candidate, overlays, candles, spec, mtfLiquidity, profile, input } = args;
  const minStop = atrTf * profile.minStopAtr;
  const maxStop = atrTf * profile.maxStopAtr;
  const ov: any = overlays ?? {};
  const isLong = direction === "long";
  const entryR = roundToPair(spec, entry);

  // ===== v17: POC / VP retest — TIGHT M5-LOCAL SL (NOT deepest-liquidity) =====
  // POC/VP entries sit ON the level on M5. The deepest-liquidity scan is for wide
  // S&D zones only — for POC/VP we anchor to the NEAREST M5 structure/liquidity
  // behind the entry so the stop is tight (not a 300-bar-ago swing).
  const isPocOrVpEntry =
    (candidate.zone && (candidate.zone.source === "POC_SUPPORT" || candidate.zone.source === "POC_RESISTANCE")) ||
    isVpCandidate(candidate);

  if (isPocOrVpEntry) {
    const wantPoolSide = isLong ? "sell_side" : "buy_side";
    const localBehind = (price: number) => (isLong ? price < entry : price > entry);

    const bandAnchor: number | null = candidate.zone
      ? (isLong
          ? (candidate.zone.type === "demand" ? candidate.zone.bottom : candidate.zone.top)
          : (candidate.zone.type === "supply" ? candidate.zone.top : candidate.zone.bottom))
      : null;

    const m5 = (input?.candles ?? candles).slice(-SWING_WICK_LOOKBACK);
    let swingAnchor: number | null = null;
    if (m5.length >= 3) {
      if (isLong) {
        const lows = m5.map((c) => c.low).filter((p) => p < entry);
        if (lows.length) swingAnchor = Math.max(...lows);
      } else {
        const highs = m5.map((c) => c.high).filter((p) => p > entry);
        if (highs.length) swingAnchor = Math.min(...highs);
      }
    }

    let poolAnchor: number | null = null;
    if (mtfLiquidity && mtfLiquidity.length) {
      const near = mtfLiquidity
        .filter((p) => p.side === wantPoolSide && localBehind(p.price))
        .map((p) => p.price)
        .sort((a, b) => Math.abs(a - entry) - Math.abs(b - entry));
      if (near.length) poolAnchor = near[0];
    }

    const lastCandle = (input?.candles ?? candles).slice(-1)[0];
    const wickAnchor: number | null = lastCandle ? (isLong ? lastCandle.low : lastCandle.high) : null;

    type AnchorPick = { label: string; price: number; reason: string; buffer: number };
    const picks: AnchorPick[] = [];
    if (swingAnchor != null && localBehind(swingAnchor)) picks.push({ label: "m5-nearest-swing", price: swingAnchor, reason: `nearest M5 swing ${isLong ? "low" : "high"} behind entry`, buffer: profile.slWickBufferAtr });
    if (poolAnchor != null && localBehind(poolAnchor)) picks.push({ label: "m5-nearest-liquidity", price: poolAnchor, reason: `nearest ${wantPoolSide} liquidity pool behind entry`, buffer: 0.5 });
    if (bandAnchor != null && localBehind(bandAnchor)) picks.push({ label: "poc-hvn-band-edge", price: bandAnchor, reason: `POC/HVN band edge (${candidate.zone?.type})`, buffer: profile.zoneBufferAtr });
    if (wickAnchor != null && localBehind(wickAnchor)) picks.push({ label: "m5-last-candle-wick", price: wickAnchor, reason: `last M5 candle ${isLong ? "low" : "high"}`, buffer: 0.5 });

    const computed = picks.map((p) => {
      const stopRaw = roundToPair(spec, isLong ? p.price - atrTf * p.buffer : p.price + atrTf * p.buffer);
      return { ...p, stopRaw, dist: Math.abs(entryR - stopRaw) };
    }).filter((c) => c.dist > 0);

    let chosen = computed.filter((c) => c.dist >= minStop).sort((a, b) => a.dist - b.dist)[0];
    if (!chosen && computed.length) chosen = computed.sort((a, b) => b.dist - a.dist)[0];

    if (chosen) {
      let sl = chosen.stopRaw; let capped: ProSlResult["capped"] = "exact";
      const dist = Math.abs(entryR - sl);
      if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
      else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
      const levelsUsed = computed.map((c) => ({
        label: c.label, price: roundToPair(spec, c.price), stopAfterBuffer: c.stopRaw,
        used: c === chosen, reason: `${c.reason} — dist=${roundToPair(spec, c.dist)}${c === chosen ? " ← USED" : ""}`,
      }));
      return { sl, basis: `poc-vp-${chosen.label}`, levelsUsed, capped };
    }
  }

  // ===== v16.2 PRIMARY ANCHOR — DEEPEST LIQUIDITY BEHIND ZONE (for S&D zones) =====
  if (candidate.zone && input) {
    const z = candidate.zone;
    const zoneBuf = atrTf * profile.zoneBufferAtr;
    const slWickBuf = atrTf * (profile.slWickBufferAtr + LIQUIDITY_BUFFER_EXTRA_ATR);
    const liqCandidates = collectDeepestLiquidityBehindZone({ direction, zone: z, input, atrTf });

    if (liqCandidates.length > 0) {
     const nonH4 = liqCandidates.filter((c) => c.tf !== "H4");
const pool = nonH4.length ? nonH4 : liqCandidates;
const sorted = pool.slice().sort((a, b) => (isLong ? a.price - b.price : b.price - a.price));
const deepest = sorted[0];

      let slRaw: number;
      if (deepest.kind === "zone-edge") {
        slRaw = isLong ? z.bottom - zoneBuf : z.top + zoneBuf;
      } else {
        slRaw = isLong ? deepest.price - slWickBuf : deepest.price + slWickBuf;
      }

      let sl = roundToPair(spec, slRaw);
      let capped: ProSlResult["capped"] = "exact";
      const dist = Math.abs(entryR - sl);
      if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
      else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
      if ((isLong && sl >= entryR) || (!isLong && sl <= entryR)) {
        sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop);
        capped = "minStop floor applied";
      }

      const levelsUsed = sorted.map((c, idx) => ({
        label: `${c.tf} ${c.kind}`,
        price: roundToPair(spec, c.price),
        used: idx === 0,
        reason: `${c.source} @ ${roundToPair(spec, c.price)} — depth rank ${idx + 1}${idx === 0 ? " ← USED" : ""}`,
      }));

      return { sl, basis: `institutional-zone-deepest-liquidity-${deepest.kind}-${deepest.tf}`, levelsUsed, capped };
    }

    const zTopR = roundToPair(spec, z.top);
    const zBotR = roundToPair(spec, z.bottom);
    let slRaw = NaN; let anchorLabel = ""; let anchorPrice = NaN;
    if (isLong && z.type === "demand") { anchorPrice = zBotR; slRaw = roundToPair(spec, zBotR - zoneBuf); anchorLabel = "zone-bottom"; }
    else if (!isLong && z.type === "supply") { anchorPrice = zTopR; slRaw = roundToPair(spec, zTopR + zoneBuf); anchorLabel = "zone-top"; }
    if (Number.isFinite(slRaw)) {
      let sl = slRaw; let capped: ProSlResult["capped"] = "exact";
      const dist = Math.abs(entryR - sl);
      if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
      else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
      return {
        sl, basis: `institutional-zone-${anchorLabel}`,
        levelsUsed: [{ label: `institutional-zone-${anchorLabel}`, price: anchorPrice, used: true, reason: `${z.source} ${z.type} ${anchorLabel} @ ${anchorPrice} ${isLong ? "−" : "+"} ${profile.zoneBufferAtr}× ATR (${spec.cls} profile) — no MTF liquidity behind zone` }],
        capped,
      };
    }
  }

  const lookback = candles.slice(-SWING_WICK_LOOKBACK);
  if (lookback.length >= 5) {
    if (isLong) {
      const swingLow = Math.min(...lookback.map((c) => c.low));
      if (Number.isFinite(swingLow) && swingLow < entry) {
        const slRaw = roundToPair(spec, swingLow - atrTf * profile.slWickBufferAtr);
        let sl = slRaw; let capped: ProSlResult["capped"] = "exact";
        const dist = Math.abs(entryR - sl);
        if (dist < minStop) { sl = roundToPair(spec, entryR - minStop); capped = "minStop floor applied"; }
        else if (dist > maxStop) { sl = roundToPair(spec, entryR - maxStop); capped = "maxStop cap applied"; }
        return { sl, basis: "m5-swing-low-wick", levelsUsed: [{ label: "m5-swing-low-wick", price: swingLow, used: true, reason: `min low of last ${lookback.length} M5 candles − ${profile.slWickBufferAtr}× ATR (${spec.cls} profile)` }], capped };
      }
    } else {
      const swingHigh = Math.max(...lookback.map((c) => c.high));
      if (Number.isFinite(swingHigh) && swingHigh > entry) {
        const slRaw = roundToPair(spec, swingHigh + atrTf * profile.slWickBufferAtr);
        let sl = slRaw; let capped: ProSlResult["capped"] = "exact";
        const dist = Math.abs(entryR - sl);
        if (dist < minStop) { sl = roundToPair(spec, entryR + minStop); capped = "minStop floor applied"; }
        else if (dist > maxStop) { sl = roundToPair(spec, entryR + maxStop); capped = "maxStop cap applied"; }
        return { sl, basis: "m5-swing-high-wick", levelsUsed: [{ label: "m5-swing-high-wick", price: swingHigh, used: true, reason: `max high of last ${lookback.length} M5 candles + ${profile.slWickBufferAtr}× ATR (${spec.cls} profile)` }], capped };
      }
    }
  }

  if (mtfLiquidity && mtfLiquidity.length > 0) {
    const wantSide = isLong ? "sell_side" : "buy_side";
    type Pool = MtfLiquidityPool & { stop: number; dist: number };
    const pools: Pool[] = [];
    for (const p of mtfLiquidity) {
      if (p.side !== wantSide) continue;
      if (isLong && p.price >= entry) continue;
      if (!isLong && p.price <= entry) continue;
      const stop = roundToPair(spec, isLong ? p.price - atrTf * profile.mtfLiquidityBufferAtr : p.price + atrTf * profile.mtfLiquidityBufferAtr);
      pools.push({ ...p, stop, dist: Math.abs(entry - stop) });
    }
    if (pools.length > 0) {
      const inBand = pools.filter((p) => p.dist >= minStop && p.dist <= maxStop);
      const poolBand = inBand.length > 0 ? inBand : pools;
      const chosen = poolBand.slice().sort((a, b) => b.dist - a.dist)[0];
      let sl = chosen.stop; let capped: ProSlResult["capped"] = "exact";
      const dist = Math.abs(entryR - sl);
      if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
      else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
      const basis = `mtf-liquidity:${chosen.tf}:${chosen.side}`;
      const levelsUsed = pools.map((p) => ({
        label: `mtf-liquidity:${p.tf}:${p.side}`, price: p.price, used: p === chosen,
        reason: `${p.source} — ${p.tf} ${p.side} pool @ ${roundToPair(spec, p.price)} ± ${profile.mtfLiquidityBufferAtr}× ATR (${spec.cls} profile)`,
      }));
      return { sl, basis, levelsUsed, capped };
    }
  }

  if (isSniperCandidate(candidate) && candidate.sniperWedge) {
    const w = candidate.sniperWedge;
    const anchor = isLong ? w.wedgeLow : w.wedgeHigh;
    const slRaw = isLong ? anchor - atrTf * SL_ZONE_ATR_MULT : anchor + atrTf * SL_ZONE_ATR_MULT;
    let sl = roundToPair(spec, slRaw); let capped: ProSlResult["capped"] = "exact";
    const dist = Math.abs(entryR - sl);
    if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
    else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
    const basis = candidate.concepts.has("sniper_wedge_breakout") ? "sniper-wedge-breakout" : "sniper-wedge-zone";
    return { sl, basis, levelsUsed: [{ label: basis, price: anchor, used: true, reason: `wedge ${isLong ? "low" : "high"} @ ${roundToPair(spec, anchor)} ± 1× ATR` }], capped };
  }

  if (isLiquidityCandidate(candidate, atrTf, entry)) {
    const lside: "buy_side" | "sell_side" | null = candidate.liquiditySide ?? (isLong ? "sell_side" : "buy_side");
    const anchor = candidate.price;
    const slRaw = isLong ? anchor - atrTf * SL_LIQUIDITY_ATR_MULT : anchor + atrTf * SL_LIQUIDITY_ATR_MULT;
    let sl = roundToPair(spec, slRaw); let capped: ProSlResult["capped"] = "exact";
    const dist = Math.abs(entryR - sl);
    if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
    else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
    const basis = lside === "sell_side" ? "liquidity-sweep-sell-side" : "liquidity-sweep-buy-side";
    return { sl, basis, levelsUsed: [{ label: basis, price: anchor, used: true, reason: `retail stop-hunt pool @ ${roundToPair(spec, anchor)} ± ${SL_LIQUIDITY_ATR_MULT}× ATR` }], capped };
  }

  type LevelCandidate = { label: string; price: number; bufferMult: number; reason: string; priority: number };
  const candidates: LevelCandidate[] = [];
  if (candidate.zone) {
    if (isLong) candidates.push({ label: "zone-bottom", price: candidate.zone.bottom, bufferMult: SL_ZONE_ATR_MULT, reason: `${candidate.zone.source} demand bottom`, priority: 3 });
    else candidates.push({ label: "zone-top", price: candidate.zone.top, bufferMult: SL_ZONE_ATR_MULT, reason: `${candidate.zone.source} supply top`, priority: 1 });
  }
  const obs: any[] = Array.isArray(ov.orderBlocks) ? ov.orderBlocks : [];
  for (const o of obs) {
    const top = Number(o?.top), bot = Number(o?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (isLong && o?.type === "bullish" && bot < entry) candidates.push({ label: "bullish-ob-bottom", price: bot, bufferMult: SL_OB_ATR_MULT, reason: "bullish OB bottom below entry", priority: 3 });
    else if (!isLong && o?.type === "bearish" && top > entry) candidates.push({ label: "bearish-ob-top", price: top, bufferMult: SL_OB_ATR_MULT, reason: "bearish OB top above entry", priority: 1 });
  }
  const internalObs: any[] = Array.isArray(ov.internalOrderBlocks) ? ov.internalOrderBlocks : [];
  for (const o of internalObs) {
    const top = Number(o?.top), bot = Number(o?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (isLong && o?.type === "bullish" && bot < entry) candidates.push({ label: "internal-bullish-ob-bottom", price: bot, bufferMult: SL_OB_ATR_MULT, reason: "internal bullish OB bottom below entry", priority: 3 });
    else if (!isLong && o?.type === "bearish" && top > entry) candidates.push({ label: "internal-bearish-ob-top", price: top, bufferMult: SL_OB_ATR_MULT, reason: "internal bearish OB top above entry", priority: 1 });
  }
  const swingObs: any[] = Array.isArray(ov.swingOrderBlocks) ? ov.swingOrderBlocks : [];
  for (const o of swingObs) {
    const top = Number(o?.top), bot = Number(o?.bottom); if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (isLong && o?.type === "bullish" && bot < entry) candidates.push({ label: "swing-bullish-ob-bottom", price: bot, bufferMult: SL_OB_ATR_MULT, reason: "swing bullish OB bottom below entry", priority: 3 });
    else if (!isLong && o?.type === "bearish" && top > entry) candidates.push({ label: "swing-bearish-ob-top", price: top, bufferMult: SL_OB_ATR_MULT, reason: "swing bearish OB top above entry", priority: 1 });
  }
  const fvgs: any[] = Array.isArray(ov.fvgs) ? ov.fvgs : [];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom), idx = Number(f?.index ?? 0);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (isFvgFilled({ top, bottom: bot, index: idx }, candles)) continue;
    if (isLong && f?.type === "bullish" && bot < entry) candidates.push({ label: "bullish-fvg-bottom", price: bot, bufferMult: SL_FVG_ATR_MULT, reason: "unfilled bullish FVG bottom below entry", priority: 2 });
    else if (!isLong && f?.type === "bearish" && top > entry) candidates.push({ label: "bearish-fvg-top", price: top, bufferMult: SL_FVG_ATR_MULT, reason: "unfilled bearish FVG top above entry", priority: 3 });
  }
  const liq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  for (const l of liq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    if (isLong && l?.type === "sell_side" && p < entry) candidates.push({ label: "sell-side-liquidity", price: p, bufferMult: SL_LIQUIDITY_ATR_MULT, reason: "sell-side liquidity pool below entry", priority: 4 });
    else if (!isLong && l?.type === "buy_side" && p > entry) candidates.push({ label: "buy-side-liquidity", price: p, bufferMult: SL_LIQUIDITY_ATR_MULT, reason: "buy-side liquidity pool above entry", priority: 4 });
  }
  candidates.push({ label: "candidate-price", price: candidate.price, bufferMult: 1.0, reason: "candidate price fallback", priority: 5 });

  type Computed = { label: string; level: number; stop: number; bufferMult: number; reason: string; priority: number; dist: number };
  const computedAll: Computed[] = candidates.map((c) => {
    const stop = roundToPair(spec, isLong ? c.price - atrTf * c.bufferMult : c.price + atrTf * c.bufferMult);
    return { label: c.label, level: c.price, stop, bufferMult: c.bufferMult, reason: c.reason, priority: c.priority, dist: Math.abs(entry - stop) };
  });
  let inRange = computedAll.filter((c) => c.dist >= minStop && c.dist <= maxStop);
  if (!inRange.length) inRange = computedAll;
  const sorted = inRange.slice().sort((a, b) => { if (a.priority !== b.priority) return a.priority - b.priority; return a.dist - b.dist; });
  const chosen = sorted[0];

  let sl = chosen.stop; let capped: ProSlResult["capped"] = "exact";
  const dist = Math.abs(entryR - sl);
  if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
  else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }

  const levelsUsed = computedAll.map((c) => ({ label: c.label, price: c.level, stopAfterBuffer: c.stop, bufferMult: c.bufferMult, used: c === chosen, reason: c.reason }));
  return { sl, basis: `nearest-safe:${chosen.label}`, levelsUsed, capped };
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
  const oType = orderTypeFor(direction, candidate.price, currentPrice);
  const orderType: OrderType = oType.type; const signalLabel: SignalLabel = oType.label; const side: "buy" | "sell" = oType.side;

  const isLiqPick = isLiquidityCandidate(candidate, atrTf, currentPrice);
  const isSniperPick = isSniperCandidate(candidate);
  const isVpPick = isVpCandidate(candidate);
  const isZonePick = !isLiqPick && !isSniperPick && !isVpPick && candidate.zone !== null;
  const zoneBuf = profile.zoneBufferAtr;
  // VP retest: sit ON the level (0.05×ATR), never 3×ATR away
  const entryBufferAtr = isVpPick ? 0.05 : isSniperPick ? zoneBuf : isLiqPick ? LIQUIDITY_ENTRY_BUFFER_ATR : isZonePick ? zoneBuf : ENTRY_BUFFER_ATR;
  const baseBuffer = atrTf * entryBufferAtr;

  let entryRaw: number;
  const pickedZone = candidate.zone;
  const isSupplyZoneShort = pickedZone && direction === "short" && pickedZone.type === "supply";
  const isDemandZoneLong = pickedZone && direction === "long" && pickedZone.type === "demand";
  if (isZonePick && isSupplyZoneShort) {
    entryRaw = pickedZone.bottom + atrTf * zoneBuf;
  } else if (isZonePick && isDemandZoneLong) {
    entryRaw = pickedZone.top - atrTf * zoneBuf;
  } else {
    if (direction === "long") { entryRaw = candidate.price + baseBuffer; }
    else { entryRaw = candidate.price - baseBuffer; }
  }

  const entryE = roundToPair(spec, entryRaw);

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
  const entryModeNote = isVpPick
    ? `Entry mode: VP RETEST LIMIT (vpKind=${candidate.vpKind ?? "vp"} · ${entryBufferAtr}× ATR buffer — sits ON the level)`
    : isZonePick && (isSupplyZoneShort || isDemandZoneLong)
      ? `Entry mode: ZONE-EDGE v16.2 LIMIT (inside ${pickedZone!.type} @ ${isSupplyZoneShort ? "bottom+" : "top−"}${zoneBuf}× ATR · ${spec.cls} profile)`
      : `Entry mode: ${isLiqPick ? "LIQUIDITY" : isSniperPick ? "SNIPER-WEDGE" : "GENERIC"} LIMIT @ ${entryBufferAtr}× ATR from candidate`;

  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: finalConfidence,
    score: Math.min(100, 60 + Math.min(candidate.score, 6) * 10),
    scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — MTF VP SNIPER ENGINE v17 (VP-priority directional retest, LIMIT ONLY)`,
      `Bias: ${bias.toUpperCase()} · alignment=${biasInfo.alignment} (${biasInfo.source})`,
      `Asset class: ${spec.cls} · vol profile: atrMult=${profile.atrMult} · minStop=${profile.minStopAtr} · maxStop=${profile.maxStopAtr} · slWick=${profile.slWickBufferAtr}+${LIQUIDITY_BUFFER_EXTRA_ATR} · mtfLiqBuf=${profile.mtfLiquidityBufferAtr} · zoneBuf=${profile.zoneBufferAtr}`,
      `MTF detail: H4=${biasInfo.detail.h4} · H1=${biasInfo.detail.h1} · M15=${biasInfo.detail.m15} · M5=${biasInfo.detail.m5}`,
      `SMC alignment: swing=${biasInfo.swingAlignment ?? "n/a"} · internal=${biasInfo.internalAlignment ?? "n/a"}`,
      `Entry tier: ${isVpPick ? `VP(${candidate.vpKind ?? "vp"})` : isSniperPick ? "SNIPER WEDGE" : isLiqPick ? "LIQUIDITY-SWEEP" : isZonePick ? "ZONE" : "OTHER"}`,
      entryModeNote,
      `Candidate level: ${roundToPair(spec, candidate.price)} · side=${side}`,
      `Confluence score: ${candidate.score} (capped at 6) · concepts: [${conceptList}]`,
      `Sources: ${candidate.sources.join(" | ")}`,
      `ATR(${input.timeframe}) = ${roundToPair(spec, atrTf)} · ATR% = ${(atrTf / currentPrice * 100).toFixed(3)}%`,
      `Entry = ${entryE} (buffer ${entryBufferAtr}× ATR = ${roundToPair(spec, baseBuffer)})`,
      `SL = ${stopLossE} · basis=${proSl.basis} · ${proSl.capped}`,
      `MTF liquidity pools scanned: ${mtfLiquidity.length}`,
      `Scale entries: ${scaleEntries.map((e) => `${e.price}@${e.allocationPct}%`).join(" | ")}`,
      `TP1 = ${tp1} [${ladder.tp1Source}]`,
      `TP2 = ${tp2} [${ladder.tp2Source}]`,
      `TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
      `Professional checks:`,
      ...adjustments.map((a) => `  · ${a.label} ${a.delta > 0 ? "+" : ""}${a.delta} — ${a.reason}`),
      `Confidence: ${baseConfidence} → ${finalConfidence}`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: signalZone, fibonacci: fibData, setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-mtf-atr-bias-locked-v17-vp-priority",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias,
      biasSource: biasInfo.source, directionLock: `bias ${bias} → ${direction}`,
      mtfAlignment: biasInfo.alignment, mtfDetail: biasInfo.detail,
      swingAlignment: biasInfo.swingAlignment ?? "n/a", internalAlignment: biasInfo.internalAlignment ?? "n/a",
      pickMode: mode, entryTier: isVpPick ? `vp-${candidate.vpKind ?? "vp"}` : isSniperPick ? "sniper-wedge" : isLiqPick ? "liquidity-sweep" : isZonePick ? "zone" : "other",
      entryMode: isVpPick ? "vp-retest-on-level" : isZonePick && (isSupplyZoneShort || isDemandZoneLong) ? "zone-edge-inside-limit" : "buffer-away-limit",
      vpKind: candidate.vpKind ?? null,
      entryBufferAtr, candidateLevel: roundToPair(spec, candidate.price),
      candidateDistance: roundToPair(spec, Math.abs(candidate.price - currentPrice)),
      candidateDistanceAtr: Number((Math.abs(candidate.price - currentPrice) / (atrTf || 1)).toFixed(3)),
      liquiditySide: candidate.liquiditySide ?? null,
      sniperWedge: candidate.sniperWedge ? { type: candidate.sniperWedge.type, direction: candidate.sniperWedge.direction, breakoutLevel: roundToPair(spec, candidate.sniperWedge.breakoutLevel), wedgeLow: roundToPair(spec, candidate.sniperWedge.wedgeLow), wedgeHigh: roundToPair(spec, candidate.sniperWedge.wedgeHigh), trendlineSwept: candidate.sniperWedge.trendlineSwept, failedStructure: candidate.sniperWedge.failedStructure } : null,
      confluenceScore: candidate.score, concepts: Array.from(candidate.concepts), sources: candidate.sources,
      assetClass: spec.cls, pipSize: spec.pipSize, decimals: spec.decimals,
      volProfile: { atrMult: profile.atrMult, minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr, tpLadder: profile.tpLadder, zoneBufferAtr: profile.zoneBufferAtr, slWickBufferAtr: profile.slWickBufferAtr, mtfLiquidityBufferAtr: profile.mtfLiquidityBufferAtr },
      currentAtr: roundToPair(spec, atrTf), m15Atr: roundToPair(spec, args.m15Atr),
      atrPct: Number((atrTf / currentPrice * 100).toFixed(3)),
      entryBufferAtrConst: ENTRY_BUFFER_ATR, zoneEntryBufferAtr: zoneBuf, liquidityEntryBufferAtr: LIQUIDITY_ENTRY_BUFFER_ATR, vpEntryBufferAtr: 0.05,
      slExtraAtr: SL_EXTRA_ATR, minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr,
      swingWickLookback: SWING_WICK_LOOKBACK, slWickBufferAtr: profile.slWickBufferAtr,
      mtfLiquidityPoolCount: mtfLiquidity.length,
      baseBuffer: roundToPair(spec, baseBuffer),
      slBasis: proSl.basis, slCapped: proSl.capped, slExact: stopLossE, slLevelsUsed: proSl.levelsUsed,
      slZoneSource: realZone?.source ?? null, slZoneTop: realZone ? roundToPair(spec, realZone.top) : null, slZoneBottom: realZone ? roundToPair(spec, realZone.bottom) : null,
      slAnchor: proSl.basis.startsWith("institutional-zone-") ? { mode: proSl.basis, zoneTop: realZone ? roundToPair(spec, realZone.top) : null, zoneBottom: realZone ? roundToPair(spec, realZone.bottom) : null, bufferAtr: profile.zoneBufferAtr } : null,
      scaleEntries,
      mtfCascade,
      tpMethod: "fixed-risk-multiples-1.5-3-5",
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
  const side: "buy" | "sell" = direction === "long" ? "buy" : "sell";
  const signalLabel: SignalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
  const entryE = roundToPair(spec, lock.entry);
  const stopLossE = roundToPair(spec, lock.sl);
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
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType: "limit", signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: "MEDIUM", score: 70, scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — LOCKED from previous signal (tier=${lock.tier})`,
      `Bias: ${biasInfo.bias.toUpperCase()} · alignment=${biasInfo.alignment}`,
      `Entry = ${entryE} · SL = ${stopLossE} · risk = ${roundToPair(spec, risk)}`,
      `TP1 = ${tp1} · TP2 = ${tp2} · TP3 = ${tp3}`,
      `R:R = ${riskReward.join(" / ")}`,
    ],
    zone: null, fibonacci: fibData, setupStatus: "locked",
    institutional: {
      engine: "vp-sniper-mtf-atr-bias-locked-v17-vp-priority",
      timeframe: input.timeframe, side, signalLabel, orderType: "limit", direction, bias: biasInfo.bias,
      biasSource: biasInfo.source, mtfAlignment: biasInfo.alignment,
      pickMode: "previous-signal-lock", entryTier: lock.tier,
      lock, atrTf: roundToPair(spec, atrTf), m15Atr: roundToPair(spec, m15Atr),
      volProfile: profile, currentPrice: roundToPair(spec, currentPrice),
      htfAligned: (direction === "long" && biasInfo.bias === "bullish") || (direction === "short" && biasInfo.bias === "bearish"),
      htfCounterTrend: false, lowConfluence: false,
    },
  };
}

// ===== UNMITIGATED ZONE COLLECTION (v17: POC virtual zones bypass mitigation) =====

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

  // ===== v17: POC virtual zones — bypass mitigation so POC retest always fires =====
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

  const zoneBuf = atrTf * profile.zoneBufferAtr;
  const isDemand = zone.type === "demand";
  const direction: SignalDirection = isDemand ? "long" : "short";
  const side: "buy" | "sell" = isDemand ? "buy" : "sell";

  const entryRaw = isDemand ? zone.top - zoneBuf : zone.bottom + zoneBuf;
  const entryE = roundToPair(spec, entryRaw);

  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = isDemand ? "BUY LIMIT" : "SELL LIMIT";

  if (isDemand && entryE >= currentPrice) return null;
  if (!isDemand && entryE <= currentPrice) return null;

  const candidateForSl: CandidateLevel = {
    price: isDemand ? zone.top : zone.bottom,
    side, concepts: new Set<ConceptTag>(["sd"]),
    sources: [zone.source], score: 0, freshnessPenalty: 0,
       zone: { type: zone.type, top: zone.top, bottom: zone.bottom, formedAt: zone.formedAt, source: (zone.source === "POC_SUPPORT" || zone.source === "POC_RESISTANCE" ? zone.source : "sdZones") as RealZoneSource },
    liquiditySide: null, sniperWedge: null, vpKind: null,
  };

  const mtfLiquidity = collectAllTimeframeLiquidity({ input, currentPrice });
  const proSl = computeProfessionalSl({
    direction, entry: entryE, atrTf,
    candidate: candidateForSl,
    overlays: input.overlays,
    candles,
    spec,
    mtfLiquidity,
    profile,
    input,
  });
  const stopLossE = proSl.sl;
  const risk = Math.abs(entryE - stopLossE);

  const gate = runSniperGate(candles, atrTf, direction);
  const sniperMode = input.sniperMode ?? "scoring";
  const mtfCascade = scanMtfSniperCascade(input, candles, atrTf);

  if (sniperMode === "strict" && !gate.confirmed) return null;

  const isCounterTrend =
    (isDemand && biasInfo.bias === "bearish") ||
    (!isDemand && biasInfo.bias === "bullish");
  if (isCounterTrend && !gate.confirmed) return null;

  const ladder = buildTpLadder({ input, candles, side, entry: entryE, risk, spec, preferStructural: false, profile });
  const tp1 = ladder.tp1, tp2 = ladder.tp2, tp3 = ladder.tp3, tp4 = ladder.tp4;

  const vpForScale = (input.overlays as any)?.volumeProfile ?? (input.m15Overlays as any)?.volumeProfile ?? null;
  const scaleEntries = buildScaleEntries({ direction, entry: entryE, zone: { top: zone.top, bottom: zone.bottom }, spec, atrTf, vp: vpForScale });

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
  const lastCandle = candles[candles.length - 1];
  const baseConfidenceValue = biasInfo.alignment === "full" ? 2 : biasInfo.alignment === "partial" ? 1 : 0;
  const baseConfidence: Confidence = valueToConfidence(baseConfidenceValue);
  const checks = runProfessionalChecks({ direction, entry: entryE, currentPrice, candles, overlays: input.overlays, spec });
  const adjustments: CheckAdjustment[] = [];
  if (biasInfo.alignment === "conflict") adjustments.push({ label: "mtfConflict", delta: -1, reason: `MTF alignment=conflict (${biasInfo.source})` });
  if (gate.confirmed) adjustments.push({ label: "sniperGate", delta: +1, reason: `sniper confirmed (sweep=${gate.sweepSide}, disp=${gate.displacementAtrRatio.toFixed(2)}× ATR, MSS=${gate.structureShiftDirection})` });
  else adjustments.push({ label: "sniperGate", delta: -1, reason: `sniper NOT confirmed (sweep=${gate.sweepDetected}, disp=${gate.displacementDetected}, MSS=${gate.structureShifted})` });
  if (mtfCascade.cascade) adjustments.push({ label: "mtfCascade", delta: +1, reason: `H1/M15 cascade confirmed` });
  for (const adj of checks.allAdjustments) adjustments.push(adj);
  let confValue = baseConfidenceValue; for (const a of adjustments) confValue += a.delta;
  confValue = Math.max(0, Math.min(2, confValue)); const finalConfidence = valueToConfidence(confValue);

  const isPocZone = zone.source === "POC_SUPPORT" || zone.source === "POC_RESISTANCE";

  const signalZone: SupplyDemandZone = {
    type: zone.type,
    top: roundToPair(spec, zone.top),
    bottom: roundToPair(spec, zone.bottom),
    index: 0,
    formedAt: zone.formedAt,
    swingHigh: zone.top,
    swingLow: zone.bottom,
    distanceToPrice: Math.abs((zone.top + zone.bottom) / 2 - currentPrice),
    atZone: currentPrice >= zone.bottom && currentPrice <= zone.top,
  } as SupplyDemandZone;

  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: finalConfidence,
    score: gate.confirmed ? 85 : 70,
    scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — MTF VP SNIPER ENGINE v17 (ZONE-FIRST + POC RETEST, LIMIT ONLY)`,
      `Bias: ${biasInfo.bias.toUpperCase()} · alignment=${biasInfo.alignment} (${biasInfo.source})`,
      `Zone: ${zone.type} [${roundToPair(spec, zone.bottom)} – ${roundToPair(spec, zone.top)}] · source=${zone.source}${isPocZone ? " ← POC retest (mitigation bypassed)" : ""}`,
      `Asset class: ${spec.cls} · vol profile: atrMult=${profile.atrMult} · minStop=${profile.minStopAtr} · maxStop=${profile.maxStopAtr} · zoneBuf=${profile.zoneBufferAtr}`,
      `Sniper gate: sweep=${gate.sweepDetected} (${gate.sweepSide ?? "n/a"}) · reclaim=${gate.reclaimed} · displacement=${gate.displacementDetected} (${gate.displacementAtrRatio.toFixed(2)}× ATR) · MSS=${gate.structureShifted} (${gate.structureShiftDirection ?? "n/a"})`,
      `Sniper confirmed: ${gate.confirmed ? "YES ✓" : "NO — zone-only entry"}`,
      `MTF cascade: H1=${mtfCascade.h1Sweep}/${mtfCascade.h1Displacement} · M15=${mtfCascade.m15Sweep}/${mtfCascade.m15Displacement} · cascade=${mtfCascade.cascade}`,
      `Counter-trend: ${isCounterTrend ? "YES" : "NO"} · confirmed=${gate.confirmed}`,
      `Entry = ${entryE} (LIMIT) · SL = ${stopLossE} · risk = ${roundToPair(spec, risk)} · basis=${proSl.basis} · ${proSl.capped}`,
      `SL anchor levels used: ${proSl.levelsUsed.filter((l) => l.used).map((l) => `${l.label}@${l.price}`).join(" | ") || "zone-edge"}`,
      `Scale entries: ${scaleEntries.map((e) => `${e.price}@${e.allocationPct}%`).join(" | ")}`,
      `TP1 = ${tp1} [${ladder.tp1Source}] · TP2 = ${tp2} [${ladder.tp2Source}] · TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
      `Confidence: ${baseConfidence} → ${finalConfidence}`,
      `Confidence adjustments: ${adjustments.map((a) => `${a.label}${a.delta > 0 ? "+" : ""}${a.delta}`).join(", ") || "none"}`,
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: signalZone, fibonacci: fibData, setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-mtf-atr-bias-locked-v17-zone-first-poc-retest",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias: biasInfo.bias,
      biasSource: biasInfo.source, directionLock: `bias ${biasInfo.bias} → ${direction}`,
      mtfAlignment: biasInfo.alignment, mtfDetail: biasInfo.detail,
      swingAlignment: biasInfo.swingAlignment ?? "n/a", internalAlignment: biasInfo.internalAlignment ?? "n/a",
      pickMode: "zone-first-limit", entryTier: isPocZone ? "poc-zone" : "zone", entryBufferAtr: profile.zoneBufferAtr,
      candidateLevel: roundToPair(spec, isDemand ? zone.top : zone.bottom),
      candidateDistance: roundToPair(spec, Math.abs((isDemand ? zone.top : zone.bottom) - currentPrice)),
      candidateDistanceAtr: Number((Math.abs((isDemand ? zone.top : zone.bottom) - currentPrice) / (atrTf || 1)).toFixed(3)),
      liquiditySide: null, sniperWedge: null, vpKind: isPocZone ? "poc" : null,
      confluenceScore: gate.confirmed ? 6 : 4,
      concepts: gate.confirmed ? ["sd", "sniper-confirmed"] : ["sd"],
      sources: [zone.source],
      assetClass: spec.cls, pipSize: spec.pipSize, decimals: spec.decimals,
      volProfile: { atrMult: profile.atrMult, minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr, tpLadder: profile.tpLadder, zoneBufferAtr: profile.zoneBufferAtr, slWickBufferAtr: profile.slWickBufferAtr, mtfLiquidityBufferAtr: profile.mtfLiquidityBufferAtr },
      currentAtr: roundToPair(spec, atrTf),
      atrPct: Number((atrTf / currentPrice * 100).toFixed(3)),
      minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr,
      slBasis: proSl.basis, slCapped: proSl.capped, slExact: stopLossE, slLevelsUsed: proSl.levelsUsed,
      slZoneSource: zone.source, slZoneTop: roundToPair(spec, zone.top), slZoneBottom: roundToPair(spec, zone.bottom),
      slAnchor: { mode: proSl.basis, zoneTop: roundToPair(spec, zone.top), zoneBottom: roundToPair(spec, zone.bottom), bufferAtr: profile.zoneBufferAtr },
      sniperConfirmed: gate.confirmed,
      sniperSweep: gate.sweepDetected ? { side: gate.sweepSide, sweepPrice: gate.sweepPrice, reclaimed: gate.reclaimed } : null,
      sniperDisplacement: gate.displacementDetected ? { direction: gate.displacementDirection, bodyAtrRatio: gate.displacementAtrRatio } : null,
      sniperMSS: gate.structureShifted ? { direction: gate.structureShiftDirection, brokenLevel: gate.structureBrokenLevel } : null,
      mtfCascade,
      scaleEntries,
      tpMethod: "fixed-risk-multiples-1.5-3-5",
      tp1Source: ladder.tp1Source, tp2Source: ladder.tp2Source, tp3Source: ladder.tp3Source,
      tpMultiplier: FIXED_TP1_RISK_MULT,
      tpMultiples: [FIXED_TP1_RISK_MULT, FIXED_TP2_RISK_MULT, FIXED_TP3_RISK_MULT, FIXED_TP3_RISK_MULT],
      tp1UpperBound: TP1_RISK_UPPER_BOUND, sniperMinRR: SNIPER_MIN_RR,
      currentPrice: roundToPair(spec, currentPrice),
      h1Trend: input.mtf?.h1Structure?.trend ?? "n/a", h4Trend: input.mtf?.h4Structure?.trend ?? "n/a",
      htfAligned: (direction === "long" && biasInfo.bias === "bullish") || (direction === "short" && biasInfo.bias === "bearish"),
      htfCounterTrend: isCounterTrend, lowConfluence: false,
      professionalChecks: checks,
      confidenceBreakdown: { start: baseConfidence, startValue: baseConfidenceValue, baseSource: `mtfAlignment=${biasInfo.alignment} → ${baseConfidence}`, adjustments, finalValue: confValue, final: finalConfidence },
    },
  };
}

// ===== STRICT MODE SKIP ====================================================
function shouldSkipInStrictMode(args: {
  mode: SniperMode;
  biasInfo: MtfBiasResult;
  pickMode: string;
  slCapped: string;
  finalConfidence: Confidence;
}): { skip: boolean; reasons: string[] } {
  const { mode, biasInfo, pickMode, slCapped, finalConfidence } = args;
  if (mode !== "strict") return { skip: false, reasons: [] };
  const reasons: string[] = [];
  if (biasInfo.alignment === "conflict") reasons.push("mtf-conflict");
  if (biasInfo.alignment === "single-tf") reasons.push("single-tf-bias");
  if (pickMode === "counter-stop-fallback" || pickMode === "hard-fallback") reasons.push(`pickMode=${pickMode}`);
  if (slCapped !== "exact") reasons.push(`slCapped=${slCapped}`);
  if (finalConfidence === "WEAK") reasons.push("confidence=WEAK");
  return { skip: reasons.length > 0, reasons };
}

// ===== EXPORTED ENTRY POINTS ==============================================

export function buildInstitutionalSignals(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { currentPrice, pair, timeframe } = input;
  const spec = classifyPair(pair);
  const mode: SniperMode = input.sniperMode ?? "scoring";
  const profile = getVolProfile(spec);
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

  const atrTf = calcATR(candles, 14) || currentPrice * 0.001;
  const m15Atr = input.m15Candles && input.m15Candles.length >= 15 ? calcATR(input.m15Candles, 14) : 0;
  const biasInfo = resolveMtfBias({ input, currentPrice, candles });

  const lock = input.previousSignal ?? null;
  if (isLockStillValid(lock, biasInfo.bias, currentPrice)) {
    const lockedSig = buildLockedSignal({ lock: lock!, input, spec, atrTf, m15Atr, tfCandles: candles, biasInfo, profile });
    return {
      setup: lockedSig,
      reason: `${timeframe} LOCKED ${lockedSig.signalLabel} @ ${lockedSig.entry} · SL ${lockedSig.stopLoss} · TP1 ${lockedSig.takeProfit1}`,
      notes: lockedSig.notes,
      setups: [lockedSig],
      demandSignal: lockedSig.direction === "long" ? lockedSig : null,
      supplySignal: lockedSig.direction === "short" ? lockedSig : null,
    };
  }

  const unmitigated = collectUnmitigatedZones(input, candles);
  const demandZones = unmitigated.filter((z) => z.type === "demand");
  const supplyZones = unmitigated.filter((z) => z.type === "supply");

  let buySig: TradingSignal | null = null;
  for (const z of demandZones) {
    const sig = buildZoneSignal({ zone: z, input, candles, spec, profile, atrTf, biasInfo });
    if (sig) { buySig = sig; break; }
  }

  let sellSig: TradingSignal | null = null;
  for (const z of supplyZones) {
    const sig = buildZoneSignal({ zone: z, input, candles, spec, profile, atrTf, biasInfo });
    if (sig) { sellSig = sig; break; }
  }

  if (mode === "strict") {
    const strictSkip = (sig: TradingSignal | null): boolean => {
      if (!sig) return false;
      if (sig.confidence === "WEAK") return true;
      if ((sig.institutional as any)?.slCapped !== "exact") return true;
      if ((sig.institutional as any)?.sniperConfirmed !== true) return true;
      return false;
    };
    if (strictSkip(buySig)) buySig = null;
    if (strictSkip(sellSig)) sellSig = null;
  }

  if (buySig || sellSig) {
    const setups: TradingSignal[] = [];
    if (buySig) setups.push(buySig);
    if (sellSig) setups.push(sellSig);
    const primary = buySig ?? sellSig!;
    const parts: string[] = [];
    if (buySig) parts.push(`BUY LIMIT @ ${buySig.entry} (SL ${buySig.stopLoss})`);
    if (sellSig) parts.push(`SELL LIMIT @ ${sellSig.entry} (SL ${sellSig.stopLoss})`);
    return {
      setup: primary,
      reason: `${timeframe} ZONE-FIRST v17 [bias=${biasInfo.bias} · align=${biasInfo.alignment}]: ${parts.join(" | ")}`,
      notes: primary.notes,
      setups,
      demandSignal: buySig,
      supplySignal: sellSig,
    };
  }

  const candidatesRaw = buildCandidates({ input, currentPrice, candles, spec, bias: biasInfo.bias, atrTf, profile });
  const tolerance = Math.max(atrTf * 0.25, currentPrice * 0.00005);
  const candidates = mergeCandidates(candidatesRaw, tolerance);

  if (!candidates.length) {
    return {
      setup: null,
      reason: `${timeframe}: no unmitigated zones and no candidate levels — nothing to trade.`,
      notes: [`bias=${biasInfo.bias} alignment=${biasInfo.alignment}`, `candidates=0`],
      setups: [], demandSignal: null, supplySignal: null,
    };
  }

  const { picked, mode: pickMode } = pickSniperLevel({ candidates, currentPrice, currentAtr: atrTf, m15Atr, bias: biasInfo.bias });

  const setup = buildSignalFromCandidate({ candidate: picked, input, spec, atrTf, m15Atr, tfCandles: candles, biasInfo, mode: pickMode, profile });

  const skipCheck = shouldSkipInStrictMode({ mode, biasInfo, pickMode, slCapped: (setup.institutional as any)?.slCapped ?? "exact", finalConfidence: setup.confidence });
  if (skipCheck.skip) {
    return {
      setup: null,
      reason: `${timeframe}: candidate setup skipped in strict mode (${skipCheck.reasons.join(", ")})`,
      notes: [`bias=${biasInfo.bias} alignment=${biasInfo.alignment}`, `pickMode=${pickMode}`, `skipReasons=${skipCheck.reasons.join(",")}`],
      setups: [], demandSignal: null, supplySignal: null,
    };
  }

  return {
    setup,
    reason: `${timeframe} ${setup.signalLabel} @ ${setup.entry} · SL ${setup.stopLoss} · TP1 ${setup.takeProfit1}`,
    notes: setup.notes,
    setups: [setup],
    demandSignal: setup.direction === "long" ? setup : null,
    supplySignal: setup.direction === "short" ? setup : null,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}