// src/app/api/analyze-chart/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import {
  buildInstitutionalSignal,
  type MTFContext,
  type AnalysisTimeframe,
  type UsdStrength,
} from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure } from "@/lib/market-structure";
import { gateSignal, resolveTierFromDb } from "@/lib/subscription";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
import { computeOrderFlow } from "@/lib/order-flow";
import AnalysisEvent from "@/lib/models/analysis-event";

const USD_MAJORS = [
  "EUR/USD",
  "GBP/USD",
  "AUD/USD",
  "NZD/USD",
  "USD/JPY",
  "USD/CHF",
  "USD/CAD",
];

async function buildUsdStrength(): Promise<UsdStrength> {
  const results = await Promise.all(
    USD_MAJORS.map(async (m) => {
      try {
        const [d1, h4] = await Promise.all([
          getCandlesWithSource(m, "1D", 120),
          getCandlesWithSource(m, "4H", 120),
        ]);
        const d1C = (d1.candles ?? []).slice(-120);
        const h4C = (h4.candles ?? []).slice(-120);
        const d1Trend = d1C.length >= 20 ? String(detectMarketStructure(d1C).trend ?? "neutral") : "neutral";
        const h4Trend = h4C.length >= 20 ? String(detectMarketStructure(h4C).trend ?? "neutral") : "neutral";

        const [base, quote] = m.split("/");
        const usdIsQuote = quote === "USD";

        let vote = 0;
        if (d1Trend === "bullish") vote += usdIsQuote ? -1 : 1;
        if (d1Trend === "bearish") vote += usdIsQuote ? 1 : -1;
        if (h4Trend === "bullish") vote += usdIsQuote ? -1 : 1;
        if (h4Trend === "bearish") vote += usdIsQuote ? 1 : -1;

        return { pair: m, d1: d1Trend, h4: h4Trend, vote };
      } catch {
        return { pair: m, d1: "neutral", h4: "neutral", vote: 0 };
      }
    }),
  );

  const score = results.reduce((s, r) => s + r.vote, 0);
  const bias: UsdStrength["bias"] =
    score >= 4 ? "usd-strong" : score <= -4 ? "usd-weak" : "mixed";

  return { score, bias, details: results };
}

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

    const [d1Data, h4Data, h1Data, m15Data, m5Data, m1Data, usdStrength] = await Promise.all([
      getCandlesWithSource(pair, "1D", 200),
      getCandlesWithSource(pair, "4H", 200),
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, "15m", 200),
      getCandlesWithSource(pair, timeframe, 300),
      getCandlesWithSource(pair, "1m", 200),
      buildUsdStrength(),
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

    // ---- OVERLAYS (VOLUME PROFILE + M5/M15 ZONES + FVG + OB + LIQUIDITY SWEEPS) ----
    const m5Overlays = computeOverlays(pair, m5Candles);
    const m15Overlays =
      m15Candles.length >= 20 ? computeOverlays(pair, m15Candles) : undefined;

    const m5ZoneCount = (m5Overlays as any).sdZones?.length ?? 0;
    const m15ZoneCount = (m15Overlays as any)?.sdZones?.length ?? 0;
    const m5SupplyCount = (m5Overlays as any).sdZones?.filter((z: any) => z.type === "supply").length ?? 0;
    const m5DemandCount = (m5Overlays as any).sdZones?.filter((z: any) => z.type === "demand").length ?? 0;
    const vp = (m5Overlays as any).volumeProfile ?? null;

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
      usdStrength,
    };

    console.log(
      `[analyze-chart] ${pair} ${timeframe} · mode=${cfg.sniperMode} · USD=${usdStrength.bias}(${usdStrength.score}) · ` +
        `D1=${d1Structure.trend} · H4=${h4Structure.trend} · H1=${h1Structure.trend} · M15=${m15Structure?.trend ?? "n/a"} · ` +
        `M5 zones=${m5ZoneCount} (supply=${m5SupplyCount}, demand=${m5DemandCount}) · M15 zones=${m15ZoneCount} · ` +
        `M5 POC=${vp?.poc ?? "n/a"} · tier=${userTier}`,
    );

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: m5Data.source,
      timeframe,
      time: m5Candles[m5Candles.length - 1].time,
    });

    // ---- ACTIVE SETUP LOCK ----
    type ActiveRec = NonNullable<typeof cfg.activeSetups>[number];
    const activeForPair: ActiveRec | undefined = (cfg.activeSetups ?? []).find(
      (s: any) => s.pair === pair && s.status === "active",
    );

    let lockedSetup: any = null;
    let setupClosedReason: "tp1_hit" | "sl_hit" | "zone_invalidated" | "" = "";

    if (activeForPair) {
      const atrBuffer = (() => {
        if (m5Candles.length < 15) return 0;
        const sample = m5Candles.slice(-15);
        let total = 0;
        for (let i = 1; i < sample.length; i++) {
          total += Math.max(
            sample[i].high - sample[i].low,
            Math.abs(sample[i].high - sample[i - 1].close),
            Math.abs(sample[i].low - sample[i - 1].close),
          );
        }
        return (total / 14) * 0.5;
      })();

      const dir = activeForPair.direction;
      const tp1Hit =
        dir === "long" ? currentPrice >= activeForPair.takeProfit1 : currentPrice <= activeForPair.takeProfit1;
      const slHit =
        dir === "long" ? currentPrice <= activeForPair.stopLoss : currentPrice >= activeForPair.stopLoss;
      const zoneBroken =
        dir === "long"
          ? currentPrice < activeForPair.zoneBottom - atrBuffer
          : currentPrice > activeForPair.zoneTop + atrBuffer;

      if (tp1Hit) setupClosedReason = "tp1_hit";
      else if (slHit) setupClosedReason = "sl_hit";
      else if (zoneBroken) setupClosedReason = "zone_invalidated";

      if (setupClosedReason) {
        activeForPair.status = "closed";
        activeForPair.closeReason = setupClosedReason;
        activeForPair.closedAt = new Date();
        await cfg.save();
        console.log(
          `[analyze-chart] ${pair} active setup CLOSED (${setupClosedReason}) · setupId=${activeForPair.setupId}`,
        );
      } else {
        lockedSetup = {
          setupId: activeForPair.setupId,
          pair: activeForPair.pair,
          direction: activeForPair.direction,
          entry: activeForPair.entry,
          stopLoss: activeForPair.stopLoss,
          takeProfit1: activeForPair.takeProfit1,
          takeProfit2: activeForPair.takeProfit2,
          takeProfit3: activeForPair.takeProfit3,
          takeProfit4: activeForPair.takeProfit4,
          zoneTop: activeForPair.zoneTop,
          zoneBottom: activeForPair.zoneBottom,
          zoneType: activeForPair.zoneType,
          createdAt: new Date(activeForPair.createdAt).getTime(),
          originalNotes: activeForPair.originalNotes,
          originalInstitutional: activeForPair.originalInstitutional,
          originalConfidence: activeForPair.originalConfidence,
          originalScore: activeForPair.originalScore,
        };
        console.log(
          `[analyze-chart] ${pair} LOCKED to active setup ${activeForPair.setupId} (${activeForPair.direction})`,
        );
      }
    }

    // ---- ORDER FLOW (candle-proxy delta/CVD/absorption) ----
    const orderFlow = computeOrderFlow(m5Candles, 20);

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
      lockedSetup,
      orderFlow,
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

    if (!lockedSetup && primary) {
      try {
        const newId = `sd-${Date.now()}`;
        const newRec = {
          pair,
          setupId: newId,
          direction: primary.direction,
          entry: primary.entry,
          stopLoss: primary.stopLoss,
          takeProfit1: primary.takeProfit1,
          takeProfit2: primary.takeProfit2,
          takeProfit3: primary.takeProfit3,
          takeProfit4: primary.takeProfit4,
          zoneTop: primary.zone?.top ?? primary.entry,
          zoneBottom: primary.zone?.bottom ?? primary.entry,
          zoneType: (primary.zone?.type ?? (primary.direction === "long" ? "demand" : "supply")) as "demand" | "supply",
          createdAt: new Date(),
          status: "active" as const,
          closeReason: "" as const,
          closedAt: null,
          originalNotes: primary.notes,
          originalInstitutional: primary.institutional,
          originalConfidence: primary.confidence,
          originalScore: primary.score,
        };
        (cfg as any).activeSetups = [
          ...((cfg.activeSetups ?? []).filter((s: any) => s.pair !== pair)),
          newRec,
        ];
        await cfg.save();
        console.log(
          `[analyze-chart] ${pair} NEW active setup SAVED · id=${newId} · ${primary.direction} @ ${primary.entry}`,
        );
      } catch (e: any) {
        console.warn(`[analyze-chart] failed to save active setup: ${e?.message ?? e}`);
      }
    }

    const mapSignal = (s: any) => ({
      direction: s.direction,
      orderType: s.orderType,
      orderTypeDescription:
        s.orderType === "market"
          ? "Place Market Order Immediately"
          : "Place Pending Limit Order",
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
      setupId: lockedSetup?.setupId ?? `sd-${Date.now()}`,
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