# Sikto

**Git Staging (`git add` / `git diff` / `git commit`) + Terraform `plan`/`apply` for AI Agent SaaS Mutations.**

Let AI agents chain multi-step business tool calls at full speed without mutating production—review one semantic **Business PR**, edit payloads inline, catch **3-Way Business Merge Conflicts** before execution, and merge safely with cryptographic `planHash` verification.

## Architecture
- **Core (`packages/core`):** Zero-dependency TypeScript CoW staging overlay, symbolic handles (`staged://...`), Kahn topological DAG sort, RFC 8785 `planHash`, and Ed25519 verification.
- **Single State & Commit Engine (`convex/`):** Real-time Business PR Inbox, CAS read-set preconditions, atomic `approveAndLock` + watchdog, and per-PR hash-chained `auditLedger`.
- **Web App (`apps/web`):** TanStack Start + Convex + WorkOS AuthKit + Mastra live demo + Sentry observability.

## Quickstart (Development)
```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

## License
Apache-2.0
