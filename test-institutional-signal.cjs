const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const ts = require("typescript");

const root = __dirname;
const originalResolveFilename = Module._resolveFilename;

Module._resolveFilename = function (request, parent, isMain, options) {
  const resolvedRequest = request.startsWith("@/")
    ? path.join(root, "src", request.slice(2))
    : request;
  return originalResolveFilename.call(
    this,
    resolvedRequest,
    parent,
    isMain,
    options,
  );
};

require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  module._compile(output, filename);
};

const {
  buildInstitutionalSignal,
  buildRiskRewardTargets,
  buildTrendFibonacci,
  MIN_LIQUIDITY_TARGET_R,
  selectM15LiquidityAtrStop,
  selectLiquidityTarget,
  validatePendingLimitSetup,
} = require("./src/lib/signal.ts");
const { computeOverlays, computeVolumeProfile } = require("./src/lib/overlays.ts");
const { detectLiquidity } = require("./src/lib/smc-analysis.ts");
const { analyzeCryptoCorrelation } = require("./src/lib/crypto-correlation.ts");
const { PAIRS } = require("./src/lib/pairs.ts");

function makeCandles() {
  return Array.from({ length: 60 }, (_, index) => {
    const close = 1.1 + index * 0.00002 + Math.sin(index) * 0.0001;
    const open = close - (index % 2 === 0 ? 0.00004 : -0.00004);
    return {
      time: 1_700_000_000 + index * 60,
      open,
      high: Math.max(open, close) + 0.00008,
      low: Math.min(open, close) - 0.00008,
      close,
      volume: 100 + (index % 5) * 10,
      is_green: close >= open,
    };
  });
}

function makeCryptoCandles(base, logReturns) {
  let close = base;
  const candles = [{
    time: 1_700_000_000,
    open: close,
    high: close * 1.001,
    low: close * 0.999,
    close,
    volume: 100,
    is_green: true,
  }];

  for (let index = 0; index < logReturns.length; index++) {
    const open = close;
    close *= Math.exp(logReturns[index]);
    candles.push({
      time: 1_700_000_000 + (index + 1) * 3600,
      open,
      high: Math.max(open, close) * 1.001,
      low: Math.min(open, close) * 0.999,
      close,
      volume: 100,
      is_green: close >= open,
    });
  }
  return candles;
}

function makeTimeframeLiquidityCandles() {
  const candles = Array.from({ length: 60 }, (_, index) => {
    const close = 1.101 + Math.sin(index * 0.7) * 0.00005;
    return {
      time: 1_700_200_000 + index * 4 * 60 * 60,
      open: close,
      high: close + 0.00008,
      low: close - 0.00008,
      close,
      volume: 100,
      is_green: true,
    };
  });
  candles[20].high = 1.108;
  candles[40].low = 1.098;
  return candles;
}

function calculateAtr(candles, period = 14) {
  const sample = candles.slice(-(period + 1));
  let total = 0;
  for (let index = 1; index < sample.length; index++) {
    total += Math.max(
      sample[index].high - sample[index].low,
      Math.abs(sample[index].high - sample[index - 1].close),
      Math.abs(sample[index].low - sample[index - 1].close),
    );
  }
  return total / period;
}

function makeSwingCandles(closes) {
  return closes.map((close, index) => ({
    time: 1_700_100_000 + index * 300,
    open: close,
    high: close + 0.1,
    low: close - 0.1,
    close,
    volume: 100,
    is_green: true,
  }));
}

const swingCloses = [
  100, 102, 104, 101, 98, 100, 103, 106, 109, 106, 104, 105, 107, 105, 103, 104,
];
const longFib = buildTrendFibonacci(
  makeSwingCandles(swingCloses),
  "long",
  104.5,
  103.5,
  "EUR/USD",
);
assert.equal(longFib.source, "confirmed-swing");
assert.ok(longFib.swingStart < longFib.swingEnd);
assert.equal(
  longFib.ext_1_272,
  longFib.swingStart + longFib.range * 1.272,
);
assert.ok(longFib.ext_1_272 < longFib.ext_1_618);
assert.ok(longFib.ext_1_618 < longFib.ext_2_0);
assert.ok(longFib.ext_2_0 < longFib.ext_2_618);

