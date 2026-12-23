// The logic of the build progress panel (components/BuildProgress.tsx draws it): turns a build's events into stages, a "what
// is happening now" line, a bar that never stands still and a short activity list. Pure functions with no clock of their own:
// tests/build-progress.test.ts drives them with scripted builds, and a page opened later rebuilds the same panel from the
// stored events, because every event says how long ago it was written (lib/build/queue.ts).
//
//   from the worker (job-runner, pipeline, verify loop)   started, agent, early, check, verify, question, answered, done, error
//                                                         (numbered: seq)
//   from the browser itself (EditorClient)                followup (pages, qa, flow), poll            (not numbered)
import { CHECK_GROUPS, OTHER_CHECKS, checkGroupOf, type CheckGroup } from "@/lib/build/check-steps";

/** Nothing new for this long: the panel says the step is still running instead of looking frozen. */
export const STALL_MS = 60_000;
/** No heartbeat from the worker for this long: the panel says the build server is not answering. */
export const NOT_ANSWERING_MS = 180_000;

export type StageKey = "spec" | "database" | "backend" | "frontend" | "check" | "repair" | "pages" | "qa" | "flow";
export type StageStatus = "waiting" | "working" | "done" | "failed" | "skipped";
export type ProgressEvent = { type: string; seq?: number; ago?: number; [key: string]: unknown };

type Agent = "spec" | "database" | "backend" | "frontend";
type FollowUp = "pages" | "qa" | "flow";
type StepStatus = "working" | "ok" | "failed" | "skipped";
type Stage = { status: StageStatus; startedAt?: number; endedAt?: number; retry?: boolean };
type Step = { status: StepStatus; startedAt: number; endedAt?: number; ms?: number };
/** The quick type check before the full check (lib/build/early-check.ts). problems: of the code that is kept; part: being repaired. */
type Early = { status: "working" | "fixing" | "done" | "skipped" | "failed"; startedAt: number; endedAt?: number; problems: number | null; part: string | null; partProblems: number | null };

export type BuildProgressState = {
  startedAt: number;
  limitMs: number;
  attempt: number;
  stages: Record<StageKey, Stage>;
  /** The check round shown, counted from 1 (0 = no check yet), and whether it is still running. */
  round: number;
  roundOpen: boolean;
  roundsEnded: number;
  /** The runner's steps of the current round, and the groups of it already in the activity list. */
  steps: Record<string, Step>;
  noted: string[];
  problems: number | null;
  fixing: { round: number; problems: number } | null;
  /** The quick type check before the full check, on a server that runs one. */
  early: Early | null;
  repairs: number;
  cycleStartedAt?: number;
  filesChanged: number;
  frontendFiles: number | null;
  /** When the last agent finished: the check's share of the bar moves from then on (the parts are put together first). */
  checkClock?: number;
  /** When the main build was over (checks passed or off, or a free build's frontend done): the follow-ups' share moves from then. */
  tailClock?: number;
  saved: boolean;
  /** Which follow-ups the browser runs after the build was saved (from the done event). */
  expect: Record<FollowUp, boolean> | null;
  checksPassed: boolean;
  error: string | null;
  finishedAt?: number;
  /** When the build was over (finished or stopped): every clock stops there. */
  endedAt?: number;
  activity: { n: number; at: number; text: string }[];
  activityCount: number;
  lastEventAt: number;
  poll: { status: string; position: number | null; beatAgoMs: number | null; at: number } | null;
  seq: number;
  /** A question the build asked the person and is waiting on (lib/build/job-runner.ts); null when none is open. */
  question: OpenQuestion | null;
};
export type OpenQuestion = { qid: number; question: string; options: { id: string; label: string }[]; defaultId: string; askedAt: number; waitMs: number };

export type SubStepView = { key: string; label: string; status: StageStatus; seconds: number | null };
export type RowView = { key: StageKey; name: string; detail: string; status: StageStatus; seconds: number | null; sub?: SubStepView[] };
export type ProgressView = {
  title: string;
  /** What is happening right now, in plain words. */
  now: string;
  /** "Still working on ..." / "The build server is not answering ..." (null when all is well). */
  notice: string | null;
  percent: number;
  fraction: number;
  rows: RowView[];
  activity: { key: number; time: string; text: string }[];
  elapsed: string;
  limit: string;
  lastUpdate: string;
  /** For screen readers: changes only when a stage changes. */
  announce: string;
  finished: boolean;
  failed: boolean;
  /** The open question, with the seconds left before the build takes the default. */
  question: (Omit<OpenQuestion, "askedAt" | "waitMs"> & { defaultLabel: string; secondsLeft: number }) | null;
};

