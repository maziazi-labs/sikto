import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 3000,
  },
  plugins: [
    tanstackStart(),
    // Node.js runtime preset: emits `.output/server/index.mjs` for Node hosts
    // (Vercel Node, Railway, Fly) without tying the app to a vendor runtime.
    nitro({ preset: "node-server" }),
    tailwindcss(),
    viteReact(),
  ],
});