const shortCandles = makeSwingCandles(
  swingCloses.map((close) => 200 - close),
);
const shortFib = buildTrendFibonacci(
  shortCandles,
  "short",
  95.5,
  96.5,
  "EUR/USD",
);
assert.equal(shortFib.source, "confirmed-swing");
assert.ok(shortFib.swingStart > shortFib.swingEnd);
assert.equal(
  shortFib.ext_1_272,
  shortFib.swingStart - shortFib.range * 1.272,
);
assert.ok(shortFib.ext_1_272 > shortFib.ext_1_618);
assert.ok(shortFib.ext_1_618 > shortFib.ext_2_0);
assert.ok(shortFib.ext_2_0 > shortFib.ext_2_618);

const longRiskTargets = buildRiskRewardTargets(
  1.1,
  1.099,
  "long",
  "EUR/USD",
);
assert.deepEqual(longRiskTargets, [1.1015, 1.103, 1.106]);
const shortRiskTargets = buildRiskRewardTargets(
  1.1,
  1.101,
  "short",
  "EUR/USD",
);
assert.deepEqual(shortRiskTargets, [1.0985, 1.097, 1.094]);
assert.deepEqual(
  buildRiskRewardTargets(3750, 3749.9, "long", "XAU/USD"),
  [3750.15, 3750.3, 3750.6],
);
assert.equal(validatePendingLimitSetup("long", 1.1, 1.09, 1.11), null);
assert.equal(validatePendingLimitSetup("short", 1.1, 1.11, 1.09), null);
assert.match(
  validatePendingLimitSetup("long", 1.12, 1.09, 1.11),
  /TP1 has already been reached/,
);
assert.match(
  validatePendingLimitSetup("short", 1.08, 1.11, 1.09),
  /TP1 has already been reached/,
);
assert.match(
  validatePendingLimitSetup("long", 1.1, 1.11, 1.12),
  /BUY LIMIT entry is not below current price/,
);

const rangeFallbackFib = buildTrendFibonacci(
  makeSwingCandles(Array(20).fill(100)),
  "long",
  100,
  99,
  "EUR/USD",
);
assert.equal(rangeFallbackFib.source, "range-fallback");
assert.ok(rangeFallbackFib.ext_1_272 > 100);

const narrowGoldCandles = makeSwingCandles(
  [3749.99, 3750, 3750.01, 3750, 3749.99, 3750, 3750.01, 3750.02, 3750.01, 3750, 3750.01, 3750.02, 3750.01, 3750, 3749.99, 3750],
).map((candle) => ({
  ...candle,
  high: candle.close + 0.002,
  low: candle.close - 0.002,
}));
const narrowGoldFib = buildTrendFibonacci(
  narrowGoldCandles,
  "long",
  3750,
  3749.99,
  "XAU/USD",
);
const roundedGoldTargets = [
  narrowGoldFib.ext_1_272,
  narrowGoldFib.ext_1_618,
  narrowGoldFib.ext_2_0,
  narrowGoldFib.ext_2_618,
].map((target) => Number(target.toFixed(2)));
assert.equal(narrowGoldFib.source, "range-fallback");
assert.ok(
  roundedGoldTargets[0] < roundedGoldTargets[1] &&
    roundedGoldTargets[1] < roundedGoldTargets[2] &&
    roundedGoldTargets[2] < roundedGoldTargets[3],
  "rounded gold Fibonacci targets must remain distinct and ordered",
);

assert.equal(MIN_LIQUIDITY_TARGET_R, 1.5);
assert.deepEqual(
  selectLiquidityTarget("long", 100, 99, [
    { price: 101, source: "too close" },
    { price: 101.5, source: "nearest valid" },
    { price: 103, source: "farther valid" },
  ]),
  { price: 101.5, source: "nearest valid" },
);
assert.deepEqual(
  selectLiquidityTarget("short", 100, 101, [
    { price: 99, source: "too close" },
    { price: 98.5, source: "nearest valid" },
    { price: 97, source: "farther valid" },
  ]),
  { price: 98.5, source: "nearest valid" },
);
assert.equal(
  selectLiquidityTarget("long", 100, 99, [
    { price: 101.49, source: "below minimum reward" },
  ]),
  null,
);

