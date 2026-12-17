import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import { type OrderFlowSummary } from "@/lib/order-flow";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY" | "SELL";
export type OrderType = "limit" | "market";
export type SniperMode = "scoring" | "strict";

export type ApaPatternType = "OBR" | "OBC" | "BBR" | "BBC1" | "BBC2";
export type InvalidationXType = "type1-standard" | "type2-extended";
export type NewInvalidationType = "type1-minor" | "type2-major" | "type3-complete";
export type StructureRetestType = "main" | "major";
export type MarketRegime = "uptrend" | "downtrend" | "consolidation";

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
  tp1: number;
  tp2: number;
  tp3: number;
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
  riskPips: number;
  rewardPips: [number, number, number];
  riskReward: [string, string, string];
  confidence: "HIGH" | "MEDIUM";
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: any;
}

export interface UsdStrength {
  score: number;
  bias: "usd-strong" | "usd-weak" | "mixed";
  details: { pair: string; d1: string; h4: string; vote: number }[];
}

export interface LockedSetup {
  setupId: string;
  pair: string;
  direction: "long" | "short";
  entry: number;
  stopLoss: number;
  takeProfit1: number;
  takeProfit2: number;
  takeProfit3: number;
  zoneTop: number;
  zoneBottom: number;
  zoneType: "demand" | "supply";
  createdAt: number;
  originalNotes?: string[];
  originalInstitutional?: any;
  originalConfidence?: "HIGH" | "MEDIUM";
  originalScore?: number;
}

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
  fvgs?: any[];
  orderBlocks?: any[];
  liquiditySweeps?: any[];
  usdStrength?: UsdStrength;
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
  m15Candles?: Candle[];
  m15Overlays?: Overlays;
  m1Candles?: Candle[];
  sniperMode?: SniperMode;
  lockedSetup?: LockedSetup | null;
  orderFlow?: OrderFlowSummary | null;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null;
  reason: string;
  notes: string[];
}

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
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

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

interface SwingPoint {
  kind: "high" | "low";
  price: number;
  index: number;
  time: number;
}

interface M15Liquidity {
  poolHigh: number;
  poolLow: number;
  poiTop: number;
  poiBottom: number;
  poiType: "unmitigated-ob" | "mitigated-ob" | "fvg" | "swing" | "synthetic";
  obMitigated: boolean;
  invalidationX: number;
  invalidationXType: InvalidationXType;
  newInvalidationType: NewInvalidationType | null;
  hiddenInvalidation: number;
  hiddenStructureLevel: number;
  breakLevel: number;
  pattern: ApaPatternType;
  structureRetestType: StructureRetestType;
  retestIndex: number;
  strict: boolean;
  regime: MarketRegime;
  m15Swings: SwingPoint[];
  reason: string;
}

function detectRegime(candles: Candle[], atr: number): MarketRegime {
  if (!candles || candles.length < 30) return "consolidation";
  const sample = candles.slice(-50);
  const highs = sample.map((c) => c.high);
  const lows = sample.map((c) => c.low);
  const range = Math.max(...highs) - Math.min(...lows);
  const close = sample[sample.length - 1].close;
  const open = sample[0].open;
  const netMove = Math.abs(close - open) / Math.max(range, 1e-9);
  const swings = detectSwingPoints(candles, 2);
  const recent = swings.filter((s) => s.index >= candles.length - 40);
  const highSwings = recent.filter((s) => s.kind === "high");
  const lowSwings = recent.filter((s) => s.kind === "low");
  let hh = 0, hl = 0, lh = 0, ll = 0;
  for (let i = 1; i < highSwings.length; i++) {
    if (highSwings[i].price > highSwings[i - 1].price) hh++;
    else lh++;
  }
  for (let i = 1; i < lowSwings.length; i++) {
    if (lowSwings[i].price > lowSwings[i - 1].price) hl++;
    else ll++;
  }
  const bullScore = hh + hl;
  const bearScore = lh + ll;
  const rangeInAtr = range / Math.max(atr, 1e-9);
  if (rangeInAtr < 8 || netMove < 0.18) return "consolidation";
  if (bullScore >= bearScore + 2 && netMove > 0.25) return "uptrend";
  if (bearScore >= bullScore + 2 && netMove > 0.25) return "downtrend";
  return "consolidation";
}

function isOrderBlockUnmitigated(params: {
  candles: Candle[];
  obTop: number;
  obBottom: number;
  direction: SignalDirection;
  fromIndex: number;
}): boolean {
  const { candles, obTop, obBottom, direction, fromIndex } = params;
  if (fromIndex >= candles.length) return true;
  if (direction === "long") {
    for (let i = fromIndex; i < candles.length; i++) {
      if (candles[i].close < obBottom) return false;
    }
    return true;
  }
  for (let i = fromIndex; i < candles.length; i++) {
    if (candles[i].close > obTop) return false;
  }
  return true;
}

