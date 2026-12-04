"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type IPriceLine,
  type ISeriesApi,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  Activity,
  Camera,
  Download,
  Layers,
  Loader2,
  ScanSearch,
  TrendingDown,
  TrendingUp,
  WifiOff,
  X,
} from "lucide-react";
import { PAIR_GROUPS, formatPrice } from "@/lib/pairs";
import { computeOverlays, type Overlays } from "@/lib/overlays";
import type { Candle } from "@/lib/data/candles";

const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1H", "4H", "1D"];

const TF_SECONDS: Record<string, number> = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800, "1H": 3600, "4H": 14400, "1D": 86400,
};

const TICK_INTERVAL_MS = 4000;

export type ViewerRole = "admin" | "vvip" | "vip" | "free";

interface LayerFlags {
  sd: boolean; ob: boolean; fvg: boolean; liq: boolean; ma: boolean; vp: boolean; levels: boolean; setup: boolean;
}

const DEFAULT_LAYERS: LayerFlags = {
  sd: true, ob: true, fvg: true, liq: true, ma: true, vp: true, levels: true, setup: true,
};

const LAYER_LABELS: { key: keyof LayerFlags; label: string }[] = [
  { key: "sd", label: "S&D" },
  { key: "ob", label: "OB" },
  { key: "fvg", label: "FVG" },
  { key: "liq", label: "Liquidity" },
  { key: "ma", label: "MAs" },
  { key: "vp", label: "Volume" },
  { key: "levels", label: "Levels" },
  { key: "setup", label: "AI setup" },
];

function isDark(): boolean {
  return typeof document !== "undefined" && document.documentElement.classList.contains("dark");
}

function palette() {
  const dark = isDark();
  return {
    dark,
    bg: dark ? "#0b1512" : "#ffffff",
    text: dark ? "#a7c2b6" : "#475569",
    grid: dark ? "#143028" : "#eef2f1",
    border: dark ? "#143028" : "#e5e7eb",
    boxText: dark ? "#e2f5ec" : "#0f172a",
  };
}

interface FibonacciAnchors {
  swingLow: number;
  swingHigh: number;
  retracement: number;
  swingLowTime?: number;
  swingHighTime?: number;
  range: number;
  direction: "long" | "short";
}

interface FvgSignal {
  type: "bullish" | "bearish";
  top: number;
  bottom: number;
  mid: number;
  retested: boolean;
  respected: boolean;
  fresh: boolean;
  confluentWithOB: boolean;
  score: number;
}

interface ChartSetup {
  pair: string;
  direction: "long" | "short";
  zone: { top: number; bottom: number; formedAt: number };
  entryPrice: number;
  stopLossPrice: number;
  takeProfit1Price: number;
  takeProfit2Price?: number | null;
  takeProfit3Price?: number | null;
  takeProfit4Price?: number | null;
  fibonacci?: FibonacciAnchors | null;
  fvgSignal?: FvgSignal | null;
  institutional?: { slSource?: string; entrySource?: string; atrBuffer?: number; liquidityLevel?: number } | null;
  notes?: string[];
}

interface AnalysisResult {
  status?: string;
  message?: string;
  analysis?: string;
  signal?: any;
  signals?: any[];
  signalCount?: number;
  smc?: any;
  pair: string;
  timeframe: string;
  shot: string | null;
  executionId?: string;
  executionStatus?: string;
  executionQueued?: boolean;
  duplicate?: boolean;
  executions?: any[];
}

function tpsForRole(role: ViewerRole): { tp2: boolean; tp3: boolean; tp4: boolean; fib: boolean } {
  if (role === "admin" || role === "vvip") return { tp2: true, tp3: true, tp4: true, fib: true };
  if (role === "vip") return { tp2: true, tp3: false, tp4: false, fib: false };
  return { tp2: false, tp3: false, tp4: false, fib: false };
}

function fvgBadgeClass(score: number): string {
  if (score >= 60) return "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  if (score >= 40) return "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  return "border-border bg-muted text-muted-foreground";
}