const equalHighCandles = Array.from({ length: 15 }, () => ({
  open: 101,
  high: 102,
  low: 100,
  close: 101,
  is_green: true,
}));
equalHighCandles[3].high = 105;
equalHighCandles[10].high = 105.05;
const equalHighLiquidity = detectLiquidity(equalHighCandles).find(
  (level) => level.type === "buy_side",
);
assert.ok(equalHighLiquidity);
assert.equal(equalHighLiquidity.touches, 2);
assert.equal(equalHighLiquidity.index, 10);
assert.ok(Math.abs(equalHighLiquidity.price - 105.05) < 0.0001);
equalHighCandles[12].high = 106;
assert.equal(
  detectLiquidity(equalHighCandles).some((level) => level.type === "buy_side"),
  false,
  "an already-swept equal-high pool must not remain a target",
);

const zoneTimestampCandles = Array.from({ length: 30 }, (_, index) => {
  const isPostImpulse = index > 11;
  const price = isPostImpulse ? 100.2 : 100;
  return {
    time: 1_700_200_000 + index * 300,
    open: isPostImpulse ? 100.2 : 100,
    high: isPostImpulse ? 100.21 : 100.01,
    low: isPostImpulse ? 100.19 : 99.99,
    close: isPostImpulse ? 100.2 : 100.001,
    volume: 100,
    is_green: true,
  };
});
zoneTimestampCandles[11] = {
  ...zoneTimestampCandles[11],
  open: 100.001,
  high: 100.21,
  low: 100,
  close: 100.2,
  is_green: true,
};
const timestampedZones = computeOverlays("EUR/USD", zoneTimestampCandles).sdZones;
assert.ok(
  timestampedZones.some((zone) => zone.formedAt === zoneTimestampCandles[10].time),
  "supply/demand zone formation must retain candle time for post-sweep sequencing",
);

const profileCandles = [
  ...Array.from({ length: 8 }, () => ({
    open: 1.1,
    high: 1.1002,
    low: 1.0998,
    close: 1.1001,
    volume: 100,
    is_green: true,
    time: 1,
  })),
  ...Array.from({ length: 3 }, () => ({
    open: 1.2,
    high: 1.2002,
    low: 1.1998,
    close: 1.2001,
    volume: 5,
    is_green: true,
    time: 2,
  })),
];

const profile = computeVolumeProfile(profileCandles, "1m");
assert.ok(profile);
assert.equal(profile.source, "ohlcv-estimate");
assert.equal(profile.timeframe, "1m");
assert.ok(profile.poc < 1.11, "POC should follow the heavier traded bar volume");

const candles = makeCandles();
const neutralStructure = {
  trend: "neutral",
  lastEvent: null,
  events: [],
  lastSwingHigh: null,
  lastSwingLow: null,
};
const signalInput = {
  pair: "EUR/USD",
  timeframe: "5m",
  candles,
  m15Candles: candles,
  overlays: {
    sdZones: [],
    orderBlocks: [],
    fvgs: [],
    liquidityZones: [],
    smcSupplyDemand: [],
    sma9: [],
    sma21: [],
    sma200: [],
    ema50: [],
    vwap: [],
    supertrend: [],
    rsi: [],
    roundNumbers: [],
    pivots: null,
    sessions: [],
    largeRangeCandles: [],
    volumeProfile: null,
    structure: neutralStructure,
    premiumDiscount: null,
    liquiditySweeps: [],
  },
  currentPrice: candles[candles.length - 1].close,
  sniperMode: "scoring",
  allowProvisionalSignal: true,
  mtf: {
    d1Structure: { trend: "bullish" },
    h4Structure: { trend: "bullish" },
    h1Structure: { trend: "bullish" },
    m15Structure: { trend: "bearish" },
    h1LiquidityZones: [
      { type: "buy_side", price: 1.102, touches: 2, index: 20 },
      { type: "buy_side", price: 1.103, touches: 2, index: 30 },
    ],
    usdStrength: { score: 10, bias: "usd-strong", details: [] },
  },
  d1Candles: candles,
  h4Candles: candles,
  h1Candles: candles,
};
const result = buildInstitutionalSignal(signalInput);

