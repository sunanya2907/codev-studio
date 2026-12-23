// Turns the raw output of the runner's steps into a short list of "file:line: what is wrong".
// Written against REAL outputs (tests/fixtures/runner-reports/*.json, captured by running the runner on projects with known
// defects). Anything it does not recognise still becomes an error with the tail of the output, so nothing is ever lost.
import type { BrowserCheck, BuildError, JourneyCheck, RunnerReport, SecurityProbe, StepResult } from "@/lib/build/verify-types";

/**
 * The first errors as short lines for the worker log ("app/cart/page.tsx:12 TS2339 Property 'items' does not exist ..."), so the
 * person running the worker sees WHAT failed, not only how many: the root causes are fixed in the agents' rules from these lines.
 */
export function errorLines(errors: readonly BuildError[], max = 12): string[] {
  return errors.slice(0, max).map((e) => {
    const where = e.file ? `${e.file}${e.line ? `:${e.line}` : ""} ` : "";
    const msg = e.message.replace(/\s+/g, " ").trim();
    return `${where}${e.code ? `${e.code} ` : ""}${msg.length > 180 ? `${msg.slice(0, 180)}...` : msg}`;
  });
}

/** At most this many errors go to the Fixer and the reports (the real number can be higher: see parseReportAll). */
export const MAX_ERRORS = 25;
const MAX_MESSAGE = 700;

const ANSI = /\u001b\[[0-9;]*m/g;
export const stripAnsi = (s: string) => s.replace(ANSI, "");

/** "app/(shop)/cart/page.tsx" -> "/cart", "app/page.tsx" -> "/", API files -> "/api/..."; null for anything else. */
export function routeOfFile(file: string): string | null {
  const m = /^app\/(.*?)\/?(page\.(?:tsx|jsx|ts|js)|route\.(?:ts|js))$/.exec(file);
  if (!m) return null;
  const segs = m[1].split("/").filter((s) => s && !/^\(.*\)$/.test(s));
  return "/" + segs.join("/");
}

/** Which project file serves this URL path? Pages win over API files. */
export function fileOfRoute(route: string, files: string[]): string | undefined {
  const clean = route.split("?")[0].replace(/\/+$/, "") || "/";
  const hits = files.filter((f) => routeOfFile(f) === clean);
  return hits.find((f) => /page\./.test(f)) ?? hits[0];
}

const cut = (s: string) => (s.length > MAX_MESSAGE ? s.slice(0, MAX_MESSAGE) + " ..." : s);
const clean = (s: string) => stripAnsi(s).replace(/\r/g, "");
const err = (step: string, message: string, extra: Partial<BuildError> = {}): BuildError => ({ step, message: cut(message.trim()), fixable: true, ...extra });

/** Lines that only describe the sandbox itself (a stand-in database engine during tests) and say nothing about the project. */
const NOISE = /PrismaClientInitializationError|Unable to require\(|Prisma engines do not seem|pris\.ly\/d\/system-requirements|file too short|clientVersion:|errorCode: undefined|No build cache found/;

/**
 * tsc errors. An error in a "file" that is only the end of a real file's path is dropped: it is a line cut in half where the output
 * was shortened ("age.tsx" of "app/account/privacy/page.tsx"), and the Fixer would write that made-up file.
 */
function parseTsc(step: StepResult, files: string[] = []): BuildError[] {
  const known = new Set(files);
  const out: BuildError[] = [];
  const lines = clean(step.output).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const m = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/.exec(lines[i]);
    if (!m) continue;
    let message = m[5];
    // tsc continues long messages on indented lines
    while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1])) message += " " + lines[++i].trim();
    const file = m[1].replace(/^\.\//, "");
    if (!known.has(file) && files.some((f) => f.length > file.length && f.endsWith(file))) continue; // the end of a cut line
    out.push(err("typecheck", message, { file, line: Number(m[2]), column: Number(m[3]), code: m[4] }));
  }
  return out;
}

