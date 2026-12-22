import type { Config } from "tailwindcss";

const c = (name: string) => `rgb(var(--c-${name}) / <alpha-value>)`;
const v = (name: string) => Object.fromEntries(["50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950"].map((s) => [s, c(`${name}-${s}`)]));

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      // headlines: Georgia, as in the chosen sample (Windows and Mac have it; other devices use their own serif)
      fontFamily: {
        serif: ["Georgia", '"Times New Roman"', "serif"],
      },
      // Every studio colour comes from the active studio theme (lib/studio-themes.ts: CSS variables on <html>). Same class names in
      // every theme; the default theme is "Deeper wine". Generated websites have their own themes (lib/design) and are not affected.
      colors: {
        slate: v("slate"),
        brand: v("brand"),
        wine: { 400: c("wine-400"), 500: c("wine-500"), 900: c("wine-900") },
        emerald: v("emerald"),
        amber: v("amber"),
        red: v("red"),
        rose: v("rose"),
        white: c("white"),
        black: c("black"),
        side: c("side"),
        canvas: c("canvas"),
        panel: c("panel"),
        raised: c("raised"),
        hover: c("hover"),
        // text on wine (selected switches): light in every theme
        onwine: c("onwine"),
      },
    },
  },
  plugins: [],
};

export default config;