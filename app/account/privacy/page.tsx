"use client";

// Privacy & data: the person's own switch for the optional "use my prompts to improve Build_Core", the record of their choices,
// and how to use their rights (lib/consent.ts, /api/account/privacy). Switching off works as easily as switching on.
import { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";

type Choice = { purpose: string; granted: boolean; version: string; source: string; createdAt: string };
type State = { improve: boolean; improveConsentAt: string | null; termsVersion: string | null; termsAcceptedAt: string | null; history: Choice[] };

const when = (s: string | null) => (s ? new Date(s).toLocaleString("en-IN", { dateStyle: "medium", timeStyle: "short" }) : "-");
const label = (c: Choice) =>
  c.purpose === "TERMS" ? `Accepted the Terms and Privacy Notice (version ${c.version})` : c.granted ? "Allowed use of prompts to improve Build_Core" : "Did not allow use of prompts to improve Build_Core";

async function fetchState(): Promise<{ state?: State; error?: string }> {
  try {
    const res = await fetch("/api/account/privacy", { cache: "no-store" });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { error: data.error || "Your privacy settings could not be loaded." };
    return { state: data as State };
  } catch {
    return { error: "Your privacy settings could not be loaded." };
  }
}

export default function PrivacySettingsPage() {
  const [state, setState] = useState<State | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  const apply = (r: { state?: State; error?: string }) => {
    if (r.state) setState(r.state);
    setError(r.error ?? "");
  };
  const load = async () => apply(await fetchState());
  useEffect(() => {
    let alive = true;
    fetchState().then((r) => alive && apply(r));
    return () => {
      alive = false;
    };
  }, []);

  const toggle = async () => {
    if (!state) return;
    setSaving(true);
    try {
      const res = await fetch("/api/account/privacy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ improve: !state.improve }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Your choice could not be saved.");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Your choice could not be saved.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <main className="min-h-screen bg-[#060D0A] text-white p-4 sm:p-8">
      <div className="max-w-2xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <span className="text-xs font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" /> Privacy &amp; data
          </span>
          <Link href="/orchestrate" className="px-4 py-2 rounded-lg bg-white/5 hover:bg-white/10 text-sm border border-white/10">
            ← Back to the studio
          </Link>
        </div>
        <h1 className="text-2xl font-extrabold">Your privacy choices</h1>

        {error && (
          <p role="alert" className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            {error} {error.includes("sign in") && <Link href="/" className="underline">Sign in</Link>}
          </p>
        )}

        {state && (
          <>
            <section className="rounded-2xl border border-slate-800 bg-[#0D1714] p-5 space-y-3">
              <h2 className="text-lg font-bold">Use my prompts to improve Build_Core</h2>
              <p className="text-sm text-slate-300">
                Optional. When it is on, we may use your prompts, with personal details removed, to improve Build_Core, including to test or train
                our own AI. Prompts about children or health are never used, and neither is the code written by our AI providers. When it is off,
                your prompts are used only to provide the service.
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.improve}
                  aria-label="Use my prompts to improve Build_Core"
                  onClick={toggle}
                  disabled={saving}
                  className={`relative inline-flex h-7 w-12 items-center rounded-full transition ${state.improve ? "bg-emerald-500" : "bg-slate-600"} ${saving ? "opacity-60" : ""}`}
                >
                  <span className={`inline-block h-5 w-5 rounded-full bg-white transition ${state.improve ? "translate-x-6" : "translate-x-1"}`} />
                </button>
                <span className="text-sm font-semibold">{state.improve ? "On" : "Off"}</span>
                <span className="text-xs text-slate-400">last changed {when(state.improveConsentAt)}</span>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-800 bg-[#0D1714] p-5 space-y-2">
              <h2 className="text-lg font-bold">Your other rights</h2>
              <p className="text-sm text-slate-300">
                You can ask for a summary of your data, a correction, deletion of your account, or name someone to act for you. See section 7 of the{" "}
                <Link href="/privacy" className="text-emerald-400 underline">Privacy Notice</Link> for how to write to us. We reply within 30 days.
              </p>
            </section>

            <section className="rounded-2xl border border-slate-800 bg-[#0D1714] p-5">
              <h2 className="text-lg font-bold mb-2">Record of your choices</h2>
              {state.history.length === 0 ? (
                <p className="text-sm text-slate-400">No choices recorded yet.</p>
              ) : (
                <ul className="text-sm space-y-1.5">
                  {state.history.map((c, i) => (
                    <li key={i} className="flex flex-wrap justify-between gap-2 border-b border-slate-800 pb-1.5">
                      <span>{label(c)}</span>
                      <span className="text-slate-400">{when(c.createdAt)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </main>
  );
}
