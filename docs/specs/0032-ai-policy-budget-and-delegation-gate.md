---
id: SPEC-0032
kind: spec
title: An AI policy gate in loop-engine, with deny-all policies, delegation that only narrows, a usage ledger without Redis, counted write gaps and disclosed truncation
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #38, commit bbf5268"
done-evidence: "PR #38, commit bbf5268"
supersedes: []
superseded-by:
---

# Spec 0032: the AI policy, budget and delegation gate

## Context

`loop-engine` sends worker and judge nodes to a model through `OmniRouteAdapter` ([spec 0019](0019-loop-engine-runtime-and-checkpoints.md)). Nothing in front of that call says which models a principal may use, how many calls a minute, or how many tokens or dollars a day. Nothing narrows what a sub-agent may do either. A step records its tokens, but nothing adds them up per principal or refuses a call when the budget is spent.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for a policy gate with five parts. It adapts patterns from an audit of an earlier app of the owner's: a deny-all policy chain, RPM and daily budgets computed from a usage table with no Redis, delegation that only narrows, a counted `usage_write_gaps`, and disclosed truncation. The brief required no new dependency and kept each service apart (AGENTS.md rule 9):

- a policy that allows nothing until it names what it allows;
- delegation in which a child's scope is a subset of its parent's;
- an append-only usage ledger, on SQLite and on PostgreSQL 16, that the budget is read from;
- a gate that refuses on any error reading that ledger, and counts, never hides, a usage row it could not write;
- truncation that always says it cut, and how much.

## Approach

All of it is in `services/loop-engine/src/loop_engine/policy_gate.py`, standard library only, except `PgUsageLedger`, which is in `pg_checkpoint.py` so that module stays the only one importing psycopg.

### 1. `PolicySpec`

A frozen dataclass: `principal`, `allowed_models`, `allowed_tools` (frozen sets, empty by default), `rpm_limit`, `daily_tokens_limit` (`0` by default, and `0` refuses every call), `daily_cost_usd_limit` (`Decimal` or `None`, default `None`, which is no cost cap; `Decimal(0)` refuses every call) and `max_delegation_depth` (`0` by default).

It refuses, with `PolicyError`, each of these:

- a principal that is empty, padded, over 128 characters or holds a control character;
- a name list given as one string;
- a name that is empty, over 256 characters, or holds `*`, so there is no wildcard to sneak a model past an explicit list;
- a limit that is negative, a `bool` or not an integer;
- a cost cap that is not a `Decimal` (a float is refused), is NaN or infinite, or is negative.

### 2. `narrow_policy(parent, child)`

`DelegationError("delegation_depth_exceeded")` when `parent.max_delegation_depth <= 0`. Otherwise it returns a new policy for the child's principal with:

- `allowed_models` and `allowed_tools`: the parent's and the child's, intersected;
- `rpm_limit` and `daily_tokens_limit`: the smaller;
- `daily_cost_usd_limit`: the one that is set when only one is, the smaller when both are, `None` when neither is;
- `max_delegation_depth`: `min(parent - 1, child)`.

So no field of the result is wider than the parent's, and each delegation spends one level.

### 3. `truncate_disclosed(text, max_chars)`

A pure function. It returns `TruncatedText(text, truncated, chars_total, chars_kept)`, the first `max_chars` characters, with `truncated` true exactly when characters were cut. `max_chars` is a non-negative integer; `0` keeps nothing and says so. A negative, `bool` or non-integer limit, or text that is not a string, is `PolicyError`.

### 4. The usage ledger

`loop.usage_ledger` is added to `sql/loop_schema.sql` with `CREATE TABLE IF NOT EXISTS` and an index on `(principal, recorded_at)`. It has these columns:

| Column | PostgreSQL | Rule |
|---|---|---|
| `usage_id` | `BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY` | |
| `principal` | `TEXT NOT NULL` | 1 to 128 characters |
| `run_id` | `TEXT` | `NULL` for a call outside a run, else a run id's pattern; no foreign key, so a run kept in SQLite can be billed here |
| `model` | `TEXT NOT NULL` | 1 to 256 characters |
| `tokens_in`, `tokens_out` | `INTEGER NOT NULL` | `>= 0` |
| `cost_usd` | `NUMERIC(10,6)` | `NULL` (not reported, never `0`) or `>= 0` |
| `recorded_at` | `TIMESTAMPTZ NOT NULL DEFAULT now()` | |

The triggers `usage_ledger_append_only` (`UPDATE`, `DELETE`) and `usage_ledger_no_truncate` call `loop.refuse_change()`, as `loop.steps` and `loop.events` do. `services/mcp/tests/loop_schema.sql` stays the same file below its two-line header.

