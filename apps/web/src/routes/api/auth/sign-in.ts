import { createFileRoute } from "@tanstack/react-router";
import { getSignInUrl } from "@workos/authkit-tanstack-react-start";
import { isWorkOSConfigured } from "../../../lib/env";

export const Route = createFileRoute("/api/auth/sign-in")({
  server: {
    handlers: {
      GET: async ({ request }: { request: Request }) => {
        if (!isWorkOSConfigured()) {
          return Response.json(
            { error: "WorkOS AuthKit is not configured. Use Sandbox Mode." },
            { status: 503 },
          );
        }
        const returnPathname =
          new URL(request.url).searchParams.get("returnPathname") ??
          undefined;
        try {
          const url = await getSignInUrl(
            returnPathname ? { data: { returnPathname } } : undefined,
          );
          return new Response(null, {
            status: 307,
            headers: { Location: url },
          });
        } catch (error) {
          console.error("[sikto] WorkOS sign-in failed:", error);
          return Response.json(
            { error: "Could not start WorkOS sign-in" },
            { status: 500 },
          );
        }
      },
    },
  },
});
