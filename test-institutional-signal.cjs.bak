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
const { gateSignal } = require(path.join(root, "src", "lib", "subscription.ts"));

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

function makeDualFixture() {
  const input = makeFixture("5m");
  const candles = input.candles;
  candles[106] = candle(START + 106 * H1, 1.0990, 1.1005, 1.0988, 1.1000);
  candles[107] = candle(START + 107 * H1, 1.0996, 1.0999, 1.0993, 1.0995);
  candles[108] = candle(START + 108 * H1, 1.0994, 1.0997, 1.0980, 1.0986);
  candles[109] = candle(START + 109 * H1, 1.0988, 1.0992, 1.0984, 1.0990);
  candles[110] = candle(START + 110 * H1, 1.1001, 1.1006, 1.1000, 1.1003);
  candles[111] = candle(START + 111 * H1, 1.0992, 1.1001, 1.0991, 1.0998);
  candles[112] = candle(START + 112 * H1, 1.0990, 1.0992, 1.0970, 1.0972);
  for (let i = 113; i < candles.length; i++) {
    const close = 1.0974 + (i - 113) * 0.00002;
    candles[i] = candle(START + i * H1, close + 0.00005, close + 0.00015, close - 0.0001, close);
  }
  input.currentPrice = 1.0976;
  input.overlays.structure = {
    trend: "bullish",
    lastEvent: {
      type: "BOS",
      direction: "bearish",
      level: 1.0980,
      index: 108,
      time: candles[108].time,
    },
    events: [
      {
        type: "BOS",
        direction: "bullish",
        level: 1.0900,
        index: 60,
        time: candles[60].time,
      },
      {
        type: "BOS",
        direction: "bearish",
        level: 1.0980,
        index: 108,
        time: candles[108].time,
      },
    ],
    lastSwingHigh: {
      kind: "high",
      price: 1.1005,
      index: 106,
      time: candles[106].time,
    },
    lastSwingLow: {
      kind: "low",
      price: 1.0980,
      index: 108,
      time: candles[108].time,
    },
  };
  input.overlays.premiumDiscount = premiumDiscount(candles, 60);
  input.overlays.volumeProfile = {
    ...input.overlays.volumeProfile,
    poc: 1.0975,
    vah: 1.1015,
    val: 1.0935,
  };
  return input;
}

function expectNoSetup(input, reasonPattern) {
  const result = buildInstitutionalSignal(input);
  assert.equal(result.setup, null);
  assert.deepEqual(result.setups, []);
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

test("independent bullish and bearish blocks return two strict limit setups", () => {
  const input = makeDualFixture();
  const result = buildInstitutionalSignal(input);
  assert.equal(result.setups.length, 2, result.reason);
  assert.equal(result.setup, result.setups[0]);
  assert.deepEqual(result.setups.map((setup) => setup.signalLabel).sort(), ["BUY LIMIT", "SELL LIMIT"]);
  assert.equal(new Set(result.setups.map((setup) => setup.setupId)).size, 2);
  for (const setup of result.setups) {
    assert.equal(setup.orderType, "limit");
    assert.equal(setup.timeframe, "5m");
    assert.equal(setup.riskTimeframe, "5m");
    assert.equal(setup.institutional.analysisTimeframe, "5m");
    assert.equal(setup.institutional.entryTimeframe, "5m");
    assert.equal(setup.institutional.liquidityTimeframe, "5m");
    assert.equal(setup.institutional.selection, "institutional");
    assert.equal(setup.institutional.gates.fvgOverlap, true);
    assert.equal(setup.institutional.gates.structureAligned, true);
    assert.equal(setup.institutional.gates.volumeProfile, true);
    const risk = Math.abs(setup.entry - setup.stopLoss);
    assert.ok(Math.abs(setup.takeProfit1 - (setup.entry + (setup.direction === "long" ? 1 : -1) * risk)) < 1e-10);
    assert.ok(Math.abs(setup.takeProfit2 - (setup.entry + (setup.direction === "long" ? 1 : -1) * risk * 1.5)) < 1e-10);
    assert.ok(Math.abs(setup.takeProfit3 - (setup.entry + (setup.direction === "long" ? 1 : -1) * risk * 3)) < 1e-10);
  }
  assert.doesNotMatch(JSON.stringify(result.setups), /"orderType":"market"/i);
});

test("an opposite block without institutional FVG confirmation cannot create a dual order", () => {
  const input = makeDualFixture();
  input.candles[110].low = 1.0990;
  const result = buildInstitutionalSignal(input);
  assert.equal(result.setups.length, 1, result.reason);
  assert.equal(result.setup?.direction, "long");
  assert.equal(result.setup?.institutional.gates.fvgOverlap, true);
});

test("a mitigated opposite block leaves only the valid side", () => {
  const input = makeDualFixture();
  input.candles[116].high = 1.1000;
  const result = buildInstitutionalSignal(input);
  assert.equal(result.setups.length, 1, result.reason);
  assert.equal(result.setup?.direction, "long");
  assert.equal(result.setup?.signalLabel, "BUY LIMIT");
});

test("subscription gating applies to both returned signals", () => {
  const setups = buildInstitutionalSignal(makeDualFixture()).setups;
  const payload = {
    signal: {
      takeProfit1Price: 1,
      takeProfit2Price: 2,
      takeProfit3Price: 3,
      rewardPips2: 20,
      riskReward3: "3.0",
      tradeManagement: ["hidden"],
    },
    signals: setups.map(() => ({
      takeProfit1Price: 1,
      takeProfit2Price: 2,
      takeProfit3Price: 3,
      rewardPips2: 20,
      riskReward3: "3.0",
      tradeManagement: ["hidden"],
    })),
  };
  const gated = gateSignal(payload, "free");
  for (const signal of [gated.signal, ...gated.signals]) {
    assert.equal(signal.takeProfit1Price, 1);
    assert.equal(signal.takeProfit2Price, null);
    assert.equal(signal.takeProfit3Price, null);
    assert.equal(signal.rewardPips2, null);
    assert.equal(signal.riskReward3, null);
    assert.deepEqual(signal.tradeManagement, []);
  }
});
