// src/app/api/admin/approve-upgrade/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { isAdminEmail } from "@/lib/admin";
import { dbConnect } from "@/lib/db/mongodb";
import User from "@/lib/models/user";
import UpgradeRequest from "@/lib/models/upgrade-request";

async function requireAdmin() {
  const session = await getSession();
  if (!session) return null;
  const email = String((session as any)?.email ?? "");
  const isAdmin =
    (session as any)?.isAdmin === true || (email && isAdminEmail(email));
  if (!isAdmin) return null;
  return session;
}

// ---- POST: admin approves or rejects a pending request ----
// Body: { requestId: string, action: "approve" | "reject" }
export async function POST(request: Request) {
  const session = await requireAdmin();
  if (!session) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await dbConnect();
  const body = await request.json().catch(() => null);
  if (!body?.requestId || !body?.action) {
    return NextResponse.json({ error: "Missing fields" }, { status: 400 });
  }

  const action = String(body.action);
  if (action !== "approve" && action !== "reject") {
    return NextResponse.json({ error: "Invalid action" }, { status: 400 });
  }

  const reqDoc = await UpgradeRequest.findById(body.requestId);
  if (!reqDoc) {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }
  if (reqDoc.status !== "pending") {
    return NextResponse.json(
      { error: `Request already ${reqDoc.status}` },
      { status: 409 },
    );
  }

  const reviewerEmail = String((session as any)?.email ?? "admin");
  reqDoc.reviewedBy = reviewerEmail;
  reqDoc.reviewedAt = new Date();

  if (action === "approve") {
    await User.updateOne(
      { _id: reqDoc.userId },
      { $set: { tier: reqDoc.requestedTier } },
    );
    reqDoc.status = "approved";
  } else {
    reqDoc.status = "rejected";
  }
  await reqDoc.save();

  return NextResponse.json({
    ok: true,
    status: reqDoc.status,
    userId: reqDoc.userId,
    tier: action === "approve" ? reqDoc.requestedTier : undefined,
  });
}