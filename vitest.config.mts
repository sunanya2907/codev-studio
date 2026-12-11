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
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    testTimeout: 20_000,
  },
});
