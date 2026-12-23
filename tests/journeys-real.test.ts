// REAL journeys: the reference shop and each flawed variant built with `next build`, started with `next start` and checked on a
// real PostgreSQL database (scripts/journey-local.ts: only the database driver is swapped for Prisma's WebAssembly engine).
// Slow (about 20 s per variant) and needs PostgreSQL, so it is off by default:
//   JOURNEY_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/postgres npx vitest run tests/journeys-real.test.ts
// The production path (native engine, prisma db push, the scaffold's seed, the Docker image) runs in CI job "sandbox-image".
import { beforeAll, describe, expect, it } from "vitest";
import { EXPECTED_FAILURE, SHOP_VARIANTS } from "../scripts/shop-project";
import { prepare, runVariant } from "../scripts/journey-local";

const enabled = !!process.env.JOURNEY_DATABASE_URL;

describe.skipIf(!enabled)("journeys on real builds with a real database", () => {
  beforeAll(() => {
    prepare();
  }, 300_000);

  it("the complete shop passes every journey and every logged-in attack, with nothing skipped", async () => {
    const r = await runVariant("shop");
    expect(r.failing, JSON.stringify(r.results)).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.warnings).toEqual([]);
    expect(r.passed).toBeGreaterThanOrEqual(39);
  }, 300_000);

  it("a shop whose order needs pickup or delivery (z.enum + Prisma enum, the contract only says string) passes: the tester sends an allowed value", async () => {
    // before the tester read enums from the schema, this correct site failed "checkout" with the site's own (right) refusal:
    // Invalid enum value. Expected 'PICKUP' | 'DELIVERY', received 'Journey test value' (a real Sunrise Bakery build, Dec 2026)
    const r = await runVariant("shop-other-design");
    expect(r.failing, JSON.stringify(r.results)).toEqual([]);
    expect(r.skipped).toEqual([]);
    expect(r.passed).toBeGreaterThanOrEqual(39);
  }, 300_000);

  for (const v of SHOP_VARIANTS.filter((x) => x !== "shop") as Exclude<(typeof SHOP_VARIANTS)[number], "shop">[]) {
    it(`${v}: caught by ${EXPECTED_FAILURE[v].join(" + ")}, and by nothing else`, async () => {
      const r = await runVariant(v);
      expect([...r.failing].sort()).toEqual([...EXPECTED_FAILURE[v]].sort());
      expect(r.skipped).toEqual([]);
    }, 300_000);
  }
});
