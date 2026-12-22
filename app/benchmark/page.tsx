import Link from "next/link";
import { listRuns, type StoredRun } from "@/lib/benchmark-store";
import { BENCH_PROMPTS } from "@/benchmarks/prompts";
import { usdText } from "@/lib/costs";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Benchmark | Build_Core",
  description: "How often Build_Core turns a request into a working, tested website: measured on a fixed suite of 50 realistic prompts, every month and on every release.",
};

const when = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
const pct = (n: number | undefined) => (typeof n === "number" ? `${n}%` : "-");
const VERDICT: Record<string, string> = { pass: "Passed", regressed: "Regressed", inconclusive: "Inconclusive", "no-baseline": "First run" };
const verdictCls = (v: string) => (v === "pass" ? "text-emerald-300" : v === "regressed" ? "text-red-300" : "text-amber-300");

const SERIES = [
  { key: "compiledFirstTryPct", label: "Compiled on the first try", color: "rgb(var(--c-brand-400))" },
  { key: "journeysFirstTryPct", label: "All journeys passed on the first try", color: "rgb(var(--c-wine-400))" },
  { key: "deliveredPct", label: "Delivered as a working site", color: "rgb(var(--c-brand-400))" },
] as const;

/** Percentages over the runs, oldest on the left. Drawn on the server: no script needed. */
function TrendChart({ runs }: { runs: StoredRun[] }) {
  const pts = [...runs].reverse();
  const W = 640, H = 220, L = 36, R = 24, T = 12, B = 28;
  const x = (i: number) => (pts.length === 1 ? L + (W - L - R) / 2 : L + (i * (W - L - R)) / (pts.length - 1));
  const y = (v: number) => T + (1 - v / 100) * (H - T - B);
  const label = SERIES.map((s) => `${s.label}: ${pts.map((r) => `${when(r.finishedAt)} ${r.summary[s.key]}%`).join(", ")}`).join(". ");
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={label}>
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}>
            <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke="rgb(var(--c-slate-800))" />
            <text x={L - 6} y={y(v) + 4} textAnchor="end" fontSize="10" fill="rgb(var(--c-slate-500))">{v}%</text>
          </g>
        ))}
        {pts.map((r, i) => (
          <text key={r.id} x={x(i)} y={H - 8} textAnchor={pts.length > 1 && i === pts.length - 1 ? "end" : pts.length > 1 && i === 0 ? "start" : "middle"} fontSize="10" fill="rgb(var(--c-slate-500))">{new Date(r.finishedAt).toLocaleDateString("en-IN", { month: "short", year: "2-digit" })}</text>
        ))}
        {SERIES.map((s) => (
          <g key={s.key}>
            <polyline fill="none" stroke={s.color} strokeWidth="2" points={pts.map((r, i) => `${x(i)},${y(r.summary[s.key] ?? 0)}`).join(" ")} />
            {pts.map((r, i) => <circle key={r.id} cx={x(i)} cy={y(r.summary[s.key] ?? 0)} r="3" fill={s.color} />)}
          </g>
        ))}
      </svg>
      <figcaption className="mt-2 flex flex-wrap gap-4 text-xs text-slate-400">
        {SERIES.map((s) => (
          <span key={s.key} className="flex items-center gap-1.5"><span aria-hidden className="inline-block h-2 w-3 rounded" style={{ background: s.color }} />{s.label}</span>
        ))}
      </figcaption>
    </figure>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-4">
      <div className="text-xs font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className="mt-1 text-2xl font-bold tabular-nums text-white">{value}</div>
      {sub && <div className="mt-1 text-xs text-slate-400">{sub}</div>}
    </div>
  );
}

