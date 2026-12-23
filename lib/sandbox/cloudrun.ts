// Cloud Run Jobs sandbox: every check runs in its own throw-away container (sandbox/Dockerfile), in the region you choose
// (default asia-south1, Mumbai). The studio never talks to the container directly:
//
//   1. upload the project (gzipped JSON) to a Cloud Storage bucket
//   2. run the job with the file locations as environment overrides   (POST .../jobs/<job>:run)
//   3. poll the execution until it has a completion time             (GET  .../executions/<id>)
//   4. download the report the runner wrote                          (GET  storage .../o/<report>?alt=media)
//   5. delete the files
//
// With a progress listener (the verify loop always has one), the runner also writes the status of its steps to a small
// progress file while it runs, and step 3 reads it after every poll: the progress panel then shows every step live.
//
// The container gets no secrets: it reads and writes only through short names it was given, with its own service account.
import { gzipSync } from "node:zlib";
import { randomBytes } from "node:crypto";
import { isRunnerReport } from "@/lib/sandbox/local";
import type { GcpAuth } from "@/lib/sandbox/gcp";
import { SandboxError, toStepUpdate, type RunnerReport, type Sandbox, type VerifyInput } from "@/lib/build/verify-types";

export type CloudRunConfig = {
  project: string;
  region: string;
  job: string;
  bucket: string;
  /** Folder inside the bucket (a lifecycle rule should delete old objects in it as a safety net). */
  prefix?: string;
  /** Longest a single check may take. */
  timeoutSec?: number;
  pollMs?: number;
};

export type CloudRunDeps = {
  auth: GcpAuth;
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  newId?: () => string;
};

type Execution = { name?: string; completionTime?: string; succeededCount?: number; failedCount?: number; cancelledCount?: number; logUri?: string };

