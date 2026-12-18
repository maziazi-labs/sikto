import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/docs")({
  component: DocsPage,
});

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

const PROXY_SNIPPET = `# Wrap any stdio MCP server behind Sikto's staged writes
npx sikto proxy -- npx -y @modelcontextprotocol/server-filesystem .`;

const CLI_SNIPPET = `# 1. Run the offline Double-Billing Incident demo (no API keys)
npx sikto demo

# 2. Open http://localhost:4321 for the local PR inbox + SSE stream
curl http://localhost:4321/health
`;

function CodeBlock({ title, code }: { title: string; code: string }) {
  return (
    <section className="overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-sm">
      <header className="border-b border-zinc-200 bg-zinc-50 px-4 py-2">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-600">
          {title}
        </h2>
      </header>
      <pre className="overflow-x-auto px-4 py-3 font-mono text-[12px] leading-6 text-zinc-800">
        <code>{code}</code>
      </pre>
    </section>
  );
}

function DocsPage() {
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Quickstart
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Zero-signup developer path
        </h1>
        <p className="max-w-3xl text-sm text-zinc-600">
          Sikto stages AI-agent SaaS mutations behind a Business PR. Start
          with the offline demo, wrap an existing TypeScript agent, or put a
          stdio MCP proxy in front of any upstream server.
        </p>
      </header>

      <CodeBlock title="1 · Offline demo in under 60 seconds" code={CLI_SNIPPET} />
      <CodeBlock title="2 · Wrap tools with siktoWrap()" code={WRAP_SNIPPET} />
      <CodeBlock title="3 · Proxy an MCP server" code={PROXY_SNIPPET} />

      <section className="rounded-xl border border-zinc-200 bg-white p-4 text-sm text-zinc-700 shadow-sm">
        <h2 className="text-base font-semibold text-zinc-900">What happens</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm">
          <li>Reads pass through to the upstream tool; writes stage in a CoW overlay.</li>
          <li>Each staged step renders a semantic diff and a reversibility tier.</li>
          <li>Irreversible outbox actions sit below the point-of-no-return barrier.</li>
          <li>A merge re-checks CAS snapshots; drift produces a 3-way conflict.</li>
          <li>Failures capture a Sentry event, skip dependents, and spawn a Recovery PR.</li>
          <li>Merged reversible steps synthesize a 1-click Revert PR.</li>
        </ol>
      </section>

      <p className="text-xs text-zinc-500">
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
