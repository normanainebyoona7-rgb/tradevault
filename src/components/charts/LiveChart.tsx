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
  ChevronDown,
  ChevronRight,
  Loader2,
  Maximize2,
  Minimize2,
  ScanSearch,
  TrendingDown,
  TrendingUp,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { PAIR_GROUPS, formatPrice } from "@/lib/pairs";
import { computeOverlays, type Overlays } from "@/lib/overlays";
import type { Candle } from "@/lib/data/candles";
import type { SniperMode } from "@/lib/signal";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";

// Widened — any of these can be chosen as the chart AND analysis timeframe
const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1H", "4H", "1D"];

const TF_SECONDS: Record<string, number> = {
  "1m": 60,
  "5m": 300,
  "15m": 900,
  "30m": 1800,
  "1H": 3600,
  "4H": 14400,
  "1D": 86400,
};

const TICK_INTERVAL_MS = 4000;
const VISIBLE_BARS = 120;
const RIGHT_PAD_BARS = 6;

export type ViewerRole = "admin" | "vvip" | "vip" | "free";

interface AnalysisResult {
  status?: string;
  message?: string;
  signal?: any;
  signals?: any[];
  mtf?: any;
  pair: string;
  timeframe: string;
  marketState?: "open" | "closed";
}

function isDark(): boolean {
  return (
    typeof document !== "undefined" &&
    document.documentElement.classList.contains("dark")
  );
}

function palette() {
  const dark = isDark();
  return {
    dark,
    bg: dark ? "#0b1512" : "#ffffff",
    text: dark ? "#a7c2b6" : "#475569",
    grid: dark ? "#143028" : "#eef2f1",
    border: dark ? "#143028" : "#e5e7eb",
  };
}

function trendColor(t: string | undefined | null): string {
  const v = String(t ?? "neutral").toLowerCase();
  if (v === "bullish") return "#10b981";
  if (v === "bearish") return "#f43f5e";
  return "#64748b";
}

function trendDot(t: string | undefined | null): string {
  const v = String(t ?? "neutral").toLowerCase();
  if (v === "bullish") return "bg-emerald-500";
  if (v === "bearish") return "bg-rose-500";
  return "bg-slate-500";
}

