import { ConvexProviderWithAuth, ConvexReactClient } from "convex/react";
import { useMemo, type ReactNode } from "react";
import { fetchConvexAccessToken } from "./auth-server";
import { useSiktoAuth } from "./auth-client";

function useSiktoConvexAuth() {
  const { loading, user, workosConfigured } = useSiktoAuth();

  return useMemo(
    () => ({
      isLoading: loading,
      isAuthenticated: workosConfigured && user !== null,
      fetchAccessToken: async ({
        forceRefreshToken,
      }: {
        forceRefreshToken: boolean;
      }) => {
        if (!workosConfigured || !user) {
          return null;
        }
        // The AuthKit middleware refreshes the session on the server function
        // request, so the server-fetched token is always current enough.
        void forceRefreshToken;
        return fetchConvexAccessToken();
      },
    }),
    [loading, user, workosConfigured],
  );
}

/**
 * Connects Convex to the WorkOS session. When `VITE_CONVEX_URL` is absent
 * (CI, keyless local dev) the provider is skipped so the UI still renders in
 * Sandbox Mode.
 */
export function SiktoConvexProvider({ children }: { children: ReactNode }) {
  const address = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const client = useMemo(
    () => (address ? new ConvexReactClient(address) : null),
    [address],
  );

  if (!client) {
    return <>{children}</>;
  }

  return (
    <ConvexProviderWithAuth client={client} useAuth={useSiktoConvexAuth}>
      {children}
    </ConvexProviderWithAuth>
  );
}
