// Phase 4b: proof screenshots. The sandbox photographs the main pages of a site that passed (sandbox/browser.mjs), the worker
// stores them in the Cloud Storage bucket (lib/proof.ts), the studio shows them to the owner and puts them in the ZIP.
import fs from "node:fs";
import http from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";

const { mocks } = vi.hoisted(() => ({ mocks: { auth: vi.fn(), user: vi.fn(), row: vi.fn() } }));
vi.mock("@/auth", () => ({ auth: mocks.auth }));
vi.mock("@/lib/db", () => ({ db: { user: { findUnique: mocks.user }, generationHistory: { findFirst: mocks.row } } }));

import { MAX_PROOF, pickProofRoutes, proofShots, proofTitle } from "../sandbox/browser.mjs";
import { PROOF_OBJECT, readProofShot, storedProof, storeProofShots, type ProofStore } from "@/lib/proof";
import { runBuildPipeline } from "@/lib/build/pipeline";
import { runJob, type RunnerDeps, type VerificationRecord } from "@/lib/build/job-runner";
import { createQueue } from "@/lib/build/queue";
import type { VerifyOutcome } from "@/lib/build/verify-loop";
import { MemoryQueueStore } from "./memory-queue-store";
import { scriptedAI } from "./fixtures/scripted-ai";

// a tiny real JPEG (a 1x1 white pixel)
const JPEG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==", "base64");
const shot = (route: string, jpg = JPEG.toString("base64")) => ({ route, title: proofTitle(route), jpg });

function fakeStore(failOn: number[] = []) {
  const uploads: { url: string; type: string; auth: string; bytes: number }[] = [];
  const objects = new Map<string, Uint8Array>();
  let n = 0;
  const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
    const u = new URL(url);
    if (init?.method === "POST") {
      n++;
      if (failOn.includes(n)) return new Response("{}", { status: 503 });
      const name = u.searchParams.get("name")!;
      const body = init.body as Uint8Array;
      uploads.push({ url, type: String((init.headers as Record<string, string>)["Content-Type"]), auth: String((init.headers as Record<string, string>).Authorization), bytes: body.length });
      objects.set(name, body);
      return new Response("{}");
    }
    const name = decodeURIComponent(u.pathname.split("/o/")[1]);
    const body = objects.get(name);
    return body ? new Response(body as BodyInit) : new Response("{}", { status: 404 });
  });
  const store: ProofStore = { bucket: "bc-verify", auth: { getToken: async () => "tok" }, fetch: fetchFn as unknown as typeof fetch };
  return { store, uploads, objects, fetchFn };
}

describe("which pages are photographed", () => {
  it("home, a listing, sign-in, cart or booking, sign-up; never a page with [parameters]", () => {
    expect(pickProofRoutes(["/", "/products", "/products/[id]", "/cart", "/login", "/register", "/admin", "/about"])).toEqual(["/", "/products", "/login", "/cart", "/register"]);
    expect(pickProofRoutes(["/", "/doctors", "/book", "/login", "/register"])).toEqual(["/", "/doctors", "/login", "/book", "/register"]);
    expect(pickProofRoutes(["/", "/about", "/dashboard", "/login"])).toEqual(["/", "/about", "/login", "/admin/login"].filter((r) => r !== "/admin/login"));
    expect(pickProofRoutes(["/"])).toEqual(["/"]);
    expect(pickProofRoutes(["/", "/products/[id]", "/login"])).toEqual(["/", "/login"]); // a page needing an id is never picked
    expect(pickProofRoutes(["/", "/a", "/b", "/c", "/d", "/e", "/login", "/register", "/cart", "/products"]).length).toBeLessThanOrEqual(MAX_PROOF);
    expect(proofTitle("/")).toBe("Home");
    expect(proofTitle("/admin/login")).toBe("Admin / login");
  });
});

