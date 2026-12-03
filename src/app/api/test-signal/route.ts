import { NextResponse } from "next/server";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type AnalysisTimeframe } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const pair = searchParams.get("pair") || "EUR/USD";
    const timeframe = (searchParams.get("timeframe") || "1H") as AnalysisTimeframe;

    const data = await getCandlesWithSource(pair, timeframe, 340);
    const candles = getClosedCandles(data.candles, timeframe).slice(-300);

    if (candles.length < 120) {
      return NextResponse.json({ error: "Insufficient candles" }, { status: 400 });
    }

    const currentPrice = candles[candles.length - 1].close;
    const overlays = computeOverlays(pair, candles);
    const verifiedPrice = await getVerifiedPrice(pair, { 
      price: currentPrice, 
      source: data.source, 
      timeframe, 
      time: candles[candles.length - 1].time 
    });

    const result = buildInstitutionalSignal({
      pair,
      timeframe,
      candles,
      overlays,
      verifiedPrice,
      currentPrice,
      mtf: {
        d1Trend: "neutral",
        h4Zone: null,
        h1Liquidity: [],
        h1Poc: null,
        m5Structure: overlays.structure,
        m5Sweeps: [],
        m5Fvgs: overlays.fvgs,
        h1Structure: overlays.structure, // Added
        h1Zones: overlays.sdZones // Added
      }
    });

    return NextResponse.json({
      pair,
      timeframe,
      currentPrice,
      setup: result.setup,
      reason: result.reason,
      notes: result.notes,
    });
  } catch (error: any) {
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}