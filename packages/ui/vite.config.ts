import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Library build for `@sikto/ui`.
 *
 * The library is intentionally dependency-free at runtime: `react` and
 * `react-dom` stay external so a consumer (TanStack Start SSR, a static Vite
 * SPA, or a Tauri v2 static bundle) controls the React copy.
 */
export default defineConfig({
  plugins: [react()],
  build: {
    target: "es2022",
    sourcemap: true,
    lib: {
      entry: "src/index.ts",
      formats: ["es"],
      fileName: () => "index.js",
    },
    rollupOptions: {
      external: ["react", "react-dom", "react/jsx-runtime"],
      output: {
        globals: {
          react: "React",
          "react-dom": "ReactDOM",
        },
      },
    },
  },
});
