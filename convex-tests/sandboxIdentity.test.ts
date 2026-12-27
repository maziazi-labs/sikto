import { describe, expect, it } from "vitest";

import {
  ForbiddenError,
  assertActorCanAccessChangeSet,
  resolveActorContext,
  type AuthContextLike,
  type AuthIdentityLike,
} from "../convex/lib/auth.js";
import {
  SIGNING_KEY,
  approveAndLock,
  createDraft,
  finalizeDraftToOpen,
  row,
  stageDemoSteps,
  withScheduler,
} from "./harness.js";
import { createMockCtx } from "./mockConvex.js";

function ctxWith(identity: AuthIdentityLike | null): AuthContextLike {
  return {
    auth: {
      getUserIdentity: async () => identity,
    },
  };
}

const SANDBOX = { orgId: "demo-org", demoSessionId: "visitor-a" } as const;

describe("sandbox identity", () => {
  it("keeps the visitor stamp without an identity", async () => {
    const actor = await resolveActorContext(ctxWith(null), SANDBOX);
    expect(actor).toMatchObject({
      mode: "sandbox",
      orgId: "demo-org",
      actorId: "sandbox:visitor-a",
      actorRole: "sandbox_approver",
      demoSessionId: "visitor-a",
      externalSaasAllowed: false,
    });
  });

  it("stores the subject of an identity without an organization", async () => {
    const actor = await resolveActorContext(
      ctxWith({ subject: "user_01KDEMO7R2" }),
      SANDBOX,
    );
    expect(actor).toMatchObject({
      mode: "sandbox",
      orgId: "demo-org",
      actorId: "user_01KDEMO7R2",
      actorRole: "approver",
      demoSessionId: "visitor-a",
      subject: "user_01KDEMO7R2",
      externalSaasAllowed: false,
    });
  });

  it("gives an organization member the approver role", async () => {
    const actor = await resolveActorContext(
      ctxWith({
        subject: "user_member",
        org_id: "org_1",
        role: "member",
      }),
      SANDBOX,
    );
    expect(actor).toMatchObject({
      mode: "sandbox",
      orgId: "demo-org",
      actorId: "user_member",
      actorRole: "approver",
      demoSessionId: "visitor-a",
      externalSaasAllowed: false,
    });
  });

  it("gives an admin the admin role", async () => {
    const actor = await resolveActorContext(
      ctxWith({
        subject: "user_admin",
        org_id: "org_1",
        role: "admin",
      }),
      SANDBOX,
    );
    expect(actor).toMatchObject({
      mode: "sandbox",
      orgId: "demo-org",
      actorId: "user_admin",
      actorRole: "admin",
      demoSessionId: "visitor-a",
      externalSaasAllowed: false,
    });
  });

  it("writes only the WorkOS user id onto an approval", async () => {
    const ctx = createMockCtx({
      identity: { subject: "user_01KDEMO7R2", role: "admin" },
    });
    const changeSetId = await createDraft(ctx, {
      orgId: "demo-org",
      demoSessionId: "visitor-a",
      targetEnvironment: "sandbox",
      title: "Double billing incident",
      agentId: "agent_1",
      sessionId: "ignored",
      planHash: "initial",
      highestTier: "REVERSIBLE",
    });
    await stageDemoSteps(ctx, changeSetId as string);
    const plan = await finalizeDraftToOpen(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });
    const { ctx: scheduledCtx } = withScheduler(ctx);
    process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
    try {
      await approveAndLock(scheduledCtx, {
        changeSetId,
        expectedPlanHash: plan.planHash,
        demoSessionId: "visitor-a",
      });
    } finally {
      delete process.env.SIKTO_SIGNING_KEY;
    }
    const approval = row(
      ctx,
      "approvalEvents",
      (event) => event.changeSetId === changeSetId && event.decision === "APPROVE",
    );
    expect(approval).toMatchObject({
      actorId: "user_01KDEMO7R2",
      actorRole: "admin",
    });
    expect(Object.keys(approval ?? {})).not.toContain("email");
    expect(Object.keys(approval ?? {})).not.toContain("name");
  });

  it("refuses another browser session's pull request even when signed in", async () => {
    const actor = await resolveActorContext(
      ctxWith({ subject: "user_01KDEMO7R2" }),
      SANDBOX,
    );
    expect(() =>
      assertActorCanAccessChangeSet(actor, {
        orgId: "demo-org",
        sessionId: "visitor-b",
      }),
    ).toThrow(ForbiddenError);
    expect(() =>
      assertActorCanAccessChangeSet(actor, {
        orgId: "demo-org",
        sessionId: "visitor-a",
      }),
    ).not.toThrow();
  });
});
