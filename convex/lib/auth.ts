/**
 * Dual-mode auth guard for Sikto Convex functions.
 *
 * Two operating modes share the same mutations:
 *
 *   - Sandbox Mode (`orgId === "demo-org"`): no login required, isolated per
 *     visitor `demoSessionId`. Visitors are stamped with
 *     `actorId: "sandbox:<id>"` and `actorRole: "sandbox_approver"`; a signed-in
 *     WorkOS identity is stamped with its subject and `approver`/`admin` role.
 *     It is simulator-only: live external SaaS calls are hard-blocked.
 *   - Workspace Mode (`orgId !== "demo-org"`): requires a WorkOS AuthKit
 *     identity from `ctx.auth.getUserIdentity()`. The tenant `orgId` comes
 *     from the `org_id` claim, or falls back to a personal workspace
 *     `user:<subject>` with the `admin` role. Only `approver`/`admin` roles
 *     may act, and `Force Apply` is restricted to `admin`.
 */

export const DEMO_ORG_ID = "demo-org";
export const SANDBOX_APPROVER_ROLE = "sandbox_approver";

export type ActorMode = "sandbox" | "workspace";
export type ActorRole = "approver" | "admin" | "sandbox_approver";

export interface AuthIdentityLike {
  readonly subject?: string;
  readonly tokenIdentifier?: string;
  readonly org_id?: unknown;
  readonly role?: unknown;
  readonly org_role?: unknown;
  readonly roles?: unknown;
}

export interface AuthContextLike {
  readonly auth: {
    getUserIdentity(): Promise<AuthIdentityLike | null>;
  };
}

export interface ResolveActorContextOptions {
  /** Requested tenant. `"demo-org"` selects Sandbox Mode. */
  readonly orgId?: string | null;
  /** Visitor-scoped sandbox session identifier. Required in Sandbox Mode. */
  readonly demoSessionId?: string | null;
  /** Set for admin-only operations such as `Force Apply`. */
  readonly requireAdmin?: boolean;
  /** Set when the caller is about to hit a live external SaaS connector. */
  readonly externalSaasCall?: boolean;
}

export interface ActorContext {
  readonly mode: ActorMode;
  readonly orgId: string;
  readonly actorId: string;
  readonly actorRole: ActorRole;
  readonly demoSessionId?: string;
  readonly subject?: string;
  /** False in Sandbox Mode: real SaaS connector calls must be refused. */
  readonly externalSaasAllowed: boolean;
}

export class AuthenticationRequiredError extends Error {
  constructor(message = "Authentication is required for workspace mode.") {
    super(message);
    this.name = "AuthenticationRequiredError";
  }
}

export class ForbiddenError extends Error {
  constructor(message = "You are not allowed to perform this action.") {
    super(message);
    this.name = "ForbiddenError";
  }
}

export class SandboxSessionRequiredError extends Error {
  constructor() {
    super("Sandbox Mode requires a non-empty demoSessionId.");
    this.name = "SandboxSessionRequiredError";
  }
}

