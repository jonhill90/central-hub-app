---
id: SPEC-0056
kind: spec
title: A graph-engineering runtime, with the planner's plan schema, event-driven DAG waves, concurrency, capability-based assignment, a live repo gate, real pass@k, ingested facts, worker tool calls, an effect ledger, a saga rollback and run forks
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 5A brief, 2026-12-06: close the runtime gaps the round-3 audit found in spec 0050 (twelve items, RT-PLANNER-JSON to RT-FORK), with no new third-party dependency, an additive and idempotent schema, and spec 0051's gate still passing with zero loop rows"
done-evidence: "This spec's pull request, feat/wave5-spec0056-graph-engineering-runtime"
supersedes: []
superseded-by:
---

# Spec 0056: a graph-engineering runtime

## Context

A round-3 audit of spec 0050 against what loop-engine actually does found the delivery half real and the rest thin:

- **The planner was never told the plan's shape.** A live worker got "You are the builder… a short summary", so a plan landed on the board only from `inputs.plan`. No test drove that path through `WorkbenchLive`.
- **Child runs were behind a flag the UI never set.** `/work`'s **Run Task DAG** sent only `{parent_task_id, max_parallel}`.
- **Waves did not overlap.** `serve` defaulted to 2 runs at once. A parent held its slot while it polled its children for up to 30 seconds. A second child got a 429, which ended the wave.
- **Questions stalled the DAG.** A child paused on a question was never settled, and the parent asked a person to "check the board again".
- **No capability graph in dispatch.** A child got `{task_id, parent_task_id, goal, dag_run_id}` and nothing about who should work it. No run row named its parent.
- **`repo_gate` always escalated.** A live run bound no script command, so the gate was BLOCKED every time and pr-review always went to a person.
- **pass@k never ran anything.** It was computed over the last 50 historical runs. Inputs were mixed, and runs a person rescued counted as passes.
- **`ingest_facts` was a no-op.** scheduled-eval-loop's delivery wrote nothing.
- **Tools were prompt text.** Agents saw their tools as one line of their prompt; a served worker had no `tools` payload.
- **No effect ledger.** Nothing recorded what a run changed. The saga only reset board statuses: it could not cancel child runs or withdraw a delivered epic.
- **No fork.** A run could not be branched from a checkpoint.

## Approach

```mermaid
flowchart LR
  P["plan-decompose-loop<br/>planner: PLANNER_INSTRUCTIONS"] -->|"deliver_plan<br/>(+ start_dag)"| B["/work: epic + sub-tasks<br/>role: and cap: labels"]
  B --> D["task-dag-execute<br/>dispatch_child_runs"]
  D -->|"start, parent_run_id,<br/>assignee / capabilities"| C1["child run"]
  D -->|"start"| C2["child run"]
  D -->|"verify_wave: ParkRun"| W["WAITING_CHILDREN<br/>(no slot)"]
  C1 -->|"stops: wake_parked"| W
  C2 -->|"stops: wake_parked"| W
  W -->|"resumed"| D
  D & C1 & C2 --> L[("loop.effect_ledger")]
  L --> S["saga-compensate<br/>cancel runs, cancel tasks,<br/>rollback receipt"]
  R["any run"] -->|"POST /runs/id/fork {step}"| F["fork: steps 0..N copied,<br/>resumed from N + 1"]
```

### RT-PLANNER-JSON: the planner's plan schema

- **The prompt.** A worker node whose agent is `planner`, or which is named `decompose` or `plan`, gets `providers.PLANNER_INSTRUCTIONS` instead of the builder's. These say to end the reply with one fenced JSON object:

  ```json
  {"epic_title": "...", "description": "...", "tasks": [{"id": "...", "title": "...", "role": "...", "capabilities": ["..."], "depends_on": ["..."], "acceptance_criteria": ["..."]}]}
  ```

- **Reading it.** `operational.normalize_plan` maps that schema onto the board's (`epic_title` to `title`, `id` to `key`, `acceptance_criteria` to `acceptance`). `validate_plan` checks a role and up to 8 capabilities, and a task's role and capabilities become its `role:` and `cap:` labels. The OmniRoute adapter keeps a planner's reply whole, up to 16,000 characters, so the fenced block at its end survives.
- **Delivery.** `deliver_plan` still writes the epic, its sub-tasks and their `depends_on` in one transaction. Each task it creates is now a `task_created` row of the run's effect ledger.