const STAGE_KEYS: StageKey[] = ["spec", "database", "backend", "frontend", "check", "repair", "pages", "qa", "flow"];
const AGENTS: Agent[] = ["spec", "database", "backend", "frontend"];
const FOLLOW_UPS: FollowUp[] = ["pages", "qa", "flow"];
const AGENT_NO: Record<Agent, number> = { spec: 1, frontend: 2, backend: 3, database: 4 };
const AGENT_NAME: Record<Agent, string> = { spec: "SRS", frontend: "Frontend", backend: "Backend", database: "Database" };
const AGENT_DOING: Record<Agent, string> = { spec: "writing the requirements (SRS)", frontend: "building the pages", backend: "writing the backend", database: "designing the database" };
const AGENT_NOUN: Record<Agent, string> = { spec: "requirements", frontend: "pages", backend: "backend", database: "database" };
const ROW_NAME: Record<StageKey, string> = {
  spec: "Agent 1 · SRS",
  database: "Agent 4 · Database",
  backend: "Agent 3 · Backend",
  frontend: "Agent 2 · Frontend",
  check: "Checking your site",
  repair: "Repairs",
  pages: "Missing pages",
  qa: "QA & security report",
  flow: "Pseudocode & flowchart",
};
const WORKING: Record<StageKey, string> = {
  spec: "Fixing the data model, API and pages, then writing the full requirements",
  database: "Designing the database schema",
  backend: "Writing the API routes and validation",
  frontend: "Building the multi-page interface",
  check: "Installs, compiles, starts and tests your site",
  repair: "Only when the check finds problems",
  pages: "Writing the pages the first build did not produce",
  qa: "Reviewing the real code, then writing the report",
  flow: "Drawing the flowcharts and writing the pseudocode",
};
const FREE_WORKING: Partial<Record<StageKey, string>> = { spec: "Fixing the data model, API and pages", frontend: "Building your app for the Live Preview" };
const FOLLOW_NOW: Record<FollowUp, string> = { pages: "Adding the remaining pages of your website...", qa: "Agent 5 is writing the QA & security report...", flow: "Drawing the flowcharts and writing the pseudocode..." };
const FOLLOW_SHORT: Record<FollowUp, string> = { pages: "the missing pages", qa: "the QA & security report", flow: "the flowcharts" };

// Share of the bar of each stage, and how fast a working stage moves through it (seconds to reach about half of it).
const SHARE_PAID: Partial<Record<StageKey, number>> = { spec: 0.08, database: 0.04, backend: 0.08, frontend: 0.12, check: 0.24, repair: 0.2, pages: 0.04, qa: 0.1, flow: 0.1 };
const SHARE_FREE: Partial<Record<StageKey, number>> = { spec: 0.2, frontend: 0.6, pages: 0.04, qa: 0.08, flow: 0.08 };
const TAU: Record<StageKey, number> = { spec: 70, database: 25, backend: 55, frontend: 150, check: 300, repair: 240, pages: 60, qa: 60, flow: 60 };

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}`);
const pad = (n: number) => String(n).padStart(2, "0");
/** "45s", "2m 05s" */
export const duration = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${pad(s % 60)}s`;
};
/** Moves from 0 towards 0.95 (never reaches it): a stage's share while it works, so the bar never stands still. */
const curve = (ms: number, tau: number) => (ms <= 0 ? 0 : (0.95 * (ms / 1000)) / (ms / 1000 + tau));
const isFinal = (s: StageStatus) => s === "done" || s === "failed" || s === "skipped";

export function newProgress(startedAt: number): BuildProgressState {
  return {
    startedAt,
    limitMs: 40 * 60_000,
    attempt: 1,
    stages: Object.fromEntries(STAGE_KEYS.map((k) => [k, { status: "waiting" }])) as Record<StageKey, Stage>,
    round: 0,
    roundOpen: false,
    roundsEnded: 0,
    steps: {},
    noted: [],
    problems: null,
    fixing: null,
    early: null,
    repairs: 0,
    filesChanged: 0,
    frontendFiles: null,
    saved: false,
    expect: null,
    checksPassed: false,
    error: null,
    activity: [],
    activityCount: 0,
    lastEventAt: startedAt,
    poll: null,
    seq: 0,
    question: null,
  };
}