function parseNextBuild(step: StepResult, files: string[]): BuildError[] {
  const text = clean(step.output);
  const lines = text.split("\n");
  const out: BuildError[] = [];

  // 1) compile errors:   ./app/page.tsx[:1:40]\n  Type error: ... | Error:   x ... | Module not found: ...
  for (let i = 0; i < lines.length; i++) {
    const head = /^\.\/(\S+?)(?::(\d+):(\d+))?\s*$/.exec(lines[i]);
    if (!head) continue;
    const file = head[1];
    let line = head[2] ? Number(head[2]) : undefined;
    let column = head[3] ? Number(head[3]) : undefined;
    // the message is on the next non-empty line(s)
    let j = i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    const first = lines[j] ?? "";
    let message = "";
    const typeErr = /^Type error: (.*)$/.exec(first);
    const swc = /^Error:\s+x (.*)$/.exec(first);
    const notFound = /^Module not found: (.*)$/.exec(first);
    if (typeErr) message = typeErr[1];
    else if (swc) {
      message = swc[1];
      // SWC prints the location as ",-[/abs/path/file.tsx:LINE:COL]" further down, and wraps long messages on "  |" lines
      for (let k = j + 1; k < Math.min(lines.length, j + 14); k++) {
        const loc = /,-\[.*?:(\d+):(\d+)\]/.exec(lines[k]);
        if (loc) {
          line = Number(loc[1]);
          column = Number(loc[2]);
          break;
        }
        const cont = /^\s*\|\s{2}(\S.*)$/.exec(lines[k]);
        if (cont && !/Learn more/.test(cont[1])) message += " " + cont[1].trim();
      }
    } else if (notFound) message = "Module not found: " + notFound[1];
    else continue; // "./app/x" followed by something we do not know: the generic fallback below keeps it
    out.push(err("build", message, { file, line, column }));
  }

  // 2) runtime failures while Next renders pages at build time
  const sus = /(useSearchParams\(\) should be wrapped in a suspense boundary at page "([^"]+)")/.exec(text);
  if (sus) out.push(err("build", `${sus[1]}. Wrap the component that calls useSearchParams in <Suspense>.`, { file: fileOfRoute(sus[2], files) }));
  // Next prints a generic "Export encountered an error" after the real cause: only report the generic form when nothing more specific was found
  const pre = /Error occurred prerendering page "([^"]+)"[^\n]*\n([^\n]+)/.exec(text);
  if (pre && !sus && !/^Export encountered/.test(pre[2].trim())) out.push(err("build", `Rendering the page ${pre[1]} at build time crashed: ${pre[2].trim()}`, { file: fileOfRoute(pre[1], files) }));
  const dyn = /Dynamic server usage: ([^\n]+)/.exec(text);
  if (dyn) out.push(err("build", `Dynamic server usage: ${dyn[1].trim()}. Add \`export const dynamic = "force-dynamic"\` to that route.`));
  const missingEnv = /(Missing required environment variable[^\n]*)/i.exec(text);
  if (missingEnv) out.push(err("build", missingEnv[1]));

  if (!out.length) {
    // Unknown failure: keep the useful part (everything after the last "Failed to compile" or the last 900 characters).
    const useful = lines.filter((l) => l.trim() && !NOISE.test(l)).join("\n");
    const idx = useful.lastIndexOf("Failed to compile");
    out.push(err("build", (idx >= 0 ? useful.slice(idx) : useful.slice(-900)).slice(0, MAX_MESSAGE)));
  }
  return out;
}

/**
 * Prisma downloads its engines while it runs, so validate, generate and db push can all fail because of the network. Recognised by Node's
 * network codes, or by any message about the address of an engine file: request failed, 403, 5xx, cut off, damaged ... (a mirror has the same
 * path). Only a 404 is left out: the host answers it for a platform without ready-made engines, and that `binaryTargets` line in the schema
 * can be repaired.
 */
const NETWORK = /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT)\b|(?:\/\/binaries\.prisma\.sh|\/all_commits)\/(?!\S* - 404\b)/;