### RT-DAG-UI: Run Task DAG with child runs

- **`taskDagRunBody`.** It takes `{childRuns, childGraph}` and sends `dispatch_child_runs: "true"` and `child_graph`, a loop from `CHILD_GRAPHS` (default `pr-review-loop.json`). A sub-task's own `graph:<file>` label still wins.
- **The control.** `RunTaskDag` turns child runs on by default and shows it as a **child runs** chip. In the inspector, **Child runs** and **Child loop** controls sit beside **Max parallel**.
- **Starting the DAG from the plan.** With `inputs.start_dag`, a delivered plan also starts `task-dag-execute` on its epic with child runs (`inputs.child_graph`, `inputs.max_parallel`). That run is a child of the plan run. A refusal is reported in the delivery and never undoes it.

### RT-VERIFY-WAVE: event-driven waves

- **A new status.** `WAITING_CHILDREN` is open, so its changed files still count, but it is never final and holds no slot (`SLOT_STATUSES` is unchanged).
- **Parking.** While a child it started is still going (RUNNING, UNKNOWN or itself parked), `task_dag_verify` raises `runner.ParkRun`. The step is not recorded. The run stops `WAITING_CHILDREN` with a receipt naming the children, and lets its slot and lease go.
- **Waking.** Each time a run the dispatcher holds stops, `Dispatcher.wake_parked` resumes every parked run none of whose children is RUNNING or UNKNOWN; `serve` also does this once at its start. The verify step then runs again. A refused wake (a 429) leaves the run parked for the next stop.
- **Children paused on a question.** Such a child's sub-task is moved to `blocked`, with a comment naming the question (`awaiting_answer` in the step), and the parent goes to its own ask without holding a slot. A blocked sub-task linked to a child is moved again when that child ends, so an answered child that delivers closes its task.
- **Without a dispatcher** (`loop-engine run`), the old bounded wait is kept.

### RT-CONCURRENCY: eight at once

`serve`'s runs at once (`dispatch.serve_concurrency`) come from `--max-concurrent-runs`, else `LOOP_ENGINE_MAX_CONCURRENT_RUNS`, else **8** (it was 2), always from 1 to 64. The c1 chart still pins `maxConcurrentRuns: 2`. Raising it there is a platform change, owner-gated as **OWN-G4** (the owner's decision 4 of the round-3 plan), prepared but not applied here.

### RT-CAPABILITY-GRAPH: who works a child

- **The parent column.** `loop.runs.parent_run_id` is a nullable column, added with `ADD COLUMN IF NOT EXISTS` and also in SQLite's added columns. Every child, eval trial and DAG started from a plan records the run that started it. `child_runs(parent)` lists them.
- **Choosing the agent.** `OpsExecutor._assignment` puts `required_capabilities` (from `cap:` labels), `assignee_agent_id` and `agent_selection` into the child's inputs:
  - **`assignee`:** the task's own assignee, when it is an active workbench agent.
  - **`capabilities`:** else the active agent (not paused or draft) whose skills, tools, primary model's capabilities and role words cover every `cap:` label. The one also matching the most `role:` labels wins, ties broken by id.
  - **`none_matched`** or **`graph`:** no agent was chosen; the graph's own agents run the child.
- **Running as the assignee.** A live worker of such a child runs as that agent when it is active with a primary model and is not one of the graph's judges (V07: no self-review). Otherwise it runs as the node's agent, and its output says why (`assignee`).

### RT-REPO-GATE: a real repository verdict

`repo_gate.RepoGate` is opt-in: `serve --repo-gate-config FILE`, or `LOOP_ENGINE_REPO_GATE_CONFIG`, with `--allow-live-workbench`. A live script node whose check the file binds runs the gate's commands.

