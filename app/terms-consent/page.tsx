"use client";

// The consent page, shown before the studio when the current terms have not been accepted yet (lib/consent.ts).
// Two required boxes (terms + privacy notice, 18 or older) and one OPTIONAL box that is never ticked for the person:
// using their prompts to improve Build_Core. The studio works the same either way, and the choice can be changed any time.
import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";
import { canContinue } from "@/lib/consent";

export default function TermsConsentPage() {
  const [terms, setTerms] = useState(false);
  const [adult, setAdult] = useState(false);
  const [improve, setImprove] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const router = useRouter();
  const ready = canContinue({ terms, adult, loading }); // lib/consent.ts

  const handleAccept = async () => {
    if (!terms || !adult) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/terms", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ acceptTerms: true, adult: true, improve }),
      });
      if (res.ok) {
        router.push("/orchestrate");
        router.refresh();
        return;
      }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error || "Your choice could not be saved. Please try again.");
    } catch {
      setError("Your choice could not be saved. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  };

  const box = "mt-0.5 h-4 w-4 shrink-0 rounded border-slate-700 bg-slate-900 cursor-pointer accent-emerald-400";
  return (
    <main className="min-h-screen bg-[#060D0A] text-white flex items-center justify-center p-4">
      <div className="bg-[#0D1714] border border-slate-800 rounded-3xl max-w-lg w-full p-8 shadow-2xl">
        <span className="text-[11px] font-bold uppercase tracking-wider text-emerald-400 flex items-center gap-1.5 mb-2">
          <ShieldCheck className="w-4 h-4" /> Terms and privacy
        </span>
        <h1 className="text-2xl font-extrabold mb-3">Before you start</h1>
        <p className="text-sm text-slate-300 leading-relaxed mb-5">
          Please read how Build_Core works and how we handle your data. The short version:
        </p>

        <ul className="bg-[#08100D] border border-slate-800 rounded-xl p-4 text-sm text-slate-300 space-y-2 mb-6 list-disc pl-8">
          <li>You own the code generated from your prompts.</li>
          <li>
            We use your prompts and projects to build, check and store your websites. To do that, your prompts are sent to our AI providers
            (Google, Anthropic, OpenAI), which do not use them to train their models under their business terms.
          </li>
          <li>We never sell your data, and we never use the AI&apos;s output to train any model.</li>
          <li>Do not put passwords, keys or other people&apos;s personal details into prompts.</li>
          <li>You can ask for a copy of your data, a correction, or deletion at any time.</li>
        </ul>

        <div className="space-y-4 mb-6">
          <label className="flex items-start gap-2.5 text-sm text-slate-200 cursor-pointer select-none">
            <input type="checkbox" checked={terms} onChange={(e) => setTerms(e.target.checked)} className={box} required />
            <span>
              I have read and agree to the{" "}
              <Link href="/terms" target="_blank" className="text-emerald-400 underline font-semibold">
                Terms
              </Link>{" "}
              and the{" "}
              <Link href="/privacy" target="_blank" className="text-emerald-400 underline font-semibold">
                Privacy Notice
              </Link>
              . <span className="text-slate-400">(required)</span>
            </span>
          </label>

          <label className="flex items-start gap-2.5 text-sm text-slate-200 cursor-pointer select-none">
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} className={box} required />
            <span>
              I am 18 years or older. <span className="text-slate-400">(required)</span>
            </span>
          </label>

          <label className="flex items-start gap-2.5 text-sm text-slate-200 cursor-pointer select-none border-t border-slate-800 pt-4">
            <input type="checkbox" checked={improve} onChange={(e) => setImprove(e.target.checked)} className={box} />
            <span>
              <strong>Optional:</strong> you may use my prompts to improve Build_Core (with my personal details removed). I can switch this off
              at any time in <span className="text-slate-300">Profile → Privacy &amp; data</span>.{" "}
              <span className="text-slate-400">The studio works the same if you leave this unticked.</span>
            </span>
          </label>
        </div>

        {error && (
          <p role="alert" className="mb-4 rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200">
            {error}
          </p>
        )}

        <button
          type="button"
          onClick={handleAccept}
          disabled={!ready}
          className={`w-full py-3.5 rounded-xl font-bold text-sm uppercase tracking-wider transition ${
            ready
              ? "bg-gradient-to-r from-emerald-500 to-lime-400 text-emerald-950 hover:brightness-110 shadow-lg shadow-emerald-500/25 cursor-pointer"
              : "bg-slate-800 text-slate-500 cursor-not-allowed"
          }`}
        >
          {loading ? "Saving..." : "Continue to the studio"}
        </button>
      </div>
    </main>
  );
}
