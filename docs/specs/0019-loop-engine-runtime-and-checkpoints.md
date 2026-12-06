---
id: SPEC-0019
kind: spec
title: loop-engine slice 2, a runtime with parallel judge panels, risk routing, append-only checkpoints and an OmniRoute adapter
status: done
date: 2026-12-02
created: 2026-12-02
updated: 2026-12-06
accepted-evidence: "PR #19, commit e4d2755"
done-evidence: "PR #19, commit e4d2755"
supersedes: []
superseded-by:
---

# Spec 0019: loop-engine slice 2, the runtime and its checkpoints

## Context

[Spec 0016](0016-loop-engine-graph-schema-and-validator.md) gave `services/loop-engine/` a graph format and a validator that runs nothing. This slice adds the engine that runs a valid graph: it routes on risk facts it computes itself, runs judge panels in parallel, bounds every loop, pauses for a person, checkpoints each step so a stopped run resumes without repeating work, and ends every run with a hashed receipt. It is a library and a command line. Nothing is deployed, no host changes, and no test calls a model.

### What and why

The agents' review loop today is hard-coded in their harness, and a crash in it loses the run. A runner that reads the graph as data, writes each settled step before it moves on, and computes routing facts itself, not by asking a model, can be stopped at any point and resumed, and its result can be checked from its receipt.

The owner's brief for this slice, on 2026-12-02, asked for: the runtime core in `services/loop-engine/` with no new runtime dependency; PostgreSQL 16 checkpoint DDL tested against a real server; OmniRoute as the model path, per the earlier decision **O4** (spec 0016); no live model call in any test. Where the code lives for good (**P4**) stays open, as in spec 0016.

## Approach

### How a run goes

`run_graph(graph, store, executors, artifacts, run_id=..., inputs=..., resume=False)` returns the run's receipt.

1. **Pre-flight.** `validate_graph` runs first. Any V01 to V08 error, a connection adapter the executors cannot serve, or a script check with no bound command refuses the run (`GraphInvalid`) before a run row is written or any executor is called.
2. **The walk.** From the entry, each node entered takes the next step index; a panel takes one per judge and one for its join. Each settled step is written to the checkpoint store, with the node it routes to, before the walk moves on.
3. **Workers** get the run's inputs, the findings of the judges or the script that sent the work back, and any steer messages. When a worker finishes, the engine takes the change under review from its diff source (`git diff BASE..HEAD` in a checkout, or a fixed change in tests and dry runs) and records its paths and sha256.
4. **Diamonds** are evaluated by the engine from the changed paths (`src/loop_engine/risk.py`), never by a model:

   | Fact | True when a changed path |
   |---|---|
   | `touches.hosts` | is under `hosts/` |
   | `touches.ci` | is under `.github/` |
   | `touches.migrations` | has a `migrations/` folder, or ends in `.sql` |
   | `touches.secrets` | names `secret`, `openbao`, `vault`, `sops`, `credential` or `auth`, or is a `.env` file |
   | `touches.foss_register` | is `docs/standards/components.*`, a numbered `docs/standards/NNNN-components.*` or a `foss-exceptions.*` file |

   Paths are compared lower-cased. The rules are wide on purpose: a false positive costs one more judge, a false negative skips one. A path that is not plain (absolute, with `..`, empty) sets every fact. `{"any": [...]}` is YES when one fact is true, `{"all": [...]}` when every one is.
