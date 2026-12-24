// src/lib/signal.ts
// VP + SMC + PRICE-ACTION + LIQUIDITY SNIPER ENGINE — MTF-AWARE
//
// ONE signal, ALWAYS:
//   - exactly one order per analysis
//   - always BUY LIMIT or SELL LIMIT (never stop, never neutral, never null
//     unless candles are empty or current price is invalid)
//   - sniper entry: candidate level within min(current ATR×2, M15 ATR×2) of
//     price (nearest if none); market-anchored fallback beyond current ATR×4
//
// Candidates come from every concept on every timeframe the route passes:
//   - current TF overlays: VP (VAH/POC/VAL), sdZones, smcSupplyDemand,
//     orderBlocks, fvgs, liquidityZones, last-candle PA highs/lows
//   - M15 overlays: same set, tagged "mtf_m15_*"
//   - M5 overlays: same set, tagged "mtf_m5_*"
//   - H4 / H1 structures: lastSwingHigh, lastSwingLow, recent event levels
//
// Bias (never neutral): H4 → H1 → M15 → M5 weighted vote; falls through to
// price-vs-VAH/VAL then last candle direction.
//
// SL is unchanged: 15-candle lookback low/high ± slExtraBuffer, capped by
// maxStopDist, level-edge fallback, minStopDistance floor.
//
// TP LADDER — unmitigated areas with ratio gates:
//   Collect TP targets in trade direction from:
//     - unswept liquidity pools (already filtered by detectLiquidity)
//     - unmitigated S&D zones (sdZones + smcSupplyDemand, via isZoneMitigated)
//     - unfilled FVGs (price hasn't re-entered the gap since formation)
//     - VP levels VAH / POC / VAL
//   Sort targets by distance from entry ascending.
//   TP1 = nearest target ≥ 1.5× risk (else fallback to entry ± 1.5× risk)
//   TP2 = nearest target > TP1 and ≥ 3× risk (else entry ± 3× risk)
//   TP3 = nearest target > TP2 and ≥ 6× risk (else entry ± 6× risk)
//   TP4 = TP3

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

// ===== TP RATIO GATES =====
const TP1_RISK_MULTIPLIER = 1.5;
const TP2_RISK_MULTIPLIER = 3.0;
const TP3_RISK_MULTIPLIER = 6.0;

// ===== SNIPER DISTANCE =====
const SNIPER_MAX_ATR_MULT = 2.0;
const SNIPER_HARD_ATR_MULT = 4.0;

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
}

// ===== CANDIDATE PUSHERS ==================================================

