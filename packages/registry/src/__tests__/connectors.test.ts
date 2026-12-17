import { describe, expect, it } from "vitest";

import { evaluateAction, resolveMcpTool, resolveReversibilityTier } from "@sikto/registry";
import emailManifest from "@sikto/registry/email";
import githubManifest from "@sikto/registry/github";
import linearManifest from "@sikto/registry/linear";
import stripeManifest from "@sikto/registry/stripe";

const SUBSCRIPTION_BEFORE = {
  id: "sub_acme_pro",
  status: "active",
  items: {
    data: [{ id: "si_pro", price: { id: "price_pro", unit_amount: 9900 } }],
  },
};

const SUBSCRIPTION_AFTER = {
  id: "sub_acme_pro",
  status: "active",
  items: {
    data: [
      { id: "si_pro", price: { id: "price_starter", unit_amount: 2900 } },
    ],
  },
};

const ISSUE_BEFORE = {
  id: "SUP-412",
  identifier: "SUP-412",
  title: "Double charged after downgrade",
  stateId: "state_in_progress",
  assigneeId: "user_maya",
  priority: 2,
  updatedAt: "2026-12-15T09:00:00.000Z",
};

describe("connector manifests", () => {
  it("exports the 4 connector manifests through their subpaths", () => {
    expect(stripeManifest.connector).toBe("stripe");
    expect(linearManifest.connector).toBe("linear");
    expect(githubManifest.connector).toBe("github");
    expect(emailManifest.connector).toBe("email");
    for (const manifest of [
      stripeManifest,
      linearManifest,
      githubManifest,
      emailManifest,
    ]) {
      expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(Object.keys(manifest.actions).length).toBeGreaterThan(0);
      expect(Object.keys(manifest.mcpToolBindings).length).toBeGreaterThan(0);
    }
  });
});

