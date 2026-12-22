"use client";
// The Documents page of a build (/documents/<id>): its SRS, diagrams, test and security reports (lib/docs), one tab each, with
// "Download .md" and "Print / save as PDF" (all documents, one after the other). The Markdown is turned into React elements here
// (no HTML is injected); diagrams are drawn by Mermaid in strict mode (components/FlowView.tsx).
import React, { useEffect, useState } from "react";
import { Download, FileText, Printer } from "lucide-react";
import { Diagram } from "@/components/FlowView";

export type Doc = { path: string; content: string };
export type Screenshot = { n: number; title: string; route: string };
const SHOTS = "screenshots";

/** The proof screenshots of the build (lib/proof.ts), loaded from the studio (owner only). */
export function Screenshots({ buildId, shots }: { buildId: string; shots: Screenshot[] }) {
  return (
    <section>
      <h1 className="mt-2 text-2xl font-extrabold text-white">Screenshots</h1>
      <p className="my-2 text-sm text-slate-300">Taken in a real Chromium browser in the build sandbox, right after the last check passed. Kept for 90 days.</p>
      <div className="mt-4 grid gap-6">
        {shots.map((s) => (
          <figure key={s.n} className="break-inside-avoid rounded-xl border border-slate-800 bg-slate-900/60 p-3">
            {/* eslint-disable-next-line @next/next/no-img-element -- a private image from the studio's own route */}
            <img src={`/api/history/${encodeURIComponent(buildId)}/proof/${s.n}`} alt={`Screenshot of ${s.title} (${s.route})`} loading="lazy" className="w-full rounded-lg border border-slate-800" />
            <figcaption className="mt-2 text-xs text-slate-400">{s.n}. {s.title} · <code>{s.route}</code></figcaption>
          </figure>
        ))}
      </div>
    </section>
  );
}

const TITLES: Record<string, string> = {
  "docs/README.md": "Overview",
  "docs/SRS.md": "Requirements (SRS)",
  "docs/DIAGRAMS.md": "Diagrams",
  "docs/TEST_REPORT.md": "Test report",
  "docs/SECURITY_REPORT.md": "Security report",
  "docs/COMPLIANCE.md": "Compliance checklist",
};

