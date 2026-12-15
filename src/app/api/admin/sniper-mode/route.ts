// src/app/api/admin/sniper-mode/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import { getGlobalConfig } from "@/lib/models/config";

async function requireAdmin() {
  const session = await getSession();
  if (!session) return null;
  const email = String((session as any)?.email ?? "");
  const isAdmin =
    (session as any)?.isAdmin === true || (email && isAdminEmail(email));
  if (!isAdmin) return null;
  return session;
}

export async function GET() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await dbConnect();
  const cfg = await getGlobalConfig();
  return NextResponse.json({ sniperMode: cfg.sniperMode });
}

export async function POST(request: Request) {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await dbConnect();
  const body = await request.json().catch(() => null);
  const mode = String(body?.sniperMode || "");
  if (mode !== "scoring" && mode !== "strict") {
    return NextResponse.json({ error: "Invalid mode" }, { status: 400 });
  }

  const cfg = await getGlobalConfig();
  cfg.sniperMode = mode;
  await cfg.save();

  return NextResponse.json({ ok: true, sniperMode: cfg.sniperMode });
}