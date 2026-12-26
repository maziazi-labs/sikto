import { cronJobs, makeFunctionReference } from "convex/server";

const crons = cronJobs();

const cleanupExpiredSandboxData = makeFunctionReference<"mutation">(
  "sandboxCleanup:cleanupExpiredSandboxData",
);

// Hourly: delete sandbox change sets (plus their steps, snapshots, verdicts,
// approvals, and audit rows) and sandboxProduction rows older than 24 hours.
crons.hourly("delete expired sandbox data", cleanupExpiredSandboxData, {});

export default crons;
