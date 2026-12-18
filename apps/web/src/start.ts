import {
  sentryGlobalFunctionMiddleware,
  sentryGlobalRequestMiddleware,
} from "@sentry/tanstackstart-react";
import { createCsrfMiddleware, createStart } from "@tanstack/react-start";
import { authkitMiddleware } from "@workos/authkit-tanstack-react-start";
import { isWorkOSConfigured } from "./lib/env";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

// Sentry's Vite plugin auto-instruments middleware arrays, but only when the
// middleware is a stable variable rather than an inline function call.
const authkit = isWorkOSConfigured() ? authkitMiddleware() : null;

export const startInstance = createStart(() => ({
  requestMiddleware: [
    sentryGlobalRequestMiddleware,
    csrfMiddleware,
    // Skip AuthKit middleware when WorkOS env is absent so CI builds and
    // Sandbox Mode requests never fail on missing secrets.
    ...(authkit ? [authkit] : []),
  ],
  functionMiddleware: [sentryGlobalFunctionMiddleware],
}));
