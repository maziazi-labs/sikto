# Deploying Sikto

The web app runs on **Cloudflare Workers** (SSR plus static assets). The backend runs on **Convex**.
The pipeline in `.github/workflows/pipeline.yml` uses `maziazi-labs/ci-templates/cd-frontend.yml`.

| Event | Result |
|---|---|
| Pull request from this repository | Preview `pr-<number>` (`wrangler preview`) |
| Push to `main`, or a manual run of the workflow on `main` | Convex functions first (`convex deploy`), then the production web deployment and a smoke test of `https://sikto-web.maziazi.workers.dev` |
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
npx wrangler secret put WORKOS_CLIENT_ID      # optional; see the sign-in note below
npx wrangler secret put WORKOS_API_KEY        # optional; not checked by the sign-in guard
npx wrangler secret put WORKOS_COOKIE_PASSWORD   # at least 32 characters
npx wrangler secret put WORKOS_REDIRECT_URI      # <live URL>/api/auth/callback
```

WorkOS sign-in is optional. The Sign in button appears when `WORKOS_CLIENT_ID`,
`WORKOS_COOKIE_PASSWORD` and `WORKOS_REDIRECT_URI` are set (`isWorkOSConfigured` in
`apps/web/src/lib/env.ts`), and signing in also needs `WORKOS_CLIENT_ID` on Convex. Without those
values the button is hidden and Start and Review work without an account (Sandbox Mode), exactly as
before. `WORKOS_REDIRECT_URI` must be
`https://sikto-web.maziazi.workers.dev/api/auth/callback`, and the same address must be listed as a
redirect URI in the WorkOS dashboard. Also set a default sign-out URI there
(`https://sikto-web.maziazi.workers.dev/`). Pipe each value from the clipboard
(`pbpaste | npx wrangler secret put <NAME>`) so it never appears in a shell history or a chat.

Convex deployment variables, set once on the production deployment (never committed):

```bash
npx convex env set SENTRY_DSN --prod
npx convex env set SENTRY_ENVIRONMENT production --prod
npx convex env set WORKOS_CLIENT_ID --prod   # the default application's client ID, see below
```

The `--prod` commands need a linked Convex project. From a clone that is not linked, use
`--deployment enchanted-dove-416` instead, or the Convex dashboard.

WorkOS puts the client ID of the **default application** of the environment in the `iss` claim of
every access token, even when another application signs the person in. If the Worker uses another
application, the two `WORKOS_CLIENT_ID` values differ. This prints the value Convex needs, at the end
of `issuer`:

```bash
curl -s https://api.workos.com/user_management/<Worker client ID>/.well-known/openid-configuration
```

`convex/auth.config.ts` has no provider without `WORKOS_CLIENT_ID`, so deploy Convex again after
setting it. If sign-in fails, remove the secrets again (`npx wrangler secret delete` for
`WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD` and `WORKOS_REDIRECT_URI`, plus
`npx convex env remove WORKOS_CLIENT_ID --prod`): a broken sign-in button is worse than none.

Without `SENTRY_DSN` on the Convex deployment a failed step still gets an event id, but nothing is
sent, so the Sentry link on the Recovery PR opens an empty search.

Public values live in `apps/web/wrangler.jsonc` (`CONVEX_URL`). `VITE_CONVEX_URL` and
`VITE_SENTRY_ORG_SLUG` (the public Sentry org slug, `sikto`) are inlined at build time by the
`web-deploy` job.

## Convex

The `convex-deploy` job pushes `convex/` to production before the web job, using the repository secret
`CONVEX_DEPLOY_KEY` (a production deploy key from the Convex dashboard, Settings, Deploy Keys):

```bash
pbpaste | gh secret set CONVEX_DEPLOY_KEY --repo maziazi-labs/sikto
```

Without it the job succeeds with a warning and deploys nothing. Manual alternative:
`CONVEX_DEPLOY_KEY=<key> npx convex deploy`.

After setting the secrets, run the workflow once on `main` (Actions, Sikto CI/CD, Run workflow) instead of
pushing an empty commit.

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
