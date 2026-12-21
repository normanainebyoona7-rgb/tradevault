// src/app/api/scanner/run/route.ts
// Scans all pairs across 5m / 15m / 1H using the adaptive SL engine
// Fetches 4H / 1H / 30m / 15m / 5m per pair so adaptive SL works in scanner too

import { NextResponse } from "next/server";
import {
  getCandlesWithSource,
  getClosedCandles,
} from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { detectMarketStructure } from "@/lib/market-structure";
import {
  buildInstitutionalSignal,
  type AnalysisTimeframe,
  type MTFContext,
  type TradingSignal,
} from "@/lib/signal";
import { getGlobalConfig } from "@/lib/models/config";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SCAN_PAIRS = [
  "EUR/USD",
  "GBP/USD",
  "USD/JPY",
  "AUD/USD",
  "USD/CAD",
  "USD/CHF",
  "NZD/USD",
  "XAU/USD",
];

const SCAN_TIMEFRAMES: AnalysisTimeframe[] = ["5m", "15m", "1H"];

export async function GET() {
  try {
    const cfg = await getGlobalConfig();

    if (!cfg.aiEnabled) {
      return NextResponse.json({
        ok: true,
        skipped: "ai-disabled",
      });
    }

    let scanned = 0;
    let successful = 0;
    let skipped = 0;

    const results: Array<{
      pair: string;
      timeframe: AnalysisTimeframe;
      analysis: TradingSignal | null;
      reason: string;
      notes: string[];
    }> = [];

    for (const pair of SCAN_PAIRS) {
      for (const timeframe of SCAN_TIMEFRAMES) {
        scanned++;

        try {
          const [h4Data, h1Data, m30Data, m15Data, m5Data, scanData] =
            await Promise.all([
              getCandlesWithSource(pair, "4H", 200),
              getCandlesWithSource(pair, "1H", 300),
              getCandlesWithSource(pair, "30m", 300),
              getCandlesWithSource(pair, "15m", 300),
              getCandlesWithSource(pair, "5m", 300),
              getCandlesWithSource(pair, timeframe, 300),
            ]);

          const h4 = getClosedCandles(h4Data.candles ?? [], "4H").slice(-200);
          const h1 = getClosedCandles(h1Data.candles ?? [], "1H").slice(-300);
          const m30 = getClosedCandles(m30Data.candles ?? [], "30m").slice(-300);
          const m15 = getClosedCandles(m15Data.candles ?? [], "15m").slice(-300);
          const m5 = getClosedCandles(m5Data.candles ?? [], "5m").slice(-300);
          const candles = getClosedCandles(
            scanData.candles ?? [],
            timeframe,
          ).slice(-300);

          if (candles.length < 20) {
            skipped++;
            continue;
          }

          const h4Structure =
            h4.length >= 20 ? detectMarketStructure(h4) : { trend: "neutral" };
          const h1Structure =
            h1.length >= 20 ? detectMarketStructure(h1) : undefined;
          const m30Structure =
            m30.length >= 20 ? detectMarketStructure(m30) : undefined;
          const m15Structure =
            m15.length >= 20 ? detectMarketStructure(m15) : undefined;

          const overlays = computeOverlays(pair, candles);
          const m15Overlays =
            m15.length >= 20 ? computeOverlays(pair, m15) : undefined;
          const m5Overlays =
            m5.length >= 20 ? computeOverlays(pair, m5) : undefined;

          const mtf: MTFContext = {
            h4Structure,
            h1Structure,
            m30Structure,
            m15Structure,
            m15StructureFull: m15Structure,
            m15Zones: m15Overlays?.sdZones ?? [],
            fvgs: m15Overlays?.fvgs ?? overlays.fvgs ?? [],
            orderBlocks:
              m15Overlays?.orderBlocks ?? overlays.orderBlocks ?? [],
            liquiditySweeps:
              m15Overlays?.liquiditySweeps ?? overlays.liquiditySweeps ?? [],
            m15PremiumDiscount: m15Overlays?.premiumDiscount ?? undefined,
            m15VolumeProfile: m15Overlays?.volumeProfile ?? undefined,
            m15SMCZones: (m15Overlays as any)?.smcSupplyDemand ?? [],
            m15LiquidityZones: (m15Overlays as any)?.liquidityZones ?? [],
          };

          const currentPrice = candles[candles.length - 1].close;

          const result = buildInstitutionalSignal({
            pair,
            timeframe,
            candles,
            currentPrice,
            overlays,
            mtf,
            h4Candles: h4,
            h1Candles: h1,
            m30Candles: m30,
            m15Candles: m15,
            m5Candles: m5,
            m15Overlays,
            m5Overlays,
          });

          results.push({
            pair,
            timeframe,
            analysis: result.setup,
            reason: result.reason,
            notes: result.notes,
          });

          successful++;
        } catch (err) {
          skipped++;
          console.error(`[scanner] failed ${pair} ${timeframe}:`, err);
        }
      }
    }

    return NextResponse.json({
      ok: true,
      scanned,
      successful,
      skipped,
      results,
      at: Date.now(),
    });
  } catch (error: unknown) {
    const message =
      error instanceof Error ? error.message : "Scanner failed";
    console.error("[scanner] fatal:", error);
    return NextResponse.json(
      { ok: false, error: message },
      { status: 500 },
    );
  }
}