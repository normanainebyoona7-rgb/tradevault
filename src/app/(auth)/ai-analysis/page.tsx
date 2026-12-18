
"use client";

import { useEffect, useState } from "react";
import {
  Activity,
  BarChart3,
  Crosshair,
  Layers3,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  Waves,
} from "lucide-react";

import {
  LiveChart,
  type ViewerRole,
} from "@/components/charts/LiveChart";

const ENGINE_CHECKS = [
  {
    icon: Layers3,
    title: "Horizontal support and resistance",
    body: "Studies historical price reactions to identify meaningful horizontal support and resistance levels.",
  },
  {
    icon: Waves,
    title: "Liquidity observations",
    body: "Examines historical highs, lows and sweep behaviour around important price levels.",
  },
  {
    icon: Crosshair,
    title: "Market structure",
    body: "Studies confirmed swing points, structural breaks and historical retest behaviour.",
  },
  {
    icon: Activity,
    title: "Advanced price action",
    body: "Combines confirmed swing structure, CHoCH/BOS, trendline context and candle confirmation instead of relying on one pattern.",
  },
  {
    icon: BarChart3,
    title: "Volume profile",
    body: "Estimates POC, value area high and low from available 1-minute OHLCV bars; it is not trade-level footprint data.",
  },
  {
    icon: BarChart3,
    title: "Fibonacci study",
    body: "Calculates historical Fibonacci reference levels from confirmed swing points when sufficient data exists.",
  },
  {
    icon: ScanSearch,
    title: "Multi-timeframe context",
    body: "Compares historical market structure across the available timeframes.",
  },
  {
    icon: ShieldCheck,
    title: "Evidence and data quality",
    body: "Reports supporting observations, confidence and data limitations instead of inventing confirmations.",
  },
];

export default function AIAnalysisPage() {
  const [userTier, setUserTier] = useState<string>("free");
  const [viewerRole, setViewerRole] = useState<ViewerRole>("free");

  useEffect(() => {
    fetch("/api/session")
      .then((res) => res.json())
      .then((data) => {
        if (!data.user) return;

        const tier = (data.user.tier || "free").toLowerCase();

        setUserTier(tier);

        if (data.user.isAdmin) {
          setViewerRole("admin");
        } else if (tier === "vvip") {
          setViewerRole("vvip");
        } else if (tier === "vip") {
          setViewerRole("vip");
        } else {
          setViewerRole("free");
        }
      })
      .catch(() => {});
  }, []);

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            APA chart analysis
          </h1>

          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Historical chart analysis using horizontal price levels,
            market structure, liquidity observations, APA pattern
            classification and multi-timeframe context.
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold">
          <Sparkles className="h-3.5 w-3.5 text-primary" />
          Plan:{" "}
          <span className="uppercase text-primary">
            {userTier}
          </span>
        </div>
      </div>

      <LiveChart
        initialPair="XAU/USD"
        viewerRole={viewerRole}
      />

      <section className="rounded-2xl border border-border bg-card p-5 shadow-card">
        <div className="mb-4 flex items-center gap-2">
          <ScanSearch className="h-4 w-4 text-primary" />

          <h2 className="text-base font-bold tracking-tight">
            What the APA engine analyzes
          </h2>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {ENGINE_CHECKS.map((check) => {
            const Icon = check.icon;

            return (
              <div
                key={check.title}
                className="rounded-xl border border-border bg-background p-4"
              >
                <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-primary">
                  <Icon className="h-4 w-4" />
                </div>

                <h3 className="text-sm font-semibold">
                  {check.title}
                </h3>

                <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                  {check.body}
                </p>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
