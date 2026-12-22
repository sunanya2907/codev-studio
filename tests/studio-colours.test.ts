// The studio's own look (app/ and components/): wine and rose gold. One brand colour ("brand", rose gold, tailwind.config.ts), one
// grey scale, green (emerald) only for success states, amber only for warnings, and readable text on every solid brand fill. Generated websites have their own themes (lib/design) and are not checked here.
import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { inr } from "@/lib/plans";
import config from "../tailwind.config";

const root = path.resolve(__dirname, "..");
const walk = (d: string): string[] =>
  fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const uiFiles = [...walk(path.join(root, "app")), ...walk(path.join(root, "components"))].filter((f) => /\.(tsx|ts)$/.test(f));
const rel = (f: string) => path.relative(root, f).split(path.sep).join("/");

// Files where amber means "warning" (alerts, save-this-now boxes, waiting states, severity labels).
const WARNING_FILES = new Set([
  "app/admin/page.tsx",
  "app/admin/costs/page.tsx",
  "app/admin/debug/page.tsx",
  "app/request/page.tsx",
  "app/benchmark/page.tsx",
  "app/tester/TesterClient.tsx",
  "app/orchestrate/EditorClient.tsx",
  "components/FlowView.tsx",
  "components/DeployDialog.tsx",
  "components/Landing.tsx",
  "components/BuildProgress.tsx",
  "components/admin/ui.tsx",
  "components/admin/AdminNav.tsx",
  "components/DomainSearch.tsx",
  "components/VoiceBuilder.tsx",
]);

const luminance = (hex: string) => {
  const c = [0, 2, 4].map((i) => parseInt(hex.slice(1 + i, 3 + i), 16) / 255).map((x) => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};
const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

describe("studio colours", () => {
  it("uses no second brand colour (violet, cyan, indigo, blue, sky, teal, fuchsia, pink, purple, lime)", () => {
    const hits = uiFiles.flatMap((f) =>
      fs
        .readFileSync(f, "utf8")
        .split("\n")
        .flatMap((l, i) => (/\b[a-z:-]*-(violet|purple|indigo|blue|sky|cyan|teal|fuchsia|pink|lime)-\d{2,3}\b/.test(l) ? [`${rel(f)}:${i + 1}`] : [])),
    );
    expect(hits).toEqual([]);
  });

  it("uses amber, yellow and orange only for warnings", () => {
    const files = uiFiles.filter((f) => /\b[a-z:-]*-(amber|yellow|orange)-\d{2,3}\b/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(files.filter((f) => !WARNING_FILES.has(f))).toEqual([]);
  });

  it("has an even background: no glowing orbs or dark corners on the home page, no coloured glow shadows", () => {
    const landing = fs.readFileSync(path.join(root, "components/Landing.tsx"), "utf8");
    expect(landing).not.toMatch(/bc-orb-|blur-\[1\d\dpx\]|className="bc-grid/);
    // no dark halos around the big cards of the home page and the pricing page
    for (const f of ["components/Landing.tsx", "app/pricing/page.tsx", "app/orchestrate/editor/PricingModal.tsx"]) {
      expect(fs.readFileSync(path.join(root, f), "utf8"), f).not.toMatch(/\bshadow-(xl|2xl)\b/);
    }
    // the hero as in the chosen sample: Georgia headline (normal weight), italic rose-gold word without a gradient, even background
    expect(landing).toMatch(/<h1 className="[^"]*\bfont-serif\b[^"]*\bfont-normal\b/);
    expect(landing).toContain('className="bc-word italic text-brand-400"');
    expect(landing).toContain("bg-[#120a0e]");
    expect((config.theme?.extend as { fontFamily?: { serif?: string[] } }).fontFamily?.serif?.[0]).toBe("Georgia");
    const glows = uiFiles.filter((f) => /\bshadow-(brand|emerald|lime)-\d+/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(glows).toEqual([]);
  });

  it("uses one grey scale (no neutral, gray or zinc next to slate)", () => {
    const hits = uiFiles.filter((f) => /\b(bg|text|border|from|to|via|ring|divide)-(neutral|gray|zinc)-\d{2,3}\b/.test(fs.readFileSync(f, "utf8"))).map(rel);
    expect(hits).toEqual([]);
  });

  it("never puts white text on a solid rose-gold fill, and always says the text colour there", () => {
    const hits: string[] = [];
    for (const f of uiFiles) {
      const src = fs.readFileSync(f, "utf8");
      for (const m of src.matchAll(/(["'`])((?:(?!\1)[^\\\n]|\\.)*)\1/g)) {
        const body = m[2];
        if (!/(^|\s)(bg|from)-brand-(300|400|500)(?![/\d])/.test(body)) continue;
        const white = /(^|\s)text-white(?![/\w-])/.test(body);
        // a button or badge on the fill must say its text colour (it would otherwise inherit the page's white)
        const unset = /\b(px-|py-|flex|inline)/.test(body) && !/(^|\s)text-(black|transparent|[a-z]+-\d{2,3})(?![\w-])/.test(body);
        if (white || unset) hits.push(`${rel(f)}: ${body.slice(0, 80)}`);
      }
    }
    expect(hits).toEqual([]);
    const brand = (config.theme?.extend?.colors as Record<string, Record<string, string>>).brand;
    expect(contrast(brand["950"], brand["500"])).toBeGreaterThanOrEqual(4.5); // text-brand-950 on bg-brand-500
    expect(contrast(brand["950"], brand["400"])).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", brand["700"])).toBeGreaterThanOrEqual(4.5); // white on the agent badges (brand-700)
    expect(contrast("#ffffff", brand["600"])).toBeGreaterThanOrEqual(3); // white agent icons (graphics: 3:1)
  });

  it("keeps secondary text at least as readable as before (wine-tinted slate)", () => {
    const slate = (config.theme?.extend?.colors as Record<string, Record<string, string>>).slate;
    for (const bg of [slate["950"], slate["900"], "#1a0e14"]) {
      expect(contrast(slate["400"], bg)).toBeGreaterThanOrEqual(7);
      expect(contrast(slate["500"], bg)).toBeGreaterThanOrEqual(4);
    }
  });

  it("shows no HTML entities as text on the home page", () => {
    const src = fs.readFileSync(path.join(root, "components/Landing.tsx"), "utf8");
    expect(src.match(/:\s*"[^"\n]*&amp;[^"\n]*"/g) ?? []).toEqual([]); // JSX text may use &amp;, a JS string must not
  });
});

describe("rupee prices", () => {
  it("shows whole rupees without decimals and otherwise always two decimals", () => {
    expect(inr(933030)).toBe("\u20B99,330.30");
    expect(inr(235614)).toBe("\u20B92,356.14");
    expect(inr(28274)).toBe("\u20B9282.74");
    expect(inr(235600)).toBe("\u20B92,356");
  });
});