function buildM15Liquidity(params: {
  m15Candles: Candle[];
  m15Swings: SwingPoint[];
  m15OrderBlocks: any[];
  m15Fvgs: any[];
  direction: SignalDirection;
  currentPrice: number;
  atrM15: number;
}): {
  poolHigh: number;
  poolLow: number;
  poiTop: number;
  poiBottom: number;
  poiType: M15Liquidity["poiType"];
  obMitigated: boolean;
  institutional: boolean;
} {
  const { m15Candles, m15Swings, m15OrderBlocks, m15Fvgs, direction, currentPrice, atrM15 } = params;
  const isLong = direction === "long";

  const highs = m15Swings.filter((s) => s.kind === "high").sort((a, b) => b.index - a.index);
  const lows = m15Swings.filter((s) => s.kind === "low").sort((a, b) => b.index - a.index);
  const above = highs.filter((h) => h.price > currentPrice)[0];
  const below = lows.filter((l) => l.price < currentPrice)[0];

  const sample = m15Candles.slice(-40);
  const recentHigh = Math.max(...sample.map((c) => c.high));
  const recentLow = Math.min(...sample.map((c) => c.low));
  const poolHigh = above?.price ?? recentHigh;
  const poolLow = below?.price ?? recentLow;
  const atrSafe = Math.max(atrM15, 1e-9);

  // 1) Fresh unmitigated M15 Order Blocks
  const freshObs = (m15OrderBlocks ?? [])
    .filter((o: any) => {
      if (typeof o?.top !== "number" || typeof o?.bottom !== "number") return false;
      const top = Math.max(o.top, o.bottom);
      const bot = Math.min(o.top, o.bottom);
      const width = top - bot;
      if (!Number.isFinite(width) || width <= 0) return false;
      const widthAtr = width / atrSafe;
      if (widthAtr > 2.5 || widthAtr < 0.08) return false;
      if (isLong && top > currentPrice + atrSafe * 0.1) return false;
      if (!isLong && bot < currentPrice - atrSafe * 0.1) return false;
      const index = typeof o.index === "number" ? o.index : m15Candles.length - 1;
      return isOrderBlockUnmitigated({
        candles: m15Candles,
        obTop: top,
        obBottom: bot,
        direction,
        fromIndex: index + 1,
      });
    })
    .map((o: any) => {
      const top = Math.max(o.top, o.bottom);
      const bot = Math.min(o.top, o.bottom);
      const index = typeof o.index === "number" ? o.index : m15Candles.length - 1;
      let impulse = 0;
      for (let i = index + 1; i < Math.min(m15Candles.length, index + 8); i++) {
        const c = m15Candles[i];
        const body = Math.abs(c.close - c.open);
        const dirOk = isLong ? c.close > c.open : c.close < c.open;
        if (dirOk) impulse = Math.max(impulse, body);
      }
      const dist = isLong ? currentPrice - top : bot - currentPrice;
      const score = (impulse / atrSafe) * 20 - (Math.max(0, dist) / atrSafe) * 5;
      return { top, bottom: bot, index, score };
    })
    .sort((a: any, b: any) => b.score - a.score);

  if (freshObs.length > 0) {
    const ob = freshObs[0];
    return {
      poolHigh,
      poolLow,
      poiTop: ob.top,
      poiBottom: ob.bottom,
      poiType: "unmitigated-ob",
      obMitigated: false,
      institutional: true,
    };
  }

  // 2) Fresh FVGs
  const freshFvgs = (m15Fvgs ?? [])
    .filter((f: any) => {
      if (typeof f?.top !== "number" || typeof f?.bottom !== "number") return false;
      const top = Math.max(f.top, f.bottom);
      const bot = Math.min(f.top, f.bottom);
      const width = top - bot;
      if (!Number.isFinite(width) || width <= 0) return false;
      const widthAtr = width / atrSafe;
      if (widthAtr > 2.5 || widthAtr < 0.05) return false;
      if (isLong && top > currentPrice + atrSafe * 0.1) return false;
      if (!isLong && bot < currentPrice - atrSafe * 0.1) return false;
      const index = typeof f.index === "number" ? f.index : m15Candles.length - 1;
      return isOrderBlockUnmitigated({
        candles: m15Candles,
        obTop: top,
        obBottom: bot,
        direction,
        fromIndex: index + 1,
      });
    })
    .map((f: any) => {
      const top = Math.max(f.top, f.bottom);
      const bot = Math.min(f.top, f.bottom);
      const index = typeof f.index === "number" ? f.index : m15Candles.length - 1;
      const dist = isLong ? currentPrice - top : bot - currentPrice;
      const score = -(Math.max(0, dist) / atrSafe) * 6;
      return { top, bottom: bot, index, score };
    })
    .sort((a: any, b: any) => b.score - a.score);

  if (freshFvgs.length > 0) {
    const fv = freshFvgs[0];
    return {
      poolHigh,
      poolLow,
      poiTop: fv.top,
      poiBottom: fv.bottom,
      poiType: "fvg",
      obMitigated: false,
      institutional: true,
    };
  }

  // 3) Untapped M15 liquidity pool
  const targetSwing = isLong ? below : above;
  if (targetSwing) {
    const lvl = targetSwing.price;
    const pad = Math.max(atrSafe * 0.35, (recentHigh - recentLow) * 0.05);
    return {
      poolHigh,
      poolLow,
      poiTop: lvl + pad,
      poiBottom: lvl - pad,
      poiType: "swing",
      obMitigated: false,
      institutional: true,
    };
  }

  const mid = (recentHigh + recentLow) / 2;
  const pad = Math.max(atrSafe * 0.4, 1e-9);
  return {
    poolHigh,
    poolLow,
    poiTop: mid + pad,
    poiBottom: mid - pad,
    poiType: "synthetic",
    obMitigated: true,
    institutional: false,
  };
}

