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

function calcATR(candles: any[], period = 14): number {
  if (candles.length < 2) return 0;
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let i = 1; i < sample.length; i++) {
    const c = sample[i]; const p = sample[i - 1];
    total += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return total / Math.max(1, sample.length - 1);
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    await dbConnect();
    const cfg = await getGlobalConfig();
    if (!cfg.aiEnabled) return NextResponse.json({ error: "AI disabled", message: cfg.aiDisabledMessage }, { status: 423 });

    const body = await request.json().catch(() => null);
    if (!body) return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });

    const pair = String(body.pair || "EUR/USD");
    const userTier = resolveTier(session as any);
    if (!PAIRS.includes(pair)) return NextResponse.json({ error: "Unsupported pair" }, { status: 400 });

    const [d1Data, h4Data, h1Data, m5Data] = await Promise.all([
      getCandlesWithSource(pair, "1D", 100),
      getCandlesWithSource(pair, "4H", 100),
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, "5m", 300),
    ]);

    const d1Candles = getClosedCandles(d1Data.candles, "1D");
    const h4Candles = getClosedCandles(h4Data.candles, "4H");
    const h1Candles = getClosedCandles(h1Data.candles, "1H");
    const m5Candles = getClosedCandles(m5Data.candles, "5m");

    if (d1Candles.length < 20 || h4Candles.length < 20 || h1Candles.length < 20 || m5Candles.length < 50) {
      return NextResponse.json({ error: "Insufficient data across timeframes" }, { status: 409 });
    }

    const d1Structure = detectMarketStructure(d1Candles);
    const h1Structure = detectMarketStructure(h1Candles);
    const h4Overlays = computeOverlays(pair, h4Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m5Overlays = computeOverlays(pair, m5Candles);

    const h4Zones: any[] = (h4Overlays as any).sdZones ?? [];
    let bestH4Zone = null;
    if (h4Zones.length > 0) {
      const price = m5Candles[m5Candles.length - 1].close;
      const pref = d1Structure.trend === "bullish" ? "demand" : d1Structure.trend === "bearish" ? "supply" : null;
      const pool = pref ? h4Zones.filter((z) => z.type === pref) : h4Zones;
      const chosen = pool.length > 0 ? pool : h4Zones;
      bestH4Zone = chosen.map((z) => ({ ...z, distance: Math.abs(price - (z.top + z.bottom) / 2) })).sort((a, b) => a.distance - b.distance)[0];
    }

    const h1Zones: any[] = (h1Overlays as any).sdZones ?? [];

    const mtf: MTFContext = {
      d1Trend: d1Structure.trend,
      h4Zone: bestH4Zone,
      h1Liquidity: (h1Overlays as any).liquidityZones ?? [],
      h1Poc: (h1Overlays as any).volumeProfile?.poc ?? null,
      m5Structure: (m5Overlays as any).structure ?? detectMarketStructure(m5Candles),
      m5Sweeps: detectLiquiditySweeps(m5Candles),
      m5Fvgs: (m5Overlays as any).fvgs ?? [],
      h1Structure,
      h1Zones,
    };

    const currentPrice = m5Candles[m5Candles.length - 1].close;
    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice, source: m5Data.source, timeframe: "5m",
      time: m5Candles[m5Candles.length - 1].time,
    });

    let result;
    try {
      result = buildInstitutionalSignal({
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
    } catch (builderError: any) {
      console.error("Signal builder threw:", builderError);
      result = { setup: null, setups: [], reason: String(builderError?.message ?? builderError), notes: [] };
    }

    let finalSetup = result.setup;

    if (!finalSetup) {
      const atr = calcATR(m5Candles, 14);
      const dir: "long" | "short" =
        h1Structure.trend === "bullish" ? "long" :
        h1Structure.trend === "bearish" ? "short" :
        d1Structure.trend === "bullish" ? "long" :
        d1Structure.trend === "bearish" ? "short" :
        m5Candles[m5Candles.length - 1].close >= m5Candles[m5Candles.length - 1].open ? "long" : "short";
      const sign = dir === "long" ? -1 : 1;
      const entry = Number((currentPrice + sign * atr * 0.5).toFixed(5));
      const sl = dir === "long" ? entry - atr : entry + atr;
      const risk = Math.abs(entry - sl);
      const tpSign = dir === "long" ? 1 : -1;
      const tp1 = Number((entry + tpSign * risk * 1.5).toFixed(5));
      const tp2 = Number((entry + tpSign * risk * 2.5).toFixed(5));
      const tp3 = Number((entry + tpSign * risk * 3.0).toFixed(5));
      const tp4 = Number((entry + tpSign * risk * 4.0).toFixed(5));
      finalSetup = {
        pair, timeframe: "5m" as AnalysisTimeframe, timestamp: m5Candles[m5Candles.length - 1].time,
        direction: dir, orderType: "limit",
        signalLabel: dir === "long" ? "BUY LIMIT" : "SELL LIMIT",
        entry, stopLoss: sl, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
        riskPips: Math.round(risk / 0.0001),
        rewardPips: [1.5, 2.5, 3, 4] as [number, number, number, number],
        riskReward: ["1:1.5", "1:2.5", "1:3", "1:4"] as [string, string, string, string],
        zone: { type: dir === "long" ? "demand" : "supply", top: entry + atr * 0.5, bottom: entry - atr * 0.5, strength: 40, distanceToPrice: Math.abs(currentPrice - entry), formedAt: Date.now() - 60_000, source: "order-block" as const, invalidation: "close-beyond-zone" as const },
        entryCandle: { type: "institutional" as const, direction: dir === "long" ? "bullish" as const : "bearish" as const, probability: 40, reason: "ATR fallback" },
        confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: false, fvgNear: false, structureAligned: false, premiumDiscountAligned: false, liquiditySweepAligned: false, volumeProfileAligned: false, session: "OFF-HOURS", sessionFavorable: false },
        volumeProfile: null, fvgSignal: null, confidence: "MEDIUM" as const, score: 40,
        setupId: `fallback-${Date.now()}`,
        riskTimeframe: "5m" as AnalysisTimeframe, riskBasis: "ATR fallback",
        notes: [`Direction: ${dir.toUpperCase()}`, `ATR fallback entry: ${entry}`, `TP1 1.5R · TP2 2.5R · TP3 3R · TP4 4R`],
        fibonacci: null,
        confirmation: { status: "partial" as const, scoreAdjustment: 0 as const, supporting: 1, opposing: 0 as const, unavailable: 0, checks: [], notes: [] },
        institutional: null as any, priceVerification: verifiedPrice,
      };
    }

    const atr = calcATR(m5Candles, 14);
    if (finalSetup.direction === "long") {
      if (finalSetup.stopLoss >= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry - atr;
    } else {
      if (finalSetup.stopLoss <= finalSetup.entry) finalSetup.stopLoss = finalSetup.entry + atr;
    }
    const risk = Math.abs(finalSetup.entry - finalSetup.stopLoss);
    const tpSign = finalSetup.direction === "long" ? 1 : -1;
    finalSetup.takeProfit1 = Number((finalSetup.entry + tpSign * risk * 1.5).toFixed(5));
    finalSetup.takeProfit2 = Number((finalSetup.entry + tpSign * risk * 2.5).toFixed(5));
    finalSetup.takeProfit3 = Number((finalSetup.entry + tpSign * risk * 3.0).toFixed(5));
    finalSetup.takeProfit4 = Number((finalSetup.entry + tpSign * risk * 4.0).toFixed(5));

    const allSetups = result.setups && result.setups.length > 0 ? result.setups : [finalSetup];
    const primary = allSetups.find((s: any) => s.institutional?.signalRole === "primary-limit") || finalSetup;
    const paired = allSetups.find((s: any) => s.institutional?.signalRole === "paired-market") || null;

    // Re-enforce fixed R-multiples on the paired trade after any safety adjustment
    if (paired) {
      const pRisk = Math.abs(paired.entry - paired.stopLoss);
      const pSign = paired.direction === "long" ? 1 : -1;
      paired.takeProfit2 = Number((paired.entry + pSign * pRisk * 2.5).toFixed(5));
      paired.takeProfit3 = Number((paired.entry + pSign * pRisk * 3.0).toFixed(5));
      paired.takeProfit4 = Number((paired.entry + pSign * pRisk * 4.0).toFixed(5));
    }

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
        `H1 setup · M5 entry\n` +
        `Primary: ${primary.signalLabel} @ ${primary.entry}\n` +
        (paired ? `Paired: ${paired.signalLabel} @ current (TP = ${paired.takeProfit1}, SL = ${paired.stopLoss})\n` : "") +
        `TP1 1.5R: ${primary.takeProfit1}\n` +
        `TP2 2.5R: ${primary.takeProfit2}\n` +
        `TP3 3.0R: ${primary.takeProfit3}\n` +
        `TP4 4.0R: ${primary.takeProfit4}`,
      mtf,
      signal: mapSignal(primary),
      signals: allSetups.map(mapSignal),
    };

    try {
      await AnalysisEvent.create({
        userEmail: String((session as any)?.email ?? "unknown"),
        userName: String((session as any)?.name ?? ""),
        pair, timeframe: "5m",
        direction: primary.direction,
        tierAtTime: userTier,
      });
    } catch {}

    const email = String((session as any)?.email ?? "");
    const sessionIsAdmin =
      (session as any)?.isAdmin === true ||
      (email && isAdminEmail(email));

    if (sessionIsAdmin) {
      return NextResponse.json(payload);
    }

    return NextResponse.json(gateSignal(payload, userTier));
  } catch (error: any) {
    console.error("MTF Analysis error:", error);
    return NextResponse.json({ error: "Analysis failed", message: error?.message ?? String(error) }, { status: 500 });
  }
}