// src/lib/signal.ts
// PURE PRICE ACTION + VOLUME PROFILE SNIPER ENGINE
// v19.5 — DUAL-SIDE (BUY LIMIT + SELL LIMIT every analyze) + SCORE-FIRST + UNMITIGATED + STICKY ZONE LOCK
//
// · EVERY analyze returns BOTH a BUY LIMIT (buy-side candidate below price)
//   and a SELL LIMIT (sell-side candidate above price). The bias-side one is
//   primary; the counter side is marked institutional.counterBias=true.
// · CROSS-ENTRY TP1:
//     BUY LIMIT  TP1 = SELL LIMIT entry  (the opposite-side level)
//     SELL LIMIT TP1 = BUY LIMIT entry   (the opposite-side level)
//   TP2/TP3 use structural M15/H1 targets beyond TP1, or 3.2R / 4.0R fallback.
// · PICK: score-first. liquidity_sweep +30 > vp_val/vp_vah +20 > vp_poc +15 >
//     M5/M15 swing +12 > H1 +8 > H4 +6 > TF +4, + proximity bonus (max +10)
// · UNMITIGATED: VP POC/VAH/VAL and swing highs/lows are rejected if a candle
//     in the last 100 bars already closed through the level
// · LOCK: zone-aware (needs candles). Dies if a closed candle after lock time
//     breaks zoneBottom (long) / zoneTop (short), bias flips, or price crosses SL.
//     No age expiry. Locked primary + opposite side is still built fresh each time.
// · STALE-SL: signal.institutional.staleLock=true when locked SL is < 0.5×ATR
//     or > 12×ATR from entry at the current ATR — route.ts releases the lock
// · SL: structural invalidation (pool / VP extreme / swing) + M5 refine + ATR buffer
//     (slBufferAtr: fx/jpy 2.0, gold/silver/oil/index 2.5, crypto 3.0)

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
  swingStart: number; swingEnd: number; range: number; direction: SignalDirection;
  ret_0_5: number; ret_0_618: number;
  ext_1_272: number; ext_1_618: number; ext_2_0: number; ext_2_618: number; ext_4_236: number;
  tp1: number; tp2: number; tp3: number; tp4: number;
}

export interface ScaleEntry { price: number; allocationPct: number; label: string; }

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

export interface MTFContext {
  h4Structure?: any; h1Structure?: any; m15Structure?: any;
  m15VolumeProfile?: any;
  m15LiquidityZones?: any[];
  [k: string]: any;
}

