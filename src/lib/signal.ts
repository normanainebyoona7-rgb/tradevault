import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import type { SupplyDemandZone } from "@/lib/zone-strategy";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "MARKET BUY" | "MARKET SELL";
export type OrderType = "limit" | "market";

export interface TradingSignal {
  pair: string; timeframe: AnalysisTimeframe; timestamp: number; direction: SignalDirection;
  orderType: OrderType; signalLabel: SignalLabel; entry: number; stopLoss: number;
  takeProfit1: number; takeProfit2: number; takeProfit3: number; takeProfit4: number;
  riskPips: number; confidence: "HIGH" | "MEDIUM"; score: number; notes: string[];
  zone: any; 
  institutional: any;
}

export interface MTFContext {
  h1Structure?: any;
  h1Zones?: SupplyDemandZone[];
}

export interface InstitutionalSignalInput {
  pair: string; timeframe: AnalysisTimeframe; candles: Candle[]; overlays: Overlays;
  currentPrice: number; mtf: MTFContext; verifiedPrice?: VerifiedPrice;
}

export interface InstitutionalSignalResult {
  setup: TradingSignal | null; reason: string; notes: string[];
}

// --- Helper Functions ---

function calcATR(candles: Candle[], period = 14): number {
  if (candles.length < period + 1) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    total += Math.max(sample[i].high - sample[i].low, Math.abs(sample[i].high - sample[i-1].close), Math.abs(sample[i].low - sample[i-1].close));
  }
  return total / period;
}

function calcEMA(candles: Candle[], period: number): number[] {
  const k = 2 / (period + 1);
  const emaArray: number[] = [];
  if (candles.length === 0) return [];
  let sum = 0;
  for (let i = 0; i < Math.min(period, candles.length); i++) sum += candles[i].close;
  let ema = sum / Math.min(period, candles.length);
  emaArray.push(ema);
  for (let i = period; i < candles.length; i++) {
    ema = (candles[i].close - ema) * k + ema;
    emaArray.push(ema);
  }
  return emaArray;
}

function calcRSI(candles: Candle[], period = 14): number[] {
  const rsiArray: number[] = [];
  if (candles.length < period + 1) return [];
  let gains = 0, losses = 0;
  for (let i = 1; i <= period; i++) {
    const diff = candles[i].close - candles[i-1].close;
    if (diff >= 0) gains += diff; else losses -= diff;
  }
  let avgGain = gains / period;
  let avgLoss = losses / period;
  rsiArray.push(100 - (100 / (1 + (avgGain / (avgLoss || 0.0001)))));
  for (let i = period + 1; i < candles.length; i++) {
    const diff = candles[i].close - candles[i-1].close;
    const gain = diff >= 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    rsiArray.push(100 - (100 / (1 + (avgGain / (avgLoss || 0.0001)))));
  }
  return rsiArray;
}

function roundTo(pair: string, v: number): number {
  return Number(v.toFixed(priceDecimals(pair)));
}

function getKillzone(): { active: boolean; name: string } {
  const hour = new Date().getUTCHours();
  if (hour >= 7 && hour < 10) return { active: true, name: "London Killzone" };
  if (hour >= 12 && hour < 15) return { active: true, name: "NY AM Killzone" };
  return { active: false, name: "Outside Killzone" };
}

