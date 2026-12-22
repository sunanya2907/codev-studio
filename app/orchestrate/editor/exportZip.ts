import JSZip from "jszip";
import { assembleProject } from "@/lib/project";
import { convertProject, type DbEngine } from "@/lib/db-engines";

type Buffers = Parameters<typeof assembleProject>[0];

/**
 * The "Export ZIP" download: the whole project (scaffold, documents, generated code and the schema, assembled by lib/project.ts,
 * the same files as Push to GitHub), converted for the chosen database, plus temporary trial keys for THIS build in `.env`.
 * The real provider keys never leave the Build_Core server: the trial token lets the exported site send test emails, ask the
 * AI and take Stripe TEST payments until it expires. `trialNote` is the sentence to show after the download ("" without a build).
 */
export async function buildProjectZip(
  buffers: Buffers,
  engine: DbEngine,
  historyId: string | null,
  fetchImpl: typeof fetch = fetch
): Promise<{ blob: Blob; trialNote: string }> {
  const zip = new JSZip();
  const assembled = assembleProject(buffers).files;
  for (const f of engine === "postgresql" ? assembled : convertProject(assembled, engine).files) zip.file(f.path, f.content);
  // the build's documents (docs/: SRS, diagrams, test and security reports), made by the server from the saved build
  if (historyId) {
    const docs = await documentsOf(historyId, fetchImpl);
    for (const d of docs.files) zip.file(d.path, d.content);
    for (const shot of await fetchScreenshots(historyId, docs.proof, fetchImpl)) zip.file(`docs/screenshots/${shot.n}.jpg`, shot.jpg);
  }
  let trialNote = "";
  if (historyId) {
    try {
      const res = await fetchImpl("/api/gateway/issue", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ historyId }),
      });
      const d = await res.json().catch(() => null);
      if (res.ok && typeof d?.env === "string") {
        zip.file(".env", d.env);
        trialNote = ` A .env with temporary trial keys (valid until ${String(d.expiresAt).slice(0, 10)}) is inside the ZIP.`;
      } else {
        trialNote = " Trial keys could not be created this time; add your own provider keys in .env.";
      }
    } catch {
      trialNote = " Trial keys could not be created this time; add your own provider keys in .env.";
    }
  }
  return { blob: await zip.generateAsync({ type: "blob" }), trialNote };
}

type DocsAnswer = { files: { path: string; content: string }[]; proof: { n: number }[] };

/** GET /api/history/<id>/documents: the documents (docs/ files only) and the numbers of the proof screenshots. Never throws. */
export async function documentsOf(historyId: string, fetchImpl: typeof fetch = fetch): Promise<DocsAnswer> {
  try {
    const res = await fetchImpl(`/api/history/${encodeURIComponent(historyId)}/documents`);
    const d = await res.json().catch(() => null);
    if (!res.ok || !Array.isArray(d?.files)) return { files: [], proof: [] };
    return {
      files: d.files.filter((f: { path?: unknown; content?: unknown }) => typeof f?.path === "string" && f.path.startsWith("docs/") && !f.path.includes("..") && typeof f.content === "string"),
      proof: Array.isArray(d.proof) ? d.proof.filter((x: { n?: unknown }) => Number.isInteger(x?.n) && (x.n as number) >= 1 && (x.n as number) <= 5) : [],
    };
  } catch {
    return { files: [], proof: [] };
  }
}

/** The documents of a saved build; none when they cannot be made (the download or push still works). */
export async function fetchDocuments(historyId: string, fetchImpl: typeof fetch = fetch): Promise<{ path: string; content: string }[]> {
  return (await documentsOf(historyId, fetchImpl)).files;
}

/** The proof screenshots (JPEG bytes) of the numbers given; one that cannot be loaded is left out. */
export async function fetchScreenshots(historyId: string, proof: { n: number }[], fetchImpl: typeof fetch = fetch): Promise<{ n: number; jpg: Uint8Array }[]> {
  const out: { n: number; jpg: Uint8Array }[] = [];
  for (const { n } of proof) {
    try {
      const res = await fetchImpl(`/api/history/${encodeURIComponent(historyId)}/proof/${n}`);
      const jpg = new Uint8Array(await res.arrayBuffer());
      if (res.ok && jpg[0] === 0xff && jpg[1] === 0xd8) out.push({ n, jpg });
    } catch {
      // left out
    }
  }
  return out;
}
