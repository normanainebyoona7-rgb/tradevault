const assert = require("node:assert/strict");
const fs = require("node:fs");
const Module = require("node:module");
const path = require("node:path");
const test = require("node:test");
const ts = require("typescript");

const root = path.resolve(__dirname);
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request.startsWith("@/")) {
    request = path.join(root, "src", request.slice(2));
  }
  return originalResolve.call(this, request, parent, isMain, options);
};
require.extensions[".ts"] = function (module, filename) {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: filename,
  }).outputText;
  module._compile(output, filename);
};

const { buildInstitutionalSignal } = require(path.join(root, "src", "lib", "signal.ts"));
const { detectMarketStructure, premiumDiscount } = require(path.join(root, "src", "lib", "market-structure.ts"));

const START = Math.floor(Date.UTC(2026, 0, 1) / 1000);
const H1 = 60 * 60;

function candle(time, open, high, low, close, volume = 100) {
  return {
    time,
    open,
    high,
    low,
    close,
    volume,
    is_green: close >= open,
  };
}

function makeCandles() {
  const candles = Array.from({ length: 120 }, (_, i) => {
    const time = START + i * H1;
    const base = 1.0918 + Math.sin(i / 5) * 0.0004;
    return candle(time, base, base + 0.0005, base - 0.0005, base + 0.0001);
  });
  for (let i = 69; i <= 79; i++) {
    candles[i] = candle(START + i * H1, 1.0930, 1.0935, 1.0928, 1.0932);
  }
  candles[80] = candle(START + 80 * H1, 1.0920, 1.0942, 1.0930, 1.0935);
  for (let i = 81; i <= 88; i++) {
    const high = i === 88 ? 1.0932 : 1.0934;
    candles[i] = candle(START + i * H1, 1.0929, high, 1.0930, 1.0931);
  }
  candles[89] = candle(START + 89 * H1, 1.0940, 1.0942, 1.0925, 1.0932);
  candles[90] = candle(START + 90 * H1, 1.0933, 1.0970, 1.0936, 1.0965, 900);
  for (let i = 91; i < candles.length; i++) {
    const close = 1.0964 + (i - 91) * 0.00008;
    candles[i] = candle(START + i * H1, close - 0.0002, close + 0.0003, close - 0.0004, close);
  }
  return candles;
}

function mirrorCandle(value) {
  return {
    ...value,
    open: 2.2 - value.open,
    high: 2.2 - value.low,
    low: 2.2 - value.high,
    close: 2.2 - value.close,
    is_green: value.close < value.open,
  };
}

function makeFixture(timeframe = "1H") {
  const candles = makeCandles();
  const zone = {
    type: "demand",
    top: 1.0950,
    bottom: 1.0920,
    index: 10,
    formedAt: candles[10].time,
    swingHigh: 1.0950,
    swingLow: 1.0920,
    distanceToPrice: 0.0030,
    atZone: false,
  };
  const profile = {
    bins: [],
    poc: 1.0940,
    vah: 1.0970,
    val: 1.0910,
    totalVolume: 1000,
    valueAreaPercent: 70,
    source: "feed-volume",
  };
  return {
    pair: "EUR/USD",
    timeframe,
    candles,
    overlays: {
      sdZones: [zone],
      volumeProfile: profile,
      structure: detectMarketStructure(candles),
      premiumDiscount: premiumDiscount(candles, 60),
    },
    currentPrice: 1.0980,
  };
}

function mirrorFixture(fixture) {
  const candles = fixture.candles.map(mirrorCandle);
  const zone = fixture.overlays.sdZones[0];
  const profile = fixture.overlays.volumeProfile;
  return {
    pair: fixture.pair,
    timeframe: fixture.timeframe,
    candles,
    overlays: {
      sdZones: [{
        ...zone,
        type: "supply",
        top: 2.2 - zone.bottom,
        bottom: 2.2 - zone.top,
        swingHigh: 2.2 - zone.swingLow,
        swingLow: 2.2 - zone.swingHigh,
      }],
      volumeProfile: {
        ...profile,
        poc: 2.2 - profile.poc,
        vah: 2.2 - profile.val,
        val: 2.2 - profile.vah,
      },
      structure: detectMarketStructure(candles),
      premiumDiscount: premiumDiscount(candles, 60),
    },
    currentPrice: 2.2 - fixture.currentPrice,
  };
}

function expectNoSetup(input, reasonPattern) {
  const result = buildInstitutionalSignal(input);
  assert.equal(result.setup, null);
  if (reasonPattern) assert.match(result.reason, reasonPattern);
}

