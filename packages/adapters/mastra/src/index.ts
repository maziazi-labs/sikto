/** `@sikto/adapter-mastra`: `withSikto(agent)` plus the Billing Ops demo agent. */

export { SIKTO_RUN_CONTEXT_KEY, withSikto } from "./with-sikto.js";
export type {
  MastraAgentLike,
  SiktoAgent,
  SiktoRun,
  SiktoRunOptions,
  SiktoRunResult,
  WithSiktoOptions,
} from "./with-sikto.js";

export {
  BILLING_CHARGE_ID,
  BILLING_CUSTOMER_EMAIL,
  BILLING_ISSUE_ID,
  BILLING_SUBSCRIPTION_ID,
  createBillingOpsTools,
} from "./billing-tools.js";

export {
  BILLING_SCRIPT,
  MOCK_MODEL_ID,
  createBillingMockModel,
  createScriptedModel,
} from "./mock-model.js";
export type { ScriptedToolCall } from "./mock-model.js";

export { createSiktoObservability } from "./observability.js";
export type { SiktoObservabilityOptions } from "./observability.js";

export { createBillingAgent, getBillingAgent, runBillingAgentOnce } from "./billing-agent.js";
export type { BillingAgentOptions, BillingRunResult } from "./billing-agent.js";
