# Contributing to Sikto

Sikto is Apache-2.0. Contributions are welcome as focused pull requests against
`main`.

## Setup

```bash
git clone https://github.com/maziazi-labs/sikto.git
cd sikto
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env.local
```

Node.js >= 22 and pnpm 9.15 are required. `pnpm dev` starts `convex dev`; the sandbox
UI and the local CLI demo work with an empty `.env.local`.

## Checks

Run the same commands CI runs before opening a pull request:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

Useful scoped variants:

```bash
pnpm --filter @sikto/core test
pnpm --filter @sikto/registry test
pnpm --filter @sikto/ui test
pnpm --filter sikto test        # CLI
pnpm --filter @sikto/web test
```

Every test runs on Vitest. A change that alters behavior needs a test that fails
before the change and passes after it.

## Commits and pull requests

- **Conventional Commits** for commits and PR titles: `feat(scope): ...`,
  `fix(scope): ...`, `docs: ...`, `refactor(scope): ...`, `test(scope): ...`,
  `chore: ...`.
- Never put an issue number in the PR title. Put `Closes #N` in the body.
- One concern per PR. Do not mix a feature, a fix, and a refactor.
- Do not edit versions in `package.json`, `CHANGELOG.md`, or
  `.release-please-manifest.json`, and do not move tags. `release-please` owns them.
- Keep the PR body factual: what changed, evidence (real command output), and known
  residual risk.

## Review flow

1. Open the PR as **Draft** while checks are red or work is incomplete.
2. Make the local checks green, then mark it ready.
3. Request review from the Orca `pr-reviewer` bot. It posts `[BLOCKER]` / `[NIT]`
   findings and applies `ready-to-merge` when the verdict is clean.
4. Fix blockers with surgical edits, re-run the checks, push, and request the next
   review round.
5. A human merges. Contributors do not merge their own PRs or apply
   `ready-to-merge`.

## Add a SaaS connector in 15 minutes

A connector is a declarative manifest, not an SDK wrapper. It tells Sikto how raw MCP
tools map to canonical actions, which actions are reversible, which fields guard
against drift, and how a Revert PR compensates a write.

### 1. Read the contract

`packages/registry/src/types.ts` defines `ConnectorManifest`,
`ActionCapabilitySpec`, and `InverseTemplate`. The important fields:

| Field | Meaning |
|---|---|
| `connector` | Stable id used in `staged://<connector>/...` handles. |
| `mcpToolBindings` | Raw MCP tool name -> canonical action (+ optional arg mapper). |
| `mode` | `READ` or `WRITE`. |
| `reversibilityTier` | Static tier or a function of the arguments. |
| `idempotencyStrategy` | `HEADER_KEY`, `CLIENT_UUID`, `CORRELATION_METADATA`, `CONDITIONAL_GUARD`, or `NONE`. |
| `watchedCasFields` | Fields snapshotted before merge and re-checked for drift. |
| `editableFields` | Payload paths a reviewer may edit inline. |
| `inverseTemplate` | Compensation action built from the before-snapshot. |
| `estimateBlastRadius` | Records/cost summary shown in the PR. |

If any field is unknown, fail safe: default the tier to `IRREVERSIBLE_OUTBOX` and
require a commit barrier.

### 2. Copy an existing manifest

`packages/registry/src/connectors/email.ts` is the best template because it covers a
native draft (Tier 2) and an irreversible send (Tier 3) with editable fields.

```ts
// packages/registry/src/connectors/notion.ts
import type { ConnectorManifest } from "../types.js";

export const notionManifest: ConnectorManifest = {
  connector: "notion",
  version: "1.0.0",
  mcpToolBindings: {
    notion_update_page: { canonicalAction: "pages.update" },
  },
  actions: {
    "pages.update": {
      action: "pages.update",
      mode: "WRITE",
      reversibilityTier: "REVERSIBLE",
      idempotencyStrategy: "CONDITIONAL_GUARD",
      watchedCasFields: ["page.last_edited_time"],
      editableFields: ["properties.title"],
      inverseTemplate: {
        action: "pages.update",
        mapArgsFromBefore: (before) => {
          const page = before as { id: string; title: string };
          return { page_id: page.id, title: page.title };
        },
      },
      estimateBlastRadius: (_before, args) => ({
        affectedRecords: 1,
        summary: `Update Notion page ${String(args.page_id)}.`,
      }),
    },
  },
};
```

### 3. Register the connector

- Re-export the manifest from `packages/registry/src/index.ts`.
- Add a subpath export in `packages/registry/package.json`:
  `"./notion": "./src/connectors/notion.ts"`.
- If the demo should show it, add a step to
  `packages/registry/src/simulator.ts` and a fixture to the scenario.

### 4. Prove it

Add cases to `packages/registry/src/__tests__/connectors.test.ts`:

- every binding resolves through `resolveActionCapability`;
- an argument-dependent tier resolves both ways;
- unknown actions fail safe (`evaluateAction(...).failSafe === true`);
- `inverseTemplate` produces the compensating args from a before-snapshot.

```bash
pnpm --filter @sikto/registry test
pnpm typecheck
```

That is the whole loop: one manifest file, two registration lines, one test file. No
network calls, no credentials, no changes to the core or the UI.

## Reporting bugs

Open an issue with the command you ran, the expected result, the actual result, and
the commit SHA. Never paste `.env` values, API keys, approval signatures, or customer
data into an issue.
