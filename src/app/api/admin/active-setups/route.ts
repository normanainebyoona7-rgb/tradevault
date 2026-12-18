// src/app/api/admin/active-setups/route.ts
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

export async function GET() {
  const session = await requireAdmin();
  if (!session) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await dbConnect();
  const setups = await ActiveSetup.find({ status: "active" })
    .sort({ createdAt: -1 })
    .lean();
  return NextResponse.json({ setups });
}