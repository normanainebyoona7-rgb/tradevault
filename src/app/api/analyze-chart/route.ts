
// src/app/api/analyze-chart/route.ts

import { NextResponse } from "next/server";

import { getSession } from "@/lib/auth/session";
import { getCandlesWithSource } from "@/lib/data/candles";

import {
  buildInstitutionalSignal,
  type MTFContext,
  type AnalysisTimeframe,
  type UsdStrength,
} from "@/lib/signal";

import { PAIRS } from "@/lib/pairs";
import { detectMarketStructure } from "@/lib/market-structure";

import {
  gateSignal,
  resolveTierFromDb,
} from "@/lib/subscription";

import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
import AnalysisEvent from "@/lib/models/analysis-event";

// ============================================================================
// CONFIGURATION
// ============================================================================

export const dynamic = "force-dynamic";

const USD_MAJORS = [
  "EUR/USD",
  "GBP/USD",
  "AUD/USD",
  "NZD/USD",
  "USD/JPY",
  "USD/CHF",
  "USD/CAD",
];

const ANALYSIS_TIMEFRAME: AnalysisTimeframe = "5m";

// ============================================================================
// USD STRENGTH CONTEXT
// ============================================================================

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
            ? String(
                detectMarketStructure(d1Candles).trend ??
                  "neutral",
              )
            : "neutral";

        const h4Trend =
          h4Candles.length >= 20
            ? String(
                detectMarketStructure(h4Candles).trend ??
                  "neutral",
              )
            : "neutral";

        const [, quote] = pair.split("/");
        const usdIsQuote = quote === "USD";

        let vote = 0;

        if (d1Trend === "bullish") {
          vote += usdIsQuote ? -1 : 1;
        }

        if (d1Trend === "bearish") {
          vote += usdIsQuote ? 1 : -1;
        }

        if (h4Trend === "bullish") {
          vote += usdIsQuote ? -1 : 1;
        }

        if (h4Trend === "bearish") {
          vote += usdIsQuote ? 1 : -1;
        }

        return {
          pair,
          d1: d1Trend,
          h4: h4Trend,
          vote,
        };
      } catch (error) {
        console.error(
          `[APA] USD strength failed for ${pair}:`,
          error,
        );

        return {
          pair,
          d1: "neutral",
          h4: "neutral",
          vote: 0,
        };
      }
    }),
  );

  const score = results.reduce(
    (sum, item) => sum + item.vote,
    0,
  );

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

// ============================================================================
// STRUCTURE HELPERS
// ============================================================================

function getStructure(candles: any[]) {
  if (!candles || candles.length < 20) {
    return {
      trend: "neutral",
    };
  }

  try {
    return detectMarketStructure(candles);
  } catch {
    return {
      trend: "neutral",
    };
  }
}

// ============================================================================
// POST
// ============================================================================

