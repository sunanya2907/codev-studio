import type { Config } from "tailwindcss";

const config: Config = {
  content: [
    "./app/**/*.{js,ts,jsx,tsx,mdx}",
    "./components/**/*.{js,ts,jsx,tsx,mdx}",
    "./pages/**/*.{js,ts,jsx,tsx,mdx}",
  ],
  theme: {
    extend: {
      colors: {
        // The studio's greys, with a slight green tint to match its emerald colours (one grey scale for the whole studio;
        // generated websites have their own themes in lib/design and are not affected).
        slate: {
          50: "#f5f8f7",
          100: "#eaf0ee",
          200: "#d5dfdb",
          300: "#b3c3bd",
          400: "#98aba3",
          500: "#6c8078",
          600: "#4a5a53",
          700: "#35433d",
          800: "#1f2a26",
          900: "#121b18",
          950: "#0a110e",
        },
      },
    },
  },
  plugins: [],
};

export default config;