export function LiveChart({
  onPairChange,
  onTimeframeChange,
  initialPair,
  initialTimeframe,
  onDataLoaded,
  online = true,
  onSaveSnapshot,
  viewerRole = "free",
}: {
  onPairChange?: (pair: string) => void;
  onTimeframeChange?: (tf: string) => void;
  initialPair?: string;
  initialTimeframe?: string;
  onDataLoaded?: (info: { pair: string; timeframe: string; candleCount: number }) => void;
  online?: boolean;
  onSaveSnapshot?: (dataUrl: string, filename: string) => Promise<void>;
  viewerRole?: ViewerRole;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rsiContainerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const fibSvgRef = useRef<SVGSVGElement>(null);
  const setupSvgRef = useRef<SVGSVGElement>(null);
  const analysisControllerRef = useRef<AbortController | null>(null);
  const analysisSequenceRef = useRef(0);
  const lastOverlayAtRef = useRef(0);
  const lastTickAtRef = useRef<number | null>(null);

  const chartRef = useRef<IChartApi | null>(null);
  const rsiChartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<any> | null>(null);
  const rsiSeriesRef = useRef<ISeriesApi<"Line"> | null>(null);
  const indicatorSeriesRef = useRef<Map<string, ISeriesApi<any>>>(new Map());
  const priceLinesRef = useRef<{ series: ISeriesApi<any>; line: IPriceLine }[]>([]);

  const candlesRef = useRef<Candle[]>([]);
  const candlesReadyRef = useRef(false);
  const overlaysRef = useRef<Overlays | null>(null);
  const showOverlaysRef = useRef(true);
  const layersRef = useRef<LayerFlags>(DEFAULT_LAYERS);

  const onDataLoadedRef = useRef(onDataLoaded);
  onDataLoadedRef.current = onDataLoaded;
  const onPairChangeRef = useRef(onPairChange);
  onPairChangeRef.current = onPairChange;
  const onTimeframeChangeRef = useRef(onTimeframeChange);
  onTimeframeChangeRef.current = onTimeframeChange;

  const [selectedPair, setSelectedPair] = useState(initialPair || "EUR/USD");
  const [timeframe, setTimeframe] = useState(initialTimeframe || "1H");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [candleCount, setCandleCount] = useState(0);
  const [showOverlays, setShowOverlays] = useState(true);
  const [layers, setLayers] = useState<LayerFlags>(DEFAULT_LAYERS);
  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const [prevClose, setPrevClose] = useState<number | null>(null);
  const [tickSource, setTickSource] = useState<string>("connecting");
  const [tickStatus, setTickStatus] = useState<"connecting" | "live" | "stale" | "offline">("connecting");
  const [lastTickAt, setLastTickAt] = useState<Date | null>(null);
  const [networkOnline, setNetworkOnline] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const activeSetupRef = useRef<ChartSetup[]>([]);

  const access = tpsForRole(viewerRole);

  const feedFresh =
    online && networkOnline && tickStatus === "live" && lastTickAt != null &&
    Date.now() - lastTickAt.getTime() < 20_000;

  showOverlaysRef.current = showOverlays;
  layersRef.current = layers;

  useEffect(() => {
    setNetworkOnline(navigator.onLine);
    const handleOnline = () => setNetworkOnline(true);
    const handleOffline = () => { setNetworkOnline(false); setTickStatus("offline"); };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  const drawFibExtension = useCallback(
    (setup: ChartSetup, series: ISeriesApi<any>, candles: Candle[]) => {
      const svg = fibSvgRef.current;
      const host = overlayRef.current;
      const chart = chartRef.current;
      if (!svg || !host || !chart) return;
      svg.innerHTML = "";
      if (!access.fib || !setup.fibonacci) return;

      const fib = setup.fibonacci;
      const timeScale = chart.timeScale();
      const lastTime = candles[candles.length - 1]?.time;
      if (!lastTime) return;

      const x1 = timeScale.timeToCoordinate(
        (fib.swingLowTime ?? candles[Math.max(0, candles.length - 40)].time) as UTCTimestamp
      );
      const x2 = timeScale.timeToCoordinate(
        (fib.swingHighTime ?? candles[Math.max(0, candles.length - 10)].time) as UTCTimestamp
      );
      const x3 = timeScale.timeToCoordinate(lastTime as UTCTimestamp);
      const yLow = series.priceToCoordinate(fib.swingLow);
      const yHigh = series.priceToCoordinate(fib.swingHigh);
      const yRetr = series.priceToCoordinate(fib.retracement);
      const yTp4 = series.priceToCoordinate(setup.takeProfit4Price ?? setup.takeProfit1Price);
      if (x1 == null || x2 == null || x3 == null || yLow == null || yHigh == null || yRetr == null) return;

      const color = setup.direction === "long" ? "rgba(5,150,105,0.85)" : "rgba(225,29,72,0.85)";
      const baseWidth = host.clientWidth;
      const baseHeight = host.clientHeight;
      svg.setAttribute("viewBox", `0 0 ${baseWidth} ${baseHeight}`);

      const ns = "http://www.w3.org/2000/svg";

      const seg = (xa: number, ya: number, xb: number, yb: number, dash?: string) => {
        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", String(xa));
        line.setAttribute("y1", String(ya));
        line.setAttribute("x2", String(xb));
        line.setAttribute("y2", String(yb));
        line.setAttribute("stroke", color);
        line.setAttribute("stroke-width", "1.5");
        line.setAttribute("stroke-dasharray", dash ?? "4 4");
        svg.appendChild(line);
      };

      seg(x1, yLow, x2, yHigh);
      seg(x2, yHigh, x3, yRetr);
      if (yTp4 != null) seg(x3, yRetr, x3 + 24, yTp4, "2 3");

      const labels: [number, number, string][] = [
        [x1, yLow, `0.000 ${formatPrice(setup.pair, fib.swingLow)}`],
        [x2, yHigh, `1.000 ${formatPrice(setup.pair, fib.swingHigh)}`],
        [x3, yRetr, `Retr ${formatPrice(setup.pair, fib.retracement)}`],
      ];
      for (const [lx, ly, text] of labels) {
        const t = document.createElementNS(ns, "text");
        t.setAttribute("x", String(lx + 4));
        t.setAttribute("y", String(ly - 4));
        t.setAttribute("fill", color);
        t.setAttribute("font-size", "9");
        t.setAttribute("font-weight", "700");
        t.textContent = text;
        svg.appendChild(t);
      }
    },
    [access.fib]
  );

  /**
   * Draw the trade overlay: shaded zone box + horizontal price lines for entry, SL, and all visible TPs.
   * The price lines span the full chart width so they stay visible while scrolling.
   */
  const drawTradeLevels = useCallback(() => {
    const host = overlayRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const candles = candlesRef.current;
    if (!host || !chart || !series || !candlesReadyRef.current || candles.length === 0) return;

    // Remove existing trade-level DOM nodes (they have data-trade-level attribute)
    host.querySelectorAll('[data-trade-level="1"]').forEach((el) => el.remove());
    host.querySelectorAll('[data-trade-zone="1"]').forEach((el) => el.remove());

    if (!showOverlaysRef.current || !layersRef.current.setup) return;
    const setups = activeSetupRef.current;
    if (setups.length === 0) return;

    const timeScale = chart.timeScale();
    const chartWidth = timeScale.width();
    const theme = palette();

    for (const setup of setups) {
      if (!setup.zone || !Number.isFinite(setup.entryPrice)) continue;
      const isLong = setup.direction === "long";
      const entryColor = isLong ? "#059669" : "#e11d48";
      const slColor = "#e11d48";
      const tpColor = "#2563eb";
      const tp4Color = "#0ea5e9";

      // --- Shaded zone box (from setup.zone.formedAt to right edge) ---
      const startTime = Number(setup.zone.formedAt);
      const xStart = timeScale.timeToCoordinate(startTime as UTCTimestamp);
      const yTop = series.priceToCoordinate(setup.zone.top);
      const yBottom = series.priceToCoordinate(setup.zone.bottom);
      if (xStart != null && yTop != null && yBottom != null) {
        const zone = document.createElement("div");
        zone.setAttribute("data-trade-zone", "1");
        zone.style.position = "absolute";
        zone.style.left = `${Math.max(0, xStart)}px`;
        zone.style.width = `${Math.max(0, chartWidth - Math.max(0, xStart))}px`;
        zone.style.top = `${Math.min(yTop, yBottom)}px`;
        zone.style.height = `${Math.max(2, Math.abs(yBottom - yTop))}px`;
        zone.style.background = isLong ? "rgba(16,185,129,0.14)" : "rgba(244,63,94,0.12)";
        zone.style.border = `1px dashed ${isLong ? "rgba(5,150,105,0.9)" : "rgba(225,29,72,0.9)"}`;
        zone.style.borderRadius = "2px";
        zone.style.pointerEvents = "none";
        host.appendChild(zone);

        const tag = document.createElement("div");
        tag.textContent = isLong ? "BUY ZONE" : "SELL ZONE";
        tag.style.position = "absolute";
        tag.style.left = "6px";
        tag.style.top = "2px";
        tag.style.fontSize = "9px";
        tag.style.fontWeight = "800";
        tag.style.letterSpacing = "0.06em";
        tag.style.color = isLong ? "#059669" : "#e11d48";
        tag.style.textShadow = theme.dark ? "0 1px 2px #000" : "0 1px 2px #fff";
        zone.appendChild(tag);
      }

      // --- Horizontal line drawer ---
      const drawLine = (price: number | null | undefined, label: string, color: string, dashed = true) => {
        if (price == null || !Number.isFinite(price)) return;
        const y = series.priceToCoordinate(price);
        if (y == null) return;

        // Full-width line
        const line = document.createElement("div");
        line.setAttribute("data-trade-level", "1");
        line.style.position = "absolute";
        line.style.left = "0";
        line.style.width = `${chartWidth}px`;
        line.style.top = `${y}px`;
        line.style.height = "0";
        line.style.borderTop = `1px ${dashed ? "dashed" : "solid"} ${color}`;
        line.style.pointerEvents = "none";
        line.style.opacity = "0.85";
        host.appendChild(line);

        // Label on right side
        const tag = document.createElement("span");
        tag.setAttribute("data-trade-level", "1");
        tag.textContent = `${label} ${formatPrice(setup.pair, price)}`;
        tag.style.position = "absolute";
        tag.style.right = "6px";
        tag.style.top = `${y - 9}px`;
        tag.style.padding = "1px 6px";
        tag.style.borderRadius = "4px";
        tag.style.background = theme.dark ? "#0b1512e6" : "#ffffffe6";
        tag.style.border = `1px solid ${color}`;
        tag.style.color = color;
        tag.style.fontSize = "9px";
        tag.style.fontWeight = "800";
        tag.style.whiteSpace = "nowrap";
        tag.style.pointerEvents = "none";
        tag.style.zIndex = "3";
        host.appendChild(tag);
      };

      // Entry
      drawLine(setup.entryPrice, isLong ? "BUY ENTRY" : "SELL ENTRY", entryColor, false);
      // SL
      drawLine(setup.stopLossPrice, "SL", slColor, true);
      // TPs (only those allowed by the viewer's tier)
      if (Number.isFinite(setup.takeProfit1Price)) drawLine(setup.takeProfit1Price, "TP1", tpColor, true);
      if (access.tp2 && Number.isFinite(setup.takeProfit2Price as number)) drawLine(setup.takeProfit2Price, "TP2", tpColor, true);
      if (access.tp3 && Number.isFinite(setup.takeProfit3Price as number)) drawLine(setup.takeProfit3Price, "TP3", tpColor, true);
      if (access.tp4 && Number.isFinite(setup.takeProfit4Price as number)) drawLine(setup.takeProfit4Price, "TP4", tp4Color, true);

      // Fib extension
      drawFibExtension(setup, series, candles);
    }
  }, [access.tp2, access.tp3, access.tp4, drawFibExtension]);

  const drawBoxes = useCallback(() => {
    const host = overlayRef.current;
    if (!host) return;
    // Clear only structural overlays, not trade-level ones
    host.querySelectorAll('[data-trade-zone="1"], [data-trade-level="1"]').forEach((el) => {
      // We'll re-add after clear
    });
    host.innerHTML = "";

    if (!showOverlaysRef.current) {
      if (fibSvgRef.current) fibSvgRef.current.innerHTML = "";
      return;
    }

    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const candles = candlesRef.current;
    const ov = overlaysRef.current;
    if (!chart || !series || !candlesReadyRef.current || candles.length === 0) return;

    const flags = layersRef.current;
    const timeScale = chart.timeScale();
    const right = timeScale.width();
    const theme = palette();

    const addBox = (
      index: number,
      top: number,
      bottom: number,
      opts: { fill: string; border: string; label: string; labelColor: string; dashed?: boolean; endTime?: number; startTime?: number }
    ) => {
      const candle = candles[Math.min(Math.max(index, 0), candles.length - 1)];
      if (!candle) return;
      const startTime = opts.startTime ?? candle.time;
      const x = timeScale.timeToCoordinate(startTime as UTCTimestamp);
      if (x === null) return;
      const yTop = series.priceToCoordinate(top);
      const yBottom = series.priceToCoordinate(bottom);
      if (yTop === null || yBottom === null) return;

      const left = Math.max(0, x);
      const endX = opts.endTime == null ? right : timeScale.timeToCoordinate(opts.endTime as UTCTimestamp);
      const width = (endX ?? right) - left;
      if (width <= 2) return;

      const height = Math.max(2, Math.abs(yBottom - yTop));
      const box = document.createElement("div");
      box.style.position = "absolute";
      box.style.left = `${left}px`;
      box.style.width = `${width}px`;
      box.style.top = `${Math.min(yTop, yBottom)}px`;
      box.style.height = `${height}px`;
      box.style.background = opts.fill;
      box.style.border = `1px ${opts.dashed ? "dashed" : "solid"} ${opts.border}`;
      box.style.borderRadius = "2px";
      box.style.pointerEvents = "none";
      box.style.overflow = "hidden";
      host.appendChild(box);

      if (height >= 14) {
        const label = document.createElement("span");
        label.textContent = opts.label;
        label.style.position = "absolute";
        label.style.left = "5px";
        label.style.top = "1px";
        label.style.fontSize = "9px";
        label.style.fontWeight = "700";
        label.style.letterSpacing = "0.06em";
        label.style.color = opts.labelColor;
        label.style.textShadow = theme.dark ? "0 1px 2px #000" : "0 1px 2px #fff";
        label.style.whiteSpace = "nowrap";
        box.appendChild(label);
      }
    };

    const demand = { fill: "rgba(16,185,129,0.10)", border: "rgba(16,185,129,0.75)", labelColor: "#059669" };
    const supply = { fill: "rgba(244,63,94,0.10)", border: "rgba(244,63,94,0.75)", labelColor: "#e11d48" };

    if (flags.sd && ov) {
      for (const zone of ov.sdZones) {
        const style = zone.type === "demand" ? demand : supply;
        addBox(zone.index, zone.top, zone.bottom, { ...style, label: zone.type === "demand" ? "DEMAND" : "SUPPLY" });
      }
    }
    if (flags.ob && ov) {
      for (const ob of ov.orderBlocks) {
        const style = ob.type === "bullish"
          ? { fill: "rgba(59,130,246,0.08)", border: "rgba(59,130,246,0.6)", labelColor: "#2563eb" }
          : { fill: "rgba(249,115,22,0.08)", border: "rgba(249,115,22,0.6)", labelColor: "#ea580c" };
        addBox(ob.index, ob.top, ob.bottom, { ...style, label: ob.type === "bullish" ? "OB +" : "OB −" });
      }
    }
    if (flags.fvg && ov) {
      for (const fvg of ov.fvgs) {
        const style = fvg.type === "bullish"
          ? { fill: "rgba(139,92,246,0.08)", border: "rgba(139,92,246,0.55)", labelColor: "#7c3aed" }
          : { fill: "rgba(236,72,153,0.08)", border: "rgba(236,72,153,0.55)", labelColor: "#db2777" };
        addBox(fvg.index, fvg.top, fvg.bottom, { ...style, label: fvg.type === "bullish" ? "FVG +" : "FVG −", dashed: true });
      }
    }

    // FVG retest overlay per active setup
    if (flags.setup) {
      for (const setup of activeSetupRef.current) {
        if (!setup.zone || !Number.isFinite(setup.entryPrice)) continue;
        const setupIndex = candles.findIndex((candle) => candle.time >= Number(setup.zone.formedAt));
        if (access.fib && setup.fvgSignal) {
          const fvg = setup.fvgSignal;
          addBox(
            setupIndex < 0 ? Math.max(0, candles.length - 8) : setupIndex,
            fvg.top,
            fvg.bottom,
            {
              fill: fvg.type === "bullish" ? "rgba(139,92,246,0.10)" : "rgba(236,72,153,0.10)",
              border: fvg.type === "bullish" ? "rgba(139,92,246,0.75)" : "rgba(236,72,153,0.75)",
              labelColor: fvg.type === "bullish" ? "#7c3aed" : "#db2777",
              label: `FVG RETEST ${fvg.score}/100`,
              dashed: true,
              startTime: Number(setup.zone.formedAt),
            }
          );
        }

        if (access.fib) {
          const badge = document.createElement("div");
          badge.textContent = setup.direction === "long" ? "▲ LONG" : "▼ SHORT";
          badge.style.position = "absolute";
          badge.style.right = "8px";
          badge.style.top = "8px";
          badge.style.padding = "3px 8px";
          badge.style.borderRadius = "999px";
          badge.style.background = setup.direction === "long" ? "rgba(16,185,129,0.18)" : "rgba(244,63,94,0.18)";
          badge.style.border = `1px solid ${setup.direction === "long" ? "#10b981" : "#f43f5e"}`;
          badge.style.color = setup.direction === "long" ? "#059669" : "#e11d48";
          badge.style.fontSize = "10px";
          badge.style.fontWeight = "800";
          badge.style.letterSpacing = "0.06em";
          badge.style.pointerEvents = "none";
          badge.style.zIndex = "4";
          host.appendChild(badge);
        }
      }
    }

    if (flags.levels && ov) {
      const bucket = TF_SECONDS[timeframe] ?? 3600;
      for (const session of ov.sessions.slice(-6)) {
        const index = candles.findIndex((candle) => candle.time >= session.startTime);
        if (index < 0) continue;
        addBox(index, session.high, session.low, {
          fill: "rgba(100,116,139,0.05)",
          border: "rgba(100,116,139,0.35)",
          label: session.name.toUpperCase(),
          labelColor: theme.text,
          endTime: session.endTime + bucket,
        });
      }
    }

    if (flags.vp && ov?.volumeProfile) {
      const profile = ov.volumeProfile;
      const maxVolume = Math.max(...profile.bins.map((bin) => bin.volume));
      const profileWidth = Math.min(112, Math.max(64, right * 0.16));
      const step = profile.bins.length > 1 ? profile.bins[1].price - profile.bins[0].price : 0;

      const title = document.createElement("span");
      title.textContent = profile.source === "range-proxy" ? "VP · estimated" : "VP · feed volume";
      title.style.position = "absolute";
      title.style.left = "8px";
      title.style.top = "6px";
      title.style.fontSize = "9px";
      title.style.fontWeight = "800";
      title.style.letterSpacing = "0.06em";
      title.style.color = theme.text;
      title.style.textShadow = theme.dark ? "0 1px 2px #000" : "0 1px 2px #fff";
      host.appendChild(title);

      for (const bin of profile.bins) {
        const yTop = series.priceToCoordinate(bin.price + step / 2);
        const yBottom = series.priceToCoordinate(bin.price - step / 2);
        if (yTop === null || yBottom === null) continue;
        const isPoc = Math.abs(bin.price - profile.poc) < step / 2;
        const inValueArea = bin.price >= profile.val && bin.price <= profile.vah;
        const bar = document.createElement("div");
        bar.style.position = "absolute";
        bar.style.left = "8px";
        bar.style.top = `${Math.min(yTop, yBottom)}px`;
        bar.style.width = `${Math.max(2, (bin.volume / maxVolume) * profileWidth)}px`;
        bar.style.height = `${Math.max(1, Math.abs(yBottom - yTop) + 1)}px`;
        bar.style.background = isPoc ? "rgba(245,158,11,0.55)" : inValueArea ? "rgba(14,165,233,0.28)" : "rgba(100,116,139,0.18)";
        bar.style.pointerEvents = "none";
        host.appendChild(bar);
        if (isPoc) {
          const label = document.createElement("span");
          label.textContent = "POC";
          label.style.position = "absolute";
          label.style.left = `${Math.max(2, (bin.volume / maxVolume) * profileWidth) + 4}px`;
          label.style.top = "0";
          label.style.fontSize = "8px";
          label.style.fontWeight = "800";
          label.style.color = "#d97706";
          bar.appendChild(label);
        }
      }
    }

    // Now draw the trade levels on top (after zones)
    drawTradeLevels();
  }, [timeframe, access.fib, access.tp2, access.tp3, access.tp4, drawTradeLevels]);

  const clearPriceLines = useCallback(() => {
    for (const entry of priceLinesRef.current) {
      try { entry.series.removePriceLine(entry.line); } catch {}
    }
    priceLinesRef.current = [];
  }, []);

  const clearChartVisuals = useCallback(() => {
    const chart = chartRef.current;
    const candleSeries = candleSeriesRef.current;
    for (const series of indicatorSeriesRef.current.values()) {
      try { chart?.removeSeries(series); } catch {}
    }
    indicatorSeriesRef.current.clear();
    clearPriceLines();
    try { candleSeries?.setMarkers([]); } catch {}
    if (overlayRef.current) overlayRef.current.innerHTML = "";
    if (fibSvgRef.current) fibSvgRef.current.innerHTML = "";
    if (setupSvgRef.current) setupSvgRef.current.innerHTML = "";
  }, [clearPriceLines]);

  const renderOverlays = useCallback(
    (candles: Candle[], ov: Overlays) => {
      const chart = chartRef.current;
      const candleSeries = candleSeriesRef.current;
      const ready = candlesReadyRef.current;
      clearChartVisuals();
      if (!chart || !candleSeries || !ready || candles.length === 0) return;
      if (!showOverlaysRef.current) { drawBoxes(); return; }
      const flags = layersRef.current;

      const addLine = (key: string, data: { time: number; value: number }[], color: string, width: 1 | 2 | 3 = 1, style: LineStyle = LineStyle.Solid) => {
        if (data.length === 0) return;
        const series = chart.addLineSeries({ color, lineWidth: width, lineStyle: style, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
        series.setData(data.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
        indicatorSeriesRef.current.set(key, series);
      };

      if (flags.ma) {
        addLine("sma9", ov.sma9, "#f59e0b", 1);
        addLine("sma21", ov.sma21, "#3b82f6", 1);
        addLine("ema50", ov.ema50, "#10b981", 2);
        addLine("sma200", ov.sma200, "#6366f1", 2);
        addLine("vwap", ov.vwap, "#06b6d4", 1, LineStyle.Dashed);
        addLine("supertrend", ov.supertrend, "#ec4899", 1, LineStyle.Dotted);
      }

      const addPriceLine = (price: number, color: string, title: string, style: LineStyle = LineStyle.Dashed) => {
        try {
          const line = candleSeries.createPriceLine({ price, color, lineWidth: 1, lineStyle: style, axisLabelVisible: true, title });
          priceLinesRef.current.push({ series: candleSeries, line });
        } catch {}
      };

      if (flags.liq) {
        const price = candles[candles.length - 1]?.close ?? 0;
        const above = ov.liquidityZones.filter((z) => z.price > price).sort((a, b) => a.price - b.price).slice(0, 2);
        const below = ov.liquidityZones.filter((z) => z.price <= price).sort((a, b) => b.price - a.price).slice(0, 2);
        for (const liq of [...above, ...below]) {
          addPriceLine(liq.price, liq.type === "buy_side" ? "#f59e0b" : "#f43f5e", liq.type === "buy_side" ? "BSL" : "SSL", LineStyle.Dotted);
        }
      }

      if (flags.vp && ov.volumeProfile) {
        addPriceLine(ov.volumeProfile.poc, "#f59e0b", "POC", LineStyle.Dashed);
        addPriceLine(ov.volumeProfile.vah, "#0ea5e9", "VAH", LineStyle.Dotted);
        addPriceLine(ov.volumeProfile.val, "#0ea5e9", "VAL", LineStyle.Dotted);
      }

      if (flags.levels) {
        const price = candles[candles.length - 1]?.close ?? 0;
        const nearestRounds = [...ov.roundNumbers].sort((a, b) => Math.abs(a.level - price) - Math.abs(b.level - price)).slice(0, 4);
        for (const level of nearestRounds) addPriceLine(level.level, "#94a3b8", "RN", LineStyle.Dotted);
        if (ov.pivots) {
          const p = ov.pivots;
          addPriceLine(p.pp, "#94a3b8", "PP", LineStyle.Dotted);
          addPriceLine(p.r1, "#f43f5e", "R1", LineStyle.Dotted);
          addPriceLine(p.r2, "#f43f5e", "R2", LineStyle.Dotted);
          addPriceLine(p.s1, "#10b981", "S1", LineStyle.Dotted);
          addPriceLine(p.s2, "#10b981", "S2", LineStyle.Dotted);
        }
        if (ov.premiumDiscount) {
          addPriceLine(ov.premiumDiscount.equilibrium, "#8b5cf6", "EQ", LineStyle.Dashed);
          addPriceLine(ov.premiumDiscount.oteHigh, "#0ea5e9", "OTE 62", LineStyle.Dotted);
          addPriceLine(ov.premiumDiscount.oteLow, "#0ea5e9", "OTE 79", LineStyle.Dotted);
        }
      }

      const markers: any[] = [];
      for (const event of ov.structure.events.slice(-4)) {
        markers.push({
          time: candles[event.index]?.time ?? event.time,
          position: event.direction === "bullish" ? "belowBar" : "aboveBar",
          color: event.direction === "bullish" ? "#059669" : "#e11d48",
          shape: event.direction === "bullish" ? "arrowUp" : "arrowDown",
          text: event.type,
        });
      }
      for (const sweep of ov.liquiditySweeps.slice(-3)) {
        markers.push({
          time: candles[sweep.index]?.time ?? sweep.time,
          position: sweep.side === "sell_side" ? "belowBar" : "aboveBar",
          color: "#f59e0b", shape: "circle", text: "Sweep",
        });
      }
      for (const lrc of ov.largeRangeCandles.slice(-4)) {
        markers.push({
          time: lrc.time,
          position: lrc.direction === "bullish" ? "belowBar" : "aboveBar",
          color: lrc.direction === "bullish" ? "#10b981" : "#ef4444",
          shape: lrc.direction === "bullish" ? "arrowUp" : "arrowDown",
          text: `${lrc.rangePct.toFixed(2)}%`,
        });
      }
      markers.sort((a, b) => Number(a.time) - Number(b.time));
      try { candleSeries.setMarkers(markers); } catch {}

      drawBoxes();
    },
    [clearChartVisuals, drawBoxes]
  );

  useEffect(() => {
    if (!containerRef.current || !rsiContainerRef.current) return;
    const theme = palette();

    const chart = createChart(containerRef.current, {
      layout: { background: { type: ColorType.Solid, color: theme.bg }, textColor: theme.text, fontFamily: "var(--font-inter), ui-sans-serif, system-ui, sans-serif" },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      width: containerRef.current.clientWidth,
      height: 480,
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: theme.border },
      rightPriceScale: { borderColor: theme.border },
    });

    const rsiChart = createChart(rsiContainerRef.current, {
      layout: { background: { type: ColorType.Solid, color: theme.bg }, textColor: theme.text, fontFamily: "var(--font-inter), ui-sans-serif, system-ui, sans-serif" },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
      width: rsiContainerRef.current.clientWidth,
      height: 120,
      timeScale: { timeVisible: true, secondsVisible: false, visible: false, borderColor: theme.border },
      rightPriceScale: { borderColor: theme.border },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#10b981", downColor: "#f43f5e",
      borderUpColor: "#10b981", borderDownColor: "#f43f5e",
      wickUpColor: "#10b981", wickDownColor: "#f43f5e",
      priceLineVisible: true, priceLineColor: "#10b981", priceLineStyle: LineStyle.Dotted,
    });

    const rsiSeries = rsiChart.addLineSeries({
      color: "#8b5cf6", lineWidth: 2, priceLineVisible: false, lastValueVisible: true, crosshairMarkerVisible: false,
    });
    rsiSeries.createPriceLine({ price: 70, color: "#f43f5e", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "70" });
    rsiSeries.createPriceLine({ price: 30, color: "#10b981", lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: "30" });

    chart.timeScale().subscribeVisibleLogicalRangeChange((range) => {
      if (range) rsiChart.timeScale().setVisibleLogicalRange(range);
      drawBoxes();
    });

    chartRef.current = chart;
    rsiChartRef.current = rsiChart;
    candleSeriesRef.current = candleSeries;
    rsiSeriesRef.current = rsiSeries;

    const resizeObserver = new ResizeObserver(() => {
      if (containerRef.current) chart.applyOptions({ width: containerRef.current.clientWidth, height: containerRef.current.clientHeight });
      if (rsiContainerRef.current) rsiChart.applyOptions({ width: rsiContainerRef.current.clientWidth, height: rsiContainerRef.current.clientHeight });
      drawBoxes();
    });
    resizeObserver.observe(containerRef.current);
    resizeObserver.observe(rsiContainerRef.current);

    const themeObserver = new MutationObserver(() => {
      const next = palette();
      const options = {
        layout: { background: { type: ColorType.Solid, color: next.bg }, textColor: next.text },
        grid: { vertLines: { color: next.grid }, horzLines: { color: next.grid } },
        rightPriceScale: { borderColor: next.border },
        timeScale: { borderColor: next.border },
      };
      chart.applyOptions(options as any);
      rsiChart.applyOptions(options as any);
      drawBoxes();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

    return () => {
      resizeObserver.disconnect();
      themeObserver.disconnect();
      chart.remove();
      rsiChart.remove();
      candlesReadyRef.current = false;
      chartRef.current = null;
      rsiChartRef.current = null;
      candleSeriesRef.current = null;
      rsiSeriesRef.current = null;
      indicatorSeriesRef.current.clear();
      priceLinesRef.current = [];
    };
  }, [drawBoxes]);

  useEffect(() => {
    let cancelled = false;

    const load = async (fit: boolean) => {
      const series = candleSeriesRef.current;
      const rsiSeries = rsiSeriesRef.current;
      if (!series || !rsiSeries) return;

      if (fit) {
        analysisControllerRef.current?.abort();
        analysisControllerRef.current = null;
        analysisSequenceRef.current += 1;
        setAnalyzing(false);
        setTickStatus("connecting");
        setLastTickAt(null);
        lastTickAtRef.current = null;
        setLoading(true);
        setError(null);
        setAnalysis(null);
        setAnalyzeError(null);
        activeSetupRef.current = [];
        candlesReadyRef.current = false;
        clearChartVisuals();
        candlesRef.current = [];
        overlaysRef.current = null;
        series.setData([]);
        rsiSeries.setData([]);
        setCandleCount(0);
        setLastPrice(null);
        setPrevClose(null);
      }

      try {
        const res = await fetch(`/api/test-candles?pair=${encodeURIComponent(selectedPair)}&tf=${timeframe}&overlays=1`, { cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (cancelled) return;

        const candles: Candle[] = json.candles ?? [];
        if (candles.length === 0) {
          if (fit) { setError("No candle data returned"); setCandleCount(0); setLoading(false); }
          return;
        }
        const ov: Overlays = json.overlays ?? computeOverlays(selectedPair, candles);

        candlesReadyRef.current = false;
        clearChartVisuals();
        candlesRef.current = candles;
        overlaysRef.current = ov;

        series.setData(candles.map((c) => ({ time: c.time as UTCTimestamp, open: c.open, high: c.high, low: c.low, close: c.close })));
        rsiSeries.setData(ov.rsi.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));

        if (fit) chartRef.current?.timeScale().fitContent();

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (cancelled) return;
            candlesReadyRef.current = true;
            renderOverlays(candles, ov);
            lastOverlayAtRef.current = Date.now();
            setLastPrice(candles[candles.length - 1].close);
            setPrevClose(candles.length > 1 ? candles[candles.length - 2].close : null);
            setCandleCount(candles.length);
            setLastUpdate(new Date());
            setLoading(false);
            onDataLoadedRef.current?.({ pair: selectedPair, timeframe, candleCount: candles.length });
          });
        });
      } catch (e: any) {
        if (!cancelled && fit) {
          candlesReadyRef.current = false;
          clearChartVisuals();
          setError(e?.message || "Failed to load candles");
          setCandleCount(0);
          setLoading(false);
        }
      }
    };

    load(true);
    const reload = setInterval(() => load(false), 120000);
    return () => { cancelled = true; clearInterval(reload); };
  }, [selectedPair, timeframe, renderOverlays, clearChartVisuals]);

  const applyTick = useCallback((price: number, source: string) => {
    const series = candleSeriesRef.current;
    const candles = candlesRef.current;
    if (!series || candles.length === 0 || !Number.isFinite(price) || price <= 0) return false;

    const last = candles[candles.length - 1];
    if (last.close > 0 && Math.abs(price - last.close) / last.close > 0.02) { setTickStatus("stale"); return false; }
    const bucket = TF_SECONDS[timeframe] ?? 3600;
    const now = Math.floor(Date.now() / 1000);
    const barTime = Math.floor(now / bucket) * bucket;
    const lastBucket = Math.floor(last.time / bucket) * bucket;
    if (lastBucket > barTime) { setTickStatus("stale"); return false; }
    if (now - last.time >= bucket * 3) { setTickStatus("stale"); return false; }

    const startedNewBar = barTime > lastBucket;
    let bar: Candle;
    if (startedNewBar) {
      bar = { time: barTime, open: last.close, high: Math.max(price, last.close), low: Math.min(price, last.close), close: price, volume: 0, is_green: price >= last.close };
      candles.push(bar);
      if (candles.length > 400) candles.shift();
    } else {
      last.close = price;
      last.high = Math.max(last.high, price);
      last.low = Math.min(last.low, price);
      last.is_green = last.close >= last.open;
      bar = last;
    }

    try {
      series.update({ time: bar.time as UTCTimestamp, open: bar.open, high: bar.high, low: bar.low, close: bar.close });
    } catch { setTickStatus("stale"); return false; }

    const nowMs = Date.now();
    if (startedNewBar || nowMs - lastOverlayAtRef.current >= 1000) {
      const ov = computeOverlays(selectedPair, candles);
      overlaysRef.current = ov;
      lastOverlayAtRef.current = nowMs;
      rsiSeriesRef.current?.setData(ov.rsi.map((p) => ({ time: p.time as UTCTimestamp, value: p.value })));
      renderOverlays(candles, ov);
    }

    setLastPrice(price);
    setPrevClose(candles.length > 1 ? candles[candles.length - 2].close : bar.open);
    setTickSource(source);
    setTickStatus("live");
    setLastTickAt(new Date(nowMs));
    lastTickAtRef.current = nowMs;
    setLastUpdate(new Date(nowMs));
    setCandleCount(candles.length);
    return true;
  }, [selectedPair, timeframe, renderOverlays]);

  useEffect(() => {
    let stopped = false;
    let inFlight = false;
    const poll = async () => {
      if (stopped || inFlight || document.hidden) return;
      if (!online || !navigator.onLine) { setTickStatus("offline"); return; }
      inFlight = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);
      try {
        const res = await fetch(`/api/tick?pair=${encodeURIComponent(selectedPair)}`, { cache: "no-store", signal: controller.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (stopped || json?.pair !== selectedPair) return;
        const price = Number(json.price);
        const fetchedAge = Date.now() - Number(json.fetchedAt);
        const sourceAge = json.time != null ? Date.now() - Number(json.time) * 1000 : 0;
        const maxSourceAge = json.source === "yahoo" ? 120_000 : 15_000;
        if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(fetchedAge) || fetchedAge > 12_000 || sourceAge > maxSourceAge) {
          setTickStatus("stale");
          return;
        }
        applyTick(price, json.source ?? "—");
      } catch {
        if (!stopped) setTickStatus("stale");
      } finally {
        clearTimeout(timeout);
        inFlight = false;
      }
    };
    poll();
    const interval = setInterval(poll, TICK_INTERVAL_MS);
    return () => { stopped = true; clearInterval(interval); };
  }, [selectedPair, applyTick, online]);

  useEffect(() => {
    const ov = overlaysRef.current;
    if (ov) renderOverlays(candlesRef.current, ov);
    else drawBoxes();
  }, [layers, showOverlays, renderOverlays, drawBoxes]);

  const captureCanvas = useCallback((): HTMLCanvasElement | null => {
    const chart = chartRef.current;
    const rsiChart = rsiChartRef.current;
    if (!chart) return null;
    const main = chart.takeScreenshot();
    const rsi = rsiChart?.takeScreenshot();
    const canvas = document.createElement("canvas");
    canvas.width = main.width;
    canvas.height = main.height + (rsi?.height ?? 0);
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.fillStyle = palette().bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(main, 0, 0);

    const overlayHost = overlayRef.current;
    if (overlayHost) {
      const hostRect = overlayHost.getBoundingClientRect();
      if (hostRect.width > 0 && hostRect.height > 0) {
        const scaleX = main.width / hostRect.width;
        const scaleY = main.height / hostRect.height;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, main.width, main.height);
        ctx.clip();
        for (const box of Array.from(overlayHost.children)) {
          const rect = box.getBoundingClientRect();
          const style = getComputedStyle(box);
          const x = (rect.left - hostRect.left) * scaleX;
          const y = (rect.top - hostRect.top) * scaleY;
          const width = rect.width * scaleX;
          const height = rect.height * scaleY;
          ctx.textBaseline = "alphabetic";
          if (box.tagName === "DIV") {
            ctx.fillStyle = style.backgroundColor;
            ctx.fillRect(x, y, width, height);
            ctx.strokeStyle = style.borderTopColor;
            ctx.lineWidth = Math.max(1, Number.parseFloat(style.borderTopWidth) * scaleX);
            ctx.setLineDash(style.borderTopStyle === "dashed" ? [4 * scaleX, 4 * scaleX] : []);
            ctx.strokeRect(x, y, width, height);
            ctx.setLineDash([]);
            const label = box.querySelector("span");
            if (label) {
              const labelStyle = getComputedStyle(label);
              const fontSize = Number.parseFloat(labelStyle.fontSize) || 9;
              ctx.font = `700 ${fontSize * scaleX}px sans-serif`;
              ctx.fillStyle = labelStyle.color;
              ctx.fillText(label.textContent || "", x + 5 * scaleX, y + (fontSize + 1) * scaleY);
            }
          } else if (box.tagName === "SPAN") {
            ctx.fillStyle = style.backgroundColor;
            ctx.fillRect(x, y, width, height);
            ctx.strokeStyle = style.borderTopColor;
            ctx.lineWidth = Math.max(1, Number.parseFloat(style.borderTopWidth) * scaleX);
            ctx.strokeRect(x, y, width, height);
            const fontSize = Number.parseFloat(style.fontSize) || 9;
            ctx.font = `800 ${fontSize * scaleX}px sans-serif`;
            ctx.fillStyle = style.color;
            ctx.textBaseline = "middle";
            ctx.fillText(box.textContent || "", x + 5 * scaleX, y + height / 2);
          }
        }
        ctx.restore();
      }
    }
    if (rsi) ctx.drawImage(rsi, 0, main.height);
    return canvas;
  }, []);

  const handleAnalyze = async () => {
    if (!feedFresh || loading || error || candleCount === 0 || analyzing) return;
    analysisControllerRef.current?.abort();
    const controller = new AbortController();
    const sequence = ++analysisSequenceRef.current;
    analysisControllerRef.current = controller;
    const pair = selectedPair;
    const tf = timeframe;
    const timeout = setTimeout(() => controller.abort(), 45000);

    setAnalyzing(true);
    setAnalyzeError(null);
    const shot = captureCanvas()?.toDataURL("image/png") ?? null;
    const showResult = (data: any) => {
      if (sequence !== analysisSequenceRef.current) return;
      const returnedSignals = Array.isArray(data.signals) && data.signals.length > 0 ? data.signals : data.signal ? [data.signal] : [];
      activeSetupRef.current = returnedSignals
        .filter((signal: any) => signal?.zone && Number.isFinite(signal.entryPrice))
        .map((signal: any) => ({ ...signal, pair }));
      drawBoxes();
      setAnalysis({
        status: data.status, message: data.message, analysis: data.analysis,
        signal: data.signal, signals: returnedSignals,
        signalCount: data.signalCount || returnedSignals.length,
        smc: data.smc, pair, timeframe: tf, shot,
        executionId: data.executionId, executionStatus: data.executionStatus,
        executionQueued: data.executionQueued, duplicate: data.duplicate,
        executions: data.executions || [],
      });
    };

    try {
      const res = await fetch("/api/analyze-chart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ pair, timeframe: tf, autoExecute: true }),
      });
      const text = await res.text();
      const data = text ? (() => { try { return JSON.parse(text); } catch { return null; } })() : null;
      if (sequence !== analysisSequenceRef.current) return;
      if (!res.ok) {
        if (data?.status === "signal") {
          showResult(data);
          setAnalyzeError(data?.message || "Analysis completed, but broker queueing failed.");
        } else {
          setAnalyzeError(data?.message || data?.error || `Analysis failed (HTTP ${res.status}).`);
        }
        return;
      }
      if (!data) {
        setAnalyzeError("The analysis service returned an invalid response.");
        return;
      }
      if (data.status === "neutral") {
        setAnalyzeError(null);
        activeSetupRef.current = [];
        drawBoxes();
        setAnalysis({
          status: "neutral",
          message: data.message,
          analysis: data.analysis,
          signal: null,
          signals: [],
          signalCount: 0,
          smc: data.smc,
          pair,
          timeframe: tf,
          shot,
          executionId: undefined,
          executionStatus: undefined,
          executionQueued: false,
          duplicate: false,
          executions: [],
        });
        return;
      }
      if (data.status !== "signal") {
        setAnalyzeError(data.message || "The analysis service returned an invalid response.");
        return;
      }
      showResult(data);
    } catch (e: any) {
      if (sequence !== analysisSequenceRef.current) return;
      setAnalyzeError(e?.name === "AbortError" ? "Analysis timed out. Please try again." : "Could not reach the analysis service.");
    } finally {
      clearTimeout(timeout);
      if (sequence === analysisSequenceRef.current) {
        analysisControllerRef.current = null;
        setAnalyzing(false);
      }
    }
  };

  const handleScreenshot = async () => {
    const canvas = captureCanvas();
    if (!canvas) return;
    const filename = `${selectedPair.replace("/", "")}-${timeframe}-${Date.now()}.png`;
    setActionError(null);
    try {
      if (onSaveSnapshot) { await onSaveSnapshot(canvas.toDataURL("image/png"), filename); return; }
      const link = document.createElement("a");
      link.download = filename;
      link.href = canvas.toDataURL("image/png");
      link.click();
    } catch { setActionError("Could not save the screenshot. Please try again."); }
  };

  const change = lastPrice != null && prevClose != null ? lastPrice - prevClose : null;
  const changePct = change != null && prevClose ? (change / prevClose) * 100 : null;
  const feedLabel = !online || !networkOnline ? "Offline" : feedFresh ? "Live" : tickStatus === "connecting" ? "Connecting" : "Stale";
  const toggleLayer = (key: keyof LayerFlags) => setLayers((prev) => ({ ...prev, [key]: !prev[key] }));

  const s = analysis?.signal;
  const signals = analysis?.signals?.length ? analysis.signals : s ? [s] : [];
  const executionItems = analysis?.executions?.length
    ? analysis.executions
    : analysis?.executionId
      ? [{ orderType: s?.orderType, executionId: analysis.executionId, executionStatus: analysis.executionStatus, queued: analysis.executionQueued, duplicate: analysis.duplicate }]
      : [];
  const isLong = s?.direction === "long";
  const isShort = s?.direction === "short";

  const showTp2 = access.tp2;
  const showTp3 = access.tp3;
  const showTp4 = access.tp4;

  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-card">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface/60 px-3 py-3">
        <select
          value={selectedPair}
          onChange={(e) => { setSelectedPair(e.target.value); onPairChangeRef.current?.(e.target.value); }}
          className="h-9 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground outline-none focus:ring-2 focus:ring-primary/40"
        >
          {PAIR_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.pairs.map((p) => (<option key={p} value={p}>{p}</option>))}
            </optgroup>
          ))}
        </select>

        <div className="flex flex-wrap gap-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              onClick={() => { setTimeframe(tf); onTimeframeChangeRef.current?.(tf); }}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${timeframe === tf ? "bg-primary text-primary-foreground shadow-glow" : "bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              {tf}
            </button>
          ))}
        </div>

        <button
          onClick={() => setShowOverlays((v) => !v)}
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${showOverlays ? "border-primary/30 bg-accent text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
        >
          <Layers className="h-3.5 w-3.5" />
          Overlays
        </button>

        <div className="ml-auto flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${error ? "bg-destructive" : feedFresh ? "bg-emerald-500" : "bg-warning"}`} />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {error ? "Offline" : `${feedLabel}${feedFresh ? ` · ${tickSource}` : ""}`}
            </span>
          </div>
          <div className="text-right">
            <div className={`text-sm font-bold tabular-nums ${change == null ? "text-foreground" : change >= 0 ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
              {lastPrice != null ? formatPrice(selectedPair, lastPrice) : "—"}
            </div>
            <div className="flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
              {change != null && (change >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />)}
              {changePct != null && (<span className="tabular-nums">{changePct >= 0 ? "+" : ""}{changePct.toFixed(3)}%</span>)}
            </div>
          </div>
        </div>
      </div>

      {showOverlays && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border px-3 py-2">
          {LAYER_LABELS.map(({ key, label }) => (
            <button
              key={key}
              onClick={() => toggleLayer(key)}
              className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${layers[key] ? "border-primary/30 bg-accent text-primary" : "border-border text-muted-foreground hover:text-foreground"}`}
            >
              {label}
            </button>
          ))}
          <span className="ml-auto text-[11px] text-muted-foreground">
            {loading ? "Loading candles…" : `${candleCount} candles · ${lastUpdate ? lastUpdate.toLocaleTimeString() : "—"}`}
          </span>
        </div>
      )}

      <div className="relative">
        <div ref={containerRef} className="relative h-[380px] w-full md:h-[480px]" />
        <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-10 overflow-hidden" />
        <svg ref={fibSvgRef} className="pointer-events-none absolute inset-0 z-[5] h-full w-full" />
        {loading && !error && (
          <div className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-2 bg-card text-sm font-medium text-muted-foreground backdrop-blur-sm">
            <Loader2 className="h-5 w-5 animate-spin text-primary" />
            Loading candles…
          </div>
        )}
        {error && (
          <div className="absolute inset-0 z-20 flex items-center justify-center bg-card/80 text-sm font-medium text-destructive">
            {error}
          </div>
        )}
      </div>

      <div className="relative h-[110px] border-t border-border md:h-[120px]">
        <div ref={rsiContainerRef} className={`relative h-full w-full transition-opacity ${loading || error ? "invisible opacity-0" : "visible opacity-100"}`} />
        {!loading && !error && (
          <span className="pointer-events-none absolute left-2 top-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">RSI 14</span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface/60 px-3 py-3">
        <button
          onClick={handleAnalyze}
          disabled={!feedFresh || analyzing || loading || !!error || candleCount === 0}
          title={!feedFresh ? "Reconnect and wait for a fresh live tick before analyzing." : undefined}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-glow transition hover:opacity-95 disabled:opacity-60"
        >
          {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
          {analyzing ? "Analyzing chart…" : "Analyze chart (SMC · ICT · S&D)"}
        </button>
        <button
          onClick={handleScreenshot}
          className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold text-foreground transition hover:bg-accent"
        >
          <Camera className="h-4 w-4" />
          Screenshot
        </button>
        {lastUpdate && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="h-3.5 w-3.5" />
            Updated {lastUpdate.toLocaleTimeString()}
          </span>
        )}
      </div>

      {!feedFresh && !loading && !error && (
        <div className="border-t border-warning/20 bg-warning/10 px-4 py-2 text-xs font-semibold text-warning">
          Live feed is {feedLabel.toLowerCase()}. Analysis stays paused until a fresh tick arrives.
        </div>
      )}

      {actionError && (
        <div role="alert" className="border-t border-destructive/30 bg-destructive/5 px-4 py-2 text-sm font-medium text-destructive">
          {actionError}
        </div>
      )}

      {analyzeError && (
        <div className="border-t border-destructive/30 bg-destructive/5 px-4 py-3 text-sm font-medium text-destructive">
          {analyzeError}
        </div>
      )}

      {analysis && (
        <div className="border-t border-border bg-background px-4 py-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">{analysis.pair} · {analysis.timeframe}</h3>
              <p className="text-xs text-muted-foreground">
                {signals.length > 1
                  ? `${signals.length} institutional limits analyzed · ${signals.map((signal) => signal.signalLabel).join(" + ")}`
                  : s?.orderTypeDescription || analysis.message || "No setup"}
              </p>
              {s?.institutional?.entrySource && (
                <p className="mt-1 text-[11px] font-semibold text-muted-foreground">
                  Entry via <span className="uppercase text-primary">{s.institutional.entrySource}</span>
                  {s.institutional.slSource && (
                    <> · SL from <span className="uppercase text-rose-500">{s.institutional.slSource}</span></>
                  )}
                  {s.institutional.atrBuffer != null && Number.isFinite(s.institutional.atrBuffer) && (
                    <> · ATR buffer {formatPrice(analysis.pair, s.institutional.atrBuffer)}</>
                  )}
                </p>
              )}
            </div>
            <div className={`rounded-full px-3 py-1 text-xs font-bold ${isLong ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400" : isShort ? "bg-rose-500/15 text-rose-600 dark:text-rose-400" : "bg-muted text-muted-foreground"}`}>
              {signals.length > 1 ? `${signals.length} LIMIT SETUPS` : s?.signalLabel || (analysis.status === "neutral" ? "NO TRADE" : "SIGNAL")}
            </div>
            <button
              onClick={() => { activeSetupRef.current = []; setAnalysis(null); drawBoxes(); }}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted"
              aria-label="Close analysis"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {analysis.status === "neutral" && (
            <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <div className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                No trade
              </div>
              <p className="text-foreground">{analysis.message || "No valid institutional setup at this time."}</p>
              {analysis.analysis && (
                <details className="mt-2">
                  <summary className="cursor-pointer text-xs font-semibold text-primary">Details</summary>
                  <pre className="mt-1 whitespace-pre-wrap rounded-lg border border-border bg-card p-2 text-xs text-foreground">{analysis.analysis}</pre>
                </details>
              )}
            </div>
          )}

          {analysis.status === "signal" && signals.map((signal) => {
            const rows: Array<{ label: string; value: any; tone: string; suffix?: string }> = [
              { label: "Entry", value: signal.entryPrice, tone: "text-foreground" },
              { label: "Stop loss", value: signal.stopLossPrice, tone: "text-rose-600 dark:text-rose-400" },
              { label: "TP1", value: signal.takeProfit1Price, tone: "text-emerald-600 dark:text-emerald-400" },
            ];
            if (showTp2 && signal.takeProfit2Price != null) rows.push({ label: "TP2", value: signal.takeProfit2Price, tone: "text-emerald-600 dark:text-emerald-400" });
            if (showTp3 && signal.takeProfit3Price != null) rows.push({ label: "TP3", value: signal.takeProfit3Price, tone: "text-emerald-600 dark:text-emerald-400" });
            if (showTp4 && signal.takeProfit4Price != null) rows.push({ label: "TP4 (2.618 fib)", value: signal.takeProfit4Price, tone: "text-sky-600 dark:text-sky-400" });
            rows.push({ label: "Risk", value: signal.riskPips, tone: "text-foreground", suffix: " pips" });

            const fvg = signal.fvgSignal as FvgSignal | null | undefined;
            const fvgTags = fvg
              ? [fvg.retested ? "retested" : null, fvg.respected ? "respected" : null, fvg.fresh ? "fresh" : null, fvg.confluentWithOB ? "OB-overlap" : null].filter(Boolean).join(", ")
              : "";

            return (
              <div key={signal.setupId} className="mb-3 rounded-xl border border-border bg-card p-3">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className={`text-sm font-extrabold ${signal.direction === "long" ? "text-emerald-600 dark:text-emerald-400" : "text-rose-600 dark:text-rose-400"}`}>
                    {signal.signalLabel}
                  </span>
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {signal.institutional?.selection === "best-valid" ? "Best-valid · partial confluence" : "Institutional validation"}
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                  {rows.map((item) => (
                    <div key={item.label} className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">{item.label}</div>
                      <div className={`text-sm font-bold tabular-nums ${item.tone}`}>
                        {item.suffix ? `${item.value ?? 0}${item.suffix}` : formatPrice(analysis.pair, item.value)}
                      </div>
                    </div>
                  ))}
                </div>
                {fvg && (
                  <div className={`mt-2 flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${fvgBadgeClass(fvg.score)}`}>
                    <span>FVG retest ✓ {fvg.type}</span>
                    {fvgTags && <span className="text-[10px] opacity-80">· {fvgTags}</span>}
                    <span className="ml-auto tabular-nums">{fvg.score}/100</span>
                  </div>
                )}
                {signal.notes && signal.notes.length > 0 && (
                  <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                    {signal.notes.map((note: string, i: number) => (
                      <li key={i} className="truncate" title={note}>· {note}</li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}

          {executionItems.map((execution, index) => (
            <div key={execution.executionId || execution.setupId || index} className={`mb-2 rounded-lg border px-3 py-2 text-xs font-semibold ${execution.error ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300" : execution.queued ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "border-border bg-card text-muted-foreground"}`}>
              {execution.error
                ? `${execution.orderType || "Limit order"} could not be queued.`
                : execution.queued
                  ? `${execution.orderType || "Pending institutional limit"} queued for the connected executor.`
                  : execution.duplicate
                    ? `${execution.orderType || "Existing setup"} already ${execution.executionStatus || "queued"}; no duplicate order sent.`
                    : `${execution.orderType || "Executor"} status: ${execution.executionStatus || "pending"}.`}
            </div>
          ))}

          {analysis.smc && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {analysis.smc.structure && (
                <span className="rounded-full border border-border px-2.5 py-1 text-[11px] font-semibold text-foreground">
                  {analysis.smc.structure.lastEvent
                    ? `${analysis.smc.structure.lastEvent.type} ${analysis.smc.structure.lastEvent.direction}`
                    : `Structure ${analysis.smc.structure.trend}`}
                </span>
              )}
              {analysis.smc.premiumDiscount && (
                <span className="rounded-full border border-border px-2.5 py-1 text-[11px] font-semibold text-foreground">
                  {analysis.smc.premiumDiscount.zone} · {(analysis.smc.premiumDiscount.position * 100).toFixed(0)}%
                </span>
              )}
              {analysis.smc.killzone?.active && (
                <span className="rounded-full border border-border px-2.5 py-1 text-[11px] font-semibold text-foreground">
                  {analysis.smc.killzone.name} killzone
                </span>
              )}
              {analysis.smc.confidence && (
                <span className="rounded-full bg-accent px-2.5 py-1 text-[11px] font-bold text-primary">
                  SMC {analysis.smc.score}/100 · {analysis.smc.confidence}
                </span>
              )}
            </div>
          )}

          {analysis.smc?.volumeProfile && (
            <div className="mt-3 rounded-lg border border-border bg-card px-3 py-2 text-xs text-muted-foreground">
              <span className="font-bold text-foreground">Volume profile</span>{" "}
              ({analysis.smc.volumeProfile.source === "range-proxy" ? "estimated, not used for entries" : "feed tick volume"})
              {" · "}POC {formatPrice(analysis.pair, analysis.smc.volumeProfile.poc)}
              {" · "}VAH {formatPrice(analysis.pair, analysis.smc.volumeProfile.vah)}
              {" · "}VAL {formatPrice(analysis.pair, analysis.smc.volumeProfile.val)}
            </div>
          )}

          {analysis.smc?.confluences?.length > 0 && (
            <ul className="mt-3 grid gap-1 text-xs text-muted-foreground sm:grid-cols-2">
              {analysis.smc.confluences.slice(0, 8).map((line: string, i: number) => (
                <li key={i} className="truncate" title={line}>{line}</li>
              ))}
            </ul>
          )}

          {analysis.analysis && (
            <details className="mt-3">
              <summary className="cursor-pointer text-xs font-semibold text-primary">Full breakdown</summary>
              <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-border bg-card p-3 text-xs leading-relaxed text-foreground">{analysis.analysis}</pre>
            </details>
          )}

          {analysis.shot && (
            <div className="mt-3 flex items-start gap-3">
              <img src={analysis.shot} alt="Captured chart snapshot" className="max-h-32 rounded-lg border border-border" />
              <a
                href={analysis.shot}
                download={`${analysis.pair.replace("/", "")}-${analysis.timeframe}-analysis.png`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-accent"
              >
                <Download className="h-3.5 w-3.5" />
                Download snapshot
              </a>
            </div>
          )}
        </div>
      )}
    </div>
  );
}