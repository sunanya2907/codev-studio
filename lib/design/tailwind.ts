// The Tailwind colours, fonts and corner radius of every generated website, pointing to the theme's CSS variables (app/theme.css).
// ONE definition, used by the generated tailwind.config.ts (lib/scaffold.ts) and by the Live Preview (lib/preview.ts), so the
// preview looks like the real site. The fallbacks (indigo) keep a project without app/theme.css readable. Pure module.
const TOKENS: [string, string, string][] = [
  ["background", "background", "255 255 255"],
  ["foreground", "foreground", "15 23 42"],
  ["surface", "surface", "248 250 252"],
  ["muted", "muted", "241 245 249"],
  ["muted-foreground", "muted-foreground", "71 85 105"],
  ["border", "border", "226 232 240"],
  ["primary", "primary", "67 56 202"],
  ["primary-foreground", "primary-foreground", "255 255 255"],
  ["accent", "accent", "224 231 255"],
  ["accent-foreground", "accent-foreground", "15 23 42"],
  ["success", "success", "21 128 61"],
  ["danger", "danger", "185 28 28"],
];
export const TOKEN_VARS = TOKENS.map(([, v]) => v);

export const TAILWIND_THEME_EXTEND = {
  colors: Object.fromEntries(TOKENS.map(([name, v, fallback]) => [name, `rgb(var(--bc-${v}, ${fallback}) / <alpha-value>)`])),
  fontFamily: {
    sans: ["var(--bc-font-sans)", "ui-sans-serif", "system-ui", "sans-serif"],
    heading: ["var(--bc-font-heading)", "ui-sans-serif", "system-ui", "sans-serif"],
  },
  borderRadius: { theme: "var(--bc-radius, 0.75rem)" },
};

/** The generated project's tailwind.config.ts. */
export const tailwindConfigSource = () => `import type { Config } from "tailwindcss";

// Colours, fonts and corners come from the theme in app/theme.css (Build_Core design system): use bg-primary, text-foreground,
// bg-surface, text-muted-foreground, border-border ... instead of fixed colours, and the whole site follows the theme.
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}"],
  theme: { extend: ${JSON.stringify(TAILWIND_THEME_EXTEND, null, 2).replace(/\n/g, "\n  ")} },
  plugins: [],
};
export default config;
`;