// --- The Engine ---

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const { candles, currentPrice, pair } = input;
  if (candles.length < 50) return { setup: null, reason: "Not enough data.", notes: [] };

  const kz = getKillzone();
  if (!kz.active) return { setup: null, reason: `Outside Killzone (${kz.name}).`, notes: [] };

  // 1. CALCULATE INDICATORS
  const ema200 = calcEMA(candles, 200);
  const currentEma200 = ema200[ema200.length - 1];
  const rsi = calcRSI(candles, 14);
  
  if (rsi.length < 5 || !currentEma200) return { setup: null, reason: "Indicators not ready.", notes: [] };

  const currentRsi = rsi[rsi.length - 1];
  const prevRsi = rsi[rsi.length - 2];
  const prevCandle = candles[candles.length - 2];
  const currentCandle = candles[candles.length - 1];

  // 2. DETERMINE DIRECTION (INDIBOT LOGIC)
  const wasOversold = rsi.slice(-5, -1).some(v => v < 40);
  const isBullishMomentum = currentRsi > 40 && currentRsi > prevRsi && currentCandle.close > currentCandle.open && currentCandle.close > prevCandle.high;
  
  const wasOverbought = rsi.slice(-5, -1).some(v => v > 60);
  const isBearishMomentum = currentRsi < 60 && currentRsi < prevRsi && currentCandle.close < currentCandle.open && currentCandle.close < prevCandle.low;

  const isBullishTrend = currentPrice > currentEma200;
  const isBearishTrend = currentPrice < currentEma200;

  let direction: SignalDirection | null = null;
  if (isBullishTrend && wasOversold && isBullishMomentum) direction = "long";
  else if (isBearishTrend && wasOverbought && isBearishMomentum) direction = "short";

  const atr = calcATR(candles, 14);
  let entry = currentPrice;
  let stopLoss = 0;
  let orderType: OrderType = "market";
  let signalLabel: SignalLabel = direction === "long" ? "MARKET BUY" : "MARKET SELL";
  let zoneData = null;
  let score = 60;

  if (direction) {
    // Valid INDIBOT Setup Found -> Try to find Zone
    const zones = input.overlays.sdZones ?? [];
    const activeZone = zones
      .filter(z => direction === "long" ? z.type === "demand" : z.type === "supply")
      .sort((a, b) => Math.abs(currentPrice - a.top) - Math.abs(currentPrice - b.top))[0];

    if (activeZone) {
      const zoneHeight = activeZone.top - activeZone.bottom;
      entry = direction === "long" ? activeZone.top - (zoneHeight * 0.5) : activeZone.bottom + (zoneHeight * 0.5);
      stopLoss = direction === "long" ? activeZone.bottom - (atr * 1.5) : activeZone.top + (atr * 1.5);
      orderType = "limit";
      signalLabel = direction === "long" ? "BUY LIMIT" : "SELL LIMIT";
      zoneData = activeZone;
      score = 90;
    } else {
      // Momentum found but no zone -> Immediate Market Entry
      stopLoss = direction === "long" ? entry - (atr * 1.5) : entry + (atr * 1.5);
    }
  } else {
    // 🚨 IMMEDIATE ENTRY FALLBACK: No INDIBOT setup, but user wants a trade.
    // We use the EMA 200 trend to determine direction.
    direction = currentPrice > currentEma200 ? "long" : "short";
    stopLoss = direction === "long" ? currentPrice - (atr * 1.5) : currentPrice + (atr * 1.5);
    orderType = "market";
    signalLabel = direction === "long" ? "MARKET BUY" : "MARKET SELL";
    score = 50; // Lower score for fallback
  }

  // Ensure entry is on correct side
  if (direction === "long" && entry >= currentPrice) entry = currentPrice - (atr * 0.2);
  if (direction === "short" && entry <= currentPrice) entry = currentPrice + (atr * 0.2);

  const risk = Math.abs(entry - stopLoss);
  const sign = direction === "long" ? 1 : -1;
  const tp1 = entry + (sign * risk * 2);
  const tp2 = entry + (sign * risk * 3);
  const tp3 = entry + (sign * risk * 4);

  return {
    setup: {
      pair, timeframe: input.timeframe, timestamp: candles[candles.length-1].time, direction,
      orderType: orderType, signalLabel: signalLabel,
      entry: roundTo(pair, entry), stopLoss: roundTo(pair, stopLoss),
      takeProfit1: roundTo(pair, tp1), takeProfit2: roundTo(pair, tp2), takeProfit3: roundTo(pair, tp3), takeProfit4: roundTo(pair, tp3),
      riskPips: Math.round(risk / pipSize(pair)),
      confidence: score >= 80 ? "HIGH" : "MEDIUM", score: score,
      notes: [
        `Trend: EMA200 ${isBullishTrend ? "Bullish" : "Bearish"}`,
        `Momentum: RSI ${currentRsi.toFixed(1)}`,
        zoneData ? `Zone: ${zoneData.type.toUpperCase()}` : "Entry: Market (No Zone)",
      ],
      zone: zoneData, institutional: {}
    },
    reason: score >= 80 ? "Sniper Setup Found" : "Fallback Market Entry",
    notes: []
  };
}