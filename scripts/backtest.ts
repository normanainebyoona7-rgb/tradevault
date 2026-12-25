// scripts/backtest.ts
//
// Walk historical candles through the signal engine and simulate forward
// to see whether SL or TP1/TP2/TP3 hits first.
//
// Usage:
//   npx tsx scripts/backtest.ts
//   npx tsx scripts/backtest.ts --pair XAU/USD --tf 5m --months 6
//   npx tsx scripts/backtest.ts --pair EUR/USD --tf 5m --months 3 --step 3
//   npx tsx scripts/backtest.ts --pair EUR/USD --tf 5m --months 3 --step 3 --strict true
//
// Output:
//   - console summary (win rate, expectancy, breakdowns)
//   - backtest-results.jsonl  (every trade, one JSON per line)

import { writeFileSync, existsSync, unlinkSync } from "node:fs";
import { getCandles } from "@/lib/data/candles";
import { computeOverlays } from "@/lib/overlays";
import { detectMarketStructure } from "@/lib/market-structure";
import {
  buildInstitutionalSignal,
  type AnalysisTimeframe,
  type MTFContext,
} from "@/lib/signal";
import type { Candle } from "@/lib/data/candles";

// ===== CONFIG ==============================================================

const args = parseArgs(process.argv.slice(2));
const PAIR = String(args.pair ?? "EUR/USD");
const TF = String(args.tf ?? "5m") as AnalysisTimeframe;
const MONTHS = Number(args.months ?? 3);
const STEP = Number(args.step ?? 3);           // analyze every N candles
const WARMUP = Number(args.warmup ?? 200);     // skip first N candles for indicator warmup
const MIN_HOLD = Number(args.minHold ?? 5);    // minimum candles before an outcome can register
const MAX_HOLD = Number(args.maxHold ?? 300);  // maximum candles to wait for SL/TP
const OUT_FILE = String(args.out ?? "backtest-results.jsonl");
// v5: strict mode actually wired (was hardcoded "scoring")
const SNIPER_MODE = (String(args.strict ?? "false") === "true" ? "strict" : "scoring") as "scoring" | "strict";

// ===== ARG PARSER ==========================================================

function parseArgs(argv: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      out[key] = argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[++i] : "true";
    }
  }
  return out;
}

// ===== OUTCOME SIMULATION ==================================================

type Outcome = "SL" | "TP1" | "TP2" | "TP3" | "NONE";

function simulateOutcome(args: {
  direction: "long" | "short";
  entry: number;
  sl: number;
  tp1: number;
  tp2: number;
  tp3: number;
  future: Candle[];
}): { outcome: Outcome; candlesToOutcome: number } {
  const { direction, sl, tp1, tp2, tp3, future } = args;
  const isLong = direction === "long";

  for (let i = 0; i < future.length && i < MAX_HOLD; i++) {
    const c = future[i];
    const slHit = isLong ? c.low <= sl : c.high >= sl;
    if (slHit) {
      return { outcome: "SL", candlesToOutcome: i + 1 };
    }
    const tp3Hit = isLong ? c.high >= tp3 : c.low <= tp3;
    if (tp3Hit && i + 1 >= MIN_HOLD) return { outcome: "TP3", candlesToOutcome: i + 1 };
    const tp2Hit = isLong ? c.high >= tp2 : c.low <= tp2;
    if (tp2Hit && i + 1 >= MIN_HOLD) return { outcome: "TP2", candlesToOutcome: i + 1 };
    const tp1Hit = isLong ? c.high >= tp1 : c.low <= tp1;
    if (tp1Hit && i + 1 >= MIN_HOLD) return { outcome: "TP1", candlesToOutcome: i + 1 };
  }
  return { outcome: "NONE", candlesToOutcome: future.length };
}

// ===== TRADE RESULT R ======================================================

function rForOutcome(outcome: Outcome, risk: number, lastClose: number, entry: number, direction: "long" | "short"): number {
  if (outcome === "SL") return -1;
  if (outcome === "TP1") return 1.5;
  if (outcome === "TP2") return 3.0;
  if (outcome === "TP3") return 6.0;
  const pnl = direction === "long" ? lastClose - entry : entry - lastClose;
  return pnl / (risk || 1);
}

