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
import { PAIR_GROUPS, formatPrice, pipSize } from "@/lib/pairs";
import {
  computeOverlays,
  type Overlays,
  type VolumeProfile,
} from "@/lib/overlays";
import type { Candle } from "@/lib/data/candles";
import { detectSwingPoints } from "@/lib/market-structure";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import {
  createVoiceState,
  evaluateVoiceTriggers,
  generateAnalysisNarration,
} from "@/lib/voice/co-pilot";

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

interface ChartSetup {
  pair: string;
  direction: "long" | "short";
  fibonacci?: {
    ret_0_5: number;
    ret_0_618: number;
    ext_1_272: number;
    ext_1_618: number;
    ext_2_0: number;
  };
  zone?: {
    top: number;
    bottom: number;
    formedAt: number;
    type?: string;
  };
  entryPrice: number;
  stopLossPrice: number;
  takeProfit1Price: number;
  takeProfit2Price?: number | null;
  takeProfit3Price?: number | null;
  institutional?: any;
  notes?: string[];
  orderType?: string;
  signalLabel?: string;
  confidence?: string;
  confidenceScore?: number;
  setupStatus?: "confirmed" | "provisional";
  simulatedOnly?: boolean;
}

interface AnalysisResult {
  status?: string;
  message?: string;
  analysis?: string;
  signal?: any;
  signals?: any[];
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

function numericValue(value: unknown): number | null {
  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// ---------------------------------------------------------------------------
// APA horizontal-level overlay
//
// Reads the fields that `buildInstitutionalSignal` in src/lib/signal.ts
// actually emits:
//   institutional.horizontalLevel / horizontalLevelType
//   institutional.breakOfStructure { level, index } | null
//   institutional.liquiditySweep  { level, extreme, index } | null
//   setup.zone.top / setup.zone.bottom
//
// The previous version read poiTop / poiBottom / breakLevel / m15PoolHigh /
// m15PoolLow / hiddenStructureLevel — none of which exist on the signal —
// so it returned [] and no structural lines were drawn.
// ---------------------------------------------------------------------------
function getApaLevels(setup: ChartSetup): Array<{
  price: number;
  label: string;
  color: string;
  dashed: boolean;
}> {
  const inst: any = setup.institutional ?? {};

  const levels: Array<{
    price: number;
    label: string;
    color: string;
    dashed: boolean;
  }> = [];

  const add = (
    value: unknown,
    label: string,
    color: string,
    dashed = true,
  ) => {
    const price = numericValue(value);

    if (price == null) return;

    if (levels.some((level) => Math.abs(level.price - price) < 0.00000001)) {
      return;
    }

    levels.push({ price, label, color, dashed });
  };

  // APA horizontal reference level (the entry anchor)
  const levelType =
    typeof inst.horizontalLevelType === "string"
      ? inst.horizontalLevelType.toUpperCase()
      : "LEVEL";

  add(inst.horizontalLevel, `APA ${levelType} LEVEL`, "#0d9488");

  // Break of structure
  add(inst.breakOfStructure?.level, "BREAK LEVEL", "#d97706");

  // Liquidity sweep — the level that was swept, and the extreme wick
  add(inst.liquiditySweep?.level, "SWEEP LEVEL", "#8b5cf6");
  add(inst.liquiditySweep?.extreme, "SWEEP EXTREME", "#8b5cf6");

  // POI zone edges (the box is also drawn separately)
  add(setup.zone?.top, "POI HIGH", "#14b8a6");
  add(setup.zone?.bottom, "POI LOW", "#14b8a6");

  return levels;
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

  const voiceStateRef = useRef(createVoiceState());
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

  const clearPriceLines = useCallback(() => {
    for (const entry of priceLinesRef.current) {
      try {
        entry.series.removePriceLine(entry.line);
      } catch {
        // Ignore removed chart lines.
      }
    }

    priceLinesRef.current = [];
  }, []);

  const clearChartVisuals = useCallback(() => {
    clearPriceLines();

    try {
      candleSeriesRef.current?.setMarkers([]);
    } catch {
      // Ignore marker cleanup errors.
    }

    if (overlayRef.current) {
      overlayRef.current.innerHTML = "";
    }
  }, [clearPriceLines]);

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
      width = 1,
      leftPx = 0,
      widthPx = right,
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
      line.style.opacity = "0.9";

      host.appendChild(line);

      if (!label) return;

      const tag = document.createElement("span");

      tag.textContent = `${label} ${formatPrice(
        activeSetupRef.current[0]?.pair || selectedPair,
        price,
      )}`;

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

    const drawPositionBox = (
      yA: number | null,
      yB: number | null,
      left: number,
      width: number,
      fill: string,
      border: string,
    ) => {
      if (yA == null || yB == null) return;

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

    const addChartLegend = () => {
      const legend = document.createElement("div");
      legend.textContent = "VOLUME PROFILE · ORDER BLOCKS · TRENDLINES";
      legend.style.position = "absolute";
      legend.style.left = "8px";
      legend.style.top = "8px";
      legend.style.padding = "3px 6px";
      legend.style.borderRadius = "4px";
      legend.style.background = theme.dark ? "#0b1512d9" : "#ffffffd9";
      legend.style.color = theme.text;
      legend.style.fontSize = "9px";
      legend.style.fontWeight = "700";
      legend.style.pointerEvents = "none";
      legend.style.zIndex = "4";
      host.appendChild(legend);
    };

    const drawVolumeProfile = (profile: VolumeProfile | null | undefined) => {
      if (!profile || right <= 0 || !profile.bins.length) return;

      const bins = [...profile.bins]
        .filter((bin) => Number.isFinite(bin.price) && bin.volume > 0)
        .sort((a, b) => a.price - b.price);
      const maxVolume = Math.max(...bins.map((bin) => bin.volume));
      if (!Number.isFinite(maxVolume) || maxVolume <= 0) return;

      const profileWidth = Math.min(112, right * 0.22);
      for (let index = 0; index < bins.length; index++) {
        const bin = bins[index];
        const neighbor = bins[index + 1] ?? bins[index - 1];
        const priceStep = neighbor
          ? Math.abs(neighbor.price - bin.price)
          : Math.abs(bin.price) * 0.0001;
        const centerRaw = series.priceToCoordinate(bin.price);
        const upperRaw = series.priceToCoordinate(bin.price + priceStep / 2);
        const lowerRaw = series.priceToCoordinate(bin.price - priceStep / 2);
        if (centerRaw == null) continue;

        const center = centerRaw as unknown as number;
        const upper = upperRaw as unknown as number | null;
        const lower = lowerRaw as unknown as number | null;
        const height =
          upper == null || lower == null
            ? 3
            : Math.max(2, Math.abs(lower - upper));
        const width = Math.max(1, (bin.volume / maxVolume) * profileWidth);
        const isPoc = Math.abs(bin.price - profile.poc) <= priceStep / 2;
        const bar = document.createElement("div");

        bar.style.position = "absolute";
        bar.style.left = `${right - width}px`;
        bar.style.top = `${center - height / 2}px`;
        bar.style.width = `${width}px`;
        bar.style.height = `${height}px`;
        bar.style.background = isPoc
          ? "rgba(245,158,11,0.72)"
          : bin.buyVolume >= bin.sellVolume
            ? "rgba(20,184,166,0.48)"
            : "rgba(244,63,94,0.48)";
        bar.style.pointerEvents = "none";
        bar.style.zIndex = "1";
        host.appendChild(bar);
      }

      drawHorizontalLine(
        profile.poc,
        `POC${profile.timeframe ? ` ${profile.timeframe}` : ""}`,
        "#f59e0b",
        false,
        2,
      );
      drawHorizontalLine(profile.vah, "VAH", "#0ea5e9", true, 1);
      drawHorizontalLine(profile.val, "VAL", "#0ea5e9", true, 1);
    };

    const drawOrderBlocks = () => {
      const orderBlocks = overlaysRef.current?.orderBlocks ?? [];
      const activeBlocks = orderBlocks
        .filter((block) => {
          if (
            !Number.isInteger(block.index) ||
            block.index < 0 ||
            block.index >= candles.length ||
            !Number.isFinite(block.top) ||
            !Number.isFinite(block.bottom)
          ) {
            return false;
          }

          const laterCandles = candles.slice(block.index + 1);
          return block.type === "bullish"
            ? !laterCandles.some((candle) => candle.close < block.bottom)
            : !laterCandles.some((candle) => candle.close > block.top);
        })
        .slice(-5);

      for (const block of activeBlocks) {
        const xRaw = timeScale.timeToCoordinate(
          candles[block.index].time as UTCTimestamp,
        );
        const topRaw = series.priceToCoordinate(block.top);
        const bottomRaw = series.priceToCoordinate(block.bottom);
        if (topRaw == null || bottomRaw == null || xRaw == null) continue;

        const left = Math.max(0, xRaw as unknown as number);
        if (left >= right) continue;
        const yTop = topRaw as unknown as number;
        const yBottom = bottomRaw as unknown as number;
        const bullish = block.type === "bullish";
        const color = bullish ? "#10b981" : "#f43f5e";
        const zone = document.createElement("div");

        zone.style.position = "absolute";
        zone.style.left = `${left}px`;
        zone.style.top = `${Math.min(yTop, yBottom)}px`;
        zone.style.width = `${right - left}px`;
        zone.style.height = `${Math.max(2, Math.abs(yBottom - yTop))}px`;
        zone.style.background = bullish
          ? "rgba(16,185,129,0.10)"
          : "rgba(244,63,94,0.10)";
        zone.style.borderTop = `1px solid ${color}`;
        zone.style.borderBottom = `1px solid ${color}`;
        zone.style.pointerEvents = "none";
        zone.style.zIndex = "1";
        host.appendChild(zone);

        const label = document.createElement("span");
        label.textContent = bullish ? "BULLISH OB" : "BEARISH OB";
        label.style.position = "absolute";
        label.style.left = `${left + 4}px`;
        label.style.top = `${Math.min(yTop, yBottom) + 2}px`;
        label.style.color = color;
        label.style.fontSize = "9px";
        label.style.fontWeight = "800";
        label.style.pointerEvents = "none";
        label.style.zIndex = "2";
        host.appendChild(label);
      }
    };

    const drawTrendlines = () => {
      const swings = detectSwingPoints(candles, 2);
      const drawTrendline = (
        kind: "high" | "low",
        labelText: string,
        color: string,
        rising: boolean,
      ) => {
        const points = swings.filter((point) => point.kind === kind).slice(-2);
        if (points.length < 2) return;

        const [first, second] = points;
        if (
          (rising && second.price <= first.price) ||
          (!rising && second.price >= first.price) ||
          second.index <= first.index
        ) {
          return;
        }

        const lastIndex = candles.length - 1;
        if (lastIndex <= second.index) return;
        const slope =
          (second.price - first.price) / (second.index - first.index);
        const projectedPrice =
          second.price + slope * (lastIndex - second.index);
        const endXRaw = timeScale.timeToCoordinate(
          candles[lastIndex].time as UTCTimestamp,
        );
        const endYRaw = series.priceToCoordinate(projectedPrice);
        if (endYRaw == null) return;

        let start = first;
        let startXRaw = timeScale.timeToCoordinate(
          first.time as UTCTimestamp,
        );
        let startYRaw = series.priceToCoordinate(first.price);
        if (startXRaw == null || startYRaw == null) {
          start = second;
          startXRaw = timeScale.timeToCoordinate(
            second.time as UTCTimestamp,
          );
          startYRaw = series.priceToCoordinate(second.price);
        }
        if (startXRaw == null || startYRaw == null) return;

        const startX = startXRaw as unknown as number;
        const startY = startYRaw as unknown as number;
        const endX =
          endXRaw == null ? right : (endXRaw as unknown as number);
        const endY = endYRaw as unknown as number;
        const line = document.createElement("div");
        const length = Math.hypot(endX - startX, endY - startY);

        line.style.position = "absolute";
        line.style.left = `${startX}px`;
        line.style.top = `${startY}px`;
        line.style.width = `${length}px`;
        line.style.height = "0";
        line.style.borderTop = `2px dashed ${color}`;
        line.style.transform = `rotate(${Math.atan2(
          endY - startY,
          endX - startX,
        )}rad)`;
        line.style.transformOrigin = "0 0";
        line.style.pointerEvents = "none";
        line.style.opacity = "0.85";
        line.style.zIndex = "2";
        host.appendChild(line);

        const label = document.createElement("span");
        label.textContent = labelText;
        label.style.position = "absolute";
        label.style.left = `${Math.min(right - 100, Math.max(0, endX - 92))}px`;
        label.style.top = `${endY - 14}px`;
        label.style.color = color;
        label.style.fontSize = "9px";
        label.style.fontWeight = "800";
        label.style.pointerEvents = "none";
        label.style.zIndex = "3";
        host.appendChild(label);
      };

      drawTrendline("low", "RISING SUPPORT", "#8b5cf6", true);
      drawTrendline("high", "FALLING RESISTANCE", "#f97316", false);
    };

    addChartLegend();
    drawTrendlines();
    drawOrderBlocks();
    drawVolumeProfile(overlaysRef.current?.volumeProfile);

    for (const setup of activeSetupRef.current) {
      if (!Number.isFinite(setup.entryPrice)) continue;

      const isLong = setup.direction === "long";
      const entryColor = isLong
        ? theme.dark
          ? "#34d399"
          : "#047857"
        : theme.dark
          ? "#fb7185"
          : "#be123c";

      const levels = getApaLevels(setup);

      // Draw APA horizontal structure and liquidity levels.
      for (const level of levels) {
        drawHorizontalLine(
          level.price,
          level.label,
          level.color,
          level.dashed,
          1,
        );
      }

      // Draw the APA point-of-interest area.
      if (
        setup.zone &&
        Number.isFinite(setup.zone.top) &&
        Number.isFinite(setup.zone.bottom)
      ) {
        const yTopRaw = series.priceToCoordinate(setup.zone.top);
        const yBottomRaw = series.priceToCoordinate(setup.zone.bottom);

        if (yTopRaw != null && yBottomRaw != null) {
          const yTop = yTopRaw as unknown as number;
          const yBottom = yBottomRaw as unknown as number;

          const box = document.createElement("div");

          box.style.position = "absolute";
          box.style.left = "0";
          box.style.width = `${right}px`;
          box.style.top = `${Math.min(yTop, yBottom)}px`;
          box.style.height = `${Math.max(
            2,
            Math.abs(yBottom - yTop),
          )}px`;
          box.style.background = isLong
            ? "rgba(16,185,129,0.12)"
            : "rgba(244,63,94,0.12)";
          box.style.border = `1px dashed ${
            isLong ? "#059669" : "#e11d48"
          }`;
          box.style.pointerEvents = "none";

          host.appendChild(box);
        }
      }

      const targetLevels = [
        {
          price: setup.takeProfit1Price,
          label: "TP",
          color: "#0d9488",
        },
        {
          price: setup.takeProfit2Price,
          label: "TP2",
          color: "#0d9488",
        },
        {
          price: setup.takeProfit3Price,
          label: "TP3",
          color: "#0284c7",
        },
      ]
        .filter(
          (level) =>
            typeof level.price === "number" && Number.isFinite(level.price),
        )
        .filter(
          (level, index, levels) =>
            levels.findIndex((candidate) => candidate.price === level.price) ===
            index,
        );
      const furthestTarget = targetLevels[targetLevels.length - 1]?.price;

      const yEntryRaw = series.priceToCoordinate(setup.entryPrice);
      const ySLRaw = series.priceToCoordinate(setup.stopLossPrice);
      const yTargetRaw =
        furthestTarget == null
          ? null
          : series.priceToCoordinate(furthestTarget);

      const yEntry =
        yEntryRaw == null ? null : (yEntryRaw as unknown as number);

      const ySL =
        ySLRaw == null ? null : (ySLRaw as unknown as number);

      const yTarget =
        yTargetRaw == null ? null : (yTargetRaw as unknown as number);

      if (yEntry != null && ySL != null) {
        const boxLeft = Math.max(0, right * 0.42);
        const boxWidth = Math.max(90, right * 0.42);

        if (yTarget != null) {
          drawPositionBox(
            yEntry,
            yTarget,
            boxLeft,
            boxWidth,
            isLong
              ? "rgba(56,189,248,0.15)"
              : "rgba(244,63,94,0.15)",
            isLong ? "#0ea5e9" : "#e11d48",
          );
        }

        drawPositionBox(
          yEntry,
          ySL,
          boxLeft,
          boxWidth,
          "rgba(148,163,184,0.20)",
          "#64748b",
        );

        if (setup.fibonacci) {
          drawHorizontalLine(
            setup.fibonacci.ret_0_5,
            "Fib 0.5 retracement",
            "#8b5cf6",
            true,
            1,
          );
          drawHorizontalLine(
            setup.fibonacci.ret_0_618,
            "Fib 0.618 retracement",
            "#a78bfa",
            true,
            1,
          );
        }

        drawHorizontalLine(
          setup.entryPrice,
          `${isLong ? "BUY LIMIT" : "SELL LIMIT"}${
            setup.setupStatus === "provisional" ? " · PROVISIONAL" : ""
          }`,
          entryColor,
          false,
          2,
          boxLeft,
          boxWidth,
        );

        for (const target of targetLevels) {
          drawHorizontalLine(
            target.price,
            target.label,
            target.color,
            true,
            1,
            boxLeft,
            boxWidth,
          );
        }

        drawHorizontalLine(
          setup.stopLossPrice,
          "SIM SL",
          "#dc2626",
          true,
          1,
          boxLeft,
          boxWidth,
        );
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
      priceLinesRef.current = [];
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

      const showResult = (data: any) => {
        if (sequence !== analysisSequenceRef.current) return;

        const returnedSignals =
          Array.isArray(data.signals) && data.signals.length > 0
            ? data.signals
            : data.signal
              ? [data.signal]
              : [];

        activeSetupRef.current = returnedSignals
          .filter((signal: any) =>
            Number.isFinite(signal?.entryPrice),
          )
          .map((signal: any) => {
            const direction =
              signal.direction === "short" ? "short" : "long";

            const normalized = {
              ...signal,
              pair,
              direction,
              orderType: "limit",
              signalLabel:
                direction === "long" ? "BUY LIMIT" : "SELL LIMIT",
              simulatedOnly: true,
            };

            return normalized;
          });

        drawBoxes();

        if (!silent) {
          setAnalysis({
            status: data.status,
            message: data.message,
            analysis: data.analysis,
            signal: data.signal,
            signals: returnedSignals,
            pair,
            timeframe: tf,
          });
        }

        if (voiceEnabledRef.current && voiceSupported) {
          const narration = generateAnalysisNarration(
            data.signal ?? null,
            data.message ?? "",
          );

          speakVoice(narration.message, { rate: 1.05 });
        }
      };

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

        if (data.status === "neutral") {
          setAnalyzeError(null);

          if (!silent) {
            activeSetupRef.current = [];

            drawBoxes();

            setAnalysis({
              status: "neutral",
              message: data.message,
              analysis: data.analysis,
              signal: null,
              signals: [],
              pair,
              timeframe: tf,
            });
          }

          if (voiceEnabledRef.current && voiceSupported && !silent) {
            const narration = generateAnalysisNarration(
              null,
              data.message ?? "No valid APA setup.",
            );

            speakVoice(narration.message, { rate: 1.05 });
          }

          return;
        }

        if (data.status !== "signal") {
          if (!silent) {
            setAnalyzeError(
              data.message ||
                "The analysis service returned an invalid response.",
            );
          }

          return;
        }

        showResult(data);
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
      drawBoxes,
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
        const ov = computeOverlays(selectedPair, candles);

        overlaysRef.current = ov;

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

      if (voiceEnabledRef.current && voiceSupported) {
        const setup = activeSetupRef.current[0] ?? null;

        const event = evaluateVoiceTriggers({
          pair: selectedPair,
          price,
          candles,
          overlays: overlaysRef.current,
          activeSetup: setup as any,
          state: voiceStateRef.current,
          feedFresh: true,
          currentTime: nowMs,
        });

        if (event) {
          speakVoice(event.message, { rate: 1.05 });
        }
      }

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
      voiceSupported,
      speakVoice,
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
          json.source === "yahoo" ? 120_000 : 15_000;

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
    const chartContainer = containerRef.current;

    if (!chart || !chartContainer) return null;

    const chartRect = chartContainer.getBoundingClientRect();
    if (chartRect.width <= 0 || chartRect.height <= 0) return null;

    let main: HTMLCanvasElement;
    try {
      chart.resize(chartRect.width * 2, chartRect.height * 2, true);
      main = chart.takeScreenshot();
    } finally {
      chart.resize(chartRect.width, chartRect.height, true);
    }

    const theme = palette();
    const scale = main.width / chartRect.width;
    const headerHeight = Math.round(68 * scale);
    const footerHeight = Math.round(88 * scale);
    const canvas = document.createElement("canvas");
    canvas.width = main.width;
    canvas.height = main.height + headerHeight + footerHeight;

    const ctx = canvas.getContext("2d");
    if (!ctx) return null;

    ctx.fillStyle = theme.bg;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = theme.dark ? "#10231e" : "#f8fafc";
    ctx.fillRect(0, 0, canvas.width, headerHeight);

    const signal = analysis?.signals?.[0] ?? analysis?.signal ?? null;
    const direction = signal?.direction === "short" ? "SELL LIMIT" : "BUY LIMIT";
    const directionColor =
      signal?.direction === "short"
        ? theme.dark
          ? "#fb7185"
          : "#be123c"
        : theme.dark
          ? "#34d399"
          : "#047857";

    ctx.textBaseline = "middle";
    ctx.textAlign = "left";
    ctx.fillStyle = theme.dark ? "#e2efe9" : "#0f172a";
    ctx.font = `700 ${18 * scale}px sans-serif`;
    ctx.fillText("TRADEVAULT", 22 * scale, 24 * scale);
    ctx.fillStyle = theme.text;
    ctx.font = `600 ${11 * scale}px sans-serif`;
    ctx.fillText(
      `${selectedPair}  ·  ${timeframe}  ·  ${new Date().toLocaleString()}`,
      22 * scale,
      48 * scale,
    );

    if (signal) {
      ctx.textAlign = "right";
      ctx.fillStyle = directionColor;
      ctx.font = `800 ${14 * scale}px sans-serif`;
      ctx.fillText(direction, canvas.width - 22 * scale, 34 * scale);
      ctx.textAlign = "left";
    }

    ctx.drawImage(main, 0, headerHeight);

    const overlayHost = overlayRef.current;
    if (overlayHost) {
      const hostRect = overlayHost.getBoundingClientRect();

      if (hostRect.width > 0 && hostRect.height > 0) {
        const scaleX = main.width / hostRect.width;
        const scaleY = main.height / hostRect.height;

        ctx.save();
        ctx.beginPath();
        ctx.rect(0, headerHeight, main.width, main.height);
        ctx.clip();

        for (const el of Array.from(overlayHost.children)) {
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          const x = (rect.left - hostRect.left) * scaleX;
          const y =
            (rect.top - hostRect.top) * scaleY + headerHeight;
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

            const borderWidth = Math.max(
              1,
              Number.parseFloat(style.borderTopWidth || "0") * scaleX,
            );

            if (
              style.borderTopStyle &&
              style.borderTopStyle !== "none"
            ) {
              ctx.strokeStyle =
                style.borderTopColor || style.color || "#fff";
              ctx.lineWidth = borderWidth;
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

    const footerTop = headerHeight + main.height;
    ctx.fillStyle = theme.dark ? "#10231e" : "#f8fafc";
    ctx.fillRect(0, footerTop, canvas.width, footerHeight);
    ctx.strokeStyle = theme.border;
    ctx.lineWidth = Math.max(1, scale);
    ctx.beginPath();
    ctx.moveTo(0, footerTop);
    ctx.lineTo(canvas.width, footerTop);
    ctx.stroke();

    if (signal) {
      const levels: Array<{
        label: string;
        value: unknown;
        ratio?: string;
        color: string;
      }> = [
        { label: "ENTRY", value: signal.entryPrice, color: theme.text },
        { label: "STOP LOSS", value: signal.stopLossPrice, color: directionColor },
        {
          label: "TP",
          value: signal.takeProfit1Price,
          ratio: signal.riskReward?.[0],
          color: "#0d9488",
        },
      ];
      if (typeof signal.takeProfit2Price === "number" && signal.takeProfit2Price > 0) {
        levels.push({
          label: "TP2",
          value: signal.takeProfit2Price,
          ratio: signal.riskReward?.[1],
          color: "#0d9488",
        });
      }
      if (typeof signal.takeProfit3Price === "number" && signal.takeProfit3Price > 0) {
        levels.push({
          label: "TP3",
          value: signal.takeProfit3Price,
          ratio: signal.riskReward?.[2],
          color: "#0284c7",
        });
      }
      const columnWidth = canvas.width / levels.length;

      for (const [index, level] of levels.entries()) {
        const x = (index + 0.5) * columnWidth;
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillStyle = theme.text;
        ctx.font = `700 ${10 * scale}px sans-serif`;
        ctx.fillText(level.label, x, footerTop + 20 * scale);

        ctx.fillStyle = level.color;
        ctx.font = `700 ${14 * scale}px sans-serif`;
        const price =
          typeof level.value === "number"
            ? formatPrice(selectedPair, level.value)
            : "—";
        ctx.fillText(price, x, footerTop + 43 * scale);

        if (level.ratio) {
          ctx.fillStyle = theme.text;
          ctx.font = `600 ${9 * scale}px sans-serif`;
          ctx.fillText(`R:R ${level.ratio}`, x, footerTop + 64 * scale);
        }
      }
      ctx.textAlign = "left";
    } else {
      ctx.fillStyle = theme.text;
      ctx.font = `600 ${11 * scale}px sans-serif`;
      ctx.textBaseline = "middle";
      ctx.fillText(
        "Analysis only · No signal levels available",
        22 * scale,
        footerTop + 34 * scale,
      );
    }

    return canvas;
  }, [analysis, selectedPair, timeframe]);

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

  const s = analysis?.signal;

  const signals = analysis?.signals?.length
    ? analysis.signals
    : s
      ? [s]
      : [];

  const isLong = s?.direction === "long";
  const isShort = s?.direction === "short";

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

          {analyzing ? "Analyzing APA…" : "Analyze APA Setup"}
        </button>

        {voiceSupported && (
          <>
            <button
              onClick={() => {
                setVoiceEnabled((v) => {
                  const next = !v;

                  if (next) {
                    speakVoice(
                      `TradeVault APA analysis assistant activated with ${voiceGender} voice. I will analyze when a new candle closes and announce the analysis result.`,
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
          HD screenshot
        </button>

        {lastUpdate && (
          <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Activity className="h-3.5 w-3.5" />
            Updated {lastUpdate.toLocaleTimeString()}
          </span>
        )}
      </div>

      <div className="border-t border-border bg-muted/40 px-4 py-2 text-[11px] text-muted-foreground">
        Analysis only · No orders are placed from this chart. Target levels are estimates, not guarantees.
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

      {analysis && !isFullscreen && (
        <div className="max-h-[500px] overflow-y-auto border-t border-border bg-background px-4 py-4">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                {analysis.pair} · {analysis.timeframe} · APA
              </h3>

              <p className="text-xs text-muted-foreground">
                {signals.length > 1
                  ? `${signals.length} proposed setups`
                  : s?.signalLabel || analysis.message || "No setup"}
              </p>
            </div>

            <div
              className={`rounded-full px-3 py-1 text-xs font-bold ${
                isLong
                  ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
                  : isShort
                    ? "bg-rose-500/15 text-rose-600 dark:text-rose-400"
                    : "bg-muted text-muted-foreground"
              }`}
            >
              {signals.length > 1
                ? `${signals.length} SETUPS`
                : s?.direction === "long"
                  ? "BUY LIMIT"
                  : s?.direction === "short"
                    ? "SELL LIMIT"
                    : "NO SETUP"}
            </div>

            <button
              onClick={() => {
                activeSetupRef.current = [];
                setAnalysis(null);
                drawBoxes();
              }}
              className="rounded-md p-1 text-muted-foreground hover:bg-muted"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {analysis.status === "neutral" && (
            <div className="mb-3 rounded-xl border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
              <div className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-amber-700 dark:text-amber-400">
                <span className="h-2 w-2 rounded-full bg-amber-500" />
                No confirmed setup
              </div>

              <p className="text-foreground">
                {analysis.message ||
                  "No valid APA setup is available in the current data."}
              </p>
            </div>
          )}

          {analysis.status === "signal" &&
            signals.map((signal: any) => {
              const direction =
                signal.direction === "short" ? "short" : "long";

              const label =
                direction === "long" ? "BUY LIMIT" : "SELL LIMIT";

              const rows: Array<{
                label: string;
                value: any;
                tone: string;
                suffix?: string;
                riskReward?: string;
              }> = [
                {
                  label: "Entry",
                  value: signal.entryPrice,
                  tone: "text-foreground",
                },
                {
                  label: "Stop loss",
                  value: signal.stopLossPrice,
                  tone: "text-rose-600 dark:text-rose-400",
                },
                ...(signal.takeProfit1Price != null && signal.takeProfit1Price > 0
                  ? [
                      {
                        label: "TP",
                        value: signal.takeProfit1Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
                        riskReward: signal.riskReward?.[0],
                      },
                    ]
                  : []),
                ...(signal.takeProfit2Price != null && signal.takeProfit2Price > 0
                  ? [
                      {
                        label: "TP2",
                        value: signal.takeProfit2Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
                        riskReward: signal.riskReward?.[1],
                      },
                    ]
                  : []),
                ...(signal.takeProfit3Price != null && signal.takeProfit3Price > 0
                  ? [
                      {
                        label: "TP3",
                        value: signal.takeProfit3Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
                        riskReward: signal.riskReward?.[2],
                      },
                    ]
                  : []),
                {
                  label: "Risk",
                  value: signal.riskPips,
                  tone: "text-foreground",
                  suffix: " pips",
                },
              ];

              return (
                <div
                  key={
                    signal.setupId ||
                    `${label}-${signal.entryPrice}`
                  }
                  className="mb-3 rounded-xl border border-border bg-card p-3"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span
                      className={`text-sm font-extrabold ${
                        direction === "long"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {label}
                    </span>

                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        signal.setupStatus === "provisional"
                          ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                          : signal.confidence === "HIGH"
                          ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                          : signal.confidence === "MEDIUM"
                            ? "bg-amber-500/10 text-amber-700 dark:text-amber-400"
                            : "bg-rose-500/10 text-rose-700 dark:text-rose-400"
                      }`}
                    >
                      {signal.setupStatus === "provisional"
                        ? "PROVISIONAL · NOT CONFIRMED"
                        : `${signal.confidence || "LOW"} · ${signal.confidenceScore ?? 0}/100`}
                    </span>
                  </div>

                  <p className="mb-2 text-[10px] text-muted-foreground">
                    {signal.setupStatus === "provisional"
                      ? "Best-available candidate because no confirmed setup passed. Review levels and risk; this is not a probability or a guaranteed trade."
                      : `Heuristic confluence score, not a probability.${
                          signal.confidence === "LOW"
                            ? " Low-confluence fallback; review the evidence before acting."
                            : ""
                        }`}
                  </p>

                  {signal.institutional?.pattern && (
                    <span className="mb-2 inline-flex rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                      APA · {signal.institutional.pattern}
                    </span>
                  )}

                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {rows.map((item) => (
                      <div
                        key={item.label}
                        className="rounded-lg border border-border bg-background px-3 py-2"
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                          {item.label}
                        </div>

                        <div
                          className={`text-sm font-bold tabular-nums ${item.tone}`}
                        >
                          {item.suffix
                            ? `${item.value ?? 0}${item.suffix}`
                            : typeof item.value === "string"
                              ? item.value
                              : formatPrice(
                                  analysis.pair,
                                  Number(item.value),
                                )}
                        </div>
                        {item.riskReward && (
                          <div className="text-[10px] text-muted-foreground">
                            R:R {item.riskReward}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {signal.notes && signal.notes.length > 0 && (
                    <ul className="mt-2 space-y-0.5 text-[11px] text-muted-foreground">
                      {signal.notes.map(
                        (note: string, i: number) => (
                          <li
                            key={i}
                            className="truncate"
                            title={note}
                          >
                            · {note}
                          </li>
                        ),
                      )}
                    </ul>
                  )}

                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}