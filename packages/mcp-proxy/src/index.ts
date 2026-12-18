/**
 * `@sikto/mcp-proxy` — MCP stdio proxy with CoW staging, registry
 * `mcpToolBindings`, synthetic `sikto_request_review`, and 5s idle debounce.
 */

export { SIKTO_REQUEST_REVIEW_TOOL_NAME } from "@sikto/sdk";
export {
  DEFAULT_IDLE_DEBOUNCE_MS,
  SIKTO_PROXY_SERVER_INFO,
  SIKTO_REQUEST_REVIEW_TOOL,
  connectUpstreamServer,
  createSiktoProxyServer,
  formatToolResult,
  parseToolResult,
  runStdioProxy,
} from "./proxy.js";
export type {
  RunningStdioProxy,
  SiktoMcpProxyOptions,
  SiktoProxyHandle,
  UpstreamServerConfig,
} from "./proxy.js";