export function createCloudRunSandbox(cfg: CloudRunConfig, deps: CloudRunDeps): Sandbox {
  const doFetch = deps.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const newId = deps.newId ?? (() => `${now()}-${randomBytes(4).toString("hex")}`);
  const pollMs = cfg.pollMs ?? 5000;
  const prefix = (cfg.prefix ?? "verify/").replace(/^\/+/, "").replace(/\/*$/, "/");
  const enc = encodeURIComponent;

  /** One HTTP call with the access token; retries rate limits and server errors twice. */
  async function call(what: string, method: string, url: string, init: { body?: BodyInit; headers?: Record<string, string> } = {}, okStatuses: number[] = []): Promise<Response> {
    let last: Response | null = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      let res: Response;
      try {
        res = await doFetch(url, { method, headers: { Authorization: `Bearer ${await deps.auth.getToken()}`, ...init.headers }, body: init.body });
      } catch (e) {
        if (attempt === 2) throw new SandboxError(`${what}: network error (${(e as Error).message})`, true);
        await sleep(1000 * 2 ** attempt);
        continue;
      }
      if (res.ok || okStatuses.includes(res.status)) return res;
      last = res;
      if (res.status !== 429 && res.status < 500) break;
      await sleep(1000 * 2 ** attempt);
    }
    const status = last?.status ?? 0;
    const text = last ? (await last.text().catch(() => "")).slice(0, 300) : "";
    const hint = status === 401 || status === 403 ? " (check the service account's roles: Cloud Run job runner on the job, Storage object admin on the bucket)" : status === 404 ? " (check GCP_PROJECT, GCP_REGION, CLOUD_RUN_JOB and VERIFY_BUCKET)" : "";
    throw new SandboxError(`${what}: HTTP ${status} ${text}${hint}`, status === 429 || status >= 500);
  }

  const deleteObject = (obj: string) => call("cleanup", "DELETE", `https://storage.googleapis.com/storage/v1/b/${cfg.bucket}/o/${enc(obj)}`, {}, [404]).catch(() => undefined);

  return {
    name: `cloudrun:${cfg.region}`,
    requiresDatabase: true, // the image contains PostgreSQL: a check without it is not accepted as proof
    async verify(input: VerifyInput): Promise<RunnerReport> {
      const id = newId();
      const inObj = `${prefix}${id}/project.json.gz`;
      const outObj = `${prefix}${id}/report.json`;
      const progressObj = `${prefix}${id}/progress.json`;
      const live = typeof input.onStep === "function";
      const remainingSec = input.deadline ? Math.floor((input.deadline - now()) / 1000) : Infinity;
      const timeoutSec = Math.max(120, Math.min(cfg.timeoutSec ?? 1200, remainingSec));
      let execName = "";
      const told = new Map<string, string>(); // step -> the status the listener already has
      /** Passes the steps the runner reported since the last look on. One try: progress never fails or slows a check. */
      const readProgress = async () => {
        try {
          const res = await doFetch(`https://storage.googleapis.com/storage/v1/b/${cfg.bucket}/o/${enc(progressObj)}?alt=media`, { method: "GET", headers: { Authorization: `Bearer ${await deps.auth.getToken()}` } });
          if (!res.ok) return; // 404: the runner has not written it yet (or it is an older image that never does)
          const body = (await res.json().catch(() => null)) as { steps?: unknown } | null;
          for (const raw of Array.isArray(body?.steps) ? body.steps : []) {
            const step = toStepUpdate(raw);
            if (!step || told.get(step.name) === step.status) continue;
            told.set(step.name, step.status);
            input.onStep?.(step);
          }
        } catch {
          /* progress is a courtesy */
        }
      };

      try {
        // 1. upload
        const gz = gzipSync(Buffer.from(JSON.stringify({ files: input.files.map((f) => ({ path: f.path, content: f.content })), ...(input.browserEnforce === false ? { checks: { browserEnforce: false } } : {}) })));
        await call("upload", "POST", `https://storage.googleapis.com/upload/storage/v1/b/${cfg.bucket}/o?uploadType=media&name=${enc(inObj)}`, { body: new Uint8Array(gz), headers: { "Content-Type": "application/gzip" } });

        // 2. start the job
        const run = await call(
          "start job",
          "POST",
          `https://run.googleapis.com/v2/projects/${cfg.project}/locations/${cfg.region}/jobs/${cfg.job}:run`,
          {
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              overrides: {
                containerOverrides: [
                  {
                    env: [
                      { name: "RUNNER_IN_URI", value: `gs://${cfg.bucket}/${inObj}` },
                      { name: "RUNNER_OUT_URI", value: `gs://${cfg.bucket}/${outObj}` },
                      { name: "RUNNER_TIMEOUT_MS", value: String(Math.max(60, timeoutSec - 45) * 1000) },
                      ...(live ? [{ name: "RUNNER_PROGRESS_URI", value: `gs://${cfg.bucket}/${progressObj}` }] : []),
                    ],
                  },
                ],
                taskCount: 1,
                timeout: `${timeoutSec}s`,
              },
            }),
          }
        );
        const op = (await run.json().catch(() => ({}))) as { name?: string; done?: boolean; metadata?: { name?: string }; response?: { name?: string } };
        execName = [op.metadata?.name, op.response?.name].find((n) => typeof n === "string" && /\/executions\//.test(n)) ?? "";

        // The operation normally carries the execution name. If it does not, wait for the operation itself.
        for (let i = 0; !execName && i < 12; i++) {
          if (!op.name) throw new SandboxError("start job: Google returned no execution name.", true);
          await sleep(pollMs);
          const o = (await (await call("poll operation", "GET", `https://run.googleapis.com/v2/${op.name}`)).json().catch(() => ({}))) as typeof op;
          execName = [o.metadata?.name, o.response?.name].find((n) => typeof n === "string" && /\/executions\//.test(n)) ?? "";
        }
        if (!execName) throw new SandboxError("start job: could not find the execution.", true);

        // 3. wait for it
        const giveUpAt = now() + (timeoutSec + 60) * 1000;
        let exec: Execution = {};
        for (;;) {
          if (input.signal?.aborted) throw new SandboxError("The check was cancelled.", true);
          exec = (await (await call("poll execution", "GET", `https://run.googleapis.com/v2/${execName}`)).json().catch(() => ({}))) as Execution;
          if (exec.completionTime) break;
          if (now() > giveUpAt) throw new SandboxError(`The check did not finish within ${timeoutSec} seconds.`, true);
          if (live) await readProgress();
          await sleep(pollMs);
        }

        // 4. the report
        const res = await call("download report", "GET", `https://storage.googleapis.com/storage/v1/b/${cfg.bucket}/o/${enc(outObj)}?alt=media`, {}, [404]);
        if (res.status === 404) {
          const why = (exec.failedCount ?? 0) > 0 ? "the container failed" : (exec.cancelledCount ?? 0) > 0 ? "the execution was cancelled" : "the runner wrote no report";
          throw new SandboxError(`The sandbox gave no result: ${why}${exec.logUri ? ` (logs: ${exec.logUri})` : ""}.`, true);
        }
        const report: unknown = await res.json().catch(() => null);
        if (!isRunnerReport(report)) throw new SandboxError("The sandbox's report has an unexpected shape.", true);
        return report;
      } catch (e) {
        if (execName) await call("cancel", "POST", `https://run.googleapis.com/v2/${execName}:cancel`, { headers: { "Content-Type": "application/json" }, body: "{}" }, [400, 404, 409]).catch(() => undefined); // best effort: do not keep paying for an abandoned check
        throw e;
      } finally {
        await Promise.all([deleteObject(inObj), deleteObject(outObj), ...(live ? [deleteObject(progressObj)] : [])]);
      }
    },
  };
}
