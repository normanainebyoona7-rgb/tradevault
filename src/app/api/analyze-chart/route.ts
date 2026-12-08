import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type AnalysisTimeframe, type MTFContext } from "@/lib/signal";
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
    if (!cfg.aiEnabled) {
      return NextResponse.json(
        { error: "AI disabled", message: cfg.aiDisabledMessage || "AI analysis is disabled." },
        { status: 423 },
      );
    }

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const pair = String(body.pair || "EUR/USD");
    const timeframe = "5m" as AnalysisTimeframe; // entry TF is always M5
    const userTier = resolveTier(session as any);

    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }

    // Fetch H1 (structure) + M5 (entry)
    const [h1Data, m5Data] = await Promise.all([
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, "5m", 300),
    ]);

    const h1Candles = getClosedCandles(h1Data.candles, "1H").slice(-200);
    const m5Candles = getClosedCandles(m5Data.candles, "5m").slice(-300);

    if (h1Candles.length < 50 || m5Candles.length < 50) {
      return NextResponse.json(
        { status: "neutral", message: `Not enough candles for ${pair}.` },
        { status: 200 },
      );
    }

    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    const h1Structure = detectMarketStructure(h1Candles);
    const mtf: MTFContext = {
      h1Structure,
      h1Zones: h1Overlays.sdZones,
      h1Liquidity: h1Overlays.liquidityZones,
      h1Poc: h1Overlays.volumeProfile?.poc ?? null,
      m5Structure: m5Overlays.structure,
      m5Sweeps: [],
      m5Fvgs: m5Overlays.fvgs,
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
      timeframe,
      candles: m5Candles,
      overlays: m5Overlays,
      verifiedPrice,
      currentPrice,
      h1Candles,
      h1Overlays,
      mtf,
    });

    if (!result.setup) {
      return NextResponse.json({ status: "neutral", message: result.reason }, { status: 200 });
    }

    const payload = {
      status: "signal",
      analysis: `H1 ${h1Structure.trend.toUpperCase()} → ${result.setup.signalLabel} on M5`,
      timeframe: "5m",
      signal: {
        direction: result.setup.direction,
        orderType: result.setup.orderType,
        signalLabel: result.setup.signalLabel,
        entryPrice: result.setup.entry,
        stopLossPrice: result.setup.stopLoss,
        takeProfit1Price: result.setup.takeProfit1,
        takeProfit2Price: result.setup.takeProfit2,
        takeProfit3Price: result.setup.takeProfit3,
        takeProfit4Price: result.setup.takeProfit4,
        riskPips: result.setup.riskPips,
        confidence: result.setup.confidence,
        confidenceScore: result.setup.score,
        notes: result.setup.notes,
        institutional: result.setup.institutional,
        fvgSignal: result.setup.fvgSignal,
        fibonacci: result.setup.fibonacci,
        zone: result.setup.zone,
        timeframe: "5m",
      },
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair,
        timeframe: "5m",
        direction: result.setup.direction,
        tierAtTime: userTier,
      });
    } catch {}

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error.message }, { status: 500 });
  }
}