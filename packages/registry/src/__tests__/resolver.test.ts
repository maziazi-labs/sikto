import { describe, expect, it } from "vitest";

import {
  buildGenericJsonDiff,
  buildSemanticDiff,
  diffJson,
  evaluateAction,
  resolveActionCapability,
  resolveMcpTool,
} from "@sikto/registry";
import linearManifest from "@sikto/registry/linear";
import stripeManifest from "@sikto/registry/stripe";

describe("fail-safe default for unregistered raw MCP tools", () => {
  it("routes an unknown tool on a known connector to IRREVERSIBLE_OUTBOX + NONE", () => {
    const resolved = resolveMcpTool(
      stripeManifest,
      "stripe_totally_unknown_tool",
      { invoice: "in_123", delete: true },
    );
    expect(resolved.failSafe).toBe(true);
    expect(resolved.action).toBe("stripe_totally_unknown_tool");
    expect(resolved.args).toEqual({ invoice: "in_123", delete: true });
    expect(resolved.capability.failSafe).toBe(true);
    expect(resolved.capability.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(resolved.capability.idempotencyStrategy).toBe("NONE");
    expect(resolved.capability.spec.mode).toBe("WRITE");
    expect(resolved.capability.spec.commitBarrier).toBe(true);
    expect(resolved.capability.spec.watchedCasFields).toEqual([]);
    expect(resolved.capability.spec.inverseTemplate).toBeUndefined();
  });

  it("routes a raw tool with no manifest at all to the fail-safe default", () => {
    const resolved = resolveMcpTool(undefined, "random_vendor_delete", {
      id: "rec_1",
    });
    expect(resolved.failSafe).toBe(true);
    expect(resolved.connector).toBe("unknown");
    expect(resolved.capability.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(resolved.capability.idempotencyStrategy).toBe("NONE");
  });

  it("classifies an unknown canonical action through evaluateAction as fail-safe with generic diff", () => {
    const evaluation = evaluateAction({
      manifest: linearManifest,
      action: "issues.nuke",
      before: { id: "SUP-412", state: "open" },
      args: { id: "SUP-412", state: "deleted" },
    });
    expect(evaluation.failSafe).toBe(true);
    expect(evaluation.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(evaluation.idempotencyStrategy).toBe("NONE");
    expect(evaluation.needsCommitBarrier).toBe(true);
    expect(evaluation.blastRadius.affectedRecords).toBe(1);
    expect(evaluation.blastRadius.summary).toContain("IRREVERSIBLE_OUTBOX");
    expect(evaluation.blastRadius.summary).toContain("generic JSON diff");
    expect(evaluation.diff).toEqual([
      { path: "state", before: "open", after: "deleted", change: "changed" },
    ]);
    expect(evaluation.inverse).toBeUndefined();
  });

  it("does not let a raw tool masquerade as a known action without a binding", () => {
    const resolved = resolveMcpTool(linearManifest, "issues.update", {
      id: "SUP-412",
      stateId: "state_done",
    });
    expect(resolved.failSafe).toBe(true);
    expect(resolved.capability.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(resolved.capability.idempotencyStrategy).toBe("NONE");
  });

  it("keeps the fail-safe default for Object.prototype property names", () => {
    const hostileNames = ["constructor", "toString", "__proto__", "hasOwnProperty"];
    for (const name of hostileNames) {
      const capability = resolveActionCapability(stripeManifest, name);
      expect(capability.failSafe).toBe(true);
      expect(capability.action).toBe(name);
      expect(capability.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
      expect(capability.idempotencyStrategy).toBe("NONE");
      expect(typeof capability.spec.estimateBlastRadius).toBe("function");

      const resolvedTool = resolveMcpTool(stripeManifest, name, { x: 1 });
      expect(resolvedTool.failSafe).toBe(true);
      expect(resolvedTool.action).toBe(name);
      expect(resolvedTool.capability.reversibilityTier).toBe(
        "IRREVERSIBLE_OUTBOX",
      );
      expect(resolvedTool.capability.idempotencyStrategy).toBe("NONE");

      const evaluation = evaluateAction({
        manifest: stripeManifest,
        action: name,
        before: { a: 1 },
        args: { a: 2 },
      });
      expect(evaluation.failSafe).toBe(true);
      expect(evaluation.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
      expect(evaluation.idempotencyStrategy).toBe("NONE");
      expect(evaluation.diff).toEqual([
        { path: "a", before: 1, after: 2, change: "changed" },
      ]);
    }
  });

  it("resolves a registered raw MCP binding as non-fail-safe", () => {
    const resolved = resolveMcpTool(linearManifest, "linear_issues_update", {
      issue_id: "SUP-412",
      stateId: "state_done",
    });
    expect(resolved.failSafe).toBe(false);
    expect(resolved.binding?.canonicalAction).toBe("issues.update");
    expect(resolved.action).toBe("issues.update");
    expect(resolved.args).toEqual({ id: "SUP-412", stateId: "state_done" });
    expect(resolved.capability.reversibilityTier).toBe("REVERSIBLE");
  });
});

describe("generic JSON diff", () => {
  it("walks nested objects and arrays in a deterministic order", () => {
    const before = {
      a: 1,
      nested: { keep: true, remove: "x" },
      list: [{ id: 1 }, { id: 2 }],
    };
    const after = {
      a: 1,
      nested: { keep: true, add: "y" },
      list: [{ id: 1 }, { id: 3 }, { id: 4 }],
    };
    const entries = buildGenericJsonDiff(before, after);
    expect(entries).toEqual([
      {
        path: "nested.remove",
        before: "x",
        after: undefined,
        change: "removed",
      },
      {
        path: "nested.add",
        before: undefined,
        after: "y",
        change: "added",
      },
      { path: "list[1].id", before: 2, after: 3, change: "changed" },
      {
        path: "list[2]",
        before: undefined,
        after: { id: 4 },
        change: "added",
      },
    ]);
    expect(diffJson(before, after)).toEqual(entries);
  });

  it("returns no entries for structurally equal JSON and handles primitives", () => {
    expect(diffJson({ a: [1, { b: "x" }] }, { a: [1, { b: "x" }] })).toEqual([]);
    expect(diffJson("old", "new")).toEqual([
      { path: "$", before: "old", after: "new", change: "changed" },
    ]);
  });

  it("buildSemanticDiff reports failSafe for unknown actions and semantic entries for known ones", () => {
    const failSafe = buildSemanticDiff(
      stripeManifest,
      "unknown.action",
      { value: 1 },
      { value: 2 },
    );
    expect(failSafe.failSafe).toBe(true);
    expect(failSafe.entries).toEqual([
      { path: "value", before: 1, after: 2, change: "changed" },
    ]);

    const known = buildSemanticDiff(
      stripeManifest,
      "subscriptions.update",
      { items: { data: [{ price: { id: "price_pro" } }] } },
      { items: { data: [{ price: { id: "price_starter" } }] } },
    );
    expect(known.failSafe).toBe(false);
    expect(known.entries).toEqual([
      {
        path: "items.data[0].price.id",
        before: "price_pro",
        after: "price_starter",
        change: "changed",
      },
    ]);
  });
});
