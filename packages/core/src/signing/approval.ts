/**
 * Ed25519 signing of the human approval payload.
 *
 * The approval event is the human decision that unlocks the commit executor.
 * It is signed over the *canonical* payload so that the signature can be
 * verified byte-for-byte later, and it carries an expiry so that a leaked
 * signature cannot be replayed forever.
 *
 * Canonical payload (RFC 8785 JCS):
 *
 *   { orgId, changeSetId, revision, planHash, actorId, actorRole, decision,
 *     issuedAt, expiresAt, jti }
 *
 * The signing key (`SIKTO_SIGNING_KEY`) is a 64 character hex string, i.e. a
 * 32 byte Ed25519 seed, held in the Convex environment.
 */

import canonicalize from "canonicalize";
import { utf8ToBytes } from "@noble/hashes/utils.js";

import { ed } from "./noble.js";

export type ApprovalDecision = "APPROVE" | "REJECT" | "EDIT";

export type ActorRole = "approver" | "admin" | "sandbox_approver";

export interface ApprovalPayload {
  readonly orgId: string;
  readonly changeSetId: string;
  readonly revision: number;
  readonly planHash: string;
  readonly actorId: string;
  readonly actorRole: ActorRole;
  readonly decision: ApprovalDecision;
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly jti: string;
}

export interface ApprovalSignatureOptions {
  /** Injected clock, keeps the expiry check deterministic in tests. */
  readonly now?: number;
}

export class InvalidSigningKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSigningKeyError";
  }
}

export class ApprovalExpiredError extends Error {
  readonly expiresAt: number;

  constructor(expiresAt: number, now: number) {
    super(`Approval expired at ${expiresAt} (now ${now}).`);
    this.name = "ApprovalExpiredError";
    this.expiresAt = expiresAt;
  }
}

export class InvalidApprovalSignatureError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidApprovalSignatureError";
  }
}

const SEED_HEX_LENGTH = 64;

function seedFromHex(hexSeed64: string): Uint8Array {
  if (typeof hexSeed64 !== "string" || hexSeed64.length !== SEED_HEX_LENGTH) {
    throw new InvalidSigningKeyError(
      `The signing key must be a ${SEED_HEX_LENGTH} character hex string (32 byte seed).`,
    );
  }
  if (!/^[0-9a-fA-F]+$/.test(hexSeed64)) {
    throw new InvalidSigningKeyError(
      "The signing key must be a hex string (32 byte seed).",
    );
  }
  const bytes = new Uint8Array(32);
  for (let i = 0; i < 32; i += 1) {
    bytes[i] = Number.parseInt(hexSeed64.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

/**
 * Canonicalize the approval payload (RFC 8785 JCS).
 */
export function canonicalizeApprovalPayload(payload: ApprovalPayload): string {
  const canonical = canonicalize({
    orgId: payload.orgId,
    changeSetId: payload.changeSetId,
    revision: payload.revision,
    planHash: payload.planHash,
    actorId: payload.actorId,
    actorRole: payload.actorRole,
    decision: payload.decision,
    issuedAt: payload.issuedAt,
    expiresAt: payload.expiresAt,
    jti: payload.jti,
  });
  if (typeof canonical !== "string") {
    throw new InvalidApprovalSignatureError(
      "The approval payload cannot be canonicalized.",
    );
  }
  return canonical;
}

/**
 * Derive the public key (hex) of a signing seed.
 */
export function approvalPublicKeyHex(hexSeed64: string): string {
  const publicKey = ed.getPublicKey(seedFromHex(hexSeed64));
  return ed.etc.bytesToHex(publicKey);
}

/**
 * Sign the canonical approval payload with the 32 byte Ed25519 seed.
 *
 * @returns lower-case hex signature (64 bytes).
 */
export function signApprovalPayload(
  payload: ApprovalPayload,
  hexSeed64: string,
): string {
  const seed = seedFromHex(hexSeed64);
  const message = utf8ToBytes(canonicalizeApprovalPayload(payload));
  const signature = ed.sign(message, seed);
  return ed.etc.bytesToHex(signature);
}

/**
 * Verify an approval signature.
 *
 * The verification fails when the payload expired (`now > expiresAt`), when
 * the signature does not match the canonical payload, or when the signature
 * or public key is malformed.
 */
export function verifyApprovalSignature(
  payload: ApprovalPayload,
  signature: string,
  publicKeyHex: string,
  options: ApprovalSignatureOptions = {},
): boolean {
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now) || !Number.isFinite(payload.expiresAt)) return false;
  if (now > payload.expiresAt) return false;

  let signatureBytes: Uint8Array;
  let publicKey: Uint8Array;
  try {
    signatureBytes = ed.etc.hexToBytes(signature);
    publicKey = ed.etc.hexToBytes(publicKeyHex);
  } catch {
    return false;
  }
  if (signatureBytes.length !== 64 || publicKey.length !== 32) return false;

  try {
    const message = utf8ToBytes(canonicalizeApprovalPayload(payload));
    return ed.verify(signatureBytes, message, publicKey);
  } catch {
    return false;
  }
}

/**
 * Verify an approval signature and raise a typed error when it is not valid.
 */
export function assertApprovalSignature(
  payload: ApprovalPayload,
  signature: string,
  publicKeyHex: string,
  options: ApprovalSignatureOptions = {},
): void {
  const now = options.now ?? Date.now();
  if (!Number.isFinite(now) || !Number.isFinite(payload.expiresAt)) {
    throw new ApprovalExpiredError(payload.expiresAt, now);
  }
  if (now > payload.expiresAt) {
    throw new ApprovalExpiredError(payload.expiresAt, now);
  }
  if (!verifyApprovalSignature(payload, signature, publicKeyHex, { now })) {
    throw new InvalidApprovalSignatureError(
      "The Ed25519 signature of the approval payload does not match.",
    );
  }
}
