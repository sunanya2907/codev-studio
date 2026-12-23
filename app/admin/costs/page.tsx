"use client";
import Link from "next/link";
import { useState } from "react";
import { Badge, Bars, Empty, ErrorBox, PageHeader, Panel, Skeleton, Stat, Table, ago, btnCls, fmt, useApi } from "@/components/admin/ui";
import { usdText, type CostSummary, type ModelPrice } from "@/lib/costs";

type Row = {
  id: string; email: string | null; prompt: string; status: string; tokensCharged: number; createdAt: string; repairs: number | null;
  build: CostSummary; later: CostSummary; total: CostSummary;
  stages: { writingUsd: number; repairsUsd: number; repairCalls: number; checksUsd: number };
};
type Data = {
  days: number;
  builds: Row[];
  period: CostSummary;
  notTiedToBuild: CostSummary;
  byPurpose: { purpose: string; usd: number; calls: number }[];
  averages: {
    doneBuilds: number; avgBuildUsd: number; medianBuildUsd: number; avgSandboxMinutes: number; avgRepairs: number | null;
    failedBuilds: number; failedUsd: number; repairRoundUsd: number | null;
  };
  byStage: { stage: "writing" | "repairs" | "checks"; usd: number }[];
  series: { day: string; usd: number }[];
  prices: ModelPrice[];
  priceWarnings: string[];
  sandbox: { mode: string; usdPerMinute: number };
};