assert.ok(result.setup, result.reason);
assert.equal(result.setup.setupStatus, "provisional");
assert.equal(result.setup.confidence, "LOW");
assert.equal(result.setup.direction, "long");
assert.ok(result.setup.stopLoss < result.setup.entry);
assert.ok(result.setup.takeProfit1 > result.setup.entry);
assert.equal(result.setup.takeProfit2, 0);
assert.equal(result.setup.takeProfit3, 0);
assert.match(result.setup.institutional.tpSources[0], /liquidity/);
assert.ok(
  Math.abs(result.setup.entry - result.setup.stopLoss) >=
    calculateAtr(candles) * 1.5 - 0.00001,
);
assert.match(result.setup.institutional.slSource, /m15-.*atr-buffer/);
assert.ok(
  result.setup.notes.some((note) => /fallback uses 5-candle pivots/.test(note)),
);
assert.ok(
  Number(result.setup.riskReward[0].slice(2)) >= MIN_LIQUIDITY_TARGET_R,
);
assert.match(result.reason, /Provisional LONG candidate/);
assert.ok(result.setup.institutional.apaFramework);
assert.ok(result.setup.notes.some((note) => /Walk-forward sweep\/break\/retest replay/.test(note)));
assert.ok(result.setup.notes.some((note) => /Invalidation X:/.test(note)));

const basePricesByPair = {
  "USD/CHF": 0.9,
  "USD/CAD": 1.35,
  "XAU/USD": 2400,
  "XAG/USD": 30,
  "BTC/USD": 60_000,
  "ETH/USD": 3_000,
};
const allPairSignals = PAIRS.map((pair) => {
  const basePrice =
    basePricesByPair[pair] ?? (pair.includes("JPY") ? 150 : 1.1);
  const pairCandles = candles.map((candle) => {
    const scale = basePrice / 1.1;
    return {
      ...candle,
      open: candle.open * scale,
      high: candle.high * scale,
      low: candle.low * scale,
      close: candle.close * scale,
    };
  });
  const pairOverlays = computeOverlays(pair, pairCandles);
  const pairMtf = {
    ...signalInput.mtf,
    h1Zones: pairOverlays.sdZones,
    m15Zones: pairOverlays.sdZones,
    h1LiquidityZones: pairOverlays.liquidityZones,
    m15LiquidityZones: pairOverlays.liquidityZones,
    usdStrength: { score: 0, bias: "mixed", details: [] },
  };
  return {
    pair,
    pairCandles,
    result: buildInstitutionalSignal({
      ...signalInput,
      pair,
      candles: pairCandles,
      currentPrice: pairCandles[pairCandles.length - 1].close,
      overlays: pairOverlays,
      mtf: pairMtf,
      d1Candles: pairCandles,
      h4Candles: pairCandles,
      h1Candles: pairCandles,
      m15Candles: pairCandles,
      m15Overlays: pairOverlays,
    }),
  };
});

for (const { pair, pairCandles, result: pairResult } of allPairSignals) {
  assert.ok(pairResult.setup, `${pair}: ${pairResult.reason}`);
  const setup = pairResult.setup;
  assert.ok(Number.isFinite(setup.entry), `${pair}: entry must be finite`);
  assert.ok(Number.isFinite(setup.stopLoss), `${pair}: stop must be finite`);
  assert.ok(Number.isFinite(setup.takeProfit1), `${pair}: TP must be finite`);
  assert.ok(
    setup.direction === "long"
      ? setup.stopLoss < setup.entry && setup.takeProfit1 > setup.entry
      : setup.stopLoss > setup.entry && setup.takeProfit1 < setup.entry,
    `${pair}: entry, stop, and TP must be correctly ordered`,
  );
  assert.ok(
    Math.abs(setup.entry - setup.stopLoss) / calculateAtr(pairCandles) >= 0.74,
    `${pair}: stop should respect the 0.75 M15 ATR minimum distance`,
  );
  assert.match(
    setup.institutional.slSource,
    /^m15-.*atr-buffer$/,
    `${pair}: stop must be derived from M15 data`,
  );
  assert.ok(
    Number(setup.riskReward[0].slice(2)) >= MIN_LIQUIDITY_TARGET_R - 0.01,
    `${pair}: target should meet the minimum reward-to-risk`,
  );
}

