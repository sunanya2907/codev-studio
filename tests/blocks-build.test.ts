// Slow integration test (needs network, ~2-3 minutes): a generated project with EVERY integration block, used the way the agents are
// told to use them, must really install, type-check against the generated site's exact Next.js / React / Prisma versions, and build.
// Off by default; CI runs it next to tests/scaffold-build.test.ts:   SMOKE_BUILD=1 npx vitest run tests/blocks-build.test.ts
import { execSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assembleProject } from "@/lib/project";
import { applyQualityBackend, applyQualityFrontend } from "@/lib/quality";
import { applyBlockFiles, applyBlockSchema, BLOCKS } from "@/lib/blocks";

const enabled = process.env.SMOKE_BUILD === "1";
const dir = path.join(os.tmpdir(), `buildcore-blocks-${process.pid}`);
const env = { ...process.env, DATABASE_URL: "postgresql://u:p@localhost:5432/smoke", SESSION_SECRET: "smoke-smoke-smoke-smoke-smoke-smoke-1234", NEXT_TELEMETRY_DISABLED: "1" };
const sh = (cmd: string) => execSync(cmd, { cwd: dir, env, stdio: "pipe", encoding: "utf8" });

// Pages and routes written the way the block rules tell the agents to (lib/blocks/catalog.ts).
const FRONTEND = `=== FILE: app/page.tsx ===
export default function Home() { return <main className="p-6"><h1>Chai Shop</h1></main>; }

=== FILE: components/Navbar.tsx ===
"use client";
import Link from "next/link";
import NotificationBell from "@/components/NotificationBell";
export default function Navbar() {
  return <nav className="flex items-center gap-4 p-4"><Link href="/">Home</Link><Link href="/contact">Contact</Link><NotificationBell /></nav>;
}

=== FILE: app/login/page.tsx ===
"use client";
import AuthShell from "@/components/AuthShell";
import GoogleButton from "@/components/GoogleButton";
export default function Login() { return <AuthShell><GoogleButton next="/orders" /><p>or</p></AuthShell>; }

=== FILE: app/contact/page.tsx ===
"use client";
import { useEffect, useState } from "react";
import PlaceMap from "@/components/PlaceMap";
export default function Contact() {
  const [s, setS] = useState<Record<string, string>>({});
  useEffect(() => { fetch("/api/settings").then((r) => r.json()).then((d) => setS(d.settings ?? {})).catch(() => {}); }, []);
  return <main><PlaceMap address={s["contact.address"]} lat={s["contact.lat"]} lng={s["contact.lng"]} label={s["site.name"]} /></main>;
}

=== FILE: app/orders/[id]/page.tsx ===
"use client";
import { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import PayButton from "@/components/PayButton";
import { confirmPaymentFromUrl, type PaymentStart } from "@/lib/pay-client";
export default function OrderPage() {
  const { id } = useParams<{ id: string }>();
  const [status, setStatus] = useState("PENDING");
  const [payment, setPayment] = useState<PaymentStart | null>(null);
  const reload = useCallback(() => { fetch("/api/orders/" + id, { credentials: "include" }).then((r) => r.json()).then((d) => setStatus(d.order?.status ?? "PENDING")).catch(() => {}); }, [id]);
  useEffect(() => { confirmPaymentFromUrl().then(reload); }, [reload]);
  const pay = async () => { const r = await fetch("/api/orders/" + id + "/pay", { method: "POST", credentials: "include" }); setPayment((await r.json()).payment ?? null); };
  return <main><p>{status}</p>{status === "PENDING" && (payment ? <PayButton payment={payment} onPaid={reload} /> : <button type="button" onClick={pay}>Pay now</button>)}</main>;
}

=== FILE: app/documents/page.tsx ===
"use client";
import { useState } from "react";
import FileUpload from "@/components/FileUpload";
export default function Documents() {
  const [fileId, setFileId] = useState("");
  return <main><FileUpload label="Upload your GST certificate" onUploaded={(f) => setFileId(f.id)} />{fileId && <a href={"/api/files/" + fileId} target="_blank" rel="noopener noreferrer">Open</a>}</main>;
}
`;