// ===== MAIN ================================================================

async function main() {
  console.log(`\n=== BACKTEST ===`);
  console.log(`Pair:     ${PAIR}`);
  console.log(`TF:       ${TF}`);
  console.log(`Period:   ${MONTHS} months (~${monthsToCandles(MONTHS, TF)} candles)`);
  console.log(`Step:     analyze every ${STEP} candles`);
  console.log(`Warmup:   skip first ${WARMUP} candles`);
  console.log(`Max hold: ${MAX_HOLD} candles`);
  console.log(`Mode:     ${SNIPER_MODE}\n`);

  const required = monthsToCandles(MONTHS, TF) + WARMUP;
  console.log(`Fetching ${required} candles...`);
  const allCandles = await getCandles(PAIR, TF as any, required);
  if (!allCandles || allCandles.length < WARMUP + 500) {
    console.error(`Not enough candles (${allCandles?.length ?? 0}). Need ≥ ${WARMUP + 500}.`);
    process.exit(1);
  }
  console.log(`Loaded ${allCandles.length} candles.\n`);

  console.log(`Fetching MTF candles (H1, M15, H4)...`);
  const [h1All, m15All, h4All] = await Promise.all([
    getCandles(PAIR, "1H" as any, required).catch(() => []),
    getCandles(PAIR, "15m" as any, required).catch(() => []),
    getCandles(PAIR, "4H" as any, required).catch(() => []),
  ]);
  console.log(`H1=${h1All.length} M15=${m15All.length} H4=${h4All.length}\n`);

  if (existsSync(OUT_FILE)) {
    try { unlinkSync(OUT_FILE); } catch {}
  }

  const trades: any[] = [];
  let processed = 0;
  let signaled = 0;
  let skipped = 0;

  const endIdx = allCandles.length - MIN_HOLD - 10;

  for (let i = WARMUP; i < endIdx; i += STEP) {
    const candles = allCandles.slice(0, i + 1);
    const currentPrice = candles[candles.length - 1].close;
    const nowTime = candles[candles.length - 1].time;

    const h1 = h1All.filter((c) => c.time <= nowTime);
    const m15 = m15All.filter((c) => c.time <= nowTime);
    const h4 = h4All.filter((c) => c.time <= nowTime);

    if (m15.length < 30 || h1.length < 30 || h4.length < 30) continue;

    processed++;
    if (processed % 100 === 0) {
      console.log(`  processed ${processed} steps (i=${i}/${endIdx})`);
    }

    try {
      const overlays = computeOverlays(PAIR, candles);
      const m15Overlays = m15.length >= 20 ? computeOverlays(PAIR, m15) : null;

      const h1Structure = h1.length >= 20 ? detectMarketStructure(h1) : undefined;
      const m15Structure = m15.length >= 20 ? detectMarketStructure(m15) : undefined;
      const h4Structure = h4.length >= 20 ? detectMarketStructure(h4) : undefined;

      const mtf: MTFContext = {
        h4Structure,
        h1Structure,
        m15Structure,
        m15StructureFull: m15Structure,
        m15Zones: m15Overlays?.sdZones ?? [],
        fvgs: m15Overlays?.fvgs ?? [],
        orderBlocks: m15Overlays?.orderBlocks ?? [],
        liquiditySweeps: m15Overlays?.liquiditySweeps ?? [],
        m15PremiumDiscount: m15Overlays?.premiumDiscount ?? undefined,
        m15VolumeProfile: m15Overlays?.volumeProfile ?? undefined,
        m15SMCZones: (m15Overlays as any)?.smcSupplyDemand ?? [],
        m15LiquidityZones: (m15Overlays as any)?.liquidityZones ?? [],
      };

      const result = buildInstitutionalSignal({
        pair: PAIR,
        timeframe: TF,
        candles,
        overlays,
        currentPrice,
        mtf,
        h4Candles: h4,
        h1Candles: h1,
        m15Candles: m15,
        m5Candles: candles,
        m15Overlays: m15Overlays ?? undefined,
        m5Overlays: overlays,
        // v5: strict mode actually forwarded
        sniperMode: SNIPER_MODE,
      });

      if (!result.setup) {
        skipped++;
        continue;
      }
      const sig = result.setup;
      signaled++;

      const future = allCandles.slice(i + 1, i + 1 + MAX_HOLD);
      const { outcome, candlesToOutcome } = simulateOutcome({
        direction: sig.direction,
        entry: sig.entry,
        sl: sig.stopLoss,
        tp1: sig.takeProfit1,
        tp2: sig.takeProfit2,
        tp3: sig.takeProfit3,
        future,
      });

      const risk = Math.abs(sig.entry - sig.stopLoss);
      const lastClose = future.length ? future[future.length - 1].close : sig.entry;
      const r = rForOutcome(outcome, risk, lastClose, sig.entry, sig.direction);

      const row = {
        time: new Date(nowTime * 1000).toISOString(),
        direction: sig.direction,
        orderType: sig.orderType,
        signalLabel: sig.signalLabel,
        entry: sig.entry,
        sl: sig.stopLoss,
        tp1: sig.takeProfit1,
        tp2: sig.takeProfit2,
        tp3: sig.takeProfit3,
        riskPips: sig.riskPips,
        outcome,
        candlesToOutcome,
        r,
        confidence: sig.confidence,
        mtfAlignment: (sig.institutional as any)?.mtfAlignment,
        slBasis: (sig.institutional as any)?.slBasis,
        slCapped: (sig.institutional as any)?.slCapped,
        confluenceScore: (sig.institutional as any)?.confluenceScore,
        h4Trend: (sig.institutional as any)?.mtfDetail?.h4,
        h1Trend: (sig.institutional as any)?.mtfDetail?.h1,
        m15Trend: (sig.institutional as any)?.mtfDetail?.m15,
        m5Trend: (sig.institutional as any)?.mtfDetail?.m5,
        pickMode: (sig.institutional as any)?.pickMode,
        tp1Source: (sig.institutional as any)?.tp1Source,
        tp2Source: (sig.institutional as any)?.tp2Source,
        tp3Source: (sig.institutional as any)?.tp3Source,
        checks: (sig.institutional as any)?.professionalChecks,
      };
      trades.push(row);
      writeFileSync(OUT_FILE, JSON.stringify(row) + "\n", { flag: "a" });

    } catch (e: any) {
      // skip bars where the engine throws (data glitches)
    }
  }

  console.log(`\n=== RESULTS ===`);
  console.log(`Mode: ${SNIPER_MODE}`);
  console.log(`Steps processed: ${processed}`);
  console.log(`Signals produced: ${signaled}`);
  console.log(`Skipped (strict): ${skipped}`);
  console.log(`Trades simulated: ${trades.length}\n`);

  summarize(trades);

  console.log(`\nDetailed JSON lines saved to: ${OUT_FILE}`);
  console.log(`Inspect:  Get-Content ${OUT_FILE} -TotalCount 5\n`);
}

