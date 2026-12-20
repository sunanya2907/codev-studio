// What kind of file is this, really? Decided from the file's own bytes, never from its name or the browser's claim, so a
// program renamed to photo.png is refused. Written by Build_Core, not by the AI.
//   allowed: PNG, JPG, GIF, WEBP, PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), plain text (.txt) and CSV
//   refused: everything else, including SVG and HTML (they can carry scripts) and Office files with macros
export type FileKind = { mime: string; ext: string; inline: boolean };

const latin1 = (b: Uint8Array, from = 0, to = b.length) => {
  let s = "";
  const end = Math.min(to, b.length);
  for (let i = from; i < end; i++) s += String.fromCharCode(b[i]);
  return s;
};
const starts = (b: Uint8Array, sig: number[], at = 0) => b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);

export function sniffFile(bytes: Uint8Array, name = ""): FileKind | null {
  const b = bytes;
  if (b.length < 4) return null;
  if (starts(b, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { mime: "image/png", ext: "png", inline: true };
  if (starts(b, [0xff, 0xd8, 0xff])) return { mime: "image/jpeg", ext: "jpg", inline: true };
  if (starts(b, [0x47, 0x49, 0x46, 0x38])) return { mime: "image/gif", ext: "gif", inline: true };
  if (starts(b, [0x52, 0x49, 0x46, 0x46]) && starts(b, [0x57, 0x45, 0x42, 0x50], 8)) return { mime: "image/webp", ext: "webp", inline: true };
  if (starts(b, [0x25, 0x50, 0x44, 0x46, 0x2d])) return { mime: "application/pdf", ext: "pdf", inline: true };
  if (starts(b, [0x50, 0x4b, 0x03, 0x04])) {
    // Office files are ZIP archives; the names of their parts are stored as plain text inside the archive
    const text = latin1(b);
    if (!text.includes("[Content_Types].xml")) return null;
    if (/vbaProject\.bin/i.test(text)) return null; // macros
    if (text.includes("word/")) return { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx", inline: false };
    if (text.includes("xl/")) return { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx", inline: false };
    if (text.includes("ppt/")) return { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx", inline: false };
    return null;
  }
  const ext = (name.toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1];
  if (ext === "txt" || ext === "csv") {
    if (b.includes(0)) return null;
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(b);
    } catch {
      return null;
    }
    if (/<\s*(script|html|svg|iframe|object|embed)\b|<!doctype/i.test(text.slice(0, 4096))) return null; // a web page in disguise
    return ext === "csv" ? { mime: "text/csv", ext: "csv", inline: false } : { mime: "text/plain", ext: "txt", inline: false };
  }
  return null;
}

/** A file name that is safe to store and to send back: no folders, no control characters, the detected extension. */
export function safeFileName(name: string, ext: string): string {
  const base = String(name || "file").split(/[\\/]/).pop() || "file";
  const stem = base.replace(/\.[^.]*$/, "").replace(/[\u0000-\u001f\u007f"<>|:*?]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "file";
  return stem + "." + ext;
}

/** Content-Disposition with a plain fallback name and the exact UTF-8 name (RFC 6266 / 5987). */
export function contentDisposition(name: string, inline: boolean): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return (inline ? "inline" : "attachment") + '; filename="' + ascii + "\"; filename*=UTF-8''" + encodeURIComponent(name);
}