export default async function BenchmarkPage() {
  let full: StoredRun[] = [], gate: StoredRun[] = [], pilot: StoredRun[] = [];
  let failed = false;
  try {
    [full, gate, pilot] = await Promise.all([listRuns("full", 12), listRuns("gate", 12), listRuns("pilot", 3)]);
  } catch {
    failed = true;
  }
  const latest = full[0] ?? null;
  const shown = latest ?? pilot[0] ?? null; // before the first monthly run, the pilot is shown (and labelled as such)
  const s = shown?.summary;

  return (
    <main className="min-h-screen bg-canvas px-4 py-10 text-slate-100">
      <div className="mx-auto w-full max-w-5xl">
        <Link href="/" className="text-sm text-brand-300 hover:underline">Build_Core</Link>
        <h1 className="mt-3 text-3xl font-semibold tracking-tight">Public benchmark</h1>
        <p className="mt-2 max-w-3xl text-sm leading-relaxed text-slate-300">
          A fixed suite of {BENCH_PROMPTS.length} realistic requests (shops, clinics, schools, bookings, SaaS and more) is built exactly like a
          paying customer&apos;s website: written, compiled, run, tested with real user journeys and attacks, and repaired. All {BENCH_PROMPTS.length} run once a month;
          10 of them run before every release, and a release goes out only if they do not get worse.
        </p>

        {failed && <p role="alert" className="mt-6 rounded-lg border border-red-900/70 bg-red-950/40 p-3 text-sm text-red-200">The results could not be loaded right now. Please try again later.</p>}
        {!failed && !shown && <p className="mt-6 rounded-lg border border-slate-800 bg-slate-900/60 p-4 text-sm text-slate-300">The first run has not finished yet.</p>}

        {s && shown && (
          <section aria-labelledby="latest" className="mt-8">
            <h2 id="latest" className="text-lg font-bold">
              {latest ? "Latest monthly run" : "Pilot run (5 prompts; the monthly 50-prompt run has not happened yet)"}
              <span className="ml-2 text-sm font-normal text-slate-400">{when(shown.finishedAt)}{shown.commit ? ` · ${shown.commit.slice(0, 7)}` : ""}</span>
            </h2>
            <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <Stat label="Compiled on the first try" value={pct(s.compiledFirstTryPct)} sub={`of ${s.judged} builds checked`} />
              <Stat label="All journeys passed first try" value={pct(s.journeysFirstTryPct)} sub="register, log in, buy, book, admin, attacks" />
              <Stat label="Delivered working" value={pct(s.deliveredPct)} sub={`${s.delivered} of ${s.builds}, after ${s.avgRepairs} repair rounds on average`} />
              <Stat label="Time to a working site" value={s.medianMinutesToWorking === null ? "-" : `${s.medianMinutesToWorking} min`} sub="median, from request to passing check" />
              <Stat label="Security findings per build" value={String(s.securityFindingsPerBuild)} sub={`${s.securityBlocked} build(s) blocked from publishing`} />
              <Stat label="Cost per build" value={`$${s.avgCostUsd.toFixed(2)}`} sub={`median $${s.medianCostUsd.toFixed(2)} · AI and sandbox at list prices`} />
            </div>
          </section>
        )}

        {full.length > 1 && (
          <section aria-labelledby="trend" className="mt-10">
            <h2 id="trend" className="text-lg font-bold">Trend (monthly runs)</h2>
            <div className="mt-3 rounded-xl border border-slate-800 bg-slate-900/40 p-4"><TrendChart runs={full} /></div>
          </section>
        )}

        {full.length > 0 && (
          <section aria-labelledby="runs" className="mt-10">
            <h2 id="runs" className="text-lg font-bold">Monthly runs</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead><tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-400">
                  {["Date", "Version", "Compiled 1st try", "Journeys 1st try", "Delivered", "Repairs", "Security / build", "Minutes", "Cost / build", "Verdict"].map((h) => <th key={h} scope="col" className="px-2 py-2 font-semibold">{h}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {full.map((r) => (
                    <tr key={r.id}>
                      <td className="px-2 py-2">{when(r.finishedAt)}</td>
                      <td className="px-2 py-2 font-mono text-xs text-slate-400">{r.ref ?? r.commit?.slice(0, 7) ?? "-"}</td>
                      <td className="px-2 py-2">{pct(r.summary.compiledFirstTryPct)}</td>
                      <td className="px-2 py-2">{pct(r.summary.journeysFirstTryPct)}</td>
                      <td className="px-2 py-2">{pct(r.summary.deliveredPct)}</td>
                      <td className="px-2 py-2">{r.summary.avgRepairs}</td>
                      <td className="px-2 py-2">{r.summary.securityFindingsPerBuild}</td>
                      <td className="px-2 py-2">{r.summary.medianMinutesToWorking ?? "-"}</td>
                      <td className="px-2 py-2">${r.summary.avgCostUsd?.toFixed(2)}</td>
                      <td className={`px-2 py-2 ${verdictCls(r.verdict)}`}>{VERDICT[r.verdict] ?? r.verdict}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {gate.length > 0 && (
          <section aria-labelledby="releases" className="mt-10">
            <h2 id="releases" className="text-lg font-bold">Release checks (10 prompts)</h2>
            <ul className="mt-3 divide-y divide-slate-800/70 text-sm">
              {gate.map((r) => (
                <li key={r.id} className="grid gap-1 py-2 sm:grid-cols-[11rem_20rem_1fr] sm:gap-4">
                  <span>{when(r.finishedAt)} <span className="font-mono text-xs text-slate-400">{r.ref ?? r.commit?.slice(0, 7) ?? ""}</span></span>
                  <span className="tabular-nums text-slate-300">compiled {pct(r.summary.compiledFirstTryPct)} · journeys {pct(r.summary.journeysFirstTryPct)} · delivered {pct(r.summary.deliveredPct)}</span>
                  <span className={verdictCls(r.verdict)}>{VERDICT[r.verdict] ?? r.verdict}{r.regressions.length ? `: ${r.regressions[0]}` : ""}</span>
                </li>
              ))}
            </ul>
          </section>
        )}

        {shown && shown.records.length > 0 && (
          <section aria-labelledby="prompts" className="mt-10">
            <h2 id="prompts" className="text-lg font-bold">Every prompt in the {latest ? "latest monthly" : "pilot"} run</h2>
            <div className="mt-3 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-sm">
                <thead><tr className="border-b border-slate-800 text-[11px] uppercase tracking-wide text-slate-400">
                  {["Request", "Result", "Compiled 1st try", "Journeys 1st try", "Repairs", "Minutes", "Cost"].map((h) => <th key={h} scope="col" className="px-2 py-2 font-semibold">{h}</th>)}
                </tr></thead>
                <tbody className="divide-y divide-slate-800/70 tabular-nums">
                  {shown.records.map((r) => {
                    const p = BENCH_PROMPTS.find((x) => x.id === r.id);
                    const yn = (b: boolean | null) => (b === null ? "-" : b ? "yes" : "no");
                    return (
                      <tr key={r.id} className="align-top">
                        <td className="px-2 py-2"><div className="max-w-sm text-slate-200">{p?.prompt.slice(0, 110) ?? r.id}{(p?.prompt.length ?? 0) > 110 ? "…" : ""}</div><div className="text-[11px] text-slate-500">{r.category}</div></td>
                        <td className={`px-2 py-2 ${r.status === "passed" ? "text-emerald-300" : "text-amber-300"}`}>{r.status === "passed" ? "working" : r.status}</td>
                        <td className="px-2 py-2">{yn(r.compiledFirstTry)}</td>
                        <td className="px-2 py-2">{yn(r.journeysFirstTry)}</td>
                        <td className="px-2 py-2">{r.repairs}</td>
                        <td className="px-2 py-2">{(r.msTotal / 60000).toFixed(1)}</td>
                        <td className="px-2 py-2">{usdText(r.cost.totalUsd)}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section aria-labelledby="how" className="mt-10 text-sm leading-relaxed text-slate-400">
          <h2 id="how" className="text-lg font-bold text-slate-200">How it is measured</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li><strong>Compiled on the first try</strong>: the AI&apos;s first version passed type-checking and the production build in the sandbox, before any repair.</li>
            <li><strong>All journeys passed on the first try</strong>: on that same first run, every user journey (register, log in, the site&apos;s main tasks, admin) and every logged-in attack check passed.</li>
            <li><strong>Delivered</strong>: the site passed after at most 5 repair rounds. Builds stopped by a provider or sandbox outage are not counted in the first-try percentages.</li>
            <li><strong>Security findings</strong>: failed attack probes, high or critical dependency advisories, and hardcoded secrets.</li>
            <li><strong>Cost</strong>: AI tokens and sandbox time at list prices, without free tiers or discounts.</li>
          </ul>
        </section>
      </div>
    </main>
  );
}
