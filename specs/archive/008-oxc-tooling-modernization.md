---
id: "008"
title: "Oxc tooling modernization"
status: Completed
created: 2026-11-28
updated: 2026-11-28
coordinator: "Codex"
---

# 008 — Oxc tooling modernization

## Context

ESLint and the Obsidian plugin currently provide general TypeScript lint and host-specific rules. CI and releases run the same composite quality gates. The build packages a CommonJS plugin and a standalone Node engine with bundle integrity checks.

## Goal and success criteria

- [x] Use Oxlint for general TypeScript checks and Oxfmt for tooling files. Preserve Obsidian-specific validation.
- [x] Provide a shared local verification command for CI and release jobs.
- [x] Check npm, Marp CLI and Core, and GitHub Actions versions. Verify a clean install and real Marp CLI exports after compatible upgrades.

## Scope and non-goals

Lint, formatting, validation commands, dependency review, and developer documentation. Keep the existing bundler, test runner, and release publishing model.

## Decisions

| Date | Decision | Rationale | Affected workstreams |
| --- | --- | --- | --- |
| 2026-11-28 | Preserve the npm workspace and release artifacts | The standalone Marp engine and plugin bundle already have runtime integrity checks | WS-01, WS-02 |

## Workstreams

| ID | Deliverable | Owner | Status | Dependencies | Verification |
| --- | --- | --- | --- | --- | --- |
| WS-01 | Oxc, Obsidian lint, and CI wiring | Codex | Done | None | Lint, format check, shared verification |
| WS-02 | Dependency and runtime verification | Codex | Done | WS-01 | npm registry checks, real export tests, and production audit |

## Verification

Run the shared verification command, `RUN_REAL_MARP_EXPORTS=1 npm test -- --runInBand`, `npm audit --omit=dev`, and `npm run check:specs`.

## Documentation sync

Document developer commands and rule ownership in `README.md` and `AGENTS.md`.

## Progress and handoff

### 2026-11-28 — Codex — WS-01 and WS-02

- Synchronized local `main` after the export fix merged and started the tooling migration on a separate branch.
- Checked the Core and CLI release channels against the installed and pinned versions.

## Completion summary

Added type-aware Oxlint, retained the Obsidian-specific ESLint rules, and enabled Oxfmt checks for root tooling configuration. Pull requests and releases share `npm run verify`. Developer commands and lint rule ownership are documented in `README.md` and `AGENTS.md`.

Refreshed the transitive lockfile within declared ranges. The installed Marp Core, Marpit, and SVG polyfill and the pinned Marp CLI were current on their respective channels. GitHub Actions pins matched their latest compatible release tags.

A clean install and full verification passed under Node 22.23.2 and 24.20.0. The Node 24 run passed all 280 tests, including real PDF, PDF with notes, PPTX, and HTML exports. The standalone engine rendered math on Node 20.19.0. The release asset scanner and `actionlint` passed, and the production dependency audit reported zero vulnerabilities.
