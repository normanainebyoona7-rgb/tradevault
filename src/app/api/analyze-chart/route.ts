// src/app/api/analyze-chart/route.ts
// H4 institutional bias, H1 supply/demand and liquidity setup, M15 confirmation.
// Analysis emits only BUY_LIMIT or SELL_LIMIT with H1 liquidity/ATR stops.
//
// Tier gating: free = TP1 only, vip = TP1+TP2, vvip = TP1..TP3 + descriptions.
// Admins (by email) bypass tier gating and always get vvip access.
// Enforcement happens server-side via gateSignal() — locked TPs never leave.
//
// Admin kill switch + ban: if Config.aiEnabled === false -> 423;
// if the user is banned -> 403. Neither changes AI logic.
// Activity logging: writes an AnalysisEvent doc (best-effort; never throws).

import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import {
  TIMEFRAME_SECONDS,
  getCandlesWithSource,
  getClosedCandles,
  type Candle,
} from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal } from "@/lib/signal";
import { getVerifiedPrice } from "@/lib/analysis";
import { PAIRS, formatPrice } from "@/lib/pairs";
import {
  buildSMCSignal,
  type SMCCandle,
  type SMCSignal,
} from "@/lib/smc-analysis";
import { activeKillzone } from "@/lib/market-structure";
import type { Overlays } from "@/lib/overlays";
import { gateSignal, resolveTier, normalizeTier, isAdminEmail } from "@/lib/subscription";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";
import AnalysisEvent from "@/lib/models/analysis-event";
import User from "@/lib/models/user";
import { createExecutableSignal } from "@/lib/broker/signal-execution";
import { sendTelegramSignal } from "@/lib/telegram";

const TIMEFRAMES = new Set(["1m", "5m", "15m", "30m", "1H", "4H", "1D"]);
const BIAS_TIMEFRAME = "4H" as const;
const SETUP_TIMEFRAME = "1H" as const;
const ENTRY_TIMEFRAME = "15m" as const;
const EXECUTION_TIMEFRAME = ENTRY_TIMEFRAME;
const RISK_TIMEFRAME = SETUP_TIMEFRAME;

function toSmcCandles(candles: ReturnType<typeof getClosedCandles>): SMCCandle[] {
  return candles.map((candle) => ({
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    is_green: candle.is_green,
  }));
}

function timeframeLabel(timeframe: string): string {
  if (/^\d+m$/.test(timeframe)) return `M${timeframe.slice(0, -1)}`;
  if (/^\d+H$/.test(timeframe)) return `H${timeframe.slice(0, -1)}`;
  if (/^\d+D$/.test(timeframe)) return `D${timeframe.slice(0, -1)}`;
  return timeframe;
}

function candlesClosedBy(
  candles: Candle[],
  timeframe: string,
  closeTime: number
): Candle[] {
  const seconds = TIMEFRAME_SECONDS[timeframe];
  return getClosedCandles(candles, timeframe)
    .filter((candle) => candle.time + seconds <= closeTime)
    .slice(-300);
}

function buildSmcPayload(
  pair: string,
  candles: SMCCandle[],
  overlays: Overlays,
  mtf5: SMCCandle[] | null = null,
  mtf15: SMCCandle[] | null = null
) {
  const smcSignal: SMCSignal | null =
    candles.length >= 50 ? buildSMCSignal(pair, candles, mtf5, mtf15) : null;

  return {
    direction: smcSignal?.direction ?? "neutral",
    score: smcSignal?.score ?? 0,
    confidence: smcSignal?.confidence ?? "NEUTRAL",
    confluences: (smcSignal?.confluences ?? [])
      .filter((line) => !/\b(?:SL|TPs?|TP[1-3])\b/i.test(line))
      .map((line) => line.replace(/^[^\p{L}\p{N}]+/u, "")),
    entry: smcSignal?.entry ?? null,
    stopLoss: smcSignal?.stopLoss ?? null,
    takeProfit1: smcSignal?.takeProfit1 ?? null,
    takeProfit2: smcSignal?.takeProfit2 ?? null,
    takeProfit3: smcSignal?.takeProfit3 ?? null,
    liquidityZones: smcSignal?.liquidityZones ?? overlays.liquidityZones,
    orderBlocks: smcSignal?.orderBlocks ?? overlays.orderBlocks,
    fvgs: smcSignal?.fvgs ?? overlays.fvgs,
    supplyDemandZones: smcSignal?.supplyDemandZones ?? overlays.smcSupplyDemand,
    structure: overlays.structure,
    premiumDiscount: overlays.premiumDiscount,
    liquiditySweeps: overlays.liquiditySweeps,
    volumeProfile: overlays.volumeProfile,
    killzone: activeKillzone(),
  };
}

