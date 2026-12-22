import { NextResponse } from "next/server";
import { adminGuard, usersById } from "@/lib/admin";
import { loadCostReport } from "@/lib/build-costs";
import { priceTable, sandboxPricePerSecond } from "@/lib/costs";

export const dynamic = "force-dynamic";

// GET ?days=7|30|90 -> what builds cost Build_Core (AI tokens + sandbox time), admins only.
export async function GET(req: Request) {
  const g = await adminGuard();
  if (g.res) return g.res;
  const asked = Number(new URL(req.url).searchParams.get("days"));
  const days = [7, 30, 90].includes(asked) ? asked : 30;
  const report = await loadCostReport(days);
  const users = await usersById(report.builds.map((b) => b.userId));
  const { prices, warnings } = priceTable(process.env);
  // just the setting: importing lib/sandbox here would pull its file-system code into this route
  const mode = (process.env.VERIFY_SANDBOX || "off").trim().toLowerCase();
  return NextResponse.json(
    {
      ...report,
      builds: report.builds.map((b) => ({ ...b, email: users.get(b.userId)?.email ?? null })),
      prices,
      priceWarnings: warnings,
      sandbox: { mode, usdPerMinute: sandboxPricePerSecond(mode, process.env) * 60 },
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
