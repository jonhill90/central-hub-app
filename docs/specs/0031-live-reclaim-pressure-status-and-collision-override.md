---
id: SPEC-0031
kind: spec
title: Live reclaim of an UNKNOWN run, a GET /pressure snapshot, and the audited collision override through hub-mcp and the web app
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #37, commit 2041397"
done-evidence: "PR #37, commit 2041397"
supersedes: []
superseded-by:
---

# Spec 0031: live reclaim, the pressure snapshot and the collision override end to end

## Context

[Spec 0028](0028-supervisor-graph-pressure-gate-and-topology-api.md) gave `loop-engine` three guards and left each half wired:

- `reclaim.assess` decides whether an `UNKNOWN` run's slot may be freed, but nothing calls it. An `UNKNOWN` run holds its slot and its changed files until someone edits the database by hand.
- The pressure gate refuses a start, but nobody can ask it how the host stands before starting one.
- `POST /runs` takes `force_reason` to start despite a collision, but hub-mcp's `loop_start` and the web app's start form cannot send it. To them a collision is a `409` with no way through. The web app's start route cannot send `changed_files` either, so it can never collide.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for three pieces, with no new dependency and each service kept apart (AGENTS.md rule 9):

- `POST /runs/<id>/reclaim` on `loop-engine`, which frees an `UNKNOWN` run on evidence or keeps it;
- `GET /pressure` on `loop-engine`, a read-only snapshot of the gate that never shows a pass it did not measure;
- `force_reason` from hub-mcp's `loop_start` and from the web app's start form, so an admin can start despite a collision with a recorded reason, plus `changed_files` on the web app's route.

## Approach

### 1. `POST /runs/<id>/reclaim` (`dispatch.py`, `api.py`)

The route sits behind the bearer token, and is `403` when `serve` has no `--graphs-dir`, as `POST /runs` is. Its body is JSON of at most 16 KiB (`api.MAX_BODY`), either `{}` or `{"evidence": {...}}`. Any other key is `400`. `evidence` holds what a controller saw of the run's process. Each field is optional and typed:

| Field | Type | Rule |
|---|---|---|
| `pid` | integer | 1 to 4194304 |
| `harness` | string | `^[a-z][a-z0-9-]{0,31}$`; the run row's own `harness` wins when set |
| `boot_time`, `pid_start_time` | number | seconds since the epoch, finite, 0 to 1e11 |
| `pid_running` | boolean | |
| `pid_comm` | string | 1 to 15 printable ASCII characters |

Any other key or type is `400`. `null` counts as not given.

Under the dispatcher's lock (the one `POST /runs` takes before a slot), in order:

1. No such run is `404`. A run in any status but `UNKNOWN` (`RUNNING`, `PAUSED_ASK`, `DELIVERED`, `ABORTED`, `FAILED`) is `409` `{"reason": "not_unknown"}`, and nothing is written. So a delivered or aborted run is never touched.
2. A run going on this server, or whose run lock another controller holds (PostgreSQL's advisory lock), is kept: its process is alive by that evidence.
3. `reclaim.assess` runs on a `ReclaimRecord` of the run's id, harness, pid and last change (`updated_at`). The probes are the body's evidence, or, with no evidence, the host probe seam the dispatcher was given (`reclaim_probes`; `serve` passes `/proc`'s `linux_reclaim_probes()`). A probe the evidence does not answer raises, which `assess` reads as `probe_error`. No probes at all, or a time that cannot be read, is `probe_error` too. Blindness is never evidence.
4. `free`: in one transaction (`CheckpointStore.reclaim_unknown`), and only if the run is still `UNKNOWN`, the run becomes `FAILED`. Its final node and receipt are kept, and an append-only `reclaim_freed` event records `{"reason": ..., "source": "evidence" | "host"}`. Any claim the dispatcher held for it is dropped. A `FAILED` run holds no slot and no changed files, and can be resumed. The answer is `200` `{"run_id", "status": "FAILED", "action": "free", "reason"}`.
5. `keep`: nothing is written. The answer is `409` `{"error", "reason": "reclaim_kept", "reclaim_reason": <the decision's reason>}`, where the decision's reason is `alive`, `no_pid`, `unknown_harness`, `probe_error` or `held`.

A run row stores no pid, so without evidence only a reboot (`boot_time` after the run's last change) can free one.

### 2. `reclaim_freed` in both stores

`EVENT_KINDS`, SQLite's `events.kind` CHECK and `sql/loop_schema.sql` take `reclaim_freed`. The schema file changes `events_kind_check` as spec 0028 did: `DROP CONSTRAINT IF EXISTS` then `ADD CONSTRAINT`, so `migrate` over an older database adds the kind and keeps every row. `services/mcp/tests/loop_schema.sql` is the same file below its two-line header. `RunRecord` gains `harness` (the column spec 0028 added), which reclaim keys on. An older SQLite file keeps the CHECK it was made with (spec 0028), so it refuses `reclaim_freed` until it is made again.

### 3. `GET /pressure` (`api.py`, `dispatch.Dispatcher.pressure_status`)

The route is read-only and behind the bearer token, `GET` only (`405` otherwise), with no query (`400`).

- **Gate off** (no `--pressure-gate`, or no `--graphs-dir`): `200` `{"enabled": false, "known": false, "ok": null, "reasons": ["pressure gate is off"]}`. A typed absence: `ok` is never `true` for a host that was not measured.
- **Gate on**: the configured `PressureGate`'s verdict now, with the in-flight count `POST /runs` would use (runs `RUNNING` or `UNKNOWN` in the store, and those starting here). The answer is `200` `{"enabled": true, "known": true, "ok": <verdict>, "reasons": [...]}`. The reasons are the gate's fixed lines (`free_mem_mb 100 < 512`, `load_per_core unmeasurable`), which name a probe and a number, never a path, a host or a secret.

### 4. `force_reason` through hub-mcp (`loop_control.py`, `server.py`)

`loop_start` takes an optional `force_reason` (default `None`). It is a string of 1 to 500 characters once trimmed, with no control character (`\x00` to `\x1f`, `\x7f`). Anything else raises `ValueError` before any call, as every other bad argument does; MCP turns that into a tool error. When given, it is sent trimmed in `POST /runs`' body; when not, the body is what it was. A collision is still `ok: false`, `status: 409`, `reason: conflict`, with loop-engine's sentence as `detail`.

### 5. `changed_files` and `force_reason` through the web app

`POST /api/v1/runs` (`src/lib/loop-control.ts`, `openapi/hub-api.yaml` `StartRunRequest`) takes:

- `changed_files`: at most 200 relative paths of 1 to 256 printable ASCII characters, with no leading `/`, no backslash and no `..` segment. This is loop-engine's rule, restated, not imported. None may be given with `dry_run: false`, and an empty list sends nothing.
- `force_reason`: as hub-mcp's.

Anything else is `400` `bad_request`, with no call. When loop-engine answers `409` with its `changed_files_conflict`, the route's `409` `LoopControlError` adds `collision: true`. It passes on no list of the other runs or their files.

The start form (`src/components/RunControls.tsx`) gains an optional "Changed files" box, one path per line. On a `409` marked `collision`, it shows an inline notice with an **Override reason (audited)** field (at most 500 characters) and a **Start with override reason** button. The button is disabled until a reason is typed, and sends the same start again with `force_reason`. A `409` without the mark (a run id that is taken) shows the refusal only.

The OpenAPI `RunEvent.kind` also takes `collision_override` (spec 0028's, missing from it) and `reclaim_freed`. `src/lib/api-surface.ts` is unchanged: no operation's method, path or summary changed.

### 6. The cross-service proof

`scripts/e2e_loop_mcp_facts.py` adds check 8, before the teardown (now check 9). Against a live `serve` and PostgreSQL 16, with no mock, it checks:

- `GET /pressure` is the typed absence (`401` without the token).
- A paused audit run holds `hosts/x.yaml`. A `loop_start` naming that file is `409` `conflict`, bad reasons are refused before a call, and the same start with `force_reason` is `202`. Its `collision_override` event, read through hub-mcp's `loop_run_detail`, holds the trimmed reason and the holder.
- An `UNKNOWN` run is kept (`409` `reclaim_kept`, `alive`) on evidence its process is alive. It is then freed to `FAILED` with a `reclaim_freed` event on evidence its pid is gone.
- A reclaim of a `DELIVERED` run is `409` `not_unknown`, and the run stays `DELIVERED`.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock`, `requirements.txt`, `package.json` and `package-lock.json` are unchanged in every service; the new code uses each service's standard library and React only.

## Out of scope

- Writing `UNKNOWN` from `serve`, and storing a run's pid: a reaper that reclaims without a controller's evidence needs both.
- Reclaim and the pressure snapshot through hub-mcp or the web app: both are loop-engine routes for a controller and an operator here.
- Showing the conflicting runs in the web app: the notice says a collision happened, and `/runs` lists the open runs.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_reclaim_and_pressure_api.py`.

1. Reclaim frees an `UNKNOWN` run on positive evidence. The run becomes `FAILED`, keeps its final node, gets one `reclaim_freed` event with the reason and source, and stops holding its slot and its changed files. A second reclaim is `409` `not_unknown`. Rebooted, `comm_mismatch` and `pid_reused` evidence frees it too, and the row's harness wins over the evidence's. The host probe seam frees on a reboot; with no stored pid it keeps `no_pid`. Tests: `test_reclaim_frees_an_unknown_run_on_evidence_records_reclaim_freed_and_lets_its_slot_and_files_go`, `test_each_kind_of_positive_evidence_frees_it`, `test_the_host_probe_seam_frees_on_a_reboot_and_the_row_names_no_pid`.
2. Anything short of positive evidence keeps the run `UNKNOWN` with its slot (`429` for the next start), writes nothing, and answers `409` `reclaim_kept`. That covers: no probes; a host whose `/proc` cannot be read; evidence that the process is alive; no boot time; no answer about the pid; `null`; no pid; a run going here. Tests: `test_anything_short_of_positive_evidence_keeps_the_run_unknown_and_its_slot`, `test_an_unknown_run_that_a_controller_holds_is_kept`.
3. A run that is `RUNNING`, `PAUSED_ASK`, `DELIVERED`, `ABORTED` or `FAILED` is `409` `not_unknown`, and its row and events are unchanged, even with host probes that would free it. Test: `test_a_run_in_any_other_status_is_409_not_unknown_and_never_touched`.
4. A body with an unknown key, or evidence with an unknown key or a value of the wrong type or range, is `400` and changes nothing. The route is `401` without the token, `405` for `GET`, `404` for no run, `400` for a body that is not an object, `413` over 16 KiB, and `403` without `--graphs-dir`. Tests: `test_a_body_that_is_not_the_schema_is_400_and_changes_nothing`, `test_the_route_needs_the_token_post_a_json_body_a_dispatcher_and_a_run`.
5. `GET /pressure` with the gate off, with or without a dispatcher, is exactly the typed absence. With it on, it answers the verdict and the gate's reasons, never a path; it counts in-flight runs as `POST /runs` does; it is `401`, `405` and `400` as section 3 says. Tests: `test_get_pressure_with_the_gate_off_is_a_typed_absence_never_a_pass`, `test_get_pressure_with_the_gate_on_answers_its_verdict_and_reasons`, `test_get_pressure_counts_the_runs_in_flight_as_post_runs_would`, `test_get_pressure_needs_the_token_get_and_no_query`.
6. On PostgreSQL 16, `loop-engine migrate` run three times over a database made by spec 0028's schema file, with a run and a `collision_override` event in it, keeps every row. The database then has one `events_kind_check` naming `reclaim_freed`, accepts the event (it refused it before), and still refuses an unknown kind. Reclaim on PostgreSQL frees on evidence and keeps a run whose lock another session holds (`held`). Tests: `test_reclaim_freed_is_an_event_kind_in_both_stores`, `test_migrate_three_times_over_a_0028_schema_keeps_every_row_and_accepts_reclaim_freed`, `test_reclaim_on_postgres_frees_on_evidence_and_keeps_a_run_another_controller_holds`. Column and schema parity: `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file`, `tests/test_loop_schema_pg.py::test_columns_match_the_sqlite_store`.
7. hub-mcp's `loop_start` passes a collision on as `409` `conflict`, sends `force_reason` trimmed only when given (500 characters inclusive), and refuses an empty, blank, too long, control-character or non-string reason before any call. Its tool schema has `force_reason` defaulting to `null`. Tests in `services/mcp/tests/test_loop_control.py`: `test_force_reason_overrides_a_collision_and_is_sent_trimmed_only_when_given`, `test_bad_arguments_are_refused_before_any_call`, `test_the_server_registers_the_control_tools_and_loop_graphs`.
8. The web app's `POST /api/v1/runs` forwards `changed_files` and a trimmed `force_reason` and sends neither when not given. It refuses each bad path or reason `400` with no call. It marks loop-engine's `changed_files_conflict` as `collision: true` and passes on no other run's id. Tests in `services/web/tests/loop-control.test.ts`, "changed_files and an audited force_reason on POST /api/v1/runs (spec 0031)": `forwards a dry run's changed files and the trimmed reason, and sends neither when not given`, `refuses a bad changed file or reason 400 bad_request with no call`, `says collision: true for loop-engine's changed_files_conflict, and passes on no list of the other runs`.
9. The start form has the changed-files box, and shows no override until a collision. It builds its body from the form, opens the override only on a `409` marked `collision`, retries with the trimmed reason (not an empty or too long one), and renders the notice, the "Override reason (audited)" field and a button disabled until a reason is typed. Tests in `services/web/tests/runs-control-page.test.ts`: `shows an admin the start form, with dry run checked, and each run the actions its status allows`, and "the start form's collision override (spec 0031)".
10. The contract: `POST /api/v1/runs` with an override is `503` `loop_control_not_configured` while loop control is off. `StartRunRequest` takes clean paths and a plain reason and refuses the rest. `LoopControlError` takes `collision: true` and no list of runs. `RunEvent` takes `collision_override` and `reclaim_freed`. Tests in `services/web/contract/loop-control.test.ts`, "POST /api/v1/runs changed_files and force_reason (spec 0031)".
11. The cross-service proof's check 8 passes as section 6 says (`scripts/e2e_loop_mcp_facts.py`, CI's `e2e` job), with 9 checks in all. hub-mcp's copy of the schema is the same file (CI's `docs` job). Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py`.

### Manual (what the owner checks)

- [ ] On a `serve --graphs-dir graphs`, `curl -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8090/pressure` shows `"enabled": false`; with `--pressure-gate` on Linux it shows the host's verdict.
- [ ] On `/runs`, start a dry run naming a file an open run names, and start it again with an override reason; the new run's events show `collision_override`.

## Not tested

- `[not tested]` The host probe seam on a Linux host that rebooted under an `UNKNOWN` run: `/proc`'s readers are spec 0028's tests, and the seam's use here is tested with scripted probes.
- `[not tested]` The start form's clicks in a browser: the app has no DOM test library, so the form's logic is tested as pure functions and its notice as rendered markup.

## Exit path

Each piece goes on its own:

- **Reclaim:** delete `Dispatcher.reclaim`, its helpers and its branch in `api.py`. `reclaim_unknown` and the event kind are additive; a `reclaim_freed` row stays readable as history.
- **The pressure snapshot:** delete `pressure_status`, `PRESSURE_OFF` and the `/pressure` branch.
- **The override in hub-mcp and the web app:** delete `force_reason` from `loop_start`, from `upstreamRequest`, from `StartRunRequest`, and the notice from `RunControls.tsx`; a collision is then a plain `409` again, as before this spec.

Replacing reclaim's evidence: any controller that can report the five probe answers can call the route. A reaper inside `serve` would call `reclaim` with its own probes.

## Points to (read when)

- [Spec 0028](0028-supervisor-graph-pressure-gate-and-topology-api.md): read for the gate, `UNKNOWN`, `reclaim.assess` and the collision check this wires.
- [Spec 0024](0024-hub-mcp-loop-control-tools.md) and [spec 0025](0025-web-loop-control-actions.md): read for `loop_start` and the web app's control routes.
- [The loop-engine README](../../services/loop-engine/README.md): read for the routes.
- [The loop-engine runbook](../runbooks/run-and-test-loop-engine.md): read to run the tests and the proof.

## Decision log

- 2026-12-04: a run held by a controller (going on this server, or its PostgreSQL lock taken) is kept with the reason `held`, beside `reclaim.assess`'s own reasons, rather than probed: a held lock is evidence the controller is alive.
- 2026-12-04: the run's last change (`updated_at`) is its record time for `assess`, not its creation: a resumed run's process starts after the run was created, and reading it as a reused pid would free a live run.
- 2026-12-04: hub-mcp refuses a bad `force_reason` with `ValueError` (a tool error), as it refuses every other bad argument, rather than an answer with `reason: bad_request`; the web app's route answers `400` `bad_request`.
- 2026-12-04: hub-mcp and the web app refuse a control character in `force_reason`, which loop-engine (spec 0028) allows but NUL; loop-engine's rule is unchanged, so its own tests and callers stand.
- 2026-12-04: the web app's collision answer carries a `collision: true` flag only, not loop-engine's `conflicts` list, so no other run's files reach the browser from this route.