/** The state after one more event. `receivedAt`: when the browser got it (minus its `ago` = when it happened). */
export function applyProgress(state: BuildProgressState, ev: ProgressEvent, receivedAt: number): BuildProgressState {
  if (!ev || typeof ev.type !== "string") return state;
  if (ev.type === "poll") {
    return { ...state, poll: { status: String(ev.status ?? ""), position: typeof ev.position === "number" ? ev.position : null, beatAgoMs: typeof ev.beatAgoMs === "number" ? ev.beatAgoMs : null, at: receivedAt } };
  }
  const seq = typeof ev.seq === "number" ? ev.seq : null;
  if (seq !== null && seq <= state.seq) return state; // already applied: a reconnect reads the same events again
  const at = receivedAt - (typeof ev.ago === "number" && ev.ago > 0 ? ev.ago : 0);
  const s: BuildProgressState = { ...state, stages: { ...state.stages }, steps: { ...state.steps }, activity: state.activity.slice(), seq: seq ?? state.seq, lastEventAt: Math.max(state.lastEventAt, at) };
  const set = (k: StageKey, patch: Partial<Stage>) => (s.stages[k] = { ...s.stages[k], ...patch });
  const note = (text: string) => {
    s.activity.unshift({ n: ++s.activityCount, at, text });
    s.activity.length = Math.min(s.activity.length, 40);
  };
  // one line per group of the check when it is over ("Compiling done (2m 05s)"); nothing for groups that did not run
  const noteGroup = (g: CheckGroup, name: string) => {
    if (s.noted.includes(g.key)) return;
    const own = (g.steps.length ? g.steps : [name]).map((x) => s.steps[x]);
    const failed = own.some((x) => x?.status === "failed");
    if (!failed && !own.every((x) => x && x.status !== "working")) return; // more of this group is still to come
    s.noted = [...s.noted, g.key];
    if (!failed && own.every((x) => x?.status === "skipped")) return;
    note(`${g.label} ${failed ? "failed" : "done"} (${duration(own.reduce((sum, x) => sum + (x?.ms ?? 0), 0))})`);
  };
  const putStep = (name: string, status: StepStatus, ms: number | undefined) => {
    const prev = s.steps[name];
    if (status === "working") s.steps[name] = { status, startedAt: prev?.startedAt ?? at };
    else {
      const startedAt = prev?.startedAt ?? (ms !== undefined ? at - ms : at);
      s.steps[name] = { status, startedAt, endedAt: at, ms: ms ?? at - startedAt };
      noteGroup(checkGroupOf(name), name);
    }
  };
  const finishIfOver = () => {
    if (!s.saved || s.error || s.finishedAt !== undefined || !s.expect) return;
    if (FOLLOW_UPS.every((k) => !s.expect![k] || isFinal(s.stages[k].status))) s.finishedAt = s.endedAt = at;
  };

  switch (ev.type) {
    case "started": {
      const attempt = Number(ev.attempt) || 1;
      if (typeof ev.limitMs === "number" && ev.limitMs > 0) s.limitMs = ev.limitMs;
      if (attempt > state.attempt) {
        // the first build server stopped: another one builds it again from the beginning
        for (const k of STAGE_KEYS) s.stages[k] = { status: "waiting" };
        Object.assign(s, { round: 0, roundOpen: false, roundsEnded: 0, steps: {}, noted: [], problems: null, fixing: null, early: null, repairs: 0, cycleStartedAt: undefined, filesChanged: 0, frontendFiles: null, checkClock: undefined, tailClock: undefined });
        note(`The build restarted on another server (attempt ${attempt})`);
      } else note("Build started");
      s.attempt = Math.max(attempt, state.attempt);
      break;
    }
    case "agent": {
      const k = ev.agent as Agent;
      if (!AGENTS.includes(k)) break;
      const st = s.stages[k];
      if (ev.status === "start" || ev.status === "retry") {
        if (st.status !== "working") {
          set(k, { status: "working", startedAt: st.startedAt ?? at, endedAt: undefined });
          note(`Agent ${AGENT_NO[k]} started (${AGENT_NAME[k]})`);
        }
        if (ev.status === "retry") {
          set(k, { retry: true });
          note(`Agent ${AGENT_NO[k]} is double-checking its answer`);
        }
      } else if (ev.status === "done") {
        set(k, { status: "done", startedAt: st.startedAt ?? at, endedAt: at, retry: false });
        const files = k === "frontend" && typeof ev.files === "number" ? ev.files : null;
        if (files !== null) s.frontendFiles = files;
        note(`Agent ${AGENT_NO[k]} finished${files !== null ? ` (${plural(files, "file")})` : ""}`);
        if (s.checkClock === undefined && AGENTS.every((a) => s.stages[a].status === "done")) s.checkClock = at;
        // a free build has only Agents 1 and 2: when its frontend is done, the build is done
        if (k === "frontend" && s.tailClock === undefined && s.stages.backend.status === "waiting" && s.stages.database.status === "waiting") s.tailClock = at;
      }
      break;
    }
    case "check": {
      const name = typeof ev.step === "string" ? ev.step.slice(0, 40) : "";
      const status = ev.status as StepStatus;
      if (!name || !["working", "ok", "failed", "skipped"].includes(status)) break;
      if ((Number(ev.round) || 0) + 1 !== s.round || !s.roundOpen) break; // news from a round that is already over
      putStep(name, status, typeof ev.ms === "number" && ev.ms >= 0 ? ev.ms : undefined);
      break;
    }
    case "verify": {
      const round = (Number(ev.round) || 0) + 1; // the verify loop counts from 0, people from 1
      if (ev.status === "start") {
        Object.assign(s, { round, roundOpen: true, steps: {}, noted: [], fixing: null });
        if (s.checkClock === undefined) s.checkClock = at;
        set("check", { status: "working", startedAt: s.stages.check.startedAt ?? at, endedAt: undefined });
        const changed = typeof ev.changed === "number" ? ev.changed : Array.isArray(ev.fixed) ? ev.fixed.length : null;
        if (round > 1 && changed !== null) {
          s.filesChanged += changed;
          note(`Fixer changed ${plural(changed, "file")}`);
        }
        note(round === 1 ? "Check started" : `Check round ${round} started`);
      } else if (ev.status === "passed" || ev.status === "failed") {
        if (round !== s.round) Object.assign(s, { round, steps: {}, noted: [] });
        // the round's own list: every step, also those a sandbox could not report while it ran (an older sandbox image)
        for (const raw of Array.isArray(ev.steps) ? (ev.steps as { name?: unknown; status?: unknown; ms?: unknown }[]) : []) {
          if (typeof raw?.name !== "string" || !["ok", "failed", "skipped"].includes(String(raw.status))) continue;
          if (s.steps[raw.name] && s.steps[raw.name].status !== "working") continue;
          putStep(raw.name.slice(0, 40), raw.status as StepStatus, typeof raw.ms === "number" && raw.ms >= 0 ? raw.ms : undefined);
        }
        s.roundOpen = false;
        s.roundsEnded = Math.max(s.roundsEnded, round);
        s.problems = typeof ev.errors === "number" ? ev.errors : null;
        if (ev.status === "passed") {
          s.checksPassed = true;
          set("check", { status: "done", endedAt: at });
          if (s.stages.repair.status === "working") set("repair", { status: "done", endedAt: at });
          else if (s.stages.repair.status === "waiting") set("repair", { status: "skipped" });
          if (s.tailClock === undefined) s.tailClock = at;
          note(round === 1 ? "All checks passed" : `Check round ${round} passed: all checks passed`);
        } else note(`Check round ${round}: ${plural(s.problems ?? 0, "problem")}`);
      } else if (ev.status === "fixing") {
        const problems = typeof ev.errors === "number" ? ev.errors : (s.problems ?? 0);
        s.fixing = { round, problems };
        s.repairs = Math.max(s.repairs, round);
        s.cycleStartedAt = at;
        set("repair", { status: "working", startedAt: s.stages.repair.startedAt ?? at, endedAt: undefined });
        note(`Repair round ${round}: fixing ${plural(problems, "problem")}`);
      } else if (ev.status === "skipped") {
        set("check", { status: "skipped", startedAt: at, endedAt: at });
        set("repair", { status: "skipped" });
        if (s.tailClock === undefined) s.tailClock = at;
        note("The automatic check is switched off on this server");
      }
      break;
    }
    case "early": {
      // the quick type check before the full check: each part with errors is repaired at once (lib/build/early-check.ts)
      const count = (x: unknown) => (typeof x === "number" && x >= 0 ? x : null);
      const part = typeof ev.part === "string" && ["database", "backend", "frontend"].includes(ev.part) ? ev.part : null;
      const e: Early = s.early ?? { status: "working", startedAt: at, problems: null, part: null, partProblems: null };
      if (ev.status === "start") {
        s.early = { status: "working", startedAt: at, problems: null, part: null, partProblems: null };
        if (s.checkClock === undefined) s.checkClock = at;
        set("check", { status: "working", startedAt: s.stages.check.startedAt ?? at, endedAt: undefined });
        note("Quick type check started");
      } else if (ev.status === "result") {
        const kept = ev.kept !== false;
        const n = count(ev.errors) ?? 0;
        s.early = { ...e, status: "working", part: null, partProblems: null, problems: kept ? n : e.problems };
        if (!part) note(n ? `Quick type check: ${plural(n, "problem")}` : "Quick type check passed: no problems");
        else note(kept ? `${part[0].toUpperCase()}${part.slice(1)} repaired: ${plural(n, "problem")} left` : `The ${part} repair did not help: the code from before it is kept`);
      } else if (ev.status === "fixing") {
        s.early = { ...e, status: "fixing", part, partProblems: count(ev.errors) };
        note(`Fixing ${plural(count(ev.errors) ?? 0, "problem")} in the ${part ?? "code"}`);
      } else if (ev.status === "done") {
        const before = count(ev.before);
        const after = count(ev.after);
        s.early = { ...e, status: "done", endedAt: at, part: null, partProblems: null, problems: after ?? e.problems };
        if (before && after !== null) note(after < before ? `Quick type check done: ${plural(before - after, "problem")} fixed${after ? `, ${after} left for the full check` : ""}` : "Quick type check done: the full check repairs the rest");
      } else if (ev.status === "skipped") {
        s.early = { ...e, status: "skipped", endedAt: at };
        note("Quick type check skipped: the full check does it");
      }
      break;
    }
    case "question": {
      const options = (Array.isArray(ev.options) ? ev.options : [])
        .map((o) => o as { id?: unknown; label?: unknown })
        .filter((o) => typeof o?.id === "string" && typeof o?.label === "string")
        .map((o) => ({ id: String(o.id), label: String(o.label) }));
      const qid = Number(ev.qid);
      if (!Number.isInteger(qid) || !options.length || typeof ev.question !== "string") break;
      s.question = { qid, question: ev.question, options, defaultId: typeof ev.defaultId === "string" ? ev.defaultId : options[0].id, askedAt: at, waitMs: typeof ev.waitMs === "number" ? ev.waitMs : 10 * 60_000 };
      note("A question for you: the build waits for your answer");
      break;
    }
    case "answered": {
      const label = typeof ev.label === "string" ? ev.label : String(ev.choice ?? "");
      note(ev.by === "you" ? `You answered: ${label}` : `No answer in time, so: ${label}`);
      // the wait does not count against the build's time limit (the worker moves its clock on by the same amount)
      if (typeof ev.waitedMs === "number" && ev.waitedMs > 0) s.limitMs += ev.waitedMs;
      s.question = null;
      break;
    }
    case "done": {
      s.saved = true;
      for (const a of AGENTS) if (s.stages[a].status === "working") set(a, { status: "done", endedAt: at });
      if (s.stages.check.status === "waiting") set("check", { status: "skipped" });
      if (s.stages.repair.status === "waiting") set("repair", { status: "skipped" });
      s.expect = { pages: ev.pagesPending === true, qa: ev.qaPending === true, flow: ev.flowPending === true };
      for (const k of FOLLOW_UPS) if (!s.expect[k] && s.stages[k].status === "waiting") set(k, { status: "skipped" });
      if ((ev.verified as { status?: unknown } | undefined)?.status === "passed") s.checksPassed = true;
      if (s.tailClock === undefined) s.tailClock = at;
      note("Your site is saved");
      finishIfOver();
      break;
    }
    case "error": {
      s.error = typeof ev.error === "string" && ev.error.trim() ? ev.error.trim() : "The build failed.";
      s.question = null;
      for (const k of STAGE_KEYS) if (s.stages[k].status === "working") set(k, { status: "failed", endedAt: at });
      if (s.early && (s.early.status === "working" || s.early.status === "fixing")) s.early = { ...s.early, status: "failed", endedAt: at };
      Object.assign(s, { roundOpen: false, fixing: null, endedAt: at });
      note("The build stopped");
      break;
    }
    case "followup": {
      const k = ev.step as FollowUp;
      if (!FOLLOW_UPS.includes(k)) break;
      const label = ROW_NAME[k];
      if (ev.status === "start") {
        set(k, { status: "working", startedAt: at, endedAt: undefined });
        if (s.tailClock === undefined) s.tailClock = at;
        note(`${label} started`);
      } else if (ev.status === "done") {
        set(k, { status: "done", startedAt: s.stages[k].startedAt ?? at, endedAt: at });
        const added = typeof ev.added === "number" ? ev.added : null;
        note(k !== "pages" ? `${label} ready` : added === 0 ? "No pages were missing" : added ? `${plural(added, "missing page")} added` : "Missing pages added");
      } else if (ev.status === "failed") {
        set(k, { status: "failed", startedAt: s.stages[k].startedAt ?? at, endedAt: at });
        note(`${label} could not be finished this time`);
      } else if (ev.status === "skipped") set(k, { status: "skipped" });
      finishIfOver();
      break;
    }
  }
  return s;
}