function pushCandidate(
  cands: CandidateLevel[],
  currentPrice: number,
  price: number,
  concept: ConceptTag,
  source: string,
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
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, tag("sd"), `${label}.SD top (${z?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, tag("sd"), `${label}.SD bottom (${z?.type ?? "?"})`);
  }

  const smcSD: any[] = Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [];
  for (const z of smcSD) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCandidate(cands, currentPrice, top, tag("smc_sd"), `${label}.SMC-SD top (${z?.type ?? "?"})`);
    pushCandidate(cands, currentPrice, bot, tag("smc_sd"), `${label}.SMC-SD bottom (${z?.type ?? "?"})`);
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

  const flush = () => {
    cur.price = curSum / curCount;
    cur.score = cur.concepts.size - cur.freshnessPenalty;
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
    } else {
      flush();
      cur = { ...c, concepts: new Set(c.concepts), sources: [...c.sources] };
      curSum = c.price;
      curCount = 1;
    }
  }
  flush();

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

/**
 * A zone is MITIGATED if any candle AFTER `formedAt` closed past the zone's
 * protective edge:
 *   demand → any close < zone.bottom
 *   supply → any close > zone.top
 *
 * Requires `formedAt` in UNIX seconds (same units as Candle.time). If
 * `formedAt` is missing / 0 / small-integer index, treat as "no timestamp"
 * and conservatively check the whole candle array.
 */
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

/**
 * An FVG is "filled" (i.e. no longer unmitigated) if any candle after its
 * formation index has traded inside the gap:
 *   low <= fvg.top && high >= fvg.bottom
 */
function isFvgFilled(fvg: { top: number; bottom: number; index: number }, candles: Candle[]): boolean {
  if (!candles.length) return false;
  const from = Math.max(0, Number(fvg.index) + 1);
  for (let i = from; i < candles.length; i++) {
    const c = candles[i];
    if (c.low <= fvg.top && c.high >= fvg.bottom) return true;
  }
  return false;
}

// ===== PICK THE SNIPER LEVEL (MTF-aware distance) =========================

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
  };
  return { picked: fallback, mode: "hard-fallback" };
}

// ===== TP LADDER — unmitigated areas with ratio gates ====================

interface TpTarget {
  price: number;
  label: string;
  source: string;
}

/**
 * Collect TP target prices in the trade direction from unmitigated areas:
 *   - unswept liquidity pools (already filtered by detectLiquidity)
 *   - unmitigated S&D zones (sdZones + smcSupplyDemand, via isZoneMitigated)
 *   - unfilled FVGs (price hasn't re-entered the gap since formation)
 *   - VP levels VAH / POC / VAL (always valid)
 *
 * Returns targets sorted by distance from entry ascending (nearest first).
 */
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

  // ---- 1. Unswept liquidity pools (already unmitigated by detectLiquidity) ----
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

  // ---- 2. Unmitigated S&D zones (sdZones + smcSupplyDemand) ----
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
    // target the protective edge (top for supply above, bottom for demand below)
    // but also add the near edge — whichever lands in the trade direction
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

  // ---- 3. Unfilled FVGs ----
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

  // ---- 4. VP levels (always valid) ----
  const vps: any[] = [ov.volumeProfile, m15.volumeProfile].filter(Boolean);
  for (const vp of vps) {
    if (Number.isFinite(Number(vp?.vah))) push(Number(vp.vah), "VP VAH", "volumeProfile");
    if (Number.isFinite(Number(vp?.poc))) push(Number(vp.poc), "VP POC", "volumeProfile");
    if (Number.isFinite(Number(vp?.val))) push(Number(vp.val), "VP VAL", "volumeProfile");
  }

  // Dedupe by price (within tolerance) keeping the highest-priority label
  const tolerance = Math.max((entry || 1) * 0.00005, spec.minStopDistance);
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

/**
 * Build the TP ladder from unmitigated targets with ratio minimum gates.
 *
 *   TP1 = nearest target ≥ 1.5× risk (else fallback to entry ± 1.5× risk)
 *   TP2 = nearest target > TP1 and ≥ 3× risk (else entry ± 3× risk)
 *   TP3 = nearest target > TP2 and ≥ 6× risk (else entry ± 6× risk)
 *   TP4 = TP3
 */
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
      if (r < minRatio - 1e-9) continue;             // too close — skip
      if (r > maxRatio + 1e-9) break;                // beyond cap — sorted, stop
      if (minPrice != null) {
        const beyond = side === "buy" ? t.price > minPrice + 1e-9 : t.price < minPrice - 1e-9;
        if (!beyond) continue;
      }
      return t;
    }
    return null;
  };

  // TP1: nearest unmitigated target ≥ 1.5× risk, but no upper cap (first valid target)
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

  // TP2: nearest unmitigated target > TP1 and ≥ 3× risk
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

  // TP3: nearest unmitigated target > TP2 and ≥ 6× risk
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

  // Ensure strict ordering in trade direction (if something went weird)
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

  const baseBuffer = Math.max(atrTf * spec.obBufferAtrMul, spec.obBufferAbs);
  const slExtraBuffer = Math.max(atrTf * spec.slExtraAtrMul, spec.slExtraAbs);

  const side = candidate.side;
  const direction: SignalDirection = side === "buy" ? "long" : "short";
  const orderType: OrderType = "limit";
  const signalLabel: SignalLabel = side === "buy" ? "BUY LIMIT" : "SELL LIMIT";

  let entryRaw: number;
  if (side === "buy") {
    entryRaw = candidate.price + baseBuffer;
    if (entryRaw >= currentPrice) {
      entryRaw = Math.max(candidate.price, currentPrice - spec.minStopDistance);
    }
  } else {
    entryRaw = candidate.price - baseBuffer;
    if (entryRaw <= currentPrice) {
      entryRaw = Math.min(candidate.price, currentPrice + spec.minStopDistance);
    }
  }

  const LOOKBACK = 15;
  const anchorIdx = findEntryAnchorIndex(tfCandles, entryRaw, side);
  const anchor = anchorIdx >= 0 ? anchorIdx : tfCandles.length - 1;
  const startIdx = Math.max(0, anchor - LOOKBACK);
  const lookbackCandles = tfCandles.slice(startIdx, anchor);

  const maxStopDist = atrTf * spec.maxStopAtrMul;

  let stopLossRaw: number;
  let slBasis: "lookback-low" | "lookback-high" | "level-edge";
  let slSourceLevel: number | null = null;

  if (side === "buy") {
    const lowestLow = lookbackCandles.length > 0
      ? Math.min(...lookbackCandles.map((c) => c.low))
      : NaN;
    const lookbackStop = Number.isFinite(lowestLow) ? lowestLow - slExtraBuffer : NaN;
    const levelStop = candidate.price - slExtraBuffer;
    if (
      Number.isFinite(lookbackStop) &&
      entryRaw - lookbackStop > 0 &&
      entryRaw - lookbackStop <= maxStopDist
    ) {
      stopLossRaw = lookbackStop;
      slBasis = "lookback-low";
      slSourceLevel = lowestLow;
    } else {
      stopLossRaw = levelStop;
      slBasis = "level-edge";
    }
  } else {
    const highestHigh = lookbackCandles.length > 0
      ? Math.max(...lookbackCandles.map((c) => c.high))
      : NaN;
    const lookbackStop = Number.isFinite(highestHigh) ? highestHigh + slExtraBuffer : NaN;
    const levelStop = candidate.price + slExtraBuffer;
    if (
      Number.isFinite(lookbackStop) &&
      lookbackStop - entryRaw > 0 &&
      lookbackStop - entryRaw <= maxStopDist
    ) {
      stopLossRaw = lookbackStop;
      slBasis = "lookback-high";
      slSourceLevel = highestHigh;
    } else {
      stopLossRaw = levelStop;
      slBasis = "level-edge";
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

  let confidence: Confidence =
    candidate.score >= 4 ? "HIGH" :
    candidate.score >= 2 ? "MEDIUM" :
    "WEAK";
  if (biasInfo.alignment === "conflict") {
    if (confidence === "HIGH") confidence = "MEDIUM";
    else if (confidence === "MEDIUM") confidence = "WEAK";
  }
  if (htfCounterTrend && confidence === "HIGH") confidence = "MEDIUM";

  const microZone: SupplyDemandZone = {
    type: side === "buy" ? "demand" : "supply",
    top: roundToPair(spec, candidate.price + baseBuffer),
    bottom: roundToPair(spec, candidate.price - baseBuffer),
    index: 0,
    formedAt: 0,
    swingHigh: candidate.price + baseBuffer,
    swingLow: candidate.price - baseBuffer,
    distanceToPrice: Math.abs(candidate.price - currentPrice),
    atZone: Math.abs(candidate.price - currentPrice) <= baseBuffer,
  } as SupplyDemandZone;

  const anchorNote = anchorIdx >= 0 ? `anchor candle #${anchorIdx}` : `anchor = chart end (entry not reached yet)`;
  const slNote =
    slBasis === "lookback-low"
      ? `SL = 15-candle low before anchor (${slSourceLevel != null ? roundToPair(spec, slSourceLevel) : "—"}) − slExtra (${roundToPair(spec, slExtraBuffer)}) · ${anchorNote}`
      : slBasis === "lookback-high"
        ? `SL = 15-candle high before anchor (${slSourceLevel != null ? roundToPair(spec, slSourceLevel) : "—"}) + slExtra (${roundToPair(spec, slExtraBuffer)}) · ${anchorNote}`
        : `SL = level edge ± slExtra (${roundToPair(spec, slExtraBuffer)}) · ${anchorNote}`;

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
    confidence,
    score: Math.min(100, 60 + candidate.score * 10),
    notes: [
      `${input.timeframe} ${signalLabel} — MTF VP SNIPER ENGINE`,
      `Bias: ${bias.toUpperCase()} · alignment=${biasInfo.alignment} (${biasInfo.source})`,
      `MTF detail: H4=${biasInfo.detail.h4} · H1=${biasInfo.detail.h1} · M15=${biasInfo.detail.m15} · M5=${biasInfo.detail.m5}`,
      `Pick mode: ${mode}`,
      `Candidate level: ${roundToPair(spec, candidate.price)} · side=${side}`,
      `Confluence score: ${candidate.score} · concepts: [${conceptList}]`,
      `Sources: ${candidate.sources.join(" | ")}`,
      `Distance from price: ${roundToPair(spec, Math.abs(candidate.price - currentPrice))} (${(Math.abs(candidate.price - currentPrice) / (atrTf || 1)).toFixed(2)}× ATR)`,
      `Entry = level ${side === "buy" ? "+" : "−"} baseBuffer (${roundToPair(spec, baseBuffer)}) = ${entryE}`,
      `SL = ${stopLossE} · ${slNote} · basis=${slBasis}`,
      `TP1 = ${tp1} [${ladder.tp1Source}]`,
      `TP2 = ${tp2} [${ladder.tp2Source}]`,
      `TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: microZone,
    fibonacci: fibData,
    setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-confluence-single-limit-mtf-unmitigated-tp",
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
      minStopDistance: spec.minStopDistance,
      maxStopDistance: roundToPair(spec, maxStopDist),
      baseBuffer: roundToPair(spec, baseBuffer),
      slExtraBuffer: roundToPair(spec, slExtraBuffer),
      slBasis,
      slSourceLevel: slSourceLevel != null ? roundToPair(spec, slSourceLevel) : null,
      slAnchorIdx: anchorIdx,
      slExact: stopLossE,
      tpMethod: "unmitigated-area-with-ratio-gates",
      tp1Source: ladder.tp1Source,
      tp2Source: ladder.tp2Source,
      tp3Source: ladder.tp3Source,
      tpMultiplier: TP1_RISK_MULTIPLIER,
      tpMultiples: [TP1_RISK_MULTIPLIER, TP2_RISK_MULTIPLIER, TP3_RISK_MULTIPLIER, TP3_RISK_MULTIPLIER],
      currentPrice: roundToPair(spec, currentPrice),
      currentAtr: roundToPair(spec, atrTf),
      m15Atr: roundToPair(spec, args.m15Atr),
      h1Trend: input.mtf?.h1Structure?.trend ?? "n/a",
      h4Trend: input.mtf?.h4Structure?.trend ?? "n/a",
      htfAligned,
      htfCounterTrend,
      lowConfluence: candidate.score < 2,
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
    reason: `${timeframe} MTF VP SNIPER [bias ${biasInfo.bias.toUpperCase()} · align=${biasInfo.alignment} · mode ${pick.mode} · score ${pick.picked.score}]: ${signal.signalLabel} @ ${signal.entry} (SL ${signal.stopLoss}, TP1 ${signal.takeProfit1}, TP2 ${signal.takeProfit2}, TP3 ${signal.takeProfit3})`,
    notes: signal.notes,
    setups,
    demandSignal,
    supplySignal,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}