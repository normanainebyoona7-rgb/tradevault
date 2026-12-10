import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type AnalysisTimeframe } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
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
    const timeframe = "5m" as AnalysisTimeframe;
    const userTier = resolveTier(session as any);

    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }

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
    });

    if (!result.setup) {
      return NextResponse.json({ status: "neutral", message: result.reason }, { status: 200 });
    }

    // Belt-and-braces side integrity check
    const s = result.setup;
    const wrongSide =
      (s.direction === "long" && s.entry >= currentPrice) ||
      (s.direction === "short" && s.entry <= currentPrice);
    const slWrongSide =
      (s.direction === "long" && s.stopLoss >= s.entry) ||
      (s.direction === "short" && s.stopLoss <= s.entry);

    if (wrongSide || slWrongSide) {
      console.warn("[analyze-chart] rejected bad signal", {
        pair, currentPrice, entry: s.entry, sl: s.stopLoss, dir: s.direction,
      });
      return NextResponse.json(
        { status: "neutral", message: "Signal rejected: entry or SL on wrong side of price." },
        { status: 200 },
      );
    }

    const payload = {
      status: "signal",
      analysis: `H1 ${s.direction.toUpperCase()} → ${s.signalLabel} on M5 @ ${s.entry}`,
      timeframe: "5m",
      signal: {
        direction: s.direction,
        orderType: s.orderType,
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
        zone: s.zone,
        timeframe: "5m",
      },
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair,
        timeframe: "5m",
        direction: s.direction,
        tierAtTime: userTier,
      });
    } catch {}

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error.message }, { status: 500 });
  }
}