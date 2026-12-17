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
import { computeOverlays, type Overlays } from "@/lib/overlays";
import type { Candle } from "@/lib/data/candles";
import { useSpeechSynthesis } from "@/hooks/useSpeechSynthesis";
import {
  createVoiceState,
  evaluateVoiceTriggers,
  generateAnalysisNarration,
} from "@/lib/voice/co-pilot";

const TIMEFRAMES = ["5m", "15m", "1H", "4H", "1D"];
const TF_SECONDS: Record<string, number> = {
  "1m": 60, "5m": 300, "15m": 900, "30m": 1800,
  "1H": 3600, "4H": 14400, "1D": 86400,
};
const TICK_INTERVAL_MS = 4000;

export type ViewerRole = "admin" | "vvip" | "vip" | "free";

interface ChartSetup {
  pair: string;
  direction: "long" | "short";
  zone: { top: number; bottom: number; formedAt: number; type?: string };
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
  fromHistory?: boolean;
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
  onDataLoaded?: (info: { pair: string; timeframe: string; candleCount: number }) => void;
  online?: boolean;
  onSaveSnapshot?: (dataUrl: string, filename: string) => Promise<void>;
  viewerRole?: ViewerRole;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const analysisControllerRef = useRef<AbortController | null>(null);
  const analysisSequenceRef = useRef(0);
  const lastOverlayAtRef = useRef(0);
  const lastTickAtRef = useRef<number | null>(null);

  const chartRef = useRef<IChartApi | null>(null);
  const candleSeriesRef = useRef<ISeriesApi<any> | null>(null);
  const priceLinesRef = useRef<{ series: ISeriesApi<any>; line: IPriceLine }[]>([]);

  const candlesRef = useRef<Candle[]>([]);
  const candlesReadyRef = useRef(false);
  const overlaysRef = useRef<Overlays | null>(null);
  const activeSetupRef = useRef<ChartSetup[]>([]);

