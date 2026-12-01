// src/lib/fvg-retest.ts
// Detect FVG retest patterns — SMC + supply/demand institutional confluence.
//
// An FVG "retest" is confirmed when:
//   1. A bullish or bearish FVG formed (3-candle imbalance)
//   2. Price later returned into [bottom, top] (retested the gap)
//   3. After the retest, price closed back beyond the gap in the trade direction
//      (long: close > top; short: close < bottom) — this is the "respect" step
//
// Professional SMC + supply/demand traders use this as the final entry trigger:
// the order block gives the zone, the FVG gives the imbalance, and the retest
// + respect gives the confirmation that institutions actually reacted.

import type { Candle } from "@/lib/data/candles";
import type { SMCFVG } from "@/lib/smc-analysis";

export interface FvgRetest {
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  mid: number;
  formedAt: number;
  retestIndex: number | null;
  retested: boolean;
  respected: boolean;
  fresh: boolean;
  confluentWithOB: boolean;
  score: number;
}

interface Zone {
  top: number;
  bottom: number;
}

function zonesOverlap(a: Zone, b: Zone): number {
  const top = Math.min(a.top, b.top);
  const bottom = Math.max(a.bottom, b.bottom);
  return Math.max(0, top - bottom);
}

/**
 * Find the highest-scoring FVG retest matching the trade direction.
 *
 * direction: "long" wants a bullish FVG retest; "short" wants a bearish one.
 * block: the selected order block, used to check OB/FVG overlap.
 * currentPrice: the live market price (used to make sure we're not scoring a
 *   gap that price already blew past).
 */
export function findFvgRetest(
  direction: "long" | "short",
  candles: Candle[],
  fvgs: SMCFVG[],
  block: Zone,
  currentPrice: number,
): FvgRetest | null {
  if (fvgs.length === 0 || candles.length === 0) return null;

  const wanted: SMCFVG["type"] = direction === "long" ? "bullish" : "bearish";

  const scored: FvgRetest[] = [];

  for (const fvg of fvgs) {
    if (fvg.type !== wanted) continue;
    if (!Number.isFinite(fvg.top) || !Number.isFinite(fvg.bottom)) continue;
    if (fvg.top <= fvg.bottom) continue;
    if (fvg.index < 0 || fvg.index >= candles.length) continue;

    const formedAt = candles[fvg.index]?.time ?? 0;
    const mid = (fvg.top + fvg.bottom) / 2;

    // OB / FVG overlap — professional setups have both zones stacked
    const obOverlap = zonesOverlap(
      { top: fvg.top, bottom: fvg.bottom },
      { top: block.top, bottom: block.bottom },
    );
    const fvgHeight = fvg.top - fvg.bottom;
    const confluentWithOB = fvgHeight > 0 && obOverlap / fvgHeight >= 0.3;

    // Walk candles after the FVG formed
    let retested = false;
    let respected = false;
    let brokenThrough = false;
    let retestIndex: number | null = null;

    for (let i = fvg.index + 1; i < candles.length; i++) {
      const c = candles[i];

      // Did price trade into the gap?
      const enteredGap =
        direction === "long"
          ? c.low <= fvg.top && c.high >= fvg.bottom
          : c.high >= fvg.bottom && c.low <= fvg.top;

      if (!retested && enteredGap) {
        retested = true;
        retestIndex = i;
      }

      // Did price close beyond the gap in the trade direction AFTER a retest?
      if (retested && !respected) {
        if (direction === "long" && c.close > fvg.top) respected = true;
        if (direction === "short" && c.close < fvg.bottom) respected = true;
      }

      // Did price fully close through the gap in the wrong direction?
      // (bullish FVG closed below bottom = invalidated; bearish FVG closed above top = invalidated)
      if (direction === "long" && c.close < fvg.bottom) brokenThrough = true;
      if (direction === "short" && c.close > fvg.top) brokenThrough = true;
    }

    // Fresh = never filled in the wrong direction
    const fresh = !brokenThrough;

    // If broken through, this FVG is dead — skip it entirely
    if (brokenThrough) continue;

    // Price must be on the correct side of the gap right now (still tradeable)
    if (direction === "long" && currentPrice < fvg.bottom) continue;
    if (direction === "short" && currentPrice > fvg.top) continue;

    // Scoring
    let score = 20;
    if (confluentWithOB) score += 20;
    if (retested) score += 20;
    if (respected) score += 25;
    if (fresh) score += 15;
    score = Math.min(score, 100);

    scored.push({
      type: fvg.type,
      top: fvg.top,
      bottom: fvg.bottom,
      mid,
      formedAt,
      retestIndex,
      retested,
      respected,
      fresh,
      confluentWithOB,
      score,
    });
  }

  if (scored.length === 0) return null;
  scored.sort((a, b) => b.score - a.score);
  return scored[0];
}

/**
 * Format a compact note for the signal notes list.
 */
export function describeFvgRetest(retest: FvgRetest, pair: string, d: number): string {
  const mid = retest.mid.toFixed(d);
  const top = retest.top.toFixed(d);
  const bottom = retest.bottom.toFixed(d);
  const tags: string[] = [];
  if (retest.retested) tags.push("retested");
  if (retest.respected) tags.push("respected");
  if (retest.fresh) tags.push("fresh");
  if (retest.confluentWithOB) tags.push("OB-overlap");
  const tagStr = tags.length > 0 ? ` (${tags.join(", ")})` : "";
  return `FVG retest ${retest.type} ${bottom} → ${top} — mid ${mid}${tagStr}, score ${retest.score}/100`;
}