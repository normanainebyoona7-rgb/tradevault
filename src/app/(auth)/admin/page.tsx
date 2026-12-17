"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  ArrowLeft,
  BarChart3,
  Check,
  CirclePause,
  Eye,
  Gem,
  Loader2,
  Lock,
  Plus,
  Settings,
  Shield,
  Trash2,
  UserX,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";

const PANEL =
  "rounded-2xl border border-border bg-card p-5 shadow-card";
const INPUT =
  "h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:ring-2 focus:ring-primary/40";
const LABEL = "mb-1.5 block text-sm font-semibold";
const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-2 rounded-lg bg-brand-gradient px-4 py-2 text-sm font-semibold text-white disabled:opacity-60";
const BTN_SECONDARY =
  "inline-flex items-center justify-center gap-2 rounded-lg border border-border px-3.5 py-2 text-sm font-semibold text-foreground hover:bg-accent";
const BTN_DANGER =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-500/40 px-3 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-400";
const BTN_CHIP =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold hover:bg-accent";
const BADGE =
  "inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-semibold text-muted-foreground";
const POSITIVE =
  "inline-flex items-center rounded-full bg-emerald-500/15 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400";
const NEGATIVE =
  "inline-flex items-center rounded-full bg-rose-500/15 px-2 py-0.5 text-[11px] font-semibold text-rose-700 dark:text-rose-400";
const TH =
  "whitespace-nowrap px-3 py-3 text-left sm:px-4";
const TD = "px-3 py-3 sm:px-4";
const TABLE = "w-full min-w-[560px] text-sm";
const THEAD =
  "border-b border-border bg-surface text-xs uppercase tracking-wide text-muted-foreground";
const TBODY = "border-b border-border last:border-0";

type Tab =
  | "apa"
  | "users"
  | "analytics"
  | "activity";

function Section({
  title,
  children,
  icon: Icon,
}: {
  title: string;
  children: React.ReactNode;
  icon: LucideIcon;
}) {
  return (
    <section className="rounded-xl border border-border bg-muted/40 p-4">
      <h3 className="mb-3 flex items-center gap-2 text-sm font-bold">
        <Icon className="h-4 w-4 text-primary" />
        {title}
      </h3>
      {children}
    </section>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
}: {
  icon: LucideIcon;
  label: string;
  value: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="mb-2 flex h-8 w-8 items-center justify-center rounded-lg bg-accent text-primary">
        <Icon className="h-4 w-4" />
      </div>
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-2xl font-bold">{value}</p>
    </div>
  );
}

function tierClass(tier?: string) {
  if (tier === "vvip") return POSITIVE;
  if (tier === "vip") return BADGE;
  return BADGE;
}

