// Repository hygiene: no secret-shaped text may be committed anywhere (source, tests, docs, fixtures, scripts).
// GitHub push protection blocks a push that contains something that looks like a key, even a fake one in a test, and the
// secret then lives in git history. Tests build their fake keys at run time (tests/fixtures/fake-secrets.ts) instead.
// This test runs the same scanner the builds use, but over the whole repository and INCLUDING tests, docs and .env.example.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { scanSecrets } from "@/lib/build/security/secrets";
import type { GenFile } from "@/lib/files";
import { FAKE } from "./fixtures/fake-secrets";

const ROOT = process.cwd();
const SKIP_DIRS = new Set(["node_modules", ".next", ".git", "coverage", "dist", "build", ".turbo", ".vercel", ".render"]);
const SKIP_FILES = /(?:^|\/)(?:package-lock\.json|\.lint-baseline\.json|tsconfig\.tsbuildinfo)$/;
// Real local secrets live here by design (git-ignored); only .env.example is committed and checked.
const LOCAL_ENV = /(?:^|\/)\.env(?:\.(?!example$).+)?$/;
const BINARY = /\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|otf|zip|gz|pdf|mp4|mp3|wasm|node)$/i;
const MAX_BYTES = 1_500_000;

function walk(dir: string, out: GenFile[]) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const rel = path.relative(ROOT, full).split(path.sep).join("/");
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full, out);
      continue;
    }
    if (!entry.isFile() || SKIP_FILES.test(rel) || LOCAL_ENV.test(rel) || BINARY.test(rel)) continue;
    if (fs.statSync(full).size > MAX_BYTES) continue;
    const content = fs.readFileSync(full, "utf8");
    if (content.includes("\u0000")) continue;
    out.push({ path: rel, content });
  }
}

describe("repository hygiene", () => {
  it("no file in the repository contains a secret-shaped string (fake keys must be built at run time from tests/fixtures/fake-secrets.ts)", () => {
    const files: GenFile[] = [];
    walk(ROOT, files);
    expect(files.length).toBeGreaterThan(50); // the walk really saw the repository
    const found = scanSecrets(files, { includeSkipped: true });
    // findings are masked ("sk_l..."), so a failing run never prints a key
    expect(found.map((f) => `${f.file}:${f.line} ${f.rule} (${f.masked})`)).toEqual([]);
  });

  it("the guard really fires: a literal key in a test file, a doc or an example env file would be found", () => {
    const literal = `const k = "${FAKE.stripeLive()}";`;
    const files = [{ path: "tests/oops.test.ts", content: literal }, { path: "README.md", content: literal }, { path: ".env.example", content: literal }];
    expect(scanSecrets(files)).toEqual([]); // builds ignore these files on purpose
    const found = scanSecrets(files, { includeSkipped: true });
    expect(found.map((f) => f.file).sort()).toEqual([".env.example", "README.md", "tests/oops.test.ts"]);
    expect(found.every((f) => f.rule === "stripe-live" && f.masked === "sk_l...")).toBe(true);
  });
});