export interface PreviousSignalLock {
  entry: number; sl: number; tp1: number; tp2: number; tp3: number;
  direction: SignalDirection; bias: "bullish" | "bearish"; tier: string; lockedAt: number;
  candidateKind?: string;
  candidatePrice?: number;
  candidateSource?: string;
  pickMode?: string;
  // v19.4+ zone-pin + score
  zoneTop?: number;
  zoneBottom?: number;
  score?: number;
  anchorPrice?: number;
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

interface SymbolVolProfile {
  atrMult: number; minStopAtr: number; maxStopAtr: number;
  tpLadder: [number, number, number]; slBufferAtr: number; slWickBufferAtr: number;
}

const DEFAULT_VOL_PROFILE: Record<AssetClass, SymbolVolProfile> = {
  fx:      { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.0, slWickBufferAtr: 2.5 },
  jpy:     { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.0, slWickBufferAtr: 2.5 },
  gold:    { atrMult: 1.3, minStopAtr: 2.0, maxStopAtr: 9.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.5, slWickBufferAtr: 2.5 },
  silver:  { atrMult: 1.3, minStopAtr: 2.0, maxStopAtr: 9.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.5, slWickBufferAtr: 2.5 },
  oil:     { atrMult: 1.2, minStopAtr: 2.0, maxStopAtr: 8.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.5, slWickBufferAtr: 2.5 },
  index:   { atrMult: 1.2, minStopAtr: 2.0, maxStopAtr: 8.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.5, slWickBufferAtr: 2.5 },
  crypto:  { atrMult: 1.5, minStopAtr: 2.5, maxStopAtr: 10.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 3.0, slWickBufferAtr: 3.0 },
  unknown: { atrMult: 1.0, minStopAtr: 2.0, maxStopAtr: 7.0, tpLadder: [1.8, 3.2, 4.0], slBufferAtr: 2.0, slWickBufferAtr: 2.5 },
};

function getVolProfile(spec: PairSpec): SymbolVolProfile {
  return DEFAULT_VOL_PROFILE[spec.cls] ?? DEFAULT_VOL_PROFILE.unknown;
}

const FIXED_TP1_RISK_MULT = 1.8;
const FIXED_TP2_RISK_MULT = 3.2;
const FIXED_TP3_RISK_MULT = 4.0;

const LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR = 0.0;
const VP_ENTRY_BUFFER_ATR = 0.05;

const SWING_WICK_LOOKBACK = 20;
const M5_REFINE_LOOKBACK = 24;

const SNIPER_SWEEP_LOOKBACK = 20;
const SNIPER_DISPLACEMENT_MIN_ATR = 0.5;
const SNIPER_STRUCTURE_LOOKBACK = 10;
const SNIPER_MAX_ATR_MULT = 2.0;
const SNIPER_HARD_ATR_MULT = 4.0;

const ORDER_FLOW_CANDLES = 5;
const SWEEP_LOOKBACK_CANDLES = 30;
const BOS_LOOKBACK_EVENTS = 3;

const REQUIRE_SNIPER_GATE_CONFIRMATION = false;

// unmitigated window: a VP/swing level is rejected if a candle in the last N
// bars already closed through it
const UNMITIGATED_WINDOW = 100;

// stale-lock: locked SL is suspect if its distance to entry is <0.5× or >12× current ATR
const STALE_SL_MIN_ATR = 0.5;
const STALE_SL_MAX_ATR = 12.0;

// cross-entry TP1: BUY TP1 = SELL entry, SELL TP1 = BUY entry.
// TP1 must still sit at least this far beyond entry (minGap = risk*0.25 OR
// this many ATR, whichever is bigger) — protects against the opposite entry
// being inside the SL zone.
const CROSS_TP_MIN_GAP_ATR = 0.30;

type CandidateKind = "liquidity_sweep" | "vp_poc" | "vp_vah" | "vp_val" | "swing_high" | "swing_low";

interface CandidateLevel {
  price: number; side: "buy" | "sell"; kind: CandidateKind; source: string;
  score: number;
  liquiditySide?: "buy_side" | "sell_side" | null;
  vpLevel?: "poc" | "vah" | "val" | null;
  vpTimeframe?: "TF" | "M15" | null;
  swingTimeframe?: "TF" | "M5" | "M15" | "H1" | "H4" | null;
}

function pushCandidate(cands: CandidateLevel[], currentPrice: number, price: number, kind: CandidateKind, source: string, opts: Partial<CandidateLevel> = {}): void {
  if (!Number.isFinite(price) || price <= 0) return;
  if (Math.abs(price - currentPrice) < 1e-9) return;
  const side: "buy" | "sell" = price < currentPrice ? "buy" : "sell";
  cands.push({
    price, side, kind, source, score: 0,
    liquiditySide: opts.liquiditySide ?? null,
    vpLevel: opts.vpLevel ?? null,
    vpTimeframe: opts.vpTimeframe ?? null,
    swingTimeframe: opts.swingTimeframe ?? null,
  });
}

interface SwingPoint { index: number; price: number; kind: "high" | "low"; }

function detectSwingPointsLocal(candles: Candle[], strength = 2): SwingPoint[] {
  const out: SwingPoint[] = [];
  const n = candles.length;
  if (n < strength * 2 + 1) return out;
  for (let i = strength; i < n - strength; i++) {
    const c = candles[i];
    let isHigh = true, isLow = true;
    for (let j = 1; j <= strength; j++) {
      if (c.high < candles[i - j].high || c.high < candles[i + j].high) isHigh = false;
      if (c.low > candles[i - j].low || c.low > candles[i + j].low) isLow = false;
    }
    if (isHigh) out.push({ index: i, price: c.high, kind: "high" });
    if (isLow) out.push({ index: i, price: c.low, kind: "low" });
  }
  return out;
}

function lastSwing(candles: Candle[], kind: "high" | "low", lookback = 60): number | null {
  if (!candles || candles.length < 5) return null;
  const slice = candles.slice(-lookback);
  const swings = detectSwingPointsLocal(slice, 2).filter((s) => s.kind === kind);
  if (!swings.length) return null;
  return swings[swings.length - 1].price;
}

interface SweepEvent { side: "buy_side" | "sell_side"; price: number; index: number; reclaimed: boolean; }

function detectLiquiditySweeps(candles: Candle[], lookback = SNIPER_SWEEP_LOOKBACK): SweepEvent[] {
  const out: SweepEvent[] = [];
  if (candles.length < lookback + 3) return out;
  const n = candles.length;
  const start = Math.max(2, n - lookback - 2);
  for (let i = start; i < n - 1; i++) {
    const c = candles[i];
    const prior = candles.slice(Math.max(0, i - 15), i);
    if (prior.length < 3) continue;
    const priorHighs = detectSwingPointsLocal(prior, 1).filter((s) => s.kind === "high").map((s) => s.price);
    const priorLows = detectSwingPointsLocal(prior, 1).filter((s) => s.kind === "low").map((s) => s.price);
    const priorHigh = priorHighs.length ? Math.max(...priorHighs) : -Infinity;
    const priorLow = priorLows.length ? Math.min(...priorLows) : Infinity;
    if (Number.isFinite(priorHigh) && c.high > priorHigh && c.close < priorHigh) out.push({ side: "buy_side", price: c.high, index: i, reclaimed: true });
    if (Number.isFinite(priorLow) && c.low < priorLow && c.close > priorLow) out.push({ side: "sell_side", price: c.low, index: i, reclaimed: true });
  }
  return out;
}

// bias detection — requires 2×ATR displacement AND a strict majority of disp candles
function detectBiasFromPriceAction(candles: Candle[], atrTf: number): { bias: "bullish" | "bearish"; source: string } {
  const n = candles.length;
  if (n < 20 || atrTf <= 0) return { bias: "bullish", source: "default (no data)" };

  const recent = candles.slice(-20);
  const firstClose = recent[0].close;
  const lastClose = recent[recent.length - 1].close;
  const disp = lastClose - firstClose;
  const dispAtr = disp / atrTf;

  const last10 = candles.slice(-10);
  let bullDisp = 0, bearDisp = 0;
  for (const c of last10) {
    const body = Math.abs(c.close - c.open);
    if (body >= atrTf * SNIPER_DISPLACEMENT_MIN_ATR) { if (c.close > c.open) bullDisp++; else bearDisp++; }
  }

  if (dispAtr >= 2.0 && bullDisp > bearDisp) return { bias: "bullish", source: `PA displacement +${dispAtr.toFixed(2)}×ATR (bull ${bullDisp}/bear ${bearDisp})` };
  if (dispAtr <= -2.0 && bearDisp > bullDisp) return { bias: "bearish", source: `PA displacement ${dispAtr.toFixed(2)}×ATR (bull ${bullDisp}/bear ${bearDisp})` };

  const lastSwingHigh = lastSwing(candles, "high", 40);
  const lastSwingLow = lastSwing(candles, "low", 40);
  if (lastSwingHigh != null && lastSwingLow != null) {
    const mid = (lastSwingHigh + lastSwingLow) / 2;
    if (lastClose > mid) return { bias: "bullish", source: `PA last close above 40-bar swing mid (${mid.toFixed(2)})` };
    return { bias: "bearish", source: `PA last close below 40-bar swing mid (${mid.toFixed(2)})` };
  }
  return { bias: lastClose >= firstClose ? "bullish" : "bearish", source: "PA last close vs 20-bar open" };
}

interface VpLevels { poc?: number; vah?: number; val?: number; bins?: any[]; }

function readVp(overlays: any): VpLevels {
  const vp = overlays?.volumeProfile;
  if (!vp) return {};
  const poc = Number(vp.poc); const vah = Number(vp.vah); const val = Number(vp.val);
  return {
    poc: Number.isFinite(poc) && poc > 0 ? poc : undefined,
    vah: Number.isFinite(vah) && vah > 0 ? vah : undefined,
    val: Number.isFinite(val) && val > 0 ? val : undefined,
    bins: Array.isArray(vp.bins) ? vp.bins : undefined,
  };
}

// v19.4+ — unmitigated check: reject a level if a candle in the last N bars
// already closed through it.
function isLevelUnmitigated(candles: Candle[], level: number, side: "buy" | "sell"): boolean {
  const win = candles.slice(-UNMITIGATED_WINDOW);
  if (!win.length) return true;
  if (side === "buy") return !win.some((c) => c.close < level - 1e-9);
  return !win.some((c) => c.close > level + 1e-9);
}

// ===== BUILD CANDIDATES — PA + VP (POC ALWAYS PUSHED, FILTERED FOR UNMITIGATED) =====

function buildCandidates(args: {
  input: InstitutionalSignalInput;
  currentPrice: number;
  candles: Candle[];
  bias: "bullish" | "bearish";
  atrTf: number;
  spec: PairSpec;
}): CandidateLevel[] {
  const { input, currentPrice, candles, atrTf, spec } = args;
  const cands: CandidateLevel[] = [];
  const notes: string[] = [];

  const vpTF = readVp(input.overlays);
  const vpM15 = readVp(input.m15Overlays ?? input.mtf?.m15VolumeProfile ?? null);

  const pushVp = (vp: VpLevels, tf: "TF" | "M15") => {
    const label = tf === "TF" ? "TF" : "M15";
    if (vp.val != null) {
      const side: "buy" | "sell" = vp.val < currentPrice ? "buy" : "sell";
      if (!isLevelUnmitigated(candles, vp.val, side)) { notes.push(`${label}.VP.VAL ${roundToPair(spec, vp.val)} mitigated — skipped`); return; }
      cands.push({ price: vp.val, side, kind: "vp_val", source: `${label}.VP.VAL ${roundToPair(spec, vp.val)}`, score: 3, liquiditySide: null, vpLevel: "val", vpTimeframe: tf, swingTimeframe: null });
    }
    if (vp.vah != null) {
      const side: "buy" | "sell" = vp.vah < currentPrice ? "buy" : "sell";
      if (!isLevelUnmitigated(candles, vp.vah, side)) { notes.push(`${label}.VP.VAH ${roundToPair(spec, vp.vah)} mitigated — skipped`); return; }
      cands.push({ price: vp.vah, side, kind: "vp_vah", source: `${label}.VP.VAH ${roundToPair(spec, vp.vah)}`, score: 3, liquiditySide: null, vpLevel: "vah", vpTimeframe: tf, swingTimeframe: null });
    }
    if (vp.poc != null) {
      const side: "buy" | "sell" = vp.poc < currentPrice ? "buy" : "sell";
      if (!isLevelUnmitigated(candles, vp.poc, side)) { notes.push(`${label}.VP.POC ${roundToPair(spec, vp.poc)} mitigated — skipped`); return; }
      cands.push({ price: vp.poc, side, kind: "vp_poc", source: `${label}.VP.POC ${roundToPair(spec, vp.poc)}`, score: 2, liquiditySide: null, vpLevel: "poc", vpTimeframe: tf, swingTimeframe: null });
    }
  };
  pushVp(vpTF, "TF");
  pushVp(vpM15, "M15");

  const rawLiq: any[] = [
    ...(Array.isArray((input.overlays as any)?.liquidityZones) ? (input.overlays as any).liquidityZones : []),
    ...(Array.isArray((input.m15Overlays as any)?.liquidityZones) ? (input.m15Overlays as any).liquidityZones : []),
    ...(Array.isArray((input.m5Overlays as any)?.liquidityZones) ? (input.m5Overlays as any).liquidityZones : []),
    ...(Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : []),
  ];
  for (const l of rawLiq) {
    const p = Number(l?.price); if (!Number.isFinite(p) || p <= 0) continue;
    const side: "buy_side" | "sell_side" | null = l?.type === "buy_side" ? "buy_side" : l?.type === "sell_side" ? "sell_side" : null;
    if (!side) continue;
    pushCandidate(cands, currentPrice, p, "liquidity_sweep", `Liquidity pool (${side}) @ ${roundToPair(spec, p)}`, { liquiditySide: side });
  }

  const sweeps = detectLiquiditySweeps(candles);
  for (const s of sweeps) {
    if (!s.reclaimed) continue;
    pushCandidate(cands, currentPrice, s.price, "liquidity_sweep", `PA sweep ${s.side} wick @ ${roundToPair(spec, s.price)}`, { liquiditySide: s.side });
  }

  const addSwings = (arr: Candle[], tf: "TF" | "M5" | "M15" | "H1" | "H4") => {
    if (!arr || arr.length < 10) return;
    const highs = detectSwingPointsLocal(arr, 2).filter((s) => s.kind === "high").map((s) => s.price);
    const lows = detectSwingPointsLocal(arr, 2).filter((s) => s.kind === "low").map((s) => s.price);
    for (const h of highs.slice(-3)) {
      if (!Number.isFinite(h) || h <= currentPrice) continue;
      if (!isLevelUnmitigated(candles, h, "sell")) { notes.push(`${tf} swing high ${roundToPair(spec, h)} mitigated — skipped`); continue; }
      pushCandidate(cands, currentPrice, h, "swing_high", `${tf} swing high ${roundToPair(spec, h)}`, { swingTimeframe: tf });
    }
    for (const l of lows.slice(-3)) {
      if (!Number.isFinite(l) || l >= currentPrice) continue;
      if (!isLevelUnmitigated(candles, l, "buy")) { notes.push(`${tf} swing low ${roundToPair(spec, l)} mitigated — skipped`); continue; }
      pushCandidate(cands, currentPrice, l, "swing_low", `${tf} swing low ${roundToPair(spec, l)}`, { swingTimeframe: tf });
    }
  };
  addSwings(candles, "TF");
  if (input.m5Candles) addSwings(input.m5Candles, "M5");
  if (input.m15Candles) addSwings(input.m15Candles, "M15");
  if (input.h1Candles) addSwings(input.h1Candles, "H1");
  if (input.h4Candles) addSwings(input.h4Candles, "H4");

  const addStructSwing = (struct: any, tf: "H1" | "H4" | "M15") => {
    if (!struct) return;
    const hi = Number(struct.lastSwingHigh?.price ?? struct.lastSwingHigh);
    const lo = Number(struct.lastSwingLow?.price ?? struct.lastSwingLow);
    if (Number.isFinite(hi) && hi > currentPrice && isLevelUnmitigated(candles, hi, "sell")) pushCandidate(cands, currentPrice, hi, "swing_high", `${tf} swing high ${roundToPair(spec, hi)}`, { swingTimeframe: tf });
    if (Number.isFinite(lo) && lo < currentPrice && isLevelUnmitigated(candles, lo, "buy")) pushCandidate(cands, currentPrice, lo, "swing_low", `${tf} swing low ${roundToPair(spec, lo)}`, { swingTimeframe: tf });
  };
  addStructSwing(input.mtf?.m15Structure, "M15");
  addStructSwing(input.mtf?.h1Structure, "H1");
  addStructSwing(input.mtf?.h4Structure, "H4");

  const last = candles[candles.length - 1];
  if (last) {
    if (last.high > currentPrice && isLevelUnmitigated(candles, last.high, "sell")) pushCandidate(cands, currentPrice, last.high, "swing_high", `PA last-candle high`, { swingTimeframe: "TF" });
    if (last.low < currentPrice && isLevelUnmitigated(candles, last.low, "buy")) pushCandidate(cands, currentPrice, last.low, "swing_low", `PA last-candle low`, { swingTimeframe: "TF" });
  }

  for (const c of cands) {
    if (c.kind === "liquidity_sweep") c.score += 4;
    if (c.kind === "vp_val" || c.kind === "vp_vah") c.score += 3;
    if (c.kind === "vp_poc") c.score += 2;
    if (c.swingTimeframe === "M5" || c.swingTimeframe === "M15") c.score += 2;
    if (c.swingTimeframe === "H1") c.score += 1;
  }
  (cands as any).__notes = notes;
  return cands;
}

// v19.4+ — mergeCandidates keeps the highest-priority candidate's REAL price (no averaging).
function mergeCandidates(cands: CandidateLevel[], tolerance: number): CandidateLevel[] {
  if (!cands.length) return [];
  const sorted = cands.slice().sort((a, b) => a.price - b.price);
  const merged: CandidateLevel[] = [];
  const prio = (x: CandidateLevel) => x.kind === "liquidity_sweep" ? 3 : x.kind.startsWith("vp_") ? 2 : 1;

  let cur: CandidateLevel = { ...sorted[0] };
  let curPrio = prio(sorted[0]);
  let curBestScore = sorted[0].score;
  let curMemberCount = 1;

  const flush = () => {
    cur.score = curBestScore + Math.min(curMemberCount - 1, 4);
    merged.push(cur);
  };

  for (let i = 1; i < sorted.length; i++) {
    const c = sorted[i];
    if (c.price - cur.price <= tolerance) {
      curMemberCount++;
      const p = prio(c);
      if (p > curPrio) {
        cur = { ...c };
        curPrio = p;
        curBestScore = Math.max(curBestScore, c.score);
      } else if (p === curPrio && c.score > curBestScore) {
        cur = { ...c };
        curBestScore = c.score;
      }
    } else {
      flush();
      cur = { ...c };
      curPrio = prio(c);
      curBestScore = c.score;
      curMemberCount = 1;
    }
  }
  flush();
  return merged;
}

function candidateTier(c: CandidateLevel): 0 | 1 | 2 | 3 {
  if (c.kind === "liquidity_sweep") return 0;
  if (c.kind === "vp_val" || c.kind === "vp_vah" || c.kind === "vp_poc") return 0;
  if (c.swingTimeframe === "M5" || c.swingTimeframe === "M15") return 1;
  if (c.swingTimeframe === "H1" || c.swingTimeframe === "H4") return 2;
  return 3;
}

function orderTypeFor(direction: "long" | "short", entryPrice: number, currentPrice: number): { type: OrderType; label: SignalLabel; side: "buy" | "sell" } {
  const EPS = 1e-9;
  if (direction === "long") {
    if (entryPrice < currentPrice - EPS) return { type: "limit", label: "BUY LIMIT", side: "buy" };
    return { type: "stop", label: "BUY STOP", side: "buy" };
  }
  if (entryPrice > currentPrice + EPS) return { type: "limit", label: "SELL LIMIT", side: "sell" };
  return { type: "stop", label: "SELL STOP", side: "sell" };
}

type PickMode = "sniper" | "nearest" | "counter-stop-fallback" | "hard-fallback" | "vp-always" | "vp-opposite";
// ===== SCORE-FIRST PICKER (supports forceSide) =============================
function pickCandidate(args: {
  candidates: CandidateLevel[]; currentPrice: number; currentAtr: number; m15Atr: number;
  bias: "bullish" | "bearish"; forceSide?: "buy" | "sell";
}): { picked: CandidateLevel; mode: PickMode } {
  const { candidates, currentPrice, currentAtr, m15Atr, bias, forceSide } = args;
  const maxDist = m15Atr > 0 ? Math.min(currentAtr * SNIPER_MAX_ATR_MULT, m15Atr * SNIPER_MAX_ATR_MULT) : currentAtr * SNIPER_MAX_ATR_MULT;
  const hardCap = currentAtr * SNIPER_HARD_ATR_MULT;
  const biasSide: "buy" | "sell" = forceSide ?? (bias === "bullish" ? "buy" : "sell");

  const strength = (c: CandidateLevel): number => {
    let s = c.score;
    if (c.kind === "liquidity_sweep") s += 30;
    else if (c.kind === "vp_val" || c.kind === "vp_vah") s += 20;
    else if (c.kind === "vp_poc") s += 15;
    else if (c.kind === "swing_high" || c.kind === "swing_low") {
      if (c.swingTimeframe === "M5" || c.swingTimeframe === "M15") s += 12;
      else if (c.swingTimeframe === "H1") s += 8;
      else if (c.swingTimeframe === "H4") s += 6;
      else s += 4;
    }
    if (c.vpTimeframe === "M15") s += 5;
    const distAtr = Math.abs(c.price - currentPrice) / (currentAtr || 1);
    s += Math.max(0, 10 - distAtr * 2);
    return s;
  };

  const ranked = candidates.slice().sort((a, b) => {
    const sa = strength(a), sb = strength(b);
    if (sb !== sa) return sb - sa;
    const ta = candidateTier(a), tb = candidateTier(b);
    if (ta !== tb) return ta - tb;
    return Math.abs(a.price - currentPrice) - Math.abs(b.price - currentPrice);
  });

  // 1) best candidate on the required side within sniper range
  const sideInRange = ranked.filter((c) => c.side === biasSide && Math.abs(c.price - currentPrice) <= maxDist);
  if (sideInRange.length) {
    const picked = sideInRange[0];
    const mode: PickMode = picked.kind.startsWith("vp_") ? "vp-always" : "sniper";
    return { picked, mode };
  }

  // 2) best candidate on the required side anywhere within hard cap
  const sideAnywhere = ranked.filter((c) => c.side === biasSide && Math.abs(c.price - currentPrice) <= hardCap);
  if (sideAnywhere.length) {
    const picked = sideAnywhere[0];
    const mode: PickMode = picked.kind.startsWith("vp_") ? "vp-always" : "nearest";
    return { picked, mode };
  }

  // 3) VP candidate on the required side, regardless of distance
  const anyVp = ranked.filter((c) => c.side === biasSide && (c.kind === "vp_poc" || c.kind === "vp_vah" || c.kind === "vp_val"));
  if (anyVp.length) {
    return { picked: anyVp[0], mode: "vp-opposite" };
  }

  // 4) any candidate on the required side (even if beyond hard cap) — better than nothing
  const anySide = ranked.filter((c) => c.side === biasSide);
  if (anySide.length) {
    return { picked: anySide[0], mode: "nearest" };
  }

  // 5) no candidate on that side → synthetic fallback anchored at currentPrice
  const fallback: CandidateLevel = {
    price: currentPrice, side: biasSide, kind: biasSide === "buy" ? "swing_low" : "swing_high",
    source: `market-anchored ${biasSide} fallback (no candidate on this side)`,
    score: 0, liquiditySide: null, vpLevel: null, vpTimeframe: null, swingTimeframe: null,
  };
  return { picked: fallback, mode: "hard-fallback" };
}

// ===== TPs =================================================================
type TpTimeframe = "M5" | "M15" | "H1" | "H4" | "TF";
interface TpTarget { price: number; label: string; source: string; tf: TpTimeframe; }

function collectStructuralTargets(args: { input: InstitutionalSignalInput; candles: Candle[]; side: "buy" | "sell"; entry: number; spec: PairSpec }): TpTarget[] {
  const { input, candles, side, entry, spec } = args;
  const out: TpTarget[] = [];
  const inDir = (p: number) => (side === "buy" ? p > entry + 1e-9 : p < entry - 1e-9);
  const push = (p: number, label: string, source: string, tf: TpTimeframe) => { if (!Number.isFinite(p) || !inDir(p)) return; out.push({ price: p, label, source, tf }); };

  const vpTF = readVp(input.overlays);
  const vpM15 = readVp(input.m15Overlays ?? input.mtf?.m15VolumeProfile ?? null);
  if (vpTF.vah != null) push(vpTF.vah, "TF VP VAH", "vpTF", "TF");
  if (vpTF.poc != null) push(vpTF.poc, "TF VP POC", "vpTF", "TF");
  if (vpTF.val != null) push(vpTF.val, "TF VP VAL", "vpTF", "TF");
  if (vpM15.vah != null) push(vpM15.vah, "M15 VP VAH", "vpM15", "M15");
  if (vpM15.poc != null) push(vpM15.poc, "M15 VP POC", "vpM15", "M15");
  if (vpM15.val != null) push(vpM15.val, "M15 VP VAL", "vpM15", "M15");

  const rawLiq: any[] = [
    ...(Array.isArray((input.overlays as any)?.liquidityZones) ? (input.overlays as any).liquidityZones : []),
    ...(Array.isArray((input.m15Overlays as any)?.liquidityZones) ? (input.m15Overlays as any).liquidityZones : []),
    ...(Array.isArray((input.m5Overlays as any)?.liquidityZones) ? (input.m5Overlays as any).liquidityZones : []),
    ...(Array.isArray(input.mtf?.m15LiquidityZones) ? input.mtf!.m15LiquidityZones! : []),
  ];
  for (const l of rawLiq) {
    const p = Number(l?.price); if (!Number.isFinite(p)) continue;
    const t = l?.type === "buy_side" ? "buy-side" : l?.type === "sell_side" ? "sell-side" : "?";
    push(p, `Liquidity ${t}`, "liquidityZones", "TF");
  }

  const addSwings = (arr: Candle[], tf: TpTimeframe) => {
    if (!arr || arr.length < 10) return;
    const swings = detectSwingPointsLocal(arr, 2);
    for (const s of swings.slice(-8)) {
      if (s.kind === "high") push(s.price, `${tf} swing high`, `swing-${tf}`, tf);
      else push(s.price, `${tf} swing low`, `swing-${tf}`, tf);
    }
  };
  addSwings(candles, "TF");
  if (input.m5Candles) addSwings(input.m5Candles, "M5");
  if (input.m15Candles) addSwings(input.m15Candles, "M15");
  if (input.h1Candles) addSwings(input.h1Candles, "H1");
  if (input.h4Candles) addSwings(input.h4Candles, "H4");

  const addStruct = (struct: any, tf: TpTimeframe) => {
    if (!struct) return;
    const hi = Number(struct.lastSwingHigh?.price ?? struct.lastSwingHigh);
    const lo = Number(struct.lastSwingLow?.price ?? struct.lastSwingLow);
    if (Number.isFinite(hi)) push(hi, `${tf} swing high`, `struct-${tf}`, tf);
    if (Number.isFinite(lo)) push(lo, `${tf} swing low`, `struct-${tf}`, tf);
  };
  addStruct(input.mtf?.m15Structure, "M15");
  addStruct(input.mtf?.h1Structure, "H1");
  addStruct(input.mtf?.h4Structure, "H4");

  const tolerance = Math.max((entry || 1) * 0.00005, (entry || 1) * 0.0001);
  const sorted = out.slice().sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
  const deduped: TpTarget[] = [];
  for (const t of sorted) { if (deduped.some((d) => Math.abs(d.price - t.price) <= tolerance)) continue; deduped.push(t); }
  return deduped.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry));
}

