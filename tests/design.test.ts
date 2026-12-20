// The design system of generated websites (lib/design): themes and their contrast, the files written into a project, the pictures,
// the agents' rules, the Live Preview, and the real components rendered with React.
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { BLOCK_SOURCES } from "@/lib/blocks/sources";
import { applyDesign, cleanImage, DESIGN_COMPONENT_PATHS, DESIGN_RULES, designFor, designIssues, designProtectedPaths, pickTheme, siteImagesSource, themeCss, themeOf, THEME_IDS, THEMES, withThemeImport, type SiteImage } from "@/lib/design";
import { contrast } from "@/lib/design/themes";
import { TAILWIND_THEME_EXTEND, TOKEN_VARS } from "@/lib/design/tailwind";
import { findImages, parseImageQueries } from "@/lib/design/images";
import { parseFiles } from "@/lib/files";
import { assembleProject, fixerProtectedPaths } from "@/lib/project";
import { scaffoldFiles } from "@/lib/scaffold";
import { qualityIssues } from "@/lib/quality";
import { frontendPrompt, customizePrompt } from "@/lib/agents";
import { buildPreviewHtml } from "@/lib/preview";
import { createHarness, type Harness } from "./blocks-harness";

const files = (blob: string) => parseFiles(blob, "app/page.tsx");
const get = (blob: string, p: string) => files(blob).find((f) => f.path === p)?.content;
const PAGE = "=== FILE: app/page.tsx ===\n\"use client\";\nexport default function Home() { return <main>Home</main>; }\n";
const LAYOUT = '=== FILE: app/layout.tsx ===\nimport "./globals.css";\nexport default function RootLayout({ children }: { children: React.ReactNode }) { return <html><body>{children}</body></html>; }\n';
const photo = (n: number, over: Partial<SiteImage> = {}): SiteImage => ({ src: `https://images.pexels.com/photos/${n}/p.jpeg`, alt: `Photo ${n}`, credit: { name: `P${n}`, url: `https://www.pexels.com/@p${n}`, source: "Pexels", sourceUrl: `https://www.pexels.com/photo/${n}/` }, ...over });

