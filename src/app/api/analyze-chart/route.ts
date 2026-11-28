// src/app/api/analyze-chart/route.ts
// Analyzes a live chart with cross-source price verification, M5 execution setup,
// M15/H1/H4 confirmation, M5 liquidity/ATR stops, and R-multiple TPs.
// Orders emitted: BUY, SELL, BUY LIMIT, SELL LIMIT.
// Verified charts always stage an actionable setup; stale or unverified prices fail closed.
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
import { buildSignal } from "@/lib/signal";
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
const EXECUTION_TIMEFRAME = "5m";
const RISK_TIMEFRAME = "5m";
const CONFIRMATION_TIMEFRAMES = ["15m", "1H", "4H"] as const;

type ConfirmationTimeframe = (typeof CONFIRMATION_TIMEFRAMES)[number];
type TradeDirection = "long" | "short";

interface TimeframeConfirmation {
  timeframe: ConfirmationTimeframe;
  direction: "long" | "short" | "neutral";
  score: number;
  confidence: string;
  candleCount: number;
  available: boolean;
}

interface ConfirmationSummary {
  status: "strong" | "partial" | "mixed" | "conflict" | "unavailable";
  scoreAdjustment: number;
  supporting: number;
  opposing: number;
  unavailable: number;
  checks: TimeframeConfirmation[];
  notes: string[];
}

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

function buildConfirmationChecks(
  pair: string,
  candlesByTimeframe: Record<ConfirmationTimeframe, Candle[]>,
  closeTime: number
): TimeframeConfirmation[] {
  return CONFIRMATION_TIMEFRAMES.map((timeframe) => {
    const candles = candlesByTimeframe[timeframe];
    const latest = candles.at(-1);
    const latestCloseTime = latest
      ? (latest.time + TIMEFRAME_SECONDS[timeframe]) * 1000
      : 0;
    const fresh =
      latest != null &&
      closeTime - latestCloseTime <= TIMEFRAME_SECONDS[timeframe] * 1000 + 5 * 60_000;
    const smc = candles.length >= 50 && fresh
      ? buildSMCSignal(pair, toSmcCandles(candles))
      : null;
    return {
      timeframe,
      direction: smc?.direction ?? "neutral",
      score: smc?.score ?? 0,
      confidence: smc?.confidence ?? "NEUTRAL",
      candleCount: candles.length,
      available: smc != null,
    };
  });
}

