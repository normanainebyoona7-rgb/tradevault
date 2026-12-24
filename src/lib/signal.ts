// src/lib/signal.ts
// VP + SMC + PRICE-ACTION + LIQUIDITY SNIPER ENGINE
//
// ONE signal, ALWAYS:
//   - exactly one order per analysis
//   - always BUY LIMIT or SELL LIMIT (never stop, never neutral, never null
//     unless candles are empty or current price is invalid)
//   - sniper entry: candidate level within 2× ATR of price (nearest if none);
//     market-anchored fallback at current price beyond 4× ATR
//
// Candidates are every VP level (VAH/POC/VAL), every fresh S&D zone edge
// (sdZones + smcSupplyDemand), every order-block edge, every FVG edge, every
// unswept liquidity pool. Each candidate is SCORED by how many concepts
// overlap at that price. Highest-confluence level wins; H1 bias breaks ties;
// nearest to price breaks the last tie.
//
// SL is unchanged: 15-candle lookback low/high ± slExtraBuffer, capped by
// maxStopDist, with level-edge fallback and minStopDistance floor.
//
// TP is hybrid: next VP level in trade direction if it's between 3× and
// 4× risk; otherwise 3× risk.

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

// ===== TP RATIO =====
const TP_RISK_MULTIPLIER = 3.0;
const TP_NEXT_LEVEL_MAX_MULTIPLE = 4.0;

// ===== SNIPER DISTANCE =====
const SNIPER_MAX_ATR_MULT = 2.0;
const SNIPER_HARD_ATR_MULT = 4.0;

// ===== CANDIDATE LEVEL TYPES ==============================================

type ConceptTag = "vp" | "sd" | "smc_sd" | "ob" | "fvg" | "liq" | "pa";

interface CandidateLevel {
  price: number;
  side: "buy" | "sell";        // buy = level below price → BUY LIMIT; sell = level above → SELL LIMIT
  concepts: Set<ConceptTag>;
  sources: string[];           // human-readable source labels for notes
  score: number;               // filled after dedupe
  freshnessPenalty: number;
}

// ===== BUILD CANDIDATES ===================================================

