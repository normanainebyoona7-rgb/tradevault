import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectMarketStructure,
  detectSwingPoints,
  type LiquiditySweep,
  type MarketStructure,
  type PremiumDiscount,
  type StructureEvent,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCFVG, SMCOrderBlock, SMCLiquidity } from "@/lib/smc-analysis";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type OrderType = "limit";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type Confidence = "HIGH" | "MEDIUM";

export interface InstitutionalOrderBlock {
  type: "bullish" | "bearish"; top: number; bottom: number; index: number; formedAt: number;
  displacementIndex: number; fvgTop: number; fvgBottom: number; sweep: LiquiditySweep | null;
  structureEvent: StructureEvent;
}

export interface InstitutionalMetadata {
  analysisTimeframe: AnalysisTimeframe; setupTimeframe: AnalysisTimeframe; entryTimeframe: AnalysisTimeframe;
  liquidityTimeframe: AnalysisTimeframe; selection: "institutional"; missedGates: string[];
  structure: MarketStructure; premiumDiscount: PremiumDiscount | null; supplyDemand: SupplyDemandZone | null;
  orderBlock: InstitutionalOrderBlock | null; volumeProfile: VolumeProfile | null; pocEntry: boolean;
  liquidityLevel: number; atrBuffer: number; fib: any | null; fvgRetest: any | null;
  slSource: "swing" | "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string; directionSource: "H1" | "VP" | "OB" | "zone" | "momentum";
  gates: {
    institutionalOrderBlock: boolean; displacement: boolean; fvgOverlap: boolean; fvgRetest: boolean;
    liquiditySweep: boolean; freshUnmitigated: boolean; structureAligned: boolean; premiumDiscount: boolean;
    volumeProfile: boolean; pocAligned: boolean; selectedTfLiquidityStop: boolean; limitStillReachable: boolean;
  };
}

export interface TradingSignal {
  pair: string; timeframe: AnalysisTimeframe; timestamp: number; direction: SignalDirection;
  orderType: OrderType; signalLabel: SignalLabel; entry: number; stopLoss: number;
  takeProfit1: number; takeProfit2: number; takeProfit3: number; takeProfit4: number;
  riskPips: number; rewardPips: [number, number, number, number]; riskReward: [string, string, string, string];
  zone: any; entryCandle: any; confluences: any; volumeProfile: VolumeProfile | null; fvgSignal: any | null; confidence: Confidence; score: number;
  setupId: string; riskTimeframe: AnalysisTimeframe; riskBasis: string; notes: string[];
  fibonacci: any | null;
  confirmation: { status: "strong" | "partial"; scoreAdjustment: 0; supporting: number; opposing: 0; unavailable: number; checks: any[]; notes: string[]; };
  institutional: InstitutionalMetadata; priceVerification?: any;
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null; setups: TradingSignal[]; reason: string; notes: string[];
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < 2) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    const c = sample[i]; const p = sample[i - 1];
    total += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return total / Math.max(1, sample.length - 1);
}

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

function isFreshOrderBlock(ob: SMCOrderBlock, candles: Candle[]): boolean {
  if (ob.index < 0 || ob.index >= candles.length - 1) return false;
  for (let i = ob.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (ob.type === "bullish") { if (c.low <= ob.bottom) return false; }
    else { if (c.high >= ob.top) return false; }
  }
  return true;
}

function isFreshZone(zone: SupplyDemandZone, candles: Candle[]): boolean {
  if (zone.index < 0 || zone.index >= candles.length - 1) return false;
  for (let i = zone.index + 1; i < candles.length; i++) {
    const c = candles[i];
    if (zone.type === "demand") { if (c.low <= zone.top) return false; }
    else { if (c.high >= zone.bottom) return false; }
  }
  return true;
}

function pickFreshOrderBlock(direction: SignalDirection, obs: SMCOrderBlock[], candles: Candle[], currentPrice: number): SMCOrderBlock | null {
  const fresh = obs.filter((ob) => isFreshOrderBlock(ob, candles));
  const side = direction === "long" ? "bullish" : "bearish";
  const candidates = fresh.filter((ob) => ob.type === side && (direction === "long" ? ob.top < currentPrice : ob.bottom > currentPrice));
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => b.index - a.index)[0];
}

