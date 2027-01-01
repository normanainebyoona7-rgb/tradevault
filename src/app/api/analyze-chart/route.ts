// src/app/api/analyze-chart/route.ts
// POST /api/analyze-chart
//
// v19.2.1 — sticky signal lock:
//   · lock stored in memory per (pair:timeframe:bias)
//   · lock TTL 60 min (v19.2's internal isLockStillValid has no age expiry;
//     this TTL is a sanity ceiling to prevent orphaned entries on bias flip)
//   · lock is replayed as previousSignal on next call
//   · lock cleared only on forceRefresh, bias flip, or price crossing SL
//   · candidate identity (kind/price/source/mode) stored in lock for traceability
//   · response.locked reflects whether the returned signal came FROM the lock
//   · response.lockedAt reflects the lock's original lockedAt timestamp

import { NextResponse } from "next/server";
import { getCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import {
  buildInstitutionalSignal,
  type AnalysisTimeframe,
  type MTFContext,
  type SniperMode,
  type PreviousSignalLock,
} from "@/lib/signal";
import { detectMarketStructure } from "@/lib/market-structure";

async function safeCandles(pair: string, tf: string, limit: number) {
  try {
    const candles = await getCandles(pair, tf as any, limit);
    return Array.isArray(candles) ? candles : [];
  } catch {
    return [];
  }
}

async function safeOverlays(pair: string, candles: any[]) {
  try {
    if (!candles || candles.length < 20) return null;
    return computeOverlays(pair, candles);
  } catch {
    return null;
  }
}

// ===== SIGNAL LOCK CACHE ==================================================
const LOCK_TTL_MS = 60 * 60 * 1000;

type LockEntry = { lock: PreviousSignalLock; createdAt: number };

const lockStore: Map<string, LockEntry> = (globalThis as any).__signalLocks ?? new Map();
(globalThis as any).__signalLocks = lockStore;

function lockKey(pair: string, timeframe: string, bias: "bullish" | "bearish"): string {
  return `${pair}:${timeframe}:${bias}`;
}

function getLock(pair: string, timeframe: string, bias: "bullish" | "bearish"): PreviousSignalLock | null {
  const key = lockKey(pair, timeframe, bias);
  const entry = lockStore.get(key);
  if (!entry) return null;
  if (Date.now() - entry.createdAt > LOCK_TTL_MS) {
    lockStore.delete(key);
    return null;
  }
  return entry.lock;
}

function setLock(pair: string, timeframe: string, lock: PreviousSignalLock): void {
  const key = lockKey(pair, timeframe, lock.bias);
  lockStore.set(key, { lock, createdAt: Date.now() });
}

function clearLock(pair: string, timeframe: string, bias: "bullish" | "bearish"): void {
  lockStore.delete(lockKey(pair, timeframe, bias));
}

// ===== HANDLER =============================================================

export async function POST(req: Request) {
  let body: any = {};
  try { body = await req.json(); } catch { body = {}; }

  const pair = String(body?.pair ?? "EUR/USD");
  const timeframe: AnalysisTimeframe = (body?.timeframe ?? "5m") as AnalysisTimeframe;
  const sniperMode: SniperMode = body?.sniperMode === "strict" ? "strict" : "scoring";
  const forceRefresh: boolean = body?.forceRefresh === true;

  const candles = await safeCandles(pair, timeframe, 400);
  if (candles.length < 20) {
    return NextResponse.json(
      { status: "neutral", message: `Not enough candle data for ${pair} ${timeframe}.`, pair, timeframe },
      { status: 200 },
    );
  }

  const currentPrice = candles[candles.length - 1].close;

  const [h1Candles, m15Candles, h4Candles, overlays] = await Promise.all([
    safeCandles(pair, "1H", 300),
    safeCandles(pair, "15m", 200),
    safeCandles(pair, "4H", 200),
    safeOverlays(pair, candles),
  ]);

  const m5Candles = candles;
  const m5Overlays = overlays;
  const m15Overlays = m15Candles.length >= 20 ? await safeOverlays(pair, m15Candles) : null;

  const h1Structure = h1Candles.length >= 20 ? detectMarketStructure(h1Candles) : undefined;
  const m15Structure = m15Candles.length >= 20 ? detectMarketStructure(m15Candles) : undefined;
  const h4Structure = h4Candles.length >= 20 ? detectMarketStructure(h4Candles) : undefined;

  const mtf: MTFContext = {
    h4Structure, h1Structure, m15Structure,
    m15StructureFull: m15Structure,
    m15Zones: m15Overlays?.sdZones ?? [],
    fvgs: m15Overlays?.fvgs ?? overlays?.fvgs ?? [],
    orderBlocks: m15Overlays?.orderBlocks ?? overlays?.orderBlocks ?? [],
    liquiditySweeps: m15Overlays?.liquiditySweeps ?? overlays?.liquiditySweeps ?? [],
    m15PremiumDiscount: m15Overlays?.premiumDiscount ?? undefined,
    m15VolumeProfile: m15Overlays?.volumeProfile ?? undefined,
    m15SMCZones: (m15Overlays as any)?.smcSupplyDemand ?? [],
    m15LiquidityZones: (m15Overlays as any)?.liquidityZones ?? [],
  };

  // ---- First pass: no lock, to resolve bias + a fallback signal ----
  const firstPass = buildInstitutionalSignal({
    pair, timeframe, candles,
    overlays: overlays ?? ({} as any),
    currentPrice, mtf,
    h4Candles, h1Candles, m15Candles, m5Candles,
    m15Overlays: m15Overlays ?? undefined,
    m5Overlays: m5Overlays ?? undefined,
    sniperMode,
    previousSignal: null,
  });

  const bias = (firstPass.setup?.institutional as any)?.bias as "bullish" | "bearish" | undefined;

  if (!firstPass.setup && !bias) {
    return NextResponse.json(
      { status: "neutral", message: firstPass.reason || "No valid OB setup.", notes: firstPass.notes ?? [], pair, timeframe },
      { status: 200 },
    );
  }

  // ---- Look up existing lock (unless forceRefresh) ----
  const existingLock = bias && !forceRefresh ? getLock(pair, timeframe, bias) : null;

  // ---- Second pass with lock (if any) — engine returns locked signal ----
  const result = existingLock
    ? buildInstitutionalSignal({
        pair, timeframe, candles,
        overlays: overlays ?? ({} as any),
        currentPrice, mtf,
        h4Candles, h1Candles, m15Candles, m5Candles,
        m15Overlays: m15Overlays ?? undefined,
        m5Overlays: m5Overlays ?? undefined,
        sniperMode,
        previousSignal: existingLock,
      })
    : firstPass;

  // ---- Detect whether the returned signal came FROM the lock ----
  const inst: any = result.setup?.institutional ?? {};
  const isFromLock = !!(inst.lock || inst.locked === true || inst.sticky === true);

  // ---- Store a fresh lock ONLY when the signal was NOT from the lock ----
  if (result.setup && !isFromLock && bias) {
    const s = result.setup;
    const freshLock: PreviousSignalLock = {
      entry: s.entry,
      sl: s.stopLoss,
      tp1: s.takeProfit1,
      tp2: s.takeProfit2,
      tp3: s.takeProfit3,
      direction: s.direction,
      bias,
      tier: String(inst.candidateKind ?? inst.entryTier ?? "other"),
      lockedAt: Date.now(),
      candidateKind: inst.candidateKind,
      candidatePrice: inst.candidateLevel ?? inst.candidatePrice,
      candidateSource: inst.candidateSource,
      pickMode: inst.pickMode,
    };
    setLock(pair, timeframe, freshLock);
  }

  // ---- If price crossed SL on the locked signal, clear the lock ----
  if (existingLock) {
    const slHit =
      (existingLock.direction === "long" && currentPrice <= existingLock.sl) ||
      (existingLock.direction === "short" && currentPrice >= existingLock.sl);
    if (slHit) {
      clearLock(pair, timeframe, existingLock.bias);
      console.warn(`[analyze-chart] lock cleared — price ${currentPrice} crossed SL ${existingLock.sl} (${existingLock.direction})`);
    }
  }

  if (!result.setup) {
    return NextResponse.json(
      { status: "neutral", message: result.reason || "No valid OB setup.", notes: result.notes ?? [], pair, timeframe },
      { status: 200 },
    );
  }

  const mapSignal = (s: any) => ({
    setupId: `${pair}-${timeframe}-${s.direction}-${s.timestamp}`,
    pair: s.pair, timeframe: s.timeframe, timestamp: s.timestamp,
    direction: s.direction, orderType: s.orderType, signalLabel: s.signalLabel,
    entryPrice: s.entry, stopLossPrice: s.stopLoss,
    takeProfit1Price: s.takeProfit1, takeProfit2Price: s.takeProfit2,
    takeProfit3Price: s.takeProfit3, takeProfit4Price: s.takeProfit4,
    riskPips: s.riskPips, rewardPips: s.rewardPips, riskReward: s.riskReward,
    confidence: s.confidence, confidenceScore: s.score, score: s.score,
    notes: s.notes, zone: s.zone, fibonacci: s.fibonacci,
    institutional: s.institutional, setupStatus: s.setupStatus,
  });

  const allSetups: any[] = Array.isArray((result as any).setups) ? (result as any).setups : [result.setup];
  const mappedSignals = allSetups.map(mapSignal);

  const buySetup = (result as any).demandSignal ?? allSetups.find((s) => s.direction === "long");
  const sellSetup = (result as any).supplySignal ?? allSetups.find((s) => s.direction === "short");
  const primaryMapped = (buySetup ? mapSignal(buySetup) : null) ?? mappedSignals[0];

  return NextResponse.json(
    {
      status: "signal",
      message: result.reason,
      signal: primaryMapped,
      signals: mappedSignals,
      demandSignal: buySetup ? mapSignal(buySetup) : null,
      supplySignal: sellSetup ? mapSignal(sellSetup) : null,
      locked: isFromLock,
      lockedAt: isFromLock ? (inst.lock?.lockedAt ?? inst.lockedAt ?? null) : null,
      mtf: {
        m15Zones: mtf.m15Zones,
        m15PremiumDiscount: mtf.m15PremiumDiscount,
        m15VolumeProfile: mtf.m15VolumeProfile,
        m15SMCZones: mtf.m15SMCZones,
        m15LiquidityZones: mtf.m15LiquidityZones,
        fvgs: mtf.fvgs,
        orderBlocks: mtf.orderBlocks,
        liquiditySweeps: mtf.liquiditySweeps,
        h1Structure: mtf.h1Structure,
        h4Structure: mtf.h4Structure,
        h1Trend: (mtf.h1Structure as any)?.trend ?? "neutral",
        h4Trend: (mtf.h4Structure as any)?.trend ?? "neutral",
        m15Trend: (mtf.m15Structure as any)?.trend ?? "neutral",
      },
      pair, timeframe,
    },
    { status: 200 },
  );
}