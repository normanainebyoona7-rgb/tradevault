// src/app/api/analyze-chart/route.ts
// Selected-timeframe SMC, order-block, supply/demand, and volume-profile/POC analysis.
// Analysis emits only BUY_LIMIT or SELL_LIMIT with selected-timeframe liquidity/ATR stops.
//
// Tier gating: free = TP1 only, vip = TP1+TP2, vvip = TP1..TP4 + descriptions.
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
} from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { buildInstitutionalSignal, type AnalysisTimeframe } from "@/lib/signal";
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
      .filter((line) => !/\b(?:SL|TPs?|TP[1-4])\b/i.test(line))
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

    const dataset = await getCandlesWithSource(pair, timeframe, 340);
    const candles = getClosedCandles(dataset.candles, timeframe).slice(-300);
    if (candles.length < 120) {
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

    const marketCandle = dataset.candles.at(-1);
    if (
      !marketCandle ||
      marketCandle.time < chartLatest.time ||
      !Number.isFinite(marketCandle.close) ||
      marketCandle.close <= 0
    ) {
      return NextResponse.json(
        {
          error: "Live price unavailable",
          message: `The latest ${timeframe} server candle does not contain a usable market price.`,
        },
        { status: 409 }
      );
    }

    const verifiedPrice = await getVerifiedPrice(pair, {
      price: marketCandle.close,
      rawPrice: dataset.basisAdjustment?.rawPrice,
      source: dataset.source,
      timeframe,
      time: marketCandle.time,
    });
    if (!verifiedPrice.ok) {
      return NextResponse.json(
        {
          error: "Price verification failed",
          message:
            verifiedPrice.reason ||
            `The ${timeframe} limit price could not be cross-validated. No trade was queued.`,
        },
        { status: 409 }
      );
    }

    const currentPrice =
      verifiedPrice.comparisonSource !== "yahoo" &&
      verifiedPrice.comparisonPrice != null
        ? verifiedPrice.comparisonPrice
        : marketCandle.close;
    const overlays = computeOverlays(pair, candles);
    const result = buildInstitutionalSignal({
      pair,
      timeframe: timeframe as AnalysisTimeframe,
      candles,
      overlays,
      verifiedPrice,
      currentPrice,
    });

    if (!result.setup) {
      return NextResponse.json(
        {
          error: "No valid order-block setup",
          message: result.reason,
          strategy: {
            analysisTimeframe: timeframe,
            setupTimeframe: timeframe,
            entryTimeframe: timeframe,
            liquidityTimeframe: timeframe,
          },
        },
        { status: 409 }
      );
    }

    const signalPayloads = result.setups.map((signal) => {
      const smcBase = buildSmcPayload(pair, toSmcCandles(candles), overlays);
      const smc = {
        ...smcBase,
        direction: signal.direction,
        score: signal.score,
        confidence: signal.confidence,
        confluences: [...smcBase.confluences, ...signal.notes],
        mtfAlignment: signal.confirmation.status,
        confirmation: signal.confirmation,
      };
      const structureLine = overlays.structure.lastEvent
        ? `${overlays.structure.lastEvent.type} ${overlays.structure.lastEvent.direction}`
        : `structure ${overlays.structure.trend}`;
      const pdLine = overlays.premiumDiscount
        ? `${overlays.premiumDiscount.zone} (${(overlays.premiumDiscount.position * 100).toFixed(0)}% of range)`
        : "range unknown";
      const priceCheck = `Verified: ${verifiedPrice.primarySource} vs ${verifiedPrice.comparisonSource} (${verifiedPrice.diffPct.toFixed(3)}% difference)`;
      const sourceLabel = dataset.basisAdjustment
        ? "server Yahoo futures candles basis-aligned to Swissquote spot + independent price verification"
        : `server ${dataset.source} candles`;
      const volumeLine = overlays.volumeProfile
        ? `Volume profile (${overlays.volumeProfile.source}): POC ${formatPrice(pair, overlays.volumeProfile.poc)} | VAH ${formatPrice(pair, overlays.volumeProfile.vah)} | VAL ${formatPrice(pair, overlays.volumeProfile.val)}`
        : "Volume profile: unavailable";

      const isLong = signal.direction === "long";
      const zoneHeight = Math.abs(signal.zone!.top - signal.zone!.bottom);
      const fib = signal.fibonacci;
      const swingStart = fib
        ? fib.swingLow
        : isLong
          ? overlays.structure.lastSwingLow?.price ?? signal.zone!.bottom
          : overlays.structure.lastSwingHigh?.price ?? signal.zone!.top;
      const swingEnd = fib
        ? fib.swingHigh
        : isLong
          ? overlays.structure.lastSwingHigh?.price ?? signal.zone!.top
          : overlays.structure.lastSwingLow?.price ?? signal.zone!.bottom;
      const swingRange = Math.abs(swingEnd - swingStart);
      const fibDirection = isLong ? 1 : -1;

      const fibonacci = {
        swingStart,
        swingEnd,
        swingRange,
        retracement: fib?.retracement ?? signal.entry,
        direction: signal.direction,
        ext_1_272: swingEnd + fibDirection * swingRange * 0.272,
        ext_1_618: swingEnd + fibDirection * swingRange * 0.618,
        ext_2_0: swingEnd + fibDirection * swingRange * 1.0,
        ext_2_618: swingEnd + fibDirection * swingRange * 1.618,
        ret_0_236: swingEnd - fibDirection * swingRange * 0.236,
      };

      const fvgSignal = signal.fvgSignal;
      const fvgLine = fvgSignal
        ? `FVG retest: ${fvgSignal.type} ${formatPrice(pair, fvgSignal.bottom)} → ${formatPrice(pair, fvgSignal.top)} (score ${fvgSignal.score}/100, ${[
            fvgSignal.retested ? "retested" : null,
            fvgSignal.respected ? "respected" : null,
            fvgSignal.fresh ? "fresh" : null,
            fvgSignal.confluentWithOB ? "OB-overlap" : null,
          ].filter(Boolean).join(", ")})`
        : "FVG retest: not confirmed";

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
        ? `${timeframe} Buy Limit — pending below price at a validated ${timeframe} demand order block`
        : `${timeframe} Sell Limit — pending above price at a validated ${timeframe} supply order block`;

      const direction = isLong ? "LONG" : "SHORT";

      const analysisText = `${signal.signalLabel} — ${pair} (${timeframe} selected-timeframe analysis)

${timeframe} SMC: market structure, displacement${signal.institutional.gates.fvgOverlap ? ", FVG overlap" : ""}${signal.institutional.gates.liquiditySweep ? ", liquidity sweep/reclaim" : ""}
${timeframe} order block: ${signal.institutional.selection === "best-valid" ? "best valid fallback" : "institutional validation"}
${fvgLine}
Volume profile: ${signal.institutional.pocEntry ? "POC entry inside the order block" : "POC context; 25% order-block entry"}
Execution: ${uiOrderType} only — no market-order conversion
Confirmation: ${signal.confirmation.status.toUpperCase()} — ${signal.confirmation.checks
        .map((check) => `${timeframeLabel(check.timeframe)} ${check.role} ${check.direction.toUpperCase()} (${check.score}/100)`)
        .join(", ")}
Stop timeframe: ${timeframeLabel(signal.riskTimeframe)} liquidity + ATR buffer
Targets: TP1-3 = 1.0R / 1.5R / 3.0R; TP4 = 2.618 fib extension
Zone: ${signal.zone!.type.toUpperCase()} ${formatPrice(pair, signal.zone!.bottom)} - ${formatPrice(pair, signal.zone!.top)}
Zone source: ${signal.zone!.source}
Entry: ${formatPrice(pair, signal.entry)}
Stop loss (${timeframeLabel(signal.riskTimeframe)} liquidity + ATR buffer): ${formatPrice(pair, signal.stopLoss)}
TP1 (1.0R): ${formatPrice(pair, signal.takeProfit1)}
TP2 (1.5R): ${formatPrice(pair, signal.takeProfit2)}
TP3 (3.0R): ${formatPrice(pair, signal.takeProfit3)}
TP4 (2.618 fib): ${formatPrice(pair, signal.takeProfit4)}

Confidence: ${signal.confidence} (${signal.score}/100)
Risk: ${signal.riskPips} pips
R:R = 1:${signal.riskReward[0]} / 1:${signal.riskReward[1]} / 1:${signal.riskReward[2]} / 1:${signal.riskReward[3]}

SMC/ICT: ${smc.direction.toUpperCase()} bias, ${smc.score}/100 (${smc.confidence})
Structure: ${structureLine}
Premium/discount: ${pdLine}
Killzone: ${smc.killzone.active ? smc.killzone.name : "No active killzone"}
${volumeLine}
Price check: ${priceCheck}`;

      return {
        status: "signal",
        analysis: analysisText,
        smc: {
          ...smc,
          stopLoss: signal.stopLoss,
          takeProfit1: signal.takeProfit1,
          takeProfit2: signal.takeProfit2,
          takeProfit3: signal.takeProfit3,
          takeProfit4: signal.takeProfit4,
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
          takeProfit4Price: signal.takeProfit4,

          riskPips: signal.riskPips,
          rewardPips1: signal.rewardPips[0],
          rewardPips2: signal.rewardPips[1],
          rewardPips3: signal.rewardPips[2],
          rewardPips4: signal.rewardPips[3],

          riskReward1: signal.riskReward[0],
          riskReward2: signal.riskReward[1],
          riskReward3: signal.riskReward[2],
          riskReward4: signal.riskReward[3],

          confidence: signal.confidence,
          confidenceScore: signal.score,
          signalScore: signal.score,
          setupId: signal.setupId,
          candleTime: chartLatest.time,

          timeframe,
          analysisTimeframe: timeframe,
          executionTimeframe: timeframe,
          riskTimeframe: signal.riskTimeframe,
          riskBasis: signal.riskBasis,
          confirmation: signal.confirmation,
          institutional: signal.institutional,
          dataSource: `${sourceLabel} (verified)`,
          status: "signal",

          zone: signal.zone,
          entrySignal: signal.entryCandle,
          confluences: signal.notes,
          candleCount: candles.length,
          confluenceBreakdown: signal.confluences,
          volumeProfile: signal.volumeProfile,

          fibonacci,
          fibonacciAnchors: signal.fibonacci,
          fvgSignal,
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
    });

    const primaryPayload = signalPayloads[0];
    const payload = {
      ...primaryPayload,
      signals: signalPayloads.map((item) => item.signal),
      signalCount: signalPayloads.length,
      direction: signalPayloads.length > 1 ? "BOTH" : primaryPayload.direction,
      analysis: signalPayloads.map((item) => item.analysis).join("\n\n---\n\n"),
    };

    for (const signal of result.setups) {
      await logAnalysisEvent({ session, pair, timeframe, direction: signal.direction, tier: userTier });
    }

    const executions: {
      setupId: string;
      direction: string;
      orderType: string;
      executionId?: string;
      executionStatus?: string;
      queued: boolean;
      duplicate?: boolean;
      error?: string;
    }[] = [];

    if (body.autoExecute === true && isAdminEmail((session as any)?.email)) {
      const expiresAt = new Date(Date.now() + 4 * 60 * 60 * 1000);
      for (const signal of result.setups) {
        const uiOrderType = signal.direction === "long" ? "BUY_LIMIT" : "SELL_LIMIT";
        const uiOrderDesc = signal.direction === "long"
          ? `${timeframe} Buy Limit — pending below price at a validated ${timeframe} demand order block`
          : `${timeframe} Sell Limit — pending above price at a validated ${timeframe} supply order block`;
        try {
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
            dedupeKey: signal.setupId.slice(0, 180),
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
              timeframe,
              analysisTimeframe: timeframe,
              executionTimeframe: timeframe,
              riskTimeframe: signal.riskTimeframe,
              notes: `AI ${timeframe} selected-timeframe SMC/order-block analysis; ${signal.institutional.pocEntry ? "POC entry" : "25% order-block entry"}; ${signal.confirmation.status}; ${signal.riskBasis} SL/TP${signal.fvgSignal ? `; FVG retest ${signal.fvgSignal.score}/100` : ""}`,
              institutional: signal.institutional,
              fvgSignal: signal.fvgSignal,
            },
          });
          executions.push({
            setupId: signal.setupId,
            direction: signal.direction,
            orderType: uiOrderType,
            executionId: String(queued.order._id),
            executionStatus: queued.order.status,
            queued: ["pending", "claimed", "submitting"].includes(queued.order.status),
            duplicate: queued.duplicate,
          });

          if (!queued.duplicate && process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHANNEL_ID) {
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
          executions.push({
            setupId: signal.setupId,
            direction: signal.direction,
            orderType: uiOrderType,
            queued: false,
            error: "Execution queue unavailable",
          });
        }
      }
    }

    const queuedExecutions = executions.filter((execution) => execution.executionId);
    const failedExecutions = executions.filter((execution) => execution.error);
    const primaryExecution = queuedExecutions[0];
    const response = {
      ...gateSignal(payload, userTier),
      executions,
      executionId: primaryExecution?.executionId,
      executionStatus: primaryExecution?.executionStatus,
      executionQueued: queuedExecutions.some((execution) => execution.queued),
      autoExecuted: queuedExecutions.length > 0,
      duplicate: primaryExecution?.duplicate ?? false,
    };

    if (failedExecutions.length > 0) {
      return NextResponse.json(
        {
          ...response,
          error: "Execution queue unavailable",
          message: `Analysis completed, but ${failedExecutions.length} of ${result.setups.length} limit orders could not be queued. ${queuedExecutions.length} limit order(s) queued; no market order was sent.`,
        },
        { status: 503 }
      );
    }

    return NextResponse.json(response);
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