interface TpLadder { tp1: number; tp2: number; tp3: number; tp4: number; tp1Source: string; tp2Source: string; tp3Source: string; }

// v19.5 — CROSS-ENTRY TP1:
//   BUY  LIMIT TP1 = oppositeEntry (the SELL LIMIT's entry) when that makes sense
//   SELL LIMIT TP1 = oppositeEntry (the BUY LIMIT's entry)
// If oppositeEntry is missing, or it doesn't sit at least minGap beyond entry,
// fall back to the M5/M15 structural target / 1.8R.
function buildTpLadder(args: {
  input: InstitutionalSignalInput; candles: Candle[]; side: "buy" | "sell";
  entry: number; risk: number; spec: PairSpec; profile: SymbolVolProfile;
  oppositeEntry?: number | null;
  oppositeEntrySource?: string | null;
}): TpLadder {
  const { input, candles, side, entry, risk, spec, oppositeEntry, oppositeEntrySource } = args;
  const dirSign = side === "buy" ? 1 : -1;
  const isLong = side === "buy";
  const minGap = Math.max(risk * 0.25, entry * 0.00002);
  const crossMinGap = Math.max(minGap, risk * CROSS_TP_MIN_GAP_ATR);
  const structural = collectStructuralTargets({ input, candles, side, entry, spec });
  const inDir = (p: number) => (isLong ? p > entry + minGap : p < entry - minGap);
  const beyond = (p: number, ref: number) => (isLong ? p > ref + minGap : p < ref - minGap);
  const dist = (p: number) => Math.abs(p - entry);

  // ---- TP1: cross-entry (opposite-side entry) if it sits properly beyond entry ----
  let tp1: number | undefined;
  let tp1Source: string;

  const oppositeUsable =
    oppositeEntry != null && Number.isFinite(oppositeEntry) &&
    (isLong ? oppositeEntry > entry + crossMinGap : oppositeEntry < entry - crossMinGap);

  if (oppositeUsable) {
    tp1 = oppositeEntry!;
    tp1Source = `cross-entry · ${oppositeEntrySource ?? "opposite side entry"} @ ${roundToPair(spec, oppositeEntry!)}`;
  } else {
    const tp1Pool = structural.filter((t) => inDir(t.price) && (t.tf === "M5" || t.tf === "M15")).sort((a, b) => dist(a.price) - dist(b.price));
    if (tp1Pool.length) { tp1 = tp1Pool[0].price; tp1Source = `${tp1Pool[0].tf} · ${tp1Pool[0].label}`; }
    else {
      const anyStruct = structural.filter((t) => inDir(t.price)).sort((a, b) => dist(a.price) - dist(b.price))[0];
      if (anyStruct) { tp1 = anyStruct.price; tp1Source = `${anyStruct.tf} · ${anyStruct.label} (fallback: no M5/M15, no cross-entry)`; }
      else { tp1 = entry + dirSign * risk * FIXED_TP1_RISK_MULT; tp1Source = `${FIXED_TP1_RISK_MULT}× risk (fallback: no cross-entry, no structure)`; }
    }
  }

  // ---- TP2: M15 structural beyond TP1, else 3.2R ----
  const tp2Pool = structural.filter((t) => inDir(t.price) && beyond(t.price, tp1!) && t.tf === "M15").sort((a, b) => dist(a.price) - dist(b.price));
  let tp2: number, tp2Source: string;
  if (tp2Pool.length) { tp2 = tp2Pool[0].price; tp2Source = `M15 · ${tp2Pool[0].label}`; }
  else {
    const anyBeyond = structural.filter((t) => inDir(t.price) && beyond(t.price, tp1!)).sort((a, b) => dist(a.price) - dist(b.price))[0];
    if (anyBeyond) { tp2 = anyBeyond.price; tp2Source = `${anyBeyond.tf} · ${anyBeyond.label} (fallback: no M15)`; }
    else { tp2 = entry + dirSign * risk * FIXED_TP2_RISK_MULT; tp2Source = `${FIXED_TP2_RISK_MULT}× risk (fallback)`; }
  }

  // ---- TP3: H1/H4 structural beyond TP2, else 4.0R ----
  const tp3Pool = structural.filter((t) => inDir(t.price) && beyond(t.price, tp2) && (t.tf === "H1" || t.tf === "H4")).sort((a, b) => dist(a.price) - dist(b.price));
  let tp3: number, tp3Source: string;
  if (tp3Pool.length) { tp3 = tp3Pool[0].price; tp3Source = `${tp3Pool[0].tf} · ${tp3Pool[0].label}`; }
  else {
    const anyBeyond = structural.filter((t) => inDir(t.price) && beyond(t.price, tp2)).sort((a, b) => dist(a.price) - dist(b.price))[0];
    if (anyBeyond) { tp3 = anyBeyond.price; tp3Source = `${anyBeyond.tf} · ${anyBeyond.label} (fallback: no H1)`; }
    else { tp3 = entry + dirSign * risk * FIXED_TP3_RISK_MULT; tp3Source = `${FIXED_TP3_RISK_MULT}× risk (fallback)`; }
  }

  const ordered = isLong ? [tp1!, tp2, tp3].sort((a, b) => a - b) : [tp1!, tp2, tp3].sort((a, b) => b - a);
  tp1 = ordered[0]; tp2 = ordered[1]; tp3 = ordered[2];
  return { tp1: roundToPair(spec, tp1), tp2: roundToPair(spec, tp2), tp3: roundToPair(spec, tp3), tp4: roundToPair(spec, tp3), tp1Source, tp2Source, tp3Source };
}

