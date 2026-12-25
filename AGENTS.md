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
