# 0009: Lay the repository out as several services, host hub-mcp here, and keep no screenshots

Status: accepted. Date: 2026-12-01. Decider: the owner.

**Decision.** The repository follows the `Several services` profile of the owner's `organize-repository` standard (`jonhill90/skills`, `skills/organize-repository`):

1. The web app moves, with its history, from the root to `services/web/`: its manifest and lock, `Dockerfile`, `.dockerignore`, configs, `catalog/`, `contract/`, `openapi/`, `src/` and `tests/`. It builds, tests and runs from there, and its image's build context is `services/web`.
2. `hub-mcp`, the read-only MCP server for agents, is copied from the platform repository's `hosts/hub-mcp/` to `services/mcp/` (first named `hub-mcp/` there, later renamed; the package `hub_mcp`, the command `hub-mcp` and the token audience `hub-mcp` keep their names), unchanged apart from comments and README lines that named the platform's paths, and its lock: this repository's rule 6 wants every pin at least 14 days old, so `pyproject.toml` sets uv's `exclude-newer` to 14 days back and the lock moved five packages one release back (recorded in `docs/standards/components.md`). Its tests run in CI job `hub-mcp` against PostgreSQL 16, with the platform's image digest. The platform's copy is removed in a later change there; until then the platform's chart still fetches its own copy.
3. `docs/` stays sorted by kind of document, as in the platform's D-0012: `decisions/`, `specs/`, `standards/`, and now `reference/` for facts you look up, indexed by `docs/README.md`.
4. `docs/evidence/` (22 screenshots and their sha256 list) and `scripts/check-evidence.sh` are removed. The specs that named screenshots now say they were removed; git history keeps them.
5. The root keeps only entry points: `README.md` is short (services, how to run, where new things go, where to start), and its tables of settings, stores, image and API move to `docs/reference/web-app.md` unchanged in meaning.

**Why.** The repository now holds two runnable units, so the standard's `services/<name>/` layout fits; a lone app at the root would make the second one an exception. `hub-mcp` reads the same fact graph as the web app's facts view and belongs with the Central Hub's own code, not with the platform's infrastructure. Screenshots are working material, not documentation: they went stale with each look change, needed a hash list to keep real notebook content out, and no test read them. A root README that restated every setting was where the docs would go stale first (the standard's "one home per fact").

**What else changes.** The check that kept real notebook folder names out of non-test files went with the evidence script: `hub-mcp` must name those folders to refuse them, so the check no longer fits. The public hygiene grep (keys, tailnet names, private addresses) stays and now covers both services. The docs job checks that every relative markdown link resolves (`scripts/check-links.py`). Paths in specs 0001 to 0015 and decisions 0001 to 0008 are kept as written and are under `services/web/` (see `docs/README.md`).

**Cost.** Every build path gained a `services/web` prefix, and CI runs four jobs instead of three. Until the platform drops its copy, `hub-mcp` exists twice; a fix made in one place must be made in the other.

**Exit path.** Either service can leave for a repository of its own by moving its folder and its CI job; neither reads the other's files. Going back to one app at the root is the reverse `git mv` of point 1.