// ===== SNIPER GATE =========================================================
interface SniperGateResult { sweepDetected: boolean; sweepSide: "buy_side" | "sell_side" | null; sweepPrice: number | null; reclaimed: boolean; displacementDetected: boolean; displacementDirection: "bullish" | "bearish" | null; displacementAtrRatio: number; structureShifted: boolean; structureShiftDirection: "bullish" | "bearish" | null; structureBrokenLevel: number | null; confirmed: boolean; }

function runSniperGate(candles: Candle[], atrTf: number, direction: "long" | "short"): SniperGateResult {
  const empty: SniperGateResult = { sweepDetected: false, sweepSide: null, sweepPrice: null, reclaimed: false, displacementDetected: false, displacementDirection: null, displacementAtrRatio: 0, structureShifted: false, structureShiftDirection: null, structureBrokenLevel: null, confirmed: false };
  if (candles.length < SNIPER_SWEEP_LOOKBACK + 3 || atrTf <= 0) return empty;
  const slice = candles.slice(-(SNIPER_SWEEP_LOOKBACK + 2), -1);
  let swingHigh = -Infinity, swingLow = Infinity;
  for (let i = 2; i < slice.length - 2; i++) {
    const c = slice[i];
    if (c.high >= slice[i - 1].high && c.high >= slice[i + 1].high && c.high >= slice[i - 2].high && c.high >= slice[i + 2].high) if (c.high > swingHigh) swingHigh = c.high;
    if (c.low <= slice[i - 1].low && c.low <= slice[i + 1].low && c.low <= slice[i - 2].low && c.low <= slice[i + 2].low) if (c.low < swingLow) swingLow = c.low;
  }
  const prev = candles[candles.length - 2]; const last = candles[candles.length - 1];
  let sweepDetected = false, sweepSide: "buy_side" | "sell_side" | null = null, sweepPrice: number | null = null, reclaimed = false;
  if (Number.isFinite(swingHigh) && prev.high > swingHigh && prev.close < swingHigh) { sweepDetected = true; sweepSide = "buy_side"; sweepPrice = prev.high; reclaimed = true; }
  if (Number.isFinite(swingLow) && prev.low < swingLow && prev.close > swingLow) { sweepDetected = true; sweepSide = "sell_side"; sweepPrice = prev.low; reclaimed = true; }
  const body = Math.abs(last.close - last.open); const ratio = body / atrTf;
  const displacementDetected = ratio >= SNIPER_DISPLACEMENT_MIN_ATR;
  const displacementDirection: "bullish" | "bearish" | null = displacementDetected ? (last.close > last.open ? "bullish" : "bearish") : null;
  let structureShifted = false, structureShiftDirection: "bullish" | "bearish" | null = null, structureBrokenLevel: number | null = null;
  if (sweepDetected && sweepSide) {
    const recent = candles.slice(-SNIPER_STRUCTURE_LOOKBACK);
    if (sweepSide === "sell_side") { let rh = -Infinity; for (let i = 0; i < recent.length - 1; i++) if (recent[i].high > rh) rh = recent[i].high; if (last.close > rh) { structureShifted = true; structureShiftDirection = "bullish"; structureBrokenLevel = rh; } }
    else if (sweepSide === "buy_side") { let rl = Infinity; for (let i = 0; i < recent.length - 1; i++) if (recent[i].low < rl) rl = recent[i].low; if (last.close < rl) { structureShifted = true; structureShiftDirection = "bearish"; structureBrokenLevel = rl; } }
  }
  const directionOK = (direction === "long" && sweepSide === "sell_side" && displacementDirection === "bullish" && structureShiftDirection === "bullish") || (direction === "short" && sweepSide === "buy_side" && displacementDirection === "bearish" && structureShiftDirection === "bearish");
  return { sweepDetected, sweepSide, sweepPrice, reclaimed, displacementDetected, displacementDirection, displacementAtrRatio: ratio, structureShifted, structureShiftDirection, structureBrokenLevel, confirmed: sweepDetected && reclaimed && displacementDetected && structureShifted && directionOK };
}

