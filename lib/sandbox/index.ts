// Chooses the sandbox from the environment. Pure function over an env object (testable).
//   VERIFY_SANDBOX=cloudrun | local | off      (unset: off in development, a configuration PROBLEM in production)
import fs from "node:fs";
import path from "node:path";
import type { Sandbox } from "@/lib/build/verify-types";
import { createCloudRunSandbox } from "@/lib/sandbox/cloudrun";
import { createGcpAuth, parseServiceAccount } from "@/lib/sandbox/gcp";
import { createLocalSandbox } from "@/lib/sandbox/local";

export type SandboxMode = "cloudrun" | "local" | "off";
export type SandboxSelection = { mode: SandboxMode; sandbox: Sandbox | null; problems: string[] };

type Env = Record<string, string | undefined>;

export function sandboxFromEnv(env: Env = process.env): SandboxSelection {
  const raw = (env.VERIFY_SANDBOX ?? "").trim().toLowerCase();
  const production = env.NODE_ENV === "production";
  const allowUnverified = env.ALLOW_UNVERIFIED_BUILDS === "1";

  if (!raw) {
    if (production && !allowUnverified) {
      return { mode: "off", sandbox: null, problems: ["VERIFY_SANDBOX is not set. Paid builds would be delivered WITHOUT being compiled or run. Set VERIFY_SANDBOX=cloudrun (or local), or ALLOW_UNVERIFIED_BUILDS=1 to accept that knowingly."] };
    }
    return { mode: "off", sandbox: null, problems: [] };
  }
  if (raw === "off") {
    if (production && !allowUnverified) return { mode: "off", sandbox: null, problems: ["VERIFY_SANDBOX=off in production delivers paid builds WITHOUT compiling or running them. Set ALLOW_UNVERIFIED_BUILDS=1 to accept that knowingly."] };
    return { mode: "off", sandbox: null, problems: [] };
  }
  if (raw === "local") {
    const runner = path.resolve(env.VERIFY_RUNNER_PATH ?? "sandbox/runner.mjs");
    if (!fs.existsSync(runner)) return { mode: "local", sandbox: null, problems: [`VERIFY_SANDBOX=local but the runner was not found at ${runner}.`] };
    return { mode: "local", sandbox: createLocalSandbox({ env }), problems: [] };
  }
  if (raw === "cloudrun") {
    const problems: string[] = [];
    for (const k of ["GCP_PROJECT", "CLOUD_RUN_JOB", "VERIFY_BUCKET", "GCP_SERVICE_ACCOUNT_JSON"]) if (!env[k]?.trim()) problems.push(`VERIFY_SANDBOX=cloudrun needs ${k}.`);
    if (problems.length) return { mode: "cloudrun", sandbox: null, problems };
    try {
      const auth = createGcpAuth(parseServiceAccount(env.GCP_SERVICE_ACCOUNT_JSON as string));
      const sandbox = createCloudRunSandbox(
        {
          project: env.GCP_PROJECT as string,
          region: env.GCP_REGION?.trim() || "asia-south1",
          job: env.CLOUD_RUN_JOB as string,
          bucket: env.VERIFY_BUCKET as string,
          prefix: env.VERIFY_BUCKET_PREFIX,
          timeoutSec: Number(env.VERIFY_TIMEOUT_MS) ? Math.floor(Number(env.VERIFY_TIMEOUT_MS) / 1000) : undefined,
        },
        { auth }
      );
      return { mode: "cloudrun", sandbox, problems: [] };
    } catch (e) {
      return { mode: "cloudrun", sandbox: null, problems: [(e as Error).message] };
    }
  }
  return { mode: "off", sandbox: null, problems: [`VERIFY_SANDBOX="${raw}" is not valid. Use cloudrun, local or off.`] };
}