export async function POST(request: Request) {
  try {
    // ------------------------------------------------------------------------
    // 1. AUTHENTICATION
    // ------------------------------------------------------------------------

    const session = await getSession();

    if (!session) {
      return NextResponse.json(
        {
          error: "Unauthorized",
        },
        {
          status: 401,
        },
      );
    }

    // ------------------------------------------------------------------------
    // 2. DATABASE AND GLOBAL CONFIGURATION
    // ------------------------------------------------------------------------

    await dbConnect();

    const cfg = await getGlobalConfig();

    if (!cfg.aiEnabled) {
      return NextResponse.json(
        {
          error: "AI disabled",
          message: cfg.aiDisabledMessage,
        },
        {
          status: 423,
        },
      );
    }

    // ------------------------------------------------------------------------
    // 3. REQUEST VALIDATION
    // ------------------------------------------------------------------------

    const body = await request.json().catch(() => null);

    if (!body || typeof body !== "object") {
      return NextResponse.json(
        {
          error: "Invalid JSON",
        },
        {
          status: 400,
        },
      );
    }

    const pair = String(body.pair || "EUR/USD").trim();

    if (!PAIRS.includes(pair)) {
      return NextResponse.json(
        {
          error: "Unsupported pair",
          pair,
        },
        {
          status: 400,
        },
      );
    }

    const timeframe = ANALYSIS_TIMEFRAME;

    // ------------------------------------------------------------------------
    // 4. USER SUBSCRIPTION
    // ------------------------------------------------------------------------

    const userId =
      (session as any)?.userId ||
      (session as any)?.id ||
      (session as any)?.user?._id ||
      (session as any)?._id;

    const userTier = await resolveTierFromDb(
      String(userId || ""),
    );

    // ------------------------------------------------------------------------
    // 5. MULTI-TIMEFRAME CANDLE DATA
    // ------------------------------------------------------------------------

    const [
      d1Data,
      h4Data,
      h1Data,
      m15Data,
      m5Data,
      usdStrength,
    ] = await Promise.all([
      getCandlesWithSource(pair, "1D", 200),
      getCandlesWithSource(pair, "4H", 200),
      getCandlesWithSource(pair, "1H", 200),
      getCandlesWithSource(pair, "15m", 200),
      getCandlesWithSource(pair, timeframe, 300),
      buildUsdStrength(),
    ]);

    const d1Candles = (d1Data.candles ?? []).slice(-200);

    const h4Candles = (h4Data.candles ?? []).slice(-200);

    const h1Candles = (h1Data.candles ?? []).slice(-200);

    const m15Candles = (m15Data.candles ?? []).slice(-200);

    const m5Candles = (m5Data.candles ?? []).slice(-300);

    // ------------------------------------------------------------------------
    // 6. DATA VALIDATION
    // ------------------------------------------------------------------------

    if (m5Candles.length < 30) {
      return NextResponse.json(
        {
          status: "insufficient_data",
          error: "Insufficient M5 data",
          message:
            "At least 30 M5 candles are required for historical APA analysis.",
          analysis: null,
          signal: null,
          signals: [],
        },
        {
          status: 409,
        },
      );
    }

    // ------------------------------------------------------------------------
    // 7. MULTI-TIMEFRAME STRUCTURE
    // ------------------------------------------------------------------------

    const d1Structure = getStructure(d1Candles);

    const h4Structure = getStructure(h4Candles);

    const h1Structure = getStructure(h1Candles);

    const m15Structure = getStructure(m15Candles);

    const mtf: MTFContext = {
      d1Structure,
      h4Structure,
      h1Structure,
      m15Structure,
      usdStrength,
    };

    console.log(
      [
        `[APA Analysis] ${pair}`,
        `Timeframe=${timeframe}`,
        `USD=${usdStrength.bias}(${usdStrength.score})`,
        `D1=${d1Structure.trend}`,
        `H4=${h4Structure.trend}`,
        `H1=${h1Structure.trend}`,
        `M15=${m15Structure.trend}`,
        `Tier=${userTier}`,
      ].join(" | "),
    );

    // ------------------------------------------------------------------------
    // 8. CURRENT MARKET DATA
    // ------------------------------------------------------------------------

    const latestCandle =
      m5Candles[m5Candles.length - 1];

    const currentPrice = Number(latestCandle.close);

    if (
      !Number.isFinite(currentPrice) ||
      currentPrice <= 0
    ) {
      return NextResponse.json(
        {
          error: "Invalid market price",
          message:
            "The latest candle does not contain a valid closing price.",
        },
        {
          status: 409,
        },
      );
    }

    // ------------------------------------------------------------------------
    // 9. HISTORICAL APA ANALYSIS
    // ------------------------------------------------------------------------

    const result = buildInstitutionalSignal({
      pair,
      timeframe,
      candles: m5Candles,
      currentPrice,
      mtf,
      d1Candles,
      h4Candles,
      h1Candles,
      m15Candles,
    });

    if (!result.analysis) {
      return NextResponse.json(
        {
          status: "analysis_unavailable",
          strategy: "APA_HORIZONTAL_LEVELS",
          message: result.reason,
          analysis: null,
          signal: null,
          signals: [],
          currentPrice,
          mtf,
        },
        {
          status: 200,
        },
      );
    }

    // ------------------------------------------------------------------------
    // 10. ANALYSIS EVENT LOGGING
    // ------------------------------------------------------------------------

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

        direction: "neutral",

        tierAtTime: userTier,
      });
    } catch (error) {
      console.error(
        "[APA] AnalysisEvent logging failed:",
        error,
      );
    }

    // ------------------------------------------------------------------------
    // 11. RESPONSE
    // ------------------------------------------------------------------------

    const payload = {
      status: "analysis",

      strategy: "APA_HORIZONTAL_LEVELS",

      simulatedOnly: true,

      message:
        "Historical APA analysis completed. This response contains chart-study information, not trading instructions.",

      pair,

      timeframe,

      currentPrice,

      timestamp: result.analysis.timestamp,

      analysis: result.analysis,

      mtf,

      signal: null,

      signals: [],
    };

    // ------------------------------------------------------------------------
    // 12. ADMIN ACCESS
    // ------------------------------------------------------------------------

    const email = String(
      (session as any)?.email ?? "",
    );

    const sessionIsAdmin =
      (session as any)?.isAdmin === true ||
      (email && isAdminEmail(email));

    if (sessionIsAdmin) {
      return NextResponse.json(payload);
    }

    // ------------------------------------------------------------------------
    // 13. SUBSCRIPTION GATING
    // ------------------------------------------------------------------------

    return NextResponse.json(
      gateSignal(payload, userTier),
    );
  } catch (error: any) {
    console.error(
      "[APA analysis error]",
      error,
    );

    return NextResponse.json(
      {
        error: "APA analysis failed",
        message:
          error?.message ?? String(error),
      },
      {
        status: 500,
      },
    );
  }
}
