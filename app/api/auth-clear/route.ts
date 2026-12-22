import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { sameOrigin } from "@/lib/same-origin";

export const dynamic = "force-dynamic";

/**
 * Removes EVERY login cookie of this site (all Auth.js / next-auth names, including the
 * "__Secure-" ones and the split ".0 / .1" pieces of a big session cookie). The landing page calls
 * this before a new sign-in, so no leftover login of another account can survive.
 */
export async function POST(req: Request) {
  // "/api/auth-clear" starts with "/api/auth", so proxy.ts lets it through like the Auth.js callbacks; check here that
  // the request came from this site's own pages, or any other site could log the user out.
  if (!sameOrigin(req)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const jar = await cookies();
  const removed: string[] = [];
  for (const c of jar.getAll()) {
    if (/authjs|next-auth/i.test(c.name)) {
      jar.delete(c.name);
      removed.push(c.name);
    }
  }
  return NextResponse.json({ ok: true, removed });
}