// ===== STRUCTURAL SL =======================================================
interface ProSlResult { sl: number; basis: string; levelsUsed: { label: string; price: number; used: boolean; reason: string }[]; capped: "exact" | "maxStop cap applied" | "minStop floor applied"; }

function computeProfessionalSl(args: { direction: "long" | "short"; entry: number; atrTf: number; candidate: CandidateLevel; overlays: any; candles: Candle[]; spec: PairSpec; profile: SymbolVolProfile; input?: InstitutionalSignalInput; }): ProSlResult {
  const { direction, entry, atrTf, candidate, spec, profile, input } = args;
  const minStop = atrTf * profile.minStopAtr; const maxStop = atrTf * profile.maxStopAtr;
  const isLong = direction === "long"; const entryR = roundToPair(spec, entry); const slBuffer = atrTf * profile.slBufferAtr;

  let anchor: number | null = null; let anchorBasis = ""; let anchorLabel = "";

  if (candidate.kind === "liquidity_sweep") { anchor = candidate.price; anchorBasis = candidate.liquiditySide === "sell_side" ? "liq-sell-side" : "liq-buy-side"; anchorLabel = `liquidity pool`; }
  else if (candidate.vpLevel) {
    const vp = readVp(input?.overlays);
    if (isLong) anchor = vp.val != null ? Math.min(vp.val, candidate.price) : candidate.price - atrTf;
    else anchor = vp.vah != null ? Math.max(vp.vah, candidate.price) : candidate.price + atrTf;
    anchorBasis = `vp-${isLong ? "val" : "vah"}`; anchorLabel = `VP ${isLong ? "VAL" : "VAH"}`;
  } else if (candidate.kind === "swing_high" || candidate.kind === "swing_low") {
    anchor = candidate.price; anchorBasis = candidate.kind;
    anchorLabel = `${candidate.swingTimeframe ?? "TF"} swing ${candidate.kind === "swing_high" ? "high" : "low"}`;
  } else {
    const h1 = lastSwing(input?.h1Candles ?? [], isLong ? "low" : "high", 60);
    const m15 = lastSwing(input?.m15Candles ?? [], isLong ? "low" : "high", 60);
    const cands: { price: number; label: string }[] = [];
    if (h1 != null && (isLong ? h1 < entry : h1 > entry)) cands.push({ price: h1, label: "H1 swing" });
    if (m15 != null && (isLong ? m15 < entry : m15 > entry)) cands.push({ price: m15, label: "M15 swing" });
    if (cands.length) { cands.sort((a, b) => Math.abs(a.price - entry) - Math.abs(b.price - entry)); anchor = cands[0].price; anchorBasis = "htf-swing"; anchorLabel = cands[0].label; }
    else { anchor = isLong ? candidate.price - atrTf : candidate.price + atrTf; anchorBasis = "candidate-price-fallback"; anchorLabel = "candidate price ± 1×ATR"; }
  }

  const m5 = input?.m5Candles ?? [];
  const win = m5.length >= 8 ? m5.slice(-M5_REFINE_LOOKBACK) : args.candles.slice(-M5_REFINE_LOOKBACK);
  let m5Refined = false;
  if (win.length >= 5) {
    if (isLong) {
      const between = win.map((c) => c.low).filter((l) => Number.isFinite(l) && l > anchor! && l < entry);
      if (between.length) { const lvl = Math.min(...between); if (lvl > anchor! + minStop * 0.25) { anchor = lvl; anchorBasis = "m5-refined"; anchorLabel = `M5 swing low ${roundToPair(spec, lvl)}`; m5Refined = true; } }
    } else {
      const between = win.map((c) => c.high).filter((h) => Number.isFinite(h) && h < anchor! && h > entry);
      if (between.length) { const lvl = Math.max(...between); if (lvl < anchor! - minStop * 0.25) { anchor = lvl; anchorBasis = "m5-refined"; anchorLabel = `M5 swing high ${roundToPair(spec, lvl)}`; m5Refined = true; } }
    }
  }

  const slRaw = isLong ? anchor! - slBuffer : anchor! + slBuffer;
  let sl = roundToPair(spec, slRaw); let capped: ProSlResult["capped"] = "exact";
  const dist = Math.abs(entryR - sl);
  if (dist < minStop) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }
  else if (dist > maxStop) { sl = roundToPair(spec, isLong ? entryR - maxStop : entryR + maxStop); capped = "maxStop cap applied"; }
  if ((isLong && sl >= entryR) || (!isLong && sl <= entryR)) { sl = roundToPair(spec, isLong ? entryR - minStop : entryR + minStop); capped = "minStop floor applied"; }

  return { sl, basis: anchorBasis, capped, levelsUsed: [{ label: anchorLabel || anchorBasis, price: roundToPair(spec, anchor!), used: true, reason: `${isLong ? "BUY" : "SELL"} ${"LIMIT/STOP"} — invalidation anchor (${anchorBasis}) ± ${profile.slBufferAtr}× ATR (${spec.cls} profile)${m5Refined ? " · M5 refined" : ""}` }] };
}

