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

const { buildInstitutionalSignal } = require("./src/lib/signal.ts");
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
const result = buildInstitutionalSignal({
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
  sniperMode: "strict",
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
});

assert.ok(result.setup, "strict-mode analysis should return a fallback candidate");
assert.equal(
  result.setup.direction,
  "long",
  "higher-timeframe structure should lead conflicting USD and M15 inputs",
);
assert.equal(result.setup.confidence, "LOW");
assert.ok(result.setup.score <= 49);
assert.ok(
  result.setup.notes.some((note) => note.includes("LOW-confidence fallback")),
);

console.log("Signal model checks passed.");
