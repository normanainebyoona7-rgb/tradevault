"use client";

import { useEffect, useState } from "react";
import { Newspaper, Bell, AlertCircle, CheckCircle2 } from "lucide-react";

interface NewsItem {
  event: string;
  next_release: string;
  impact?: string;
}

export function SidebarNews() {
  const [news, setNews] = useState<NewsItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [subscribed, setSubscribed] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/news")
      .then((res) => res.json())
      .then((data) => setNews(Array.isArray(data) ? data : []))
      .catch(() => setError("Failed to load news"))
      .finally(() => setLoading(false));

    if (typeof window !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.ready.then((reg) => {
        reg.pushManager.getSubscription().then((sub) => setSubscribed(!!sub));
      });
    }
  }, []);

  const urlBase64ToUint8Array = (base64String: string) => {
    const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; ++i) out[i] = raw.charCodeAt(i);
    return out;
  };

  const subscribeToPush = async () => {
    setError(null);
    try {
      if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
        setError("Push notifications are not supported in this browser.");
        return;
      }

      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setError("Notification permission denied.");
        return;
      }

      const reg = await navigator.serviceWorker.ready;
      const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
      if (!publicKey) {
        setError("VAPID public key missing.");
        return;
      }

      const sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey),
      });

      const res = await fetch("/api/push/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: sub }),
      });

      if (!res.ok) {
        setError("Failed to save subscription.");
        return;
      }

      setSubscribed(true);
    } catch (err: any) {
      console.error("Push subscribe failed:", err);
      setError(err?.message ?? "Subscription failed.");
    }
  };

  if (loading) {
    return (
      <div className="p-4 text-xs text-muted-foreground animate-pulse">
        Loading news calendar…
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 p-4">
      <h3 className="flex items-center gap-2 text-sm font-bold text-foreground">
        <Newspaper className="h-4 w-4 text-primary" /> Economic Calendar
      </h3>

      {news.length === 0 && (
        <p className="text-xs text-muted-foreground">No upcoming high-impact news.</p>
      )}

      <div className="flex flex-col gap-2">
        {news.map((item, idx) => (
          <div
            key={idx}
            className="rounded-lg border border-border bg-card p-3 text-xs transition-colors hover:border-primary/30"
          >
            <div className="flex items-center justify-between font-semibold text-primary">
              <span className="flex items-center gap-1.5">
                {item.impact === "high" && (
                  <AlertCircle className="h-3.5 w-3.5 text-rose-500" />
                )}
                {item.event}
              </span>
              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                {new Date(item.next_release).toLocaleDateString(undefined, {
                  month: "short",
                  day: "numeric",
                })}
              </span>
            </div>
            <div className="mt-1.5 flex items-center justify-between text-muted-foreground">
              <span>
                {new Date(item.next_release).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
              </span>
              <span className="text-[10px] font-semibold uppercase text-rose-500">
                {item.impact === "high" ? "High Impact" : ""}
              </span>
            </div>
          </div>
        ))}
      </div>

      {error && (
        <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-600 dark:text-rose-400">
          {error}
        </p>
      )}

      {!subscribed ? (
        <button
          onClick={subscribeToPush}
          className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg bg-primary/10 px-3 py-2 text-xs font-semibold text-primary transition-colors hover:bg-primary/20"
        >
          <Bell className="h-3.5 w-3.5" /> Enable News Alerts
        </button>
      ) : (
        <div className="mt-2 flex items-center justify-center gap-2 rounded-lg bg-emerald-500/10 px-3 py-2 text-xs font-semibold text-emerald-500">
          <CheckCircle2 className="h-3.5 w-3.5" /> Alerts Enabled
        </div>
      )}
    </div>
  );
}