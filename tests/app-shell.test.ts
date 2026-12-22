// "Every website is also an app" (lib/app-shell.ts, lib/app-shell-sources.ts): what every generated project gets so it installs on
// Android and iPhone and can go to Google Play. The real install check (manifest served, PNG icons, Chrome's installability) runs in
// tests/scaffold-build.test.ts with SMOKE_BUILD=1.
import { describe, expect, it } from "vitest";
import ts from "typescript";
import { assembleProject, fixerProtectedPaths, scaffoldOwnedPaths } from "@/lib/project";
import { scaffoldFiles } from "@/lib/scaffold";
import { appBrand, initialsOf, isReservedAppPath, offlinePage, shortNameOf, withInstallPrompt } from "@/lib/app-shell";
import { THEMES, THEME_IDS } from "@/lib/design/themes";

const DB = `datasource db {\n  provider = "postgresql"\n  url = env("DATABASE_URL")\n}\n`;
const build = (frontend: string, spec = "# Chai Corner\n\nA tea shop.") => assembleProject({ spec, qa: "", flow: "", frontend, backend: "", database: DB });
const file = (p: ReturnType<typeof build>, path: string) => p.files.find((f) => f.path === path)?.content;

const APP_FILES = [
  "app/manifest.ts",
  "lib/app-brand.ts",
  "lib/app-icon.tsx",
  "app/pwa-icon/192/route.tsx",
  "app/pwa-icon/512/route.tsx",
  "app/pwa-icon/maskable/route.tsx",
  "app/apple-icon.tsx",
  "app/icon.tsx",
  "app/.well-known/assetlinks.json/route.ts",
  "components/PwaRegister.tsx",
  "public/sw.js",
  "public/offline.html",
  "MOBILE_APP.md",
];

