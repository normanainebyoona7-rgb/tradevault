// src/lib/voice/co-pilot.ts
import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { TradingSignal } from "@/lib/signal";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";

export type VoiceAction =
  | "PLACE"
  | "WAIT"
  | "HOLD"
  | "MANAGE"
  | "CANCEL"
  | "TP"
  | "SL"
  | "INFO";

export type VoiceEventType =
  | "zone_approach"
  | "zone_touch"
  | "sweep_detected"
  | "choch"
  | "bos"
  | "entry_hit"
  | "tp_hit"
  | "sl_hit"
  | "wait"
  | "new_setup"
  | "no_setup"
  | "trade_manage"
  | "cancel_setup"
  | "idle";

export interface VoiceEvent {
  type: VoiceEventType;
  action: VoiceAction;
  message: string;
  priority: number;
  cooldownMs: number;
  timestamp: number;
}

export interface VoiceState {
  lastSpoken: Record<string, number>;
  lastSetupId: string | null;
  lastDirection: string | null;
  lastZoneTouch: number;
  lastSweepIndex: number;
  lastStructureTrend: string | null;
  lastCandleTime: number;
  lastPrice: number;
  lastBosKey: string | null;
  lastChochKey: string | null;
  lastTPHit: number;
  lastSLHit: number;
  lastEntryHit: boolean;
}

export function createVoiceState(): VoiceState {
  return {
    lastSpoken: {},
    lastSetupId: null,
    lastDirection: null,
    lastZoneTouch: 0,
    lastSweepIndex: -1,
    lastStructureTrend: null,
    lastCandleTime: 0,
    lastPrice: 0,
    lastBosKey: null,
    lastChochKey: null,
    lastTPHit: 0,
    lastSLHit: 0,
    lastEntryHit: false,
  };
}

function canSpeak(state: VoiceState, key: string, cooldownMs: number): boolean {
  const last = state.lastSpoken[key] ?? 0;
  return Date.now() - last >= cooldownMs;
}

function markSpoken(state: VoiceState, key: string): void {
  state.lastSpoken[key] = Date.now();
}

function fmt(pair: string, price: number): string {
  if (!Number.isFinite(price)) return "price";
  const decimals = pair === "USD/JPY" || pair.includes("JPY") ? 3 : 5;
  return price.toFixed(decimals);
}

// ---- CHoCH / BOS detection from recent candles ----
interface StructureShift {
  kind: "bos" | "choch";
  direction: "bullish" | "bearish";
  level: number;
  index: number;
  key: string;
}

function detectStructureShift(candles: Candle[]): StructureShift | null {
  if (!candles || candles.length < 30) return null;
  const swings = detectSwingPoints(candles, 2);
  const recentSwings = swings.filter((s) => s.index >= candles.length - 30);
  if (recentSwings.length < 2) return null;

  const highs = recentSwings.filter((s) => s.kind === "high").slice(-3);
  const lows = recentSwings.filter((s) => s.kind === "low").slice(-3);
  if (highs.length === 0 || lows.length === 0) return null;

  const lastCandle = candles[candles.length - 1];
  const prevCandle = candles[candles.length - 2];
  const prevHighSwing = highs[highs.length - 1];
  const prevLowSwing = lows[lows.length - 1];

  const brokeHigh = lastCandle.close > prevHighSwing.price && prevCandle.close <= prevHighSwing.price;
  const brokeLow = lastCandle.close < prevLowSwing.price && prevCandle.close >= prevLowSwing.price;

  if (!brokeHigh && !brokeLow) return null;

  // CHoCH if it breaks against prior structure, BOS if with prior structure.
  const priorTrend = String(detectMarketStructure(candles.slice(0, -2)).trend ?? "neutral");

  if (brokeHigh) {
    const kind: "bos" | "choch" = priorTrend === "bearish" ? "choch" : "bos";
    return {
      kind,
      direction: "bullish",
      level: prevHighSwing.price,
      index: lastCandle.time,
      key: `${kind}-bull-${lastCandle.time}`,
    };
  }

  const kind: "bos" | "choch" = priorTrend === "bullish" ? "choch" : "bos";
  return {
    kind,
    direction: "bearish",
    level: prevLowSwing.price,
    index: lastCandle.time,
    key: `${kind}-bear-${lastCandle.time}`,
  };
}

