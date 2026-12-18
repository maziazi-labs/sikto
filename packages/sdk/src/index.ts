/**
 * `@sikto/sdk` — `siktoWrap(tools, opts)` for Vercel AI SDK and custom
 * TypeScript agents.
 */

export {
  DEFAULT_MANIFESTS,
  SIKTO_REQUEST_REVIEW_TOOL_NAME,
  SiktoStagingSession,
  createSiktoSession,
  deriveResourceType,
  resolveSiktoTool,
} from "./session.js";
export type {
  ImplicitReadRequest,
  InvokeTool,
  ResolvedSiktoTool,
  SiktoSessionOptions,
  StagedChangeSet,
  StagedProxyStep,
  StagedReadSnapshot,
  TargetEnvironment,
  ToolCallContext,
  ToolCallOutcome,
} from "./session.js";

export { DEFAULT_SIKTO_IDLE_MS, siktoWrap } from "./wrap.js";
export type {
  SiktoTool,
  SiktoToolExecute,
  SiktoToolMap,
  SiktoToolObject,
  SiktoWrapOptions,
} from "./wrap.js";
