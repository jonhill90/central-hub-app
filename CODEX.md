# Central Hub App — Agent Codex (`CODEX.md`)

Compact, machine-checked architectural and operational context for coding agents working in `central-hub-app`. Kept strictly under `10,240` bytes (`scripts/codex_lint.py`).

## Canonical Links

- Working rules: [`AGENTS.md`](AGENTS.md)
- Machine-readable glossary: [`glossary.yaml`](glossary.yaml)
- Human glossary: [`docs/glossary.md`](docs/glossary.md)
- Architecture overview: [`docs/architecture.md`](docs/architecture.md)
- Zoomable C4 model: [`docs/architecture/central-hub.likec4`](docs/architecture/central-hub.likec4)
- Component register & exit paths: [`docs/standards/0001-components.md`](docs/standards/0001-components.md)
- Trust breadcrumbs ledger: [`docs/TRUSTED_LEDGER.json`](docs/TRUSTED_LEDGER.json)
- Wave 42 spec: [`docs/specs/0106-project-codex-static-arch-guards-and-likec4-map.md`](docs/specs/0106-project-codex-static-arch-guards-and-likec4-map.md)
- Wave 42 ADR: [`docs/decisions/0029-adopt-codex-md-static-boundary-guards-and-likec4.md`](docs/decisions/0029-adopt-codex-md-static-boundary-guards-and-likec4.md)
- Decisions index: [`docs/decisions/README.md`](docs/decisions/README.md)

## Active Preferences Slice

Compiled from [`preferences.yaml`](preferences.yaml) (`likes`, `dislikes`, `active_constraints` only; `retired_constraints` excluded; strictly `<= 2,048` bytes).

<!-- preferences:start -->
### Likes
- (`like-visual-first`, global) Lead status and architecture updates with a crisp table or diagram before prose.
- (`like-foss-only`, platform) Prefer strict FOSS tools with clear exit paths over open-core paywalled editions.
- (`like-isolated-worktrees`, workflow) Run parallel edits in isolated git worktrees and clean up after squash-merge.

### Dislikes
- (`dislike-walls-of-text`, global) Avoid long narrative walls of text when a compact summary table conveys the facts.
- (`dislike-busywork-waves`, workflow) Do not invent filler waves or open polish PRs when real signals are complete.

### Active Constraints
- (`constraint-no-raw-ips`, infra) Always reference services by private DNS hostname rather than raw IP addresses.
- (`constraint-zero-extra-spend`, budget) Keep lab experiments within zero extra spend and free/open-weight tiers only.
- (`constraint-legacy-csv-export`, reporting) Preserve legacy CSV column ordering for weekly status digest exports.
<!-- preferences:end -->

## Module Boundaries (Enforced in CI)

| Surface | Guard Config | Rule Summary |
|---|---|---|
| `services/web/src` | [`services/web/.dependency-cruiser.cjs`](services/web/.dependency-cruiser.cjs) | `src/components/` cannot import Node/DB/server readers; `src/app/` routes through `src/lib/hub.ts`; only `src/lib/facts-pg.ts` imports `pg`. |
| `services/loop-engine/src` | [`services/loop-engine/.importlinter`](services/loop-engine/.importlinter) | Domain/store/adapter modules cannot import `loop_engine.api` or `loop_engine.cli`. |
| `docs/architecture/` | [`docs/architecture/central-hub.likec4`](docs/architecture/central-hub.likec4) | Validated by `likec4` CLI; public-safe C4 model only. |
| Codex & glossary | `scripts/codex_lint.py` | Size caps (`CODEX.md <= 10,240B`, active preferences `<= 2,048B`), `glossary.yaml` parity, link checks, pop-culture/RPG/D-0013 leak scan. |

## Core Invariants

1. **Strict FOSS & Exit Paths:** Every dependency and CI tool must use an approved FOSS license and document its exit path in `docs/standards/0001-components.md`.
2. **Public-Safe Docs:** Never commit private hostnames, private IP addresses, local home directory paths, secrets, or owner quotes.
3. **Plain Engineering Terms:** Use canonical terms from `glossary.yaml` / `docs/glossary.md`; avoid deprecated synonyms, RPG terms, and pop-culture assistant aliases.
4. **One Data Seam:** Pages and UI components read through `src/lib/hub.ts` and `/api/v1/*`; `hub-mcp` calls `loop-engine` over HTTP only.
5. **Spec & ADR Parity:** New subsystems, API surfaces, auth modes, or security boundaries require a matching `SPEC-NNNN` and/or MADR 4 ADR in the same pull request.

