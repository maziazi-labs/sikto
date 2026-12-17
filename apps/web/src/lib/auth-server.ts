import { createServerFn } from "@tanstack/react-start";
import {
  getAuthKitContextOrNull,
  type Impersonator,
  type User,
} from "@workos/authkit-tanstack-react-start";
import { isWorkOSConfigured } from "./env";
import {
  canResolveConflict,
  isConflictResolution,
  type ConflictResolution,
} from "./rbac";

export interface AuthBootstrapUserInfo {
  user: User;
  sessionId: string;
  organizationId?: string;
  role?: string;
  roles?: string[];
  permissions?: string[];
  entitlements?: string[];
  featureFlags?: string[];
  impersonator?: Impersonator;
}

export interface AuthBootstrap {
  workosConfigured: boolean;
  initialAuth: AuthBootstrapUserInfo | null;
}

function readSession() {
  if (!isWorkOSConfigured()) {
    return null;
  }
  const context = getAuthKitContextOrNull();
  if (!context) {
    return null;
  }
  return context.auth();
}

export const fetchAuthBootstrap = createServerFn({ method: "GET" }).handler(
  async (): Promise<AuthBootstrap> => {
    const workosConfigured = isWorkOSConfigured();
    const auth = readSession();
    if (!auth || !auth.user) {
      return { workosConfigured, initialAuth: null };
    }
    return {
      workosConfigured,
      initialAuth: {
        user: auth.user,
        sessionId: auth.sessionId,
        organizationId: auth.organizationId,
        role: auth.role ?? auth.claims?.role,
        roles: auth.roles ?? auth.claims?.roles,
        permissions: auth.permissions ?? auth.claims?.permissions,
        entitlements: auth.entitlements ?? auth.claims?.entitlements,
        featureFlags: auth.featureFlags ?? auth.claims?.feature_flags,
        impersonator: auth.impersonator,
      },
    };
  },
);

/**
 * Returns the current WorkOS JWT access token for `ConvexProviderWithAuth`.
 * The token is a signed RS256 JWT verified by `convex/auth.config.ts`.
 */
export const fetchConvexAccessToken = createServerFn({ method: "GET" }).handler(
  async (): Promise<string | null> => {
    const auth = readSession();
    return auth?.user ? auth.accessToken : null;
  },
);

export interface ResolveConflictInput {
  resolution: ConflictResolution;
  changeSetId?: string;
  stepKey?: string;
}

export type ResolveConflictResult =
  | { ok: true; resolution: ConflictResolution }
  | { ok: false; error: string };

/**
 * Server-side RBAC merge guard: `FORCE_APPLY` is rejected unless the
 * WorkOS session carries the workspace `admin` role.
 */
export const resolveConflict = createServerFn({ method: "POST" })
  .validator((data: ResolveConflictInput) => {
    if (!isConflictResolution(data?.resolution)) {
      throw new Error(
        `Unsupported conflict resolution: ${String(data?.resolution)}`,
      );
    }
    return data;
  })
  .handler(async ({ data }): Promise<ResolveConflictResult> => {
    if (data.resolution !== "FORCE_APPLY") {
      return { ok: true, resolution: data.resolution };
    }
    if (!isWorkOSConfigured()) {
      return { ok: false, error: "WorkOS AuthKit is not configured; use Sandbox Mode." };
    }
    const auth = readSession();
    if (!auth || !auth.user) {
      return { ok: false, error: "Sign in to Workspace Mode before forcing a merge." };
    }
    const role = auth.role ?? auth.claims?.role;
    if (!canResolveConflict(role, data.resolution)) {
      return { ok: false, error: "Force Apply requires the workspace admin role." };
    }
    return { ok: true, resolution: data.resolution };
  });
