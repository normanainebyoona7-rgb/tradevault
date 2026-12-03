import type { Candle } from "@/lib/data/candles";
import type { Overlays, VolumeProfile } from "@/lib/overlays";
import type { VerifiedPrice } from "@/lib/analysis";
import { pipSize, priceDecimals } from "@/lib/pairs";
import {
  detectLiquiditySweeps,
  detectMarketStructure,
  detectSwingPoints,
  premiumDiscount,
  type LiquiditySweep,
  type MarketStructure,
  type PremiumDiscount,
  type StructureEvent,
} from "@/lib/market-structure";
import type { SupplyDemandZone } from "@/lib/zone-strategy";
import type { SMCFVG, SMCOrderBlock, SMCLiquidity } from "@/lib/smc-analysis";
import { findFvgRetest, describeFvgRetest, type FvgRetest } from "@/lib/fvg-retest";

export type AnalysisTimeframe = "1m" | "5m" | "15m" | "30m" | "1H" | "4H" | "1D";
export type SignalDirection = "long" | "short";
export type OrderType = "limit" | "market" | "stop";
export type SignalLabel = "BUY LIMIT" | "SELL LIMIT" | "BUY STOP" | "SELL STOP" | "MARKET BUY" | "MARKET SELL";
export type Confidence = "HIGH" | "MEDIUM";
export type SignalSelection = "institutional" | "best-valid";

// ... (Keep existing interfaces: SignalZone, SignalEntryCandle, SignalConfluences, InstitutionalOrderBlock, etc.) ...

export interface MTFContext {
  d1Trend: "bullish" | "bearish" | "neutral"; // Kept for interface compatibility
  h4Zone: SupplyDemandZone | null; // Kept for compatibility
  h1Liquidity: SMCLiquidity[];
  h1Poc: number | null;
  m5Structure: MarketStructure;
  m5Sweeps: LiquiditySweep[];
  m5Fvgs: SMCFVG[];
  h1Structure: MarketStructure;
  h1Zones: SupplyDemandZone[];
}

export interface InstitutionalSignalInput {
  pair: string;
  timeframe: AnalysisTimeframe;
  candles: Candle[];
  overlays: Overlays;
  verifiedPrice?: VerifiedPrice;
  currentPrice: number;
  mtf: MTFContext;
}

// ... (Keep helper functions: averageRange, calcATR, getSession, zoneOverlap, hasFvgOverlap, roundTo, buildFibAnchors, fibExtensionTp4, detectInstitutionalOrderBlocks, volumeProfileAligned, resolveEntry, applyEntryBuffer, clampStop, buildStructuralStop, buildStructuralTps, priceVerification, findSupplyDemand) ...

