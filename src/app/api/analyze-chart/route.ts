// src/app/api/analyze-chart/route.ts
// POST /api/analyze-chart
// - timeframe from body, default "15m"
// - fetches 4H / 1H / 30m / 15m / 5m for adaptive SL + 5m trigger
// - calls buildInstitutionalSignal, shapes the response for LiveChart.tsx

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

const VALID_TFS: AnalysisTimeframe[] = [
  "1m",
  "5m",
  "15m",
  "30m",
  "1H",
  "4H",
  "1D",
];

function normalizeTimeframe(tf: unknown): AnalysisTimeframe {
  const s = String(tf ?? "").trim();
  if ((VALID_TFS as string[]).includes(s)) return s as AnalysisTimeframe;
  const lower = s.toLowerCase();
  const map: Record<string, AnalysisTimeframe> = {
    "1m": "1m",
    "5m": "5m",
    "15m": "15m",
    "30m": "30m",
    "1h": "1H",
    "4h": "4H",
    "1d": "1D",
  };
  return map[lower] ?? "15m";
}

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
  const timeframe = normalizeTimeframe(body?.timeframe);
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

  // Adaptive SL needs M15 + M30 + H1; trigger needs M5; bias needs 4H
  const [h4Candles, h1Candles, m30Candles, m15Candles, m5Candles] =
    await Promise.all([
      safeCandles(pair, "4H", 200),
      safeCandles(pair, "1H", 300),
      safeCandles(pair, "30m", 300),
      safeCandles(pair, "15m", 300),
      safeCandles(pair, "5m", 300),
    ]);

  const m15Overlays =
    m15Candles.length >= 20 ? await safeOverlays(pair, m15Candles) : null;
  const m5Overlays =
    m5Candles.length >= 20 ? await safeOverlays(pair, m5Candles) : null;

  const h4Structure =
    h4Candles.length >= 20 ? detectMarketStructure(h4Candles) : undefined;
  const h1Structure =
    h1Candles.length >= 20 ? detectMarketStructure(h1Candles) : undefined;
  const m30Structure =
    m30Candles.length >= 20 ? detectMarketStructure(m30Candles) : undefined;
  const m15Structure =
    m15Candles.length >= 20 ? detectMarketStructure(m15Candles) : undefined;

  const mtf: MTFContext = {
    h4Structure,
    h1Structure,
    m30Structure,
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
    m30Candles,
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
        message: result.reason || "No valid APA setup.",
        notes: result.notes ?? [],
        pair,
        timeframe,
      },
      { status: 200 },
    );
  }

  const setup = result.setup;

  const signal = {
    setupId: `${pair}-${timeframe}-${setup.timestamp}`,
    pair: setup.pair,
    timeframe: setup.timeframe,
    timestamp: setup.timestamp,
    direction: setup.direction,
    orderType: setup.orderType,
    signalLabel: setup.signalLabel,
    entryPrice: setup.entry,
    stopLossPrice: setup.stopLoss,
    takeProfit1Price: setup.takeProfit1,
    takeProfit2Price: setup.takeProfit2,
    takeProfit3Price: setup.takeProfit3,
    takeProfit4Price: setup.takeProfit4,
    riskPips: setup.riskPips,
    rewardPips: setup.rewardPips,
    riskReward: setup.riskReward,
    confidence: setup.confidence,
    confidenceScore: setup.score,
    score: setup.score,
    notes: setup.notes,
    zone: setup.zone,
    fibonacci: setup.fibonacci,
    institutional: setup.institutional,
    setupStatus: setup.setupStatus,
  };

  return NextResponse.json(
    {
      status: "signal",
      message: result.reason,
      signal,
      signals: [signal],
      mtf: {
        m15Zones: mtf.m15Zones,
        m15PremiumDiscount: mtf.m15PremiumDiscount,
        m15VolumeProfile: mtf.m15VolumeProfile,
        m15SMCZones: mtf.m15SMCZones,
        m15LiquidityZones: mtf.m15LiquidityZones,
      },
      pair,
      timeframe,
      autoSave,
    },
    { status: 200 },
  );
}