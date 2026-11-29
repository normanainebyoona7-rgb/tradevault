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

const START = Math.floor(Date.UTC(2026, 0, 1) / 1000);
const H4 = 4 * 60 * 60;
const H1 = 60 * 60;
const M15 = 15 * 60;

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

function makeH4() {
  return Array.from({ length: 120 }, (_, i) => {
    const time = START + i * H4;
    const base = 1.085 + Math.sin(i / 4) * 0.0007;
    const value = candle(
      time,
      base - 0.0002,
      base + 0.0004,
      base - 0.0004,
      base + 0.0001,
    );
    if (i === 0) return candle(time, 1.0804, 1.0810, 1.0800, 1.0805);
    if (i === 70) return candle(time, 1.1150, 1.1200, 1.0810, 1.1190);
    if (i === 80) return candle(time, 1.0920, 1.0942, 1.0930, 1.0935);
    if (i >= 81 && i <= 109) return candle(time, 1.0924, 1.0936, 1.0931, 1.0930);
    if (i === 110) return candle(time, 1.0942, 1.0965, 1.0940, 1.0960);
    if (i > 110) {
      const close = 1.0961 + (i - 110) * 0.00015;
      return candle(time, close - 0.0003, Math.min(1.1200, close + 0.0004), close - 0.0005, close);
    }
    return value;
  });
}

