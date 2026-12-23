// src/app/api/analyze-chart/route.ts
// POST /api/analyze-chart
// - timeframe from body, default "15m"
// - fetches 4H / 1H / 30m / 15m / 5m and builds MTF context
// - runs LuxAlgo SMC detection on the selected timeframe
// - calls buildInstitutionalSignal (which uses detectSmc for OB zones)
// - returns BOTH the BUY LIMIT and the SELL LIMIT setups
// - prices passed through verbatim — no rounding, no reformatting
// - full SMC result included in response.mtf.smc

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
import { detectSmc } from "@/lib/smc-luxalgo";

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

  // ---- Fetch MTF context (parallel) ----
  const [h4Candles, h1Candles, m30Candles, m15Candles, m5Candles] =
    await Promise.all([
      safeCandles(pair, "4H", 200),
      safeCandles(pair, "1H", 300),
      safeCandles(pair, "30m", 300),
      safeCandles(pair, "15m", 400),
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

  // ---- LuxAlgo SMC detection on the selected timeframe ----
  // Produces:
  //   - all active (unmitigated) order blocks on the selected timeframe
  //   - all structure breaks (BOS / CHoCH)
  //   - internal (size=5) and swing (size=50) trend bias
  const smc = detectSmc(candles, {
    internalLength: 5,
    swingLength: 50,
    atrPeriod: 200,
    atrMultiplier: 2.0,
    mitigation: "highlow",
  });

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
        message: result.reason || "No valid OB setup.",
        notes: result.notes ?? [],
        pair,
        timeframe,
        smc: {
          orderBlocks: smc.orderBlocks,
          breaks: smc.breaks,
          internalTrend: smc.internalTrend,
          swingTrend: smc.swingTrend,
        },
      },
      { status: 200 },
    );
  }

  // ---- Map a TradingSignal to the wire shape LiveChart.tsx expects ----
  // Prices are copied VERBATIM — no rounding, no reformatting. Whatever
  // signal.ts computed is what the chart will show and what MT5 will
  // receive if the order is sent through the broker.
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

  // ---- Collect ALL setups returned by signal.ts ----
  const allSetups: any[] = Array.isArray((result as any).setups)
    ? (result as any).setups
    : [result.setup];

  const mappedSignals = allSetups.map(mapSignal);

  // Primary = demand (buy limit) if present, else whatever came first
  const buySetup =
    (result as any).demandSignal ??
    allSetups.find((s) => s.direction === "long");
  const sellSetup =
    (result as any).supplySignal ??
    allSetups.find((s) => s.direction === "short");

  const primaryMapped =
    (buySetup ? mapSignal(buySetup) : null) ?? mappedSignals[0];

  // ---- Return full response with BOTH orders + full SMC ----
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
        m15Structure: mtf.m15Structure,
        m15StructureFull: mtf.m15StructureFull,
        h1Structure: mtf.h1Structure,
        h4Structure: mtf.h4Structure,
        m30Structure: mtf.m30Structure,
      },
      // Full LuxAlgo SMC result — all active order blocks + structure breaks
      // + trend bias. The chart can now draw the complete SMC picture.
      smc: {
        orderBlocks: smc.orderBlocks,
        breaks: smc.breaks,
        internalTrend: smc.internalTrend,
        swingTrend: smc.swingTrend,
      },
      pair,
      timeframe,
      autoSave,
    },
    { status: 200 },
  );
}