describe("stripe connector", () => {
  it("returns Tier 1 for subscriptions.update without proration and Tier 3 otherwise", () => {
    const spec = stripeManifest.actions["subscriptions.update"]!;
    expect(resolveReversibilityTier(spec, { proration_behavior: "none" })).toBe(
      "REVERSIBLE",
    );
    expect(
      resolveReversibilityTier(spec, { proration_behavior: "always_invoice" }),
    ).toBe("IRREVERSIBLE_OUTBOX");
    expect(resolveReversibilityTier(spec, {})).toBe("IRREVERSIBLE_OUTBOX");
    expect(spec.idempotencyStrategy).toBe("HEADER_KEY");
    expect(spec.watchedCasFields).toContain("items.data[0].price.id");
  });

  it("evaluates subscriptions.update diff, blast radius, and inverse payload", () => {
    const evaluation = evaluateAction({
      manifest: stripeManifest,
      action: "subscriptions.update",
      before: SUBSCRIPTION_BEFORE,
      args: {
        subscription: "sub_acme_pro",
        items: [{ id: "si_pro", price: "price_starter" }],
        proration_behavior: "none",
      },
      after: SUBSCRIPTION_AFTER,
    });
    expect(evaluation.reversibilityTier).toBe("REVERSIBLE");
    expect(evaluation.needsCommitBarrier).toBe(false);
    expect(evaluation.diff).toEqual([
      {
        path: "items.data[0].price.id",
        before: "price_pro",
        after: "price_starter",
        change: "changed",
      },
      {
        path: "items.data[0].price.unit_amount",
        before: 9900,
        after: 2900,
        change: "changed",
      },
    ]);
    expect(evaluation.blastRadius.affectedRecords).toBe(1);
    expect(evaluation.blastRadius.summary).toContain("sub_acme_pro");
    expect(evaluation.inverse).toEqual({
      action: "subscriptions.update",
      args: {
        items: [{ id: "si_pro", price: "price_pro" }],
        proration_behavior: "none",
        subscription: "sub_acme_pro",
      },
    });
  });

  it("omits the inverse payload when subscriptions.update resolves to Tier 3", () => {
    const evaluation = evaluateAction({
      manifest: stripeManifest,
      action: "subscriptions.update",
      before: SUBSCRIPTION_BEFORE,
      args: {
        subscription: "sub_acme_pro",
        items: [{ id: "si_pro", price: "price_starter" }],
        proration_behavior: "create_prorations",
      },
      after: SUBSCRIPTION_AFTER,
    });
    expect(evaluation.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(evaluation.needsCommitBarrier).toBe(true);
    expect(evaluation.inverse).toBeUndefined();
  });

  it("creates draft invoices (Tier 2) and reads watched charge fields", () => {
    const spec = stripeManifest.actions["invoices.create"]!;
    expect(spec.reversibilityTier).toBe("NATIVE_DRAFT");
    expect(spec.idempotencyStrategy).toBe("HEADER_KEY");
    expect(stripeManifest.actions["invoices.retrieve"]!.mode).toBe("READ");
    expect(stripeManifest.actions["charges.retrieve"]!.watchedCasFields).toEqual([
      "charge.status",
      "charge.amount_refunded",
    ]);
    expect(
      evaluateAction({
        manifest: stripeManifest,
        action: "invoices.create",
        args: { customer: "cus_123", description: "Prorated refund" },
      }).diff,
    ).toEqual([
      {
        path: "customer",
        before: undefined,
        after: "cus_123",
        change: "added",
      },
      {
        path: "description",
        before: undefined,
        after: "Prorated refund",
        change: "added",
      },
    ]);
  });

  it("refunds.create is Tier 3 with the 2.9% + $0.30 lossy fee warning and cost estimate", () => {
    const evaluation = evaluateAction({
      manifest: stripeManifest,
      action: "refunds.create",
      before: {
        charge: {
          id: "ch_456",
          status: "succeeded",
          amount: 9900,
          amount_refunded: 0,
        },
      },
      args: { charge: "ch_456", amount: 9900 },
      after: {
        charge: {
          id: "ch_456",
          status: "refunded",
          amount: 9900,
          amount_refunded: 9900,
        },
      },
    });
    expect(evaluation.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(evaluation.idempotencyStrategy).toBe("HEADER_KEY");
    expect(evaluation.needsCommitBarrier).toBe(true);
    expect(evaluation.lossyWarning).toContain("2.9% + $0.30");
    expect(evaluation.blastRadius.affectedRecords).toBe(1);
    expect(evaluation.blastRadius.estimatedCostUsd).toBe(3.17);
    expect(evaluation.blastRadius.summary).toContain("ch_456");
    expect(evaluation.diff).toContainEqual({
      path: "charge.amount_refunded",
      before: 0,
      after: 9900,
      change: "changed",
    });
    expect(evaluation.inverse).toBeUndefined();
  });

  it("maps raw Stripe MCP tool args onto canonical action args", () => {
    const resolved = resolveMcpTool(stripeManifest, "stripe_refunds_create", {
      charge_id: "ch_456",
      amount_cents: 9900,
    });
    expect(resolved.failSafe).toBe(false);
    expect(resolved.action).toBe("refunds.create");
    expect(resolved.args).toEqual({ charge: "ch_456", amount: 9900 });
    expect(resolved.capability.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
  });
});

describe("linear connector", () => {
  it("classifies issues.update/create as Tier 1 and comments.create as Tier 3", () => {
    const update = linearManifest.actions["issues.update"]!;
    expect(update.reversibilityTier).toBe("REVERSIBLE");
    expect(update.watchedCasFields).toEqual([
      "updatedAt",
      "stateId",
      "assigneeId",
      "priority",
    ]);
    expect(linearManifest.actions["issues.create"]!.idempotencyStrategy).toBe(
      "CLIENT_UUID",
    );
    const createInverse =
      linearManifest.actions["issues.create"]!.inverseTemplate!;
    expect(createInverse.action).toBe("issues.update");
    expect(createInverse.mapArgsFromBefore({}, "SUP-999")).toEqual({
      id: "SUP-999",
      stateId: "state_canceled",
    });
    expect(createInverse.mapArgsFromBefore({ id: "SUP-998" })).toEqual({
      id: "SUP-998",
      stateId: "state_canceled",
    });
    expect(
      createInverse.mapArgsFromBefore(
        { canceledStateId: "state_team_canceled" },
        "SUP-997",
      ),
    ).toEqual({
      id: "SUP-997",
      stateId: "state_team_canceled",
    });
    expect(
      createInverse.mapArgsFromBefore(
        { team: { canceledStateId: "state_team_config" } },
        "SUP-996",
      ),
    ).toEqual({
      id: "SUP-996",
      stateId: "state_team_config",
    });
    const comment = linearManifest.actions["comments.create"]!;
    expect(comment.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(comment.idempotencyStrategy).toBe("CORRELATION_METADATA");
    expect(comment.commitBarrier).toBe(true);
  });

  it("produces semantic diff, blast radius, and inverse template for issues.update", () => {
    const evaluation = evaluateAction({
      manifest: linearManifest,
      action: "issues.update",
      before: ISSUE_BEFORE,
      args: { id: "SUP-412", stateId: "state_done" },
      after: { ...ISSUE_BEFORE, stateId: "state_done" },
    });
    expect(evaluation.reversibilityTier).toBe("REVERSIBLE");
    expect(evaluation.diff).toEqual([
      {
        path: "stateId",
        before: "state_in_progress",
        after: "state_done",
        change: "changed",
      },
    ]);
    expect(evaluation.blastRadius.affectedRecords).toBe(1);
    expect(evaluation.blastRadius.summary).toContain("SUP-412");
    expect(evaluation.blastRadius.summary).toContain("state_in_progress -> state_done");
    expect(evaluation.inverse).toEqual({
      action: "issues.update",
      args: {
        id: "SUP-412",
        title: "Double charged after downgrade",
        stateId: "state_in_progress",
        assigneeId: "user_maya",
        priority: 2,
      },
    });
  });

  it("resolves raw Linear MCP bindings", () => {
    const resolved = resolveMcpTool(linearManifest, "linear_issues_create", {
      teamId: "team_1",
      title: "Double charge",
    });
    expect(resolved.failSafe).toBe(false);
    expect(resolved.action).toBe("issues.create");
    expect(resolved.capability.idempotencyStrategy).toBe("CLIENT_UUID");
    expect(resolved.capability.reversibilityTier).toBe("REVERSIBLE");

    const mapped = resolveMcpTool(linearManifest, "linear_issues_update", {
      issue_id: "SUP-412",
      stateId: "state_done",
    });
    expect(mapped.args).toEqual({ id: "SUP-412", stateId: "state_done" });
    expect(mapped.action).toBe("issues.update");
  });
});

describe("github connector", () => {
  it("never includes etag in watched CAS fields", () => {
    expect(githubManifest.actions["pulls.get"]!.watchedCasFields).toEqual([
      "state",
      "head.sha",
      "labels",
      "assignees",
    ]);
    expect(githubManifest.actions["issues.get"]!.watchedCasFields).toEqual([
      "state",
      "labels",
      "assignees",
    ]);
    for (const spec of Object.values(githubManifest.actions)) {
      for (const field of spec.watchedCasFields) {
        expect(field.toLowerCase()).not.toContain("etag");
      }
    }
  });

  it("has Tier 1 issues.update/setLabels with inverse templates", () => {
    const before = {
      owner: "maziazi-labs",
      repo: "sikto",
      issue_number: 4,
      title: "Registry task",
      body: "Original body",
      state: "open",
      labels: ["week-1", "area: registry"],
      assignees: ["maziazi"],
    };
    const update = evaluateAction({
      manifest: githubManifest,
      action: "issues.update",
      before,
      args: { issue_number: 4, state: "closed" },
      after: { ...before, state: "closed" },
    });
    expect(update.reversibilityTier).toBe("REVERSIBLE");
    expect(update.diff).toEqual([
      { path: "state", before: "open", after: "closed", change: "changed" },
    ]);
    expect(update.inverse).toEqual({
      action: "issues.update",
      args: {
        owner: "maziazi-labs",
        repo: "sikto",
        issue_number: 4,
        title: "Registry task",
        body: "Original body",
        state: "open",
        labels: ["week-1", "area: registry"],
        assignees: ["maziazi"],
      },
    });

    const setLabels = evaluateAction({
      manifest: githubManifest,
      action: "issues.setLabels",
      before,
      args: { issue_number: 4, labels: ["bug"] },
      after: { ...before, labels: ["bug"] },
    });
    expect(setLabels.reversibilityTier).toBe("REVERSIBLE");
    expect(setLabels.inverse).toEqual({
      action: "issues.setLabels",
      args: {
        owner: "maziazi-labs",
        repo: "sikto",
        issue_number: 4,
        labels: ["week-1", "area: registry"],
      },
    });
  });

  it("classifies draft PR creation as Tier 2 and guarded merge/comment as Tier 3", () => {
    const create = githubManifest.actions["pulls.create"]!;
    expect(resolveReversibilityTier(create, { draft: true })).toBe(
      "NATIVE_DRAFT",
    );
    expect(resolveReversibilityTier(create, { draft: false })).toBe(
      "IRREVERSIBLE_OUTBOX",
    );
    expect(resolveReversibilityTier(create, {})).toBe("IRREVERSIBLE_OUTBOX");

    const merge = githubManifest.actions["pulls.merge"]!;
    expect(merge.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(merge.idempotencyStrategy).toBe("CONDITIONAL_GUARD");
    expect(merge.commitBarrier).toBe(true);
    expect(merge.watchedCasFields).toEqual(["state", "head.sha"]);
    const mergeEvaluation = evaluateAction({
      manifest: githubManifest,
      action: "pulls.merge",
      before: { issue_number: 22, state: "open", head: { sha: "abc123" } },
      args: { pull_number: 22, expected_head_sha: "abc123" },
      after: { issue_number: 22, state: "merged", head: { sha: "abc123" } },
    });
    expect(mergeEvaluation.needsCommitBarrier).toBe(true);
    expect(mergeEvaluation.blastRadius.summary).toContain("abc123");

    const comment = githubManifest.actions["issues.createComment"]!;
    expect(comment.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(comment.idempotencyStrategy).toBe("CORRELATION_METADATA");
  });

  it("maps raw GitHub MCP bindings, defaulting pulls.create to draft", () => {
    const created = resolveMcpTool(githubManifest, "github_pulls_create", {
      title: "feat(registry): connectors",
      head: "feat/registry-connectors",
      base: "main",
    });
    expect(created.args).toMatchObject({ draft: true });
    expect(created.capability.reversibilityTier).toBe("NATIVE_DRAFT");

    const merged = resolveMcpTool(githubManifest, "github_pulls_merge", {
      pull_number: 4,
      expected_head_sha: "deadbeef",
    });
    expect(merged.action).toBe("pulls.merge");
    expect(merged.capability.idempotencyStrategy).toBe("CONDITIONAL_GUARD");
  });
});

describe("email connector", () => {
  it("classifies drafts.create as Tier 2 and both send actions as Tier 3", () => {
    const draft = emailManifest.actions["drafts.create"]!;
    expect(draft.reversibilityTier).toBe("NATIVE_DRAFT");
    expect(draft.watchedCasFields).toEqual(["thread.messageCount"]);

    const resend = emailManifest.actions["resend.emails.send"]!;
    expect(resend.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(resend.idempotencyStrategy).toBe("HEADER_KEY");
    expect(resend.commitBarrier).toBe(true);
    expect(resend.editableFields).toEqual(["to", "subject", "body"]);

    const gmail = emailManifest.actions["gmail.messages.send"]!;
    expect(gmail.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(gmail.idempotencyStrategy).toBe("CORRELATION_METADATA");
    expect(gmail.editableFields).toEqual(["to", "subject", "body"]);
  });

  it("produces semantic diff and blast radius for resend.emails.send", () => {
    const evaluation = evaluateAction({
      manifest: emailManifest,
      action: "resend.emails.send",
      before: {
        to: "maya@acme.co",
        subject: "Refund confirmation",
        body: "Your refund is on the way.",
      },
      args: {
        to: "maya@acme.co",
        subject: "Refund confirmation",
        body: "Your refund of {{step_3.id}} is on the way.",
      },
    });
    expect(evaluation.diff).toEqual([
      {
        path: "body",
        before: "Your refund is on the way.",
        after: "Your refund of {{step_3.id}} is on the way.",
        change: "changed",
      },
    ]);
    expect(evaluation.blastRadius.affectedRecords).toBe(1);
    expect(evaluation.blastRadius.summary).toContain("maya@acme.co");
    expect(evaluation.blastRadius.summary).toContain("Refund confirmation");
    expect(evaluation.editableFields).toEqual(["to", "subject", "body"]);
    expect(evaluation.needsCommitBarrier).toBe(true);
  });

  it("maps raw Resend and Gmail MCP bindings", () => {
    const resend = resolveMcpTool(emailManifest, "resend_emails_send", {
      to: "maya@acme.co",
      subject: "Refund",
      body: "hello",
    });
    expect(resend.action).toBe("resend.emails.send");
    expect(resend.capability.idempotencyStrategy).toBe("HEADER_KEY");

    const gmail = resolveMcpTool(emailManifest, "gmail_messages_send", {
      to: "maya@acme.co",
      subject: "Refund",
      body: "hello",
    });
    expect(gmail.action).toBe("gmail.messages.send");
    expect(gmail.capability.idempotencyStrategy).toBe("CORRELATION_METADATA");
  });
});
