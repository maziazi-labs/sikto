import { createFileRoute } from "@tanstack/react-router";
import { handleCallbackRoute } from "@workos/authkit-tanstack-react-start";
import { isWorkOSConfigured } from "../../../lib/env";

const callbackHandler = handleCallbackRoute({
  errorRedirectUrl: "/?auth=error",
});

export const Route = createFileRoute("/api/auth/callback")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        if (!isWorkOSConfigured()) {
          return new Response(null, {
            status: 307,
            headers: { Location: "/?auth=unconfigured" },
          });
        }
        return callbackHandler({ request });
      },
    },
  },
});
