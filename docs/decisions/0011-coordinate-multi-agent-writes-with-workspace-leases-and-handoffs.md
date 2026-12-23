---
id: D-0011
kind: adr
title: Coordinate multi-agent repository writes with loop-engine workspace leases, handoff packets, ID minting and glossary checks
status: accepted
date: 2026-12-12
created: 2026-12-23
updated: 2026-12-23
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-12
  approved-commit: b6b552fdb7a55c913e78b20cfb392d8be522290e
  approval-ref: PR #111 (spec 0082) and PR #124 (cedb76f, loop_schema.sql mirror)
  approval-names: "PR #111 (spec 0082, commit b6b552f) and PR #124 (commit cedb76f)"
  check: "merged on main in commits b6b552f (2026-12-12) and cedb76f (2026-12-13) with CI passing; promoted from spec 0082 to ADR on 2026-12-23"
  merged: "merged on main as b6b552f (2026-12-12T08:27:54Z) and cedb76f (2026-12-14T01:52:02Z)"
revisit-when: lease enforcement is wired directly into live POST /runs or task claims, or coordination moves to a dedicated lock service
---

# Coordinate multi-agent repository writes with loop-engine workspace leases, handoff packets, ID minting and glossary checks

## Context and Problem Statement

Multiple stateless agent clients (laptop coding harnesses, agent box verifiers, VPS Hermes/OpenClaw/Paperclip, and the phone web app) work across the same repositories. Earlier guards stopped only overlapping `POST /runs` dry runs (`dispatch.py`) and concurrent task-row edits (`work_claim` / `work_handoff`). Nothing prevented two builders in separate worktrees from colliding on a branch or overlapping file globs, handing off work without exact git SHAs, minting duplicate IDs across machines, or drifting from `docs/glossary.md`.

## Decision Drivers

- **Zero-collision multi-host writes:** branch and path-glob mutual exclusion must work across laptops, the agent box, and VPS/cluster clients without relying on shared local disk.
- **Deterministic cross-client handoffs:** a builder must hand a verifier exact git SHAs, changed files, diff hash, and check receipt in a bounded payload while downgrading its write lease atomically.
- **Single database writer (`platform D-0073`):** `loop-engine` remains the sole writer to PostgreSQL schema `loop` (with SQLite parity for local dev/tests); `hub-mcp` calls `loop-engine` over HTTP and keeps its default tool inventory unchanged unless opted in.
- **Zero new dependencies (`AGENTS.md` rule 6):** standard library plus existing `psycopg` only.

## Considered Options

1. Add transactional synergy tables and HTTP routes in `loop-engine` (`leases.py`, `handoffs.py`, `synergy_ids.py`, `glossary.py`, `synergy.py`) and expose 7 opt-in MCP tools in `hub-mcp` behind `HUB_MCP_SYNERGY_ENABLED=1`.
2. Coordinate by convention using git branch names, local filesystem locks, or GitHub PR labels.
3. Run a separate external lock service (such as etcd or Redis) dedicated to agent leases and ID sequences.

## Decision Outcome

