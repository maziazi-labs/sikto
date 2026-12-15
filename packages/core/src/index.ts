export type ReversibilityTier =
  | "REVERSIBLE"
  | "NATIVE_DRAFT"
  | "IRREVERSIBLE_OUTBOX";

export type IdempotencyStrategy =
  | "HEADER_KEY"
  | "CLIENT_UUID"
  | "CORRELATION_METADATA"
  | "CONDITIONAL_GUARD"
  | "NONE";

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
