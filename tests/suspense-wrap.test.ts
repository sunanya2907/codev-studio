// Every site has /reset-password, which reads the link's token with useSearchParams(). Next.js 15 refuses to BUILD such a page
// unless the component that calls the hook is inside <Suspense> ("useSearchParams() should be wrapped in a suspense boundary").
// The Sunrise Bakery build of 23 Dec 2026 got stuck on exactly that: the AI put <Suspense> INSIDE the component that calls the hook.
// The platform now wraps such pages itself (lib/quality.ts wrapSearchParamsPage), after the agents AND after every Fixer answer.
// Checked by hand with a real Next.js 15.5.29 build: the pages below failed before the wrap and built after it.
import { describe, expect, it } from "vitest";
import { applyQualityFrontend, wrapSearchParamsPage } from "@/lib/quality";
import { applyFixes } from "@/lib/build/fixes";
import { parseFiles } from "@/lib/files";

const BAD_RESET = `"use client";
import { useState, Suspense } from "react";
import { useSearchParams } from "next/navigation";

export default function ResetPasswordPage() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [pw, setPw] = useState("");
  return (
    <Suspense fallback={<p>Loading...</p>}>
      <form><p>Token: {token}</p><input value={pw} onChange={(e) => setPw(e.target.value)} /></form>
    </Suspense>
  );
}
`;

describe("pages with useSearchParams() are wrapped in <Suspense>", () => {
  it("the page function stays, a new default export renders it inside <Suspense>", () => {
    const out = wrapSearchParamsPage(BAD_RESET);
    expect(out).toContain("\nfunction ResetPasswordPage() {");
    expect(out).toMatch(/export default function ResetPasswordPageWithSuspense\(\) \{\s*return \(\s*<Suspense fallback=\{null\}>\s*<ResetPasswordPage \/>\s*<\/Suspense>/);
    expect(out.match(/export default/g)).toHaveLength(1);
    expect(out.match(/import \{ Suspense \} from "react";/g)).toBeNull(); // Suspense was already imported: no second import
    expect(out.startsWith('"use client";')).toBe(true);
    expect(wrapSearchParamsPage(out)).toBe(out); // safe to run again
  });

  it("adds the import after 'use client'; 'export default Name' pages; props are passed through", () => {
    const named = wrapSearchParamsPage(`"use client";\nimport { useSearchParams } from "next/navigation";\nfunction SearchPage() {\n  return <p>{useSearchParams().get("q")}</p>;\n}\nexport default SearchPage;\n`);
    expect(named.split("\n").slice(0, 2)).toEqual(['"use client";', 'import { Suspense } from "react";']);
    expect(named).toContain("export default function SearchPageWithSuspense() {");
    expect(named).not.toContain("export default SearchPage;");
    const arrow = wrapSearchParamsPage(`"use client";\nimport { useSearchParams } from "next/navigation";\nconst Page = () => <p>{useSearchParams().get("q")}</p>;\nexport default Page;\n`);
    expect(arrow).toContain("export default function PageWithSuspense() {");
    const props = wrapSearchParamsPage(`"use client";\nimport { useSearchParams } from "next/navigation";\nexport default function Item({ params }: { params: Promise<{ id: string }> }) {\n  return <p>{useSearchParams().get("q")}</p>;\n}\n`);
    expect(props).toContain("export default function ItemWithSuspense(props: Parameters<typeof Item>[0]) {");
    expect(props).toContain("<Item {...props} />");
  });

  it("leaves pages alone that do not use the hook, async pages, and unusual shapes", () => {
    const plain = `"use client";\nexport default function About() { return <p>About</p>; }\n`;
    expect(wrapSearchParamsPage(plain)).toBe(plain);
    const asyncPage = `import { useSearchParams } from "next/navigation";\nexport default async function P() { return null; }\n`;
    expect(wrapSearchParamsPage(asyncPage)).toBe(asyncPage);
    const imported = `"use client";\nimport { useSearchParams } from "next/navigation";\nimport Other from "./other";\nexport default Other;\n`;
    expect(wrapSearchParamsPage(imported)).toBe(imported);
  });

  it("runs on the agents' pages (together with the AuthShell wrap) and on every page the Fixer returns", () => {
    const blob = `=== FILE: app/reset-password/page.tsx ===\n${BAD_RESET}\n=== FILE: components/Search.tsx ===\n"use client";\nimport { useSearchParams } from "next/navigation";\nexport default function Search() { return <p>{useSearchParams().get("q")}</p>; }\n`;
    const files = parseFiles(applyQualityFrontend(blob, false), "app/page.tsx");
    const reset = files.find((f) => f.path === "app/reset-password/page.tsx")!.content;
    expect(reset).toContain("<AuthShell>"); // the auth page wrap still happens
    expect(reset).toMatch(/export default function AuthPageWithShellWithSuspense\(\)/); // and <Suspense> goes around all of it
    expect(files.find((f) => f.path === "components/Search.tsx")!.content).not.toContain("WithSuspense"); // components are not pages
    const fixed = applyFixes({ frontend: "=== FILE: app/page.tsx ===\nexport default function H() { return null; }\n", backend: "", database: "" }, `=== FILE: app/reset-password/page.tsx ===\n${BAD_RESET}`);
    expect(fixed.applied).toEqual(["app/reset-password/page.tsx"]);
    expect(fixed.parts.frontend).toContain("export default function ResetPasswordPageWithSuspense()");
  });
});