function detectM15Apa(params: {
  m15Candles: Candle[];
  m15Swings: SwingPoint[];
  m15OrderBlocks: any[];
  m15Fvgs: any[];
  direction: SignalDirection;
  currentPrice: number;
  atrM15: number;
}): M15Liquidity | null {
  const { m15Candles, m15Swings, m15OrderBlocks, m15Fvgs, direction, currentPrice, atrM15 } = params;
  if (m15Candles.length < 40) return null;
  const isLong = direction === "long";

  const regime = detectRegime(m15Candles, atrM15);
  const lookback = Math.min(50, m15Candles.length - 3);
  const startIdx = Math.max(5, m15Candles.length - lookback);

  const keyStructure = m15Swings
    .filter((s) => (isLong ? s.kind === "low" : s.kind === "high") && s.index < m15Candles.length - 3)
    .sort((a, b) => b.index - a.index)[0];
  if (!keyStructure) return null;

  let invIdx = -1;
  let invExtreme = keyStructure.price;
  let invCount = 0;
  for (let i = startIdx; i < m15Candles.length - 1; i++) {
    const c = m15Candles[i];
    if (isLong) {
      if (c.low < keyStructure.price && c.close > keyStructure.price) {
        invIdx = i;
        invExtreme = Math.min(invExtreme, c.low);
        invCount++;
      } else if (invIdx >= 0 && c.low < invExtreme && c.close > keyStructure.price) {
        invExtreme = c.low;
        invCount++;
      }
    } else {
      if (c.high > keyStructure.price && c.close < keyStructure.price) {
        invIdx = i;
        invExtreme = Math.max(invExtreme, c.high);
        invCount++;
      } else if (invIdx >= 0 && c.high > invExtreme && c.close < keyStructure.price) {
        invExtreme = c.high;
        invCount++;
      }
    }
  }
  if (invIdx < 0) return null;

  const invalidationXType: InvalidationXType = invCount >= 2 ? "type2-extended" : "type1-standard";

  const reclaimCandle = m15Candles[invIdx];
  const reclaimDist = isLong
    ? reclaimCandle.close - keyStructure.price
    : keyStructure.price - reclaimCandle.close;
  const sweepRange = isLong ? keyStructure.price - invExtreme : invExtreme - keyStructure.price;

  let newInvalidationType: NewInvalidationType;
  if (reclaimDist >= sweepRange) newInvalidationType = "type3-complete";
  else if (reclaimDist >= atrM15) newInvalidationType = "type2-major";
  else newInvalidationType = "type1-minor";

  let breakIdx = -1;
  let breakLevel = keyStructure.price;
  if (isLong) {
    const localHigh = Math.max(
      ...m15Candles.slice(Math.max(0, invIdx - 10), invIdx + 1).map((c) => c.high),
      reclaimCandle.high,
    );
    for (let i = invIdx + 1; i < m15Candles.length; i++) {
      const c = m15Candles[i];
      if (c.close > localHigh && c.close - c.open >= atrM15 * 0.5) {
        breakIdx = i;
        breakLevel = localHigh;
        break;
      }
    }
  } else {
    const localLow = Math.min(
      ...m15Candles.slice(Math.max(0, invIdx - 10), invIdx + 1).map((c) => c.low),
      reclaimCandle.low,
    );
    for (let i = invIdx + 1; i < m15Candles.length; i++) {
      const c = m15Candles[i];
      if (c.close < localLow && c.open - c.close >= atrM15 * 0.5) {
        breakIdx = i;
        breakLevel = localLow;
        break;
      }
    }
  }
  if (breakIdx < 0) return null;

  const liq = buildM15Liquidity({
    m15Candles, m15Swings, m15OrderBlocks, m15Fvgs,
    direction, currentPrice, atrM15,
  });

  if (!(liq as any).institutional) return null;

  if (!Number.isFinite(liq.poiTop) || !Number.isFinite(liq.poiBottom) || liq.poiTop <= liq.poiBottom) {
    return null;
  }

  let retestIdx = -1;
  let retestCount = 0;
  for (let i = breakIdx + 1; i < m15Candles.length; i++) {
    const c = m15Candles[i];
    if (isLong
      ? c.low <= liq.poiTop && c.close >= liq.poiBottom
      : c.high >= liq.poiBottom && c.close <= liq.poiTop) {
      retestIdx = i;
      retestCount++;
    }
  }
  if (retestIdx < 0) return null;

  const structureRetestType: StructureRetestType = retestCount === 1 ? "main" : "major";

  const retestCandle = m15Candles[retestIdx];
  const brokeInvalidation = isLong ? retestCandle.low < invExtreme : retestCandle.high > invExtreme;

  let pattern: ApaPatternType;
  if (brokeInvalidation) pattern = "BBC2";
  else if (breakIdx - invIdx > 3) pattern = "OBC";
  else pattern = "BBC1";

  const hiddenStructureLevel = isLong
    ? Math.min(m15Candles[invIdx].open, m15Candles[invIdx].close)
    : Math.max(m15Candles[invIdx].open, m15Candles[invIdx].close);

  return {
    poolHigh: liq.poolHigh,
    poolLow: liq.poolLow,
    poiTop: liq.poiTop,
    poiBottom: liq.poiBottom,
    poiType: liq.poiType,
    obMitigated: liq.obMitigated,
    invalidationX: invExtreme,
    invalidationXType,
    newInvalidationType,
    hiddenInvalidation: invExtreme,
    hiddenStructureLevel,
    breakLevel,
    pattern,
    structureRetestType,
    retestIndex: retestIdx,
    strict: true,
    regime,
    m15Swings,
    reason: `M15 APA ${pattern} · ${invalidationXType} Inv X · ${newInvalidationType} New Inv · POI ${liq.poiType} · Regime ${regime.toUpperCase()}`,
  };
}

