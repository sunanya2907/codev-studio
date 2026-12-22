// Proof screenshots of a build that passed (Phase 4b): the sandbox's browser check photographs its main pages (sandbox/browser.mjs
// proofShots), the worker stores them in the Cloud Storage bucket (VERIFY_BUCKET, under proofs/<record id>/) and keeps only their
// names with the build. The studio reads them back for the owner (app/api/history/[id]/proof/[n]) to show in the documents and to
// put in the ZIP. A lifecycle rule on the bucket deletes them after 90 days (README "Proof screenshots").
import type { ProofShot } from "@/lib/build/verify-types";
import { createGcpAuth, parseServiceAccount, type GcpAuth } from "@/lib/sandbox/gcp";

export type ProofRef = { route: string; title: string; object: string; bytes: number };
export type ProofStore = { bucket: string; auth: GcpAuth; fetch?: typeof fetch };

export const PROOF_PREFIX = "proofs/";
export const MAX_PROOF_SHOTS = 5;
const MAX_JPEG_BYTES = 400_000;
const enc = encodeURIComponent;
const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const safeId = (id: string) => /^[A-Za-z0-9_-]{1,64}$/.test(id);

/** The bucket and service account the worker already uses for the sandbox; null when they are not set. */
export function proofStoreFromEnv(env: Record<string, string | undefined> = process.env): ProofStore | null {
  const bucket = env.VERIFY_BUCKET?.trim();
  const raw = env.GCP_SERVICE_ACCOUNT_JSON?.trim();
  if (!bucket || !raw) return null;
  try {
    return { bucket, auth: createGcpAuth(parseServiceAccount(raw)) };
  } catch {
    return null;
  }
}

/** The object name of screenshot `n` of record `id` (a build or a checked version). */
export const proofObject = (id: string, n: number) => `${PROOF_PREFIX}${id}/${n}.jpg`;

/**
 * Uploads the screenshots of record `id`; returns what to keep with it. Only real JPEGs of a sensible size, at most 5, routes and
 * titles shortened. A failed upload leaves that screenshot out: proof is a bonus and never fails a build.
 */
export async function storeProofShots(id: string, shots: ProofShot[] | undefined, store: ProofStore | null): Promise<ProofRef[]> {
  if (!store || !shots?.length || !safeId(id)) return [];
  const doFetch = store.fetch ?? fetch;
  const out: ProofRef[] = [];
  for (const s of shots.slice(0, MAX_PROOF_SHOTS)) {
    if (typeof s?.jpg !== "string" || typeof s.route !== "string") continue;
    const body = Buffer.from(s.jpg, "base64");
    if (!isJpeg(body) || body.length > MAX_JPEG_BYTES) continue;
    const object = proofObject(id, out.length + 1);
    try {
      const res = await doFetch(`https://storage.googleapis.com/upload/storage/v1/b/${enc(store.bucket)}/o?uploadType=media&name=${enc(object)}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${await store.auth.getToken()}`, "Content-Type": "image/jpeg" },
        body: new Uint8Array(body),
      });
      if (!res.ok) continue;
      out.push({ route: s.route.slice(0, 120), title: String(s.title ?? s.route).slice(0, 80), object, bytes: body.length });
    } catch {
      // leave it out
    }
  }
  return out;
}

/** proofs/<build or version id>/<n>.jpg, nothing else. */
export const PROOF_OBJECT = /^proofs\/[A-Za-z0-9_-]{1,64}\/[1-9]\.jpg$/;

/**
 * Screenshot bytes from the bucket, or why not. `ref` must come from the owner's own saved build (the caller checks that), and only
 * names of the proofs/<id>/<n>.jpg form are read: a changed record can never be used to read another file of the bucket.
 */
export async function readProofShot(ref: ProofRef | undefined, store: ProofStore | null): Promise<{ jpg: Uint8Array } | { status: number; error: string }> {
  if (!store) return { status: 503, error: "Screenshots are stored in Cloud Storage: set VERIFY_BUCKET and GCP_SERVICE_ACCOUNT_JSON on the studio too." };
  if (!ref || typeof ref.object !== "string" || !PROOF_OBJECT.test(ref.object)) return { status: 404, error: "Screenshot not found." };
  const res = await (store.fetch ?? fetch)(`https://storage.googleapis.com/storage/v1/b/${enc(store.bucket)}/o/${enc(ref.object)}?alt=media`, {
    headers: { Authorization: `Bearer ${await store.auth.getToken()}` },
  });
  if (res.status === 404) return { status: 404, error: "This screenshot was deleted (screenshots are kept for 90 days)." };
  if (!res.ok) return { status: 502, error: "Cloud Storage did not return the screenshot." };
  const jpg = new Uint8Array(await res.arrayBuffer());
  return isJpeg(Buffer.from(jpg)) ? { jpg } : { status: 502, error: "The stored file is not a screenshot." };
}

/** The proof screenshots stored for a record, or none (no store, no screenshots, or the upload failed). Never throws. */
export async function storedProof(store: ((recordId: string, shots: ProofShot[]) => Promise<ProofRef[]>) | undefined, recordId: string, shots: ProofShot[] | undefined): Promise<ProofRef[]> {
  if (!store || !shots?.length) return [];
  try {
    return await store(recordId, shots);
  } catch {
    return [];
  }
}
