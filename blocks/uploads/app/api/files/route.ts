import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser, unauthorized } from "@/lib/session";
import { clientIp, rateLimit, tooMany } from "@/lib/security";
import { safeFileName, sniffFile } from "@/lib/file-check";

// Signed-in users upload files (documents, photos ...). The type is read from the file's own bytes, sizes and a per-user quota
// are capped, and only the owner (or an administrator) can download a private file. Written by Build_Core, not by the AI.
// Files are stored in the database, which is fine for small sites; for many or large files use S3 / Cloudinary instead.
const num = (v: string | undefined, d: number, max: number) => Math.min(max, Math.max(1, Number(v) || d));
const MAX_BYTES = () => num(process.env.UPLOAD_MAX_MB, 5, 7) * 1024 * 1024; // at most 7 MB: the middleware refuses upload requests over 8 MB
const MAX_FILES = () => num(process.env.UPLOAD_MAX_FILES_PER_USER, 100, 10000);
const MAX_TOTAL = () => num(process.env.UPLOAD_MAX_TOTAL_MB, 100, 10000) * 1024 * 1024;

const view = (f: { id: string; name: string; mime: string; size: number; public: boolean; createdAt: Date }) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, public: f.public, createdAt: f.createdAt, url: "/api/files/" + f.id });

export async function POST(req: Request) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return unauthorized();
    const rl = rateLimit("files:" + user.id + ":" + clientIp(req), 30, 10 * 60 * 1000);
    if (!rl.ok) return tooMany(rl.retryAfter);
    const declared = Number(req.headers.get("content-length") || 0);
    if (declared > MAX_BYTES() + 64 * 1024) return NextResponse.json({ error: "The file is too large (" + MAX_BYTES() / 1024 / 1024 + " MB at most)." }, { status: 413 });
    const form = await req.formData().catch(() => null);
    const file = form?.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "No file was sent." }, { status: 400 });
    if (file.size === 0) return NextResponse.json({ error: "The file is empty." }, { status: 400 });
    if (file.size > MAX_BYTES()) return NextResponse.json({ error: "The file is too large (" + MAX_BYTES() / 1024 / 1024 + " MB at most)." }, { status: 413 });
    const bytes = new Uint8Array(await file.arrayBuffer());
    const kind = sniffFile(bytes, file.name);
    if (!kind) return NextResponse.json({ error: "This type of file is not allowed. Use PNG, JPG, GIF, WEBP, PDF, Word, Excel, PowerPoint, TXT or CSV." }, { status: 415 });
    const [count, sum] = await Promise.all([
      (db as any).upload.count({ where: { ownerId: user.id } }),
      (db as any).upload.aggregate({ where: { ownerId: user.id }, _sum: { size: true } }),
    ]);
    if (count >= MAX_FILES() || Number(sum?._sum?.size ?? 0) + bytes.length > MAX_TOTAL()) {
      return NextResponse.json({ error: "Your storage is full. Delete some files first." }, { status: 409 });
    }
    const isPublic = form?.get("public") === "1" && user.role === "ADMIN"; // only administrators publish files (site images, brochures)
    const row = await (db as any).upload.create({
      data: { ownerId: user.id, name: safeFileName(file.name, kind.ext), mime: kind.mime, size: bytes.length, data: Buffer.from(bytes), public: isPublic },
      select: { id: true, name: true, mime: true, size: true, public: true, createdAt: true },
    });
    return NextResponse.json({ file: view(row) }, { status: 201 });
  } catch (e) {
    console.error("UPLOAD ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

export async function GET(req: Request) {
  try {
    const user = await getCurrentUser(req);
    if (!user) return unauthorized();
    const rows = await (db as any).upload.findMany({ where: { ownerId: user.id }, orderBy: { createdAt: "desc" }, take: 100, select: { id: true, name: true, mime: true, size: true, public: true, createdAt: true } });
    return NextResponse.json({ files: rows.map(view) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("FILES ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