Chosen option: **1**. `loop-engine` owns the durable multi-agent synergy state in schema `loop` (mirrored in SQLite), and `hub-mcp` exposes 7 opt-in tools over `loop_control` ([spec 0082](../specs/0082-zero-collision-multi-agent-synergy.md), merged in PR #111 `b6b552f` and mirrored into `sql/loop_schema.sql` in PR #124 `cedb76f`).

- **Workspace leases (`services/loop-engine/src/loop_engine/leases.py`, `loop.workspace_leases`, `loop.workspace_lease_events`):** TTL-fenced leases (300–7,200 s, default 1,800 s) with monotonic `fencing_token` values evaluated in one transaction (`BEGIN IMMEDIATE` on SQLite, `pg_advisory_xact_lock` on PostgreSQL). `exclusive_write` on `main` or `master` is refused (`400 protected_branch_write_refused`); expired leases are reclaimed before checks; branch collisions return `409 branch_lease_conflict`; overlapping normalized path globs return `409 path_overlap_conflict` unless an audited `force_reason` override is recorded. `read_verify` leases never conflict and cannot be upgraded (`400 lease_upgrade_refused`).
- **Handoff packets (`services/loop-engine/src/loop_engine/handoffs.py`, `loop.handoff_packets`):** immutable `hp-*` packets carrying `task_id`, `repo`, `branch`, 40-hex `base_sha`/`head_sha`, sorted `changed_files`, `diff_sha256`, `check_command`, optional `check_receipt_sha256`, `next_action`, and credential-checked `summary_md`. When `lease_id` is supplied, the holder's lease downgrades to `read_verify` in the same transaction (`400 lease_mismatch` rolls back). `GET /workbench/handoffs/<id>` returns a deterministic resume payload capped at 4,000 bytes.
- **Central ID mint (`services/loop-engine/src/loop_engine/synergy_ids.py`, `loop.minted_ids`, `loop.synergy_sequences`):** concurrent-safe `note_id` (`YYYYMMDDhhmmss##` America/New_York with `ON CONFLICT DO NOTHING` rollover) and monotonic per-repo 4-digit `spec_id` / `decision_id`.
- **Glossary guard (`services/loop-engine/src/loop_engine/glossary.py`):** stateless lint synced with `docs/glossary.md` plus a plain-engineering blocklist (`POST /workbench/glossary/lint`).
- **Opt-in `hub-mcp` tools (`services/mcp/src/hub_mcp/synergy.py`, `services/mcp/src/hub_mcp/server.py`):** registered only when `HUB_MCP_SYNERGY_ENABLED=1` — three read-only (`lease_list`, `session_resume`, `glossary_check`) and four admin-gated (`lease_acquire`, `lease_release`, `handoff_create`, `id_mint`), all routed through `loop_control._control` with `X-Central-Hub-Actor`.

Diagram: [spec 0082](../specs/0082-zero-collision-multi-agent-synergy.md) shows the acquire, mint/lint, handoff, and resume sequence across clients, `hub-mcp`, and `loop-engine`.

### Consequences

- Good: concurrent builders across laptops, the agent box, and VPS/cluster harnesses share one transactional lease, handoff, and ID authority on existing PostgreSQL 16 (`facts-db`).
- Good: `hub-mcp`'s default tool contract stays untouched when `HUB_MCP_SYNERGY_ENABLED` is unset, and `hub-mcp` still never writes a database.
- Bad: lease participation is cooperative for external clients until live `POST /runs` dispatch and `work_tasks.claim_expires_at` heartbeats integrate with leases.
- Bad: adds five tables to `services/loop-engine/sql/loop_schema.sql` (and its byte-identical test copy `services/mcp/tests/loop_schema.sql`).

### Confirmation

- Contract and concurrency tests in `services/loop-engine/tests/test_synergy.py`, `services/loop-engine/tests/test_loop_schema_pg.py`, `services/loop-engine/tests/test_checkpoint.py`, `services/mcp/tests/test_synergy_tools.py`, and `services/mcp/tests/test_tool_inventory.py` run in CI (`loop-engine`, `hub-mcp`, and `docs` schema-parity jobs).
- Deployment status (platform D-0074): built and merged on `main` (`b6b552f`, `cedb76f`). As documented in [the architecture page](../architecture.md), `c1`'s `hub-mcp` chart enables `HUB_MCP_SYNERGY_ENABLED=1` alongside `loopControl` (46 tools on `c1`); enforcing leases on live `POST /runs` remains out of scope.

### Exit path

Unset `HUB_MCP_SYNERGY_ENABLED` on `hub-mcp` to remove all 7 tools immediately and revert to the default tool surface. In `loop-engine`, the five synergy tables (`loop.workspace_leases`, `loop.workspace_lease_events`, `loop.handoff_packets`, `loop.minted_ids`, `loop.synergy_sequences`) have no foreign keys from core runs, tasks, or runtime facts; the `/workbench/{leases,handoffs,ids/mint,glossary}` routes and tables can be dropped or swapped for an external coordinator without affecting runs, tasks, or the fact graph.

## Pros and Cons of the Options

### Option 1: Transactional synergy store in `loop-engine` + opt-in `hub-mcp` tools

- Good: reuses existing PostgreSQL 16 transactions, `X-Central-Hub-Actor` attribution, and `loop_control` auth with zero new infrastructure or packages.
- Bad: adds schema surface to `loop_schema.sql` and requires clients to opt into calling the lease tools.

### Option 2: Conventions, local locks, or GitHub labels

- Good: zero code in `loop-engine` or `hub-mcp`.
- Bad: local locks do not cross machines, and GitHub labels lack atomic path-glob conflict detection, TTL auto-reclaim, fencing tokens, and sub-second ID minting.

### Option 3: Dedicated external lock service (etcd / Redis)

- Good: purpose-built lock primitives.
- Bad: introduces a new stateful service to operate, secure, and back up on `c1` when `facts-db` PostgreSQL 16 already handles `loop-engine`'s transactional state.

## More Information

- Related: [spec 0082](../specs/0082-zero-collision-multi-agent-synergy.md), [the architecture page](../architecture.md), [the glossary](../glossary.md), [hub-mcp's README](../../services/mcp/README.md).
