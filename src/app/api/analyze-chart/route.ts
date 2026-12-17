// src/app/api/analyze-chart/route.ts

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import {
  buildInstitutionalSignal,
  type MTFContext,
  type AnalysisTimeframe,
  type TradingSignal,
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
import AutoSignal from "@/lib/models/auto-signal";

const USD_MAJORS = [
  "EUR/USD",
  "GBP/USD",
  "AUD/USD",
  "NZD/USD",
  "USD/JPY",
  "USD/CHF",
  "USD/CAD",
];

const VALID_TIMEFRAMES: AnalysisTimeframe[] = [
  "1m",
  "5m",
  "15m",
  "30m",
  "1H",
  "4H",
  "1D",
];

async function buildUsdStrength(): Promise<UsdStrength> {
  const results = await Promise.all(
    USD_MAJORS.map(async (pair) => {
      try {
        const [d1, h4] = await Promise.all([
          getCandlesWithSource(pair, "1D", 120),
          getCandlesWithSource(pair, "4H", 120),
        ]);

        const d1Candles = (d1.candles ?? []).slice(-120);
        const h4Candles = (h4.candles ?? []).slice(-120);

        const d1Trend =
          d1Candles.length >= 20
            ? String(detectMarketStructure(d1Candles).trend ?? "neutral")
            : "neutral";

        const h4Trend =
          h4Candles.length >= 20
            ? String(detectMarketStructure(h4Candles).trend ?? "neutral")
            : "neutral";

        const [, quote] = pair.split("/");
        const usdIsQuote = quote === "USD";

        let vote = 0;

        if (d1Trend === "bullish") vote += usdIsQuote ? -1 : 1;
        if (d1Trend === "bearish") vote += usdIsQuote ? 1 : -1;

        if (h4Trend === "bullish") vote += usdIsQuote ? -1 : 1;
        if (h4Trend === "bearish") vote += usdIsQuote ? 1 : -1;

        return {
          pair,
          d1: d1Trend,
          h4: h4Trend,
          vote,
        };
      } catch {
        return {
          pair,
          d1: "neutral",
          h4: "neutral",
          vote: 0,
        };
      }
    }),
  );

  const score = results.reduce((sum, item) => sum + item.vote, 0);

  const bias: UsdStrength["bias"] =
    score >= 4
      ? "usd-strong"
      : score <= -4
        ? "usd-weak"
        : "mixed";

  return {
    score,
    bias,
    details: results,
  };
}

function signalKeyFrom(signal: TradingSignal, timeframe: string): string {
  return [
    signal.pair,
    timeframe,
    signal.direction,
    Number(signal.entry).toFixed(5),
    Number(signal.stopLoss).toFixed(5),
  ].join("|");
}

function isValidLimitSetup(signal: TradingSignal | null): boolean {
  if (!signal) return false;

  if (signal.orderType !== "limit") return false;

  if (
    signal.signalLabel !== "BUY LIMIT" &&
    signal.signalLabel !== "SELL LIMIT"
  ) {
    return false;
  }

  if (
    signal.direction !== "long" &&
    signal.direction !== "short"
  ) {
    return false;
  }

  if (
    signal.direction === "long" &&
    signal.signalLabel !== "BUY LIMIT"
  ) {
    return false;
  }

  if (
    signal.direction === "short" &&
    signal.signalLabel !== "SELL LIMIT"
  ) {
    return false;
  }

  const prices = [
    signal.entry,
    signal.stopLoss,
    signal.takeProfit1,
    signal.takeProfit2,
    signal.takeProfit3,
  ];

  if (!prices.every((price) => Number.isFinite(Number(price)))) {
    return false;
  }

  if (
    Number(signal.entry) <= 0 ||
    Number(signal.stopLoss) <= 0 ||
    Number(signal.takeProfit1) <= 0 ||
    Number(signal.takeProfit2) <= 0 ||
    Number(signal.takeProfit3) <= 0
  ) {
    return false;
  }

  if (signal.direction === "long") {
    return (
      signal.stopLoss < signal.entry &&
      signal.takeProfit1 > signal.entry &&
      signal.takeProfit2 > signal.takeProfit1 &&
      signal.takeProfit3 > signal.takeProfit2
    );
  }

  return (
    signal.stopLoss > signal.entry &&
    signal.takeProfit1 < signal.entry &&
    signal.takeProfit2 < signal.takeProfit1 &&
    signal.takeProfit3 < signal.takeProfit2
  );
}

function mapSignal(signal: TradingSignal) {
  return {
    direction: signal.direction,

    orderType: "limit",

    orderTypeDescription:
      "APA Horizontal-Level Pending Limit Proposal",

    signalLabel: signal.signalLabel,

    entryPrice: signal.entry,
    stopLossPrice: signal.stopLoss,

    takeProfit1Price: signal.takeProfit1,
    takeProfit2Price: signal.takeProfit2,
    takeProfit3Price: signal.takeProfit3,

    riskPips: signal.riskPips,
    rewardPips: signal.rewardPips,
    riskReward: signal.riskReward,

    confidence: signal.confidence,
    confidenceScore: signal.score,

    notes: signal.notes,

    institutional: {
      ...signal.institutional,
      strategy: "APA_HORIZONTAL_LEVELS" as const,
      simulatedOnly: true as const,
    },

    fibonacci: signal.fibonacci,

    setupId: `apa-${Date.now()}`,

    zone: signal.zone,

    simulatedOnly: true,
  };
}

export async function POST(request: Request) {
  try {
    // --------------------------------------------------
    // AUTHENTICATION
    // --------------------------------------------------

    const session = await getSession();

    if (!session) {
      return NextResponse.json(
        { error: "Unauthorized" },
        { status: 401 },
      );
    }

    // --------------------------------------------------
    // DATABASE AND GLOBAL CONFIGURATION
    // --------------------------------------------------

    await dbConnect();

    const cfg = await getGlobalConfig();

    if (!cfg.aiEnabled) {
      return NextResponse.json(
        {
          error: "AI disabled",
          message: cfg.aiDisabledMessage,
        },
        { status: 423 },
      );
    }

    // --------------------------------------------------
    // REQUEST VALIDATION
    // --------------------------------------------------

    const body = await request.json().catch(() => null);

    if (!body) {
      return NextResponse.json(
        { error: "Invalid JSON" },
        { status: 400 },
      );
    }

    const pair = String(body.pair || "EUR/USD");

    const requestedTimeframe = String(body.timeframe || "5m");

    const timeframe: AnalysisTimeframe = VALID_TIMEFRAMES.includes(
      requestedTimeframe as AnalysisTimeframe,
    )
      ? (requestedTimeframe as AnalysisTimeframe)
      : "5m";

    const autoSave = body.autoSave === true;

    const userId =
      (session as any)?.userId ||
      (session as any)?.id ||
      (session as any)?.user?._id ||
      (session as any)?._id;

    const userTier = await resolveTierFromDb(
      String(userId || ""),
    );

    if (!PAIRS.includes(pair)) {
      return NextResponse.json(
        { error: "Unsupported pair" },
        { status: 400 },
      );
    }

    // --------------------------------------------------
    // MULTI-TIMEFRAME CANDLE DATA
    // --------------------------------------------------

    const [
      d1Data,
      h4Data,
      h1Data,
      m15Data,
      scanData,
      m1Data,
      usdStrength,
    ] = await Promise.all([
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
    const scanCandles = (scanData.candles ?? []).slice(-300);
    const m1Candles = (m1Data.candles ?? []).slice(-200);

    if (scanCandles.length < 20) {
      return NextResponse.json(
        {
          status: "neutral",
          error: `Insufficient ${timeframe} data`,
          message: "Not enough candles for APA horizontal-level analysis.",
          signal: null,
          signals: [],
        },
        { status: 409 },
      );
    }

    // --------------------------------------------------
    // MARKET STRUCTURE
    // --------------------------------------------------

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

    // --------------------------------------------------
    // OVERLAYS AND HORIZONTAL-LEVEL ANALYSIS INPUTS
    // --------------------------------------------------

    const scanOverlays = computeOverlays(pair, scanCandles);

    const m15Overlays =
      m15Candles.length >= 20
        ? computeOverlays(pair, m15Candles)
        : undefined;

    const vp = (scanOverlays as any).volumeProfile ?? null;

    const mtf: MTFContext = {
      d1Structure,
      h4Structure,
      h1Structure,

      h1Zones: [],

      m15Structure,

      m15Zones: (m15Overlays as any)?.sdZones ?? [],

      fvgs: (scanOverlays as any).fvgs ?? [],

      orderBlocks: (scanOverlays as any).orderBlocks ?? [],

      liquiditySweeps:
        (scanOverlays as any).liquiditySweeps ?? [],

      usdStrength,
    };

    console.log(
      `[APA-analyze] ${pair} ${timeframe} · ` +
        `strategy=APA_HORIZONTAL_LEVELS · ` +
        `USD=${usdStrength.bias}(${usdStrength.score}) · ` +
        `D1=${d1Structure.trend} · ` +
        `H4=${h4Structure.trend} · ` +
        `H1=${h1Structure.trend} · ` +
        `M15=${m15Structure?.trend ?? "n/a"} · ` +
        `POC=${vp?.poc ?? "n/a"} · ` +
        `tier=${userTier}`,
    );

    // --------------------------------------------------
    // VERIFIED CURRENT PRICE
    // --------------------------------------------------

    const latestCandle = scanCandles[scanCandles.length - 1];

    const currentPrice = latestCandle.close;

    const verifiedPrice = await getVerifiedPrice(pair, {
      price: currentPrice,
      source: scanData.source,
      timeframe,
      time: latestCandle.time,
    });

    // --------------------------------------------------
    // ORDER FLOW
    // --------------------------------------------------

    const orderFlow = computeOrderFlow(scanCandles, 20);

    // --------------------------------------------------
    // APA SIGNAL GENERATION
    // --------------------------------------------------

    const result = buildInstitutionalSignal({
      pair,
      timeframe,

      candles: scanCandles,

      overlays: scanOverlays,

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

      lockedSetup: null,

      orderFlow,
    });

    // --------------------------------------------------
    // NO VALID SETUP
    // --------------------------------------------------

    if (!result.setup) {
      return NextResponse.json({
        status: "neutral",

        strategy: "APA_HORIZONTAL_LEVELS",

        simulatedOnly: true,

        message:
          result.reason ||
          "APA analysis completed. No sufficiently supported limit-order proposal was identified.",

        currentPrice,

        mtf,

        signal: null,

        signals: [],
      });
    }

    const primary = result.setup;

    // --------------------------------------------------
    // STRICT LIMIT-ONLY VALIDATION
    // --------------------------------------------------

    if (!isValidLimitSetup(primary)) {
      console.warn(
        `[APA-analyze] Rejected non-limit or invalid setup for ${pair}`,
      );

      return NextResponse.json({
        status: "neutral",

        strategy: "APA_HORIZONTAL_LEVELS",

        simulatedOnly: true,

        message:
          "Analysis completed, but the proposed setup did not pass APA limit-order validation.",

        currentPrice,

        mtf,

        signal: null,

        signals: [],
      });
    }

    // --------------------------------------------------
    // AUTO-SAVE SIMULATED APA PROPOSAL
    // --------------------------------------------------

    if (autoSave) {
      try {
        const key = signalKeyFrom(primary, timeframe);

        const existing = await AutoSignal.findOne({
          signalKey: key,

          status: {
            $in: [
              "active",
              "hit_tp1",
              "hit_tp2",
              "hit_tp3",
            ],
          },
        });

        if (!existing) {
          const zone = primary.zone
            ? {
                top: primary.zone.top,
                bottom: primary.zone.bottom,
                type: primary.zone.type,
                formedAt: Number(
                  primary.zone.formedAt ?? Date.now(),
                ),
                index: primary.zone.index,
              }
            : null;

          await AutoSignal.create({
            pair: primary.pair,

            timeframe,

            direction: primary.direction,

            orderType: "limit",

            signalLabel: primary.signalLabel,

            entry: primary.entry,

            stopLoss: primary.stopLoss,

            takeProfit1: primary.takeProfit1,
            takeProfit2: primary.takeProfit2,
            takeProfit3: primary.takeProfit3,

            takeProfit4: 0,

            riskPips: primary.riskPips,
            rewardPips: primary.rewardPips,
            riskReward: primary.riskReward,

            confidence: primary.confidence,
            score: primary.score,

            zone,

            fibonacci: primary.fibonacci,

            institutional: {
              ...primary.institutional,
              strategy: "APA_HORIZONTAL_LEVELS",
              simulatedOnly: true,
            },

            notes: primary.notes,

            status: "active",

            expiresAt: new Date(
              Date.now() + 24 * 60 * 60 * 1000,
            ),

            signalKey: key,

            source: "live-candle",
          });
        }
      } catch (err) {
        console.error(
          "[APA-analyze] autoSave failed:",
          err,
        );
      }
    }

    // --------------------------------------------------
    // RESPONSE MAPPING
    // --------------------------------------------------

    const mappedSignal = mapSignal(primary);

    const payload = {
      status: "signal",

      strategy: "APA_HORIZONTAL_LEVELS",

      simulatedOnly: true,

      analysis:
        `APA ${primary.signalLabel}\n` +
        `Entry: ${primary.entry}\n` +
        `SL: ${primary.stopLoss}\n` +
        `TP1: ${primary.takeProfit1}\n` +
        `TP2: ${primary.takeProfit2}\n` +
        `TP3: ${primary.takeProfit3}`,

      currentPrice,

      mtf,

      signal: mappedSignal,

      signals: [mappedSignal],
    };

    // --------------------------------------------------
    // ANALYSIS EVENT LOGGING
    // --------------------------------------------------

    try {
      await AnalysisEvent.create({
        userEmail: String(
          (session as any)?.email ?? "unknown",
        ),

        userName: String(
          (session as any)?.name ?? "",
        ),

        pair,

        timeframe,

        direction: primary.direction,

        tierAtTime: userTier,
      });
    } catch (err) {
      console.error(
        "[APA-analyze] AnalysisEvent logging failed:",
        err,
      );
    }

    // --------------------------------------------------
    // SUBSCRIPTION GATING
    // --------------------------------------------------

    const email = String(
      (session as any)?.email ?? "",
    );

    const sessionIsAdmin =
      (session as any)?.isAdmin === true ||
      (email && isAdminEmail(email));

    if (sessionIsAdmin) {
      return NextResponse.json(payload);
    }

    return NextResponse.json(
      gateSignal(payload, userTier),
    );
  } catch (error: any) {
    console.error(
      "APA analysis error:",
      error,
    );

    return NextResponse.json(
      {
        error: "APA analysis failed",
        message: error?.message ?? String(error),
      },
      { status: 500 },
    );
  }
}