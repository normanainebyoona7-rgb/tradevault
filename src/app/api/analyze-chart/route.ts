// src/app/api/analyze-chart/route.ts
// Single-timeframe engine.
// Uses the EXACT timeframe selected by the user.
// Entry is anchored to a fresh unmitigated OB/zone on that same timeframe.
// All chart indicators (Volume Profile, Supertrend, RSI, SMAs, VWAP) are used.
// Every analyze returns a BUY LIMIT or SELL LIMIT — no "no setup" unless the
// timeframe has zero candles.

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

const VALID_TFS = new Set(["1m", "5m", "15m", "30m", "1H", "4H", "1D"]);

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const cfg = await getGlobalConfig();
    if (!cfg.aiEnabled) {
      return NextResponse.json(
        { error: "AI disabled", message: cfg.aiDisabledMessage || "AI analysis is disabled." },
        { status: 423 },
      );
    }

    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const pair = String(body.pair || "EUR/USD");
    const timeframe = String(body.timeframe || "1H") as AnalysisTimeframe;
    const userTier = resolveTier(session as any);

    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }
    if (!VALID_TFS.has(timeframe)) {
      return NextResponse.json({ error: "Unsupported timeframe" }, { status: 400 });
    }

    // Fetch ONLY the selected timeframe
    const data = await getCandlesWithSource(pair, timeframe, 300);
    const candles = getClosedCandles(data.candles, timeframe).slice(-300);

    if (candles.length < 50) {
      return NextResponse.json(
        { status: "neutral", message: `Not enough candles on ${timeframe} for ${pair}.`, timeframe },
        { status: 200 },
      );
    }

    const overlays = computeOverlays(pair, candles);
    const currentPrice = candles[candles.length - 1].close;

    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: data.source,
      timeframe,
      time: candles[candles.length - 1].time,
    });

    const result = buildInstitutionalSignal({
      pair,
      timeframe,
      candles,
      overlays,
      verifiedPrice,
      currentPrice,
    });

    if (!result.setup) {
      return NextResponse.json(
        {
          status: "neutral",
          message: result.reason,
          timeframe,
        },
        { status: 200 },
      );
    }

    const payload = {
      status: "signal",
      analysis: `Signal: ${result.setup.signalLabel}\nTimeframe: ${timeframe}\nEntry: ${result.setup.entry}\nSL: ${result.setup.stopLoss}`,
      timeframe,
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
        timeframe,
      },
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair,
        timeframe,
        direction: result.setup.direction,
        tierAtTime: userTier,
      });
    } catch {}

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("Analysis error:", error);
    return NextResponse.json(
      { error: "Analysis failed", message: error.message },
      { status: 500 },
    );
  }
}