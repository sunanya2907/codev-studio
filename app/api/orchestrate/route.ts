import { NextResponse } from "next/server";
import { ADVANCED_PROMPT_MAX, BUILD_PROMPT_MAX } from "@/lib/prompt-limits";
import { enterCostScope } from "@/lib/cost-scope";
import { readJsonBody } from "@/lib/body-limit";
import { LIMITS, rateLimit, tooManyRequests } from "@/lib/rate-limit";
import { reportError } from "@/lib/debug-agent";
import { auth } from "@/auth";
import { db } from "@/lib/db";
import { buildCostFor, CUSTOMIZE_COST, STANDARD_PRICE_LABEL, TOKEN_PRICE_LABEL } from "@/lib/plans";
import { applyAppMode, isAppFrontend, parseBuildKind } from "@/lib/app-mode";
import { getBillingState, reserveTokens, refundTokens } from "@/lib/tokens";
import { cleanPath, normalizeFiles, parseFiles, serializeFiles } from "@/lib/files";
import { failBuild, reconcileStaleBuilds } from "@/lib/builds";
import { logActivity } from "@/lib/activity";
import { parseAttachments } from "@/lib/attachments";
import { validateBackend, validateFrontend, validateSchema, validateSrs } from "@/lib/validate";
import { contractSections } from "@/lib/contract";
import { applyQualityBackend, applyQualityFrontend, isCommerceText } from "@/lib/quality";
import { applyBlockFiles, applyBlockSchema, blocksFor } from "@/lib/blocks";
import { applyDesign, designFor } from "@/lib/design";
import { pickIndustry, withIndustryBlocks } from "@/lib/industries";
import { applyIndiaFiles, applyIndiaSchema, hasIndiaPack } from "@/lib/india-pack";
import { AiNotConfiguredError, AiUnavailableError, aiConfigured, generateText } from "@/lib/ai";
import { makeCallAI } from "@/lib/build/ai-call";
import { ensureInlineWorker, inlineWorkerEnabled } from "@/lib/build/inline";
import { AGENT_KEYS, type AgentKey } from "@/lib/build/pipeline";
import { queue } from "@/lib/build/queue-store";
import { customizePrompt } from "@/lib/agents";
import { CHECKED_AGENTS, customizationChecksOn, finishCheck, recordCustomization, VersionError } from "@/lib/versions";
import { versionStore } from "@/lib/versions-db";
import { VERSION_JOB_KIND } from "@/lib/build/version-job";
import { consentMissing } from "@/lib/consent-guard";

// Full builds run in a worker (lib/build/*, `npm run worker`): this request only queues them, so it is quick.
// Single-agent customization still runs inside this request, which is why the limit stays.
export const maxDuration = 300;

// The AI provider (Gemini only) lives in lib/ai.ts.
// The model name is env-configurable there (GEMINI_MODEL).

const MAX_PROMPT_LENGTH = BUILD_PROMPT_MAX; // idea (hidden cap IDEA_MAX_CHARS, lib/prompt-limits.ts) + the answers to the 3 questions
const MAX_ADVANCED_PROMPT_LENGTH = ADVANCED_PROMPT_MAX; // idea + the answers to the advanced website questions
const MAX_INSTRUCTION_LENGTH = 3000;
const MAX_CODE_LENGTH = 600000; // a full-size frontend (20 to 35 files) is well above the old 150000 limit