## Empirical Tool-Routing Table (`BENCH-001`)

Measured (`max_iterations = 2`, external deterministic grading):

| Job Class | Default Harness | Guardrail / Fallback | Measured Signal |
|---|---|---|---|
| Stateless diff/security audit | `hermes` / `claude -p` / `codex exec -s read-only` | Add `--skip-git-repo-check` outside git root | `2/2` bugs in `11–19s` (`agy`: `27s`) |
| Live root-cause debug | `claude -p` | `agy -p` (single-thread) | `94` tests pass in `68s` (`agy`: `79s`) |
| Small 3-file multi-slice | `agy -p` (single-thread) | `1` worktree per parallel worker | `3/3` pass in `77s`; shared-wt 3x `agy` timed out |
| Headless Linux VM | `codex exec -s read-only` | `claude -p --allowedTools` | `8.6s` JSON+lint pass (`agy` unauth / `hermes` absent) |
| Frontend UI + Playwright | `claude -p` / `agy -p` + hermetic `npm ci` | External 6-point browser gate | Symlinked `node_modules` fails Turbopack |

## A/B Bake-Off Winners (`W51`)

- Local bus JSONL `0.081ms` vs Tailnet HTTPS RTT `25-30ms` (`401` auth gate).
- Mac parallel subagents `11.5s` / `run_workflow` `7.89s` vs remote Linux `t3 --worktree` `16.0s` (full isolation).

## Hub-Brain Recall & Radar (`W52`, `SPEC-0115`, `D-0038`)

- Pure-stdlib SQLite WAL + FTS5 engine with optional dense RRF fusion and BM25 fallback (`services/loop-engine/src/loop_engine/hub_brain.py`).
- Endpoints: `POST /api/v1/brain/index` (actor required), `GET /api/v1/brain/search`, `GET /api/v1/brain/stats`, `GET /api/v1/brain/radar`.
- Opt-in `hub-mcp` tools (`HUB_MCP_BRAIN_ENABLED=1`): `brain_search`, `brain_radar` (HTTP-only).

## Interactive Screens, Live Triggers & Pack Actions (`W54`, `SPEC-0117`, `D-0040`)

- 4-mode `/screens` mounts native `BoxTerminal.tsx` in Terminal tiles, verifies Browser/Desktop/App transports with `delegate_human` takeover, emits zero fake active sessions on failed probes, and preserves `mode`/`sessions` telemetry.
- `trigger_bus` subscribes `pr.merged`, `signal.created`, `pack.degraded`, `trust.expired`, and `brain.contradiction` with idempotent event-ID dedup (`GET /api/v1/triggers/subscriptions`, `POST /api/v1/triggers/test-fire`).
- `/graphs` provides visual node/edge authoring, live cycle/reachability validation, `POST /api/v1/graphs` save, 1-click launch, and a Trigger Subscriptions panel.
- Pack actions expose `POST /api/v1/packs/{pack_id}/actions/{action}` + `hub-mcp` `pack_action` (HTTP-only); PG/Valkey probes split `cli_ready` from `service_live`; CI publishes `ghcr.io/jonhill90/central-hub-box-watch` by digest for `LOOP_ENGINE_BOX_WATCH_IMAGE`.

## X Radar, Stage 10 Sanitizer, Trace UI & Output Compactor (`W56`, `SPEC-0119`, `D-0042`)

- Deterministic X/social distiller deduplicates items and routes noise vs radar signals without paid scraping APIs.
- Stage 10 tool-output sanitizer flags and quarantines prompt-injection markers while preserving benign payloads.
- `affectui`-inspired trace/handoff view surfaces actor, step timing, status, and verification links cleanly.
- `scripts/compact-output.sh` delegates to MIT `ztk` when on `PATH` and falls back to bounded deduplication/truncation preserving exit codes.
