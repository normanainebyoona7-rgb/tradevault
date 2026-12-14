// src/lib/subscription.ts
import User from "@/lib/models/user";

export type Tier = "free" | "vip" | "vvip";

export interface SubscriptionPlan {
  id: "vip" | "vvip";
  name: string;
  tier: "vip" | "vvip";
  priceUGX: number;
  durationDays: number;
}

export const SUBSCRIPTION_PLANS: SubscriptionPlan[] = [
  { id: "vip", name: "VIP", tier: "vip", priceUGX: 100000, durationDays: 30 },
  { id: "vvip", name: "VVIP", tier: "vvip", priceUGX: 250000, durationDays: 30 },
];

export async function resolveTierFromDb(userId: string): Promise<Tier> {
  if (!userId) return "free";
  try {
    const user = await User.findById(userId).select("tier banned planExpiry").lean();
    if (!user) return "free";
    if ((user as any).banned) return "free";
    const expiry = (user as any).planExpiry;
    if (expiry && new Date(expiry).getTime() < Date.now()) return "free";
    const tier = (user as any).tier as Tier;
    return tier === "vip" || tier === "vvip" ? tier : "free";
  } catch {
    return "free";
  }
}

export function resolveTier(session: any): Tier {
  const tier = session?.tier ?? session?.user?.tier;
  if (tier === "vip" || tier === "vvip") return tier;
  return "free";
}

export function tierRank(tier: Tier): number {
  if (tier === "vvip") return 3;
  if (tier === "vip") return 2;
  return 1;
}

// free -> entry + SL only
// vip  -> entry + SL + TP1 + TP2
// vvip -> entry + SL + TP1..TP4 + risk management (if present)
export function gateSignal(payload: any, tier: Tier): any {
  if (!payload?.signal) return payload;

  const stripNotes = (notes: string[] | undefined, allowed: number) => {
    if (!Array.isArray(notes)) return notes;
    return notes.filter((n) => {
      const text = String(n).toUpperCase();
      if (text.includes("TP1")) return allowed >= 1;
      if (text.includes("TP2")) return allowed >= 2;
      if (text.includes("TP3")) return allowed >= 3;
      if (text.includes("TP4")) return allowed >= 4;
      return true;
    });
  };

  const applyToSignal = (sig: any) => {
    if (!sig) return sig;
    const out = { ...sig };

    if (tier === "free") {
      delete out.takeProfit1Price;
      delete out.takeProfit2Price;
      delete out.takeProfit3Price;
      delete out.takeProfit4Price;
      delete out.rewardPips;
      delete out.riskReward;
      delete out.positionSizing;
      delete out.riskManagement;
      out.notes = stripNotes(out.notes, 0);
      out.access = "free";
      out.upgradeMessage = "Upgrade to VIP to see Take Profit levels and risk management.";
    } else if (tier === "vip") {
      delete out.takeProfit3Price;
      delete out.takeProfit4Price;
      delete out.positionSizing;
      delete out.riskManagement;
      out.notes = stripNotes(out.notes, 2);
      out.access = "vip";
    } else {
      out.access = "vvip";
    }
    return out;
  };

  const out = { ...payload };
  if (out.signal) out.signal = applyToSignal(out.signal);
  if (Array.isArray(out.signals)) out.signals = out.signals.map(applyToSignal);
  return out;
}