function summarizeConfirmation(
  direction: TradeDirection,
  checks: TimeframeConfirmation[]
): ConfirmationSummary {
  const supporting = checks.filter((check) => check.direction === direction).length;
  const opposing = checks.filter(
    (check) => check.direction !== "neutral" && check.direction !== direction
  ).length;
  const unavailable = checks.length - supporting - opposing;

  let status: ConfirmationSummary["status"];
  let scoreAdjustment: number;
  if (supporting === checks.length) {
    status = "strong";
    scoreAdjustment = 15;
  } else if (supporting > 0 && opposing === 0) {
    status = "partial";
    scoreAdjustment = 8;
  } else if (supporting > 0 && opposing > 0) {
    status = "mixed";
    scoreAdjustment = -10;
  } else if (opposing > 0) {
    status = "conflict";
    scoreAdjustment = -20;
  } else {
    status = "unavailable";
    scoreAdjustment = 0;
  }

  const notes = checks.map((check) => {
    const bias = check.available
      ? check.direction === "neutral"
        ? "NEUTRAL"
        : check.direction.toUpperCase()
      : "UNAVAILABLE";
    return `${timeframeLabel(check.timeframe)} confirmation: ${bias} (${check.score}/100, ${check.candleCount} closed candles)`;
  });
  notes.push(
    `HTF confirmation: ${status} (${supporting} supporting, ${opposing} opposing, ${unavailable} unavailable)`
  );

  return { status, scoreAdjustment, supporting, opposing, unavailable, checks, notes };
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

    const executionTimeframe = EXECUTION_TIMEFRAME;
    const usesM5Execution = timeframe !== executionTimeframe;
    const primaryPromise = getCandlesWithSource(pair, timeframe, 340);
    const executionPromise =
      timeframe === executionTimeframe
        ? primaryPromise
        : getCandlesWithSource(pair, executionTimeframe, 340);
    const mtf15Promise =
      timeframe === "15m" ? primaryPromise : getCandlesWithSource(pair, "15m", 340);
    const h1Promise =
      timeframe === "1H" ? primaryPromise : getCandlesWithSource(pair, "1H", 340);
    const h4Promise =
      timeframe === "4H" ? primaryPromise : getCandlesWithSource(pair, "4H", 340);

    const [dataset, executionDataset, mtf15Dataset, h1Dataset, h4Dataset] =
      await Promise.all([
        primaryPromise,
        executionPromise,
        mtf15Promise,
        h1Promise,
        h4Promise,
      ]);
    const candles = getClosedCandles(dataset.candles, timeframe).slice(-300);
    const executionCandles = getClosedCandles(
      executionDataset.candles,
      executionTimeframe
    ).slice(-300);

    if (candles.length < 50) {
      return NextResponse.json(
        {
          error: "Insufficient market data",
          message: `Not enough closed candles for ${pair} ${timeframe}.`,
        },
        { status: 409 }
      );
    }

    const latest = candles[candles.length - 1];
    const candleAgeMs =
      Date.now() - (latest.time + TIMEFRAME_SECONDS[timeframe]) * 1000;
    const staleAfterMs =
      timeframe === "1D"
        ? 3 * 86400_000
        : Math.max(TIMEFRAME_SECONDS[timeframe] * 3000, 15 * 60_000);
    if (candleAgeMs > staleAfterMs) {
      return NextResponse.json(
        {
          error: "Market data is stale",
          message: `The latest closed ${timeframe} candle is ${Math.round(candleAgeMs / 60000)} minutes old. Analysis is paused until fresh market data is available.`,
        },
        { status: 409 }
      );
    }

    const marketCandle = dataset.candles.at(-1);
    if (
      !marketCandle ||
      marketCandle.time < latest.time ||
      !Number.isFinite(marketCandle.close) ||
      marketCandle.close <= 0
    ) {
      return NextResponse.json(
        {
          error: "Live price unavailable",
          message: "The latest server candle does not contain a usable market price.",
        },
        { status: 409 }
      );
    }

    if (executionCandles.length < 50) {
      return NextResponse.json(
        {
          error: "Insufficient M5 market data",
          message: `Not enough closed M5 candles to build the ${pair} order.`,
        },
        { status: 409 }
      );
    }

    const executionLatest = executionCandles[executionCandles.length - 1];
    const executionAgeMs =
      Date.now() - (executionLatest.time + TIMEFRAME_SECONDS[executionTimeframe]) * 1000;
    const executionStaleAfterMs = Math.max(
      TIMEFRAME_SECONDS[executionTimeframe] * 3000,
      15 * 60_000
    );
    if (executionAgeMs > executionStaleAfterMs) {
      return NextResponse.json(
        {
          error: "M5 market data is stale",
          message: `The latest closed M5 candle is ${Math.round(executionAgeMs / 60000)} minutes old. The MT5 order is paused until fresh M5 data is available.`,
        },
        { status: 409 }
      );
    }

    const executionMarketCandle = executionDataset.candles.at(-1);
    if (
      !executionMarketCandle ||
      executionMarketCandle.time < executionLatest.time ||
      !Number.isFinite(executionMarketCandle.close) ||
      executionMarketCandle.close <= 0
    ) {
      return NextResponse.json(
        {
          error: "M5 live price unavailable",
          message: "The latest M5 server candle does not contain a usable order price.",
        },
        { status: 409 }
      );
    }

    const executionVerified = await getVerifiedPrice(pair, {
      price: executionMarketCandle.close,
      rawPrice: executionDataset.basisAdjustment?.rawPrice,
      source: executionDataset.source,
      timeframe: executionTimeframe,
      time: executionMarketCandle.time,
    });
    if (!executionVerified.ok) {
      return NextResponse.json(
        {
          error: usesM5Execution ? "M5 price verification failed" : "Price verification failed",
          message:
            executionVerified.reason ||
            "The M5 order price could not be cross-validated. No trade was queued.",
        },
        { status: 409 }
      );
    }

    const currentPrice =
      executionVerified.comparisonSource !== "yahoo" &&
      executionVerified.comparisonPrice != null
        ? executionVerified.comparisonPrice
        : executionMarketCandle.close;
    const executionCloseTime =
      executionLatest.time + TIMEFRAME_SECONDS[executionTimeframe];
    const confirmationCandles: Record<ConfirmationTimeframe, Candle[]> = {
      "15m": candlesClosedBy(mtf15Dataset.candles, "15m", executionCloseTime),
      "1H": candlesClosedBy(h1Dataset.candles, "1H", executionCloseTime),
      "4H": candlesClosedBy(h4Dataset.candles, "4H", executionCloseTime),
    };
    const confirmationChecks = buildConfirmationChecks(
      pair,
      confirmationCandles,
      executionCloseTime * 1000
    );
    const executionOverlays = computeOverlays(pair, executionCandles);
    const smcBase = buildSmcPayload(
      pair,
      toSmcCandles(executionCandles),
      executionOverlays
    );
    const baseSignal = buildSignal(
      pair,
      executionTimeframe,
      executionCandles,
      executionOverlays,
      executionVerified,
      { direction: smcBase.direction, score: smcBase.score },
      currentPrice,
      executionLatest.close,
      { timeframe: RISK_TIMEFRAME, candles: executionCandles }
    );

    if (baseSignal.direction === "neutral") {
      return NextResponse.json(
        {
          error: "No tradeable setup",
          message:
            baseSignal.notes.find((note) => !note.startsWith("Neutral")) ||
            "The M5 chart does not contain enough market structure to stage a safe order.",
        },
        { status: 409 }
      );
    }

    const confirmation = summarizeConfirmation(baseSignal.direction, confirmationChecks);
    const confirmedScore = Math.min(
      100,
      Math.max(0, baseSignal.score + confirmation.scoreAdjustment)
    );
    const signal = {
      ...baseSignal,
      score: confirmedScore,
      confidence: confirmedScore >= 75 ? "HIGH" : confirmedScore >= 55 ? "MEDIUM" : "LOW",
      notes: [...baseSignal.notes, ...confirmation.notes],
      confirmation,
    } as const;
    const smcScore = Math.min(100, Math.max(0, smcBase.score + confirmation.scoreAdjustment));
    const smc = {
      ...smcBase,
      score: smcScore,
      confidence:
        smcBase.direction === "neutral"
          ? "NEUTRAL"
          : smcScore >= 70
            ? "HIGH"
            : smcScore >= 50
              ? "MEDIUM"
              : "LOW",
      confluences: [...smcBase.confluences, ...confirmation.notes],
      mtfAlignment: confirmation.status,
      confirmation,
    };
    const structureLine = executionOverlays.structure.lastEvent
      ? `${executionOverlays.structure.lastEvent.type} ${executionOverlays.structure.lastEvent.direction}`
      : `structure ${executionOverlays.structure.trend}`;
    const pdLine = executionOverlays.premiumDiscount
      ? `${executionOverlays.premiumDiscount.zone} (${(executionOverlays.premiumDiscount.position * 100).toFixed(0)}% of range)`
      : "range unknown";
    const priceCheck = `Verified: ${executionVerified.primarySource} vs ${executionVerified.comparisonSource} (${executionVerified.diffPct.toFixed(3)}% difference)`;
    const sourceLabel = executionDataset.basisAdjustment
      ? "server Yahoo futures candles basis-aligned to Swissquote spot + independent price verification"
      : `server ${executionDataset.source} candles`;
    const volumeLine = executionOverlays.volumeProfile
      ? `Volume profile (${executionOverlays.volumeProfile.source}): POC ${formatPrice(pair, executionOverlays.volumeProfile.poc)} | VAH ${formatPrice(pair, executionOverlays.volumeProfile.vah)} | VAL ${formatPrice(pair, executionOverlays.volumeProfile.val)}`
      : "Volume profile: unavailable";

    const isLong = signal.direction === "long";
    const zoneHeight = Math.abs(signal.zone!.top - signal.zone!.bottom);
    const swingStart = isLong
      ? executionOverlays.structure.lastSwingLow?.price ?? signal.zone!.bottom
      : executionOverlays.structure.lastSwingHigh?.price ?? signal.zone!.top;
    const swingEnd = isLong
      ? executionOverlays.structure.lastSwingHigh?.price ?? signal.zone!.top
      : executionOverlays.structure.lastSwingLow?.price ?? signal.zone!.bottom;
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

    let uiOrderType: string;
    let uiOrderDesc: string;

    if (signal.orderType === "market") {
      uiOrderType = isLong ? "MARKET_BUY" : "MARKET_SELL";
      uiOrderDesc = isLong
        ? `${usesM5Execution ? "M5 " : ""}Market Buy — enter now`
        : `${usesM5Execution ? "M5 " : ""}Market Sell — enter now`;
    } else {
      uiOrderType = isLong ? "BUY_LIMIT" : "SELL_LIMIT";
      uiOrderDesc = isLong
        ? `${usesM5Execution ? "M5 " : ""}Buy Limit — place pending below price`
        : `${usesM5Execution ? "M5 " : ""}Sell Limit — place pending above price`;
    }

    const direction = isLong ? "LONG" : "SHORT";

    const analysisText = `${signal.signalLabel} — ${pair} (${timeframe} analysis → ${executionTimeframe} order)

Order timeframe: ${executionTimeframe}
Confirmation: ${signal.confirmation.status.toUpperCase()} — ${signal.confirmation.checks
      .map((check) => `${timeframeLabel(check.timeframe)} ${check.available ? check.direction.toUpperCase() : "UNAVAILABLE"} (${check.score}/100)`)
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
        candleTime: executionLatest.time,

        timeframe: executionTimeframe,
        analysisTimeframe: timeframe,
        executionTimeframe,
        riskTimeframe: signal.riskTimeframe,
        riskBasis: signal.riskBasis,
        confirmation: signal.confirmation,
        dataSource: `${sourceLabel} (verified)`,
        status: "signal",

        zone: signal.zone,
        entrySignal: signal.entryCandle,
        confluences: signal.notes,
        candleCount: executionCandles.length,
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
        const expiresAt = new Date(
          Date.now() + (signal.orderType === "market" ? 5 : 30) * 60 * 1000
        );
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
            timeframe: executionTimeframe,
            analysisTimeframe: timeframe,
            executionTimeframe,
            riskTimeframe: signal.riskTimeframe,
            notes: `AI ${timeframe} analysis; ${executionTimeframe} order; HTF ${signal.confirmation.status}; ${signal.riskBasis} SL/TP; ${priceCheck}`,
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