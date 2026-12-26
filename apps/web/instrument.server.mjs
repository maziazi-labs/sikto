/**
 * Server-side Sentry bootstrap for TanStack Start.
 *
 * The `sentryTanstackStart` Vite plugin bundles this file into the Nitro
 * `node-server` output and runs it before the first request, so tracing starts
 * with the process. `SENTRY_DSN` stays optional: CI and keyless local demos
 * initialize the SDK as a no-op instead of failing the build.
 */
import * as Sentry from "@sentry/tanstackstart-react";
import { createSentryBeforeSend } from "./src/lib/sentry-scrub.ts";

Sentry.init({
  dsn: process.env.SENTRY_DSN,
  environment:
    process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV ?? "development",
  // Capture 100% of the demo traces; lower this in production.
  tracesSampleRate: 1.0,
  sendDefaultPii: false,
  // Strip any visitor-provided Hedra key and any Authorization header.
  beforeSend: createSentryBeforeSend(),
});
