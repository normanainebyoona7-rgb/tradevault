// src/app/api/analyze-chart/route.ts
// POST /api/analyze-chart
//
// v7 — adds a per-(pair:timeframe:bias) signal lock so the order level does
// not move on re-analyze within the same setup.
//   • lock is stored in memory (per server process)
//   • lock TTL = 15 min
//   • lock is invalidated when bias flips, price crosses SL, or TTL expires
//   • when lock is valid, previousSignal is forwarded to the engine and the
//     locked signal is returned with the same entry/SL/TP1/TP2/TP3
//   • when lock is invalid, the engine recomputes and a new lock is stored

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

// ===== FETCH HELPERS =======================================================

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
// Keyed by pair:timeframe:bias. TTL 15 min. Per server process — fine for a
// single-instance deployment. If you scale horizontally, replace with Redis
// or a DB table; the interface (get/set/clear) stays the same.

const LOCK_TTL_MS = 15 * 60 * 1000;

type LockEntry = {
  lock: PreviousSignalLock;
  createdAt: number;
};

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
  try {
    body = await req.json();
  } catch {
    body = {};
  }

  const pair = String(body?.pair ?? "EUR/USD");
  const timeframe: AnalysisTimeframe = (body?.timeframe ?? "5m") as AnalysisTimeframe;
  const sniperMode: SniperMode = body?.sniperMode === "strict" ? "strict" : "scoring";
  const forceRefresh: boolean = body?.forceRefresh === true;

  // ---- Current TF candles first ----
  const candles = await safeCandles(pair, timeframe, 400);
  if (candles.length < 20) {
    return NextResponse.json(
      {
        status: "neutral",
        message: `Not enough candle data for ${pair} ${timeframe}.`,
        pair,
        timeframe,
      },
      { status: 200 },
    );
  }

  const currentPrice = candles[candles.length - 1].close;

  // ---- Parallel fetch the 3 higher-TF candle arrays + current-TF overlays ----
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
    h4Structure,
    h1Structure,
    m15Structure,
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

  // ---- v7: check the lock for this pair/tf/bias ----
  // We need the bias before we know which lock key to use. Run a fast bias
  // resolve by calling the engine once without a lock, then see if a valid
  // lock already exists for that bias.
  const firstPass = buildInstitutionalSignal({
    pair,
    timeframe,
    candles,
    overlays: overlays ?? ({} as any),
    currentPrice,
    mtf,
    h4Candles,
    h1Candles,
    m15Candles,
    m5Candles,
    m15Overlays: m15Overlays ?? undefined,
    m5Overlays: m5Overlays ?? undefined,
    sniperMode,
    previousSignal: null,
  });

  const bias = (firstPass.setup?.institutional as any)?.bias as "bullish" | "bearish" | undefined;
  if (!bias) {
    // No valid bias at all — return whatever the engine said
    if (!firstPass.setup) {
      return NextResponse.json(
        {
          status: "neutral",
          message: firstPass.reason || "No valid OB setup.",
          notes: firstPass.notes ?? [],
          pair,
          timeframe,
        },
        { status: 200 },
      );
    }
  }

  const existingLock = bias && !forceRefresh ? getLock(pair, timeframe, bias) : null;

  // ---- If a lock exists, run the engine with the lock — it will return the locked signal ----
  const result = existingLock
    ? buildInstitutionalSignal({
        pair,
        timeframe,
        candles,
        overlays: overlays ?? ({} as any),
        currentPrice,
        mtf,
        h4Candles,
        h1Candles,
        m15Candles,
        m5Candles,
        m15Overlays: m15Overlays ?? undefined,
        m5Overlays: m5Overlays ?? undefined,
        sniperMode,
        previousSignal: existingLock,
      })
    : firstPass;

  // ---- If we got a fresh signal (not locked), store the lock ----
  if (result.setup && !(result.setup.institutional as any)?.locked && bias) {
    const s = result.setup;
    const freshLock: PreviousSignalLock = {
      entry: s.entry,
      sl: s.stopLoss,
      tp1: s.takeProfit1,
      tp2: s.takeProfit2,
      tp3: s.takeProfit3,
      direction: s.direction,
      bias,
      tier: String((s.institutional as any)?.entryTier ?? "other"),
      lockedAt: Date.now(),
    };
    setLock(pair, timeframe, freshLock);
  }

  // ---- If price crossed SL on the locked signal, clear the lock so next call recomputes ----
  if (existingLock) {
    if (
      (existingLock.direction === "long" && currentPrice <= existingLock.sl) ||
      (existingLock.direction === "short" && currentPrice >= existingLock.sl)
    ) {
      clearLock(pair, timeframe, existingLock.bias);
    }
  }

  if (!result.setup) {
    return NextResponse.json(
      {
        status: "neutral",
        message: result.reason || "No valid OB setup.",
        notes: result.notes ?? [],
        pair,
        timeframe,
      },
      { status: 200 },
    );
  }

  // ---- Response mapper (same field names the chart reads) ----
  const mapSignal = (s: any) => ({
    setupId: `${pair}-${timeframe}-${s.direction}-${s.timestamp}`,
    pair: s.pair,
    timeframe: s.timeframe,
    timestamp: s.timestamp,
    direction: s.direction,
    orderType: s.orderType,
    signalLabel: s.signalLabel,
    entryPrice: s.entry,
    stopLossPrice: s.stopLoss,
    takeProfit1Price: s.takeProfit1,
    takeProfit2Price: s.takeProfit2,
    takeProfit3Price: s.takeProfit3,
    takeProfit4Price: s.takeProfit4,
    riskPips: s.riskPips,
    rewardPips: s.rewardPips,
    riskReward: s.riskReward,
    confidence: s.confidence,
    confidenceScore: s.score,
    score: s.score,
    notes: s.notes,
    zone: s.zone,
    fibonacci: s.fibonacci,
    institutional: s.institutional,
    setupStatus: s.setupStatus,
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
      locked: !!(result.setup?.institutional as any)?.locked,
      lockedAt: (result.setup?.institutional as any)?.lockedAt ?? null,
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
      pair,
      timeframe,
    },
    { status: 200 },
  );
}