describe("app files of every generated project", () => {
  it("are all in the scaffold, and the old SVG-only manifest is gone (it would clash with app/manifest.ts)", () => {
    const paths = scaffoldFiles("Chai Corner").map((f) => f.path);
    for (const p of APP_FILES) expect(paths).toContain(p);
    expect(paths).not.toContain("public/manifest.webmanifest");
    expect(paths).not.toContain("MOBILE_APK.md");
  });

  it("cannot be replaced by the AI or the Fixer", () => {
    const owned = scaffoldOwnedPaths("Chai Corner");
    const fixer = fixerProtectedPaths("Chai Corner");
    for (const p of APP_FILES) {
      expect(owned.has(p)).toBe(true);
      expect(fixer.has(p)).toBe(true);
    }
  });

  it("refuses AI files that would clash with them (another manifest, icon or service worker)", () => {
    const evil = ["public/manifest.json", "public/manifest.webmanifest", "app/manifest.json", "app/icon.png", "app/apple-icon.jpg", "public/sw.js", "app/pwa-icon/192/route.tsx", "app/.well-known/assetlinks.json/route.ts"];
    const p = build(evil.map((e) => `=== FILE: ${e} ===\nx\n`).join("\n") + "\n=== FILE: app/page.tsx ===\nexport default function P() { return null; }\n");
    for (const e of evil) expect(p.rejected).toContain(e);
    expect(file(p, "public/sw.js")).toContain("self.addEventListener");
    expect(file(p, "app/manifest.json")).toBeUndefined();
    expect(file(p, "app/icon.png")).toBeUndefined();
    for (const ok of ["app/page.tsx", "public/logo.png", "app/icons/page.tsx", "app/manifesto/page.tsx"]) expect(isReservedAppPath(ok)).toBe(false);
  });

  it("take the site's name and its theme's colours", () => {
    const p = build("=== FILE: app/theme.css ===\n/* bc-theme: saffron */\n");
    const brand = file(p, "lib/app-brand.ts")!;
    const t = THEMES.saffron.colors;
    const hex = (c: readonly number[]) => "#" + c.map((n) => n.toString(16).padStart(2, "0")).join("");
    expect(brand).toContain(`"name": "Chai Corner"`);
    expect(brand).toContain(`"initials": "CC"`);
    expect(brand).toContain(`"primary": "${hex(t.primary)}"`);
    expect(brand).toContain(`"background": "${hex(t.background)}"`);
    expect(file(p, "public/offline.html")).toContain(hex(t.primary));
    // no theme chosen: the scaffold's default (indigo)
    expect(file(build(""), "lib/app-brand.ts")).toContain(`"primary": "${hex(THEMES.indigo.colors.primary)}"`);
    // an unknown theme name is not trusted
    expect(file(build("=== FILE: app/theme.css ===\n/* bc-theme: hacker */\n"), "lib/app-brand.ts")).toContain(`"primary": "${hex(THEMES.indigo.colors.primary)}"`);
  });

  it("draw icon letters that stand out from the icon colour in every theme (3:1 for graphics)", () => {
    const lum = (c: readonly number[]) => {
      const [r, g, b] = c.map((v) => v / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    for (const id of THEME_IDS) {
      const { primary, primaryForeground } = THEMES[id].colors;
      const [a, b] = [lum(primary), lum(primaryForeground)].sort((x, y) => y - x);
      expect((a + 0.05) / (b + 0.05), id).toBeGreaterThanOrEqual(3);
    }
  });

  it("make initials and short names that phones can show", () => {
    expect(initialsOf("Chai Corner")).toBe("CC");
    expect(initialsOf("shopkart")).toBe("SH");
    expect(initialsOf("Café Délice")).toBe("CD");
    expect(initialsOf("Élan Studio")).toBe("ES"); // accents folded, not dropped
    expect(initialsOf("राम स्टोर")).toBe(""); // the icon font has only Latin letters: a plain mark instead of empty boxes
    expect(initialsOf("24x7 Pharmacy")).toBe("2P");
    expect(shortNameOf("Chai Corner")).toBe("Chai Corner");
    expect(shortNameOf("Sharma Brothers Hardware")).toBe("Sharma");
    expect(shortNameOf("Supercalifragilistic Shop").length).toBeLessThanOrEqual(12);
    expect(appBrand("", "indigo").name).toBe("My App");
  });

  it("escape the site name in the offline page", () => {
    const html = offlinePage(appBrand('<script>alert(1)</script> & "Co"', "indigo"));
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&lt;script&gt;");
  });
});

describe("the install prompt in the layout", () => {
  const AI_LAYOUT = `import "./globals.css";\nexport default function RootLayout({ children }: { children: React.ReactNode }) {\n  return (\n    <html lang="en">\n      <body className="min-h-dvh">{children}</body>\n    </html>\n  );\n}\n`;

  it("is added to a layout the AI wrote without it", () => {
    const p = build(`=== FILE: app/layout.tsx ===\n${AI_LAYOUT}`);
    const layout = file(p, "app/layout.tsx")!;
    expect(layout.startsWith('import PwaRegister from "@/components/PwaRegister";\n')).toBe(true);
    expect(layout).toMatch(/<PwaRegister \/>\n<\/body>/);
    expect(layout.match(/PwaRegister/g)).toHaveLength(3); // import, name, element
  });

  it("stays after a 'use client' line, and is never added twice", () => {
    const r = withInstallPrompt(`"use client";\n` + AI_LAYOUT);
    expect(r.added).toBe(true);
    expect(r.content.startsWith(`"use client";\nimport PwaRegister`)).toBe(true);
    expect(withInstallPrompt(r.content)).toEqual({ content: r.content, added: false });
    expect(withInstallPrompt("export default function L() { return null; }").added).toBe(false); // no </body>: left alone
  });

  it("is in the scaffold's own layout, with the status-bar colour", () => {
    const layout = file(build(""), "app/layout.tsx")!;
    expect(layout).toContain("<PwaRegister />");
    expect(layout).toContain("themeColor: APP_BRAND.background");
    expect(layout).not.toContain("manifest.webmanifest"); // app/manifest.ts adds the link by itself
  });

  it("is hidden on admin pages, inside the installed app and on computers, and remembers 'Not now'", () => {
    const src = file(build(""), "components/PwaRegister.tsx")!;
    expect(src).toContain('pathname.startsWith("/admin")');
    expect(src).toContain("(display-mode: standalone)");
    expect(src).toContain("(pointer: coarse)");
    expect(src).toMatch(/try \{\s*localStorage\.setItem/); // storage can be blocked: never crash
    expect(src).toContain("minHeight: 44"); // tap targets
  });
});

describe("Google Play link (/.well-known/assetlinks.json)", () => {
  const route = () => {
    const src = file(build(""), "app/.well-known/assetlinks.json/route.ts")!;
    const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    const mod: { exports: { GET?: () => Response } } = { exports: {} };
    new Function("module", "exports", js)(mod, mod.exports);
    return mod.exports.GET!;
  };
  const FP = Array.from({ length: 32 }, (_, i) => (i * 7).toString(16).padStart(2, "0")).join(":");

  it("is off (404) until the package name and a valid fingerprint are set", async () => {
    const GET = route();
    for (const [pkg, fp] of [["", ""], ["com.chai.app", ""], ["com.chai.app", "AB:CD"], ["not a package", FP], ["com", FP]]) {
      process.env.ANDROID_PACKAGE_NAME = pkg;
      process.env.ANDROID_SHA256_FINGERPRINTS = fp;
      expect(GET().status, `${pkg} / ${fp}`).toBe(404);
    }
  });

  it("proves the app and the site belong together once they are set", async () => {
    process.env.ANDROID_PACKAGE_NAME = "com.chaicorner.app";
    process.env.ANDROID_SHA256_FINGERPRINTS = `${FP.toLowerCase()}, junk`;
    const r = route()();
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual([
      { relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: "com.chaicorner.app", sha256_cert_fingerprints: [FP.toUpperCase()] } },
    ]);
    delete process.env.ANDROID_PACKAGE_NAME;
    delete process.env.ANDROID_SHA256_FINGERPRINTS;
  });
});
