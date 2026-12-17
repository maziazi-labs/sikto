/**
 * Per-change-set hash chained audit ledger.
 *
 * Every entry of the ledger commits to its predecessor, so a tampered entry
 * breaks the chain at a well defined position. The chain is kept per
 * `changeSetId` to avoid the hot-key contention of a single global ledger in
 * Convex.
 *
 *   entryHash = sha256(canonicalize({ prevEntryHash, eventType, payloadHash,
 *     timestamp }))
 */

import canonicalize from "canonicalize";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, utf8ToBytes } from "@noble/hashes/utils.js";

/** `prevEntryHash` of the very first entry of a chain. */
export const AUDIT_GENESIS_HASH = "0".repeat(64);

export interface AuditEntry {
  readonly eventType: string;
  /** Hash of the canonical event payload. */
  readonly payloadHash: string;
  /** Hash of the previous entry of the chain. */
  readonly prevEntryHash: string;
  /** Hash of this entry. */
  readonly entryHash: string;
  readonly timestamp: number;
}

export interface AuditChainVerification {
  readonly valid: boolean;
  /** Index of the first broken entry (0 based). */
  readonly brokenAt?: number;
  readonly reason?: string;
}

function sha256Hex(value: string): string {
  return bytesToHex(sha256(utf8ToBytes(value)));
}

function canonicalOrThrow(value: unknown, message: string): string {
  const canonical = canonicalize(value);
  if (typeof canonical !== "string") {
    throw new Error(message);
  }
  return canonical;
}

/**
 * Hash the canonical payload of an audit event.
 */
export function computePayloadHash(payload: unknown): string {
  return sha256Hex(
    canonicalOrThrow(payload, "The audit payload cannot be canonicalized."),
  );
}

/**
 * Compute the hash of an audit entry.
 */
export function computeAuditEntryHash(
  prevEntryHash: string,
  eventType: string,
  payloadHash: string,
  timestamp: number,
): string {
  return sha256Hex(
    canonicalOrThrow(
      { prevEntryHash, eventType, payloadHash, timestamp },
      "The audit entry cannot be canonicalized.",
    ),
  );
}

/**
 * Build the next entry of a chain.
 */
export function buildAuditEntry(input: {
  readonly prevEntryHash?: string;
  readonly eventType: string;
  readonly payload: unknown;
  readonly timestamp: number;
}): AuditEntry {
  const prevEntryHash =
    input.prevEntryHash === undefined || input.prevEntryHash === ""
      ? AUDIT_GENESIS_HASH
      : input.prevEntryHash;
  const payloadHash = computePayloadHash(input.payload);
  return {
    eventType: input.eventType,
    payloadHash,
    prevEntryHash,
    entryHash: computeAuditEntryHash(
      prevEntryHash,
      input.eventType,
      payloadHash,
      input.timestamp,
    ),
    timestamp: input.timestamp,
  };
}

/**
 * Append an entry to a chain, linking it to the current head.
 */
export function appendAuditEntry(
  entries: readonly AuditEntry[],
  input: {
    readonly eventType: string;
    readonly payload: unknown;
    readonly timestamp: number;
  },
): AuditEntry[] {
  const head = entries.length === 0 ? undefined : entries[entries.length - 1];
  const entry = buildAuditEntry({
    prevEntryHash: head?.entryHash,
    eventType: input.eventType,
    payload: input.payload,
    timestamp: input.timestamp,
  });
  return [...entries, entry];
}

/**
 * Verify a hash chained audit ledger offline.
 *
 * The verification recomputes every `entryHash` and checks that each entry
 * links to its predecessor, so a tampered entry is detected at its position.
 */
export function verifyAuditChain(
  entries: readonly AuditEntry[],
  genesisHash: string = AUDIT_GENESIS_HASH,
): AuditChainVerification {
  let expectedPrev = genesisHash;

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index] as AuditEntry;
    const normalizedPrev =
      entry.prevEntryHash === "" ? genesisHash : entry.prevEntryHash;

    if (normalizedPrev !== expectedPrev) {
      return {
        valid: false,
        brokenAt: index,
        reason: `Entry ${index} does not link to its predecessor.`,
      };
    }

    const expectedHash = computeAuditEntryHash(
      normalizedPrev,
      entry.eventType,
      entry.payloadHash,
      entry.timestamp,
    );
    if (expectedHash !== entry.entryHash) {
      return {
        valid: false,
        brokenAt: index,
        reason: `Entry ${index} has a tampered hash.`,
      };
    }

    expectedPrev = entry.entryHash;
  }

  return { valid: true };
}
