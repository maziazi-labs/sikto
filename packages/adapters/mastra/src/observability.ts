/**
 * Mastra tracing to Sentry AI Monitoring.
 *
 * `@mastra/sentry` maps `AGENT_RUN`, `TOOL_CALL` and `WORKFLOW_RUN` spans to
 * the `gen_ai.invoke_agent`, `gen_ai.execute_tool` and `workflow.run`
 * operations that the AI Monitoring view reads.
 */

import { Observability } from "@mastra/observability";
import { SentryExporter } from "@mastra/sentry";

export interface SiktoObservabilityOptions {
  /** Sentry DSN. Without one, no exporter is added and nothing is sent. */
  dsn?: string | undefined;
  environment?: string;
  release?: string;
  serviceName?: string;
  tracesSampleRate?: number;
}

/**
 * The observability config for `new Mastra({ observability })`, or `undefined`
 * without a DSN: Mastra rejects a config that has no exporter, and without a
 * DSN there is nowhere to send spans.
 */
export function createSiktoObservability(
  options: SiktoObservabilityOptions = {},
): Observability | undefined {
  const dsn = options.dsn?.trim();
  if (!dsn) return undefined;
  return new Observability({
    configs: {
      sentry: {
        serviceName: options.serviceName ?? "sikto-billing-agent",
        exporters: [
          new SentryExporter({
            dsn,
            environment: options.environment ?? "sandbox",
            tracesSampleRate: options.tracesSampleRate ?? 1,
            ...(options.release ? { release: options.release } : {}),
          }),
        ],
      },
    },
  });
}
