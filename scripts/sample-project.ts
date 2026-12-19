// A small but realistic generated project (built like a real build: AI-style files + code-injected quality files + scaffold),
// with optional deliberate defects. Used by the verification tests, CI and the sandbox image check.
//   node --conditions=react-server --import tsx scripts/sample-project.ts <out.json> [variant]
import fs from "node:fs";
import { assembleProject } from "@/lib/project";
import { applyQualityBackend, applyQualityFrontend } from "@/lib/quality";
import { FAKE } from "../tests/fixtures/fake-secrets";

export type Variant = "good" | "type-error" | "missing-module" | "syntax-error" | "schema-error" | "runtime-crash" | "api-crash" | "nodb" | "build-boundary" | "build-suspense" | "build-prerender" | "secure" | "sec-admin-open" | "sec-login" | "sec-redirect" | "sec-xss" | "sec-leak" | "sec-secret";
export const VARIANTS: Variant[] = ["good", "type-error", "missing-module", "syntax-error", "schema-error", "runtime-crash", "api-crash", "nodb", "build-boundary", "build-suspense", "build-prerender", "secure", "sec-admin-open", "sec-login", "sec-redirect", "sec-xss", "sec-leak", "sec-secret"];

const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n\n`;

export function sampleProject(variant: Variant = "good") {
  let home = `export default function Home() { return <main className="p-6"><h1>Corner Shop</h1><a href="/login">Login</a></main>; }`;
  let schema = `generator client {\n  provider = "prisma-client-js"\n}\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\nmodel User {\n  id           String @id @default(cuid())\n  email        String @unique\n  name         String\n  passwordHash String\n  role         String @default("USER")\n}\nmodel Item {\n  id    String @id @default(cuid())\n  title String\n  price Int\n}\n`;
  let itemsApi = `import { NextResponse } from "next/server";\nimport { db } from "@/lib/db";\nexport const dynamic = "force-dynamic";\nexport async function GET() { const items = await db.item.findMany(); return NextResponse.json(items); }`;
  let extra = "";

  if (variant === "type-error") home = `export default function Home() { const count: number = "three"; return <main className="p-6"><h1>Items: {count}</h1></main>; }`;
  if (variant === "missing-module") home = `import Banner from "@/components/Banner";\nexport default function Home() { return <main className="p-6"><Banner /></main>; }`;
  if (variant === "syntax-error") home = `export default function Home() { return <main className="p-6"><h1>Corner Shop</main>; }`;
  if (variant === "schema-error") schema = schema.replace("model Item {", "model Item {\n  owner Owner @relation(fields: [ownerId], references: [id])");
  if (variant === "runtime-crash") extra = file("app/shop/page.tsx", `export const dynamic = "force-dynamic";\nexport default function Shop() { const items: string[] | undefined = undefined as unknown as string[] | undefined; return <ul>{items!.map((i) => <li key={i}>{i}</li>)}</ul>; }`);
  // Failures that the type checker does NOT see but `next build` does (very common in AI-written Next.js code):
  if (variant === "build-boundary") home = `import { useState } from "react";\nexport default function Home() { const [n] = useState(0); return <main className="p-6">{n}</main>; }`;
  if (variant === "build-suspense") home = `"use client";\nimport { useSearchParams } from "next/navigation";\nexport default function Home() { const q = useSearchParams().get("q"); return <main className="p-6">{q}</main>; }`;
  if (variant === "build-prerender") home = `export default function Home() { const data = JSON.parse("{}") as { a: { b: string } }; return <main className="p-6">{data.a.b}</main>; }`;
  // "nodb": the same project, but its API does not need the database (so compile + smoke can be tested without a database)
  if (variant === "nodb" || variant.startsWith("build-")) itemsApi = `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\nexport async function GET() { return NextResponse.json([{ id: "1", title: "Tea", price: 120 }]); }`;
  if (variant === "api-crash") itemsApi = `import { NextResponse } from "next/server";\nimport { db } from "@/lib/db";\nexport const dynamic = "force-dynamic";\nexport async function GET() { const items = await (db as unknown as { product: { findMany: () => Promise<unknown[]> } }).product.findMany(); return NextResponse.json(items); }`;

  // ---- security variants: no database needed, so the probes can run for real anywhere. "secure" uses the platform's helpers correctly;
  // every "sec-*" variant has exactly ONE flaw that an AI could plausibly write.
  let extraBackend = "";
  if (variant === "secure" || variant.startsWith("sec-")) {
    itemsApi = `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\nexport async function GET() { return NextResponse.json([{ id: "1", title: "Tea", price: 120${variant === "sec-leak" ? ', passwordHash: "$2a$10$abcdefghijklmnopqrstuv"' : ""} }]); }`;
    const adminRoute = variant === "sec-admin-open"
      ? `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\n// forgot to verify the session: the middleware only checks that a cookie EXISTS\nexport async function GET() { return NextResponse.json([{ id: "1", email: "admin@example.com" }]); }`
      : `import { NextResponse } from "next/server";\nimport { requireAdmin, unauthorized } from "@/lib/session";\nexport const dynamic = "force-dynamic";\nexport async function GET(req: Request) { const admin = await requireAdmin(req); if (!admin) return unauthorized(); return NextResponse.json([{ id: admin.id }]); }`;
    const loginRoute = variant === "sec-login"
      ? `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\nexport async function POST() { return NextResponse.json({ error: "Wrong email or password." }, { status: 401 }); }`
      : `import { NextResponse } from "next/server";\nimport { clientIp, rateLimit, tooMany } from "@/lib/security";\nexport const dynamic = "force-dynamic";\nexport async function POST(req: Request) { const rl = rateLimit("login:" + clientIp(req), 5, 60_000); if (!rl.ok) return tooMany(rl.retryAfter); return NextResponse.json({ error: "Wrong email or password." }, { status: 401 }); }`;
    const goRoute = variant === "sec-redirect"
      ? `import { NextResponse } from "next/server";\nexport const dynamic = "force-dynamic";\nexport async function GET(req: Request) { const next = new URL(req.url).searchParams.get("next"); return NextResponse.redirect(new URL(next ?? "/", req.url)); }`
      : `import { NextResponse } from "next/server";\nimport { safeRedirect } from "@/lib/security";\nexport const dynamic = "force-dynamic";\nexport async function GET(req: Request) { const next = new URL(req.url).searchParams.get("next"); return NextResponse.redirect(new URL(safeRedirect(next, "/"), req.url)); }`;
    extraBackend = file("app/api/admin/users/route.ts", adminRoute) + file("app/api/auth/login/route.ts", loginRoute) + file("app/api/go/route.ts", goRoute);
    extra += file("app/search/page.tsx", variant === "sec-xss"
      ? `export const dynamic = "force-dynamic";\nexport default async function Search({ searchParams }: { searchParams: Promise<{ q?: string }> }) { const { q } = await searchParams; return <main><div dangerouslySetInnerHTML={{ __html: "You searched for: " + (q ?? "") }} /></main>; }`
      : `export const dynamic = "force-dynamic";\nexport default async function Search({ searchParams }: { searchParams: Promise<{ q?: string }> }) { const { q } = await searchParams; return <main><p>You searched for: {q}</p></main>; }`);
  }
  if (variant === "sec-secret") home = `const STRIPE_KEY = "${FAKE.stripeLive()}";\nexport default function Home() { return <main className="p-6"><h1>Shop</h1><p>{STRIPE_KEY.length}</p></main>; }`;

  const frontend = applyQualityFrontend(file("app/page.tsx", home) + file("app/login/page.tsx", `"use client";\nimport AuthShell from "@/components/AuthShell";\nexport default function Login() { return <AuthShell><p>Sign in</p></AuthShell>; }`) + extra, true);
  const backend = applyQualityBackend(file("app/api/items/route.ts", itemsApi) + extraBackend);
  return assembleProject({ spec: "# Software Requirements Specification: Corner Shop\n", qa: "qa", flow: "", frontend, backend, database: schema });
}

if (process.argv[1]?.endsWith("sample-project.ts")) {
  const [out, variant] = process.argv.slice(2);
  if (!out) throw new Error("Usage: sample-project.ts <out.json> [variant]");
  // these samples test compiling, running and the probes; they are not complete sites (no register / login), so no journeys
  fs.writeFileSync(out, JSON.stringify({ files: sampleProject((variant as Variant) || "good").files, checks: { journeys: false } }));
  console.log(`wrote ${out} (${variant || "good"})`);
}
