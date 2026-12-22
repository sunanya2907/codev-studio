// The Razorpay payment window takes one colour for its header and buttons. It is the studio's own wine (wine-500 of "Wine and white"
// in lib/studio-themes.ts), a deep colour that light text reads on, and the two stay the same, so a change of the wine cannot leave
// the checkout in an old colour. The default theme (Luxe) is a light gold: Razorpay does not document how it colours text on a
// light colour, so the checkout keeps the wine until that has been tried in Razorpay's test mode.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { STUDIO_THEMES } from "@/lib/studio-themes";

const source = readFileSync("lib/billing-client.ts", "utf8");

describe("Razorpay checkout colour (lib/billing-client.ts)", () => {
  it("is the studio's wine (the main colour of Wine and white)", () => {
    const colours = [...source.matchAll(/theme:\s*\{\s*color:\s*"(#[0-9a-fA-F]{6})"\s*\}/g)].map((m) => m[1].toLowerCase());
    expect(colours).toHaveLength(1);
    expect(colours[0]).toBe(STUDIO_THEMES.wine.wine[500].toLowerCase());
    expect(colours[0]).toBe("#7a1f3d");
  });
});
