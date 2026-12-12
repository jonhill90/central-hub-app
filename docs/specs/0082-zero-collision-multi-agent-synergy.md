---
id: SPEC-0082
kind: spec
title: Zero-collision multi-agent synergy - workspace leases, handoff packets, central id mint and glossary guard
status: proposed
created: 2026-12-12
updated: 2026-12-12
supersedes: []
superseded-by:
---

# Spec 0082: Zero-collision multi-agent synergy

## Context

Several stateless clients (coding agents on a laptop, verifiers on the agent box, Hermes, OpenClaw, Paperclip and the phone PWA) work the same repositories through hub-mcp and loop-engine. What already exists stops some collisions but leaves four gaps:

| Existing guard | What it prevents | Gap this spec closes |
|---|---|---|
| `dispatch.py` `_conflicts` (spec 0040) | Two dry runs touching the same `changed_files` | A builder editing a git worktree outside `POST /runs` is not checked at all |
| `work_claim` / `work_handoff` (spec 0039) | Two agents overwriting one task row | No branch or path binding, and a handoff carries no git state |
| `note_ids.py new` (notebook) | Duplicate note ids on one machine | Its reservations are machine-local; spec and decision numbers have no central sequence |
| `docs/glossary.md` | Nothing at runtime | No check an agent can call before it writes a title, spec or note |

## Approach

```mermaid
sequenceDiagram
  participant A as Builder client
  participant M as hub-mcp (HUB_MCP_SYNERGY_ENABLED=1)
  participant L as loop-engine (loop.* tables)
  participant B as Verifier client
  A->>M: lease_acquire(repo, branch, paths)
  M->>L: POST /workbench/leases
  L-->>A: 201 lease_id, fencing_token (or 409 branch_lease_conflict / path_overlap_conflict)
  A->>M: id_mint(), glossary_check(text)
  A->>M: handoff_create(..., lease_id)
  M->>L: POST /workbench/handoffs (lease becomes read_verify in the same transaction)
  B->>M: session_resume(handoff_id)
  L-->>B: resume payload, at most 4,000 bytes
```

### 1. Workspace leases (`leases.py`, `loop.workspace_leases`)

