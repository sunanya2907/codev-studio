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
  if (historyId) for (const d of await fetchDocuments(historyId, fetchImpl)) zip.file(d.path, d.content);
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

/** The documents of a saved build (GET /api/history/<id>/documents); none when they cannot be made (the download still works). */
export async function fetchDocuments(historyId: string, fetchImpl: typeof fetch = fetch): Promise<{ path: string; content: string }[]> {
  try {
    const res = await fetchImpl(`/api/history/${encodeURIComponent(historyId)}/documents`);
    const d = await res.json().catch(() => null);
    return res.ok && Array.isArray(d?.files) ? d.files.filter((f: { path?: unknown; content?: unknown }) => typeof f?.path === "string" && f.path.startsWith("docs/") && typeof f.content === "string") : [];
  } catch {
    return [];
  }
}
