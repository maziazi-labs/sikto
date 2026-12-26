import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/docs")({
  component: DocsPage,
});

// Commands run from a clone until the sikto npm package is published.
const CLI_SNIPPET = `# Build the CLI from this repository first:
pnpm install
pnpm --filter sikto build

# 1. Run the offline Double-Billing Incident demo (no API keys)
node packages/cli/dist/cli.js demo

# 2. Open http://localhost:4321 for the local pull request inbox
curl http://localhost:4321/health`;

const WRAP_SNIPPET = `import { siktoWrap } from "@sikto/sdk";

const tools = siktoWrap(
  {
    getCharge: async ({ id }) => stripe.charges.retrieve(id),
    createRefund: async (args) => stripe.refunds.create(args),
  },
  { orgId: "acme", agentId: "billing-agent" },
);

// Reads pass through. Writes become staged CoW steps with a semantic diff.
const refund = await tools.createRefund({ charge: "ch_456", amount: 9900 });
// Symbolic handle: staged://stripe/refund/01J... until a human merges the PR.
`;

// From docs/public/mcp-hedra.md, with the cloned CLI in place of the
// unpublished sikto binary.
const PROXY_SNIPPET = `# Put Sikto in front of the Hedra MCP server:
node packages/cli/dist/cli.js proxy -- npx -y mcp-remote https://mcp.hedra.com`;

// WorkOS and Sentry are listed only once they work on the live URL
// (WorkOS after #85, Sentry after #84); both are still open, so they
// are intentionally absent here.
const SERVICES: readonly { name: string; line: string }[] = [
  {
    name: "Convex",
    line: "Stores pull requests, production records and the audit ledger for this demo.",
  },
  {
    name: "Hedra",
    line: "The campaign's video, image and audio jobs; simulated until you add your own key.",
  },
  {
    name: "Mastra",
    line: "Runs the billing agent that stages the first pull request.",
  },
];

function CodeBlock({ title, code }: { title: string; code: string }) {
  return (
    <section className="min-w-0 overflow-hidden rounded-panel border border-line-hairline bg-surface-raised">
      <header className="border-b border-line-hairline bg-surface-hover px-4 py-2">
        <h2 className="text-support font-semibold uppercase tracking-wide text-ink-body">
          {title}
        </h2>
      </header>
      <pre className="max-w-full overflow-x-auto px-4 py-3 font-mono text-support leading-6 text-ink-body">
        <code>{code}</code>
      </pre>
    </section>
  );
}

function DocsPage() {
  return (
    <div className="min-w-0 space-y-6">
      <header className="space-y-2">
        <p className="text-support font-semibold uppercase tracking-[0.2em] text-ink-muted">
          Quickstart
        </p>
        <h1 className="text-title font-semibold tracking-tight text-ink-primary">
          Zero-signup developer path
        </h1>
        <p className="max-w-3xl text-body text-ink-body">
          Sikto stages AI-agent SaaS mutations behind a pull request. Start
          with the offline demo, wrap an existing TypeScript agent, or put
          Sikto in front of the Hedra MCP server. The sikto npm package is
          not published yet, so every command below runs from a clone.
        </p>
      </header>

      <CodeBlock title="1 · Offline demo in under 60 seconds" code={CLI_SNIPPET} />
      <CodeBlock title="2 · Wrap tools with siktoWrap()" code={WRAP_SNIPPET} />
      <CodeBlock title="3 · Proxy the Hedra MCP server" code={PROXY_SNIPPET} />

      <section className="min-w-0 rounded-panel border border-line-hairline bg-surface-raised p-4 text-support text-ink-body">
        <h2 className="text-body font-semibold text-ink-primary">
          What runs behind this demo
        </h2>
        <ul className="mt-2 space-y-1">
          {SERVICES.map((service) => (
            <li key={service.name} className="break-words">
              <strong className="font-semibold text-ink-primary">
                {service.name}
              </strong>{" "}
              — {service.line}
            </li>
          ))}
        </ul>
      </section>

      <section className="min-w-0 rounded-panel border border-line-hairline bg-surface-raised p-4 text-ink-body">
        <h2 className="text-body font-semibold text-ink-primary">What happens</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-support">
          <li>Reads pass through to the upstream tool; writes stage in a CoW overlay.</li>
          <li>Each staged step renders a semantic diff and a reversibility tier.</li>
          <li>Irreversible outbox actions sit below the point-of-no-return barrier.</li>
          <li>A merge re-checks CAS snapshots; drift produces a 3-way conflict.</li>
          <li>Failures capture a Sentry event, skip dependents, and spawn a Recovery PR.</li>
          <li>Merged reversible steps synthesize a 1-click Revert PR.</li>
        </ol>
      </section>

      <p className="break-words text-support text-ink-muted">
        Source layout: <code className="font-mono">packages/core</code>,{" "}
        <code className="font-mono">packages/registry</code>,{" "}
        <code className="font-mono">packages/sdk</code>,{" "}
        <code className="font-mono">packages/mcp-proxy</code>,{" "}
        <code className="font-mono">packages/cli</code>,{" "}
        <code className="font-mono">packages/ui</code>,{" "}
        <code className="font-mono">apps/web</code>.
      </p>
    </div>
  );
}
