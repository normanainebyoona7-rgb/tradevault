import { NextResponse } from "next/server";
import { getCandlesWithSource, getClosedCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { detectMarketStructure, detectSwingPoints } from "@/lib/market-structure";

export async function GET() {
  const pair = "BTC/USD";

  const [h1Data, m5Data] = await Promise.all([
    getCandlesWithSource(pair, "1H", 200),
    getCandlesWithSource(pair, "5m", 300),
  ]);

  const h1Candles = getClosedCandles(h1Data.candles, "1H").slice(-200);
  const m5Candles = getClosedCandles(m5Data.candles, "5m").slice(-300);

  const h1Structure = detectMarketStructure(h1Candles);
  const m5Overlays = computeOverlays(pair, m5Candles);

  const obs = (m5Overlays.orderBlocks ?? []).map((ob) => {
    if (ob.index < 1 || ob.index >= m5Candles.length - 1) {
      return { type: ob.type, index: ob.index, top: ob.top, bottom: ob.bottom, mitigatedAt: null, fresh: false };
    }
    const start = Math.min(ob.index + 2, m5Candles.length - 1);
    let mitigatedAt: number | null = null;
    for (let i = start; i < m5Candles.length; i++) {
      const c = m5Candles[i];
      if (ob.type === "bullish" && c.close < ob.bottom) { mitigatedAt = i; break; }
      if (ob.type === "bearish" && c.close > ob.top) { mitigatedAt = i; break; }
    }
    return {
      type: ob.type,
      index: ob.index,
      top: ob.top,
      bottom: ob.bottom,
      mitigatedAt,
      fresh: mitigatedAt === null,
    };
  });

  const fresh = obs.filter((o) => o.fresh);

  return NextResponse.json({
    pair,
    h1Source: h1Data.source,
    m5Source: m5Data.source,
    h1Count: h1Candles.length,
    m5Count: m5Candles.length,
    h1Trend: h1Structure.trend,
    h1LastEvent: h1Structure.lastEvent,
    h1Swings: detectSwingPoints(h1Candles, 2).slice(-8),
    currentPrice: m5Candles.at(-1)!.close,
    lastM5Time: new Date(m5Candles.at(-1)!.time).toISOString(),
    totalObs: obs.length,
    freshObs: fresh.length,
    obs,
  });
}