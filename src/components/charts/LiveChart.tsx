
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  createChart,
  ColorType,
  CrosshairMode,
  LineStyle,
  type IChartApi,
  type UTCTimestamp,
} from "lightweight-charts";
import {
  Activity,
  Camera,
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
import { buildFibonacciStudyFromCandles } from "@/lib/fibonacci-study";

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

export type ViewerRole = "admin" | "vvip" | "vip" | "free";

interface HorizontalLevel {
  price: number;
  kind: "high" | "low";
  index: number;
  time: number;
  touches: number;
  confirmed: boolean;
  strength: "weak" | "moderate" | "strong";
}

interface ApaEvent {
  type: string;
  index: number;
  time: number;
  price: number;
  description: string;
}

interface FibonacciStudy {
  anchorA: number;
  anchorB: number;
  anchorC: number;
  direction: "bullish" | "bearish";
  levels: {
    ratio: number;
    label: string;
    price: number;
  }[];
}

interface ApaReport {
  pair: string;
  timeframe: string;
  timestamp: number;
  currentPrice: number;
  regime: "uptrend" | "downtrend" | "consolidation";
  bias: "bullish" | "bearish" | "neutral";
  structure: {
    d1: string;
    h4: string;
    h1: string;
    m15: string;
  };
  horizontalLevels: HorizontalLevel[];
  nearestSupport: HorizontalLevel | null;
  nearestResistance: HorizontalLevel | null;
  events: ApaEvent[];
  pattern: "ACCUMULATION" | "MANIPULATION" | "DISTRIBUTION" | "UNCONFIRMED";
  fibonacci: FibonacciStudy | null;
  evidence: {
    bullish: number;
    bearish: number;
    neutral: number;
    total: number;
  };
  confidence: "LOW" | "MEDIUM" | "HIGH";
  summary: string[];
  observations: string[];
  dataQuality: {
    sufficientCandles: boolean;
    confirmedSwings: number;
    completeStructure: boolean;
    validPrice: boolean;
  };
}

interface AnalysisResult {
  status: string;
  message?: string;
  analysis: ApaReport;
  pair: string;
  timeframe: string;
  currentPrice?: number;
  marketOverview?: {
    bias: string;
    regime: string;
    confidence: string;
    pattern: string;
  };
  marketStructure?: ApaReport["structure"];
  keyLevels?: {
    support: HorizontalLevel | null;
    resistance: HorizontalLevel | null;
    all: HorizontalLevel[];
  };
  liquidity?: {
    sweeps: ApaEvent[];
  };
  structureEvents?: ApaEvent[];
  fibonacci?: FibonacciStudy | null;
  evidence?: ApaReport["evidence"];
  observations?: string[];
  dataQuality?: ApaReport["dataQuality"];
  mtf?: any;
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

function formatTime(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "—";

  return new Date(value * 1000).toLocaleString();
}

function strengthClass(strength: string): string {
  if (strength === "strong") {
    return "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400";
  }

  if (strength === "moderate") {
    return "bg-amber-500/10 text-amber-600 dark:text-amber-400";
  }

  return "bg-muted text-muted-foreground";
}

function trendClass(trend: string): string {
  if (trend === "bullish") {
    return "text-emerald-600 dark:text-emerald-400";
  }

  if (trend === "bearish") {
    return "text-rose-600 dark:text-rose-400";
  }

  return "text-muted-foreground";
}

function eventLabel(type: string): string {
  const labels: Record<string, string> = {
    LIQUIDITY_SWEEP_HIGH: "High-side liquidity sweep",
    LIQUIDITY_SWEEP_LOW: "Low-side liquidity sweep",
    BULLISH_BOS: "Bullish structure break",
    BEARISH_BOS: "Bearish structure break",
    RETEST: "Historical retest",
    ACCUMULATION: "Accumulation",
    MANIPULATION: "Manipulation",
    DISTRIBUTION: "Distribution",
  };

  return labels[type] ?? type.replaceAll("_", " ");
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
  const candleSeriesRef = useRef<any>(null);

  const candlesRef = useRef<Candle[]>([]);
  const candlesReadyRef = useRef(false);
  const overlaysRef = useRef<Overlays | null>(null);

  const voiceEnabledRef = useRef(false);
  const autoAnalyzeOnCloseRef = useRef(false);

  const onDataLoadedRef = useRef(onDataLoaded);
  onDataLoadedRef.current = onDataLoaded;

  const onPairChangeRef = useRef(onPairChange);
  onPairChangeRef.current = onPairChange;

  const onTimeframeChangeRef = useRef(onTimeframeChange);
  onTimeframeChangeRef.current = onTimeframeChange;

  const [selectedPair, setSelectedPair] = useState(initialPair || "EUR/USD");
  const [timeframe, setTimeframe] = useState(initialTimeframe || "5m");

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
  const [actionError, setActionError] = useState<string | null>(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [voiceEnabled, setVoiceEnabled] = useState(false);

  const {
    supported: voiceSupported,
    speak: speakVoice,
    stop: stopVoice,
    speaking: voiceSpeaking,
    gender: voiceGender,
    setGender: setVoiceGender,
  } = useSpeechSynthesis("female");

  useEffect(() => {
    voiceEnabledRef.current = voiceEnabled;
    autoAnalyzeOnCloseRef.current = voiceEnabled;
  }, [voiceEnabled]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleOrientationChange = async () => {
      try {
        if (isFullscreen) {
          if (screen.orientation && (screen.orientation as any).lock) {
            await (screen.orientation as any).lock("landscape");
          }
        } else if (
          screen.orientation &&
          (screen.orientation as any).unlock
        ) {
          (screen.orientation as any).unlock();
        }
      } catch {
        // Orientation locking is optional.
      }
    };

    handleOrientationChange();
  }, [isFullscreen]);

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

  const clearChartVisuals = useCallback(() => {
    try {
      candleSeriesRef.current?.setMarkers([]);
    } catch {
      // Ignore marker cleanup errors.
    }

    if (overlayRef.current) {
      overlayRef.current.innerHTML = "";
    }
  }, []);

  const drawBoxes = useCallback(() => {
    const host = overlayRef.current;
    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const candles = candlesRef.current;

    if (!host) return;

    host.innerHTML = "";

    if (!chart || !series || !candlesReadyRef.current || !candles.length) {
      return;
    }

    const timeScale = chart.timeScale();
    const right = timeScale.width();
    const theme = palette();

    const drawHorizontalLine = (
      price: number | null | undefined,
      label: string,
      color: string,
      dashed = true,
    ) => {
      if (price == null || !Number.isFinite(price)) return;

      const yRaw = series.priceToCoordinate(price);

      if (yRaw == null) return;

      const line = document.createElement("div");

      line.style.position = "absolute";
      line.style.left = "0";
      line.style.width = `${right}px`;
      line.style.top = `${yRaw}px`;
      line.style.height = "0";
      line.style.borderTop = `1px ${dashed ? "dashed" : "solid"} ${color}`;
      line.style.pointerEvents = "none";
      line.style.opacity = "0.85";

      host.appendChild(line);

      const tag = document.createElement("span");

      tag.textContent = `${label} ${formatPrice(selectedPair, price)}`;
      tag.style.position = "absolute";
      tag.style.right = "6px";
      tag.style.top = `${Number(yRaw) - 9}px`;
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

    // Historical Fibonacci study only.
    const fibStudy = buildFibonacciStudyFromCandles(candles, 2, 5);

    if (fibStudy) {
      const fibColors = {
        reference: "#64748b",
        half: "#0d9488",
        one: "#2563eb",
        two: "#9333ea",
        anchor: "#334155",
      };

      for (const level of fibStudy.levels) {
        let color = fibColors.reference;

        if (level.ratio === 0.5) color = fibColors.half;
        if (level.ratio === 1) color = fibColors.one;
        if (level.ratio === 2) color = fibColors.two;

        drawHorizontalLine(
          level.price,
          `FIB ${level.ratio.toFixed(1)}`,
          color,
          level.ratio !== 0,
        );
      }

      const anchors = [
        { name: "A", point: fibStudy.anchorPoints.A },
        { name: "B", point: fibStudy.anchorPoints.B },
        { name: "C", point: fibStudy.anchorPoints.C },
      ];

      for (const anchor of anchors) {
        const x = timeScale.timeToCoordinate(
          anchor.point.time as UTCTimestamp,
        );

        const y = series.priceToCoordinate(anchor.point.price);

        if (x == null || y == null) continue;

        const marker = document.createElement("span");

        marker.textContent = `FIB ${anchor.name}`;
        marker.style.position = "absolute";
        marker.style.left = `${Number(x)}px`;
        marker.style.top = `${Number(y) - 20}px`;
        marker.style.transform = "translateX(-50%)";
        marker.style.padding = "2px 5px";
        marker.style.borderRadius = "4px";
        marker.style.background = fibColors.anchor;
        marker.style.color = "#ffffff";
        marker.style.fontSize = "9px";
        marker.style.fontWeight = "900";
        marker.style.whiteSpace = "nowrap";
        marker.style.pointerEvents = "none";
        marker.style.zIndex = "5";

        host.appendChild(marker);
      }
    }
  }, [selectedPair]);

  useEffect(() => {
    if (!containerRef.current) return;

    const theme = palette();

    const chart = createChart(containerRef.current, {
      layout: {
        background: {
          type: ColorType.Solid,
          color: theme.bg,
        },
        textColor: theme.text,
        fontFamily:
          "var(--font-inter), ui-sans-serif, system-ui, sans-serif",
      },
      grid: {
        vertLines: { color: theme.grid },
        horzLines: { color: theme.grid },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
      },
      width: containerRef.current.clientWidth,
      height: containerRef.current.clientHeight || 480,
      timeScale: {
        timeVisible: true,
        secondsVisible: false,
        borderColor: theme.border,
      },
      rightPriceScale: {
        borderColor: theme.border,
      },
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
      drawBoxes();
    });

    chartRef.current = chart;
    candleSeriesRef.current = candleSeries;

    const resizeObserver = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({
          width: containerRef.current.clientWidth,
          height: containerRef.current.clientHeight,
        });
      }

      drawBoxes();
    });

    resizeObserver.observe(containerRef.current);

    const themeObserver = new MutationObserver(() => {
      const next = palette();

      chart.applyOptions({
        layout: {
          background: {
            type: ColorType.Solid,
            color: next.bg,
          },
          textColor: next.text,
        },
        grid: {
          vertLines: { color: next.grid },
          horzLines: { color: next.grid },
        },
        rightPriceScale: {
          borderColor: next.border,
        },
        timeScale: {
          borderColor: next.border,
        },
      } as any);

      drawBoxes();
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
    };
  }, [drawBoxes]);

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

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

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
          chartRef.current?.timeScale().fitContent();
        }

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (cancelled) return;

            candlesReadyRef.current = true;
            drawBoxes();

            lastOverlayAtRef.current = Date.now();

            setLastPrice(candles[candles.length - 1].close);

            setPrevClose(
              candles.length > 1
                ? candles[candles.length - 2].close
                : null,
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
  }, [
    selectedPair,
    timeframe,
    drawBoxes,
    clearChartVisuals,
  ]);

  const runAnalyze = useCallback(
    async (silent: boolean) => {
      if (analyzing || loading || error || candleCount === 0) return;
      if (!silent && !feedFresh) return;

      analysisControllerRef.current?.abort();

      const controller = new AbortController();
      const sequence = ++analysisSequenceRef.current;

      analysisControllerRef.current = controller;

      const pair = selectedPair;
      const tf = timeframe;

      const timeout = setTimeout(
        () => controller.abort(),
        45000,
      );

      if (!silent) {
        setAnalyzing(true);
      }

      setAnalyzeError(null);

      try {
        const res = await fetch("/api/analyze-chart", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          signal: controller.signal,
          body: JSON.stringify({
            pair,
            timeframe: tf,
            autoSave: silent,
          }),
        });

        const responseText = await res.text();

        const data = responseText
          ? (() => {
              try {
                return JSON.parse(responseText);
              } catch {
                return null;
              }
            })()
          : null;

        if (sequence !== analysisSequenceRef.current) return;

        if (!res.ok) {
          if (!silent) {
            setAnalyzeError(
              data?.message ||
                data?.error ||
                `Analysis failed (HTTP ${res.status}).`,
            );
          }

          return;
        }

        if (!data) {
          if (!silent) {
            setAnalyzeError(
              "The analysis service returned an invalid response.",
            );
          }

          return;
        }

        // The APA endpoint returns a historical analysis object.
        if (
          data.status !== "analysis" ||
          !data.analysis ||
          typeof data.analysis !== "object"
        ) {
          if (!silent) {
            setAnalyzeError(
              data.message ||
                "The APA service did not return a valid historical analysis report.",
            );
          }

          return;
        }

        if (sequence !== analysisSequenceRef.current) return;

        const report: ApaReport = data.analysis;

        if (!silent) {
          setAnalysis({
            ...data,
            status: "analysis",
            analysis: report,
            pair,
            timeframe: tf,
          });

          setAnalyzeError(null);
        }

        // Speak a summary of the historical study, never an order proposal.
        if (voiceEnabledRef.current && voiceSupported) {
          const narration = [
            `Historical APA study for ${pair} on ${tf}.`,
            `Market bias is ${report.bias}.`,
            `Market regime is ${report.regime}.`,
            `APA classification is ${report.pattern}.`,
            `Evidence confidence is ${report.confidence}.`,
            `There are ${report.horizontalLevels?.length ?? 0} historical horizontal levels.`,
            `There are ${report.events?.length ?? 0} historical market structure events.`,
          ].join(" ");

          speakVoice(narration, { rate: 1.05 });
        }
      } catch (e: any) {
        if (sequence !== analysisSequenceRef.current) return;

        if (!silent) {
          setAnalyzeError(
            e?.name === "AbortError"
              ? "Analysis timed out. Please try again."
              : "Could not reach the analysis service.",
          );
        }
      } finally {
        clearTimeout(timeout);

        if (sequence === analysisSequenceRef.current) {
          analysisControllerRef.current = null;

          if (!silent) {
            setAnalyzing(false);
          }
        }
      }
    },
    [
      analyzing,
      loading,
      error,
      candleCount,
      feedFresh,
      selectedPair,
      timeframe,
      voiceSupported,
      speakVoice,
    ],
  );

  const handleAnalyze = useCallback(() => {
    runAnalyze(false);
  }, [runAnalyze]);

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

      if (
        last.close > 0 &&
        Math.abs(price - last.close) / last.close > 0.02
      ) {
        setTickStatus("stale");
        return false;
      }

      const bucket = TF_SECONDS[timeframe] ?? 3600;
      const now = Math.floor(Date.now() / 1000);
      const barTime = Math.floor(now / bucket) * bucket;
      const lastBucket = Math.floor(last.time / bucket) * bucket;

      if (lastBucket > barTime || now - last.time >= bucket * 3) {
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

        if (candles.length > 400) {
          candles.shift();
        }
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

      if (
        startedNewBar ||
        nowMs - lastOverlayAtRef.current >= 1000
      ) {
        overlaysRef.current = computeOverlays(selectedPair, candles);
        lastOverlayAtRef.current = nowMs;
        drawBoxes();
      }

      setLastPrice(price);

      setPrevClose(
        candles.length > 1
          ? candles[candles.length - 2].close
          : bar.open,
      );

      setTickSource(source);
      setTickStatus("live");
      setLastTickAt(new Date(nowMs));
      setLastUpdate(new Date(nowMs));
      setCandleCount(candles.length);

      if (startedNewBar && autoAnalyzeOnCloseRef.current) {
        setTimeout(() => {
          runAnalyze(true);
        }, 1500);
      }

      return true;
    },
    [
      selectedPair,
      timeframe,
      drawBoxes,
      runAnalyze,
    ],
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
      const timeout = setTimeout(
        () => controller.abort(),
        7000,
      );

      try {
        const res = await fetch(
          `/api/tick?pair=${encodeURIComponent(selectedPair)}`,
          {
            cache: "no-store",
            signal: controller.signal,
          },
        );

        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }

        const json = await res.json();

        if (stopped || json?.pair !== selectedPair) return;

        const price = Number(json.price);
        const fetchedAge = Date.now() - Number(json.fetchedAt);

        const sourceAge =
          json.time != null
            ? Date.now() - Number(json.time) * 1000
            : 0;

        const maxSourceAge =
          json.source === "yahoo" ? 120000 : 15000;

        if (
          !Number.isFinite(price) ||
          price <= 0 ||
          !Number.isFinite(fetchedAge) ||
          fetchedAge > 12000 ||
          sourceAge > maxSourceAge
        ) {
          setTickStatus("stale");
          return;
        }

        applyTick(price, json.source ?? "—");
      } catch {
        if (!stopped) {
          setTickStatus("stale");
        }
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

  const captureCanvas = useCallback((): HTMLCanvasElement | null => {
    const chart = chartRef.current;

    if (!chart) return null;

    const main = chart.takeScreenshot();
    const canvas = document.createElement("canvas");

    canvas.width = main.width;
    canvas.height = main.height;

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

        for (const el of Array.from(overlayHost.children)) {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);

          const x = (rect.left - hostRect.left) * scaleX;
          const y = (rect.top - hostRect.top) * scaleY;
          const width = rect.width * scaleX;
          const height = rect.height * scaleY;

          if (el.tagName === "DIV" || el.tagName === "SPAN") {
            if (
              style.backgroundColor &&
              style.backgroundColor !== "rgba(0, 0, 0, 0)"
            ) {
              ctx.fillStyle = style.backgroundColor;
              ctx.fillRect(x, y, width, height);
            }

            const bw = Math.max(
              1,
              Number.parseFloat(style.borderTopWidth || "0") * scaleX,
            );

            if (
              style.borderTopStyle &&
              style.borderTopStyle !== "none"
            ) {
              ctx.strokeStyle =
                style.borderTopColor || style.color || "#fff";

              ctx.lineWidth = bw;

              ctx.setLineDash(
                style.borderTopStyle === "dashed"
                  ? [4 * scaleX, 4 * scaleX]
                  : [],
              );

              ctx.strokeRect(x, y, width, height);
              ctx.setLineDash([]);
            }

            const textContent = el.textContent || "";

            if (textContent) {
              const fontSize =
                Number.parseFloat(style.fontSize || "9") * scaleX;

              ctx.font = `${style.fontWeight || "600"} ${fontSize}px sans-serif`;
              ctx.fillStyle = style.color || "#fff";
              ctx.textBaseline = "top";

              ctx.fillText(
                textContent,
                x + 4 * scaleX,
                y + 2 * scaleY,
              );
            }
          }
        }

        ctx.restore();
      }
    }

    return canvas;
  }, []);

  const handleScreenshot = async () => {
    setActionError(null);

    try {
      const canvas = captureCanvas();

      if (!canvas) {
        setActionError(
          "Could not capture the chart. Please try again.",
        );
        return;
      }

      const filename = `${selectedPair.replace(
        "/",
        "",
      )}-${timeframe}-${Date.now()}.png`;

      const dataUrl = canvas.toDataURL("image/png");

      if (onSaveSnapshot) {
        await onSaveSnapshot(dataUrl, filename);
        return;
      }

      const link = document.createElement("a");
      link.download = filename;
      link.href = dataUrl;
      link.click();
    } catch {
      setActionError(
        "Could not save the screenshot. Please try again.",
      );
    }
  };

  const change =
    lastPrice != null && prevClose != null
      ? lastPrice - prevClose
      : null;

  const changePct =
    change != null && prevClose
      ? (change / prevClose) * 100
      : null;

  const feedLabel =
    !online || !networkOnline
      ? "Offline"
      : feedFresh
        ? "Live"
        : tickStatus === "connecting"
          ? "Connecting"
          : "Stale";

  const report = analysis?.analysis;

  const allEvents = report?.events ?? [];
  const allLevels = report?.horizontalLevels ?? [];

  const sweeps = allEvents.filter(
    (event) =>
      event.type === "LIQUIDITY_SWEEP_HIGH" ||
      event.type === "LIQUIDITY_SWEEP_LOW",
  );

  const structureEvents = allEvents.filter(
    (event) =>
      event.type === "BULLISH_BOS" ||
      event.type === "BEARISH_BOS" ||
      event.type === "RETEST",
  );

  return (
    <div
      className={`overflow-hidden bg-card shadow-card ${
        isFullscreen
          ? "fixed inset-0 z-50 flex flex-col rounded-none border-0"
          : "rounded-2xl border border-border"
      }`}
    >
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-surface/60 px-3 py-3">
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

        <button
          onClick={() => setIsFullscreen((v) => !v)}
          className="inline-flex items-center gap-1.5 rounded-lg border border-border px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-accent"
        >
          {isFullscreen ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}

          {isFullscreen ? "Exit" : "Fullscreen"}
        </button>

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
              {error
                ? "Offline"
                : `${feedLabel}${feedFresh ? ` · ${tickSource}` : ""}`}
            </span>
          </div>

          <div className="text-right">
            <div
              className={`text-sm font-bold tabular-nums ${
                change == null
                  ? "text-foreground"
                  : change >= 0
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-rose-600 dark:text-rose-400"
              }`}
            >
              {lastPrice != null
                ? formatPrice(selectedPair, lastPrice)
                : "—"}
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

      <div
        className={`relative flex-1 ${
          isFullscreen ? "min-h-0" : ""
        }`}
      >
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

      <div
        className={`flex flex-wrap items-center gap-2 border-t border-border bg-surface/60 px-3 py-3 ${
          isFullscreen ? "shrink-0" : ""
        }`}
      >
        <button
          onClick={handleAnalyze}
          disabled={
            !feedFresh ||
            analyzing ||
            loading ||
            !!error ||
            candleCount === 0
          }
          className="inline-flex items-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-glow transition hover:opacity-95 disabled:opacity-60"
        >
          {analyzing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <ScanSearch className="h-4 w-4" />
          )}

          {analyzing ? "Analyzing APA…" : "Analyze APA"}
        </button>

        {voiceSupported && (
          <>
            <button
              onClick={() => {
                setVoiceEnabled((v) => {
                  const next = !v;

                  if (next) {
                    speakVoice(
                      `TradeVault historical APA study assistant activated with ${voiceGender} voice. I will summarize historical chart analysis when a new candle closes.`,
                      { rate: 1.05 },
                    );
                  } else {
                    stopVoice();
                  }

                  return next;
                });
              }}
              className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-sm font-semibold transition ${
                voiceEnabled
                  ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                  : "border-border text-foreground hover:bg-accent"
              }`}
            >
              {voiceEnabled ? (
                <Volume2 className="h-4 w-4" />
              ) : (
                <VolumeX className="h-4 w-4" />
              )}

              <span
                className={`h-2 w-2 rounded-full ${
                  voiceEnabled
                    ? voiceSpeaking
                      ? "bg-emerald-500 animate-pulse"
                      : "bg-emerald-500"
                    : "bg-muted-foreground"
                }`}
              />

              {voiceEnabled
                ? voiceSpeaking
                  ? "Speaking…"
                  : "AI ON"
                : "AI OFF"}
            </button>

            {voiceEnabled && (
              <div className="inline-flex overflow-hidden rounded-lg border border-border">
                <button
                  onClick={() => setVoiceGender("female")}
                  className={`px-2.5 py-1.5 text-xs font-semibold transition ${
                    voiceGender === "female"
                      ? "bg-primary text-primary-foreground"
                      : "bg-background text-foreground hover:bg-accent"
                  }`}
                >
                  ♀ Female
                </button>

                <button
                  onClick={() => setVoiceGender("male")}
                  className={`px-2.5 py-1.5 text-xs font-semibold transition ${
                    voiceGender === "male"
                      ? "bg-primary text-primary-foreground"
                      : "bg-background text-foreground hover:bg-accent"
                  }`}
                >
                  ♂ Male
                </button>
              </div>
            )}
          </>
        )}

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

      <div className="border-t border-border bg-amber-500/5 px-4 py-2 text-[11px] text-muted-foreground">
        Historical APA chart study. Market observations and historical levels
        are educational analysis, not predictions or trading instructions.
      </div>

      {actionError && (
        <div className="border-t border-destructive/30 bg-destructive/5 px-4 py-2 text-xs font-medium text-destructive">
          {actionError}
        </div>
      )}

      {analyzeError && !isFullscreen && (
        <div className="border-t border-destructive/30 bg-destructive/5 px-4 py-3 text-sm font-medium text-destructive">
          {analyzeError}
        </div>
      )}

      {analysis && report && !isFullscreen && (
        <div className="max-h-[700px] overflow-y-auto border-t border-border bg-background px-4 py-4">
          <div className="mb-4 flex items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                {analysis.pair} · {analysis.timeframe} · APA Historical Report
              </h3>

              <p className="mt-1 text-xs text-muted-foreground">
                Generated {formatTime(report.timestamp)}
              </p>
            </div>

            <button
              onClick={() => setAnalysis(null)}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted"
              aria-label="Close analysis"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {analysis.message && (
            <p className="mb-4 rounded-lg border border-border bg-card p-3 text-xs leading-relaxed text-muted-foreground">
              {analysis.message}
            </p>
          )}

          <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Market bias
              </div>
              <div className={`mt-1 text-sm font-extrabold uppercase ${trendClass(report.bias)}`}>
                {report.bias}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Regime
              </div>
              <div className="mt-1 text-sm font-extrabold capitalize text-foreground">
                {report.regime}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                APA classification
              </div>
              <div className="mt-1 text-sm font-extrabold text-foreground">
                {report.pattern}
              </div>
            </div>

            <div className="rounded-xl border border-border bg-card p-3">
              <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                Evidence confidence
              </div>
              <div className="mt-1 text-sm font-extrabold text-foreground">
                {report.confidence}
              </div>
            </div>
          </div>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Multi-timeframe market structure
            </h4>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(
                [
                  ["D1", report.structure?.d1],
                  ["H4", report.structure?.h4],
                  ["H1", report.structure?.h1],
                  ["M15", report.structure?.m15],
                ] as const
              ).map(([label, trend]) => (
                <div
                  key={label}
                  className="rounded-lg border border-border bg-card px-3 py-2"
                >
                  <div className="text-[10px] font-semibold text-muted-foreground">
                    {label}
                  </div>
                  <div className={`mt-1 text-sm font-bold capitalize ${trendClass(trend || "neutral")}`}>
                    {trend || "neutral"}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Confirmed horizontal levels
            </h4>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="rounded-xl border border-border bg-card p-3">
                <div className="text-[10px] font-bold uppercase tracking-wide text-emerald-600 dark:text-emerald-400">
                  Nearest historical support
                </div>

                {report.nearestSupport ? (
                  <>
                    <div className="mt-1 text-lg font-extrabold tabular-nums text-foreground">
                      {formatPrice(report.pair, report.nearestSupport.price)}
                    </div>
                    <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${strengthClass(report.nearestSupport.strength)}`}>
                      {report.nearestSupport.strength} · {report.nearestSupport.touches} touches
                    </span>
                  </>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No confirmed support identified.
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-border bg-card p-3">
                <div className="text-[10px] font-bold uppercase tracking-wide text-rose-600 dark:text-rose-400">
                  Nearest historical resistance
                </div>

                {report.nearestResistance ? (
                  <>
                    <div className="mt-1 text-lg font-extrabold tabular-nums text-foreground">
                      {formatPrice(report.pair, report.nearestResistance.price)}
                    </div>
                    <span className={`mt-1 inline-flex rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${strengthClass(report.nearestResistance.strength)}`}>
                      {report.nearestResistance.strength} · {report.nearestResistance.touches} touches
                    </span>
                  </>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">
                    No confirmed resistance identified.
                  </p>
                )}
              </div>
            </div>

            <div className="mt-2 overflow-x-auto rounded-xl border border-border bg-card">
              {allLevels.length > 0 ? (
                <table className="w-full text-left text-xs">
                  <thead className="bg-muted/60 text-[10px] uppercase tracking-wide text-muted-foreground">
                    <tr>
                      <th className="px-3 py-2">Level</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Touches</th>
                      <th className="px-3 py-2">Strength</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allLevels.slice(0, 30).map((level, index) => (
                      <tr key={`${level.time}-${level.price}-${index}`} className="border-t border-border">
                        <td className="px-3 py-2 font-bold tabular-nums text-foreground">
                          {formatPrice(report.pair, level.price)}
                        </td>
                        <td className="px-3 py-2 capitalize text-muted-foreground">
                          {level.kind}
                        </td>
                        <td className="px-3 py-2 text-muted-foreground">
                          {level.touches}
                        </td>
                        <td className="px-3 py-2">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${strengthClass(level.strength)}`}>
                            {level.strength}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                <p className="p-3 text-xs text-muted-foreground">
                  No confirmed horizontal levels were identified.
                </p>
              )}
            </div>
          </section>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Historical liquidity observations
            </h4>

            <div className="rounded-xl border border-border bg-card">
              {sweeps.length > 0 ? (
                <div className="divide-y divide-border">
                  {sweeps.slice(-15).reverse().map((event, index) => (
                    <div key={`${event.index}-${event.type}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div>
                        <div className="text-xs font-bold text-foreground">
                          {eventLabel(event.type)}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {formatTime(event.time)}
                        </div>
                      </div>
                      <div className="text-xs font-bold tabular-nums text-foreground">
                        {formatPrice(report.pair, event.price)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="p-3 text-xs text-muted-foreground">
                  No historical liquidity sweep observations were identified.
                </p>
              )}
            </div>
          </section>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Historical structure events
            </h4>

            <div className="rounded-xl border border-border bg-card">
              {structureEvents.length > 0 ? (
                <div className="divide-y divide-border">
                  {structureEvents.slice(-20).reverse().map((event, index) => (
                    <div key={`${event.index}-${event.type}-${index}`} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div>
                        <div className={`text-xs font-bold ${event.type === "BULLISH_BOS" ? "text-emerald-600 dark:text-emerald-400" : event.type === "BEARISH_BOS" ? "text-rose-600 dark:text-rose-400" : "text-foreground"}`}>
                          {eventLabel(event.type)}
                        </div>
                        <div className="text-[10px] text-muted-foreground">
                          {formatTime(event.time)}
                        </div>
                      </div>
                      <div className="text-xs font-bold tabular-nums text-foreground">
                        {formatPrice(report.pair, event.price)}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="p-3 text-xs text-muted-foreground">
                  No historical BOS or retest events were identified.
                </p>
              )}
            </div>
          </section>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Historical Fibonacci study
            </h4>

            <div className="rounded-xl border border-border bg-card p-3">
              {report.fibonacci ? (
                <>
                  <div className="mb-2 text-xs text-muted-foreground">
                    Direction: <strong className="capitalize text-foreground">{report.fibonacci.direction}</strong>
                  </div>

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {report.fibonacci.levels.map((level) => (
                      <div key={`${level.ratio}-${level.price}`} className="rounded-lg border border-border bg-background px-3 py-2">
                        <div className="text-[10px] font-semibold text-muted-foreground">
                          {level.label}
                        </div>
                        <div className="mt-1 text-xs font-bold tabular-nums text-foreground">
                          {formatPrice(report.pair, level.price)}
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Insufficient confirmed swing anchors for a Fibonacci study.
                </p>
              )}
            </div>
          </section>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Evidence assessment
            </h4>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Bullish", report.evidence?.bullish ?? 0, "text-emerald-600 dark:text-emerald-400"],
                ["Bearish", report.evidence?.bearish ?? 0, "text-rose-600 dark:text-rose-400"],
                ["Neutral", report.evidence?.neutral ?? 0, "text-muted-foreground"],
                ["Total", report.evidence?.total ?? 0, "text-foreground"],
              ].map(([label, value, tone]) => (
                <div key={String(label)} className="rounded-lg border border-border bg-card px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {label}
                  </div>
                  <div className={`mt-1 text-lg font-extrabold tabular-nums ${tone}`}>
                    {Number(value).toFixed(1)}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <section className="mb-4">
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Analysis observations
            </h4>

            <div className="rounded-xl border border-border bg-card p-3">
              <ul className="space-y-2">
                {(report.observations ?? []).map((item, index) => (
                  <li key={index} className="flex gap-2 text-xs leading-relaxed text-muted-foreground">
                    <span className="text-primary">•</span>
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <section>
            <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
              Data quality
            </h4>

            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {[
                ["Sufficient candles", report.dataQuality?.sufficientCandles],
                ["Confirmed swings", report.dataQuality?.confirmedSwings],
                ["Complete structure", report.dataQuality?.completeStructure],
                ["Valid price", report.dataQuality?.validPrice],
              ].map(([label, value]) => (
                <div key={String(label)} className="rounded-lg border border-border bg-card px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {label}
                  </div>
                  <div className="mt-1 text-xs font-bold text-foreground">
                    {typeof value === "boolean"
                      ? value
                        ? "Yes"
                        : "No"
                      : value ?? "—"}
                  </div>
                </div>
              ))}
            </div>
          </section>

          <p className="mt-4 rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-[11px] leading-relaxed text-muted-foreground">
            This is a historical chart study. Market bias, levels, structure
            events and confidence describe the supplied historical data.
            They do not guarantee future market movement.
          </p>
        </div>
      )}
    </div>
  );
}