- A lease names `repo`, `branch`, `paths` (1 to 200 repo-relative POSIX paths or globs), `mode` (`exclusive_write` or `read_verify`), a TTL of 300 to 7,200 seconds (default 1,800), the holder (the request's `X-Central-Hub-Actor`), an optional `task_id`, `run_id`, `host_label` and `worktree_id`, and a `fencing_token` from one monotonic sequence.
- Paths are normalized: no leading `/`, no `\`, no `..`; a plain path covers everything below it (stored as `<path>/**`). `globs_overlap` decides intersection segment by segment (`**` spans zero or more segments); it is exact when one side is literal and conservative when two wildcard segments meet.
- Rules, in one transaction (`BEGIN IMMEDIATE` on SQLite, `pg_advisory_xact_lock` on PostgreSQL): `exclusive_write` on `main` or `master` is refused (`400 protected_branch_write_refused`); expired leases are reclaimed first; another `exclusive_write` on the same `(repo, branch)` is `409 branch_lease_conflict`; another `exclusive_write` in the same repo with an overlapping glob is `409 path_overlap_conflict` unless `force_reason` is given, which is kept on the lease and in a `collision_override` event. `read_verify` leases never conflict.
- Heartbeat or downgrade (`PATCH`) and release (`DELETE`) are the holder's; another actor needs `force_reason` (`403 lease_holder_mismatch`), and a given `fencing_token` must be current (`409 stale_fencing_token`). A `read_verify` lease is never upgraded (`400 lease_upgrade_refused`).
- Every change is written to `loop.workspace_lease_events` (`acquired`, `heartbeat`, `downgraded`, `released`, `reclaimed`, `collision_override`).

### 2. Handoff packets (`handoffs.py`, `loop.handoff_packets`)

- A packet holds `task_id`, `task_version`, `thread_id`, `from_actor`, `to_agent`, `repo`, `branch`, `base_sha` and `head_sha` (40 hex), sorted `changed_files` (plain paths, at most 500), `diff_sha256`, `check_command`, optional `check_receipt_sha256`, `next_action` (`build`, `verify`, `approve`, `merge`) and `summary_md` (at most 4,000 characters; a credential is refused).
- With `lease_id`, the holder's lease on the same repo and branch becomes `read_verify` in the packet's transaction; a mismatch rolls the packet back (`400 lease_mismatch`).
- `GET /workbench/handoffs/<id>` answers a deterministic resume body of at most 4,000 bytes: changed files are trimmed from the end first, then the summary, each trim flagged.

### 3. Central id mint (`synergy_ids.py`, `loop.minted_ids`)

- `note_id`: `YYYYMMDDhhmmss##`, America/New_York to the second plus a counter 01 to 99 (the notebook tool's format), counter starting at a random place; each candidate is an `INSERT ... ON CONFLICT DO NOTHING`, so concurrent callers in one second get distinct ids and a full second rolls to the next.
- `spec_id` and `decision_id`: a 4-digit number per `repo_slug`, one more than both the last minted and `after` (the highest number the caller sees in git).

### 4. Glossary guard (`glossary.py`)

- `GLOSSARY_PAIRS` mirrors the "Instead of" column of [the glossary](../glossary.md) (contextual forms with a comma are left out); a plain-engineering blocklist adds role-playing-game words. `POST /workbench/glossary/lint` returns each finding with `use_instead`, line and column; `mode: strict` marks findings blocking. No store is needed.

### 5. hub-mcp tools (`synergy.py`)

- Seven tools, registered only when `HUB_MCP_SYNERGY_ENABLED` is exactly `1`, as Paperclip's and the signal radar's are: `lease_list`, `session_resume` and `glossary_check` (read), `lease_acquire`, `lease_release`, `handoff_create` and `id_mint` (admin). The default server keeps its 37 tools. Lease refusals pass their `code` and the lease in the way through `loop_control`.

## Not in scope

- `work_tasks.claim_expires_at` synchronized with a lease heartbeat, and enforcing leases on live `POST /runs`.
- Active leases inside `hub_orient` (its 6,000-byte budget is unchanged).
- Idempotency keys on chat and task writes.

## Acceptance criteria

- Path normalization refuses absolute, `..` and backslash paths, and glob intersection is symmetric (`test_normalize_path*`, `test_globs_overlap_is_deterministic_and_symmetric`).
- `400 protected_branch_write_refused`, `409 branch_lease_conflict`, `409 path_overlap_conflict` with its `force_reason` override, TTL auto-reclaim, holder and fencing checks and monotonic fencing tokens hold on SQLite and PostgreSQL (`test_sqlite_lease_contract`, `test_pg_lease_contract`); twelve concurrent overlapping acquires admit exactly one (`test_sqlite_concurrent_overlapping_acquires_admit_exactly_one`).
- A handoff downgrades its lease atomically, rolls back on a mismatched lease and refuses credentials (`test_sqlite_handoff_contract`, `test_pg_handoff_contract`); the resume body stays at most 4,000 bytes and is deterministic (`test_resume_payload_is_deterministic_and_within_4000_bytes`).
- Same-second parallel `note_id` mints are unique on SQLite and PostgreSQL and roll to the next second after 99 (`test_sqlite_same_second_parallel_note_id_mints_are_unique`, `test_pg_same_second_parallel_note_id_mints_are_unique`, `test_note_id_rolls_to_the_next_second_after_99`); spec and decision numbers are monotonic per repo (`test_*_spec_and_decision_sequences_are_monotonic_per_repo`).
- The glossary table matches the glossary file and the lint names exact replacements (`test_glossary_pairs_stay_in_sync_with_docs_glossary_md`, `test_glossary_lint_flags_deprecated_terms_with_exact_replacements`).
- The HTTP routes answer end to end, and `503` without a synergy store except the glossary (`test_workbench_synergy_routes_end_to_end`, `test_synergy_off_answers_503_but_glossary_still_works`).
- hub-mcp keeps exactly 37 tools by default and adds seven with the switch on (`services/mcp/tests/test_synergy_tools.py`, `test_tool_inventory.py`); `docs/reference/images/build.py --check` reports no drift.
