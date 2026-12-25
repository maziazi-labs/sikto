# @sikto/adapter-mastra

One line puts a [Mastra](https://mastra.ai) agent behind Sikto's copy-on-write
staging proxy. Reads pass through. Writes are staged as one Business PR instead
of reaching Stripe, Linear or your mail provider.

```ts
import { Agent } from "@mastra/core/agent";
import { withSikto } from "@sikto/adapter-mastra";

const agent = await withSikto(new Agent({ id: "ops", name: "Ops", instructions, model, tools }), {
  title: "Fix double billing",
  onFlush: (changeSet) => openBusinessPr(changeSet),
});

const result = await agent.generate("Refund the duplicate charge");
result.sikto.changeSet; // the staged plan, or undefined if the run staged nothing
```

## How it behaves

- Every `generate()` and `stream()` call gets its own staging session, so one
  run is one Business PR, and concurrent runs never share a plan.
- The session flushes when the run ends **successfully**. A run that throws
  flushes nothing: a half-finished plan is not shown to a reviewer as complete.
- Pass per-run settings as `agent.generate(msg, { sikto: { title, sessionId, onFlush } })`.
- A run that never ends (a stream nobody reads or cancels) is dropped after
  `runTtlMs`, 10 minutes by default, and its staged writes are discarded.
- A write tool called outside `generate()`/`stream()` throws. It is never run
  unstaged.
- Tool names resolve through the `@sikto/registry` bindings, such as
  `stripe_refunds_create`. An unknown tool is staged with the fail-safe tier.

`withSikto` swaps the tools of the agent with `Agent.__setTools`, which Mastra
marks `@internal`. It throws a clear error if a future Mastra drops it. The
tools are read once, so tool sets that Mastra resolves per request are not
supported.

## Billing Ops demo agent

`getBillingAgent()` and `runBillingAgentOnce()` run the Double-Billing Incident:
downgrade, close the Linear ticket, refund $99.00, email the customer.

- With `openaiApiKey` it uses a real model (default `openai/gpt-4o-mini`).
- Without a key it uses a deterministic scripted model, so local dev, CI and
  the public demo never depend on quota.

## Sentry AI Monitoring

`createSiktoObservability({ dsn })` returns the `Observability` config for
`new Mastra({ observability })`, with `@mastra/sentry`'s `SentryExporter`. It maps
`AGENT_RUN`, `TOOL_CALL` and `WORKFLOW_RUN` spans to the `gen_ai.invoke_agent`,
`gen_ai.execute_tool` and `workflow.run` operations. Without a DSN it returns
`undefined`, because Mastra refuses a config with no exporter.

`SentryExporter` calls `Sentry.init` when it is built. Build the agent once and
share it (`getBillingAgent` does this) rather than once per request.
