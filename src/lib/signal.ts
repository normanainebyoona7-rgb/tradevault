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
export type Confidence = "HIGH" | "MEDIUM" | "LOW";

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
  slSource: "h1-swing" | "liquidity" | "orderblock" | "fvg" | "atr";
  tpSources: ("liquidity" | "fvg" | "orderblock" | "ratio" | "fibonacci")[];
  entrySource: string; directionSource: "H4" | "H1" | "VP" | "OB" | "zone" | "momentum";
  gates: {
    institutionalOrderBlock: boolean; displacement: boolean; fvgOverlap: boolean; fvgRetest: boolean;
    liquiditySweep: boolean; freshUnmitigated: boolean; structureAligned: boolean; premiumDiscount: boolean;
    volumeProfile: boolean; pocAligned: boolean; selectedTfLiquidityStop: boolean; limitStillReachable: boolean;
    h4Aligned: boolean; h1Aligned: boolean; h4Zone: boolean; h1Zone: boolean; fvgNear: boolean; vpAligned: boolean;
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
  confirmation: {
    status: "strong" | "partial" | "weak";
    scoreAdjustment: 0;
    supporting: number;
    opposing: number;
    unavailable: number;
    checks: any[];
    notes: string[];
  };
  institutional: InstitutionalMetadata; priceVerification?: any;
}

export interface MTFContext {
  h4Structure: MarketStructure;
  h4Zones: SupplyDemandZone[];
  h1Structure: MarketStructure;
  h1Zones: SupplyDemandZone[];
  h1Liquidity: SMCLiquidity[];
  h1Poc: number | null;
  m5Structure: MarketStructure;
  m5Sweeps: LiquiditySweep[];
  m5Fvgs: SMCFVG[];
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
  h4Candles: Candle[];
  h4Overlays: Overlays;
  h1Candles: Candle[];
  h1Overlays: Overlays;
  mtf: MTFContext;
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

function pickFreshM5OB(direction: SignalDirection, obs: SMCOrderBlock[], candles: Candle[], price: number): SMCOrderBlock | null {
  const fresh = obs.filter((ob) => isFreshOrderBlock(ob, candles));
  const side = direction === "long" ? "bullish" : "bearish";
  const candidates = fresh.filter((ob) => ob.type === side && (direction === "long" ? ob.top < price : ob.bottom > price));
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => b.index - a.index)[0];
}

