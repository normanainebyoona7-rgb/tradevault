// src/app/api/admin/users/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import User from "@/lib/models/user";
import UpgradeRequest from "@/lib/models/upgrade-request";
import bcrypt from "bcryptjs";

async function requireAdmin() {
  const session = await getSession();
  if (!session) return null;
  const email = String((session as any)?.email ?? "");
  const isAdmin =
    (session as any)?.isAdmin === true || (email && isAdminEmail(email));
  if (!isAdmin) return null;
  return session;
}

// ---- GET: list users + pending requests + all requests ----
export async function GET() {
  const session = await requireAdmin();
  if (!session) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await dbConnect();
  const users = await User.find({})
    .select(
      "name email tier banned bannedReason bannedAt plan planExpiry tradesUsed tradesLimit analysisCountTotal createdAt",
    )
    .sort({ createdAt: -1 })
    .lean();

  const pending = await UpgradeRequest.find({ status: "pending" })
    .sort({ createdAt: -1 })
    .lean();

  const requests = await UpgradeRequest.find({})
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();

  return NextResponse.json({ users, pending, requests });
}

// ---- POST: create / ban / unban / delete / setTier ----
export async function POST(request: Request) {
  const session = await requireAdmin();
  if (!session) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await dbConnect();
  const body = await request.json().catch(() => null);
  if (!body) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const action = String(body.action || "");

  // ---- Create a new user (Add user modal sends { name, email, password, tier } with no action) ----
  if (!action && body.email && body.password) {
    try {
      const email = String(body.email).toLowerCase().trim();
      const existing = await User.findOne({ email }).lean();
      if (existing) {
        return NextResponse.json({ error: "Email already exists" }, { status: 409 });
      }

      const hashed =
        typeof body.password === "string" && body.password.startsWith("$2")
          ? body.password
          : await bcrypt.hash(String(body.password), 10);

      const tier = ["free", "vip", "vvip"].includes(String(body.tier))
        ? String(body.tier)
        : "free";

      const created = await User.create({
        name: String(body.name || "User"),
        email,
        password: hashed,
        tier,
        plan: tier === "vvip" ? "VVIP" : tier === "vip" ? "VIP" : "Free Trial",
      });

      return NextResponse.json({
        ok: true,
        user: { _id: created._id, name: created.name, email: created.email, tier: created.tier },
      });
    } catch (error: any) {
      console.error("Admin create user error:", error);
      return NextResponse.json(
        { error: error?.message ?? "Failed to create user" },
        { status: 500 },
      );
    }
  }

  // ---- Other actions require userId ----
  if (!body.userId) {
    return NextResponse.json({ error: "Missing fields" }, { status: 400 });
  }
  const userId = String(body.userId);

  if (action === "ban") {
    await User.updateOne(
      { _id: userId },
      {
        $set: {
          banned: true,
          bannedReason: String(body.reason || ""),
          bannedAt: new Date(),
        },
      },
    );
    return NextResponse.json({ ok: true });
  }

  if (action === "unban") {
    await User.updateOne(
      { _id: userId },
      { $set: { banned: false, bannedReason: "", bannedAt: null } },
    );
    return NextResponse.json({ ok: true });
  }

  if (action === "delete") {
    await User.deleteOne({ _id: userId });
    await UpgradeRequest.deleteMany({ userId });
    return NextResponse.json({ ok: true });
  }

  if (action === "setTier") {
    const tier = String(body.tier || "").toLowerCase();
    if (tier !== "free" && tier !== "vip" && tier !== "vvip") {
      return NextResponse.json({ error: "Invalid tier" }, { status: 400 });
    }
    await User.updateOne({ _id: userId }, { $set: { tier } });
    return NextResponse.json({ ok: true, tier });
  }

  return NextResponse.json({ error: "Unknown action" }, { status: 400 });
}