function buildM15Fallback(params: {
  m15Candles: Candle[];
  m15Swings: SwingPoint[];
  m15OrderBlocks: any[];
  m15Fvgs: any[];
  direction: SignalDirection;
  currentPrice: number;
  atrM15: number;
}): M15Liquidity | null {
  const { m15Candles, m15Swings, m15OrderBlocks, m15Fvgs, direction, currentPrice, atrM15 } = params;
  const isLong = direction === "long";
  const sample = m15Candles.slice(-40);
  const recentHigh = Math.max(...sample.map((c) => c.high));
  const recentLow = Math.min(...sample.map((c) => c.low));
  const regime = detectRegime(m15Candles, atrM15);

  const liq = buildM15Liquidity({
    m15Candles, m15Swings, m15OrderBlocks, m15Fvgs,
    direction, currentPrice, atrM15,
  });

  if (!(liq as any).institutional) return null;

  const highs = m15Swings.filter((s) => s.kind === "high").sort((a, b) => b.index - a.index);
  const lows = m15Swings.filter((s) => s.kind === "low").sort((a, b) => b.index - a.index);
  const above = highs.filter((h) => h.price > currentPrice)[0];
  const below = lows.filter((l) => l.price < currentPrice)[0];
  const poolHigh = above?.price ?? recentHigh;
  const poolLow = below?.price ?? recentLow;

  const invalidationX = isLong ? Math.min(poolLow, liq.poiBottom) : Math.max(poolHigh, liq.poiTop);
  const hiddenStructureLevel = isLong ? liq.poiBottom : liq.poiTop;
  const breakLevel = isLong ? recentHigh : recentLow;

  return {
    poolHigh,
    poolLow,
    poiTop: liq.poiTop,
    poiBottom: liq.poiBottom,
    poiType: liq.poiType,
    obMitigated: liq.obMitigated,
    invalidationX,
    invalidationXType: "type1-standard",
    newInvalidationType: "type1-minor",
    hiddenInvalidation: invalidationX,
    hiddenStructureLevel,
    breakLevel,
    pattern: liq.poiType === "unmitigated-ob"
      ? (isLong ? "OBR" : "OBC")
      : (isLong ? "BBR" : "BBC1"),
    structureRetestType: "main",
    retestIndex: m15Candles.length - 1,
    strict: false,
    regime,
    m15Swings,
    reason: `M15 Institutional POI ${liq.poiType} · Regime ${regime.toUpperCase()}`,
  };
}

function getM1Confirmation(params: {
  m1Candles: Candle[];
  direction: SignalDirection;
  poiTop: number;
  poiBottom: number;
}): { confirmed: boolean; strong: boolean; type: string } {
  const { m1Candles, direction, poiTop, poiBottom } = params;
  if (!m1Candles || m1Candles.length < 3) {
    return { confirmed: false, strong: false, type: "no M1 data" };
  }
  const last = m1Candles[m1Candles.length - 1];
  const prev = m1Candles[m1Candles.length - 2];
  const prev2 = m1Candles[m1Candles.length - 3];
  const range = Math.max(last.high - last.low, 1e-9);
  const body = Math.abs(last.close - last.open);
  const isGreen = last.close > last.open;
  const isRed = last.close < last.open;
  const nearPoi =
    last.low <= poiTop + (poiTop - poiBottom) * 0.35 &&
    last.high >= poiBottom - (poiTop - poiBottom) * 0.35;

  if (direction === "long") {
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const pinBar = lowerWick >= body * 1.5 && lowerWick >= range * 0.45 && last.close >= poiBottom;
    const engulfing = isGreen && prev.close < prev.open && last.close > prev.open && last.open <= prev.close;
    const microBos = isGreen && last.close > prev2.high;
    if (nearPoi && (pinBar || engulfing || microBos)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bullish Pin Bar" : engulfing ? "M1 Bullish Engulfing" : "M1 Micro BOS",
      };
    }
  } else {
    const upperWick = last.high - Math.max(last.open, last.close);
    const pinBar = upperWick >= body * 1.5 && upperWick >= range * 0.45 && last.close <= poiTop;
    const engulfing = isRed && prev.close > prev.open && last.close < prev.open && last.open >= prev.close;
    const microBos = isRed && last.close < prev2.low;
    if (nearPoi && (pinBar || engulfing || microBos)) {
      return {
        confirmed: true,
        strong: pinBar || engulfing,
        type: pinBar ? "M1 Bearish Pin Bar" : engulfing ? "M1 Bearish Engulfing" : "M1 Micro BOS",
      };
    }
  }
  return { confirmed: false, strong: false, type: "awaiting M1 confirmation" };
}

