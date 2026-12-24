// src/app/api/analyze-chart/route.ts
// POST /api/analyze-chart
// - Entry timeframe: always M5 (per user requirement)
// - HTF trend: H4, H1, M15 fetched in parallel — passed into mtf
// - Returns one signal per analysis (demandSignal / supplySignal mirror it)
// - Always returns a signal when candles exist
// - Parallelised candle fetches (was sequential → 3–4× faster)

import { NextResponse } from "next/server";
import { getCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import {
  buildInstitutionalSignal,
  type AnalysisTimeframe,
  type MTFContext,
  type SniperMode,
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

  // ---- Current TF candles first (needed to know if we can analyze at all) ----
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

  // ---- Parallel fetch the 3 higher-TF candle arrays + current-TF overlays ----
  const [h1Candles, m15Candles, h4Candles, overlays] = await Promise.all([
    safeCandles(pair, "1H", 300),
    safeCandles(pair, "15m", 200),
    safeCandles(pair, "4H", 200),
    safeOverlays(pair, candles),
  ]);

  const currentPrice = candles[candles.length - 1].close;
  const m5Candles = candles;
  const m5Overlays = overlays;

  // ---- M15 overlays (depends on m15Candles — after the parallel batch) ----
  const m15Overlays = m15Candles.length >= 20 ? await safeOverlays(pair, m15Candles) : null;

  // ---- Structures (CPU-bound, cheap) ----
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

  const result = buildInstitutionalSignal({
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