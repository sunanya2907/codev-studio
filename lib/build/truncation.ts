// Cut-off AI answers. When a model hits its output limit (MAX_TOKENS), a "=== FILE: path ===" answer ends in the middle of its
// LAST file: a page without its closing tags, a component that is half written. Keeping that file is what made paid builds fail
// (the check then found dozens of errors that the Fixer could not repair). The rule here: never keep a cut-off FILE. The files
// before it are complete and are kept; the cut one is dropped and asked for again in a smaller follow-up request.
// Pure module: no AI calls of its own, only helpers around the caller's callAI.
import type { CallAI } from "@/lib/build/ai-call";

const MARKER_LINE = /^=== FILE: (.+?) ===[ \t]*$/gm;

/** The answer without its unfinished last file. `dropped` names that file (null when the answer had no file marker at all). */
export function dropCutFile(text: string): { text: string; dropped: string | null } {
  const marks = [...text.matchAll(MARKER_LINE)];
  if (!marks.length) return { text: "", dropped: null };
  const last = marks[marks.length - 1];
  return { text: text.slice(0, last.index).trimEnd(), dropped: last[1].trim() };
}

/** Paths of the files in a "=== FILE: path ===" answer, in order. */
export function filePathsOf(text: string): string[] {
  return [...text.matchAll(MARKER_LINE)].map((m) => m[1].trim());
}

/** Asks the AI and says whether the answer was cut off. A callAI that does not report it (tests, old fakes) counts as complete. */
export async function askWithCutInfo(callAI: CallAI, prompt: string, extra: Parameters<CallAI>[1] = {}): Promise<{ text: string; truncated: boolean }> {
  let truncated = false;
  const text = await callAI(prompt, { ...extra, onResult: (r) => (truncated = r.truncated) });
  return { text, truncated };
}

/** The follow-up request after a cut-off answer: the same task, minus the files that are already complete. */
export function continuationPrompt(base: string, written: string[], dropped: string | null): string {
  return `${base}

CONTINUATION (your previous answer was cut off by the length limit). These files of your scope are ALREADY WRITTEN and complete; do NOT write them again, and keep importing them exactly as they are:
${written.map((p) => `- ${p}`).join("\n") || "- (none)"}
${dropped ? `The file ${dropped} was cut off in the middle and was thrown away: write it again, COMPLETE, as your FIRST file.\n` : ""}Now write ONLY the REMAINING files of your scope, in exactly the same "=== FILE: path ===" format. Every file must be complete. If you are close to the length limit, stop after the last COMPLETE file rather than starting another one.`;
}

export type FilesAnswer = {
  /** The complete files only, as one "=== FILE:" blob (never a cut-off file). */
  text: string;
  /** How many follow-up requests were needed. */
  continuations: number;
  /** Still cut off after the last allowed follow-up (the files in `text` are complete; some of the scope may be missing). */
  incomplete: boolean;
  /** Files that were cut off and asked for again (for the log). */
  dropped: string[];
};

/**
 * Writes a "=== FILE:" answer that may be longer than one AI answer: when an answer is cut off, its complete files are kept,
 * the cut one is dropped, and the AI is asked for the rest (at most `maxContinuations` times). Never returns a cut-off file.
 */
export async function writeFilesInParts(
  callAI: CallAI,
  basePrompt: string,
  extra: Parameters<CallAI>[1],
  opts: { maxContinuations: number; canContinue?: () => boolean; onCut?: (info: { round: number; kept: number; dropped: string | null }) => void },
): Promise<FilesAnswer> {
  const blocks: string[] = [];
  const written: string[] = [];
  const dropped: string[] = [];
  let prompt = basePrompt;
  for (let round = 0; ; round++) {
    const { text, truncated } = await askWithCutInfo(callAI, prompt, extra);
    if (!truncated) {
      // a complete answer: keep every file, except ones written in an earlier part (the first complete version wins)
      blocks.push(withoutFiles(text, written));
      return { text: blocks.filter(Boolean).join("\n\n"), continuations: round, incomplete: false, dropped };
    }
    const cut = dropCutFile(text);
    const kept = withoutFiles(cut.text, written);
    if (kept) blocks.push(kept);
    written.push(...filePathsOf(kept));
    if (cut.dropped) dropped.push(cut.dropped);
    opts.onCut?.({ round, kept: filePathsOf(kept).length, dropped: cut.dropped });
    if (round >= opts.maxContinuations || (opts.canContinue && !opts.canContinue()) || (!kept && round > 0)) {
      return { text: blocks.filter(Boolean).join("\n\n"), continuations: round, incomplete: true, dropped };
    }
    prompt = continuationPrompt(basePrompt, written, cut.dropped);
  }
}

/** The answer without the files listed in `skip` (a follow-up that rewrote a file that is already complete). */
export function withoutFiles(text: string, skip: string[]): string {
  if (!skip.length || !/^=== FILE: /m.test(text)) return text.trim();
  const out: string[] = [];
  const parts = text.split(/^(?==== FILE: )/m);
  for (const p of parts) {
    const m = /^=== FILE: (.+?) ===[ \t]*$/m.exec(p);
    if (m && skip.includes(m[1].trim())) continue;
    if (!m && !p.trim()) continue;
    out.push(p.trimEnd());
  }
  return out.join("\n").trim();
}