async function logAnalysisEvent(args: {
  session: any;
  pair: string;
  timeframe: string;
  direction: string;
  tier: string;
}) {
  try {
    await dbConnect();
    await AnalysisEvent.create({
      userEmail: String(args.session?.email ?? "unknown"),
      userName: String(args.session?.name ?? ""),
      pair: args.pair,
      timeframe: args.timeframe,
      direction: args.direction,
      tierAtTime: args.tier,
    });
  } catch (e) {
    console.error("AnalysisEvent log failed (non-fatal):", e);
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    // ---- Admin kill switch + ban enforcement ----
    let dbUser: any = null;
    try {
      await dbConnect();
      const cfg = await getGlobalConfig();
      if (!cfg.aiEnabled) {
        return NextResponse.json(
          {
            error: "AI disabled",
            message:
              cfg.aiDisabledMessage ||
              "AI analysis is temporarily disabled by the administrator.",
          },
          { status: 423 }
        );
      }

      dbUser = await User.findOne({
        email: String((session as any)?.email ?? "").toLowerCase(),
      })
        .select("banned bannedReason tier planExpiry")
        .lean();

      if (dbUser?.banned) {
        return NextResponse.json(
          {
            error: "Account banned",
            message:
              dbUser.bannedReason ||
              "Your account has been banned by the administrator.",
          },
          { status: 403 }
        );
      }
    } catch (e) {
      console.error("Analysis access check failed:", e);
      return NextResponse.json(
        {
          error: "Analysis unavailable",
          message: "Account access could not be verified. Please try again.",
        },
        { status: 503 }
      );
    }

    const planActive =
      !dbUser?.planExpiry || new Date(dbUser.planExpiry).getTime() > Date.now();
    const userTier = isAdminEmail((session as any)?.email)
      ? resolveTier(session)
      : planActive
        ? normalizeTier(dbUser?.tier)
        : "free";

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json(
        { error: "Invalid request", message: "Send a chart analysis request." },
        { status: 400 }
      );
    }

    const pair = String(body.pair || "EUR/USD");
    const timeframe = String(body.timeframe || "1H");
    if (!PAIRS.includes(pair) || !TIMEFRAMES.has(timeframe)) {
      return NextResponse.json(
        { error: "Unsupported market", message: "Choose a supported pair and timeframe." },
        { status: 400 }
      );
    }

    const primaryPromise = getCandlesWithSource(pair, timeframe, 340);
    const h4Promise =
      timeframe === BIAS_TIMEFRAME
        ? primaryPromise
        : getCandlesWithSource(pair, BIAS_TIMEFRAME, 340);
    const h1Promise =
      timeframe === SETUP_TIMEFRAME
        ? primaryPromise
        : getCandlesWithSource(pair, SETUP_TIMEFRAME, 340);
    const m15Promise =
      timeframe === ENTRY_TIMEFRAME
        ? primaryPromise
        : getCandlesWithSource(pair, ENTRY_TIMEFRAME, 340);

    const [dataset, h4Dataset, h1Dataset, m15Dataset] = await Promise.all([
      primaryPromise,
      h4Promise,
      h1Promise,
      m15Promise,
    ]);
    const candles = getClosedCandles(dataset.candles, timeframe).slice(-300);
    if (candles.length < 50) {
      return NextResponse.json(
        {
          error: "Insufficient market data",
          message: `Not enough closed candles for ${pair} ${timeframe}.`,
        },
        { status: 409 }
      );
    }

    const chartLatest = candles[candles.length - 1];
    const chartAgeMs =
      Date.now() - (chartLatest.time + TIMEFRAME_SECONDS[timeframe]) * 1000;
    const chartStaleAfterMs =
      timeframe === "1D"
        ? 3 * 86400_000
        : Math.max(TIMEFRAME_SECONDS[timeframe] * 3000, 15 * 60_000);
    if (chartAgeMs > chartStaleAfterMs) {
      return NextResponse.json(
        {
          error: "Market data is stale",
          message: `The latest closed ${timeframe} candle is ${Math.round(chartAgeMs / 60000)} minutes old. Analysis is paused until fresh market data is available.`,
        },
        { status: 409 }
      );
    }

    const m15Closed = getClosedCandles(m15Dataset.candles, ENTRY_TIMEFRAME).slice(-300);
    if (m15Closed.length < 100) {
      return NextResponse.json(
        {
          error: "Insufficient M15 market data",
          message: `Not enough closed M15 candles to validate the ${pair} setup.`,
        },
        { status: 409 }
      );
    }

    const m15Latest = m15Closed[m15Closed.length - 1];
    const closeTime = m15Latest.time + TIMEFRAME_SECONDS[ENTRY_TIMEFRAME];
    const h4Candles = candlesClosedBy(h4Dataset.candles, BIAS_TIMEFRAME, closeTime);
    const h1Candles = candlesClosedBy(h1Dataset.candles, SETUP_TIMEFRAME, closeTime);
    const m15Candles = candlesClosedBy(m15Dataset.candles, ENTRY_TIMEFRAME, closeTime);

    for (const [label, timeframeCandles, timeframe] of [
      ["H4", h4Candles, BIAS_TIMEFRAME],
      ["H1", h1Candles, SETUP_TIMEFRAME],
      ["M15", m15Candles, ENTRY_TIMEFRAME],
    ] as const) {
      if (timeframeCandles.length < 100) {
        return NextResponse.json(
          {
            error: `Insufficient ${label} market data`,
            message: `Not enough closed ${label} candles for the institutional ${pair} analysis.`,
          },
          { status: 409 }
        );
      }
      const latestClosed = timeframeCandles[timeframeCandles.length - 1];
      const ageMs =
        closeTime * 1000 - (latestClosed.time + TIMEFRAME_SECONDS[timeframe]) * 1000;
      const maxAgeMs = TIMEFRAME_SECONDS[timeframe] * 1000 + 10 * 60_000;
      if (ageMs > maxAgeMs) {
        return NextResponse.json(
          {
            error: `${label} market data is stale`,
            message: `The latest closed ${label} candle is ${Math.round(ageMs / 60000)} minutes behind the M15 cutoff. No order was queued.`,
          },
          { status: 409 }
        );
      }
    }

    if (Date.now() - closeTime * 1000 > 2 * TIMEFRAME_SECONDS[ENTRY_TIMEFRAME] * 1000) {
      return NextResponse.json(
        {
          error: "M15 market data is stale",
          message: "The latest closed M15 candle is too old. No order was queued.",
        },
        { status: 409 }
      );
    }

    const marketCandle = m15Dataset.candles.at(-1);
    if (
      !marketCandle ||
      marketCandle.time < m15Latest.time ||
      !Number.isFinite(marketCandle.close) ||
      marketCandle.close <= 0
    ) {
      return NextResponse.json(
        {
          error: "Live price unavailable",
          message: "The latest M15 server candle does not contain a usable market price.",
        },
        { status: 409 }
      );
    }

    const verifiedPrice = await getVerifiedPrice(pair, {
      price: marketCandle.close,
      rawPrice: m15Dataset.basisAdjustment?.rawPrice,
      source: m15Dataset.source,
      timeframe: ENTRY_TIMEFRAME,
      time: marketCandle.time,
    });
    if (!verifiedPrice.ok) {
      return NextResponse.json(
        {
          error: "Price verification failed",
          message:
            verifiedPrice.reason ||
            "The M15 limit price could not be cross-validated. No trade was queued.",
        },
        { status: 409 }
      );
    }

    const currentPrice =
      verifiedPrice.comparisonSource !== "yahoo" &&
      verifiedPrice.comparisonPrice != null
        ? verifiedPrice.comparisonPrice
        : marketCandle.close;
    const h4Overlays = computeOverlays(pair, h4Candles);
    const h1Overlays = computeOverlays(pair, h1Candles);
    const m15Overlays = computeOverlays(pair, m15Candles);
    const result = buildInstitutionalSignal({
      pair,
      candles: { "4H": h4Candles, "1H": h1Candles, "15m": m15Candles },
      overlays: { "4H": h4Overlays, "1H": h1Overlays, "15m": m15Overlays },
      verifiedPrice,
      currentPrice,
    });

    if (!result.setup) {
      return NextResponse.json(
        {
          error: "No institutional setup",
          message: result.reason,
          strategy: {
            biasTimeframe: BIAS_TIMEFRAME,
            setupTimeframe: SETUP_TIMEFRAME,
            entryTimeframe: ENTRY_TIMEFRAME,
            liquidityTimeframe: RISK_TIMEFRAME,
          },
        },
        { status: 409 }
      );
    }
    const signal = result.setup;
    const smcBase = buildSmcPayload(pair, toSmcCandles(h1Candles), h1Overlays);
    const smc = {
      ...smcBase,
      direction: signal.direction,
      score: signal.score,
      confidence: signal.confidence,
      confluences: [...smcBase.confluences, ...signal.notes],
      mtfAlignment: signal.confirmation.status,
      confirmation: signal.confirmation,
    };
    const structureLine = h1Overlays.structure.lastEvent
      ? `${h1Overlays.structure.lastEvent.type} ${h1Overlays.structure.lastEvent.direction}`
      : `structure ${h1Overlays.structure.trend}`;
    const pdLine = h1Overlays.premiumDiscount
      ? `${h1Overlays.premiumDiscount.zone} (${(h1Overlays.premiumDiscount.position * 100).toFixed(0)}% of range)`
      : "range unknown";
    const priceCheck = `Verified: ${verifiedPrice.primarySource} vs ${verifiedPrice.comparisonSource} (${verifiedPrice.diffPct.toFixed(3)}% difference)`;
    const sourceLabel = m15Dataset.basisAdjustment
      ? "server Yahoo futures candles basis-aligned to Swissquote spot + independent price verification"
      : `server ${m15Dataset.source} candles`;
    const volumeLine = h1Overlays.volumeProfile
      ? `Volume profile (${h1Overlays.volumeProfile.source}): POC ${formatPrice(pair, h1Overlays.volumeProfile.poc)} | VAH ${formatPrice(pair, h1Overlays.volumeProfile.vah)} | VAL ${formatPrice(pair, h1Overlays.volumeProfile.val)}`
      : "Volume profile: unavailable";

    const isLong = signal.direction === "long";
    const zoneHeight = Math.abs(signal.zone!.top - signal.zone!.bottom);
    const swingStart = isLong
      ? h1Overlays.structure.lastSwingLow?.price ?? signal.zone!.bottom
      : h1Overlays.structure.lastSwingHigh?.price ?? signal.zone!.top;
    const swingEnd = isLong
      ? h1Overlays.structure.lastSwingHigh?.price ?? signal.zone!.top
      : h1Overlays.structure.lastSwingLow?.price ?? signal.zone!.bottom;
    const swingRange = Math.abs(swingEnd - swingStart);
    const fibDirection = isLong ? 1 : -1;

    const fibonacci = {
      swingStart,
      swingEnd,
      swingRange,
      ext_1_272: swingEnd + fibDirection * swingRange * 0.272,
      ext_1_618: swingEnd + fibDirection * swingRange * 0.618,
      ext_2_0: swingEnd + fibDirection * swingRange * 1.0,
      ret_0_236: swingEnd - fibDirection * swingRange * 0.236,
    };

    const sessionWeight =
      signal.confluences.session === "LONDON-NY OVERLAP"
        ? "Highest liquidity"
        : signal.confluences.session === "LONDON" ||
            signal.confluences.session === "NEW YORK"
          ? "High liquidity"
          : signal.confluences.session === "ASIAN"
            ? "Lower volatility"
            : "Reduced liquidity";

    const tradeManagement: string[] = [];
    if (isLong) {
      const breakEvenTrigger = signal.zone!.top + zoneHeight * 0.5;
      tradeManagement.push(
        `Move SL to break-even at ${formatPrice(pair, signal.entry)} after a closed candle above ${formatPrice(pair, breakEvenTrigger)}`
      );
      tradeManagement.push("Trail SL under new bullish large range candles");
    } else {
      const breakEvenTrigger = signal.zone!.bottom - zoneHeight * 0.5;
      tradeManagement.push(
        `Move SL to break-even at ${formatPrice(pair, signal.entry)} after a closed candle below ${formatPrice(pair, breakEvenTrigger)}`
      );
      tradeManagement.push("Trail SL above new bearish large range candles");
    }

    const uiOrderType = isLong ? "BUY_LIMIT" : "SELL_LIMIT";
    const uiOrderDesc = isLong
      ? "M15 Buy Limit — pending below price at an H4-aligned institutional demand zone"
      : "M15 Sell Limit — pending above price at an H4-aligned institutional supply zone";

    const direction = isLong ? "LONG" : "SHORT";

    const analysisText = `${signal.signalLabel} — ${pair} (${timeframe} chart; fixed institutional strategy)

H4: directional bias, market structure, premium/discount, major supply/demand
H1: validated institutional order block, displacement, FVG overlap, liquidity sweep, volume profile, stop liquidity
M15: confirmation and limit-entry timing
Execution: ${uiOrderType} only — no market-order conversion
Confirmation: ${signal.confirmation.status.toUpperCase()} — ${signal.confirmation.checks
      .map((check) => `${timeframeLabel(check.timeframe)} ${check.role} ${check.direction.toUpperCase()} (${check.score}/100)`)
      .join(", ")}
Stop timeframe: ${timeframeLabel(signal.riskTimeframe)} liquidity + ATR buffer
Targets: 1.0R / 1.5R / 3.0R from stop loss
Zone: ${signal.zone!.type.toUpperCase()} ${formatPrice(pair, signal.zone!.bottom)} - ${formatPrice(pair, signal.zone!.top)}
Zone source: ${signal.zone!.source}
Entry: ${formatPrice(pair, signal.entry)}
Stop loss (${timeframeLabel(signal.riskTimeframe)} liquidity + ATR buffer): ${formatPrice(pair, signal.stopLoss)}
TP1 (1.0R): ${formatPrice(pair, signal.takeProfit1)}
TP2 (1.5R): ${formatPrice(pair, signal.takeProfit2)}
TP3 (3.0R): ${formatPrice(pair, signal.takeProfit3)}

Confidence: ${signal.confidence} (${signal.score}/100)
Risk: ${signal.riskPips} pips
R:R = 1:${signal.riskReward[0]} / 1:${signal.riskReward[1]} / 1:${signal.riskReward[2]}

SMC/ICT: ${smc.direction.toUpperCase()} bias, ${smc.score}/100 (${smc.confidence})
Structure: ${structureLine}
Premium/discount: ${pdLine}
Killzone: ${smc.killzone.active ? smc.killzone.name : "No active killzone"}
${volumeLine}
Price check: ${priceCheck}`;

    const payload = {
      status: "signal",
      analysis: analysisText,
      smc: {
        ...smc,
        stopLoss: signal.stopLoss,
        takeProfit1: signal.takeProfit1,
        takeProfit2: signal.takeProfit2,
        takeProfit3: signal.takeProfit3,
        riskTimeframe: signal.riskTimeframe,
        riskBasis: signal.riskBasis,
      },
      signal: {
        direction: signal.direction,
        orderType: uiOrderType,
        orderTypeDescription: uiOrderDesc,
        signalLabel: signal.signalLabel,

        currentPrice,
        entryPrice: signal.entry,
        stopLossPrice: signal.stopLoss,
        takeProfit1Price: signal.takeProfit1,
        takeProfit2Price: signal.takeProfit2,
        takeProfit3Price: signal.takeProfit3,

        riskPips: signal.riskPips,
        rewardPips1: signal.rewardPips[0],
        rewardPips2: signal.rewardPips[1],
        rewardPips3: signal.rewardPips[2],

        riskReward1: signal.riskReward[0],
        riskReward2: signal.riskReward[1],
        riskReward3: signal.riskReward[2],

        confidence: signal.confidence,
        confidenceScore: signal.score,
        signalScore: signal.score,
        setupId: signal.setupId,
        candleTime: m15Latest.time,

        timeframe: ENTRY_TIMEFRAME,
        analysisTimeframe: timeframe,
        executionTimeframe: ENTRY_TIMEFRAME,
        riskTimeframe: signal.riskTimeframe,
        riskBasis: signal.riskBasis,
        confirmation: signal.confirmation,
        institutional: signal.institutional,
        dataSource: `${sourceLabel} (verified)`,
        status: "signal",

        zone: signal.zone,
        entrySignal: signal.entryCandle,
        confluences: signal.notes,
        candleCount: m15Candles.length,
        timeframeCandleCounts: {
          "4H": h4Candles.length,
          "1H": h1Candles.length,
          "15m": m15Candles.length,
        },
        confluenceBreakdown: signal.confluences,
        volumeProfile: signal.volumeProfile,

        fibonacci,
        positionSizing: {
          lots: null,
          note: "Lot size is calculated from the connected broker account and configured risk at execution.",
        },
        session: signal.confluences.session,
        sessionWeight,
        tradeManagement,
        priceVerification: signal.priceVerification,
      },
      direction,
    };

    await logAnalysisEvent({ session, pair, timeframe, direction, tier: userTier });

    let executionId: string | undefined;
    let executionStatus: string | undefined;
    let duplicate = false;
    if (body.autoExecute === true && isAdminEmail((session as any)?.email)) {
      try {
        const dedupeKey = signal.setupId.slice(0, 180);
        const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000);
        const queued = await createExecutableSignal({
          levels: {
            pair,
            direction: signal.direction,
            orderType: uiOrderType,
            entry: signal.entry,
            stopLoss: signal.stopLoss,
            takeProfit1: signal.takeProfit1,
            takeProfit2: signal.takeProfit2,
            takeProfit3: signal.takeProfit3,
          },
          dedupeKey,
          isAutoGenerated: true,
          source: "ai-analyze",
          createdBy: String((session as any)?.email ?? "admin"),
          expiresAt,
          metadata: {
            orderTypeDescription: uiOrderDesc,
            signalLabel: signal.signalLabel,
            zone: signal.zone,
            confidence: signal.confidence,
            score: signal.score,
            session: signal.confluences.session,
            timeframe: ENTRY_TIMEFRAME,
            analysisTimeframe: timeframe,
            executionTimeframe: ENTRY_TIMEFRAME,
            riskTimeframe: signal.riskTimeframe,
            notes: `AI ${timeframe} chart; H4 bias; H1 institutional setup/liquidity; M15 limit entry; ${signal.confirmation.status}; ${signal.riskBasis} SL/TP; ${priceCheck}`,
            institutional: signal.institutional,
          },
        });
        executionId = String(queued.order._id);
        executionStatus = queued.order.status;
        duplicate = queued.duplicate;

        if (!duplicate && process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHANNEL_ID) {
          try {
            await sendTelegramSignal({
              pair,
              direction: signal.direction,
              signalLabel: signal.signalLabel,
              orderType: uiOrderType,
              orderTypeDescription: uiOrderDesc,
              entry: String(signal.entry),
              stopLoss: String(signal.stopLoss),
              takeProfit1: String(signal.takeProfit1),
              takeProfit2: "",
              takeProfit3: "",
              isAutoGenerated: true,
              zone: signal.zone,
              confidence: signal.confidence,
              score: signal.score,
              session: signal.confluences.session,
            });
          } catch (telegramError) {
            console.error("AI signal Telegram delivery failed:", telegramError);
          }
        }
      } catch (queueError) {
        console.error("AI execution enqueue failed:", queueError);
        return NextResponse.json(
          {
            error: "Execution queue unavailable",
            message: "Analysis completed, but the trade was not queued. No order was sent.",
            analysis: payload,
          },
          { status: 503 }
        );
      }
    }

    return NextResponse.json({
      ...gateSignal(payload, userTier),
      executionId,
      executionStatus,
      executionQueued: executionStatus != null && ["pending", "claimed", "submitting"].includes(executionStatus),
      autoExecuted: !!executionId,
      duplicate,
    });
  } catch (error: any) {
    console.error("Analyze-chart error:", error);
    return NextResponse.json(
      {
        error: "Analysis failed",
        message: "The analysis service could not complete this request. Please try again.",
      },
      { status: 500 },
    );
  }
}