/** **bold**, `code`, [text](link). Links to another document switch the tab; outside links open in a new tab. */
function Inline({ text, onDoc }: { text: string; onDoc: (path: string) => void }) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)\s]+\))/g);
  return (
    <>
      {parts.map((p, i) => {
        if (/^\*\*[^*]+\*\*$/.test(p)) return <strong key={i} className="text-white">{p.slice(2, -2)}</strong>;
        if (/^`[^`]+`$/.test(p)) return <code key={i} className="rounded bg-slate-800 px-1 py-0.5 text-[0.85em] text-emerald-200">{p.slice(1, -1)}</code>;
        const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(p);
        if (link) {
          const target = link[2];
          if (/^[A-Z_]+\.md$/.test(target)) {
            return <button key={i} type="button" onClick={() => onDoc("docs/" + target)} className="text-emerald-300 underline">{link[1]}</button>;
          }
          return /^https:\/\//.test(target) ? <a key={i} href={target} target="_blank" rel="noopener noreferrer" className="text-emerald-300 underline">{link[1]}</a> : <span key={i}>{link[1]}</span>;
        }
        return <React.Fragment key={i}>{p.replace(/&lt;/g, "<")}</React.Fragment>;
      })}
    </>
  );
}

const cellsOf = (line: string) =>
  line
    .trim()
    .replace(/^\||\|$/g, "")
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, "|"));

/** The Markdown the documents use: headings, paragraphs, lists, tables, quotes, code and ```mermaid diagrams. */
export function MarkdownDoc({ text, onDoc }: { text: string; onDoc: (path: string) => void }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const out: React.ReactNode[] = [];
  let i = 0;
  let k = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      const lang = line.slice(3).trim();
      const buf: string[] = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      out.push(lang === "mermaid" ? <div key={k++} className="my-4 break-inside-avoid"><Diagram code={buf.join("\n")} /></div> : <pre key={k++} className="my-3 overflow-x-auto rounded-lg bg-slate-900 p-3 text-xs text-emerald-200">{buf.join("\n")}</pre>);
      continue;
    }
    if (/^\|/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\|/.test(lines[i])) rows.push(cellsOf(lines[i++]));
      const [head, , ...body] = rows;
      const empty = head.every((c) => !c);
      out.push(
        <div key={k++} className="my-3 overflow-x-auto break-inside-avoid">
          <table className="w-full border-collapse text-left text-xs">
            {!empty && (
              <thead>
                <tr>{head.map((c, j) => <th key={j} scope="col" className="border-b border-slate-700 px-2 py-1.5 font-semibold text-slate-300"><Inline text={c} onDoc={onDoc} /></th>)}</tr>
              </thead>
            )}
            <tbody>
              {body.map((r, n) => (
                <tr key={n} className="border-b border-slate-800/70 align-top">
                  {r.map((c, j) => <td key={j} className={`px-2 py-1.5 ${empty && j === 0 ? "font-semibold text-slate-300" : "text-slate-200"}`}><Inline text={c} onDoc={onDoc} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      const level = h[1].length;
      const cls = ["", "mt-2 text-2xl font-extrabold text-white", "mt-6 text-lg font-bold text-emerald-200", "mt-4 text-base font-semibold text-emerald-200", "mt-3 text-sm font-semibold text-slate-200"][level];
      const Tag = (["h1", "h2", "h3", "h4"] as const)[level - 1];
      out.push(<Tag key={k++} className={cls}><Inline text={h[2]} onDoc={onDoc} /></Tag>);
      i++;
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*[-*]\s+/, ""));
      out.push(<ul key={k++} className="my-2 list-disc space-y-1 pl-5 text-sm text-slate-200">{items.map((t, n) => <li key={n}><Inline text={t} onDoc={onDoc} /></li>)}</ul>);
      continue;
    }
    if (/^>\s?/.test(line)) {
      const buf: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) buf.push(lines[i++].replace(/^>\s?/, ""));
      out.push(<blockquote key={k++} className="my-3 border-l-2 border-emerald-500/60 pl-3 text-sm italic text-slate-300"><Inline text={buf.join(" ")} onDoc={onDoc} /></blockquote>);
      continue;
    }
    if (!line.trim()) {
      i++;
      continue;
    }
    const buf: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^(```|\||#{1,4}\s|\s*[-*]\s|>)/.test(lines[i])) buf.push(lines[i++]);
    out.push(<p key={k++} className="my-2 text-sm leading-relaxed text-slate-200"><Inline text={buf.join(" ")} onDoc={onDoc} /></p>);
  }
  return <>{out}</>;
}

export default function DocumentsView({ appName, docs, buildId = "", shots = [] }: { appName: string; docs: Doc[]; buildId?: string; shots?: Screenshot[] }) {
  const [active, setActive] = useState(docs[0]?.path ?? "");
  const [printing, setPrinting] = useState(false);
  const doc = active === SHOTS ? null : (docs.find((d) => d.path === active) ?? docs[0]);

  useEffect(() => {
    if (!printing) return;
    const done = () => setPrinting(false);
    window.addEventListener("afterprint", done);
    // give Mermaid a moment to draw every diagram before the print dialog opens
    const t = setTimeout(() => window.print(), 1500);
    return () => {
      clearTimeout(t);
      window.removeEventListener("afterprint", done);
    };
  }, [printing]);

  const download = () => {
    if (!doc) return; // the screenshots tab: the images are downloaded from the page (or with the ZIP)
    const url = URL.createObjectURL(new Blob([doc.content], { type: "text/markdown;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = doc.path.split("/").pop() ?? "document.md";
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <main className="min-h-screen bg-[#0A120F] px-4 py-6 text-slate-100 [print-color-adjust:exact] [-webkit-print-color-adjust:exact]">
      <div className="mx-auto w-full max-w-5xl">
        <header className="flex flex-wrap items-center justify-between gap-3 print:hidden">
          <h1 className="flex items-center gap-2 text-lg font-bold"><FileText className="h-5 w-5 text-emerald-300" aria-hidden /> Documents: {appName}</h1>
          <div className="flex gap-2">
            <button type="button" onClick={download} className="flex items-center gap-1.5 rounded-lg border border-slate-700 px-3 py-1.5 text-xs font-semibold hover:bg-slate-800">
              <Download className="h-3.5 w-3.5" aria-hidden /> Download .md
            </button>
            <button type="button" onClick={() => setPrinting(true)} className="flex items-center gap-1.5 rounded-lg border border-emerald-600/60 bg-emerald-600/20 px-3 py-1.5 text-xs font-semibold text-emerald-100 hover:bg-emerald-600/30">
              <Printer className="h-3.5 w-3.5" aria-hidden /> Print / save as PDF
            </button>
          </div>
        </header>
        <nav aria-label="Documents" className="mt-4 flex flex-wrap gap-1 border-b border-slate-800 print:hidden">
          {docs.map((d) => (
            <button
              key={d.path}
              type="button"
              aria-current={d.path === doc?.path ? "page" : undefined}
              onClick={() => setActive(d.path)}
              className={`rounded-t-lg px-3 py-2 text-xs font-semibold ${d.path === doc?.path ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"}`}
            >
              {TITLES[d.path] ?? d.path}
            </button>
          ))}
          {shots.length > 0 && (
            <button
              type="button"
              aria-current={active === SHOTS ? "page" : undefined}
              onClick={() => setActive(SHOTS)}
              className={`rounded-t-lg px-3 py-2 text-xs font-semibold ${active === SHOTS ? "bg-slate-800 text-white" : "text-slate-400 hover:text-slate-200"}`}
            >
              Screenshots ({shots.length})
            </button>
          )}
        </nav>
        <article className="mt-4">
          {printing
            ? docs.map((d) => (
                <section key={d.path} className="break-after-page">
                  <MarkdownDoc text={d.content} onDoc={setActive} />
                </section>
              )).concat(shots.length ? [<Screenshots key={SHOTS} buildId={buildId} shots={shots} />] : [])
            : doc
              ? <MarkdownDoc text={doc.content} onDoc={setActive} />
              : <Screenshots buildId={buildId} shots={shots} />}
        </article>
      </div>
    </main>
  );
}
