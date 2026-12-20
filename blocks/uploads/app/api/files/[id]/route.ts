import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { getCurrentUser } from "@/lib/session";
import { contentDisposition } from "@/lib/file-check";

// Download (GET) or delete (DELETE) one uploaded file. A private file exists only for its owner and administrators: anyone else
// gets 404, so they cannot even learn that it exists. Written by Build_Core, not by the AI.
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "application/pdf"]);

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return NextResponse.json({ error: "Not found." }, { status: 404 });
    const f = await (db as any).upload.findUnique({ where: { id } });
    if (!f) return NextResponse.json({ error: "Not found." }, { status: 404 });
    if (!f.public) {
      const user = await getCurrentUser(req);
      if (!user || (user.id !== f.ownerId && user.role !== "ADMIN")) return NextResponse.json({ error: "Not found." }, { status: 404 });
    }
    const body = new Uint8Array(f.data);
    return new Response(body, {
      headers: {
        "Content-Type": f.mime,
        "Content-Length": String(body.length),
        "Content-Disposition": contentDisposition(f.name, INLINE.has(f.mime)),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Cache-Control": f.public ? "public, max-age=300" : "private, no-store",
      },
    });
  } catch (e) {
    console.error("FILE DOWNLOAD ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}

export async function DELETE(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const user = await getCurrentUser(req);
    if (!user) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    const where = user.role === "ADMIN" ? { id } : { id, ownerId: user.id };
    const r = await (db as any).upload.deleteMany({ where });
    if (r.count !== 1) return NextResponse.json({ error: "Not found." }, { status: 404 });
    return NextResponse.json({ deleted: true });
  } catch (e) {
    console.error("FILE DELETE ERROR:", e);
    return NextResponse.json({ error: "Something went wrong" }, { status: 500 });
  }
}
