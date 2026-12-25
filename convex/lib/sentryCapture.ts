"use node";

/**
 * Sentry capture for the Node commit-DAG executor.
 *
 * Only imported from `"use node"` modules. The SDK is initialised lazily and
 * only when `SENTRY_DSN` is configured: without a DSN `captureException` still
 * returns a well-formed event id, but nothing leaves the process, so the
 * `delivered` flag tells the caller whether the event id is resolvable in
 * Sentry.
 *
 * Capturing must never break the executor: every failure here is swallowed
 * and reported as `eventId: undefined`.
 */

import * as Sentry from "@sentry/node";

/** Upper bound for draining the event queue before the action returns. */
export const SENTRY_FLUSH_TIMEOUT_MS = 2000;

export interface StepFailureContext {
  readonly orgId: string;
  readonly changeSetId: string;
  readonly executionRunId: string;
  readonly stepKey: string;
  readonly connector: string;
  readonly action: string;
  readonly attemptNonce: number;
}

export interface StepFailureCapture {
  /** Sentry event id, or `undefined` when capturing itself failed. */
  readonly eventId: string | undefined;
  /** True only when the event reached Sentry before the flush timeout. */
  readonly delivered: boolean;
}

function ensureSentryInitialised(
  env: Record<string, string | undefined> = process.env,
): void {
  if (Sentry.getClient()) return;
  const dsn = env.SENTRY_DSN?.trim();
  if (!dsn) return;
  Sentry.init({
    dsn,
    environment: env.SENTRY_ENVIRONMENT?.trim() || "convex",
    // Convex bundles the action: skip auto-instrumentation that patches
    // modules at require time. No request/user data is ever attached.
    defaultIntegrations: false,
    tracesSampleRate: 0,
  });
}

/**
 * Capture a failed step, wait up to {@link SENTRY_FLUSH_TIMEOUT_MS} for the
 * event to be delivered, and return the event id to persist on the step.
 */
export async function captureStepFailure(
  error: unknown,
  context: StepFailureContext,
): Promise<StepFailureCapture> {
  try {
    ensureSentryInitialised();
    const exception =
      error instanceof Error ? error : new Error(String(error));
    const eventId = Sentry.captureException(exception, {
      tags: {
        "sikto.step_key": context.stepKey,
        "sikto.connector": context.connector,
        "sikto.action": context.action,
        "sikto.change_set_id": context.changeSetId,
        "sikto.org_id": context.orgId,
      },
      extra: {
        executionRunId: context.executionRunId,
        attemptNonce: context.attemptNonce,
      },
    });
    const delivered = await Sentry.flush(SENTRY_FLUSH_TIMEOUT_MS);
    return { eventId, delivered };
  } catch {
    return { eventId: undefined, delivered: false };
  }
}