/**
 * Main per-tick voice engine.
 * Evaluates the entire market picture and returns at most one instruction to speak.
 */
export function evaluateVoiceTriggers(params: {
  pair: string;
  price: number;
  candles: Candle[];
  overlays: Overlays | null;
  activeSetup: TradingSignal | null;
  state: VoiceState;
  feedFresh: boolean;
  currentTime: number;
}): VoiceEvent | null {
  const { pair, price, candles, overlays, activeSetup, state, feedFresh } = params;

  if (!feedFresh || !Number.isFinite(price) || price <= 0) return null;
  if (!candles || candles.length < 20) return null;

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  if (!last || !prev) return null;

  const prevPrice = state.lastPrice;
  const priceChanged = prevPrice > 0 && Math.abs(price - prevPrice) > 0;
  state.lastPrice = price;

  // ===============================
  // 1. ACTIVE TRADE MANAGEMENT (highest priority)
  // ===============================
  if (activeSetup && activeSetup.entry > 0 && activeSetup.stopLoss > 0) {
    const isLong = activeSetup.direction === "long";
    const setupKey = `${activeSetup.pair}-${activeSetup.direction}-${activeSetup.entry}`;
    const entryTouched = isLong
      ? price <= activeSetup.entry && price > activeSetup.stopLoss
      : price >= activeSetup.entry && price < activeSetup.stopLoss;

    // SL hit
    if (canSpeak(state, `sl-${setupKey}`, 120_000)) {
      const hitSl = isLong ? price <= activeSetup.stopLoss : price >= activeSetup.stopLoss;
      if (hitSl) {
        markSpoken(state, `sl-${setupKey}`);
        state.lastSLHit = Date.now();
        state.lastEntryHit = false;
        return {
          type: "sl_hit",
          action: "SL",
          message: `Stop loss hit at ${fmt(pair, activeSetup.stopLoss)}. This setup is now invalidated. Do not re-enter the same direction until a fresh sweep or CHoCH forms.`,
          priority: 100,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    // TP1 hit
    if (canSpeak(state, `tp1-${setupKey}`, 120_000)) {
      const hitTp1 = isLong
        ? price >= activeSetup.takeProfit1
        : price <= activeSetup.takeProfit1;
      if (hitTp1) {
        markSpoken(state, `tp1-${setupKey}`);
        state.lastTPHit = Date.now();
        return {
          type: "tp_hit",
          action: "MANAGE",
          message: `TP1 hit at ${fmt(pair, activeSetup.takeProfit1)}. Take partials, move stop to breakeven, and hold the rest for TP2 at ${fmt(pair, activeSetup.takeProfit2)}.`,
          priority: 96,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    // TP2 hit
    if (canSpeak(state, `tp2-${setupKey}`, 120_000)) {
      const hitTp2 = isLong
        ? price >= activeSetup.takeProfit2
        : price <= activeSetup.takeProfit2;
      if (hitTp2) {
        markSpoken(state, `tp2-${setupKey}`);
        return {
          type: "tp_hit",
          action: "MANAGE",
          message: `TP2 reached at ${fmt(pair, activeSetup.takeProfit2)}. Take more off the table and trail the remainder toward TP3 at ${fmt(pair, activeSetup.takeProfit3)}.`,
          priority: 94,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    // Entry filled
    if (!state.lastEntryHit && canSpeak(state, `entry-${setupKey}`, 60_000) && entryTouched) {
      state.lastEntryHit = true;
      markSpoken(state, `entry-${setupKey}`);
      return {
        type: "entry_hit",
        action: "HOLD",
        message: `${activeSetup.signalLabel} filled at ${fmt(pair, activeSetup.entry)}. Hold the trade. Stop at ${fmt(pair, activeSetup.stopLoss)}. First target ${fmt(pair, activeSetup.takeProfit1)}.`,
        priority: 92,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }

    // Cancel if price broke far away from the zone before filling
    if (canSpeak(state, `cancel-${setupKey}`, 60_000) && !state.lastEntryHit) {
      const risk = Math.abs(activeSetup.entry - activeSetup.stopLoss) || 0.0001;
      const distance = isLong ? activeSetup.entry - price : price - activeSetup.entry;
      if (distance > risk * 3) {
        markSpoken(state, `cancel-${setupKey}`);
        return {
          type: "cancel_setup",
          action: "CANCEL",
          message: `Price moved ${(distance / risk).toFixed(1)} times the risk away from ${activeSetup.signalLabel} at ${fmt(pair, activeSetup.entry)}. Cancel this pending order and wait for a fresh setup.`,
          priority: 88,
          cooldownMs: 60_000,
          timestamp: Date.now(),
        };
      }
    }

    // Zone approach
    if (canSpeak(state, `zone-approach-${setupKey}`, 30_000)) {
      const atr = Math.abs(activeSetup.entry - activeSetup.stopLoss) || 0.0001;
      const zone = activeSetup.zone;
      if (zone) {
        const zoneTop = Math.max(zone.top, zone.bottom);
        const zoneBottom = Math.min(zone.top, zone.bottom);
        const nearZone = isLong
          ? price <= zoneTop + atr * 0.5 && price > zoneBottom
          : price >= zoneBottom - atr * 0.5 && price < zoneTop;
        if (nearZone) {
          markSpoken(state, `zone-approach-${setupKey}`);
          return {
            type: "zone_approach",
            action: "WAIT",
            message: `Price approaching ${isLong ? "demand" : "supply"} zone. Do not enter yet. Wait for a ${isLong ? "bullish" : "bearish"} rejection candle, then place the ${activeSetup.signalLabel} at ${fmt(pair, activeSetup.entry)}.`,
            priority: 72,
            cooldownMs: 30_000,
            timestamp: Date.now(),
          };
        }
      }
    }
  }

  // ===============================
  // 2. STRUCTURE EVENTS — CHoCH / BOS
  // ===============================
  const shift = detectStructureShift(candles);
  if (shift) {
    if (shift.kind === "choch" && canSpeak(state, "choch", 60_000) && state.lastChochKey !== shift.key) {
      state.lastChochKey = shift.key;
      markSpoken(state, "choch");
      const dirWord = shift.direction === "bullish" ? "bullish" : "bearish";
      const action: VoiceAction = "WAIT";
      return {
        type: "choch",
        action,
        message: `Change of character — ${dirWord} break above ${fmt(pair, shift.level)}. Structure flipped. Wait for a pullback into a ${shift.direction === "bullish" ? "demand" : "supply"} zone before entering ${shift.direction === "bullish" ? "long" : "short"}.`,
        priority: 84,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }

    if (shift.kind === "bos" && canSpeak(state, "bos", 60_000) && state.lastBosKey !== shift.key) {
      state.lastBosKey = shift.key;
      markSpoken(state, "bos");
      const dirWord = shift.direction === "bullish" ? "bullish" : "bearish";
      return {
        type: "bos",
        action: "HOLD",
        message: `Break of structure — ${dirWord} continuation above ${fmt(pair, shift.level)}. Trend is continuing ${dirWord}. Hold existing ${shift.direction === "bullish" ? "longs" : "shorts"} and look for the next retest entry.`,
        priority: 80,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }
  }

  // ===============================
  // 3. LIQUIDITY SWEEP
  // ===============================
  if (overlays && canSpeak(state, "sweep", 45_000)) {
    const sweeps = (overlays as any)?.liquiditySweeps ?? [];
    const recentSweep = sweeps.find(
      (s: any) => typeof s?.index === "number" && s.index >= candles.length - 3,
    );
    if (recentSweep && recentSweep.index !== state.lastSweepIndex) {
      state.lastSweepIndex = recentSweep.index;
      markSpoken(state, "sweep");
      const isHigh = recentSweep.type === "high";
      return {
        type: "sweep_detected",
        action: "WAIT",
        message: `Liquidity sweep on the ${isHigh ? "highs" : "lows"}. Do not chase. Wait for displacement and a reclaim of ${fmt(pair, recentSweep.price ?? price)}, then look for a ${isHigh ? "short" : "long"} entry on the retest.`,
        priority: 76,
        cooldownMs: 45_000,
        timestamp: Date.now(),
      };
    }
  }

  // ===============================
  // 4. ZONE TOUCH (price inside drawn zone)
  // ===============================
  if (overlays && canSpeak(state, "zone-touch", 20_000)) {
    const zones = (overlays as any)?.sdZones ?? [];
    for (const z of zones) {
      const zTop = Math.max(z.top, z.bottom);
      const zBottom = Math.min(z.top, z.bottom);
      if (price >= zBottom && price <= zTop) {
        const zoneType = z.type === "demand" ? "demand" : "supply";
        const action: VoiceAction = zoneType === "demand" ? "PLACE" : "PLACE";
        markSpoken(state, "zone-touch");
        state.lastZoneTouch = Date.now();
        return {
          type: "zone_touch",
          action,
          message: `Price inside ${zoneType} zone at ${fmt(pair, zBottom)} to ${fmt(pair, zTop)}. Watch for a ${zoneType === "demand" ? "bullish" : "bearish"} rejection candle. If it rejects, place the ${zoneType === "demand" ? "buy" : "sell"} limit at the zone edge. If it breaks cleanly, wait.`,
          priority: 66,
          cooldownMs: 20_000,
          timestamp: Date.now(),
        };
      }
    }
  }

  // ===============================
  // 5. WAIT / IDLE narration (keeps talking when nothing else is happening)
  // ===============================
  if (canSpeak(state, "wait-idle", 90_000) && !activeSetup) {
    const hasZones = ((overlays as any)?.sdZones?.length ?? 0) > 0;
    markSpoken(state, "wait-idle");
    return {
      type: "wait",
      action: "WAIT",
      message: hasZones
        ? `No active setup yet. Zones are drawn. Do not force a trade. Wait for price to sweep liquidity or break structure before entering.`
        : `No setup. Still waiting for structure to form. Stay patient and do not trade against the higher timeframe trend.`,
      priority: 18,
      cooldownMs: 90_000,
      timestamp: Date.now(),
    };
  }

  return null;
}

/**
 * Full narration when a fresh analyze completes.
 */
export function generateAnalysisNarration(
  signal: TradingSignal | null,
  reason: string,
): VoiceEvent {
  if (!signal) {
    return {
      type: "no_setup",
      action: "WAIT",
      message: `No valid setup right now. ${reason || "Do not trade. Wait for a sweep and a displacement candle."}`,
      priority: 40,
      cooldownMs: 30_000,
      timestamp: Date.now(),
    };
  }

  const dir = signal.direction === "long" ? "buy" : "sell";
  const order = signal.orderType === "market" ? "market" : "limit";
  const conf = signal.confidence === "HIGH" ? "high confidence" : "medium confidence";
  const action: VoiceAction = signal.orderType === "market" ? "HOLD" : "PLACE";
  const actionWord =
    signal.orderType === "market"
      ? `Execute the market ${dir} now.`
      : `Place the ${signal.signalLabel.toLowerCase()} at ${signal.entry}. Do not chase.`;

  return {
    type: "new_setup",
    action,
    message: `${dir} ${order} setup on ${signal.pair}, ${conf}. ${actionWord} Stop loss at ${signal.stopLoss}. First target ${signal.takeProfit1}. Second target ${signal.takeProfit2}.`,
    priority: 85,
    cooldownMs: 15_000,
    timestamp: Date.now(),
  };
}