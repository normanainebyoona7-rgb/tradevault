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
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";

const TIMEFRAMES = ["5m", "15m", "1H", "4H", "1D"];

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

interface ChartSetup {
  pair: string;
  direction: "long" | "short";
  zone?: { top: number; bottom: number; formedAt: number; type?: string };
  entryPrice: number;
  stopLossPrice: number;
  takeProfit1Price: number;
  takeProfit2Price?: number | null;
  takeProfit3Price?: number | null;
  takeProfit4Price?: number | null;
  fibonacci?: any;
  institutional?: any;
  notes?: string[];
  orderType?: string;
  signalLabel?: string;
  confidence?: string;
  confidenceScore?: number;
  simulatedOnly?: boolean;
}

interface AnalysisResult {
  status?: string;
  message?: string;
  analysis?: string;
  signal?: any;
  signals?: any[];
  mtf?: any;
  pair: string;
  timeframe: string;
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
  const activeSetupRef = useRef<ChartSetup[]>([]);

  const onDataLoadedRef = useRef(onDataLoaded);
  onDataLoadedRef.current = onDataLoaded;

  const onPairChangeRef = useRef(onPairChange);
  onPairChangeRef.current = onPairChange;

  const onTimeframeChangeRef = useRef(onTimeframeChange);
  onTimeframeChangeRef.current = onTimeframeChange;

  const [selectedPair, setSelectedPair] = useState(initialPair || "EUR/USD");
  const [timeframe, setTimeframe] = useState(initialTimeframe || "15m");

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [candleCount, setCandleCount] = useState(0);

  const [lastPrice, setLastPrice] = useState<number | null>(null);
  const [prevClose, setPrevClose] = useState<number | null>(null);

  const [tickSource, setTickSource] = useState("connecting");
  const [tickStatus, setTickStatus] = useState<
    "connecting" | "live" | "stale" | "offline"
  >("connecting");

  const [lastTickAt, setLastTickAt] = useState<Date | null>(null);
  const [networkOnline, setNetworkOnline] = useState(true);
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<AnalysisResult | null>(null);