const recentLongLiquidityStop = selectM15LiquidityAtrStop(
  "long",
  1.11,
  1.105,
  candles,
  calculateAtr(candles),
  "EUR/USD",
  [
    {
      type: "sell_side",
      price: 1.1048,
      touches: 2,
      index: candles.length - 2,
    },
  ],
);
assert.equal(recentLongLiquidityStop?.basis, "liquidity-pool");
assert.equal(recentLongLiquidityStop?.liquiditySide, "sell_side");
assert.ok(recentLongLiquidityStop?.stopLoss < 1.1048);
const recentShortLiquidityStop = selectM15LiquidityAtrStop(
  "short",
  1.09,
  1.095,
  candles,
  calculateAtr(candles),
  "EUR/USD",
  [
    {
      type: "buy_side",
      price: 1.0952,
      touches: 2,
      index: candles.length - 2,
    },
  ],
);
assert.equal(recentShortLiquidityStop?.basis, "liquidity-pool");
assert.equal(recentShortLiquidityStop?.liquiditySide, "buy_side");
assert.ok(recentShortLiquidityStop?.stopLoss > 1.0952);
const swingLiquidityFallbackStop = selectM15LiquidityAtrStop(
  "long",
  1.11,
  1.105,
  candles,
  calculateAtr(candles),
  "EUR/USD",
);
assert.equal(swingLiquidityFallbackStop?.basis, "swing-liquidity");
assert.ok(
  swingLiquidityFallbackStop?.stopLoss <
    swingLiquidityFallbackStop?.referencePrice,
);
const minimumDistanceLiquidityStop = selectM15LiquidityAtrStop(
  "long",
  1.101,
  1.1009,
  candles,
  0.001,
  "EUR/USD",
  [
    {
      type: "sell_side",
      price: 1.1008,
      touches: 2,
      index: candles.length - 2,
    },
  ],
);
assert.equal(minimumDistanceLiquidityStop?.minimumDistanceApplied, true);
assert.ok(minimumDistanceLiquidityStop?.stopLoss < 1.1008);

const provisionalStopLiquidityPoolPrice =
  result.setup.entry - calculateAtr(candles);
const liquidityBackedProvisionalResult = buildInstitutionalSignal({
  ...signalInput,
  mtf: {
    ...signalInput.mtf,
    m15LiquidityZones: [
      {
        type: "sell_side",
        price: provisionalStopLiquidityPoolPrice,
        touches: 2,
        index: candles.length - 2,
      },
    ],
  },
});
assert.ok(liquidityBackedProvisionalResult.setup);
assert.ok(
  liquidityBackedProvisionalResult.setup.stopLoss <
    provisionalStopLiquidityPoolPrice,
  "the long stop must be below its M15 sell-side liquidity pool",
);
assert.equal(
  liquidityBackedProvisionalResult.setup.institutional.slSource,
  "m15-sell-side-liquidity-pool-atr-buffer",
);
assert.ok(
  liquidityBackedProvisionalResult.setup.notes.some((note) =>
    /0\.25 M15 ATR\(14\)/.test(note),
  ),
);
assert.ok(
  liquidityBackedProvisionalResult.setup.notes.some((note) =>
    /0\.75 ATR minimum distance/.test(note),
  ),
);
const missingM15Result = buildInstitutionalSignal({
  ...signalInput,
  m15Candles: [],
});
assert.equal(missingM15Result.setup, null);
assert.match(missingM15Result.reason, /at least 20 closed M15 candles/i);
assert.equal(
  selectLiquidityTarget("long", 100, 98, [
    { price: 104, source: "H4 target" },
    { price: 103, source: "M5 target" },
  ])?.source,
  "M5 target",
);

const noFallbackResult = buildInstitutionalSignal({
  ...signalInput,
  allowProvisionalSignal: false,
});
assert.equal(noFallbackResult.setup, null);

const strictResult = buildInstitutionalSignal({
  ...signalInput,
  sniperMode: "strict",
});
assert.equal(strictResult.setup?.setupStatus, "provisional");
assert.match(strictResult.reason, /not confirmed/i);

