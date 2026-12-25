# AGENTS.md — Sikto (`maziazi-labs/sikto`)

## Project Overview
Sikto is an open-source (Apache 2.0) Git-style staging, semantic diff, CAS merge-conflict detection, and controlled commit layer for AI agent SaaS mutations, powered by Convex.

## Commits and releases
- Use Conventional Commits for every commit and every pull request title.
- Never write an issue number such as (#12) in a PR title; put `Closes #12` in the PR body.
- Never edit version numbers in `package.json`, `CHANGELOG.md`, or `.release-please-manifest.json`, and never move git tags. `release-please` owns them.
- Keep feature (`feat`), bug-fix (`fix`), and refactor changes in separate PRs when possible.

## Build Break Build Log
- Keep `hackathon.md` updated using `.agents/skills/buildbreak/SKILL.md` and its references (`log-format.md`, `partners.md`).
- Only list partners with checked-in code or configuration evidence; never leak secrets or real email addresses into `hackathon.md`.

## Markdown Hygiene
- Scratch, brainstorm, and ideation `.md` files are ignored by default in `.gitignore`.
- Place public repo documentation under `docs/public/`, package READMEs under `packages/**/README.md` or `apps/**/README.md`, or keep root standard files (`README.md`, `CHANGELOG.md`, `CONTRIBUTING.md`, `SECURITY.md`, `AGENTS.md`, `hackathon.md`).

<!-- BEGIN:convex-agent-rules -->

## This is NOT the Convex you know

<!-- prettier-ignore -->
This version of Convex may differ from your training data: APIs, conventions and
recommended components may all have changed. Before writing any Convex code,
read `node_modules/convex/docs/what-to-use-when.md` first, then the relevant
guide in `node_modules/convex/docs/`. They match the installed version.

`node_modules/convex/docs/index.md` lists every page.

`npx convex dev` adds this block back if it's removed, so commit it with your
work.

<!-- To turn this off, run npx convex ai-files disable. -->
<!-- END:convex-agent-rules -->
