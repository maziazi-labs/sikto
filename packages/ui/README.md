# `@sikto/ui`

Pure **React 19 + Tailwind** component library for the Sikto Business PR
surfaces. The package has **no backend dependency**: every server interaction
goes through the `SiktoTransport` contract, so the exact same components render
in a TanStack Start SSR app (`apps/web`), in a static Vite SPA (CLI), and in a
Tauri v2 static bundle (desktop).

## Install

```bash
pnpm add @sikto/ui react react-dom
```

`react` and `react-dom` (`^19`) are peer dependencies. At runtime the library
uses two small MIT dependencies: `motion` for the conflict dialog and
`number-flow` for rolling money digits.

## Transport contract

```tsx
import { SiktoTransportProvider, type SiktoTransport } from "@sikto/ui";

const transport: SiktoTransport = {
  listChangeSets: async () => [...],
  getChangeSet: async (changeSetId) => ({ changeSet, steps, diff, audit }),
  updateStepArgs: async (changeSetId, stepKey, patch) => ({ revision: 2, planHash: "…" }),
  resolveConflict: async (changeSetId, stepKey, resolution) => {},
  reconcileStep: async (changeSetId, stepKey, decision) => {},
  approveAndLock: async (changeSetId, expectedPlanHash) => {},
  subscribe: (listener) => unsubscribe,
};

<SiktoTransportProvider transport={transport}>
  <PrInboxList />
</SiktoTransportProvider>;
```

The web app implements the contract with Convex, the CLI and the desktop app
implement it with the local HTTP/SSE API on `http://localhost:4321`.

## Components

| Component | Purpose |
|---|---|
| `PrInboxList` | Business PR inbox with status badges (`OPEN`, `CONFLICT`, `COMMITTING`, `MERGED`, `PARTIAL_FAILED`), flavour badges (`NORMAL`, `REVERT`, `RECOVERY`), revision `v1` / `v2`, tier and cost. |
| `SemanticDiffViewer` | Field-level `- old` / `+ new` diff, `{{step_3.id}}` substitution chips, estimated cost badge. |
| `InlineStepEditor` | Inline argument editing, omit toggle, `planHash` change indicator (`v1 → v2`). |
| `PointOfNoReturnBarrier` | Red barrier line separating Tier 1 reversible steps from the Tier 3 irreversible outbox, with the lossy-fee warning. |
| `ThreeWayConflictModal` | Snapshot vs production vs agent-plan table plus `Drop Step`, `Re-run Agent`, and `Force Apply (Admin Only)`. |
| `CommitDagLiveView` | Live step-by-step execution status and `staged://… → re_live_…` handle resolution. |
| `RecoveryPrBanner` | Sentry issue deep link, `AMBIGUOUS` reconciliation actions, resume and revert. |
| `AuditLedgerView` | Hash-chained ledger with chain verification and Ed25519 signature badges. |

## Tailwind setup

The components ship Tailwind utility classes as plain strings. Either use the
prebuilt stylesheet:

```ts
import "@sikto/ui/styles.css";
```

…or let your own Tailwind build scan the package source:

```css
@import "tailwindcss";
@source "../../packages/ui/src";
```

## Scripts

```bash
pnpm --filter @sikto/ui typecheck   # tsc --noEmit
pnpm --filter @sikto/ui test        # vitest run (40 render/unit tests)
pnpm --filter @sikto/ui build       # ESM lib + types + CSS + static demo SPA + SSR bundle
pnpm --filter @sikto/ui check:purity
```

`check:purity` fails the build when a runtime source imports
`@tanstack/react-start`, `convex/react`, `node:*`, or `@sikto/core` — the
guarantee that the package stays bundleable for SSR, a static SPA, and the
desktop shell.

## License

Apache-2.0