const minutes = (ms: number) => (ms < 60000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60000).toFixed(1)} min`);
const tokens = (s: CostSummary) => `${fmt(s.ai.tokensIn)} in / ${fmt(s.ai.tokensOut)} out`;
const STAGE_LABEL = { writing: "Agents writing the site", repairs: "Fixer repairing it", checks: "Sandbox checking it" } as const;
const tone = (status: string) => (status === "DONE" ? "good" : status === "FAILED" ? "bad" : "warn");

export default function AdminCosts() {
  const [days, setDays] = useState(30);
  const { data: d, error, loading, reload } = useApi<Data>(`/api/admin/costs?days=${days}`);
  const unpriced = d ? [...new Set([...d.period.ai.unpricedModels])] : [];

  return (
    <main className="mx-auto w-full max-w-6xl">
      <PageHeader
        title="Build costs"
        sub="What each build costs Build_Core: AI tokens at list prices and sandbox time. Estimates: free tiers and discounts are not taken off."
        right={
          <div className="flex gap-2">
            {[7, 30, 90].map((n) => (
              <button key={n} onClick={() => setDays(n)} aria-pressed={days === n} className={`${btnCls} ${days === n ? "border-brand-500 text-brand-200" : ""}`}>
                {n} days
              </button>
            ))}
            <button onClick={reload} className={btnCls}>Refresh</button>
          </div>
        }
      />
      <ErrorBox message={error} />
      {loading && !d && <Skeleton />}
      {d && (
        <>
          {(unpriced.length > 0 || d.priceWarnings.length > 0) && (
            <p role="alert" className="mb-4 rounded-lg border border-amber-800/70 bg-amber-950/30 p-3 text-sm text-amber-200">
              {unpriced.length > 0 && <>No price known for {unpriced.join(", ")} ({fmt(d.period.ai.unpricedTokens)} tokens are not in the totals). Add it to AI_PRICES. </>}
              {d.priceWarnings.join(" ")}
            </p>
          )}

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Stat label={`Total, ${d.days} days`} value={usdText(d.period.totalUsd)} sub={`AI ${usdText(d.period.ai.usd)} · sandbox ${usdText(d.period.sandbox.usd)}`} />
            <Stat label="Average finished build" value={usdText(d.averages.avgBuildUsd)} sub={`median ${usdText(d.averages.medianBuildUsd)} · ${d.averages.doneBuilds} builds`} />
            <Stat label="Sandbox per build" value={`${d.averages.avgSandboxMinutes.toFixed(1)} min`} sub={`${d.sandbox.mode}: ${usdText(d.sandbox.usdPerMinute)} per minute`} />
            <Stat
              label="Repairs per build"
              value={d.averages.avgRepairs === null ? "-" : d.averages.avgRepairs.toFixed(2)}
              sub={`${d.period.ai.failed} failed AI calls · ${d.period.sandbox.failed} failed sandbox runs`}
              tone={d.period.ai.failed + d.period.sandbox.failed > 0 ? "warn" : undefined}
            />
          </div>

          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <Stat
              label="Spent on failed builds"
              value={usdText(d.averages.failedUsd)}
              sub={`${d.averages.failedBuilds} build${d.averages.failedBuilds === 1 ? "" : "s"} not delivered · tokens refunded, AI money spent`}
              tone={d.averages.failedUsd > 0 ? "bad" : undefined}
            />
            <Stat label="One repair round" value={d.averages.repairRoundUsd === null ? "-" : usdText(d.averages.repairRoundUsd)} sub="Fixer calls + the check after them, on average" />
            <Panel title="First builds: where the money goes">
              <ul className="divide-y divide-slate-800/70 text-sm">
                {d.byStage.map((s) => (
                  <li key={s.stage} className="flex justify-between py-1">
                    <span className="text-slate-300">{STAGE_LABEL[s.stage]}</span>
                    <span className="tabular-nums text-slate-400">{usdText(s.usd)}</span>
                  </li>
                ))}
              </ul>
            </Panel>
          </div>

          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <Panel title="Cost per day (US cents)">
              <Bars data={d.series.map((s) => ({ day: s.day, n: Math.round(s.usd * 100) }))} label="Cost per day in US cents" color="rgb(var(--c-brand-400))" />
            </Panel>
            <Panel title="Where the AI money goes">
              {d.byPurpose.length === 0 ? (
                <Empty>No AI calls in this period.</Empty>
              ) : (
                <ul className="divide-y divide-slate-800/70 text-sm">
                  {d.byPurpose.map((p) => (
                    <li key={p.purpose} className="flex justify-between py-1.5">
                      <span className="text-slate-300">{p.purpose === "builds" ? "Builds (incl. customizations)" : p.purpose}</span>
                      <span className="tabular-nums text-slate-400">{fmt(p.calls)} calls · {usdText(p.usd)}</span>
                    </li>
                  ))}
                </ul>
              )}
              <p className="mt-2 text-xs text-slate-500">Not tied to a build (questions, prompt help, voice): {usdText(d.notTiedToBuild.totalUsd)}.</p>
            </Panel>
          </div>

          <Panel title={`Builds (${d.builds.length})`} className="mt-4">
            {d.builds.length === 0 ? (
              <Empty>No builds in this period.</Empty>
            ) : (
              <Table head={["Build", "Status", "First build", "AI tokens", "Sandbox", "Later changes", "Total"]}>
                {d.builds.map((b) => (
                  <tr key={b.id} className="align-top">
                    <td className="px-3 py-2">
                      <div className="max-w-xs truncate text-slate-200" title={b.prompt}>{b.prompt}</div>
                      <div className="text-[11px] text-slate-500">{b.email ?? "deleted user"} · {ago(b.createdAt)} · {b.tokensCharged} token{b.tokensCharged === 1 ? "" : "s"} charged</div>
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={tone(b.status)}>{b.status}</Badge>
                      {b.repairs !== null && <div className="mt-1 text-[11px] text-slate-500">{b.repairs} repair{b.repairs === 1 ? "" : "s"}</div>}
                      {b.stages.repairCalls > 0 && <div className="text-[11px] text-slate-500">repairs {usdText(b.stages.repairsUsd)}</div>}
                    </td>
                    <td className="px-3 py-2 tabular-nums text-slate-200">{usdText(b.build.totalUsd)}</td>
                    <td className="px-3 py-2 text-xs tabular-nums text-slate-400">
                      {tokens(b.build)}
                      <div>{b.build.ai.calls} calls{b.build.ai.failed ? ` (${b.build.ai.failed} failed)` : ""}</div>
                    </td>
                    <td className="px-3 py-2 text-xs tabular-nums text-slate-400">
                      {b.build.sandbox.runs ? `${minutes(b.build.sandbox.ms)} · ${b.build.sandbox.runs} run${b.build.sandbox.runs === 1 ? "" : "s"}` : "-"}
                    </td>
                    <td className="px-3 py-2 text-xs tabular-nums text-slate-400">{b.later.ai.calls || b.later.sandbox.runs ? usdText(b.later.totalUsd) : "-"}</td>
                    <td className="px-3 py-2 font-semibold tabular-nums text-white">
                      {usdText(b.total.totalUsd)}
                      {b.total.ai.unpricedModels.length > 0 && <span title="Some calls used a model without a known price" className="ml-1 text-amber-300">*</span>}
                    </td>
                  </tr>
                ))}
              </Table>
            )}
          </Panel>

          <Panel title="Prices used (USD per 1M tokens)" className="mt-4">
            <ul className="grid gap-1 text-xs text-slate-400 sm:grid-cols-2">
              {d.prices.map((p) => (
                <li key={`${p.model}-${p.from ?? ""}`} className="font-mono">
                  {p.model}: {p.in} in / {p.out} out{p.from ? ` from ${p.from}` : ""}
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs text-slate-500">
              Change or add prices with AI_PRICES, and the sandbox size and price with SANDBOX_VCPU, SANDBOX_MEMORY_GIB, SANDBOX_PRICE_VCPU_SECOND and
              SANDBOX_PRICE_GIB_SECOND (see README). Errors are on <Link href="/admin/debug" className="text-brand-300 hover:underline">Errors</Link>.
            </p>
          </Panel>
        </>
      )}
    </main>
  );
}
