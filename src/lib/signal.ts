// src/lib/signal.ts
// VP + SMC + PRICE-ACTION + LIQUIDITY + ORDER-FLOW SNIPER ENGINE
// MTF-AWARE, ATR-SIZED, ALWAYS ONE SIGNAL
//
// ALWAYS ONE SIGNAL:
//   - exactly one order per analysis
//   - always BUY LIMIT or SELL LIMIT (never stop, never neutral, never null
//     unless candles are empty or current price is invalid)
//   - confidence reflects how many professional checks passed
//
// PROFESSIONAL CHECKS (as confidence adjusters, NOT hard gates):
//   1. Premium/discount  — long in premium = −1, short in discount = −1
//   2. BOS/CHoCH         — last structure event opposing = −1, none = −1
//   3. Liquidity sweep   — recent reclaimed sweep aligned = +1, none = −1
//   4. Proxy order flow  — net candle delta opposing = −1
//   5. VP order flow     — bin buy/sell volume opposing = −1
//
// ATR-SIZED DISTANCES:
//   entry buffer   = atrTf × 3.0
//   SL extra       = atrTf × 1.0
//   min stop       = atrTf × 0.3
//   max stop       = atrTf × 3.0
//   sniper max     = min(atrTf × 2, m15Atr × 2)
//   sniper hardcap = atrTf × 4
//
// PROFESSIONAL SL — picks the FARTHEST structural invalidation in the trade direction:
//   BUY LIMIT → SL = min(demand zone bottom, sell-side liq below, bullish OB bottom,
//                       FVG bottom, recent swing low) − 1× ATR
//   SELL LIMIT → SL = max(supply zone top, buy-side liq above, bearish OB top,
//                         FVG top, recent swing high) + 1× ATR
//   Capped at entry ∓ 3× ATR — `slCapped` metadata tells you if the cap fired.
//
// TP LADDER — unmitigated targets from M5 + M15 + H4/H1 structures:
//   TP1 ≥ 1.5× risk, TP2 ≥ 3× risk, TP3 ≥ 6× risk (ratio gates)
//   Sources: unswept liquidity, unmitigated S&D zones, unfilled FVGs, VP levels,
//            H4/H1 swing levels
//   Falls back to entry ± ratio if no unmitigated target qualifies.
//
// BIAS (never neutral): H4 → H1 → M15 → M5 weighted vote; falls through to
// price-vs-VAH/VAL then last candle direction.

import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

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
}

