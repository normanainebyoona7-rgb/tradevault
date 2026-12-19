import type { Candle } from "@/lib/data/candles";

export type CryptoPair = "BTC/USD" | "ETH/USD";
export type CryptoTrend = "bullish" | "bearish" | "neutral";
export type CryptoDirection = "long" | "short";

export interface CryptoCorrelationContext {
  peerPair: CryptoPair;
  correlation: number | null;
  sampleCount: number;
  direction: CryptoDirection | null;
}

export const MIN_CRYPTO_CORRELATION = 0.65;
export const MIN_CRYPTO_RETURN_SAMPLES = 30;
const HOUR_SECONDS = 60 * 60;

function trendSign(trend: CryptoTrend): number {
  return trend === "bullish" ? 1 : trend === "bearish" ? -1 : 0;
}

function invertSign(value: number): number {
  return value === 0 ? 0 : -value;
}

export function analyzeCryptoCorrelation(
  pair: CryptoPair,
  candles: Candle[],
  peerPair: CryptoPair,
  peerCandles: Candle[],
  trend: CryptoTrend,
  peerTrend: CryptoTrend,
): CryptoCorrelationContext {
  const peerCloseByTime = new Map(
    peerCandles
      .filter((candle) => Number.isFinite(candle.close) && candle.close > 0)
      .map((candle) => [candle.time, candle.close]),
  );
  const aligned = candles
    .filter(
      (candle) =>
        Number.isFinite(candle.close) &&
        candle.close > 0 &&
        peerCloseByTime.has(candle.time),
    )
    .map((candle) => ({
      time: candle.time,
      close: candle.close,
      peerClose: peerCloseByTime.get(candle.time)!,
    }))
    .sort((a, b) => a.time - b.time);

  const returns: Array<[number, number]> = [];
  for (let index = 1; index < aligned.length; index++) {
    const current = aligned[index];
    const previous = aligned[index - 1];
    if (current.time - previous.time !== HOUR_SECONDS) continue;

    returns.push([
      Math.log(current.close / previous.close),
      Math.log(current.peerClose / previous.peerClose),
    ]);
  }

  if (returns.length < MIN_CRYPTO_RETURN_SAMPLES) {
    return {
      peerPair,
      correlation: null,
      sampleCount: returns.length,
      direction: null,
    };
  }

  const mean = (column: 0 | 1) =>
    returns.reduce((sum, value) => sum + value[column], 0) / returns.length;
  const meanPair = [mean(0), mean(1)] as const;
  let covariance = 0;
  let variance = [0, 0];
  for (const value of returns) {
    const x = value[0] - meanPair[0];
    const y = value[1] - meanPair[1];
    covariance += x * y;
    variance[0] += x * x;
    variance[1] += y * y;
  }

  const denominator = Math.sqrt(variance[0] * variance[1]);
  const correlation =
    denominator > 0 ? Math.max(-1, Math.min(1, covariance / denominator)) : null;
  if (
    correlation == null ||
    Math.abs(correlation) < MIN_CRYPTO_CORRELATION
  ) {
    return {
      peerPair,
      correlation,
      sampleCount: returns.length,
      direction: null,
    };
  }

  const relationship = correlation > 0 ? 1 : -1;
  const btcTrend = pair === "BTC/USD" ? trendSign(trend) : trendSign(peerTrend);
  const ethTrend = pair === "ETH/USD" ? trendSign(trend) : trendSign(peerTrend);
  let btcDirection = Math.sign(btcTrend + relationship * ethTrend);

  if (btcDirection === 0) {
    const recentReturns = returns.slice(-24);
    const combinedMove = recentReturns.reduce(
      (sum, value) =>
        sum +
        (pair === "BTC/USD" ? value[0] : value[1]) +
        relationship * (pair === "BTC/USD" ? value[1] : value[0]),
      0,
    );
    btcDirection = Math.sign(combinedMove);
  }

  const pairDirection =
    pair === "BTC/USD" ? btcDirection : relationship * btcDirection;

  return {
    peerPair,
    correlation,
    sampleCount: returns.length,
    direction:
      pairDirection > 0 ? "long" : pairDirection < 0 ? "short" : null,
  };
}
