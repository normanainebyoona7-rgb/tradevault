// src/lib/voice/co-pilot.ts
import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { TradingSignal } from "@/lib/signal";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";

export type VoiceAction =
  | "PLACE" | "WAIT" | "HOLD" | "MANAGE" | "CANCEL"
  | "EXIT" | "BREAKEVEN" | "TP" | "SL" | "INFO";

export type VoiceEventType =
  | "zone_approach" | "zone_touch" | "sweep_detected"
  | "choch" | "bos" | "entry_hit" | "tp_hit" | "sl_hit"
  | "wait" | "new_setup" | "no_setup" | "trade_manage"
  | "cancel_setup" | "exit_warning" | "breakeven"
  | "apa_sniper_found" | "apa_waiting" | "idle";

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

function formatSetupTargets(signal: TradingSignal): string {
  const targets = [
    { price: signal.takeProfit1, ratio: signal.riskReward?.[0] },
    { price: signal.takeProfit2, ratio: signal.riskReward?.[1] },
    { price: signal.takeProfit3, ratio: signal.riskReward?.[2] },
  ].filter((target) => Number.isFinite(target.price) && target.price > 0);

  return targets
    .map(
      (target, index) =>
        `${index === 0 ? "TP" : `TP${index + 1}`} ${fmt(signal.pair, target.price)}${target.ratio ? ` (${target.ratio})` : ""}`,
    )
    .join(". ");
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
      kind, direction: "bullish",
      level: prevHighSwing.price, index: lastCandle.time,
      key: `${kind}-bull-${lastCandle.time}`,
    };
  }

  const kind: "bos" | "choch" = priorTrend === "bullish" ? "choch" : "bos";
  return {
    kind, direction: "bearish",
    level: prevLowSwing.price, index: lastCandle.time,
    key: `${kind}-bear-${lastCandle.time}`,
  };
}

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

  if (rr >= 1 && canSpeak(state, `breakeven-${setupKey}`, 300_000) && rr < 2) {
    markSpoken(state, `breakeven-${setupKey}`);
    state.lastBreakeven = Date.now();
    return {
      type: "breakeven", action: "BREAKEVEN",
      message: `TradeVault APA AI: price has moved one full risk in your favour on ${pair}. Move stop loss to breakeven at ${fmt(pair, entry)}. You are now risk-free.`,
      priority: 93, cooldownMs: 300_000, timestamp: Date.now(),
    };
  }

  if (sequence && sequence.kind === "choch") {
    const against = (isLong && sequence.direction === "bearish") || (!isLong && sequence.direction === "bullish");
    if (against && canSpeak(state, `exit-choch-${setupKey}`, 120_000)) {
      markSpoken(state, `exit-choch-${setupKey}`);
      state.lastExitWarn = Date.now();
      const inProfit = moveInFavour > 0;
      return {
        type: "exit_warning", action: "EXIT",
        message: `TradeVault APA AI: change of character against your ${isLong ? "long" : "short"} on ${pair}. Price broke structure at ${fmt(pair, sequence.level)}. ${inProfit ? "Review the setup and its invalidation level." : "Review the setup because structure has shifted against it."}`,
        priority: 99, cooldownMs: 120_000, timestamp: Date.now(),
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
          type: "exit_warning", action: "CANCEL",
          message: `TradeVault APA AI: zone invalidated. Price moved beyond the POI on ${pair}. Review the proposed ${activeSetup.signalLabel} entry at ${fmt(pair, entry)}.`,
          priority: 92, cooldownMs: 60_000, timestamp: Date.now(),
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
        type: "exit_warning", action: "EXIT",
        message: `TradeVault APA AI: ${pair} has reversed ${(reversedBy / risk).toFixed(1)} times the setup risk against the ${isLong ? "long" : "short"} scenario. Review the analysis against its stop level at ${fmt(pair, sl)}.`,
        priority: 98, cooldownMs: 60_000, timestamp: Date.now(),
      };
    }
  }

  return null;
}

