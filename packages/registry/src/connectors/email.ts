/**
 * Email connector manifest (`@sikto/registry/email`) for Resend and Gmail.
 *
 * Key semantics:
 *   - `drafts.create` is Tier 2 (`NATIVE_DRAFT`).
 *   - `resend.emails.send` and `gmail.messages.send` are Tier 3
 *     (`IRREVERSIBLE_OUTBOX`) and inline-editable on `to` / `subject` / `body`.
 *   - Watched CAS field is `thread.messageCount` (only meaningful for replies;
 *     a brand-new email uses a 0 precondition).
 *   - Resend uses `HEADER_KEY`; Gmail uses RFC 2822 `Message-ID:
 *     <sikto.<csId>.<stepKey>@sikto.local>` via `CORRELATION_METADATA`.
 */

import type { ActionCapabilitySpec, ConnectorManifest } from "../types.js";

export const EMAIL_MANIFEST_VERSION = "1.0.0";
export const EMAIL_EDITABLE_FIELDS = ["to", "subject", "body"] as const;
export const EMAIL_WATCHED_CAS_FIELDS = ["thread.messageCount"] as const;
export const GMAIL_MESSAGE_ID_DOMAIN = "sikto.local";

function recipient(args: Record<string, unknown>, before: unknown): string {
  if (typeof args.to === "string") return args.to;
  if (typeof args.to === "object" && args.to !== null) return JSON.stringify(args.to);
  if (typeof before === "object" && before !== null) {
    const previous = (before as Record<string, unknown>).to;
    if (typeof previous === "string") return previous;
  }
  return "(unknown)";
}

function emailSummary(prefix: string, before: unknown, args: Record<string, unknown>): string {
  const subject =
    typeof args.subject === "string"
      ? args.subject
      : typeof (before as Record<string, unknown> | null)?.subject === "string"
        ? String((before as Record<string, unknown>).subject)
        : "(no subject)";
  return `${prefix} to ${recipient(args, before)}: "${subject}".`;
}

const draftsCreate: ActionCapabilitySpec = {
  action: "drafts.create",
  mode: "WRITE",
  reversibilityTier: "NATIVE_DRAFT",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: [...EMAIL_WATCHED_CAS_FIELDS],
  editableFields: [...EMAIL_EDITABLE_FIELDS],
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: emailSummary("Create email draft", before, args),
  }),
};

const resendEmailsSend: ActionCapabilitySpec = {
  action: "resend.emails.send",
  mode: "WRITE",
  reversibilityTier: "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: [...EMAIL_WATCHED_CAS_FIELDS],
  commitBarrier: true,
  editableFields: [...EMAIL_EDITABLE_FIELDS],
  lossyWarning: "Sending an email is irreversible once dispatched.",
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: emailSummary("Send email via Resend", before, args),
  }),
};

const gmailMessagesSend: ActionCapabilitySpec = {
  action: "gmail.messages.send",
  mode: "WRITE",
  reversibilityTier: "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "CORRELATION_METADATA",
  watchedCasFields: [...EMAIL_WATCHED_CAS_FIELDS],
  commitBarrier: true,
  editableFields: [...EMAIL_EDITABLE_FIELDS],
  lossyWarning: "Sending an email is irreversible once dispatched.",
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: emailSummary(
      "Send email via Gmail (Message-ID <sikto.<csId>.<stepKey>@sikto.local>)",
      before,
      args,
    ),
  }),
};

export const emailManifest: ConnectorManifest = {
  connector: "email",
  version: EMAIL_MANIFEST_VERSION,
  mcpToolBindings: {
    resend_emails_send: { canonicalAction: "resend.emails.send" },
    gmail_messages_send: { canonicalAction: "gmail.messages.send" },
    resend_drafts_create: { canonicalAction: "drafts.create" },
    gmail_drafts_create: { canonicalAction: "drafts.create" },
  },
  actions: {
    "drafts.create": draftsCreate,
    "resend.emails.send": resendEmailsSend,
    "gmail.messages.send": gmailMessagesSend,
  },
};

export default emailManifest;