describe("themes", () => {
  it("every theme meets WCAG AA: text 7:1, secondary text, buttons, links and status colours 4.5:1", () => {
    for (const t of Object.values(THEMES)) {
      const c = t.colors;
      const pairs: [string, number, number][] = [
        ["text on background", contrast(c.foreground, c.background), 7],
        ["text on surface", contrast(c.foreground, c.surface), 7],
        ["secondary text on background", contrast(c.mutedForeground, c.background), 4.5],
        ["secondary text on surface", contrast(c.mutedForeground, c.surface), 4.5],
        ["button text on primary", contrast(c.primaryForeground, c.primary), 4.5],
        ["primary links on background", contrast(c.primary, c.background), 4.5],
        ["text on accent", contrast(c.accentForeground, c.accent), 4.5],
        ["errors on background", contrast(c.danger, c.background), 4.5],
        ["success on background", contrast(c.success, c.background), 4.5],
      ];
      for (const [what, ratio, min] of pairs) expect(ratio, `${t.id}: ${what} = ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(min);
    }
  });
  it("every colour the Tailwind config uses is set by every theme", () => {
    expect(Object.keys(TAILWIND_THEME_EXTEND.colors).length).toBe(TOKEN_VARS.length);
    for (const t of Object.values(THEMES)) for (const v of TOKEN_VARS) expect(themeCss(t), `${t.id} --bc-${v}`).toMatch(new RegExp(`--bc-${v}: \\d+ \\d+ \\d+;`));
  });
  it("the idea picks the theme; 'dark' beats the industry; the default is indigo", () => {
    const cases: [string, string][] = [
      ["A clinic where patients book appointments", "ocean"],
      ["Coaching institute for JEE students", "royal"],
      ["Bridal makeup and salon booking", "rose"],
      ["Organic farm selling vegetables", "forest"],
      ["Mithai shop in Jaipur", "saffron"],
      ["Portfolio for a wedding photographer", "rose"],
      ["Portfolio for an architect", "slate"],
      ["Esports tournament site", "midnight"],
      ["A clinic website with a dark theme", "midnight"],
      ["Project management tool for teams", "indigo"],
    ];
    for (const [idea, id] of cases) expect(pickTheme(idea), idea).toBe(id);
  });
});

describe("files written into the project", () => {
  it("the component list matches the sources under blocks/design", () => {
    expect([...DESIGN_COMPONENT_PATHS].sort()).toEqual(Object.keys(BLOCK_SOURCES.design).sort());
  });
  it("components, the chosen theme, the pictures and the theme import in the layout; idempotent", () => {
    const once = applyDesign(PAGE + "\n" + LAYOUT, { theme: "ocean", images: { hero: photo(1) } });
    for (const p of DESIGN_COMPONENT_PATHS) expect(get(once, p), p).toBe(BLOCK_SOURCES.design[p].trim());
    expect(themeOf(once)).toBe("ocean");
    expect(get(once, "lib/site-images.ts")).toContain("https://images.pexels.com/photos/1/p.jpeg");
    expect(get(once, "app/layout.tsx")).toMatch(/^import "\.\/globals\.css";\nimport "\.\/theme\.css";/);
    expect(applyDesign(once, { theme: "ocean" })).toBe(once);
  });
  it("the layout import goes in once, also without globals.css or after 'use client'", () => {
    expect(withThemeImport('import "./globals.css";\nimport "./theme.css";\nx')).toBe('import "./globals.css";\nimport "./theme.css";\nx');
    expect(withThemeImport("export default function L() {}")).toBe('import "./theme.css";\nexport default function L() {}');
    expect(withThemeImport('"use client";\nexport default 1;')).toBe('"use client";\nimport "./theme.css";\nexport default 1;');
  });
  it("later changes keep the pictures; a theme change recolours only the generated pictures; a theme the AI chose on request is kept", () => {
    const built = applyDesign(PAGE, { theme: "saffron", images: { hero: photo(7) } });
    const later = applyDesign(built, designFor(built, "anything"));
    expect(get(later, "lib/site-images.ts")).toContain("photos/7/");
    const asked = built.replace(/=== FILE: app\/theme\.css ===\n[\s\S]*?(?=\n=== FILE:|$)/, "=== FILE: app/theme.css ===\n/* bc-theme: forest */\n");
    const recoloured = applyDesign(asked, designFor(asked, "A mithai shop"));
    expect(themeOf(recoloured)).toBe("forest");
    expect(get(recoloured, "lib/site-images.ts")).toContain("photos/7/");
    expect(get(recoloured, "lib/site-images.ts")).toContain(JSON.stringify(["#15803d", "#dcfce7", "#f8fafc"]));
    const unknown = built.replace("/* bc-theme: saffron */", "/* bc-theme: neon */");
    expect(designFor(unknown, "A clinic").theme).toBe("ocean"); // not a theme: the idea decides
  });
  it("the scaffold: Tailwind uses the theme tokens, the layout loads the theme, a default theme exists; the build's theme replaces it", () => {
    const sc = scaffoldFiles("Shop");
    const tw = sc.find((f) => f.path === "tailwind.config.ts")!.content;
    expect(tw).toContain('"primary": "rgb(var(--bc-primary, 67 56 202) / <alpha-value>)"');
    expect(sc.find((f) => f.path === "app/layout.tsx")!.content).toContain('import "./theme.css";');
    expect(sc.find((f) => f.path === "app/globals.css")!.content).not.toMatch(/#0b0f19/);
    expect(themeOf("=== FILE: app/theme.css ===\n" + sc.find((f) => f.path === "app/theme.css")!.content)).toBe("indigo");
    const project = assembleProject({ spec: "# S\n", qa: "", frontend: applyDesign(PAGE, { theme: "rose" }), backend: "", database: "" });
    expect(project.rejected).toEqual([]);
    expect(project.files.find((f) => f.path === "app/theme.css")!.content).toContain("bc-theme: rose");
  });
  it("the Fixer may not change the design system; the quality checks do not inspect it", () => {
    const locked = fixerProtectedPaths();
    for (const p of [...DESIGN_COMPONENT_PATHS, "app/theme.css", "lib/site-images.ts"]) expect(locked.has(p), p).toBe(true);
    expect(designProtectedPaths().has("app/page.tsx")).toBe(false);
    const fe = applyDesign(PAGE, { theme: "indigo" });
    expect(qualityIssues(fe, "", false).frontend.filter((i) => designProtectedPaths().has(i.file))).toEqual([]);
  });
  it("pages full of fixed colours are reported for the repair pass; a few, or the design files themselves, are not", () => {
    const heavy = "=== FILE: app/about/page.tsx ===\n" + Array.from({ length: 9 }, (_, i) => `<p className="text-gray-${i + 1}00 bg-slate-900">x</p>`).join("\n");
    const light = "=== FILE: app/faq/page.tsx ===\n<p className='bg-primary text-gray-500'>x</p>";
    expect(designIssues(applyDesign(heavy + "\n" + light, { theme: "indigo" })).map((i) => i.file)).toEqual(["app/about/page.tsx"]);
  });
});

describe("pictures", () => {
  it("only stock photos from Pexels / Unsplash with complete credits get in", () => {
    expect(cleanImage(photo(1))).toMatchObject({ src: "https://images.pexels.com/photos/1/p.jpeg" });
    expect(cleanImage(photo(1, { src: "http://images.pexels.com/x.jpg" }))).toBeNull();
    expect(cleanImage(photo(1, { src: "https://evil.example/x.jpg" }))).toBeNull();
    expect(cleanImage(photo(1, { src: "javascript:alert(1)" }))).toBeNull();
    expect(cleanImage({ src: "https://images.unsplash.com/photo-1", alt: "x" })).toBeNull(); // no credit, no photo
    expect(cleanImage(photo(1, { credit: { name: "x", url: "https://evil.example", source: "Pexels", sourceUrl: "https://www.pexels.com/photo/1/" } }))).toBeNull();
  });
  it("the generated pictures file runs: photos where found, a picture in the theme's colours everywhere else, and odd text stays text", async () => {
    const tricky = photo(3, { alt: 'A "quoted" */ alt </script> with\nnewlines' });
    const src = siteImagesSource(THEMES.saffron, { hero: tricky, about: photo(4, { src: "https://evil.example/a.jpg" }) });
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const mod: { exports: Record<string, any> } = { exports: {} };
    new Function("module", "exports", js)(mod, mod.exports);
    const { siteImage } = mod.exports;
    expect(siteImage("hero")).toMatchObject({ src: tricky.src, alt: 'A "quoted" */ alt </script> with newlines' });
    const art = siteImage("about"); // the bad photo was dropped
    expect(art.alt).toBe("");
    expect(art.src).toMatch(/^data:image\/svg\+xml,/);
    expect(decodeURIComponent(art.src)).toContain("#c2410c"); // saffron's primary colour
    expect(siteImage("gallery3").src).not.toBe(siteImage("gallery4").src);
  });
  it("search words: the AI's answer is cleaned; without one, the theme's defaults", () => {
    expect(parseImageQueries('{"hero": "kaju katli <b>on</b> plate!!", "about": "", "contact": "shop front", "gallery": ["ladoo", 5, "jalebi"]}', "saffron")).toEqual({ hero: "kaju katli b on b plate", about: "chef cooking kitchen", contact: "shop front", gallery: ["ladoo", "jalebi"] });
    expect(parseImageQueries("sorry, I cannot", "ocean").hero).toBe("doctor clinic patient");
  });

  const stub = (handler: (url: string, init?: RequestInit) => unknown) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = (async (u: RequestInfo | URL, init?: RequestInit) => {
      const url = String(u);
      calls.push({ url, headers: (init?.headers ?? {}) as Record<string, string> });
      const body = handler(url, init);
      return body === undefined ? new Response("{}", { status: 500 }) : new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    return { calls, fetchFn };
  };
  const queries = { hero: "sweets", about: "chef", contact: "shop", gallery: ["ladoo", "jalebi", "barfi"] };

  it("Pexels: the key goes in the header (never into the site), every slot gets a different photo with its credit", async () => {
    let n = 0;
    const { calls, fetchFn } = stub(() => ({ photos: [1, 2, 3, 4].map(() => ++n).map((id) => ({ src: { landscape: `https://images.pexels.com/photos/${id}/a.jpeg` }, alt: `alt ${id}`, photographer: `Ph ${id}`, photographer_url: `https://www.pexels.com/@ph${id}`, url: `https://www.pexels.com/photo/${id}/` })) }));
    const key = ["pexels", "key", "for", "tests"].join("-");
    const out = await findImages(queries, { env: { PEXELS_API_KEY: key }, fetchFn });
    expect(Object.keys(out).sort()).toEqual(["about", "contact", "gallery1", "gallery2", "gallery3", "gallery4", "gallery5", "gallery6", "hero"]);
    expect(new Set(Object.values(out).map((i) => i!.src)).size).toBe(9);
    expect(out.hero).toMatchObject({ alt: "alt 1", credit: { name: "Ph 1", source: "Pexels" } });
    expect(calls.every((c) => c.headers.Authorization === key && c.url.startsWith("https://api.pexels.com/v1/search?"))).toBe(true);
    expect(new URL(calls[0].url).searchParams.get("query")).toBe("sweets");
    expect(JSON.stringify(out)).not.toContain(key);
  });
  it("Unsplash: Client-ID header, credit links with the referral tags, and the 'download' ping for each photo used", async () => {
    let n = 0;
    const { calls, fetchFn } = stub((url) => (url.includes("/download") ? {} : { results: [1, 2].map(() => ++n).map((id) => ({ urls: { regular: `https://images.unsplash.com/photo-${id}?w=1080` }, alt_description: `alt ${id}`, user: { name: `U ${id}`, links: { html: `https://unsplash.com/@u${id}` } }, links: { download_location: `https://api.unsplash.com/photos/${id}/download` } })) }));
    const out = await findImages(queries, { env: { UNSPLASH_ACCESS_KEY: "unsplash-test-key" }, fetchFn });
    expect(out.hero?.credit).toEqual({ name: "U 1", url: "https://unsplash.com/@u1?utm_source=build_core&utm_medium=referral", source: "Unsplash", sourceUrl: "https://unsplash.com/?utm_source=build_core&utm_medium=referral" });
    await new Promise((r) => setTimeout(r, 0));
    expect(calls.some((c) => c.url === "https://api.unsplash.com/photos/1/download" && c.headers.Authorization === "Client-ID unsplash-test-key")).toBe(true);
  });
  it("no key: no request at all; a library that fails or answers garbage: no photos, no error", async () => {
    const none = stub(() => ({}));
    expect(await findImages(queries, { env: {}, fetchFn: none.fetchFn })).toEqual({});
    expect(none.calls).toHaveLength(0);
    expect(await findImages(queries, { env: { PEXELS_API_KEY: "k" }, fetchFn: stub(() => undefined).fetchFn })).toEqual({});
    expect(await findImages(queries, { env: { PEXELS_API_KEY: "k" }, fetchFn: stub(() => ({ photos: [{ src: { landscape: "https://evil.example/x.jpg" } }] })).fetchFn })).toEqual({});
    const boom = (async () => {
      throw new Error("network down");
    }) as typeof fetch;
    expect(await findImages(queries, { env: { PEXELS_API_KEY: "k" }, fetchFn: boom })).toEqual({});
  });
});

describe("what the agents are told, and the Live Preview", () => {
  it("the frontend agent gets the design system and its theme; no more 'dark UI' for every site", () => {
    const p = frontendPrompt("CONTRACT", false, false, false, 0, { theme: "rose" });
    expect(p).toContain('This site uses the "rose" theme');
    expect(p).toContain('import Modal from "@/components/ui/Modal"');
    expect(p).toContain('<SmartImage slot="hero"');
    expect(p).not.toMatch(/dark UI with Tailwind/);
    expect(customizePrompt("frontend", { idea: "x", instruction: "y", currentCode: "z", theme: "forest" })).toContain('"forest" theme');
    expect(customizePrompt("backend", { idea: "x", instruction: "y", currentCode: "z", theme: "forest" })).not.toContain("DESIGN SYSTEM");
    expect(DESIGN_RULES("indigo")).toContain(THEME_IDS.join(", "));
  });
  it("the preview uses the same Tailwind tokens and the site's theme, and a style tag cannot be closed from the theme file", () => {
    const html = buildPreviewHtml(applyDesign(PAGE, { theme: "forest" }));
    expect(html).toContain("tailwind.config = { theme: { extend: ");
    expect(html).toContain("--bc-primary: 21 128 61;");
    const evil = buildPreviewHtml("=== FILE: app/theme.css ===\nbody{} </style><script>alert(1)</script>\n" + PAGE);
    expect(evil).not.toContain("</style><script>alert(1)");
  });
});

describe("the real components, rendered", () => {
  let h: Harness;
  beforeAll(() => {
    h = createHarness();
  });
  afterAll(() => h.cleanup());
  const render = async (path: string, name: string, props: Record<string, unknown>, children?: unknown) => {
    const mod = await h.import(path);
    return renderToStaticMarkup(createElement(name === "default" ? mod.default : mod[name], props, children as never));
  };
  it("Modal: a labelled dialog with an X close button the browser check recognises; nothing when closed", async () => {
    const open = await render("components/ui/Modal.tsx", "default", { open: true, onClose: () => {}, title: "Delete product?" }, "Sure?");
    expect(open).toMatch(/role="dialog"/);
    expect(open).toMatch(/aria-modal="true"/);
    expect(open).toMatch(/<button type="button" aria-label="Close" data-close="true"/);
    const titleId = /aria-labelledby="([^"]+)"/.exec(open)![1];
    expect(open).toContain(`id="${titleId}"`);
    expect(await render("components/ui/Modal.tsx", "default", { open: false, onClose: () => {}, title: "x" }, "y")).toBe("");
  });
  it("Field: the label points to the input, the error is announced and linked, the input is marked invalid", async () => {
    const { Input } = await h.import("components/ui/Field.tsx");
    const html = await render("components/ui/Field.tsx", "default", { label: "Email", error: "Enter your email", required: true }, createElement(Input, { type: "email" }));
    const id = /<label for="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`id="${id}"`);
    expect(html).toMatch(/aria-invalid="true"/);
    const err = /aria-describedby="([^"]+)"/.exec(html)![1];
    expect(html).toContain(`id="${err}" role="alert"`);
    expect(html).toMatch(/required=""/);
  });
  it("Button never submits a form by accident; a loading button is disabled and says so", async () => {
    expect(await render("components/ui/Button.tsx", "default", {}, "Save")).toMatch(/^<button type="button"/);
    const busy = await render("components/ui/Button.tsx", "default", { loading: true }, "Save");
    expect(busy).toMatch(/disabled=""/);
    expect(busy).toMatch(/aria-busy="true"/);
  });
  it("SmartImage: the owner's image wins (no credit), else the build's photo with its credit, else the generated picture; bad addresses are ignored", async () => {
    const own = await render("components/ui/SmartImage.tsx", "default", { slot: "hero", src: "https://cdn.shop.example/me.jpg", alt: "My shop" });
    expect(own).toContain('src="https://cdn.shop.example/me.jpg"');
    expect(own).not.toContain("Photo:");
    const stock = await render("components/ui/SmartImage.tsx", "default", { slot: "hero" });
    expect(stock).toContain("images.pexels.com/photos/1/");
    expect(stock).toMatch(/Photo:.*Asha.*Pexels/);
    expect(stock).toMatch(/rel="noopener noreferrer"/);
    const bad = await render("components/ui/SmartImage.tsx", "default", { slot: "gallery2", src: "javascript:alert(1)", alt: "Item" });
    expect(bad).toMatch(/src="data:image\/svg\+xml,/);
    expect(bad).toContain('alt="Item"');
  });
});