`SqliteUsageLedger` keeps the same columns in a SQLite file: `INTEGER PRIMARY KEY AUTOINCREMENT`, UTC ISO 8601 times of one fixed width, and the cost as its decimal text, so no float rounds it. `UPDATE` and `DELETE` triggers refuse changes. Reading a stored cost that is not a finite amount from 0 is `LedgerError`.

Both ledgers check a row before writing it (`check_usage`). A cost must be a finite, non-negative `Decimal` of at most 9999.999999. It is rounded *up* to the micro-dollar, so a tiny reported cost is never stored as `0`. A time must carry a time zone.

`summarize(principal, now)` returns `UsageSummary(requests_last_60s, daily_tokens, daily_cost_usd, daily_unpriced)`:

- `requests_last_60s`: rows with `now - 60 s < recorded_at <= now`;
- `daily_tokens`: `tokens_in + tokens_out` summed from midnight UTC of `now` to `now`;
- `daily_cost_usd`: the reported costs summed over the same day, so a `NULL` adds nothing and fails nothing;
- `daily_unpriced`: how many of the day's rows reported no cost.

Each is one statement, so the numbers come from one snapshot. PostgreSQL sums the costs as `NUMERIC`.

### 5. `PolicyGate`

`PolicyGate(ledger, clock=utc_now)`.

