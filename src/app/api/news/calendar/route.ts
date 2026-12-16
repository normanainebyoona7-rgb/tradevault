// src/app/api/news/calendar/route.ts
import { NextResponse } from "next/server";
import {
  getEconomicCalendar,
  analyzeNews,
} from "@/lib/news/economic-calendar";

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const importance = searchParams.get("importance") as
      | "low"
      | "medium"
      | "high"
      | null;
    const countries = searchParams.get("countries") ?? undefined;

    const result = await getEconomicCalendar({
      importance: importance ?? "high",
      countries,
    });

    const recommendation = analyzeNews(result.events);

    return NextResponse.json({
      ok: true,
      count: result.events.length,
      fetchedAt: result.fetchedAt,
      events: result.events,
      recommendation,
    });
  } catch (error: any) {
    return NextResponse.json(
      { ok: false, error: error?.message ?? "Failed to load calendar" },
      { status: 500 },
    );
  }
}