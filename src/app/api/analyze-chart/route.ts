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
    if (!cfg.aiEnabled) return NextResponse.json({ error: "AI disabled", message: cfg.aiDisabledMessage }, { status: 423 });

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

    if (d1Candles.length < 20 || h4Candles.length < 20 || h1Candles.length < 20 || m5Candles.length < 50) {
      return NextResponse.json({ error: "Insufficient data across timeframes" }, { status: 409 });
    }

    // Structure & overlays per timeframe
    const d1Structure = detectMarketStructure(d1Candles);
    const h1Structure = detectMarketStructure(h1Candles);   // ✅ FIX: was missing
    const h4Overlays = computeOverlays(pair, h4Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    // Pick best H4 Supply/Demand zone aligned with D1 bias
    let bestH4Zone = null;
    if (h4Overlays.sdZones?.length > 0) {
      const currentPrice = m5Candles[m5Candles.length - 1].close;
      const preferredType = d1Structure.trend === "bullish" ? "demand"
                          : d1Structure.trend === "bearish" ? "supply"
                          : null;
      const candidates = preferredType
        ? h4Overlays.sdZones.filter((z: any) => z.type === preferredType)
        : h4Overlays.sdZones;

      if (candidates.length > 0) {
        bestH4Zone = candidates
          .map((z: any) => ({ ...z, distance: Math.abs(currentPrice - (z.top + z.bottom) / 2) }))
          .sort((a: any, b: any) => a.distance - b.distance)[0];
      } else {
        bestH4Zone = h4Overlays.sdZones
          .map((z: any) => ({ ...z, distance: Math.abs(currentPrice - (z.top + z.bottom) / 2) }))
          .sort((a: any, b: any) => a.distance - b.distance)[0];
      }
    }

    // ✅ FIX: build a COMPLETE MTFContext — includes h1Structure and h1Zones
    const mtf: MTFContext = {
      d1Trend: d1Structure.trend,
      h4Zone: bestH4Zone,
      h1Liquidity: h1Overlays.liquidityZones,
      h1Poc: h1Overlays.volumeProfile?.poc || null,
      m5Structure: m5Overlays.structure,
      m5Sweeps: detectLiquiditySweeps(m5Candles),
      m5Fvgs: m5Overlays.fvgs,
      h1Structure,                                    // ✅ ADDED
      h1Zones: h1Overlays.sdZones,                    // ✅ ADDED
    };

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: m5Data.source,
      timeframe,
      time: m5Candles[m5Candles.length - 1].time,
    });

    const result = buildInstitutionalSignal({
      pair,
      timeframe: timeframe as AnalysisTimeframe,
      candles: m5Candles,
      overlays: m5Overlays,
      verifiedPrice,
      currentPrice,
      mtf,
    });

    let finalSetup = result.setup;

    // If signal builder returned nothing, respond neutral — do NOT fabricate a stop order
    if (!finalSetup) {
      const d1Bias = mtf.d1Trend;
      return NextResponse.json(
        {
          status: "neutral",
          message: result.reason || "No valid institutional setup at this time.",
          mtf,
          signal: {
            direction: "long",
            orderType: "limit",
            orderTypeDescription: "Wait",
            signalLabel: "WAIT",
            entryPrice: currentPrice,
            stopLossPrice: currentPrice,
            takeProfit1Price: currentPrice,
            takeProfit2Price: currentPrice,
            takeProfit3Price: currentPrice,
            takeProfit4Price: currentPrice,
            riskPips: 0,
            confidence: "MEDIUM",
            confidenceScore: 50,
            notes: [result.reason || "No valid setup.", `D1 Bias: ${d1Bias.toUpperCase()}`],
            institutional: null,
            fvgSignal: null,
            fibonacci: null,
          },
        },
        { status: 200 }
      );
    }

    // ✅ REMOVED the "STRICT PRICE VALIDATION" block — it was overwriting the ATR-buffered SL
    //    produced by buildInstitutionalSignal. Signal.ts already guarantees valid entry/SL/TP
    //    relative to currentPrice, so no post-hoc overwrite is needed.

    // Safety net: guarantee SL is on the correct side of entry (signal.ts already does this,
    // but belt-and-suspenders in case a synthetic fallback slipped through).
    if (finalSetup.direction === "long") {
      if (finalSetup.stopLoss >= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry - calcATR(m5Candles, 14);
      if (finalSetup.takeProfit1 <= finalSetup.entry) finalSetup.takeProfit1 = finalSetup.entry + calcATR(m5Candles, 14) * 2;
    } else {
      if (finalSetup.stopLoss <= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry + calcATR(m5Candles, 14);
      if (finalSetup.takeProfit1 >= finalSetup.entry) finalSetup.takeProfit1 = finalSetup.entry - calcATR(m5Candles, 14) * 2;
    }

    const payload = {
      status: "signal",
      analysis: `MTF Signal: ${finalSetup.signalLabel}\nD1: ${mtf.d1Trend.toUpperCase()}\nEntry: ${finalSetup.entry}\nSL: ${finalSetup.stopLoss}\nSL Source: ${finalSetup.institutional?.slSource ?? "n/a"}`,
      mtf,
      signal: {
        direction: finalSetup.direction,
        orderType: finalSetup.orderType,
        orderTypeDescription: finalSetup.orderType === "market" ? "Enter Immediately" : "Place Pending Order",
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
        pair, timeframe,
        direction: finalSetup.direction,
        tierAtTime: userTier,
      });
    } catch {}

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("MTF Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error.message }, { status: 500 });
  }
}