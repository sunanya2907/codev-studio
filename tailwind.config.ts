import type { Config } from "tailwindcss";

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
      colors: {
        // The studio's look: wine and rose gold. "brand" is rose gold (buttons, links, highlights); green (emerald) stays for success
        // states only. Generated websites have their own themes in lib/design and are not affected.
        brand: {
          50: "#fbf4f0",
          100: "#f6e6de",
          200: "#eed3c6",
          300: "#e6c2b0",
          400: "#e2b8a3",
          500: "#d4a38a",
          600: "#b9846b",
          700: "#956552",
          800: "#6e4a3c",
          900: "#4a3128",
          950: "#2a140c",
        },
        // wine: the deep accent (featured plan borders, outline buttons)
        wine: {
          400: "#a8405e",
          500: "#8e2c48",
          900: "#4a2e3a",
        },
        // one grey scale for the whole studio, with a soft wine tint
        slate: {
          50: "#f9f5f6",
          100: "#f1e9ec",
          200: "#e1d2d7",
          300: "#c9b5bc",
          400: "#b8a4ab",
          500: "#917b83",
          600: "#66525a",
          700: "#4a3a41",
          800: "#31252b",
          900: "#22181d",
          950: "#170d12",
        },
      },
    },
  },
  plugins: [],
};

export default config;