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
  type LockedSetup,
} from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure } from "@/lib/market-structure";
import { gateSignal, resolveTierFromDb } from "@/lib/subscription";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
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
        const d1Trend =
          d1C.length >= 20
            ? String(detectMarketStructure(d1C).trend ?? "neutral")
            : "neutral";
        const h4Trend =
          h4C.length >= 20
            ? String(detectMarketStructure(h4C).trend ?? "neutral")
            : "neutral";

        const [, quote] = m.split("/");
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

function dedupByKey<T extends Record<string, any>>(
  arr: T[],
  keyFn: (item: T) => string,
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of arr) {
    const k = keyFn(item);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(item);
  }
  return out;
}

// Normalize box shapes so signal.ts always sees top/bottom
function normalizeBoxes<T extends Record<string, any>>(arr: T[]): T[] {
  return arr.map((x) => ({
    ...x,
    top: x.top ?? x.high,
    bottom: x.bottom ?? x.low,
  }));
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session)
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    await dbConnect();
    const cfg = await getGlobalConfig();
    if (!cfg.aiEnabled) {
      return NextResponse.json(
        { error: "AI disabled", message: cfg.aiDisabledMessage },
        { status: 423 },
      );
    }

    const body = await request.json().catch(() => null);
    if (!body)
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const pair = String(body.pair || "EUR/USD");
    const timeframe = "5m" as AnalysisTimeframe;

    const userId =
      (session as any)?.userId ||
      (session as any)?.id ||
      (session as any)?.user?._id ||
      (session as any)?._id;
    const userTier = await resolveTierFromDb(String(userId || ""));

    if (!PAIRS.includes(pair)) {
      return NextResponse.json(
        { error: "Unsupported pair" },
        { status: 400 },
      );
    }

    const [d1Data, h4Data, h1Data, m15Data, m5Data, m1Data, usdStrength] =
      await Promise.all([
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
      return NextResponse.json(
        { error: "Insufficient M5 data" },
        { status: 409 },
      );
    }

    const currentPrice = m5Candles[m5Candles.length - 1].close;

    const d1Structure =
      d1Candles.length >= 20
        ? detectMarketStructure(d1Candles)
        : { trend: "neutral" };
    const h4Structure =
      h4Candles.length >= 20
        ? detectMarketStructure(h4Candles)
        : { trend: "neutral" };
    const h1Structure =
      h1Candles.length >= 20
        ? detectMarketStructure(h1Candles)
        : { trend: "neutral" };
    const m15Structure =
      m15Candles.length >= 20
        ? detectMarketStructure(m15Candles)
        : undefined;

    const m5Overlays = computeOverlays(pair, m5Candles);
    const m15Overlays =
      m15Candles.length >= 20
        ? computeOverlays(pair, m15Candles)
        : undefined;

    const fvgsM5: any[] = normalizeBoxes((m5Overlays as any).fvgs ?? []);
    const fvgsM15: any[] = normalizeBoxes((m15Overlays as any)?.fvgs ?? []);
    const fvgsMerged = dedupByKey(
      [...fvgsM5, ...fvgsM15],
      (f) =>
        `${f.index ?? "?"}|${Math.round((f.top ?? 0) * 100000)}|${Math.round(
          (f.bottom ?? 0) * 100000,
        )}`,
    );

    const obsM5: any[] = normalizeBoxes((m5Overlays as any).orderBlocks ?? []);
    const obsM15: any[] = normalizeBoxes(
      (m15Overlays as any)?.orderBlocks ?? [],
    );
    const obsMerged = dedupByKey(
      [...obsM5, ...obsM15],
      (o) =>
        `${o.index ?? "?"}|${Math.round((o.top ?? 0) * 100000)}|${Math.round(
          (o.bottom ?? 0) * 100000,
        )}`,
    );

    const sweepsM5: any[] = (m5Overlays as any).liquiditySweeps ?? [];
    const sweepsM15: any[] = (m15Overlays as any)?.liquiditySweeps ?? [];
    const sweepsMerged = dedupByKey(
      [...sweepsM5, ...sweepsM15],
      (s) =>
        `${s.index ?? "?"}|${s.side ?? "?"}|${Math.round(
          (s.level ?? 0) * 100000,
        )}`,
    );

    const mtf: MTFContext = {
      d1Structure,
      h4Structure,
      h1Structure,
      h1Zones: (() => {
        if (h1Candles.length >= 20) {
          try {
            const h1ov = computeOverlays(pair, h1Candles);
            return (h1ov as any).sdZones ?? [];
          } catch {
            return [];
          }
        }
        return [];
      })(),
      m15Structure,
      m15Zones: (m15Overlays as any)?.sdZones ?? [],
      fvgs: fvgsMerged,
      orderBlocks: obsMerged,
      liquiditySweeps: sweepsMerged,
      usdStrength,

      m15StructureFull: m15Structure,
      m15PremiumDiscount: (m15Overlays as any)?.premiumDiscount ?? null,
      m15VolumeProfile: (m15Overlays as any)?.volumeProfile ?? null,
      m15SMCZones: (m15Overlays as any)?.smcSupplyDemand ?? [],
      m15LiquidityZones: (m15Overlays as any)?.liquidityZones ?? [],
    };

    const m15Events = (m15Structure as any)?.events?.length ?? 0;
    const m5Events = (m5Overlays as any)?.structure?.events?.length ?? 0;
    const m15VpSource = (m15Overlays as any)?.volumeProfile?.source ?? "n/a";
    const m5VpSource = (m5Overlays as any)?.volumeProfile?.source ?? "n/a";
    const m5ZonesCount = (m5Overlays as any).sdZones?.length ?? 0;
    const m15ZonesCount = (m15Overlays as any)?.sdZones?.length ?? 0;
    console.log(
      `[analyze-chart] ${pair} ${timeframe} · mode=${cfg.sniperMode} · USD=${usdStrength.bias}(${usdStrength.score}) · tier=${userTier} · ` +
        `smc= M5 ev${m5Events} VP:${m5VpSource} | M15 ev${m15Events} VP:${m15VpSource} | merged fvg=${fvgsMerged.length} ob=${obsMerged.length} sw=${sweepsMerged.length} | zones M5=${m5ZonesCount} M15=${m15ZonesCount}`,
    );

    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: m5Data.source,
      timeframe,
      time: m5Candles[m5Candles.length - 1].time,
    });

    // Force scoring mode on the interactive chart button.
    // Strict mode is reserved for the background scanner; it hard-rejects
    // setups that don't satisfy 10 gates simultaneously, which is why the
    // chart was returning "neutral" instead of a BUY/SELL LIMIT.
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
      sniperMode: "scoring",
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