const btcCandles = candles.map((candle) => ({
  ...candle,
  open: 50_000 + (candle.open - 1.1) * 100_000,
  high: 50_000 + (candle.high - 1.1) * 100_000,
  low: 50_000 + (candle.low - 1.1) * 100_000,
  close: 50_000 + (candle.close - 1.1) * 100_000,
}));
const btcResult = buildInstitutionalSignal({
  ...signalInput,
  pair: "BTC/USD",
  candles: btcCandles,
  m15Candles: btcCandles,
  currentPrice: btcCandles[btcCandles.length - 1].close,
  d1Candles: btcCandles,
  h4Candles: btcCandles,
  h1Candles: btcCandles,
});
assert.equal(btcResult.setup?.setupStatus, "provisional");
assert.equal(btcResult.setup?.direction, "long");
assert.ok(btcResult.setup?.stopLoss < btcResult.setup?.entry);
assert.ok(btcResult.setup?.takeProfit1 > btcResult.setup?.entry);
assert.ok(
  Number(btcResult.setup?.riskReward[0].slice(2)) >= MIN_LIQUIDITY_TARGET_R,
);

const cryptoLogReturns = Array.from(
  { length: 72 },
  (_, index) => [0.004, -0.002, 0.006, -0.001, 0.003][index % 5],
);
const btcH1Candles = makeCryptoCandles(60_000, cryptoLogReturns);
const ethH1Candles = makeCryptoCandles(
  3_000,
  cryptoLogReturns.map((value) => value * 0.8),
);
const btcCoMovement = analyzeCryptoCorrelation(
  "BTC/USD",
  btcH1Candles,
  "ETH/USD",
  ethH1Candles,
  "bearish",
  "bullish",
);
const ethCoMovement = analyzeCryptoCorrelation(
  "ETH/USD",
  ethH1Candles,
  "BTC/USD",
  btcH1Candles,
  "bullish",
  "bearish",
);
assert.ok((btcCoMovement.correlation ?? 0) >= 0.65);
assert.equal(btcCoMovement.sampleCount, 72);
assert.equal(btcCoMovement.direction, "long");
assert.equal(ethCoMovement.direction, btcCoMovement.direction);
const insufficientCryptoData = analyzeCryptoCorrelation(
  "BTC/USD",
  btcH1Candles.slice(0, 20),
  "ETH/USD",
  ethH1Candles.slice(0, 20),
  "bullish",
  "bullish",
);
assert.equal(insufficientCryptoData.correlation, null);
assert.equal(insufficientCryptoData.direction, null);

const inverseEthH1Candles = makeCryptoCandles(
  3_000,
  cryptoLogReturns.map((value) => -value * 0.8),
);
const inverseBtcCoMovement = analyzeCryptoCorrelation(
  "BTC/USD",
  btcH1Candles,
  "ETH/USD",
  inverseEthH1Candles,
  "bullish",
  "bearish",
);
const inverseEthCoMovement = analyzeCryptoCorrelation(
  "ETH/USD",
  inverseEthH1Candles,
  "BTC/USD",
  btcH1Candles,
  "bearish",
  "bullish",
);
assert.ok((inverseBtcCoMovement.correlation ?? 0) <= -0.65);
assert.equal(inverseBtcCoMovement.direction, "long");
assert.equal(inverseEthCoMovement.direction, "short");

