// src/app/api/upgrade-request/route.ts
import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth/session";
import { dbConnect } from "@/lib/db/mongodb";
import UpgradeRequest from "@/lib/models/upgrade-request";

function getUserId(session: any): string {
  return String(
    session?.userId ||
      session?.id ||
      session?.user?._id ||
      session?._id ||
      "",
  );
}

// ---- POST: user submits an upgrade request ----
// Body: { requestedTier: "vip" | "vvip", paymentProof?: string }
export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    await dbConnect();
    const body = await request.json().catch(() => null);
    if (!body) {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }

    const requestedTier = String(body.requestedTier || "").toLowerCase();
    if (requestedTier !== "vip" && requestedTier !== "vvip") {
      return NextResponse.json({ error: "Invalid tier" }, { status: 400 });
    }

    const userId = getUserId(session);
    if (!userId) {
      return NextResponse.json({ error: "Invalid session" }, { status: 400 });
    }
    const userEmail = String((session as any)?.email ?? "");

    // Prevent duplicate pending requests
    const existing: any = await UpgradeRequest.findOne({
      userId,
      status: "pending",
    })
      .select("_id")
      .lean();

    if (existing && existing._id) {
      return NextResponse.json(
        {
          error: "You already have a pending upgrade request.",
          requestId: existing._id,
        },
        { status: 409 },
      );
    }

    const reqDoc = await UpgradeRequest.create({
      userId,
      userEmail,
      requestedTier,
      paymentProof: String(body.paymentProof || ""),
      status: "pending",
    });

    return NextResponse.json({
      ok: true,
      message: "Upgrade request submitted. Waiting for admin approval.",
      requestId: reqDoc._id,
    });
  } catch (error: any) {
    console.error("Upgrade request error:", error);
    return NextResponse.json(
      { error: "Request failed", message: error?.message ?? String(error) },
      { status: 500 },
    );
  }
}

// ---- GET: user sees their own request history ----
export async function GET() {
  try {
    const session = await getSession();
    if (!session) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    await dbConnect();
    const userId = getUserId(session);
    if (!userId) {
      return NextResponse.json({ error: "Invalid session" }, { status: 400 });
    }
    const requests = await UpgradeRequest.find({ userId })
      .sort({ createdAt: -1 })
      .lean();
    return NextResponse.json({ requests });
  } catch (error: any) {
    console.error("Upgrade request list error:", error);
    return NextResponse.json({ error: "Failed to load" }, { status: 500 });
  }
}