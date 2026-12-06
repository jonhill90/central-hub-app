---
id: SPEC-0028
kind: spec
title: The supervised-lane-loop graph, a fail-closed pressure gate, UNKNOWN and reclaim, a collision check, nullable costs, a stall detector and GET /graphs/<name>
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #33, commit 8b32100"
done-evidence: "PR #33, commit 8b32100"
supersedes: []
superseded-by:
---

# Spec 0028: the supervisor graph, the dispatch guards and the topology API

## Context

`loop-engine serve` starts dry runs from `POST /runs` ([spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)) and lists its graphs from `GET /graphs` ([spec 0026](0026-loop-graph-catalog-and-discovery.md)). It starts a run whenever a slot is free, whatever the host's load, and whatever files another open run is changing. A run whose end it did not see has no state of its own, and a step's cost cannot be told apart from zero. The web app's `/runs` view can list graphs but cannot draw one.

An older supervisor already solved most of this, and its fail-closed rules carry over: a pressure gate that refuses when it cannot measure; `unknown` as a state that is not terminal, with a slot reclaimed only on positive evidence; costs recorded as "not reported" rather than 0; a whole-file collision check; and a stall detector that escalates once. The audit of that supervisor also found three of its defects, and this spec does not copy them:

1. Its gate was checked, and its record appended, with no lock between them. Two dispatches at once could both see room for one more run.
2. Its reclaim compared a process's name with a fixed `claude`. A live `codex` turn read as a reused pid and was freed while still running.
3. Its swap reading was a high-water mark, so it refused forever once swap had been used. Its final version took the delta of the swap-out counter. This spec keeps that, and refuses a counter that goes backwards.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for seven things in `services/loop-engine/`, with no new dependency:

- a sixth starter graph encoding the supervised lane method;
- a fail-closed pressure gate for `serve`, off by default;
- `UNKNOWN` as a run status that is not terminal, and a reclaim decision;
- a `changed_files` collision check with an audited override;
- nullable cost and observed-SHA columns, added without losing a row;
- a stall detector;
- `GET /graphs/<name>`, so the web app's `/runs` view can draw each graph's real nodes and edges.

## Approach

### 1. Graph #6: `graphs/supervised-lane-loop.json`

`supervised-lane-loop/v1`, starting at `health_gate`. The steps, in order:

- `health_gate` (script `lane_health`): `PASS` goes on, `FAIL` (degraded) asks a person (`health_degraded_ask`), and anything else aborts (`health_unavailable`).
- `read_do_not_relearn` (script `load_settled_context`): loads the settled conclusions and the seam's context, or aborts (`context_unavailable`).
- `lane_worker`: fixes one defect-family seam in its own worktree.
- `external_gate` (script): positive-control tests and CI, run by something other than the builder.
- `diff_judges`: a panel of three judges (`diff_correctness`, `diff_scope`, `diff_claims`), blind to each other, judging the actual diff. Join is `all`, and anything but `PASS` escalates.

Retries are bounded: a failed gate returns to the worker at most 3 times and a failed panel at most 2, then `escalate` asks a person. The one `deliver` node is `deliver_or_park`: a merge-ready pull request, or the finding parked as an issue. The graph passes V01 to V08 and dry-runs to `DELIVERED`. hub-mcp's mocked catalog and the e2e proof now count six graphs.

### 2. `GET /graphs/<name>`

The route sits behind the same bearer token as `GET /graphs`. `<name>` is checked by the same rule as `POST /runs`' `graph` (`dispatch.GRAPH_FILE`, `^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\.json$`, so 128 characters at most; no `/`, no `..`, and no link that leads out of `--graphs-dir`):

- a name that breaks the rule is `400`;
- a missing file is `404`, as is any name when `serve` has no `--graphs-dir`;
- a method other than `GET`, or a query, is `405` or `400`.