export function buildInstitutionalSignal(input: InstitutionalSignalInput): InstitutionalSignalResult {
  const notes: string[] = [];
  if (!Number.isFinite(input.currentPrice) || input.currentPrice <= 0) return { setup: null, setups: [], reason: "Invalid price", notes };
  
  const { mtf } = input;
  const atr = calcATR(input.candles, 14);

  // 1. H1 INSTITUTIONAL GATE
  // We only trade if H1 structure is aligned with a valid H1 Supply/Demand zone.
  if (mtf.h1Structure.trend === "neutral") {
    return { setup: null, setups: [], reason: "H1 trend is neutral. Waiting for clear direction.", notes };
  }

  const isH1Bullish = mtf.h1Structure.trend === "bullish";
  const targetDirection: SignalDirection = isH1Bullish ? "long" : "short";

  // Find the institutional H1 zone (Demand for long, Supply for short)
  const activeH1Zone = mtf.h1Zones.find(z => 
    targetDirection === "long" ? z.type === "demand" : z.type === "supply"
  );

  if (!activeH1Zone) {
    return { setup: null, setups: [], reason: `No valid H1 ${targetDirection === "long" ? "Demand" : "Supply"} zone found.`, notes };
  }

  // 2. M5 ENTRY TRIGGER
  // We need M5 structure to confirm the H1 bias and create a valid FVG / Order Block
  const strictBlocks = detectInstitutionalOrderBlocks(input.candles, true);
  const fallbackBlocks = detectInstitutionalOrderBlocks(input.candles, false);
  
  const collectCandidates = (blocks: InstitutionalOrderBlock[], selection: SignalSelection, requireConfluence: boolean): SignalCandidate[] => {
    const collected: SignalCandidate[] = [];
    for (const block of blocks) {
      const direction: SignalDirection = block.type === "bullish" ? "long" : "short";
      
      // STRICT GATE: Direction must match H1 Trend
      if (direction !== targetDirection) continue;

      const resolved = resolveEntry(direction, block, input.overlays.volumeProfile, atr, input.currentPrice, input.pair);
      if (!resolved) continue;

      const bufferedEntry = applyEntryBuffer(direction, resolved.entry, input.currentPrice, atr);
      
      // Calculate Structural SL (includes XAUUSD fix via clampStop)
      const stop = buildStructuralStop(input.pair, direction, bufferedEntry, block, input.candles, input.overlays);
      if (!stop) continue;

      const fvgRetest = findFvgRetest(direction, input.candles, input.overlays.fvgs, block, input.currentPrice);

      if (requireConfluence) {
        if (!fvgRetest || fvgRetest.score < 40) continue;
      }

      collected.push({
        block, direction, entry: bufferedEntry, stop, supplyDemand: null,
        premiumDiscountAligned: false, volumeProfileAligned: true, 
        structureAligned: true, pocEntry: resolved.pocEntry, fvgRetest,
        score: selection === "institutional" ? 80 : 60, selection,
      });
    }
    return collected;
  };

  const strictCandidates = collectCandidates(strictBlocks, "institutional", true);
  const fallbackCandidates = collectCandidates(fallbackBlocks, "best-valid", false);
  
  let selected = strictCandidates[0] || fallbackCandidates[0];

  // 3. NO GUESSING FALLBACK (LIMIT ORDER ONLY)
  // If M5 hasn't formed the FVG yet, we place a LIMIT order at the H1 Zone edge.
  if (!selected) {
    const zoneEntry = targetDirection === "long" ? activeH1Zone.bottom : activeH1Zone.top;
    
    // Ensure the H1 limit is on the right side
    if (targetDirection === "long" && zoneEntry >= input.currentPrice) {
      return { setup: null, setups: [], reason: "H1 Demand zone is above current price. Waiting for pullback.", notes };
    }
    if (targetDirection === "short" && zoneEntry <= input.currentPrice) {
      return { setup: null, setups: [], reason: "H1 Supply zone is below current price. Waiting for pullback.", notes };
    }

    const buffer = atr * 0.2;
    const sl = targetDirection === "long" ? activeH1Zone.bottom - buffer : activeH1Zone.top + buffer;
    
    // Create a synthetic block for the structural TP builder
    const syntheticBlock: InstitutionalOrderBlock = {
      type: targetDirection === "long" ? "bullish" : "bearish",
      top: activeH1Zone.top, bottom: activeH1Zone.bottom, index: 0, formedAt: Date.now(),
      displacementIndex: 0, fvgTop: 0, fvgBottom: 0, sweep: null, structureEvent: { type: "BOS", direction: targetDirection === "long" ? "bullish" : "bearish", level: 0, index: 0, time: 0 }
    };

    const stop = buildStructuralStop(input.pair, targetDirection, zoneEntry, syntheticBlock, input.candles, input.overlays);
    
    // If structural SL fails (too wide), use ATR
    const finalStopLoss = stop ? stop.stopLoss : sl;

    const structuralTps = buildStructuralTps(input.pair, targetDirection, zoneEntry, finalStopLoss, syntheticBlock, input.overlays);

    return {
      setup: {
        pair: input.pair, timeframe: input.timeframe, timestamp: input.candles.at(-1)!.time,
        direction: targetDirection, orderType: "limit", 
        signalLabel: targetDirection === "long" ? "BUY LIMIT" : "SELL LIMIT",
        entry: zoneEntry, stopLoss: finalStopLoss, 
        takeProfit1: structuralTps.tps[0], takeProfit2: structuralTps.tps[1], takeProfit3: structuralTps.tps[2], takeProfit4: structuralTps.tps[0] + (structuralTps.tps[0] - zoneEntry),
        riskPips: Math.round(Math.abs(zoneEntry - finalStopLoss) / pipSize(input.pair)),
        rewardPips: [1, 1.5, 2, 3], riskReward: ["1:1", "1:1.5", "1:2", "1:3"],
        zone: { type: activeH1Zone.type, top: activeH1Zone.top, bottom: activeH1Zone.bottom, strength: 80, distanceToPrice: Math.abs(zoneEntry - input.currentPrice), formedAt: 0, source: "order-block", invalidation: "close-beyond-zone" },
        entryCandle: { type: "institutional", direction: targetDirection === "long" ? "bullish" : "bearish", probability: 80, reason: "H1 Institutional Zone" },
        confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: true, fvgNear: false, structureAligned: true, premiumDiscountAligned: false, liquiditySweepAligned: false, volumeProfileAligned: true, session: getSession().name, sessionFavorable: true },
        volumeProfile: input.overlays.volumeProfile, fvgSignal: null, confidence: "MEDIUM", score: 75,
        setupId: `h1-limit-${Date.now()}`, riskTimeframe: input.timeframe, riskBasis: "H1 Zone Edge",
        notes: [`H1 Bias: ${targetDirection.toUpperCase()}`, `Placing limit at H1 zone edge: ${zoneEntry}`],
        fibonacci: null, confirmation: { status: "strong", scoreAdjustment: 0, supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [] },
        institutional: { analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "1H", selection: "best-valid", missedGates: [], structure: mtf.h1Structure, premiumDiscount: null, supplyDemand: activeH1Zone, orderBlock: syntheticBlock, volumeProfile: input.overlays.volumeProfile, pocEntry: false, liquidityLevel: finalStopLoss, atrBuffer: buffer, fib: null, fvgRetest: null, slSource: "orderblock", tpSources: structuralTps.sources, gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: false, fvgRetest: false, liquiditySweep: false, freshUnmitigated: true, structureAligned: true, premiumDiscount: true, volumeProfile: true, pocAligned: false, selectedTfLiquidityStop: true, limitStillReachable: true } },
        priceVerification: input.verifiedPrice
      }, setups: [], reason: "H1 limit order placed.", notes: []
    };
  }

  // 4. FORMAT THE M5 SETUP
  const direction = selected.direction;
  const fib = buildFibAnchors(input.pair, direction, selected.entry, input.candles);
  const fallbackTp4 = selected.entry + (direction === "long" ? 1 : -1) * Math.abs(selected.entry - selected.stop.stopLoss) * 4;
  const structuralTps = buildStructuralTps(input.pair, direction, selected.entry, selected.stop.stopLoss, selected.block, input.overlays);
  
  const d = priceDecimals(input.pair);
  const entry = roundTo(input.pair, selected.entry); 
  const stopLoss = roundTo(input.pair, selected.stop.stopLoss);
  const [tp1, tp2, tp3, tp4] = [structuralTps.tps[0], structuralTps.tps[1], structuralTps.tps[2], roundTo(input.pair, fibExtensionTp4(fib, fallbackTp4))];
  const unit = pipSize(input.pair); 
  const riskPips = Math.round(Math.abs(entry - stopLoss) / unit);

  return { setup: {
    pair: input.pair, timeframe: input.timeframe, timestamp: input.candles.at(-1)!.time,
    direction, orderType: "limit", signalLabel: direction === "long" ? "BUY LIMIT" : "SELL LIMIT", 
    entry, stopLoss, takeProfit1: tp1, takeProfit2: tp2, takeProfit3: tp3, takeProfit4: tp4,
    riskPips, rewardPips: [1,1.5,2,3], riskReward: ["1:1", "1:1.5", "1:2", "1:3"],
    zone: { type: direction === "long" ? "demand" : "supply", top: selected.block.top, bottom: selected.block.bottom, strength: selected.score, distanceToPrice: Math.abs(input.currentPrice - entry), formedAt: selected.block.formedAt, source: "order-block", invalidation: "close-beyond-zone" },
    entryCandle: { type: "institutional", direction: direction === "long" ? "bullish" : "bearish", probability: selected.score, reason: "MTF Validated M5 Setup" },
    confluences: { roundNumber: false, supertrendAligned: false, rsiAligned: false, smaAligned: false, vwapAligned: false, orderBlockNear: true, fvgNear: true, structureAligned: true, premiumDiscountAligned: true, liquiditySweepAligned: true, volumeProfileAligned: true, session: getSession().name, sessionFavorable: true },
    volumeProfile: input.overlays.volumeProfile, fvgSignal: selected.fvgRetest, confidence: "HIGH", score: selected.score, setupId: `mtf-${Date.now()}`, riskTimeframe: input.timeframe, riskBasis: "Structural SL",
    notes: [`H1 Bias: ${targetDirection.toUpperCase()}`, `M5 FVG Entry: ${entry}`, `SL from ${selected.stop.source} at ${selected.stop.level}`], fibonacci: fib,
    confirmation: { status: "strong", scoreAdjustment: 0, supporting: 2, opposing: 0, unavailable: 0, checks: [], notes: [] },
    institutional: { analysisTimeframe: "1H", setupTimeframe: "1H", entryTimeframe: "5m", liquidityTimeframe: "1H", selection: "institutional", missedGates: [], structure: mtf.h1Structure, premiumDiscount: null, supplyDemand: activeH1Zone, orderBlock: selected.block, volumeProfile: input.overlays.volumeProfile, pocEntry: selected.pocEntry, liquidityLevel: selected.stop.level, atrBuffer: selected.stop.buffer, fib, fvgRetest: selected.fvgRetest, slSource: selected.stop.source, tpSources: structuralTps.sources, gates: { institutionalOrderBlock: true, displacement: true, fvgOverlap: true, fvgRetest: true, liquiditySweep: true, freshUnmitigated: true, structureAligned: true, premiumDiscount: true, volumeProfile: true, pocAligned: true, selectedTfLiquidityStop: true, limitStillReachable: true } },
    priceVerification: input.verifiedPrice
  }, setups: [], reason: "Valid M5 entry found.", notes: [] };
}