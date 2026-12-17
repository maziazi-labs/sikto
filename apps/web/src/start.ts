import { createCsrfMiddleware, createStart } from "@tanstack/react-start";
import { authkitMiddleware } from "@workos/authkit-tanstack-react-start";
import { isWorkOSConfigured } from "./lib/env";

const csrfMiddleware = createCsrfMiddleware({
  filter: (ctx) => ctx.handlerType === "serverFn",
});

export const startInstance = createStart(() => ({
  requestMiddleware: [
    csrfMiddleware,
    // Skip AuthKit middleware when WorkOS env is absent so CI builds and
    // Sandbox Mode requests never fail on missing secrets.
    ...(isWorkOSConfigured() ? [authkitMiddleware()] : []),
  ],
}));