// ===== SUMMARY + BREAKDOWNS ================================================

function summarize(trades: any[]) {
  if (trades.length === 0) {
    console.log("No trades to summarize.");
    return;
  }

  const closed = trades.filter((t) => t.outcome !== "NONE");
  const noneCount = trades.length - closed.length;

  console.log(`Closed (SL/TP hit): ${closed.length}`);
  console.log(`Still open (NONE):  ${noneCount}\n`);

  const tp1Hit = closed.filter((t) => ["TP1", "TP2", "TP3"].includes(t.outcome)).length;
  const tp2Hit = closed.filter((t) => ["TP2", "TP3"].includes(t.outcome)).length;
  const tp3Hit = closed.filter((t) => t.outcome === "TP3").length;

  const wr1 = (tp1Hit / closed.length) * 100;
  const wr2 = (tp2Hit / closed.length) * 100;
  const wr3 = (tp3Hit / closed.length) * 100;

  console.log(`=== WIN RATE (hit before SL) ===`);
  console.log(`TP1 (1.5R): ${tp1Hit}/${closed.length} = ${wr1.toFixed(1)}%`);
  console.log(`TP2 (3.0R): ${tp2Hit}/${closed.length} = ${wr2.toFixed(1)}%`);
  console.log(`TP3 (6.0R): ${tp3Hit}/${closed.length} = ${wr3.toFixed(1)}%\n`);

  const exp1 = (tp1Hit * 1.5 + (closed.length - tp1Hit) * -1) / closed.length;
  const exp2 = (tp2Hit * 3.0 + (closed.length - tp2Hit) * -1) / closed.length;
  const exp3 = (tp3Hit * 6.0 + (closed.length - tp3Hit) * -1) / closed.length;

  console.log(`=== EXPECTANCY (R per trade) ===`);
  console.log(`Exit at TP1: ${exp1.toFixed(3)} R`);
  console.log(`Exit at TP2: ${exp2.toFixed(3)} R`);
  console.log(`Exit at TP3: ${exp3.toFixed(3)} R\n`);

  let maxStreak = 0;
  let cur = 0;
  for (const t of closed) {
    if (t.outcome === "SL") { cur++; maxStreak = Math.max(maxStreak, cur); }
    else cur = 0;
  }
  console.log(`Max consecutive losses: ${maxStreak}\n`);

  breakdown(closed, "confidence", (t) => t.confidence);
  breakdown(closed, "mtfAlignment", (t) => t.mtfAlignment);
  breakdown(closed, "orderType", (t) => t.orderType);
  breakdown(closed, "slBasis", (t) => t.slBasis);
  breakdown(closed, "slCapped", (t) => t.slCapped);
  breakdown(closed, "direction", (t) => t.direction);
  breakdown(closed, "pickMode", (t) => t.pickMode);
  breakdown(closed, "confluenceScore", (t) => String(t.confluenceScore));
  breakdown(closed, "tp1Source_type", (t) =>
    String(t.tp1Source ?? "").startsWith("unmitigated:") ? "unmitigated" :
    String(t.tp1Source ?? "").startsWith("fallback:") ? "fallback" : "unknown"
  );
}

