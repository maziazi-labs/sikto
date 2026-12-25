# Hackathon log
- **Project:** Sikto
- **Event:** Build Break
- **What it does:** Git-style staging, semantic diffs, CAS merge-conflict detection, and controlled commits for AI agent SaaS mutations.
- **Live app:** https://sikto-web.maziazi.workers.dev
- **Repo:** https://github.com/maziazi-labs/sikto
- **Frontend:** Cloudflare Workers
- **Convex deployment:** https://enchanted-dove-416.convex.cloud
- **Components:** none
- **Partner stack:** convex, workos, mastra, sentry
- **Convex features:** schema, tables, indexes, queries, mutations, actions, scheduled functions
- **Auth:** WorkOS
- **AI models:** openai/gpt-4o-mini (default for the live Billing Ops agent; mock model when keyless), groq/openai/gpt-oss-120b (live run verified via `OPENAI_MODEL`)
- **Started:** 2026-12-15T09:42:46Z
- **Last updated:** 2026-12-25T16:02:34Z

## Partner evidence
- **Convex:** schema, tables, indexes, realtime queries and mutations for change sets, steps, CAS snapshots, approvals, and the audit ledger (`convex/schema.ts`, `convex/changeSets.ts`, `convex/lib/changeSetOps.ts`, `convex/lib/auth.ts`)
- **WorkOS:** AuthKit request middleware plus sign-in, callback, and sign-out routes in the web app, backed by a WorkOS JWT provider config in Convex (`apps/web/src/start.ts`, `apps/web/src/routes/api/auth/callback.ts`, `apps/web/src/routes/api/auth/sign-out.ts`, `convex/auth.config.ts`)
- **Mastra:** `withSikto(agent)` stages the tool calls of a Mastra agent, and the Billing Ops demo agent runs on `@mastra/core` (`packages/adapters/mastra/src/with-sikto.ts`, `packages/adapters/mastra/src/billing-agent.ts`)
- **Sentry:** server tracing bootstrap, global request and function middleware, a Vite plugin that uploads sourcemaps when an auth token is set, and `@sentry/node` capture of failed commit steps; DSN is optional so keyless runs stay a no-op (`apps/web/instrument.server.mjs`, `apps/web/src/start.ts`, `apps/web/vite.config.ts`, `apps/web/src/lib/sentry-links.ts`, `packages/adapters/mastra/src/observability.ts`, `convex/lib/sentryCapture.ts`, `convex/commitDag.ts`)

## Log

### 2026-12-15 - 5587735
Initialized the Sikto monorepo with the Convex schema for Business PR change sets, steps, read-set CAS snapshots, policy verdicts, approval events, and a per-change-set hash-chained audit ledger (`convex/schema.ts`). Added session queries, a bundle lookup, a draft-change-set mutation, and WorkOS AuthKit JWT provider configuration (`convex/changeSets.ts`, `convex/auth.config.ts`). Convex features: schema, tables, indexes, queries, mutations.

### 2026-12-17 - 02da662
Built the zero-dependency core and shared React UI for staged agent writes. Core: copy-on-write staging overlay with `staged://` symbolic handles and an anti-spoofing resolver, Kahn topological DAG ordering with a three-tier commit barrier, RFC 8785 `planHash`, Ed25519 approval signing/verification, CAS field hashing, three-way diff, and audit-chain helpers (`packages/core/src/cow/`, `packages/core/src/dag/`, `packages/core/src/hash/`, `packages/core/src/signing/`, `packages/core/src/cas/`). UI: transport-agnostic PR inbox, semantic diff viewer, inline step editor, point-of-no-return barrier, three-way conflict modal, live commit DAG, audit ledger, and recovery banner (`packages/ui/src/components/`).

### 2026-12-17 - 2a1948e
Defined the Open SaaS capability registry: `ConnectorManifest` contracts, conditional reversibility-tier resolution, fail-safe defaults, and deterministic simulators for Stripe, Linear, GitHub, and email (Resend/Gmail). Added the Double-Billing Incident four-step scenario with drift, failure, and revert toggles (`packages/registry/src/types.ts`, `packages/registry/src/connectors/`, `packages/registry/src/simulator.ts`).

### 2026-12-17 - 2fc2fc7
Wired WorkOS AuthKit into the TanStack Start web app and added dual-mode RBAC guards to Convex. The web app now has AuthKit request middleware plus sign-in, callback, and sign-out routes (`apps/web/src/start.ts`, `apps/web/src/routes/api/auth/`), and Convex mutations enforce org/actor access while recording CAS snapshots and supporting inline step edits and omissions (`convex/lib/auth.ts`, `convex/changeSets.ts`, `convex/lib/changeSetOps.ts`). Convex features: schema, tables, indexes, queries, mutations.

