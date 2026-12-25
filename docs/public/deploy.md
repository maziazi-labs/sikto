# Deploying Sikto

The web app runs on **Cloudflare Workers** (SSR plus static assets). The backend runs on **Convex**.
The pipeline in `.github/workflows/pipeline.yml` uses `maziazi-labs/ci-templates/cd-frontend.yml`.

| Event | Result |
|---|---|
| Pull request from this repository | Preview `pr-<number>` (`wrangler preview`) |
| Push to `main` | Production deployment, then a smoke test of `https://sikto-web.maziazi.workers.dev` |
| Pull request from a fork | No deployment; Cloudflare secrets are not exposed to forks |

Deployment starts only after `ci gate` is green.

## One-time setup

Repository secrets in `maziazi-labs/sikto`. Until both exist, the pipeline skips the `web-deploy` job and prints a warning (it does not fail):

- `CLOUDFLARE_API_TOKEN` (Workers Scripts: Edit; give it an expiry and record the date)
- `CLOUDFLARE_ACCOUNT_ID`

Set them from the clipboard so the value never appears in a shell history or a chat:

```bash
pbpaste | gh secret set CLOUDFLARE_API_TOKEN --repo maziazi-labs/sikto
pbpaste | gh secret set CLOUDFLARE_ACCOUNT_ID --repo maziazi-labs/sikto
```

Worker runtime secrets, set once per environment (never committed):

```bash
cd apps/web
npx wrangler secret put SENTRY_DSN
npx wrangler secret put OPENAI_API_KEY        # optional; without it the agent uses the mock model
npx wrangler secret put WORKOS_CLIENT_ID      # optional; Workspace Mode only
npx wrangler secret put WORKOS_API_KEY
npx wrangler secret put WORKOS_COOKIE_PASSWORD
```

Public values live in `apps/web/wrangler.jsonc` (`CONVEX_URL`). `VITE_CONVEX_URL` is inlined at build
time by the `web-deploy` job.

## Convex

Convex is not deployed by the web job. After merging a change under `convex/`:

```bash
CONVEX_DEPLOY_KEY=<production deploy key> npx convex deploy
```

## Local checks

```bash
pnpm --filter @sikto/web build                # builds with @cloudflare/vite-plugin
cd apps/web && npx wrangler deploy --dry-run  # prints bundle size, deploys nothing
cd apps/web && pnpm exec vite preview         # runs the build in workerd
SMOKE_URL=http://localhost:4173 pnpm smoke
```

## Known limits

- The server bundle is about 3.9 MiB gzipped (Mastra). That is under the 10 MiB limit of the Workers
  Paid plan but over the 3 MiB limit of the Free plan; deploy fails on a Free account.
- `wrangler preview` is an open beta feature.
- `@cloudflare/vite-plugin` is pinned to `^1`: version 2 no longer reads `wrangler.jsonc` and requires
  `cloudflare.config.ts`.