// ===== SCALE ===============================================================
function buildScaleEntries(args: { direction: "long" | "short"; entry: number; zone: { top: number; bottom: number } | null; spec: PairSpec; atrTf: number; vp?: { poc?: number | null; vah?: number | null; val?: number | null } | null; }): ScaleEntry[] {
  const { direction, entry, zone, spec, vp } = args;
  const entries: ScaleEntry[] = [];
  const isLong = direction === "long";
  const poc = Number(vp?.poc), vah = Number(vp?.vah), val = Number(vp?.val);
  const hasPoc = Number.isFinite(poc), hasVah = Number.isFinite(vah), hasVal = Number.isFinite(val);
  if (hasPoc || hasVah || hasVal) {
    const primary = entry;
    const secondary = isLong ? (hasPoc && Math.abs(poc - primary) > 1e-9 ? poc : hasVal ? val : null) : (hasPoc && Math.abs(poc - primary) > 1e-9 ? poc : hasVah ? vah : null);
    const far = zone ? (isLong ? zone.bottom : zone.top) : (isLong ? (hasVal ? val : primary) : (hasVah ? vah : primary));
    const pts: Array<{ price: number; pct: number; label: string }> = [{ price: primary, pct: 40, label: "limit-1-vp-retest" }];
    if (secondary != null && Number.isFinite(secondary) && (isLong ? secondary <= primary + 1e-9 : secondary >= primary - 1e-9)) pts.push({ price: secondary, pct: 35, label: "limit-2-vp-poc" });
    if (far != null && Number.isFinite(far) && Math.abs(far - primary) > 1e-9 && (isLong ? far <= primary + 1e-9 : far >= primary - 1e-9)) pts.push({ price: far, pct: 25, label: "limit-3-vp-or-zone-far" });
    const sum = pts.reduce((s, p) => s + p.pct, 0) || 100;
    for (const p of pts) entries.push({ price: roundToPair(spec, p.price), allocationPct: Math.round((p.pct / sum) * 100), label: p.label });
    if (entries.length) return entries;
  }
  entries.push({ price: roundToPair(spec, entry), allocationPct: 100, label: "single-limit" });
  return entries;
}

// ===== PROFESSIONAL CHECKS ================================================
type CheckAdjustment = { label: string; delta: number; reason: string; };

function runProfessionalChecks(args: { direction: "long" | "short"; entry: number; currentPrice: number; candles: Candle[]; overlays: any; spec: PairSpec }): { adjustments: CheckAdjustment[]; premiumDiscount: any; structure: any; sweep: any; proxyOrderFlow: any; vpOrderFlow: any } {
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
    for (const s of sweeps) { if (s?.side !== wantSide) continue; if (!s?.reclaimed) continue; const idx = Number(s?.index ?? -1); if (!Number.isFinite(idx) || idx < 0) continue; const ago = lastIdx - idx; if (ago < 0 || ago > SWEEP_LOOKBACK_CANDLES) continue; if (bestAgo == null || ago < bestAgo) { best = s; bestAgo = ago; } }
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

  return { adjustments, premiumDiscount: pd, structure: structureCheck, sweep: sweepCheck, proxyOrderFlow: proxyCheck, vpOrderFlow: vpFlowCheck };
}

function valueToConfidence(v: number): Confidence { if (v >= 2) return "HIGH"; if (v >= 1) return "MEDIUM"; return "WEAK"; }
// ===== BUILD SIGNAL ========================================================
function buildSignalFromCandidate(args: {
  candidate: CandidateLevel; input: InstitutionalSignalInput; spec: PairSpec;
  atrTf: number; m15Atr: number; tfCandles: Candle[];
  bias: "bullish" | "bearish"; biasSource: string;
  mode: PickMode; profile: SymbolVolProfile;
  forceDirection?: SignalDirection;
  counterBias?: boolean;
  oppositeEntry?: number | null;
  oppositeEntrySource?: string | null;
}): TradingSignal {
  const { candidate, input, spec, atrTf, tfCandles, bias, biasSource, mode, profile, forceDirection, counterBias, oppositeEntry, oppositeEntrySource } = args;
  const { currentPrice, pair } = input;
  const direction: SignalDirection = forceDirection ?? (bias === "bullish" ? "long" : "short");

  const isLiqPick = candidate.kind === "liquidity_sweep";
  const isVpPick = candidate.kind === "vp_poc" || candidate.kind === "vp_vah" || candidate.kind === "vp_val";
  const isSwingPick = candidate.kind === "swing_high" || candidate.kind === "swing_low";

  const entryBufferAtr = isLiqPick ? LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR : isVpPick ? VP_ENTRY_BUFFER_ATR : isSwingPick ? 0.0 : 0.5;
  const baseBuffer = atrTf * entryBufferAtr;

  let entryRaw: number;
  if (isVpPick && VP_ENTRY_BUFFER_ATR > 0) entryRaw = direction === "long" ? candidate.price + baseBuffer : candidate.price - baseBuffer;
  else entryRaw = candidate.price;
  const entryE = roundToPair(spec, entryRaw);

  const oType = orderTypeFor(direction, entryE, currentPrice);
  const orderType: OrderType = oType.type;
  const signalLabel: SignalLabel = oType.label;
  const side: "buy" | "sell" = oType.side;

  const proSl = computeProfessionalSl({ direction, entry: entryE, atrTf, candidate, overlays: input.overlays, candles: tfCandles, spec, profile, input });
  const stopLossE = proSl.sl;
  const risk = Math.abs(entryE - stopLossE);

  const ladder = buildTpLadder({
    input, candles: tfCandles, side, entry: entryE, risk, spec, profile,
    oppositeEntry: oppositeEntry ?? null,
    oppositeEntrySource: oppositeEntrySource ?? null,
  });
  const tp1 = ladder.tp1, tp2 = ladder.tp2, tp3 = ladder.tp3, tp4 = ladder.tp4;

  const vpForScale = readVp(input.overlays);
  const scaleEntries = buildScaleEntries({ direction, entry: entryE, zone: null, spec, atrTf, vp: { poc: vpForScale.poc, vah: vpForScale.vah, val: vpForScale.val } });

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

  const baseConfidenceValue = counterBias ? 0 : (mode === "vp-always" ? 2 : mode === "sniper" ? 2 : mode === "nearest" ? 1 : mode === "vp-opposite" ? 1 : 0);
  const baseConfidence: Confidence = valueToConfidence(baseConfidenceValue);
  const checks = runProfessionalChecks({ direction, entry: entryE, currentPrice, candles: tfCandles, overlays: input.overlays, spec });
  const adjustments: CheckAdjustment[] = [...checks.adjustments];

  let confValue = baseConfidenceValue; for (const a of adjustments) confValue += a.delta;
  confValue = Math.max(0, Math.min(2, confValue));
  const finalConfidence = valueToConfidence(confValue);
  const lowConfluenceWarning = candidate.score < 2 ? "⚠ LOW CONFLUENCE — using nearest available level" : null;

  return {
    pair, timeframe: input.timeframe, timestamp: lastCandle.time, direction, orderType, signalLabel,
    entry: entryE, stopLoss: stopLossE, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips, riskReward, confidence: finalConfidence,
    score: Math.min(100, 60 + Math.min(candidate.score, 6) * 10),
    scaleEntries,
    notes: [
      `${input.timeframe} ${signalLabel} — PURE PA + VP ENGINE v19.5 (DUAL-SIDE · CROSS-ENTRY TP1 · mode=${mode}${counterBias ? " · counter-bias" : ""})`,
      `Bias: ${bias.toUpperCase()} · source=${biasSource}${counterBias ? " · ⚠ this side is COUNTER-BIAS" : ""}`,
      `Asset class: ${spec.cls} · vol profile: atrMult=${profile.atrMult} · minStop=${profile.minStopAtr} · maxStop=${profile.maxStopAtr} · slBuffer=${profile.slBufferAtr}`,
      `Candidate: ${candidate.kind} · ${candidate.source} · @ ${roundToPair(spec, candidate.price)}`,
      `Candidate score: ${candidate.score} · side=${side}${candidate.liquiditySide ? ` · liquiditySide=${candidate.liquiditySide}` : ""}${candidate.vpLevel ? ` · vpLevel=${candidate.vpLevel}(${candidate.vpTimeframe})` : ""}${candidate.swingTimeframe ? ` · swingTF=${candidate.swingTimeframe}` : ""}`,
      `ATR(${input.timeframe}) = ${roundToPair(spec, atrTf)} · ATR% = ${(atrTf / currentPrice * 100).toFixed(3)}%`,
      `Entry = ${entryE} (buffer ${entryBufferAtr}× ATR = ${roundToPair(spec, baseBuffer)}) · ${orderType.toUpperCase()} (entry ${entryE < currentPrice ? "below" : "above"} currentPrice ${roundToPair(spec, currentPrice)})`,
      `SL = ${stopLossE} · basis=${proSl.basis} · ${proSl.capped}`,
      `SL anchor: ${proSl.levelsUsed.filter((l) => l.used).map((l) => `${l.label}@${l.price}`).join(" | ") || "fallback"}`,
      `Scale entries: ${scaleEntries.map((e) => `${e.price}@${e.allocationPct}%`).join(" | ")}`,
      `TP1 = ${tp1} [${ladder.tp1Source}]`,
      `TP2 = ${tp2} [${ladder.tp2Source}]`,
      `TP3 = ${tp3} [${ladder.tp3Source}]`,
      `R:R = ${riskReward.join(" / ")}`,
      `Sniper-gate confirmation: ${REQUIRE_SNIPER_GATE_CONFIRMATION ? "REQUIRED" : "OFF (anticipatory entry)"}`,
      `Professional checks:`,
      ...adjustments.map((a) => `  · ${a.label} ${a.delta > 0 ? "+" : ""}${a.delta} — ${a.reason}`),
      `Confidence: ${baseConfidence} → ${finalConfidence}`,
      ...(lowConfluenceWarning ? [lowConfluenceWarning] : []),
      ...(sessionGood ? [`Session: ${session} ✓`] : [`Session: ${session} ✗`]),
    ],
    zone: null, fibonacci: fibData, setupStatus: "ready",
    institutional: {
      engine: "pure-pa-vp-v19.5-dual-side-cross-tp1",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias,
      biasSource, directionLock: counterBias ? `counterBias side → ${direction} (against ${bias} bias)` : `bias ${bias} → ${direction}`,
      counterBias: counterBias === true,
      pickMode: mode,
      locked: false,
      staleLock: false,
      candidateKind: candidate.kind, candidateSource: candidate.source,
      entryTier: candidate.kind,
      candidateLevel: roundToPair(spec, candidate.price),
      candidateDistance: roundToPair(spec, Math.abs(candidate.price - currentPrice)),
      candidateDistanceAtr: Number((Math.abs(candidate.price - currentPrice) / (atrTf || 1)).toFixed(3)),
      liquiditySide: candidate.liquiditySide ?? null,
      vpLevel: candidate.vpLevel ?? null, vpTimeframe: candidate.vpTimeframe ?? null,
      swingTimeframe: candidate.swingTimeframe ?? null,
      sweepAnticipation: isLiqPick,
      sniperGateRequired: REQUIRE_SNIPER_GATE_CONFIRMATION,
      liquiditySweepEntryBufferAtr: LIQUIDITY_SWEEP_ENTRY_BUFFER_ATR,
      vpEntryBufferAtr: VP_ENTRY_BUFFER_ATR,
      confluenceScore: candidate.score,
      assetClass: spec.cls, pipSize: spec.pipSize, decimals: spec.decimals,
      volProfile: { atrMult: profile.atrMult, minStopAtr: profile.minStopAtr, maxStopAtr: profile.maxStopAtr, tpLadder: profile.tpLadder, slBufferAtr: profile.slBufferAtr, slWickBufferAtr: profile.slWickBufferAtr },
      currentAtr: roundToPair(spec, atrTf), m15Atr: roundToPair(spec, args.m15Atr),
      atrPct: Number((atrTf / currentPrice * 100).toFixed(3)),
      entryBufferAtr, baseBuffer: roundToPair(spec, baseBuffer),
      slBasis: proSl.basis, slCapped: proSl.capped, slExact: stopLossE, slLevelsUsed: proSl.levelsUsed,
      slAnchor: { mode: proSl.basis, bufferAtr: profile.slBufferAtr },
      scaleEntries,
      tpMethod: "cross-entry → M15 → H1 (fallback 1.8R/3.2R/4.0R)",
      tp1Source: ladder.tp1Source, tp2Source: ladder.tp2Source, tp3Source: ladder.tp3Source,
      tpMultiples: [FIXED_TP1_RISK_MULT, FIXED_TP2_RISK_MULT, FIXED_TP3_RISK_MULT, FIXED_TP3_RISK_MULT],
      oppositeEntry: oppositeEntry ?? null,
      oppositeEntrySource: oppositeEntrySource ?? null,
      currentPrice: roundToPair(spec, currentPrice),
      htfAligned, htfCounterTrend: !htfAligned, lowConfluence: candidate.score < 2,
      professionalChecks: checks,
      confidenceBreakdown: { start: baseConfidence, startValue: baseConfidenceValue, baseSource: `pickMode=${mode}${counterBias ? " · counterBias" : ""} → ${baseConfidence}`, adjustments, finalValue: confValue, final: finalConfidence },
      // zone-pin fields carried into the sticky lock
      zoneTop: candidate.kind === "swing_high" ? candidate.price : (candidate.kind === "vp_vah" ? candidate.price : null),
      zoneBottom: candidate.kind === "swing_low" ? candidate.price : (candidate.kind === "vp_val" ? candidate.price : null),
      anchorPrice: candidate.price,
      strengthScore: (candidate.score || 0) + (isLiqPick ? 30 : isVpPick ? 15 : 10),
    },
  };
}

