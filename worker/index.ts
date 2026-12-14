// Build worker: a long-running process that takes queued builds from the database and runs them (no 300 second limit).
//   npm run worker          start (a Render "Background Worker", a VM, or a second terminal while developing)
//   npm run worker:check    only checks that everything loads and the settings are present, then exits
//
// Needs the same DATABASE_URL and AI keys as the web app. Any number of workers can run at the same time.
import { createRealWorker, newWorkerId } from "@/lib/build/worker-deps";
import { aiConfigured } from "@/lib/ai";
import { sandboxFromEnv } from "@/lib/sandbox";

async function main() {
  const problems: string[] = [];
  if (!process.env.DATABASE_URL) problems.push("DATABASE_URL is not set.");
  if (!aiConfigured()) problems.push("No AI provider is configured (set GEMINI_API_KEY, ANTHROPIC_API_KEY, or OPENAI_API_KEY + OPENAI_MODEL).");
  const verification = sandboxFromEnv();
  problems.push(...verification.problems);

  if (process.argv.includes("--check")) {
    if (problems.length) {
      console.log("Worker modules load fine, but the settings are incomplete:\n- " + problems.join("\n- "));
      process.exit(process.argv.includes("--strict") ? 1 : 0);
    }
    console.log("Worker check passed: modules load and the settings are present.");
    process.exit(0); // exit explicitly: nothing (database handles, timers) may keep a check running
  }
  if (problems.length) {
    console.error("The worker cannot start:\n- " + problems.join("\n- "));
    process.exit(1);
  }

  const workerId = newWorkerId();
  const worker = createRealWorker({ workerId, info: process.env.RENDER_SERVICE_NAME ? `render:${process.env.RENDER_SERVICE_NAME}` : "worker" });
  console.log(`Build worker ${workerId} started (concurrency ${process.env.WORKER_CONCURRENCY || 2}, verification: ${verification.sandbox ? verification.sandbox.name : "OFF - paid builds are delivered without being compiled or run"}).`);
  worker.start();

  let stopping = false;
  const shutdown = async (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.log(`${signal} received: finishing ${worker.running()} running build(s) before exit...`);
    await worker.stop(Number(process.env.WORKER_GRACE_MS) || 60_000);
    process.exit(0); // anything still running is picked up by another worker after its heartbeat goes stale
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("unhandledRejection", (e) => console.error("UNHANDLED REJECTION:", e instanceof Error ? e.stack || e.message : e));
}

main().catch((e) => {
  console.error("Worker crashed on start:", e);
  process.exit(1);
});
