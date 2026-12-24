# Hackathon log
- **Project:** Sikto
- **Event:** Build Break
- **What it does:** Git-style staging, semantic diffs, CAS merge-conflict detection, and controlled commits for AI agent SaaS mutations.
- **Live app:** not deployed
- **Repo:** https://github.com/maziazi-labs/sikto
- **Frontend:** not deployed
- **Convex deployment:** not deployed
- **Components:** none
- **Partner stack:** convex, workos, sentry
- **Convex features:** schema, tables, indexes, queries, mutations, actions, scheduled functions
- **Auth:** WorkOS
- **AI models:** none
- **Started:** 2026-12-15T09:42:46Z
- **Last updated:** 2026-12-24T13:02:26Z

## Partner evidence
- **Convex:** schema, tables, indexes, realtime queries and mutations for change sets, steps, CAS snapshots, approvals, and the audit ledger (`convex/schema.ts`, `convex/changeSets.ts`, `convex/lib/changeSetOps.ts`, `convex/lib/auth.ts`)
- **WorkOS:** AuthKit request middleware plus sign-in, callback, and sign-out routes in the web app, backed by a WorkOS JWT provider config in Convex (`apps/web/src/start.ts`, `apps/web/src/routes/api/auth/callback.ts`, `apps/web/src/routes/api/auth/sign-out.ts`, `convex/auth.config.ts`)
- **Sentry:** `@sentry/node` captures a failed commit step with `captureException` + `flush(2000)` and stores the event id on the step (`convex/lib/sentryCapture.ts`, `convex/commitDag.ts`); the web app uses `@sentry/tanstackstart-react` (`apps/web/src/start.ts`, `apps/web/src/lib/sentry-links.ts`). Capture sends events only when `SENTRY_DSN` is set on the Convex deployment; live delivery is not exercised in tests.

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
Added the atomic merge lock and Commit DAG executor. `approveAndLock` verifies `planHash`, signs the approval with Ed25519, locks the change set as `COMMITTING`, and schedules a `"use node"` executor plus a 90s watchdog; the executor re-verifies the signature, runs the CAS pre-flight, and executes steps in Kahn order with `staged://` handle substitution. A stuck step becomes `AMBIGUOUS` and spawns a Recovery PR (`convex/commitDagState.ts`, `convex/commitDag.ts`, `convex/lib/commitDagOps.ts`, `convex/recovery.ts`). Convex features: actions, scheduled functions.

### 2026-12-19 - 8f48cda
Built the end-to-end TanStack Start PR inbox with Sentry instrumentation: sandbox store and transport to Convex, audit and docs routes, and Sentry issue links (`apps/web/src/start.ts`, `apps/web/src/lib/sentry-links.ts`, `apps/web/src/routes/audit.tsx`).

### 2026-12-24 - 08b4f27
Added failure handling and undo for commits. A failed step is captured with `@sentry/node` (`flush(2000)`) and its event id stored on the step, then a child Recovery PR is spawned that inherits the live ids of succeeded steps and never copies skipped dependents, so the outbox email cannot fire twice (`convex/lib/sentryCapture.ts`, `convex/commitDag.ts`, `convex/recovery.ts`). `reconcileStep` resolves `AMBIGUOUS`/`FAILED` steps and `synthesizeRevertPr` stages a Revert PR of Tier 1 inverses in reverse topological order with post-commit CAS preconditions (`convex/recovery.ts`, `convex/lib/revertOps.ts`). Every event is chained in a per-change-set hash-chained audit ledger with a `verifyAuditLedger` query (`convex/audit.ts`, `convex/lib/auditOps.ts`). Convex features: actions, scheduled functions, indexes.
