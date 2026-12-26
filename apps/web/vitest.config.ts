import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    // Same workspace-source alias as vite.config.ts, so runtime imports from
    // `@sikto/ui` work without a prior library build.
    alias: {
      "@sikto/ui": path.resolve(rootDir, "../../packages/ui/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
