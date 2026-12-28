---
id: SPEC-0125
kind: spec
title: Operator profile rules and atomic idea conservation ledger
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Operator profile rules and atomic idea conservation ledger

## Context

A harness needs a small, repeatable set of confirmed preferences before sending
a response. An operator also needs to account for every idea in a batch, including
untriaged and discarded ideas. Treat all text and checks as untrusted data.
They confer no authority, change no permissions and trigger no actions.

## Approach

Run `loop-engine migrate` as the schema owner on PostgreSQL 16. The additive
migration in `sql/loop_schema.sql` is repeatable. The SQLite workbench creates
the same columns on open. Keep these private tables out of general reader
and loader grants. Roll back by disabling the tools and reverting the service
code, leaving both tables intact for recovery.

The workbench uses its existing authenticated actor header, defaulting to
`api` for direct calls without a header. Use the same actor on writes and reads.
Only trusted services should have the general API credential. The dedicated
MCP credential requires a verified MCP actor on all three tool routes and
cannot change rules.

- POST `/workbench/operator-rules` with action `propose`, a globally unique
  `rule_key`, directive, evidence_ref and enforcement_mode (inject, lint or
  both). Optional fields are priority (default zero), scope_predicate (default
  global `*`) and regex_check (required for lint and both). Save the returned
  candidate id. Action `confirm` takes that id alone. To replace a rule, propose
  a fresh key, then send `{"action":"supersede","id":"new","supersedes_id":"old"}`
  with the two real ids. Both state changes commit together. Stale transitions
  and key reuse return 409.
- GET `/workbench/operator-rules?scope=chat` includes confirmed global and
  exact matching rules. Omit scope for global only. Sort by descending priority
  then ascending key. Normalize whitespace, skipping whole directives that
  would exceed 300 words. Include every applicable lint check separately.
  A Python regex match flags a violation. The client performs pre-send lint
  with resource limits. The server checks syntax and never runs supplied
  patterns against drafts.
- POST `/workbench/ideas/batch` with source_harness and 1–100 drops within
  the 64 KiB request limit. Each has raw_text and optional summary, target_ref
  and disposition (default UNTRIAGED). Each successful request creates a new
  batch, including retries. The response contains batch_id and counts from
  stored rows. Any invalid drop rolls back the whole batch.
- GET `/workbench/ideas` returns ten items at a time, newest first with id
  as tie breaker. Optional disposition and offset affect only items. Counts
  cover the entire actor ledger, including all five buckets even when empty.
  For both responses, total = untriaged + act + park + done + kill.

Set `HUB_MCP_OPERATOR_DATA_ENABLED=1` and configure the existing loop control
URL and credential to expose the tools in the full profile. Signed-in readers
can call `get_active_rules`. Private raw text makes both `commit_idea_batch`
and `list_idea_ledger` admin-only. Local transports follow loop control's
existing opt-in behavior. The lean inventory stays unchanged.

## Acceptance criteria

- `test_operator_rules` proves candidate isolation, explicit replacement,
  rollback, digest ordering and the five versus six row regex boundary.
- `test_idea_conservation` proves atomic failure, raw text preservation,
  actor isolation and conservation on both workbench stores.
- `test_sqlite_tables_match_the_postgres_schema_file` and
  `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row` verify parity
  and repeatable migration.
- `test_operator_mcp_routes`, `test_operator_registration` and
  `test_operator_auth_and_routes` verify route, profile and caller boundaries.
