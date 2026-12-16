// src/app/api/scanner/run/route.ts
import { NextResponse } from "next/server";
import { dbConnect } from "@/lib/db/mongodb";
import AutoSignal from "@/lib/models/auto-signal";
import { getCandlesWithSource } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { detectMarketStructure } from "@/lib/market-structure";
import { buildInstitutionalSignal, type AnalysisTimeframe, type MTFContext } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { computeOrderFlow } from "@/lib/order-flow";
import { getGlobalConfig } from "@/lib/models/config";
import { PAIRS } from "@/lib/pairs";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const SCAN_PAIRS = [
  "EUR/USD",
  "GBP/USD",
  "USD/JPY",
  "AUD/USD",
  "USD/CAD",
  "USD/CHF",
  "NZD/USD",
  "XAU/USD",
];

const SCAN_TIMEFRAMES: AnalysisTimeframe[] = ["5m", "15m", "1H"];

function signalKeyFrom(s: any): string {
  const parts = [
    s.pair,
    s.timeframe,
    s.direction,
    Number(s.entry).toFixed(5),
    Number(s.stopLoss).toFixed(5),
  ];
  return parts.join("|");
}

export async function GET() {
  try {
    await dbConnect();
    const cfg = await getGlobalConfig();
    if (!cfg.aiEnabled) {
      return NextResponse.json({ ok: true, skipped: "ai-disabled" });
    }

    // Expire old signals
    await AutoSignal.updateMany(
      { status: "active", expiresAt: { $lt: new Date() } },
      { $set: { status: "expired" } },
    );

    let scanned = 0;
    let saved = 0;
    let skipped = 0;
    const created: any[] = [];

    for (const pair of SCAN_PAIRS) {
      for (const tf of SCAN_TIMEFRAMES) {
        scanned++;
        try {
          const [d1Data, h4Data, h1Data, m15Data, m5Data, m1Data] = await Promise.all([
            getCandlesWithSource(pair, "1D", 200),
            getCandlesWithSource(pair, "4H", 200),
            getCandlesWithSource(pair, "1H", 200),
            getCandlesWithSource(pair, "15m", 200),
            getCandlesWithSource(pair, tf, 300),
            getCandlesWithSource(pair, "1m", 200),
          ]);
          const d1 = (d1Data.candles ?? []).slice(-200);
          const h4 = (h4Data.candles ?? []).slice(-200);
          const h1 = (h1Data.candles ?? []).slice(-200);
          const m15 = (m15Data.candles ?? []).slice(-200);
          const m5 = (m5Data.candles ?? []).slice(-300);
          const m1 = (m1Data.candles ?? []).slice(-200);

          if (m5.length < 20) continue;

          const d1S = d1.length >= 20 ? detectMarketStructure(d1) : { trend: "neutral" };
          const h4S = h4.length >= 20 ? detectMarketStructure(h4) : { trend: "neutral" };
          const h1S = h1.length >= 20 ? detectMarketStructure(h1) : { trend: "neutral" };
          const m15S = m15.length >= 20 ? detectMarketStructure(m15) : undefined;

          const m5Overlays = computeOverlays(pair, m5);
          const m15Overlays =
            m15.length >= 20 ? computeOverlays(pair, m15) : undefined;

          const mtf: MTFContext = {
            d1Structure: d1S,
            h4Structure: h4S,
            h1Structure: h1S,
            m15Structure: m15S,
            m15Zones: (m15Overlays as any)?.sdZones ?? [],
            fvgs: (m5Overlays as any).fvgs ?? [],
            orderBlocks: (m5Overlays as any).orderBlocks ?? [],
            liquiditySweeps: (m5Overlays as any).liquiditySweeps ?? [],
          };

          const currentPrice = m5[m5.length - 1].close;
          const verifiedPrice = await getVerifiedPrice(pair, {
            price: currentPrice,
            source: m5Data.source,
            timeframe: tf,
            time: m5[m5.length - 1].time,
          });

          const orderFlow = computeOrderFlow(m5, 20);

          const result = buildInstitutionalSignal({
            pair,
            timeframe: tf,
            candles: m5,
            overlays: m5Overlays,
            verifiedPrice,
            currentPrice,
            mtf,
            d1Candles: d1,
            h4Candles: h4,
            h1Candles: h1,
            m15Candles: m15,
            m15Overlays,
            m1Candles: m1,
            sniperMode: cfg.sniperMode,
            lockedSetup: null,
            orderFlow,
          });

          if (!result.setup) {
            skipped++;
            continue;
          }

          const s = result.setup;
          const key = signalKeyFrom({ ...s, timeframe: tf });

          const existing = await AutoSignal.findOne({
            signalKey: key,
            status: { $in: ["active", "hit_tp1", "hit_tp2", "hit_tp3"] },
          });
          if (existing) {
            skipped++;
            continue;
          }

          const zone = s.zone
            ? {
                top: s.zone.top,
                bottom: s.zone.bottom,
                type: s.zone.type,
                formedAt: Number(s.zone.formedAt ?? Date.now()),
                index: s.zone.index,
              }
            : null;

          const created_doc = await AutoSignal.create({
            pair: s.pair,
            timeframe: tf,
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
            zone,
            fibonacci: s.fibonacci,
            institutional: s.institutional,
            notes: s.notes,
            status: "active",
            expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
            signalKey: key,
            source: "auto-scanner",
          });
          saved++;
          created.push({
            pair: s.pair,
            timeframe: tf,
            direction: s.direction,
            entry: s.entry,
            confidence: s.confidence,
          });
        } catch (err) {
          console.error(`[scanner] failed ${pair} ${tf}:`, err);
        }
      }
    }

    return NextResponse.json({
      ok: true,
      scanned,
      saved,
      skipped,
      created,
      at: Date.now(),
    });
  } catch (error: any) {
    console.error("[scanner] fatal:", error);
    return NextResponse.json(
      { ok: false, error: error?.message ?? "Scanner failed" },
      { status: 500 },
    );
  }
}