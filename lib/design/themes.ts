// Colour themes of generated websites. Each theme is a set of CSS variables (RGB channels) that the Tailwind colours of every
// generated site point to (bg-primary, text-muted-foreground, border-border ...), so a whole site changes theme by one file.
// Every theme is checked for WCAG AA contrast in tests/design.test.ts. Pure module.
export type Rgb = readonly [number, number, number];
export type ThemeId = "indigo" | "ocean" | "saffron" | "forest" | "royal" | "rose" | "slate" | "midnight";

export type Theme = {
  id: ThemeId;
  label: string;
  dark: boolean;
  colors: {
    background: Rgb;
    foreground: Rgb;
    surface: Rgb; // cards, panels
    muted: Rgb; // subtle fills (table stripes, chips)
    mutedForeground: Rgb; // secondary text
    border: Rgb;
    primary: Rgb;
    primaryForeground: Rgb;
    accent: Rgb;
    accentForeground: Rgb;
    success: Rgb;
    danger: Rgb;
  };
  /** CSS font stacks: system fonts only (no download at build time, nothing blocked by the sandbox) */
  fontSans: string;
  fontHeading: string;
  radius: string;
};

const SANS = 'ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif';
const SERIF = 'ui-serif, Georgia, Cambria, "Times New Roman", "Noto Serif", serif';

const light = (primary: Rgb, accent: Rgb, extra: Partial<Theme["colors"]> = {}): Theme["colors"] => ({
  background: [255, 255, 255],
  foreground: [15, 23, 42],
  surface: [248, 250, 252],
  muted: [241, 245, 249],
  mutedForeground: [71, 85, 105],
  border: [226, 232, 240],
  primary,
  primaryForeground: [255, 255, 255],
  accent,
  accentForeground: [15, 23, 42],
  success: [21, 128, 61],
  danger: [185, 28, 28],
  ...extra,
});

export const THEMES: Record<ThemeId, Theme> = {
  indigo: { id: "indigo", label: "Indigo (software, startups)", dark: false, colors: light([67, 56, 202], [224, 231, 255]), fontSans: SANS, fontHeading: SANS, radius: "0.75rem" },
  ocean: { id: "ocean", label: "Ocean (health, clinics)", dark: false, colors: light([15, 118, 110], [204, 251, 241]), fontSans: SANS, fontHeading: SANS, radius: "0.75rem" },
  saffron: {
    id: "saffron",
    label: "Saffron (food, shops, festivals)",
    dark: false,
    colors: light([194, 65, 12], [255, 237, 213], { background: [255, 251, 245], surface: [255, 247, 237], muted: [254, 243, 226], border: [251, 222, 189], foreground: [41, 21, 9], mutedForeground: [113, 63, 18] }),
    fontSans: SANS,
    fontHeading: SERIF,
    radius: "1rem",
  },
  forest: { id: "forest", label: "Forest (organic, farms, nature)", dark: false, colors: light([21, 128, 61], [220, 252, 231], { success: [21, 128, 61] }), fontSans: SANS, fontHeading: SERIF, radius: "0.75rem" },
  royal: { id: "royal", label: "Royal blue (schools, colleges)", dark: false, colors: light([29, 78, 216], [219, 234, 254]), fontSans: SANS, fontHeading: SANS, radius: "0.5rem" },
  rose: { id: "rose", label: "Rose (beauty, fashion, weddings)", dark: false, colors: light([190, 18, 60], [255, 228, 230]), fontSans: SANS, fontHeading: SERIF, radius: "1rem" },
  slate: { id: "slate", label: "Slate (portfolios, agencies, law)", dark: false, colors: light([30, 41, 59], [226, 232, 240]), fontSans: SANS, fontHeading: SANS, radius: "0.375rem" },
  midnight: {
    id: "midnight",
    label: "Midnight (dark: gaming, events, nightlife)",
    dark: true,
    colors: {
      background: [9, 13, 22],
      foreground: [226, 232, 240],
      surface: [17, 24, 39],
      muted: [30, 41, 59],
      mutedForeground: [148, 163, 184],
      border: [51, 65, 85],
      primary: [129, 140, 248],
      primaryForeground: [15, 23, 42],
      accent: [49, 46, 129],
      accentForeground: [224, 231, 255],
      success: [74, 222, 128],
      danger: [248, 113, 113],
    },
    fontSans: SANS,
    fontHeading: SANS,
    radius: "0.75rem",
  },
};
export const THEME_IDS = Object.keys(THEMES) as ThemeId[];

// Which theme suits an idea: the first rule that matches wins (so "dark" beats the industry). Default: indigo.
const RULES: [RegExp, ThemeId][] = [
  [/\b(dark (?:theme|mode|design|look)|black theme|gaming|esports|night ?club|nightlife|crypto|hacker)\b/i, "midnight"],
  [/\b(clinic|hospital|doctor|dental|dentist|health|medical|pharmacy|physio\w*|therapy|wellness|diagnostic|lab tests?)\b/i, "ocean"],
  [/\b(school|college|university|academy|coaching|tuition|institute|course|courses|students?|teachers?|e-?learning)\b/i, "royal"],
  [/\b(salon|beauty|spa|bridal|wedding|fashion|boutique|jewel\w*|makeup|cosmetic\w*|florist|flowers?)\b/i, "rose"],
  [/\b(organic|farm|farmers?|agri\w*|plants?|nursery|garden\w*|eco|green|sustainab\w*|ayurved\w*|yoga)\b/i, "forest"],
  [/\b(restaurant|cafe|bakery|food|sweets?|mithai|catering|tiffin|kitchen|chai|tea|spices?|grocery|kirana|festival|handicraft\w*|handmade|saree\w*)\b/i, "saffron"],
  [/\b(portfolio|photograph\w*|agency|studio|architect\w*|law firm|lawyer|advocate|consult\w*|resume|cv)\b/i, "slate"],
];

export function pickTheme(idea: string): ThemeId {
  return RULES.find(([re]) => re.test(idea))?.[1] ?? "indigo";
}

// ---- WCAG contrast (https://www.w3.org/TR/WCAG21/#contrast-minimum) ----
const channel = (c: number) => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};
export const luminance = ([r, g, b]: Rgb) => 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
export function contrast(a: Rgb, b: Rgb): number {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
export const hex = ([r, g, b]: Rgb) => "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