describe("storing them (worker)", () => {
  it("each real JPEG goes to proofs/<id>/<n>.jpg in the bucket; only its name is kept", async () => {
    const { store, uploads } = fakeStore();
    const refs = await storeProofShots("ck1", [shot("/"), shot("/products")], store);
    expect(refs).toEqual([
      { route: "/", title: "Home", object: "proofs/ck1/1.jpg", bytes: JPEG.length },
      { route: "/products", title: "Products", object: "proofs/ck1/2.jpg", bytes: JPEG.length },
    ]);
    expect(uploads[0].url).toContain("/upload/storage/v1/b/bc-verify/o?uploadType=media&name=proofs%2Fck1%2F1.jpg");
    expect(uploads[0]).toMatchObject({ type: "image/jpeg", auth: "Bearer tok" });
    expect(JSON.stringify(refs)).not.toContain(JPEG.toString("base64")); // the image itself is not stored with the build
  });

  it("not a JPEG, too big, more than 5, an unsafe id, or no bucket: left out, never an error", async () => {
    const { store, uploads } = fakeStore();
    const png = Buffer.from("89504e470d0a1a0a", "hex").toString("base64");
    const big = Buffer.concat([JPEG, Buffer.alloc(500_000)]).toString("base64");
    expect(await storeProofShots("ck1", [shot("/", png), shot("/x", big)], store)).toEqual([]);
    expect(await storeProofShots("ck1", Array.from({ length: 8 }, (_, i) => shot("/p" + i)), store)).toHaveLength(5);
    expect(await storeProofShots("../etc", [shot("/")], store)).toEqual([]);
    expect(await storeProofShots("ck1", [shot("/")], null)).toEqual([]);
    expect(uploads.every((u) => u.url.includes("name=proofs%2Fck1%2F"))).toBe(true);
  });

  it("a failed upload is left out and the numbers stay in order", async () => {
    const { store } = fakeStore([1]);
    const refs = await storeProofShots("ck1", [shot("/"), shot("/products")], store);
    expect(refs).toEqual([{ route: "/products", title: "Products", object: "proofs/ck1/1.jpg", bytes: JPEG.length }]);
    expect(await storedProof(async () => { throw new Error("bucket down"); }, "ck1", [shot("/")])).toEqual([]);
  });
});

describe("reading them back (studio)", () => {
  it("only proofs/<id>/<1-9>.jpg; a deleted one says it expired; without the bucket settings it says what to set", async () => {
    const { store, objects } = fakeStore();
    objects.set("proofs/ck1/1.jpg", JPEG);
    objects.set("verify/secret.json", Buffer.from("{}"));
    // the bucket even holds files under these names: only the name rule keeps them out
    for (const bad of ["proofs/ck1/../../verify/secret.json", "proofs/ck1/0.jpg", "proofs/ck1/1.png", "proofs//1.jpg", "proofs/ck1/10.jpg"]) objects.set(bad, JPEG);
    const ref = (object: string) => ({ route: "/", title: "Home", object, bytes: 1 });
    expect(await readProofShot(ref("proofs/ck1/1.jpg"), store)).toEqual({ jpg: new Uint8Array(JPEG) });
    for (const bad of ["verify/secret.json", "proofs/ck1/../../verify/secret.json", "proofs/ck1/0.jpg", "proofs/ck1/1.png", "proofs//1.jpg", "proofs/ck1/10.jpg"]) {
      expect(await readProofShot(ref(bad), store), bad).toMatchObject({ status: 404 });
    }
    expect(await readProofShot(ref("proofs/ck1/2.jpg"), store)).toMatchObject({ status: 404, error: expect.stringMatching(/90 days/) });
    expect(await readProofShot(ref("proofs/ck1/1.jpg"), null)).toMatchObject({ status: 503, error: expect.stringMatching(/VERIFY_BUCKET/) });
    expect(PROOF_OBJECT.test("proofs/ck1/5.jpg")).toBe(true);
  });

  it("the image route: owner, paid plan, finished build; a changed record cannot read another file of the bucket", async () => {
    const { store, objects, fetchFn } = fakeStore();
    objects.set("proofs/ck1/1.jpg", JPEG);
    const proof = await import("@/lib/proof");
    vi.spyOn(proof, "proofStoreFromEnv").mockReturnValue(store);
    const { GET } = await import("@/app/api/history/[id]/proof/[n]/route");
    const call = (n = "1") => GET(new Request("http://x"), { params: Promise.resolve({ id: "ck1", n }) });
    const row = (refs: object[]) => ({ status: "DONE", verification: JSON.stringify({ status: "passed", checkedAt: "x", proof: refs }) });
    mocks.auth.mockResolvedValue(null);
    expect((await call()).status).toBe(401);
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    mocks.user.mockResolvedValue({ tier: "FREE" });
    mocks.row.mockResolvedValue(row([{ route: "/", title: "Home", object: "proofs/ck1/1.jpg", bytes: 1 }]));
    expect((await call()).status).toBe(403);
    mocks.user.mockResolvedValue({ tier: "PRO" });
    const ok = await call();
    expect(ok.status).toBe(200);
    expect(ok.headers.get("Content-Type")).toBe("image/jpeg");
    expect(ok.headers.get("Cache-Control")).toBe("private, max-age=3600");
    expect(mocks.row).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: "ck1", userId: "u1" } }));
    expect((await call("7")).status).toBe(404);
    fetchFn.mockClear();
    mocks.row.mockResolvedValue(row([{ route: "/", title: "x", object: "verify/secret.json", bytes: 1 }]));
    expect((await call()).status).toBe(404);
    expect(fetchFn).not.toHaveBeenCalled(); // refused before asking the bucket
  });
});

