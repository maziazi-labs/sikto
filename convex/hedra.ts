/**
 * Hedra v3 API actions (`hedra:estimate`, `hedra:submitJob`, `hedra:getJob`).
 *
 * The visitor brings their own Hedra key: `apiKey` is an action argument only.
 * It is never written to a table, never passed to `ctx.scheduler`, never
 * logged, and never sent to Sentry. Every action delegates to the pure client
 * in `convex/lib/hedraClient.ts` and returns a typed result instead of
 * throwing on upstream errors.
 */

import { v } from "convex/values";

import { action } from "./_generated/server";
import { createHedraClient } from "./lib/hedraClient";

export const estimate = action({
  args: {
    apiKey: v.string(),
    model: v.string(),
    input: v.optional(v.any()),
  },
  handler: async (_ctx, args) => {
    const client = createHedraClient({ apiKey: args.apiKey });
    return await client.estimate(args.model, args.input);
  },
});

export const submitJob = action({
  args: {
    apiKey: v.string(),
    model: v.string(),
    input: v.any(),
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (_ctx, args) => {
    const client = createHedraClient({ apiKey: args.apiKey });
    return await client.submitJob(
      args.model,
      args.input,
      args.idempotencyKey,
    );
  },
});

export const getJob = action({
  args: {
    apiKey: v.string(),
    jobId: v.string(),
  },
  handler: async (_ctx, args) => {
    const client = createHedraClient({ apiKey: args.apiKey });
    return await client.getJob(args.jobId);
  },
});
