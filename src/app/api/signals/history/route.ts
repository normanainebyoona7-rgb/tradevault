// src/app/api/signals/history/route.ts
import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongodb";
import AutoSignal from "@/lib/models/auto-signal";

export async function GET(request: Request) {
  try {
    await dbConnect();
    const { searchParams } = new URL(request.url);
    const pair = searchParams.get("pair");
    const timeframe = searchParams.get("tf");

    const query: any = {
      status: { $in: ["active", "hit_tp1", "hit_tp2", "hit_tp3"] },
      expiresAt: { $gt: new Date() },
    };
    if (pair) query.pair = pair;
    if (timeframe) query.timeframe = timeframe;

    const signals = await AutoSignal.find(query)
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();

    return NextResponse.json({
      ok: true,
      count: signals.length,
      signals: signals.map((s: any) => ({
        id: String(s._id),
        pair: s.pair,
        timeframe: s.timeframe,
        direction: s.direction,
        orderType: s.orderType,
        signalLabel: s.signalLabel,
        entry: s.entry,
        stopLoss: s.stopLoss,
        takeProfit1: s.takeProfit1,
        takeProfit2: s.takeProfit2,
        takeProfit3: s.takeProfit3,
        takeProfit4: s.takeProfit4,
        riskPips: s.riskPips,
        rewardPips: s.rewardPips,
        riskReward: s.riskReward,
        confidence: s.confidence,
        score: s.score,
        zone: s.zone,
        fibonacci: s.fibonacci,
        institutional: s.institutional,
        notes: s.notes,
        status: s.status,
        createdAt: s.createdAt,
        expiresAt: s.expiresAt,
        source: s.source,
      })),
    });
  } catch (error: any) {
    return NextResponse.json(
      { ok: false, error: error?.message ?? "Failed to load history" },
      { status: 500 },
    );
  }
}