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
  riskPips: number;
  rewardPips: number;
  riskReward: string;
  confidence: "HIGH" | "MEDIUM";
  score: number;
  notes: string[];
  zone: SupplyDemandZone | null;
  institutional: any;
}

export interface MTFContext {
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
  h1Candles?: Candle[];
  m15Candles?: Candle[];
  m15Overlays?: Overlays;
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

// Build a synthetic ATR-based zone so an analyze always produces a signal.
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

// --- PURE SUPPLY & DEMAND ENGINE (H1 bias + M15 confirmation + M5 entry) ---
// Guarantees a signal every analyze by cascading fallbacks:
//   M5 zone (bias matching) -> M15 zone (bias matching)
//   -> M5 zone (any type, override) -> M15 zone (any type, override)
//   -> synthetic ATR zone
// Never returns "no zone" / "no bias" / "limit missed".

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair, mtf } = input;

  if (candles.length < 20) {
    return { setup: null, reason: "Not enough M5 data.", notes: [] };
  }

  const atr = calcATR(candles, 14);
  const lastCandle = candles[candles.length - 1];

  // ---- 1. H1 BIAS (never blocks — neutral falls back to last-candle direction) ----
  let h1Trend = "neutral";
  if (input.h1Candles && input.h1Candles.length >= 20) {
    const h1Structure = mtf?.h1Structure ?? detectMarketStructure(input.h1Candles);
    h1Trend = String(h1Structure.trend ?? "neutral");
  }
  const h1Structure = input.h1Candles && input.h1Candles.length >= 20
    ? (mtf?.h1Structure ?? detectMarketStructure(input.h1Candles))
    : { trend: "neutral" };

  let direction: SignalDirection =
    h1Trend === "bearish"
      ? "short"
      : h1Trend === "bullish"
        ? "long"
        : lastCandle.close >= lastCandle.open
          ? "long"
          : "short";

  const targetZoneType: "demand" | "supply" =
    direction === "long" ? "demand" : "supply";

  // ---- 2. M15 CONFIRMATION (informational only) ----
  let m15Trend = "unknown";
  if (mtf?.m15Structure?.trend) {
    m15Trend = String(mtf.m15Structure.trend);
  } else if (input.m15Candles && input.m15Candles.length >= 20) {
    m15Trend = String(detectMarketStructure(input.m15Candles).trend ?? "neutral");
  }
  const m15Aligned =
    (direction === "long" && m15Trend === "bullish") ||
    (direction === "short" && m15Trend === "bearish");

  // ---- 3. ZONE SELECTION with cascade ----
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
    // Zone override: pick the closest fresh M5 zone of ANY type
    chosenZone = pickClosest(m5Zones);
    zoneSource = "5m";
    biasOverride = true;
  } else if (m15Zones.length > 0) {
    chosenZone = pickClosest(m15Zones);
    zoneSource = "15m";
    biasOverride = true;
  }

  // Recompute direction if we overrode bias with a zone of the opposite type
  if (chosenZone) {
    const zoneDir: SignalDirection = chosenZone.type === "demand" ? "long" : "short";
    if (zoneDir !== direction) {
      direction = zoneDir;
      biasOverride = true;
    }
  }

  // ---- 4. ENTRY at proximal edge; if zone is past price, nudge entry so it's reachable ----
  let entry: number;
  if (chosenZone) {
    const edge = direction === "long" ? chosenZone.top : chosenZone.bottom;
    const reachable =
      (direction === "long" && edge < currentPrice) ||
      (direction === "short" && edge > currentPrice);
    entry = reachable
      ? edge
      : direction === "long"
        ? Math.min(edge, currentPrice - atr * 0.25)
        : Math.max(edge, currentPrice + atr * 0.25);
  } else {
    // ---- SYNTHETIC ZONE FALLBACK (never fails) ----
    entry =
      direction === "long"
        ? currentPrice - atr * 1.0
        : currentPrice + atr * 1.0;
    chosenZone = syntheticZone(direction, entry, atr, lastCandle);
    zoneSource = "synthetic";
    biasOverride = true;
  }

  // ---- 5. SL behind H1 swing (liquidity) + 0.5 ATR; fallback to 1.5 ATR ----
  let stopLoss: number;
  const h1Swings =
    input.h1Candles && input.h1Candles.length >= 20
      ? detectSwingPoints(input.h1Candles, 2)
      : [];

  const recentH1Swing =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0];

  if (recentH1Swing) {
    const buffer = atr * 0.5;
    stopLoss =
      direction === "long"
        ? recentH1Swing.price - buffer
        : recentH1Swing.price + buffer;
  } else {
    stopLoss =
      direction === "long" ? entry - atr * 1.5 : entry + atr * 1.5;
  }

  // Min risk 1 ATR
  const minDistance = atr * 1.0;
  if (Math.abs(entry - stopLoss) < minDistance) {
    stopLoss = direction === "long" ? entry - minDistance : entry + minDistance;
  }

  // ---- 6. TP at opposite H1 liquidity (or 1.5R), min 1:1.5 RR ----
  const recentH1Target =
    direction === "long"
      ? h1Swings
          .filter((s) => s.kind === "high" && s.price > entry)
          .sort((a, b) => b.index - a.index)[0]
      : h1Swings
          .filter((s) => s.kind === "low" && s.price < entry)
          .sort((a, b) => b.index - a.index)[0];

  const risk = Math.abs(entry - stopLoss);
  let takeProfit1 = recentH1Target?.price ??
    (direction === "long" ? entry + risk * 1.5 : entry - risk * 1.5);

  const minReward = risk * 1.5;
  if (direction === "long" && takeProfit1 - entry < minReward) {
    takeProfit1 = entry + minReward;
  } else if (direction === "short" && entry - takeProfit1 < minReward) {
    takeProfit1 = entry - minReward;
  }

  const riskPips = Math.round(risk / pipSize(pair));
  const rewardPips = Math.round(Math.abs(entry - takeProfit1) / pipSize(pair));
  const rr = `1:${(rewardPips / (riskPips || 1)).toFixed(1)}`;

  const biasAligned = !biasOverride && m15Aligned;
  const confidence: "HIGH" | "MEDIUM" = biasAligned ? "HIGH" : "MEDIUM";
  const score = confidence === "HIGH" ? 100 : 75;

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
      riskPips,
      rewardPips,
      riskReward: rr,
      confidence,
      score,
      notes: [
        `H1 bias: ${h1Trend.toUpperCase()}${biasOverride ? " (overridden)" : ""}`,
        `M15: ${m15Trend.toUpperCase()}${m15Aligned ? " (aligned)" : ""}`,
        `Zone (${zoneSource.toUpperCase()}): ${targetZoneType.toUpperCase()} ${roundTo(pair, chosenZone!.bottom)} – ${roundTo(pair, chosenZone!.top)}`,
        `Entry: ${roundTo(pair, entry)} (limit)`,
        `SL: ${roundTo(pair, stopLoss)} (${recentH1Swing ? "H1 swing + 0.5 ATR" : "1.5 ATR fallback"})`,
        `TP: ${roundTo(pair, takeProfit1)} (${recentH1Target ? "H1 liquidity" : "1.5R"})`,
      ],
      zone: chosenZone,
      institutional: {
        analysisTimeframe: "1H",
        setupTimeframe: zoneSource,
        entryTimeframe: "5m",
        slSource: recentH1Swing ? "h1-swing" : "atr",
        tpSources: [recentH1Target ? "liquidity" : "ratio"],
        directionSource: biasOverride ? "zone" : "H1",
        m15Aligned,
        biasOverride,
      },
    },
    reason: `Signal: ${direction.toUpperCase()} (${zoneSource} zone${biasOverride ? ", bias override" : ""}, ${confidence}).`,
    notes: [],
  };
}