function classifyPair(pair: string): PairSpec {
  const p = pair.toUpperCase().replace(/[^A-Z0-9]/g, "");

  if (p.includes("XAU")) return { cls: "gold", pipSize: 0.01, decimals: 2 };
  if (p.includes("XAG")) return { cls: "silver", pipSize: 0.01, decimals: 3 };
  if (p.includes("USOIL") || p.includes("UKOIL") || p.includes("WTI") || p.includes("BRENT") || p.includes("XTI") || p.includes("XBR")) {
    return { cls: "oil", pipSize: 0.001, decimals: 3 };
  }
  if (p.includes("US30") || p.includes("DOW") || p.includes("DJ")) {
    return { cls: "index", pipSize: 1, decimals: 1 };
  }
  if (p.includes("NAS100") || p.includes("USTEC") || p.includes("SPX500") || p.includes("US500") || p.includes("GER40") || p.includes("DE40") || p.includes("UK100") || p.includes("JP225") || p.includes("NIKKEI")) {
    return { cls: "index", pipSize: 1, decimals: 2 };
  }
  if (p.includes("BTC")) return { cls: "crypto", pipSize: 0.1, decimals: 2 };
  if (p.includes("ETH")) return { cls: "crypto", pipSize: 0.1, decimals: 2 };
  if (p.includes("JPY")) return { cls: "jpy", pipSize: 0.01, decimals: 3 };
  if (p.length === 6 && !/[0-9]/.test(p) && p !== "XAUUSD" && p !== "XAGUSD") {
    return { cls: "fx", pipSize: 0.0001, decimals: 5 };
  }
  return { cls: "unknown", pipSize: 0.0001, decimals: 5 };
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

// ===== ATR-BASED SIZING ===================================================
const ENTRY_BUFFER_ATR = 3.0;
const SL_EXTRA_ATR     = 1.0;
const MIN_STOP_ATR     = 0.3;
const MAX_STOP_ATR     = 3.0;

const TP1_RISK_MULTIPLIER = 1.5;
const TP2_RISK_MULTIPLIER = 3.0;
const TP3_RISK_MULTIPLIER = 6.0;

const SNIPER_MAX_ATR_MULT  = 2.0;
const SNIPER_HARD_ATR_MULT = 4.0;

const SWEEP_LOOKBACK_CANDLES = 30;    // "recent" sweep window
const BOS_LOOKBACK_EVENTS    = 3;     // last N structure events to consider
const ORDER_FLOW_CANDLES     = 5;     // candles for proxy net volume delta

// ===== REAL ZONE TYPE =====================================================

type RealZoneSource = "sdZones" | "smcSupplyDemand";

interface RealZone {
  type: "demand" | "supply";
  top: number;
  bottom: number;
  formedAt: number;
  source: RealZoneSource;
}

// ===== CANDIDATE LEVEL TYPES ==============================================

type ConceptTag =
  | "vp" | "sd" | "smc_sd" | "ob" | "fvg" | "liq" | "pa"
  | "mtf_m15_vp" | "mtf_m15_sd" | "mtf_m15_smc_sd" | "mtf_m15_ob" | "mtf_m15_fvg" | "mtf_m15_liq"
  | "mtf_m5_vp" | "mtf_m5_sd" | "mtf_m5_smc_sd" | "mtf_m5_ob" | "mtf_m5_fvg" | "mtf_m5_liq"
  | "mtf_h4" | "mtf_h1";

interface CandidateLevel {
  price: number;
  side: "buy" | "sell";
  concepts: Set<ConceptTag>;
  sources: string[];
  score: number;
  freshnessPenalty: number;
  zone: RealZone | null;
}

// ===== CANDIDATE PUSHERS ==================================================

function pushCandidate(
  cands: CandidateLevel[],
  currentPrice: number,
  price: number,
  concept: ConceptTag,
  source: string,
  zone: RealZone | null = null,
): void {
  if (!Number.isFinite(price) || price <= 0) return;
  if (Math.abs(price - currentPrice) < 1e-9) return;
  const side: "buy" | "sell" = price < currentPrice ? "buy" : "sell";
  cands.push({
    price,
    side,
    concepts: new Set([concept]),
    sources: [source],
    score: 0,
    freshnessPenalty: 0,
    zone,
  });
}

function addOverlayCandidates(
  cands: CandidateLevel[],
  currentPrice: number,
  overlays: any,
  prefix: "tf" | "m15" | "m5",
  spec: PairSpec,
): void {
  if (!overlays) return;
  const ov = overlays;
  const tag = (c: string): ConceptTag => {
    if (prefix === "tf") return c as ConceptTag;
    return `${prefix}_${c}` as ConceptTag;
  };
  const label = prefix === "tf" ? "TF" : prefix === "m15" ? "M15" : "M5";

  const vp = ov.volumeProfile;
  if (vp) {
    if (Number.isFinite(vp.vah)) pushCandidate(cands, currentPrice, vp.vah, tag("vp"), `${label}.VP.VAH ${roundToPair(spec, vp.vah)}`);
    if (Number.isFinite(vp.poc)) pushCandidate(cands, currentPrice, vp.poc, tag("vp"), `${label}.VP.POC ${roundToPair(spec, vp.poc)}`);
    if (Number.isFinite(vp.val)) pushCandidate(cands, currentPrice, vp.val, tag("vp"), `${label}.VP.VAL ${roundToPair(spec, vp.val)}`);
  }

  const sdZones: any[] = Array.isArray(ov.sdZones) ? ov.sdZones : [];
  for (const z of sdZones) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    const type: "demand" | "supply" = z?.type === "supply" ? "supply" : "demand";
    const formedAt = Number(z?.formedAt ?? z?.time ?? 0);
    const realZone: RealZone = { type, top, bottom: bot, formedAt, source: "sdZones" };
    pushCandidate(cands, currentPrice, top, tag("sd"), `${label}.SD top (${z?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, tag("sd"), `${label}.SD bottom (${z?.type ?? "?"})`, realZone);
  }

  const smcSD: any[] = Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [];
  for (const z of smcSD) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    const type: "demand" | "supply" = z?.type === "supply" ? "supply" : "demand";
    const formedAt = Number(z?.formedAt ?? z?.time ?? 0);
    const realZone: RealZone = { type, top, bottom: bot, formedAt, source: "smcSupplyDemand" };
    pushCandidate(cands, currentPrice, top, tag("smc_sd"), `${label}.SMC-SD top (${z?.type ?? "?"})`, realZone);
    pushCandidate(cands, currentPrice, bot, tag("smc_sd"), `${label}.SMC-SD bottom (${z?.type ?? "?"})`, realZone);
  }

  const obs: any[] = Array.isArray(ov.orderBlocks) ? ov.orderBlocks : [];
  for (const o of obs) {
    const top = Number(o?.top), bot = Number(o?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, tag("ob"), `${label}.OB top (${o?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, tag("ob"), `${label}.OB bottom (${o?.type ?? "?"})`);
  }

  const fvgs: any[] = Array.isArray(ov.fvgs) ? ov.fvgs : [];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, tag("fvg"), `${label}.FVG top (${f?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, tag("fvg"), `${label}.FVG bottom (${f?.type ?? "?"})`);
  }

  const liq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  for (const l of liq) {
    const price = Number(l?.price);
    if (!Number.isFinite(price)) continue;
    pushCandidate(cands, currentPrice, price, tag("liq"), `${label}.Liquidity (${l?.type ?? "?"})`);
  }
}

function addStructureCandidates(
  cands: CandidateLevel[],
  currentPrice: number,
  structure: any,
  tag: "mtf_h4" | "mtf_h1",
  label: string,
  spec: PairSpec,
): void {
  if (!structure) return;
  const hi = structure.lastSwingHigh;
  const lo = structure.lastSwingLow;
  if (hi && Number.isFinite(Number(hi.price))) {
    pushCandidate(cands, currentPrice, Number(hi.price), tag, `${label} lastSwingHigh ${roundToPair(spec, Number(hi.price))}`);
  }
  if (lo && Number.isFinite(Number(lo.price))) {
    pushCandidate(cands, currentPrice, Number(lo.price), tag, `${label} lastSwingLow ${roundToPair(spec, Number(lo.price))}`);
  }
  const events: any[] = Array.isArray(structure.events) ? structure.events : [];
  for (const ev of events.slice(-3)) {
    const lvl = Number(ev?.level);
    if (Number.isFinite(lvl)) {
      pushCandidate(cands, currentPrice, lvl, tag, `${label} event ${ev?.kind ?? "?"} @ ${roundToPair(spec, lvl)}`);
    }
  }
}

// ===== BUILD ALL CANDIDATES ===============================================

function buildCandidates(args: {
  input: InstitutionalSignalInput;
  currentPrice: number;
  candles: Candle[];
  spec: PairSpec;
}): CandidateLevel[] {
  const { input, currentPrice, candles, spec } = args;
  const cands: CandidateLevel[] = [];

  addOverlayCandidates(cands, currentPrice, input.overlays, "tf", spec);
  if (input.m15Overlays) addOverlayCandidates(cands, currentPrice, input.m15Overlays, "m15", spec);
  if (input.m5Overlays && input.m5Overlays !== input.overlays) {
    addOverlayCandidates(cands, currentPrice, input.m5Overlays, "m5", spec);
  }
  addStructureCandidates(cands, currentPrice, input.mtf?.h4Structure, "mtf_h4", "H4", spec);
  addStructureCandidates(cands, currentPrice, input.mtf?.h1Structure, "mtf_h1", "H1", spec);

  const last = candles[candles.length - 1];
  if (last) {
    pushCandidate(cands, currentPrice, last.high, "pa", "PA last-candle high");
    pushCandidate(cands, currentPrice, last.low, "pa", "PA last-candle low");
  }

  return cands;
}

// ===== MERGE ==============================================================

function mergeCandidates(cands: CandidateLevel[], tolerance: number): CandidateLevel[] {
  if (!cands.length) return [];
  const sorted = cands.slice().sort((a, b) => a.price - b.price);
  const merged: CandidateLevel[] = [];

  let cur = { ...sorted[0], concepts: new Set(sorted[0].concepts), sources: [...sorted[0].sources] };
  let curSum = sorted[0].price;
  let curCount = 1;
  let curZone: RealZone | null = sorted[0].zone;
  let curZoneEdgeDist = sorted[0].zone
    ? Math.min(
        Math.abs(sorted[0].price - sorted[0].zone.top),
        Math.abs(sorted[0].price - sorted[0].zone.bottom),
      )
    : Number.POSITIVE_INFINITY;

  const flush = () => {
    cur.price = curSum / curCount;
    cur.score = cur.concepts.size - cur.freshnessPenalty;
    cur.zone = curZone;
    merged.push(cur);
  };

  for (let i = 1; i < sorted.length; i++) {
    const c = sorted[i];
    if (c.price - cur.price <= tolerance) {
      for (const t of c.concepts) cur.concepts.add(t);
      cur.sources.push(...c.sources);
      cur.freshnessPenalty += c.freshnessPenalty;
      curSum += c.price;
      curCount += 1;

      if (c.zone) {
        const edgeDist = Math.min(
          Math.abs(c.price - c.zone.top),
          Math.abs(c.price - c.zone.bottom),
        );
        if (edgeDist < curZoneEdgeDist) {
          curZone = c.zone;
          curZoneEdgeDist = edgeDist;
        }
      }
    } else {
      flush();
      cur = { ...c, concepts: new Set(c.concepts), sources: [...c.sources] };
      curSum = c.price;
      curCount = 1;
      curZone = c.zone;
      curZoneEdgeDist = c.zone
        ? Math.min(Math.abs(c.price - c.zone.top), Math.abs(c.price - c.zone.bottom))
        : Number.POSITIVE_INFINITY;
    }
  }
  flush();

  for (const m of merged) {
    if (!m.zone) {
      const contributors = cands.filter((c) => Math.abs(c.price - m.price) <= tolerance);
      const withZone = contributors.find((c) => c.zone);
      if (withZone) m.zone = withZone.zone;
    }
  }

  return merged;
}

// ===== MTF BIAS (never neutral) ===========================================

interface MtfBiasResult {
  bias: "bullish" | "bearish";
  source: string;
  alignment: "full" | "partial" | "conflict" | "single-tf";
  detail: { h4: string; h1: string; m15: string; m5: string };
}

function resolveMtfBias(args: {
  input: InstitutionalSignalInput;
  currentPrice: number;
  candles: Candle[];
}): MtfBiasResult {
  const { input, currentPrice, candles } = args;
  const h4 = String(input.mtf?.h4Structure?.trend ?? "neutral").toLowerCase();
  const h1 = String(input.mtf?.h1Structure?.trend ?? "neutral").toLowerCase();
  const m15 = String(input.mtf?.m15Structure?.trend ?? "neutral").toLowerCase();
  const last = candles[candles.length - 1];
  const m5 = last ? (last.is_green ? "bullish" : "bearish") : "neutral";

  const detail = { h4, h1, m15, m5 };

  let bull = 0;
  let bear = 0;
  const weight = { h4: 4, h1: 3, m15: 2, m5: 1 };
  for (const [k, w] of Object.entries(weight) as [keyof typeof weight, number][]) {
    const v = detail[k];
    if (v === "bullish") bull += w;
    else if (v === "bearish") bear += w;
  }

  const totalVotes = bull + bear;

  if (totalVotes === 0) {
    return resolveBiasFallback({ currentPrice, overlays: input.overlays, candles });
  }

  const bias: "bullish" | "bearish" = bull >= bear ? "bullish" : "bearish";

  const htfAllAgree =
    (h4 === bias && h1 === bias && m15 === bias) ||
    (h4 === bias && h1 === bias) ||
    (h4 === bias && m15 === bias);
  const anyOppose = (h4 !== "neutral" && h4 !== bias) || (h1 !== "neutral" && h1 !== bias) || (m15 !== "neutral" && m15 !== bias);

  let alignment: MtfBiasResult["alignment"] = "partial";
  if (htfAllAgree && !anyOppose) alignment = "full";
  else if (anyOppose) alignment = "conflict";
  else if (h4 !== "neutral" || h1 !== "neutral") alignment = "partial";
  else alignment = "single-tf";

  const sourceParts: string[] = [];
  if (h4 !== "neutral") sourceParts.push(`H4 ${h4}`);
  if (h1 !== "neutral") sourceParts.push(`H1 ${h1}`);
  if (m15 !== "neutral") sourceParts.push(`M15 ${m15}`);
  sourceParts.push(`M5 ${m5}`);
  const source = `MTF vote bull=${bull} bear=${bear} (${sourceParts.join(" · ")})`;

  return { bias, source, alignment, detail };
}

function resolveBiasFallback(args: {
  currentPrice: number;
  overlays: any;
  candles: Candle[];
}): MtfBiasResult {
  const { currentPrice, overlays, candles } = args;
  const vp = overlays?.volumeProfile;
  if (vp) {
    const vah = Number(vp.vah), val = Number(vp.val);
    if (Number.isFinite(vah) && currentPrice > vah) {
      return { bias: "bullish", source: "price > VAH (VP fallback)", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
    }
    if (Number.isFinite(val) && currentPrice < val) {
      return { bias: "bearish", source: "price < VAL (VP fallback)", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
    }
    const last = candles[candles.length - 1];
    if (last) {
      return {
        bias: last.is_green ? "bullish" : "bearish",
        source: "inside value area → last candle direction",
        alignment: "single-tf",
        detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" },
      };
    }
  }
  const last = candles[candles.length - 1];
  if (last) return { bias: last.is_green ? "bullish" : "bearish", source: "last candle direction (no VP)", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
  return { bias: "bullish", source: "default", alignment: "single-tf", detail: { h4: "neutral", h1: "neutral", m15: "neutral", m5: "neutral" } };
}

// ===== MITIGATION HELPERS =================================================

function isZoneMitigated(
  zone: { type: "demand" | "supply"; top: number; bottom: number; formedAt: number },
  candles: Candle[],
): boolean {
  if (!candles.length) return false;
  const rawFormed = Number(zone.formedAt ?? 0);
  const formedAt = rawFormed > 1e9 ? rawFormed : 0;
  const after = formedAt > 0 ? candles.filter((c) => c.time > formedAt) : candles;
  if (after.length === 0) return false;
  if (zone.type === "demand") return after.some((c) => c.close < zone.bottom);
  return after.some((c) => c.close > zone.top);
}

function isFvgFilled(fvg: { top: number; bottom: number; index: number }, candles: Candle[]): boolean {
  if (!candles.length) return false;
  const from = Math.max(0, Number(fvg.index) + 1);
  for (let i = from; i < candles.length; i++) {
    const c = candles[i];
    if (c.low <= fvg.top && c.high >= fvg.bottom) return true;
  }
  return false;
}

// ===== PROFESSIONAL CHECKS ================================================

type CheckAdjustment = { label: string; delta: number; reason: string };

interface ProfessionalChecks {
  premiumDiscount: { zone: string; position: number; aligned: boolean; delta: number; reason: string };
  structure: { trend: string; lastEventKind: string | null; lastEventDir: string | null; aligned: boolean; delta: number; reason: string };
  liquiditySweep: { hasSweep: boolean; side: "buy_side" | "sell_side" | null; reclaimed: boolean; candlesAgo: number | null; delta: number; reason: string };
  proxyOrderFlow: { net: number; aligned: boolean; delta: number; reason: string };
  vpOrderFlow: { buyVol: number; sellVol: number; aligned: boolean; delta: number; reason: string };
  allAdjustments: CheckAdjustment[];
}

function confidenceTierValue(c: Confidence): number {
  return c === "HIGH" ? 2 : c === "MEDIUM" ? 1 : 0;
}

function valueToConfidence(v: number): Confidence {
  if (v >= 2) return "HIGH";
  if (v >= 1) return "MEDIUM";
  return "WEAK";
}

/**
 * Run the professional checks and return confidence adjustments.
 * Everything is an adjuster (never a hard gate) — the signal still fires.
 */
function runProfessionalChecks(args: {
  direction: "long" | "short";
  entry: number;
  currentPrice: number;
  candles: Candle[];
  overlays: any;
  spec: PairSpec;
}): ProfessionalChecks {
  const { direction, entry, currentPrice, candles, overlays, spec } = args;
  const ov: any = overlays ?? {};
  const adjustments: CheckAdjustment[] = [];

  // ---- 1. Premium / discount (from premiumDiscount zone) ----
  let pd = { zone: "equilibrium", position: 0.5, aligned: true, delta: 0, reason: "no premium/discount data" };
  const pdRaw = ov.premiumDiscount;
  if (pdRaw && Number.isFinite(Number(pdRaw.position))) {
    const position = Number(pdRaw.position);
    const zone = String(pdRaw.zone ?? "equilibrium");
    let aligned = true;
    let delta = 0;
    let reason = `zone=${zone} position=${position.toFixed(2)}`;
    if (direction === "long") {
      if (zone === "premium") { aligned = false; delta = -1; reason += " — LONG in premium"; }
      else if (zone === "discount") { aligned = true; delta = +1; reason += " — LONG in discount ✓"; }
    } else {
      if (zone === "discount") { aligned = false; delta = -1; reason += " — SHORT in discount"; }
      else if (zone === "premium") { aligned = true; delta = +1; reason += " — SHORT in premium ✓"; }
    }
    pd = { zone, position, aligned, delta, reason };
    if (delta !== 0) adjustments.push({ label: "premiumDiscount", delta, reason });
  }

  // ---- 2. BOS / CHoCH structure events ----
  let structureCheck = { trend: "neutral", lastEventKind: null as string | null, lastEventDir: null as string | null, aligned: false, delta: 0, reason: "no structure events" };
  const structure = ov.structure;
  if (structure) {
    const trend = String(structure.trend ?? "neutral").toLowerCase();
    const events: any[] = Array.isArray(structure.events) ? structure.events : [];
    const recent = events.slice(-BOS_LOOKBACK_EVENTS);
    const lastEv = recent[recent.length - 1];
    let lastKind: string | null = null;
    let lastDir: string | null = null;
    let aligned = false;
    let delta = 0;
    let reason = `trend=${trend}`;
    if (lastEv) {
      lastKind = String(lastEv.kind ?? "").toLowerCase() || null;
      lastDir = String(lastEv.direction ?? lastEv.bias ?? "").toLowerCase() || null;
      if (!lastDir) {
        if (lastKind?.includes("bullish") || lastKind?.includes("up")) lastDir = "bullish";
        else if (lastKind?.includes("bearish") || lastKind?.includes("down")) lastDir = "bearish";
      }
    }
    if (lastDir) {
      if ((direction === "long" && lastDir === "bullish") || (direction === "short" && lastDir === "bearish")) {
        aligned = true;
        delta = 0;
        reason += ` · last ${lastKind} ${lastDir} ✓`;
      } else {
        aligned = false;
        delta = -1;
        reason += ` · last ${lastKind} ${lastDir} ✗ opposes`;
      }
    } else if (recent.length === 0) {
      delta = -1;
      reason += " · no recent BOS/CHoCH";
    } else {
      // recent events exist but direction unknown — neutral
      delta = 0;
    }
    structureCheck = { trend, lastEventKind: lastKind, lastEventDir: lastDir, aligned, delta, reason };
    if (delta !== 0) adjustments.push({ label: "structure", delta, reason });
  }

  // ---- 3. Liquidity sweep (reclaimed, in trade direction, recent) ----
  let sweepCheck = { hasSweep: false, side: null as "buy_side" | "sell_side" | null, reclaimed: false, candlesAgo: null as number | null, delta: 0, reason: "no sweep data" };
  const sweeps: any[] = Array.isArray(ov.liquiditySweeps) ? ov.liquiditySweeps : [];
  if (sweeps.length > 0 && candles.length > 0) {
    const lastIdx = candles.length - 1;
    const wantSide: "buy_side" | "sell_side" = direction === "long" ? "sell_side" : "buy_side";
    let best: any = null;
    let bestAgo: number | null = null;
    for (const s of sweeps) {
      if (s?.side !== wantSide) continue;
      if (!s?.reclaimed) continue;
      const idx = Number(s?.index ?? -1);
      if (!Number.isFinite(idx) || idx < 0) continue;
      const ago = lastIdx - idx;
      if (ago < 0 || ago > SWEEP_LOOKBACK_CANDLES) continue;
      if (bestAgo == null || ago < bestAgo) {
        best = s;
        bestAgo = ago;
      }
    }
    if (best) {
      sweepCheck = { hasSweep: true, side: best.side, reclaimed: true, candlesAgo: bestAgo, delta: +1, reason: `reclaimed ${best.side} sweep ${bestAgo} candles ago ✓` };
      adjustments.push({ label: "liquiditySweep", delta: +1, reason: sweepCheck.reason });
    } else {
      // check if there's a non-reclaimed sweep in the wrong direction
      const opposing = sweeps.find((s) => s?.side !== wantSide && s?.reclaimed);
      sweepCheck.delta = -1;
      sweepCheck.reason = opposing
        ? `no aligned sweep; opposing ${opposing.side} sweep present`
        : `no recent reclaimed ${wantSide} sweep`;
      adjustments.push({ label: "liquiditySweep", delta: -1, reason: sweepCheck.reason });
    }
  } else {
    sweepCheck.delta = 0;
    sweepCheck.reason = "no liquiditySweeps data";
  }

  // ---- 4. Proxy order flow (net candle delta over last N) ----
  let proxyCheck = { net: 0, aligned: true, delta: 0, reason: "no candles" };
  if (candles.length >= ORDER_FLOW_CANDLES) {
    const slice = candles.slice(-ORDER_FLOW_CANDLES);
    let net = 0;
    for (const c of slice) {
      const range = c.high - c.low;
      if (range > 0) {
        const vol = Number(c.volume ?? 0) || 1;
        net += ((c.close - c.open) / range) * vol;
      }
    }
    const aligned = (direction === "long" && net >= 0) || (direction === "short" && net <= 0);
    const delta = aligned ? 0 : -1;
    const reason = `net delta=${net.toFixed(2)} over last ${ORDER_FLOW_CANDLES} candles ${aligned ? "✓" : "✗ opposes"}`;
    proxyCheck = { net, aligned, delta, reason };
    if (delta !== 0) adjustments.push({ label: "proxyOrderFlow", delta, reason });
  }

  // ---- 5. VP order flow — buy/sell volume at the candidate bin ----
  let vpFlowCheck = { buyVol: 0, sellVol: 0, aligned: true, delta: 0, reason: "no VP bins" };
  const bins: any[] = Array.isArray(ov?.volumeProfile?.bins) ? ov.volumeProfile.bins : [];
  if (bins.length > 0) {
    // find bin closest to entry
    let nearestBin: any = null;
    let bestDist = Number.POSITIVE_INFINITY;
    for (const b of bins) {
      const p = Number(b?.price);
      if (!Number.isFinite(p)) continue;
      const d = Math.abs(p - entry);
      if (d < bestDist) { bestDist = d; nearestBin = b; }
    }
    if (nearestBin) {
      const buyVol = Number(nearestBin.buyVolume ?? 0);
      const sellVol = Number(nearestBin.sellVolume ?? 0);
      const aligned = (direction === "long" && buyVol >= sellVol) || (direction === "short" && sellVol >= buyVol);
      const delta = aligned ? 0 : -1;
      const reason = `bin@${roundToPair(spec, Number(nearestBin.price))} buy=${buyVol.toFixed(1)} sell=${sellVol.toFixed(1)} ${aligned ? "✓" : "✗ opposes"}`;
      vpFlowCheck = { buyVol, sellVol, aligned, delta, reason };
      if (delta !== 0) adjustments.push({ label: "vpOrderFlow", delta, reason });
    }
  }

  return {
    premiumDiscount: pd,
    structure: structureCheck,
    liquiditySweep: sweepCheck,
    proxyOrderFlow: proxyCheck,
    vpOrderFlow: vpFlowCheck,
    allAdjustments: adjustments,
  };
}

// ===== PICK THE SNIPER LEVEL =============================================

function pickSniperLevel(args: {
  candidates: CandidateLevel[];
  currentPrice: number;
  currentAtr: number;
  m15Atr: number;
  bias: "bullish" | "bearish";
}): { picked: CandidateLevel; mode: "sniper" | "nearest" | "hard-fallback" } {
  const { candidates, currentPrice, currentAtr, m15Atr, bias } = args;
  const maxDist = m15Atr > 0
    ? Math.min(currentAtr * SNIPER_MAX_ATR_MULT, m15Atr * SNIPER_MAX_ATR_MULT)
    : currentAtr * SNIPER_MAX_ATR_MULT;
  const hardCap = currentAtr * SNIPER_HARD_ATR_MULT;

  const inRange = candidates.filter((c) => Math.abs(c.price - currentPrice) <= maxDist);
  const biasSide: "buy" | "sell" = bias === "bullish" ? "buy" : "sell";

  const sorter = (a: CandidateLevel, b: CandidateLevel) => {
    if (b.score !== a.score) return b.score - a.score;
    const aBias = a.side === biasSide ? 1 : 0;
    const bBias = b.side === biasSide ? 1 : 0;
    if (bBias !== aBias) return bBias - aBias;
    return Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice);
  };

  if (inRange.length) {
    const sorted = inRange.slice().sort(sorter);
    return { picked: sorted[0], mode: "sniper" };
  }

  if (candidates.length) {
    const sorted = candidates.slice().sort((a, b) => {
      const d = Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice);
      if (Math.abs(d) > 1e-9) return d;
      return b.score - a.score;
    });
    const nearest = sorted[0];
    if (Math.abs(nearest.price - currentPrice) <= hardCap) {
      return { picked: nearest, mode: "nearest" };
    }
  }

  const fallback: CandidateLevel = {
    price: currentPrice,
    side: biasSide,
    concepts: new Set<ConceptTag>(),
    sources: ["market-anchored fallback (no level within hard ATR cap)"],
    score: 0,
    freshnessPenalty: 0,
    zone: null,
  };
  return { picked: fallback, mode: "hard-fallback" };
}

// ===== TP LADDER — unmitigated areas (now includes H4/H1 swing levels) ====

interface TpTarget {
  price: number;
  label: string;
  source: string;
}

function collectUnmitigatedTargets(args: {
  input: InstitutionalSignalInput;
  candles: Candle[];
  side: "buy" | "sell";
  entry: number;
  spec: PairSpec;
}): TpTarget[] {
  const { input, candles, side, entry, spec } = args;
  const out: TpTarget[] = [];
  const ov: any = input.overlays ?? {};
  const m15: any = input.m15Overlays ?? input.mtf ?? {};

  const inDir = (price: number) =>
    side === "buy" ? price > entry + 1e-9 : price < entry - 1e-9;
  const push = (price: number, label: string, source: string) => {
    if (!Number.isFinite(price) || !inDir(price)) return;
    out.push({ price, label, source });
  };

  const liq: any[] = [
    ...(Array.isArray(ov.liquidityZones) ? ov.liquidityZones : []),
    ...(Array.isArray(m15.liquidityZones) ? m15.liquidityZones : []),
  ];
  for (const l of liq) {
    const p = Number(l?.price);
    if (!Number.isFinite(p)) continue;
    const t = l?.type === "buy_side" ? "buy-side" : l?.type === "sell_side" ? "sell-side" : "?";
    push(p, `Liquidity ${t}`, "liquidityZones");
  }

  const sdZones: any[] = [
    ...(Array.isArray(ov.sdZones) ? ov.sdZones : []),
    ...(Array.isArray(m15.sdZones) ? m15.sdZones : []),
  ];
  for (const z of sdZones) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    const formedAt = Number(z?.formedAt ?? z?.time ?? 0);
    const type = z?.type === "supply" ? "supply" : "demand";
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    if (isZoneMitigated({ type, top, bottom: bot, formedAt }, candles)) continue;
    push(top, `S&D ${type} top`, "sdZones");
    push(bot, `S&D ${type} bottom`, "sdZones");
  }

  const smcSD: any[] = [
    ...(Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : []),
    ...(Array.isArray(m15.smcSupplyDemand) ? m15.smcSupplyDemand : []),
  ];
  for (const z of smcSD) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    const formedAt = Number(z?.formedAt ?? z?.time ?? 0);
    const type = z?.type === "supply" ? "supply" : "demand";
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    if (isZoneMitigated({ type, top, bottom: bot, formedAt }, candles)) continue;
    push(top, `SMC-SD ${type} top`, "smcSupplyDemand");
    push(bot, `SMC-SD ${type} bottom`, "smcSupplyDemand");
  }

  const fvgs: any[] = [
    ...(Array.isArray(ov.fvgs) ? ov.fvgs : []),
    ...(Array.isArray(m15.fvgs) ? m15.fvgs : []),
  ];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom);
    const idx = Number(f?.index ?? 0);
    if (!Number.isFinite(top) || !Number.isFinite(bot) || top <= bot) continue;
    if (isFvgFilled({ top, bottom: bot, index: idx }, candles)) continue;
    push(top, `FVG ${f?.type ?? "?"} top`, "fvgs");
    push(bot, `FVG ${f?.type ?? "?"} bottom`, "fvgs");
  }

  const vps: any[] = [ov.volumeProfile, m15.volumeProfile].filter(Boolean);
  for (const vp of vps) {
    if (Number.isFinite(Number(vp?.vah))) push(Number(vp.vah), "VP VAH", "volumeProfile");
    if (Number.isFinite(Number(vp?.poc))) push(Number(vp.poc), "VP POC", "volumeProfile");
    if (Number.isFinite(Number(vp?.val))) push(Number(vp.val), "VP VAL", "volumeProfile");
  }

  // ---- H4 / H1 structure swing levels (new) ----
  for (const [label, struct] of [["H4", input.mtf?.h4Structure], ["H1", input.mtf?.h1Structure]] as [string, any][]) {
    if (!struct) continue;
    const hi = struct.lastSwingHigh;
    const lo = struct.lastSwingLow;
    if (hi && Number.isFinite(Number(hi.price))) push(Number(hi.price), `${label} swing high`, `mtf.${label.toLowerCase()}`);
    if (lo && Number.isFinite(Number(lo.price))) push(Number(lo.price), `${label} swing low`, `mtf.${label.toLowerCase()}`);
    const events: any[] = Array.isArray(struct.events) ? struct.events : [];
    for (const ev of events.slice(-3)) {
      const lvl = Number(ev?.level);
      if (Number.isFinite(lvl)) push(lvl, `${label} event ${ev?.kind ?? "?"}`, `mtf.${label.toLowerCase()}`);
    }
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

interface TpLadder {
  tp1: number;
  tp2: number;
  tp3: number;
  tp4: number;
  tp1Source: string;
  tp2Source: string;
  tp3Source: string;
}

function buildTpLadder(args: {
  input: InstitutionalSignalInput;
  candles: Candle[];
  side: "buy" | "sell";
  entry: number;
  risk: number;
  spec: PairSpec;
}): TpLadder {
  const { input, candles, side, entry, risk, spec } = args;
  const dirSign = side === "buy" ? 1 : -1;

  const targets = collectUnmitigatedTargets({ input, candles, side, entry, spec });

  const distOf = (p: number) => Math.abs(p - entry);
  const ratioOf = (p: number) => distOf(p) / (risk || 1);

  const pickFrom = (minPrice: number | null, minRatio: number, maxRatio: number): TpTarget | null => {
    for (const t of targets) {
      const d = distOf(t.price);
      const r = ratioOf(t.price);
      if (r < minRatio - 1e-9) continue;
      if (r > maxRatio + 1e-9) break;
      if (minPrice != null) {
        const beyond = side === "buy" ? t.price > minPrice + 1e-9 : t.price < minPrice - 1e-9;
        if (!beyond) continue;
      }
      return t;
    }
    return null;
  };

  let tp1Target: TpTarget | null = pickFrom(null, TP1_RISK_MULTIPLIER, Number.POSITIVE_INFINITY);
  let tp1: number;
  let tp1Source: string;
  if (tp1Target) {
    tp1 = tp1Target.price;
    tp1Source = `unmitigated:${tp1Target.source}:${tp1Target.label}`;
  } else {
    tp1 = entry + dirSign * risk * TP1_RISK_MULTIPLIER;
    tp1Source = "fallback:1.5x-risk";
  }

  let tp2Target: TpTarget | null = pickFrom(tp1, TP2_RISK_MULTIPLIER, Number.POSITIVE_INFINITY);
  let tp2: number;
  let tp2Source: string;
  if (tp2Target) {
    tp2 = tp2Target.price;
    tp2Source = `unmitigated:${tp2Target.source}:${tp2Target.label}`;
  } else {
    tp2 = entry + dirSign * risk * TP2_RISK_MULTIPLIER;
    tp2Source = "fallback:3x-risk";
  }

  let tp3Target: TpTarget | null = pickFrom(tp2, TP3_RISK_MULTIPLIER, Number.POSITIVE_INFINITY);
  let tp3: number;
  let tp3Source: string;
  if (tp3Target) {
    tp3 = tp3Target.price;
    tp3Source = `unmitigated:${tp3Target.source}:${tp3Target.label}`;
  } else {
    tp3 = entry + dirSign * risk * TP3_RISK_MULTIPLIER;
    tp3Source = "fallback:6x-risk";
  }

  const ordered = side === "buy"
    ? [tp1, tp2, tp3].every((v, i, a) => i === 0 || v > a[i - 1])
    : [tp1, tp2, tp3].every((v, i, a) => i === 0 || v < a[i - 1]);
  if (!ordered) {
    tp2 = entry + dirSign * risk * TP2_RISK_MULTIPLIER;
    tp2Source = "fallback:3x-risk (reset)";
    tp3 = entry + dirSign * risk * TP3_RISK_MULTIPLIER;
    tp3Source = "fallback:6x-risk (reset)";
  }

  return {
    tp1: roundToPair(spec, tp1),
    tp2: roundToPair(spec, tp2),
    tp3: roundToPair(spec, tp3),
    tp4: roundToPair(spec, tp3),
    tp1Source,
    tp2Source,
    tp3Source,
  };
}

// ===== PROFESSIONAL SL ====================================================

interface ProSlResult {
  sl: number;
  basis: string;
  levelsUsed: { label: string; price: number; used: boolean; reason: string }[];
  capped: "exact" | "maxStop cap applied" | "minStop floor applied";
}

/**
 * Pick the FARTHEST structural invalidation in the trade direction:
 *   BUY  → SL = min(demand zone bottom, sell-side liq below, OB bottom, FVG bottom, recent swing low) − 1× ATR
 *   SELL → SL = max(supply zone top, buy-side liq above, OB top, FVG top, recent swing high) + 1× ATR
 * If the resulting stop is beyond maxStop (entry ∓ 3× ATR), it clamps and marks `capped`.
 */
function computeProfessionalSl(args: {
  side: "buy" | "sell";
  entry: number;
  atrTf: number;
  candidate: CandidateLevel;
  overlays: any;
  candles: Candle[];
  spec: PairSpec;
}): ProSlResult {
  const { side, entry, atrTf, candidate, overlays, candles, spec } = args;
  const buffer = atrTf * SL_EXTRA_ATR;
  const minStop = atrTf * MIN_STOP_ATR;
  const maxStop = atrTf * MAX_STOP_ATR;
  const ov: any = overlays ?? {};

  type LevelCandidate = { label: string; price: number; reason: string };
  const candidates: LevelCandidate[] = [];

  // 1. Real zone protective edge (if the candidate came from a zone)
  if (candidate.zone) {
    if (side === "buy") {
      candidates.push({ label: "zone-bottom", price: candidate.zone.bottom, reason: `${candidate.zone.source} demand bottom` });
    } else {
      candidates.push({ label: "zone-top", price: candidate.zone.top, reason: `${candidate.zone.source} supply top` });
    }
  }

  // 2. Liquidity pools in the protective direction
  const liq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  if (side === "buy") {
    for (const l of liq) {
      if (l?.type !== "sell_side") continue;
      const p = Number(l?.price);
      if (!Number.isFinite(p) || p >= entry) continue;   // must be below entry for a long SL
      candidates.push({ label: "sell-side-liquidity", price: p, reason: "sell-side liquidity pool below entry" });
    }
  } else {
    for (const l of liq) {
      if (l?.type !== "buy_side") continue;
      const p = Number(l?.price);
      if (!Number.isFinite(p) || p <= entry) continue;   // must be above entry for a short SL
      candidates.push({ label: "buy-side-liquidity", price: p, reason: "buy-side liquidity pool above entry" });
    }
  }

  // 3. Order blocks in the protective direction
  const obs: any[] = Array.isArray(ov.orderBlocks) ? ov.orderBlocks : [];
  for (const o of obs) {
    const top = Number(o?.top), bot = Number(o?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (side === "buy") {
      if (o?.type === "bullish" && bot < entry) {
        candidates.push({ label: "bullish-ob-bottom", price: bot, reason: "bullish OB bottom below entry" });
      }
    } else {
      if (o?.type === "bearish" && top > entry) {
        candidates.push({ label: "bearish-ob-top", price: top, reason: "bearish OB top above entry" });
      }
    }
  }

  // 4. FVGs in the protective direction
  const fvgs: any[] = Array.isArray(ov.fvgs) ? ov.fvgs : [];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom);
    const idx = Number(f?.index ?? 0);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    if (isFvgFilled({ top, bottom: bot, index: idx }, candles)) continue;
    if (side === "buy") {
      if (f?.type === "bullish" && bot < entry) {
        candidates.push({ label: "bullish-fvg-bottom", price: bot, reason: "unfilled bullish FVG bottom below entry" });
      }
    } else {
      if (f?.type === "bearish" && top > entry) {
        candidates.push({ label: "bearish-fvg-top", price: top, reason: "unfilled bearish FVG top above entry" });
      }
    }
  }

  // 5. Recent swing low/high — last 10 candles
  const lookback = candles.slice(-10);
  if (lookback.length > 0) {
    if (side === "buy") {
      const low = Math.min(...lookback.map((c) => c.low));
      if (Number.isFinite(low) && low < entry) {
        candidates.push({ label: "swing-low", price: low, reason: "10-candle swing low below entry" });
      }
    } else {
      const high = Math.max(...lookback.map((c) => c.high));
      if (Number.isFinite(high) && high > entry) {
        candidates.push({ label: "swing-high", price: high, reason: "10-candle swing high above entry" });
      }
    }
  }

  // 6. Fallback — candidate price itself
  candidates.push({ label: "candidate-price", price: candidate.price, reason: "candidate price fallback" });

  // Pick the FARTHEST structural level in trade direction
  let chosen: LevelCandidate;
  if (side === "buy") {
    chosen = candidates.reduce((a, b) => (b.price < a.price ? b : a), candidates[0]);
  } else {
    chosen = candidates.reduce((a, b) => (b.price > a.price ? b : a), candidates[0]);
  }

  let rawStop = side === "buy" ? chosen.price - buffer : chosen.price + buffer;
  let sl = roundToPair(spec, rawStop);
  let capped: ProSlResult["capped"] = "exact";

  // Clamp by min/max
  const entryR = roundToPair(spec, entry);
  let dist = Math.abs(entryR - sl);
  if (dist < minStop) {
    sl = roundToPair(spec, side === "buy" ? entryR - minStop : entryR + minStop);
    capped = "minStop floor applied";
  } else if (dist > maxStop) {
    sl = roundToPair(spec, side === "buy" ? entryR - maxStop : entryR + maxStop);
    capped = "maxStop cap applied";
  }

  const levelsUsed = candidates.map((c) => ({
    label: c.label,
    price: roundToPair(spec, c.price),
    used: c === chosen,
    reason: c.reason,
  }));

  return {
    sl,
    basis: `farthest:${chosen.label}`,
    levelsUsed,
    capped,
  };
}

// ===== BUILD THE ONE SIGNAL ===============================================

function buildSignalFromCandidate(args: {
  candidate: CandidateLevel;
  input: InstitutionalSignalInput;
  spec: PairSpec;
  atrTf: number;
  m15Atr: number;
  tfCandles: Candle[];
  biasInfo: MtfBiasResult;
  mode: "sniper" | "nearest" | "hard-fallback";
}): TradingSignal {
  const { candidate, input, spec, atrTf, tfCandles, biasInfo, mode } = args;
  const { currentPrice, pair } = input;
  const bias = biasInfo.bias;

  const baseBuffer = atrTf * ENTRY_BUFFER_ATR;

  const side = candidate.side;
  const direction: SignalDirection = side === "buy" ? "long" : "short";
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = side === "buy" ? "BUY LIMIT" : "SELL LIMIT";

  let entryRaw: number;
  if (side === "buy") {
    entryRaw = candidate.price + baseBuffer;
    if (entryRaw >= currentPrice) {
      entryRaw = Math.max(candidate.price, currentPrice - atrTf * MIN_STOP_ATR);
    }
  } else {
    entryRaw = candidate.price - baseBuffer;
    if (entryRaw <= currentPrice) {
      entryRaw = Math.min(candidate.price, currentPrice + atrTf * MIN_STOP_ATR);
    }
  }

  const entryE = roundToPair(spec, entryRaw);

  // ---- Professional SL: farthest structural invalidation ----
  const proSl = computeProfessionalSl({
    side,
    entry: entryE,
    atrTf,
    candidate,
    overlays: input.overlays,
    candles: tfCandles,
    spec,
  });
  const stopLossE = proSl.sl;

  const risk = Math.abs(entryE - stopLossE);

  const ladder = buildTpLadder({
    input,
    candles: tfCandles,
    side,
    entry: entryE,
    risk,
    spec,
  });

  const tp1 = ladder.tp1;
  const tp2 = ladder.tp2;
  const tp3 = ladder.tp3;
  const tp4 = ladder.tp4;

  const dirSign = direction === "long" ? 1 : -1;
  const fibData: FibonacciData = {
    swingStart: roundToPair(spec, entryE - dirSign * risk * 2),
    swingEnd: entryE,
    range: roundToPair(spec, risk * 2),
    direction,
    ret_0_5: roundToPair(spec, entryE - dirSign * risk * 0.5),
    ret_0_618: roundToPair(spec, entryE - dirSign * risk * 0.618),
    ext_1_272: tp1, ext_1_618: tp2, ext_2_0: tp2, ext_2_618: tp3, ext_4_236: tp4,
    tp1, tp2, tp3, tp4,
  };

  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const pipsOf = (p: number) => Math.max(1, Math.round(Math.abs(p - entryE) / spec.pipSize));
  const tp1Pips = pipsOf(tp1);
  const tp2Pips = pipsOf(tp2);
  const tp3Pips = pipsOf(tp3);
  const rewardPips: [number, number, number, number] = [tp1Pips, tp2Pips, tp3Pips, tp3Pips];
  const rrOf = (p: number) => `1:${(p / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rrOf(tp1Pips), rrOf(tp2Pips), rrOf(tp3Pips), rrOf(tp3Pips)];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";
  const lastCandle = tfCandles[tfCandles.length - 1];

  const htfAligned =
    (direction === "long" && bias === "bullish") ||
    (direction === "short" && bias === "bearish");
  const htfCounterTrend = !htfAligned;

  // ---- Starting confidence from confluence score ----
  let baseConfidenceValue = candidate.score >= 4 ? 2 : candidate.score >= 2 ? 1 : 0;
  const baseConfidence: Confidence = valueToConfidence(baseConfidenceValue);

  // ---- Professional checks (all as confidence adjusters) ----
  const checks = runProfessionalChecks({
    direction,
    entry: entryE,
    currentPrice,
    candles: tfCandles,
    overlays: input.overlays,
    spec,
  });

  const adjustments: CheckAdjustment[] = [];

  if (biasInfo.alignment === "conflict") {
    adjustments.push({ label: "mtfConflict", delta: -1, reason: `MTF alignment=conflict (${biasInfo.source})` });
  }
  if (htfCounterTrend) {
    adjustments.push({ label: "counterTrend", delta: -1, reason: `entry direction opposes bias (${direction} vs ${bias})` });
  }
  for (const adj of checks.allAdjustments) adjustments.push(adj);

  let confValue = baseConfidenceValue;
  for (const a of adjustments) confValue += a.delta;
  confValue = Math.max(0, Math.min(2, confValue));
  const finalConfidence = valueToConfidence(confValue);

  // ---- Signal zone box: real zone if candidate came from one, else synthetic ----
  const realZone = candidate.zone;
  const signalZone: SupplyDemandZone = realZone
    ? ({
        type: realZone.type,
        top: roundToPair(spec, realZone.top),
        bottom: roundToPair(spec, realZone.bottom),
        index: 0,
        formedAt: realZone.formedAt,
        swingHigh: realZone.top,
        swingLow: realZone.bottom,
        distanceToPrice: Math.abs((realZone.top + realZone.bottom) / 2 - currentPrice),
        atZone: currentPrice >= realZone.bottom && currentPrice <= realZone.top,
      } as SupplyDemandZone)
    : ({
        type: side === "buy" ? "demand" : "supply",
        top: roundToPair(spec, candidate.price + baseBuffer),
        bottom: roundToPair(spec, candidate.price - baseBuffer),
        index: 0,
        formedAt: 0,
        swingHigh: candidate.price + baseBuffer,
        swingLow: candidate.price - baseBuffer,
        distanceToPrice: Math.abs(candidate.price - currentPrice),
        atZone: Math.abs(candidate.price - currentPrice) <= baseBuffer,
      } as SupplyDemandZone);

  const conceptList = Array.from(candidate.concepts).join(", ") || "none";
  const lowConfluenceWarning = candidate.score < 2 ? "⚠ LOW CONFLUENCE — using nearest available level" : null;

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
    confidence: finalConfidence,
    score: Math.min(100, 60 + candidate.score * 10),
    notes: [
      `${input.timeframe} ${signalLabel} — MTF VP SNIPER ENGINE (ATR-sized, professional checks)`,
      `Bias: ${bias.toUpperCase()} · alignment=${biasInfo.alignment} (${biasInfo.source})`,
      `MTF detail: H4=${biasInfo.detail.h4} · H1=${biasInfo.detail.h1} · M15=${biasInfo.detail.m15} · M5=${biasInfo.detail.m5}`,
      `Pick mode: ${mode}`,
      `Candidate level: ${roundToPair(spec, candidate.price)} · side=${side}`,
      `Confluence score: ${candidate.score} · concepts: [${conceptList}]`,
      `Sources: ${candidate.sources.join(" | ")}`,
      `ATR(${input.timeframe}) = ${roundToPair(spec, atrTf)} · all distances ATR-scaled`,
      `Entry = level ${side === "buy" ? "+" : "−"} ${ENTRY_BUFFER_ATR}× ATR (${roundToPair(spec, baseBuffer)}) = ${entryE}`,
      `SL = ${stopLossE} · basis=${proSl.basis} · ${proSl.capped}`,
      `TP1 = ${tp1} [${ladder.tp1Source}]`,
      `TP2 = ${tp2} [${ladder.tp2Source}]`,
      `TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
      `Professional checks:`,
      ...adjustments.map((a) => `  · ${a.label} ${a.delta > 0 ? "+" : ""}${a.delta} — ${a.reason}`),
      `Confidence: ${baseConfidence} → ${finalConfidence} (start ${baseConfidenceValue}, adjusted to ${confValue})`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: signalZone,
    fibonacci: fibData,
    setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-mtf-atr-professional",
      timeframe: input.timeframe,
      side,
      signalLabel,
      orderType,
      direction,
      bias,
      biasSource: biasInfo.source,
      mtfAlignment: biasInfo.alignment,
      mtfDetail: biasInfo.detail,
      pickMode: mode,
      candidateLevel: roundToPair(spec, candidate.price),
      candidateDistance: roundToPair(spec, Math.abs(candidate.price - currentPrice)),
      candidateDistanceAtr: Number((Math.abs(candidate.price - currentPrice) / (atrTf || 1)).toFixed(3)),
      confluenceScore: candidate.score,
      concepts: Array.from(candidate.concepts),
      sources: candidate.sources,
      assetClass: spec.cls,
      pipSize: spec.pipSize,
      decimals: spec.decimals,
      currentAtr: roundToPair(spec, atrTf),
      m15Atr: roundToPair(spec, args.m15Atr),
      entryBufferAtr: ENTRY_BUFFER_ATR,
      slExtraAtr: SL_EXTRA_ATR,
      minStopAtr: MIN_STOP_ATR,
      maxStopAtr: MAX_STOP_ATR,
      baseBuffer: roundToPair(spec, baseBuffer),
      slBasis: proSl.basis,
      slCapped: proSl.capped,
      slExact: stopLossE,
      slLevelsUsed: proSl.levelsUsed,
      slZoneSource: realZone?.source ?? null,
      slZoneTop: realZone ? roundToPair(spec, realZone.top) : null,
      slZoneBottom: realZone ? roundToPair(spec, realZone.bottom) : null,
      tpMethod: "unmitigated-area-with-ratio-gates",
      tp1Source: ladder.tp1Source,
      tp2Source: ladder.tp2Source,
      tp3Source: ladder.tp3Source,
      tpMultiplier: TP1_RISK_MULTIPLIER,
      tpMultiples: [TP1_RISK_MULTIPLIER, TP2_RISK_MULTIPLIER, TP3_RISK_MULTIPLIER, TP3_RISK_MULTIPLIER],
      currentPrice: roundToPair(spec, currentPrice),
      h1Trend: input.mtf?.h1Structure?.trend ?? "n/a",
      h4Trend: input.mtf?.h4Structure?.trend ?? "n/a",
      htfAligned,
      htfCounterTrend,
      lowConfluence: candidate.score < 2,
      professionalChecks: checks,
      confidenceBreakdown: {
        start: baseConfidence,
        startValue: baseConfidenceValue,
        adjustments,
        finalValue: confValue,
        final: finalConfidence,
      },
    },
  };
}

// ===== PUBLIC ENTRY ========================================================

export function buildInstitutionalSignals(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { currentPrice, pair, timeframe } = input;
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

  const atrTf = calcATR(candles, 14) || (currentPrice * 0.001);
  const m15Atr = input.m15Candles && input.m15Candles.length >= 15
    ? calcATR(input.m15Candles, 14)
    : 0;

  const biasInfo = resolveMtfBias({ input, currentPrice, candles });

  const rawCandidates = buildCandidates({ input, currentPrice, candles, spec });

  const tolerance = Math.max(atrTf * 0.25, currentPrice * 0.0001);
  const merged = mergeCandidates(rawCandidates, tolerance);

  const highQuality = merged.filter((c) => c.score >= 2);
  const candidates = highQuality.length ? highQuality : merged;

  const pick = pickSniperLevel({
    candidates,
    currentPrice,
    currentAtr: atrTf,
    m15Atr,
    bias: biasInfo.bias,
  });

  const signal = buildSignalFromCandidate({
    candidate: pick.picked,
    input,
    spec,
    atrTf,
    m15Atr,
    tfCandles: candles,
    biasInfo,
    mode: pick.mode,
  });

  const setups: TradingSignal[] = [signal];
  const demandSignal = signal.direction === "long" ? signal : null;
  const supplySignal = signal.direction === "short" ? signal : null;

  return {
    setup: signal,
    reason: `${timeframe} MTF VP SNIPER [professional · bias ${biasInfo.bias.toUpperCase()} · align=${biasInfo.alignment} · confidence ${signal.confidence}]: ${signal.signalLabel} @ ${signal.entry} (SL ${signal.stopLoss}, TP1 ${signal.takeProfit1}, TP2 ${signal.takeProfit2}, TP3 ${signal.takeProfit3})`,
    notes: signal.notes,
    setups,
    demandSignal,
    supplySignal,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}