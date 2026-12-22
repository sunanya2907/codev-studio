// The Privacy Notice promises that old activity and sign-in records are deleted (lib/retention.ts). Only /api/debug/run does
// that, so the debug-agent workflow must call it on a schedule, without putting its reply into the public Actions log, and a
// failed call must say what the studio answered and what to fix. The step's own script is run here against a fake studio.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const workflow = readFileSync(".github/workflows/debug-agent.yml", "utf8");
const active = workflow
  .split(/\r?\n/)
  .filter((line) => !/^\s*#/.test(line)) // comments do not count
  .join("\n");

describe("daily clean-up (.github/workflows/debug-agent.yml)", () => {
  it("runs once a day and can still be started by hand", () => {
    expect(active).toMatch(/^\s*schedule:\s*$/m);
    const crons = [...active.matchAll(/^\s*-\s*cron:\s*"([^"]+)"/gm)].map((m) => m[1]);
    expect(crons).toHaveLength(1);
    const [minute, hour, ...rest] = crons[0].split(/\s+/);
    expect(minute).toMatch(/^\d{1,2}$/);
    expect(hour).toMatch(/^\d{1,2}$/);
    expect(rest).toEqual(["*", "*", "*"]);
    expect(active).toMatch(/^\s*workflow_dispatch:/m);
  });

  it("calls /api/debug/run with the cron secret, keeps secrets out of the command line and prints only counts", () => {
    const curl = active.split("\n").filter((line) => /\bcurl -/.test(line));
    expect(curl).toHaveLength(1);
    expect(curl[0]).toContain('-H "Authorization: Bearer $CRON_SECRET"');
    expect(curl[0]).toContain('"${SITE_URL%/}/api/debug/run"');
    expect(curl[0]).toContain("-o reply.json"); // the reply goes to a file, never to the log
    expect(curl[0]).not.toMatch(/\s-[a-zA-Z]*v|--verbose|--trace/); // these would print the headers, secret included
    expect(active).not.toMatch(/\bset -[a-z]*x/);
    const secretLines = active.split("\n").filter((line) => line.includes("secrets."));
    expect(secretLines).toHaveLength(2);
    for (const line of secretLines) expect(line).toMatch(/^\s+[A-Z_]+: \$\{\{ secrets\.[A-Z_]+ \}\}\s*$/);
    expect(active).toMatch(/jq -c '\{/);
    expect(active).toMatch(/^permissions: \{\}\s*$/m);
  });

  it("the route it calls deletes the old records", () => {
    expect(readFileSync("app/api/debug/run/route.ts", "utf8")).toMatch(/prunePersonalData\(\)/);
  });

  it("knows the route's own refusals by their exact reply", () => {
    const route = readFileSync("app/api/debug/run/route.ts", "utf8");
    for (const [error, status] of [["Unauthorized.", 401], ["CRON_SECRET is not set.", 503]] as const) {
      expect(route).toContain(`NextResponse.json({ error: ${JSON.stringify(error)} }, { status: ${status} })`);
      expect(active).toContain(`grep -qsF '${JSON.stringify({ error }).slice(1, -1)}' reply.json`);
    }
  });
});

// ---- the step's script, run with bash and curl the way GitHub runs it ----

/** The step's script: the block under `run: |`, without its indentation. */
function stepScript(): string {
  const lines = workflow.split(/\r?\n/);
  const start = lines.findIndex((line) => /^\s*run: \|\s*$/.test(line));
  if (start < 0) throw new Error("no `run: |` block in the workflow");
  const keyIndent = lines[start].search(/\S/);
  const block: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (line.trim() && line.search(/\S/) <= keyIndent) break;
    block.push(line);
  }
  const indent = Math.min(...block.filter((line) => line.trim()).map((line) => line.search(/\S/)));
  return block.map((line) => line.slice(indent)).join("\n").trimEnd() + "\n";
}

// GitHub's Ubuntu runners have bash, curl and jq. On Windows, Git's bash is used (System32's bash.exe would start WSL).
const BASH =
  process.platform === "win32"
    ? [process.env.ProgramFiles, "C:\\Program Files"]
        .filter((dir): dir is string => !!dir)
        .map((dir) => path.join(dir, "Git", "bin", "bash.exe"))
        .find((file) => existsSync(file))
    : "bash";
const found = (tool: string) =>
  !!BASH && spawnSync(BASH, ["--noprofile", "--norc", "-c", `command -v ${tool}`], { stdio: "ignore" }).status === 0;
const CAN_RUN = found("curl") && found("grep");
const HAS_JQ = CAN_RUN && found("jq");
const IN_CI = !!process.env.CI; // on CI nothing here is skipped: a missing tool fails the test instead

const SECRET = ["test", "cron", "secret", "a1b2c3d4e5f6"].join("-");
const MARKER = ["reply", "must", "stay", "private"].join("-"); // in every fake reply: it must never reach the log

type Reply = { status: number; body?: string; type?: string; headers?: Record<string, string> };
type Env = { CRON_SECRET?: string; SITE_URL?: (base: string) => string };

/** Runs the step's script against a fake studio that gives `reply` (or against a closed port), as GitHub runs it. */
async function runStep(reply: Reply | "unreachable", env: Env = {}) {
  const calls: { url?: string; auth?: string }[] = [];
  const server = createServer((req, res) => {
    calls.push({ url: req.url, auth: req.headers.authorization });
    if (reply === "unreachable") {
      res.end();
      return;
    }
    res.writeHead(reply.status, { "content-type": reply.type ?? "application/json", ...reply.headers });
    res.end(reply.body ?? "");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  if (reply === "unreachable") await new Promise((resolve) => server.close(resolve)); // nothing listens there any more
  const dir = mkdtempSync(path.join(tmpdir(), "debug-step-"));
  writeFileSync(path.join(dir, "step.sh"), stepScript());
  try {
    return await new Promise<{ code: number | null; log: string; calls: typeof calls }>((resolve, reject) => {
      const child = spawn(BASH ?? "bash", ["--noprofile", "--norc", "-eo", "pipefail", "step.sh"], {
        cwd: dir, // reply.json is written here, not into the repository
        env: {
          ...process.env,
          CRON_SECRET: env.CRON_SECRET ?? SECRET,
          SITE_URL: (env.SITE_URL ?? ((b: string) => b))(base),
          NO_PROXY: "127.0.0.1",
          no_proxy: "127.0.0.1",
        },
      });
      let log = "";
      child.stdout.on("data", (chunk) => (log += chunk));
      child.stderr.on("data", (chunk) => (log += chunk));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code, log, calls }));
    });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

const json = (value: unknown) => JSON.stringify(value);
const SUMMARY = { analyzed: 2, failed: 0, pending: 1, rateLimitRowsPruned: 3 };

describe("a run of the step (its own script, against a fake studio)", { timeout: 30_000 }, () => {
  const run = it.skipIf(!CAN_RUN && !IN_CI);
  const runWithJq = it.skipIf(!HAS_JQ && !IN_CI);

  runWithJq("on success prints only the counts, and calls /api/debug/run once with the secret", async () => {
    const reply = { ...SUMMARY, personalDataPruned: { days: 180, activity: 4, logins: 5, errors: 6 }, note: MARKER };
    const { code, log, calls } = await runStep({ status: 200, body: json(reply) }, { SITE_URL: (base) => `${base}/` });
    expect(calls).toEqual([{ url: "/api/debug/run", auth: `Bearer ${SECRET}` }]);
    expect(code).toBe(0);
    expect(log).toContain('"analyzed":2');
    expect(log).toContain('"activityDeleted":4');
    expect(log).not.toContain("::error::");
    expect(log).not.toContain(MARKER);
    expect(log).not.toContain(SECRET);
  });

  runWithJq("fails, without printing the reason, when deleting old records failed", async () => {
    const { code, log } = await runStep({ status: 200, body: json({ ...SUMMARY, personalDataPruned: { error: MARKER } }) });
    expect(code).toBe(1);
    expect(log).toContain("::error::Deleting old records failed.");
    expect(log).not.toContain(MARKER);
  });

  runWithJq("fails when SITE_URL answers 200 but is not the studio", async () => {
    const { code, log } = await runStep({ status: 200, type: "text/html", body: `<html>${MARKER}</html>` });
    expect(code).toBe(1);
    expect(log).toContain("::error::SITE_URL answered, but not the way the studio does.");
    expect(log).not.toContain(MARKER);
  });

  const refusals: [string, Reply, string][] = [
    ["the CRON_SECRET does not match", { status: 401, body: json({ error: "Unauthorized.", note: MARKER }) }, "The studio answered 401: the CRON_SECRET secret here is not the same"],
    ["something in front of the studio refuses", { status: 401, type: "text/html", body: `<html>${MARKER}</html>` }, "Something in front of the studio answered 401"],
    ["a firewall refuses", { status: 403, body: MARKER }, "The studio's host answered 403"],
    ["SITE_URL has a wrong address or path", { status: 404, body: MARKER }, "The studio answered 404: SITE_URL must be only the studio's address"],
    ["the studio has no CRON_SECRET", { status: 503, body: json({ error: "CRON_SECRET is not set.", note: MARKER }) }, "The studio answered 503: its CRON_SECRET setting is missing"],
    ["the studio is down", { status: 503, type: "text/html", body: MARKER }, "The studio answered 503: it is down or still starting"],
    ["SITE_URL redirects", { status: 308, body: MARKER, headers: { location: "https://example.com/" } }, "The studio answered 308, a redirect"],
    ["the studio fails", { status: 500, body: MARKER }, "The studio answered 500. The host's logs say why."],
    ["the reply is empty", { status: 401 }, "Something in front of the studio answered 401"],
  ];
  run.each(refusals)("when %s, says what to fix and fails", async (_what, reply, message) => {
    const { code, log, calls } = await runStep(reply);
    expect(calls).toHaveLength(1);
    expect(code).toBe(1);
    expect(log).toContain(`::error::${message}`);
    expect(log.match(/::error::/g)).toHaveLength(1);
    expect(log).not.toContain(MARKER);
    expect(log).not.toContain(SECRET);
  });

  run("when nothing answers at SITE_URL, says so and fails", async () => {
    const { code, log } = await runStep("unreachable");
    expect(code).toBe(1);
    expect(log).toContain("::error::Could not reach the studio (curl error 7).");
  });

  run("without the two secrets, asks for them and calls nothing", async () => {
    const { code, log, calls } = await runStep({ status: 200, body: "{}" }, { CRON_SECRET: "" });
    expect(code).toBe(1);
    expect(log).toContain("::error::Add the repository secrets CRON_SECRET and SITE_URL");
    expect(calls).toHaveLength(0);
  });
});
