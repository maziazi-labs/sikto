/**
 * Canonical `planHash` (RFC 8785 JCS + SHA-256).
 *
 * The plan hash is the identity of a revision of a change set: it is signed
 * by the human approver and re-verified by the commit executor. It therefore
 * has to be byte-for-byte reproducible:
 *
 *   planHash = sha256(canonicalize({ orgId, changeSetId, revision,
 *     targetEnvironment, steps, preconditions }))
 *
 * The payload is validated as strict JSON before canonicalization so that a
 * payload can never silently change shape between two hash computations.
 */

import canonicalize from "canonicalize";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

import type { ReversibilityTier } from "../types.js";
import {
  StrictJsonError,
  assertStrictJson,
  type StrictJsonOptions,
} from "./strict-json.js";

/** A step as it contributes to the plan hash. */
export interface PlanHashStep {
  readonly stepKey: string;
  readonly connector: string;
  readonly manifestVersion: string;
  readonly action: string;
  readonly args: unknown;
  readonly dependsOnStepKeys: readonly string[];
  readonly reversibilityTier: ReversibilityTier;
}

/** The canonical plan payload of a change set revision. */
export interface PlanHashInput {
  readonly orgId: string;
  readonly changeSetId: string;
  readonly revision: number;
  readonly targetEnvironment: string;
  readonly steps: readonly PlanHashStep[];
  readonly preconditions: readonly unknown[];
}

export interface PlanHashOptions extends StrictJsonOptions {}

/**
 * Build the exact payload that is canonicalized and hashed.
 *
 * `dependsOnStepKeys` is a set, so it is sorted to make equivalent payloads
 * hash identically.
 */
export function buildPlanHashPayload(input: PlanHashInput): Record<string, unknown> {
  return {
    orgId: input.orgId,
    changeSetId: input.changeSetId,
    revision: input.revision,
    targetEnvironment: input.targetEnvironment,
    steps: input.steps.map((step) => ({
      stepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      args: step.args,
      dependsOnStepKeys: [...step.dependsOnStepKeys].sort(),
      reversibilityTier: step.reversibilityTier,
    })),
    preconditions: input.preconditions,
  };
}

/**
 * Canonicalize (RFC 8785) the plan payload.
 */
export function canonicalizePlan(
  input: PlanHashInput,
  options: PlanHashOptions = {},
): string {
  const payload = buildPlanHashPayload(input);
  assertStrictJson(payload, options);
  const canonical = canonicalize(payload);
  if (typeof canonical !== "string") {
    throw new StrictJsonError("", "the plan payload cannot be canonicalized");
  }
  return canonical;
}

/**
 * Compute the canonical `planHash` of a change set revision.
 *
 * @returns lower-case hex SHA-256 of the canonical payload.
 */
export function computePlanHash(
  input: PlanHashInput,
  options: PlanHashOptions = {},
): string {
  const canonical = canonicalizePlan(input, options);
  return bytesToHex(sha256(utf8ToBytes(canonical)));
}
