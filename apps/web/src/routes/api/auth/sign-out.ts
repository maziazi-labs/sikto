import { createFileRoute } from "@tanstack/react-router";
import {
  getAuthkit,
  getAuthKitContextOrNull,
} from "@workos/authkit-tanstack-react-start";
import { isWorkOSConfigured } from "../../../lib/env";

async function handleSignOut(request: Request): Promise<Response> {
  if (!isWorkOSConfigured()) {
    return new Response(null, {
      status: 307,
      headers: { Location: "/?auth=unconfigured" },
    });
  }
  const context = getAuthKitContextOrNull();
  const auth = context?.auth();
  if (!auth || !auth.user) {
    return new Response(null, {
      status: 303,
      headers: { Location: "/" },
    });
  }
  const returnTo = new URL(request.url).searchParams.get("returnTo") ?? "/";
  const authkit = await getAuthkit();
  const { logoutUrl, headers } = await authkit.signOut(auth.sessionId, {
    returnTo,
  });
  const responseHeaders = new Headers({ Location: logoutUrl });
  for (const [key, value] of Object.entries(headers ?? {})) {
    if (Array.isArray(value)) {
      for (const item of value) {
        responseHeaders.append(key, item);
      }
    } else {
      responseHeaders.set(key, value);
    }
  }
  return new Response(null, { status: 303, headers: responseHeaders });
}

export const Route = createFileRoute("/api/auth/sign-out")({
  server: {
    handlers: {
      GET: ({ request }: { request: Request }) => handleSignOut(request),
      POST: ({ request }: { request: Request }) => handleSignOut(request),
    },
  },
});
