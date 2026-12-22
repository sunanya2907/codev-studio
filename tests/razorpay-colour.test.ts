// The Razorpay payment window takes one colour for its header and buttons. It must be the studio's own main colour (wine-500 of
// the default theme in lib/studio-themes.ts), so a new studio look cannot leave the checkout in an old colour.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_STUDIO_THEME, STUDIO_THEMES } from "@/lib/studio-themes";

const source = readFileSync("lib/billing-client.ts", "utf8");

describe("Razorpay checkout colour (lib/billing-client.ts)", () => {
  it("is the main wine of the studio's default theme", () => {
    const colours = [...source.matchAll(/theme:\s*\{\s*color:\s*"(#[0-9a-fA-F]{6})"\s*\}/g)].map((m) => m[1].toLowerCase());
    expect(colours).toHaveLength(1);
    expect(colours[0]).toBe(STUDIO_THEMES[DEFAULT_STUDIO_THEME].wine[500].toLowerCase());
  });
});