- **`admit_model(policy, model, estimated_tokens=0, now=None)`** returns `GateDecision(allowed, reason, snapshot)`. Its checks run in this order: `policy_invalid` (no `PolicySpec`, or a negative or non-integer estimate), `model_not_allowed`, `rpm_denied` (`rpm_limit` 0), `tokens_denied` (`daily_tokens_limit` 0). None of these reads the ledger. Then, under the gate's lock, it reads `summarize`. Any exception is `budget_probe_error`. So is an answer that is not a `UsageSummary`, or one whose counts are not whole numbers from 0 or whose cost is not a finite `Decimal` from 0 (`check_summary`), so the gate never compares a NaN. A clock that fails or a `now` without a time zone is too. Then come `rpm_exceeded` (`requests_last_60s >= rpm_limit`), `daily_tokens_exceeded` (the day's tokens have reached the limit, or would pass it with the estimate) and `daily_cost_exceeded` (the day's reported cost has reached a cap that is set). Otherwise the answer is `allowed`. The snapshot holds the usage it read and the limits, with costs as decimal text.
- **`admit_tool(policy, tool)`** is `tool_not_allowed` unless `tool` is in `allowed_tools`.
- **`record_usage(principal, model, tokens_in, tokens_out, cost_usd=None, run_id=None, now=None)`** appends one row and returns `True`. On any exception, a malformed row included, it adds one to `usage_write_gaps` under a lock and returns `False`. It never raises into a step that has finished.
- **`health_snapshot()`** is `{"usage_write_gaps": n}`.

Admission does not reserve. Two processes can both be admitted on the same last call or token. Within one process the lock makes each admission read a settled ledger.

### 6. `GatedProvider(inner, gate, policy, run_id=None, cost_of=None)`

A `NodeExecutor`, so it slots into `Executors` without a change to `runner.py`:

- It calls `gate.admit_model(policy, request.model)` first. A refusal raises `PolicyDeniedError(reason, snapshot)`, and `inner` is never called. A request with no model is `model_not_allowed`. The runner records the exception as a `crash`, so a judge is `BLOCKED` and a run never routes a refusal to delivery.
- After `inner` returns a `NodeResult`, it records the result's `tokens_in` and `tokens_out`, under its `run_id` or the request's. The cost comes from `cost_of(result)`, or `None` when there is no `cost_of` or it fails. Never `0` in its place.
- `redaction_values()` passes on `inner`'s, so the runner still redacts its key.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock`, `requirements.txt`, `package.json` and `package-lock.json` are unchanged in every service. The new code uses Python's standard library and loop-engine's existing `pg` extra (psycopg).

## Out of scope

- Wiring the gate into `loop-engine run` or `serve`, or a command-line switch for it: this slice is the library and its tests.
- Where policies are kept and who edits them (a table, a file, the web app), and per-agent workload tokens (signed JWTs, revocation).
- A reservation that stops two processes from both spending the last token; a model router's own fallback and routing.
- Showing `usage_write_gaps` or the ledger in `serve`, hub-mcp or the web app.

## Acceptance criteria

### Automated

Each test is in `services/loop-engine/tests/test_policy_gate.py` unless named otherwise. The ledger tests run on SQLite and on a real PostgreSQL 16 server (`LOOP_ENGINE_REQUIRE_PG=1` in CI).

1. A default policy allows no model, no tool, no call and no delegation, each with its own reason. A negative limit, an empty or padded principal, a NaN, infinite, negative or float cost cap, a string as a name list, and `*` in a model or tool name are refused. The policy is immutable. Tests: `test_a_default_policy_allows_no_model_no_tool_and_no_call`, `test_a_policy_refuses_negative_limits_empty_principals_nan_and_wildcards`, `test_a_policy_is_immutable_and_its_sets_are_frozen`.
2. Narrowing intersects the sets, takes the smaller limit and cost cap, and spends one level of depth. A depth of 2 allows two delegations and refuses the third with `delegation_depth_exceeded`. Over 2,000 random pairs, no field of a child's narrowed policy is wider than its parent's. Tests: `test_narrowing_takes_the_intersection_the_smaller_limit_and_one_level_less`, `test_narrowing_a_cost_cap_keeps_the_tighter_of_the_two`, `test_delegation_depth_counts_down_to_zero_and_then_refuses`, `test_a_child_can_never_widen_any_field_of_its_parent`.
3. Truncation says `truncated=False` when the text fits, and `truncated=True` with exact `chars_total` and `chars_kept` when it cuts, `max_chars=0` included. A negative or non-integer limit, or text that is not a string, is refused. Tests: `test_text_that_fits_is_kept_whole_and_says_so`, `test_text_that_is_cut_says_so_with_exact_counts`, `test_truncation_refuses_a_negative_or_non_integer_limit`, `test_truncation_refuses_text_that_is_not_a_string`.
4. On both ledgers, these hold:
   - a row exactly 60 seconds old is out of the minute, and one a microsecond younger is in;
   - the day resets at midnight UTC, whatever the time zone of the row or of `now`;
   - `NULL` costs add nothing, fail nothing and are counted as unpriced;
   - a tiny cost rounds up, never to `0`;
   - a bad row is refused and writes nothing.

   SQLite refuses `UPDATE` and `DELETE`, and a file keeps its rows across opens. Tests: `test_the_rpm_window_is_the_60_seconds_up_to_now`, `test_the_daily_budget_resets_at_midnight_utc`, `test_an_unreported_cost_is_null_not_zero_and_sums_without_error`, `test_the_ledger_refuses_a_bad_row_and_writes_nothing`, `test_the_sqlite_ledger_is_append_only`, `test_a_sqlite_ledger_file_keeps_its_rows_across_opens`.
5. On PostgreSQL 16, `loop.usage_ledger` has these properties:
   - it refuses `UPDATE`, `DELETE` and `TRUNCATE`;
   - its CHECKs refuse a negative cost or token count and a bad run id;
   - its identity refuses an explicit id;
   - a row without a time gets the server's, and its `NULL` cost stays `NULL`.

   `loop-engine migrate`, run three times over a database made by the file as it was before this spec, with a run, a step and a steer in it, keeps every row. That database gains the ledger, with the same columns, indexes and triggers as a new database. Tests: `test_loop_usage_ledger_is_append_only_on_postgres_16`, `test_migrate_three_times_over_a_pre_0032_schema_keeps_every_row_and_adds_the_ledger`. Schema parity: `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file`, `tests/test_loop_schema_pg.py::test_columns_match_the_sqlite_store`, `tests/test_loop_schema_pg.py::test_the_schema_applies_cleanly_on_postgres_16`, and `tests/test_migrate_and_facts_emit.py`'s migrate tests (12 triggers, five tables).
6. The gate refuses on the policy without reading the ledger. It admits within budget and refuses `rpm_exceeded`, `daily_tokens_exceeded` (with and without an estimate) and `daily_cost_exceeded` (from reported costs only, unpriced rows disclosed), and admits again when the minute or the UTC day has passed. On PostgreSQL 16 it does the same, and a closed connection is `budget_probe_error`. Tests: `test_a_policy_refusal_never_reads_the_ledger`, `test_the_gate_admits_within_budget_and_refuses_each_exceeded_limit`, `test_reported_costs_enforce_the_daily_cost_cap_and_unreported_ones_are_disclosed`, `test_the_gate_on_postgres_16_admits_and_refuses_by_the_ledger`, `test_every_refusal_reason_is_declared`.
7. A ledger that raises, an answer that is not a `UsageSummary`, a `now` without a time zone and a clock that fails are each `budget_probe_error`, with an empty snapshot. So is a summary with a NaN, infinite, negative or float cost, or a negative or non-integer count, with or without a cost cap, and a SQLite ledger holding a stored cost that is not an amount. A write that fails, or a row the ledger refuses, returns `False` and adds one to `usage_write_gaps`, also from eight threads at once (401 in all). `admit_tool` is deny-all unless the tool is named. Tests: `test_any_error_reading_the_budget_refuses_the_call`, `test_a_malformed_usage_summary_refuses_the_call_with_or_without_a_cost_cap`, `test_a_sqlite_ledger_holding_a_cost_that_is_not_an_amount_refuses_the_call`, `test_a_lost_usage_write_is_counted_never_raised`, `test_admit_tool_is_deny_all_unless_named`.
8. `GatedProvider` behaves as section 6 says:
   - a refused call never reaches the inner provider and writes no row;
   - an allowed call records the result's real tokens, with a `NULL` cost unless `cost_of` reports one, and a `NULL` when `cost_of` fails;
   - a lost write still returns the result and counts the gap.

   In a `pr-review-loop` run whose policy leaves out one judge's model, that judge is never called. Its step is `crash` and `BLOCKED`, the run pauses at its ask rather than delivering, and the ledger holds the builder's and the other judge's real tokens. Tests: `test_a_denied_call_never_reaches_the_inner_provider`, `test_an_allowed_call_records_its_real_tokens_and_a_null_or_reported_cost`, `test_a_lost_write_after_a_finished_call_returns_the_result_and_counts_the_gap`, `test_in_a_run_a_judge_the_policy_refuses_is_blocked_and_never_called`.
9. hub-mcp's copy of the schema is the same file (CI's `docs` job), and hub-mcp's tests and the cross-service proof (`scripts/e2e_loop_mcp_facts.py`, 9 checks) pass with the ledger in schema `loop`. Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py`.

