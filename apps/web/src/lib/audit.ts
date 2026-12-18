/**
 * Hash-chained audit ledger helpers for the web app.
 *
 * The chain itself comes from `@sikto/core` (same helper the Convex mutations
 * and the CLI use). Each entry additionally carries the Ed25519 signature of
 * the approval payload it records, so the `/audit` page can verify both the
 * hash linkage and the signature offline.
 */

import {
  approvalPublicKeyHex,
  buildAuditEntry,
  signApprovalPayload,
  verifyApprovalSignature,
  verifyAuditChain,
  type ApprovalDecision,
  type ApprovalPayload,
  type AuditChainVerification,
  type AuditEntry,
} from "@sikto/core";

/** Deterministic demo key. The real key lives in the Convex environment. */
export const SANDBOX_SIGNING_KEY = "11".repeat(32);
export const SANDBOX_PUBLIC_KEY_HEX = approvalPublicKeyHex(SANDBOX_SIGNING_KEY);

export interface SignedAuditLedgerEntry extends AuditEntry {
  /** Whether the Ed25519 signature of this entry verified. */
  signatureVerified?: boolean;
  actorId?: string;
  /** Canonical approval payload signed by the workspace key. */
  approval?: ApprovalPayload;
  /** Ed25519 signature (lower-case hex) over the canonical payload. */
  signature?: string;
}

export interface SignedAuditInput {
  eventType: string;
  payload: unknown;
  changeSetId: string;
  revision: number;
  planHash: string;
  timestamp: number;
  actorId?: string;
  decision?: ApprovalDecision;
}

const APPROVAL_TTL_MS = 5 * 60 * 1000;

export function appendSignedAuditEntry(
  entries: readonly SignedAuditLedgerEntry[],
  input: SignedAuditInput,
): SignedAuditLedgerEntry[] {
  const head = entries.length > 0 ? entries[entries.length - 1] : undefined;
  const entry = buildAuditEntry({
    prevEntryHash: head?.entryHash,
    eventType: input.eventType,
    payload: input.payload,
    timestamp: input.timestamp,
  });
  const approval: ApprovalPayload = {
    orgId: "demo-org",
    changeSetId: input.changeSetId,
    revision: input.revision,
    planHash: input.planHash,
    actorId: input.actorId ?? "sandbox:visitor",
    actorRole: "sandbox_approver",
    decision: input.decision ?? "EDIT",
    issuedAt: input.timestamp,
    expiresAt: input.timestamp + APPROVAL_TTL_MS,
    jti: `jti_${entry.entryHash.slice(0, 12)}`,
  };
  const signature = signApprovalPayload(approval, SANDBOX_SIGNING_KEY);
  const signatureVerified = verifyApprovalSignature(
    approval,
    signature,
    SANDBOX_PUBLIC_KEY_HEX,
    { now: input.timestamp },
  );

  return [
    ...entries,
    {
      ...entry,
      actorId: approval.actorId,
      approval,
      signature,
      signatureVerified,
    },
  ];
}

export function createSeedAuditLedger(
  changeSetId: string,
  planHash: string,
  timestamp: number,
): SignedAuditLedgerEntry[] {
  let entries: SignedAuditLedgerEntry[] = [];
  entries = appendSignedAuditEntry(entries, {
    eventType: "CHANGESET_STAGED",
    payload: { changeSetId, planHash, agentId: "agent_mastra" },
    changeSetId,
    revision: 1,
    planHash,
    timestamp,
  });
  entries = appendSignedAuditEntry(entries, {
    eventType: "PLAN_OPENED",
    payload: { changeSetId, planHash, stepCount: 4 },
    changeSetId,
    revision: 1,
    planHash,
    timestamp: timestamp + 1,
    decision: "APPROVE",
  });
  entries = appendSignedAuditEntry(entries, {
    eventType: "APPROVAL_SIGNED",
    payload: { changeSetId, planHash, channel: "web_ui" },
    changeSetId,
    revision: 1,
    planHash,
    timestamp: timestamp + 2,
    decision: "APPROVE",
  });
  return entries;
}

export interface SignedAuditVerification {
  chain: AuditChainVerification;
  signaturesVerified: boolean;
  signedEntries: number;
  verified: boolean;
}

export function verifySignedAuditLedger(
  entries: readonly SignedAuditLedgerEntry[],
): SignedAuditVerification {
  const chain = verifyAuditChain(entries);
  let signaturesVerified = true;
  let signedEntries = 0;

  for (const entry of entries) {
    if (!entry.approval || !entry.signature) {
      continue;
    }
    signedEntries += 1;
    if (
      !verifyApprovalSignature(
        entry.approval,
        entry.signature,
        SANDBOX_PUBLIC_KEY_HEX,
        { now: entry.approval.issuedAt },
      )
    ) {
      signaturesVerified = false;
      break;
    }
  }

  return {
    chain,
    signaturesVerified,
    signedEntries,
    verified: chain.valid && signaturesVerified,
  };
}
