// GET /api/history gives a build that is still running its job id: a page opened later (or another device) follows that job and
// rebuilds the build's progress panel from its stored events (tests/build-progress.test.ts).
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], jobs: vi.fn(), tier: "STANDARD" }));
vi.mock("@/auth", () => ({ auth: async () => ({ user: { id: "u1" } }) }));
vi.mock("@/lib/builds", () => ({ reconcileStaleBuilds: async () => {} }));
vi.mock("@/lib/debug-agent", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/db", () => ({
  db: {
    user: { findUnique: async () => ({ tier: m.tier }) },
    generationHistory: { findMany: async () => m.rows.map((r) => ({ ...r })) },
    buildJob: { findMany: m.jobs },
  },
}));

import { GET } from "@/app/api/history/route";

const list = async () => (await (await GET(new Request("http://localhost/api/history"))).json()) as { history: { id: string; jobId?: string }[] };

describe("the history list", () => {
  it("gives a running build its job, so a page opened later can follow it", async () => {
    m.rows = [{ id: "h2", status: "BUILDING", verification: null }, { id: "h1", status: "DONE", verification: null }];
    m.jobs.mockReset().mockResolvedValue([{ id: "job-9", historyId: "h2" }]);
    expect((await list()).history.map((h) => h.jobId ?? null)).toEqual(["job-9", null]);
    expect(m.jobs).toHaveBeenCalledWith(expect.objectContaining({ where: { historyId: { in: ["h2"] }, userId: "u1" } }));
  });

  it("does not look for jobs when nothing is running, and still lists the builds when the job cannot be read", async () => {
    m.rows = [{ id: "h1", status: "DONE", verification: null }];
    m.jobs.mockReset();
    expect((await list()).history).toHaveLength(1);
    expect(m.jobs).not.toHaveBeenCalled();
    m.rows = [{ id: "h2", status: "BUILDING", verification: null }];
    m.jobs.mockRejectedValue(new Error("database hiccup"));
    expect((await list()).history.map((h) => h.id)).toEqual(["h2"]);
  });

  it("does the same on the Free plan", async () => {
    m.tier = "FREE";
    m.rows = [{ id: "h3", status: "BUILDING", verification: null, spec: "secret" }];
    m.jobs.mockReset().mockResolvedValue([{ id: "job-3", historyId: "h3" }]);
    expect((await list()).history[0]).toMatchObject({ id: "h3", jobId: "job-3" });
    m.tier = "STANDARD";
  });
});