// ===== STICKY LOCK (zone-aware + stale-SL hint) ============================
function isLockStillValid(lock: PreviousSignalLock | null, currentBias: "bullish" | "bearish", currentPrice: number, candles?: Candle[]): boolean {
  if (!lock) return false;
  if (lock.bias !== currentBias) return false;
  if (lock.direction === "long" && currentPrice <= lock.sl) return false;
  if (lock.direction === "short" && currentPrice >= lock.sl) return false;

  if (candles && candles.length) {
    const after = candles.filter((c) => c.time > lock.lockedAt);
    if (after.length > 0) {
      if (lock.direction === "long" && lock.zoneBottom != null) {
        if (after.some((c) => c.close < lock.zoneBottom!)) return false;
      }
      if (lock.direction === "short" && lock.zoneTop != null) {
        if (after.some((c) => c.close > lock.zoneTop!)) return false;
      }
    }
  }
  return true;
}

function buildLockedSignal(args: { lock: PreviousSignalLock; input: InstitutionalSignalInput; spec: PairSpec; atrTf: number; m15Atr: number; tfCandles: Candle[]; bias: "bullish" | "bearish"; biasSource: string; profile: SymbolVolProfile; }): TradingSignal {
  const { lock, input, spec, atrTf, m15Atr, tfCandles, bias, biasSource, profile } = args;
  const { currentPrice, pair } = input;
  const direction = lock.direction;
  const entryE = roundToPair(spec, lock.entry);
  const stopLossE = roundToPair(spec, lock.sl);

  const lockRisk = Math.abs(entryE - stopLossE);
  const lockRiskAtr = atrTf > 0 ? lockRisk / atrTf : 0;
  const staleLock = lockRiskAtr < STALE_SL_MIN_ATR || lockRiskAtr > STALE_SL_MAX_ATR;

  const oType = orderTypeFor(direction, entryE, currentPrice);
  const orderType: OrderType = oType.type;
  const signalLabel: SignalLabel = oType.label;
  const side: "buy" | "sell" = oType.side;

  const tp1 = roundToPair(spec, lock.tp1), tp2 = roundToPair(spec, lock.tp2), tp3 = roundToPair(spec, lock.tp3), tp4 = tp3;
  const risk = lockRisk;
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
      `${input.timeframe} ${signalLabel} — LOCKED from previous signal (tier=${lock.tier})${staleLock ? " · ⚠ STALE SL" : ""}`,
      `Bias: ${bias.toUpperCase()} · source=${biasSource}`,
      `Entry = ${entryE} · SL = ${stopLossE} · risk = ${roundToPair(spec, risk)} · order=${orderType.toUpperCase()}`,
      `Lock risk vs current ATR: ${lockRiskAtr.toFixed(2)}× ATR${staleLock ? ` (outside [${STALE_SL_MIN_ATR}×–${STALE_SL_MAX_ATR}×] → release lock)` : ""}`,
      `TP1 = ${tp1} · TP2 = ${tp2} · TP3 = ${tp3}`,
      `R:R = ${riskReward.join(" / ")}`,
      `Lock: candidateKind=${lock.candidateKind ?? "n/a"} · candidatePrice=${lock.candidatePrice ?? "n/a"} · pickMode=${lock.pickMode ?? "n/a"}`,
      `Zone pin: zoneBottom=${lock.zoneBottom ?? "n/a"} · zoneTop=${lock.zoneTop ?? "n/a"} · score=${lock.score ?? "n/a"}`,
    ],
    zone: null, fibonacci: fibData, setupStatus: "locked",
    institutional: {
      engine: "pure-pa-vp-v19.5-dual-side-cross-tp1",
      timeframe: input.timeframe, side, signalLabel, orderType, direction, bias,
      biasSource, pickMode: lock.pickMode ?? "previous-signal-lock", entryTier: lock.candidateKind ?? lock.tier,
      locked: true,
      staleLock,
      counterBias: false,
      lockRiskAtr: Number(lockRiskAtr.toFixed(3)),
      lock, atrTf: roundToPair(spec, atrTf), m15Atr: roundToPair(spec, m15Atr),
      volProfile: profile, currentPrice: roundToPair(spec, currentPrice),
      candidateKind: lock.candidateKind ?? null,
      candidatePrice: lock.candidatePrice ?? null,
      candidateSource: lock.candidateSource ?? null,
      candidateLevel: lock.candidatePrice ?? null,
      zoneTop: lock.zoneTop ?? null,
      zoneBottom: lock.zoneBottom ?? null,
      score: lock.score ?? null,
      anchorPrice: lock.anchorPrice ?? lock.candidatePrice ?? null,
      strengthScore: lock.score ?? null,
      htfAligned: (direction === "long" && bias === "bullish") || (direction === "short" && bias === "bearish"),
      htfCounterTrend: false, lowConfluence: false,
      sticky: true,
    },
  };
}

function shouldSkipInStrictMode(signal: TradingSignal, mode: SniperMode): boolean {
  if (mode !== "strict") return false;
  if (signal.confidence === "WEAK") return true;
  const inst = signal.institutional ?? {};
  if (inst.lowConfluence === true) return true;
  return false;
}