function parsePrisma(step: StepResult): BuildError[] {
  const text = clean(step.output);
  const out: BuildError[] = [];
  // our own schema guard:  prisma/schema.prisma:2: message
  for (const m of text.matchAll(/^(prisma\/schema\.prisma):(\d+):(?:\d+:)? (.+)$/gm)) out.push(err(step.name, m[3], { file: m[1], line: Number(m[2]) }));
  // Prisma:  error: <message>\n  -->  prisma/schema.prisma:16
  for (const m of text.matchAll(/^error: (.+)\n\s*--> +(\S+?):(\d+)/gm)) out.push(err(step.name, m[1], { file: m[2], line: Number(m[3]) }));
  if (!out.length) {
    const codeLine = /^Error code: (P\d+)/m.exec(text);
    const reach = /Can't reach database server|P1001|P1000|ECONNREFUSED/.test(text);
    const body = text.split("\n").filter((l) => l.trim() && !NOISE.test(l) && !/^Prisma CLI Version|^\[Context/.test(l)).slice(-12).join("\n");
    // An unreachable database or a failed engine download is not the code's fault. Neither is a failing "generate" that says nothing about the schema.
    const fixable = !reach && !NETWORK.test(text) && (step.name !== "prisma-generate" || /schema|model|field|relation|enum|type/i.test(body));
    // Only an error the code can fix names a file: the user reads this text, and the schema is not to blame for a lost connection.
    out.push(err(step.name, body || "Prisma failed.", { file: fixable ? "prisma/schema.prisma" : undefined, code: codeLine?.[1], fixable }));
  }
  return out;
}

function parseSeed(step: StepResult): BuildError[] {
  const lines = clean(step.output).split("\n").map((l) => l.trim()).filter((l) => l && !NOISE.test(l));
  // The seed prints "Seed skipped: <reason>" and Prisma continues the reason on the next lines (e.g. "Unknown argument `passwordHash`").
  const at = lines.findIndex((l) => /^Seed skipped/.test(l));
  const detail = (at >= 0 ? [lines[at].replace(/^Seed skipped:?\s*/, ""), ...lines.slice(at + 1, at + 7)] : lines.slice(-4)).filter(Boolean).join(" ").slice(0, 400);
  return [
    err("seed", `The seed script could not create the admin account${detail ? `: ${detail}` : ""}. The seed needs a model User with the fields id, email (unique), name, passwordHash and role (String); make the Prisma schema provide exactly that.`, {
      file: "prisma/schema.prisma",
    }),
  ];
}

function parseSmoke(step: StepResult, files: string[]): BuildError[] {
  const text = clean(step.output);
  const [listPart, logPart = ""] = text.split("--- server log ---");
  const logLines = logPart.split("\n").map((l) => l.trim()).filter((l) => l && !NOISE.test(l) && !/unhandledRejection/.test(l));
  const logHint = logLines.filter((l) => /Error|Cannot|undefined|not a function|is not defined|Invalid|P\d{4}/.test(l)).slice(0, 3).join(" | ");
  const out: BuildError[] = [];
  for (const m of listPart.matchAll(/^GET (\S+) -> (.+)$/gm)) {
    const route = m[1];
    out.push(err("smoke", `Opening ${route} fails: ${m[2].trim()}.${logHint ? ` Server log: ${logHint}` : ""}`, { file: fileOfRoute(route, files) }));
  }
  if (!out.length) out.push(err("smoke", text.trim().slice(0, MAX_MESSAGE)));
  return out;
}

/** The errors of one failed step. */
export function parseStepErrors(step: StepResult, files: string[] = []): BuildError[] {
  if (step.timedOut) return [err(step.name, `The step "${step.name}" did not finish in time.`, { fixable: false })];
  switch (step.name) {
    case "install":
    case "runner":
      return [err(step.name, clean(step.output).trim().slice(-500) || "The dependencies could not be installed.", { fixable: false })];
    case "typecheck":
      return parseTsc(step, files);
    case "build":
      return parseNextBuild(step, files);
    case "prisma-validate":
    case "prisma-generate":
    case "db-push":
      return parsePrisma(step);
    case "seed":
      return parseSeed(step);
    case "smoke":
      return parseSmoke(step, files);
    case "security":
      return [err("security", clean(step.output).trim().slice(0, MAX_MESSAGE))];
    default:
      return [err(step.name, clean(step.output).trim().slice(-600))];
  }
}

/**
 * Probes whose failure cannot be fixed by changing the generated code: the check is done by the platform's own middleware, so a
 * failure means the platform is broken (or something bypasses it), and asking the AI to rewrite routes would only waste money.
 */
const PLATFORM_PROBES = new Set(["csrf", "headers", "body-limit"]);

/** Failed critical / high probes as errors (what the Fixer must repair). The probe's own words say what request was sent. */
export function securityErrors(probes: SecurityProbe[], files: string[] = []): BuildError[] {
  const out: BuildError[] = [];
  for (const p of probes) {
    if (p.status !== "fail" || !(p.severity === "critical" || p.severity === "high")) continue;
    const route = p.route?.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/, "");
    out.push(err("security", `[${p.severity}] ${p.title}. ${p.evidence ?? ""}`.trim(), { file: route ? fileOfRoute(route, files) : undefined, code: p.id, fixable: !PLATFORM_PROBES.has(p.id) }));
  }
  return out;
}