// ============================================================================
// STRUCTURAL / BALANCED TP ENGINE (matches reference screenshot layout)
// TP1 = nearest opposing internal M15 swing / liquidity (>= 1.0R, <= 2.0R)
// TP2 = next opposing internal swing / liquidity (>= TP1 + 0.75R)
// TP3 = measured extension (1.8–2.5R) or major liquidity pool / break target
// ============================================================================
function buildStructuralTargets(params: {
  m15Candles: Candle[];
  m15Swings: SwingPoint[];
  direction: SignalDirection;
  entry: number;
  stopLoss: number;
  breakLevel: number;
  poolHigh: number;
  poolLow: number;
  poiTop: number;
  poiBottom: number;
  atrM15: number;
}): { fib: FibonacciData; tp1: number; tp2: number; tp3: number } {
  const {
    m15Candles,
    m15Swings,
    direction,
    entry,
    stopLoss,
    breakLevel,
    poolHigh,
    poolLow,
    poiTop,
    poiBottom,
    atrM15,
  } = params;
  const isLong = direction === "long";
  const dirSign = isLong ? 1 : -1;

  const R = Math.max(Math.abs(entry - stopLoss), Math.max(atrM15 * 0.5, 1e-9));

  // Measured swing for Fib metadata (entry leg: invalidation/POI → recent M15 extreme)
  const recent = m15Candles.slice(-40);
  const recentHigh = Math.max(...recent.map((c) => c.high));
  const recentLow = Math.min(...recent.map((c) => c.low));

  const swingStart = isLong
    ? Math.min(stopLoss, poiBottom)
    : Math.max(stopLoss, poiTop);
  const swingEnd = isLong
    ? Math.max(entry, breakLevel, recentHigh)
    : Math.min(entry, breakLevel, recentLow);
  const range = Math.max(Math.abs(swingEnd - swingStart), R);

  // Collect opposing structural targets (swings + key levels) ahead of entry
  const rawTargets: number[] = [];

  for (const s of m15Swings) {
    if (isLong && s.kind === "high" && s.price > entry + R * 0.35) {
      rawTargets.push(s.price);
    } else if (!isLong && s.kind === "low" && s.price < entry - R * 0.35) {
      rawTargets.push(s.price);
    }
  }
  if (isLong) {
    if (poolHigh > entry + R * 0.35) rawTargets.push(poolHigh);
    if (recentHigh > entry + R * 0.35) rawTargets.push(recentHigh);
    if (breakLevel > entry + R * 0.35) rawTargets.push(breakLevel);
  } else {
    if (poolLow < entry - R * 0.35) rawTargets.push(poolLow);
    if (recentLow < entry - R * 0.35) rawTargets.push(recentLow);
    if (breakLevel < entry - R * 0.35) rawTargets.push(breakLevel);
  }

  // Deduplicate & sort by proximity from entry
  const uniqueSorted = Array.from(new Set(rawTargets.map((v) => Number(v.toFixed(5)))))
    .sort((a, b) => (isLong ? a - b : b - a));

  let tp1: number | null = null;
  let tp2: number | null = null;
  let tp3: number | null = null;

  const minTp1 = isLong ? entry + R * 1.0 : entry - R * 1.0;
  const maxTp1 = isLong ? entry + R * 2.0 : entry - R * 2.0;

  // TP1: first structural swing between 1.0R and 2.0R; if none, 1.25R
  for (const t of uniqueSorted) {
    const inRange = isLong ? t >= minTp1 && t <= maxTp1 : t <= minTp1 && t >= maxTp1;
    if (inRange) {
      tp1 = t;
      break;
    }
  }
  if (tp1 == null) tp1 = isLong ? entry + R * 1.25 : entry - R * 1.25;

  // TP2: next structural swing beyond TP1 + 0.75R; if none, TP1 + 1.0R
  const tp2Floor = isLong ? tp1 + R * 0.75 : tp1 - R * 0.75;
  for (const t of uniqueSorted) {
    if (isLong ? t >= tp2Floor : t <= tp2Floor) {
      tp2 = t;
      break;
    }
  }
  if (tp2 == null) tp2 = isLong ? tp1 + R * 1.0 : tp1 - R * 1.0;

  // TP3: major liquidity / measured extension (>= TP2 + 1.0R, capped ~4.5R)
  const tp3Floor = isLong ? tp2 + R * 1.0 : tp2 - R * 1.0;
  const tp3Cap = isLong ? entry + R * 4.5 : entry - R * 4.5;
  for (const t of uniqueSorted) {
    const ok = isLong ? t >= tp3Floor && t <= tp3Cap : t <= tp3Floor && t >= tp3Cap;
    if (ok) {
      tp3 = t;
      break;
    }
  }
  if (tp3 == null) {
    const ext = isLong ? entry + R * 3.2 : entry - R * 3.2;
    tp3 = isLong ? Math.min(ext, tp3Cap) : Math.max(ext, tp3Cap);
  }

  // Build FibonacciData reflecting the balanced targets
  const ret_0_5 = swingEnd - dirSign * range * 0.5;
  const ret_0_618 = swingEnd - dirSign * range * 0.618;

  return {
    fib: {
      swingStart,
      swingEnd,
      range,
      direction,
      ret_0_5,
      ret_0_618,
      ext_1_272: tp1,
      ext_1_618: tp2,
      ext_2_0: tp3,
      tp1,
      tp2,
      tp3,
    },
    tp1,
    tp2,
    tp3,
  };
}

