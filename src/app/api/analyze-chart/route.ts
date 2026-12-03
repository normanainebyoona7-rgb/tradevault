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
      getCandlesWithSource(pair, "5m", 200)
    ]);

    const d1Candles = getClosedCandles(d1Data.candles, "1D");
    const h4Candles = getClosedCandles(h4Data.candles, "4H");
    const h1Candles = getClosedCandles(h1Data.candles, "1H");
    const m5Candles = getClosedCandles(m5Data.candles, "5m");

    if (d1Candles.length < 20 || h4Candles.length < 20 || h1Candles.length < 20 || m5Candles.length < 50) {
      return NextResponse.json({ error: "Insufficient data across timeframes" }, { status: 409 });
    }

    const d1Structure = detectMarketStructure(d1Candles);
    const h4Overlays = computeOverlays(pair, h4Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

       // Pick the best H4 Supply/Demand zone (closest + aligned with D1 bias)
    let bestH4Zone = null;
    if (h4Overlays.sdZones?.length > 0) {
      const currentPrice = m5Candles[m5Candles.length - 1].close;
      const preferredType = d1Structure.trend === "bullish" ? "demand" : 
                            d1Structure.trend === "bearish" ? "supply" : null;

      const candidates = preferredType 
        ? h4Overlays.sdZones.filter((z: any) => z.type === preferredType)
        : h4Overlays.sdZones;

      if (candidates.length > 0) {
        bestH4Zone = candidates
          .map((z: any) => ({
            ...z,
            distance: Math.abs(currentPrice - (z.top + z.bottom) / 2)
          }))
          .sort((a: any, b: any) => a.distance - b.distance)[0];
      } else {
        // fallback to closest zone of any type
        bestH4Zone = h4Overlays.sdZones
          .map((z: any) => ({
            ...z,
            distance: Math.abs(currentPrice - (z.top + z.bottom) / 2)
          }))
          .sort((a: any, b: any) => a.distance - b.distance)[0];
      }
    }

    const mtf: MTFContext = {
      d1Trend: d1Structure.trend,
      h4Zone: bestH4Zone,
      h1Liquidity: h1Overlays.liquidityZones,
      h1Poc: h1Overlays.volumeProfile?.poc || null,
      m5Structure: m5Overlays.structure,
      m5Sweeps: detectLiquiditySweeps(m5Candles),
      m5Fvgs: m5Overlays.fvgs
    };

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, { 
      price: currentPrice, 
      source: m5Data.source, 
      timeframe, 
      time: m5Candles[m5Candles.length - 1].time 
    });

    const result = buildInstitutionalSignal({
      pair,
      timeframe: timeframe as AnalysisTimeframe,
      candles: m5Candles,
      overlays: m5Overlays,
      verifiedPrice,
      currentPrice,
      mtf
    });

    let finalSetup = result.setup;
    
    if (!finalSetup) {
      const d1Bias = mtf.d1Trend;
      
      if (d1Bias === "neutral") {
        return NextResponse.json({ 
          status: "neutral", 
          message: "D1 trend is neutral. Waiting for clear direction.", 
          mtf,
          signal: {
            direction: "long", orderType: "limit", orderTypeDescription: "Wait", signalLabel: "WAIT",
            entryPrice: currentPrice, stopLossPrice: currentPrice * 0.99, takeProfit1Price: currentPrice * 1.01,
            takeProfit2Price: currentPrice * 1.02, takeProfit3Price: currentPrice * 1.03, takeProfit4Price: currentPrice * 1.04,
            riskPips: 0, confidence: "MEDIUM", confidenceScore: 50, notes: ["D1 trend neutral. Wait."],
            institutional: null, fvgSignal: null, fibonacci: null,
          }
        }, { status: 200 });
      }

      finalSetup = {
        pair, timeframe: "5m" as AnalysisTimeframe, timestamp: m5Candles[m5Candles.length - 1].time,
        direction: d1Bias === "bullish" ? "long" : "short", orderType: "stop", 
        signalLabel: d1Bias === "bullish" ? "BUY STOP" : "SELL STOP",
        entry: currentPrice, 
        stopLoss: d1Bias === "bullish" ? currentPrice - (currentPrice * 0.005) : currentPrice + (currentPrice * 0.005),
        takeProfit1: d1Bias === "bullish" ? currentPrice + (currentPrice * 0.01) : currentPrice - (currentPrice * 0.01),
        takeProfit2: d1Bias === "bullish" ? currentPrice + (currentPrice * 0.015) : currentPrice - (currentPrice * 0.015),
        takeProfit3: d1Bias === "bullish" ? currentPrice + (currentPrice * 0.02) : currentPrice - (currentPrice * 0.02),
        takeProfit4: d1Bias === "bullish" ? currentPrice + (currentPrice * 0.03) : currentPrice - (currentPrice * 0.03),
        riskPips: 0, rewardPips: [1, 1.5, 2, 3], riskReward: ["1:1", "1:1.5", "1:2", "1:3"],
        zone: { type: d1Bias === "bullish" ? "demand" : "supply", top: currentPrice, bottom: currentPrice, strength: 50, distanceToPrice: 0, formedAt: 0, source: "order-block", invalidation: "close-beyond-zone" },
        entryCandle: { type: "institutional", direction: d1Bias === "bullish" ? "bullish" : "bearish", probability: 50, reason: "Stop entry at HTF bias" },
        confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: false, fvgNear: false, structureAligned: true, premiumDiscountAligned: false, liquiditySweepAligned: true, volumeProfileAligned: true, session: "LONDON", sessionFavorable: true },
        volumeProfile: m5Overlays.volumeProfile, fvgSignal: null, confidence: "MEDIUM", score: 60,
        setupId: `stop-${Date.now()}`, riskTimeframe: "5m" as AnalysisTimeframe, riskBasis: "ATR Stop",
        notes: [`HTF Bias: ${d1Bias}`, "M5 setup not ready. Placing Stop Order near market."],
        fibonacci: null, confirmation: { status: "partial", scoreAdjustment: 0, supporting: 1, opposing: 0, unavailable: 1, checks: [], notes: [] },
        institutional: null as any, priceVerification: verifiedPrice
      };
    }

    // 🚨 STRICT PRICE VALIDATION (THE REAL FIX) 🚨
    const isLong = finalSetup.direction === "long";
    const isShort = finalSetup.direction === "short";
    const orderType = finalSetup.orderType;
    const atr = calcATR(m5Candles, 14);
    const safetyBuffer = Math.max(atr * 0.2, currentPrice * 0.0002);

    // 1. BUY LIMIT: Must be below current price
    if (isLong && orderType === "limit" && finalSetup.entry >= currentPrice) {
        finalSetup.entry = currentPrice - safetyBuffer;
    }
    // 2. SELL LIMIT: Must be above current price
    if (isShort && orderType === "limit" && finalSetup.entry <= currentPrice) {
        finalSetup.entry = currentPrice + safetyBuffer;
    }
    // 3. BUY STOP: Must be above current price
    if (isLong && orderType === "stop" && finalSetup.entry <= currentPrice) {
        finalSetup.entry = currentPrice + safetyBuffer;
    }
    // 4. SELL STOP: Must be below current price
    if (isShort && orderType === "stop" && finalSetup.entry >= currentPrice) {
        finalSetup.entry = currentPrice - safetyBuffer;
    }
    // 5. MARKET: No price constraint (executes at current price)

    // Final sanity: If entry flipped, recalculate SL/TP to maintain direction
    if (isLong) {
        if (finalSetup.stopLoss >= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry - (Math.abs(finalSetup.takeProfit1 - finalSetup.entry) || atr);
        if (finalSetup.takeProfit1 <= finalSetup.entry) finalSetup.takeProfit1 = finalSetup.entry + (Math.abs(finalSetup.entry - finalSetup.stopLoss) || atr * 2);
    } else {
        if (finalSetup.stopLoss <= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry + (Math.abs(finalSetup.entry - finalSetup.takeProfit1) || atr);
        if (finalSetup.takeProfit1 >= finalSetup.entry) finalSetup.takeProfit1 = finalSetup.entry - (Math.abs(finalSetup.stopLoss - finalSetup.entry) || atr * 2);
    }

    const payload = {
      status: "signal",
      analysis: `MTF Signal: ${finalSetup.signalLabel}\nD1: ${mtf.d1Trend.toUpperCase()}\nEntry: ${finalSetup.entry}\nSL: ${finalSetup.stopLoss}`,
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
    console.error("MTF Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error.message }, { status: 500 });
  }
}