function makeH1() {
  const candles = Array.from({ length: 100 }, (_, i) => {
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
  for (let i = 91; i < 100; i++) {
    const close = 1.0964 + (i - 91) * 0.00012;
    candles[i] = candle(START + i * H1, close - 0.0002, close + 0.0010, 1.0950, close);
  }
  return candles;
}

function makeM15() {
  const candles = Array.from({ length: 100 }, (_, i) => {
    const time = START + i * M15;
    const close = 1.0950 + Math.sin(i / 6) * 0.00005;
    return candle(time, close - 0.0001, close + 0.0003, 1.0945, close);
  });
  candles[99] = candle(START + 99 * M15, 1.0948, 1.0960, 1.0942, 1.0955, 700);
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

function overlay({ zones = [], profile = null, sma9 = 1.098, sma21 = 1.095 } = {}) {
  return {
    sdZones: zones,
    sma9: [{ time: START, value: sma9 }],
    sma21: [{ time: START, value: sma21 }],
    volumeProfile: profile,
  };
}

function makeFixture() {
  const h4 = makeH4();
  const h1 = makeH1();
  const m15 = makeM15();
  const h4Zone = {
    type: "demand",
    top: 1.0950,
    bottom: 1.0920,
    index: 10,
    formedAt: h4[10].time,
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
    candles: { "4H": h4, "1H": h1, "15m": m15 },
    overlays: {
      "4H": overlay({ zones: [h4Zone], profile: null }),
      "1H": overlay({ zones: [], profile }),
      "15m": overlay({ zones: [], profile: null }),
    },
    currentPrice: 1.0980,
  };
}

function mirrorFixture(fixture) {
  const zone = fixture.overlays["4H"].sdZones[0];
  const profile = fixture.overlays["1H"].volumeProfile;
  return {
    pair: fixture.pair,
    candles: {
      "4H": fixture.candles["4H"].map(mirrorCandle),
      "1H": fixture.candles["1H"].map(mirrorCandle),
      "15m": fixture.candles["15m"].map(mirrorCandle),
    },
    overlays: {
      "4H": overlay({
        zones: [{
          ...zone,
          type: "supply",
          top: 2.2 - zone.bottom,
          bottom: 2.2 - zone.top,
          swingHigh: 2.2 - zone.swingLow,
          swingLow: 2.2 - zone.swingHigh,
        }],
        profile: null,
        sma9: 1.102,
        sma21: 1.105,
      }),
      "1H": overlay({
        zones: [],
        profile: {
          ...profile,
          poc: 2.2 - profile.poc,
          vah: 2.2 - profile.val,
          val: 2.2 - profile.vah,
        },
      }),
      "15m": overlay({ zones: [], profile: null }),
    },
    currentPrice: 2.2 - fixture.currentPrice,
  };
}

function expectNoSetup(input, reasonPattern) {
  const result = buildInstitutionalSignal(input);
  assert.equal(result.setup, null);
  if (reasonPattern) assert.match(result.reason, reasonPattern);
}

test("validated bullish setup emits a reachable BUY_LIMIT with exact R targets", () => {
  const input = makeFixture();
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  const signal = result.setup;
  assert.equal(signal.orderType, "limit");
  assert.equal(signal.signalLabel, "BUY LIMIT");
  assert.ok(signal.entry < input.currentPrice);
  assert.ok(signal.stopLoss < signal.institutional.liquidityLevel);
  assert.ok(signal.institutional.atrBuffer > 0);
  const risk = signal.entry - signal.stopLoss;
  assert.ok(Math.abs(signal.takeProfit1 - (signal.entry + risk)) < 1e-10);
  assert.ok(Math.abs(signal.takeProfit2 - (signal.entry + risk * 1.5)) < 1e-10);
  assert.ok(Math.abs(signal.takeProfit3 - (signal.entry + risk * 3)) < 1e-10);
  assert.equal(signal.institutional.biasTimeframe, "4H");
  assert.equal(signal.institutional.setupTimeframe, "1H");
  assert.equal(signal.institutional.entryTimeframe, "15m");
  assert.equal(signal.institutional.liquidityTimeframe, "1H");
  assert.doesNotMatch(JSON.stringify(signal), /MARKET_(?:BUY|SELL)|"orderType":"market"/i);
});

test("mirrored validated bearish setup emits a reachable SELL_LIMIT", () => {
  const input = mirrorFixture(makeFixture());
  const result = buildInstitutionalSignal(input);
  assert.ok(result.setup, result.reason);
  assert.equal(result.setup.signalLabel, "SELL LIMIT");
  assert.equal(result.setup.orderType, "limit");
  assert.ok(result.setup.entry > input.currentPrice);
});

test("estimated range-proxy volume cannot authorize an institutional entry", () => {
  const input = makeFixture();
  input.overlays["1H"].volumeProfile.source = "range-proxy";
  expectNoSetup(input, /No H1 zone passes/);
});

test("a mitigated H1 order block is rejected", () => {
  const input = makeFixture();
  input.candles["1H"][95].low = input.overlays["4H"].sdZones[0].bottom;
  expectNoSetup(input, /No fresh H1 institutional order block|No H1 zone passes/);
});

test("a limit that price has already crossed is never converted to market", () => {
  const input = makeFixture();
  input.currentPrice = 1.0900;
  expectNoSetup(input, /No H1 zone passes/);
});

test("missing H4 supply/demand overlap fails closed", () => {
  const input = makeFixture();
  input.overlays["4H"].sdZones = [];
  expectNoSetup(input, /overlaps an H4 supply\/demand zone/);
});

test("M15 without a fresh confirmation is rejected", () => {
  const input = makeFixture();
  input.candles["15m"][99] = candle(START + 99 * M15, 1.0950, 1.0954, 1.0946, 1.0952);
  expectNoSetup(input, /No H1 zone passes/);
});

test("H4 structure and moving-average disagreement fails closed", () => {
  const input = makeFixture();
  input.overlays["4H"].sma9 = [{ time: START, value: 1.0900 }];
  input.overlays["4H"].sma21 = [{ time: START, value: 1.1000 }];
  expectNoSetup(input, /H4 structure/);
});

test("the same order block keeps a stable setup identity", () => {
  const first = buildInstitutionalSignal(makeFixture()).setup;
  const moved = makeFixture();
  moved.currentPrice += 0.0002;
  const second = buildInstitutionalSignal(moved).setup;
  assert.ok(first && second);
  assert.equal(first.setupId, second.setupId);
});
