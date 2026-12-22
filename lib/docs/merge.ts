// The project's files with its documents (docs/*) added; a document replaces a file of the same name. Kept apart from lib/docs so the
// editor can use it without loading the document builders.
export function withDocuments<T extends { path: string; content: string }>(files: T[], docs: { path: string; content: string }[]): T[] {
  const names = new Set(docs.map((d) => d.path));
  return [...files.filter((f) => !names.has(f.path)), ...(docs as T[])];
}