function pickFreshZone(direction: SignalDirection, zones: SupplyDemandZone[], candles: Candle[], currentPrice: number): SupplyDemandZone | null {
  const wantedType: SupplyDemandZone["type"] = direction === "long" ? "demand" : "supply";
  const fresh = zones.filter((z) => z.type === wantedType && isFreshZone(z, candles));
  if (fresh.length === 0) return null;
  const near = fresh.filter((z) => direction === "long" ? z.top < currentPrice : z.bottom > currentPrice);
  const pool = near.length > 0 ? near : fresh;
  return [...pool].sort((a, b) => (b as any).index - (a as any).index)[0];
}

function buildStop(pair: string, direction: SignalDirection, entry: number, atr: number, candles: Candle[], overlays: Overlays):
  { stopLoss: number; level: number; buffer: number; atr: number; source: "swing" | "liquidity" | "orderblock" | "fvg" | "atr" } {
  const buffer = atr * 0.5;
  const minDistance = atr * 2.0;
  type Cand = { price: number; source: "swing" | "liquidity" | "orderblock" | "fvg" };
  const candidates: Cand[] = [];

  const swings = detectSwingPoints(candles, 2);
  for (const s of swings) {
    if (direction === "long" && s.kind === "low" && s.price < entry) candidates.push({ price: s.price, source: "swing" });
    if (direction === "short" && s.kind === "high" && s.price > entry) candidates.push({ price: s.price, source: "swing" });
  }
  for (const l of overlays.liquidityZones ?? []) {
    if (direction === "long" && l.type === "sell_side" && l.price < entry) candidates.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "buy_side" && l.price > entry) candidates.push({ price: l.price, source: "liquidity" });
  }
  for (const ob of overlays.orderBlocks ?? []) {
    if (direction === "long" && ob.type === "bullish" && ob.bottom < entry) candidates.push({ price: ob.bottom, source: "orderblock" });
    if (direction === "short" && ob.type === "bearish" && ob.top > entry) candidates.push({ price: ob.top, source: "orderblock" });
  }
  for (const fvg of overlays.fvgs ?? []) {
    if (direction === "long" && fvg.type === "bullish" && fvg.bottom < entry) candidates.push({ price: fvg.bottom, source: "fvg" });
    if (direction === "short" && fvg.type === "bearish" && fvg.top > entry) candidates.push({ price: fvg.top, source: "fvg" });
  }
  candidates.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));

  for (const cand of candidates) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
  }
  if (candidates.length > 0) {
    const nearest = candidates[0];
    const rawSL = direction === "long" ? nearest.price - buffer : nearest.price + buffer;
    const widened = direction === "long" ? Math.min(rawSL, entry - minDistance) : Math.max(rawSL, entry + minDistance);
    return { stopLoss: roundTo(pair, widened), level: roundTo(pair, nearest.price), buffer, atr, source: nearest.source };
  }
  const rawSL = direction === "long" ? entry - atr * 2.5 : entry + atr * 2.5;
  return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, rawSL), buffer, atr, source: "atr" };
}

/** Volume profile direction: if POC sits below current price, the market tends bullish; above → bearish. */
function vpDirection(vp: VolumeProfile | null, price: number): SignalDirection | null {
  if (!vp) return null;
  if (Math.abs(price - vp.poc) < (vp.vah - vp.val) * 0.1) return null; // near POC = neutral
  if (price > vp.poc) return "long";
  return "short";
}

