// REAL browser checks: the reference shop and every variant with a flaw in its pages, built with `next build`, started with `next start`
// on a real PostgreSQL database and used by a real headless Chromium (sandbox/browser.mjs through scripts/journey-local.ts).
// Slow (about a minute per variant for the first build), so it is off by default. It needs a PostgreSQL server where databases can be
// created, and playwright-core with its Chromium outside of this repository (see README.md, "Real browser checks"):
//   JOURNEY_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres RUNNER_PLAYWRIGHT=<folder> RUNNER_BROWSERS_PATH=<folder> \
//   npx vitest run tests/browser-real.test.ts
// The production path (the Docker image with its own Chromium) runs in CI job "sandbox-image".
import { beforeAll, describe, expect, it } from "vitest";
import { BROWSER_VARIANTS, EXPECTED_FAILURE } from "../scripts/shop-project";
import { prepare, runVariant } from "../scripts/journey-local";

describe.skipIf(!process.env.JOURNEY_DATABASE_URL)("a real browser on real builds", () => {
  beforeAll(() => {
    prepare();
  }, 600_000);

  it("the complete shop passes every browser check, with nothing skipped", async () => {
    const r = await runVariant("shop", { mode: "browser" });
    expect(r.failing, JSON.stringify(r.results)).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.passed).toBe(35);
    expect(r.shots).toEqual([]); // screenshots only for failures
  }, 300_000);

  it("a correct shop with other words and no markers passes everything too (found by text)", async () => {
    const r = await runVariant("shop-unmarked", { mode: "browser" });
    expect(r.failing, JSON.stringify(r.results)).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.passed).toBe(35);
  }, 300_000);

  it("a correct shop with other design choices passes everything too (hover buttons, drawer, sizes, confirm dialog, recommendations, late login form)", async () => {
    const r = await runVariant("shop-other-design", { mode: "browser" });
    expect(r.failing, JSON.stringify(r.results)).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.passed).toBe(35);
  }, 300_000);

  it("without markers a real flaw is only medium, and the evidence says why", async () => {
    const r = await runVariant("shop-unmarked-no-add", { mode: "browser" });
    expect(r.failing, JSON.stringify(r.results)).toEqual(["cart-add-detail"]);
    expect(r.warnings).toEqual(["cart-add-detail"]);
    expect(JSON.stringify(r.results)).toContain("(no data-cart-add marker; found by text)");
  }, 300_000);

  for (const v of BROWSER_VARIANTS) {
    it(`${v}: caught by ${EXPECTED_FAILURE[v].join(" + ")}, and by nothing else`, async () => {
      const r = await runVariant(v, { mode: "browser" });
      expect(r.failing, JSON.stringify(r.results)).toEqual(EXPECTED_FAILURE[v]);
      expect(r.warnings).toEqual(v === "shop-modal-no-close" ? EXPECTED_FAILURE[v] : []); // markers are there: full severity
      expect(r.skipped).toEqual([]);
      if (v === "shop-cart-local") expect((r.results as { status: string; route?: string }[]).find((c) => c.status === "fail")?.route).toBe("/products"); // the page that keeps its own cart, not /cart
      expect(r.shots).toHaveLength(1); // the visual proof of the one failure
    }, 300_000);
  }
});