function buildCandidates(args: {
  currentPrice: number;
  overlays: any;
  candles: Candle[];
  atr: number;
  spec: PairSpec;
}): CandidateLevel[] {
  const { currentPrice, overlays, candles, atr, spec } = args;
  const ov = overlays ?? {};
  const cands: CandidateLevel[] = [];

  const pushCand = (price: number, concept: ConceptTag, source: string) => {
    if (!Number.isFinite(price) || price <= 0) return;
    if (Math.abs(price - currentPrice) < 1e-9) return; // level == price, skip
    const side: "buy" | "sell" = price < currentPrice ? "buy" : "sell";
    cands.push({
      price,
      side,
      concepts: new Set([concept]),
      sources: [source],
      score: 0,
      freshnessPenalty: 0,
    });
  };

  // ---- Volume Profile ----
  const vp = ov.volumeProfile;
  if (vp) {
    if (Number.isFinite(vp.vah)) pushCand(vp.vah, "vp", `VP.VAH ${roundToPair(spec, vp.vah)}`);
    if (Number.isFinite(vp.poc)) pushCand(vp.poc, "vp", `VP.POC ${roundToPair(spec, vp.poc)}`);
    if (Number.isFinite(vp.val)) pushCand(vp.val, "vp", `VP.VAL ${roundToPair(spec, vp.val)}`);
  }

  // ---- S&D zones (sdZones) ----
  const sdZones: any[] = Array.isArray(ov.sdZones) ? ov.sdZones : [];
  for (const z of sdZones) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCand(top, "sd", `SD-zone top (${z?.type ?? "?"})`);
    pushCand(bot, "sd", `SD-zone bottom (${z?.type ?? "?"})`);
  }

  // ---- SMC S&D (smcSupplyDemand — the field that actually exists) ----
  const smcSD: any[] = Array.isArray(ov.smcSupplyDemand) ? ov.smcSupplyDemand : [];
  for (const z of smcSD) {
    const top = Number(z?.top), bot = Number(z?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCand(top, "smc_sd", `SMC-SD top (${z?.type ?? "?"})`);
    pushCand(bot, "smc_sd", `SMC-SD bottom (${z?.type ?? "?"})`);
  }

  // ---- Order blocks ----
  const obs: any[] = Array.isArray(ov.orderBlocks) ? ov.orderBlocks : [];
  for (const o of obs) {
    const top = Number(o?.top), bot = Number(o?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCand(top, "ob", `OB top (${o?.type ?? "?"})`);
    pushCand(bot, "ob", `OB bottom (${o?.type ?? "?"})`);
  }

  // ---- FVGs ----
  const fvgs: any[] = Array.isArray(ov.fvgs) ? ov.fvgs : [];
  for (const f of fvgs) {
    const top = Number(f?.top), bot = Number(f?.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bot)) continue;
    pushCand(top, "fvg", `FVG top (${f?.type ?? "?"})`);
    pushCand(bot, "fvg", `FVG bottom (${f?.type ?? "?"})`);
  }

  // ---- Liquidity pools ----
  const liq: any[] = Array.isArray(ov.liquidityZones) ? ov.liquidityZones : [];
  for (const l of liq) {
    const price = Number(l?.price);
    if (!Number.isFinite(price)) continue;
    pushCand(price, "liq", `Liquidity (${l?.type ?? "?"})`);
  }

  // ---- Price action: last-candle extreme as a PA level ----
  const last = candles[candles.length - 1];
  if (last) {
    pushCand(last.high, "pa", "PA last-candle high");
    pushCand(last.low, "pa", "PA last-candle low");
  }

  return cands;
}

// ===== MERGE OVERLAPPING CANDIDATES =======================================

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

// ===== BIAS (never neutral) ===============================================

function resolveBias(args: {
  h1Trend: string;
  currentPrice: number;
  overlays: any;
  candles: Candle[];
}): { bias: "bullish" | "bearish"; source: string } {
  const { h1Trend, currentPrice, overlays, candles } = args;
  if (h1Trend === "bullish") return { bias: "bullish", source: "H1 structure" };
  if (h1Trend === "bearish") return { bias: "bearish", source: "H1 structure" };

  const vp = overlays?.volumeProfile;
  if (vp) {
    const vah = Number(vp.vah), val = Number(vp.val);
    if (Number.isFinite(vah) && currentPrice > vah) {
      return { bias: "bullish", source: "price > VAH (VP fallback)" };
    }
    if (Number.isFinite(val) && currentPrice < val) {
      return { bias: "bearish", source: "price < VAL (VP fallback)" };
    }
    const last = candles[candles.length - 1];
    if (last) {
      return {
        bias: last.is_green ? "bullish" : "bearish",
        source: "inside value area → last candle direction",
      };
    }
  }

  const last = candles[candles.length - 1];
  if (last) return { bias: last.is_green ? "bullish" : "bearish", source: "last candle direction (no VP)" };

  return { bias: "bullish", source: "default" };
}

// ===== PICK THE SNIPER LEVEL ==============================================