export class SandboxExternalSaasBlockedError extends Error {
  constructor() {
    super(
      "Sandbox Mode is simulator-only: live external SaaS connector calls are blocked.",
    );
    this.name = "SandboxExternalSaasBlockedError";
  }
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function readRoleClaim(identity: AuthIdentityLike): string | undefined {
  const claims = identity as Record<string, unknown>;
  for (const key of ["role", "org_role", "workspace_role"]) {
    const role = nonEmptyString(claims[key]);
    if (role) return role.toLowerCase();
  }
  if (Array.isArray(identity.roles)) {
    const roles = identity.roles
      .map((role) => nonEmptyString(role)?.toLowerCase())
      .filter((role): role is string => role !== undefined);
    if (roles.includes("admin")) return "admin";
    if (roles.includes("approver")) return "approver";
    if (roles.length > 0) return roles[0];
  }
  return undefined;
}

function resolveWorkspaceRole(identity: AuthIdentityLike): "approver" | "admin" {
  const claim = readRoleClaim(identity);
  // WorkOS org members without an explicit role claim are approvers.
  if (claim === undefined || claim === "approver") return "approver";
  if (claim === "admin") return "admin";
  throw new ForbiddenError(
    `Role "${claim}" is not allowed; workspace actions require approver or admin.`,
  );
}

/**
 * Resolve and authorize the caller of a Convex query or mutation.
 */
export async function resolveActorContext(
  ctx: AuthContextLike,
  options: ResolveActorContextOptions = {},
): Promise<ActorContext> {
  const requestedOrgId = nonEmptyString(options.orgId);

  if (requestedOrgId === DEMO_ORG_ID) {
    const demoSessionId = nonEmptyString(options.demoSessionId);
    if (!demoSessionId) throw new SandboxSessionRequiredError();
    if (options.externalSaasCall) throw new SandboxExternalSaasBlockedError();

    const identity = await ctx.auth.getUserIdentity();
    const subject = nonEmptyString(identity?.subject);
    if (identity && subject) {
      return {
        mode: "sandbox",
        orgId: DEMO_ORG_ID,
        actorId: subject,
        actorRole: readRoleClaim(identity) === "admin" ? "admin" : "approver",
        demoSessionId,
        subject,
        externalSaasAllowed: false,
      };
    }

    return {
      mode: "sandbox",
      orgId: DEMO_ORG_ID,
      actorId: `sandbox:${demoSessionId}`,
      actorRole: SANDBOX_APPROVER_ROLE,
      demoSessionId,
      externalSaasAllowed: false,
    };
  }

  const identity = await ctx.auth.getUserIdentity();
  if (!identity) throw new AuthenticationRequiredError();

  const subject = nonEmptyString(identity.subject);
  const identityOrgId = nonEmptyString(identity.org_id);
  let orgId: string;
  let actorRole: "approver" | "admin";

  if (identityOrgId) {
    if (identityOrgId === DEMO_ORG_ID) {
      throw new ForbiddenError(
        `"${DEMO_ORG_ID}" is reserved for Sandbox Mode and cannot be claimed by a WorkOS identity.`,
      );
    }
    orgId = identityOrgId;
    actorRole = resolveWorkspaceRole(identity);
  } else {
    if (!subject) {
      throw new AuthenticationRequiredError(
        "Authenticated identity is missing both org_id and subject claims.",
      );
    }
    orgId = `user:${subject}`;
    actorRole = "admin";
  }

  if (requestedOrgId && requestedOrgId !== orgId) {
    throw new ForbiddenError(
      `Identity belongs to "${orgId}" and cannot access "${requestedOrgId}".`,
    );
  }
  if (options.requireAdmin && actorRole !== "admin") {
    throw new ForbiddenError("Force Apply requires the admin role.");
  }

  const actorId =
    subject ?? nonEmptyString(identity.tokenIdentifier) ?? `workspace:${orgId}`;

  return {
    mode: "workspace",
    orgId,
    actorId,
    actorRole,
    subject,
    externalSaasAllowed: true,
  };
}

/**
 * Hard block for live external SaaS connector calls coming from Sandbox Mode.
 */
export function assertExternalSaasAllowed(
  actor: ActorContext,
  externalSaasCall: boolean,
): void {
  if (externalSaasCall && !actor.externalSaasAllowed) {
    throw new SandboxExternalSaasBlockedError();
  }
}

/**
 * Enforce tenant isolation (workspace) and visitor isolation (sandbox).
 */
export function assertActorCanAccessChangeSet(
  actor: ActorContext,
  changeSet: { readonly orgId: string; readonly sessionId: string },
): void {
  if (actor.mode === "sandbox") {
    if (
      changeSet.orgId !== DEMO_ORG_ID ||
      changeSet.sessionId !== actor.demoSessionId
    ) {
      throw new ForbiddenError(
        "Sandbox change sets are isolated per demoSessionId.",
      );
    }
    return;
  }
  if (changeSet.orgId !== actor.orgId) {
    throw new ForbiddenError(
      `Change set belongs to "${changeSet.orgId}", not "${actor.orgId}".`,
    );
  }
}

/** Demo-only control mutations are restricted to the sandbox environment. */
export function assertSandboxDemoControl(
  actor: ActorContext,
  changeSet: { readonly targetEnvironment: string },
): void {
  if (actor.mode !== "sandbox") {
    throw new ForbiddenError("Demo controls are only available in Sandbox Mode.");
  }
  if (changeSet.targetEnvironment !== "sandbox") {
    throw new ForbiddenError(
      "Demo controls are only available for the sandbox environment.",
    );
  }
}
