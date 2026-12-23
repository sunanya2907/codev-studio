// One line in the worker's log for every stage change of a build, so its progress can be followed in the terminal too:
//
//   STAGE {"buildId":"h1","stage":"check:compile","step":"build","status":"done","round":1,"seconds":118}
//
// Stages: build, agent:<spec|frontend|backend|database>, early (the quick type check before the full check, with early:check and
// early:repair, see lib/build/early-check.ts), check (one round), check:<group> (lib/build/check-steps.ts) and repair. Status: working, done, failed, skipped (agents also: retry). It is made from the same events the browser gets, so
// it shows what the user sees. A log line never breaks a build.
import { checkGroupOf } from "@/lib/build/check-steps";

type Event = Record<string, unknown>;

const stepStatus = (s: unknown) => (s === "working" ? "working" : s === "ok" ? "done" : s === "failed" ? "failed" : s === "skipped" ? "skipped" : null);

export function stageLogger(buildId: string, log: Pick<Console, "log">, now: () => number = Date.now): (event: Event) => void {
  const since = new Map<string, number>(); // when each stage started, for its seconds
  const printed = new Set<string>(); // a step reported while it ran is not printed again from the round's result

  const line = (stage: string, status: string, extra: Event = {}, ms?: number) => {
    const id = `${stage}|${extra.step ?? ""}|${extra.round ?? ""}`;
    if (printed.has(`${id}|${status}`)) return;
    printed.add(`${id}|${status}`);
    const t = now();
    let seconds: number | undefined;
    if (status === "working") since.set(id, t);
    else if (typeof ms === "number") seconds = Math.round(ms / 1000);
    else if (since.has(id)) seconds = Math.round((t - since.get(id)!) / 1000);
    log.log("STAGE", JSON.stringify({ buildId, stage, status, ...extra, ...(seconds !== undefined ? { seconds } : {}) }));
  };
  const step = (name: unknown, status: unknown, round: number, ms: unknown) => {
    const st = stepStatus(status);
    if (st && typeof name === "string") line(`check:${checkGroupOf(name).key}`, st, { step: name, round }, typeof ms === "number" ? ms : undefined);
  };

  return (ev) => {
    try {
      const round = (Number(ev.round) || 0) + 1; // the verify loop counts from 0, people from 1
      if (ev.type === "started") line("build", "working", { attempt: ev.attempt });
      else if (ev.type === "agent" && typeof ev.agent === "string") {
        const st = ev.status === "start" ? "working" : ev.status === "done" ? "done" : ev.status === "retry" ? "retry" : null;
        if (st) line(`agent:${ev.agent}`, st);
      } else if (ev.type === "early") {
        const n = typeof ev.round === "number" ? ev.round : 0;
        const ms = typeof ev.ms === "number" ? ev.ms : undefined;
        if (ev.status === "start") line("early", "working");
        else if (ev.status === "result" && n === 0) line("early:check", "done", { problems: ev.errors }, ms);
        else if (ev.status === "fixing") line("early:repair", "working", { round: n, part: ev.part, problems: ev.errors });
        else if (ev.status === "result") line("early:repair", "done", { round: n, part: ev.part, problems: ev.errors, kept: ev.kept });
        else if (ev.status === "done") line("early", "done", { before: ev.before, after: ev.after, changed: ev.changed }, ms);
        else if (ev.status === "skipped") line("early", "skipped", { reason: String(ev.reason ?? "").slice(0, 160) });
      } else if (ev.type === "check") step(ev.step, ev.status, round, ev.ms);
      else if (ev.type === "verify") {
        if (ev.status === "start") {
          if (round > 1) line("repair", "done", { round: round - 1, ...(typeof ev.changed === "number" ? { changed: ev.changed } : {}) });
          line("check", "working", { round });
        } else if (ev.status === "passed" || ev.status === "failed") {
          // steps a sandbox could not report while it ran (an older sandbox image): from the round's result
          for (const s of Array.isArray(ev.steps) ? (ev.steps as Event[]) : []) if (s && s.status !== "working") step(s.name, s.status, round, s.ms);
          line("check", ev.status === "passed" ? "done" : "failed", { round, problems: ev.errors });
        } else if (ev.status === "fixing") line("repair", "working", { round, problems: ev.errors });
        else if (ev.status === "skipped") line("check", "skipped");
      } else if (ev.type === "done") line("build", "done");
      else if (ev.type === "error") line("build", "failed", { error: String(ev.error ?? "").slice(0, 200) });
    } catch {
      /* a log line never breaks a build */
    }
  };
}