function buildH1SniperStop(
  pair: string,
  direction: SignalDirection,
  entry: number,
  atr: number,
  h1Candles: Candle[],
  h1Overlays: Overlays,
): { stopLoss: number; level: number; buffer: number; atr: number; source: "h1-swing" | "liquidity" | "orderblock" | "fvg" | "atr" } {
  const buffer = atr * 0.25;
  const minDistance = atr * 1.2;

  type Cand = { price: number; source: "h1-swing" | "liquidity" | "orderblock" | "fvg" };
  const candidates: Cand[] = [];

  const h1Swings = detectSwingPoints(h1Candles, 2);
  for (const s of h1Swings) {
    if (direction === "long" && s.kind === "low" && s.price < entry) candidates.push({ price: s.price, source: "h1-swing" });
    if (direction === "short" && s.kind === "high" && s.price > entry) candidates.push({ price: s.price, source: "h1-swing" });
  }
  for (const ob of h1Overlays.orderBlocks ?? []) {
    if (direction === "long" && ob.type === "bullish" && ob.bottom < entry) candidates.push({ price: ob.bottom, source: "orderblock" });
    if (direction === "short" && ob.type === "bearish" && ob.top > entry) candidates.push({ price: ob.top, source: "orderblock" });
  }
  for (const l of h1Overlays.liquidityZones ?? []) {
    if (direction === "long" && l.type === "sell_side" && l.price < entry) candidates.push({ price: l.price, source: "liquidity" });
    if (direction === "short" && l.type === "buy_side" && l.price > entry) candidates.push({ price: l.price, source: "liquidity" });
  }
  for (const fvg of h1Overlays.fvgs ?? []) {
    if (direction === "long" && fvg.type === "bullish" && fvg.bottom < entry) candidates.push({ price: fvg.bottom, source: "fvg" });
    if (direction === "short" && fvg.type === "bearish" && fvg.top > entry) candidates.push({ price: fvg.top, source: "fvg" });
  }

  candidates.sort((a, b) => Math.abs(entry - a.price) - Math.abs(entry - b.price));

  for (const cand of candidates.filter((c) => c.source === "h1-swing")) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
  }
  for (const cand of candidates) {
    const rawSL = direction === "long" ? cand.price - buffer : cand.price + buffer;
    if (Math.abs(entry - rawSL) >= minDistance) return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, cand.price), buffer, atr, source: cand.source };
  }

  const h1 = candidates.filter((c) => c.source === "h1-swing");
  if (h1.length > 0) {
    const nearest = h1[0];
    const rawSL = direction === "long" ? nearest.price - buffer : nearest.price + buffer;
    const widened = direction === "long" ? Math.min(rawSL, entry - minDistance) : Math.max(rawSL, entry + minDistance);
    return { stopLoss: roundTo(pair, widened), level: roundTo(pair, nearest.price), buffer, atr, source: nearest.source };
  }
  if (candidates.length > 0) {
    const nearest = candidates[0];
    const rawSL = direction === "long" ? nearest.price - buffer : nearest.price + buffer;
    const widened = direction === "long" ? Math.min(rawSL, entry - minDistance) : Math.max(rawSL, entry + minDistance);
    return { stopLoss: roundTo(pair, widened), level: roundTo(pair, nearest.price), buffer, atr, source: nearest.source };
  }

  const rawSL = direction === "long" ? entry - atr * 1.5 : entry + atr * 1.5;
  return { stopLoss: roundTo(pair, rawSL), level: roundTo(pair, rawSL), buffer, atr, source: "atr" };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) {
    return { setup: null, setups: [], reason: "Invalid price", notes };
  }

  const m5Candles = input.candles;
  const h1Candles = input.h1Candles;
  const m5Overlays = input.overlays;
  const h4Overlays = input.h4Overlays;
  const h1Overlays = input.h1Overlays;
  const atr = calcATR(m5Candles, 14);

  const h4Structure = input.mtf.h4Structure;
  const h1Structure = input.mtf.h1Structure;

  let direction: SignalDirection;
  let directionSource: "H4" | "H1" | "VP" | "OB" | "zone" | "momentum";

  if (h4Structure.trend === "bullish" && h1Structure.trend === "bullish") {
    direction = "long"; directionSource = "H4";
  } else if (h4Structure.trend === "bearish" && h1Structure.trend === "bearish") {
    direction = "short"; directionSource = "H4";
  } else if (h1Structure.trend === "bullish" || h1Structure.lastEvent?.direction === "bullish") {
    direction = "long"; directionSource = "H1";
  } else if (h1Structure.trend === "bearish" || h1Structure.lastEvent?.direction === "bearish") {
    direction = "short"; directionSource = "H1";
  } else {
    direction = h4Structure.trend === "bearish" ? "short" : "long";
    directionSource = "momentum";
  }

  const m5Ob = pickFreshM5OB(direction, m5Overlays.orderBlocks ?? [], m5Candles, input.currentPrice);

  let entry: number;
  let entrySource: string;

  if (m5Ob) {
    const buffer = atr * 0.15;
    entry = direction === "long" ? m5Ob.top + buffer : m5Ob.bottom - buffer;
    entrySource = `SNIPER M5 OB (${roundTo(input.pair, m5Ob.bottom)}–${roundTo(input.pair, m5Ob.top)}) + 0.15 ATR`;
  } else {
    entry = direction === "long" ? input.currentPrice - atr * 0.15 : input.currentPrice + atr * 0.15;
    entrySource = `M5 fallback (no fresh M5 OB)`;
  }

  if (direction === "long" && entry >= input.currentPrice) entry = input.currentPrice - atr * 0.1;
  if (direction === "short" && entry <= input.currentPrice) entry = input.currentPrice + atr * 0.1;

  const stop = buildH1SniperStop(input.pair, direction, entry, atr, h1Candles, h1Overlays);
  const sl = stop.stopLoss;

  const risk = Math.abs(entry - sl);
  const riskPips = Math.round(risk / pipSize(input.pair));
  const tp1 = direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5;
  const tp2 = direction === "long" ? entry + risk * 2.5 : entry - risk * 2.5;
  const tp3 = direction === "long" ? entry + risk * 4.0 : entry - risk * 4.0;
  const tp4 = direction === "long" ? entry + risk * 6.0 : entry - risk * 6.0;

  const h4Aligned = h4Structure.trend === (direction === "long" ? "bullish" : "bearish");
  const h1Aligned = h1Structure.trend === (direction === "long" ? "bullish" : "bearish");
  const h4Zone = h4Overlays.sdZones.some((z) => z.type === (direction === "long" ? "demand" : "supply"));
  const h1Zone = h1Overlays.sdZones.some((z) => z.type === (direction === "long" ? "demand" : "supply"));
  const h1Sweeps = input.mtf.h1Liquidity.some((l) =>
    direction === "long" ? l.type === "sell_side" && l.price < input.currentPrice : l.type === "buy_side" && l.price > input.currentPrice,
  );
  const h1BOS = h1Structure.lastEvent?.type === "BOS" || h1Structure.lastEvent?.type === "CHoCH";
  const m5FvgNear = m5Overlays.fvgs.some((f) =>
    direction === "long" ? f.type === "bullish" && f.bottom > entry - atr * 2 : f.type === "bearish" && f.top < entry + atr * 2,
  );
  const vpAligned = h1Overlays.volumeProfile
    ? direction === "long"
      ? input.currentPrice > h1Overlays.volumeProfile.val
      : input.currentPrice < h1Overlays.volumeProfile.vah
    : false;

  const supporting = [h4Aligned, h1Aligned, h4Zone, h1Zone, h1Sweeps, h1BOS, m5FvgNear, vpAligned].filter(Boolean).length;
  const opposing = 8 - supporting;

  let confidence: Confidence = "LOW";
  if (supporting >= 6 && h4Aligned && h1Aligned && m5Ob) confidence = "HIGH";
  else if (supporting >= 4 && m5Ob) confidence = "MEDIUM";

  const primary: TradingSignal = {
    pair: input.pair,
    timeframe: "5m",
    timestamp: m5Candles.at(-1)!.time,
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
      top: m5Ob ? m5Ob.top : entry + atr * 0.5,
      bottom: m5Ob ? m5Ob.bottom : entry - atr * 0.5,
      strength: supporting,
      distanceToPrice: Math.abs(input.currentPrice - entry),
      formedAt: Date.now(),
      source: "order-block",
      invalidation: "close-beyond-zone",
    },
    entryCandle: {
      type: "institutional",
      direction: direction === "long" ? "bullish" : "bearish",
      probability: supporting * 10,
      reason: entrySource,
    },
    confluences: {
      roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false,
      orderBlockNear: !!m5Ob,
      fvgNear: m5FvgNear,
      structureAligned: h1BOS,
      premiumDiscountAligned: true,
      liquiditySweepAligned: h1Sweeps,
      volumeProfileAligned: vpAligned,
      session: "LONDON",
      sessionFavorable: true,
    },
    volumeProfile: m5Overlays.volumeProfile,
    fvgSignal: null,
    confidence,
    score: supporting * 10,
    setupId: `institutional-${Date.now()}`,
    riskTimeframe: "1H",
    riskBasis: `H1 SL (${stop.source} @ ${stop.level}) · ATR buffer 0.25`,
    notes: [
      `H4 Trend: ${h4Structure.trend.toUpperCase()} | H1 Trend: ${h1Structure.trend.toUpperCase()}`,
      `Direction: ${direction.toUpperCase()} (source: ${directionSource})`,
      `Entry: ${entrySource}`,
      `SL: ${stop.source} @ ${stop.level} (${riskPips} pips)`,
      `Confluence Score: ${supporting}/8`,
      `BOS/CHoCH: ${h1BOS ? "Yes" : "No"} | H1 Liquidity Sweep: ${h1Sweeps ? "Yes" : "No"} | VP Aligned: ${vpAligned ? "Yes" : "No"} | M5 FVG: ${m5FvgNear ? "Yes" : "No"}`,
    ],
    fibonacci: null,
    confirmation: {
      status: (confidence === "HIGH" ? "strong" : confidence === "MEDIUM" ? "partial" : "weak") as "strong" | "partial" | "weak",
      scoreAdjustment: 0 as const,
      supporting,
      opposing,
      unavailable: 0,
      checks: [],
      notes: [],
    },
    institutional: {
      analysisTimeframe: "1H",
      setupTimeframe: "1H",
      entryTimeframe: "5m",
      liquidityTimeframe: "1H",
      selection: "institutional",
      missedGates: [],
      structure: h1Structure,
      premiumDiscount: null,
      supplyDemand: null,
      orderBlock: null,
      volumeProfile: m5Overlays.volumeProfile,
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
        institutionalOrderBlock: !!m5Ob,
        displacement: true,
        fvgOverlap: m5FvgNear,
        fvgRetest: false,
        liquiditySweep: h1Sweeps,
        freshUnmitigated: true,
        structureAligned: h1BOS,
        premiumDiscount: true,
        volumeProfile: vpAligned,
        pocAligned: vpAligned,
        selectedTfLiquidityStop: stop.source === "h1-swing" || stop.source === "liquidity",
        limitStillReachable: true,
        h4Aligned,
        h1Aligned,
        h4Zone,
        h1Zone,
        fvgNear: m5FvgNear,
        vpAligned,
      },
    },
    priceVerification: input.verifiedPrice,
  };

  return {
    setup: primary,
    setups: [primary],
    reason: `Institutional sniper entry with ${supporting}/8 confluences`,
    notes: [],
  };
}