export async function POST(req: Request) {
  try {
    const session = await auth();
    if (!session?.user?.id) {
      return NextResponse.json(
        { error: "Please sign in to generate apps." },
        { status: 401 }
      );
    }
    const noConsent = await consentMissing(session.user.id); // the current terms + privacy notice (lib/consent.ts)
    if (noConsent) return noConsent;

    let body: Record<string, unknown>;
    try {
      body = await readJsonBody(req);
    } catch {
      return NextResponse.json({ error: "Invalid request body." }, { status: 400 });
    }

    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const agent = typeof body.agent === "string" ? body.agent : undefined;
    const currentCode = typeof body.currentCode === "string" ? body.currentCode : "";
    const historyId = typeof body.historyId === "string" ? body.historyId : "";
    const instruction =
      typeof body.instruction === "string" ? body.instruction.trim() : "";

    if (!aiConfigured()) {
      return NextResponse.json(
        { error: new AiNotConfiguredError().message },
        { status: 500 }
      );
    }

    // Also applies the monthly token refill if this user's period has ended.
    // builds and customizations also cost tokens; this stops a runaway client or script
    const lim = await rateLimit(`build:user:${session.user.id}`, LIMITS.buildPerUser);
    if (!lim.ok) return tooManyRequests(lim);
    const user = await getBillingState(session.user.id);

    if (!user) {
      return NextResponse.json({ error: "User not found." }, { status: 404 });
    }

    const outOfTokens = (cost: number) =>
      NextResponse.json(
        {
          error: `You have used all your plan tokens! This action costs ${cost} token${cost === 1 ? "" : "s"}. Buy extra tokens for ${TOKEN_PRICE_LABEL} each or upgrade your plan.`,
          code: "OUT_OF_TOKENS",
        },
        { status: 402 }
      );

    // Single-agent customization runs inside this request, so it must stop before the host kills the function. (Full builds do
    // not: they run in a worker, see lib/build/.)
    const deadline = Date.now() + (process.env.VERCEL ? (maxDuration - 15) * 1000 : 20 * 60 * 1000);
    const { callAI, providersUsed } = makeCallAI({ generate: generateText, deadline, userId: session.user.id, purpose: agent ? "customize" : "build" });

    // CASE 1: Single-agent customization ("Customize Spec", "Customize UI", ...)
    if (agent && instruction) {
      if (!AGENT_KEYS.includes(agent as AgentKey)) {
        return NextResponse.json({ error: "Unknown agent." }, { status: 400 });
      }
      if (
        instruction.length > MAX_INSTRUCTION_LENGTH ||
        currentCode.length > MAX_CODE_LENGTH
      ) {
        return NextResponse.json(
          { error: "Instruction or code is too long." },
          { status: 413 }
        );
      }

      const attached = parseAttachments(body.attachments);
      if (!attached.ok) return NextResponse.json({ error: attached.error }, { status: 413 });

      // Free users can only preview; code (and editing it) is a paid feature
      if (user.tier === "FREE") {
        return NextResponse.json(
          {
            error:
              `Free Plan only includes the Live Preview. Upgrade to Standard (${STANDARD_PRICE_LABEL}) to view, edit and export the code!`,
            code: "PLAN_LOCKED",
          },
          { status: 403 }
        );
      }

      // Customizing is a paid AI call, so it costs tokens just like a build.
      // Reserve first (atomic), refund if every AI provider fails.
      const balanceAfterReserve = await reserveTokens(session.user.id, CUSTOMIZE_COST);
      if (balanceAfterReserve === null) return outOfTokens(CUSTOMIZE_COST);

      try {
        const isFileModule = agent === "frontend" || agent === "backend";
        const defaultPath = agent === "backend" ? "app/api/route.ts" : "app/page.tsx";

        // Context the build agents had: the idea and the contract (SRS sections 5, 6, 7). Read from the saved build
        // (ownership checked); the editor's own spec is used when it is newer (the person may have edited it).
        const saved = historyId
          ? await db.generationHistory
              .findFirst({ where: { id: historyId, userId: session.user.id }, select: { prompt: true, spec: true, frontend: true, backend: true, database: true } })
              .catch(() => null)
          : null;
        if (saved) enterCostScope({ historyId }); // this customization's AI calls count toward that build's cost
        const idea = (saved?.prompt || prompt).slice(0, 6000);
        const clientSpec = typeof body.spec === "string" && !/^\/\/ Locked on Free Plan/.test(body.spec) ? body.spec.slice(0, 120000) : "";
        const specText = agent === "spec" ? currentCode : clientSpec || saved?.spec || "";
        const contract = agent === "spec" ? "" : (contractSections(specText) || specText).slice(0, 60000);

        // Read-only hints from the other modules so new code lines up with what already exists.
        let siblings = "";
        if (agent === "frontend" && saved?.backend) {
          const routes = parseFiles(saved.backend, "app/api/route.ts").map((f) => f.path).filter((p) => /route\.ts$/.test(p));
          if (routes.length) siblings = `BACKEND ROUTES THAT EXIST (read-only):\n${routes.join("\n")}`;
        }
        if (agent === "backend" && saved?.database) siblings = `DATABASE SCHEMA (read-only):\n${saved.database.slice(0, 30000)}`;

        // the integration blocks this app uses (the same rule as the build, plus blocks its code already uses)
        const industry = pickIndustry(idea);
        const blocks = withIndustryBlocks(blocksFor({ idea, shop: isCommerceText(`${idea}\n${contract}`), code: [saved?.frontend ?? "", saved?.backend ?? "", agent === "frontend" || agent === "backend" ? currentCode : ""] }), industry);
        // the design system's theme this app already uses (its app/theme.css), else the one for its idea
        const theme = designFor(agent === "frontend" ? currentCode : saved?.frontend ?? "", idea).theme;
        // made with the India pack: its rules and files stay (an app made before the pack keeps its own ways, it may count in rupees)
        const india = hasIndiaPack(saved?.frontend, saved?.backend, agent === "frontend" || agent === "backend" ? currentCode : "");
        // an App build (lib/app-mode.ts) stays an app: app screens, and its tab bar is written again from the pages after the change
        const app = isAppFrontend(agent === "frontend" ? currentCode : saved?.frontend);
        const basePrompt = customizePrompt(agent, { idea, instruction, currentCode, contract, siblings, attachmentsText: attached.textBlock, blocks, theme, industry, app, india });
        const think = isFileModule ? 4096 : 2048;

        // Pull the "ALSO UPDATE" line and the DELETE lines out of the answer.
        const ALSO = /^=== ALSO UPDATE:\s*(.*?)\s*===\s*$/im;
        const DEL = /^=== DELETE:\s*(.+?)\s*===\s*$/gim;
        const interpret = (raw: string) => {
          const also = (raw.match(ALSO)?.[1] || "")
            .toLowerCase()
            .split(/[,\s]+/)
            .filter((m) => ["spec", "frontend", "backend", "database"].includes(m) && m !== agent);
          const deletes = [...raw.matchAll(DEL)].map((m) => cleanPath(m[1])).filter((p): p is string => !!p);
          const text = raw.replace(ALSO, "").replace(DEL, "").trim();
          return { text, also: [...new Set(also)], deletes };
        };

        // File modules: the AI returns only the files it changed; they are merged over the existing files, so a
        // change can never wipe the other pages and the answer is never cut off by the output limit.
        const apply = (raw: string) => {
          const r = interpret(raw);
          if (!isFileModule) return { code: r.text, also: r.also, deletes: r.deletes };
          const existing = parseFiles(currentCode, defaultPath);
          const updates = parseFiles(r.text, defaultPath);
          if (!/^=== FILE: /m.test(r.text) && existing.length > 1) {
            return { code: currentCode, also: r.also, deletes: r.deletes, empty: true }; // no usable files came back
          }
          const merged = new Map(existing.map((f) => [f.path, f]));
          for (const u of updates) merged.set(u.path, u);
          for (const d of r.deletes) merged.delete(d);
          return { code: serializeFiles([...merged.values()]), also: r.also, deletes: r.deletes, empty: updates.length === 0 && r.deletes.length === 0 };
        };
        const check = (code: string): string[] =>
          agent === "frontend" ? validateFrontend(code) : agent === "backend" ? validateBackend(code) : agent === "database" ? validateSchema(code) : agent === "spec" ? validateSrs(code) : [];

        let result = apply(await callAI(basePrompt, { attachments: attached.media, thinkingBudget: think, agent }));
        let issues = result.empty ? ["Your answer did not contain any files in the required format."] : check(result.code);
        if (issues.length) {
          // Same safety net as the build: tell the agent what is wrong and ask once more.
          const again = apply(
            await callAI(
              `${basePrompt}\n\nYOUR PREVIOUS ANSWER HAD THESE PROBLEMS. Fix all of them and answer again in the required format:\n- ${issues.join("\n- ")}`,
              { attachments: attached.media, thinkingBudget: 1024, agent }
            )
          );
          const issues2 = again.empty ? ["Your answer did not contain any files in the required format."] : check(again.code);
          if (issues2.length <= issues.length) {
            result = again;
            issues = issues2;
          }
        }
        if (result.empty || !result.code.trim() || (!isFileModule && agent !== "flow" && agent !== "qa" && issues.some((i) => /far too short|defines no models|no datasource/.test(i)))) {
          throw new Error("The change could not be applied this time. Your token was returned, please try again (a shorter, more specific instruction helps).");
        }

        let updatedCode = result.code;
        await logActivity(session.user.id, "CUSTOMIZE", `[${agent}] ${instruction}`, CUSTOMIZE_COST);
        if (isFileModule) updatedCode = normalizeFiles(updatedCode, defaultPath);
        // Keep the guaranteed files (AuthShell, cart, secure session) in place after every change.
        // the app's theme (or one the AI chose on request by rewriting app/theme.css) and its photos stay
        if (agent === "frontend") updatedCode = applyDesign(applyBlockFiles(applyQualityFrontend(updatedCode, isCommerceText(`${idea}\n${contract}`)), "frontend", blocks), designFor(updatedCode, idea));
        if (agent === "frontend" && app) updatedCode = applyAppMode(updatedCode);
        if (agent === "backend") updatedCode = applyBlockFiles(applyQualityBackend(updatedCode), "backend", blocks);
        if (agent === "database") updatedCode = applyBlockSchema(updatedCode, blocks);
        if (india && (agent === "frontend" || agent === "backend")) updatedCode = applyIndiaFiles(updatedCode, agent);
        if (india && agent === "database") updatedCode = applyIndiaSchema(updatedCode);

        // Save it as a new version (version history: diff, undo, restore). A change of the UI, API or database is CHECKED
        // first: it becomes a CHECKING version that a worker compiles and tests (with the Fixer), and it replaces the saved
        // build only when it passes. The token is returned if it does not.
        let version: { number: number; status: "SAVED" | "CHECKING"; jobId?: string } | null = null;
        if (historyId) {
          const check = CHECKED_AGENTS.has(agent) && customizationChecksOn();
          try {
            if (check && !(await queue.hasLiveWorker())) {
              throw new VersionError("The checking service is offline right now, so your change was not saved and your token was returned. Please try again in a few minutes.", "NOT_READY", 503);
            }
            const r = await recordCustomization(versionStore, { historyId, userId: session.user.id, agent, instruction, code: updatedCode, check });
            if (r.applied) version = { number: r.version.number, status: "SAVED" };
            else {
              try {
                const job = await queue.enqueue({ userId: session.user.id, historyId: r.version.id, kind: VERSION_JOB_KIND, payload: { versionId: r.version.id } });
                version = { number: r.version.number, status: "CHECKING", jobId: job.id };
                if (inlineWorkerEnabled()) await ensureInlineWorker();
              } catch (e) {
                await finishCheck(versionStore, r.version.id, { ok: false, error: "The check could not be started.", verification: null });
                throw e;
              }
            }
          } catch (e) {
            if (!(e instanceof VersionError)) throw e; // refunded by the catch below
            await refundTokens(session.user.id, CUSTOMIZE_COST);
            return NextResponse.json({ error: e.message, code: e.code }, { status: e.status });
          }
        }

        return NextResponse.json({
          updatedCode,
          alsoUpdate: result.also, // other modules that need a matching change
          warnings: issues,
          // CHECKING: the change is being tested and is NOT saved yet; follow jobId like a build (GET /api/orchestrate/jobs/<id>)
          version,
          tier: user.tier,
          tokenBalance: balanceAfterReserve,
          aiProviders: providersUsed,
        });
      } catch (genError) {
        await refundTokens(session.user.id, CUSTOMIZE_COST);
        throw genError;
      }
    }

    // CASE 2: Full app build (costs BUILD_COST tokens, or ADVANCED_BUILD_COST for an advanced build). Streams live progress, and is stored in the
    // database from the first second, so closing the tab can never lose a build or a token.
    if (!prompt) {
      return NextResponse.json({ error: "Please describe the app you want to build." }, { status: 400 });
    }
    const advanced = body.advanced === true;
    const kind = parseBuildKind(body.kind); // "website" (default) or "app" (lib/app-mode.ts)
    const buildCost = buildCostFor(kind, advanced);
    const maxPrompt = advanced ? MAX_ADVANCED_PROMPT_LENGTH : MAX_PROMPT_LENGTH;
    if (prompt.length > maxPrompt) {
      return NextResponse.json(
        { error: `Prompt is too long (max ${maxPrompt} characters).` },
        { status: 413 }
      );
    }

    // App builds are for paid plans: say so before anything is charged
    if (kind === "app" && user.tier === "FREE") {
      return NextResponse.json(
        { error: `App builds are part of the paid plans (from ${STANDARD_PRICE_LABEL}). Your free tokens can build a website.`, code: "APP_NEEDS_PLAN" },
        { status: 402 }
      );
    }

    const userId = session.user.id;
    await reconcileStaleBuilds(userId); // returns tokens of builds that were killed earlier

    const running = await db.generationHistory.count({ where: { userId, status: "BUILDING" } });
    if (running > 0) {
      return NextResponse.json(
        { error: "You already have a build running. Wait for it to finish (it also appears in History)." },
        { status: 409 }
      );
    }

    // No worker alive = the build would wait forever. Say so BEFORE anything is charged.
    if (inlineWorkerEnabled()) await ensureInlineWorker();
    if (!(await queue.hasLiveWorker())) {
      return NextResponse.json(
        { error: "The build service is offline right now, so nothing was started and your tokens were not charged. Please try again in a few minutes.", code: "WORKERS_OFFLINE" },
        { status: 503 }
      );
    }

    // Reserve the token atomically BEFORE the expensive work.
    const balanceAfterReserve = await reserveTokens(userId, buildCost);
    if (balanceAfterReserve === null) return outOfTokens(buildCost);

    await logActivity(userId, "BUILD", `${kind === "app" ? "[app] " : ""}${advanced ? "[advanced] " : ""}${prompt}`, buildCost);

    let buildId: string;
    try {
      const row = await db.generationHistory.create({
        data: { userId, prompt, spec: "", frontend: "", backend: "", database: "", qa: "", status: "BUILDING", cost: buildCost },
        select: { id: true },
      });
      buildId = row.id;
    } catch (e) {
      await refundTokens(userId, buildCost);
      throw e;
    }

    // The build itself runs in a worker (lib/build/*, `npm run worker`), not in this request: no 300 second limit, the full
    // frontend is always written, and closing the tab never stops it. This request only queues the job.
    let jobId: string;
    try {
      const job = await queue.enqueue({ userId, historyId: buildId, payload: { prompt, tier: user.tier, cost: buildCost, tokenBalance: balanceAfterReserve, kind } });
      jobId = job.id;
    } catch (e) {
      await failBuild(userId, buildId, "The build could not be queued. Your tokens were returned."); // flips the row and refunds, once
      throw e;
    }
    return NextResponse.json({ queued: true, jobId, historyId: buildId, tier: user.tier, tokenBalance: balanceAfterReserve }, { status: 202 });
  } catch (error: unknown) {
    console.error("ORCHESTRATE ERROR:", error);
    void reportError(error, { source: "server", route: "/api/orchestrate", method: "POST" });
    const message =
      error instanceof AiUnavailableError
        ? `${error.message} Your token was not charged.`
        : error instanceof Error && error.message
        ? error.message
        : "Failed to orchestrate agents.";
    return NextResponse.json({ error: message }, { status: error instanceof AiUnavailableError ? 503 : 500 });
  }
}