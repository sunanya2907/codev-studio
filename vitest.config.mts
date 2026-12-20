import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Unit + integration tests of the studio. `@/` works like in the app; "server-only" is stubbed because it throws
// outside of a Next.js server build.
const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@\//, replacement: root },
      { find: "server-only", replacement: root + "tests/stubs/server-only.ts" },
    ],
  },
  // React's automatic JSX runtime, like Next.js: the generated sites' components (tests/blocks-run.test.ts, tests/design.test.ts) do not import React
  esbuild: { jsx: "automatic" },
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 20_000,
  },
});