export function evaluateVoiceTriggers(params: {
  pair: string; price: number; candles: Candle[];
  overlays: Overlays | null;
  activeSetup: TradingSignal | null;
  state: VoiceState; feedFresh: boolean; currentTime: number;
}): VoiceEvent | null {
  const { pair, price, candles, overlays, activeSetup, state, feedFresh } = params;
  if (!feedFresh || !Number.isFinite(price) || price <= 0) return null;
  if (!candles || candles.length < 20) return null;

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  if (!last || !prev) return null;

  state.lastPrice = price;
  const sequence = detectStructureShift(candles);

  if (activeSetup && activeSetup.entry > 0 && activeSetup.stopLoss > 0) {
    const inst: any = activeSetup.institutional ?? {};
    const apaStrict = inst.apaStrict === true;
    const m1Confirm = inst.m1Confirmation?.confirmed === true;
    const pattern = String(inst.pattern ?? "APA");

    if (apaStrict && m1Confirm) {
      const apaKey = `${pair}|${activeSetup.direction}|${pattern}|${activeSetup.entry}|${activeSetup.stopLoss}`;
      if (state.lastApaKey !== apaKey && canSpeak(state, `apa-found-${apaKey}`, 900_000)) {
        state.lastApaKey = apaKey;
        markSpoken(state, `apa-found-${apaKey}`);
        const isLong = activeSetup.direction === "long";
        return {
          type: "apa_sniper_found", action: "PLACE",
          message: `TradeVault APA AI: valid APA ${pattern} ${isLong ? "buy" : "sell"} scenario on ${pair}. ${activeSetup.signalLabel} at ${fmt(pair, activeSetup.entry)}. Stop loss at ${fmt(pair, activeSetup.stopLoss)}. ${formatSetupTargets(activeSetup)}. Analysis only; no order has been placed.`,
          priority: 95, cooldownMs: 900_000, timestamp: Date.now(),
        };
      }
    }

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
          type: "sl_hit", action: "SL",
          message: `TradeVault APA AI: price reached the stop level at ${fmt(pair, activeSetup.stopLoss)}. Analysis invalidated; wait for a fresh APA sequence.`,
          priority: 100, cooldownMs: 120_000, timestamp: Date.now(),
        };
      }
    }

    if (activeSetup.takeProfit3 > 0 && canSpeak(state, `tp3-${setupKey}`, 120_000)) {
      const hitTp3 = isLong ? price >= activeSetup.takeProfit3 : price <= activeSetup.takeProfit3;
      if (hitTp3) {
        markSpoken(state, `tp3-${setupKey}`);
        return {
          type: "tp_hit", action: "MANAGE",
          message: `TradeVault APA AI: price reached TP3 at ${fmt(pair, activeSetup.takeProfit3)}. The furthest target level has been reached in this analysis.`,
          priority: 97, cooldownMs: 120_000, timestamp: Date.now(),
        };
      }
    }

    if (activeSetup.takeProfit2 > 0 && canSpeak(state, `tp2-${setupKey}`, 120_000)) {
      const hitTp2 = isLong ? price >= activeSetup.takeProfit2 : price <= activeSetup.takeProfit2;
      if (hitTp2) {
        markSpoken(state, `tp2-${setupKey}`);
        return {
          type: "tp_hit", action: "MANAGE",
          message: `TradeVault APA AI: price reached TP2 at ${fmt(pair, activeSetup.takeProfit2)}. Review the remaining analysis toward TP3 at ${fmt(pair, activeSetup.takeProfit3)}.`,
          priority: 94, cooldownMs: 120_000, timestamp: Date.now(),
        };
      }
    }

    if (canSpeak(state, `tp1-${setupKey}`, 120_000)) {
      const hitTp1 = isLong ? price >= activeSetup.takeProfit1 : price <= activeSetup.takeProfit1;
      if (hitTp1) {
        markSpoken(state, `tp1-${setupKey}`);
        state.lastTPHit = Date.now();
        return {
          type: "tp_hit", action: "MANAGE",
          message: `TradeVault APA AI: price reached TP at ${fmt(pair, activeSetup.takeProfit1)}. Review the analysis and breakeven level at ${fmt(pair, activeSetup.entry)}.`,
          priority: 96, cooldownMs: 120_000, timestamp: Date.now(),
        };
      }
    }

    if (!state.lastEntryHit && canSpeak(state, `entry-${setupKey}`, 60_000) && entryTouched) {
      state.lastEntryHit = true;
      markSpoken(state, `entry-${setupKey}`);
      return {
        type: "entry_hit", action: "HOLD",
        message: `TradeVault APA AI: price touched the proposed ${activeSetup.signalLabel} entry at ${fmt(pair, activeSetup.entry)}. Stop at ${fmt(pair, activeSetup.stopLoss)}. ${formatSetupTargets(activeSetup)}.`,
        priority: 92, cooldownMs: 60_000, timestamp: Date.now(),
      };
    }

    if (state.lastEntryHit) {
      const mgmt = analyzeTradeManagement({ pair, price, activeSetup, state, sequence });
      if (mgmt) return mgmt;
    }

    if (canSpeak(state, `cancel-${setupKey}`, 60_000) && !state.lastEntryHit) {
      const risk = Math.abs(activeSetup.entry - activeSetup.stopLoss) || 0.0001;
      const distance = isLong ? activeSetup.entry - price : price - activeSetup.entry;
      if (distance > risk * 3) {
        markSpoken(state, `cancel-${setupKey}`);
        return {
          type: "cancel_setup", action: "CANCEL",
          message: `TradeVault APA AI: price moved ${(distance / risk).toFixed(1)} times the scenario risk away from the ${activeSetup.signalLabel} at ${fmt(pair, activeSetup.entry)}. Review whether this pending setup is still valid.`,
          priority: 88, cooldownMs: 60_000, timestamp: Date.now(),
        };
      }
    }
  }

  if (sequence && !activeSetup) {
    if (sequence.kind === "choch" && canSpeak(state, "choch", 60_000) && state.lastChochKey !== sequence.key) {
      state.lastChochKey = sequence.key;
      markSpoken(state, "choch");
      const dirWord = sequence.direction === "bullish" ? "bullish" : "bearish";
      return {
        type: "choch", action: "WAIT",
        message: `TradeVault APA AI: change of character — ${dirWord} break at ${fmt(pair, sequence.level)}. Structure shifted. Wait for a POI retest and confirmation before considering a limit-order scenario.`,
        priority: 84, cooldownMs: 60_000, timestamp: Date.now(),
      };
    }

    if (sequence.kind === "bos" && canSpeak(state, "bos", 60_000) && state.lastBosKey !== sequence.key) {
      state.lastBosKey = sequence.key;
      markSpoken(state, "bos");
      const dirWord = sequence.direction === "bullish" ? "bullish" : "bearish";
      return {
        type: "bos", action: "HOLD",
        message: `TradeVault APA AI: break of structure — ${dirWord} continuation at ${fmt(pair, sequence.level)}. Watch for a POI retest before considering a limit-order scenario.`,
        priority: 80, cooldownMs: 60_000, timestamp: Date.now(),
      };
    }
  }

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
        type: "sweep_detected", action: "WAIT",
        message: `TradeVault APA AI: liquidity sweep on the ${isHigh ? "highs" : "lows"}. Wait for a reclaim and structure confirmation before considering a limit-order scenario.`,
        priority: 76, cooldownMs: 45_000, timestamp: Date.now(),
      };
    }
  }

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
          type: "zone_touch", action: "WAIT",
          message: `TradeVault APA AI: price is inside the ${zoneType} area at ${fmt(pair, zBottom)} to ${fmt(pair, zTop)}. Wait for price-action confirmation before considering a limit-order scenario.`,
          priority: 66, cooldownMs: 20_000, timestamp: Date.now(),
        };
      }
    }
  }

  if (canSpeak(state, "apa-wait-idle", 180_000) && !activeSetup) {
    markSpoken(state, "apa-wait-idle");
    state.lastApaWaitingAt = Date.now();

    return {
      type: "apa_waiting", action: "WAIT",
      message: `TradeVault APA AI: no confirmed APA setup yet on ${pair}. Still scanning for structure, a POI retest, and confirmation. No valid proposal at this time.`,
      priority: 20, cooldownMs: 180_000, timestamp: Date.now(),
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
      type: "no_setup", action: "WAIT",
      message: `TradeVault APA AI: no valid APA setup right now. ${reason || "Waiting for a clear structure break, POI retest, and confirmation."}`,
      priority: 40, cooldownMs: 30_000, timestamp: Date.now(),
    };
  }

  const dir = signal.direction === "long" ? "buy" : "sell";
  const inst: any = signal.institutional ?? {};
  const pattern = String(inst.pattern ?? "APA");
  const apaStrict = inst.apaStrict === true;
  const m1Confirm = inst.m1Confirmation?.confirmed === true;

  // TradingSignal now supports limit orders only.
  const order = "limit";
  const action: VoiceAction = "PLACE";
  const actionWord = `Review the proposed ${signal.signalLabel.toLowerCase()} level at ${signal.entry}. Do not chase price.`;

  const conf =
    signal.confidence === "HIGH"
      ? "high confidence"
      : signal.confidence === "MEDIUM"
        ? "medium confidence"
        : "low confidence";

  const strictSuffix =
    signal.setupStatus === "provisional"
      ? "This is a provisional, unconfirmed candidate because the full setup filters were not met. Review the chart evidence and risk; no order has been placed."
      : apaStrict && m1Confirm
      ? "Full APA sequence indicated: Invalidation X, BOS, POI retest, and M1 confirmation."
      : "Structure-based APA scenario. Review the supporting chart evidence and uncertainty.";

  return {
    type: "new_setup",
    action,
    message: `TradeVault APA AI: ${signal.setupStatus === "provisional" ? "provisional " : ""}${dir} ${order} ${pattern} scenario on ${signal.pair}, ${conf}. ${actionWord} Stop loss at ${signal.stopLoss}. ${formatSetupTargets(signal)}. ${strictSuffix}`,
    priority: 90,
    cooldownMs: 15_000,
    timestamp: Date.now(),
  };
}