function apaToZone(params: {
  poiTop: number; poiBottom: number; direction: SignalDirection;
  formedAt: number; index: number; currentPrice: number; invalidationX: number;
}): SupplyDemandZone {
  const { poiTop, poiBottom, direction, formedAt, index, currentPrice, invalidationX } = params;
  const top = Math.max(poiTop, poiBottom);
  const bottom = Math.min(poiTop, poiBottom);
  return {
    type: direction === "long" ? "demand" : "supply",
    top, bottom, index, formedAt,
    swingHigh: direction === "long" ? invalidationX : top,
    swingLow: direction === "long" ? bottom : invalidationX,
    distanceToPrice: Math.abs(currentPrice - top),
    atZone: currentPrice >= bottom && currentPrice <= top,
  } as unknown as SupplyDemandZone;
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;
  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 candles for APA structure.", notes: [] };
  }

  const atr = calcATR(candles, 14) || candles[candles.length - 1].high - candles[candles.length - 1].low;

  const m15Candles = input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;
  const atrM15 = m15Candles === input.m15Candles ? calcATR(m15Candles, 14) : atr;

  const lastCandle = candles[candles.length - 1];
  const lastM15 = m15Candles[m15Candles.length - 1];

  let d1Trend = "neutral", h4Trend = "neutral", h1Trend = "neutral", m15Trend = "neutral";
  if (input.d1Candles && input.d1Candles.length >= 20)
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  if (input.h4Candles && input.h4Candles.length >= 20)
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  if (input.h1Candles && input.h1Candles.length >= 20)
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  if (input.m15Candles && input.m15Candles.length >= 20)
    m15Trend = String((mtf?.m15Structure ?? detectMarketStructure(input.m15Candles)).trend ?? "neutral");

  let dailyConfirmsLong = true, dailyConfirmsShort = true;
  if (input.d1Candles && input.d1Candles.length >= 3) {
    const d1Last = input.d1Candles[input.d1Candles.length - 1];
    dailyConfirmsLong = d1Last.close >= d1Last.open || d1Trend === "bullish";
    dailyConfirmsShort = d1Last.close <= d1Last.open || d1Trend === "bearish";
  }

  const usd = mtf?.usdStrength ?? null;
  let direction: SignalDirection = lastCandle.close >= lastCandle.open ? "long" : "short";
  let directionSource = "M5";
  if (m15Trend === "bullish" || h1Trend === "bullish") { direction = "long"; directionSource = "M15/H1"; }
  else if (m15Trend === "bearish" || h1Trend === "bearish") { direction = "short"; directionSource = "M15/H1"; }
  if (usd && usd.bias !== "mixed" && (pair.endsWith("/USD") || pair.startsWith("USD/"))) {
    direction =
      usd.bias === "usd-strong"
        ? (pair.startsWith("USD/") ? "long" : "short")
        : (pair.startsWith("USD/") ? "short" : "long");
    directionSource = "USD-strength";
  }

  let m15Swings = detectSwingPoints(m15Candles, 2) as SwingPoint[];
  if (m15Swings.length === 0) m15Swings = detectSwingPoints(m15Candles, 1) as SwingPoint[];

  const m15Overlays: any = input.m15Overlays ?? {};
  const m15OrderBlocks = m15Overlays?.orderBlocks ?? [];
  const m15Fvgs = m15Overlays?.fvgs ?? [];

  let liq = detectM15Apa({
    m15Candles, m15Swings, m15OrderBlocks, m15Fvgs,
    direction, currentPrice, atrM15,
  });

  if (!liq) {
    liq = buildM15Fallback({
      m15Candles, m15Swings, m15OrderBlocks, m15Fvgs,
      direction, currentPrice, atrM15,
    });
  }

  if (!liq) {
    return {
      setup: null,
      reason: `No institutional POI available (no fresh unmitigated M15 order block, no fresh FVG, no untapped liquidity pool on the ${direction} side). Waiting for genuine institutional zone.`,
      notes: [],
    };
  }

  const isLong = direction === "long";
  const poiTop = Math.max(liq.poiTop, liq.poiBottom);
  const poiBottom = Math.min(liq.poiTop, liq.poiBottom);

  const m1Conf = getM1Confirmation({
    m1Candles: input.m1Candles ?? candles.slice(-5),
    direction, poiTop, poiBottom,
  });

  const slBuffer = atrM15 * 0.5;
  const invalidationAnchor = isLong
    ? Math.min(liq.invalidationX, liq.poolLow, poiBottom)
    : Math.max(liq.invalidationX, liq.poolHigh, poiTop);
  let stopLoss = isLong ? invalidationAnchor - slBuffer : invalidationAnchor + slBuffer;

  let entry: number;
  let orderType: OrderType;
  let signalLabel: SignalLabel;
  const entryBuffer = atrM15 * 0.05;

  if (isLong) {
    if (currentPrice > poiTop) {
      entry = poiTop + entryBuffer;
      orderType = "limit";
      signalLabel = "BUY LIMIT";
    } else if (currentPrice >= poiBottom && currentPrice <= poiTop) {
      entry = currentPrice;
      orderType = "market";
      signalLabel = "BUY";
    } else {
      entry = poiTop + entryBuffer;
      orderType = "limit";
      signalLabel = "BUY LIMIT";
    }
  } else {
    if (currentPrice < poiBottom) {
      entry = poiBottom - entryBuffer;
      orderType = "limit";
      signalLabel = "SELL LIMIT";
    } else if (currentPrice <= poiTop && currentPrice >= poiBottom) {
      entry = currentPrice;
      orderType = "market";
      signalLabel = "SELL";
    } else {
      entry = poiBottom - entryBuffer;
      orderType = "limit";
      signalLabel = "SELL LIMIT";
    }
  }

  if (isLong && orderType === "limit" && entry >= currentPrice) {
    entry = Math.min(currentPrice - atr * 0.2, poiTop);
  }
  if (!isLong && orderType === "limit" && entry <= currentPrice) {
    entry = Math.max(currentPrice + atr * 0.2, poiBottom);
  }

  if (isLong && stopLoss >= entry - atr * 0.15) {
    stopLoss = Math.min(liq.invalidationX, liq.poolLow, entry) - Math.max(slBuffer, atrM15);
  }
  if (!isLong && stopLoss <= entry + atr * 0.15) {
    stopLoss = Math.max(liq.invalidationX, liq.poolHigh, entry) + Math.max(slBuffer, atrM15);
  }

  const minRisk = Math.max(atr * 0.5, pipSize(pair) * 5);
  if (Math.abs(entry - stopLoss) < minRisk) {
    stopLoss = isLong ? entry - minRisk : entry + minRisk;
  }

  // Build true structural/balanced targets (matches reference screenshot)
  const { fib: balancedFib, tp1: fTp1, tp2: fTp2, tp3: fTp3 } = buildStructuralTargets({
    m15Candles,
    m15Swings,
    direction,
    entry,
    stopLoss,
    breakLevel: liq.breakLevel,
    poolHigh: liq.poolHigh,
    poolLow: liq.poolLow,
    poiTop,
    poiBottom,
    atrM15,
  });

  const risk = Math.max(Math.abs(entry - stopLoss), 1e-9);
  const riskPips = Math.max(1, Math.round(risk / pipSize(pair)));
  const toPips = (p: number) => Math.max(0, Math.round(Math.abs(p - entry) / pipSize(pair)));
  const rewardPips: [number, number, number] = [toPips(fTp1), toPips(fTp2), toPips(fTp3)];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(2)}`;
  const riskReward: [string, string, string] = [rr(rewardPips[0]), rr(rewardPips[1]), rr(rewardPips[2])];

  let score = liq.strict ? 85 : 70;
  if (m1Conf.confirmed) score += 8;
  if (m1Conf.strong) score += 4;
  if (directionSource !== "M5") score += 3;
  if (liq.invalidationXType === "type2-extended") score += 3;
  if (liq.newInvalidationType === "type3-complete") score += 3;
  if (liq.structureRetestType === "main") score += 3;
  if (!liq.obMitigated && liq.poiType === "unmitigated-ob") score += 6;
  score = Math.max(0, Math.min(100, score));

  const confidence: "HIGH" | "MEDIUM" =
    liq.strict && m1Conf.confirmed && !liq.obMitigated && score >= 92 ? "HIGH" : "MEDIUM";

  const zone = apaToZone({
    poiTop, poiBottom, direction,
    formedAt: m15Candles[liq.retestIndex]?.time
      ? m15Candles[liq.retestIndex].time * 1000
      : lastM15.time * 1000,
    index: liq.retestIndex,
    currentPrice,
    invalidationX: liq.invalidationX,
  });

  const setup: TradingSignal = {
    pair,
    timeframe: input.timeframe,
    timestamp: lastCandle.time,
    direction,
    orderType,
    signalLabel,
    entry: roundTo(pair, entry),
    stopLoss: roundTo(pair, stopLoss),
    takeProfit1: roundTo(pair, fTp1),
    takeProfit2: roundTo(pair, fTp2),
    takeProfit3: roundTo(pair, fTp3),
    riskPips,
    rewardPips,
    riskReward,
    confidence,
    score,
    notes: [
      `M15 INSTITUTIONAL APA · ${liq.strict ? "COMPLETE" : "STRUCTURE"} · Pattern: ${liq.pattern} · POI: ${liq.poiType}${liq.obMitigated ? "" : " (FRESH)"} · Inv X: ${liq.invalidationXType} · New Inv: ${liq.newInvalidationType ?? "n/a"} · Retest: ${liq.structureRetestType} · Regime: ${liq.regime.toUpperCase()}`,
      liq.reason,
      `M15 Liquidity pools — Pool High (sell-side): ${roundTo(pair, liq.poolHigh)} · Pool Low (buy-side): ${roundTo(pair, liq.poolLow)}`,
      `Invalidation X: ${roundTo(pair, liq.invalidationX)} · Hidden Inv: ${roundTo(pair, liq.hiddenInvalidation)} · Hidden Structure: ${roundTo(pair, liq.hiddenStructureLevel)}`,
      `POI: ${roundTo(pair, poiBottom)} – ${roundTo(pair, poiTop)} · Break level: ${roundTo(pair, liq.breakLevel)}`,
      `Top-Down: D1 ${d1Trend.toUpperCase()} · H4 ${h4Trend.toUpperCase()} · H1 ${h1Trend.toUpperCase()} · M15 ${m15Trend.toUpperCase()}`,
      `Daily Confirmation: ${(isLong ? dailyConfirmsLong : dailyConfirmsShort) ? "✓" : "✗"}`,
      `M1 Confirmation: ${m1Conf.confirmed ? m1Conf.type : "pending"}`,
      `SL: ${roundTo(pair, stopLoss)} (beyond M15 liquidity extreme + 0.5 M15 ATR)`,
      `Structural TPs from M15 swings/liquidity — TP1 ${roundTo(pair, fTp1)} (${riskReward[0]}) · TP2 ${roundTo(pair, fTp2)} (${riskReward[1]}) · TP3 ${roundTo(pair, fTp3)} (${riskReward[2]})`,
    ],
    zone,
    fibonacci: {
      ...balancedFib,
      swingStart: roundTo(pair, balancedFib.swingStart),
      swingEnd: roundTo(pair, balancedFib.swingEnd),
      range: roundTo(pair, balancedFib.range),
      ret_0_5: roundTo(pair, balancedFib.ret_0_5),
      ret_0_618: roundTo(pair, balancedFib.ret_0_618),
      ext_1_272: roundTo(pair, fTp1),
      ext_1_618: roundTo(pair, fTp2),
      ext_2_0: roundTo(pair, fTp3),
      tp1: roundTo(pair, fTp1),
      tp2: roundTo(pair, fTp2),
      tp3: roundTo(pair, fTp3),
    },
    institutional: {
      strategy: "APA_COMPLETE_M15_INSTITUTIONAL",
      pattern: liq.pattern,
      poiType: liq.poiType,
      obMitigated: liq.obMitigated,
      invalidationX: roundTo(pair, liq.invalidationX),
      invalidationXType: liq.invalidationXType,
      newInvalidationType: liq.newInvalidationType,
      hiddenInvalidation: roundTo(pair, liq.hiddenInvalidation),
      hiddenStructureLevel: roundTo(pair, liq.hiddenStructureLevel),
      structureRetestType: liq.structureRetestType,
      breakLevel: roundTo(pair, liq.breakLevel),
      poiTop: roundTo(pair, poiTop),
      poiBottom: roundTo(pair, poiBottom),
      m15PoolHigh: roundTo(pair, liq.poolHigh),
      m15PoolLow: roundTo(pair, liq.poolLow),
      zoneTimeframe: "15m",
      entryTimeframe: "1m",
      entryLevel: orderType === "market" ? "market-retest" : "limit-near-edge",
      immediate: orderType === "market",
      m1Confirmation: m1Conf,
      d1Trend, h4Trend, h1Trend, m15Trend,
      dailyConfirmation: isLong ? dailyConfirmsLong : dailyConfirmsShort,
      directionSource,
      sniperMode: input.sniperMode ?? "scoring",
      marketRegime: liq.regime,
      apaStrict: liq.strict,
      orderFlow: input.orderFlow ?? null,
    },
  };

  return {
    setup,
    reason: `M15 Institutional APA ${liq.strict ? "COMPLETE" : "STRUCTURE"} ${liq.pattern} · POI ${liq.poiType}${liq.obMitigated ? "" : " (fresh)"} · ${liq.invalidationXType} Inv X · ${liq.regime}: ${signalLabel} @ ${roundTo(pair, entry)} · SL ${roundTo(pair, stopLoss)} · TP1 ${roundTo(pair, fTp1)} · R:R ${riskReward[0]}`,
    notes: [],
  };
}