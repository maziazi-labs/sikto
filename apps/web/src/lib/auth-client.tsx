import {
  createContext,
  useContext,
  useMemo,
  type ReactNode,
} from "react";
import {
  AuthKitProvider,
  useAuth,
} from "@workos/authkit-tanstack-react-start/client";
import type { AuthBootstrapUserInfo } from "./auth-server";

export interface SiktoUser {
  id: string;
  email: string;
  firstName?: string | null;
  lastName?: string | null;
}

export interface SiktoAuthContextValue {
  workosConfigured: boolean;
  loading: boolean;
  user: SiktoUser | null;
  role: string | null;
  permissions: string[];
  signIn: (returnPathname?: string) => void;
  signOut: () => Promise<void>;
}

const fallbackAuth: SiktoAuthContextValue = {
  workosConfigured: false,
  loading: false,
  user: null,
  role: null,
  permissions: [],
  signIn: (returnPathname = "/") => {
    if (typeof window !== "undefined") {
      window.location.assign(
        `/api/auth/sign-in?returnPathname=${encodeURIComponent(returnPathname)}`,
      );
    }
  },
  signOut: async () => {},
};

const SiktoAuthContext = createContext<SiktoAuthContextValue>(fallbackAuth);

export function useSiktoAuth(): SiktoAuthContextValue {
  return useContext(SiktoAuthContext);
}

interface SiktoAuthProviderProps {
  workosConfigured: boolean;
  initialAuth: AuthBootstrapUserInfo | null;
  children: ReactNode;
}

/**
 * Wraps the app in WorkOS AuthKit when configured. Without WorkOS env the
 * provider supplies a signed-out fallback so Sandbox Mode renders safely in
 * CI and local development.
 */
export function SiktoAuthProvider({
  workosConfigured,
  initialAuth,
  children,
}: SiktoAuthProviderProps) {
  if (!workosConfigured) {
    return (
      <SiktoAuthContext.Provider value={fallbackAuth}>
        {children}
      </SiktoAuthContext.Provider>
    );
  }

  return (
    <AuthKitProvider initialAuth={initialAuth ?? { user: null }}>
      <WorkOSAuthBridge>{children}</WorkOSAuthBridge>
    </AuthKitProvider>
  );
}

function WorkOSAuthBridge({ children }: { children: ReactNode }) {
  const { user, role, permissions, loading, signOut } = useAuth();

  const value = useMemo<SiktoAuthContextValue>(
    () => ({
      workosConfigured: true,
      loading,
      user: user
        ? {
            id: user.id,
            email: user.email,
            firstName: user.firstName,
            lastName: user.lastName,
          }
        : null,
      role: role ?? null,
      permissions: permissions ?? [],
      signIn: (returnPathname = "/") => {
        window.location.assign(
          `/api/auth/sign-in?returnPathname=${encodeURIComponent(returnPathname)}`,
        );
      },
      signOut: async () => {
        await signOut({ returnTo: "/" });
      },
    }),
    [loading, permissions, role, signOut, user],
  );

  return (
    <SiktoAuthContext.Provider value={value}>
      {children}
    </SiktoAuthContext.Provider>
  );
}