const shortCryptoLogReturns = cryptoLogReturns.map((value) => -value);
const fallingBtcH1Candles = makeCryptoCandles(60_000, shortCryptoLogReturns);
const fallingEthH1Candles = makeCryptoCandles(
  3_000,
  shortCryptoLogReturns.map((value) => value * 0.8),
);
const fallingCryptoContext = analyzeCryptoCorrelation(
  "BTC/USD",
  fallingBtcH1Candles,
  "ETH/USD",
  fallingEthH1Candles,
  "bullish",
  "bearish",
);
assert.equal(fallingCryptoContext.direction, "short");
const fallingEthCryptoContext = analyzeCryptoCorrelation(
  "ETH/USD",
  fallingEthH1Candles,
  "BTC/USD",
  fallingBtcH1Candles,
  "bearish",
  "bullish",
);
assert.equal(fallingEthCryptoContext.direction, "short");
const coMovementSignal = buildInstitutionalSignal({
  ...signalInput,
  pair: "BTC/USD",
  candles: btcCandles,
  currentPrice: btcCandles[btcCandles.length - 1].close,
  d1Candles: btcCandles,
  h4Candles: btcCandles,
  h1Candles: btcCandles,
  mtf: {
    ...signalInput.mtf,
    m15LiquidityZones: [
      {
        type: "buy_side",
        price:
          btcCandles[btcCandles.length - 1].close +
          calculateAtr(btcCandles) * 0.5,
        touches: 2,
        index: btcCandles.length - 2,
      },
    ],
    cryptoCorrelation: fallingCryptoContext,
  },
});
assert.equal(coMovementSignal.setup?.direction, "short");
assert.ok(
  coMovementSignal.setup?.notes.some((note) =>
    /shared SHORT bias applied/.test(note),
  ),
);
const ethSignalCandles = candles.map((candle) => {
  const scale = 3_000 / 1.1;
  return {
    ...candle,
    open: candle.open * scale,
    high: candle.high * scale,
    low: candle.low * scale,
    close: candle.close * scale,
  };
});
const ethCoMovementSignal = buildInstitutionalSignal({
  ...signalInput,
  pair: "ETH/USD",
  candles: ethSignalCandles,
  m15Candles: ethSignalCandles,
  currentPrice: ethSignalCandles[ethSignalCandles.length - 1].close,
  d1Candles: ethSignalCandles,
  h4Candles: ethSignalCandles,
  h1Candles: ethSignalCandles,
  mtf: {
    ...signalInput.mtf,
    m15LiquidityZones: [
      {
        type: "buy_side",
        price:
          ethSignalCandles[ethSignalCandles.length - 1].close +
          calculateAtr(ethSignalCandles) * 0.5,
        touches: 2,
        index: ethSignalCandles.length - 2,
      },
    ],
    cryptoCorrelation: fallingEthCryptoContext,
  },
});
assert.equal(ethCoMovementSignal.setup?.direction, "short");

const singleTargetCandles = makeCandles().map((candle) => ({ ...candle }));
singleTargetCandles[58] = {
  ...singleTargetCandles[58],
  open: 1.1009,
  high: 1.10105,
  low: 1.10075,
  close: 1.1008,
  is_green: false,
};
singleTargetCandles[59] = {
  ...singleTargetCandles[59],
  open: 1.1007,
  high: 1.1013,
  low: 1.1006,
  close: 1.1012,
  is_green: true,
};
const sweepIndex = 50;
const postSweepShift = {
  type: "CHoCH",
  direction: "bullish",
  level: 1.1009,
  index: 55,
  time: singleTargetCandles[55].time,
};
const singleTargetInput = {
  ...signalInput,
  candles: singleTargetCandles,
  currentPrice: 1.1012,
  overlays: {
    ...signalInput.overlays,
    structure: {
      ...neutralStructure,
      trend: "bullish",
      lastEvent: postSweepShift,
      events: [postSweepShift],
    },
    liquiditySweeps: [
      {
        side: "sell_side",
        level: 1.1007,
        index: sweepIndex,
        time: singleTargetCandles[sweepIndex].time,
        reclaimed: true,
      },
    ],
    volumeProfile: {
      bins: [],
      poc: 1.101,
      vah: 1.1012,
      val: 1.1008,
      totalVolume: 100,
      valueAreaPercent: 70,
      source: "ohlcv-estimate",
      timeframe: "1m",
    },
    fvgs: [
      {
        type: "bullish",
        top: 1.10105,
        bottom: 1.10095,
        index: 56,
      },
    ],
  },
  mtf: {
    ...signalInput.mtf,
    d1Structure: { trend: "bullish" },
    h4Structure: { trend: "bullish" },
    h1Structure: { trend: "bullish" },
    m15Structure: { trend: "bullish" },
    m15Zones: [
      {
        type: "demand",
        top: 1.1011,
        bottom: 1.1009,
        index: 56,
        formedAt: singleTargetCandles[56].time,
        swingHigh: 1.1011,
        swingLow: 1.1009,
        distanceToPrice: 0.0001,
        atZone: false,
      },
    ],
    h1LiquidityZones: [
      { type: "buy_side", price: 1.103, touches: 2, index: 20 },
    ],
    usdStrength: { score: -10, bias: "usd-weak", details: [] },
  },
  m15Candles: singleTargetCandles,
  h1Candles: singleTargetCandles,
};
const singleTargetResult = buildInstitutionalSignal(singleTargetInput);
assert.ok(singleTargetResult.setup, singleTargetResult.reason);
assert.equal(singleTargetResult.setup.setupStatus, "confirmed");
assert.equal(singleTargetResult.setup.direction, "long");
assert.ok(
  singleTargetResult.setup.stopLoss < singleTargetCandles[sweepIndex].low,
  "stop loss must sit beyond the sell-side sweep extreme",
);
assert.ok(singleTargetResult.setup.takeProfit1 > singleTargetInput.currentPrice);
assert.equal(singleTargetResult.setup.takeProfit2, 0);
assert.equal(singleTargetResult.setup.takeProfit3, 0);
assert.equal(singleTargetResult.setup.riskReward[1], "");
assert.equal(singleTargetResult.setup.riskReward[2], "");
assert.ok(
  Number(singleTargetResult.setup.riskReward[0].slice(2)) >=
    MIN_LIQUIDITY_TARGET_R,
  "the one liquidity target must meet the minimum reward-to-risk",
);
assert.ok(
  singleTargetResult.setup.institutional.tpSources[0].includes("liquidity"),
);

