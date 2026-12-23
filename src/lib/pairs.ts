// src/lib/pairs.ts
// Single source of truth for every tradable instrument in the app.
// Pip sizes aligned with Exness MT5 units.
//
// IMPORTANT: signal.ts's classifyPair() must return the SAME pipSize / decimals
// values for each symbol as these functions. Otherwise the displayed price and
// the number sent to MT5 disagree.

export interface PairGroup {
  label: string;
  pairs: string[];
}

export const PAIR_GROUPS: PairGroup[] = [
  {
    label: "Majors",
    pairs: [
      "EUR/USD",
      "GBP/USD",
      "USD/JPY",
      "USD/CHF",
      "USD/CAD",
      "AUD/USD",
      "NZD/USD",
    ],
  },
  {
    label: "EUR crosses",
    pairs: [
      "EUR/GBP",
      "EUR/JPY",
      "EUR/CHF",
      "EUR/AUD",
      "EUR/CAD",
      "EUR/NZD",
    ],
  },
  {
    label: "GBP crosses",
    pairs: [
      "GBP/JPY",
      "GBP/CHF",
      "GBP/AUD",
      "GBP/CAD",
      "GBP/NZD",
    ],
  },
  {
    label: "JPY crosses",
    pairs: ["AUD/JPY", "NZD/JPY", "CAD/JPY", "CHF/JPY"],
  },
  {
    label: "Other crosses",
    pairs: [
      "AUD/CAD",
      "AUD/NZD",
      "AUD/CHF",
      "NZD/CAD",
      "NZD/CHF",
      "CAD/CHF",
    ],
  },
  {
    label: "Metals",
    pairs: ["XAU/USD", "XAG/USD"],
  },
  {
    label: "Crypto",
    pairs: ["BTC/USD", "ETH/USD"],
  },
];

export const PAIRS: string[] = PAIR_GROUPS.flatMap((g) => g.pairs);

export function isMetal(pair: string): boolean {
  const upper = pair.toUpperCase();
  return upper.includes("XAU") || upper.includes("XAG");
}

export function isCrypto(pair: string): boolean {
  const upper = pair.toUpperCase();
  return upper.startsWith("BTC") || upper.startsWith("ETH");
}

export function quoteCurrency(pair: string): string {
  return pair.split("/")[1] ?? "";
}

// Pip size used for risk/reward math across the app.
// Exness MT5 alignment:
//   XAU = 0.01 pip
//   XAG = 0.01 pip
//   BTC / ETH = 0.1 pip
//   JPY quote = 0.01 pip
//   All other FX = 0.0001 pip
export function pipSize(pair: string): number {
  if (pair.includes("XAU")) return 0.01;
  if (pair.includes("XAG")) return 0.01;
  if (pair.includes("BTC")) return 0.1;
  if (pair.includes("ETH")) return 0.1;
  if (quoteCurrency(pair) === "JPY") return 0.01;
  return 0.0001;
}

export function pipValuePerLot(pair: string): number {
  if (pair.includes("XAU")) return 10;
  if (pair.includes("XAG")) return 50;
  if (pair.includes("BTC")) return 1;
  if (pair.includes("ETH")) return 1;
  if (quoteCurrency(pair) === "JPY") return 9.5;
  return 10;
}

// Number of decimals MT5 displays for each symbol.
//   FX   = 5 (4 pip digits + 1 fractional pip)
//   JPY  = 3 (2 pip digits + 1 fractional pip)
//   XAU  = 2
//   XAG  = 3
//   BTC / ETH = 2
export function priceDecimals(pair: string): number {
  if (pair.includes("XAU")) return 2;
  if (pair.includes("XAG")) return 3;
  if (pair.includes("BTC")) return 2;
  if (pair.includes("ETH")) return 2;
  if (quoteCurrency(pair) === "JPY") return 3;
  return 5;
}

// Format a price to the exact number of decimals MT5 shows for that symbol.
// Any extra fractional digits are rounded, not truncated — so the displayed
// value matches the value MT5 will receive.
export function formatPrice(pair: string, value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const decimals = priceDecimals(pair);
  return value.toFixed(decimals);
}