export default function AdminPage() {
  const [isChecking, setIsChecking] = useState(true);
  const [isAdmin, setIsAdmin] = useState(false);

  const [activeTab, setActiveTab] = useState<Tab>("apa");

  const [users, setUsers] = useState<any[]>([]);
  const [pendingRequests, setPendingRequests] = useState<any[]>([]);
  const [analyticsData, setAnalyticsData] = useState<any>(null);
  const [activityData, setActivityData] = useState<any>(null);

  const [loadingUsers, setLoadingUsers] = useState(false);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [loadingActivity, setLoadingActivity] = useState(false);

  const [activityError, setActivityError] = useState("");
  const [userActionNotice, setUserActionNotice] = useState("");

  const [showAddUser, setShowAddUser] = useState(false);
  const [newUser, setNewUser] = useState({
    name: "",
    email: "",
    password: "",
    tier: "free",
  });

  const [aiEnabled, setAiEnabled] = useState(true);
  const [aiDisabledMessage, setAiDisabledMessage] = useState("");
  const [aiSaving, setAiSaving] = useState(false);
  const [aiNotice, setAiNotice] = useState("");

  const loadUsers = async () => {
    setLoadingUsers(true);

    try {
      const response = await fetch("/api/admin/users");
      const data = await response.json();

      if (response.ok) {
        setUsers(data.users ?? []);
        setPendingRequests(data.pending ?? []);
      }
    } catch (error) {
      console.error("Failed to load users:", error);
    } finally {
      setLoadingUsers(false);
    }
  };

  const loadAnalytics = async () => {
    setLoadingAnalytics(true);

    try {
      const response = await fetch("/api/admin/analytics");
      const data = await response.json();

      if (response.ok) {
        setAnalyticsData(data);
      }
    } catch (error) {
      console.error("Failed to load analytics:", error);
    } finally {
      setLoadingAnalytics(false);
    }
  };

  const loadActivity = async () => {
    setLoadingActivity(true);
    setActivityError("");

    try {
      const response = await fetch("/api/admin/activity");
      const data = await response.json();

      if (!response.ok) {
        setActivityError(data.error || "Failed to load activity");
        return;
      }

      setActivityData(data);
    } catch (error: any) {
      setActivityError(error?.message || "Failed to load activity");
    } finally {
      setLoadingActivity(false);
    }
  };

  const loadAiToggle = async () => {
    try {
      const response = await fetch("/api/admin/ai-toggle");
      const data = await response.json();

      if (response.ok) {
        setAiEnabled(!!data.aiEnabled);
        setAiDisabledMessage(data.aiDisabledMessage ?? "");
      }
    } catch (error) {
      console.error("Failed to load AI settings:", error);
    }
  };

  const saveAiToggle = async (nextEnabled: boolean) => {
    setAiSaving(true);
    setAiNotice("");

    try {
      const response = await fetch("/api/admin/ai-toggle", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          aiEnabled: nextEnabled,
          aiDisabledMessage,
        }),
      });

      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || "Failed to save");
      }

      setAiEnabled(!!data.aiEnabled);
      setAiDisabledMessage(data.aiDisabledMessage ?? "");

      setAiNotice(
        nextEnabled
          ? "AI analysis enabled."
          : "AI analysis disabled."
      );
    } catch (error: any) {
      setAiNotice(error?.message || "Failed to save");
    } finally {
      setAiSaving(false);
    }
  };

  const handleAddUser = async () => {
    setUserActionNotice("");

    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(newUser),
      });

      const data = await response.json();

      if (!response.ok) {
        setUserActionNotice(data.error || "Failed to add user");
        return;
      }

      setShowAddUser(false);
      setNewUser({
        name: "",
        email: "",
        password: "",
        tier: "free",
      });

      setUserActionNotice("User added successfully.");
      loadUsers();
    } catch (error: any) {
      setUserActionNotice(error?.message || "Failed to add user");
    }
  };

  const adminUserAction = async (payload: any) => {
    setUserActionNotice("");

    try {
      const response = await fetch("/api/admin/users", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });

      const data = await response.json();

      if (!response.ok) {
        setUserActionNotice(data.error || "Action failed");
        return;
      }

      setUserActionNotice("Action completed.");
      loadUsers();
    } catch (error: any) {
      setUserActionNotice(error?.message || "Action failed");
    }
  };

  const setUserTier = (
    userId: string,
    tier: "free" | "vip" | "vvip"
  ) => {
    adminUserAction({
      action: "setTier",
      userId,
      tier,
    });
  };

  const deleteUser = (userId: string) => {
    if (
      !window.confirm(
        "Delete this user permanently? This cannot be undone."
      )
    ) {
      return;
    }

    adminUserAction({
      action: "delete",
      userId,
    });
  };

  const toggleBan = (
    userId: string,
    currentlyBanned: boolean
  ) => {
    if (currentlyBanned) {
      adminUserAction({
        action: "unban",
        userId,
      });
      return;
    }

    const reason =
      window.prompt("Reason for ban (optional):") ?? "";

    adminUserAction({
      action: "ban",
      userId,
      reason,
    });
  };

  const handleUpgradeAction = async (
    requestId: string,
    action: "approve" | "reject"
  ) => {
    setUserActionNotice("");

    try {
      const response = await fetch(
        "/api/admin/approve-upgrade",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            requestId,
            action,
          }),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        setUserActionNotice(data.error || "Action failed");
        return;
      }

      setUserActionNotice(
        action === "approve"
          ? "Request approved."
          : "Request rejected."
      );

      loadUsers();
    } catch (error: any) {
      setUserActionNotice(error?.message || "Action failed");
    }
  };

  useEffect(() => {
    const checkAdmin = async () => {
      try {
        const response = await fetch("/api/session");
        const data = await response.json();

        setIsAdmin(!!data.user?.isAdmin);
      } catch (error) {
        console.error("Admin check failed:", error);
      } finally {
        setIsChecking(false);
      }
    };

    checkAdmin();
  }, []);

  useEffect(() => {
    if (!isAdmin) return;

    loadUsers();
    loadAnalytics();
    loadAiToggle();
  }, [isAdmin]);

  useEffect(() => {
    if (!isAdmin || activeTab !== "activity") return;

    loadActivity();

    const interval = window.setInterval(
      loadActivity,
      30000
    );

    return () => window.clearInterval(interval);
  }, [isAdmin, activeTab]);

  const TABS: {
    id: Tab;
    label: string;
    icon: LucideIcon;
  }[] = [
    {
      id: "apa",
      label: "APA study",
      icon: Eye,
    },
    {
      id: "users",
      label: `Users (${users.length})`,
      icon: Users,
    },
    {
      id: "analytics",
      label: "Analytics",
      icon: BarChart3,
    },
    {
      id: "activity",
      label: "Activity",
      icon: Activity,
    },
  ];

  if (isChecking) {
    return (
      <div className="mx-auto w-full max-w-6xl">
        <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-border px-6 py-10 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" />
          Checking administrator access...
        </div>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="mx-auto w-full max-w-6xl">
        <div className="flex flex-col items-center gap-3 rounded-2xl border border-border bg-card px-6 py-14 text-center shadow-card">
          <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-rose-500/10 text-rose-600">
            <Lock className="h-6 w-6" />
          </div>

          <h1 className="text-2xl font-bold">
            Access denied
          </h1>

          <p className="text-sm text-muted-foreground">
            This area is restricted to administrators.
          </p>

          <Link href="/dashboard" className={BTN_SECONDARY}>
            <ArrowLeft className="h-4 w-4" />
            Go to dashboard
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-6xl space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Admin panel
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Platform management and APA study configuration
          </p>
        </div>

        <div className="flex items-center gap-2 rounded-full border border-border bg-card px-3 py-1.5 text-xs font-semibold">
          <Settings className="h-3.5 w-3.5 text-primary" />
          Administrator
        </div>
      </header>

      <section
        className={`${PANEL} ${
          aiEnabled
            ? "border-emerald-500/30"
            : "border-rose-500/40 bg-rose-500/5"
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Shield className="h-4 w-4 text-primary" />
            <h2 className="text-base font-bold">
              AI analysis: {aiEnabled ? "ENABLED" : "DISABLED"}
            </h2>
            <span className={aiEnabled ? POSITIVE : NEGATIVE}>
              {aiEnabled ? "ON" : "OFF"}
            </span>
          </div>

          <button
            onClick={() => saveAiToggle(!aiEnabled)}
            disabled={aiSaving}
            className={aiEnabled ? BTN_DANGER : BTN_PRIMARY}
          >
            {aiSaving ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Shield className="h-4 w-4" />
            )}

            {aiEnabled
              ? "Disable AI analysis"
              : "Enable AI analysis"}
          </button>
        </div>

        <div className="mt-3">
          <label className={LABEL}>
            Message shown when AI is disabled
          </label>

          <input
            className={INPUT}
            value={aiDisabledMessage}
            onChange={(e) =>
              setAiDisabledMessage(e.target.value)
            }
            placeholder="AI analysis is temporarily disabled."
          />
        </div>

        {aiNotice && (
          <p className="mt-2 text-xs text-muted-foreground">
            {aiNotice}
          </p>
        )}
      </section>

      <nav className="flex flex-wrap gap-2">
        {TABS.map((tab) => {
          const Icon = tab.icon;

          return (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition ${
                activeTab === tab.id
                  ? "bg-primary text-primary-foreground"
                  : "bg-muted text-muted-foreground hover:text-foreground"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {activeTab === "apa" && (
        <div className="space-y-4">
          <div className={PANEL}>
            <div className="mb-2 flex items-center gap-2">
              <Eye className="h-4 w-4 text-primary" />
              <h2 className="text-base font-bold">
                APA horizontal-level study
              </h2>
            </div>

            <p className="text-sm text-muted-foreground">
              This section documents the evidence an APA analysis
              should examine. It does not generate trade instructions
              or submit orders.
            </p>
          </div>

          <Section
            title="1. Market structure"
            icon={Activity}
          >
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                Identify visible swing highs and swing lows.
              </li>
              <li>
                Classify the observed structure as higher highs,
                higher lows, lower highs or lower lows.
              </li>
              <li>
                Distinguish a candle-close break from a wick
                crossing a level.
              </li>
              <li>
                Record whether the chart is trending or ranging.
              </li>
            </ul>
          </Section>

          <Section
            title="2. Horizontal levels"
            icon={BarChart3}
          >
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                Mark clearly visible swing highs and swing lows.
              </li>
              <li>
                Identify repeated reactions around the same
                horizontal price area.
              </li>
              <li>
                Distinguish established levels from arbitrary
                lines drawn through price.
              </li>
              <li>
                Record the timeframe on which each level is
                visible.
              </li>
            </ul>
          </Section>

          <Section
            title="3. Liquidity and price behaviour"
            icon={Eye}
          >
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                Record whether price visibly moves beyond a
                previously established swing level.
              </li>
              <li>
                Check whether price returns back across that
                level.
              </li>
              <li>
                Separate an observed sweep from an assumed
                liquidity event.
              </li>
            </ul>
          </Section>

          <Section
            title="4. Confirmation evidence"
            icon={Check}
          >
            <ul className="space-y-2 text-sm text-muted-foreground">
              <li>
                Check for a clear candle-close structure break.
              </li>
              <li>
                Record whether the move has meaningful
                displacement.
              </li>
              <li>
                Check whether a retest is actually visible.
              </li>
              <li>
                Do not label an incomplete sequence as
                confirmed.
              </li>
            </ul>
          </Section>

          <Section
            title="5. Strict review"
            icon={Shield}
          >
            <p className="mb-3 text-sm text-muted-foreground">
              A strict educational review should mark the
              analysis incomplete whenever essential evidence
              is missing.
            </p>

            <div className="space-y-2">
              {[
                "Market structure is identifiable.",
                "Relevant horizontal levels are visible.",
                "Liquidity behaviour is supported by candles.",
                "A structure break is confirmed by candle close.",
                "Retest behaviour is visible.",
                "The analysis has no contradictory evidence.",
              ].map((item) => (
                <div
                  key={item}
                  className="flex items-start gap-2 rounded-lg border border-border bg-background p-3 text-sm"
                >
                  <CirclePause className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                  <span>{item}</span>
                </div>
              ))}
            </div>

            <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-700 dark:text-amber-400">
              This is a review checklist, not a validated
              automated strategy. Passing the checklist does
              not establish that a future market outcome is
              predictable.
            </p>
          </Section>
        </div>
      )}

      {activeTab === "users" && (
        <div className="space-y-4">
          {pendingRequests.length > 0 && (
            <div className={PANEL}>
              <h2 className="mb-3 text-base font-bold">
                Pending upgrade requests ({pendingRequests.length})
              </h2>

              <div className="overflow-x-auto">
                <table className={TABLE}>
                  <thead>
                    <tr className={THEAD}>
                      <th className={TH}>User</th>
                      <th className={TH}>Tier</th>
                      <th className={TH}>Proof</th>
                      <th className={TH}>Actions</th>
                    </tr>
                  </thead>

                  <tbody>
                    {pendingRequests.map((req: any) => (
                      <tr key={req._id} className={TBODY}>
                        <td className={TD}>
                          <p className="font-semibold">
                            {req.userEmail}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {req.userId}
                          </p>
                        </td>

                        <td className={TD}>
                          <span className={BADGE}>
                            {String(req.requestedTier).toUpperCase()}
                          </span>
                        </td>

                        <td className={`${TD} max-w-[180px] truncate`}>
                          {req.paymentProof || "—"}
                        </td>

                        <td className={TD}>
                          <div className="flex gap-1.5">
                            <button
                              onClick={() =>
                                handleUpgradeAction(req._id, "approve")
                              }
                              className={BTN_CHIP}
                            >
                              <Check className="h-3.5 w-3.5" />
                              Approve
                            </button>

                            <button
                              onClick={() =>
                                handleUpgradeAction(req._id, "reject")
                              }
                              className={BTN_DANGER}
                            >
                              <X className="h-3.5 w-3.5" />
                              Reject
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setShowAddUser(true)}
              className={BTN_PRIMARY}
            >
              <Plus className="h-4 w-4" />
              Add user
            </button>

            <button
              onClick={loadUsers}
              className={BTN_CHIP}
            >
              <Activity className="h-3.5 w-3.5" />
              Refresh
            </button>

            {loadingUsers && (
              <Loader2 className="h-4 w-4 animate-spin" />
            )}
          </div>

          {userActionNotice && (
            <p className="text-xs text-muted-foreground">
              {userActionNotice}
            </p>
          )}

          <div className="overflow-x-auto rounded-2xl border border-border bg-card">
            <table className={TABLE}>
              <thead>
                <tr className={THEAD}>
                  <th className={TH}>User</th>
                  <th className={TH}>Tier</th>
                  <th className={TH}>Status</th>
                  <th className={TH}>Actions</th>
                </tr>
              </thead>

              <tbody>
                {users.map((user: any) => (
                  <tr key={user._id} className={TBODY}>
                    <td className={TD}>
                      <p className="font-semibold">
                        {user.name || "Unknown"}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {user.email}
                      </p>
                    </td>

                    <td className={TD}>
                      <span className={tierClass(user.tier)}>
                        {(user.tier || "free").toUpperCase()}
                      </span>
                    </td>

                    <td className={TD}>
                      {user.banned ? (
                        <span className={NEGATIVE}>BANNED</span>
                      ) : (
                        <span className={POSITIVE}>ACTIVE</span>
                      )}
                    </td>

                    <td className={TD}>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          onClick={() =>
                            setUserTier(user._id, "vip")
                          }
                          className={BTN_CHIP}
                        >
                          VIP
                        </button>

                        <button
                          onClick={() =>
                            setUserTier(user._id, "vvip")
                          }
                          className={BTN_CHIP}
                        >
                          <Gem className="h-3.5 w-3.5" />
                          VVIP
                        </button>

                        <button
                          onClick={() =>
                            setUserTier(user._id, "free")
                          }
                          className={BTN_CHIP}
                        >
                          Free
                        </button>

                        <button
                          onClick={() =>
                            toggleBan(user._id, !!user.banned)
                          }
                          className={BTN_DANGER}
                        >
                          <UserX className="h-3.5 w-3.5" />
                          {user.banned ? "Unban" : "Ban"}
                        </button>

                        <button
                          onClick={() => deleteUser(user._id)}
                          className={BTN_DANGER}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}

                {users.length === 0 && !loadingUsers && (
                  <tr>
                    <td
                      colSpan={4}
                      className="px-6 py-10 text-center text-sm text-muted-foreground"
                    >
                      No users yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {activeTab === "analytics" && (
        <div className="space-y-5">
          {loadingAnalytics && (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading analytics...
            </p>
          )}

          {analyticsData && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <StatCard
                  icon={Users}
                  label="Total users"
                  value={analyticsData.platformStats?.totalUsers ?? 0}
                />

                <StatCard
                  icon={Activity}
                  label="Total trades"
                  value={analyticsData.platformStats?.totalTrades ?? 0}
                />

                <StatCard
                  icon={BarChart3}
                  label="Total signals"
                  value={analyticsData.platformStats?.totalSignals ?? 0}
                />

                <StatCard
                  icon={Gem}
                  label="Platform P&L"
                  value={`$${analyticsData.platformStats?.totalPnL ?? 0}`}
                />
              </div>

              <div className="overflow-x-auto rounded-2xl border border-border bg-card">
                <h3 className="border-b border-border px-5 py-4 font-bold">
                  User performance
                </h3>

                <table className={TABLE}>
                  <thead>
                    <tr className={THEAD}>
                      <th className={TH}>User</th>
                      <th className={TH}>Tier</th>
                      <th className={TH}>Trades</th>
                      <th className={TH}>Win rate</th>
                      <th className={TH}>P&L</th>
                      <th className={TH}>Profit factor</th>
                    </tr>
                  </thead>

                  <tbody>
                    {(analyticsData.userPerformance ?? []).map(
                      (user: any) => (
                        <tr key={user.userId} className={TBODY}>
                          <td className={TD}>
                            <p className="font-semibold">
                              {user.name}
                            </p>
                            <p className="text-xs text-muted-foreground">
                              {user.email}
                            </p>
                          </td>

                          <td className={TD}>
                            <span className={tierClass(user.tier)}>
                              {(user.tier || "free").toUpperCase()}
                            </span>
                          </td>

                          <td className={TD}>
                            {user.totalTrades}
                          </td>

                          <td className={TD}>
                            {user.winRate}%
                          </td>

                          <td className={TD}>
                            ${user.totalPnL}
                          </td>

                          <td className={TD}>
                            {user.profitFactor?.toFixed(2) ?? "0.00"}
                          </td>
                        </tr>
                      )
                    )}

                    {(analyticsData.userPerformance ?? []).length === 0 && (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-6 py-10 text-center text-sm text-muted-foreground"
                        >
                          No performance data yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {activeTab === "activity" && (
        <div className="space-y-4">
          <div className={PANEL}>
            <div className="flex items-center justify-between gap-2">
              <h2 className="flex items-center gap-2 font-bold">
                <Eye className="h-4 w-4 text-primary" />
                Analysis usage
              </h2>

              <button
                onClick={loadActivity}
                className={BTN_CHIP}
              >
                {loadingActivity ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Activity className="h-3.5 w-3.5" />
                )}
                Refresh
              </button>
            </div>

            <p className="mt-1 text-xs text-muted-foreground">
              Automatically refreshes every 30 seconds while this
              tab is open.
            </p>

            {activityError && (
              <p className="mt-3 text-xs text-rose-600">
                {activityError}
              </p>
            )}
          </div>

          {activityData && (
            <>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <StatCard
                  icon={Activity}
                  label="Analyses today"
                  value={(activityData.perUser ?? []).reduce(
                    (sum: number, user: any) =>
                      sum + (user.today ?? 0),
                    0
                  )}
                />

                <StatCard
                  icon={BarChart3}
                  label="Last 7 days"
                  value={(activityData.daily ?? []).reduce(
                    (sum: number, day: any) =>
                      sum + (day.count ?? 0),
                    0
                  )}
                />

                <StatCard
                  icon={Users}
                  label="Active users (7d)"
                  value={(activityData.perUser ?? []).filter(
                    (user: any) => (user.week ?? 0) > 0
                  ).length}
                />
              </div>

              <div className="overflow-x-auto rounded-2xl border border-border bg-card">
                <h3 className="border-b border-border px-5 py-4 font-bold">
                  Per-user usage
                </h3>

                <table className={TABLE}>
                  <thead>
                    <tr className={THEAD}>
                      <th className={TH}>User</th>
                      <th className={TH}>Tier</th>
                      <th className={TH}>Today</th>
                      <th className={TH}>7 days</th>
                      <th className={TH}>Total</th>
                      <th className={TH}>Last analysis</th>
                    </tr>
                  </thead>

                  <tbody>
                    {(activityData.perUser ?? []).map((user: any) => (
                      <tr key={user.email} className={TBODY}>
                        <td className={TD}>
                          <p className="font-semibold">
                            {user.name || user.email}
                          </p>
                          <p className="text-xs text-muted-foreground">
                            {user.email}
                          </p>
                        </td>

                        <td className={TD}>
                          <span className={tierClass(user.tier)}>
                            {(user.tier || "free").toUpperCase()}
                          </span>
                        </td>

                        <td className={TD}>{user.today}</td>
                        <td className={TD}>{user.week}</td>
                        <td className={TD}>{user.total}</td>

                        <td className={TD}>
                          {user.lastAt
                            ? new Date(user.lastAt).toLocaleString()
                            : "Never"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="overflow-x-auto rounded-2xl border border-border bg-card">
                <h3 className="border-b border-border px-5 py-4 font-bold">
                  Recent analysis activity
                </h3>

                <table className={TABLE}>
                  <thead>
                    <tr className={THEAD}>
                      <th className={TH}>When</th>
                      <th className={TH}>User</th>
                      <th className={TH}>Pair</th>
                      <th className={TH}>Timeframe</th>
                      <th className={TH}>Direction</th>
                    </tr>
                  </thead>

                  <tbody>
                    {(activityData.recentAlerts ?? []).map(
                      (event: any) => (
                        <tr key={event._id} className={TBODY}>
                          <td className={TD}>
                            {new Date(event.createdAt).toLocaleString()}
                          </td>

                          <td className={TD}>
                            {event.userName || event.userEmail}
                          </td>

                          <td className={TD}>{event.pair}</td>
                          <td className={TD}>{event.timeframe}</td>
                          <td className={TD}>
                            <span className={BADGE}>
                              {event.direction || "—"}
                            </span>
                          </td>
                        </tr>
                      )
                    )}

                    {(activityData.recentAlerts ?? []).length === 0 && (
                      <tr>
                        <td
                          colSpan={5}
                          className="px-6 py-10 text-center text-sm text-muted-foreground"
                        >
                          No activity yet.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}

      {showAddUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-border bg-card p-5 shadow-card">
            <div className="mb-4 flex items-center justify-between">
              <h3 className="font-bold">Add new user</h3>

              <button
                onClick={() => setShowAddUser(false)}
                className={BTN_SECONDARY}
                aria-label="Close"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <label className={LABEL}>Name</label>
                <input
                  className={INPUT}
                  value={newUser.name}
                  onChange={(e) =>
                    setNewUser({
                      ...newUser,
                      name: e.target.value,
                    })
                  }
                />
              </div>

              <div>
                <label className={LABEL}>Email</label>
                <input
                  type="email"
                  className={INPUT}
                  value={newUser.email}
                  onChange={(e) =>
                    setNewUser({
                      ...newUser,
                      email: e.target.value,
                    })
                  }
                />
              </div>

              <div>
                <label className={LABEL}>Password</label>
                <input
                  type="password"
                  className={INPUT}
                  value={newUser.password}
                  onChange={(e) =>
                    setNewUser({
                      ...newUser,
                      password: e.target.value,
                    })
                  }
                />
              </div>

              <div>
                <label className={LABEL}>Tier</label>
                <select
                  className={INPUT}
                  value={newUser.tier}
                  onChange={(e) =>
                    setNewUser({
                      ...newUser,
                      tier: e.target.value,
                    })
                  }
                >
                  <option value="free">Free</option>
                  <option value="vip">VIP</option>
                  <option value="vvip">VVIP</option>
                </select>
              </div>
            </div>

            <div className="mt-4 flex gap-3">
              <button
                onClick={handleAddUser}
                className={`${BTN_PRIMARY} flex-1`}
              >
                Add user
              </button>

              <button
                onClick={() => setShowAddUser(false)}
                className={`${BTN_SECONDARY} flex-1`}
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}