/** Failed critical / high user journeys as errors: what a real user could not do, with the request and the answer. */
export function journeyErrors(journeys: JourneyCheck[], files: string[] = []): BuildError[] {
  const out: BuildError[] = [];
  for (const j of journeys) {
    if (j.status !== "fail" || !(j.severity === "critical" || j.severity === "high")) continue;
    const route = j.route?.replace(/^(GET|POST|PUT|PATCH|DELETE)\s+/, "");
    out.push(err("journeys", `User journey failed: ${j.title}. ${j.evidence ?? ""}`.trim(), { file: route ? fileOfRoute(route, files) : undefined, code: j.id }));
  }
  return out;
}

/** Failed critical / high browser checks as errors: what a person could not do on the page, and which page file it is. */
export function browserErrors(checks: BrowserCheck[], files: string[] = []): BuildError[] {
  const out: BuildError[] = [];
  for (const c of checks) {
    if (c.status !== "fail" || !(c.severity === "critical" || c.severity === "high")) continue;
    out.push(err("browser", `In a real browser: ${c.title}: FAILED. ${c.evidence ?? ""}`.trim(), { file: c.route ? fileOfRoute(c.route, files) : undefined, code: c.id }));
  }
  return out;
}

/** All errors of a report: de-duplicated, most useful first, capped. */
export function parseReport(report: RunnerReport, files: string[] = []): BuildError[] {
  return parseReportAll(report, files).slice(0, MAX_ERRORS);
}

/**
 * Every error of the report, not cut at MAX_ERRORS. The verify loop measures progress with this real number: a build with 60 type
 * errors that the Fixer brings down to 40 showed "25 -> 25" with the cut list and was stopped as "no progress".
 */
export function parseReportAll(report: RunnerReport, files: string[] = []): BuildError[] {
  if (report.ok) return [];
  const all: BuildError[] = [];
  for (const step of report.steps) {
    if (step.status !== "failed") continue;
    // The security step is described by the structured probe results, not by its text.
    if (step.name === "security" && report.security) all.push(...securityErrors(report.security.probes, files));
    else if (step.name === "journeys" && report.journeys?.length) all.push(...journeyErrors(report.journeys, files));
    else if (step.name === "browser" && report.browser?.length) all.push(...browserErrors(report.browser, files));
    else all.push(...parseStepErrors(step, files));
  }
  if (!all.length) all.push(err("runner", "The check failed without a reason.", { fixable: false }));
  const seen = new Set<string>();
  const unique = all.filter((e) => {
    const k = `${e.file ?? ""}|${e.line ?? ""}|${e.message}`;
    return seen.has(k) ? false : (seen.add(k), true);
  });
  return unique;
}

/** Short human text of the errors (events, logs, the draft's report). */
export function describeErrors(errors: BuildError[], max = 8): string {
  const lines = errors.slice(0, max).map((e) => `- ${e.file ? e.file + (e.line ? `:${e.line}` : "") + ": " : ""}${e.message}`);
  if (errors.length > max) lines.push(`- ... and ${errors.length - max} more`);
  return lines.join("\n");
}