test("validated bullish setup emits a reachable POC BUY_LIMIT with exact R targets", () => {
  const input = makeFixture();
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  const signal = result.setup;
  assert.equal(signal.orderType, "limit");
  assert.equal(signal.signalLabel, "BUY LIMIT");
  assert.equal(signal.institutional.selection, "institutional");
  assert.equal(signal.institutional.pocEntry, true);
  assert.equal(signal.institutional.gates.fvgOverlap, true);
  assert.equal(signal.entry, input.overlays.volumeProfile.poc);
  assert.ok(signal.entry < input.currentPrice);
  assert.ok(signal.stopLoss < signal.institutional.liquidityLevel);
  assert.ok(signal.institutional.atrBuffer > 0);
  const risk = signal.entry - signal.stopLoss;
  assert.ok(Math.abs(signal.takeProfit1 - (signal.entry + risk)) < 1e-10);
  assert.ok(Math.abs(signal.takeProfit2 - (signal.entry + risk * 1.5)) < 1e-10);
  assert.ok(Math.abs(signal.takeProfit3 - (signal.entry + risk * 3)) < 1e-10);
  assert.doesNotMatch(JSON.stringify(signal), /MARKET_(?:BUY|SELL)|"orderType":"market"/i);
});

test("mirrored validated bearish setup emits a reachable POC SELL_LIMIT", () => {
  const input = mirrorFixture(makeFixture());
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.signalLabel, "SELL LIMIT");
  assert.equal(result.setup.orderType, "limit");
  assert.equal(result.setup.institutional.pocEntry, true);
  assert.ok(result.setup.entry > input.currentPrice);
});

test("estimated range-proxy volume falls back without claiming feed-volume confirmation", () => {
  const input = makeFixture();
  input.overlays.volumeProfile.source = "range-proxy";
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.institutional.selection, "best-valid");
  assert.equal(result.setup.institutional.gates.volumeProfile, false);
  assert.equal(result.setup.orderType, "limit");
});

test("a fresh displaced order block without FVG uses a disclosed best-valid fallback", () => {
  const input = makeFixture();
  input.candles[88].high = 1.0940;
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.institutional.selection, "best-valid");
  assert.equal(result.setup.institutional.gates.fvgOverlap, false);
  assert.ok(result.setup.institutional.missedGates.includes("FVG overlap"));
  assert.equal(result.setup.orderType, "limit");
});

test("a mitigated selected-timeframe order block is rejected", () => {
  const input = makeFixture();
  input.candles[105].low = input.overlays.sdZones[0].bottom;
  expectNoSetup(input, /No fresh|No reachable/);
});

test("a limit that price has already crossed is never converted to market", () => {
  const input = makeFixture();
  input.currentPrice = 1.0900;
  expectNoSetup(input, /No reachable/);
});

test("missing supply/demand overlap keeps a valid order-block signal", () => {
  const input = makeFixture();
  input.overlays.sdZones = [];
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.institutional.supplyDemand, null);
  assert.ok(result.setup.institutional.missedGates.includes("supply/demand overlap"));
});

test("SMC disagreement selects a clearly labeled best-valid fallback", () => {
  const input = makeFixture();
  input.overlays.structure = {
    trend: "neutral",
    lastEvent: null,
    events: [],
    lastSwingHigh: null,
    lastSwingLow: null,
  };
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.institutional.selection, "best-valid");
  assert.equal(result.setup.institutional.gates.structureAligned, false);
  assert.equal(result.setup.confirmation.status, "partial");
});

test("selected timeframe controls analysis, entry, risk, and setup identity", () => {
  const input = makeFixture("15m");
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.timeframe, "15m");
  assert.equal(result.setup.riskTimeframe, "15m");
  assert.equal(result.setup.institutional.analysisTimeframe, "15m");
  assert.equal(result.setup.institutional.entryTimeframe, "15m");
  assert.equal(result.setup.institutional.liquidityTimeframe, "15m");
  assert.match(result.setup.setupId, /:15m:/);
});

test("the same selected-timeframe order block keeps a stable setup identity", () => {
  const first = buildInstitutionalSignal(makeFixture()).setup;
  const moved = makeFixture();
  moved.currentPrice += 0.0002;
  const second = buildInstitutionalSignal(moved).setup;
  assert.ok(first && second);
  assert.equal(first.setupId, second.setupId);
});

test("POC outside the block uses a 25% order-block entry", () => {
  const input = makeFixture();
  input.overlays.volumeProfile.poc = 1.0970;
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.institutional.pocEntry, false);
  assert.notEqual(result.setup.entry, input.overlays.volumeProfile.poc);
  assert.ok(result.setup.entry >= result.setup.zone.bottom);
  assert.ok(result.setup.entry <= result.setup.zone.top);
});

test("no valid order block is fabricated when the chart has none", () => {
  const input = makeFixture();
  input.candles = Array.from({ length: 120 }, (_, i) =>
    candle(START + i * H1, 1.0995, 1.1000, 1.0990, 1.0996),
  );
  input.overlays.structure = detectMarketStructure(input.candles);
  input.overlays.premiumDiscount = premiumDiscount(input.candles, 60);
  expectNoSetup(input, /No fresh, unmitigated/);
});
