import { describe, expect, it } from "vitest";

import {
  AuthenticationRequiredError,
  ForbiddenError,
  SandboxExternalSaasBlockedError,
  SandboxSessionRequiredError,
  assertActorCanAccessChangeSet,
  assertExternalSaasAllowed,
  assertSandboxDemoControl,
  resolveActorContext,
  type AuthContextLike,
  type AuthIdentityLike,
} from "../convex/lib/auth.js";

function ctxWith(identity: AuthIdentityLike | null): AuthContextLike {
  return {
    auth: {
      getUserIdentity: async () => identity,
    },
  };
}

describe("resolveActorContext — sandbox mode", () => {
  it("allows null identity and stamps sandbox actor fields", async () => {
    const actor = await resolveActorContext(ctxWith(null), {
      orgId: "demo-org",
      demoSessionId: "visitor-a",
    });
    expect(actor).toMatchObject({
      mode: "sandbox",
      orgId: "demo-org",
      actorId: "sandbox:visitor-a",
      actorRole: "sandbox_approver",
      demoSessionId: "visitor-a",
      externalSaasAllowed: false,
    });
  });

  it("requires a demoSessionId", async () => {
    await expect(
      resolveActorContext(ctxWith(null), { orgId: "demo-org" }),
    ).rejects.toBeInstanceOf(SandboxSessionRequiredError);
    await expect(
      resolveActorContext(ctxWith(null), {
        orgId: "demo-org",
        demoSessionId: "   ",
      }),
    ).rejects.toBeInstanceOf(SandboxSessionRequiredError);
  });

  it("hard-blocks live external SaaS calls", async () => {
    await expect(
      resolveActorContext(ctxWith(null), {
        orgId: "demo-org",
        demoSessionId: "visitor-a",
        externalSaasCall: true,
      }),
    ).rejects.toBeInstanceOf(SandboxExternalSaasBlockedError);

    const actor = await resolveActorContext(ctxWith(null), {
      orgId: "demo-org",
      demoSessionId: "visitor-a",
    });
    expect(() => assertExternalSaasAllowed(actor, true)).toThrow(
      SandboxExternalSaasBlockedError,
    );
    expect(() => assertExternalSaasAllowed(actor, false)).not.toThrow();
  });
});

describe("resolveActorContext — workspace mode", () => {
  it("requires an authenticated identity", async () => {
    await expect(
      resolveActorContext(ctxWith(null), { orgId: "org_1" }),
    ).rejects.toBeInstanceOf(AuthenticationRequiredError);
  });

  it("resolves orgId from identity.org_id and enforces approver/admin RBAC", async () => {
    const approver = await resolveActorContext(
      ctxWith({ subject: "user_1", org_id: "org_1", role: "approver" }),
      { orgId: "org_1" },
    );
    expect(approver).toMatchObject({
      mode: "workspace",
      orgId: "org_1",
      actorId: "user_1",
      actorRole: "approver",
      externalSaasAllowed: true,
    });

    const admin = await resolveActorContext(
      ctxWith({ subject: "user_2", org_id: "org_1", role: "admin" }),
      { orgId: "org_1", requireAdmin: true },
    );
    expect(admin.actorRole).toBe("admin");

    await expect(
      resolveActorContext(
        ctxWith({ subject: "user_1", org_id: "org_1", role: "approver" }),
        { orgId: "org_1", requireAdmin: true },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("falls back to a personal user:<subject> workspace with admin role", async () => {
    const actor = await resolveActorContext(
      ctxWith({ subject: "maya" }),
      { requireAdmin: true },
    );
    expect(actor).toMatchObject({
      mode: "workspace",
      orgId: "user:maya",
      actorId: "maya",
      actorRole: "admin",
    });
  });

  it("rejects cross-tenant org access", async () => {
    await expect(
      resolveActorContext(
        ctxWith({ subject: "user_1", org_id: "org_1", role: "approver" }),
        { orgId: "org_2" },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("rejects workspace roles outside approver/admin", async () => {
    await expect(
      resolveActorContext(
        ctxWith({ subject: "user_1", org_id: "org_1", role: "viewer" }),
        { orgId: "org_1" },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("does not let a WorkOS identity claim demo-org", async () => {
    await expect(
      resolveActorContext(
        ctxWith({ subject: "user_1", org_id: "demo-org" }),
        { orgId: "demo-org", demoSessionId: "visitor-a" },
      ),
    ).resolves.toMatchObject({ mode: "sandbox" });
  });
});

describe("change set isolation guards", () => {
  it("isolates sandbox change sets per demoSessionId", async () => {
    const actor = await resolveActorContext(ctxWith(null), {
      orgId: "demo-org",
      demoSessionId: "visitor-a",
    });
    expect(() =>
      assertActorCanAccessChangeSet(actor, {
        orgId: "demo-org",
        sessionId: "visitor-a",
      }),
    ).not.toThrow();
    expect(() =>
      assertActorCanAccessChangeSet(actor, {
        orgId: "demo-org",
        sessionId: "visitor-b",
      }),
    ).toThrow(ForbiddenError);
  });

  it("isolates workspace change sets per orgId", async () => {
    const actor = await resolveActorContext(
      ctxWith({ subject: "user_1", org_id: "org_1" }),
      { orgId: "org_1" },
    );
    expect(() =>
      assertActorCanAccessChangeSet(actor, {
        orgId: "org_1",
        sessionId: "sess_1",
      }),
    ).not.toThrow();
    expect(() =>
      assertActorCanAccessChangeSet(actor, {
        orgId: "org_2",
        sessionId: "sess_1",
      }),
    ).toThrow(ForbiddenError);
  });

  it("restricts demo controls to sandbox mode + sandbox environment", async () => {
    const sandbox = await resolveActorContext(ctxWith(null), {
      orgId: "demo-org",
      demoSessionId: "visitor-a",
    });
    expect(() =>
      assertSandboxDemoControl(sandbox, { targetEnvironment: "sandbox" }),
    ).not.toThrow();
    expect(() =>
      assertSandboxDemoControl(sandbox, { targetEnvironment: "production" }),
    ).toThrow(ForbiddenError);

    const workspace = await resolveActorContext(
      ctxWith({ subject: "user_1", org_id: "org_1" }),
      { orgId: "org_1" },
    );
    expect(() =>
      assertSandboxDemoControl(workspace, { targetEnvironment: "sandbox" }),
    ).toThrow(ForbiddenError);
  });
});
