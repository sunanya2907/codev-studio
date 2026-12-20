// Line diffs between two versions of a build: which files were added, removed or changed, and for a changed file the
// changed lines with a little context around them (hunks), like `git diff`. Pure functions, no dependencies, safe in the
// browser and on the server.

export type DiffLine = { type: "same" | "add" | "del"; text: string; oldNo?: number; newNo?: number };
export type Hunk = { oldStart: number; newStart: number; lines: DiffLine[] };
export type FileDiff = {
  path: string;
  status: "added" | "removed" | "changed";
  added: number;
  removed: number;
  hunks: Hunk[];
  /** true when the file was too large to diff line by line: only the counts are given */
  tooLarge?: boolean;
};

/** Above this many lines on either side a file is summarised, not diffed (keeps the server and the browser fast). */
export const MAX_DIFF_LINES = 8000;
/** The edit-distance search gives up beyond this and falls back to a coarse diff. */
const MAX_EDIT_DISTANCE = 4000;

const splitLines = (s: string) => {
  const t = s.replace(/\r\n/g, "\n");
  if (t === "") return [];
  const lines = t.split("\n");
  if (lines[lines.length - 1] === "") lines.pop(); // a final newline is not an extra empty line
  return lines;
};

/**
 * Myers' O(ND) diff on lines. Returns the edit script as a list of same / add / del lines with line numbers.
 * Falls back to "everything removed, everything added" when the files are too different (D > MAX_EDIT_DISTANCE).
 */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  // common prefix and suffix first: most edits touch a few lines of a large file
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const out: DiffLine[] = [];
  for (let i = 0; i < start; i++) out.push({ type: "same", text: a[i], oldNo: i + 1, newNo: i + 1 });
  out.push(...middle(a, b, start, endA, endB));
  for (let i = endA, j = endB; i < a.length; i++, j++) out.push({ type: "same", text: a[i], oldNo: i + 1, newNo: j + 1 });
  return out;
}

function middle(a: string[], b: string[], start: number, endA: number, endB: number): DiffLine[] {
  const A = a.slice(start, endA);
  const B = b.slice(start, endB);
  const n = A.length;
  const m = B.length;
  const coarse = (): DiffLine[] => [
    ...A.map((text, i) => ({ type: "del" as const, text, oldNo: start + i + 1 })),
    ...B.map((text, j) => ({ type: "add" as const, text, newNo: start + j + 1 })),
  ];
  if (n === 0 || m === 0) return coarse();
  const max = Math.min(n + m, MAX_EDIT_DISTANCE);
  const offset = max + 1;
  let v: Int32Array<ArrayBufferLike> = new Int32Array(2 * max + 3);
  const trace: Int32Array<ArrayBufferLike>[] = [];
  let found = -1;
  for (let d = 0; d <= max; d++) {
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? v[offset + k + 1] : v[offset + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && A[x] === B[y]) {
        x++;
        y++;
      }
      v[offset + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return coarse();
  // walk back through the trace
  const ops: DiffLine[] = [];
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    v = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && v[offset + k - 1] < v[offset + k + 1]) ? k + 1 : k - 1;
    const prevX = v[offset + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ type: "same", text: A[x - 1], oldNo: start + x, newNo: start + y });
      x--;
      y--;
    }
    if (x === prevX) ops.push({ type: "add", text: B[y - 1], newNo: start + y });
    else ops.push({ type: "del", text: A[x - 1], oldNo: start + x });
    x = prevX;
    y = prevY;
  }
  while (x > 0 && y > 0) {
    ops.push({ type: "same", text: A[x - 1], oldNo: start + x, newNo: start + y });
    x--;
    y--;
  }
  return ops.reverse();
}

/** Groups an edit script into hunks with `context` unchanged lines around each change. */
export function toHunks(lines: DiffLine[], context = 3): Hunk[] {
  const hunks: Hunk[] = [];
  const changed = lines.map((l, i) => (l.type === "same" ? -1 : i)).filter((i) => i >= 0);
  if (!changed.length) return hunks;
  let from = Math.max(0, changed[0] - context);
  let to = Math.min(lines.length - 1, changed[0] + context);
  const flush = () => {
    const part = lines.slice(from, to + 1);
    const firstOld = part.find((l) => l.oldNo !== undefined)?.oldNo ?? 0;
    const firstNew = part.find((l) => l.newNo !== undefined)?.newNo ?? 0;
    hunks.push({ oldStart: firstOld, newStart: firstNew, lines: part });
  };
  for (const i of changed.slice(1)) {
    if (i - context <= to + 1) to = Math.min(lines.length - 1, i + context);
    else {
      flush();
      from = Math.max(0, i - context);
      to = Math.min(lines.length - 1, i + context);
    }
  }
  flush();
  return hunks;
}

/** Diff of two sets of files (path -> content). Unchanged files are left out. Sorted by path. */
export function diffFileSets(before: Map<string, string>, after: Map<string, string>, context = 3): FileDiff[] {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const out: FileDiff[] = [];
  for (const path of paths) {
    const o = before.get(path);
    const n = after.get(path);
    if (o === n) continue;
    const status: FileDiff["status"] = o === undefined ? "added" : n === undefined ? "removed" : "changed";
    const oLines = splitLines(o ?? "");
    const nLines = splitLines(n ?? "");
    if (oLines.length > MAX_DIFF_LINES || nLines.length > MAX_DIFF_LINES) {
      out.push({ path, status, added: nLines.length, removed: oLines.length, hunks: [], tooLarge: true });
      continue;
    }
    const lines = diffLines(o ?? "", n ?? "");
    const added = lines.filter((l) => l.type === "add").length;
    const removed = lines.filter((l) => l.type === "del").length;
    if (!added && !removed) continue; // only line endings differed
    out.push({ path, status, added, removed, hunks: toHunks(lines, context) });
  }
  return out;
}

/** Applies an edit script back to the old text: used by the tests to prove a diff is exact. */
export function applyDiff(lines: DiffLine[]): string {
  return lines.filter((l) => l.type !== "del").map((l) => l.text).join("\n");
}
