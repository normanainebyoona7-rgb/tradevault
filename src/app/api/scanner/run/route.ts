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
          const [
            d1Data,
            h4Data,
            h1Data,
            m15Data,
            scanData,
          ] = await Promise.all([
            getCandlesWithSource(pair, "1D", 200),
            getCandlesWithSource(pair, "4H", 200),
            getCandlesWithSource(pair, "1H", 200),
            getCandlesWithSource(pair, "15m", 200),
            getCandlesWithSource(pair, timeframe, 300),
          ]);

          const d1 = getClosedCandles(d1Data.candles ?? [], "1D").slice(-200);
          const h4 = getClosedCandles(h4Data.candles ?? [], "4H").slice(-200);
          const h1 = getClosedCandles(h1Data.candles ?? [], "1H").slice(-200);
          const m15 = getClosedCandles(m15Data.candles ?? [], "15m").slice(-200);
          const candles = getClosedCandles(
            scanData.candles ?? [],
            timeframe,
          ).slice(-300);

          if (candles.length < 20) {
            skipped++;
            continue;
          }

          const d1Structure =
            d1.length >= 20
              ? detectMarketStructure(d1)
              : { trend: "neutral" };

          const h4Structure =
            h4.length >= 20
              ? detectMarketStructure(h4)
              : { trend: "neutral" };

          const h1Structure =
            h1.length >= 20
              ? detectMarketStructure(h1)
              : { trend: "neutral" };

          const m15Structure =
            m15.length >= 20
              ? detectMarketStructure(m15)
              : undefined;

          const overlays = computeOverlays(pair, candles);
          const m15Overlays =
            m15.length >= 20 ? computeOverlays(pair, m15) : undefined;
          const h1Overlays =
            h1.length >= 20 ? computeOverlays(pair, h1) : undefined;

          const mtf: MTFContext = {
            d1Structure,
            h4Structure,
            h1Structure,
            m15Structure,
            h1Zones: h1Overlays?.sdZones ?? [],
            h1OrderBlocks: h1Overlays?.orderBlocks ?? [],
            h1Fvgs: h1Overlays?.fvgs ?? [],
            h1LiquidityZones: h1Overlays?.liquidityZones ?? [],
            m15Zones: m15Overlays?.sdZones ?? [],
            m15OrderBlocks: m15Overlays?.orderBlocks ?? [],
            m15Fvgs: m15Overlays?.fvgs ?? [],
            m15LiquidityZones: m15Overlays?.liquidityZones ?? [],
            fvgs: overlays.fvgs,
            orderBlocks: overlays.orderBlocks,
            liquiditySweeps: overlays.liquiditySweeps,
          };

          const currentPrice = candles[candles.length - 1].close;

          const result = buildInstitutionalSignal({
            pair,
            timeframe,
            candles,
            currentPrice,
            overlays,
            mtf,
            d1Candles: d1,
            h4Candles: h4,
            h1Candles: h1,
            m15Candles: m15,
            m15Overlays,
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