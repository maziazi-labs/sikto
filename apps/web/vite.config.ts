import tailwindcss from "@tailwindcss/vite";
import { sentryTanstackStart } from "@sentry/tanstackstart-react/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const sentryOrg = process.env.SENTRY_ORG ?? process.env.VITE_SENTRY_ORG_SLUG;
const sentryProject = process.env.SENTRY_PROJECT ?? "sikto-web";
const sentryUploadsEnabled = Boolean(process.env.SENTRY_AUTH_TOKEN);

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@sikto/ui": path.resolve(rootDir, "../../packages/ui/src/index.ts"),
    },
  },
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
    // Sourcemap upload is gated on the auth token so CI builds without Sentry
    // secrets stay green; runtime error capture still works with SENTRY_DSN.
    sentryTanstackStart({
      ...(sentryOrg ? { org: sentryOrg } : {}),
      project: sentryProject,
      ...(sentryUploadsEnabled
        ? { authToken: process.env.SENTRY_AUTH_TOKEN }
        : { sourcemaps: { upload: false, injectDebugIds: false } }),
    }),
  ],
});
