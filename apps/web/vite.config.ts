import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { sentryTanstackStart } from "@sentry/tanstackstart-react/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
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
    // Host: Cloudflare Workers. The shared org workflow
    // maziazi-labs/ci-templates/cd-frontend.yml@v1.6.0 deploys here and gives
    // same-repository pull requests a preview plus production a post-deploy
    // smoke test, so no separate Node host is needed. The plugin builds the SSR
    // environment for the Workers runtime and writes the deploy config that
    // `wrangler deploy` reads (apps/web/wrangler.jsonc), replacing the Nitro
    // `node-server` preset.
    cloudflare({ viteEnvironment: { name: "ssr" } }),
    tanstackStart(),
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
