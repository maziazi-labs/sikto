# Sikto

**Your AI agent is about to refund $99. Someone already did.**

![A real run on the live app. An agent opens a pull request with four steps, one of them a $99 refund. The visitor refunds the same $99 as a teammate, then holds the approve button. Sikto stops and shows three slabs: $0 when the agent looked, $99 in production now, $99 the agent wants. The refund is left out, and the other two steps run.](docs/assets/demo.gif)

An AI agent reads your data, makes a plan, and acts on it. If a teammate changes something in between, the agent does not know. Sikto puts everything the agent wants to do into one pull request. When you approve, it checks production again, and it stops if something changed.

**[Try it live](https://sikto-web.maziazi.workers.dev)** · [Build log](hackathon.md) · [Add a connector](CONTRIBUTING.md) · [Deploy it](docs/public/deploy.md)

No sign-up and no API key. Built for [Build Break](https://buildbreak.sh) on [Convex](https://convex.dev), [Mastra](https://mastra.ai), [Hedra](https://www.hedra.com) and [Sentry](https://sentry.io).

## The short version

- **One review instead of a popup for every action.** The agent finishes its whole plan first. Nothing runs while you read it.
- **You can change the plan.** Leave a step out, or edit an email or a prompt.
- **Production is checked twice:** when you approve, and again right before the first step runs.
- **What cannot be undone is marked.** Refunds, emails and paid jobs sit below a line, and you hold the button to approve them.
- **A failed step is not repeated blindly.** The steps that depend on it stop, and a new pull request holds only what is left.

## Try it in one minute

1. Open [the live app](https://sikto-web.maziazi.workers.dev) and choose **Open the $99 refund**.
2. Read the four steps: change the plan, close the ticket, refund $99, email the customer.
3. Press **Refund it as the teammate**. You just changed production behind the agent's back.
4. Hold **Hold to approve**. Sikto stops and shows what changed.
5. Press **Leave it out** and approve again, or press **Run the agent again**. The agent reads production and makes a new plan with no refund.

<p>
  <img src="docs/assets/review.png" width="49%" alt="The pull request. It lists the steps the agent wants to take, with a button to play the teammate.">
  <img src="docs/assets/conflict.png" width="49%" alt="The conflict. Three slabs show $0 when the agent looked, $99 in production now, and $99 that the agent wants, with one choice under each.">
</p>

The second case is a Hedra ad campaign: a video, an image and a voice-over for $1.67. Spend the wallet as the teammate, and the agent plans a cheaper video.

## How it works

```mermaid
flowchart LR
  A["AI agent<br/>(Mastra)"] -->|"tool calls"| B["Staging<br/>nothing runs yet"]
  B --> C["One pull request<br/>(Convex)"]
  C -->|"you approve"| D{"Is production<br/>still the same?"}
  D -->|"yes"| E["Run the steps<br/>in order"]
  D -->|"no"| F["Stop and show<br/>what changed"]
  F -->|"leave it out, or<br/>run the agent again"| C
```

1. **Stage.** `withSikto(agent)` catches each tool call. The agent gets a stand-in result, so it can go on and use the refund in the next step.
2. **Remember.** Sikto saves the values the agent relied on, such as "refunded: $0".
3. **Review.** You approve one exact plan. The approval is signed for the hash of that plan, so an edit after it needs a new approval.
4. **Check and run.** Convex compares the saved values with production. If they match, the steps run in order. If not, nothing runs.

## What each partner does

| Partner | What it does in Sikto | Where to look |
|---|---|---|
| [Convex](https://convex.dev) | Holds each pull request and updates every open screen live. Runs the approval, both production checks and the steps, and cleans up old demo sessions every hour. | [commitDagState.ts](convex/commitDagState.ts), [commitDag.ts](convex/commitDag.ts), [sandboxProduction.ts](convex/sandboxProduction.ts), [crons.ts](convex/crons.ts) |
| [Mastra](https://mastra.ai) | Runs the Billing Ops agent. `withSikto` wraps a Mastra agent, so its tool calls become the steps of a pull request. | [with-sikto.ts](packages/adapters/mastra/src/with-sikto.ts), [billing-agent.ts](packages/adapters/mastra/src/billing-agent.ts) |
| [Hedra](https://www.hedra.com) | The paid jobs in the second case: video, image and voice. Each one waits for approval and shows its price first. | [hedra.ts](packages/registry/src/connectors/hedra.ts), [hedraClient.ts](convex/lib/hedraClient.ts), [hedra-agent.ts](apps/web/src/lib/hedra-agent.ts) |
| [Sentry](https://sentry.io) | Gets the error when a step fails, and the recovery pull request links to Sentry. Reports are sent only when a Sentry key (DSN) is set. | [sentryCapture.ts](convex/lib/sentryCapture.ts), [sentry-links.ts](apps/web/src/lib/sentry-links.ts) |
| [WorkOS](https://workos.com) | Optional sign-in. When you sign in, Audit names you as the approver. Without an account you approve as a visitor. | [auth.config.ts](convex/auth.config.ts), [auth-server.ts](apps/web/src/lib/auth-server.ts) |

The site is TanStack Start on Cloudflare Workers.

## What is real and what is simulated

| Real | Simulated |
|---|---|
| The staging, the saved values, both production checks, the signed approval, the order of the steps and the audit log. | The Stripe, Linear and email accounts. An approved step returns a made-up result, and no money moves. |
| The Mastra agent run. | Its model, when no model key is set. It then plays a fixed plan, but still reads production first. |
| The Hedra list prices, copied from its public catalog on 28 December 2026. | The Hedra jobs and wallet, unless you add your own key. |

## What it can't do yet

- **It does not write to a real Stripe, Linear or email account.** The connectors describe those actions, and the demo runs them against simulated accounts.
- **A Hedra job with a real key has not been tested.** The code is there, but no paid job has been run.
- **It only notices changes in the values it saved.** A change in a field that no connector watches does not stop the merge.
- **The npm package is not published.** Run the command line tool from a clone.
- **The live demo has limits.** Each visitor gets a small sandbox, and agent runs are limited per hour.

## Run it yourself

You need Node.js 22.18 or newer and pnpm 9.15 (`corepack enable`).

**Offline, with no keys.** This opens the refund case at <http://localhost:4321>:

```bash
git clone https://github.com/maziazi-labs/sikto.git
cd sikto
pnpm install
pnpm --filter sikto build
node packages/cli/dist/cli.js demo
```

**The full app.** This needs a free Convex project:

```bash
cp .env.example .env.local   # fill in only what you need
pnpm dev
```

**In front of your own MCP server.** Sikto stages its write tools for review:

```bash
node packages/cli/dist/cli.js proxy -- npx -y @modelcontextprotocol/server-filesystem /tmp
```

It also works with the Hedra MCP server: see [docs/public/mcp-hedra.md](docs/public/mcp-hedra.md).

**Checks.** CI runs the same four on every pull request:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

<details>
<summary>Environment variables</summary>

| Variable | Used by |
|---|---|
| `CONVEX_DEPLOYMENT`, `VITE_CONVEX_URL` | Convex deployment + client |
| `SIKTO_SIGNING_KEY` | Ed25519 approval signing (64-char hex seed) |
| `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI` | WorkOS AuthKit |
| `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`, `VITE_SENTRY_ORG_SLUG` | Sentry tracing, error capture, and sourcemap upload in `apps/web` (all optional; unset `SENTRY_DSN` means no error capture, and an unset `VITE_SENTRY_ORG_SLUG` falls back to the slug `sikto` in Sentry links) |
| `SENTRY_DSN`, `SENTRY_ENVIRONMENT` (Convex deployment) | `@sentry/node` capture of failed commit steps in the Convex executor. Set them on the Convex deployment (`npx convex env set SENTRY_DSN ...`), not only in `.env`. Without a DSN the step still gets an event id but nothing is sent |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Live model for the Billing Ops agent in `apps/web`. Without a key it runs a deterministic mock model; `sikto demo` never needs one |

</details>

<details>
<summary>Where things are</summary>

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

</details>

## License

[Apache License 2.0](LICENSE)