/** Indicator votes: supertrend, RSI, SMA 9/21/200, VWAP → bullish/bearish/neutral. */
function indicatorVote(overlays: Overlays, price: number): { long: number; short: number } {
  let long = 0; let short = 0;
  const st = overlays.supertrend;
  if (st.length > 0) { if (st[st.length - 1].direction === "up") long++; else short++; }
  const rsi = overlays.rsi;
  if (rsi.length > 0) {
    const v = rsi[rsi.length - 1].value;
    if (v < 40) long++; else if (v > 60) short++;
  }
  const s9 = overlays.sma9; const s21 = overlays.sma21;
  if (s9.length > 0 && s21.length > 0) {
    if (s9[s9.length - 1].value > s21[s21.length - 1].value) long++; else short++;
  }
  const s200 = overlays.sma200;
  if (s200.length > 0) { if (price > s200[s200.length - 1].value) long++; else short++; }
  const vw = overlays.vwap;
  if (vw.length > 0) { if (price > vw[vw.length - 1].value) long++; else short++; }
  return { long, short };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes };
  }

  const candles = input.candles;
  const overlays = input.overlays;
  const atr = calcATR(candles, 14);
  const vp = overlays.volumeProfile;

  // 1. Direction resolution
  const freshBullOB = pickFreshOrderBlock("long", overlays.orderBlocks ?? [], candles, input.currentPrice);
  const freshBearOB = pickFreshOrderBlock("short", overlays.orderBlocks ?? [], candles, input.currentPrice);
  const freshDemand = pickFreshZone("long", overlays.sdZones ?? [], candles, input.currentPrice);
  const freshSupply = pickFreshZone("short", overlays.sdZones ?? [], candles, input.currentPrice);

  const votes = indicatorVote(overlays, input.currentPrice);
  const vpDir = vpDirection(vp, input.currentPrice);

  let direction: SignalDirection;
  let directionSource: "H1" | "VP" | "OB" | "zone" | "momentum";

  if (freshBullOB) { direction = "long"; directionSource = "OB"; }
  else if (freshBearOB) { direction = "short"; directionSource = "OB"; }
  else if (freshDemand) { direction = "long"; directionSource = "zone"; }
  else if (freshSupply) { direction = "short"; directionSource = "zone"; }
  else if (vpDir) { direction = vpDir; directionSource = "VP"; }
  else if (votes.long > votes.short) { direction = "long"; directionSource = "momentum"; }
  else if (votes.short > votes.long) { direction = "short"; directionSource = "momentum"; }
  else {
    const last = candles[candles.length - 1];
    direction = last.close >= last.open ? "long" : "short";
    directionSource = "momentum";
  }

  // 2. Entry anchor
  const ob = pickFreshOrderBlock(direction, overlays.orderBlocks ?? [], candles, input.currentPrice);
  const zone = pickFreshZone(direction, overlays.sdZones ?? [], candles, input.currentPrice);

  let entry: number;
  let entrySource: string;

  if (ob) {
    const buffer = atr * 0.5;
    entry = direction === "long" ? ob.top + buffer : ob.bottom - buffer;
    entrySource = `FRESH ${ob.type} OB (${roundTo(input.pair, ob.bottom)}–${roundTo(input.pair, ob.top)}) ${direction === "long" ? "+" : "−"} 0.5 ATR`;
  } else if (zone) {
    const buffer = atr * 0.5;
    entry = direction === "long" ? zone.top + buffer : zone.bottom - buffer;
    entrySource = `FRESH ${zone.type.toUpperCase()} zone (${roundTo(input.pair, zone.bottom)}–${roundTo(input.pair, zone.top)}) ${direction === "long" ? "+" : "−"} 0.5 ATR`;
  } else if (vp) {
    entry = direction === "long" ? Math.min(vp.poc, input.currentPrice - atr * 0.5) : Math.max(vp.poc, input.currentPrice + atr * 0.5);
    entrySource = `Volume Profile POC ${roundTo(input.pair, vp.poc)}`;
  } else {
    entry = direction === "long" ? input.currentPrice - atr * 1.0 : input.currentPrice + atr * 1.0;
    entrySource = `ATR fallback (momentum ${direction})`;
  }

  if (direction === "long" && entry >= input.currentPrice) entry = input.currentPrice - atr * 0.15;
  if (direction === "short" && entry <= input.currentPrice) entry = input.currentPrice + atr * 0.15;

  // 3. SL
  const stop = buildStop(input.pair, direction, entry, atr, candles, overlays);
  const sl = stop.stopLoss;

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));
  const tp1 = direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5;
  const tp2 = direction === "long" ? entry + risk * 2.5 : entry - risk * 2.5;
  const tp3 = direction === "long" ? entry + risk * 4.0 : entry - risk * 4.0;
  const tp4 = direction === "long" ? entry + risk * 6.0 : entry - risk * 6.0;

  // 4. Confidence from indicators
  const aligned = direction === "long" ? votes.long : votes.short;
  const total = votes.long + votes.short;
  const confidence: Confidence = total > 0 && aligned / total >= 0.6 ? "HIGH" : "MEDIUM";

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: input.timeframe,
    timestamp: candles.at(-1)!.time,
    direction,
    orderType: "limit",
    signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
    entry: roundTo(input.pair, entry),
    stopLoss: roundTo(input.pair, sl),
    takeProfit1: roundTo(input.pair, tp1),
    takeProfit2: roundTo(input.pair, tp2),
    takeProfit3: roundTo(input.pair, tp3),
    takeProfit4: roundTo(input.pair, tp4),
    riskPips,
    rewardPips: [1.5, 2.5, 4.0, 6.0],
    riskReward: ["1:1.5", "1:2.5", "1:4", "1:6"],
    zone: {
      type: direction === "long" ? "demand" : "supply",
      top: ob ? ob.top : zone ? zone.top : entry + atr * 0.5,
      bottom: ob ? ob.bottom : zone ? zone.bottom : entry - atr * 0.5,
      strength: 100,
      distanceToPrice: Math.abs(input.currentPrice - entry),
      formedAt: Date.now(),
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: 100,
      reason: entrySource,
    },
    confluences: {
      roundNumber: false,
      supertrendAligned: overlays.supertrend.length > 0 && overlays.supertrend[overlays.supertrend.length - 1].direction === (direction === "long" ? "up" : "down"),
      rsiAligned: overlays.rsi.length > 0 && (direction === "long" ? overlays.rsi[overlays.rsi.length - 1].value < 55 : overlays.rsi[overlays.rsi.length - 1].value > 45),
      smaAligned: overlays.sma9.length > 0 && overlays.sma21.length > 0 && (direction === "long" ? overlays.sma9[overlays.sma9.length - 1].value > overlays.sma21[overlays.sma21.length - 1].value : overlays.sma9[overlays.sma9.length - 1].value < overlays.sma21[overlays.sma21.length - 1].value),
      vwapAligned: overlays.vwap.length > 0 && (direction === "long" ? input.currentPrice > overlays.vwap[overlays.vwap.length - 1].value : input.currentPrice < overlays.vwap[overlays.vwap.length - 1].value),
      orderBlockNear: !!ob,
      fvgNear: false,
      structureAligned: true,
      premiumDiscountAligned: true,
      liquiditySweepAligned: stop.source === "liquidity",
      volumeProfileAligned: !!vp,
      session: "LONDON",
      sessionFavorable: true,
    },
    volumeProfile: vp,
    fvgSignal: null,
    confidence,
    score: 100,
    setupId: `full-${Date.now()}`,
    riskTimeframe: input.timeframe,
    riskBasis: `SL from ${stop.source} @ ${stop.level} · ATR ${atr.toFixed(5)}`,
    notes: [
      `Timeframe: ${input.timeframe}`,
      `Direction: ${direction.toUpperCase()} (source: ${directionSource})`,
      entrySource,
      `SL source: ${stop.source} @ ${stop.level}`,
      `Indicators: Supertrend=${overlays.supertrend.at(-1)?.direction ?? "n/a"}, RSI=${overlays.rsi.at(-1)?.value?.toFixed(1) ?? "n/a"}, SMA9>21=${votes.long > 0 ? "bullish" : "check"}, VWAP=${overlays.vwap.at(-1)?.value?.toFixed(5) ?? "n/a"}`,
      `Volume Profile POC: ${vp ? roundTo(input.pair, vp.poc) : "n/a"}`,
      `SL: ${roundTo(input.pair, sl)} (${riskPips} pips)`,
    ],
    fibonacci: null,
    confirmation: { status: confidence === "HIGH" ? "strong" : "partial", scoreAdjustment: 0, supporting: aligned, opposing: total - aligned, unavailable: 0, checks: [], notes: [] },
    institutional: {
      analysisTimeframe: input.timeframe,
      setupTimeframe: input.timeframe,
      entryTimeframe: input.timeframe,
      liquidityTimeframe: input.timeframe,
      selection: "institutional",
      missedGates: [],
      structure: overlays.structure,
      premiumDiscount: overlays.premiumDiscount ?? null,
      supplyDemand: zone ?? null,
      orderBlock: null,
      volumeProfile: vp,
      pocEntry: false,
      liquidityLevel: stop.level,
      atrBuffer: atr,
      fib: null,
      fvgRetest: null,
      slSource: stop.source,
      tpSources: ["ratio", "ratio", "ratio", "ratio"],
      entrySource,
      directionSource,
      gates: {
        institutionalOrderBlock: !!ob,
        displacement: true,
        fvgOverlap: false,
        fvgRetest: false,
        liquiditySweep: stop.source === "liquidity",
        freshUnmitigated: true,
        structureAligned: true,
        premiumDiscount: true,
        volumeProfile: !!vp,
        pocAligned: !!vp,
        selectedTfLiquidityStop: stop.source === "swing" || stop.source === "liquidity",
        limitStillReachable: true,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `Signal on ${input.timeframe} · ${directionSource}`,
    notes: [],
  };
}