// ===== BUILD ===============================================================
function buildInstitutionalSignals(args: { input: InstitutionalSignalInput }): InstitutionalSignalResult {
  const { input } = args;
  const { pair, candles, currentPrice } = input;
  const notes: string[] = [];
  if (!candles || candles.length < 30) return { setup: null, reason: "insufficient candles", notes: ["need >= 30 candles"] };

  const spec = classifyPair(pair);
  const profile = getVolProfile(spec);
  const atrTf = calcATR(candles, 14);
  if (atrTf <= 0) return { setup: null, reason: "ATR=0", notes: ["ATR could not be computed"] };

  const m15Candles = input.m15Candles ?? [];
  const m15Atr = m15Candles.length >= 15 ? calcATR(m15Candles, 14) : atrTf;
  const sniperMode: SniperMode = input.sniperMode ?? "scoring";

  const biasInfo = detectBiasFromPriceAction(candles, atrTf);
  const biasSide: "buy" | "sell" = biasInfo.bias === "bullish" ? "buy" : "sell";
  const counterSide: "buy" | "sell" = biasSide === "buy" ? "sell" : "buy";

  // ---- Build candidate pool once (used for BOTH sides and the locked path) ----
  const rawCandidates = buildCandidates({ input, currentPrice, candles, bias: biasInfo.bias, atrTf, spec });
  const mitigationNotes: string[] = Array.isArray((rawCandidates as any).__notes) ? (rawCandidates as any).__notes : [];
  if (mitigationNotes.length) notes.push(...mitigationNotes.slice(0, 8));

  const tolerance = Math.max(atrTf * 0.1, currentPrice * 0.00002);
  const merged = mergeCandidates(rawCandidates, tolerance);
  notes.push(`Candidates: ${rawCandidates.length} raw → ${merged.length} merged (tolerance=${roundToPair(spec, tolerance)})`);

  if (merged.length === 0) return { setup: null, reason: "no candidates", notes: [...notes, "no PA/VP candidates found"] };

  // ---- Pick BOTH sides from the same pool (cross-entry TP1 needs both entries) ----
  const buyPick = pickCandidate({ candidates: merged, currentPrice, currentAtr: atrTf, m15Atr, bias: biasInfo.bias, forceSide: "buy" });
  const sellPick = pickCandidate({ candidates: merged, currentPrice, currentAtr: atrTf, m15Atr, bias: biasInfo.bias, forceSide: "sell" });

  // entryE for the opposite side — used as cross-entry TP1.
  // We compute the candidate's raw entry (candidate.price + entry buffer if it's a VP pick)
  // so TP1 is the actual entry the opposite side will place its order at.
  const rawEntry = (c: CandidateLevel, dir: "long" | "short"): number => {
    const isVp = c.kind === "vp_poc" || c.kind === "vp_vah" || c.kind === "vp_val";
    const buf = isVp ? atrTf * VP_ENTRY_BUFFER_ATR : 0;
    return roundToPair(spec, dir === "long" ? c.price + buf : c.price - buf);
  };
  const buyEntry = rawEntry(buyPick.picked, "long");
  const sellEntry = rawEntry(sellPick.picked, "short");

  notes.push(`Picked BUY (score-first): ${buyPick.picked.kind} · ${buyPick.picked.source} @ ${buyEntry} (mode=${buyPick.mode})`);
  notes.push(`Picked SELL (score-first): ${sellPick.picked.kind} · ${sellPick.picked.source} @ ${sellEntry} (mode=${sellPick.mode})`);

  if (REQUIRE_SNIPER_GATE_CONFIRMATION) {
    const gateDir: "long" | "short" = biasInfo.bias === "bullish" ? "long" : "short";
    const gate = runSniperGate(candles, atrTf, gateDir);
    if (!gate.confirmed) {
      return { setup: null, reason: `sniper gate not confirmed (sweep=${gate.sweepDetected} reclaim=${gate.reclaimed} disp=${gate.displacementDetected} mss=${gate.structureShifted})`, notes: [...notes, "REQUIRE_SNIPER_GATE_CONFIRMATION=true → no signal until sweep is confirmed"] };
    }
    notes.push(`Sniper gate confirmed (sweep=${gate.sweepDetected} reclaim=${gate.reclaimed} disp=${gate.displacementDetected} mss=${gate.structureShifted})`);
  }

  // ===== LOCKED PATH =====
  // If a previous lock is valid (zone-aware, no stale SL), the locked side is
  // re-emitted verbatim, and the OPPOSITE side is built fresh so both sides
  // are always returned. Cross-entry TP1 still applies to the opposite side.
  let lockedSignal: TradingSignal | null = null;
  if (input.previousSignal && isLockStillValid(input.previousSignal, biasInfo.bias, currentPrice, candles)) {
    const locked = buildLockedSignal({ lock: input.previousSignal, input, spec, atrTf, m15Atr, tfCandles: candles, bias: biasInfo.bias, biasSource: biasInfo.source, profile });
    if (!(locked.institutional as any)?.staleLock) {
      lockedSignal = locked;
      notes.push(`Locked primary: ${locked.signalLabel} @ ${locked.entry} · SL ${locked.stopLoss} · (lockedAt=${new Date(input.previousSignal.lockedAt).toISOString()})`);
    } else {
      notes.push(`Locked signal has stale SL (${(locked.institutional as any)?.lockRiskAtr}× ATR vs current) — releasing lock, re-picking`);
    }
  }

  // ---- Build the two signals ----
  const buildBuySignal = (opposite: number | null, oppositeSrc: string | null) =>
    buildSignalFromCandidate({
      candidate: buyPick.picked, input, spec, atrTf, m15Atr, tfCandles: candles,
      bias: biasInfo.bias, biasSource: biasInfo.source, mode: buyPick.mode, profile,
      forceDirection: "long",
      counterBias: biasSide !== "buy",
      oppositeEntry: opposite,
      oppositeEntrySource: oppositeSrc,
    });
  const buildSellSignal = (opposite: number | null, oppositeSrc: string | null) =>
    buildSignalFromCandidate({
      candidate: sellPick.picked, input, spec, atrTf, m15Atr, tfCandles: candles,
      bias: biasInfo.bias, biasSource: biasInfo.source, mode: sellPick.mode, profile,
      forceDirection: "short",
      counterBias: biasSide !== "sell",
      oppositeEntry: opposite,
      oppositeEntrySource: oppositeSrc,
    });

  // When locked: locked signal is the primary; opposite is built fresh from the pool
  let buySignal: TradingSignal | null = null;
  let sellSignal: TradingSignal | null = null;

  if (lockedSignal && lockedSignal.direction === "long") {
    buySignal = lockedSignal;
    sellSignal = buildSellSignal(buySignal.entry, "BUY LIMIT entry");
  } else if (lockedSignal && lockedSignal.direction === "short") {
    sellSignal = lockedSignal;
    buySignal = buildBuySignal(sellSignal.entry, "SELL LIMIT entry");
  } else {
    // fresh dual-side: each side's TP1 is the other side's entry
    buySignal = buildBuySignal(sellEntry, `SELL LIMIT entry (${sellPick.picked.kind})`);
    sellSignal = buildSellSignal(buyEntry, `BUY LIMIT entry (${buyPick.picked.kind})`);
  }

  const buyOk = buySignal && (!shouldSkipInStrictMode(buySignal, sniperMode) || (buySignal.institutional as any)?.counterBias) ? buySignal : null;
  const sellOk = sellSignal && (!shouldSkipInStrictMode(sellSignal, sniperMode) || (sellSignal.institutional as any)?.counterBias) ? sellSignal : null;

  if (!buyOk && !sellOk) {
    return { setup: null, reason: "no valid signal on either side after strict filter", notes };
  }

  const primary = lockedSignal && lockedSignal.direction === "long" ? (buyOk ?? sellOk!)
    : lockedSignal && lockedSignal.direction === "short" ? (sellOk ?? buyOk!)
    : (biasSide === "buy" ? (buyOk ?? sellOk!) : (sellOk ?? buyOk!));

  const finalNotes: string[] = [
    ...notes,
    `BUY: ${buyOk ? `${buyOk.signalLabel} @ ${buyOk.entry} · SL ${buyOk.stopLoss} · TP1 ${buyOk.takeProfit1}` : "none"}`,
    `SELL: ${sellOk ? `${sellOk.signalLabel} @ ${sellOk.entry} · SL ${sellOk.stopLoss} · TP1 ${sellOk.takeProfit1}` : "none"}`,
    `Cross-entry TP1: BUY TP1 = SELL entry ${sellOk ? sellEntry : "n/a"} · SELL TP1 = BUY entry ${buyOk ? buyEntry : "n/a"}`,
  ];

  return {
    setup: primary,
    reason: `${biasInfo.bias.toUpperCase()} bias · dual-side: BUY ${buyOk ? `@ ${buyOk.entry}` : "—"} · SELL ${sellOk ? `@ ${sellOk.entry}` : "—"}${lockedSignal ? " (primary LOCKED)" : ""}`,
    notes: [...finalNotes, ...primary.notes],
    setups: [buyOk, sellOk].filter(Boolean) as TradingSignal[],
    demandSignal: buyOk,
    supplySignal: sellOk,
  };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  return buildInstitutionalSignals({ input });
}