  const voiceStateRef = useRef(createVoiceState());
  const voiceEnabledRef = useRef(false);
  const autoAnalyzeOnCloseRef = useRef(false);
  const historyLoadedKeyRef = useRef<string>("");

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
  const [tickSource, setTickSource] = useState<string>("connecting");
  const [tickStatus, setTickStatus] = useState<"connecting" | "live" | "stale" | "offline">("connecting");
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
        } else {
          if (screen.orientation && (screen.orientation as any).unlock) {
            (screen.orientation as any).unlock();
          }
        }
      } catch {}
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
      } catch {}
    }
    priceLinesRef.current = [];
  }, []);

  const clearChartVisuals = useCallback(() => {
    const candleSeries = candleSeriesRef.current;
    clearPriceLines();
    try {
      candleSeries?.setMarkers([]);
    } catch {}
    if (overlayRef.current) overlayRef.current.innerHTML = "";
  }, [clearPriceLines]);

  const drawBoxes = useCallback(() => {
    const host = overlayRef.current;
    if (!host) return;
    host.innerHTML = "";

    const chart = chartRef.current;
    const series = candleSeriesRef.current;
    const candles = candlesRef.current;
    const ov = overlaysRef.current;
    if (!chart || !series || !candlesReadyRef.current || candles.length === 0) return;

    const timeScale = chart.timeScale();
    const right = timeScale.width();
    const theme = palette();

    const addBox = (
      startTime: number,
      top: number,
      bottom: number,
      opts: { fill: string; border: string; label: string; labelColor: string; dashed?: boolean },
    ) => {
      const xRaw = timeScale.timeToCoordinate(startTime as UTCTimestamp);
      const x: number = xRaw === null ? 0 : (xRaw as unknown as number);
      const yTopRaw = series.priceToCoordinate(top);
      const yBottomRaw = series.priceToCoordinate(bottom);
      if (yTopRaw === null || yBottomRaw === null) return;
      const yTop = yTopRaw as unknown as number;
      const yBottom = yBottomRaw as unknown as number;

      const left = Math.max(0, x);
      const width = Math.max(2, right - left);
      const height = Math.max(2, Math.abs(yBottom - yTop));
      const box = document.createElement("div");
      box.style.position = "absolute";
      box.style.left = `${left}px`;
      box.style.width = `${width}px`;
      box.style.top = `${Math.min(yTop, yBottom)}px`;
      box.style.height = `${height}px`;
      box.style.background = opts.fill;
      box.style.border = `1.5px ${opts.dashed ? "dashed" : "solid"} ${opts.border}`;
      box.style.borderRadius = "2px";
      box.style.pointerEvents = "none";
      box.style.overflow = "hidden";
      host.appendChild(box);

      if (height >= 12 && opts.label) {
        const label = document.createElement("span");
        label.textContent = opts.label;
        label.style.position = "absolute";
        label.style.left = "5px";
        label.style.top = "1px";
        label.style.fontSize = "9px";
        label.style.fontWeight = "800";
        label.style.letterSpacing = "0.06em";
        label.style.color = opts.labelColor;
        label.style.textShadow = theme.dark ? "0 1px 2px #000" : "0 1px 2px #fff";
        label.style.whiteSpace = "nowrap";
        box.appendChild(label);
      }
    };

    const drawHorizontalLine = (
      price: number | null | undefined,
      label: string,
      color: string,
      dashed = true,
      width = 1,
      rightOffset = 6,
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
      line.style.borderTop = `${width}px ${dashed ? "dashed" : "solid"} ${color}`;
      line.style.pointerEvents = "none";
      line.style.opacity = "0.9";
      host.appendChild(line);

      if (label) {
        const tag = document.createElement("span");
        tag.textContent = `${label} ${formatPrice(
          activeSetupRef.current[0]?.pair || selectedPair,
          price,
        )}`;
        tag.style.position = "absolute";
        tag.style.right = `${rightOffset}px`;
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
      }
    };

    const resolveStartTime = (formedAt: number, fallbackIndex: number) => {
      if (formedAt > 1_000_000_000_000) return Math.floor(formedAt / 1000);
      if (formedAt > 1_000_000_000) return formedAt;
      const idx = Math.min(Math.max(Math.floor(fallbackIndex), 0), candles.length - 1);
      return candles[idx]?.time ?? candles[candles.length - 1].time;
    };

    if (ov) {
      for (const zone of ov.sdZones) {
        const demand = zone.type === "demand";
        const startTime = resolveStartTime(Number(zone.formedAt), zone.index);
        addBox(startTime, zone.top, zone.bottom, {
          fill: demand ? "rgba(16,185,129,0.18)" : "rgba(244,63,94,0.18)",
          border: demand ? "rgba(16,185,129,0.95)" : "rgba(244,63,94,0.95)",
          label: demand ? "DEMAND" : "SUPPLY",
          labelColor: demand ? "#059669" : "#e11d48",
        });
      }

      if (ov.volumeProfile) {
        const vp = ov.volumeProfile;
        const maxVol = Math.max(...vp.bins.map((b) => b.volume), 1);
        const vpWidth = Math.min(120, Math.max(70, right * 0.14));
        const step = vp.bins.length > 1 ? vp.bins[1].price - vp.bins[0].price : 0;

        for (const bin of vp.bins) {
          const yTopRaw = series.priceToCoordinate(bin.price + step / 2);
          const yBottomRaw = series.priceToCoordinate(bin.price - step / 2);
          if (yTopRaw == null || yBottomRaw == null) continue;
          const yTop = yTopRaw as unknown as number;
          const yBottom = yBottomRaw as unknown as number;
          const isPoc = Math.abs(bin.price - vp.poc) < step / 2;
          const inVA = bin.price >= vp.val && bin.price <= vp.vah;
          const bar = document.createElement("div");
          bar.style.position = "absolute";
          bar.style.left = "8px";
          bar.style.top = `${Math.min(yTop, yBottom)}px`;
          bar.style.width = `${Math.max(2, (bin.volume / maxVol) * vpWidth)}px`;
          bar.style.height = `${Math.max(1, Math.abs(yBottom - yTop) + 1)}px`;
          bar.style.background = isPoc
            ? "rgba(245,158,11,0.55)"
            : inVA
              ? "rgba(14,165,233,0.28)"
              : "rgba(100,116,139,0.18)";
          bar.style.pointerEvents = "none";
          host.appendChild(bar);
        }

        drawHorizontalLine(vp.poc, "POC", "#f59e0b", true, 1);
        drawHorizontalLine(vp.vah, "VAH", "#0ea5e9", true, 1);
        drawHorizontalLine(vp.val, "VAL", "#0ea5e9", true, 1);
      }

      const swings = (ov.structure as any)?.swings || [];
      const recentHighs = swings.filter((s: any) => s.kind === "high").slice(-2);
      const recentLows = swings.filter((s: any) => s.kind === "low").slice(-2);
      for (const s of [...recentHighs, ...recentLows]) {
        drawHorizontalLine(
          s.price,
          s.kind === "high" ? "R" : "S",
          s.kind === "high" ? "#ef4444" : "#22c55e",
          true,
          1,
          64,
        );
      }
    }

    const swingsAll = (ov as any)?.structure?.swings || [];
    if (swingsAll.length >= 2) {
      const highs = swingsAll.filter((s: any) => s.kind === "high").slice(-2);
      const lows = swingsAll.filter((s: any) => s.kind === "low").slice(-2);

      const drawTrend = (a: any, b: any, color: string) => {
        if (!a || !b) return;
        const ca = candles[Math.min(a.index, candles.length - 1)];
        const cb = candles[Math.min(b.index, candles.length - 1)];
        if (!ca || !cb) return;
        const x1Raw = timeScale.timeToCoordinate(ca.time as UTCTimestamp);
        const x2Raw = timeScale.timeToCoordinate(cb.time as UTCTimestamp);
        const y1Raw = series.priceToCoordinate(a.price);
        const y2Raw = series.priceToCoordinate(b.price);
        if (x1Raw == null || x2Raw == null || y1Raw == null || y2Raw == null) return;
        const x1 = x1Raw as unknown as number;
        const x2 = x2Raw as unknown as number;
        const y1 = y1Raw as unknown as number;
        const y2 = y2Raw as unknown as number;

        const len = Math.hypot(x2 - x1, y2 - y1);
        const angle = Math.atan2(y2 - y1, x2 - x1);
        const line = document.createElement("div");
        line.style.position = "absolute";
        line.style.left = `${x1}px`;
        line.style.top = `${y1}px`;
        line.style.width = `${len}px`;
        line.style.height = "0";
        line.style.borderTop = `1.5px dashed ${color}`;
        line.style.transformOrigin = "0 0";
        line.style.transform = `rotate(${angle}rad)`;
        line.style.pointerEvents = "none";
        host.appendChild(line);
      };

      if (highs.length === 2) drawTrend(highs[0], highs[1], "#f97316");
      if (lows.length === 2) drawTrend(lows[0], lows[1], "#06b6d4");
    }

    // =========================================================================
    // APA STRATEGY PROJECTION BOXES (Grey SL zone + Cyan/Red Reward box + Arrow)
    // =========================================================================
    for (const setup of activeSetupRef.current) {
      if (!setup.zone || !Number.isFinite(setup.entryPrice)) continue;
      const isLong = setup.direction === "long";
      const startTime = resolveStartTime(Number(setup.zone.formedAt), candles.length - 25);
      const isHistory = !!setup.fromHistory;
      const isMarket = setup.orderType === "market";
      const pattern = String(setup.institutional?.pattern ?? "APA").toUpperCase();
      const zoneTf = String(setup.institutional?.zoneTimeframe ?? "5m").toUpperCase();

      // 1. POI zone box
      addBox(startTime, setup.zone.top, setup.zone.bottom, {
        fill: isLong ? "rgba(16,185,129,0.26)" : "rgba(244,63,94,0.26)",
        border: isLong ? "rgba(5,150,105,1)" : "rgba(225,29,72,1)",
        label: `${zoneTf} ${pattern} ${isLong ? "DEMAND" : "SUPPLY"}${isHistory ? " · AUTO" : ""}${isMarket ? " · IMMEDIATE" : ""}`,
        labelColor: isLong ? "#059669" : "#e11d48",
      });

      const tp1 = setup.takeProfit1Price;
      const tp2 = setup.takeProfit2Price ?? tp1;
      const tp3 = setup.takeProfit3Price ?? tp2;
      const tp4 = setup.takeProfit4Price ?? tp3;

      const yEntryRaw = series.priceToCoordinate(setup.entryPrice);
      const ySLRaw = series.priceToCoordinate(setup.stopLossPrice);
      const yTP4Raw = series.priceToCoordinate(tp4);
      const yEntry = yEntryRaw == null ? null : (yEntryRaw as unknown as number);
      const ySL = ySLRaw == null ? null : (ySLRaw as unknown as number);
      const yTP4 = yTP4Raw == null ? null : (yTP4Raw as unknown as number);

      if (yEntry != null && ySL != null) {
        // Projection box spans from entry candle forward like the APA TV screenshots
        const lastCandle = candles[candles.length - 1];
        const xCandleRaw = timeScale.timeToCoordinate(lastCandle.time as UTCTimestamp);
        const xCandle = xCandleRaw == null ? right * 0.55 : (xCandleRaw as unknown as number);
        const boxLeft = Math.max(0, Math.min(xCandle - 16, right * 0.48));
        const boxRight = Math.min(right - 6, boxLeft + Math.max(200, right * 0.42));
        const boxWidth = Math.max(90, boxRight - boxLeft);

        const drawPositionBox = (
          yA: number | null,
          yB: number | null,
          fill: string,
          border: string,
        ) => {
          if (yA == null || yB == null) return;
          const top = Math.min(yA, yB);
          const height = Math.max(2, Math.abs(yB - yA));
          const box = document.createElement("div");
          box.style.position = "absolute";
          box.style.left = `${boxLeft}px`;
          box.style.top = `${top}px`;
          box.style.width = `${boxWidth}px`;
          box.style.height = `${height}px`;
          box.style.background = fill;
          box.style.border = `1.5px solid ${border}`;
          box.style.borderRadius = "2px";
          box.style.pointerEvents = "none";
          host.appendChild(box);
        };

        // APA visuals: SL box is grey (like TV screenshots), reward box is cyan-green for BUY / red-pink for SELL
        const rewardFill = isLong ? "rgba(56,189,248,0.28)" : "rgba(244,63,94,0.28)";
        const rewardBorder = isLong ? "rgba(14,165,233,0.9)" : "rgba(225,29,72,0.9)";
        const slFill = "rgba(148,163,184,0.38)";
        const slBorder = "rgba(100,116,139,0.9)";

        drawPositionBox(yEntry, yTP4, rewardFill, rewardBorder);
        drawPositionBox(yEntry, ySL, slFill, slBorder);

        // Entry horizontal line — shows exact signalLabel (BUY / SELL / BUY LIMIT / SELL LIMIT)
        const entryLabel = String(
          setup.signalLabel || (isLong ? "BUY" : "SELL"),
        ).toUpperCase();
        drawHorizontalLine(
          setup.entryPrice,
          entryLabel,
          "#111827",
          false,
          2,
          6,
          boxLeft,
          boxWidth,
        );

        // Dashed TP lines inside the reward box
        drawHorizontalLine(tp1, "", "#0f766e", true, 1, 6, boxLeft, boxWidth);
        drawHorizontalLine(tp2, "", "#0f766e", true, 1, 6, boxLeft, boxWidth);
        drawHorizontalLine(tp3, "", "#0f766e", true, 1, 6, boxLeft, boxWidth);
        drawHorizontalLine(tp4, "", "#0f766e", true, 1, 6, boxLeft, boxWidth);
        drawHorizontalLine(
          setup.stopLossPrice,
          "",
          "#be123c",
          true,
          1,
          6,
          boxLeft,
          boxWidth,
        );

        // Dashed diagonal projection arrow Entry -> TP4 (like APA screenshots)
        if (yTP4 != null) {
          const x0 = boxLeft + 12;
          const x1 = boxLeft + Math.max(30, boxWidth * 0.38);
          const y0 = yEntry;
          const y1 = yTP4;
          const len = Math.hypot(x1 - x0, y1 - y0);
          const angle = Math.atan2(y1 - y0, x1 - x0);
          const arrow = document.createElement("div");
          arrow.style.position = "absolute";
          arrow.style.left = `${x0}px`;
          arrow.style.top = `${y0}px`;
          arrow.style.width = `${len}px`;
          arrow.style.height = "0";
          arrow.style.borderTop = `1.5px dashed #111827`;
          arrow.style.transformOrigin = "0 0";
          arrow.style.transform = `rotate(${angle}rad)`;
          arrow.style.pointerEvents = "none";
          host.appendChild(arrow);

          const tip = document.createElement("div");
          tip.textContent = isLong ? "▲" : "▼";
          tip.style.position = "absolute";
          tip.style.left = `${x1 - 5}px`;
          tip.style.top = `${y1 - 8}px`;
          tip.style.color = "#111827";
          tip.style.fontSize = "11px";
          tip.style.pointerEvents = "none";
          host.appendChild(tip);
        }

        // Pip distance pills (exact APA style: grey SL pips on top, reward pips bottom, R:R pill)
        const pair = setup.pair;
        const pip = pipSize(pair) || 0.0001;
        const rewardPips = Math.abs(tp4 - setup.entryPrice) / pip;
        const riskPips = Math.abs(setup.stopLossPrice - setup.entryPrice) / pip;

        const addPill = (text: string, y: number, bg: string, color = "#ffffff") => {
          const pill = document.createElement("span");
          pill.textContent = text;
          pill.style.position = "absolute";
          pill.style.left = `${boxLeft + Math.max(10, boxWidth * 0.25)}px`;
          pill.style.top = `${y - 9}px`;
          pill.style.padding = "1px 6px";
          pill.style.borderRadius = "4px";
          pill.style.background = bg;
          pill.style.color = color;
          pill.style.fontSize = "9px";
          pill.style.fontWeight = "800";
          pill.style.whiteSpace = "nowrap";
          pill.style.pointerEvents = "none";
          pill.style.zIndex = "4";
          host.appendChild(pill);
        };

        if (ySL != null) {
          const yMidSl = (yEntry + ySL) / 2;
          addPill(`${riskPips.toFixed(2)}`, yMidSl, "rgba(100,116,139,0.95)");
        }
        if (yTP4 != null) {
          const yMidReward = (yEntry + yTP4) / 2;
          addPill(
            `${rewardPips.toFixed(2)}`,
            yMidReward,
            isLong ? "#0d9488" : "#dc2626",
          );
          const rr = rewardPips / (riskPips || 1);
          addPill(
            `R:R 1:${rr.toFixed(2)}`,
            yEntry + (isLong ? 14 : -14),
            "#111827",
          );
        }

        // Right-edge TP / SL labels
        drawHorizontalLine(tp1, "TP1", "#0d9488", true, 1, 6);
        drawHorizontalLine(tp2, "TP2", "#0d9488", true, 1, 6);
        drawHorizontalLine(tp3, "TP3", "#0d9488", true, 1, 6);
        drawHorizontalLine(tp4, "TP4", "#0284c7", true, 1, 6);
        drawHorizontalLine(setup.stopLossPrice, "SL", "#dc2626", true, 1, 6);
      }

      // Directional arrow at the entry candle
      const lastCandle = candles[candles.length - 1];
      const arrowXRaw = timeScale.timeToCoordinate(lastCandle.time as UTCTimestamp);
      const arrowYRaw = series.priceToCoordinate(setup.entryPrice);
      if (arrowXRaw != null && arrowYRaw != null) {
        const arrowX = arrowXRaw as unknown as number;
        const arrowY = arrowYRaw as unknown as number;
        const arrow = document.createElement("div");
        arrow.textContent = isLong ? "▲" : "▼";
        arrow.style.position = "absolute";
        arrow.style.left = `${arrowX - 6}px`;
        arrow.style.top = `${isLong ? arrowY + 18 : arrowY - 32}px`;
        arrow.style.color = isLong ? "#10b981" : "#f43f5e";
        arrow.style.fontSize = "22px";
        arrow.style.pointerEvents = "none";
        arrow.style.textShadow = "0 2px 4px rgba(0,0,0,0.5)";
        host.appendChild(arrow);
      }
    }
  }, [selectedPair]);

  useEffect(() => {
    if (!containerRef.current) return;
    const theme = palette();

    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: theme.bg },
        textColor: theme.text,
        fontFamily: "var(--font-inter), ui-sans-serif, system-ui, sans-serif",
      },
      grid: { vertLines: { color: theme.grid }, horzLines: { color: theme.grid } },
      crosshair: { mode: CrosshairMode.Normal },
      width: containerRef.current.clientWidth,
      height: containerRef.current.clientHeight || 480,
      timeScale: { timeVisible: true, secondsVisible: false, borderColor: theme.border },
      rightPriceScale: { borderColor: theme.border },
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

    chart.timeScale().subscribeVisibleLogicalRangeChange(() => drawBoxes());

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
        layout: { background: { type: ColorType.Solid, color: next.bg }, textColor: next.text },
        grid: { vertLines: { color: next.grid }, horzLines: { color: next.grid } },
        rightPriceScale: { borderColor: next.border },
        timeScale: { borderColor: next.border },
      } as any);
      drawBoxes();
    });
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });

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

  // ---- LOAD SAVED AI SIGNALS FROM HISTORY (always keeps at least 1 most recent) ----
  const loadHistorySignals = useCallback(async (pair: string, tf: string) => {
    try {
      const res = await fetch(
        `/api/signals/history?pair=${encodeURIComponent(pair)}&tf=${encodeURIComponent(tf)}`,
        { cache: "no-store" },
      );
      const data = await res.json();
      if (!res.ok || !data.ok) return;

      const all: any[] = data.signals ?? [];
      if (all.length === 0) return;

      const sorted = [...all].sort((a, b) => {
        const ta = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const tb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return tb - ta;
      });

      const tfSeconds = TF_SECONDS[tf] ?? 300;
      const tfWindowMs = tfSeconds * 10 * 1000;
      const maxAgeMs = Math.min(3 * 60 * 60 * 1000, tfWindowMs);
      const cutoff = Date.now() - maxAgeMs;

      const filtered = sorted.filter((s, idx) => {
        if (idx === 0) return true;
        const created = s.createdAt ? new Date(s.createdAt).getTime() : 0;
        return Number.isFinite(created) && created >= cutoff;
      });

      const historySignals = filtered.map((s: any) => ({
        pair: s.pair,
        direction: s.direction,
        zone: s.zone,
        entryPrice: s.entry,
        stopLossPrice: s.stopLoss,
        takeProfit1Price: s.takeProfit1,
        takeProfit2Price: s.takeProfit2,
        takeProfit3Price: s.takeProfit3,
        takeProfit4Price: s.takeProfit4,
        fibonacci: s.fibonacci,
        institutional: s.institutional,
        notes: s.notes,
        orderType: s.orderType,
        signalLabel: s.signalLabel,
        confidence: s.confidence,
        confidenceScore: s.score,
        fromHistory: true,
      }));

      if (historySignals.length > 0) {
        const existing = activeSetupRef.current;
        const seen = new Set(existing.map((e) => `${e.direction}-${e.entryPrice}`));
        const merged = [...existing];
        for (const s of historySignals) {
          const k = `${s.direction}-${s.entryPrice}`;
          if (!seen.has(k)) {
            merged.push(s);
            seen.add(k);
          }
        }
        activeSetupRef.current = merged;
        drawBoxes();
      }
    } catch {}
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
        setCandleCount(0);
        setLastPrice(null);
        setPrevClose(null);
      }

      try {
        const res = await fetch(
          `/api/test-candles?pair=${encodeURIComponent(selectedPair)}&tf=${timeframe}&overlays=1`,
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
        const ov: Overlays = json.overlays ?? computeOverlays(selectedPair, candles);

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

        if (fit) chartRef.current?.timeScale().fitContent();

        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            if (cancelled) return;
            candlesReadyRef.current = true;
            drawBoxes();
            lastOverlayAtRef.current = Date.now();
            setLastPrice(candles[candles.length - 1].close);
            setPrevClose(candles.length > 1 ? candles[candles.length - 2].close : null);
            setCandleCount(candles.length);
            setLastUpdate(new Date());
            setLoading(false);
            onDataLoadedRef.current?.({ pair: selectedPair, timeframe, candleCount: candles.length });

            const histKey = `${selectedPair}|${timeframe}`;
            if (historyLoadedKeyRef.current !== histKey) {
              historyLoadedKeyRef.current = histKey;
              loadHistorySignals(selectedPair, timeframe);
            }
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
  }, [selectedPair, timeframe, drawBoxes, clearChartVisuals, loadHistorySignals]);

  const runAnalyze = useCallback(
    async (silent: boolean) => {
      if (analyzing || loading || error || candleCount === 0) return;
      if (!silent && (!feedFresh || analyzing)) return;
      analysisControllerRef.current?.abort();
      const controller = new AbortController();
      const sequence = ++analysisSequenceRef.current;
      analysisControllerRef.current = controller;
      const pair = selectedPair;
      const tf = timeframe;
      const timeout = setTimeout(() => controller.abort(), 45000);

      if (!silent) setAnalyzing(true);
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
          .filter((signal: any) => Number.isFinite(signal?.entryPrice))
          .map((signal: any) => {
            const safeZone = signal.zone || {
              top: signal.entryPrice + 0.0001,
              bottom: signal.entryPrice - 0.0001,
              formedAt: Date.now() - 60000,
            };
            return { ...signal, zone: safeZone, pair };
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
            data.signal ? (data.signal as any) : null,
            data.message ?? "",
          );
          speakVoice(narration.message, { rate: 1.05 });
        }
      };

      try {
        const res = await fetch("/api/analyze-chart", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: controller.signal,
          body: JSON.stringify({ pair, timeframe: tf, autoSave: silent }),
        });
        const text = await res.text();
        const data = text
          ? (() => {
              try {
                return JSON.parse(text);
              } catch {
                return null;
              }
            })()
          : null;
        if (sequence !== analysisSequenceRef.current) return;

        if (!res.ok) {
          if (!silent) {
            setAnalyzeError(data?.message || data?.error || `Analysis failed (HTTP ${res.status}).`);
          }
          return;
        }
        if (!data) {
          if (!silent) setAnalyzeError("The analysis service returned an invalid response.");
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
            const narration = generateAnalysisNarration(null, data.message ?? "No valid setup.");
            speakVoice(narration.message, { rate: 1.05 });
          }
          return;
        }
        if (data.status !== "signal") {
          if (!silent) setAnalyzeError(data.message || "The analysis service returned an invalid response.");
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
          if (!silent) setAnalyzing(false);
        }
      }
    },
    [analyzing, loading, error, candleCount, feedFresh, selectedPair, timeframe, drawBoxes, voiceSupported, speakVoice],
  );

  const handleAnalyze = useCallback(() => {
    runAnalyze(false);
  }, [runAnalyze]);

  const applyTick = useCallback(
    (price: number, source: string) => {
      const series = candleSeriesRef.current;
      const candles = candlesRef.current;
      if (!series || candles.length === 0 || !Number.isFinite(price) || price <= 0) return false;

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
        const ov = computeOverlays(selectedPair, candles);
        overlaysRef.current = ov;
        lastOverlayAtRef.current = nowMs;
        drawBoxes();
      }

      setLastPrice(price);
      setPrevClose(candles.length > 1 ? candles[candles.length - 2].close : bar.open);
      setTickSource(source);
      setTickStatus("live");
      setLastTickAt(new Date(nowMs));
      lastTickAtRef.current = nowMs;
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
    [selectedPair, timeframe, drawBoxes, voiceSupported, speakVoice, runAnalyze],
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
        const res = await fetch(`/api/tick?pair=${encodeURIComponent(selectedPair)}`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = await res.json();
        if (stopped || json?.pair !== selectedPair) return;
        const price = Number(json.price);
        const fetchedAge = Date.now() - Number(json.fetchedAt);
        const sourceAge = json.time != null ? Date.now() - Number(json.time) * 1000 : 0;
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
            if (style.backgroundColor && style.backgroundColor !== "rgba(0, 0, 0, 0)") {
              ctx.fillStyle = style.backgroundColor;
              ctx.fillRect(x, y, width, height);
            }
            const bw = Math.max(1, Number.parseFloat(style.borderTopWidth || "0") * scaleX);
            if (style.borderTopStyle && style.borderTopStyle !== "none") {
              ctx.strokeStyle = style.borderTopColor || style.color || "#fff";
              ctx.lineWidth = bw;
              ctx.setLineDash(
                style.borderTopStyle === "dashed"
                  ? [4 * scaleX, 4 * scaleX]
                  : []
              );
              ctx.strokeRect(x, y, width, height);
              ctx.setLineDash([]);
            }
            const textContent = el.textContent || "";
            if (textContent) {
              const fontSize = Number.parseFloat(style.fontSize || "9") * scaleX;
              ctx.font = `${style.fontWeight || "600"} ${fontSize}px sans-serif`;
              ctx.fillStyle = style.color || "#fff";
              ctx.textBaseline = "top";
              ctx.fillText(textContent, x + 4 * scaleX, y + 2 * scaleY);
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
        setActionError("Could not capture the chart. Please try again.");
        return;
      }
      const filename = `${selectedPair.replace("/", "")}-${timeframe}-${Date.now()}.png`;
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
      setActionError("Could not save the screenshot. Please try again.");
    }
  };

  const change = lastPrice != null && prevClose != null ? lastPrice - prevClose : null;
  const changePct = change != null && prevClose ? (change / prevClose) * 100 : null;
  const feedLabel =
    !online || !networkOnline
      ? "Offline"
      : feedFresh
        ? "Live"
        : tickStatus === "connecting"
          ? "Connecting"
          : "Stale";

  const s = analysis?.signal;
  const signals = analysis?.signals?.length ? analysis.signals : s ? [s] : [];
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
            historyLoadedKeyRef.current = "";
          }}
          className="h-9 rounded-lg border border-border bg-background px-3 text-sm font-semibold text-foreground outline-none focus:ring-2 focus:ring-primary/40"
        >
          {PAIR_GROUPS.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.pairs.map((p) => (
                <option key={p} value={p}>{p}</option>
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
                historyLoadedKeyRef.current = "";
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
          {isFullscreen ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
          {isFullscreen ? "Exit" : "Fullscreen"}
        </button>

        <div className="ml-auto flex items-center gap-3">
          <div className="flex items-center gap-1.5">
            <span
              className={`h-2 w-2 rounded-full ${
                error ? "bg-destructive" : feedFresh ? "bg-emerald-500" : "bg-warning"
              }`}
            />
            <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
              {error ? "Offline" : `${feedLabel}${feedFresh ? ` · ${tickSource}` : ""}`}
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
              {lastPrice != null ? formatPrice(selectedPair, lastPrice) : "—"}
            </div>
            <div className="flex items-center justify-end gap-1 text-[11px] text-muted-foreground">
              {change != null && (change >= 0 ? <TrendingUp className="h-3 w-3" /> : <TrendingDown className="h-3 w-3" />)}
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

      <div className={`relative flex-1 ${isFullscreen ? "min-h-0" : ""}`}>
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

      <div
        className={`flex flex-wrap items-center gap-2 border-t border-border bg-surface/60 px-3 py-3 ${
          isFullscreen ? "shrink-0" : ""
        }`}
      >
        <button
          onClick={handleAnalyze}
          disabled={!feedFresh || analyzing || loading || !!error || candleCount === 0}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-sm font-semibold text-white shadow-glow transition hover:opacity-95 disabled:opacity-60"
        >
          {analyzing ? <Loader2 className="h-4 w-4 animate-spin" /> : <ScanSearch className="h-4 w-4" />}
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
                      `TradeVault APA AI activated with ${voiceGender} voice. I will watch for Invalidation X, BOS breaks, and POI retests, and tell you exactly when to enter, wait, or exit.`,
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
              {voiceEnabled ? <Volume2 className="h-4 w-4" /> : <VolumeX className="h-4 w-4" />}
              <span
                className={`h-2 w-2 rounded-full ${
                  voiceEnabled
                    ? voiceSpeaking
                      ? "bg-emerald-500 animate-pulse"
                      : "bg-emerald-500"
                    : "bg-muted-foreground"
                }`}
              />
              {voiceEnabled ? (voiceSpeaking ? "Speaking…" : "AI ON") : "AI OFF"}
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
        <div className="border-t border-border bg-background px-4 py-4 max-h-[500px] overflow-y-auto">
          <div className="mb-3 flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-foreground">
                {analysis.pair} · {analysis.timeframe} · APA Sniper
              </h3>
              <p className="text-xs text-muted-foreground">
                {signals.length > 1
                  ? `${signals.length} trades`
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
                ? `${signals.length} TRADES`
                : s?.signalLabel || (analysis.status === "neutral" ? "NO TRADE" : "SIGNAL")}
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
                No trade
              </div>
              <p className="text-foreground">{analysis.message || "No valid APA setup at this time."}</p>
            </div>
          )}

          {analysis.status === "signal" &&
            signals.map((signal) => {
              const rows: Array<{ label: string; value: any; tone: string; suffix?: string }> = [
                { label: "Entry", value: signal.entryPrice, tone: "text-foreground" },
                { label: "Stop loss", value: signal.stopLossPrice, tone: "text-rose-600 dark:text-rose-400" },
                ...(signal.takeProfit1Price != null
                  ? [{ label: "TP1 · 1:3", value: signal.takeProfit1Price, tone: "text-emerald-600 dark:text-emerald-400" }]
                  : []),
                ...(signal.takeProfit2Price != null
                  ? [{ label: "TP2 · 1:4", value: signal.takeProfit2Price, tone: "text-emerald-600 dark:text-emerald-400" }]
                  : []),
                ...(signal.takeProfit3Price != null
                  ? [{ label: "TP3 · 1:5", value: signal.takeProfit3Price, tone: "text-emerald-600 dark:text-emerald-400" }]
                  : []),
                ...(signal.takeProfit4Price != null
                  ? [{ label: "TP4 · 1:6.5", value: signal.takeProfit4Price, tone: "text-sky-600 dark:text-sky-400" }]
                  : []),
                { label: "Risk", value: signal.riskPips, tone: "text-foreground", suffix: " pips" },
              ];

              return (
                <div
                  key={signal.setupId || `${signal.signalLabel}-${signal.entryPrice}`}
                  className="mb-3 rounded-xl border border-border bg-card p-3"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span
                      className={`text-sm font-extrabold ${
                        signal.direction === "long"
                          ? "text-emerald-600 dark:text-emerald-400"
                          : "text-rose-600 dark:text-rose-400"
                      }`}
                    >
                      {signal.signalLabel}
                    </span>
                    {signal.institutional?.pattern && (
                      <span className="rounded-full bg-muted px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-muted-foreground">
                        APA · {signal.institutional.pattern}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                    {rows.map((item) => (
                      <div
                        key={item.label}
                        className={`rounded-lg border bg-background px-3 py-2 ${
                          item.label.startsWith("TP4") ? "border-sky-500/40" : "border-border"
                        }`}
                      >
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-muted-foreground">
                          {item.label}
                        </div>
                        <div className={`text-sm font-bold tabular-nums ${item.tone}`}>
                          {item.suffix
                            ? `${item.value ?? 0}${item.suffix}`
                            : typeof item.value === "string"
                              ? item.value
                              : formatPrice(analysis.pair, Number(item.value))}
                        </div>
                      </div>
                    ))}
                  </div>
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
        </div>
      )}
    </div>
  );
}