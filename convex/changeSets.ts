import { query, mutation } from "./_generated/server";
import { v } from "convex/values";
import { reversibilityTierValidator } from "./schema";

export const listBySession = query({
  args: {
    sessionId: v.string(),
  },
  handler: async (ctx, args) => {
    return await ctx.db
      .query("changeSets")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .order("desc")
      .collect();
  },
});

export const getBundle = query({
  args: {
    changeSetId: v.id("changeSets"),
  },
  handler: async (ctx, args) => {
    const changeSet = await ctx.db.get(args.changeSetId);
    if (!changeSet) return null;

    const [steps, readSnapshots, verdicts, approvals, auditEntries] =
      await Promise.all([
        ctx.db
          .query("changeSetSteps")
          .withIndex("by_changeSet_order", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
        ctx.db
          .query("readSetSnapshots")
          .withIndex("by_changeSet", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
        ctx.db
          .query("policyVerdicts")
          .withIndex("by_changeSet_revision", (q) =>
            q
              .eq("changeSetId", args.changeSetId)
              .eq("revision", changeSet.revision)
          )
          .collect(),
        ctx.db
          .query("approvalEvents")
          .withIndex("by_changeSet", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
        ctx.db
          .query("auditLedger")
          .withIndex("by_changeSet_time", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
      ]);

    return { changeSet, steps, readSnapshots, verdicts, approvals, auditEntries };
  },
});

export const createDraft = mutation({
  args: {
    orgId: v.string(),
    targetEnvironment: v.union(
      v.literal("sandbox"),
      v.literal("staging"),
      v.literal("production")
    ),
    title: v.string(),
    agentId: v.string(),
    sessionId: v.string(),
    planHash: v.string(),
    highestTier: reversibilityTierValidator,
  },
  handler: async (ctx, args) => {
    if (args.orgId !== "demo-org") {
      const identity = await ctx.auth.getUserIdentity();
      if (!identity) {
        throw new Error("Authentication required for non-sandbox workspaces");
      }
    }

    return await ctx.db.insert("changeSets", {
      orgId: args.orgId,
      kind: "NORMAL",
      targetEnvironment: args.targetEnvironment,
      title: args.title,
      agentId: args.agentId,
      sessionId: args.sessionId,
      status: "DRAFTING",
      revision: 1,
      planHash: args.planHash,
      highestTier: args.highestTier,
      createdAt: Date.now(),
    });
  },
});
