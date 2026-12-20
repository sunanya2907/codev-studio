// The design system's file names and theme stylesheet, without the component sources, so the scaffold and lib/project.ts (which also
// run in the browser) can use them cheaply. The components themselves: blocks/design/ (lib/blocks/sources.ts), written by
// lib/design/index.ts. tests/design.test.ts checks this list against the sources.
import { THEME_IDS, type Theme } from "@/lib/design/themes";

export const DESIGN_COMPONENT_PATHS = [
  "components/ui/Alert.tsx",
  "components/ui/Badge.tsx",
  "components/ui/Button.tsx",
  "components/ui/Card.tsx",
  "components/ui/Field.tsx",
  "components/ui/Layout.tsx",
  "components/ui/Modal.tsx",
  "components/ui/SmartImage.tsx",
  "components/ui/States.tsx",
];
export const THEME_PATH = "app/theme.css";
export const IMAGES_PATH = "lib/site-images.ts";

/** Files the Fixer may not change (the AI chooses a theme by writing one line, see DESIGN_RULES). */
export function designProtectedPaths(): Set<string> {
  return new Set([...DESIGN_COMPONENT_PATHS, THEME_PATH, IMAGES_PATH]);
}

const varName = (k: string) => k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());

export function themeCss(theme: Theme): string {
  const vars = Object.entries(theme.colors).map(([k, [r, g, b]]) => `  --bc-${varName(k)}: ${r} ${g} ${b};`);
  return `/* bc-theme: ${theme.id} */
/* The colours, fonts and corners of this site (Build_Core design system, theme "${theme.label}").
   To use another theme, replace this file with the single line above naming one of: ${THEME_IDS.join(", ")}. */
:root {
${vars.join("\n")}
  --bc-font-sans: ${theme.fontSans};
  --bc-font-heading: ${theme.fontHeading};
  --bc-radius: ${theme.radius};
  color-scheme: ${theme.dark ? "dark" : "light"};
}
html,
body {
  background: rgb(var(--bc-background));
  color: rgb(var(--bc-foreground));
  font-family: var(--bc-font-sans);
}
h1,
h2,
h3 {
  font-family: var(--bc-font-heading);
}
:focus-visible {
  outline: 2px solid rgb(var(--bc-primary));
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  *,
  *::before,
  *::after {
    animation-duration: 0.01ms !important;
    animation-iteration-count: 1 !important;
    transition-duration: 0.01ms !important;
    scroll-behavior: auto !important;
  }
}
`;
}

