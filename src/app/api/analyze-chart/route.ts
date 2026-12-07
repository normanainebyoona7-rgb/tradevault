import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type MTFContext, type AnalysisTimeframe } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure, detectLiquiditySweeps } from "@/lib/market-structure";
import { gateSignal, resolveTier } from "@/lib/subscription";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
import AnalysisEvent from "@/lib/models/analysis-event";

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
    const userTier = resolveTier(session as any);
    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }

    // Fetch H1 for trend, M5 for sniper entry
    const [h1Data, m5Data] = await Promise.all([
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, "5m", 300),
    ]);

    const h1Candles = getClosedCandles(h1Data.candles, "1H");
    const m5Candles = getClosedCandles(m5Data.candles, "5m");

    if (h1Candles.length < 50 || m5Candles.length < 100) {
      return NextResponse.json({ error: "Insufficient data across timeframes" }, { status: 409 });
    }

    const h1Structure = detectMarketStructure(h1Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    const mtf: MTFContext = {
      d1Trend: "neutral",
      h4Zone: null,
      h1Liquidity: (h1Overlays as any).liquidityZones ?? [],
      h1Poc: (h1Overlays as any).volumeProfile?.poc ?? null,
      m5Structure: (m5Overlays as any).structure ?? detectMarketStructure(m5Candles),
      m5Sweeps: detectLiquiditySweeps(m5Candles),
      m5Fvgs: (m5Overlays as any).fvgs ?? [],
      h1Structure,
      h1Zones: (h1Overlays as any).sdZones ?? [],
    };

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: m5Data.source,
      timeframe: "5m",
      time: m5Candles[m5Candles.length - 1].time,
    });

    const result = buildInstitutionalSignal({
      pair,
      timeframe: "5m",
      candles: m5Candles,
      overlays: m5Overlays,
      verifiedPrice,
      currentPrice,
      mtf,
      h1Candles,
      h1Overlays,
    });

    if (!result.setup) {
      return NextResponse.json({
        status: "neutral",
        message: result.reason || "No valid setup found. Waiting for structure.",
        mtf,
        signal: null,
      });
    }

    const primary = result.setup;
    const allSetups = result.setups && result.setups.length > 0 ? result.setups : [primary];

    const mapSignal = (s: any) => ({
      direction: s.direction,
      orderType: s.orderType,
      orderTypeDescription: s.orderType === "market" ? "Enter Immediately" : "Place Pending Order",
      signalLabel: s.signalLabel,
      entryPrice: s.entry,
      stopLossPrice: s.stopLoss,
      takeProfit1Price: s.takeProfit1,
      takeProfit2Price: s.takeProfit2,
      takeProfit3Price: s.takeProfit3,
      takeProfit4Price: s.takeProfit4,
      riskPips: s.riskPips,
      confidence: s.confidence,
      confidenceScore: s.score,
      notes: s.notes,
      institutional: s.institutional,
      fvgSignal: s.fvgSignal,
      fibonacci: s.fibonacci,
      setupId: s.setupId,
    });

    const payload = {
      status: "signal",
      analysis:
        `🎯 SNIPER SETUP\n` +
        `Order: ${primary.signalLabel} @ ${primary.entry}\n` +
        `SL: ${primary.stopLoss}\n` +
        `Source: ${primary.institutional?.entrySource ?? "structural"}\n` +
        `TP1: ${primary.takeProfit1}\n` +
        `TP2: ${primary.takeProfit2}\n` +
        `TP3: ${primary.takeProfit3}\n` +
        `TP4: ${primary.takeProfit4}`,
      mtf,
      signal: mapSignal(primary),
      signals: allSetups.map(mapSignal),
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair, 
        timeframe: "5m",
        direction: primary.direction,
        tierAtTime: userTier,
      });
    } catch {}

    const email = String((session as any)?.email ?? "");
    const sessionIsAdmin = (session as any)?.isAdmin === true || (email && isAdminEmail(email));

    if (sessionIsAdmin) {
      return NextResponse.json(payload);
    }

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("MTF Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error?.message ?? String(error) }, { status: 500 });
  }
}