function pickSniperLevel(args: {
  candidates: CandidateLevel[];
  currentPrice: number;
  atr: number;
  bias: "bullish" | "bearish";
}): { picked: CandidateLevel; mode: "sniper" | "nearest" | "hard-fallback" } {
  const { candidates, currentPrice, atr, bias } = args;
  const maxDist = atr * SNIPER_MAX_ATR_MULT;
  const hardCap = atr * SNIPER_HARD_ATR_MULT;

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

// ===== NEXT VP LEVEL IN TRADE DIRECTION ===================================

function nextVpTarget(args: {
  vp: any;
  side: "buy" | "sell";
  entry: number;
  risk: number;
  spec: PairSpec;
}): number | null {
  const { vp, side, entry, risk } = args;
  if (!vp) return null;
  const levels: number[] = [Number(vp.vah), Number(vp.poc), Number(vp.val)].filter(
    (v) => Number.isFinite(v),
  );
  if (side === "buy") {
    const above = levels.filter((v) => v > entry + 1e-9).sort((a, b) => a - b);
    if (!above.length) return null;
    const target = above[0];
    const dist = target - entry;
    if (dist >= risk * TP_RISK_MULTIPLIER - 1e-9 && dist <= risk * TP_NEXT_LEVEL_MAX_MULTIPLE + 1e-9) {
      return target;
    }
    return null;
  } else {
    const below = levels.filter((v) => v < entry - 1e-9).sort((a, b) => b - a);
    if (!below.length) return null;
    const target = below[0];
    const dist = entry - target;
    if (dist >= risk * TP_RISK_MULTIPLIER - 1e-9 && dist <= risk * TP_NEXT_LEVEL_MAX_MULTIPLE + 1e-9) {
      return target;
    }
    return null;
  }
}

// ===== BUILD THE ONE SIGNAL ===============================================

function buildSignalFromCandidate(args: {
  candidate: CandidateLevel;
  input: InstitutionalSignalInput;
  spec: PairSpec;
  atrTf: number;
  tfCandles: Candle[];
  bias: "bullish" | "bearish";
  biasSource: string;
  mode: "sniper" | "nearest" | "hard-fallback";
}): TradingSignal {
  const { candidate, input, spec, atrTf, tfCandles, bias, biasSource, mode } = args;
  const { currentPrice, pair } = input;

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

  // ---- SL: unchanged 15-candle lookback ----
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

  // ---- TP: hybrid — next VP level if 3×–4× risk, else 3× risk ----
  const vpTarget = nextVpTarget({ vp: (input.overlays as any)?.volumeProfile, side, entry: entryE, risk, spec });
  let tp1Raw: number;
  let tpSource: "next-vp-level" | "3x-risk";
  if (vpTarget != null) {
    tp1Raw = vpTarget;
    tpSource = "next-vp-level";
  } else {
    tp1Raw = side === "buy" ? entryE + risk * TP_RISK_MULTIPLIER : entryE - risk * TP_RISK_MULTIPLIER;
    tpSource = "3x-risk";
  }
  const tp1 = roundToPair(spec, tp1Raw);
  const tp2 = tp1, tp3 = tp1, tp4 = tp1;

  const dirSign = direction === "long" ? 1 : -1;
  const fibData: FibonacciData = {
    swingStart: roundToPair(spec, entryE - dirSign * risk * 2),
    swingEnd: entryE,
    range: roundToPair(spec, risk * 2),
    direction,
    ret_0_5: roundToPair(spec, entryE - dirSign * risk * 0.5),
    ret_0_618: roundToPair(spec, entryE - dirSign * risk * 0.618),
    ext_1_272: tp1, ext_1_618: tp1, ext_2_0: tp1, ext_2_618: tp1, ext_4_236: tp1,
    tp1, tp2, tp3, tp4,
  };

  const riskPips = Math.max(1, Math.round(risk / spec.pipSize));
  const tpPips = Math.max(1, Math.round(Math.abs(tp1 - entryE) / spec.pipSize));
  const rewardPips: [number, number, number, number] = [tpPips, tpPips, tpPips, tpPips];
  const rr = `1:${(tpPips / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [rr, rr, rr, rr];

  const session = getSession();
  const sessionGood = session === "london" || session === "ny" || session === "overlap";
  const lastCandle = tfCandles[tfCandles.length - 1];

  const htfAligned =
    (direction === "long" && bias === "bullish") ||
    (direction === "short" && bias === "bearish");
  const htfCounterTrend = !htfAligned;

  const confidence: Confidence =
    candidate.score >= 4 ? "HIGH" :
    candidate.score >= 2 ? "MEDIUM" :
    "WEAK";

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

  const anchorNote = anchorIdx >= 0
    ? `anchor candle #${anchorIdx}`
    : `anchor = chart end (entry not reached yet)`;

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
      `${input.timeframe} ${signalLabel} — VP SNIPER ENGINE`,
      `Bias: ${bias.toUpperCase()} (${biasSource})`,
      `Pick mode: ${mode}`,
      `Candidate level: ${roundToPair(spec, candidate.price)} · side=${side}`,
      `Confluence score: ${candidate.score} · concepts: [${conceptList}]`,
      `Sources: ${candidate.sources.join(" | ")}`,
      `Distance from price: ${roundToPair(spec, Math.abs(candidate.price - currentPrice))} (${(Math.abs(candidate.price - currentPrice) / (atrTf || 1)).toFixed(2)}× ATR)`,
      `Entry = level ${side === "buy" ? "+" : "−"} baseBuffer (${roundToPair(spec, baseBuffer)}) = ${entryE}`,
      `SL = ${stopLossE} · ${slNote} · basis=${slBasis}`,
      `TP1 = ${tp1} · source=${tpSource} · R:R = ${rr}`,
      `H1 trend: ${input.mtf?.h1Structure?.trend ?? "n/a"} · resolved bias: ${bias.toUpperCase()}`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: microZone,
    fibonacci: fibData,
    setupStatus: "ready",
    institutional: {
      engine: "vp-sniper-confluence-single-limit",
      timeframe: input.timeframe,
      side,
      signalLabel,
      orderType,
      direction,
      bias,
      biasSource,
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
      tpMethod: tpSource,
      tpMultiplier: TP_RISK_MULTIPLIER,
      tpMultiples: [TP_RISK_MULTIPLIER, TP_RISK_MULTIPLIER, TP_RISK_MULTIPLIER, TP_RISK_MULTIPLIER],
      currentPrice: roundToPair(spec, currentPrice),
      h1Trend: input.mtf?.h1Structure?.trend ?? "n/a",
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
  const h1Trend = String((input.mtf?.h1Structure as any)?.trend ?? "neutral").toLowerCase();

  const biasInfo = resolveBias({
    h1Trend,
    currentPrice,
    overlays: input.overlays,
    candles,
  });

  const rawCandidates = buildCandidates({
    currentPrice,
    overlays: input.overlays,
    candles,
    atr: atrTf,
    spec,
  });

  const tolerance = Math.max(atrTf * 0.25, currentPrice * 0.0001);
  const merged = mergeCandidates(rawCandidates, tolerance);

  const highQuality = merged.filter((c) => c.score >= 2);
  const candidates = highQuality.length ? highQuality : merged;

  const pick = candidates.length
    ? pickSniperLevel({ candidates, currentPrice, atr: atrTf, bias: biasInfo.bias })
    : pickSniperLevel({ candidates: [], currentPrice, atr: atrTf, bias: biasInfo.bias });

  const signal = buildSignalFromCandidate({
    candidate: pick.picked,
    input,
    spec,
    atrTf,
    tfCandles: candles,
    bias: biasInfo.bias,
    biasSource: biasInfo.source,
    mode: pick.mode,
  });

  const setups: TradingSignal[] = [signal];
  const demandSignal = signal.direction === "long" ? signal : null;
  const supplySignal = signal.direction === "short" ? signal : null;

  return {
    setup: signal,
    reason: `${timeframe} VP SNIPER [bias ${biasInfo.bias.toUpperCase()} · mode ${pick.mode} · score ${pick.picked.score}]: ${signal.signalLabel} @ ${signal.entry} (SL ${signal.stopLoss}, TP ${signal.takeProfit1})`,
    notes: signal.notes,
    setups,
    demandSignal,
    supplySignal,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals(input);
}