5. **Judges** in a panel run at the same time (`concurrent.futures`), each in its own call. A judge sees the run's inputs, its own criteria, and the change under review with its sha256; never a worker's notes, the builder's feedback or another judge's verdict. A judge result is BLOCKED, never PASS, when the executor raises, times out or answers malformed, when the verdict is not PASS, FAIL, BLOCKED or ESCALATE, or when a PASS names a `reviewed_diff_sha256` other than the engine's own hash of the change.
6. **Joins.** Any ESCALATE makes the panel ESCALATE. Otherwise, `all` passes when every judge passes and `quorum` when at least `quorum` do; too few passes give BLOCKED when a judge was blocked, FAIL when not. On anything but PASS, the next worker gets the findings and `feedback_for_builder` of the judges that did not pass, and nothing from those that did.
7. **Bounded rounds.** Each edge with `max_rounds` counts how often it is taken; once the count is spent, the run goes to `on_exhausted` instead.
8. **Asks.** At an `ask` with no answer, the run records the question, sets `PAUSED_ASK` and returns its receipt. `answer_ask(run_id, "YES" | "NO")` then `run_graph(..., resume=True)` routes the answer.
9. **Steer.** `enqueue_steer(run_id, message)` leaves a message for the next worker the run starts; a worker that crashed and is tried again gets the same messages.
10. **Resume.** A resumed run walks again from the entry. At every step index with a settled row it takes the recorded result instead of running the node, so no settled step runs twice, round counters come back exactly, and the walk reaches the recovery frontier where new work begins. A settled row is one with status `ok` or a verdict (a judge that crashed settled as BLOCKED). A worker that crashed leaves an unsettled row and is tried again. Resume is refused when the graph's sha256 differs from the run's, and the run fails when the change under review is no longer the one checkpointed. Resuming a delivered or aborted run returns its receipt and runs nothing.

### Checkpoints

`CheckpointStore` (`src/loop_engine/checkpoint.py`) keeps runs in SQLite through the standard library. [`sql/loop_schema.sql`](../../services/loop-engine/sql/loop_schema.sql) is the same four tables as a PostgreSQL 16 schema `loop`, for the shared `facts-db` server the proposal named (decision O3 there is still open):

| Table | Holds | Changes |
|---|---|---|
| `loop.runs` | run id, graph id and sha256, inputs, status (`RUNNING`, `PAUSED_ASK`, `DELIVERED`, `ABORTED`, `FAILED`), final node, receipt and its sha256 | status, final node and receipt only; never after `DELIVERED` or `ABORTED`; never deleted |
| `loop.steps` | one row per settled step or failed try: step index, node, round, status (`ok`, `crash`, `timeout`, `malformed`), verdict, output, `reviewed_diff_sha256`, `receipt_sha256`, `tokens_in`, `tokens_out`, next node | append-only |
| `loop.events` | created, resumed, ask, answer, steer, finished | append-only |
| `loop.steer_inbox` | steer messages and the step that consumed each | consumed once, never deleted |

Triggers enforce each "Changes" rule in both databases, and CHECK constraints refuse a malformed hash, verdict or status. The file creates no role and grants nothing: the role that owns `loop` and who may read it are the platform's to set when it deploys the engine, which is not part of this slice. The engine itself writes only SQLite in this slice; a PostgreSQL store with the same interface is the deploying slice's.

### Receipts

