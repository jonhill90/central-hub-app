---
id: SPEC-0047
kind: spec
title: Three operational loops of the hub's own (task DAG execution, error recovery, contradiction resolution), an opt-in loop scheduler, and a fast open-weight inference lane with measured speed
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner approval 2026-12-06: Decision #2A and three operational loops (first framed as the paper's; corrected by spec 0049)"
done-evidence: "This spec's pull request, feat/spec0047-pdf-loops-and-open-weight"
supersedes: []
superseded-by:
---

# Spec 0047: operational loops, scheduled triggers and the open-weight lane

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). On c1, `scheduler.enabled: true` (tick 30 s; each run dry unless its payload says `dry_run: false`) and `liveWorkbench.enabled: true`; `vpsEgressEnabled: false`, so OmniRoute is unreachable from c1; no scheduled run, task DAG or open-weight turn on c1 is proven here. Manual checks below: 0 of 3 ticked.

## Context

> **Correction (spec 0049).** This spec first said the paper the loop graphs cite (arXiv:2608.21156v2) names these loops. It does not: the paper defines no operational loop and no graph called G-Exec, G-Recover or G-Contradict. These are Central Hub's own deterministic loops. G-Recover is loosely inspired by the runtime-state ideas of the paper's Fig. 8; the G-* names are the hub's.

The hub lacked three operational loops: an executor that runs a decomposed plan's task DAG wave by wave (G-Exec), an error-recovery loop inspired by the paper's Fig. 8 (G-Recover), and a loop that resolves contradictions in a bi-temporal fact graph (G-Contradict). `plan-decompose-loop` put a task graph on the board, but nothing ran it; a FAILED or UNKNOWN run waited for a person to read its receipt; and the contradictions `graph_analyze` finds were only shown. `scheduled-eval-loop` declared a cron `trigger`, but nothing started a graph on a schedule.

Separately, every model provider looked the same on `/connect`: a subscription harness (spec 0044), a metered API and a fast open-weight host (Groq, Cerebras, Together, an OmniRoute open-weight proxy, a local vLLM or Ollama) were told apart only by name, and no call's speed was kept.

The owner approved, on 2026-12-06, Decision #2A (a fast open-weight inference lane with OmniRoute presets) and these three operational loops, as this spec. No third-party part is added (STD-0006).

### What and why

- **The loops decide nothing with a model.** The three graphs are script nodes, asks and ends only; every script is a deterministic check in `operational.py` over the stores, so a run spends no token, and a check that lacks its store is BLOCKED, never a PASS.
- **Nothing changes before it may.** A dry run reads and changes nothing; a live run writes. A contradiction's facts are never changed before a person approves the drafted plan, and a plan the facts changed under after approval is never applied.
- **A schedule fires once.** A due trigger is claimed by compare and set on its `next_run_at`, so two ticks, or two servers on one database, never start one firing twice.
- **The scheduler is off until asked.** `serve --enable-scheduler`; until then `GET /workbench/schedules` says `scheduler_enabled: false`, and Run Now still starts a trigger's run.
- **A lane is a fact about a provider, and speed is measured, not claimed.** `lane` is stored (or derived: an `acpx_harness` provider is always `subscription`), and `latency_ms` and `tokens_per_sec` come only from a live call's wall time and output tokens.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`, and the SQLite store)

