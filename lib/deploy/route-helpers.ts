import "server-only";
// Shared by the /api/deploy routes: who is asking, may they deploy, and turning provider errors into clear answers.
import { NextResponse } from "next/server";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { reportError } from "@/lib/debug-agent";
import { DeployApiError } from "@/lib/deploy/http";
import { vercelClient, type VercelAuth } from "@/lib/deploy/vercel";
import { STANDARD_PRICE_LABEL } from "@/lib/plans";

export const json = (data: unknown, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "no-store" } });

/** Signed in, not blocked, on a paid plan (deploying is part of the paid plans, like Export ZIP and Push to GitHub). */
export async function deployer(): Promise<{ ok: true; userId: string; email: string } | { ok: false; res: NextResponse }> {
  const session = await auth();
  if (!session?.user?.id) return { ok: false, res: json({ error: "Please sign in first." }, 401) };
  const user = await db.user.findUnique({ where: { id: session.user.id }, select: { tier: true, blockedAt: true, email: true } });
  if (!user || user.blockedAt) return { ok: false, res: json({ error: "Not allowed." }, 403) };
  if (user.tier === "FREE") return { ok: false, res: json({ error: `Deploying is part of the paid plans. Upgrade to Standard (${STANDARD_PRICE_LABEL}).`, code: "PLAN_LOCKED" }, 403) };
  return { ok: true, userId: session.user.id, email: user.email };
}

export async function readBody(req: Request, max = 20_000): Promise<Record<string, unknown> | null> {
  const len = Number(req.headers.get("content-length") || 0);
  if (len > max) return null;
  const b = await req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? (b as Record<string, unknown>) : null;
}

const TOKEN = /^[A-Za-z0-9_.-]{20,200}$/;
const TEAM = /^team_[A-Za-z0-9]{6,64}$/;

/** The person's Vercel token from the request (used for this request only). teamId: their team, when the site lives in one. */
export function vercelAuthFrom(body: Record<string, unknown>, storedTeamId?: string | null): VercelAuth | { error: string } {
  const token = typeof body.vercelToken === "string" ? body.vercelToken.trim() : "";
  if (!TOKEN.test(token)) return { error: "Paste your Vercel token (vercel.com/account/tokens)." };
  const teamRaw = storedTeamId ?? (typeof body.teamId === "string" ? body.teamId.trim() : "");
  if (teamRaw && !TEAM.test(teamRaw)) return { error: "Team ID looks wrong: it starts with team_ (Vercel, team Settings, General)." };
  return { token, teamId: teamRaw || null };
}
export function neonKeyFrom(body: Record<string, unknown>): string | null {
  const key = typeof body.neonKey === "string" ? body.neonKey.trim() : "";
  return TOKEN.test(key) ? key : null;
}

export const vercelFor = (a: VercelAuth) => vercelClient(a);

/** The person's token for a host of lib/deploy/hosts, or for GitHub (used for this request only). */
export function tokenFrom(body: Record<string, unknown>, field: "hostToken" | "githubToken"): string | null {
  const t = typeof body[field] === "string" ? (body[field] as string).trim() : "";
  return TOKEN.test(t) ? t : null;
}

/** A provider's answer as a clear message; anything unexpected is reported to the debug log (without the request body). */
export function failure(e: unknown, route: string): NextResponse {
  if (e instanceof DeployApiError) {
    const status = e.status === 401 || e.status === 403 ? 400 : e.status >= 400 && e.status < 600 ? e.status : 502;
    return json({ error: e.message, provider: e.provider, code: e.code ?? null }, status);
  }
  if (e instanceof Error && /too (many files|large)/.test(e.message)) return json({ error: e.message }, 413);
  console.error("DEPLOY ERROR:", route, e instanceof Error ? e.message : e);
  void reportError(e, { source: "server", route, method: "POST" });
  return json({ error: "The deploy step failed. Please try again." }, 500);
}

export { databaseFrom, filesFor } from "@/lib/deploy/database-choice";
