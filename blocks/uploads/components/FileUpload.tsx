"use client";
// Upload box for signed-in users: pick or drop a file, see the progress, remove it again. Written by Build_Core, not by the AI.
//   <FileUpload label="Upload your prescription" onUploaded={(f) => setForm({ ...form, fileId: f.id })} />
import { useRef, useState } from "react";

export type UploadedFile = { id: string; name: string; mime: string; size: number; url: string };

type Props = {
  label?: string;
  /** what the picker offers; the server checks the real type anyway */
  accept?: string;
  maxMb?: number;
  onUploaded?: (file: UploadedFile) => void;
  onRemoved?: (id: string) => void;
};

const size = (n: number) => (n < 1024 * 1024 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1024 / 1024).toFixed(1) + " MB");

function send(file: File, onProgress: (pct: number) => void): Promise<{ ok: boolean; data: any }> {
  return new Promise((resolve) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/files");
    xhr.withCredentials = true;
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress(Math.round((e.loaded / e.total) * 100));
    xhr.onload = () => {
      let data: any = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {
        /* not JSON */
      }
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, data });
    };
    xhr.onerror = () => resolve({ ok: false, data: { error: "Network error. Please try again." } });
    const fd = new FormData();
    fd.append("file", file);
    xhr.send(fd);
  });
}

export default function FileUpload({ label = "Upload a file", accept = ".png,.jpg,.jpeg,.gif,.webp,.pdf,.docx,.xlsx,.pptx,.txt,.csv", maxMb = 5, onUploaded, onRemoved }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<UploadedFile[]>([]);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [over, setOver] = useState(false);

  const upload = async (file: File | undefined) => {
    if (!file || progress !== null) return;
    setError("");
    if (file.size > maxMb * 1024 * 1024) return setError("The file is too large (" + maxMb + " MB at most).");
    setProgress(0);
    const r = await send(file, setProgress);
    setProgress(null);
    if (input.current) input.current.value = "";
    if (!r.ok || !r.data?.file) return setError(String(r.data?.error || "The file could not be uploaded."));
    setFiles((f) => [r.data.file, ...f]);
    onUploaded?.(r.data.file);
  };

  const remove = async (id: string) => {
    try {
      const r = await fetch("/api/files/" + encodeURIComponent(id), { method: "DELETE", credentials: "include" });
      if (!r.ok) return setError("The file could not be removed.");
      setFiles((f) => f.filter((x) => x.id !== id));
      onRemoved?.(id);
    } catch {
      setError("The file could not be removed.");
    }
  };

  return (
    <div className="space-y-2">
      <label className="block text-sm font-medium">{label}</label>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          void upload(e.dataTransfer.files?.[0]);
        }}
        className={"flex flex-col items-center gap-2 rounded-xl border-2 border-dashed p-5 text-center " + (over ? "border-blue-500 bg-blue-50" : "border-gray-300")}
      >
        <p className="text-sm text-gray-600">Drag a file here, or</p>
        <button type="button" onClick={() => input.current?.click()} disabled={progress !== null} className="min-h-11 rounded-lg border px-4 py-2 text-base font-medium disabled:opacity-60">
          {progress !== null ? "Uploading… " + progress + "%" : "Choose a file"}
        </button>
        <p className="text-xs text-gray-500">Up to {maxMb} MB. PDF, Word, Excel, PowerPoint, images, TXT or CSV.</p>
        <input ref={input} type="file" accept={accept} className="sr-only" aria-label="Choose a file to upload" tabIndex={-1} onChange={(e) => void upload(e.target.files?.[0])} />
      </div>
      {progress !== null && (
        <div className="h-2 w-full overflow-hidden rounded bg-gray-200" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
          <div className="h-full bg-blue-600 transition-all" style={{ width: progress + "%" }} />
        </div>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {files.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {files.map((f) => (
            <li key={f.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <a href={f.url} target="_blank" rel="noopener noreferrer" className="truncate text-blue-700 underline">
                {f.name}
              </a>
              <span className="shrink-0 text-gray-500">{size(f.size)}</span>
              <button type="button" onClick={() => remove(f.id)} className="shrink-0 rounded px-2 py-1 text-red-700 hover:bg-red-50">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