describe("the build job keeps proof only for a site that passed", () => {
  const passing = (proofShots?: object[]): VerifyOutcome =>
    ({ ok: true, status: "passed", parts: {} as never, rounds: [{ round: 0, ok: true, errors: 0, ms: 1, steps: [], fixed: [] }], errors: [], degraded: false, security: null, journeys: null, browser: null, browserShots: [], message: "", report: { version: 1, ok: true, degraded: false, durationMs: 1, node: "v22", files: 1, steps: [], pages: [], ...(proofShots ? { proofShots } : {}) } }) as never;

  async function build(outcome: VerifyOutcome, storeProof?: RunnerDeps["storeProof"]) {
    const queue = createQueue(new MemoryQueueStore(() => new Date()));
    const ai = scriptedAI();
    let saved: VerificationRecord | null | undefined;
    const job = await queue.enqueue({ userId: "u1", historyId: "ck1", payload: { prompt: "a corner shop", tier: "PRO", cost: 1, tokenBalance: 5 } });
    const claimed = (await queue.claimNext("w1"))!;
    await runJob(claimed, {
      queue,
      workerId: "w1",
      generate: async (p, o) => ({ text: (await ai.callAI(p, o)) || "ok", provider: "gemini", model: "m", attempts: [], tokensIn: 1, tokensOut: 1, truncated: false }),
      pipeline: (input, d) => runBuildPipeline(input, { ...d, sleep: async () => {} }),
      saveResult: async (_h, _u, r, v) => ((saved = v), true),
      failBuild: async () => true,
      verify: async (i) => ({ ...outcome, parts: { ...i.parts } }),
      storeProof,
      log: { log() {}, error() {} },
      heartbeatMs: 5,
    });
    expect(job.id).toBeTruthy();
    return saved;
  }

  it("a passing build stores its screenshots and keeps their names", async () => {
    const storeProof = vi.fn(async (id: string, shots: { route: string }[]) => shots.map((s, i) => ({ route: s.route, title: "t", object: `proofs/${id}/${i + 1}.jpg`, bytes: 1 })));
    const v = await build(passing([shot("/"), shot("/products")]), storeProof as never);
    expect(storeProof).toHaveBeenCalledWith("ck1", expect.arrayContaining([expect.objectContaining({ route: "/" })]));
    expect(v?.proof?.map((p) => p.object)).toEqual(["proofs/ck1/1.jpg", "proofs/ck1/2.jpg"]);
  }, 30_000);

  it("no screenshots, no bucket, or a broken bucket: the build is delivered the same, without proof", async () => {
    expect((await build(passing(), vi.fn() as never))?.proof).toBeUndefined();
    expect((await build(passing([shot("/")]), undefined))?.status).toBe("passed");
    const broken = await build(passing([shot("/")]), (async () => { throw new Error("down"); }) as never);
    expect(broken?.status).toBe("passed");
    expect(broken?.proof).toBeUndefined();
  }, 30_000);
});

