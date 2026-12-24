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
//   - H4 / H1 structures: lastSwingHigh, lastSwingLow, and recent event
//     levels, tagged "mtf_h4" / "mtf_h1"
// Levels within max(0.25×ATR, 0.01%) merge; each merged level scores by how
// many distinct concepts overlap. Highest confluence wins; MTF bias breaks
// ties; nearest to price breaks the last tie.
//
// Bias (never neutral):
//   - H4 structure trend (strongest weight)
//   - H1 structure trend
//   - M15 structure trend
//   - M5 = current-TF last candle (lightest weight)
//   - if all neutral/missing → price vs current-TF VAH/VAL → last candle
//   - never neutral — there is always a resolution
//
// SL is unchanged: 15-candle lookback low/high ± slExtraBuffer, capped by
// maxStopDist, with level-edge fallback and minStopDistance floor.
//
// TP ladder — pure ratio multiples:
//   TP1 = entry ± 1.5 × risk
//   TP2 = entry ± 3.0 × risk
//   TP3 = entry ± 6.0 × risk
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

// ===== TP RATIOS =====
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

// ===== TP LADDER (pure ratio) =============================================
//
//   TP1 = entry ± 1.5 × risk
//   TP2 = entry ± 3.0 × risk
//   TP3 = entry ± 6.0 × risk
//   TP4 = TP3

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
  side: "buy" | "sell";
  entry: number;
  risk: number;
  spec: PairSpec;
}): TpLadder {
  const { side, entry, risk, spec } = args;
  const dirSign = side === "buy" ? 1 : -1;
  const tp1 = roundToPair(spec, entry + dirSign * risk * TP1_RISK_MULTIPLIER);
  const tp2 = roundToPair(spec, entry + dirSign * risk * TP2_RISK_MULTIPLIER);
  const tp3 = roundToPair(spec, entry + dirSign * risk * TP3_RISK_MULTIPLIER);
  return {
    tp1,
    tp2,
    tp3,
    tp4: tp3,
    tp1Source: "1.5x-risk",
    tp2Source: "3x-risk",
    tp3Source: "6x-risk",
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

  const ladder = buildTpLadder({ side, entry: entryE, risk, spec });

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
      `TP1 = ${tp1} (1.5×) · TP2 = ${tp2} (3×) · TP3 = ${tp3} (6×)`,
      `R:R = ${riskReward.join(" / ")}`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: microZone,
    fibonacci: fibData,
    setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-confluence-single-limit-mtf",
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
      tpMethod: "pure-ratio-ladder",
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