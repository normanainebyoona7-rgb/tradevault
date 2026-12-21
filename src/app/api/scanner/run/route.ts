// src/app/api/scanner/run/route.ts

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
          const [h4Data, m15Data, m5Data, scanData] = await Promise.all([
            getCandlesWithSource(pair, "4H", 200),
            getCandlesWithSource(pair, "15m", 300),
            getCandlesWithSource(pair, "5m", 300),
            getCandlesWithSource(pair, timeframe, 300),
          ]);

          const h4 = getClosedCandles(h4Data.candles ?? [], "4H").slice(-200);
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
            h4.length >= 20
              ? detectMarketStructure(h4)
              : { trend: "neutral" };

          const m15Structure =
            m15.length >= 20 ? detectMarketStructure(m15) : undefined;

          const overlays = computeOverlays(pair, candles);
          const m15Overlays =
            m15.length >= 20 ? computeOverlays(pair, m15) : undefined;

          // compute m5Overlays for consistency but not passed to the signal input
          // (m5 candles are only used as "m5" source; the entry timeframe candles
          //  are the "candles" passed below)
          void (m5.length >= 20 ? computeOverlays(pair, m5) : undefined);

          const mtf: MTFContext = {
            h4Structure,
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
            m15Candles: m15,
            m15Overlays,
            // >>> FIX: removed `m5Candles: m5` and `m5Overlays` — not fields
            // on InstitutionalSignalInput. `candles` + `overlays` ARE the
            // entry-timeframe (M5 when timeframe=5m) data.
            // <<<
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

          console.error(
            `[scanner] failed ${pair} ${timeframe}:`,
            err,
          );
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
      error instanceof Error
        ? error.message
        : "Scanner failed";

    console.error("[scanner] fatal:", error);

    return NextResponse.json(
      {
        ok: false,
        error: message,
      },
      { status: 500 },
    );
  }
}