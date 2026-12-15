import { describe, expect, it } from "vitest";

import {
  ApprovalExpiredError,
  InvalidSigningKeyError,
  approvalPublicKeyHex,
  assertApprovalSignature,
  canonicalizeApprovalPayload,
  signApprovalPayload,
  verifyApprovalSignature,
  type ApprovalPayload,
} from "../approval.js";

const SEED = "11".repeat(32);
const OTHER_SEED = "22".repeat(32);

const PAYLOAD: ApprovalPayload = {
  orgId: "org_1",
  changeSetId: "cs_1",
  revision: 2,
  planHash: "a".repeat(64),
  actorId: "user_1",
  actorRole: "approver",
  decision: "APPROVE",
  issuedAt: 1_700_000_000_000,
  expiresAt: 1_700_003_600_000,
  jti: "jti_1",
};

describe("ed25519 approval signing", () => {
  it("canonicalizes the approval payload with RFC 8785", () => {
    const canonical = canonicalizeApprovalPayload(PAYLOAD);
    expect(canonical.startsWith('{"actorId":"user_1"')).toBe(true);
    expect(canonical).not.toContain(" ");
    expect(canonical).toContain('"decision":"APPROVE"');
  });

  it("produces a 64 byte hex signature", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    expect(signature).toMatch(/^[0-9a-f]{128}$/);
  });

  it("verifies a valid signature", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    expect(
      verifyApprovalSignature(PAYLOAD, signature, publicKey, {
        now: PAYLOAD.issuedAt,
      }),
    ).toBe(true);
  });

  it("rejects a tampered payload", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    const tampered = { ...PAYLOAD, planHash: "b".repeat(64) };
    expect(
      verifyApprovalSignature(tampered, signature, publicKey, {
        now: PAYLOAD.issuedAt,
      }),
    ).toBe(false);
  });

  it("rejects a tampered signature", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    const tampered = `${signature.slice(0, -2)}00`;
    expect(
      verifyApprovalSignature(PAYLOAD, tampered, publicKey, {
        now: PAYLOAD.issuedAt,
      }),
    ).toBe(false);
  });

  it("rejects a signature made with another key", () => {
    const signature = signApprovalPayload(PAYLOAD, OTHER_SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    expect(
      verifyApprovalSignature(PAYLOAD, signature, publicKey, {
        now: PAYLOAD.issuedAt,
      }),
    ).toBe(false);
  });

  it("rejects an expired approval", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    expect(
      verifyApprovalSignature(PAYLOAD, signature, publicKey, {
        now: PAYLOAD.expiresAt + 1,
      }),
    ).toBe(false);
    expect(() =>
      assertApprovalSignature(PAYLOAD, signature, publicKey, {
        now: PAYLOAD.expiresAt + 1,
      }),
    ).toThrow(ApprovalExpiredError);
  });

  it("accepts an approval exactly at its expiry", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    expect(
      verifyApprovalSignature(PAYLOAD, signature, publicKey, {
        now: PAYLOAD.expiresAt,
      }),
    ).toBe(true);
  });

  it("rejects a malformed signing key", () => {
    expect(() => signApprovalPayload(PAYLOAD, "abc")).toThrow(
      InvalidSigningKeyError,
    );
    expect(() => signApprovalPayload(PAYLOAD, "zz".repeat(32))).toThrow(
      InvalidSigningKeyError,
    );
  });

  it("rejects a malformed public key or signature", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    expect(
      verifyApprovalSignature(PAYLOAD, signature, "abcd", {
        now: PAYLOAD.issuedAt,
      }),
    ).toBe(false);
    expect(
      verifyApprovalSignature(PAYLOAD, "zz", approvalPublicKeyHex(SEED), {
        now: PAYLOAD.issuedAt,
      }),
    ).toBe(false);
  });

  it("fails closed when the expiry is not a finite number", () => {
    const publicKey = approvalPublicKeyHex(SEED);
    const withoutExpiry = { ...PAYLOAD, expiresAt: undefined } as unknown as ApprovalPayload;
    const signature = signApprovalPayload(withoutExpiry, SEED);

    expect(
      verifyApprovalSignature(withoutExpiry, signature, publicKey, { now: 9e15 }),
    ).toBe(false);
    expect(() =>
      assertApprovalSignature(withoutExpiry, signature, publicKey, { now: 9e15 }),
    ).toThrow(ApprovalExpiredError);
  });

  it("fails closed when the clock is not a finite number", () => {
    const signature = signApprovalPayload(PAYLOAD, SEED);
    const publicKey = approvalPublicKeyHex(SEED);
    expect(
      verifyApprovalSignature(PAYLOAD, signature, publicKey, { now: Number.NaN }),
    ).toBe(false);
  });

  it("derives a stable public key from the seed", () => {
    expect(approvalPublicKeyHex(SEED)).toBe(approvalPublicKeyHex(SEED));
    expect(approvalPublicKeyHex(SEED)).not.toBe(approvalPublicKeyHex(OTHER_SEED));
    expect(approvalPublicKeyHex(SEED)).toMatch(/^[0-9a-f]{64}$/);
  });
});