Every run that stops (delivered, aborted, paused, failed) returns and stores a receipt, format `loop-engine-receipt/v1`: the run id, graph name, `graph_sha256` (the sha256 of the graph's canonical JSON, so layout does not change it), `inputs_sha256`, status, final node and its action, reason or question, the last `reviewed_diff_sha256`, `total_tokens_in` and `total_tokens_out` (every try counted), the count of each bounded edge (`rounds`), and every settled step with its verdict and its own `receipt_sha256`. `receipt_sha256` is the sha256 of the receipt's canonical JSON (sorted keys, no spaces) without that field. The receipt holds no time, so the same run gives the same receipt; it is what slice 3 writes into the facts as evidence.

### Executors

`NodeExecutor` is one method, `execute(NodeRequest) -> NodeResult` (`src/loop_engine/providers.py`).

- **`OmniRouteAdapter`** runs workers and judges against an OpenAI-compatible `/v1/chat/completions` endpoint, set only by the environment: `LOOP_ENGINE_OMNIROUTE_URL`, and `LOOP_ENGINE_OMNIROUTE_API_KEY_FILE` or `LOOP_ENGINE_OMNIROUTE_API_KEY` (one, not both). The key is sent as a Bearer header and appears in no error, output, receipt or `repr`; errors name neither the key nor the URL nor the server's words. Environment proxies are not used and redirects are refused, so the key goes to that one address. A judge must answer one judge-result/v1 JSON object (`verdict`, `judge`, `reviewed_diff_sha256`, `findings`, `feedback_for_builder`); a malformed answer is asked for once more with the reason, then is BLOCKED. An HTTP error, a refused connection or a timeout is BLOCKED.
- **`ScriptExecutor`** runs a script node's `check` as the argument list bound to it (`--checks FILE`), with `shell=False`, a timeout and no stdin. Exit 0 is PASS; 126, 127, a signal, a timeout or a missing command is BLOCKED; any other exit is FAIL. Stdout and stderr keep their last 4,000 characters, redacted with V08's patterns and the model key. The script's environment drops every `LOOP_ENGINE_OMNIROUTE_*` variable and adds `LOOP_ENGINE_RUN_ID`, `LOOP_ENGINE_NODE`, `LOOP_ENGINE_ROUND` and `LOOP_ENGINE_CHECK`.
- Every string in a step's output is redacted with V08's patterns before it is checkpointed.

### Command line

```
loop-engine run GRAPH --dry-run [--changed-file PATH]... [--json]
loop-engine run GRAPH --db runs.sqlite --base main [--checks checks.json] [--repo DIR] [--input KEY=VALUE]... [--run-id ID]
loop-engine run GRAPH --db runs.sqlite --resume ID [--answer YES|NO] [--steer TEXT] ...
```

`--dry-run` uses stub executors (workers do nothing, judges and scripts pass) and a fixed change made of the `--changed-file` paths, so it spends nothing and shows the route. Exit codes: 0 delivered, 1 invalid graph (nothing run), aborted or failed, 2 usage or configuration error, 3 paused for an answer. `validate` and `schema` are unchanged.

## Components (STD-0006)

No new runtime dependency: `requirements.txt` stays empty. The runtime uses `sqlite3`, `urllib.request`, `concurrent.futures`, `hashlib`, `json` and `subprocess` from the standard library. The PostgreSQL tests use the `psql` client, which CI's `ubuntu-24.04` runner image carries, against the same pinned `postgres:16.10-bookworm` service image the `app` and `hub-mcp` jobs use; no driver is installed.

## Out of scope

- Deploying anything: the controller, runner Jobs, the chart in `jonhill90/central-hub`, the `loop` schema on `facts-db`, its role and grants, and the network path to OmniRoute.
- A PostgreSQL-backed store in the engine, locking two resumers of the same run against each other, and ask deadlines (`deadline_days` is not yet enforced).
- Adapters other than `openai-compatible` (`claude-code`, `codex`, `gemini`): a graph naming one is refused by a runner that cannot serve it.
- Notifying a person of an ask (slice 3), G8 and G9 facts, and the `evidence` sha256 constraint.

## Acceptance criteria

### Automated

All in `services/loop-engine/`, run by CI's `loop-engine` job ([`ci.yml`](../../.github/workflows/ci.yml)) and by [its runbook](../runbooks/run-and-test-loop-engine.md):

- [ ] Spec 0016's 178 tests pass unchanged: `tests/test_validator.py`, `test_schema.py`, `test_cli.py`, `test_termination.py`.
- [ ] No test reaches anything but loopback: the autouse fixture `_no_external_network` in `tests/conftest.py` fails any other connection.
- [ ] Pre-flight: an invalid graph, a graph with a secret, an unserved adapter or an unbound check starts nothing and writes no run: `tests/test_runner.py::test_an_invalid_graph_never_starts`, `test_a_graph_with_a_secret_never_starts`, `test_an_unserved_adapter_or_unbound_check_never_starts`, `test_cli_refuses_an_invalid_graph_before_running`.
- [ ] The three starter graphs run end to end: `test_pr_review_loop_delivers`, `test_scheduled_eval_loop_delivers_and_alerts`, `test_scheduled_eval_loop_retries_a_blocked_suite_then_aborts`, `test_bugfix_reproduce_loop_delivers_and_aborts_when_it_cannot_reproduce`, `test_bugfix_tests_fail_three_times_then_escalate`, `test_cli_dry_run_delivers_every_starter_graph`.
- [ ] Risk facts: `tests/test_risk.py` (each rule, case, a path that is not plain, `any` and `all`, the starter diamond); a plain diff gets `base_panel`'s two judges and a `hosts/`, `.github/`, migration or secret diff gets `full_panel`'s three, security included: `test_a_plain_diff_gets_the_two_judge_base_panel`, `test_a_risky_diff_gets_the_full_three_judge_panel`, `test_cli_dry_run_routes_by_changed_files`.
- [ ] Panels: judges run at the same time (`test_panel_judges_run_at_the_same_time`, a barrier only all three can pass together), see only the change under review (`test_judges_see_only_the_change_under_review`), and the builder gets only the failed judges' findings (`test_the_builder_gets_only_the_failed_judges_findings`); joins `test_join_all` and `test_join_quorum`.
- [ ] Fail-closed judges: malformed output, a PASS for another diff, a raising executor, a non-result and an errored PASS are BLOCKED, never PASS: `test_a_bad_judge_is_blocked_never_pass`, `test_a_lone_judges_bad_output_is_blocked_too`.
- [ ] Bounded rounds: FAIL then PASS on round 2 delivers; spent rounds go to `on_exhausted` (escalate, or abort for the gate): `test_fail_then_pass_on_round_two_delivers`, `test_exhausted_rounds_route_to_on_exhausted`, `test_an_always_failing_gate_aborts`.
- [ ] Crash and resume: a run killed right after its second node resumes with each of those nodes run exactly once, and delivers: `test_crash_after_node_two_resumes_without_running_it_again`; also `test_a_crash_inside_a_panel_reruns_only_the_unfinished_judge`, `test_a_crash_mid_loop_keeps_the_round_counters`, `test_a_failed_worker_fails_the_run_and_resume_tries_it_again`, `test_resume_refuses_a_changed_change_under_review`, `test_resume_refuses_another_graph_or_an_unknown_run`, `test_resuming_a_finished_run_returns_its_receipt_and_runs_nothing`.
- [ ] Ask and steer: `PAUSED_ASK`, then YES delivers and NO aborts as `rejected`: `test_ask_pauses_and_resumes_with_an_answer`, `test_cli_pause_answer_and_resume`; `test_steer_reaches_the_next_worker_once`.
- [ ] Receipts are canonical, deterministic and carry the graph and diff hashes and token totals: `test_the_receipt_is_canonical_and_deterministic`, `test_graph_sha256_ignores_layout`; no secret-looking string, and no value an executor declares secret (the model key), reaches a checkpoint or receipt: `test_no_secret_reaches_a_checkpoint`, `test_an_executors_known_secret_never_reaches_a_checkpoint_or_receipt`, and in the adapter `tests/test_providers.py::test_a_key_in_a_judges_findings_is_redacted`.
- [ ] The checkpoint store: `tests/test_checkpoint.py` (append-only steps and events, the frontier, steer consumed once, ask and answer, final runs, reopening a file, the SQLite tables matching `sql/loop_schema.sql`).
- [ ] OmniRoute against a loopback mock server: Bearer header, structured verdicts, one retry then BLOCKED, HTTP errors, a refused redirect, a timeout, a refused connection, the key in no error or output, configuration from the environment only: `tests/test_providers.py` (`test_judge_sends_bearer_and_parses_a_structured_verdict` to `test_a_script_node_is_not_sent_to_a_model`).
- [ ] Scripts: exit codes, signals, timeouts, no shell, truncation and redaction, no model key in the script's environment: `tests/test_providers.py::test_script_exit_codes` to `test_redact_known_values_and_patterns`; the git diff source: `test_git_diff_artifact` and its two refusals.
- [ ] `sql/loop_schema.sql` on a real PostgreSQL 16: it applies, its columns match the SQLite store, a real run's rows load, append-only and CHECK rules hold, and `DROP SCHEMA loop CASCADE` removes it: `tests/test_loop_schema_pg.py` (CI's service container with `LOOP_ENGINE_REQUIRE_PG=1`, so it fails rather than skips; on a checkout, a throwaway `initdb` cluster under `/tmp`, stopped and removed afterwards).
- [ ] Every starter graph dry-runs to its `deliver` with no network, by stub executors: `tests/test_runner.py::test_cli_dry_run_delivers_every_starter_graph` (offline by the loopback-only fixture), and CI's `loop-engine` job runs the same dry runs again in a network namespace with only loopback.