- **Bounded.** The file names `root`, a git checkout, and per check 1 to 8 argv lists. Each program is a bare name from an allowlist (`git` with a read-only subcommand, `python3`, `pytest`, `uv`, `npm`, `node`, `make`, `ruff`, `go`, `cargo`, `true`, `false`), never a shell. There is one deadline for the whole check, at most 1,800 seconds. A file with anything else is refused whole at start.
- **Isolated.** The commands run in a new detached `git worktree` at the run's `head_sha`, or HEAD, which is removed afterwards. Their environment is PATH, LANG and HOME only, plus the run's id and node. Nothing a run or a model gives becomes an argument.
- **Gated.** Each check is admitted by `PolicyGate.admit_tool` for `loop-engine:repo-gate`, whose allowed tools are exactly the configured checks.
- **A real verdict.**
  - **PASS:** every command exits 0.
  - **FAIL:** a command exits otherwise; the later ones are not run.
  - **BLOCKED:** a timeout, a signal, 126 or 127, or a revision that cannot be checked out.

  The output is a receipt: the revision, and per command its argv, exit code, time, output tails (redacted) and sha256. The receipt carries its own sha256 and is a `repo_gate` effect of the run. Live pr-review now reaches its judges instead of always escalating.

### RT-PASSK: real repeated trials