/** What the panel shows at `now`. */
// ------------------------------------------------------------------------------------------------ App builds (lib/app-mode.ts)
// An App build has its own agents: the same pipeline, but each one works to the app rules (screens and a bottom tab bar, a
// JSON-only API that is safe against double taps, per-user indexes, and checks at phone size). The panel names them so.
export const APP_ROW_NAME: Partial<Record<StageKey, string>> = {
  spec: "Agent 1 · App Spec",
  frontend: "Agent 2 · App Screens",
  backend: "Agent 3 · App API",
  database: "Agent 4 · App Data",
  check: "Checking your app",
  pages: "Missing screens",
  qa: "Mobile QA & security report",
};
const APP_WORKING: Partial<Record<StageKey, string>> = {
  spec: "Fixing the screens, data and API, then writing the full app requirements",
  frontend: "Building the app screens and the bottom tab bar",
  backend: "Writing the app's API (JSON only, safe against double taps)",
  database: "Designing the database for fast per-user lists",
  check: "Installs, compiles, starts and tests your app at phone size",
  pages: "Writing the screens the first build did not produce",
};
const APP_AGENT_WORD: Record<string, string> = { SRS: "App Spec", Frontend: "App Screens", Backend: "App API", Database: "App Data" };
/** Website words in a progress text, as they read for an App build. */
export function appWords(t: string): string {
  return t
    .replace(/remaining pages of your website/g, "remaining screens of your app")
    .replace(/\byour website\b/g, "your app")
    .replace(/\bYour website\b/g, "Your app")
    .replace(/the missing pages/g, "the missing screens")
    .replace(/\bYour site\b/g, "Your app")
    .replace(/\byour site\b/g, "your app")
    .replace(/repaired site/g, "repaired app")
    .replace(/\bpages\b/g, "screens")
    .replace(/\bpage\b/g, "screen")
    .replace(/\((SRS|Frontend|Backend|Database)\)/g, (_m, w: string) => `(${APP_AGENT_WORD[w]})`);
}
function forApp(v: ProgressView, s: BuildProgressState): ProgressView {
  return {
    ...v,
    title: appWords(v.title),
    now: appWords(v.now),
    notice: v.notice === null ? null : appWords(v.notice),
    announce: appWords(v.announce),
    activity: v.activity.map((a) => ({ ...a, text: appWords(a.text) })),
    rows: v.rows.map((r) => {
      const st = s.stages[r.key].status;
      const working = st === "waiting" || (st === "working" && !s.stages[r.key].retry);
      const detail = working && APP_WORKING[r.key] && r.key !== "check" ? APP_WORKING[r.key]! : appWords(r.detail);
      return { ...r, name: APP_ROW_NAME[r.key] ?? r.name, detail: r.key === "check" && r.detail === WORKING.check ? APP_WORKING.check! : detail };
    }),
  };
}

