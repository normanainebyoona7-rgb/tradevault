import { NextResponse } from "next/server";

export async function GET() {
  try {
    const res = await fetch("https://nfs.faireconomy.media/ff_calendar_thisweek.json", {
      next: { revalidate: 3600 }
    });

    if (!res.ok) throw new Error("Failed to fetch news");
    
    const data = await res.json();
    
    const highImpact = data
      .filter((item: any) => 
        (item.impact === "High") && 
        ["USD", "EUR", "GBP", "XAU"].includes(item.country) &&
        (item.title.includes("CPI") || item.title.includes("PPI") || item.title.includes("NFP") || item.title.includes("FOMC") || item.title.includes("Non-Farm"))
      )
      .slice(0, 5)
      .map((item: any) => ({
        event: `${item.country} ${item.title}`,
        next_release: item.date,
        impact: "high"
      }));

    return NextResponse.json(highImpact);
  } catch (error) {
    console.error("News fetch error:", error);
    return NextResponse.json([
      { event: "US CPI (Mock)", next_release: new Date(Date.now() + 86400000).toISOString(), impact: "high" },
      { event: "US NFP (Mock)", next_release: new Date(Date.now() + 172800000).toISOString(), impact: "high" }
    ]);
  }
}