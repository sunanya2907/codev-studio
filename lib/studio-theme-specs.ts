// The studio's colour themes as a short spec each (lib/studio-themes.ts builds the full palettes from these; generated websites
// have their own themes in lib/design). The order is also the order in the theme chooser (profile menu, components/ThemeChooser.tsx).
export type ThemeSpec = {
  id: string; label: string; group: "Black and gold" | "Wine" | "Calm (easy on the eyes)" | "Colour" | "Dark";
  mode: "light" | "dark";
  side: [bg: string, text: string];          // editor sidebar
  canvas: string; ink: string; muted: string; line: string; // workspace page, text, muted text, lines
  button: [bg: string, text: string];        // main buttons
  select?: [bg: string, text: string];       // selected Website / App switch (default: button)
  pair?: string;                             // the same theme in the other mode, for the light / dark button
};

export const THEME_SPECS: ThemeSpec[] = [
  // Black and gold
  { id: "luxe", label: "Luxe", group: "Black and gold", mode: "dark", side: ["#050505", "#ffffff"], canvas: "#0e0e0e", ink: "#f5f5f5", muted: "#a3a3a3", line: "#262626", button: ["#f0c24b", "#0a0a0a"], pair: "luxe-light" },
  { id: "luxe-light", label: "Luxe light", group: "Black and gold", mode: "light", side: ["#0a0a0a", "#ffffff"], canvas: "#ffffff", ink: "#0f0f0f", muted: "#5a5a5a", line: "#e5e5e5", button: ["#0a0a0a", "#f0c24b"], pair: "luxe" },
  { id: "champagne", label: "Champagne", group: "Black and gold", mode: "dark", side: ["#141312", "#ede9e2"], canvas: "#1c1b19", ink: "#ede9e2", muted: "#a39e95", line: "#2f2c29", button: ["#cdb78f", "#1c1b19"], pair: "champagne-light" },
  { id: "champagne-light", label: "Champagne light", group: "Black and gold", mode: "light", side: ["#1a1918", "#f4f1ec"], canvas: "#ffffff", ink: "#1c1b19", muted: "#64615b", line: "#e7e3dc", button: ["#1a1918", "#dcc8a2"], pair: "champagne" },
  { id: "antique", label: "Antique gold", group: "Black and gold", mode: "dark", side: ["#110e0b", "#efe9df"], canvas: "#1a1612", ink: "#efe9df", muted: "#a69c8d", line: "#2d271f", button: ["#c19a5b", "#1a1409"], pair: "antique-light" },
  { id: "antique-light", label: "Antique gold light", group: "Black and gold", mode: "light", side: ["#16130f", "#f3eee6"], canvas: "#ffffff", ink: "#1b1712", muted: "#655c50", line: "#e8e1d6", button: ["#8c6a33", "#fff8ec"], pair: "antique" },
  { id: "classic-gold", label: "Classic gold", group: "Black and gold", mode: "dark", side: ["#0d0d0d", "#f5f2ea"], canvas: "#161616", ink: "#f2efe8", muted: "#a8a39a", line: "#2a2a2a", button: ["#d4af37", "#141005"], pair: "classic-gold-light" },
  { id: "classic-gold-light", label: "Classic gold light", group: "Black and gold", mode: "light", side: ["#121212", "#f5f2ea"], canvas: "#ffffff", ink: "#161616", muted: "#5e5e5e", line: "#e6e6e6", button: ["#121212", "#e8cd72"], pair: "classic-gold" },
  // Wine
  { id: "wine", label: "Wine and white", group: "Wine", mode: "light", side: ["#5e1530", "#ffffff"], canvas: "#ffffff", ink: "#2b1520", muted: "#6b5560", line: "#efe3e8", button: ["#7a1f3d", "#ffffff"], pair: "soft-wine" },
  { id: "soft-wine", label: "Soft wine", group: "Wine", mode: "dark", side: ["#efeaec", "#2e2729"], canvas: "#211e22", ink: "#e6e1e4", muted: "#a59da3", line: "#37323a", button: ["#ab4a6c", "#fbf3f6"], select: ["#e6e1e4", "#211e22"], pair: "wine" },
  { id: "white-wine", label: "White and wine", group: "Wine", mode: "light", side: ["#faf5f7", "#2b1520"], canvas: "#ffffff", ink: "#2b1520", muted: "#6b5560", line: "#efe3e8", button: ["#7a1f3d", "#ffffff"], pair: "dark-wine" },
  { id: "dark-wine", label: "Dark wine", group: "Wine", mode: "dark", side: ["#3a0d20", "#ffffff"], canvas: "#430f26", ink: "#ffffff", muted: "#e9ccd7", line: "#5a1631", button: ["#ffffff", "#5e1530"], pair: "white-wine" },
  { id: "wine-night", label: "Wine night", group: "Wine", mode: "dark", side: ["#5e1530", "#ffffff"], canvas: "#1e1419", ink: "#f7eef1", muted: "#c9b3bc", line: "#3a2830", button: ["#a3325a", "#ffffff"] },
  { id: "midnight-wine", label: "Midnight wine", group: "Wine", mode: "dark", side: ["#1a0b12", "#f7eef1"], canvas: "#22111a", ink: "#f7eef1", muted: "#c9b3bc", line: "#3a2030", button: ["#b03a63", "#ffffff"] },
  { id: "inverted", label: "Inverted", group: "Wine", mode: "dark", side: ["#ffffff", "#1f1a1d"], canvas: "#16141a", ink: "#f7f5f8", muted: "#a8a2ae", line: "#2e2a33", button: ["#7a1f3d", "#ffffff"], select: ["#ffffff", "#16141a"] },
  // Calm (soft light sidebar, soft dark workspace)
  { id: "sage", label: "Sage", group: "Calm (easy on the eyes)", mode: "dark", side: ["#e7ece9", "#26302b"], canvas: "#1d2320", ink: "#e1e8e4", muted: "#9aa8a0", line: "#303a35", button: ["#4f7d69", "#f0f6f2"], select: ["#e1e8e4", "#1d2320"], pair: "forest-light" },
  { id: "dusk-blue", label: "Dusk blue", group: "Calm (easy on the eyes)", mode: "dark", side: ["#e7ebf1", "#252c38"], canvas: "#1c212b", ink: "#e2e6ee", muted: "#9ba3b3", line: "#2f3644", button: ["#4a6a9e", "#f0f4fa"], select: ["#e2e6ee", "#1c212b"], pair: "navy-light" },
  { id: "lavender", label: "Lavender", group: "Calm (easy on the eyes)", mode: "dark", side: ["#eceaf2", "#2b2836"], canvas: "#201e29", ink: "#e5e3ee", muted: "#a29eb3", line: "#34313f", button: ["#6e5db5", "#f3f1fa"], select: ["#e5e3ee", "#201e29"], pair: "indigo-light" },
  { id: "calm-teal", label: "Calm teal", group: "Calm (easy on the eyes)", mode: "dark", side: ["#e5eded", "#243131"], canvas: "#1b2324", ink: "#e0e9e9", muted: "#98a9a9", line: "#2e3b3c", button: ["#3a7f7c", "#eef7f6"], select: ["#e0e9e9", "#1b2324"], pair: "teal-light" },
  { id: "mist-grey", label: "Mist grey", group: "Calm (easy on the eyes)", mode: "dark", side: ["#e9e9eb", "#29292d"], canvas: "#1f1f23", ink: "#e4e4e7", muted: "#a1a1a8", line: "#333338", button: ["#e4e4e7", "#1f1f23"] },
  { id: "graphite-blue-dark", label: "Graphite blue", group: "Calm (easy on the eyes)", mode: "dark", side: ["#e9e9eb", "#29292d"], canvas: "#1f1f23", ink: "#e4e4e7", muted: "#a1a1a8", line: "#333338", button: ["#3b6fc4", "#f2f5fb"], select: ["#e4e4e7", "#1f1f23"], pair: "graphite-blue-light" },
  // Colour (coloured sidebar, white workspace)
  { id: "navy-light", label: "Navy", group: "Colour", mode: "light", side: ["#1e3a5f", "#ffffff"], canvas: "#ffffff", ink: "#1b2433", muted: "#5b6678", line: "#e3e8ef", button: ["#1e3a5f", "#ffffff"], pair: "dusk-blue" },
  { id: "forest-light", label: "Forest green", group: "Colour", mode: "light", side: ["#1f4d3a", "#ffffff"], canvas: "#ffffff", ink: "#1a2620", muted: "#5a6b62", line: "#e2eae5", button: ["#1f4d3a", "#ffffff"], pair: "sage" },
  { id: "indigo-light", label: "Indigo", group: "Colour", mode: "light", side: ["#2e2a6b", "#ffffff"], canvas: "#ffffff", ink: "#1e1c33", muted: "#5e5c78", line: "#e6e4f2", button: ["#5b4bd1", "#ffffff"], pair: "lavender" },
  { id: "teal-light", label: "Teal", group: "Colour", mode: "light", side: ["#155e63", "#ffffff"], canvas: "#ffffff", ink: "#172728", muted: "#566a6b", line: "#e0ecec", button: ["#155e63", "#ffffff"], pair: "calm-teal" },
  { id: "graphite-blue-light", label: "Graphite and blue", group: "Colour", mode: "light", side: ["#26282e", "#ffffff"], canvas: "#ffffff", ink: "#1d1f24", muted: "#5f636b", line: "#e5e6e9", button: ["#2f6fdb", "#ffffff"], pair: "graphite-blue-dark" },
  // Dark
  { id: "graphite", label: "Graphite", group: "Dark", mode: "dark", side: ["#141416", "#f4f4f5"], canvas: "#1c1c1f", ink: "#f4f4f5", muted: "#a1a1aa", line: "#2e2e33", button: ["#a3325a", "#ffffff"] },
  { id: "midnight-navy", label: "Midnight navy", group: "Dark", mode: "dark", side: ["#0b1224", "#f1f5f9"], canvas: "#111a30", ink: "#f1f5f9", muted: "#9aa7c2", line: "#24304f", button: ["#f1f5f9", "#0b1224"] },
  { id: "logo-indigo", label: "Logo indigo", group: "Dark", mode: "dark", side: ["#07003a", "#ffffff"], canvas: "#0d0552", ink: "#ffffff", muted: "#b9b0e8", line: "#2a1c80", button: ["#02e4fe", "#07003a"], select: ["#9246fe", "#ffffff"] },
  { id: "logo-duo", label: "Logo duo", group: "Dark", mode: "dark", side: ["#070a1a", "#f1f5ff"], canvas: "#0b1026", ink: "#f1f5ff", muted: "#a3add6", line: "#1e2650", button: ["#8b5cf6", "#ffffff"], select: ["#22d3ee", "#062b33"] },
  { id: "forest-dark", label: "Forest", group: "Dark", mode: "dark", side: ["#0c1f18", "#f0fdf4"], canvas: "#11281f", ink: "#f0fdf4", muted: "#9fbfb0", line: "#23463a", button: ["#f0fdf4", "#0c1f18"] },
  { id: "code-dark", label: "Code dark", group: "Dark", mode: "dark", side: ["#010409", "#e6edf3"], canvas: "#0d1117", ink: "#e6edf3", muted: "#9198a1", line: "#30363d", button: ["#1f6feb", "#ffffff"] },
  { id: "ocean-teal", label: "Ocean teal", group: "Dark", mode: "dark", side: ["#061a1e", "#ecfeff"], canvas: "#0a2328", ink: "#ecfeff", muted: "#94b8bc", line: "#1c4a50", button: ["#2dd4bf", "#042f2e"] },
  { id: "aubergine", label: "Aubergine", group: "Dark", mode: "dark", side: ["#170b26", "#f5f0ff"], canvas: "#1f1033", ink: "#f5f0ff", muted: "#b8a9d6", line: "#3a2763", button: ["#8b5cf6", "#ffffff"] },
  { id: "nord", label: "Nord slate", group: "Dark", mode: "dark", side: ["#242933", "#eceff4"], canvas: "#2e3440", ink: "#eceff4", muted: "#b4bccb", line: "#434c5e", button: ["#88c0d0", "#1e2430"] },
  { id: "pure-black", label: "Pure black", group: "Dark", mode: "dark", side: ["#000000", "#ffffff"], canvas: "#0a0a0a", ink: "#ffffff", muted: "#a3a3a3", line: "#2a2a2a", button: ["#ffffff", "#000000"] },
  { id: "emerald-night", label: "Emerald night", group: "Dark", mode: "dark", side: ["#04140f", "#ecfdf5"], canvas: "#081d16", ink: "#ecfdf5", muted: "#9cc2b3", line: "#17402f", button: ["#10b981", "#022c22"] },
  { id: "royal-indigo", label: "Royal indigo", group: "Dark", mode: "dark", side: ["#0f0d2e", "#eef2ff"], canvas: "#15133d", ink: "#eef2ff", muted: "#a9abdb", line: "#2f2c78", button: ["#6366f1", "#ffffff"] },
  { id: "ruby-charcoal", label: "Ruby charcoal", group: "Dark", mode: "dark", side: ["#121214", "#fafafa"], canvas: "#19191c", ink: "#fafafa", muted: "#a1a1aa", line: "#303036", button: ["#e11d48", "#ffffff"] },
  { id: "steel-cyan", label: "Steel cyan", group: "Dark", mode: "dark", side: ["#0e161c", "#f0f9ff"], canvas: "#141f27", ink: "#f0f9ff", muted: "#9fb3c2", line: "#2a3d4b", button: ["#22d3ee", "#083344"] },
  { id: "space-grey", label: "Space grey", group: "Dark", mode: "dark", side: ["#161617", "#f5f5f7"], canvas: "#1d1d1f", ink: "#f5f5f7", muted: "#a1a1a6", line: "#3a3a3c", button: ["#f5f5f7", "#1d1d1f"] },
  { id: "neon-terminal", label: "Neon terminal", group: "Dark", mode: "dark", side: ["#030603", "#d1fae5"], canvas: "#070d08", ink: "#d1fae5", muted: "#86b897", line: "#163a22", button: ["#4ade80", "#03130a"] },
  { id: "teal-coral", label: "Teal and coral", group: "Dark", mode: "dark", side: ["#0a1f22", "#f0fdfa"], canvas: "#0f2a2e", ink: "#f0fdfa", muted: "#99bdbf", line: "#1f4a4f", button: ["#fb7185", "#3b0712"] },
  { id: "mocha-mint", label: "Mocha and mint", group: "Dark", mode: "dark", side: ["#151211", "#f5f1ef"], canvas: "#1c1917", ink: "#f5f1ef", muted: "#b0a6a1", line: "#352e2b", button: ["#5eead4", "#042f2b"] },
];
export const DEFAULT_THEME_ID = "luxe";
