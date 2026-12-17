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
  | "EXIT"
  | "BREAKEVEN"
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
  | "exit_warning"
  | "breakeven"
  | "apa_sniper_found"
  | "apa_waiting"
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
  lastBreakeven: number;
  lastExitWarn: number;
  lastApaKey: string | null;
  lastApaWaitingAt: number;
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
    lastBreakeven: 0,
    lastExitWarn: 0,
    lastApaKey: null,
    lastApaWaitingAt: 0,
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
  const decimals = pair.includes("JPY") ? 3 : 5;
  return price.toFixed(decimals);
}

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
 * Trade management (breakeven + exit warnings) for an active setup
 */
function analyzeTradeManagement(params: {
  pair: string;
  price: number;
  activeSetup: TradingSignal;
  state: VoiceState;
  sequence: StructureShift | null;
}): VoiceEvent | null {
  const { pair, price, activeSetup, state, sequence } = params;
  const isLong = activeSetup.direction === "long";
  const setupKey = `${activeSetup.pair}-${activeSetup.direction}-${activeSetup.entry}`;

  const entry = activeSetup.entry;
  const sl = activeSetup.stopLoss;
  const risk = Math.abs(entry - sl) || 0.0001;

  const moveInFavour = isLong ? price - entry : entry - price;
  const rr = moveInFavour / risk;

  const oneRReached = rr >= 1;
  if (oneRReached && canSpeak(state, `breakeven-${setupKey}`, 300_000) && rr < 2) {
    markSpoken(state, `breakeven-${setupKey}`);
    state.lastBreakeven = Date.now();
    return {
      type: "breakeven",
      action: "BREAKEVEN",
      message: `TradeVault APA AI: price has moved one full risk in your favour on ${pair}. Move stop loss to breakeven at ${fmt(pair, entry)}. You are now risk-free.`,
      priority: 93,
      cooldownMs: 300_000,
      timestamp: Date.now(),
    };
  }

  if (sequence && sequence.kind === "choch") {
    const against =
      (isLong && sequence.direction === "bearish") ||
      (!isLong && sequence.direction === "bullish");
    if (against && canSpeak(state, `exit-choch-${setupKey}`, 120_000)) {
      markSpoken(state, `exit-choch-${setupKey}`);
      state.lastExitWarn = Date.now();
      const inProfit = moveInFavour > 0;
      return {
        type: "exit_warning",
        action: "EXIT",
        message: `TradeVault APA AI: change of character against your ${isLong ? "long" : "short"} on ${pair}. Price broke structure at ${fmt(pair, sequence.level)}. ${inProfit ? "Close the trade now and lock in profit." : "Exit before the reversal hits your stop."} Do not wait for the stop loss.`,
        priority: 99,
        cooldownMs: 120_000,
        timestamp: Date.now(),
      };
    }
  }

  if (!state.lastEntryHit && canSpeak(state, `cancel-invalid-${setupKey}`, 60_000)) {
    const zone = activeSetup.zone;
    if (zone) {
      const zTop = Math.max(zone.top, zone.bottom);
      const zBottom = Math.min(zone.top, zone.bottom);
      const invalidated = isLong ? price < zBottom - risk * 0.5 : price > zTop + risk * 0.5;
      if (invalidated) {
        markSpoken(state, `cancel-invalid-${setupKey}`);
        state.lastExitWarn = Date.now();
        return {
          type: "exit_warning",
          action: "CANCEL",
          message: `TradeVault APA AI: zone invalidated. Price moved more than half a risk beyond the POI on ${pair}. Cancel the pending ${activeSetup.signalLabel} at ${fmt(pair, entry)}. Wait for a fresh APA setup.`,
          priority: 92,
          cooldownMs: 60_000,
          timestamp: Date.now(),
        };
      }
    }
  }

  if (state.lastEntryHit && canSpeak(state, `exit-reverse-${setupKey}`, 60_000)) {
    const reversedBy = isLong ? entry - price : price - entry;
    if (reversedBy >= risk * 0.7) {
      markSpoken(state, `exit-reverse-${setupKey}`);
      state.lastExitWarn = Date.now();
      return {
        type: "exit_warning",
        action: "EXIT",
        message: `TradeVault APA AI: ${pair} has reversed ${(reversedBy / risk).toFixed(1)} times your risk against your ${isLong ? "long" : "short"}. Direction has changed. Exit now — do not wait for the stop at ${fmt(pair, sl)}.`,
        priority: 98,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }
  }

  return null;
}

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

  state.lastPrice = price;
  const sequence = detectStructureShift(candles);

  // 1. APA SNIPER FOUND ALERT (highest non-trade-lifecycle priority)
  if (activeSetup && activeSetup.entry > 0 && activeSetup.stopLoss > 0) {
    const inst: any = activeSetup.institutional ?? {};
    const apaStrict = inst.apaStrict === true;
    const m1Confirm = inst.m1Confirmation?.confirmed === true;
    const pattern = String(inst.pattern ?? "APA");
    const invType = String(inst.invalidationType ?? "type1");

    if (apaStrict && m1Confirm) {
      const apaKey = `${pair}|${activeSetup.direction}|${pattern}|${activeSetup.entry}|${activeSetup.stopLoss}`;
      if (state.lastApaKey !== apaKey && canSpeak(state, `apa-found-${apaKey}`, 900_000)) {
        state.lastApaKey = apaKey;
        markSpoken(state, `apa-found-${apaKey}`);
        const isLong = activeSetup.direction === "long";
        return {
          type: "apa_sniper_found",
          action: "PLACE",
          message: `TradeVault APA AI: valid APA ${pattern} ${isLong ? "buy" : "sell"} sniper setup on ${pair}. ${activeSetup.signalLabel} at ${fmt(pair, activeSetup.entry)}. Stop loss at ${fmt(pair, activeSetup.stopLoss)}. First target ${fmt(pair, activeSetup.takeProfit1)}. R:R ${activeSetup.riskReward?.[0] ?? "1:3"}. Place the limit order now and wait.`,
          priority: 95,
          cooldownMs: 900_000,
          timestamp: Date.now(),
        };
      }
    }

    // 2. ACTIVE TRADE MANAGEMENT
    const isLong = activeSetup.direction === "long";
    const setupKey = `${activeSetup.pair}-${activeSetup.direction}-${activeSetup.entry}`;
    const entryTouched = isLong
      ? price <= activeSetup.entry && price > activeSetup.stopLoss
      : price >= activeSetup.entry && price < activeSetup.stopLoss;

    if (canSpeak(state, `sl-${setupKey}`, 120_000)) {
      const hitSl = isLong ? price <= activeSetup.stopLoss : price >= activeSetup.stopLoss;
      if (hitSl) {
        markSpoken(state, `sl-${setupKey}`);
        state.lastSLHit = Date.now();
        state.lastEntryHit = false;
        return {
          type: "sl_hit",
          action: "SL",
          message: `TradeVault APA AI: stop loss hit at ${fmt(pair, activeSetup.stopLoss)}. This setup is now invalidated. Wait for a fresh APA sequence — do not re-enter the same direction.`,
          priority: 100,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    if (canSpeak(state, `tp4-${setupKey}`, 120_000)) {
      const hitTp4 = isLong
        ? price >= activeSetup.takeProfit4
        : price <= activeSetup.takeProfit4;
      if (hitTp4) {
        markSpoken(state, `tp4-${setupKey}`);
        return {
          type: "tp_hit",
          action: "MANAGE",
          message: `TradeVault APA AI: TP4 hit at ${fmt(pair, activeSetup.takeProfit4)}. Full target reached. Close the position and lock in the full move.`,
          priority: 97,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    if (canSpeak(state, `tp3-${setupKey}`, 120_000)) {
      const hitTp3 = isLong
        ? price >= activeSetup.takeProfit3
        : price <= activeSetup.takeProfit3;
      if (hitTp3) {
        markSpoken(state, `tp3-${setupKey}`);
        return {
          type: "tp_hit",
          action: "MANAGE",
          message: `TradeVault APA AI: TP3 reached at ${fmt(pair, activeSetup.takeProfit3)}. Take most of the profit and trail the rest toward TP4 at ${fmt(pair, activeSetup.takeProfit4)}.`,
          priority: 95,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    if (canSpeak(state, `tp2-${setupKey}`, 120_000)) {
      const hitTp2 = isLong
        ? price >= activeSetup.takeProfit2
        : price <= activeSetup.takeProfit2;
      if (hitTp2) {
        markSpoken(state, `tp2-${setupKey}`);
        return {
          type: "tp_hit",
          action: "MANAGE",
          message: `TradeVault APA AI: TP2 reached at ${fmt(pair, activeSetup.takeProfit2)}. Take more off the table and trail the remainder toward TP3 at ${fmt(pair, activeSetup.takeProfit3)}.`,
          priority: 94,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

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
          message: `TradeVault APA AI: TP1 hit at ${fmt(pair, activeSetup.takeProfit1)}. Take partials, move stop to breakeven at ${fmt(pair, activeSetup.entry)}, and hold the rest for TP2 at ${fmt(pair, activeSetup.takeProfit2)}.`,
          priority: 96,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    if (!state.lastEntryHit && canSpeak(state, `entry-${setupKey}`, 60_000) && entryTouched) {
      state.lastEntryHit = true;
      markSpoken(state, `entry-${setupKey}`);
      return {
        type: "entry_hit",
        action: "HOLD",
        message: `TradeVault APA AI: ${activeSetup.signalLabel} filled at ${fmt(pair, activeSetup.entry)}. Hold the trade. Stop at ${fmt(pair, activeSetup.stopLoss)}. First target ${fmt(pair, activeSetup.takeProfit1)}.`,
        priority: 92,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }

    if (state.lastEntryHit) {
      const mgmt = analyzeTradeManagement({
        pair,
        price,
        activeSetup,
        state,
        sequence,
      });
      if (mgmt) return mgmt;
    }

    if (canSpeak(state, `cancel-${setupKey}`, 60_000) && !state.lastEntryHit) {
      const risk = Math.abs(activeSetup.entry - activeSetup.stopLoss) || 0.0001;
      const distance = isLong ? activeSetup.entry - price : price - activeSetup.entry;
      if (distance > risk * 3) {
        markSpoken(state, `cancel-${setupKey}`);
        return {
          type: "cancel_setup",
          action: "CANCEL",
          message: `TradeVault APA AI: price moved ${(distance / risk).toFixed(1)} times the risk away from the ${activeSetup.signalLabel} at ${fmt(pair, activeSetup.entry)}. Cancel this pending order and wait for a fresh APA setup.`,
          priority: 88,
          cooldownMs: 60_000,
          timestamp: Date.now(),
        };
      }
    }
  }

  // 3. CHoCH / BOS structure events (only if no active trade to avoid duplicate exit)
  if (sequence && !activeSetup) {
    if (sequence.kind === "choch" && canSpeak(state, "choch", 60_000) && state.lastChochKey !== sequence.key) {
      state.lastChochKey = sequence.key;
      markSpoken(state, "choch");
      const dirWord = sequence.direction === "bullish" ? "bullish" : "bearish";
      return {
        type: "choch",
        action: "WAIT",
        message: `TradeVault APA AI: change of character — ${dirWord} break at ${fmt(pair, sequence.level)}. Structure flipped. Wait for Invalidation X then a POI retest before entering ${sequence.direction === "bullish" ? "long" : "short"}.`,
        priority: 84,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }

    if (sequence.kind === "bos" && canSpeak(state, "bos", 60_000) && state.lastBosKey !== sequence.key) {
      state.lastBosKey = sequence.key;
      markSpoken(state, "bos");
      const dirWord = sequence.direction === "bullish" ? "bullish" : "bearish";
      return {
        type: "bos",
        action: "HOLD",
        message: `TradeVault APA AI: break of structure — ${dirWord} continuation at ${fmt(pair, sequence.level)}. Watch for the POI retest to place the sniper limit.`,
        priority: 80,
        cooldownMs: 60_000,
        timestamp: Date.now(),
      };
    }
  }

  // 4. SWEEP DETECTED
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
        message: `TradeVault APA AI: liquidity sweep on the ${isHigh ? "highs" : "lows"}. Invalidation X forming. Wait for the reclaim and BOS before placing any entry.`,
        priority: 76,
        cooldownMs: 45_000,
        timestamp: Date.now(),
      };
    }
  }

  // 5. POI TOUCH
  if (overlays && canSpeak(state, "zone-touch", 20_000)) {
    const zones = (overlays as any)?.sdZones ?? [];
    for (const z of zones) {
      const zTop = Math.max(z.top, z.bottom);
      const zBottom = Math.min(z.top, z.bottom);
      if (price >= zBottom && price <= zTop) {
        const zoneType = z.type === "demand" ? "demand" : "supply";
        markSpoken(state, "zone-touch");
        state.lastZoneTouch = Date.now();
        return {
          type: "zone_touch",
          action: "PLACE",
          message: `TradeVault APA AI: price inside the ${zoneType} POI at ${fmt(pair, zBottom)} to ${fmt(pair, zTop)}. Watch for an M1 pin bar or engulfing. If it rejects, place the ${zoneType === "demand" ? "buy" : "sell"} limit at the POI edge. If it breaks cleanly, wait.`,
          priority: 66,
          cooldownMs: 20_000,
          timestamp: Date.now(),
        };
      }
    }
  }

  // 6. PATIENCE NARRATION — no setup yet, telling user to wait
  if (canSpeak(state, "apa-wait-idle", 180_000) && !activeSetup) {
    markSpoken(state, "apa-wait-idle");
    state.lastApaWaitingAt = Date.now();
    return {
      type: "apa_waiting",
      action: "WAIT",
      message: `TradeVault APA AI: no valid APA sniper setup yet on ${pair}. Still scanning for Invalidation X, then BOS, then POI retest. Do not trade. Patience.`,
      priority: 20,
      cooldownMs: 180_000,
      timestamp: Date.now(),
    };
  }

  return null;
}

export function generateAnalysisNarration(
  signal: TradingSignal | null,
  reason: string,
): VoiceEvent {
  if (!signal) {
    return {
      type: "no_setup",
      action: "WAIT",
      message: `TradeVault APA AI: no valid APA setup right now. ${reason || "Do not trade. Patience — waiting for Invalidation X, BOS, and POI retest."}`,
      priority: 40,
      cooldownMs: 30_000,
      timestamp: Date.now(),
    };
  }

  const dir = signal.direction === "long" ? "buy" : "sell";
  const inst: any = signal.institutional ?? {};
  const pattern = String(inst.pattern ?? "APA");
  const apaStrict = inst.apaStrict === true;
  const m1Confirm = inst.m1Confirmation?.confirmed === true;
  const order = signal.orderType === "market" ? "market" : "limit";
  const conf = signal.confidence === "HIGH" ? "high confidence" : "medium confidence";

  const action: VoiceAction = signal.orderType === "market" ? "HOLD" : "PLACE";
  const actionWord =
    signal.orderType === "market"
      ? `Execute the market ${dir} now.`
      : `Place the ${signal.signalLabel.toLowerCase()} at ${signal.entry}. Do not chase.`;

  const strictSuffix =
    apaStrict && m1Confirm
      ? "Full APA sequence confirmed: Invalidation X, BOS, POI retest, and M1 confirmation."
      : "Structure-based APA setup. Confirm before executing.";

  return {
    type: "new_setup",
    action,
    message: `TradeVault APA AI: ${dir} ${order} ${pattern} setup on ${signal.pair}, ${conf}. ${actionWord} Stop loss at ${signal.stopLoss}. First target ${signal.takeProfit1}. Second target ${signal.takeProfit2}. ${strictSuffix}`,
    priority: 90,
    cooldownMs: 15_000,
    timestamp: Date.now(),
  };
}