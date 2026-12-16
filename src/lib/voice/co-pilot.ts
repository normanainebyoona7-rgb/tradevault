// src/lib/voice/co-pilot.ts
import type { Candle } from "@/lib/data/candles";
import type { Overlays } from "@/lib/overlays";
import type { TradingSignal } from "@/lib/signal";

export type VoiceEventType =
  | "zone_approach"
  | "zone_touch"
  | "sweep_detected"
  | "entry_hit"
  | "tp_hit"
  | "sl_hit"
  | "wait"
  | "new_setup"
  | "no_setup"
  | "idle";

export interface VoiceEvent {
  type: VoiceEventType;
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
  lastPrice: number;
}

export function createVoiceState(): VoiceState {
  return {
    lastSpoken: {},
    lastSetupId: null,
    lastDirection: null,
    lastZoneTouch: 0,
    lastSweepIndex: -1,
    lastPrice: 0,
  };
}

function canSpeak(state: VoiceState, key: string, cooldownMs: number): boolean {
  const last = state.lastSpoken[key] ?? 0;
  return Date.now() - last >= cooldownMs;
}

function markSpoken(state: VoiceState, key: string): void {
  state.lastSpoken[key] = Date.now();
}

export function evaluateVoiceTriggers(params: {
  price: number;
  candles: Candle[];
  overlays: Overlays | null;
  activeSetup: TradingSignal | null;
  state: VoiceState;
  feedFresh: boolean;
  currentTime: number;
}): VoiceEvent | null {
  const { price, candles, overlays, activeSetup, state, feedFresh } = params;

  if (!feedFresh || !Number.isFinite(price) || price <= 0) return null;
  if (!candles || candles.length < 20) return null;

  const last = candles[candles.length - 1];
  const prev = candles[candles.length - 2];
  if (!last || !prev) return null;

  // 1. ACTIVE SETUP EVENTS
  if (activeSetup && activeSetup.entry > 0 && activeSetup.stopLoss > 0) {
    const isLong = activeSetup.direction === "long";
    const setupKey = `${activeSetup.pair}-${activeSetup.direction}-${activeSetup.entry}`;

    if (canSpeak(state, `entry-${setupKey}`, 60_000)) {
      const hitEntry = isLong
        ? price <= activeSetup.entry && price >= activeSetup.stopLoss
        : price >= activeSetup.entry && price <= activeSetup.stopLoss;
      if (hitEntry) {
        markSpoken(state, `entry-${setupKey}`);
        return {
          type: "entry_hit",
          message: `${activeSetup.signalLabel} filled at ${activeSetup.entry}. Stop at ${activeSetup.stopLoss}. First target ${activeSetup.takeProfit1}.`,
          priority: 90,
          cooldownMs: 60_000,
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
        return {
          type: "tp_hit",
          message: `TP1 reached at ${activeSetup.takeProfit1}. Consider moving stop to breakeven.`,
          priority: 85,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

    if (canSpeak(state, `sl-${setupKey}`, 120_000)) {
      const hitSl = isLong ? price <= activeSetup.stopLoss : price >= activeSetup.stopLoss;
      if (hitSl) {
        markSpoken(state, `sl-${setupKey}`);
        return {
          type: "sl_hit",
          message: `Stop loss hit at ${activeSetup.stopLoss}. Setup invalidated. Wait for a new signal.`,
          priority: 95,
          cooldownMs: 120_000,
          timestamp: Date.now(),
        };
      }
    }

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
            message: `Price approaching ${isLong ? "demand" : "supply"} zone. ${activeSetup.signalLabel} at ${activeSetup.entry}. Get ready.`,
            priority: 70,
            cooldownMs: 30_000,
            timestamp: Date.now(),
          };
        }
      }
    }
  }

  // 2. SWEEP DETECTION
  if (overlays && canSpeak(state, "sweep", 45_000)) {
    const sweeps = (overlays as any)?.liquiditySweeps ?? [];
    const recentSweep = sweeps.find(
      (s: any) => typeof s?.index === "number" && s.index >= candles.length - 3,
    );
    if (recentSweep && recentSweep.index !== state.lastSweepIndex) {
      state.lastSweepIndex = recentSweep.index;
      markSpoken(state, "sweep");
      const sweepType = recentSweep.type === "high" ? "high" : "low";
      return {
        type: "sweep_detected",
        message: `Liquidity sweep detected on the ${sweepType}. Watch for displacement and reclaim before entering.`,
        priority: 75,
        cooldownMs: 45_000,
        timestamp: Date.now(),
      };
    }
  }

  // 3. ZONE TOUCH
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
          message: `Price inside ${zoneType} zone at ${zBottom.toFixed(5)} to ${zTop.toFixed(5)}. Watch for rejection or break.`,
          priority: 65,
          cooldownMs: 20_000,
          timestamp: Date.now(),
        };
      }
    }
  }

  // 4. WAIT / IDLE
  if (canSpeak(state, "wait-idle", 120_000) && !activeSetup) {
    const hasZones = ((overlays as any)?.sdZones?.length ?? 0) > 0;
    if (hasZones) {
      markSpoken(state, "wait-idle");
      return {
        type: "wait",
        message: `No active setup. Zones are drawn. Waiting for price to reach a zone and confirm.`,
        priority: 20,
        cooldownMs: 120_000,
        timestamp: Date.now(),
      };
    }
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
      message: `No valid setup. ${reason || "Waiting for better conditions."}`,
      priority: 40,
      cooldownMs: 30_000,
      timestamp: Date.now(),
    };
  }

  const dir = signal.direction === "long" ? "Buy" : "Sell";
  const order = signal.orderType === "market" ? "market" : "limit";
  const conf = signal.confidence === "HIGH" ? "high confidence" : "medium confidence";

  return {
    type: "new_setup",
    message: `${dir} ${order} setup on ${signal.pair}. Entry ${signal.entry}. Stop ${signal.stopLoss}. TP1 ${signal.takeProfit1}. ${conf}.`,
    priority: 80,
    cooldownMs: 15_000,
    timestamp: Date.now(),
  };
}