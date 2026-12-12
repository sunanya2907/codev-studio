import { describe, expect, it } from "vitest";
import { BUILD_STALE_MS, JOB_SILENT_MS, QUEUE_MAX_WAIT_MS, isAbandoned } from "@/lib/builds";

const NOW = Date.parse("2026-12-12T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms);

describe("which old BUILDING rows are really abandoned", () => {
  it("a build made before the queue existed (no job) keeps the old rule", () => {
    expect(isAbandoned(null, NOW)).toBe(true);
    expect(BUILD_STALE_MS).toBe(7 * 60_000);
  });

  it("a running job with a recent heartbeat is alive, even after an hour", () => {
    expect(isAbandoned({ status: "RUNNING", createdAt: ago(60 * 60_000), heartbeatAt: ago(20_000) }, NOW)).toBe(false);
  });

  it("a running job whose worker went silent is abandoned", () => {
    expect(isAbandoned({ status: "RUNNING", createdAt: ago(20 * 60_000), heartbeatAt: ago(JOB_SILENT_MS + 1000) }, NOW)).toBe(true);
    expect(isAbandoned({ status: "RUNNING", createdAt: ago(20 * 60_000), heartbeatAt: null }, NOW)).toBe(true);
  });

  it("a job waiting in the queue is alive for a while, then given up", () => {
    expect(isAbandoned({ status: "QUEUED", createdAt: ago(15 * 60_000), heartbeatAt: null }, NOW)).toBe(false);
    expect(isAbandoned({ status: "QUEUED", createdAt: ago(QUEUE_MAX_WAIT_MS + 1000), heartbeatAt: null }, NOW)).toBe(true);
  });

  it("a finished job whose history row never closed is cleaned up", () => {
    expect(isAbandoned({ status: "DONE", createdAt: ago(60_000), heartbeatAt: ago(1000) }, NOW)).toBe(true);
    expect(isAbandoned({ status: "FAILED", createdAt: ago(60_000), heartbeatAt: ago(1000) }, NOW)).toBe(true);
  });
});
