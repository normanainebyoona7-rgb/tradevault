import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/admin";
import { getVerifiedPrice } from "@/lib/analysis";
import {
  TIMEFRAME_SECONDS,
  getCandlesWithSource,
  getClosedCandles,
  type Candle,
} from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { PAIRS } from "@/lib/pairs";
import { buildInstitutionalSignal } from "@/lib/signal";

const TIMEFRAMES = new Set(["1m", "5m", "15m", "30m", "1H", "4H", "1D"]);

function candlesClosedBy(candles: Candle[], timeframe: string, closeTime: number): Candle[] {
  return getClosedCandles(candles, timeframe)
    .filter((candle) => candle.time + TIMEFRAME_SECONDS[timeframe] <= closeTime)
    .slice(-300);
}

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

  const selectedPromise = getCandlesWithSource(pair, timeframe, 340);
  const [selectedDataset, h4Dataset, h1Dataset, m15Dataset] = await Promise.all([
    selectedPromise,
    timeframe === "4H" ? selectedPromise : getCandlesWithSource(pair, "4H", 340),
    timeframe === "1H" ? selectedPromise : getCandlesWithSource(pair, "1H", 340),
    timeframe === "15m" ? selectedPromise : getCandlesWithSource(pair, "15m", 340),
  ]);

  const m15Closed = getClosedCandles(m15Dataset.candles, "15m").slice(-300);
  const m15Latest = m15Closed.at(-1);
  if (!m15Latest || m15Closed.length < 100) {
    return NextResponse.json(
      { error: "Insufficient M15 market data" },
      { status: 409 }
    );
  }
  const closeTime = m15Latest.time + TIMEFRAME_SECONDS["15m"];
  const h4Candles = candlesClosedBy(h4Dataset.candles, "4H", closeTime);
  const h1Candles = candlesClosedBy(h1Dataset.candles, "1H", closeTime);
  const m15Candles = candlesClosedBy(m15Dataset.candles, "15m", closeTime);
  if (h4Candles.length < 100 || h1Candles.length < 100 || m15Candles.length < 100) {
    return NextResponse.json(
      { error: "Insufficient H4, H1, or M15 market data" },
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
      { error: "Live price unavailable", message: "No usable latest M15 server candle." },
      { status: 409 }
    );
  }

  const verified = await getVerifiedPrice(pair, {
    price: marketCandle.close,
    rawPrice: m15Dataset.basisAdjustment?.rawPrice,
    source: m15Dataset.source,
    timeframe: "15m",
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
    candles: { "4H": h4Candles, "1H": h1Candles, "15m": m15Candles },
    overlays: {
      "4H": computeOverlays(pair, h4Candles),
      "1H": computeOverlays(pair, h1Candles),
      "15m": computeOverlays(pair, m15Candles),
    },
    verifiedPrice: verified,
    currentPrice,
  });

  if (!result.setup) {
    return NextResponse.json(
      {
        error: "No institutional setup",
        message: result.reason,
        selectedTimeframe: timeframe,
        strategy: { bias: "4H", setup: "1H", entry: "15m", liquidity: "1H" },
      },
      { status: 409 }
    );
  }

  return NextResponse.json({
    ...result,
    selectedTimeframe: timeframe,
    selectedDataset: selectedDataset.source,
    strategy: { bias: "4H", setup: "1H", entry: "15m", liquidity: "1H" },
  });
}
