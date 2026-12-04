import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type MTFContext, type AnalysisTimeframe } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure, detectLiquiditySweeps } from "@/lib/market-structure";
import { gateSignal, resolveTier } from "@/lib/subscription";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
import AnalysisEvent from "@/lib/models/analysis-event";

function calcATR(candles: any[], period = 14): number {
  if (candles.length < 2) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    const candle = sample[i];
    const previous = sample[i - 1];
    total += Math.max(candle.high - candle.low, Math.abs(candle.high - previous.close), Math.abs(candle.low - previous.close));
  }
  return total / Math.max(1, sample.length - 1);
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    await dbConnect();
    const cfg = await getGlobalConfig();
    if (!cfg.aiEnabled) {
      return NextResponse.json({ error: "AI disabled", message: cfg.aiDisabledMessage }, { status: 423 });
    }

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const pair = String(body.pair || "EUR/USD");
    const timeframe = "5m";
    const userTier = resolveTier(session as any);

    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }

    const [d1Data, h4Data, h1Data, m5Data] = await Promise.all([
      getCandlesWithSource(pair, "1D", 100),
      getCandlesWithSource(pair, "4H", 100),
      getCandlesWithSource(pair, "1H", 150),
      getCandlesWithSource(pair, "5m", 200),
    ]);

    const d1Candles = getClosedCandles(d1Data.candles, "1D");
    const h4Candles = getClosedCandles(h4Data.candles, "4H");
    const h1Candles = getClosedCandles(h1Data.candles, "1H");
    const m5Candles = getClosedCandles(m5Data.candles, "5m");

    if (
      d1Candles.length < 20 ||
      h4Candles.length < 20 ||
      h1Candles.length < 20 ||
      m5Candles.length < 50
    ) {
      return NextResponse.json({ error: "Insufficient data across timeframes" }, { status: 409 });
    }

    const d1Structure = detectMarketStructure(d1Candles);
    const h1Structure = detectMarketStructure(h1Candles);

    const h4Overlays = computeOverlays(pair, h4Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    // Pick best H4 Supply/Demand zone aligned with D1 bias
    let bestH4Zone = null;
    const h4Zones: any[] = (h4Overlays as any).sdZones ?? (h4Overlays as any).zones ?? [];
    if (h4Zones.length > 0) {
      const currentPrice = m5Candles[m5Candles.length - 1].close;
      const preferredType =
        d1Structure.trend === "bullish" ? "demand" :
        d1Structure.trend === "bearish" ? "supply" :
        null;

      const candidates = preferredType
        ? h4Zones.filter((z: any) => z.type === preferredType)
        : h4Zones;

      const chosenPool = candidates.length > 0 ? candidates : h4Zones;

      bestH4Zone = chosenPool
        .map((z: any) => ({ ...z, distance: Math.abs(currentPrice - (z.top + z.bottom) / 2) }))
        .sort((a: any, b: any) => a.distance - b.distance)[0];
    }

    // ✅ Read h1 zones from whichever field name the overlays module uses
    const h1Zones: any[] =
      (h1Overlays as any).sdZones ??
      (h1Overlays as any).zones ??
      (h1Overlays as any).supplyDemandZones ??
      [];

    const mtf: MTFContext = {
      d1Trend: d1Structure.trend,
      h4Zone: bestH4Zone,
      h1Liquidity: (h1Overlays as any).liquidityZones ?? [],
      h1Poc: (h1Overlays as any).volumeProfile?.poc ?? null,
      m5Structure: (m5Overlays as any).structure ?? detectMarketStructure(m5Candles),
      m5Sweeps: detectLiquiditySweeps(m5Candles),
      m5Fvgs: (m5Overlays as any).fvgs ?? [],
      h1Structure,
      h1Zones,
    };

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: m5Data.source,
      timeframe,
      time: m5Candles[m5Candles.length - 1].time,
    });

    // ✅ Wrap builder call — if it throws, still return valid JSON to the UI
    let result;
    try {
      result = buildInstitutionalSignal({
        pair,
        timeframe: timeframe as AnalysisTimeframe,
        candles: m5Candles,
        overlays: m5Overlays,
        verifiedPrice,
        currentPrice,
        mtf,
      });
    } catch (builderError: any) {
      console.error("Signal builder threw:", builderError);
      return NextResponse.json(
        {
          status: "neutral",
          message: `Signal builder error: ${builderError?.message ?? builderError}`,
          mtf,
          signal: null,
        },
        { status: 200 }
      );
    }

    if (!result.setup) {
      return NextResponse.json(
        {
          status: "neutral",
          message: result.reason || "No valid institutional setup at this time.",
          mtf,
          signal: null,
        },
        { status: 200 }
      );
    }

    const finalSetup = result.setup;

    // Belt-and-suspenders: SL must be on the correct side of entry
    const atr = calcATR(m5Candles, 14);
    if (finalSetup.direction === "long") {
      if (finalSetup.stopLoss >= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry - atr;
      if (finalSetup.takeProfit1 <= finalSetup.entry) finalSetup.takeProfit1 = finalSetup.entry + atr * 2;
    } else {
      if (finalSetup.stopLoss <= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry + atr;
      if (finalSetup.takeProfit1 >= finalSetup.entry) finalSetup.takeProfit1 = finalSetup.entry - atr * 2;
    }

    const payload = {
      status: "signal",
      analysis:
        `MTF Signal: ${finalSetup.signalLabel}\n` +
        `D1: ${mtf.d1Trend.toUpperCase()}\n` +
        `Entry: ${finalSetup.entry}\n` +
        `SL: ${finalSetup.stopLoss}\n` +
        `SL Source: ${finalSetup.institutional?.slSource ?? "n/a"}`,
      mtf,
      signal: {
        direction: finalSetup.direction,
        orderType: finalSetup.orderType,
        orderTypeDescription:
          finalSetup.orderType === "market" ? "Enter Immediately" : "Place Pending Order",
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
      },
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair,
        timeframe,
        direction: finalSetup.direction,
        tierAtTime: userTier,
      });
    } catch {}

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("MTF Analysis error:", error);
    return NextResponse.json(
      { error: "Analysis failed", message: error?.message ?? String(error) },
      { status: 500 }
    );
  }
}