describe("in the documents, on the page and in the ZIP", () => {
  const verification = JSON.stringify({ status: "passed", checkedAt: "2026-12-21T10:00:00Z", proof: [{ route: "/", title: "Home", object: "proofs/ck1/1.jpg", bytes: 1 }, { route: "/products", title: "Products", object: "proofs/ck1/2.jpg", bytes: 1 }] });

  it("the test report lists them; the documents API gives their numbers", async () => {
    const { documentsOfBuild } = await import("@/lib/docs");
    const row = { id: "ck1", status: "DONE", prompt: "Shop", spec: "# Shop", qa: "", flow: "", frontend: "", backend: "", database: "", verification };
    expect(documentsOfBuild(row).find((d) => d.path === "docs/TEST_REPORT.md")!.content).toMatch(/\| 2 \| Products \| \/products \| screenshots\/2\.jpg \|/);
    mocks.auth.mockResolvedValue({ user: { id: "u1" } });
    mocks.user.mockResolvedValue({ tier: "PRO" });
    mocks.row.mockResolvedValue(row);
    const { GET } = await import("@/app/api/history/[id]/documents/route");
    const d = await (await GET(new Request("http://x"), { params: Promise.resolve({ id: "ck1" }) })).json();
    expect(d.proof).toEqual([{ n: 1, title: "Home", route: "/" }, { n: 2, title: "Products", route: "/products" }]);
  });

  it("the Documents page shows them with a text for screen readers", async () => {
    const { Screenshots } = await import("@/components/DocumentsView");
    const html = renderToString(createElement(Screenshots, { buildId: "ck1", shots: [{ n: 1, title: "Home", route: "/" }] }));
    expect(html).toContain('src="/api/history/ck1/proof/1"');
    expect(html).toContain('alt="Screenshot of Home (/)"');
  });

  it("the ZIP gets docs/screenshots/<n>.jpg; anything that is not a JPEG is left out", async () => {
    const { buildProjectZip } = await import("@/app/orchestrate/editor/exportZip");
    const JSZip = (await import("jszip")).default;
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith("/documents")) return new Response(JSON.stringify({ files: [{ path: "docs/README.md", content: "# Docs" }], proof: [{ n: 1 }, { n: 2 }, { n: 9 }] }));
      if (url.endsWith("/proof/1")) return new Response(JPEG);
      if (url.endsWith("/proof/2")) return new Response("<html>login</html>");
      return new Response("{}", { status: 500 });
    });
    const { blob } = await buildProjectZip({ spec: "# Shop", qa: "", flow: "", frontend: "", backend: "", database: "" }, "postgresql", "ck1", fetchFn as unknown as typeof fetch);
    const zip = await JSZip.loadAsync(await blob.arrayBuffer());
    expect(Buffer.from(await zip.file("docs/screenshots/1.jpg")!.async("uint8array"))).toEqual(JPEG);
    expect(zip.file("docs/screenshots/2.jpg")).toBeNull();
    expect(fetchFn).not.toHaveBeenCalledWith(expect.stringContaining("/proof/9"));
  });
});

// A real Chromium (like the sandbox's). Runs when RUNNER_PLAYWRIGHT names a folder with playwright-core (see tests/browser-real.test.ts).
describe.skipIf(!process.env.RUNNER_PLAYWRIGHT)("the screenshots in a real browser", () => {
  it("photographs the pages that work; a crashed page and a missing page are left out", async () => {
    const pages: Record<string, string> = {
      "/": "<h1>Corner Shop</h1><p>Fresh every day.</p>",
      "/products": "<h1>Products</h1><ul><li>Bread</li><li>Milk</li></ul>",
      "/login": "<form><label>Email <input></label></form>",
      "/cart": "<p>Application error: a client-side exception has occurred</p>",
    };
    const server = http.createServer((req, res) => {
      const body = pages[req.url ?? ""];
      res.writeHead(body ? 200 : 404, { "Content-Type": "text/html" }).end(body ? `<!doctype html><html><body style="font-family:sans-serif">${body}</body></html>` : "not found");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    if (process.env.RUNNER_BROWSERS_PATH) process.env.PLAYWRIGHT_BROWSERS_PATH = process.env.RUNNER_BROWSERS_PATH;
    const { chromium } = createRequire(path.join(path.resolve(process.env.RUNNER_PLAYWRIGHT!), "x.js"))("playwright-core");
    const browser = await chromium.launch({ args: ["--no-sandbox"] });
    try {
      const shots = await proofShots(browser, base, pickProofRoutes(["/", "/products", "/login", "/cart", "/register"]));
      expect(shots.map((s) => s.route)).toEqual(["/", "/products", "/login"]);
      for (const s of shots) {
        const jpg = Buffer.from(s.jpg, "base64");
        expect(jpg.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
        expect(jpg.length).toBeLessThan(400_000);
      }
      if (process.env.PROOF_SHOTS_OUT) fs.writeFileSync(process.env.PROOF_SHOTS_OUT, Buffer.from(shots[1].jpg, "base64"));
    } finally {
      await browser.close();
      server.close();
    }
  }, 60_000);
});
