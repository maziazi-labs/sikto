# Hackathon log
- **Project:** Sikto
- **Event:** Build Break
- **What it does:** Git-style staging, semantic diffs, CAS merge-conflict detection, and controlled commits for AI agent SaaS mutations.
- **Live app:** not deployed
- **Repo:** https://github.com/maziazi-labs/sikto
- **Frontend:** not deployed
- **Convex deployment:** not deployed
- **Components:** none
- **Partner stack:** convex, workos
- **Convex features:** schema, tables, indexes, queries, mutations
- **Auth:** WorkOS
- **AI models:** none
- **Started:** 2026-12-15T09:30:00Z
- **Last updated:** 2026-12-15T09:30:00Z

## Partner evidence
- **Convex:** schema, indexes, queries, mutations (`convex/schema.ts`, `convex/changeSets.ts`)
- **WorkOS:** optional AuthKit JWT provider configuration reading `WORKOS_CLIENT_ID` (`convex/auth.config.ts`)

## Log

### 2026-12-15 - working tree
Initialized the Sikto monorepo with the core Convex backend schema for Business PR change sets, steps, read-set CAS snapshots, policy verdicts, approval events, and per-change-set hash-chained audit ledger (`convex/schema.ts`). Added initial session queries, bundle lookup, draft creation mutation, and WorkOS AuthKit JWT configuration (`convex/changeSets.ts`, `convex/auth.config.ts`), plus core staged handle types (`packages/core/src/index.ts`). Convex features: schema, tables, indexes, queries, mutations.
