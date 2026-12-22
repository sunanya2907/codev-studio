// The studio's logo is the Build_Core bracket icon: in the home page header, as the browser tab icon (app/icon.png and
// app/favicon.ico) and as the iPhone home screen icon (app/apple-icon.png). Generated websites keep their own icons.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "..");
const exists = (f: string) => fs.existsSync(path.join(root, f));
const read = (f: string) => fs.readFileSync(path.join(root, f));

/** Width and height of a PNG, from its IHDR header. */
const pngSize = (f: string): number[] => {
  const b = read(f);
  expect(b.subarray(1, 4).toString("ascii"), `${f} is a PNG`).toBe("PNG");
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};

describe("studio logo: the Build_Core bracket icon", () => {
  it("has the icon files: the SVG for the header, the tab icon, the iPhone icon and the favicon", () => {
    for (const f of ["public/build-core-icon.svg", "app/icon.png", "app/apple-icon.png", "app/favicon.ico"]) expect(exists(f), f).toBe(true);
    expect(pngSize("app/icon.png")).toEqual([512, 512]);
    expect(pngSize("app/apple-icon.png")).toEqual([180, 180]);
    // a generated icon (app/icon.tsx, app/apple-icon.tsx) next to these files would clash with them
    for (const f of ["app/icon.tsx", "app/icon.ts", "app/apple-icon.tsx", "app/apple-icon.ts"]) expect(exists(f), f).toBe(false);
  });

  it("is a plain picture: no script, event handler or outside link in the SVG the studio serves", () => {
    const svg = read("public/build-core-icon.svg").toString("utf8");
    expect(svg).toMatch(/<svg\b/);
    expect(svg).not.toMatch(/<script|<foreignObject|\son[a-z]+\s*=|href\s*=|url\(/i);
  });

  it("shows the icon in the home page header, next to Build_Core, instead of the old lightning tile", () => {
    const landing = read("components/Landing.tsx").toString("utf8");
    expect(landing).toContain('src="/build-core-icon.svg"');
    const header = /<header\b[\s\S]*?<\/header>/.exec(landing)?.[0] ?? "";
    expect(header).toContain('src="/build-core-icon.svg"');
    expect(header).toContain("Build_Core");
    expect(header).not.toMatch(/<Zap\b/);
    expect(header).not.toMatch(/<span\b[^>]*>\s*<Image\b[^>]*build-core-icon/); // no tile behind the icon
  });
});
