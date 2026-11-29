import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/admin";
import { getVerifiedPrice } from "@/lib/analysis";
import {
  TIMEFRAME_SECONDS,
  getCandlesWithSource,
  getClosedCandles,
} from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { PAIRS } from "@/lib/pairs";
import { buildInstitutionalSignal, type AnalysisTimeframe } from "@/lib/signal";

const TIMEFRAMES = new Set(["1m", "5m", "15m", "30m", "1H", "4H", "1D"]);

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !isAdminEmail(session.email)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const { searchParams } = new URL(request.url);
  const pair = searchParams.get("pair") || "EUR/USD";
  const timeframe = searchParams.get("tf") || "1H";
  if (!PAIRS.includes(pair) || !TIMEFRAMES.has(timeframe)) {
    return NextResponse.json(
      { error: "Unsupported market", message: "Choose a supported pair and timeframe." },
      { status: 400 }
    );
  }

  const dataset = await getCandlesWithSource(pair, timeframe, 340);
  const candles = getClosedCandles(dataset.candles, timeframe).slice(-300);
  const latest = candles.at(-1);
  if (!latest || candles.length < 120) {
    return NextResponse.json(
      { error: `Insufficient ${timeframe} market data` },
      { status: 409 }
    );
  }

  const ageMs = Date.now() - (latest.time + TIMEFRAME_SECONDS[timeframe]) * 1000;
  const staleAfterMs = timeframe === "1D"
    ? 3 * 86400_000
    : Math.max(TIMEFRAME_SECONDS[timeframe] * 3000, 15 * 60_000);
  if (ageMs > staleAfterMs) {
    return NextResponse.json(
      { error: "Market data is stale", message: `Latest ${timeframe} candle is ${Math.round(ageMs / 60000)} minutes old.` },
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
      { error: "Live price unavailable", message: `No usable latest ${timeframe} server candle.` },
      { status: 409 }
    );
  }

  const verified = await getVerifiedPrice(pair, {
    price: marketCandle.close,
    rawPrice: dataset.basisAdjustment?.rawPrice,
    source: dataset.source,
    timeframe,
    time: marketCandle.time,
  });
  if (!verified.ok) {
    return NextResponse.json(
      { error: "Price verification failed", message: verified.reason },
      { status: 409 }
    );
  }

  const currentPrice =
    verified.comparisonSource !== "yahoo" && verified.comparisonPrice != null
      ? verified.comparisonPrice
      : marketCandle.close;
  const result = buildInstitutionalSignal({
    pair,
    timeframe: timeframe as AnalysisTimeframe,
    candles,
    overlays: computeOverlays(pair, candles),
    verifiedPrice: verified,
    currentPrice,
  });

  if (!result.setup) {
    return NextResponse.json(
      {
        error: "No valid order-block setup",
        message: result.reason,
        selectedTimeframe: timeframe,
        strategy: { analysis: timeframe, setup: timeframe, entry: timeframe, liquidity: timeframe },
      },
      { status: 409 }
    );
  }

  return NextResponse.json({
    ...result,
    selectedTimeframe: timeframe,
    selectedDataset: dataset.source,
    strategy: { analysis: timeframe, setup: timeframe, entry: timeframe, liquidity: timeframe },
  });
}