export function LiveChart({
  onPairChange,
  onTimeframeChange,
  initialPair,
  initialTimeframe,
  onDataLoaded,
  online = true,
  onSaveSnapshot,
}: {
  onPairChange?: (pair: string) => void;
  onTimeframeChange?: (tf: string) => void;
  initialPair?: string;
  initialTimeframe?: string;
  onDataLoaded?: (info: {
    pair: string;
    timeframe: string;
    candleCount: number;
  }) => void;
  online?: boolean;
  onSaveSnapshot?: (dataUrl: string, filename: string) => Promise<void>;
  viewerRole?: ViewerRole;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);

  const analysisControllerRef = useRef<AbortController | null>(null);
  const analysisSequenceRef = useRef(0);
  const lastOverlayAtRef = useRef(0);

  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<any> | null>(null);
  const priceLinesRef = useRef<
    { series: ISeriesApi<any>; line: IPriceLine }[]
  >([]);

  const candlesRef = useRef<Candle[]>([]);
  const candlesReadyRef = useRef(false);
  const overlaysRef = useRef<Overlays | null>(null);
  const activeSetupRef = useRef<any[]>([]);

  const onDataLoadedRef = useRef(onDataLoaded);
  onDataLoadedRef.current = onDataLoaded;

  const onPairChangeRef = useRef(onPairChange);
  onPairChangeRef.current = onPairChange;

  const onTimeframeChangeRef = useRef(onTimeframeChange);
  onTimeframeChangeRef.current = onTimeframeChange;

  const [selectedPair, setSelectedPair] = useState(initialPair || "EUR/USD");
  const [timeframe, setTimeframe] = useState(initialTimeframe || "5m");

  // ===== SNIPER MODE TOGGLE (scoring = always fire, strict = filtered) =====
  const [sniperMode, setSniperMode] = useState<SniperMode>("scoring");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [candleCount, setCandleCount] = useState(0);

  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const [prevClose, setPrevClose] = useState<number | null>(null);

  const [tickSource, setTickSource] = useState("connecting");
  const [tickStatus, setTickStatus] = useState<
    "connecting" | "live" | "stale" | "offline" | "closed"
  >("connecting");

  const [lastTickAt, setLastTickAt] = useState<Date | null>(null);
  const [networkOnline, setNetworkOnline] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);
  const [analyzeError, setAnalyzeError] = useState<string | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);
  const [showChecks, setShowChecks] = useState(false);

  const layers = {
    zones: true,
    volumeProfile: true,
    sessions: true,
    fvg: false,
    orderBlocks: false,
    sweeps: false,
    smcZones: false,
    liquidityPools: false,
    structure: false,
    premiumDiscount: false,
    pivots: false,
  };
  const layersRef = useRef(layers);
  layersRef.current = layers;

  const {
    supported: voiceSupported,
    speak: speakVoice,
    stop: stopVoice,
    speaking: voiceSpeaking,
  } = useSpeechSynthesis("female");

  const feedFresh =
    online &&
    networkOnline &&
    tickStatus === "live" &&
    lastTickAt != null &&
    Date.now() - lastTickAt.getTime() < 20_000;

  useEffect(() => {
    setNetworkOnline(navigator.onLine);
    const handleOnline = () => setNetworkOnline(true);
    const handleOffline = () => {
      setNetworkOnline(false);
      setTickStatus("offline");
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  useEffect(() => {
    if (typeof document === "undefined") return;
    if (isFullscreen) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && isFullscreen) setIsFullscreen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      if (typeof document !== "undefined") {
        document.body.style.overflow = "";
      }
    };
  }, [isFullscreen]);

  const clearPriceLines = useCallback(() => {
    for (const entry of priceLinesRef.current) {
      try {
        entry.series.removePriceLine(entry.line);
      } catch {}
    }
    priceLinesRef.current = [];
  }, []);

  const clearChartVisuals = useCallback(() => {
    clearPriceLines();
    try {
      candleSeriesRef.current?.setMarkers([]);
    } catch {}
    if (overlayRef.current) overlayRef.current.innerHTML = "";
  }, [clearPriceLines]);

  const fitChartToView = useCallback((bars: number) => {
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    if (!chart || !series) return;
    try {
      chart.priceScale("right").applyOptions({ autoScale: true });
    } catch {}
    const count = candlesRef.current.length;
    if (count === 0) return;
    const visible = Math.max(20, Math.min(count, bars));
    const from = Math.max(0, count - visible);
    try {
      chart.timeScale().setVisibleLogicalRange({
        from,
        to: count - 1 + RIGHT_PAD_BARS,
      });
    } catch {}
  }, []);

  const drawBoxes = useCallback(() => {
    const host = overlayRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const candles = candlesRef.current;
    const ov = overlaysRef.current;

    if (!host) return;
    host.innerHTML = "";
    if (!chart || !series || !candlesReadyRef.current || !candles.length) {
      return;
    }

    const timeScale = chart.timeScale();
    const right = timeScale.width();
    const chartHeight = chart.options().height || 480;
    const theme = palette();
    const pairForLabels = activeSetupRef.current[0]?.pair || selectedPair;

    const placedTags: number[] = [];
    const pickTagY = (yCenter: number, minGap = 16): number => {
      let y = yCenter - 9;
      let tries = 0;
      while (tries < 30) {
        const conflict = placedTags.some((py) => Math.abs(py - y) < minGap);
        if (!conflict) break;
        y += minGap;
        tries++;
      }
      y = Math.max(2, Math.min(chartHeight - 18, y));
      placedTags.push(y);
      return y;
    };

    const drawHorizontalLine = (
      price: number | null | undefined,
      label: string,
      color: string,
      dashed = true,
      width = 1,
      leftPx = 0,
      widthPx = right,
      textAlign: "right" | "left" = "right",
      forceTag = true,
      marker?: string,
    ) => {
      if (price == null || !Number.isFinite(price)) return;
      const yRaw = series.priceToCoordinate(price);
      if (yRaw == null) return;
      const y = yRaw as unknown as number;

      const line = document.createElement("div");
      line.style.position = "absolute";
      line.style.left = `${leftPx}px`;
      line.style.width = `${Math.max(0, widthPx)}px`;
      line.style.top = `${y}px`;
      line.style.height = "0";
      line.style.borderTop = `${width}px ${
        dashed ? "dashed" : "solid"
      } ${color}`;
      line.style.pointerEvents = "none";
      line.style.opacity = "0.95";
      host.appendChild(line);

      if (marker) {
        const mk = document.createElement("span");
        mk.textContent = marker;
        mk.style.position = "absolute";
        mk.style.left = `${leftPx}px`;
        mk.style.top = `${y - 6}px`;
        mk.style.fontSize = "10px";
        mk.style.color = color;
        mk.style.pointerEvents = "none";
        mk.style.zIndex = "2";
        host.appendChild(mk);
      }

      if (!label || !forceTag) return;
      const tag = document.createElement("span");
      tag.textContent = `${label} ${formatPrice(pairForLabels, price)}`;
      tag.style.position = "absolute";
      tag.style.padding = "1px 6px";
      tag.style.borderRadius = "4px";
      tag.style.background = theme.dark ? "#0b1512f0" : "#fffffff0";
      tag.style.border = `1px solid ${color}`;
      tag.style.color = color;
      tag.style.fontSize = "9px";
      tag.style.fontWeight = "800";
      tag.style.whiteSpace = "nowrap";
      tag.style.pointerEvents = "none";
      tag.style.zIndex = "3";
      tag.style.top = `${pickTagY(y)}px`;
      if (textAlign === "right") {
        tag.style.right = "6px";
      } else {
        tag.style.left = `${leftPx + 6}px`;
      }
      host.appendChild(tag);
    };

    const drawBox = (
      top: number,
      bottom: number,
      left: number,
      width: number,
      fill: string,
      border: string,
      opts?: { dashed?: boolean; label?: string; labelColor?: string },
    ) => {
      const yTopRaw = series.priceToCoordinate(top);
      const yBotRaw = series.priceToCoordinate(bottom);
      if (yTopRaw == null || yBotRaw == null) return;
      const yTop = yTopRaw as unknown as number;
      const yBot = yBotRaw as unknown as number;

      const box = document.createElement("div");
      box.style.position = "absolute";
      box.style.left = `${left}px`;
      box.style.top = `${Math.min(yTop, yBot)}px`;
      box.style.width = `${width}px`;
      box.style.height = `${Math.max(2, Math.abs(yBot - yTop))}px`;
      box.style.background = fill;
      box.style.border = `1px ${opts?.dashed ? "dashed" : "solid"} ${border}`;
      box.style.borderRadius = "2px";
      box.style.pointerEvents = "none";
      host.appendChild(box);

      if (opts?.label) {
        const tag = document.createElement("span");
        tag.textContent = opts.label;
        tag.style.position = "absolute";
        tag.style.left = `${left + 4}px`;
        tag.style.top = `${Math.min(yTop, yBot) + 2}px`;
        tag.style.padding = "0 4px";
        tag.style.fontSize = "9px";
        tag.style.fontWeight = "800";
        tag.style.color = opts.labelColor ?? border;
        tag.style.background = theme.dark ? "#0b1512cc" : "#ffffffcc";
        tag.style.borderRadius = "3px";
        tag.style.pointerEvents = "none";
        tag.style.zIndex = "2";
        host.appendChild(tag);
      }
    };

    // ===== VOLUME PROFILE =====
    if (ov?.volumeProfile) {
      const vp: any = ov.volumeProfile;
      const bins: any[] = Array.isArray(vp.bins) ? vp.bins : [];
      const maxVol = bins.reduce((m, b) => Math.max(m, b.volume), 0);
      if (maxVol > 0) {
        const histWidth = Math.min(140, Math.max(60, right * 0.14));
        const prices = bins.map((b) => b.price);
        const yTopRaw = series.priceToCoordinate(Math.max(...prices));
        const yBotRaw = series.priceToCoordinate(Math.min(...prices));
        const yTop = yTopRaw != null ? (yTopRaw as unknown as number) : null;
        const yBot = yBotRaw != null ? (yBotRaw as unknown as number) : null;

        if (yTop != null && yBot != null) {
          const span = Math.max(1, Math.abs(yBot - yTop));
          const binH = span / bins.length;
          for (const b of bins) {
            const yRaw = series.priceToCoordinate(b.price);
            if (yRaw == null) continue;
            const y = yRaw as unknown as number;
            const w = Math.max(1, (b.volume / maxVol) * histWidth);
            const bar = document.createElement("div");
            bar.style.position = "absolute";
            bar.style.right = "4px";
            bar.style.top = `${y - binH * 0.45}px`;
            bar.style.width = `${w}px`;
            bar.style.height = `${Math.max(1, binH * 0.9)}px`;
            bar.style.background =
              b.buyVolume >= b.sellVolume
                ? "rgba(16,185,129,0.35)"
                : "rgba(244,63,94,0.35)";
            bar.style.pointerEvents = "none";
            host.appendChild(bar);
          }
        }
        drawHorizontalLine(vp.poc, "POC", "#eab308", false, 2);
        drawHorizontalLine(vp.vah, "VAH", "#eab308", true, 1);
        drawHorizontalLine(vp.val, "VAL", "#eab308", true, 1);
      }
    }

    // ===== SESSIONS =====
    if (ov?.sessions && (ov as any).sessions.length) {
      for (const s of (ov as any).sessions) {
        drawBox(
          s.high,
          s.low,
          0,
          right,
          s.name === "london"
            ? "rgba(59,130,246,0.06)"
            : s.name === "ny"
              ? "rgba(251,146,60,0.06)"
              : "rgba(148,163,184,0.05)",
          "rgba(148,163,184,0.35)",
          { dashed: true, label: `Session ${String(s.name).toUpperCase()}` },
        );
      }
    }

    // ===== S&D ZONES =====
    if (ov?.sdZones?.length) {
      for (const z of ov.sdZones) {
        drawBox(
          z.top,
          z.bottom,
          0,
          right,
          z.type === "demand"
            ? "rgba(16,185,129,0.08)"
            : "rgba(244,63,94,0.08)",
          z.type === "demand" ? "#059669" : "#e11d48",
          { dashed: true, label: `S&D ${z.type.toUpperCase()}` },
        );
      }
    }

    // ===== SIGNAL: OB + ENTRY / SL / TP1 / TP2 / TP3 =====
    for (const setup of activeSetupRef.current) {
      if (!Number.isFinite(setup.entryPrice)) continue;
      const isLong = setup.direction === "long";
      const isStop = setup.orderType === "stop";

      if (
        setup.zone &&
        Number.isFinite(setup.zone.top) &&
        Number.isFinite(setup.zone.bottom)
      ) {
        const zoneType = (setup.zone as any).type as string | undefined;
        const isDemand = zoneType === "demand" || (zoneType == null && isLong);
        const obFill = isDemand
          ? "rgba(16,185,129,0.18)"
          : "rgba(244,63,94,0.18)";
        const obBorder = isDemand ? "#059669" : "#e11d48";
        const obLabel = isDemand
          ? "INSTITUTIONAL DEMAND OB"
          : "INSTITUTIONAL SUPPLY OB";
        drawBox(
          setup.zone.top,
          setup.zone.bottom,
          0,
          right,
          obFill,
          obBorder,
          { dashed: false, label: obLabel },
        );
      }

      const entryP = setup.entryPrice;
      const slP = setup.stopLossPrice;
      const tp1 = setup.takeProfit1Price;
      const tp2 = setup.takeProfit2Price;
      const tp3 = setup.takeProfit3Price;

      if (Number.isFinite(entryP) && Number.isFinite(slP)) {
        const boxLeft = Math.max(0, right * 0.55);
        const boxWidth = Math.max(90, right * 0.42);

        drawBox(
          Math.max(entryP, slP),
          Math.min(entryP, slP),
          boxLeft,
          boxWidth,
          "rgba(244,63,94,0.18)",
          "#f43f5e",
          {},
        );

        const finalTp = Number.isFinite(tp3)
          ? tp3
          : Number.isFinite(tp2)
            ? tp2
            : tp1;
        if (Number.isFinite(finalTp)) {
          drawBox(
            Math.max(entryP, finalTp),
            Math.min(entryP, finalTp),
            boxLeft,
            boxWidth,
            "rgba(56,189,248,0.10)",
            "#0ea5e9",
            {},
          );
        }

        const entryLabel =
          setup.signalLabel ?? (isLong ? "BUY LIMIT" : "SELL LIMIT");
        drawHorizontalLine(
          entryP,
          `${entryLabel}${isStop ? " ▶" : ""}`,
          isLong ? "#0ea5e9" : "#f43f5e",
          !isStop,
          2.5,
          boxLeft,
          boxWidth,
          "left",
          true,
          isStop ? "▶" : undefined,
        );
        if (Number.isFinite(tp1)) {
          drawHorizontalLine(tp1, "TP1 (1.5R)", "#10b981", true, 1.5, boxLeft, boxWidth, "left", true);
        }
        if (Number.isFinite(tp2)) {
          drawHorizontalLine(tp2, "TP2 (2R)", "#34d399", true, 1.2, boxLeft, boxWidth, "left", true);
        }
        if (Number.isFinite(tp3)) {
          drawHorizontalLine(tp3, "TP3 (3R)", "#6ee7b7", true, 1.0, boxLeft, boxWidth, "left", true);
        }
        drawHorizontalLine(slP, "SL", "#dc2626", true, 1.5, boxLeft, boxWidth, "left", true);
      }
    }
  }, [selectedPair, analysis]);

  const drawBoxesRef = useRef(drawBoxes);
  useEffect(() => {
    drawBoxesRef.current = drawBoxes;
  }, [drawBoxes]);

  useEffect(() => {
    if (!containerRef.current) return;
    const theme = palette();

    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: theme.bg },
        textColor: theme.text,
        fontFamily:
          "var(--font-inter), ui-sans-serif, system-ui, sans-serif",
      },
      grid: {
        vertLines: { color: theme.grid },
        horzLines: { color: theme.grid },
      },
      crosshair: { mode: CrosshairMode.Normal },
      width: containerRef.current.clientWidth || 600,
      height: containerRef.current.clientHeight || 480,
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: theme.border,
        rightOffset: RIGHT_PAD_BARS,
      },
      rightPriceScale: { borderColor: theme.border, autoScale: true },
    });

    const candleSeries = chart.addCandlestickSeries({
      upColor: "#10b981",
      downColor: "#f43f5e",
      borderUpColor: "#10b981",
      borderDownColor: "#f43f5e",
      wickUpColor: "#10b981",
      wickDownColor: "#f43f5e",
      priceLineVisible: true,
      priceLineColor: "#10b981",
      priceLineStyle: LineStyle.Dotted,
    });

    chart.timeScale().subscribeVisibleLogicalRangeChange(() => {
      drawBoxesRef.current();
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;

    const resizeObserver = new ResizeObserver(() => {
      if (containerRef.current) {
        const w = containerRef.current.clientWidth;
        const h = containerRef.current.clientHeight;
        if (w > 0 && h > 0) {
          chart.applyOptions({ width: w, height: h });
          try {
            chart.priceScale("right").applyOptions({ autoScale: true });
          } catch {}
        }
      }
      drawBoxesRef.current();
    });
    resizeObserver.observe(containerRef.current);

    const themeObserver = new MutationObserver(() => {
      const next = palette();
      chart.applyOptions({
        layout: {
          background: { type: ColorType.Solid, color: next.bg },
          textColor: next.text,
        },
        grid: {
          vertLines: { color: next.grid },
          horzLines: { color: next.grid },
        },
        rightPriceScale: { borderColor: next.border },
        timeScale: { borderColor: next.border },
      } as any);
      drawBoxesRef.current();
    });
    themeObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });

    return () => {
      resizeObserver.disconnect();
      themeObserver.disconnect();
      chart.remove();
      candlesReadyRef.current = false;
      chartRef.current = null;
      candleSeriesRef.current = null;
      priceLinesRef.current = [];
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    const host = containerRef.current;
    if (!chart || !host) return;
    const id = setTimeout(() => {
      const w = host.clientWidth;
      const h = host.clientHeight;
      if (w > 0 && h > 0) {
        chart.applyOptions({ width: w, height: h });
        try {
          chart.priceScale("right").applyOptions({ autoScale: true });
        } catch {}
      }
      fitChartToView(VISIBLE_BARS);
      drawBoxesRef.current();
    }, 60);
    return () => clearTimeout(id);
  }, [isFullscreen, fitChartToView]);

  useEffect(() => {
    let cancelled = false;
    const load = async (fit: boolean) => {
      const series = candleSeriesRef.current;
      if (!series) return;

      if (fit) {
        analysisControllerRef.current?.abort();
        analysisControllerRef.current = null;
        analysisSequenceRef.current += 1;
        setAnalyzing(false);
        setTickStatus("connecting");
        setLastTickAt(null);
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
        setCandleCount(0);
        setLastPrice(null);
        setPrevClose(null);
      }

      try {
        const res = await fetch(
          `/api/test-candles?pair=${encodeURIComponent(
            selectedPair,
          )}&tf=${timeframe}&overlays=1`,
          { cache: "no-store" },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (cancelled) return;

        const candles: Candle[] = json.candles ?? [];
        if (candles.length === 0) {
          if (fit) {
            setError("No candle data returned");
            setCandleCount(0);
            setLoading(false);
          }
          return;
        }

        const ov: Overlays =
          json.overlays ?? computeOverlays(selectedPair, candles);

        candlesReadyRef.current = false;
        clearChartVisuals();
        candlesRef.current = candles;
        overlaysRef.current = ov;

        series.setData(
          candles.map((c) => ({
            time: c.time as UTCTimestamp,
            open: c.open,
            high: c.high,
            low: c.low,
            close: c.close,
          })),
        );

        if (fit) {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              if (cancelled) return;
              fitChartToView(VISIBLE_BARS);
            });
          });
        }

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (cancelled) return;
            candlesReadyRef.current = true;
            drawBoxesRef.current();
            lastOverlayAtRef.current = Date.now();
            setLastPrice(candles[candles.length - 1].close);
            setPrevClose(
              candles.length > 1 ? candles[candles.length - 2].close : null,
            );
            setCandleCount(candles.length);
            setLastUpdate(new Date());
            setLoading(false);
            onDataLoadedRef.current?.({
              pair: selectedPair,
              timeframe,
              candleCount: candles.length,
            });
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
    return () => {
      cancelled = true;
      clearInterval(reload);
    };
  }, [selectedPair, timeframe, clearChartVisuals, fitChartToView]);

  const applyTick = useCallback(
    (price: number, source: string) => {
      const series = candleSeriesRef.current;
      const candles = candlesRef.current;
      if (
        !series ||
        candles.length === 0 ||
        !Number.isFinite(price) ||
        price <= 0
      ) {
        return false;
      }

      const last = candles[candles.length - 1];
      if (last.close > 0 && Math.abs(price - last.close) / last.close > 0.02) {
        setTickStatus("stale");
        return false;
      }

      const bucket = TF_SECONDS[timeframe] ?? 3600;
      const now = Math.floor(Date.now() / 1000);
      const barTime = Math.floor(now / bucket) * bucket;
      const lastBucket = Math.floor(last.time / bucket) * bucket;

      if (lastBucket > barTime) {
        setTickStatus("stale");
        return false;
      }
      if (now - last.time >= bucket * 3) {
        setTickStatus("stale");
        return false;
      }

      const startedNewBar = barTime > lastBucket;
      let bar: Candle;

      if (startedNewBar) {
        bar = {
          time: barTime,
          open: last.close,
          high: Math.max(price, last.close),
          low: Math.min(price, last.close),
          close: price,
          volume: 0,
          is_green: price >= last.close,
        };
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
        series.update({
          time: bar.time as UTCTimestamp,
          open: bar.open,
          high: bar.high,
          low: bar.low,
          close: bar.close,
        });
      } catch {
        setTickStatus("stale");
        return false;
      }

      const nowMs = Date.now();
      if (startedNewBar || nowMs - lastOverlayAtRef.current >= 1000) {
        overlaysRef.current = computeOverlays(selectedPair, candles);
        lastOverlayAtRef.current = nowMs;
        drawBoxesRef.current();
      }

      setLastPrice(price);
      setPrevClose(
        candles.length > 1 ? candles[candles.length - 2].close : bar.open,
      );
      setTickSource(source);
      setTickStatus("live");
      setLastTickAt(new Date(nowMs));
      setLastUpdate(new Date(nowMs));
      setCandleCount(candles.length);

      return true;
    },
    [selectedPair, timeframe],
  );

  useEffect(() => {
    let stopped = false;
    let inFlight = false;

    const poll = async () => {
      if (stopped || inFlight || document.hidden) return;
      if (!online || !navigator.onLine) {
        setTickStatus("offline");
        return;
      }

      inFlight = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 7000);

      try {
        const res = await fetch(
          `/api/tick?pair=${encodeURIComponent(selectedPair)}`,
          { cache: "no-store", signal: controller.signal },
        );
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (stopped || json?.pair !== selectedPair) return;

        if (json?.marketState === "closed") {
          setTickStatus("closed");
          return;
        }

        const price = Number(json.price);
        const fetchedAge = Date.now() - Number(json.fetchedAt);
        const sourceAge =
          json.time != null ? Date.now() - Number(json.time) * 1000 : 0;
        const maxSourceAge = json.source === "yahoo" ? 120_000 : 15_000;

        if (
          !Number.isFinite(price) ||
          price <= 0 ||
          !Number.isFinite(fetchedAge) ||
          fetchedAge > 12_000 ||
          sourceAge > maxSourceAge
        ) {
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
    return () => {
      stopped = true;
      clearInterval(interval);
    };
  }, [selectedPair, applyTick, online]);

  const handleAnalyze = useCallback(async () => {
    if (analyzing || loading || error || candleCount === 0) return;

    analysisControllerRef.current?.abort();
    const controller = new AbortController();
    const sequence = ++analysisSequenceRef.current;
    analysisControllerRef.current = controller;

    const pair = selectedPair;
    const tf = timeframe;

    setAnalyzing(true);
    setAnalyzeError(null);

    try {
      const res = await fetch("/api/analyze-chart", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ pair, timeframe: tf, sniperMode }),
      });

      if (sequence !== analysisSequenceRef.current) return;

      if (!res.ok) {
        setAnalyzeError(`Analysis failed (HTTP ${res.status}).`);
        return;
      }
      const data = await res.json();

      if (data.status === "signal") {
        const returned: any[] =
          Array.isArray(data.signals) && data.signals.length > 0
            ? data.signals
            : data.signal
              ? [data.signal]
              : [];

        activeSetupRef.current = returned
          .filter((sig) => Number.isFinite(sig?.entryPrice))
          .map((sig) => ({
            pair,
            direction: sig.direction,
            orderType: sig.orderType,
            entryPrice: sig.entryPrice,
            stopLossPrice: sig.stopLossPrice,
            takeProfit1Price: sig.takeProfit1Price,
            takeProfit2Price: sig.takeProfit2Price,
            takeProfit3Price: sig.takeProfit3Price,
            takeProfit4Price: sig.takeProfit4Price,
            signalLabel: sig.signalLabel,
            confidence: sig.confidence,
            zone: sig.zone,
            institutional: sig.institutional,
          }));

        setAnalysis(data);
        drawBoxesRef.current();
        fitChartToView(VISIBLE_BARS);

        if (voiceEnabled && voiceSupported && returned.length > 0) {
          const parts: string[] = [];
          for (const sig of returned) {
            parts.push(
              `${sig.signalLabel ?? sig.direction} at ${formatPrice(pair, sig.entryPrice ?? 0)}, stop loss ${formatPrice(pair, sig.stopLossPrice ?? 0)}, TP1 ${formatPrice(pair, sig.takeProfit1Price ?? 0)}, TP2 ${formatPrice(pair, sig.takeProfit2Price ?? 0)}, TP3 ${formatPrice(pair, sig.takeProfit3Price ?? 0)}.`,
            );
          }
          speakVoice(parts.join(" "), { rate: 1.05 });
        }
      } else {
        setAnalyzeError(data.message || "No setup found.");
      }
    } catch (e: any) {
      if (sequence !== analysisSequenceRef.current) return;
      if (e?.name !== "AbortError") {
        setAnalyzeError("Could not reach the analysis service.");
      }
    } finally {
      if (sequence === analysisSequenceRef.current) {
        setAnalyzing(false);
      }
    }
  }, [
    analyzing,
    loading,
    error,
    candleCount,
    selectedPair,
    timeframe,
    sniperMode,
    voiceEnabled,
    voiceSupported,
    speakVoice,
    fitChartToView,
  ]);

  const change =
    lastPrice != null && prevClose != null ? lastPrice - prevClose : null;
  const changePct =
    change != null && prevClose ? (change / prevClose) * 100 : null;
  const feedLabel =
    !online || !networkOnline
      ? "Offline"
      : tickStatus === "closed"
        ? "Closed"
        : feedFresh
          ? "Live"
          : tickStatus === "connecting"
            ? "Connecting"
            : "Stale";

  const signals: any[] =
    Array.isArray(analysis?.signals) && analysis!.signals!.length > 0
      ? analysis!.signals!
      : analysis?.signal
        ? [analysis.signal]
        : [];

  // ---- MTF trends — read from the latest analyze response (or "-" before) ----
  const firstSignalInst: any = signals[0]?.institutional ?? {};
  const mtfDetail = firstSignalInst?.mtfDetail ?? {};
  const mtfH4: string = String(mtfDetail?.h4 ?? analysis?.mtf?.h4Trend ?? "neutral").toUpperCase();
  const mtfH1: string = String(mtfDetail?.h1 ?? analysis?.mtf?.h1Trend ?? "neutral").toUpperCase();
  const mtfM15: string = String(mtfDetail?.m15 ?? analysis?.mtf?.m15Trend ?? "neutral").toUpperCase();
  const mtfM5: string = String(mtfDetail?.m5 ?? "neutral").toUpperCase();
  const mtfAlign: string | undefined = firstSignalInst?.mtfAlignment;

  const wrapperClass = isFullscreen
    ? "fixed inset-0 z-[100] flex flex-col overflow-hidden bg-card rounded-none border-0"
    : "overflow-hidden bg-card shadow-card rounded-2xl border border-border";

  const feedDotClass = error
    ? "bg-destructive"
    : tickStatus === "closed"
      ? "bg-slate-500"
      : feedFresh
        ? "bg-emerald-500"
        : "bg-warning";

  return (
    <div className={wrapperClass}>
      {/* ===== TOP BAR ===== */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface/60 px-3 py-3 shrink-0">
        <select
          value={selectedPair}
          onChange={(e) => {
            setSelectedPair(e.target.value);
            onPairChangeRef.current?.(e.target.value);
          }}
          className="h-9 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground outline-none focus:ring-2 focus:ring-primary/40"
        >
          {PAIR_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.pairs.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </optgroup>
          ))}
        </select>

        <div className="flex flex-wrap gap-1">
          {TIMEFRAMES.map((tf) => (
            <button
              key={tf}
              onClick={() => {
                setTimeframe(tf);
                onTimeframeChangeRef.current?.(tf);
              }}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                timeframe === tf
                  ? "bg-primary text-primary-foreground shadow-glow"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              {tf}
            </button>
          ))}
        </div>

        {/* ===== SNIPER MODE TOGGLE ===== */}
        <button
          onClick={() => setSniperMode((m) => (m === "scoring" ? "strict" : "scoring"))}
          title={
            sniperMode === "strict"
              ? "STRICT mode — skips conflict/single-tf alignment, non-exact SL, fallback picks, WEAK confidence. Click for SCORING."
              : "SCORING mode — always fires one signal. Click for STRICT filtering."
          }
          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold uppercase transition ${
            sniperMode === "strict"
              ? "border-emerald-500/60 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
              : "border-border bg-muted text-muted-foreground hover:text-foreground"
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              sniperMode === "strict" ? "bg-emerald-500" : "bg-slate-500"
            }`}
          />
          {sniperMode === "strict" ? "STRICT" : "SCORING"}
        </button>

        <button
          onClick={() => setIsFullscreen((v) => !v)}
          title={isFullscreen ? "Exit fullscreen (Esc)" : "Fullscreen"}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-accent"
        >
          {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          {isFullscreen ? "Exit" : "Fullscreen"}
        </button>

        {voiceSupported && (
          <button
            onClick={() => {
              setVoiceEnabled((v) => {
                const next = !v;
                if (!next) stopVoice();
                return next;
              });
            }}
            title={voiceEnabled ? "AI speech ON — click to mute" : "AI speech OFF — click to enable"}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              voiceEnabled
                ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : "border-border text-foreground hover:bg-accent"
            }`}
          >
            {voiceEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                voiceEnabled
                  ? voiceSpeaking
                    ? "bg-emerald-500 animate-pulse"
                    : "bg-emerald-500"
                  : "bg-muted-foreground"
              }`}
            />
            {voiceEnabled ? "AI ON" : "AI OFF"}
          </button>
        )}

        <div className="ml-auto flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span className={`h-2 w-2 rounded-full ${feedDotClass}`} />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {error ? "Offline" : feedLabel}
            </span>
          </div>

          <div className="text-right">
            <div className="text-sm font-bold tabular-nums text-foreground">
              {lastPrice != null ? formatPrice(selectedPair, lastPrice) : "—"}
            </div>
            <div className="flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
              {change != null &&
                (change >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />)}
              {changePct != null && (
                <span className="tabular-nums">
                  {changePct >= 0 ? "+" : ""}
                  {changePct.toFixed(3)}%
                </span>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ===== PERSISTENT MTF HEADER STRIP — ALL TIMEFRAMES ALWAYS VISIBLE ===== */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-background/40 px-3 py-2 shrink-0">
        <span className="text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
          MTF Bias:
        </span>
        {[
          { tf: "H4", trend: mtfH4 },
          { tf: "H1", trend: mtfH1 },
          { tf: "M15", trend: mtfM15 },
          { tf: "M5", trend: mtfM5 },
        ].map((row) => (
          <span
            key={row.tf}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1 text-[10px] font-bold uppercase"
            title={`${row.tf} trend: ${row.trend}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${trendDot(row.trend)}`} />
            <span className="text-muted-foreground">{row.tf}</span>
            <span style={{ color: trendColor(row.trend) }}>{row.trend}</span>
          </span>
        ))}
        {mtfAlign && (
          <span className="ml-1 rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
            Alignment: {mtfAlign}
          </span>
        )}
        {!analysis && (
          <span className="text-[10px] text-muted-foreground">
            · analyze to refresh
          </span>
        )}
      </div>

      <div className={`relative ${isFullscreen ? "flex-1 min-h-0" : ""}`}>
        <div
          ref={containerRef}
          className={`relative w-full ${isFullscreen ? "h-full" : "h-[380px] md:h-[480px]"}`}
        />
        <div ref={overlayRef} className="pointer-events-none absolute inset-0 z-10 overflow-hidden" />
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

      {/* ===== BOTTOM BAR — analysis timeframe is dynamic now, not hardcoded ===== */}
      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface/60 px-3 py-3 shrink-0">
        <button
          onClick={handleAnalyze}
          disabled={!feedFresh || analyzing || loading || !!error || candleCount === 0}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-glow transition hover:opacity-95 disabled:opacity-60"
        >
          {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
          {analyzing
            ? `Analyzing ${timeframe.toUpperCase()}…`
            : `Analyze ${timeframe.toUpperCase()} OB Setup`}
        </button>

        <span className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 py-1.5 text-[11px] font-semibold text-muted-foreground">
          Entry: {timeframe.toUpperCase()} · Trend: MTF (H4/H1/M15/M5) · Mode: {sniperMode.toUpperCase()}
        </span>

        {lastUpdate && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="h-3.5 w-3.5" />
            Updated {lastUpdate.toLocaleTimeString()}
          </span>
        )}
      </div>

      {analyzeError && !isFullscreen && (
        <div className="border-t border-destructive/30 bg-destructive/5 px-4 py-3 text-sm font-medium text-destructive shrink-0">
          {analyzeError}
        </div>
      )}

      {analysis && signals.length > 0 && !isFullscreen && (
        <div className="max-h-[600px] overflow-y-auto border-t border-border bg-background px-4 py-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                {analysis.pair} · {analysis.timeframe} · MTF VP SNIPER
              </h3>
              <p className="text-xs text-muted-foreground">
                {analysis.message || "Signal"}
              </p>
            </div>
            <button
              onClick={() => {
                activeSetupRef.current = [];
                setAnalysis(null);
                drawBoxesRef.current();
              }}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="space-y-3">
            {signals.map((sig: any, idx: number) => {
              const isLong = sig.direction === "long";
              const conf = String(sig.confidence || "MEDIUM").toUpperCase();
              const confClass =
                conf === "HIGH"
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                  : conf === "WEAK"
                    ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                    : "border-border bg-muted text-muted-foreground";
              const inst = sig.institutional || {};
              const sigMtfAlign = inst.mtfAlignment as string | undefined;
              const sigMtfDetail = inst.mtfDetail as
                | { h4?: string; h1?: string; m15?: string; m5?: string }
                | undefined;
              const htfAligned = inst.htfAligned;
              const htfCounter = inst.htfCounterTrend;
              const h1Trend = String(inst.h1Trend || "neutral").toUpperCase();
              const h4Trend = String(inst.h4Trend || "neutral").toUpperCase();
              const m15Trend = String(sigMtfDetail?.m15 || (analysis as any)?.mtf?.m15Trend || "neutral").toUpperCase();
              const m5Trend = String(sigMtfDetail?.m5 || sig.direction || "neutral").toUpperCase();
              const isStop = sig.orderType === "stop";
              const directionLock = inst.directionLock as string | undefined;
              const orderTypeRule = inst.orderTypeRule as string | undefined;
              const slBasis = inst.slBasis as string | undefined;
              const slCapped = inst.slCapped as string | undefined;
              const tp1Source = inst.tp1Source as string | undefined;
              const tp2Source = inst.tp2Source as string | undefined;
              const tp3Source = inst.tp3Source as string | undefined;
              const cb = inst.confidenceBreakdown;
              const slLevelsUsed: any[] = Array.isArray(inst.slLevelsUsed) ? inst.slLevelsUsed : [];

              return (
                <div
                  key={`${sig.setupId ?? sig.direction ?? "sig"}-${idx}`}
                  className={`rounded-xl border p-3 ${
                    isLong
                      ? "border-emerald-500/40 bg-emerald-500/5"
                      : "border-rose-500/40 bg-rose-500/5"
                  }`}
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <span
                      className={`text-sm font-extrabold ${
                        isLong
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {isLong ? "▲" : "▼"} {sig.signalLabel}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        isStop
                          ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                          : "border-sky-500/40 bg-sky-500/10 text-sky-700 dark:text-sky-300"
                      }`}
                    >
                      {isStop ? "STOP" : "LIMIT"}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${confClass}`}
                    >
                      {conf}
                    </span>
                    <span
                      className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                        htfAligned
                          ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300"
                          : htfCounter
                            ? "border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300"
                            : "border-border bg-muted text-muted-foreground"
                      }`}
                    >
                      H1: {h1Trend} {htfAligned ? "✓" : htfCounter ? "⚠" : ""}
                    </span>
                    {sigMtfAlign && (
                      <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-bold uppercase text-muted-foreground">
                        MTF: {sigMtfAlign}
                      </span>
                    )}
                  </div>

                  {/* ===== MTF STRIP — all 4 timeframes ===== */}
                  <div className="mb-2 grid grid-cols-4 gap-1.5 rounded-lg border border-border bg-background/60 px-2 py-1.5">
                    {[
                      { tf: "H4", trend: h4Trend },
                      { tf: "H1", trend: h1Trend },
                      { tf: "M15", trend: m15Trend },
                      { tf: "M5", trend: m5Trend },
                    ].map((row) => (
                      <div key={row.tf} className="flex flex-col items-center">
                        <span className="text-[9px] font-semibold uppercase text-muted-foreground">{row.tf}</span>
                        <span
                          className="text-[11px] font-bold uppercase"
                          style={{ color: trendColor(row.trend) }}
                        >
                          {row.trend}
                        </span>
                      </div>
                    ))}
                  </div>

                  {directionLock && (
                    <div className="mb-2 text-[10px] font-semibold text-muted-foreground">
                      {directionLock}
                      {orderTypeRule ? ` · ${orderTypeRule}` : ""}
                    </div>
                  )}

                  <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">Entry</div>
                      <div className="text-sm font-bold tabular-nums">
                        {formatPrice(analysis.pair, sig.entryPrice)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">Stop Loss</div>
                      <div className="text-sm font-bold tabular-nums text-rose-600">
                        {formatPrice(analysis.pair, sig.stopLossPrice)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">TP1 (1.5R)</div>
                      <div className="text-sm font-bold tabular-nums text-emerald-600">
                        {formatPrice(analysis.pair, sig.takeProfit1Price)}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">TP2 (2R)</div>
                      <div className="text-sm font-bold tabular-nums text-emerald-500">
                        {sig.takeProfit2Price != null
                          ? formatPrice(analysis.pair, sig.takeProfit2Price)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">TP3 (3R)</div>
                      <div className="text-sm font-bold tabular-nums text-emerald-400">
                        {sig.takeProfit3Price != null
                          ? formatPrice(analysis.pair, sig.takeProfit3Price)
                          : "—"}
                      </div>
                    </div>
                    <div className="rounded-lg border border-border bg-background px-3 py-2">
                      <div className="text-[10px] font-semibold uppercase text-muted-foreground">R:R</div>
                      <div className="text-sm font-bold tabular-nums text-foreground">
                        {Array.isArray(sig.riskReward) && sig.riskReward.length > 0
                          ? `${sig.riskReward[0]} / ${sig.riskReward[1]} / ${sig.riskReward[2]}`
                          : "—"}
                      </div>
                    </div>
                  </div>

                  <div className="mt-2 grid grid-cols-1 gap-1 text-[10px] text-muted-foreground">
                    {slBasis && (
                      <div>
                        <span className="font-semibold">SL basis:</span> {slBasis}
                        {slCapped && slCapped !== "exact" ? ` · ${slCapped}` : ""}
                      </div>
                    )}
                    {tp1Source && (
                      <div>
                        <span className="font-semibold">TP1:</span> {tp1Source}
                      </div>
                    )}
                    {tp2Source && (
                      <div>
                        <span className="font-semibold">TP2:</span> {tp2Source}
                      </div>
                    )}
                    {tp3Source && (
                      <div>
                        <span className="font-semibold">TP3:</span> {tp3Source}
                      </div>
                    )}
                  </div>

                  {cb && Array.isArray(cb.adjustments) && cb.adjustments.length > 0 && (
                    <div className="mt-2">
                      <button
                        onClick={() => setShowChecks((v) => !v)}
                        className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-muted-foreground hover:text-foreground"
                      >
                        {showChecks ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        Confidence breakdown ({cb.start} → {cb.final})
                      </button>
                      {showChecks && (
                        <ul className="mt-1 space-y-0.5 text-[10px] text-muted-foreground">
                          {cb.adjustments.map((a: any, i: number) => (
                            <li key={i} className="truncate" title={a.reason}>
                              · {a.label} {a.delta > 0 ? "+" : ""}{a.delta} — {a.reason}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {slLevelsUsed.length > 0 && (
                    <div className="mt-2">
                      <button
                        onClick={() => setShowChecks((v) => !v)}
                        className="inline-flex items-center gap-1 text-[10px] font-bold uppercase text-muted-foreground hover:text-foreground"
                      >
                        {showChecks ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
                        SL invalidation levels ({slLevelsUsed.filter((l: any) => l.used).length} chosen)
                      </button>
                      {showChecks && (
                        <ul className="mt-1 space-y-0.5 text-[10px] text-muted-foreground">
                          {slLevelsUsed.map((l: any, i: number) => (
                            <li key={i} className={l.used ? "font-semibold text-foreground" : ""}>
                              · {l.label} @ {formatPrice(analysis.pair, l.price)}{l.used ? " ← used" : ""} — {l.reason}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {sig.notes && sig.notes.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                      {sig.notes.map((note: string, i: number) => (
                        <li key={i} className="truncate" title={note}>
                          · {note}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}