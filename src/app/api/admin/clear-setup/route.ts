// src/app/api/admin/clear-setup/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import ActiveSetup from "@/lib/models/active-setup";

async function requireAdmin() {
  const session = await getSession();
  if (!session) return null;
  const email = String((session as any)?.email ?? "");
  const isAdmin =
    (session as any)?.isAdmin === true || (email && isAdminEmail(email));
  if (!isAdmin) return null;
  return session;
}

export async function POST(request: Request) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await dbConnect();
  const body = await request.json().catch(() => null);
  const pair = String(body?.pair || "");
  if (!pair) return NextResponse.json({ error: "Missing pair" }, { status: 400 });

  const result = await ActiveSetup.updateMany(
    { pair, status: "active" },
    { $set: { status: "closed", closeReason: "manual", closedAt: new Date() } },
  );

  return NextResponse.json({ ok: true, pair, closed: result.modifiedCount });
}