- `loop.workbench_providers` gains `lane` (`api`, `open_weight_fast` or `subscription`, NULL meaning `api`; `subscription` exactly when the kind is `acpx_harness`, the CHECK `workbench_providers_lane_kind`), `tokens_per_sec NUMERIC(10,2)` and `measured_at`.
- `loop.workbench_models` gains `latency_ms`, `tokens_per_sec NUMERIC(10,2)` and `measured_at`.
- `loop.scheduled_triggers`: `schedule_id` (`sch-` and 8 to 64 hex digits), `name`, `graph_id` (a graph file's name in `--graphs-dir`), `agent_id` (nullable), `interval_seconds` (60 to 604,800), `payload_json` (an object, `{"inputs", "dry_run"}`, default `'{}'`), `enabled` (default false), `last_run_id`, `last_run_at`, `next_run_at`, `last_error` (at most 500 characters), `created_by`, `created_at`, `updated_at`, and `CHECK (enabled = (next_run_at IS NOT NULL))`.
- `loop.workbench_changes` takes `entity_kind` `schedule`.
- Grants, where the roles exist: `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on `scheduled_triggers`; `facts_reader` `SELECT` only (the payload holds nothing shaped like a key).
- A database made by spec 0046's file (`tests/loop_schema_before_0047.sql`) gains all of it by applying the file again, keeping every row; an old SQLite file gains the columns and the table and has its change trail rebuilt with the new CHECK.

### 2. The operational graphs (`services/loop-engine/graphs/`, twelve in all, and `src/loop_engine/operational.py`)

| Graph | Steps (each a script check) | Ends |
|---|---|---|
| `task-dag-execute.json` (G-Exec) | `task_dag_plan`: the parent (`inputs.parent_task_id`) and its sub-tasks, topological waves from `depends_on`, a cycle FAILs. `task_dag_dispatch`: the ready sub-tasks (every dependency done) to `in_progress` in wave order, never more than `inputs.max_parallel` (1 to 16, default 3) open at once, each linked to the run, with a comment. `task_dag_verify`: PASS when every sub-task is closed, FAIL when another is ready, BLOCKED while one is open (then the `await_wave` ask). `task_dag_close`: the parent to `review` with a comment | `task_dag_completed`; aborts `task_dag_cycle`, `task_dag_unreadable`, `task_dag_round_limit` (11 dispatch rounds a run), `task_dag_stalled`, `task_dag_stopped` |
| `error-recovery.json` (G-Recover, Fig. 8) | `recovery_inspect`: the run named by `inputs.failed_run_id` is FAILED, ABORTED or UNKNOWN. `recovery_classify`: `lease_expired`, `policy_blocked`, `transient_network`, `judge_fail` or `unknown`, from the run's events, steps and receipt; the first two PASS (a retry may fix them), the rest go to the `owner_gate` ask. `recovery_attempt`: a FAILED run resumed (an UNKNOWN one first freed when its lease ran out), an ABORTED one's graph started again with its inputs as `<run>-attempt-<n>`. `recovery_verify`: waits up to `inputs.wait_seconds` (default 30, at most 300) for the attempt's own event, then PASS on DELIVERED or PAUSED_ASK, FAIL on another failure (two more attempts, then the ask) | `run_recovered`; aborts `nothing_to_recover`, `run_not_found`, `recovery_dismissed`, `recovery_exhausted` |
| `contradiction-resolve.json` (G-Contradict) | `contradictions_pull`: `graph_analyze.contradictions` over the runtime facts, narrowed by `inputs.subject` and `inputs.predicate`. `contradictions_evaluate`: each value ranked by trust grade, then the newest `valid_from`, then an open validity window, then the newest record; a tie FAILs (still drafted, flagged). `contradictions_draft`: the plan (each losing fact superseded by the winner's value) and its sha256. The `owner_approval` ask. `contradictions_apply`: the plan drafted again from the facts as they are; only when its sha256 is the approved one, one superseding fact a loser (`inferred`, evidence `run:<id>`, actor `loop-engine`), append-only | `contradictions_resolved`, `no_contradictions`; aborts `facts_unavailable`, `resolution_rejected`, `conflicts_changed` |

`OpsExecutor` sits in front of every run's script executor the dispatcher starts or resumes (`Dispatcher(work_factory=...)`, with its checkpoint store, runtime facts and itself), so these checks run end to end on `serve`, dry or live; any other check goes to the executor it wraps. A step reads the stores again each time, and what an earlier step settled (a draft's sha256, an attempt's run id and event count) is read back from the run's own checkpoints, so a run resumed in another process decides the same way. In a dry run, the task DAG's later waves are walked as if the earlier ones were done (the wave is the round number), so a dry run shows the whole plan and delivers.

### 3. The scheduler (`src/loop_engine/scheduler.py`) and its routes (`api.py`)

- `serve --enable-scheduler` (or `LOOP_ENGINE_ENABLE_SCHEDULER=1`, with `--graphs-dir`; refused without it, exit 2) starts one daemon thread that ticks every `--scheduler-tick-seconds` (default 15). A tick reads up to 20 due enabled triggers and claims each by `UPDATE ... SET next_run_at = now + interval WHERE schedule_id = ? AND enabled AND next_run_at = <the value read>`; only the claimant starts the run through the dispatcher (`POST /runs`' own checks), as `sch-<id>-<YYYYMMDDTHHMMSSZ>`, and records `last_run_id`, or the refusal's status and sentence in `last_error`. A firing missed while the server was down is not repeated.
- **On c1 (2026-12-06, spec 0061, app commit `b60a2655`):** `scheduler.enabled: true` with `tickSeconds: 30`, and `liveWorkbench.enabled: true`, so a trigger whose payload says `"dry_run": false` starts a live run there; every other firing is a dry run. `maxConcurrentRuns: 2`, so a third run at once is the dispatcher's `429`, kept in `last_error`. The scheduler's flow is drawn in [loop-engine's README](../../services/loop-engine/README.md#operational-loops-and-the-scheduler).
- Routes, behind the bearer token, each change a `schedule` row of the change trail (a tick's firing is not; its run is the record):

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/schedules` | | `{"scheduler_enabled", "tick_seconds", "dispatch_enabled", "schedules", "count"}` |
| `POST /workbench/schedules` | `{"name", "graph_id", "interval_seconds", "agent_id"?, "payload"?, "enabled"?}` | `201 {"schedule"}`; `400` for a graph_id that names no valid graph (a file name or a graph id), `503` without `--graphs-dir` |
| `PATCH /workbench/schedules/<id>` | the fields to change | `{"schedule"}`; enabling or a new interval sets `next_run_at` to now + interval, pausing clears it |
| `POST /workbench/schedules/<id>/trigger` | `{}` | `202 {"schedule", "run_id", "status"}`, scheduler on or off; a refusal as `POST /runs` answers it, kept in `last_error` |
| `DELETE /workbench/schedules/<id>` | | `{"deleted": true, "schedule_id"}` |

The log shows `/workbench/schedules/*/trigger`, never an id or a body.

### 4. The open-weight lane and measured speed (`workbench.py`, `workbench_chat.py`, `workbench_live.py`)

- A provider's `lane` is accepted on create and change (`subscription` refused for any kind but `acpx_harness`, any other lane refused for one) and answered on every provider as the effective lane.
- Each live `/chat` turn and live run step answers `tokens_per_sec` (output tokens over the call's wall time, two places, null when either is unknown) beside `latency_ms`, and `record_call_speed` keeps both on the model and `tokens_per_sec` on its provider with `measured_at`; a store that cannot keep it changes no answer.

### 5. The web app

- Routes, admin only (reads too), `no-store`, a change from this site (`X-Central-Hub-Action: 1`, same-origin `Origin`): `/api/v1/workbench/schedules` (GET, POST), `/api/v1/workbench/schedules/{scheduleId}` (PATCH, DELETE) and `/api/v1/workbench/schedules/{scheduleId}/trigger` (POST) (`src/lib/schedules-control.ts`: id, body and inputs checked before any call, the answer rebuilt to its fields, loop-engine's refusal as the app's own sentence). In `openapi/hub-api.yaml` (77 operations), the contract tests, `/harness` and CI's sign-in step.
- `/loops` renders the Loops page (`/runs`): a **Graph catalog** of all twelve graphs, the three operational ones marked, and the **Scheduled Loops** panel (`ScheduledLoops.tsx`): **Scheduler active** or **Scheduler paused (manual Run Now available)**, each schedule's interval, next run, last run (linked) and last error, an Enable/Pause switch, **Run Now** and a **New Schedule** form; a person who is not an admin sees **Admins only**.
- **On c1 (2026-12-06, spec 0061):** the platform's `vpsEgressEnabled: false`, so the OmniRoute Open-Weight Proxy on the VPS is unreachable from c1 (its open-weight lane is platform D-0072, proposed); `providerSecrets.enabled: false`, so a provider's key on c1 comes only from the `k8s-secret` vault.
- `/connect`: a **Fast Open-Weight** quick-connect section (`src/lib/open-weight.ts`: OmniRoute Open-Weight Proxy, Groq, Cerebras, Together, Local vLLM and Local Ollama, each with suggested open-weight models), its key through the vault field (`vault:providers/<slug>`), and a **Speed / Lane** badge (`Subscription · acpx`, `Open-Weight · fast`, `API`) with the measured latency and tok/s on each provider and model; the same badge for each agent's primary model on `/agents`.
- `/work`: **Run Task DAG** on a parent task with sub-tasks, for an admin with loop control on, starts `task-dag-execute.json` (live when loop-engine runs live, else a dry run, and it says which) and links the run.

## Components (STD-0001)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are unchanged.

## Out of scope

- Cron expressions: a trigger has an interval; a graph's own `trigger.schedule` is still not read.
- A task's work itself: `task-dag-execute` dispatches and verifies; the sub-tasks are done by their agents (or people), and the run waits at its ask until they are. **Correction (2026-12-06, spec 0061):** this now holds only for a run without child runs. Live runs are allowed (`--allow-live-workbench`, on c1 too); with `dispatch_child_runs`, [spec 0050](0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md) made `task-dag-execute` start a live child run for each ready sub-task, and [spec 0056](0056-graph-engineering-runtime-execution-and-saga.md) parks the parent, holding no slot, while its children run and wakes it when they stop. The `await_wave` ask is left for sub-tasks done by agents or people, a child paused on a question, a sub-task waiting on a blocked one, and `loop-engine run` with no dispatcher. c1 runs `b60a2655`, before spec 0056, so there a parent with child runs still waits up to `wait_seconds` and then falls back to the ask.
- Writing a recovery's or a resolution's outcome anywhere but the board, the runs and the runtime facts.
- Picking a model by speed: the lane and speed are shown and kept, not used to route.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0047.py`, each web test in `services/web/tests/spec0047.test.ts`, unless named otherwise; loop-engine's run on SQLite and PostgreSQL 16 where they take a store.

1. The schema: `test_migrating_a_spec_0046_database_keeps_every_row_and_runs_twice` (over `tests/loop_schema_before_0047.sql`), `test_the_grants_give_facts_reader_select_only_on_scheduled_triggers`, `test_sqlite_an_old_file_gains_the_lane_and_speed_columns_the_triggers_and_the_schedule_kind`, `test_the_schema_file_and_hub_mcp_s_copy_are_the_same`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row`; CI's `docs` job.
2. The graphs: `test_the_three_operational_graphs_are_valid_and_every_script_is_an_operational_check`, `test_topological_waves_layer_the_dag_and_name_a_cycle`; `test_validator.py` `test_there_are_nine_starter_graphs` (twelve then; renamed `test_there_are_nineteen_starter_graphs` by spec 0061) and `test_cli.py` `test_starter_graphs_exit_0`; CI's `topology fixtures: 12 differences: none`.
3. G-Exec: `test_task_dag_execute_dispatches_wave_by_wave_within_max_parallel_and_puts_the_parent_up_for_review`, `test_a_dry_task_dag_walks_every_wave_and_changes_nothing_on_the_board`, `test_a_dependency_cycle_or_a_missing_parent_aborts_before_any_task_moves`, `test_without_a_task_board_a_dag_check_is_blocked_never_a_pass`.
4. G-Recover: `test_error_recovery_classifies_a_transient_failure_resumes_it_and_verifies_the_recovered_run`, `test_error_recovery_escalates_a_judge_failure_and_restarts_only_with_approval`, `test_error_recovery_needs_a_failed_run_and_a_dry_run_starts_nothing`, `test_a_failure_is_classified_by_its_events_steps_and_receipt`.
5. G-Contradict: `test_contradiction_resolve_drafts_then_supersedes_only_after_a_person_approves`, `test_a_plan_the_facts_changed_under_is_never_applied_and_a_rejection_changes_nothing`, `test_a_dry_contradiction_run_applies_nothing_even_when_approved`, `test_decide_ranks_grade_then_validity_then_an_open_window`.
6. The scheduler: `test_a_schedule_is_checked_and_names_a_graph_that_is_there`, `test_a_due_trigger_fires_once_even_when_two_ticks_race_for_it` (four ticks at once, one run), `test_a_claim_is_compare_and_set_on_next_run_at`, `test_a_refused_start_is_kept_in_last_error_and_run_now_runs_while_the_scheduler_is_off`, `test_the_scheduler_is_off_by_default_and_its_thread_starts_due_runs_when_on`, `test_the_schedule_routes_create_change_run_now_and_delete_through_serve`, `test_without_graphs_dir_a_schedule_cannot_be_made_and_the_list_says_so`, `test_serve_refuses_the_scheduler_without_graphs_dir`.
7. The lane and speed: `test_an_open_weight_fast_provider_keeps_its_lane_and_a_harness_is_always_subscription`, `test_tokens_per_second_is_output_tokens_over_wall_time_or_none`, `test_a_chat_turn_records_its_latency_and_tokens_a_second_on_its_model_and_provider`, `test_a_live_step_s_output_carries_its_measured_speed`.
8. The web routes and pages: `tests/spec0047.test.ts` (schedules admin only, reads too; cross-origin `403`; bad ids, bodies and key-shaped inputs `400` before any call; refusals as the app's sentences; the Scheduled Loops panel for an admin, the paused and active badges, and **Admins only** for anyone else; the open-weight presets and lane badges; Run Task DAG on a parent task only; the twelve graphs); contract `workbench.test.ts` and `openapi.test.ts`; `harness.test.ts` (77 operations); CI's sign-in step.
9. The cross-service proof: `scripts/e2e_loop_mcp_facts.py` reads the twelve graphs over HTTP and MCP; `python3 scripts/check_docs.py` reports 0 violations; hub-mcp's suite on PostgreSQL 16, unchanged but for its copy of the schema.

### Manual (what the owner checks)

- [ ] On c1 with `--enable-scheduler`, a `contradiction-resolve` schedule every hour shows **Scheduler active** on `/loops` and a new run each hour, paused at its approval when there is a contradiction.
- [ ] **Run Task DAG** on a parent task with three sub-tasks moves the first wave to in progress on `/work`, and answering the run's ask after they are done moves the next.
- [ ] A Groq provider added from the Fast Open-Weight card with its key in the vault answers a `/chat` turn, and its card shows **Open-Weight · fast** with the turn's tok/s.

## Not tested

- `[not tested]` A real Groq, Cerebras, Together or OmniRoute endpoint: the speed is tested against a recording transport with a fixed clock.
- `[not tested]` A browser end-to-end run: the pages are tested rendered on the server; the screenshots for review were taken with headless Chromium against a real `serve` and are not kept here.

## Exit path

- **The scheduler:** leave `--enable-scheduler` off (the default): nothing starts on its own. To remove: `scheduler.py`, its routes and `ScheduledLoops.tsx`; `DROP TABLE loop.scheduled_triggers` (export first).
- **The operational graphs:** delete the three files from `graphs/` and their fixtures; `OpsExecutor` then never sees their checks and passes every other check through unchanged, or remove `operational.py` and the dispatcher's `wrap_ops` line.
- **The lane and speed:** the columns can be ignored (every reader treats NULL as `api` and unmeasured) or dropped with `ALTER TABLE ... DROP COLUMN`.

## Points to (read when)

- [Spec 0040](0040-security-hardening-gated-live-loops-and-task-dag.md): read for the task DAG and live runs these loops use.
- [Spec 0041](0041-knowledge-graph-engine-ontology-and-runtime-facts.md): read for the runtime facts and contradictions G-Contradict resolves.
- [Spec 0044](0044-acpx-meta-harness-leases-and-context-injection.md): read for the leases G-Recover reclaims and the subscription lane.
- [loop-engine's README](../../services/loop-engine/README.md#operational-loops-and-the-scheduler): read for the settings and routes.
- [The web app reference](../reference/web-app.md#scheduled-loops-the-open-weight-lane-and-run-task-dag): read for the pages.

## Decision log

- 2026-12-06: the three graphs use script checks, not model judges: each decision is a rule over the stores that a test can pin, and a run of them costs nothing.
- 2026-12-06: compare and set on `next_run_at`, not an advisory lock: it holds on SQLite and PostgreSQL alike and across servers, and the firing's run id makes a second start a 409 anyway.
- 2026-12-06: a dry run of an operational graph reads the real stores and changes nothing, so it is a faithful preview; its task DAG walks the later waves as if the earlier were done.
- 2026-12-06: the schedule routes are admin-only, reads too, as the owner's approval asked, though a trigger holds no secret.
- 2026-12-06: `tokens_per_sec` is output tokens over the whole call's wall time (time to first token is not measured), the honest number a non-streaming call gives.
