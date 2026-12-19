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
  validatePendingLimitSetup,
} = require("./src/lib/signal.ts");
const { computeVolumeProfile } = require("./src/lib/overlays.ts");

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
  mtf: {
    d1Structure: { trend: "bullish" },
    h4Structure: { trend: "bullish" },
    h1Structure: { trend: "bullish" },
    m15Structure: { trend: "bearish" },
    usdStrength: { score: 10, bias: "usd-strong", details: [] },
  },
  d1Candles: candles,
  h4Candles: candles,
  h1Candles: candles,
};
const result = buildInstitutionalSignal(signalInput);

assert.ok(result.setup, "scoring mode should return a reviewable candidate");
assert.equal(
  result.setup.direction,
  "long",
  "higher-timeframe structure should lead conflicting USD and M15 inputs",
);
assert.equal(result.setup.confidence, "LOW");
assert.ok(result.setup.score <= 49);
assert.ok(
  result.setup.notes.some((note) =>
    note.includes("Risk volatility source: M5 ATR"),
  ),
);
assert.ok(result.setup.stopLoss < result.setup.entry, "long stops must remain below entry");
assert.ok(
  result.setup.takeProfit1 > result.setup.entry &&
    result.setup.takeProfit1 < result.setup.takeProfit2 &&
    result.setup.takeProfit2 < result.setup.takeProfit3,
  "long risk/reward targets must increase in price toward TP3",
);
assert.deepEqual(result.setup.riskReward, ["1:1.5", "1:3.0", "1:6.0"]);
assert.equal(result.setup.rewardPips.length, 3);

const strictResult = buildInstitutionalSignal({
  ...signalInput,
  sniperMode: "strict",
});
assert.equal(strictResult.setup, null);
assert.match(strictResult.reason, /Strict sniper filters not met/);
assert.match(strictResult.reason, /recent liquidity sweep/);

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
});
assert.ok(
  higherTimeframeAtrResult.setup,
  "M15 ATR should provide a risk fallback when M5 candles are flat",
);
assert.ok(
  higherTimeframeAtrResult.setup.notes.some((note) =>
    note.includes("Risk volatility source: M15 ATR fallback"),
  ),
);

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
