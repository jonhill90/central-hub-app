---
id: D-0009
kind: adr
title: Lay the repository out as several services, host hub-mcp here, and keep no screenshots
status: accepted
date: 2026-12-01
created: 2026-12-01
updated: 2026-12-01
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-01, the date in the record; no time was recorded
  approved-commit: not recorded in this repository
  approval-ref: not recorded in this repository
  approval-names: not recorded in this repository
  check: "taken from the record's own status line (accepted, decider the owner) when it moved to this template on 2026-12-01; no approval message was re-read"
  merged: "first on main in commit dc55043 (2026-12-02T02:03Z); the folder rename to services/mcp followed in 2d06286"
revisit-when: a service leaves for a repository of its own, or the repository goes back to one app at the root
---

# Lay the repository out as several services, host hub-mcp here, and keep no screenshots

## Context and Problem Statement

The repository held one web app at its root. `hub-mcp`, the read-only MCP server for agents, lived in the platform repository's `hosts/hub-mcp/`, although it reads the same fact graph as the web app's facts view. `docs/evidence/` held 22 screenshots, and the root README restated every setting. The decider is the owner.

## Decision Drivers

- **Two runnable units:** a lone app at the root would make the second one an exception.
- **The Central Hub's own code together,** not with the platform's infrastructure.
- **One home per fact** (the owner's `organize-repository` standard).
- **Screenshots are working material, not documentation.**

## Considered Options

1. The `Several services` profile of the owner's `organize-repository` standard (`jonhill90/skills`, `skills/organize-repository`).
2. Keep the web app at the root and leave `hub-mcp` in the platform repository.

## Decision Outcome

Chosen option: **1**. The repository follows the `Several services` profile:

1. The web app moves, with its history, from the root to `services/web/`: its manifest and lock, `Dockerfile`, `.dockerignore`, configs, `catalog/`, `contract/`, `openapi/`, `src/` and `tests/`. It builds, tests and runs from there, and its image's build context is `services/web`.
2. `hub-mcp`, the read-only MCP server for agents, is copied from the platform repository's `hosts/hub-mcp/` to `services/mcp/` (first named `hub-mcp/` there, later renamed; the package `hub_mcp`, the command `hub-mcp` and the token audience `hub-mcp` keep their names), unchanged apart from comments and README lines that named the platform's paths, and its lock: this repository's rule 6 wants every pin at least 14 days old, so `pyproject.toml` sets uv's `exclude-newer` to 14 days back and the lock moved five packages one release back (recorded in `docs/standards/0001-components.md`). Its tests run in CI job `hub-mcp` against PostgreSQL 16, with the platform's image digest. The platform's copy is removed in a later change there; until then the platform's chart still fetches its own copy. That change is [central-hub#1071](https://github.com/jonhill90/central-hub/pull/1071), merged 2026-12-02 UTC: it removed `hosts/hub-mcp/` and pointed the platform's chart at `services/mcp` here.
3. `docs/` stays sorted by kind of document, as in the platform's D-0012: `decisions/`, `specs/`, `standards/`, and now `reference/` for facts you look up, indexed by `docs/README.md`.
4. `docs/evidence/` (22 screenshots and their sha256 list) and `scripts/check-evidence.sh` are removed. The specs that named screenshots now say they were removed; git history keeps them.
5. The root keeps only entry points: `README.md` is short (services, how to run, where new things go, where to start), and its tables of settings, stores, image and API move to `docs/reference/web-app.md` unchanged in meaning.

**Why.** The repository now holds two runnable units, so the standard's `services/<name>/` layout fits; a lone app at the root would make the second one an exception. `hub-mcp` reads the same fact graph as the web app's facts view and belongs with the Central Hub's own code, not with the platform's infrastructure. Screenshots are working material, not documentation: they went stale with each look change, needed a hash list to keep real notebook content out, and no test read them. A root README that restated every setting was where the docs would go stale first (the standard's "one home per fact").

**What else changes.** The check that kept real notebook folder names out of non-test files went with the evidence script: `hub-mcp` must name those folders to refuse them, so the check no longer fits. The public hygiene grep (keys, tailnet names, private addresses) stays and now covers both services. The docs job checks that every relative markdown link resolves (`scripts/check-links.py`). Paths in specs 0001 to 0015 and decisions 0001 to 0008 are kept as written and are under `services/web/` (see `docs/README.md`).

Diagram: [the architecture page](../architecture.md) shows the two services and what each reads.

### Consequences

- Good: each service builds, tests and runs from its own folder, with its own CI job.
- Bad: every build path gained a `services/web` prefix, and CI runs four jobs instead of three.
- Bad: until the platform drops its copy, `hub-mcp` exists twice; a fix made in one place must be made in the other. [central-hub#1071](https://github.com/jonhill90/central-hub/pull/1071) (merged 2026-12-02 UTC) already removed `hosts/hub-mcp/`, so `hub-mcp`'s code now lives only here.

### Confirmation

- CI's four jobs (`app`, `docs`, `hub-mcp`, `image`) each run from their own folder.
- The docs job's link check (`scripts/check-links.py`) passes.

### Exit path

Either service can leave for a repository of its own by moving its folder and its CI job; neither reads the other's files. Going back to one app at the root is the reverse `git mv` of point 1.

## Pros and Cons of the Options

### Option 1: Several services

- Good: two runnable units, each with its own folder and job; `hub-mcp` sits with the code it shares a graph with.
- Bad: every build path changes, and for a while `hub-mcp` exists in two repositories.

### Option 2: Keep the old layout

- Good: no move.
- Bad: the second service is an exception, and `hub-mcp` stays with the platform's infrastructure.

## More Information

- Related: [`docs/README.md`](../README.md), [the web app reference](../reference/web-app.md), [hub-mcp's README](../../services/mcp/README.md), the platform's D-0012.
