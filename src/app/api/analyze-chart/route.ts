// src/app/api/analyze-chart/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type MTFContext, type AnalysisTimeframe } from "@/lib/signal";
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

    const [d1Data, h4Data, h1Data, m15Data, m5Data, m1Data] = await Promise.all([
      getCandlesWithSource(pair, "1D", 200),
      getCandlesWithSource(pair, "4H", 200),
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, "15m", 200),
      getCandlesWithSource(pair, timeframe, 300),
      getCandlesWithSource(pair, "1m", 200),
    ]);

    const d1Candles = (d1Data.candles ?? []).slice(-200);
    const h4Candles = (h4Data.candles ?? []).slice(-200);
    const h1Candles = (h1Data.candles ?? []).slice(-200);
    const m15Candles = (m15Data.candles ?? []).slice(-200);
    const m5Candles = (m5Data.candles ?? []).slice(-300);
    const m1Candles = (m1Data.candles ?? []).slice(-200);

    if (m5Candles.length < 20) {
      return NextResponse.json({ error: "Insufficient M5 data" }, { status: 409 });
    }

    const d1Structure = d1Candles.length >= 20 ? detectMarketStructure(d1Candles) : { trend: "neutral" };
    const h4Structure = h4Candles.length >= 20 ? detectMarketStructure(h4Candles) : { trend: "neutral" };
    const h1Structure = h1Candles.length >= 20 ? detectMarketStructure(h1Candles) : { trend: "neutral" };
    const m15Structure = m15Candles.length >= 20 ? detectMarketStructure(m15Candles) : undefined;

    const m5Overlays = computeOverlays(pair, m5Candles);
    const m15Overlays =
      m15Candles.length >= 20 ? computeOverlays(pair, m15Candles) : undefined;

    const mtf: MTFContext = {
      d1Structure,
      h4Structure,
      h1Structure,
      h1Zones: (m5Overlays as any).sdZones ?? [],
      m15Structure,
      m15Zones: (m15Overlays as any)?.sdZones ?? [],
      fvgs: (m5Overlays as any).fvgs ?? [],
      orderBlocks: (m5Overlays as any).orderBlocks ?? [],
      liquiditySweeps: (m5Overlays as any).liquiditySweeps ?? [],
    };

    console.log(
      `[analyze-chart] ${pair} ${timeframe} · mode=${cfg.sniperMode} · D1=${d1Structure.trend} · H4=${h4Structure.trend} · H1=${h1Structure.trend} · M15=${m15Structure?.trend ?? "n/a"} · ` +
        `M5 zones=${(m5Overlays as any).sdZones?.length ?? 0} · M15 zones=${(m15Overlays as any)?.sdZones?.length ?? 0} · ` +
        `VP=${m5Overlays?.volumeProfile ? "yes" : "no"} · tier=${userTier}`,
    );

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
      d1Candles,
      h4Candles,
      h1Candles,
      m15Candles,
      m15Overlays,
      m1Candles,
      sniperMode: cfg.sniperMode,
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
      fibonacci: s.fibonacci,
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