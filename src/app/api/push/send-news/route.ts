import { NextResponse } from "next/server";
import * as webpush from "web-push";
import { dbConnect } from "@/lib/db/mongodb";
import PushSubscription from "@/lib/models/push-subscription";

const publicKey = process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
const privateKey = process.env.VAPID_PRIVATE_KEY;

if (publicKey && privateKey) {
  webpush.setVapidDetails(
    "mailto:admin@tradevault.app",
    publicKey,
    privateKey
  );
}

export async function GET(req: Request) {
  if (!publicKey || !privateKey) {
    return NextResponse.json({ error: "VAPID keys not configured" }, { status: 500 });
  }

  try {
    await dbConnect();
    const subscriptions = await PushSubscription.find({});
    if (subscriptions.length === 0) {
      return NextResponse.json({ ok: true, sent: 0, message: "No subscribers found. Click 'Enable Alerts' first." });
    }

    const { searchParams } = new URL(req.url);
    const title = searchParams.get("title") || "🔔 TradeVault Alert";
    const body = searchParams.get("body") || "High-impact news event incoming.";
    const url = searchParams.get("url") || "/dashboard";

    const payload = JSON.stringify({ title, body, url });
    let sent = 0;
    let removed = 0;

    for (const sub of subscriptions) {
      try {
        await webpush.sendNotification(sub.subscription, payload);
        sent++;
      } catch (err: any) {
        const code = err?.statusCode;
        if (code === 404 || code === 410) {
          await PushSubscription.deleteOne({ _id: sub._id });
          removed++;
        }
      }
    }

    return NextResponse.json({ ok: true, sent, removed });
  } catch (error: any) {
    console.error("Send news error:", error);
    return NextResponse.json({ error: "Send failed" }, { status: 500 });
  }
}