import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";

/**
 * Static SPA demo build.
 *
 * This is the proof that `@sikto/ui` bundles into a plain browser-only bundle:
 * no `@tanstack/react-start`, no `convex/react`, no `node:*` runtime import.
 */
export default defineConfig({
  root: fileURLToPath(new URL("./demo", import.meta.url)),
  base: "./",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: fileURLToPath(new URL("./build/demo", import.meta.url)),
    emptyOutDir: true,
    target: "es2022",
  },
});
