/**
 * A deterministic stand-in for an LLM, so the demo agent runs without a key.
 *
 * The model reads how many tool results the conversation already holds and
 * calls the next tool of a fixed script; after the last tool it answers in
 * text. The same input always gives the same calls, so a demo never fails on
 * quota and a test never flakes.
 */

export interface ScriptedToolCall {
  toolName: string;
  input: Record<string, unknown>;
}

interface PromptMessageLike {
  role?: string;
  content?: unknown;
}

const USAGE = { inputTokens: 0, outputTokens: 0, totalTokens: 0 } as const;

interface ToolResultPart {
  type?: string;
  output?: unknown;
}

function toolResults(prompt: unknown): ToolResultPart[] {
  if (!Array.isArray(prompt)) return [];
  const results: ToolResultPart[] = [];
  for (const message of prompt as PromptMessageLike[]) {
    if (message.role !== "tool" || !Array.isArray(message.content)) continue;
    for (const part of message.content as ToolResultPart[]) {
      if (part.type === "tool-result") results.push(part);
    }
  }
  return results;
}

function countToolResults(prompt: unknown): number {
  return toolResults(prompt).length;
}

const PLACEHOLDER = /\{\{step_(\d+)\.id\}\}/g;

/** The `id` a tool result carries: the symbolic handle of a staged write. */
function resultId(part: ToolResultPart | undefined): string | undefined {
  if (!part) return undefined;
  const text = JSON.stringify(part.output ?? null);
  const match = /\\?"id\\?":\\?"([^"\\]+)\\?"/.exec(text);
  return match?.[1];
}

/**
 * Fill `{{step_K.id}}` with the id that the K-th tool result returned, the way
 * a real model copies a handle from an earlier result into a later call.
 */
function resolveInput(
  input: Record<string, unknown>,
  prompt: unknown,
): Record<string, unknown> {
  const results = toolResults(prompt);
  const fill = (value: unknown): unknown => {
    if (typeof value === "string") {
      return value.replace(PLACEHOLDER, (placeholder, index: string) => {
        return resultId(results[Number(index) - 1]) ?? placeholder;
      });
    }
    if (Array.isArray(value)) return value.map(fill);
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, fill(item)]),
      );
    }
    return value;
  };
  return fill(input) as Record<string, unknown>;
}

export const MOCK_MODEL_ID = "sikto-deterministic-mock";

/**
 * Build a `LanguageModelV2` (the AI SDK v5 contract Mastra accepts) that
 * plays `script` in order, then replies with `finalText`.
 */
export function createScriptedModel(
  script: readonly ScriptedToolCall[],
  finalText: string,
) {
  const next = (prompt: unknown) => script[countToolResults(prompt)];
  const callId = (prompt: unknown) => `call_${countToolResults(prompt) + 1}`;

  return {
    specificationVersion: "v2" as const,
    provider: "sikto",
    modelId: MOCK_MODEL_ID,
    supportedUrls: {},
    async doGenerate(options: { prompt: unknown }) {
      const call = next(options.prompt);
      return {
        content: call
          ? [
              {
                type: "tool-call" as const,
                toolCallId: callId(options.prompt),
                toolName: call.toolName,
                input: JSON.stringify(resolveInput(call.input, options.prompt)),
              },
            ]
          : [{ type: "text" as const, text: finalText }],
        finishReason: call ? ("tool-calls" as const) : ("stop" as const),
        usage: USAGE,
        warnings: [],
      };
    },
    async doStream(options: { prompt: unknown }) {
      const call = next(options.prompt);
      const parts: unknown[] = [{ type: "stream-start", warnings: [] }];
      if (call) {
        parts.push({
          type: "tool-call",
          toolCallId: callId(options.prompt),
          toolName: call.toolName,
          input: JSON.stringify(resolveInput(call.input, options.prompt)),
        });
      } else {
        parts.push(
          { type: "text-start", id: "text-1" },
          { type: "text-delta", id: "text-1", delta: finalText },
          { type: "text-end", id: "text-1" },
        );
      }
      parts.push({
        type: "finish",
        finishReason: call ? "tool-calls" : "stop",
        usage: USAGE,
      });
      return {
        stream: new ReadableStream({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  };
}

/** The refund script of the Double-Billing Incident: four chained writes. */
export const BILLING_SCRIPT: readonly ScriptedToolCall[] = [
  {
    toolName: "stripe_subscriptions_update",
    input: {
      subscription_id: "sub_acme_pro",
      items: [{ id: "si_pro", price: "price_starter" }],
      proration_behavior: "none",
    },
  },
  {
    toolName: "linear_issues_update",
    input: { issue_id: "SUP-412", stateId: "state_done" },
  },
  {
    toolName: "stripe_refunds_create",
    input: { charge_id: "ch_456", amount_cents: 9900, reason: "requested_by_customer" },
  },
  {
    toolName: "resend_emails_send",
    input: {
      to: "maya@acme.co",
      subject: "Refund confirmation — $99.00",
      body: "Your refund of $99.00 is on the way.",
      refund_reference: "{{step_3.id}}",
    },
  },
];

/** Words the billing prompt uses when production already has the refund. */
export const ALREADY_REFUNDED = "is already refunded";

/**
 * Plays the four writes, or only the first two when the prompt says that the
 * charge is already refunded: no second refund and no email about one.
 */
export function createBillingMockModel() {
  const full = createScriptedModel(
    BILLING_SCRIPT,
    "Plan staged: downgrade, close the ticket, refund $99.00 and email the customer.",
  );
  const refunded = createScriptedModel(
    BILLING_SCRIPT.slice(0, 2),
    "Plan staged: downgrade and close the ticket. The charge is already refunded.",
  );
  const pick = (prompt: unknown) =>
    JSON.stringify(prompt ?? null).includes(ALREADY_REFUNDED) ? refunded : full;
  return {
    ...full,
    doGenerate: (options: { prompt: unknown }) =>
      pick(options.prompt).doGenerate(options),
    doStream: (options: { prompt: unknown }) =>
      pick(options.prompt).doStream(options),
  };
}
