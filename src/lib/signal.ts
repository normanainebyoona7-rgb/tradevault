import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT";
export type OrderType = "limit";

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
  confidence: "HIGH" | "MEDIUM";
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  fibonacci: FibonacciData;
  institutional: any;
}

export interface MTFContext {
  d1Structure?: any;
  h4Structure?: any;
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
  m15Structure?: any;
  m15Zones?: SupplyDemandZone[];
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

function syntheticZone(
  direction: SignalDirection,
  entry: number,
  atr: number,
  lastCandle: Candle,
): SupplyDemandZone {
  const half = atr * 0.5;
  const top = direction === "long" ? entry + half * 0.5 : entry + half;
  const bottom = direction === "long" ? entry - half : entry - half * 0.5;
  return {
    type: direction === "long" ? "demand" : "supply",
    top,
    bottom,
    index: 0,
    formedAt: lastCandle?.time ?? 0,
    swingHigh: top,
    swingLow: bottom,
    distanceToPrice: 0,
    atZone: true,
  } as SupplyDemandZone;
}

function buildTrendFibonacci(
  candles: Candle[],
  direction: SignalDirection,
  entry: number,
  stopLoss: number,
): FibonacciData {
  const swings = detectSwingPoints(candles, 2);

  let swingStart = 0;
  let swingEnd = 0;

  if (direction === "long") {
    const lowSwing = [...swings]
      .filter((s) => s.kind === "low" && s.price <= entry)
      .sort((a, b) => b.index - a.index)[0];
    const highSwing = [...swings]
      .filter((s) => s.kind === "high" && s.price >= entry)
      .sort((a, b) => b.index - a.index)[0];

    swingStart = lowSwing?.price ?? Math.min(...candles.slice(-40).map((c) => c.low));
    swingEnd =
      highSwing?.price ??
      Math.max(...candles.slice(-40).map((c) => c.high), entry + Math.abs(entry - stopLoss) * 2);
  } else {
    const highSwing = [...swings]
      .filter((s) => s.kind === "high" && s.price >= entry)
      .sort((a, b) => b.index - a.index)[0];
    const lowSwing = [...swings]
      .filter((s) => s.kind === "low" && s.price <= entry)
      .sort((a, b) => b.index - a.index)[0];

    swingStart = highSwing?.price ?? Math.max(...candles.slice(-40).map((c) => c.high));
    swingEnd =
      lowSwing?.price ??
      Math.min(...candles.slice(-40).map((c) => c.low), entry - Math.abs(entry - stopLoss) * 2);
  }

  if (direction === "long" && swingEnd <= swingStart) {
    swingEnd = swingStart + Math.abs(entry - stopLoss) * 2;
  }
  if (direction === "short" && swingEnd >= swingStart) {
    swingEnd = swingStart - Math.abs(entry - stopLoss) * 2;
  }

  const range = Math.abs(swingEnd - swingStart);
  const risk = Math.abs(entry - stopLoss) || 1;
  const dirSign = direction === "long" ? 1 : -1;

  const ret_0_5 = swingEnd - dirSign * range * 0.5;
  const ret_0_618 = swingEnd - dirSign * range * 0.618;

  const ext_1_272 = swingStart + dirSign * range * 1.272;
  const ext_1_618 = swingStart + dirSign * range * 1.618;
  const ext_2_0 = swingStart + dirSign * range * 2.0;
  const ext_2_618 = swingStart + dirSign * range * 2.618;

  const minTp1 = entry + dirSign * risk * 1.5;
  const minTp2 = entry + dirSign * risk * 2.5;
  const minTp3 = entry + dirSign * risk * 4.0;
  const minTp4 = entry + dirSign * risk * 6.0;

  const pick = (fibLevel: number, minR: number) =>
    direction === "long" ? Math.max(fibLevel, minR) : Math.min(fibLevel, minR);

  const tp1 = pick(ext_1_272, minTp1);
  const tp2 = pick(ext_1_618, minTp2);
  const tp3 = pick(ext_2_0, minTp3);
  const tp4 = pick(ext_2_618, minTp4);

  return {
    swingStart,
    swingEnd,
    range,
    direction,
    ret_0_5,
    ret_0_618,
    ext_1_272,
    ext_1_618,
    ext_2_0,
    ext_2_618,
    tp1,
    tp2,
    tp3,
    tp4,
  };
}

function getCandleConfirmation(
  entryCandles: Candle[],
  direction: SignalDirection,
  entry: number,
  atr: number,
): { confirmed: boolean; type: string } {
  if (!entryCandles || entryCandles.length < 2) {
    return { confirmed: false, type: "insufficient candles" };
  }
  const last = entryCandles[entryCandles.length - 1];
  const prev = entryCandles[entryCandles.length - 2];
  const range = last.high - last.low;
  if (range <= 0) return { confirmed: false, type: "doji" };

  const lowerWick = Math.min(last.open, last.close) - last.low;
  const upperWick = last.high - Math.max(last.open, last.close);
  const isGreen = last.close > last.open;
  const isRed = last.close < last.open;

  if (direction === "long") {
    const pinBar = lowerWick >= range * 0.4 && lowerWick >= atr * 0.2;
    const engulfing =
      isGreen && prev.close < prev.open && last.close > prev.open && last.open < prev.close;
    const closeAbovePrevHigh = last.close > prev.high;
    const nearEntry = last.low <= entry + atr * 0.5;
    if (nearEntry && (pinBar || engulfing || closeAbovePrevHigh)) {
      return {
        confirmed: true,
        type: pinBar ? "bullish pin bar" : engulfing ? "bullish engulfing" : "close above prior high",
      };
    }
  } else {
    const pinBar = upperWick >= range * 0.4 && upperWick >= atr * 0.2;
    const engulfing =
      isRed && prev.close > prev.open && last.close < prev.open && last.open > prev.close;
    const closeBelowPrevLow = last.close < prev.low;
    const nearEntry = last.high >= entry - atr * 0.5;
    if (nearEntry && (pinBar || engulfing || closeBelowPrevLow)) {
      return {
        confirmed: true,
        type: pinBar ? "bearish pin bar" : engulfing ? "bearish engulfing" : "close below prior low",
      };
    }
  }

  return { confirmed: false, type: "no rejection at zone" };
}

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];

  // ---- 1. D1 -> H4 -> H1 macro bias ----
  let d1Trend = "neutral";
  let h4Trend = "neutral";
  let h1Trend = "neutral";

  if (input.d1Candles && input.d1Candles.length >= 20) {
    d1Trend = String((mtf?.d1Structure ?? detectMarketStructure(input.d1Candles)).trend ?? "neutral");
  }
  if (input.h4Candles && input.h4Candles.length >= 20) {
    h4Trend = String((mtf?.h4Structure ?? detectMarketStructure(input.h4Candles)).trend ?? "neutral");
  }
  if (input.h1Candles && input.h1Candles.length >= 20) {
    h1Trend = String((mtf?.h1Structure ?? detectMarketStructure(input.h1Candles)).trend ?? "neutral");
  }

  let direction: SignalDirection =
    h1Trend === "bearish"
      ? "short"
      : h1Trend === "bullish"
        ? "long"
        : h4Trend === "bearish"
          ? "short"
          : h4Trend === "bullish"
            ? "long"
            : d1Trend === "bearish"
              ? "short"
              : d1Trend === "bullish"
                ? "long"
                : lastCandle.close >= lastCandle.open
                  ? "long"
                  : "short";

  const targetZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";

  // ---- 2. M15 confirmation ----
  let m15Trend = "unknown";
  if (mtf?.m15Structure?.trend) {
    m15Trend = String(mtf.m15Structure.trend);
  } else if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String(detectMarketStructure(input.m15Candles).trend ?? "neutral");
  }
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  const vp = input.overlays?.volumeProfile ?? null;
  const poc = vp?.poc ?? null;
  const vah = vp?.vah ?? null;
  const val = vp?.val ?? null;

  const m5Zones = input.overlays?.sdZones ?? [];
  const m15Zones = mtf?.m15Zones ?? input.m15Overlays?.sdZones ?? [];

  const pickClosest = (zones: SupplyDemandZone[]) =>
    [...zones].sort(
      (a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top),
    )[0];

  let chosenZone: SupplyDemandZone | null = null;
  let zoneSource: "5m" | "15m" | "synthetic" = "5m";
  let biasOverride = false;

  const m5Match = m5Zones.filter((z) => z.type === targetZoneType);
  const m15Match = m15Zones.filter((z) => z.type === targetZoneType);

  if (m5Match.length > 0) {
    chosenZone = pickClosest(m5Match);
    zoneSource = "5m";
  } else if (m15Match.length > 0) {
    chosenZone = pickClosest(m15Match);
    zoneSource = "15m";
  } else if (m5Zones.length > 0) {
    chosenZone = pickClosest(m5Zones);
    zoneSource = "5m";
    biasOverride = true;
  } else if (m15Zones.length > 0) {
    chosenZone = pickClosest(m15Zones);
    zoneSource = "15m";
    biasOverride = true;
  }

  if (chosenZone) {
    const zoneDir: SignalDirection = chosenZone.type === "demand" ? "long" : "short";
    if (zoneDir !== direction) {
      direction = zoneDir;
      biasOverride = true;
    }
  }

  // ---- 3. Entry ----
  let entry: number;
  let pocAligned = false;

  if (chosenZone) {
    const edge = direction === "long" ? chosenZone.top : chosenZone.bottom;
    const mid = (chosenZone.top + chosenZone.bottom) / 2;
    const reachable =
      (direction === "long" && edge < currentPrice) ||
      (direction === "short" && edge > currentPrice);

    if (poc != null && poc >= chosenZone.bottom && poc <= chosenZone.top) {
      entry = poc;
      pocAligned = true;
    } else {
      entry = reachable
        ? edge
        : direction === "long"
          ? Math.min(mid, currentPrice - atr * 0.25)
          : Math.max(mid, currentPrice + atr * 0.25);
    }
  } else {
    entry = direction === "long" ? currentPrice - atr * 1.0 : currentPrice + atr * 1.0;
    chosenZone = syntheticZone(direction, entry, atr, lastCandle);
    zoneSource = "synthetic";
    biasOverride = true;
  }

  // ---- 4. M1 / M5 candle confirmation ----
  const confirmationCandles =
    input.m1Candles && input.m1Candles.length >= 10
      ? input.m1Candles
      : candles;
  const confirmationTf = input.m1Candles && input.m1Candles.length >= 10 ? "1m" : "5m";
  const confirmation = getCandleConfirmation(confirmationCandles, direction, entry, atr);
  const confirmed = confirmation.confirmed;

  // ---- 5. SL: NEAREST M15 LIQUIDITY SWING STRICTLY BEYOND THE ZONE + 0.5 M15 ATR ----
  const m15CandlesForSwings =
    input.m15Candles && input.m15Candles.length >= 20 ? input.m15Candles : candles;

  let m15Swings = detectSwingPoints(m15CandlesForSwings, 2);
  if (m15Swings.length === 0) {
    m15Swings = detectSwingPoints(m15CandlesForSwings, 1);
  }

  const m15Atr =
    input.m15Candles && input.m15Candles.length >= 20
      ? calcATR(input.m15Candles, 14)
      : atr;

  // Anchor strictly beyond the zone boundary so SL never sits inside the zone
  const zoneBoundary =
    direction === "long" ? chosenZone.bottom : chosenZone.top;

  const recentM15Swing =
    direction === "long"
      ? m15Swings
          .filter((s) => s.kind === "low" && s.price < zoneBoundary)
          .sort((a, b) => b.index - a.index)[0]
      : m15Swings
          .filter((s) => s.kind === "high" && s.price > zoneBoundary)
          .sort((a, b) => b.index - a.index)[0];

  const slBuffer = m15Atr * 0.5;
  let stopLoss: number;
  let slBasis = "fallback";
  if (recentM15Swing) {
    stopLoss =
      direction === "long"
        ? recentM15Swing.price - slBuffer
        : recentM15Swing.price + slBuffer;
    slBasis = "m15-swing";
  } else {
    // No M15 swing beyond the zone — anchor to the zone opposite edge + buffer
    stopLoss =
      direction === "long"
        ? chosenZone.bottom - slBuffer - m15Atr * 0.5
        : chosenZone.top + slBuffer + m15Atr * 0.5;
    slBasis = "zone-edge";
  }

  // Enforce minimum risk of 1.25 × M15 ATR (fixes tight XAU stops)
  const minDistance = m15Atr * 1.25;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
    slBasis = "min-atr-floor";
  }

  // ---- 6. Fibonacci TPs ----
  const fibSourceCandles =
    zoneSource === "15m" && input.m15Candles && input.m15Candles.length >= 20
      ? input.m15Candles
      : candles;
  const fib = buildTrendFibonacci(fibSourceCandles, direction, entry, stopLoss);

  const takeProfit1 = fib.tp1;
  const takeProfit2 = fib.tp2;
  const takeProfit3 = fib.tp3;
  const takeProfit4 = fib.tp4;

  const risk = Math.abs(entry - stopLoss);
  const riskPips = Math.round(risk / pipSize(pair));
  const toPips = (p: number) => Math.round(Math.abs(p - entry) / pipSize(pair));
  const rewardPips: [number, number, number, number] = [
    toPips(takeProfit1),
    toPips(takeProfit2),
    toPips(takeProfit3),
    toPips(takeProfit4),
  ];
  const rr = (r: number) => `1:${(r / (riskPips || 1)).toFixed(1)}`;
  const riskReward: [string, string, string, string] = [
    rr(rewardPips[0]),
    rr(rewardPips[1]),
    rr(rewardPips[2]),
    rr(rewardPips[3]),
  ];

  const macroAligned =
    (direction === "long" && (h1Trend === "bullish" || h4Trend === "bullish" || d1Trend === "bullish")) ||
    (direction === "short" && (h1Trend === "bearish" || h4Trend === "bearish" || d1Trend === "bearish"));
  const biasAligned = !biasOverride && m15Aligned && macroAligned;
  const confidence: "HIGH" | "MEDIUM" = biasAligned && confirmed ? "HIGH" : "MEDIUM";
  const score = confidence === "HIGH" ? 100 : confirmed ? 80 : 65;

  const slNote =
    slBasis === "m15-swing"
      ? "nearest M15 swing beyond zone + 0.5 M15 ATR"
      : slBasis === "zone-edge"
        ? "zone opposite edge + M15 ATR buffer"
        : "1.25 M15 ATR min-distance floor";

  return {
    setup: {
      pair,
      timeframe: input.timeframe,
      timestamp: lastCandle.time,
      direction,
      orderType: "limit",
      signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
      entry: roundTo(pair, entry),
      stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, takeProfit1),
      takeProfit2: roundTo(pair, takeProfit2),
      takeProfit3: roundTo(pair, takeProfit3),
      takeProfit4: roundTo(pair, takeProfit4),
      riskPips,
      rewardPips,
      riskReward,
      confidence,
      score,
      notes: [
        `D1 bias: ${d1Trend.toUpperCase()} · H4: ${h4Trend.toUpperCase()} · H1: ${h1Trend.toUpperCase()}${biasOverride ? " (zone override)" : ""}`,
        `M15 confirmation: ${m15Aligned ? "aligned" : `${m15Trend} (not aligned)`}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone!.bottom)} – ${roundTo(pair, chosenZone!.top)}${pocAligned ? " · POC sniper" : ""}`,
        poc != null
          ? `Volume Profile: POC ${roundTo(pair, poc)} · VAH ${vah != null ? roundTo(pair, vah) : "—"} · VAL ${val != null ? roundTo(pair, val) : "—"}`
          : "Volume Profile: n/a",
        `Entry: ${roundTo(pair, entry)} (limit)`,
        `Candle confirmation (${confirmationTf}): ${confirmed ? confirmation.type : "none — downgraded to MEDIUM"}`,
        `SL: ${roundTo(pair, stopLoss)} (${slNote})`,
        `TP1 ${roundTo(pair, takeProfit1)} (1.272) · TP2 ${roundTo(pair, takeProfit2)} (1.618) · TP3 ${roundTo(pair, takeProfit3)} (2.0) · TP4 ${roundTo(pair, takeProfit4)} (2.618)`,
      ],
      zone: chosenZone,
      fibonacci: {
        ...fib,
        swingStart: roundTo(pair, fib.swingStart),
        swingEnd: roundTo(pair, fib.swingEnd),
        range: roundTo(pair, fib.range),
        ret_0_5: roundTo(pair, fib.ret_0_5),
        ret_0_618: roundTo(pair, fib.ret_0_618),
        ext_1_272: roundTo(pair, fib.ext_1_272),
        ext_1_618: roundTo(pair, fib.ext_1_618),
        ext_2_0: roundTo(pair, fib.ext_2_0),
        ext_2_618: roundTo(pair, fib.ext_2_618),
        tp1: roundTo(pair, fib.tp1),
        tp2: roundTo(pair, fib.tp2),
        tp3: roundTo(pair, fib.tp3),
        tp4: roundTo(pair, fib.tp4),
      },
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: recentM15Swing ? "m15-liquidity" : "zone-edge",
        slBasis,
        tpSources: ["fibonacci", "fibonacci", "fibonacci", "fibonacci"],
        directionSource: biasOverride ? "zone" : "H1",
        d1Trend,
        h4Trend,
        h1Trend,
        m15Aligned,
        biasOverride,
        pocAligned,
        volumeProfile: vp,
        candleConfirmation: {
          tf: confirmationTf,
          confirmed,
          type: confirmation.type,
        },
      },
    },
    reason: `MTF Sniper: ${direction.toUpperCase()} (D1=${d1Trend}, H4=${h4Trend}, H1=${h1Trend}, M15=${m15Trend}, ${confirmationTf}=${confirmed ? "confirmed" : "no confirm"}, SL=${slNote}).`,
    notes: [],
  };
}