### Manual (what the owner checks)

- [ ] `loop-engine run graphs/pr-review-loop.json --dry-run` and again with `--changed-file hosts/x.yaml`: the route changes from `base_panel` to `full_panel`.
- [ ] Read one receipt (`--json`) and see the graph hash, the steps and their verdicts, and the token totals.

## Not tested

- `[not tested]` No real model has been called: OmniRoute's own replies (its JSON mode, its usage counts, its errors) were not measured. The adapter is tested against a mock that speaks the OpenAI-compatible shape.
- `[not tested]` A worker on OmniRoute returns text only; making and committing a change needs a CLI adapter (`claude-code`, `codex`) in a runner Job, a later slice.
- `[not tested]` The risk rules are picks; the `auth` and `secret` substrings will match some harmless paths (for example a file named `author.md`), which costs a security judge, never skips one.
- `[not tested]` The PostgreSQL schema has not been applied to `facts-db`, and no role or grant was tried.
- `[not tested]` Two processes resuming one run at once are not kept apart.

## Exit path

The engine is a library and a command line with no runtime dependency; its graphs are plain JSON and its checkpoints plain SQLite or PostgreSQL. Removing this slice: delete `src/loop_engine/{risk,checkpoint,providers,runner}.py`, `sql/`, their tests and the `run` command; the validator stands alone as in spec 0016. Removing a deployed schema: `pg_dump -n loop`, then `DROP SCHEMA loop CASCADE` (tested). Replacing OmniRoute: any OpenAI-compatible endpoint works by changing the environment; any other model path is a new `NodeExecutor`.

## Points to (read when)

- [The service's README](../../services/loop-engine/README.md): read to run a graph or change the engine.
- [Run and test loop-engine](../runbooks/run-and-test-loop-engine.md): read to run the checks CI runs, PostgreSQL included.
- [Spec 0016](0016-loop-engine-graph-schema-and-validator.md): read for the graph format and the checks a run passes first.

## Decision log

- 2026-12-02: resume replays the walk over recorded steps rather than storing the engine's state, so round counters, feedback and the current change come back from the log itself and cannot drift from it.
- 2026-12-02: a panel's judges take fixed step indices (judge order, then the join), so parallel judges finishing in any order still checkpoint deterministically, and a crash mid-panel reruns only the judges with no row.
- 2026-12-02: a judge's PASS counts only with the engine's own hash of the change, as in the proposal's "no silent PASS"; a malformed answer is retried once, then BLOCKED.
- 2026-12-02: the SQLite store is the engine's in this slice, with the PostgreSQL schema kept column for column beside it and tested on a real server through `psql`, so the service keeps no runtime dependency.
- 2026-12-02: run statuses are upper case (`PAUSED_ASK` as the brief named it) in both stores; step statuses keep the proposal's closed error set (`crash`, `timeout`, `malformed`) next to `ok`.
