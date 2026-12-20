import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/build/job-runner", () => ({ runJob: vi.fn(async () => "BUILD"), failAbandonedJob: vi.fn(async () => {}) }));
vi.mock("@/lib/build/version-job", async (orig) => ({ ...(await orig<typeof import("@/lib/build/version-job")>()), runVersionJob: vi.fn(async () => "VERSION"), failAbandonedVersionJob: vi.fn(async () => {}) }));
vi.mock("@/lib/builds", () => ({ failBuild: vi.fn() }));
vi.mock("@/lib/db", () => ({ db: {} }));
vi.mock("@/lib/debug-agent", () => ({ reportError: vi.fn() }));

describe("one worker runs both kinds of job", () => {
  it("a VERIFY_VERSION job goes to the version check, never to the build runner (and an abandoned one never fails or refunds a build)", async () => {
    const { dispatch } = await import("@/lib/build/worker-deps");
    const jr = await import("@/lib/build/job-runner");
    const vj = await import("@/lib/build/version-job");
    const d = dispatch({} as never, {} as never);
    const job = (kind: string) => ({ id: "j", userId: "u", historyId: "x", kind }) as never;
    expect(await d.runJob(job("VERIFY_VERSION"))).toBe("VERSION");
    expect(await d.runJob(job("BUILD"))).toBe("BUILD");
    await d.onAbandoned(job("VERIFY_VERSION"));
    expect(vj.failAbandonedVersionJob).toHaveBeenCalledTimes(1);
    expect(jr.failAbandonedJob).not.toHaveBeenCalled();
    await d.onAbandoned(job("BUILD"));
    expect(jr.failAbandonedJob).toHaveBeenCalledTimes(1);
  });
});
