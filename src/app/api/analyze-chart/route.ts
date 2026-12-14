// src/app/api/analyze-chart/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import {
  buildInstitutionalSignal,
  type MTFContext,
  type AnalysisTimeframe,
  type ZoneSource,
} from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure } from "@/lib/market-structure";
import { gateSignal, resolveTierFromDb } from "@/lib/subscription";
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
      return NextResponse.json(
        { error: "AI disabled", message: cfg.aiDisabledMessage },
        { status: 423 },
      );
    }

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const pair = String(body.pair || "EUR/USD");
    const timeframe = "5m" as AnalysisTimeframe;

    const userId =
      (session as any)?.userId ||
      (session as any)?.id ||
      (session as any)?.user?._id ||
      (session as any)?._id;
    const userTier = await resolveTierFromDb(String(userId || ""));

    if (!PAIRS.includes(pair)) {
      return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });
    }

    // Fetch all timeframes in parallel: M5 is entry TF, M15/H1/H4 for zone fallbacks
    const [h1Data, m5Data, m15Data, h4Data] = await Promise.all([
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, timeframe, 300),
      getCandlesWithSource(pair, "15m", 200),
      getCandlesWithSource(pair, "4H", 120),
    ]);

    const h1Candles = (h1Data.candles ?? []).slice(-200);
    const m5Candles = (m5Data.candles ?? []).slice(-300);
    const m15Candles = (m15Data.candles ?? []).slice(-200);
    const h4Candles = (h4Data.candles ?? []).slice(-120);

    if (h1Candles.length < 50 || m5Candles.length < 50) {
      return NextResponse.json(
        { error: "Insufficient data across timeframes" },
        { status: 409 },
      );
    }

    const h1Structure = detectMarketStructure(h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    // Build zone sources in fallback priority order
    const zoneSources: ZoneSource[] = [
      { tf: "5m", zones: (m5Overlays as any).sdZones ?? [] },
      {
        tf: "15m",
        zones:
          m15Candles.length >= 50
            ? ((computeOverlays(pair, m15Candles) as any).sdZones ?? [])
            : [],
      },
      {
        tf: "1H",
        zones:
          h1Candles.length >= 50
            ? ((computeOverlays(pair, h1Candles) as any).sdZones ?? [])
            : [],
      },
      {
        tf: "4H",
        zones:
          h4Candles.length >= 50
            ? ((computeOverlays(pair, h4Candles) as any).sdZones ?? [])
            : [],
      },
    ];

    console.log(
      `[analyze-chart] ${pair} ${timeframe} · M5=${m5Candles.length} · zones: ` +
        zoneSources.map((s) => `${s.tf}=${s.zones.length}`).join(" · ") +
        ` · H1=${h1Structure.trend}`,
    );

    const mtf: MTFContext = {
      h1Structure,
      h1Zones: zoneSources[0].zones,
      zoneSources,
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
      mtf,
      h1Candles,
    });

    if (!result.setup) {
      return NextResponse.json({
        status: "neutral",
        message: result.reason || "No valid setup.",
        mtf,
        signal: null,
        signals: [],
      });
    }

    const primary = result.setup;

    const mapSignal = (s: any) => ({
      direction: s.direction,
      orderType: s.orderType,
      orderTypeDescription: "Place Pending Limit Order",
      signalLabel: s.signalLabel,
      entryPrice: s.entry,
      stopLossPrice: s.stopLoss,
      takeProfit1Price: s.takeProfit1,
      takeProfit2Price: s.takeProfit2,
      takeProfit3Price: s.takeProfit3,
      takeProfit4Price: s.takeProfit4,
      riskPips: s.riskPips,
      rewardPips: s.rewardPips,
      riskReward: s.riskReward,
      confidence: s.confidence,
      confidenceScore: s.score,
      notes: s.notes,
      institutional: s.institutional,
      setupId: `sd-${Date.now()}`,
      zone: s.zone,
    });

    const payload = {
      status: "signal",
      analysis: `🎯 ${primary.signalLabel}\nEntry: ${primary.entry}\nSL: ${primary.stopLoss}\nTP1: ${primary.takeProfit1}`,
      mtf,
      signal: mapSignal(primary),
      signals: [mapSignal(primary)],
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair,
        timeframe,
        direction: primary.direction,
        tierAtTime: userTier,
      });
    } catch {}

    const email = String((session as any)?.email ?? "");
    const sessionIsAdmin =
      (session as any)?.isAdmin === true || (email && isAdminEmail(email));

    if (sessionIsAdmin) return NextResponse.json(payload);
    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("Analysis error:", error);
    return NextResponse.json(
      { error: "Analysis failed", message: error?.message ?? String(error) },
      { status: 500 },
    );
  }
}