const singleTargetAtr = calculateAtr(singleTargetCandles);
const singleTargetStopPoolPrice =
  1.1009 - Math.max(singleTargetAtr * 0.25, 0.0002);
const liquidityBackedConfirmedResult = buildInstitutionalSignal({
  ...singleTargetInput,
  mtf: {
    ...singleTargetInput.mtf,
    m15LiquidityZones: [
      {
        type: "sell_side",
        price: singleTargetStopPoolPrice,
        touches: 2,
        index: singleTargetCandles.length - 2,
      },
    ],
  },
});
assert.ok(liquidityBackedConfirmedResult.setup, liquidityBackedConfirmedResult.reason);
assert.equal(liquidityBackedConfirmedResult.setup.setupStatus, "confirmed");
assert.ok(
  liquidityBackedConfirmedResult.setup.stopLoss < singleTargetStopPoolPrice,
  "the confirmed long stop must be below its M15 sell-side liquidity pool",
);
assert.equal(
  liquidityBackedConfirmedResult.setup.institutional.slSource,
  "m15-sell-side-liquidity-pool-atr-buffer",
);

const multiTimeframeLiquidityResult = buildInstitutionalSignal({
  ...singleTargetInput,
  d1Candles: [],
  h1Candles: [],
  m15Candles: singleTargetCandles,
  mtf: {
    ...singleTargetInput.mtf,
    h1LiquidityZones: [],
    m15LiquidityZones: [],
  },
  h4Candles: makeTimeframeLiquidityCandles(),
});
assert.ok(
  multiTimeframeLiquidityResult.setup,
  multiTimeframeLiquidityResult.reason,
);
assert.match(
  multiTimeframeLiquidityResult.setup.institutional.slSource,
  /m15-.*atr-buffer/,
);
assert.match(
  multiTimeframeLiquidityResult.setup.institutional.tpSources[0],
  /H4 unmitigated swing high liquidity/,
);

const flatCandles = candles.map((candle) => ({
  ...candle,
  open: 1.1,
  high: 1.1,
  low: 1.1,
  close: 1.1,
}));
const higherTimeframeAtrResult = buildInstitutionalSignal({
  ...signalInput,
  candles: flatCandles,
  currentPrice: 1.1,
  m15Candles: candles,
  mtf: {
    ...signalInput.mtf,
    m15LiquidityZones: [
      {
        type: "sell_side",
        price: 1.0995,
        touches: 2,
        index: candles.length - 2,
      },
    ],
  },
});
assert.equal(higherTimeframeAtrResult.setup?.setupStatus, "provisional");
assert.ok(higherTimeframeAtrResult.setup?.stopLoss < 1.1);
assert.ok(higherTimeframeAtrResult.setup?.takeProfit1 > 1.1);

const noAtrResult = buildInstitutionalSignal({
  ...signalInput,
  candles: flatCandles,
  currentPrice: 1.1,
  m15Candles: flatCandles,
  h1Candles: flatCandles,
});
assert.equal(noAtrResult.setup, null);
assert.match(noAtrResult.reason, /no measurable range/);

console.log("Signal model checks passed.");