/** The panel's text at `now`. `app`: an App build (its agents and words are the app ones). */
export function progressView(s: BuildProgressState, now: number, opts: { free: boolean; app?: boolean }): ProgressView {
  const v = baseView(s, now, opts);
  return opts.app ? forApp(v, s) : v;
}

function baseView(s: BuildProgressState, now: number, opts: { free: boolean }): ProgressView {
  const { free } = opts;
  const failed = s.error !== null;
  const finished = !failed && s.finishedAt !== undefined;
  const end = s.endedAt ?? now;
  const queued = !failed && !finished && s.poll?.status === "QUEUED";
  const anyStage = STAGE_KEYS.some((k) => s.stages[k].status !== "waiting");
  const secsFrom = (from?: number, to?: number) => (from === undefined ? null : Math.max(0, Math.floor(((to ?? end) - from) / 1000)));
  const working = (k: StageKey) => s.stages[k].status === "working";
  const workingAgents = AGENTS.filter(working).sort((a, b) => AGENT_NO[a] - AGENT_NO[b]);
  const inGap = !free && s.checkClock !== undefined && s.stages.check.status === "waiting";

  // ---- the check's steps, grouped (lib/build/check-steps.ts)
  const ownSteps = (g: CheckGroup) => g.steps.map((x) => s.steps[x]).filter((x): x is Step => !!x);
  const current = (): CheckGroup | null => {
    if (!s.roundOpen) return null;
    let best: [string, Step] | null = null;
    for (const [name, st] of Object.entries(s.steps)) if (st.status === "working" && (!best || st.startedAt >= best[1].startedAt)) best = [name, st];
    return best ? checkGroupOf(best[0]) : null;
  };
  const groupState = (g: CheckGroup, later: CheckGroup[]): Omit<SubStepView, "key" | "label"> => {
    const own = ownSteps(g);
    if (!own.length) return { status: s.roundOpen ? "waiting" : "skipped", seconds: null };
    const took = Math.round(own.reduce((sum, x) => sum + (x.ms ?? 0), 0) / 1000);
    if (own.some((x) => x.status === "failed")) return { status: "failed", seconds: took };
    const running = s.roundOpen && (own.some((x) => x.status === "working") || (own.length < g.steps.length && !later.some((l) => ownSteps(l).length)));
    if (running) return { status: "working", seconds: secsFrom(Math.min(...own.map((x) => x.startedAt))) };
    if (own.every((x) => x.status !== "ok")) return { status: "skipped", seconds: null };
    return { status: "done", seconds: took };
  };
  const subSteps = (): SubStepView[] => {
    const others = Object.keys(s.steps).filter((x) => checkGroupOf(x) === OTHER_CHECKS);
    const groups = [...CHECK_GROUPS.filter((g) => g.weight > 0 || ownSteps(g).length), ...(others.length ? [{ ...OTHER_CHECKS, steps: others }] : [])];
    return groups.map((g, i) => ({ key: g.key, label: g.label, ...groupState(g, groups.slice(i + 1)) }));
  };
  // the quick type check before the full check, as the first line under "Checking your site"
  const earlySub = (): SubStepView[] => {
    const e = s.early;
    if (!e) return [];
    const status: StageStatus = e.status === "working" || e.status === "fixing" ? "working" : e.status;
    return [{ key: "early", label: "Quick type check", status, seconds: status === "skipped" ? null : secsFrom(e.startedAt, status === "working" ? undefined : e.endedAt) }];
  };

  // ---- the rows
  const checkDetail = () => {
    const st = s.stages.check.status;
    if (st === "done") return s.round > 1 ? `All checks passed after ${plural(s.round - 1, "repair round")}` : "All checks passed";
    if (st === "skipped") return "Switched off on this server";
    if (st === "failed") return s.problems ? `Stopped with ${plural(s.problems, "problem")} left` : "Stopped";
    if (st === "waiting") return WORKING.check;
    if (s.round === 0 && s.early) {
      if (s.early.status === "fixing") return `Quick type check · fixing ${plural(s.early.partProblems ?? 0, "problem")} in the ${s.early.part ?? "code"}`;
      if (s.early.status === "working") return s.early.problems ? `Quick type check found ${plural(s.early.problems, "problem")}` : "Quick type check of the new code";
      return "Starting the full check";
    }
    if (s.roundOpen) return `${s.round > 1 ? `Round ${s.round} · ` : ""}${current()?.label ?? (s.round > 1 ? "starting" : "Starting the check")}`;
    return s.problems !== null ? `Round ${s.round} found ${plural(s.problems, "problem")}; it runs again after the repair` : "Checking your site";
  };
  const repairDetail = () => {
    const st = s.stages.repair.status;
    if (st === "done") return `${plural(s.repairs, "repair round")}, ${plural(s.filesChanged, "file")} changed`;
    if (st === "failed") return `Stopped in repair round ${s.repairs}`;
    if (st === "skipped") return "Not needed";
    if (st === "waiting") return WORKING.repair;
    return s.fixing ? `Fixing ${plural(s.fixing.problems, "problem")} (round ${s.fixing.round})` : `Checking the repaired code (round ${s.repairs})`;
  };
  const detailOf = (k: StageKey) => {
    if (k === "check") return checkDetail();
    if (k === "repair") return repairDetail();
    const st = s.stages[k];
    if (st.status === "done") return k === "frontend" && s.frontendFiles !== null ? `Finished · ${plural(s.frontendFiles, "file")}` : "Finished";
    if (st.status === "failed") return "Stopped";
    if (st.status === "skipped") return "Not needed";
    if (st.status === "working" && st.retry) return "Double-checking its own answer and fixing a problem";
    return (free && FREE_WORKING[k]) || WORKING[k];
  };
  const shownRow = (k: StageKey) => {
    const st = s.stages[k].status;
    const ran = st !== "waiting" && st !== "skipped";
    if (k === "repair") return s.repairs > 0 || ran;
    if (k === "pages" || (free && (k === "qa" || k === "flow"))) return s.expect?.[k] === true || ran;
    return true;
  };
  const rows: RowView[] = (free ? (["spec", "frontend", "pages", "qa", "flow"] as StageKey[]) : STAGE_KEYS).filter(shownRow).map((k) => {
    const st = s.stages[k];
    const row: RowView = { key: k, name: ROW_NAME[k], detail: detailOf(k), status: st.status, seconds: st.status === "working" ? secsFrom(st.startedAt) : st.status === "done" || st.status === "failed" ? secsFrom(st.startedAt, st.endedAt) : null };
    if (k === "check" && (s.round > 0 || s.early)) row.sub = [...earlySub(), ...(s.round > 0 ? subSteps() : [])];
    return row;
  });

  // ---- the bar: every stage has its share and moves through it by time while it works; 100% only when all is finished
  const groupFill = (g: CheckGroup) => {
    const own = ownSteps(g);
    const over = own.filter((x) => x.status !== "working").length;
    return !own.length ? 0 : over === g.steps.length ? 1 : (over + 0.4) / g.steps.length;
  };
  const fillOf = (k: StageKey): number => {
    const st = s.stages[k];
    if (st.status === "done" || st.status === "skipped") return 1;
    if (k === "check") {
      if (s.roundsEnded >= 1) return 1; // the first round is over: from here the repairs carry the bar
      if (s.checkClock === undefined) return 0;
      const t = curve(end - s.checkClock, TAU.check);
      const byStep = s.round === 1 ? CHECK_GROUPS.reduce((sum, g) => sum + g.weight * groupFill(g), 0) : 0;
      return 0.97 * (byStep + (1 - byStep) * t) + 0.03 * t; // the steps move it on, time keeps it moving
    }
    if (k === "repair") {
      if (st.status === "waiting") return 0;
      const cycles = Math.max(0, s.roundsEnded - 1); // repair rounds that were checked again: half, then a quarter ... of what is left
      const within = s.repairs > cycles && s.cycleStartedAt !== undefined ? curve(end - s.cycleStartedAt, TAU.repair) : 0;
      return 1 - 0.5 ** cycles + 0.5 ** (cycles + 1) * within;
    }
    if (k === "pages" || k === "qa" || k === "flow") {
      if (s.expect && !s.expect[k]) return 1;
      return s.tailClock === undefined ? 0 : curve(end - s.tailClock, TAU[k]);
    }
    if (st.status === "waiting" || st.startedAt === undefined) return 0;
    return curve((st.status === "failed" ? (st.endedAt ?? end) : end) - st.startedAt, free && k === "frontend" ? 60 : TAU[k]);
  };
  const shares = free ? SHARE_FREE : SHARE_PAID;
  let total = 0;
  let sum = 0;
  for (const [k, share] of Object.entries(shares) as [StageKey, number][]) {
    total += share;
    sum += share * fillOf(k);
  }
  const fraction = finished ? 1 : Math.min(0.999, sum / total);

  // ---- what is happening now
  const groupNow = () => {
    const g = current();
    if (g) return `${s.round > 1 ? `Check round ${s.round}: ` : ""}${g.working}...`;
    return s.round > 1 ? `Check round ${s.round}: checking the repaired site...` : "Checking your site...";
  };
  const nowLine = (): string => {
    if (failed) {
      const msg = s.error!;
      return /tokens? (were|was) returned/i.test(msg) ? msg : `${msg}${/[.!?]$/.test(msg) ? "" : "."} Your tokens were returned.`;
    }
    if (finished) return s.checksPassed ? "All checks passed. Your site is ready." : "Your site is ready.";
    if (queued) return s.poll!.position ? `Waiting for a free build server: you are number ${s.poll!.position} in the queue.` : "Waiting for a free build server...";
    if (s.question) return "Agent 5 has a question for you. The build waits for your answer (the time limit is paused).";
    if (working("repair") && s.fixing) return `Agent 5 is fixing ${plural(s.fixing.problems, "problem")} (round ${s.fixing.round})...`;
    const early = s.round === 0 && (s.early?.status === "working" || s.early?.status === "fixing") ? s.early : null;
    if (early) return early.status === "fixing" ? `Agent 5 is fixing ${plural(early.partProblems ?? 0, "problem")} in the ${early.part ?? "code"} before the full check...` : "Quick type check of the new code, before the full check...";
    if (working("check") && s.round === 0) return "Starting the full check...";
    if (working("check")) {
      if (s.roundOpen) return groupNow();
      if (s.problems) return `Check round ${s.round} found ${plural(s.problems, "problem")}. Preparing the repairs...`;
    }
    const follow = FOLLOW_UPS.filter(working);
    if (follow.includes("qa") && follow.includes("flow")) return "Writing the QA & security report and drawing the flowcharts...";
    if (follow.length) return FOLLOW_NOW[follow[0]];
    if (workingAgents.length === 1) {
      const a = workingAgents[0];
      return s.stages[a].retry ? `Agent ${AGENT_NO[a]} is double-checking its answer and fixing a problem...` : `Agent ${AGENT_NO[a]} is ${AGENT_DOING[a]}...`;
    }
    if (workingAgents.length > 1) return `Agents ${list(workingAgents.map((a) => String(AGENT_NO[a])))} are working at the same time: ${list(workingAgents.map((a) => AGENT_NOUN[a]))}...`;
    if (inGap) return "Putting the parts together and fixing small problems before the check...";
    if (s.saved) return "Your site is saved. Preparing the final reports...";
    if (s.tailClock !== undefined) return s.checksPassed ? "All checks passed. Saving your site..." : "Saving your site...";
    return anyStage ? "Working on your build..." : "Getting started...";
  };
  const stallWhat = (): string => {
    if (working("repair") && s.fixing) return `the repairs (round ${s.fixing.round})`;
    if (s.round === 0 && s.early?.status === "fixing") return `the repairs of the ${s.early.part ?? "code"}`;
    if (s.round === 0 && s.early?.status === "working") return "the quick type check";
    if (working("check")) return s.roundOpen ? (current()?.short ?? "the check") : s.round === 0 ? "the check" : "the repairs";
    const follow = FOLLOW_UPS.find(working);
    if (follow) return FOLLOW_SHORT[follow];
    if (workingAgents.length === 1) return `Agent ${AGENT_NO[workingAgents[0]]} (${AGENT_NAME[workingAgents[0]]})`;
    if (workingAgents.length > 1) return `Agents ${list(workingAgents.map((a) => String(AGENT_NO[a])))}`;
    return inGap ? "putting the parts together" : "your build";
  };
  const beatAge = s.poll?.status === "RUNNING" && s.poll.beatAgoMs !== null ? s.poll.beatAgoMs + Math.max(0, now - s.poll.at) : null;
  let notice: string | null = null;
  if (!failed && !finished && !queued && !s.question) {
    if (beatAge !== null && beatAge >= NOT_ANSWERING_MS) notice = "The build server is not answering. It will retry automatically, or your tokens are returned.";
    else if (anyStage && now - s.lastEventAt >= STALL_MS) notice = `Still working on ${stallWhat()}, this step can take a while.`;
  }

  const announceName = (k: StageKey) => (k === "check" && s.round > 0 ? `Checking your site (round ${s.round})` : k === "repair" ? `Repairs (round ${s.repairs})` : (AGENTS as string[]).includes(k) ? `Agent ${AGENT_NO[k as Agent]} (${AGENT_NAME[k as Agent]})` : ROW_NAME[k]);
  const workingRows = rows.filter((r) => r.status === "working");
  const elapsed = Math.max(0, Math.floor((end - s.startedAt) / 1000));
  const clock = (at: number) => {
    const d = new Date(at);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  return {
    title: failed ? "The build stopped" : finished ? "Your website is ready" : "Your agents are building your website",
    now: nowLine(),
    notice,
    percent: finished ? 100 : Math.min(99, Math.floor(fraction * 100)),
    fraction,
    rows,
    activity: s.activity.slice(0, 8).map((a) => ({ key: a.n, time: clock(a.at), text: a.text })),
    elapsed: `${Math.floor(elapsed / 60)}:${pad(elapsed % 60)}`,
    limit: `max ${Math.round(s.limitMs / 60_000)} min`,
    lastUpdate: `Last update ${duration(Math.floor(Math.max(0, now - s.lastEventAt) / 1000) * 1000)} ago`,
    announce: failed
      ? "The build stopped."
      : finished
        ? "Your website is ready."
        : queued
          ? "Waiting for a free build server."
          : s.question
            ? "The build has a question for you."
            : workingRows.length
            ? `Now working: ${workingRows.map((r) => announceName(r.key)).join(", ")}.`
            : anyStage
              ? "Working on your build."
              : "Getting started.",
    finished,
    failed,
    question:
      s.question && !failed && !finished
        ? {
            qid: s.question.qid,
            question: s.question.question,
            options: s.question.options,
            defaultId: s.question.defaultId,
            defaultLabel: s.question.options.find((o) => o.id === s.question!.defaultId)?.label ?? s.question.defaultId,
            secondsLeft: Math.max(0, Math.ceil((s.question.askedAt + s.question.waitMs - now) / 1000)),
          }
        : null,
  };
}
