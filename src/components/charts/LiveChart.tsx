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

function numericValue(value: unknown): number | null {
  const parsed = Number(value);

  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

// ---------------------------------------------------------------------------
// APA horizontal-level overlay
//
// Reads the fields that `buildInstitutionalSignal` in src/lib/signal.ts
// actually emits, including the new `institutional.smc` block:
//   institutional.horizontalLevel / horizontalLevelType   (legacy)
//   institutional.breakOfStructure { level }               (legacy)
//   institutional.liquiditySweep { level, extreme }        (legacy)
//   institutional.smc.structureM5  { kind, direction, level, aligned }
//   institutional.smc.structureM15 { kind, direction, level, aligned }
//   setup.zone.top / setup.zone.bottom
// ---------------------------------------------------------------------------
function getApaLevels(setup: ChartSetup): Array<{
  price: number;
  label: string;
  color: string;
  dashed: boolean;
}> {
  const inst: any = setup.institutional ?? {};
  const smc: any = inst.smc ?? {};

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
    if (levels.some((level) => Math.abs(level.price - price) < 0.00000001)) return;
    levels.push({ price, label, color, dashed });
  };

  // Legacy horizontal reference level (kept for backwards compat)
  const levelType =
    typeof inst.horizontalLevelType === "string"
      ? inst.horizontalLevelType.toUpperCase()
      : "LEVEL";
  add(inst.horizontalLevel, `APA ${levelType} LEVEL`, "#0d9488");

  // Legacy break of structure
  add(inst.breakOfStructure?.level, "BREAK LEVEL", "#d97706");

  // New SMC structure — M5
  add(
    smc.structureM5?.aligned ? smc.structureM5?.level : null,
    `${smc.structureM5?.kind ?? "BOS"} ${smc.structureM5?.direction ?? ""}`.trim(),
    "#d97706",
  );
  // New SMC structure — M15
  add(
    smc.structureM15?.aligned ? smc.structureM15?.level : null,
    `${smc.structureM15?.kind ?? "BOS"} ${smc.structureM15?.direction ?? ""} (M15)`.trim(),
    "#f59e0b",
  );

  // Legacy liquidity sweep
  add(inst.liquiditySweep?.level, "SWEEP LEVEL", "#8b5cf6");
  add(inst.liquiditySweep?.extreme, "SWEEP EXTREME", "#8b5cf6");

  // POI zone edges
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

  // ---- Layer visibility toggles (all defaults except pivots/sessions/indicators)
  const [layers, setLayers] = useState({
    zones: true,
    fvg: true,
    orderBlocks: true,
    sweeps: true,
    smcZones: true,
    liquidityPools: true,
    structure: true,
    volumeProfile: true,
    premiumDiscount: true,
    pivots: false,
    sessions: false,
    indicators: false,
  });
  const layersRef = useRef(layers);
  layersRef.current = layers;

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
    const ov = overlaysRef.current;
    const L = layersRef.current;

    if (!host) return;

    host.innerHTML = "";

    if (!chart || !series || !candlesReadyRef.current || !candles.length) {
      return;
    }

    const timeScale = chart.timeScale();
    const right = timeScale.width();
    const theme = palette();
    const pairForLabels = activeSetupRef.current[0]?.pair || selectedPair;

    // ---- horizontal line helper (unchanged behaviour) --------------------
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
      tag.textContent = `${label} ${formatPrice(pairForLabels, price)}`;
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

    // ---- box helper ------------------------------------------------------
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

    // ---- marker helper ---------------------------------------------------
    const drawPriceMarker = (
      price: number,
      label: string,
      color: string,
      shape: "up" | "down" | "dot",
      x: number,
    ) => {
      const yRaw = series.priceToCoordinate(price);
      if (yRaw == null) return;

      const y = yRaw as unknown as number;

      const marker = document.createElement("span");
      marker.style.position = "absolute";
      marker.style.left = `${x}px`;
      marker.style.top = `${y - 6}px`;
      marker.style.color = color;
      marker.style.fontSize = "11px";
      marker.style.fontWeight = "900";
      marker.style.pointerEvents = "none";
      marker.style.textShadow = "0 0 2px rgba(0,0,0,0.6)";
      marker.textContent =
        shape === "up" ? "▲" : shape === "down" ? "▼" : "●";
      host.appendChild(marker);

      if (label) {
        const tag = document.createElement("span");
        tag.textContent = label;
        tag.style.position = "absolute";
        tag.style.left = `${x + 12}px`;
        tag.style.top = `${y - 7}px`;
        tag.style.fontSize = "9px";
        tag.style.fontWeight = "800";
        tag.style.color = color;
        tag.style.background = theme.dark ? "#0b1512cc" : "#ffffffcc";
        tag.style.border = `1px solid ${color}`;
        tag.style.borderRadius = "3px";
        tag.style.padding = "0 3px";
        tag.style.pointerEvents = "none";
        host.appendChild(tag);
      }
    };

    // ---- legacy position box (kept for APA setup visuals) ----------------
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

    // ====================================================================
    // 1. Volume Profile (background layer — draw first)
    // ====================================================================
    if (L.volumeProfile && ov?.volumeProfile) {
      const vp = ov.volumeProfile;
      const bins = Array.isArray(vp.bins) ? vp.bins : [];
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

        drawHorizontalLine(
          vp.poc,
          `POC (${vp.source === "feed-volume" ? "real" : "proxy"})`,
          "#eab308",
          false,
          2,
        );
        drawHorizontalLine(vp.vah, "VAH", "#eab308", true, 1);
        drawHorizontalLine(vp.val, "VAL", "#eab308", true, 1);
      }
    }

    // ====================================================================
    // 2. S&D zones (M5 + M15)
    // ====================================================================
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
          { dashed: true, label: `S&D ${z.type.toUpperCase()} (M5)` },
        );
      }
    }
    const m15Zones = (analysis as any)?.mtf?.m15Zones;
    if (L.zones && Array.isArray(m15Zones) && m15Zones.length) {
      for (const z of m15Zones) {
        drawBox(
          z.top,
          z.bottom,
          0,
          right,
          z.type === "demand"
            ? "rgba(16,185,129,0.05)"
            : "rgba(244,63,94,0.05)",
          z.type === "demand" ? "#047857" : "#be123c",
          { dashed: true, label: `S&D ${z.type.toUpperCase()} (M15)` },
        );
      }
    }

    // ====================================================================
    // 3. FVG
    // ====================================================================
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

    // ====================================================================
    // 4. Order Blocks
    // ====================================================================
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

    // ====================================================================
    // 5. SMC supply/demand (purple)
    // ====================================================================
    if (L.smcZones && ov?.smcSupplyDemand?.length) {
      for (const z of ov.smcSupplyDemand as any[]) {
        const top = Math.max(z.top ?? z.high ?? 0, z.bottom ?? z.low ?? 0);
        const bottom = Math.min(z.top ?? z.high ?? 0, z.bottom ?? z.low ?? 0);
        if (!Number.isFinite(top) || !Number.isFinite(bottom) || top === bottom)
          continue;
        const isSupply = (z.type ?? z.kind ?? "supply") === "supply";
        drawBox(
          top,
          bottom,
          0,
          right,
          "rgba(168,85,247,0.08)",
          "#a855f7",
          { dashed: true, label: `SMC ${isSupply ? "Supply" : "Demand"}` },
        );
      }
    }

    // ====================================================================
    // 6. Liquidity sweeps (markers)
    // ====================================================================
    if (L.sweeps && ov?.liquiditySweeps?.length) {
      for (const s of ov.liquiditySweeps as any[]) {
        const level = Number(s.level ?? s.price ?? 0);
        if (!Number.isFinite(level) || level <= 0) continue;
        const side = s.side ?? s.kind ?? "";
        const isBuySide = side === "buy_side" || side === "high";
        drawPriceMarker(
          level,
          `${isBuySide ? "BSL" : "SSL"} sweep${s.reclaimed ? " ✓" : ""}`,
          "#8b5cf6",
          isBuySide ? "down" : "up",
          Math.max(0, right - 200),
        );
      }
    }

    // ====================================================================
    // 7. Liquidity pools (BSL/SSL horizontal)
    // ====================================================================
    if (L.liquidityPools && ov?.liquidityZones?.length) {
      for (const z of ov.liquidityZones as any[]) {
        const price =
          typeof z.price === "number"
            ? z.price
            : typeof z.top === "number" && typeof z.bottom === "number"
              ? (z.top + z.bottom) / 2
              : typeof z.top === "number"
                ? z.top
                : typeof z.bottom === "number"
                  ? z.bottom
                  : null;
        if (price == null || !Number.isFinite(price)) continue;
        const kind = (z.side ?? z.kind ?? z.type ?? "")
          .toString()
          .toLowerCase();
        const isBsl =
          kind.includes("buy") ||
          kind.includes("high") ||
          kind === "bsl";
        drawHorizontalLine(
          price,
          isBsl ? "BSL pool" : "SSL pool",
          "#7c3aed",
          true,
          1,
        );
      }
    }

    // ====================================================================
    // 8. BOS / CHoCH events
    // ====================================================================
    if (L.structure && ov?.structure?.events?.length) {
      for (const ev of ov.structure.events) {
        const level = Number(ev.level ?? 0);
        if (!Number.isFinite(level) || level <= 0) continue;
        const isBull = ev.direction === "bullish";
        drawHorizontalLine(
          level,
          `${ev.type} ${isBull ? "Bull" : "Bear"}`,
          isBull ? "#0ea5e9" : "#f97316",
          true,
          1,
        );
      }
    }

    // ====================================================================
    // 9. Premium / Discount band
    // ====================================================================
    if (L.premiumDiscount && ov?.premiumDiscount) {
      const pd = ov.premiumDiscount;
      drawBox(
        pd.rangeHigh,
        pd.rangeLow,
        0,
        right,
        "rgba(148,163,184,0.06)",
        "rgba(148,163,184,0.40)",
        { dashed: false },
      );
      drawHorizontalLine(pd.equilibrium, "EQ 50%", "#94a3b8", true, 1);
      drawHorizontalLine(pd.oteHigh, "OTE high", "#22d3ee", true, 1);
      drawHorizontalLine(pd.oteLow, "OTE low", "#22d3ee", true, 1);
    }

    // ====================================================================
    // 10. Pivots (optional)
    // ====================================================================
    if (L.pivots && ov?.pivots) {
      const p = ov.pivots;
      const rows: Array<[string, number, string]> = [
        ["PP", p.pp, "#f59e0b"],
        ["R1", p.r1, "#dc2626"],
        ["R2", p.r2, "#dc2626"],
        ["R3", p.r3, "#dc2626"],
        ["S1", p.s1, "#16a34a"],
        ["S2", p.s2, "#16a34a"],
        ["S3", p.s3, "#16a34a"],
      ];
      for (const [label, price, color] of rows) {
        drawHorizontalLine(price, `Pivot ${label}`, color, true, 1);
      }
    }

    // ====================================================================
    // 11. Sessions (optional)
    // ====================================================================
    if (L.sessions && ov?.sessions?.length) {
      for (const s of ov.sessions) {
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
          { dashed: true, label: `Session ${s.name.toUpperCase()}` },
        );
      }
    }

    // ====================================================================
    // 12. Signal setup + Fib + Entry/SL/TPs
    // ====================================================================
    for (const setup of activeSetupRef.current) {
      if (!Number.isFinite(setup.entryPrice)) continue;

      const isLong = setup.direction === "long";
      const levels = getApaLevels(setup);

      for (const level of levels) {
        drawHorizontalLine(
          level.price,
          level.label,
          level.color,
          level.dashed,
          1,
        );
      }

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
          isLong
            ? "rgba(16,185,129,0.12)"
            : "rgba(244,63,94,0.12)",
          isLong ? "#059669" : "#e11d48",
          { dashed: true, label: `POI ${isLong ? "Demand" : "Supply"}` },
        );
      }

      // Fibonacci levels
      const fib = setup.fibonacci;
      if (fib) {
        const fibRows: Array<[string, any, string]> = [
          ["Fib 0.5", fib.ret_0_5, "#94a3b8"],
          ["Fib 0.618", fib.ret_0_618, "#94a3b8"],
          ["Fib 1.272", fib.ext_1_272, "#0d9488"],
          ["Fib 1.618", fib.ext_1_618, "#0d9488"],
          ["Fib 2.0", fib.ext_2_0, "#0284c7"],
          ["Fib 2.618", fib.ext_2_618, "#0284c7"],
        ];
        for (const [label, price, color] of fibRows) {
          if (typeof price === "number") {
            drawHorizontalLine(price, label, color, true, 1);
          }
        }
      }

      const tp1 = setup.takeProfit1Price;
      const tp2 = setup.takeProfit2Price ?? tp1;
      const tp3 = setup.takeProfit3Price ?? tp2;
      const tp4 = setup.takeProfit4Price ?? tp3;

      const yEntryRaw = series.priceToCoordinate(setup.entryPrice);
      const ySLRaw = series.priceToCoordinate(setup.stopLossPrice);
      const yTP3Raw = series.priceToCoordinate(tp3);

      const yEntry =
        yEntryRaw == null ? null : (yEntryRaw as unknown as number);
      const ySL = ySLRaw == null ? null : (ySLRaw as unknown as number);
      const yTP3 = yTP3Raw == null ? null : (yTP3Raw as unknown as number);

      if (yEntry != null && ySL != null) {
        const boxLeft = Math.max(0, right * 0.42);
        const boxWidth = Math.max(90, right * 0.42);

        if (yTP3 != null) {
          drawPositionBox(
            yEntry,
            yTP3,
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

        drawHorizontalLine(
          setup.entryPrice,
          isLong ? "BUY LIMIT" : "SELL LIMIT",
          "#111827",
          false,
          2,
          boxLeft,
          boxWidth,
        );

        drawHorizontalLine(tp1, "TP1", "#0d9488", true, 1, boxLeft, boxWidth);
        drawHorizontalLine(tp2, "TP2", "#0d9488", true, 1, boxLeft, boxWidth);
        drawHorizontalLine(tp3, "TP3", "#0284c7", true, 1, boxLeft, boxWidth);
        if (tp4 !== tp3) {
          drawHorizontalLine(tp4, "TP4", "#0284c7", true, 1, boxLeft, boxWidth);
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
  }, [selectedPair, analysis]);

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

  // Redraw whenever a layer toggle changes
  useEffect(() => {
    drawBoxes();
  }, [layers, drawBoxes]);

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
            mtf: data.mtf,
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
              mtf: data.mtf,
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
              Number.parseFloat(style.borderTopWidth || "0") *
                scaleX,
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
                Number.parseFloat(style.fontSize || "9") *
                scaleX;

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
              ["indicators", "Indicators"],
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
              title={`Toggle ${label} on chart`}
            >
              {label}
            </button>
          ))}
        </div>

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
        APA analysis preview only. Entries, stop loss and targets are simulated
        levels, not executed orders or guaranteed outcomes.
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
              }> = [
                {
                  label: "Simulated entry",
                  value: signal.entryPrice,
                  tone: "text-foreground",
                },
                {
                  label: "Simulated stop loss",
                  value: signal.stopLossPrice,
                  tone: "text-rose-600 dark:text-rose-400",
                },
                ...(signal.takeProfit1Price != null
                  ? [
                      {
                        label: "TP1 · structure",
                        value: signal.takeProfit1Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
                      },
                    ]
                  : []),
                ...(signal.takeProfit2Price != null
                  ? [
                      {
                        label: "TP2 · liquidity",
                        value: signal.takeProfit2Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
                      },
                    ]
                  : []),
                ...(signal.takeProfit3Price != null
                  ? [
                      {
                        label: "TP3 · extension",
                        value: signal.takeProfit3Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
                      },
                    ]
                  : []),
                ...(signal.takeProfit4Price != null
                  ? [
                      {
                        label: "TP4 · extension",
                        value: signal.takeProfit4Price,
                        tone: "text-emerald-600 dark:text-emerald-400",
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

                  <div className="mt-3 rounded-lg border border-amber-500/20 bg-amber-500/5 px-3 py-2 text-[11px] text-muted-foreground">
                    Simulation only. This proposal does not place or manage
                    an order.
                  </div>
                </div>
              );
            })}
        </div>
      )}
    </div>
  );
}