### Manual (what the owner checks)

- [ ] With `loop-engine migrate` applied to a scratch database, `\d loop.usage_ledger` in psql shows the table, its index and its two triggers, and `DELETE FROM loop.usage_ledger` is refused as append-only.

## Not tested

- `[not tested]` Two processes admitted at once on the last call or token: admission does not reserve (section 5), and this spec makes no claim that it does.
- `[not tested]` A live model call through `GatedProvider`: as everywhere in loop-engine's tests, no test calls a model; the inner provider is scripted.

## Exit path

Each piece goes on its own:

- **The gate and the wrapper:** stop wrapping executors in `GatedProvider`, then delete `policy_gate.py` and `PgUsageLedger`; `runner.py` and `providers.py` never changed for them.
- **The ledger:** `DROP TABLE loop.usage_ledger` (export first with `pg_dump -t loop.usage_ledger`) and delete its block and two triggers from `sql/loop_schema.sql` and hub-mcp's copy. No other table refers to it.

Replacing it: a model router with its own policy and budget can stand behind the same `GatedProvider` seam, or replace it, as long as it refuses before the call, fails closed and counts lost usage writes.

## Points to (read when)

- [Spec 0019](0019-loop-engine-runtime-and-checkpoints.md): read for `NodeExecutor`, `NodeResult` and how the runner treats an executor that raises.
- [Spec 0028](0028-supervisor-graph-pressure-gate-and-topology-api.md): read for nullable costs and how a column or table is added to schema `loop` and migrated over an older one.
- [The loop-engine README](../../services/loop-engine/README.md#the-policy-gate): read for the gate's use.
- [The loop-engine runbook](../runbooks/run-and-test-loop-engine.md): read to run the tests on PostgreSQL 16.

## Decision log

- 2026-12-04: `usage_id` is `BIGINT GENERATED ALWAYS AS IDENTITY`, as `loop.steps` and `loop.events` are, not the `BIGSERIAL` the brief named. It is the same 64-bit counter, and it also refuses an explicit id.
- 2026-12-04: `run_id` has a CHECK on the run id pattern but no foreign key to `loop.runs`, so usage outside a run, or for a run kept in a SQLite file, can still be recorded.
- 2026-12-04: costs are rounded up to the micro-dollar (`NUMERIC(10,6)`), not to the nearest. A budget is never under-counted, and a tiny reported cost is never stored as `0`.
- 2026-12-04: the PostgreSQL ledger lives in `pg_checkpoint.py`, so `policy_gate.py` stays standard library only and one module still imports psycopg.
- 2026-12-04: the gate checks every field of a ledger's summary inside its fail-closed handler, after review found that a NaN cost would otherwise raise past it, or admit a call with no cost cap.
- 2026-12-04: a refusal in `GatedProvider` raises rather than returning a `NodeResult`, so `runner.py` needs no change: its existing handling makes the step a crash, and a judge `BLOCKED`.
