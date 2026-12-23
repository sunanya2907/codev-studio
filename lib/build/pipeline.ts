import "server-only";
// The build pipeline: idea in, project files out. It used to live inside the HTTP request of /api/orchestrate (and had to
// finish in 300 seconds); now a worker runs it (lib/build/job-runner.ts), so it can take the time a FULL site needs.
//
// Pure with respect to storage and billing: it asks the AI (callAI), reports progress (emit) and returns the result. Saving
// the result, refunds and events are the job runner's business.
//
// Policy (Phase 1b): a PAID build is never silently smaller than promised. The old "compact frontend" fallback is gone for
// paid builds; each of the 3 frontend parts is retried and, if one still fails, the build FAILS (and is refunded) instead of
// shipping a site without its user area or admin pages. Free builds stay compact on purpose: they are a live preview only.
import { STANDARD_PRICE_LABEL } from "@/lib/plans";
import { normalizeFiles, parseFiles, serializeFiles, type GenFile } from "@/lib/files";
import { qaPendingText } from "@/lib/qa-review";
import { validateBackend, validateFrontend, validateSchema, validateSrs } from "@/lib/validate";
import { contractSections, mergeContract, validateContract } from "@/lib/contract";
import { isHealthcareIdea } from "@/lib/healthcare";
import { addDemoFile, applyQualityBackend, applyQualityFrontend, demoDataPrompt, isCommerceText, mergeRepair, missingPages, parseDemoData, qualityIssues, repairPrompt } from "@/lib/quality";
import { addTrackingBackendFiles, addTrackingFrontendFiles, isTrackingIdea } from "@/lib/tracking";
import { applyBlockFiles, applyBlockSchema, blockIds, blockIssues, blocksFor } from "@/lib/blocks";
import { a11yIssues } from "@/lib/build/audit";
import { applyDesign, designIssues, pickTheme, type ImageSlot, type SiteImage } from "@/lib/design";
import { findImages, imageProvider, imageQueriesPrompt, parseImageQueries } from "@/lib/design/images";
import { exactScope, industryContractIssues, industryPages, pickIndustry, withIndustryBlocks } from "@/lib/industries";
import { applyIndiaFiles, applyIndiaSchema, isIndiaIdea } from "@/lib/india-pack";
import { AiNotConfiguredError, AiUnavailableError } from "@/lib/ai/types";
import type { CallAI } from "@/lib/build/ai-call";
import { askWithCutInfo, dropCutFile, writeFilesInParts } from "@/lib/build/truncation";
import { contractPrompt, srsPrompt, frontendPrompt, FRONTEND_PARTS, backendPrompt, databasePrompt } from "@/lib/agents";
import { applyAppMode, type BuildKind } from "@/lib/app-mode";

// Managed thinking: how many "thinking" tokens each agent may use (Gemini). GEMINI_THINKING_BUDGET overrides all of them.
export const THINK: Record<string, number> = { spec: 2048, frontend: 4096, backend: 4096, database: 1024 };

export const AGENT_KEYS = ["spec", "frontend", "backend", "database", "qa", "flow"] as const;
export type AgentKey = (typeof AGENT_KEYS)[number];

/** Tries per frontend part (first try + retries) before a paid build fails. */
export const FRONTEND_PART_ATTEMPTS = 3;
/**
 * Follow-up requests when an answer is cut off at the output limit (lib/build/truncation.ts): the complete files are kept, the
 * cut one is dropped and asked for again. A cut-off file is never kept: half-written pages are what made paid builds fail.
 */
export const CONTINUATIONS = { frontendPart: 3, backend: 2, compactFrontend: 1 } as const;
const PART_LABEL = ["home, login and shared pages", "user area and feature pages", "admin pages"];

export type PipelineInput = {
  buildId: string;
  prompt: string;
  /** "FREE" builds are a compact live preview; everything else is a full build. */
  tier: string;
  /** "app": an App build (lib/app-mode.ts): app screens and a bottom tab bar. Default: a website. */
  kind?: BuildKind;
  /** Absolute time (ms) after which no new AI attempt is started. */
  deadline: number;
};