const BACKEND = `=== FILE: app/api/orders/[id]/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  const { id } = await params;
  const order = await db.order.findFirst({ where: { id, userId: user.id } });
  return order ? NextResponse.json({ order }) : NextResponse.json({ error: "Not found" }, { status: 404 });
}

=== FILE: app/api/orders/[id]/pay/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
import { clientIp, rateLimit, tooMany } from "@/lib/security";
import { siteOrigin, startPayment } from "@/lib/payments";
import { notify } from "@/lib/notify";
import { sendTemplate } from "@/lib/email-templates";
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return unauthorized();
  const rl = rateLimit("pay:" + clientIp(req), 20, 60_000);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const { id } = await params;
  const order = await db.order.findFirst({ where: { id, userId: user.id } });
  if (!order) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (order.status !== "PENDING") return NextResponse.json({ error: "Already paid" }, { status: 409 });
  const payment = await startPayment({ reference: "order:" + order.id, amount: order.total, currency: "INR", description: "Order " + order.id, userId: user.id, customer: { name: user.name, email: user.email }, origin: siteOrigin(req), returnPath: "/orders/" + order.id });
  await notify(user.id, { type: "order", title: "Payment started", body: "Order " + order.id, link: "/orders/" + order.id });
  await sendTemplate(user.email, "order-confirmation", { name: user.name, orderId: order.id, link: siteOrigin(req) + "/orders/" + order.id });
  return NextResponse.json({ payment });
}

=== FILE: app/api/settings/route.ts ===
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
export async function GET() {
  const rows = await db.siteSetting.findMany();
  return NextResponse.json({ settings: Object.fromEntries(rows.map((r) => [r.key, r.value])) });
}
`;

const SCHEMA = `generator client {
  provider = "prisma-client-js"
}

datasource db {
  provider = "postgresql"
  url      = env("DATABASE_URL")
}

model User {
  id           String    @id @default(cuid())
  email        String    @unique
  name         String
  passwordHash String
  role         String    @default("USER")
  blockedAt    DateTime?
  createdAt    DateTime  @default(now())
}

model Order {
  id        String   @id @default(cuid())
  userId    String
  status    String   @default("PENDING")
  total     Int
  createdAt DateTime @default(now())

  @@index([userId])
}

model SiteSetting {
  key   String @unique
  value String @db.Text
}
`;

describe.skipIf(!enabled)("a generated project with every integration block really builds", () => {
  beforeAll(() => {
    const frontend = applyBlockFiles(applyQualityFrontend(FRONTEND, true), "frontend", BLOCKS);
    const backend = applyBlockFiles(applyQualityBackend(BACKEND), "backend", BLOCKS);
    const database = applyBlockSchema(SCHEMA, BLOCKS);
    fs.rmSync(dir, { recursive: true, force: true });
    const project = assembleProject({ spec: "# Chai Shop\n", qa: "qa", flow: "", frontend, backend, database });
    expect(project.rejected).toEqual([]);
    for (const f of project.files) {
      const t = path.join(dir, f.path);
      fs.mkdirSync(path.dirname(t), { recursive: true });
      fs.writeFileSync(t, f.content);
    }
    sh("npm install --no-audit --no-fund --ignore-scripts");
    sh("npx prisma generate");
  }, 420_000);

  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("passes the strict type check with the real Next.js, React and Prisma types", () => {
    let out = "";
    try {
      out = sh("npx tsc --noEmit 2>&1");
    } catch (e: any) {
      out = String(e.stdout || "") + String(e.stderr || "");
    }
    expect(out.trim()).toBe("");
  }, 300_000);

  it("builds for production, with every block route in the route list", () => {
    let out = "";
    try {
      out = sh("npx next build 2>&1");
    } catch (e: any) {
      out = String(e.stdout || "") + String(e.stderr || "");
    }
    expect(out).toContain("Compiled successfully");
    for (const r of ["/api/webhooks/razorpay", "/api/webhooks/stripe", "/api/payments/razorpay/verify", "/api/auth/google/callback", "/api/files/[id]", "/api/notifications"]) expect(out).toContain(r);
  }, 420_000);
});
