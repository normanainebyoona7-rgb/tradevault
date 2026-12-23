// src/app/api/analyze-chart/route.ts
// POST /api/analyze-chart
// - Entry timeframe: always M5 (per user requirement)
// - HTF trend: H1 always fetched and passed into mtf.h1Structure
// - Returns BOTH BUY LIMIT and SELL LIMIT setups
// - Always returns a signal when candles exist

import { NextResponse } from "next/server";
import type { Candle } from "@/lib/data/candles";
import { getCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import {
  buildInstitutionalSignal,
  type AnalysisTimeframe,
  type MTFContext,
  type SniperMode,
} from "@/lib/signal";
import { detectMarketStructure } from "@/lib/market-structure";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function safeCandles(
  pair: string,
  tf: AnalysisTimeframe,
  limit = 400,
): Promise<Candle[]> {
  try {
    const c = await getCandles(pair, tf, limit);
    return Array.isArray(c) ? c : [];
  } catch {
    return [];
  }
}

async function safeOverlays(pair: string, candles: Candle[]) {
  try {
    return computeOverlays(pair, candles);
  } catch {
    return null as any;
  }
}

export async function POST(request: Request) {
  let body: any = {};
  try {
    body = await request.json();
  } catch {
    body = {};
  }

  const pair = String(body?.pair ?? "EUR/USD");
  // ENTRY TIMEFRAME IS ALWAYS M5
  const timeframe: AnalysisTimeframe = "5m";
  const autoSave = Boolean(body?.autoSave);
  const sniperMode: SniperMode =
    body?.sniperMode === "strict" ? "strict" : "scoring";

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

  const overlays = await safeOverlays(pair, candles);
  const currentPrice = candles[candles.length - 1].close;

  // HTF trend context — H1 is the primary trend filter
  const h1Candles = await safeCandles(pair, "1H", 300);
  const m15Candles = await safeCandles(pair, "15m", 200);
  const m5Candles = candles;
  const h4Candles = await safeCandles(pair, "4H", 200);

  const m15Overlays =
    m15Candles.length >= 20 ? await safeOverlays(pair, m15Candles) : null;
  const m5Overlays = overlays;

  const h1Structure =
    h1Candles.length >= 20 ? detectMarketStructure(h1Candles) : undefined;
  const m15Structure =
    m15Candles.length >= 20 ? detectMarketStructure(m15Candles) : undefined;
  const h4Structure =
    h4Candles.length >= 20 ? detectMarketStructure(h4Candles) : undefined;

  const mtf: MTFContext = {
    h4Structure,
    h1Structure,
    m15Structure,
    m15StructureFull: m15Structure,
    m15Zones: m15Overlays?.sdZones ?? [],
    fvgs: m15Overlays?.fvgs ?? overlays?.fvgs ?? [],
    orderBlocks: m15Overlays?.orderBlocks ?? overlays?.orderBlocks ?? [],
    liquiditySweeps:
      m15Overlays?.liquiditySweeps ?? overlays?.liquiditySweeps ?? [],
    m15PremiumDiscount: m15Overlays?.premiumDiscount ?? undefined,
    m15VolumeProfile: m15Overlays?.volumeProfile ?? undefined,
    m15SMCZones: (m15Overlays as any)?.smcSupplyDemand ?? [],
    m15LiquidityZones: (m15Overlays as any)?.liquidityZones ?? [],
  };

  const result = buildInstitutionalSignal({
    pair,
    timeframe,
    candles,
    overlays,
    currentPrice,
    mtf,
    h4Candles,
    h1Candles,
    m15Candles,
    m5Candles,
    m15Overlays: m15Overlays ?? undefined,
    m5Overlays: m5Overlays ?? undefined,
    sniperMode,
  });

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

  const allSetups: any[] = Array.isArray((result as any).setups)
    ? (result as any).setups
    : [result.setup];

  const mappedSignals = allSetups.map(mapSignal);

  const buySetup =
    (result as any).demandSignal ??
    allSetups.find((s) => s.direction === "long");
  const sellSetup =
    (result as any).supplySignal ??
    allSetups.find((s) => s.direction === "short");

  const primaryMapped =
    (buySetup ? mapSignal(buySetup) : null) ?? mappedSignals[0];

  return NextResponse.json(
    {
      status: "signal",
      message: result.reason,
      signal: primaryMapped,
      signals: mappedSignals,
      demandSignal: buySetup ? mapSignal(buySetup) : null,
      supplySignal: sellSetup ? mapSignal(sellSetup) : null,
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
      },
      pair,
      timeframe,
      autoSave,
    },
    { status: 200 },
  );
}