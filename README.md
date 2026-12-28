# Sikto

**Your AI agent is about to refund $99. Someone already did.**

Sikto puts everything an AI agent wants to do into one pull request. It checks
production again when you approve, and stops if something changed.

**Try it:** <https://sikto-web.maziazi.workers.dev>. No sign-up and no API key.
Open the $99 refund, refund it first as the teammate, then approve.

Sikto is the review layer between an AI agent and production SaaS. The agent keeps
calling tools at full speed; every write lands in a copy-on-write staging overlay as
one **Business PR**. You get a before/after semantic diff, inline payload edits, a
three-way business merge conflict when production drifted, and an atomic commit
that only fires after a canonical `planHash` and an Ed25519 approval match.

![Sikto demo: the Hedra agent opens one Business PR, a plan edit raises the cost, a wallet balance change in production blocks the merge, the video step is left out, and the image and voice-over jobs run after approval](docs/assets/demo.gif)

> **10-second pitch:** agents stage freely, you review once, drift blocks the merge,
> and nothing irreversible executes without a signed approval.

## Built with

| Service | What it does in Sikto |
|---|---|
| [Convex](convex/) | Holds every pull request, watches it live, and runs the commit engine that checks production before the first step. |
| [Mastra](packages/adapters/mastra/) | Runs the Billing Ops agent. `withSikto` turns its tool calls into steps of a pull request. |
| [Sentry](convex/lib/sentryCapture.ts) | Gets the error of a failed step, and the step links to it. |
| [Hedra](packages/registry/src/connectors/hedra.ts) | Paid video, image and voice jobs that wait for approval. Simulated without your own key. |

## Why

- **No confirmation popup per tool call.** The agent chains all four steps, then asks
  for one review.
- **One review, not forty.** A semantic diff shows the business change (plan, seat
  count, refund amount, recipient) in plain words.
- **Drift is a conflict, not a lost write.** Read-set snapshots are re-checked before
  execution; a changed field aborts with a 3-column conflict instead of overwriting.
- **The point of no return is explicit.** Tier 1 `REVERSIBLE`, Tier 2 `NATIVE_DRAFT`,
  and Tier 3 `IRREVERSIBLE_OUTBOX` are separated in the diff and the commit DAG.
- **Honest recovery.** A failed step is never silently retried; dependents are
  skipped, and a Recovery PR carries only the work that is safe to re-run.

## Demo

From a fresh clone — fully offline, zero API keys:

```bash
pnpm install
pnpm --filter sikto build
node packages/cli/dist/cli.js demo
```

Seeds the **Double-Billing Incident** — four chained steps across Stripe, Linear, and
Resend — then serves the Business PR inbox at <http://localhost:4321>. Use
`--no-open` in CI, `--port` to change the port, and `--store FILE` to persist state.

The `sikto` npm package is not published yet; once `v0.1.0` is on npm the one-liner is
`npx sikto demo`.

## Repository layout

| Path | What it is |
|---|---|
| `packages/core` | Zero-dependency TypeScript: CoW staging overlay, `staged://` handles, Kahn DAG ordering with the 3-tier barrier, RFC 8785 `planHash`, Ed25519 approval helpers, CAS field hashing, audit-chain helpers. |
| `packages/registry` | Open SaaS capability registry: `ConnectorManifest` contracts, conditional reversibility tiers, fail-safe defaults, and a deterministic Double-Billing simulator. Ships Stripe, Linear, GitHub, email (Resend/Gmail), and Hedra manifests. |
| `packages/ui` | Pure React 19 shared components: PR inbox, semantic diff, inline step editor, barrier, 3-way conflict modal, live DAG, audit ledger, recovery banner. Transport-agnostic (`SiktoTransport`). |
| `packages/cli` | `sikto demo`: local HTTP + SSE server on `:4321` with the shared UI, zero-signup. |
| `packages/mcp-proxy` | `stdio` MCP proxy that wraps an upstream server with Sikto staging and `sikto_request_review`. |
| `packages/sdk` | Programmatic client for the same transport contract. |
| `convex/` | Real-time state and commit engine: change sets, steps, CAS snapshots, approvals, and per-change-set audit ledger. |
| `apps/web` | TanStack Start app with WorkOS AuthKit sign-in, callback/sign-out routes, and the sandbox/workspace shell. |

## Quickstart (development)

```bash
pnpm install
cp .env.example .env.local   # fill in only what you need
pnpm dev                     # starts convex dev (needs a Convex project)
```

Requirements: Node.js >= 22 and pnpm 9.15 (`corepack enable`).

### Environment variables

| Variable | Used by |
|---|---|
| `CONVEX_DEPLOYMENT`, `VITE_CONVEX_URL` | Convex deployment + client |
| `SIKTO_SIGNING_KEY` | Ed25519 approval signing (64-char hex seed) |
| `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI` | WorkOS AuthKit |
| `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `VITE_SENTRY_ORG_SLUG` | Sentry tracing, error capture, and sourcemap upload in `apps/web` (all optional; unset `SENTRY_DSN` means no error capture, and an unset `VITE_SENTRY_ORG_SLUG` falls back to the slug `sikto` in Sentry links) |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (Convex deployment) | `@sentry/node` capture of failed commit steps in the Convex executor. Set them on the Convex deployment (`npx convex env set SENTRY_DSN ...`), not only in `.env`. Without a DSN the step still gets an event id but nothing is sent |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Live model for the Billing Ops agent in `apps/web`. Without a key it runs a deterministic mock model; `sikto demo` never needs one |

The app runs without any of them: sandbox mode and the local `sikto demo` server never
require a key.

## MCP proxy

```bash
node packages/cli/dist/cli.js proxy -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

(After the npm publish: `npx sikto proxy -- ...`.) Upstream tools are bound through
the connector manifests, staged instead of executed, and surfaced as one review
request. Writes that are not reversible stay behind the commit barrier.

## Hedra

Sikto stages paid Hedra generation jobs for review before they run. The web app
takes the visitor's own Hedra key (kept in that browser session only), and the
Hedra manifest stages `generate_video`, `generate_image` and `generate_audio` as
`IRREVERSIBLE_OUTBOX` steps while `estimate` reads pass through.

To put Sikto in front of the remote Hedra MCP server:

```bash
pnpm install
pnpm --filter sikto build
node packages/cli/dist/cli.js proxy -- npx -y mcp-remote https://mcp.hedra.com
```

(After the npm publish: `npx sikto proxy -- ...`.) The proxy stages the Hedra
generate tools and blocks unbound write tools once a Hedra upstream is detected.
See [docs/public/mcp-hedra.md](docs/public/mcp-hedra.md) for the details.

## Verify

```bash
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

CI runs the same four commands on every pull request. See [CONTRIBUTING.md](CONTRIBUTING.md)
for the review flow and the 15-minute connector guide.

## License

Apache-2.0
