"use client";
import type { ReactNode } from "react";
import { Bot, Loader2, Pencil, Send, Sparkles, Wand2 } from "lucide-react";
import { DECIDE_FOR_ME, PLANNING_ANSWER_CHARS } from "@/lib/planning";
import type { PlanningState } from "./usePlanning";

/**
 * The planning chat (lib/planning.ts): the person's idea, then Agent 1's questions round after round, as chat messages. Each
 * question has tap-to-pick answers, a box to type their own and "Decide for me". "Build now" works at any time; tokens are only
 * charged when the build starts. Hook-free: the state lives in usePlanning.
 */
export default function PlanningChat({
  plan,
  agentName,
  buildLabel,
  canBuild,
  onAnswer,
  onSend,
  onBuild,
  onEdit,
  notify,
}: {
  plan: PlanningState;
  /** "Agent 1 · SRS" or, for an App build, "Agent 1 · App Spec" */
  agentName: string;
  /** "Build Website (5 Tokens)" */
  buildLabel: string;
  canBuild: boolean;
  onAnswer: (qid: string, text: string) => void;
  onSend: () => void;
  onBuild: () => void;
  onEdit: () => void;
  /** the "Notify me by email" switch, shown beside the Build button */
  notify?: ReactNode;
}) {
  const open = plan.rounds.length && !plan.rounds[plan.rounds.length - 1].sent ? plan.rounds[plan.rounds.length - 1] : null;
  const asked = plan.rounds.reduce((n, r) => n + r.questions.length, 0);
  const answeredOpen = open ? open.questions.filter((q) => (open.answers[q.id] ?? "").trim()).length : 0;

  return (
    <div className="w-full max-w-2xl mx-auto px-4 py-8 sm:py-10" data-testid="planning-chat">
      <h1 className="text-center text-2xl font-semibold tracking-tight text-white">{plan.kind === "app" ? "Planning your app" : "Planning your website"}</h1>
      <p className="mt-1 mb-6 text-center text-xs text-slate-400">
        {agentName} asks until nothing is unclear. Answering is free; tokens are charged only when the build starts.
      </p>

      <ol className="space-y-4" aria-live="polite">
        {/* the idea */}
        <li className="flex justify-end">
          <div className="max-w-[85%] rounded-2xl rounded-br-md bg-brand-500/15 border border-brand-500/30 px-4 py-3">
            <p className="whitespace-pre-wrap text-sm text-slate-100">{plan.idea}</p>
            <button type="button" onClick={onEdit} className="mt-2 flex items-center gap-1 text-[11px] font-semibold text-brand-300 hover:text-brand-200">
              <Pencil className="w-3 h-3" aria-hidden="true" /> Edit idea
            </button>
          </div>
        </li>

        {plan.rounds.map((r, ri) => (
          <li key={ri} className="space-y-3">
            <AgentBubble name={agentName}>
              <p className="text-sm text-slate-100 mb-3">{ri === 0 ? "Before we build, a few questions:" : "Thanks. A few more, so nothing is guessed:"}</p>
              <ol className="space-y-4">
                {r.questions.map((q, qi) => {
                  const value = r.answers[q.id] ?? "";
                  return (
                    <li key={q.id}>
                      <p className="text-sm font-semibold text-white mb-2">
                        {qi + 1}. {q.question}
                      </p>
                      {r.sent ? (
                        <p className="text-sm text-brand-200">{value === DECIDE_FOR_ME ? "Agent decides" : value}</p>
                      ) : (
                        <>
                          <div className="flex flex-wrap gap-1.5 mb-2">
                            {q.options.map((o) => (
                              <button
                                key={o}
                                type="button"
                                aria-pressed={value === o}
                                onClick={() => onAnswer(q.id, value === o ? "" : o)}
                                className={`min-h-9 px-3 rounded-full text-xs transition border ${value === o ? "bg-brand-400 text-brand-950 border-brand-400" : "border-slate-700 text-slate-200 hover:border-brand-500/60"}`}
                              >
                                {o}
                              </button>
                            ))}
                            <button
                              type="button"
                              aria-pressed={value === DECIDE_FOR_ME}
                              onClick={() => onAnswer(q.id, value === DECIDE_FOR_ME ? "" : DECIDE_FOR_ME)}
                              className={`min-h-9 px-3 rounded-full text-xs transition border flex items-center gap-1 ${value === DECIDE_FOR_ME ? "bg-brand-400 text-brand-950 border-brand-400" : "border-dashed border-slate-600 text-slate-400 hover:text-white"}`}
                            >
                              <Wand2 className="w-3 h-3" aria-hidden="true" /> Decide for me
                            </button>
                          </div>
                          <input
                            type="text"
                            aria-label={`Your own answer: ${q.question}`}
                            value={q.options.includes(value) || value === DECIDE_FOR_ME ? "" : value}
                            onChange={(e) => onAnswer(q.id, e.target.value.slice(0, PLANNING_ANSWER_CHARS))}
                            placeholder="Or type your own answer..."
                            className="select-text w-full rounded-xl border border-slate-800 bg-canvas px-3 py-2 text-base sm:text-sm text-white placeholder-slate-500 focus:outline-none focus:border-brand-500"
                          />
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
            </AgentBubble>
          </li>
        ))}

        {plan.status === "asking" && (
          <li>
            <AgentBubble name={agentName}>
              <p className="flex items-center gap-2 text-sm text-slate-300">
                <Loader2 className="w-4 h-4 animate-spin text-brand-300" aria-hidden="true" />
                {plan.rounds.length ? "Reading your answers..." : "Reading your idea..."}
              </p>
            </AgentBubble>
          </li>
        )}
        {plan.status === "done" && (
          <li>
            <AgentBubble name={agentName}>
              <p className="text-sm text-slate-100">I have everything I need{asked ? ` (${asked} question${asked === 1 ? "" : "s"} answered)` : ""}.</p>
              {plan.summary && <p className="mt-1 text-sm text-slate-300">{plan.summary}</p>}
            </AgentBubble>
          </li>
        )}
        {plan.status === "failed" && (
          <li>
            <AgentBubble name={agentName}>
              <p className="text-sm text-slate-300">I couldn&apos;t prepare more questions right now. You can build now: the agents decide the open points and say so in the documents.</p>
            </AgentBubble>
          </li>
        )}
      </ol>

      {/* phones: the buttons one under the other, full width (Send answers, then Build, then the email switch) */}
      <div className="sticky bottom-0 mt-6 flex flex-col sm:flex-row sm:flex-wrap sm:items-center sm:justify-end gap-2 bg-canvas/90 backdrop-blur py-3">
        {notify && <span className="order-last flex justify-center sm:order-none sm:mr-auto">{notify}</span>}
        {open && (
          <button
            type="button"
            onClick={onSend}
            className="h-11 sm:h-10 px-4 rounded-xl text-xs font-semibold text-white bg-raised border border-white/10 hover:bg-hover transition flex items-center justify-center gap-2"
          >
            <Send className="w-3.5 h-3.5" aria-hidden="true" />
            {answeredOpen === open.questions.length ? "Send answers" : `Send answers (${open.questions.length - answeredOpen} left to the agent)`}
          </button>
        )}
        <button
          type="button"
          onClick={onBuild}
          disabled={!canBuild || plan.status === "asking"}
          title={plan.status === "done" ? undefined : "Build now: the agents decide what is still open"}
          className="h-11 sm:h-10 px-4 rounded-xl font-semibold text-xs text-brand-950 bg-brand-400 hover:bg-brand-500 active:scale-[0.99] transition flex items-center justify-center gap-2 disabled:opacity-50"
        >
          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
          {plan.status === "done" || plan.status === "failed" ? buildLabel : `Build now · ${buildLabel}`}
        </button>
      </div>
    </div>
  );
}

function AgentBubble({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex gap-2.5">
      <span className="mt-1 w-8 h-8 shrink-0 rounded-full bg-raised border border-brand-500/40 flex items-center justify-center text-brand-300">
        <Bot className="w-4 h-4" aria-hidden="true" />
      </span>
      <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md bg-panel border border-slate-800 px-4 py-3">
        <p className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-brand-300">{name}</p>
        {children}
      </div>
    </div>
  );
}
