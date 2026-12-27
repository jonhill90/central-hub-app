---
id: SPEC-0104
kind: spec
title: Agy ACP bridge fix and taste constraint control surface
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0104: Agy ACP bridge fix and taste constraint control surface

## Context

Two operational gaps surfaced after Wave 39:

1. `agy_adapter.py` emitted `--acp` and `--cwd` flags that the installed `agy` CLI does not accept (`acp` is a subcommand, working directory must be passed via `subprocess.Popen(..., cwd=...)`, and non-interactive prompts belong on stdin with `-p --output-format stream-json`). In addition, `IntakeStore` initialized SQLite WAL mode with a 5s timeout and no `busy_timeout`, causing transient lock failures under concurrent writes.
2. Operators need a durable, git-backed Taste & Constraint Ledger (`preferences.yaml` projected into SQLite `loop_preferences`) with automatic stale-constraint decay detection, a bounded `<= 2048`-byte compiled prompt slice, Studio keep/never-again voting, and Visual A/B Decision Cards.

## Approach

- **Fix `agy_adapter.py` and `harness_worker.py`:**
  - Emit `["agy", "acp", ...]` when `acp=True`; reject `--acp` and `--cwd` flags in `extra_flags` or `cwd=` CLI args.
  - Export `validate_cwd()` and `build_agy_invocation() -> (argv, stdin_text, validated_cwd)` so prompts travel over stdin and `cwd` is passed to `subprocess.Popen(..., cwd=validated_cwd, shell=False)`.
  - Use `agy -p --output-format stream-json` for `antigravity` worker dispatch and extract final assistant text cleanly via `extract_stream_json_text()` with plain-text fallback.
- **Harden `IntakeStore` SQLite WAL init (`intake.py`):**
  - Use `timeout=30.0`, set `PRAGMA busy_timeout=30000` immediately, and retry `PRAGMA journal_mode=WAL` up to 5 times on transient `database is locked` errors.
- **Taste & Constraint Ledger (`preferences.yaml`, `preferences.py`, `api.py`):**
  - Store 4 typed buckets (`likes`, `dislikes`, `active_constraints`, `retired_constraints`) in repo-root `preferences.yaml` with atomic write-back and SQLite projection (`loop_preferences` / `loop_decision_cards`).
  - Compute `age_days` and `stale: bool` (`age_days > ttl_days`) for active constraints.
  - Compile a deterministic UTF-8 `compiled_slice` capped strictly at `2048` bytes.
  - Expose `GET/POST /api/v1/preferences`, `POST /api/v1/preferences/{id}/retire`, `POST /api/v1/preferences/{id}/restore`, and `GET/POST /api/v1/decisions/cards`.

## D-0005 6+2 Pillars

- **Reliability:** Retry-guarded WAL init, 30s busy timeout, and atomic YAML write-back.
- **Security:** `shell=False`, stdin prompt passing (no argv leakage), strict flag allowlist, `validate_cwd()` traversal guard, and scrubbed outputs.
- **Operational Excellence:** Real stale-constraint visibility and 1-click retire/restore lifecycle.
- **Cost Optimization:** Pure Python stdlib + SQLite (`$0` extra dependencies).
- **Performance Efficiency:** Bounded `<= 2048`-byte compiled prompt slice and zero external process overhead.
- **Sustainability:** Soft-prune retired constraints instead of silent loss; git-tracked YAML source of truth.
- **Replaceability:** Plain YAML + SQLite schema with standard HTTP+JSON routes.
- **Understandability:** Explicit typed buckets, trade-off summaries on A/B decision cards, and focused unit tests.

## Acceptance criteria

- `pytest -q services/loop-engine/tests/test_intake.py` passes 5 consecutive times with zero lock errors.
- `pytest -q services/loop-engine/tests/test_agy_adapter.py services/loop-engine/tests/test_preferences.py` passes cleanly.
- `python3 scripts/check_docs.py && python3 scripts/check_adr_guards.py` exits `0`.