A valid graph's answer is its `GET /graphs` entry plus `format`, `entry`, `nodes`, `panels` and `edges`:

- each node is its `id`, `kind`, `description` and routing fields (`check`, `criteria`, `question`, `deadline_days`, `action`, `reason`, `condition`), and a worker's or judge's `model` alias;
- each panel is its `id`, `description`, `judges`, `join` and `quorum`;
- each edge is `from`, `to`, `on` (`null` for a worker's one edge), and `max_rounds` and `on_exhausted` where set.

The answer never holds a `connection`, a path or the file's text. An invalid graph answers its catalog entry: `valid: false` and its codes only.

### 3. The pressure gate: `src/loop_engine/pressure.py`

`check(PressureProbes, PressureLimits) -> PressureVerdict(ok, reasons, reading)`. Each probe is a function, and a probe left `None` is off. There are five, each with a default limit:

| Probe | Refuses when |
|---|---|
| `load_per_core` | `>= 3.0` |
| `free_mem_mb` | `< 512` |
| `swapouts_delta` | `> 0` pages |
| `in_flight_runs` | `>= 6` |
| `worktree_count` | `>= 40` |

An enabled probe that raises, returns `None`, or returns anything but a finite number `>= 0` adds `"<probe> unmeasurable"` and refuses.

`linux_probes()` reads three files under `/proc`:

- `/proc/loadavg`: the 1-minute load over `os.cpu_count()`;
- `/proc/meminfo`: `MemAvailable`;
- `/proc/vmstat`: `pswpout`, sampled twice one second apart. A counter that goes backwards raises.

On a host with no `/proc` every probe refuses.

`serve --graphs-dir DIR --pressure-gate`, or `LOOP_ENGINE_PRESSURE_GATE=1`, turns the gate on; it is off by default, so existing callers and tests are unchanged. The dispatcher checks it under its own lock, before it takes a slot. The in-flight count, read under that lock, is the runs `RUNNING` or `UNKNOWN` in the store plus those starting on this server. A refusal is `503` with this body, and makes no row and no thread:

```json
{"error": "pressure gate refused dispatch", "reason": "pressure_gate_refused", "reasons": ["..."]}
```

### 4. The collision check

`loop.runs.changed_files_json` (text, default `'[]'`, never changed after the row is made) keeps a run's `changed_files`. Before a run that names files starts, the dispatcher compares them, path by path, with every open run's:

- open runs in the store, `RUNNING`, `PAUSED_ASK` or `UNKNOWN`;
- runs starting on this server, whose files it holds from its lock until their row exists.

An overlap is refused with `409`, with nothing made:

```json
{"error": "...", "reason": "changed_files_conflict", "conflicts": [{"run_id": "...", "files": ["..."]}]}
```

The exception is a request with `force_reason`, a string of 1 to 500 characters once trimmed, with no NUL; any other value is `422`. With a reason, the run starts and its first event after `created` is `collision_override`, holding the trimmed reason and the conflicts. A run that names no files never conflicts. The check is whole-file, not by hunk.

### 5. `UNKNOWN` and `src/loop_engine/reclaim.py`

`UNKNOWN` is in `RUN_STATUSES`, in both stores' status `CHECK`, and in `OPEN_STATUSES` and `SLOT_STATUSES`; `TERMINAL_STATUSES` (`DELIVERED`, `ABORTED`, `FAILED`) leaves it out. So an `UNKNOWN` run in the store takes one of `serve`'s `--max-concurrent-runs` slots (`429` when none is left), and keeps its changed files for the collision check. It cannot be resumed (`409`): it is first reclaimed to `FAILED`. hub-mcp's `loop_runs` and the web app's `/runs` filter accept it.

`assess(ReclaimRecord(run_id, harness, pid, recorded_at), ReclaimProbes) -> ReclaimDecision(action, reason)` is pure. It frees (`action: "free"`) only on positive evidence, checked in this order:

1. `rebooted`: the host booted after the record.
2. `pid_gone`: no process has the pid.
3. `comm_mismatch`: the pid's process name is not `HARNESS_COMM[harness]` (`claude` for `claude`, `codex` for `codex`).
4. `pid_reused`: the process started more than 10 seconds after the record.

Otherwise it keeps the slot: `alive`, `no_pid`, `unknown_harness`, or `probe_error` when any probe raises. `linux_reclaim_probes()` reads `/proc/stat`'s `btime` and `/proc/<pid>/{comm,stat}`. It decides only; nothing in `serve` writes `UNKNOWN` or reclaims yet.

### 6. The added columns

`sql/loop_schema.sql` adds columns with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, below each table's `CREATE TABLE`, so a database made by the older file gains them, keeps every row, and has its columns in the same order as a new one:

- `loop.runs`: `changed_files_json TEXT NOT NULL DEFAULT '[]'`, `harness`, `session_id`, `base_sha`, `head_sha` (each `TEXT`, nullable and checked), and `cost_usd NUMERIC(10,6)`;
- `loop.steps`: `cost_usd NUMERIC(10,6)` and `by_model_json TEXT`.

A cost is `NULL` when it was not reported, never 0. The status and event-kind checks are dropped and added again with the same text each time, and the run-identity trigger also refuses a change to `changed_files_json`. `CheckpointStore.record_step(..., cost_usd=None, by_model=None)` takes a cost from 0 to 9999.999999, or `None`, in both stores, and `GET /runs/<id>` shows each step's `cost_usd`. A SQLite file made before gains the columns when opened. Its status and event-kind checks stay as they were made, so such a file refuses `UNKNOWN` until it is made again. `services/mcp/tests/loop_schema.sql` stays the same file below its header.

### 7. The stall detector: `src/loop_engine/stall.py`

`assess_stall(events, threshold=3) -> StallVerdict(state, idle_ticks, code)`. Events are ticks (`{"kind": "tick", "artifact": ...}`; `None`, `""`, `[]` or `{}` is no artifact) and escalations (`{"kind": "escalated"}`). The states and their codes:

| State | Code | When |
|---|---|---|
| `moving` | `0` | fewer than `threshold` ticks since the last artifact |
| `stalled_unacknowledged` | `1` | the stall has reached `threshold` and has not been escalated: the caller escalates now, once |
| `stalled_already_escalated` | `3` | the same stall was escalated already: never again |
| `unreadable` | `2` | an event of any other shape: counted as a stall, never as moving |

An artifact ends the stall.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock`, `requirements.txt`, `package.json` and `package-lock.json` are unchanged in every service. The three new modules use the standard library only.

## Out of scope

- Writing `UNKNOWN` from `serve` (a timeout or unreadable result) and a reaper that applies `reclaim.assess`: the decision is here; wiring it is a later slice.
- A CLI harness for `claude` or `codex` and its process-group kill: it needs the component register's rows first.
- Hysteresis or an edge-triggered resume for the gate, and a worktree counter wired into `serve`.
- `force_reason` through hub-mcp's `loop_start` or the web app's control routes. They send what they sent before, so a collision is `409` to them.
- Drawing the topology in the web app (the next slice reads `GET /graphs/<name>`).

## Acceptance criteria

### Automated

Each test is in `services/loop-engine/tests/test_c3n_guards_and_supervisor.py` unless it names another file.

1. `supervised-lane-loop.json` passes V01 to V08 and dry-runs to `DELIVERED` at `deliver_or_park`. Health `BLOCKED` aborts with no worker call, `FAIL` asks, a failing gate retries 3 times then asks, and a `BLOCKED` judge escalates. Tests: `test_supervised_lane_loop_passes_v01_to_v08_and_dry_runs_to_delivery`, `test_supervised_lane_loop_health_is_a_hard_gate`, `test_supervised_lane_loop_retries_within_bounds_then_asks_and_the_panel_fails_closed`. Six starter graphs: `tests/test_validator.py::test_there_are_six_starter_graphs`, `tests/test_graph_catalog.py::test_the_serve_command_lists_the_six_starter_graphs`, `services/mcp/tests/test_loop_control.py::test_loop_graphs_lists_all_six_graphs_with_one_get_over_loopback`.
2. `GET /graphs/supervised-lane-loop.json` answers the file's nodes, panels and edges in order, with no `connection` or path. It is `401` without the token; `400` for `..%2F`, `/`, a non-`.json` name or a link out; `404` for a missing file or no `--graphs-dir`; `405` for `POST`; and `valid: false` with codes only for an invalid graph. Tests: `test_get_graph_topology_answers_real_nodes_and_edges_without_a_path_or_connection`, `test_get_graph_topology_refuses_bad_names_links_out_and_no_graphs_dir`.
3. The gate refuses on each limit and on each unmeasurable probe (raise, `None`, NaN, negative, not a number), refuses a swap-out counter that goes backwards, reads `/proc`, and refuses every probe where `/proc` is missing. Tests: `test_the_gate_refuses_on_any_limit_or_any_unmeasurable_probe`, `test_swapouts_delta_refuses_a_counter_that_goes_backwards`, `test_the_linux_readers_read_proc_and_refuse_when_it_is_missing`.
4. A refused dispatch is `503` `pressure_gate_refused` with its reasons, and makes no row or thread; the gate is off by default; two starts at once with `max_in_flight` 1 give exactly one `202` and one `503`; `--pressure-gate` needs `--graphs-dir`. Tests: `test_a_refused_dispatch_is_503_with_reasons_and_starts_nothing`, `test_the_gate_is_off_by_default_and_passes_a_healthy_host`, `test_the_gate_is_checked_under_the_slot_lock_so_two_requests_at_once_cannot_both_pass`, `test_serve_takes_the_pressure_gate_only_with_graphs_dir`, `test_serve_with_the_gate_on_a_host_without_proc_refuses_every_run`.
5. A `changed_files` overlap with a `RUNNING`, `PAUSED_ASK` or `UNKNOWN` run, or with a start not yet written, is `409` `changed_files_conflict` with the conflicting run and files; a `FAILED` run never conflicts; `force_reason` starts the run and records `collision_override`; a bad reason is `422`. The same holds on PostgreSQL 16. Tests: `test_an_overlap_with_an_open_run_is_409_with_the_conflicts`, `test_no_overlap_starts_and_records_the_runs_changed_files`, `test_force_reason_starts_anyway_and_records_a_collision_override_event`, `test_a_bad_force_reason_is_422_before_anything`, `test_two_starts_at_once_naming_the_same_file_cannot_both_pass`, `test_the_collision_check_reads_open_runs_from_postgres`. A run whose thread cannot start lets its slot and claim go: `test_a_thread_that_cannot_start_lets_the_slot_and_claim_go`.
6. `UNKNOWN` is not terminal, holds a slot (`429`), and does not resume (`409`). `reclaim.assess` frees only on reboot, pid gone, name mismatch or pid reuse, for both `claude` and `codex`, and keeps the slot on any probe error, or a probe that answers `None`. A live `codex` run is never freed as a reused `claude` pid. Tests: `test_unknown_is_a_status_that_is_not_terminal_and_holds_a_slot`, `test_an_unknown_run_holds_its_slot_and_does_not_resume`, `test_reclaim_frees_only_on_positive_evidence_for_each_harness`, `test_a_live_codex_run_is_never_read_as_a_reused_claude_pid`, `test_a_probe_that_answers_none_keeps_the_slot`, `test_the_linux_reclaim_probes_read_proc`.
7. On PostgreSQL 16, `loop-engine migrate` run three times over a database made by the file before this spec, with runs and steps in it, keeps every row. It adds the columns with `NULL` costs and `'[]'` changed files, in the same order as a new database. The upgraded database then accepts `UNKNOWN` and `collision_override`, and still refuses a bad status and any change to a final run. Tests: `test_migrate_three_times_over_a_pre_0028_schema_keeps_every_row_and_adds_the_columns`, `test_postgres_keeps_changed_files_and_a_null_cost`. A cost not reported is `NULL`, never 0, in SQLite too, and an older SQLite file gains the columns: `test_a_cost_not_reported_is_null_never_zero_on_sqlite`, `test_an_older_sqlite_file_gains_the_new_columns_and_keeps_its_rows`. Column parity: `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file`, `tests/test_loop_schema_pg.py::test_columns_match_the_sqlite_store`.
8. The stall detector answers `moving`, `stalled_unacknowledged`, `stalled_already_escalated` or `unreadable` as section 7 says, escalating once per stall. Tests: `test_the_stall_detector`, `test_the_stall_detector_takes_its_threshold_and_refuses_a_bad_one`.
9. The cross-service proof lists six valid graphs and reads `GET /graphs/supervised-lane-loop.json`'s nodes and edges from a live `serve` (`scripts/e2e_loop_mcp_facts.py`, check 3, CI's `e2e` job). hub-mcp's copy of the schema is the same file (CI's `docs` job). Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py`.

### Manual (what the owner checks)

- [ ] `curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8090/graphs/supervised-lane-loop.json` on a `serve --graphs-dir graphs` shows 13 nodes and 16 edges.

## Not tested

- `[not tested]` The gate on a loaded Linux host: the readers are tested on written `/proc` files. On CI's Linux runner the process test accepts `202` or `503`, since the host's real pressure decides.
- `[not tested]` Two `serve` processes on one database starting overlapping runs in the same instant: each holds its own lock, and the store is read under it, but nothing locks across servers.

## Exit path

Each piece goes on its own:

- **The graph:** delete it, and set the counts back to five.
- **The topology route:** delete `Dispatcher.topology` and its branch in `api.py`.
- **The gate:** delete `pressure.py`, the flag and `_check_pressure`.
- **The collision check:** delete `_conflicts`, `force_reason` and the `guard`.
- **Reclaim and the stall detector:** delete `reclaim.py` and `stall.py`; nothing imports them.
- **The columns:** they are additive. Dropping them is `ALTER TABLE ... DROP COLUMN`, after a `pg_dump -n loop`.

Replacing the gate: any function with the same verdict, such as a cgroup pressure reader.

## Points to (read when)

- [Spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md) and [spec 0026](0026-loop-graph-catalog-and-discovery.md): read for `POST /runs` and `GET /graphs`, which this extends.
- [The loop-engine README](../../services/loop-engine/README.md): read for the routes, flags and modules.
- [The loop-engine runbook](../runbooks/run-and-test-loop-engine.md): read to run the tests and the proof.

## Decision log

- 2026-12-04: the topology route reuses `dispatch.GRAPH_FILE`, whose file names are 128 characters at most, rather than the brief's 133-character pattern, so `GET /graphs/<name>` and `POST /runs` accept the same names.
- 2026-12-04: the override's audit event is the lower-case kind `collision_override`, like the other event kinds, rather than `COLLISION_OVERRIDE`.
- 2026-12-04: new columns are added only by `ADD COLUMN IF NOT EXISTS` after the `CREATE TABLE`, not written into it as well, so a new database and an upgraded one have the same column order, which the parity tests compare.
- 2026-12-04: `PAUSED_ASK` keeps its changed files for the collision check but holds no slot. A paused run is open work on those files, but no thread runs it.
- 2026-12-04: hub-mcp's `loop_runs` and the web app's runs filter and OpenAPI `RunStatus` take `UNKNOWN`, so a run in that state can be listed; neither sends `force_reason` yet.
