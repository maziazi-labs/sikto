# Build Break partner stack

Generated from https://buildbreak.sh/. Reinstall the skill or download this file again to pick up new partners:
https://raw.githubusercontent.com/waynesutton/buildbreak/main/skills/buildbreak/references/partners.md

Use the id in the `Partner stack` field of `hackathon.md` and the name in the
`Partner evidence` section. The ids match the choices on the Build Break submit form.

| id | Partner | Site | Docs | Agent docs |
|---|---|---|---|---|
| convex | Convex | https://www.convex.dev | https://docs.convex.dev | https://docs.convex.dev/ai/overview |
| workos | WorkOS | https://workos.com | https://workos.com/docs | https://workos.com/docs/agent.txt |
| firecrawl | Firecrawl | https://firecrawl.dev | https://docs.firecrawl.dev | https://docs.firecrawl.dev/ai-onboarding |
| daytona | Daytona | https://daytona.io | https://www.daytona.io/docs | https://www.daytona.io/docs/en/agent-skills |
| treg | Treg | https://treg.to | https://treg.to/docs | https://treg.to/skill.md |
| photon | Photon | https://photon.codes | https://photon.codes/docs | https://photon.codes/docs/skill.md |
| composio | Composio | https://composio.dev | https://docs.composio.dev | https://docs.composio.dev/docs/agent-setup |
| mastra | Mastra | https://mastra.ai | https://mastra.ai/docs | https://mastra.ai/docs/develop |
| assemblyai | AssemblyAI | https://www.assemblyai.com | https://www.assemblyai.com/docs | https://www.assemblyai.com/docs/coding-agent-prompts |
| revyl | Revyl | https://revyl.com | https://docs.revyl.com | https://docs.revyl.com/agents/skills |
| supermemory | Supermemory | https://supermemory.ai | https://supermemory.ai/docs | https://supermemory.ai/docs/agents-and-mcp |
| entire | Entire | https://entire.com | https://docs.entire.com | https://docs.entire.com/learn/skills-overview |
| sentry | Sentry | https://sentry.io | https://docs.sentry.io | https://docs.sentry.io/ai/agent-setup/get-started |
| instabox | Instabox | https://instabox.sh | https://instabox.sh/docs | https://instabox.sh/llms.txt |
| hedra | Hedra | https://www.hedra.com | https://www.hedra.com/docs | https://www.hedra.com/docs/llms.txt |
| anchorbrowser | Anchor Browser | https://anchorbrowser.io | https://docs.anchorbrowser.io/ | https://docs.anchorbrowser.io/skill.md |
| gitcafe | Git Cafe | https://git.cafe/ | https://git.cafe/docs | https://git.cafe/docs/agent-workflows.md |

## Known signals

These are starting points, not the full list. A package or variable name shows
where to look. Source or config that uses it is the proof.

### Convex

- Packages: `convex`, `@convex-dev/*`
- Environment variable names: `CONVEX_DEPLOYMENT`, `VITE_CONVEX_URL`, `NEXT_PUBLIC_CONVEX_URL`
- Files: `convex/`

### WorkOS

- Packages: `@workos-inc/node`, `@workos-inc/authkit-react`, `@workos-inc/authkit-nextjs`, `@convex-dev/workos`, `@convex-dev/workos-authkit`
- Environment variable names: `WORKOS_API_KEY`, `WORKOS_CLIENT_ID`

### Firecrawl

- Packages: `firecrawl`, `@mendable/firecrawl-js`
- Environment variable names: `FIRECRAWL_API_KEY`

### Daytona

- Packages: `@daytona/sdk`, `@daytonaio/sdk`
- Environment variable names: `DAYTONA_API_KEY`

### Treg

- Environment variable names: `TREG_TOKEN`
- API or MCP hosts: `treg.to/mcp`

### Photon

- Packages: `spectrum-ts`, `@photon-ai/imessage-kit`, `@photon-ai/advanced-imessage-kit`, `@photon-ai/convex`, `@photon-ai/api`

### Composio

- Packages: `@composio/core`, `composio-core`
- Environment variable names: `COMPOSIO_API_KEY`

### Mastra

- Packages: `@mastra/core`, `mastra`, `@convex-dev/mastra`

### AssemblyAI

- Packages: `assemblyai`
- Environment variable names: `ASSEMBLYAI_API_KEY`

### Revyl

- Packages: `@revyl/verify`, `revyl-verify`
- Files: `verify.config.ts`, `.revyl/`

### Supermemory

- Packages: `supermemory`, `@supermemory/tools`
- Environment variable names: `SUPERMEMORY_API_KEY`

### Entire

- Files: `.entire/settings.json`, `.entire/`

### Sentry

- Packages: `@sentry/*`
- Environment variable names: `SENTRY_DSN`, `SENTRY_AUTH_TOKEN`

### Instabox

- Environment variable names: `INSTABOX_API_KEY`
- API or MCP hosts: `api.instabox.sh`

### Hedra

- Environment variable names: `HEDRA_API_KEY`
- API or MCP hosts: `api.hedra.com`

### Anchor Browser

- Packages: `anchorbrowser`
- Environment variable names: `ANCHORBROWSER_API_KEY`
- API or MCP hosts: `api.anchorbrowser.io`

### Git Cafe

- API or MCP hosts: `git.cafe/mcp`, `git.cafe`

## Partners without known signals

A partner with no entry above still counts. Look for its site's domain, or its
name as a whole word, in dependencies, imports, checked-in config files, CI
workflows, MCP server entries, and API hosts called from source. Search source
and config only. Docs and blog posts that mention a partner are not proof.
