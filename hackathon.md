# Hackathon log
- **Project:** Sikto
- **Event:** Build Break
- **What it does:** Git-style staging, semantic diffs, CAS merge-conflict detection, and controlled commits for AI agent SaaS mutations.
- **Live app:** https://sikto-web.maziazi.workers.dev
- **Repo:** https://github.com/maziazi-labs/sikto
- **Frontend:** Cloudflare Workers
- **Convex deployment:** https://enchanted-dove-416.convex.cloud
- **Components:** none
- **Partner stack:** convex, workos, mastra, sentry, hedra
- **Convex features:** schema, tables, indexes, queries, mutations, actions, crons, scheduled functions
- **Auth:** WorkOS
- **AI models:** openai/gpt-4o-mini (default for the Mastra Billing Ops agent; mock model when keyless), glm-5.3 (Hedra chat API model for the Hedra agent; scripted plan when keyless), groq/openai/gpt-oss-120b (live run verified via `OPENAI_MODEL`)
- **Started:** 2026-12-15T09:42:46Z
- **Last updated:** 2026-12-28T06:33:39Z

## Partner evidence
- **Convex:** schema, tables, indexes, realtime queries and mutations for change sets, steps, CAS snapshots, approvals, and the audit ledger; one sandbox per visitor with an hourly cleanup cron; cross-tab production drift that turns the open pull request into a conflict; a simulated Hedra wallet conflict; and Hedra v3 actions with approved-step execution and Recovery PRs (`convex/schema.ts`, `convex/changeSets.ts`, `convex/lib/changeSetOps.ts`, `convex/lib/auth.ts`, `convex/sandbox.ts`, `convex/sandboxCleanup.ts`, `convex/crons.ts`, `convex/sandboxProduction.ts`, `convex/hedra.ts`, `convex/lib/hedraClient.ts`, `convex/commitDag.ts`, `convex/recovery.ts`, `convex/audit.ts`)
- **WorkOS:** optional AuthKit sign-in on the live app; Convex verifies the WorkOS access token, approvals are signed with the WorkOS user id, and Audit names the approver. Visitors without an account keep using the sandbox (`convex/auth.config.ts`, `convex/lib/auth.ts`, `apps/web/src/start.ts`, `apps/web/src/lib/auth-server.ts`, `apps/web/src/lib/auth-client.tsx`, `apps/web/src/routes/api/auth/sign-in.ts`, `apps/web/src/routes/api/auth/callback.ts`, `apps/web/src/routes/api/auth/sign-out.ts`)
- **Mastra:** `withSikto(agent)` stages the tool calls of a Mastra agent, and the Billing Ops agent runs on `@mastra/core` and opens the Double-billing case as one Business PR from Start and Review (`packages/adapters/mastra/src/with-sikto.ts`, `packages/adapters/mastra/src/billing-agent.ts`, `apps/web/src/lib/agent-server.ts`, `apps/web/src/lib/agent-run.ts`)
- **Sentry:** server tracing bootstrap, global request and function middleware, a Vite plugin that uploads sourcemaps when an auth token is set, `@sentry/node` capture of failed commit steps, and a Recovery PR link that uses the public org slug `VITE_SENTRY_ORG_SLUG` inlined by `web-deploy`; a DSN is optional so keyless runs stay a no-op, and production events need `SENTRY_DSN` on the Worker and the Convex deployment (`apps/web/instrument.server.mjs`, `apps/web/src/start.ts`, `apps/web/vite.config.ts`, `apps/web/src/lib/sentry-links.ts`, `packages/adapters/mastra/src/observability.ts`, `convex/lib/sentryCapture.ts`, `convex/commitDag.ts`, `.github/workflows/pipeline.yml`, `docs/public/deploy.md`)
- **Hedra:** connector manifest with a cost-aware semantic diff and the campaign scenario; v3 `estimate`, `submitJob` and `getJob` actions with a visitor-supplied key that is never stored; approved-step execution with live status and a Recovery PR; the connect panel with the Simulated/Live badge; the Hedra chat agent; and MCP proxy staging of the paid generate tools (`packages/registry/src/connectors/hedra.ts`, `convex/hedra.ts`, `convex/lib/hedraClient.ts`, `apps/web/src/lib/hedra-agent.ts`, `apps/web/src/lib/hedra-key.ts`, `packages/ui/src/components/HedraConnectPanel.tsx`, `packages/mcp-proxy/src/proxy.ts`). Real-key Hedra jobs are not verified live yet (no Hedra wallet credits)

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
The web app now deploys to Cloudflare Workers from the pipeline (#55, `09e00c9`; #56, `1803a37`): `@cloudflare/vite-plugin` and `apps/web/wrangler.jsonc` replace the Vercel build, and the `convex-deploy` and `web-deploy` jobs in `.github/workflows/pipeline.yml` push Convex production first, then the Worker, then smoke-test it. The push to `main` ran green end to end and `pnpm smoke` passed on `https://sikto-web.maziazi.workers.dev` (`/`, `/docs`, `/audit`). A scripted browser run on the live URL passed all 13 steps against Convex production: agent run, inline edit, production drift, Drop Step, merge, Revert PR, step failure, Recovery PR, and resume. The Sentry link in that run opens the project issue search, not a captured event, because `SENTRY_DSN` is not set on the Worker yet. Convex features: mutations, realtime queries, scheduled functions

### 2026-12-25 - 8136b28
Started release-please at 0.1.0 (#45, `1ccfa23`), added the `previews` block `wrangler preview` requires so pull requests get a preview deployment (#58, `8136b28`), and released 0.1.0 (`9e0ef64`).

### 2026-12-26 - e8d370e
Hardened the public no-login Convex sandbox and added real cross-tab drift. An inline edit now refreshes the stored semantic diff (#60, `8e4d4b5`), each visitor gets one bounded sandbox with an hourly cleanup cron and per-session limits (#62, `b29f76e`), and saving a record in the production tab stores a snapshot that turns the open pull request into a CAS conflict (#63, `e8d370e`). Released 0.2.0 (`bc6659f`), and documented why the web app runs on Cloudflare Workers (#59, `f869172`). Convex features: crons, scheduled functions, mutations, realtime queries (`convex/sandbox.ts`, `convex/sandboxCleanup.ts`, `convex/crons.ts`, `convex/sandboxProduction.ts`, `apps/web/src/lib/convex-transport.ts`).

### 2026-12-26 - f641bcf
Added the Hedra connector manifest with a cost-aware semantic diff and the campaign scenario (#64, `111d1e0`), plus Hedra v3 `estimate`, `submitJob` and `getJob` actions where the visitor supplies their own key and it is never stored (#66, `f641bcf`). Convex features: actions (`packages/registry/src/connectors/hedra.ts`, `convex/hedra.ts`, `convex/lib/hedraClient.ts`, `apps/web/src/lib/hedra-key.ts`).

### 2026-12-26 - 38bb64b
Added the Hedra connect panel with the Simulated/Live mode badge and Sentry key scrubbing (#67, `aced301`), and executed approved Hedra steps with live status and a Recovery PR on failure (#68, `38bb64b`). Released 0.3.0 (`9a2d548`). Convex features: actions, scheduled functions, mutations (`packages/ui/src/components/HedraConnectPanel.tsx`, `convex/hedra.ts`, `convex/commitDag.ts`, `convex/recovery.ts`).

### 2026-12-26 - f77f388
`sikto proxy` now wraps the remote Hedra MCP server behind manifest-bound staging: paid generate tools are staged, `estimate` reads pass through, and unbound write tools are blocked once a Hedra upstream is detected (#69, `5583430`). The Hedra LLM agent plans a campaign through Hedra's own chat API (`POST /v3/chat/completions`, model `glm-5.3`) and stages every tool call into one Business PR (#70, `f77f388`); keyless runs use a scripted plan, and real-key Hedra jobs stay unverified live because there are no wallet credits. Released 0.4.0 (`6ad4db9`). (`packages/mcp-proxy/src/proxy.ts`, `apps/web/src/lib/hedra-agent.ts`)

### 2026-12-26 - 5d15f61
Added the Sikto design source, rules and tokens (#81, `f8bb313`) and put the Hedra campaign first in the campaign design (#86, `5d15f61`). (`DESIGN.md`, `design/tokens.json`, `design/DATA_MAP.md`)

### 2026-12-26 - ac74872
Fixed the 390 px phone overflow, the false empty inbox and the missing favicon (#87, `706ec0d`), refused to approve a recovery while its failed step is still unsettled (#88, `a596269`), and added the simulated Hedra wallet with a conflict and safe recovery (#89, `ac74872`). Convex features: mutations (`apps/web/public/favicon.svg`, `convex/lib/changeSetOps.ts`, `convex/sandboxProduction.ts`, `convex/recovery.ts`).

### 2026-12-26 - c9e3109
Landed the design foundation: tokens generated from the design file, self-hosted IBM Plex fonts, a visible focus ring and 44 px base controls in `@sikto/ui` (#91, `baf1d79`), and recorded the sign-in, approver and service notes in the design (#94, `c9e3109`). (`scripts/build-tokens.mjs`, `packages/ui/src/tokens.css`, `packages/ui/src/components/Button.tsx`)

### 2026-12-26 - 3522f0d
Made the conflict dialog explain itself in plain English (#95, `19c6cba`), brought Production, Audit and Docs onto the design system (#96, `10cbd1a`), and split the home page into Start (`/`) and Review (`/review`) with both cases side by side (#97, `3522f0d`). (`apps/web/src/components/review-screen.tsx`)

### 2026-12-27 - 5711078
Replaced the reference pictures with HTML design pages (#98, `f2f523d`), kept `design/html` out of git (#105, `17a967e`; #106, `53b25b8`), matched the built screens to the design (#99, `46a955c`), and showed each step once with its diff, edit, barrier and live status in `StepRail` (#100, `5711078`). (`packages/ui/src/components/StepRail.tsx`, `apps/web/src/components/review-screen.tsx`)

### 2026-12-27 - 217a60b
The `web-deploy` build command now passes the public Sentry org slug `VITE_SENTRY_ORG_SLUG=sikto` so the Recovery PR Sentry link points at the right project, and `docs/public/deploy.md` lists the Convex `SENTRY_DSN` and `SENTRY_ENVIRONMENT` variables next to the Worker secrets (#101, `217a60b`).

### 2026-12-27 - 3f49264
Added motion that shows what changed: rolling money values in the production slab, a hold-to-approve button for irreversible commits, a status-driven step beam, and the conflict dialog transition, all respecting reduced motion (#102, `3f49264`). (`packages/ui/src/components/MoneyValue.tsx`, `packages/ui/src/components/HoldButton.tsx`, `packages/ui/src/components/StepRail.tsx`)

### 2026-12-27 - 9f10205
Moved the Review header, badges and barrier onto the design tokens and fixed the barrier list markup, dropping the unused conflict panel (#104, `9f10205`).

### 2026-12-27 - c5c25a2
Opening the billing case now runs the Mastra Billing Ops agent and opens its Business PR, falling back to the seeded case on errors or rate limits (#108, `774af87`). Approvals are signed with the verified WorkOS user id when a WorkOS identity is present, with Audit naming the approver (#107, `c5c25a2`); sign-in is not turned on in production yet (#85). (`apps/web/src/lib/agent-run.ts`, `convex/lib/auth.ts`, `convex/auth.config.ts`, `apps/web/src/lib/auth-client.tsx`)

### 2026-12-27 - aaad988
Added the 60-second guide strip above `/review`: four steps that follow the visitor from the opened pull request through the plan edit and the production change to the approval, naming the production target for each case (the wallet balance in the Hedra campaign, the refund in Double-billing) and a hide control that lasts the browser session (#109, `aaad988`). Recorded a new 24.7 s, 1200x720 demo GIF of the redesigned Review: the Hedra campaign opens from Start, a plan edit raises the cost from $3.32 to $6.32, a $1.50 wallet balance in production stops the merge with a wallet conflict, the video job is left out, and the hold-to-approve commit runs the image and voice-over jobs (#112). (`packages/ui/src/components/GuideStrip.tsx`, `apps/web/src/components/review-screen.tsx`, `docs/assets/demo.gif`, `README.md`)

### 2026-12-28 - 43369d7
Released 0.5.0 (`43369d7`, #90) after the Week 2 code landed. The deploy guide now lists the WorkOS sign-in secrets next to the Convex `WORKOS_CLIENT_ID` variable and its redeploy note (#111, `7e2bf21`), following the Week 2 evidence refresh of this log and the README (#110, `a1fd707`). (`docs/public/deploy.md`, `hackathon.md`, `README.md`)

### 2026-12-28 - 5690947
The demo now leads with the $99 refund: the visitor plays the teammate who refunds the charge first, the merge stops at approval, and the merged pull request says the customer was not refunded twice (#116, `5690947`). The Hedra campaign always opens for visitors without a key (#114, `785e6d0`), and its costs follow the Hedra list prices. (`apps/web/src/components/start-screen.tsx`, `apps/web/src/lib/merged-summary.ts`, `packages/registry/src/connectors/hedra.ts`)

### 2026-12-28 - 6d1826e
Rewrote the README around the refund story, with a new recording of the live app, and added the Apache 2.0 license file (#117, `6d1826e`). (`README.md`, `LICENSE`)

### 2026-12-28 - working tree
Turned on WorkOS sign-in in production with deployment settings only, no code change. `WORKOS_CLIENT_ID` on Convex is the default WorkOS application, because that is the token issuer. Sign-in, an approval named in Audit, and sign-out were checked by hand on the live app, and a step made to fail there was delivered to Sentry from Convex. (`docs/public/deploy.md`)