- **The suite.** With `inputs.suite`, a JSON list of at most 10 `{"graph", "inputs"?, "id"?}`, `eval_passk` runs `trials` (n) child runs of each task, with `k` at most n and both at most 10.
- **The trials.** Each trial's inputs are exactly the task's, so every trial's receipt has the task's `inputs_sha256`, the group's key. Trials are dry unless `trials_dry_run` is `false` on a live eval run. Their ids come from the eval run, the task and the trial, so a woken run never starts one twice. The eval run parks while trials go.
- **The numbers.** Per task: n, c (autonomous deliveries only), `assisted` (delivered after a person's answer: never a pass), `awaiting_answer`, pass@1, the unbiased pass@k = 1 − C(n−c, k)/C(n, k) and pass^k = C(c, k)/C(n, k), and the plug-in (c/n)^k. Regressions are judged against `inputs.baseline` as before.
- **The recorded mode** (no suite) also counts a run a person answered as `assisted`, not as `c`.

### RT-INGEST-FACTS: verified results as facts

The `ingest_facts` delivery takes three sources:

- the run's measured eval result: one `verdict` fact per graph or suite task, on `loop-run:<run>/<task>`, `measured_live`, the run's receipt its evidence;
- `inputs.facts`;
- else the last fenced `{"facts": [...]}` a worker of the run replied (`inferred` or `not_tested`).

`RuntimeFactsStore.ingest_facts` checks every fact against the ontology first, then appends them all in one transaction or none. Each fact's id is a hash of its subject, predicate and object, so a fact already kept is reported as a duplicate and never written twice. Each fact carries an `evidence_sha256` and is a `fact_asserted` effect of the run. A dry run asserts nothing and lists what it would.

### RT-WORKER-TOOLS: tool calls, not prompt text

`worker_tools.py` turns an agent's grants into the provider's own structured `tools`.

- **What is offered.** A grant `<connector id>.<action>`, or `<connector id>.*`, of a connector bound to the agent and switched on, whose action is a read in `connector_exec`'s catalog; writes are never offered. This covers the openai, openai_compatible and anthropic kinds.
- **Each call.**
  - It is admitted by `PolicyGate.admit_tool` with a policy allowing exactly the granted tools, so a made-up or ungranted name is refused and never run.
  - Its arguments must be a JSON object of the action's parameters.
  - It runs through `ConnectorExecutor.execute`, which uses the connector's key, redacts the answer and appends to the change trail.
- **Bounded.** At most 4 model rounds a step, each one past the first admitted again by the gate, and 4 calls a round.
- **Audited.** Each call is listed in the step's `tool_calls` and is a `connector_call` effect of the run.

### RT-EFFECT-LEDGER: what a run changed

- **The table.** `loop.effect_ledger` (and SQLite's `effect_ledger`, beside the runs) holds `effect_id`, `run_id`, `step_id`, `effect_kind` (`child_run`, `task_created`, `fact_asserted`, `connector_call`, `repo_gate`, `rollback`), `target_ref`, `payload_json`, `status` (`applied`, `compensated`, `irreversible`, `recorded`), `compensated_by` and `created_at`.
- **Append-only, with one change.** A trigger refuses DELETE, TRUNCATE and any UPDATE except one: an `applied` row may be marked `compensated` once, naming what compensated it.
- **Idempotent.** `record_effect`'s id is a hash of the run, the kind, the target and a key, so a resumed step records nothing twice.
- **Grants.** `facts_reader` gets SELECT and `facts_loader` SELECT, INSERT and UPDATE, never DELETE.
- **Reading it.** `GET /runs/<id>/effects?limit=` (1 to 500, default 200) answers the ledger and the run's child runs. `GET /runs/<id>` now names `parent_run_id`.

### RT-SAGA: rollback through the ledger

Given a failed run, `saga-compensate` also plans over its ledger and its children's tasks (`ledger_plan`, in the approved plan's sha256):

- **`cancel_run`:** a child not ended. `Dispatcher.cancel_run` stops a run going here before its next node (`runner.CancelRun`), and makes a paused, parked or failed one ABORTED at once. Either way the outcome is `cancelled` and the receipt says why.
- **`cancel_task`:** a task the run created that is not done. It is moved to `cancelled` with a saga comment, unless the board's own compensation just reopened it.
- **`kept`:** what nothing undoes: a fact asserted (facts are append-only), a connector read, a child that ended.

Each undone effect is marked `compensated` by the rollback's receipt. The receipt is a `rollback` row of the saga run's own ledger, status `recorded`, which no update can change. It lists the runs cancelled, the tasks cancelled, what was kept and what was left, and carries its own sha256.

### RT-FORK: branch a run from step N

`POST /runs/<id>/fork` `{"step": N, "run_id"?, "start"?}`, and the web app's admin-only `POST /api/v1/runs/{runId}/fork`:

- **The new run.** It has the same graph (found by its sha256) and mode as the source. Its inputs are the source's plus `forked_from_run_id` and `forked_from_step`. It holds a copy of the source's settled steps 0 to N, each row as it was (`CheckpointStore.copy_steps`).
- **Starting it.** It is resumed from step N + 1 (202), so the walk replays the copied steps and then goes on. With `start: false`, or with no slot free now, it stays FAILED with a fork receipt, to resume later (201).
- **The source** is never changed.
- **Refusals:** `400` for a bad body; `404` for no such run; `409` for a step not settled, a taken id or a graph no longer in `--graphs-dir`; `403` for a live source on a dry-only server.

### The schema

Every addition to `sql/loop_schema.sql` is additive and idempotent:

- **Runs:** `ADD COLUMN IF NOT EXISTS parent_run_id` and a partial index on it. The runs' status CHECK is replaced with the same `DROP CONSTRAINT IF EXISTS`, then `ADD` pattern as before; it only widens, adding `WAITING_CHILDREN`.
- **The effect ledger:** `CREATE TABLE IF NOT EXISTS loop.effect_ledger` with its index, and `CREATE OR REPLACE` for its function and three triggers.
- **Grants:** two more `GRANT`s in the role-guarded block.

Applying the file three times on PostgreSQL 16 succeeds and changes nothing the second and third times. hub-mcp's test copy of the file is kept byte for byte.

## Rules

1. No new third-party dependency: the Python standard library, SQL, TypeScript and React.
2. Schema changes are additive and idempotent, and keep `facts_reader` and `facts_loader` to the rights above.
3. Fail closed. An unknown tool, an unbound check, an unsound gate configuration, an invalid fact or a step that is not settled is refused, never run, written or passed.
4. A parked run holds no slot. A woken run decides from the stores again, never from memory.
5. A run a person rescued is never counted as an autonomous pass.
6. The OpenAPI file and `api-surface.ts` list the same operations.

## Not in scope

- **A cluster flip.** Raising the c1 chart's `maxConcurrentRuns` is owner-gated (OWN-G4).
- **Write tools.** `comment_issue` and `append_note` stay refused: that is Wave 6's approval queue.
- **Undoing a fact.** Facts are append-only; a person supersedes one.
- **Undoing a commit or a pull request.** A rollback never reverts git history.
- **Counterfactual candidates for graph-evolve,** and a graph editor.

## Acceptance criteria

### Automated

In `services/loop-engine/tests/test_spec0056_runtime.py`, on SQLite and PostgreSQL 16 where a store is touched:

1. **RT-PLANNER-JSON:**
   - `test_a_planner_node_is_told_the_plan_schema_and_a_builder_is_not`;
   - `test_the_planner_schema_is_normalized_and_validated_like_the_board_s`;
   - `test_a_live_planner_reply_becomes_an_epic_and_its_dependent_sub_tasks_in_one_delivery`, through `WorkbenchLive` with a stub transport.
2. **RT-DAG-UI:** `test_a_delivered_plan_may_start_its_task_dag_with_child_runs_at_once`; in `services/web/tests/spec0056.test.ts`, `sends dispatch_child_runs and a child graph, and nothing new without them` and `shows on /work that child runs are on and which loop each child runs`.
3. **RT-VERIFY-WAVE:**
   - `test_verify_wave_parks_the_parent_frees_its_slot_and_children_run_side_by_side`: two children in one wave, no 429, woken without an ask;
   - `test_a_parked_run_holds_no_slot_and_is_resumable_only_by_its_dispatcher`;
   - `test_a_child_paused_on_a_question_blocks_its_task_with_the_question_and_never_deadlocks`.
4. **RT-CONCURRENCY:** `test_serve_runs_eight_at_once_by_default_and_the_flag_or_environment_override_it`.
5. **RT-CAPABILITY-GRAPH:** `test_a_child_run_names_its_parent_its_assignee_and_the_capabilities_it_needs` and `test_a_live_worker_runs_as_its_assignee_but_never_as_a_judge_of_its_own_work`.
6. **RT-REPO-GATE:**
   - `test_the_repo_gate_runs_its_allowlisted_checks_in_a_worktree_and_gives_a_real_verdict`: PASS, FAIL, a timeout BLOCKED, an unbound check refused by the gate, a bad revision refused, every worktree removed;
   - `test_the_repo_gate_refuses_a_configuration_that_is_not_sound`;
   - `test_live_pr_review_reaches_a_repo_verdict_instead_of_escalating`.
7. **RT-PASSK:**
   - `test_pass_hat_k_is_the_consistency_estimator_and_assisted_runs_never_count_as_passes`;
   - `test_eval_passk_runs_k_real_trials_per_task_grouped_by_inputs_sha256`: n = 3 and k = 2, the trials' receipts sharing the task's `inputs_sha256`;
   - `test_a_trial_a_person_answered_is_assisted_and_k_is_bounded`.
8. **RT-INGEST-FACTS:** `test_ingest_facts_is_atomic_deduplicated_and_dry_runs_assert_nothing`; the eval test above ingests its measured result.
9. **RT-WORKER-TOOLS:** `test_only_granted_reads_of_bound_connectors_become_structured_tools` and `test_a_live_worker_s_tool_calls_run_through_the_gate_fail_closed_and_are_audited`.
10. **RT-EFFECT-LEDGER:**
    - `test_the_effect_ledger_is_append_only_idempotent_and_compensated_once`;
    - `test_the_effect_ledger_s_triggers_refuse_a_delete_or_a_rewrite_on_sqlite`;
    - `test_the_schema_grants_the_effect_ledger_to_both_platform_roles_and_applies_three_times`;
    - `test_get_effects_answers_a_run_s_ledger_and_its_children`.
11. **RT-SAGA:** `test_a_saga_rolls_a_failed_run_back_through_its_ledger_and_records_an_immutable_receipt` and `test_cancel_stops_a_running_child_before_its_next_node`.
12. **RT-FORK:** `test_a_run_forks_from_step_n_into_a_new_run_and_the_source_never_changes` and `test_post_fork_over_http`; in `services/web/tests/spec0056.test.ts`, `checks the body before any call and sends it to loop-engine's fork route`, `is off (503) and makes no call while loop control is not configured` and `is in the OpenAPI contract and the /harness copy of it`.
13. **Earlier specs still hold:**
    - `tests/test_checkpoint.py`, `tests/test_loop_schema_pg.py` and `tests/test_migrate_and_facts_emit.py`: the SQLite and PostgreSQL tables match; `migrate` runs twice more and changes nothing (27 triggers);
    - `tests/test_spec0050_execution.py`: delivery, child runs and the recorded pass@k, now with `assisted`;
    - `services/web/tests/harness.test.ts`: 88 operations, with the fork;
    - `services/web/tests/command-center.test.ts`: a parked run is in flight.

### Manual

1. **The real-data gate:**
   - **How:** [run the real-data visual harness](../runbooks/run-the-real-data-visual-harness.md) with `--mode gate` on a clean commit.
   - **Expect:** exit 0, `gate_pass` true, `git_dirty` false and `loop_rows` 0.
2. **On a live server:**
   - **How:** start Run Task DAG with child runs on an epic of three sub-tasks, two of them independent.
   - **Expect:** `/runs` shows the parent `WAITING_CHILDREN` while its two children are `RUNNING` side by side, then `DELIVERED`.