### 2026-12-18 - 200acc6
Shipped the zero-key developer path: `sikto demo` seeds the Double-Billing Incident offline and serves the shared PR inbox over a local HTTP + SSE server on `:4321`, plus a stdio MCP proxy that stages upstream tool calls and a typed SDK client (`packages/cli/src/command.ts`, `packages/cli/src/server.ts`, `packages/mcp-proxy/src/proxy.ts`, `packages/sdk/src/`).

### 2026-12-18 - 313ff44
Implemented the commit engine in Convex: an atomic approve-and-lock mutation, a commit DAG executor that runs steps in dependency order behind the three-tier barrier, CAS conflict detection against read-set snapshots, a stuck-commit watchdog, and Recovery PR spawning that copies only failed or ambiguous steps (`convex/commitDag.ts`, `convex/commitDagState.ts`, `convex/recovery.ts`). Step dispatch is still simulated by `simulateStepDispatch` (`convex/lib/commitDagOps.ts`); no live SaaS call is made yet. Convex features: actions, scheduled functions.

### 2026-12-18 - 8f48cda
Built the TanStack Start PR inbox end to end, with a sandbox store and a server-side billing agent that stages the Double-Billing Incident. Added Sentry instrumentation: server tracing bootstrap, request and function middleware, and Recovery PR error links (`apps/web/src/`, `apps/web/instrument.server.mjs`, `apps/web/vite.config.ts`). The Mastra adapter is not shipped yet, so Mastra is not listed as a partner.

### 2026-12-25 - eabc8b2
Completed the recovery, revert, and audit-ledger path in Convex: failed steps spawn a Recovery PR, approved change sets can be reverted, and each PR carries a hash-chained audit ledger with `@sentry/node` capture of failed commit steps (`convex/recovery.ts`, `convex/lib/revertOps.ts`, `convex/lib/auditOps.ts`, `convex/lib/sentryCapture.ts`, `convex/audit.ts`, `convex/schema.ts`). Convex features: mutations, actions, scheduled functions.

### 2026-12-25 - 17bdc7e
Added the Mastra adapter and the live Billing Ops demo agent. `withSikto(agent)` wraps every Mastra tool with the CoW staging proxy, gives each `generate()`/`stream()` its own session, and flushes only after a successful run. The "Run Billing Agent (Mastra)" server function runs the agent (deterministic mock model without `OPENAI_API_KEY`), writes the staged plan to Convex as one OPEN Business PR of four steps, and limits public runs to 10 per hour per client. The `@mastra/sentry` exporter is wired for AI Monitoring spans when `SENTRY_DSN` is set (`packages/adapters/mastra/src/`, `apps/web/src/lib/agent-server.ts`, `apps/web/src/lib/agent-run.ts`, `apps/web/src/lib/rate-limit.ts`). Verified live end-to-end runs: with `groq/openai/gpt-oss-120b` the agent staged 4 steps and opened an `OPEN` Business PR through the real Convex mutations, and Sentry AI Monitoring delivered agent, chat, and tool spans. Convex features: mutations, realtime queries.

### 2026-12-25 - 4815944
Put the app online and checked it with `pnpm smoke` (`scripts/smoke.mjs`). The public sandbox now runs on Convex with one isolated session per visitor (`convex/sandbox.ts`), and conflict resolution, reconciliation, and Revert PRs go through Convex mutations instead of a browser-local copy (`convex/changeSets.ts`, `convex/recovery.ts`, `apps/web/src/lib/convex-transport.ts`). WorkOS sign-in is not configured on the live deployment, so it serves Sandbox Mode only. Convex features: mutations, realtime queries, scheduled functions.

### 2026-12-25 - 1803a37
The web app now deploys to Cloudflare Workers from the pipeline: `@cloudflare/vite-plugin` and `apps/web/wrangler.jsonc` replace the Vercel build, and the `convex-deploy` and `web-deploy` jobs in `.github/workflows/pipeline.yml` push Convex production first, then the Worker, then smoke-test it. The push to `main` ran green end to end and `pnpm smoke` passed on `https://sikto-web.maziazi.workers.dev` (`/`, `/docs`, `/audit`). A scripted browser run on the live URL passed all 13 steps against Convex production: agent run, inline edit, production drift, Drop Step, merge, Revert PR, step failure, Recovery PR, and resume. The Sentry link in that run opens the project issue search, not a captured event, because `SENTRY_DSN` is not set on the Worker yet. Convex features: mutations, realtime queries, scheduled functions
