/**
 * `@sikto/core` — pure-JS core of Sikto.
 *
 * Every module in this package must stay safe to run inside a Convex V8
 * isolate: no `node:*` imports, no SaaS vendor SDKs, no native bindings.
 */

export type {
  IdempotencyStrategy,
  ReversibilityTier,
  StepStatus,
} from "./types.js";

export * from "./audit/index.js";
export * from "./cas/index.js";
export * from "./signing/index.js";

export interface StagedHandle {
  readonly raw: `staged://${string}/${string}/${string}`;
  readonly connector: string;
  readonly resourceType: string;
  readonly id: string;
}

export function createStagedHandle(
  connector: string,
  resourceType: string,
  id: string
): StagedHandle {
  return {
    raw: `staged://${connector}/${resourceType}/${id}`,
    connector,
    resourceType,
    id,
  };
}
