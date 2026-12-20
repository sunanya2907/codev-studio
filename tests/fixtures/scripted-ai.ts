// A scripted fake AI for pipeline tests: answers every agent with output that passes the real validators.
import type { CallAI } from "@/lib/build/ai-call";

export const CONTRACT = `## 5. Data Model
- User: id, email, name, passwordHash, role (USER | ADMIN)
- Item: id, title, price (Int, rupees), stock
## 6. API Contract
- GET /api/items (public) returns the list of items
- POST /api/items (admin) creates an item
- POST /api/auth/login, POST /api/auth/register, GET /api/auth/me
## 7. Pages
- / home, /login, /register, /dashboard (user), /admin (admin)
This section is padded so that it is long enough to count as a real contract: every page lists what it shows and which API calls it makes, every endpoint says who may call it and what it returns, and every model lists its fields.`;

export const SRS = `# Software Requirements Specification: Corner Shop
## 3. Users and roles
Visitors browse, users register and log in, admins manage items.
${CONTRACT}
## 8. Out of Scope
Marketplace features.
${"The system shall behave as described above. ".repeat(20)}`;

const page = (name: string) => `export default function ${name}() { return <main className="p-6"><h1>${name}</h1></main>; }`;
const file = (path: string, body: string) => `=== FILE: ${path} ===\n${body}\n`;

export const FRONTEND_PARTS_OUT = [
  file("app/page.tsx", page("Home")) + file("app/login/page.tsx", page("Login")) + file("app/register/page.tsx", page("Register")),
  file("app/dashboard/page.tsx", page("Dashboard")),
  file("app/admin/page.tsx", page("Admin")),
];
export const COMPACT_FRONTEND = FRONTEND_PARTS_OUT.join("");

export const BACKEND = file("app/api/items/route.ts", `import { NextResponse } from "next/server";\nexport async function GET() { return NextResponse.json([]); }`);
export const SCHEMA = `generator client {\n  provider = "prisma-client-js"\n}\ndatasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\nmodel User {\n  id    String @id @default(cuid())\n  email String @unique\n}\nmodel Item {\n  id    String @id @default(cuid())\n  title String\n}\n`;

export type Script = Partial<Record<string, (n: number, prompt: string) => string | Error | undefined>>;

/** `over` can replace the answer of an agent (n = how many times that agent was called, starting at 1). */
export function scriptedAI(over: Script = {}) {
  const calls: Record<string, number> = {};
  const prompts: { agent: string; part?: number; prompt: string }[] = [];
  const callAI: CallAI = async (prompt, extra) => {
    const agent = extra?.agent ?? "?";
    const n = (calls[agent] = (calls[agent] ?? 0) + 1);
    const part = /engineer (\d) of 3/.exec(prompt)?.[1];
    prompts.push({ agent, part: part ? Number(part) : undefined, prompt });
    const custom = over[agent];
    const r = custom?.(n, prompt);
    if (r instanceof Error) throw r;
    if (typeof r === "string") return r; // undefined = "use the normal answer"
    switch (agent) {
      case "contract":
        return CONTRACT;
      case "spec":
        return SRS;
      case "frontend":
        return part ? FRONTEND_PARTS_OUT[Number(part) - 1] : COMPACT_FRONTEND;
      case "backend":
        return BACKEND;
      case "database":
        return SCHEMA;
      default:
        return ""; // repair / demo: nothing to add
    }
  };
  return { callAI, calls, prompts };
}
