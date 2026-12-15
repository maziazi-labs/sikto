/**
 * Field level CAS hashing.
 *
 * A precondition is expressed as the set of *watched fields* of a record. The
 * hash of those fields is captured while the agent runs and compared with the
 * hash of the same fields at commit time: a different hash means production
 * drifted and the change set needs a 3-way business merge conflict.
 *
 * Only the watched fields contribute to the hash — volatile fields such as
 * `etag` or `updatedAt` are never watched, because they would trigger false
 * conflicts.
 */

import canonicalize from "canonicalize";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/**
 * Split a watched field path into its segments.
 *
 * Supports dotted paths with optional array indices, e.g.
 * `items.data[0].price.id` -> `["items", "data", "0", "price", "id"]`.
 */
export function splitFieldPath(path: string): string[] {
  return path
    .replace(/\[(\d+)\]/g, ".$1")
    .split(".")
    .filter((segment) => segment.length > 0);
}

/**
 * Read a (possibly nested) field of a record.
 */
export function readWatchedField(record: unknown, path: string): unknown {
  let current: unknown = record;
  for (const segment of splitFieldPath(path)) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Extract the watched fields of a record.
 */
export function computeWatchedValues(
  record: unknown,
  watchedFields: readonly string[],
): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  for (const field of watchedFields) {
    values[field] = readWatchedField(record, field);
  }
  return values;
}

/**
 * Compute the CAS hash of the watched fields of a record.
 *
 * The hash is the SHA-256 of the canonical JSON of the watched values, so it
 * is independent of the order of `watchedFields` but changes as soon as one
 * watched value changes.
 */
export function computeWatchedFieldHash(
  record: unknown,
  watchedFields: readonly string[],
): string {
  const values = computeWatchedValues(record, watchedFields);
  const canonical = canonicalize(values);
  if (typeof canonical !== "string") {
    throw new Error("The watched values cannot be canonicalized.");
  }
  return bytesToHex(sha256(utf8ToBytes(canonical)));
}