function breakdown(closed: any[], label: string, keyFn: (t: any) => string | undefined) {
  const groups = new Map<string, any[]>();
  for (const t of closed) {
    const k = String(keyFn(t) ?? "unknown");
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(t);
  }

  console.log(`=== BY ${label.toUpperCase()} ===`);
  const rows: any[] = [];
  for (const [k, arr] of groups) {
    const n = arr.length;
    const tp1 = arr.filter((t) => ["TP1", "TP2", "TP3"].includes(t.outcome)).length;
    const tp2 = arr.filter((t) => ["TP2", "TP3"].includes(t.outcome)).length;
    const tp3 = arr.filter((t) => t.outcome === "TP3").length;
    const exp1 = (tp1 * 1.5 - (n - tp1)) / n;
    const exp2 = (tp2 * 3.0 - (n - tp2)) / n;
    const exp3 = (tp3 * 6.0 - (n - tp3)) / n;
    rows.push({ k, n, wr1: (tp1 / n) * 100, wr2: (tp2 / n) * 100, wr3: (tp3 / n) * 100, exp1, exp2, exp3 });
  }
  rows.sort((a, b) => b.n - a.n);
  for (const r of rows) {
    console.log(`  ${r.k.padEnd(24)} n=${String(r.n).padStart(4)}  TP1=${r.wr1.toFixed(1).padStart(5)}%  TP2=${r.wr2.toFixed(1).padStart(5)}%  TP3=${r.wr3.toFixed(1).padStart(5)}%  exp@TP1=${r.exp1.toFixed(2).padStart(6)}R  exp@TP2=${r.exp2.toFixed(2).padStart(6)}R  exp@TP3=${r.exp3.toFixed(2).padStart(6)}R`);
  }
  console.log("");
}

// ===== HELPERS =============================================================

function monthsToCandles(months: number, tf: string): number {
  const tfSec = tfToSeconds(tf);
  const monthSec = 30 * 24 * 60 * 60;
  return Math.ceil((months * monthSec) / tfSec);
}

function tfToSeconds(tf: string): number {
  const map: Record<string, number> = {
    "1m": 60, "5m": 300, "15m": 900, "30m": 1800,
    "1H": 3600, "4H": 14400, "1D": 86400,
  };
  return map[tf] ?? 300;
}

main().catch((e) => {
  console.error("Backtest failed:", e);
  process.exit(1);
});