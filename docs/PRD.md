---
id: PRD
kind: prd
title: Product requirements
status: accepted
created: 2026-11-19
updated: 2026-12-23
---
# Product requirements (one page)

All four services (`services/web`, `services/mcp`, `services/loop-engine`, `services/agent-box`) are built and verified in CI (specs `0001` through `0136`: `81` `done`, `37` `accepted`, `18` `proposed`; app ADRs [`D-0001`](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md)–[`D-0012`](decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md) under full MADR 4 parity, `/signals?view=graph` Execution Graph DAG UI with persisted `depends_on` and `done_gate`, verified OIDC actor attribution and `--mcp-token-env`, opt-in pure-stdlib read-only `code_graph_*` and `memory_*` MCP bridges, live VPS Paperclip fleet visibility via `VpsFleetStrip`, and the ASK-25 grounded capability registry across `hub-mcp`, `/api/v1/capabilities`, and `/systems?view=capabilities`). On c1 (running commit `dbbc3303`, which includes `/signals?view=graph`, verified OIDC actor attribution, `--mcp-token-env`, and opt-in `code_graph_*`; the `#140` `memory_*` bridge is built and merged on `main` and not yet live on c1 per platform D-0074), `hub-mcp` runs with Spec 0082 synergy enabled (`46` tools), authenticates portable VPS Hermes clients via static PKCE `client_id="hub-mcp"`, and pairs with `c1` `facts-db` outbound snapshots into `interoperable-context` (platform D-0075 through D-0077, [platform spec 0025](https://github.com/jonhill90/central-hub/blob/main/docs/specs/0025-portable-hermes-k8s-move-cutover-and-restore.md)). Each "proof" below cites the automated check or live deployment contract that verifies it as of `2026-12-23`.

## Problem

### What it is
Central Hub's application layer: a web cockpit and workbench (`services/web`: `106` OpenAPI operations across `78` paths under `/api/v1` and `38` `page.tsx` UI routes including `/`, `/work`, `/agents`, `/chat`, `/runs`, `/loops`, `/facts`, `/signals` including `?view=graph` Execution Graph DAG, `/systems` including `?view=capabilities`, `/connect` including `/connect/guardrails?view=vault`, `/studio`, `/notebook`, `/dictionary`, `/harness`, `/profile`, and `/developer/api`), an MCP server (`services/mcp`: `39` default tools — `25` read-only and `14` admin-gated — plus `7` Spec 0082 synergy tools enabled on c1 for `46` tools total, and opt-in pure-stdlib read-only `code_graph_*` and `memory_*` extensions), a declarative loop runtime (`services/loop-engine`: `19` bundled loop graphs, checkpointed runner, policy gate, scheduler, live boxes, persisted signals DAG, route-narrowed `--mcp-token-env`, and workbench API), and a hardened sandbox image (`services/agent-box`). Every part is built behind a documented contract with an explicit exit path.

### For whom
The owner, and the agents working on their behalf through the web cockpit, `hub-mcp`, and `loop-engine`'s authenticated HTTP API.

## Goals

### Pillars
Measured against the eight pillars of Central Hub (six industry pillars plus Replaceability and Understandability).

| Pillar | How the app meets it | Proof (exists / planned) |
|---|---|---|
| Reliability | Graceful degradation (`available: false` and honest empty/offline states), fail-closed pressure gate and `changed_files` collision check, checkpointed SQLite/PostgreSQL 16 resume with SHA-256 receipts, bounded timeouts, and SSRF-pinned fetcher | exists: `services/web/tests/` (Vitest suites), `services/loop-engine/tests/` (checkpoint, recovery, pressure gate, saga rollback), `services/mcp/tests/`, and CI `e2e` job (`scripts/e2e_loop_mcp_facts.py` on PostgreSQL 16) |
| Security | OIDC sign-in (`HUB_AUTH=oidc`, PKCE S256, RS256 ID-token checks, group RBAC, provider-swappable via discovery), OAuth bearer verification on `hub-mcp` with static PKCE `client_id="hub-mcp"` (anonymous DCR disabled), verified server-side OIDC actor attribution (`X-Central-Hub-Actor`, anti-spoofing across all 6 task-board write tools and `facts_assert`, fail-closed `forbidden_verified_actor_required`) paired with opt-in route-narrowed `loop-engine serve --mcp-token-env` (platform D-0073 rule 5), read-only `27`-tool allowlisting (zero write tools) on Hermes specialists (`architect`, `researcher`, `curator`, `ops`) vs full `46` tools on `default`, admin-only same-origin write gates, write-only-to-agents Vault with human-only audited reveal (spec 0084, `D-0012`), default-deny MCP gateway with schema-hash pinning (spec 0080, `D-0010`), digest-pinned non-root read-only containers, and zero secrets or private names in the repo | exists: hygiene grep, owner-quote check, OIDC enforcement smoke checks, and `agent-box` container smoke job in `.github/workflows/ci.yml`; `services/web/tests/spec0079-auth-swap.test.ts`; `services/web/tests/vault-workspace.test.ts`; `services/mcp/tests/test_tool_inventory.py` (`test_no_tool_reveals_a_vault_secret`); `services/mcp/tests/test_verified_actor_attribution.py`; `services/loop-engine/tests/test_verified_actor_and_mcp_token.py`; `services/web/tests/capability-registry.test.ts` |
| Operational excellence | Pull requests with docs in the same change, 7-job CI pipeline (`docs`, `app`, `image`, `agent-box`, `hub-mcp`, `loop-engine`, `e2e`), full MADR 4 ADR parity (`docs/decisions/CORRECTIONS.md`, `scripts/check_adr_guards.py`), doc-standards checker, deterministic SVG layout checker, cross-service schema/ontology/graph parity checks, and per-service runbooks | exists: `.github/workflows/ci.yml`, `scripts/check_docs.py`, `scripts/check_adr_guards.py`, `scripts/check-links.py`, `docs/reference/images/build.py --check`, `scripts/test_*.py`, and [`docs/runbooks/README.md`](runbooks/README.md) |
| Cost optimisation | Strict FOSS dependencies only (`STD-0006`), pinned versions (`>= 14` days old), per-agent RPM/token/daily-USD policy gate with append-only `loop.usage_ledger`, and single-container services built from pinned commits | exists: [`docs/standards/0001-components.md`](standards/0001-components.md), `services/web/package-lock.json`, `uv.lock` + hash-verified `requirements.txt` checks in CI (`hub-mcp`, `loop-engine`), `loop-engine` policy-gate tests, and `STD-0006` compliance fields in `services/web/tests/capability-registry.test.ts` |
| Performance efficiency | Read-only SQLite / PostgreSQL 16 readers with 5 s timeouts, bounded graph/table queries (`GRAPH_LIMIT` 1,000; `LIMIT_MAX` 200), non-blocking client fetch for gated VPS proxy (`VpsFleetStrip`), single `IntersectionObserver` + `rAF` loop for `/dictionary` (`2,449` cards), WebGL 1 3D graphs with 2D fallback, and standalone Next.js build | exists: CI `app` job (`npm run build` + standalone server checks), `services/web/tests/facts-pg.test.ts`, `services/web/tests/spec0055.test.ts`, `services/web/tests/vps-visibility.test.ts`, and `scripts/realdata_visual_harness.py` |
| Sustainability | Runs on existing spare cluster capacity on c1 with bounded concurrency (`maxConcurrentRuns: 8`), low resource requests, non-root read-only containers, zero hosted SaaS lock-in, and clean separation from portable Hermes (VPS authoritative; live `c1` K8s move/restore drills and zero-steady-state GKE Autopilot `hermes-autopilot` move drill completed on `2026-12-22` ahead of formal cutover; platform D-0075, D-0076) and zero-cost AST-only `Graphify` + outbound `facts-db` snapshots (platform D-0077) | exists: `jonhill90/central-hub` c1 Helm charts (`central-hub-app`, `hub-mcp`, `loop-engine`, `hermes-agent`), GKE Autopilot `values-gke.yaml` (`replicaCount: 0`), CI `image` and `agent-box` read-only non-root container checks |
| **Replaceability** | Clean seams and exit paths across every layer (table below) | exists: `services/web/tests/seam.test.ts`, `services/web/openapi/hub-api.yaml` (`106` operations) + `services/web/contract/` (`npm run contract` in CI `app` and `image` jobs), `services/web/tests/spec0079-auth-swap.test.ts`, `services/loop-engine/schemas/graph.schema.json`, and [`docs/decisions/README.md`](decisions/README.md) |
| **Understandability** | One-page PRD, living [`architecture.md`](architecture.md), [`reference/web-app.md`](reference/web-app.md) disclosure table, [`glossary.md`](glossary.md), deterministic SVG drawings, and `2,449`-card animated `/dictionary` | exists: `scripts/check_docs.py`, `docs/reference/images/build.py --check`, `scripts/test_reference_images.py`, and [`reference/web-app.md`](reference/web-app.md) |

### Swappable parts and their exit paths

| Part | Contract | Exit path |
|---|---|---|
| Catalog source | `Catalog` type in `services/web/src/lib/types.ts` | Replace `services/web/src/lib/catalog.ts` with an API client; nothing else changes |
| Backend / HTTP API | `services/web/openapi/hub-api.yaml` (`106` operations), `HUB_API_MODE=http`, `services/web/contract/` | Any backend (e.g., Go or Rust) that passes `HUB_API_URL=... npm run contract` |
| Agent sheets & workbench profiles | `catalog/agents/*.md` and `loop.workbench_agents` (`/api/v1/workbench/agents`) | Plain Markdown files and PostgreSQL/SQLite rows; any reader or UI |
| Sign-in (OIDC) | Standard OIDC discovery (`HUB_AUTH=oidc`, `HUB_OIDC_DIR`: `issuer`, `client-secret`, `public-urls`, optional `client-id`, `group-map`) | Swap Keycloak, Dex, Entra ID, or any OIDC issuer by mounting files alone (`services/web/tests/spec0079-auth-swap.test.ts`) |
| Look & workspace shell | CSS variables in `services/web/src/styles/tokens.css` and theme presets in `services/web/src/lib/hub-workspace-doc.ts` | Edit tokens or switch presets (`linear-mono`, `hill90`, `paperclip`, `github`, `azure`, `light`) |
| Runtime containers | `services/web/Dockerfile`, `services/agent-box/Dockerfile`, stock Python + hash-locked `requirements.txt` for `hub-mcp` and `loop-engine` | Any OCI container host or Kubernetes cluster |
| Fact graph & runs reader | `HubApi.facts`, `HubApi.runs`, `/api/v1/facts`, `/api/v1/runs` in `services/web/openapi/hub-api.yaml` | SQLite (`src/lib/facts.ts`), PostgreSQL 16 (`src/lib/facts-pg.ts`, `src/lib/runs-pg.ts`), or another reader behind the same functions; outbound `c1-facts-db` snapshots also export into the portable 4-store `interoperable-context` graph alongside AST-only `Graphify` and `Mem0`+`Qdrant` snapshot portability (platform D-0077) |
| Loop engine & graphs | `services/loop-engine/schemas/graph.schema.json`, `graphs/*.json` (`19` bundled graphs), `sql/loop_schema.sql` | Any runner that reads the published JSON Schema and SQLite/PostgreSQL schema `loop` |
| MCP server & gateway | `services/mcp` (`39` default tools: `25` read-only + `14` admin-gated; `46` on c1 with Spec 0082 synergy enabled; opt-in pure-stdlib read-only `code_graph_*` and `memory_*` bridges; static PKCE `client_id="hub-mcp"` OAuth bearer verification with verified `X-Central-Hub-Actor` attribution and opt-in `--mcp-token-env`; client-side read-only allowlists such as `27` read-only tools for Hermes specialists; default-deny MCP gateway) | Any MCP server implementing the same tool inventory and OAuth bearer contract |
| Secret vault | `LOOP_ENGINE_VAULT_BACKEND` (`k8s-secret`, `openbao`, `file`, `disabled`) and `vault:<namespace>/<slug>` references | Switch backend (e.g., `k8s-secret` to `openbao`) without changing UI or provider/connector rows |

## Success criteria

Every pillar in the table above is backed by an automated check in `.github/workflows/ci.yml` (`7` jobs: `docs`, `app`, `image`, `agent-box`, `hub-mcp`, `loop-engine`, `e2e`) or by the platform repository's c1 deployment charts.

## Non-goals

- Publishing container images or binaries directly from this repository (the platform repository pins commits by full SHA; CI builds and smoke-tests images without pushing).
- Storing private hostnames, IP addresses, secrets, or personal notes in this public repository (`AGENTS.md` rule 3).
- Allowing `services/web` or `services/mcp` to write PostgreSQL directly (all mutations go through `loop-engine`'s authenticated HTTP API; platform D-0073).
- Exposing human Vault credentials or secret reveal routes to AI agents (`hub-mcp` has zero vault/reveal tools; spec 0084).
- Adopting paywalled open-core editions (`STD-0006`).
