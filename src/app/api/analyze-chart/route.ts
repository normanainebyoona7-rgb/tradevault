import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type MTFContext, type AnalysisTimeframe } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure } from "@/lib/market-structure";
import { gateSignal, resolveTier } from "@/lib/subscription";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
import AnalysisEvent from "@/lib/models/analysis-event";

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    await dbConnect();
    const cfg = await getGlobalConfig();
    if (!cfg.aiEnabled) return NextResponse.json({ error: "AI disabled", message: cfg.aiDisabledMessage }, { status: 423 });

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const pair = String(body.pair || "EUR/USD");
    const timeframe = "5m";
    const userTier = resolveTier(session as any);

    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }

    // ONLY FETCH H1 (Structure) and M5 (Entry)
    const [h1Data, m5Data] = await Promise.all([
      getCandlesWithSource(pair, "1H", 150),
      getCandlesWithSource(pair, "5m", 200)
    ]);

    const h1Candles = getClosedCandles(h1Data.candles, "1H");
    const m5Candles = getClosedCandles(m5Data.candles, "5m");

    if (h1Candles.length < 50 || m5Candles.length < 50) {
      return NextResponse.json({ error: "Insufficient data" }, { status: 409 });
    }

    const h1Structure = detectMarketStructure(h1Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    const mtf: MTFContext = {
      d1Trend: "neutral", // Deprecated
      h4Zone: null, // Deprecated
      h1Liquidity: h1Overlays.liquidityZones,
      h1Poc: h1Overlays.volumeProfile?.poc || null,
      m5Structure: m5Overlays.structure,
      m5Sweeps: [],
      m5Fvgs: m5Overlays.fvgs,
      h1Structure,
      h1Zones: h1Overlays.sdZones
    };

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, { 
      price: currentPrice, source: m5Data.source, timeframe, time: m5Candles[m5Candles.length - 1].time 
    });

    const result = buildInstitutionalSignal({
      pair, timeframe: timeframe as AnalysisTimeframe, candles: m5Candles,
      overlays: m5Overlays, verifiedPrice, currentPrice, mtf
    });

    if (!result.setup) {
      return NextResponse.json({ status: "neutral", message: result.reason, mtf }, { status: 200 });
    }

    // 🚨 STRICT LIMIT ORDER VALIDATION 🚨
    let finalSetup = result.setup;
    const isLong = finalSetup.direction === "long";
    
    // 1. Force Limit Order
    finalSetup.orderType = "limit";
    finalSetup.signalLabel = isLong ? "BUY LIMIT" : "SELL LIMIT";

    // 2. Force Price to correct side
    if (isLong && finalSetup.entry >= currentPrice) {
        finalSetup.entry = currentPrice - (currentPrice * 0.0005);
    }
    if (!isLong && finalSetup.entry <= currentPrice) {
        finalSetup.entry = currentPrice + (currentPrice * 0.0005);
    }

    const payload = {
      status: "signal",
      analysis: `Signal: ${finalSetup.signalLabel}\nEntry: ${finalSetup.entry}\nSL: ${finalSetup.stopLoss}`,
      mtf,
      signal: {
        direction: finalSetup.direction,
        orderType: finalSetup.orderType,
        signalLabel: finalSetup.signalLabel,
        entryPrice: finalSetup.entry,
        stopLossPrice: finalSetup.stopLoss,
        takeProfit1Price: finalSetup.takeProfit1,
        takeProfit2Price: finalSetup.takeProfit2,
        takeProfit3Price: finalSetup.takeProfit3,
        takeProfit4Price: finalSetup.takeProfit4,
        riskPips: finalSetup.riskPips,
        confidence: finalSetup.confidence,
        confidenceScore: finalSetup.score,
        notes: finalSetup.notes,
        institutional: finalSetup.institutional,
        fvgSignal: finalSetup.fvgSignal,
        fibonacci: finalSetup.fibonacci,
      }
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair, timeframe, direction: finalSetup.direction, tierAtTime: userTier,
      });
    } catch {}

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error.message }, { status: 500 });
  }
}