export type PipelineDeps = {
  callAI: CallAI;
  emit: (event: Record<string, unknown>) => void;
  log?: Pick<Console, "log" | "error">;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

export type PipelineResult = {
  spec: string;
  frontend: string;
  backend: string;
  database: string;
  qa: string;
  warnings: string[];
  qaPending: boolean;
  flowPending: boolean;
  pagesPending: boolean;
};

export async function runBuildPipeline(input: PipelineInput, deps: PipelineDeps): Promise<PipelineResult> {
  const { buildId, prompt, deadline } = input;
  const { callAI, emit } = deps;
  const log = deps.log ?? console;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const isFree = input.tier === "FREE";
  const app = input.kind === "app" && !isFree; // App builds are for paid plans (the API refuses them on Free)
  const healthcare = isHealthcareIdea(prompt); // doctor / patient apps get privacy + role rules
  const tracking = isTrackingIdea(prompt); // GPS / live-tracking apps get extra rules + a ready-made map
  const commerce = isCommerceText(prompt); // shops get the cart rules + the shared cart store
  // a website for India (rupees, GST, UPI, PIN codes): INDIA_RULES for the agents, the India pack's files (lib/india-pack) for the site
  const india = isIndiaIdea(prompt);
  const pack = (blob: string, part: "frontend" | "backend") => (india ? applyIndiaFiles(blob, part) : blob);
  // integration blocks (payments, notifications, uploads, maps, Google login): tested code written by code, the AI only uses it
  // industry template (shop, clinic, school, bookings, portfolio, SaaS): standard parts, business rules and the blocks it needs
  const industry = pickIndustry(prompt);
  const withIndustry = (bs: Parameters<typeof withIndustryBlocks>[0]) => withIndustryBlocks(bs, industry, prompt);
  let blocks = withIndustry(blocksFor({ idea: prompt, shop: commerce }));
  // design system: the colour theme for this idea (lib/design); pictures are looked up while the agents write the code
  const theme = pickTheme(prompt);
  const warnings: string[] = [];
  const timeLeft = () => deadline - now();
  const event = (agent: AgentKey, status: "start" | "retry" | "done") => emit({ type: "agent", agent, status });

  // One agent: run, check the answer, ask once more if it is broken.
  // The first answer of an agent. Agents that write files continue after a cut-off answer; the others only log it.
  const firstAnswer = async (key: AgentKey, basePrompt: string, thinkingBudget = THINK[key]): Promise<string> => {
    const max = key === "backend" ? CONTINUATIONS.backend : key === "frontend" ? CONTINUATIONS.compactFrontend : -1;
    if (max < 0) {
      const { text, truncated } = await askWithCutInfo(callAI, basePrompt, { thinkingBudget, agent: key });
      if (truncated) log.log("ANSWER CUT", JSON.stringify({ buildId, agent: key, kept: "whole answer (not files)" }));
      return text;
    }
    const r = await writeFilesInParts(callAI, basePrompt, { thinkingBudget, agent: key }, {
      maxContinuations: max,
      canContinue: () => timeLeft() > 90_000,
      onCut: (c) => log.log("ANSWER CUT", JSON.stringify({ buildId, agent: key, round: c.round, keptFiles: c.kept, dropped: c.dropped })),
    });
    if (r.incomplete) warnings.push(`Agent ${AGENT_KEYS.indexOf(key) + 1}: the answer was longer than the AI's output limit even after ${r.continuations} follow-up request(s); the files that were cut off were left out (never kept half-written).`);
    return r.text;
  };

  const runAgent = async (key: AgentKey, basePrompt: string, clean: (t: string) => string, validate: (t: string) => string[], emitStart = true): Promise<string> => {
    if (emitStart) event(key, "start");
    const t0 = now();
    let text = clean(await firstAnswer(key, basePrompt));
    let issues = validate(text);
    if (issues.length) {
      event(key, "retry");
      const second = clean(await firstAnswer(key, `${basePrompt}\n\nYOUR PREVIOUS ANSWER HAD THESE PROBLEMS. Fix all of them and return the COMPLETE corrected answer in the required format:\n- ${issues.join("\n- ")}`, 1024));
      const issues2 = validate(second);
      if (issues2.length <= issues.length) {
        text = second;
        issues = issues2;
      }
    }
    if (issues.some((i) => /^No |defines no models|no datasource|far too short/.test(i)) || !text.trim()) {
      throw new Error(`Agent ${AGENT_KEYS.indexOf(key) + 1} could not produce a usable result (${issues[0] || "empty answer"}). Please try again.`);
    }
    issues.forEach((i) => warnings.push(`Agent ${AGENT_KEYS.indexOf(key) + 1}: ${i}`));
    log.log("BUILD TIMING", JSON.stringify({ buildId, agent: key, seconds: Math.round((now() - t0) / 1000) }));
    event(key, "done");
    return text;
  };

  const buildStartedAt = now();
  const LOCKED = `// Locked on Free Plan. Upgrade to Standard (${STANDARD_PRICE_LABEL}) to view, edit and export the code.`;
  let frontend = LOCKED;
  let backend = LOCKED;
  let database = LOCKED;
  let qa = `# Locked on Free Plan\nUpgrade to Standard (${STANDARD_PRICE_LABEL}) or higher to unlock the code and the QA report.`;

  // Agent 1, step 1: ONLY the contract (SRS sections 5, 6, 7). Agents 2, 3 and 4 start from it immediately, in parallel with
  // the writing of the full SRS (step 2).
  event("spec", "start");
  const contractBase = contractPrompt(prompt, tracking, healthcare, { blocks, industry, india, app });
  let contract = await callAI(contractBase, { thinkingBudget: THINK.spec, agent: "contract" });
  // the industry's required parts count as problems for the one retry, but only a broken contract fails the build
  // (paid builds only: a free build is a quick preview and does not pay for a second try over a missing admin page)
  const checkContract = (t: string) => [...validateContract(t), ...(isFree ? [] : industryContractIssues(t, industry))];
  let contractIssues = checkContract(contract);
  if (contractIssues.length) {
    event("spec", "retry");
    const again = await callAI(`${contractBase}\n\nYOUR PREVIOUS ANSWER HAD THESE PROBLEMS. Fix all of them and return the COMPLETE corrected answer:\n- ${contractIssues.join("\n- ")}`, { agent: "contract" });
    const again2 = checkContract(again);
    if (again2.length <= contractIssues.length) {
      contract = again;
      contractIssues = again2;
    }
  }
  const broken = validateContract(contract);
  if (broken.length) throw new Error(`Agent 1 could not produce a usable contract (${broken[0]}). Please try again.`);
  if (!isFree) for (const i of industryContractIssues(contract, industry)) warnings.push(`Agent 1: ${i}`);
  log.log("BUILD TIMING", JSON.stringify({ buildId, agent: "contract", seconds: Math.round((now() - buildStartedAt) / 1000) }));
  // a contract that turned out to be a shop also gets online payments
  blocks = withIndustry(blocksFor({ idea: prompt, shop: commerce || isCommerceText(contract) }));
  const extras = { blocks, theme, industry, india, app };
  const pagesOfIndustry = industryPages(industry, contract);
  if (blocks.length) log.log("BUILD BLOCKS", JSON.stringify({ buildId, blocks: blockIds(blocks) }));
  // why the site has the size it has: the industry template and where each block came from (the idea, the industry, a shop)
  const fromIdea = new Set(blockIds(blocksFor({ idea: prompt })));
  const fromIndustry = new Set(industry?.blocks ?? []);
  log.log("BUILD SCOPE", JSON.stringify({ buildId, industry: industry?.id ?? null, exactScope: exactScope(prompt), industryPages: pagesOfIndustry.length, blocks: blockIds(blocks).map((id) => ({ id, why: fromIdea.has(id) ? "the idea" : fromIndustry.has(id) ? `the ${industry?.title ?? "industry"} template` : "it is a shop (online payments)" })) }));

  // Full size (paid): three engineers write different pages at the same time. Every part is REQUIRED: a failed part is retried,
  // and when it still fails the whole build fails (refund) rather than silently delivering a smaller site.
  const frontendFullRun = async (): Promise<string> => {
    event("frontend", "start");
    const t0 = now();
    const onePart = async (i: number): Promise<GenFile[]> => {
      // A part that is longer than one AI answer is written in several requests: the complete files are kept, a cut-off file is
      // dropped and written again in the follow-up (lib/build/truncation.ts). Never a half-written page.
      const r = await writeFilesInParts(callAI, frontendPrompt(contract, tracking, healthcare, false, i, extras), { thinkingBudget: THINK.frontend, agent: "frontend" }, {
        maxContinuations: CONTINUATIONS.frontendPart,
        canContinue: () => timeLeft() > 90_000,
        onCut: (c) => log.log("FRONTEND PART CUT", JSON.stringify({ buildId, part: i + 1, round: c.round, keptFiles: c.kept, dropped: c.dropped })),
      });
      if (!/^=== FILE: /m.test(r.text)) throw new Error(`Frontend part ${i + 1} had no files.`);
      if (r.incomplete) warnings.push(`Agent 2: part ${i + 1} (${PART_LABEL[i] ?? "more pages"}) was still longer than the AI's output limit after ${r.continuations} follow-up request(s); its last cut-off file was left out and the page completion adds what is missing.`);
      return parseFiles(r.text, "app/page.tsx");
    };
    const done = new Map<number, GenFile[]>();
    let pending = Array.from({ length: FRONTEND_PARTS }, (_, i) => i);
    let lastError: unknown;
    for (let attempt = 1; attempt <= FRONTEND_PART_ATTEMPTS && pending.length; attempt++) {
      if (attempt > 1) {
        if (timeLeft() < 90_000) break; // not enough time for another full part
        event("frontend", "retry");
        await sleep(2000 * (attempt - 1));
      }
      const settled = await Promise.allSettled(pending.map((i) => onePart(i)));
      const still: number[] = [];
      settled.forEach((r, k) => {
        if (r.status === "fulfilled") done.set(pending[k], r.value);
        else {
          still.push(pending[k]);
          lastError = r.reason;
        }
      });
      pending = still;
    }
    if (pending.length) {
      if (lastError instanceof AiNotConfiguredError) throw lastError;
      log.error("FRONTEND PARTS FAILED:", JSON.stringify({ buildId, parts: pending.map((i) => i + 1), error: lastError instanceof AiUnavailableError ? lastError.reason : String((lastError as Error)?.message || lastError) }));
      const names = pending.map((i) => `part ${i + 1} (${PART_LABEL[i] ?? "more pages"})`).join(" and ");
      throw new Error(`Agent 2 could not finish the full website: ${names} could not be written after ${FRONTEND_PART_ATTEMPTS} tries. Please try again.`);
    }
    const byPath = new Map<string, GenFile>();
    for (let i = 0; i < FRONTEND_PARTS; i++) for (const f of done.get(i) ?? []) if (!byPath.has(f.path)) byPath.set(f.path, f); // first writer wins (part 1 owns shared files)
    const merged = serializeFiles([...byPath.values()]);
    const issues = validateFrontend(merged);
    if (issues.some((x) => /^No |far too short/.test(x))) throw new Error(`Agent 2 could not produce a usable result (${issues[0]}). Please try again.`);
    issues.forEach((x) => warnings.push(`Agent 2: ${x}`));
    log.log("BUILD TIMING", JSON.stringify({ buildId, agent: "frontend", seconds: Math.round((now() - t0) / 1000), files: byPath.size }));
    emit({ type: "agent", agent: "frontend", status: "done", files: byPath.size }); // the progress panel shows how many files Agent 2 wrote
    return merged;
  };
  // Free builds only: the compact frontend (home, login, register, admin login, dashboard) for the Live Preview.
  const frontendCompactRun = () => runAgent("frontend", frontendPrompt(contract, tracking, healthcare, true, undefined, extras), (t) => normalizeFiles(t, "app/page.tsx"), validateFrontend);
  const frontendRun = () => (isFree ? frontendCompactRun() : frontendFullRun());
  log.log("FRONTEND SIZE", JSON.stringify({ buildId, compact: isFree, minutesLeft: Math.round(timeLeft() / 60000) }));

  // Agent 1, step 2: the full SRS document, written to match the contract. One retry; if it still fails the build succeeds and the
  // contract is saved as the SRS (with a warning), because the code does not depend on the rest of the document.
  const specRun = async (): Promise<string> => {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const full = await runAgent("spec", srsPrompt(prompt, tracking, healthcare, contract, extras), (t) => t, validateSrs, false);
        return mergeContract(full, contract);
      } catch (e) {
        if (e instanceof AiNotConfiguredError) throw e;
        log.error("FULL SRS FAILED:", JSON.stringify({ buildId, attempt, error: e instanceof AiUnavailableError ? e.reason : String((e as Error)?.message || e) }));
        if (attempt === 2 || timeLeft() < 90_000) break;
        await sleep(2000);
      }
    }
    warnings.push("Agent 1: the full requirements document could not be written this time; only the data model, API and pages (the contract the code was built from) are saved.");
    event("spec", "done");
    return contract;
  };

  // The temporary DEMO DATABASE of the Live Preview (realistic rows, settings, demo accounts). If it fails the preview still works.
  const demoRun = async (): Promise<string | null> => {
    try {
      if (timeLeft() < 60_000) return null;
      const text = await callAI(demoDataPrompt(contract), { thinkingBudget: 0, maxOutputTokens: 12000, agent: "demo" });
      const parsed = parseDemoData(text);
      if (!parsed) warnings.push("Demo database: the sample data could not be read this time, so the preview shows empty lists. Demo logins still work.");
      return parsed;
    } catch (e) {
      log.error("DEMO DATA FAILED:", e instanceof AiUnavailableError ? e.reason : e);
      return null;
    }
  };

  // Stock photos for the site's image slots (only with a PEXELS_API_KEY / UNSPLASH_ACCESS_KEY; never fails the build).
  const imagesRun = async (): Promise<Partial<Record<ImageSlot, SiteImage>>> => {
    if (!imageProvider() || timeLeft() < 90_000) return {};
    try {
      const text = await callAI(imageQueriesPrompt(prompt), { thinkingBudget: 0, maxOutputTokens: 400, agent: "images" }).catch(() => "");
      return await findImages(parseImageQueries(text, theme));
    } catch (e) {
      log.error("IMAGES FAILED:", e instanceof AiUnavailableError ? e.reason : e);
      return {};
    }
  };

  let spec = contract;
  if (isFree) {
    // Free builds only need the UI for the Live Preview (the SRS is locked), so the contract is enough.
    event("spec", "done");
    const [freeFrontend, freeDemo, freeImages] = await Promise.all([frontendRun(), demoRun(), imagesRun()]);
    frontend = freeFrontend;
    if (tracking) frontend = addTrackingFrontendFiles(frontend);
    frontend = applyQualityFrontend(frontend, commerce || isCommerceText(contract));
    frontend = pack(applyBlockFiles(frontend, "frontend", blocks), "frontend");
    frontend = applyDesign(frontend, { theme, images: freeImages });
    frontend = addDemoFile(frontend, freeDemo);
  } else {
    // Agents 2, 3, 4 and the full SRS all run at the same time, from the same contract
    const jobs: (() => Promise<string>)[] = [
      () => frontendRun(),
      () => runAgent("backend", backendPrompt(contract, tracking, healthcare, extras), (t) => normalizeFiles(t, "app/api/route.ts"), validateBackend),
      () => runAgent("database", databasePrompt(contract, tracking, healthcare, extras), (t) => t, validateSchema),
      () => specRun(),
    ];
    // Several AI calls at once can hit a rate limit / overload on ONE of them. Re-run only the ones that failed (once, while
    // there is time left) instead of throwing the build away. Not the frontend (job 0): it retries each of its parts itself,
    // and re-running all of it would throw away the parts that worked and pay for them twice.
    const demoPromise = demoRun(); // runs at the same time as the four jobs
    const imagesPromise = imagesRun();
    const results: PromiseSettledResult<string>[] = await Promise.allSettled(jobs.map((j) => j()));
    for (let n = 0; n < jobs.length; n++) {
      if (n !== 0 && results[n].status === "rejected" && timeLeft() > 90_000) {
        await sleep(3000);
        results[n] = (await Promise.allSettled([jobs[n]()]))[0];
      }
    }
    const failedJob = results.find((r) => r.status === "rejected") as PromiseRejectedResult | undefined;
    if (failedJob) throw failedJob.reason;
    [frontend, backend, database, spec] = results.map((r) => (r as PromiseFulfilledResult<string>).value);
    if (tracking) {
      frontend = addTrackingFrontendFiles(frontend);
      backend = addTrackingBackendFiles(backend);
    }
    // Files written by code, not by the AI: Back/Close on auth pages, the shared cart, the secure session.
    const isShop = commerce || isCommerceText(contract);
    frontend = applyDesign(pack(applyBlockFiles(applyQualityFrontend(frontend, isShop), "frontend", blocks), "frontend"), { theme, images: await imagesPromise });
    backend = pack(applyBlockFiles(applyQualityBackend(backend), "backend", blocks), "backend");
    database = india ? applyIndiaSchema(applyBlockSchema(database, blocks)) : applyBlockSchema(database, blocks);
    const provided = (k: "frontend" | "backend", blob: string) => (k === "frontend" ? applyDesign(pack(applyBlockFiles(applyQualityFrontend(blob, isShop), "frontend", blocks), "frontend"), { theme }) : pack(applyBlockFiles(applyQualityBackend(blob), "backend", blocks), "backend"));
    // the quality checks plus "did the AI use the blocks it was given"
    const inspect = (fe: string, be: string) => {
      const q = qualityIssues(fe, be, isShop);
      const b = blockIssues(fe, be, blocks);
      return { frontend: [...q.frontend, ...b.frontend, ...designIssues(fe), ...a11yIssues(fe)], backend: [...q.backend, ...b.backend] };
    };

    // Automatic inspection (plain code). Anything it finds is fixed by ONE focused repair call per module, only for the affected
    // files. The result is kept only if it is not worse. (Phase 1c replaces this by compile-and-run repair loops.)
    const found = inspect(frontend, backend);
    const repairs = (["frontend", "backend"] as const)
      .filter((k) => found[k].length > 0)
      .map(async (k) => {
        const blob = k === "frontend" ? frontend : backend;
        const defaultPath = k === "frontend" ? "app/page.tsx" : "app/api/route.ts";
        if (timeLeft() < 110_000) {
          warnings.push(`Quality check: ${found[k].length} ${k} finding(s) were not auto-fixed (not enough time). See the QA report.`);
          return;
        }
        try {
          const reply = await askWithCutInfo(callAI, repairPrompt(k, blob, found[k], contractSections(contract) || contract), { thinkingBudget: 2048, agent: "repair" });
          // a cut-off repair answer: keep only its complete files (a half-written file would replace a working one)
          const answer = reply.truncated ? dropCutFile(reply.text).text : reply.text;
          if (reply.truncated) log.log("ANSWER CUT", JSON.stringify({ buildId, agent: "repair", part: k, dropped: dropCutFile(reply.text).dropped }));
          let fixed = mergeRepair(blob, answer, defaultPath);
          fixed = provided(k, fixed);
          const before = inspect(frontend, backend)[k].length;
          const after = inspect(k === "frontend" ? fixed : frontend, k === "backend" ? fixed : backend)[k].length;
          const valid = (k === "frontend" ? validateFrontend(fixed) : validateBackend(fixed)).length <= (k === "frontend" ? validateFrontend(blob) : validateBackend(blob)).length;
          if (after < before && valid) {
            if (k === "frontend") frontend = fixed;
            else backend = fixed;
          }
        } catch (e) {
          log.error("QUALITY REPAIR FAILED:", k, e instanceof AiUnavailableError ? e.reason : e);
          warnings.push(`Quality check: the automatic fix of the ${k} could not run this time. See the QA report.`);
        }
      });
    await Promise.all(repairs);
    // App build: the bottom tab bar, from the pages that now exist (written by code, lib/app-mode.ts)
    if (app) frontend = applyAppMode(frontend);
    frontend = addDemoFile(frontend, await demoPromise);
    // Agent 5 (QA & security review) runs as its own request (/api/orchestrate/qa) right after this build is saved. The
    // placeholder carries the small warnings.
    qa = qaPendingText(warnings);
  }

  log.log("BUILD TIMING", JSON.stringify({ buildId, total: true, seconds: Math.round((now() - buildStartedAt) / 1000) }));
  return {
    spec,
    frontend,
    backend,
    database,
    qa,
    warnings,
    qaPending: !isFree,
    flowPending: !isFree,
    pagesPending: missingPages(contractSections(contract) || contract, frontend, commerce || isCommerceText(contract), pagesOfIndustry).length > 0,
  };
}