  const [analyzeError, setAnalyzeError] = useState<string | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);

  const [layers, setLayers] = useState({
    zones: true,
    fvg: false,
    orderBlocks: false,
    sweeps: false,
    smcZones: false,
    liquidityPools: false,
    structure: false,
    volumeProfile: false,
    premiumDiscount: false,
    pivots: false,
    sessions: false,
  });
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

  // Body scroll lock + ESC to exit fullscreen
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

  // Auto-fit the chart to the last N candles and auto-scale the price axis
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
    const L = layersRef.current;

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
    const pickTagY = (yCenter: number, minGap = 14): number => {
      let y = yCenter - 9;
      let tries = 0;
      while (tries < 12) {
        const conflict = placedTags.some((py) => Math.abs(py - y) < minGap);
        if (!conflict) break;
        y += minGap;
        tries++;
      }
      y = Math.max(2, Math.min(chartHeight - 16, y));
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

    const drawPositionBox = (
      priceA: number | null | undefined,
      priceB: number | null | undefined,
      left: number,
      width: number,
      fill: string,
      border: string,
    ) => {
      if (priceA == null || priceB == null) return;
      if (!Number.isFinite(priceA) || !Number.isFinite(priceB)) return;
      const yARaw = series.priceToCoordinate(priceA);
      const yBRaw = series.priceToCoordinate(priceB);
      if (yARaw == null || yBRaw == null) return;
      const yA = yARaw as unknown as number;
      const yB = yBRaw as unknown as number;

      const box = document.createElement("div");
      box.style.position = "absolute";
      box.style.left = `${left}px`;
      box.style.top = `${Math.min(yA, yB)}px`;
      box.style.width = `${width}px`;
      box.style.height = `${Math.max(2, Math.abs(yB - yA))}px`;
      box.style.background = fill;
      box.style.border = `1.5px solid ${border}`;
      box.style.borderRadius = "2px";
      box.style.pointerEvents = "none";
      host.appendChild(box);
    };

    if (L.zones && ov?.sdZones?.length) {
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

    if (L.fvg && ov?.fvgs?.length) {
      for (const f of ov.fvgs as any[]) {
        const top = Math.max(f.top ?? f.high ?? 0, f.bottom ?? f.low ?? 0);
        const bottom = Math.min(f.top ?? f.high ?? 0, f.bottom ?? f.low ?? 0);
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top === bottom)
          continue;
        const bull = (f.direction ?? f.type ?? "bullish") === "bullish";
        drawBox(
          top,
          bottom,
          0,
          right,
          bull ? "rgba(34,197,94,0.10)" : "rgba(239,68,68,0.10)",
          bull ? "#16a34a" : "#dc2626",
          { dashed: false, label: `FVG ${bull ? "Bull" : "Bear"}` },
        );
      }
    }

    if (L.orderBlocks && ov?.orderBlocks?.length) {
      for (const o of ov.orderBlocks as any[]) {
        const top = Math.max(o.top ?? o.high ?? 0, o.bottom ?? o.low ?? 0);
        const bottom = Math.min(o.top ?? o.high ?? 0, o.bottom ?? o.low ?? 0);
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top === bottom)
          continue;
        const bull = (o.direction ?? o.type ?? "bullish") === "bullish";
        drawBox(
          top,
          bottom,
          0,
          right,
          bull ? "rgba(59,130,246,0.10)" : "rgba(249,115,22,0.10)",
          bull ? "#2563eb" : "#ea580c",
          { dashed: false, label: `OB ${bull ? "Bull" : "Bear"}` },
        );
      }
    }

    // ===== SIGNAL POSITION VISUAL (LONG + SHORT) =====
    for (const setup of activeSetupRef.current) {
      if (!Number.isFinite(setup.entryPrice)) continue;
      const isLong = setup.direction === "long";

      if (
        setup.zone &&
        Number.isFinite(setup.zone.top) &&
        Number.isFinite(setup.zone.bottom)
      ) {
        drawBox(
          setup.zone.top,
          setup.zone.bottom,
          0,
          right,
          isLong ? "rgba(16,185,129,0.12)" : "rgba(244,63,94,0.12)",
          isLong ? "#059669" : "#e11d48",
          { dashed: true, label: `POI ${isLong ? "Demand" : "Supply"}` },
        );
      }

      const entryP = setup.entryPrice;
      const slP = setup.stopLossPrice;
      const tp1 = setup.takeProfit1Price;
      const tp2 = setup.takeProfit2Price;
      const tp3 = setup.takeProfit3Price;
      const tp4 = setup.takeProfit4Price ?? tp3 ?? tp2 ?? tp1;

      if (Number.isFinite(entryP) && Number.isFinite(slP)) {
        const boxLeft = Math.max(0, right * 0.55);
        const boxWidth = Math.max(90, right * 0.42);

        // RISK zone (Entry → SL) — red
        drawPositionBox(
          entryP,
          slP,
          boxLeft,
          boxWidth,
          "rgba(244,63,94,0.18)",
          "#f43f5e",
        );

        // PROFIT zone (Entry → TP4) — cyan, spans the full range
        drawPositionBox(
          entryP,
          tp4,
          boxLeft,
          boxWidth,
          "rgba(56,189,248,0.14)",
          "#0ea5e9",
        );

        // Entry line
        drawHorizontalLine(
          entryP,
          setup.signalLabel ?? (isLong ? "BUY LIMIT" : "SELL LIMIT"),
          isLong ? "#0ea5e9" : "#f43f5e",
          false,
          2.5,
          boxLeft,
          boxWidth,
          "left",
          true,
        );

        if (tp1 != null) {
          drawHorizontalLine(
            tp1,
            "TP1",
            "#0d9488",
            true,
            1.5,
            boxLeft,
            boxWidth,
            "left",
            true,
          );
        }
        if (tp2 != null) {
          drawHorizontalLine(
            tp2,
            "TP2",
            "#10b981",
            true,
            1.5,
            boxLeft,
            boxWidth,
            "left",
            true,
          );
        }
        if (tp3 != null) {
          drawHorizontalLine(
            tp3,
            "TP3",
            "#22c55e",
            true,
            1.5,
            boxLeft,
            boxWidth,
            "left",
            true,
          );
        }
        if (tp4 != null) {
          drawHorizontalLine(
            tp4,
            "TP4",
            "#16a34a",
            true,
            1,
            boxLeft,
            boxWidth,
            "left",
            true,
          );
        }

        drawHorizontalLine(
          slP,
          "SL",
          "#dc2626",
          true,
          1.5,
          boxLeft,
          boxWidth,
          "left",
          true,
        );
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

    // Re-apply palette whenever the <html> class list changes (dark mode toggle)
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

  // Resize chart when fullscreen toggles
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
    drawBoxesRef.current();
  }, [layers]);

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
        body: JSON.stringify({ pair, timeframe: tf }),
      });

      if (sequence !== analysisSequenceRef.current) return;

      if (!res.ok) {
        setAnalyzeError(`Analysis failed (HTTP ${res.status}).`);
        return;
      }
      const data = await res.json();

      if (data.status === "signal") {
        const sig = data.signal;
        activeSetupRef.current = sig?.entryPrice
          ? [
              {
                pair,
                direction: sig.direction,
                entryPrice: sig.entryPrice,
                stopLossPrice: sig.stopLossPrice,
                takeProfit1Price: sig.takeProfit1Price,
                takeProfit2Price: sig.takeProfit2Price,
                takeProfit3Price: sig.takeProfit3Price,
                takeProfit4Price: sig.takeProfit4Price,
                signalLabel: sig.signalLabel,
                zone: sig.zone,
                fibonacci: sig.fibonacci,
                institutional: sig.institutional,
              },
            ]
          : [];
        setAnalysis(data);
        drawBoxesRef.current();
        fitChartToView(VISIBLE_BARS);

        if (voiceEnabled && voiceSupported) {
          const dir = sig?.direction === "short" ? "short" : "long";
          speakVoice(
            `${sig?.signalLabel ?? dir} at ${formatPrice(pair, sig?.entryPrice ?? 0)}. Stop loss ${formatPrice(pair, sig?.stopLossPrice ?? 0)}. TP1 ${formatPrice(pair, sig?.takeProfit1Price ?? 0)}, TP2 ${formatPrice(pair, sig?.takeProfit2Price ?? 0)}, TP3 ${formatPrice(pair, sig?.takeProfit3Price ?? 0)}, TP4 ${formatPrice(pair, sig?.takeProfit4Price ?? 0)}.`,
            { rate: 1.05 },
          );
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
      : feedFresh
        ? "Live"
        : tickStatus === "connecting"
          ? "Connecting"
          : "Stale";

  const s = analysis?.signal;
  const isLong = s?.direction === "long";

  const wrapperClass = isFullscreen
    ? "fixed inset-0 z-[100] flex flex-col overflow-hidden bg-card rounded-none border-0"
    : "overflow-hidden bg-card shadow-card rounded-2xl border border-border";

  return (
    <div className={wrapperClass}>
      {/* Header toolbar */}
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

        {/* FULLSCREEN TOGGLE */}
        <button
          onClick={() => setIsFullscreen((v) => !v)}
          title={isFullscreen ? "Exit fullscreen (Esc)" : "Fullscreen"}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-accent"
        >
          {isFullscreen ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
          {isFullscreen ? "Exit" : "Fullscreen"}
        </button>

        {/* AI SPEAK TOGGLE */}
        {voiceSupported && (
          <button
            onClick={() => {
              setVoiceEnabled((v) => {
                const next = !v;
                if (!next) stopVoice();
                return next;
              });
            }}
            title={
              voiceEnabled
                ? "AI speech ON — click to mute"
                : "AI speech OFF — click to enable"
            }
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
              voiceEnabled
                ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : "border-border text-foreground hover:bg-accent"
            }`}
          >
            {voiceEnabled ? (
              <Volume2 className="h-3.5 w-3.5" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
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
            <span
              className={`h-2 w-2 rounded-full ${
                error
                  ? "bg-destructive"
                  : feedFresh
                    ? "bg-emerald-500"
                    : "bg-warning"
              }`}
            />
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
                (change >= 0 ? (
                  <TrendingUp className="h-3 w-3" />
                ) : (
                  <TrendingDown className="h-3 w-3" />
                ))}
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

      {/* Chart area */}
      <div className={`relative ${isFullscreen ? "flex-1 min-h-0" : ""}`}>
        <div
          ref={containerRef}
          className={`relative w-full ${
            isFullscreen ? "h-full" : "h-[380px] md:h-[480px]"
          }`}
        />
        <div
          ref={overlayRef}
          className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
        />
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

      {/* Bottom toolbar */}
      <div className="flex flex-wrap items-center gap-2 border-t border-border bg-surface/60 px-3 py-3 shrink-0">
        <button
          onClick={handleAnalyze}
          disabled={
            !feedFresh || analyzing || loading || !!error || candleCount === 0
          }
          className="inline-flex items-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-glow transition hover:opacity-95 disabled:opacity-60"
        >
          {analyzing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ScanSearch className="h-4 w-4" />
          )}
          {analyzing ? "Analyzing PA+SMC…" : "Analyze APA Setup"}
        </button>

        <div className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-border bg-background px-2 py-1.5 text-[11px] font-semibold text-foreground">
          {(
            [
              ["zones", "Zones"],
              ["fvg", "FVG"],
              ["orderBlocks", "OB"],
              ["sweeps", "Sweeps"],
              ["smcZones", "SMC"],
              ["liquidityPools", "Pools"],
              ["structure", "BOS/CHoCH"],
              ["volumeProfile", "VP"],
              ["premiumDiscount", "P/D"],
              ["pivots", "Pivots"],
              ["sessions", "Sessions"],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() =>
                setLayers((prev) => ({ ...prev, [key]: !prev[key] }))
              }
              className={`rounded px-1.5 py-0.5 transition ${
                layers[key]
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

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

      {/* Analysis Card — LONG + SHORT */}
      {analysis && s && !isFullscreen && (
        <div className="max-h-[500px] overflow-y-auto border-t border-border bg-background px-4 py-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                {analysis.pair} · {analysis.timeframe} · PA + SMC + Fib
              </h3>
              <p className="text-xs text-muted-foreground">
                {s.signalLabel || analysis.message || "No setup"}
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

          <div
            className={`rounded-xl border p-3 ${
              isLong
                ? "border-emerald-500/40 bg-emerald-500/5"
                : "border-rose-500/40 bg-rose-500/5"
            }`}
          >
            <div className="mb-2 flex items-center justify-between gap-2">
              <span
                className={`text-sm font-extrabold ${
                  isLong
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
                }`}
              >
                {isLong ? "▲ LONG" : "▼ SHORT"} · {s.signalLabel}
              </span>
              <span className="rounded-full border border-border bg-muted px-2 py-0.5 text-[10px] font-bold uppercase">
                {s.confidence || "MEDIUM"}
              </span>
            </div>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  Entry
                </div>
                <div className="text-sm font-bold tabular-nums">
                  {formatPrice(analysis.pair, s.entryPrice)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  Stop Loss
                </div>
                <div className="text-sm font-bold tabular-nums text-rose-600">
                  {formatPrice(analysis.pair, s.stopLossPrice)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  TP1 · 1.272 Fib
                </div>
                <div className="text-sm font-bold tabular-nums text-emerald-600">
                  {formatPrice(analysis.pair, s.takeProfit1Price)}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  TP2 · 1.618 Fib
                </div>
                <div className="text-sm font-bold tabular-nums text-emerald-600">
                  {s.takeProfit2Price != null
                    ? formatPrice(analysis.pair, s.takeProfit2Price)
                    : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  TP3 · 2.618 Fib
                </div>
                <div className="text-sm font-bold tabular-nums text-cyan-600">
                  {s.takeProfit3Price != null
                    ? formatPrice(analysis.pair, s.takeProfit3Price)
                    : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  TP4 · 4.236 Fib
                </div>
                <div className="text-sm font-bold tabular-nums text-purple-600">
                  {s.takeProfit4Price != null
                    ? formatPrice(analysis.pair, s.takeProfit4Price)
                    : "—"}
                </div>
              </div>
              <div className="rounded-lg border border-border bg-background px-3 py-2">
                <div className="text-[10px] font-semibold uppercase text-muted-foreground">
                  Risk
                </div>
                <div className="text-sm font-bold tabular-nums">
                  {s.riskPips} pips
                </div>
              </div>
            </div>

            {s.notes && s.notes.length > 0 && (
              <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                {s.notes.map((note: string, i: number) => (
                  <li key={i} className="truncate" title={note}>
                    · {note}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </div>
  );
}