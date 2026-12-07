---
id: SPEC-0040
kind: spec
title: The audit's P0 and P1 hardening, gated live loop dispatch, three new loop graphs, fault localization with a recovery frontier, and the task board's dependency graph on /work
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #46, commit 9373d9a"
done-evidence: "PR #46, commit 9373d9a"
supersedes: []
superseded-by:
---

# Spec 0040: hardening, gated live loops and the task DAG

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). On c1, `liveWorkbench.enabled: true` gives `serve` `--allow-live-workbench`, so a live run may start, with keys only from the `k8s-secret` vault (`providerSecrets.enabled: false`); no live run on c1 is proven here. Manual checks below: 0 of 4 ticked.

## Context

An audit of specs 0035 to 0039 found gaps where a key, a budget or a run could go further than its owner meant:

- **P0, a key could leave its endpoint.** A provider's `kind` and its `base_url` were checked apart: an `anthropic` provider could name any public host, and `secret_resolver` would read the Anthropic key and send it there. An `openai_compatible` provider with a key on a cluster Service could be plain `http`.
- **P1, the secrets folder was an allowed variable.** `env:LOOP_ENGINE_PROVIDER_SECRETS_DIR` passed the `LOOP_ENGINE_PROVIDER_` prefix, so a row could send a mount path to a provider as if it were a key; so could any `_PATH`, `_FILE`, `_URL` or `_DSN` variable with that prefix.
- **P0, a live run could be resumed dry.** `POST /runs/<id>/resume` defaulted to a dry run whatever the run had been, and the web app's Resume always sent `dry_run: true`: a live run would continue on stub executors, its judges "passing" a change nobody reviewed.
- **P1, budgets could be overrun at once, or by an unpriced model.** Admission read the ledger but reserved nothing, so N chat turns at once could all pass `rpm_limit` or `daily_tokens_limit`; a model with no price was never counted against `daily_cost_usd_limit`; and a provider that reported no tokens was recorded as `0`.
- **P1, no trail of configuration changes.** A change to an agent, provider or model left nothing behind: who changed a `base_url` or a `secret_ref`, and when, could not be told.
- **P2, the probe called a 404 connected.** Any answer under 500 was `connected`, so an unauthenticated `401` or a wrong path's `404` showed a provider as working.

Spec 0023 gave `POST /runs` a `live` hook that only a library caller could fill, so every run started from `/runs` was a dry run. The owner asked for live runs through the workbench they already configure (agents, providers, keys, the policy gate, the ledger), off by default.

From the paper on graph engineering for agent loops (arXiv:2608.21156v2): its section 4.4 (fig. 8) localizes a failure before re-running, so work it did not touch is kept, and its section 4.2 (fig. 6) organizes tasks as a dependency graph so parallel tracks are visible. The board of spec 0039 has neither: a task cannot say what it waits on, and a failed run's page shows where it ended, not where it went wrong.

### What and why

One change, no new dependency, the three services kept apart (AGENTS.md rule 9): close the audit's findings in loop-engine with the web app restating each rule it checks; let `serve` start live runs through the workbench behind an explicit flag; add three graphs from the paper's patterns; diagnose each run; and give the task board dependencies and a drawn DAG.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`)

Additive and safe to run again; nothing is dropped:

- `loop.runs.dry_run BOOLEAN NOT NULL DEFAULT TRUE` (a row made before it was a dry run, the only kind `serve` started), fixed once written (`loop.run_identity_fixed()` and a SQLite trigger refuse a change).
- `steps_run_step_uniq`, a unique index on `loop.steps (run_id, step_index)` **for settled rows** (`status = 'ok' OR verdict IS NOT NULL`): two controllers cannot settle one step twice. A crashed worker's row is unsettled and its retry is a new row at the same index (spec 0019), so the index cannot cover every row.
- `loop.work_tasks.depends_on JSONB NOT NULL DEFAULT '[]'`, an array of at most 20.
- `loop.workbench_changes` (`seq` identity, `entity_kind` agent, provider or model, `entity_id`, `op` created, updated or deleted, `actor`, `changed_fields` JSON array, `summary` at most 1,000, `created_at`), indexed on `(entity_kind, entity_id, seq)`, append-only by `loop.refuse_change()` (`UPDATE`, `DELETE`, `TRUNCATE`); `facts_reader` may `SELECT`, `facts_loader` `SELECT, INSERT` and use its sequence, where those roles exist.
- `workbench_providers_status_check` replaced with the same list plus `auth_required`.

SQLite gains the same columns (`ADDED_COLUMNS`, `_SQLITE_ADDED`), the same index and table; an older file's provider table is made again with the new CHECK (foreign keys off for the swap, checked after), keeping every row. `PgCheckpointStore` opened on a schema not yet migrated reads its runs as dry and refuses to record a live one.

### 2. The hardening (`loop-engine`, restated in `services/web`)

1. **A key goes only to its endpoint** (`workbench.check_key_endpoint`): `anthropic` is `api.anthropic.com`, `openai` is `api.openai.com`, unless `LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS` (comma-separated host names, empty by default) names the host; a provider with a `secret_ref` on `*.svc.cluster.local` is `https`. Checked on every create and change of a provider, and again by `secret_resolver` before a key is read (`secret_ref_disallowed`), so a row written around the store cannot send a key elsewhere. A keyless loopback or cluster provider is unchanged. The web app's `checkKeyEndpoint` is the same rule with the same cases.
2. **No location is a key:** `env:` refuses `LOOP_ENGINE_PROVIDER_SECRETS_DIR` and any name ending `_DIR`, `_PATH`, `_FILE`, `_URL` or `_DSN`, whatever its prefix (`secret_ref_disallowed`).
3. **A live run stays live:** the run row records `dry_run` at start (`POST /runs`, `loop-engine run`) and never changes; `resume` with no `dry_run` keeps it, `dry_run: true` for a live run is `409` `cannot resume a live run as a dry run`, and `dry_run: false` for a dry run is `409` too (`dry_run_live_resume`: its row would make the next resume dry again); `run_graph` refuses either mismatch with `ResumeError`. The web app's Resume sends `{}`.
4. **Budgets reserve:** `PolicyGate` serializes each principal's admissions with its own lock; `admit_model(..., reserve=True)` holds an in-flight slot (one request, its estimated tokens and, for a priced model, its estimated cost: the prompt and a 1,024-token reply) until `release`, and each admission counts the slots held with the ledger's rows, so calls at once cannot together pass the request, token or (as far as the estimates go) dollar ceilings. The chat turn and `GatedProvider` reserve with the prompt's estimate (a quarter of its characters, at least 1) and let go when the call ends. Under a dollar cap, `GatedProvider` must price both ends (`cost_of` for what a call spent and `estimate_cost` for what it holds in flight), else the call is `cost_unpriced`. `priced=False` for a principal with a dollar cap is `cost_unpriced` (`403`). A count the provider did not report is recorded as that estimate, never `0`, and a priced model's call is priced from the counts recorded, so it still spends against a dollar cap; the chat's answer says `tokens_estimated`.
5. **The change trail:** every create, change and delete of an agent, provider or model appends one `workbench_changes` row, in the same transaction as the change (both stores), so neither is kept without the other: the actor (`X-Central-Hub-Actor`, which the web app sets to `web:` and the signed-in person's user name, else `api`), the fields that changed by name, and a summary naming only a `base_url`'s host, a `secret_ref` or `key_hint changed`; text that looks like a key is never kept. `GET /workbench/changes?kind&id&limit` reads it, newest first.
6. **An honest probe:** `2xx` is `connected`; `401` or `403` `auth_required`; any other `4xx` `not_connected` (`client_error`); `5xx` `degraded`; `1xx` or `3xx` `unknown`. `/connect` shows **auth required**.

### 3. Gated live dispatch (`workbench_live.py`, `schema.py`, `dispatch.py`, `api.py`, `cli.py`)

A worker or judge may name a workbench agent: `"agent": "<agent_id>"` (the agent slug pattern; any other node kind with one is `V01`). `serve --graphs-dir DIR --allow-live-workbench` (or `LOOP_ENGINE_ALLOW_LIVE_WORKBENCH=1`) gives the dispatcher `WorkbenchLive`; without it, as by default, `dry_run: false` stays `403`. A live start is refused `422`, with nothing written, when a worker or judge names no agent, or one that is missing or has no primary model. At each node: the agent read again; the gate (the chat's own, so both count together) with its policy, the estimate and whether the model is priced, reserving a slot; the model and provider, enabled; the key through the resolver; one call through the chat's transport (`safe_fetch` for a public provider, no redirect); the ledger with the run's id. A refusal or failure is a worker `crash` or a judge `BLOCKED`, never a pass. A worker's redacted reply is the change its judges review, its sha256 the one a `PASS` must name, found again from the checkpoint on resume. A live run binds no script command: a script is `BLOCKED` and the graph routes it. `GET /healthz` and `GET /graphs` answer `live_enabled`; `/runs` labels the start form **Live runs: on (gated)** or **off**, and off keeps Dry run checked and fixed.

### 4. Three graphs (`services/loop-engine/graphs/`, nine in all)

- `research-synthesize-loop`: gather, a blind cross-check panel (coverage, contradictions, `all`), synthesize, a fidelity judge; bounded rounds, then the owner decides.
- `plan-decompose-loop`: intake, decompose into a task DAG, a script that checks it, a blind feasibility and risk panel, the owner's sign-off, then deliver the tasks.
- `infra-change-loop`: preflight script, plan the change, a dry-run rehearsal script, a blind blast-radius and rollback panel, a mandatory owner approval, apply, a live-verification script; anything unsafe or unverified aborts.

Each names its workbench agents (`researcher`, `synthesizer`, `planner`, `operator`, `reviewer`). All nine validate; a dry run of the last two stops at the owner's ask (exit 3), and CI's bare dry-run step takes that.

### 5. Diagnosis and the recovery frontier (`fault_localization.py`, `run-diagnostics.ts`, `RunDetailCockpit.tsx`)

`GET /runs/<id>` answers `run.dry_run` and `diagnostics`: `stall` (`stall.assess_stall` over the steps, progress a finished worker, a `PASS` or a `YES`, an ask an escalation) and `fault_localization`: the first deviation of the unrecovered stretch (crash, timeout, malformed, `FAIL`, `BLOCKED`; a later gate `PASS` or `YES`, or a delivered run, ends a stretch), the trusted nodes before it, the affected nodes reachable from it in the graph (from the steps when `--graphs-dir` lacks the graph), and the recovery frontier: `retry` where a step crashed (its panel for a panel's judge), `rework` at the worker whose output a gate failed, `decide` for an answered `BLOCKED` or `ESCALATE`, beside the checkpoint's own next node. Only ids, kinds, statuses and verdicts are read. The run page reads it through loop control (off: no cookie read, no call) and shows a **Diagnosis & Recovery Frontier** card above the graph, which rings the frontier node.

### 6. The task organization graph (`work_store.py`, hub-mcp `work.py`, `/work`)

`depends_on` (at most 20 existing task ids) on create and change, in loop-engine, hub-mcp's `work_create` and `work_update` and the web app's routes; a task naming itself or closing a cycle is `400` `dependency_cycle` (checked inside the change's transaction, which on PostgreSQL first takes one transaction-level advisory lock for the board's dependency checks, so two changes at once cannot each read the other's old edges). Every task answered carries `blocked_by` (the tasks it waits on that are not `done`) and `dag_ready` (`backlog` or `ready`, waiting on nothing), from loop-engine and from hub-mcp's reads alike. `/work` gains **Task DAG** (`?view=dag`): layered cards on the dotted canvas with their status bars, a green Ready dot or an amber Blocked by N, a claim lock, and arrows solid once done and dashed while blocking; a click opens the inspector. The drawer and inspector take **Depends on**.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json`, `services/loop-engine/requirements.txt`, `services/mcp/requirements.txt` and both `uv.lock` files are byte for byte the same.

## Out of scope

- A script node's command in a live workbench run (it is `BLOCKED`); live runs of the six older graphs, which name no agent.
- Reservations across processes: two `serve` processes still share only the ledger.
- Probing with the key: the probe still sends none, which is why `auth_required` is honest.
- Automatic resume from the recovery frontier: the diagnosis says where; a person or controller resumes.
- Showing the change trail on a page; it is an API (`GET /workbench/changes`) for now.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0040.py`, each hub-mcp test in `services/mcp/tests/test_work_board.py` and each web test in `services/web/tests/spec0040.test.ts` unless named otherwise.

1. Key pinning, both sides, the same ten cases: `test_a_key_is_pinned_to_its_endpoint_in_the_store_and_again_in_the_resolver`, `test_the_deployment_may_allow_another_host_by_name_only`, `test_the_store_refuses_a_provider_whose_key_would_leave_its_endpoint`; web `spec 0040: a key goes only to its own endpoint (parity with loop-engine)`; `test_workbench.py` `test_a_provider_keeps_a_reference_never_a_key_and_its_models_go_with_it`.
2. No location is a key: `test_env_secret_dir_and_other_locations_are_refused` (`env:LOOP_ENGINE_PROVIDER_SECRETS_DIR` is `secret_ref_disallowed`).
3. A live run stays live: `test_a_live_run_records_dry_run_false_and_refuses_a_dry_resume`, `test_the_runner_refuses_a_dry_resume_of_a_live_run_too`, `test_dry_run_is_kept_on_postgres_and_a_step_settles_once`; web `a resume with no dry_run sends {}, so loop-engine resumes the run as it started`, `loop-control.test.ts` `starts, steers, approves YES and NO and resumes, with the bearer token, exact paths and bodies`.
4. Budgets: `test_concurrent_admissions_reserve_and_cannot_burst_past_the_ceilings`, `test_concurrent_priced_calls_reserve_their_estimated_cost`, `test_policy_gate.py` `test_under_a_dollar_cap_the_wrapper_must_price_both_ends_and_reserves_its_estimate`, `test_a_priced_call_with_no_reported_counts_still_spends_against_the_dollar_cap`, `test_a_dollar_cap_refuses_an_unpriced_model`, `test_a_chat_with_a_dollar_cap_and_an_unpriced_model_is_403_cost_unpriced`; `test_workbench_chat.py` `test_a_reply_with_no_usage_records_a_conservative_estimate_never_zero`; web `maps loop-engine's cost_unpriced refusal to a policy denial`.
5. The change trail: `test_every_workbench_change_is_recorded_with_its_actor_and_no_secret`, `test_a_change_whose_trail_row_is_lost_is_rolled_back`, `test_a_change_and_its_trail_row_commit_together_on_postgres`, `test_the_api_records_the_actor_header_and_serves_the_change_trail`; `test_workbench.py` `test_the_workbench_tables_change_in_place_and_the_ledgers_stay_append_only`; web `sends web:<user name> as X-Central-Hub-Actor on a change, and never on a read`.
6. The probe: `test_a_probe_never_calls_an_unauthenticated_404_connected`, `test_an_old_sqlite_file_gains_auth_required_and_keeps_its_models`; `test_workbench.py` `test_a_local_ollama_probe_asks_its_model_list_follows_no_redirect_and_records_what_it_found`; web `passes auth_required on, labelled, and never as connected`.
7. Live dispatch: `test_a_live_run_goes_through_each_agents_workbench_gate_and_ledger`, `test_live_dispatch_refuses_a_graph_without_agents_and_is_off_by_default`, `test_a_resumed_live_run_reviews_the_same_reply_again`, `test_a_worker_or_judge_may_name_an_agent_and_nothing_else_may`; `test_api.py` and `test_graph_catalog.py` (`live_enabled` on `/healthz` and `/graphs`); web `reads live_enabled from GET /graphs, false when loop-engine does not say`, `runs-control-page.test.ts` `shows an admin the start form, with dry run checked, and each run the actions its status allows`.
8. The graphs (nine when this spec was written; 19 bundled graphs today): `test_there_are_nineteen_graphs_all_valid_and_spec_0040s_three_dry_run_to_their_end`; `test_validator.py` `test_there_are_nineteen_starter_graphs` (both renamed by spec 0061, when they already counted nineteen); `test_runner.py` `test_cli_dry_run_delivers_every_starter_graph`; `test_cli.py` `test_json_output_for_valid_graphs`; CI's bare dry-run step.
9. Diagnosis: `test_a_failed_gate_is_localized_and_reworked_at_its_worker_keeping_trusted_work`, `test_a_crashed_panel_judge_is_retried_at_its_panel_and_a_recovered_fail_is_not_blamed`, `test_stall_and_the_quiet_cases`, `test_get_run_answers_its_diagnostics`; web `spec 0040: the run's diagnosis` (three tests) and `runs-cockpit.test.ts` `the run page keeps every table, and draws the graph only when the run's graph file is there`.
10. The task DAG: `test_dependencies_derive_blocked_by_and_dag_ready_and_refuse_a_cycle`, `test_the_api_answers_dependency_cycle_400`, `test_two_dependency_changes_at_once_cannot_close_a_cycle_on_postgres`, `test_dependencies_on_postgres`; hub-mcp `test_reads_derive_blocked_by_and_dag_ready_from_depends_on`, `test_create_and_update_send_depends_on_and_refuse_a_bad_one_before_any_call`; web `spec 0040: the task organization graph` (two tests).
11. The schema: `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`, `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`, `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row` (18 triggers); CI's `docs` job (hub-mcp's copy is the same file).
12. The contract and the build: `contract/openapi.test.ts`; `harness.test.ts` `its copy of the API operations is what the OpenAPI file says`; `slate.test.ts` and `contrast.test.ts`; the `app`, `image` and `e2e` jobs (`scripts/e2e_loop_mcp_facts.py` counted nine graphs then and counts the 19 bundled graphs today).

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark and light, `/work?view=dag` against `serve` on PostgreSQL 16 with seven tasks on several tracks: layers, ready and blocked badges, a claim lock, solid and dashed arrows; a click opens the inspector.
- [ ] A failed or paused run's page shows the Diagnosis & Recovery Frontier card and the ringed frontier node.
- [ ] `/runs` lists nine graphs (sixteen on c1's `b60a2655`, nineteen on `main` since spec 0057) and says Live runs: off (c1 now runs `liveWorkbench.enabled: true`, so on); `/connect` shows an `auth required` provider beside a connected one.
- [ ] At 390 by 844, `/work?view=dag` with nothing wider than the screen.

## Not tested

- `[not tested]` A live run against a real provider: the tests use a transport on loopback; no test spends a token.
- `[not tested]` A deployed facts-db: the new column, index, table and grants arrive when `migrate` runs there.

## Exit path

- **Live runs:** drop `--allow-live-workbench` from `serve` (or never set it): `dry_run: false` is `403` again and `workbench_live.py` is unused; an agent's `"agent"` field is ignored by dry runs.
- **The diagnosis:** remove `diagnostics` from `run_detail` and the card; `fault_localization.py` is pure and stands alone.
- **The change trail:** stop calling `_record_change`; `DROP TABLE loop.workbench_changes` after `pg_dump -t loop.workbench_changes`.
- **Dependencies:** a task with `depends_on: []` behaves as before; removing the column is `ALTER TABLE loop.work_tasks DROP COLUMN depends_on` after an export, and the DAG view goes with `WorkDagSvg.tsx`.
- **The hardening** has no switch to turn it off on purpose; `LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS` is the one escape, by host name.

## Points to (read when)

- [Spec 0038](0038-secret-resolver-policy-gated-workbench-chat.md): read for the resolver and chat this hardens.
- [Spec 0032](0032-ai-policy-budget-and-delegation-gate.md): read for the gate and ledger that now reserve.
- [Spec 0039](0039-multi-agent-work-coordination-and-task-board.md): read for the board this gives dependencies.
- [Spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md): read for `POST /runs` and its `live` hook.
- [loop-engine's README](../../services/loop-engine/README.md#live-runs): read for `serve`'s flags and routes.
- [The web app reference](../reference/web-app.md#the-task-board): read for `/work`'s DAG and the run page's card.

## Decision log

- 2026-12-05: the unique step index covers settled rows only: a crashed worker's retry is a second row at its index by design (spec 0019), so a full unique index would break every resume after a crash.
- 2026-12-05: the plain-`http` rule for a keyed provider is for cluster Services only, as asked: loopback stays allowed for local gateways and the tests' own servers.
- 2026-12-05: a run keeps the mode it started in, both ways. The first draft let a dry run be resumed live; the Codex review found that its fixed `dry_run` row would then make its next `{}` resume dry again, the very downgrade this spec closes. A dry rehearsal followed by a live change is a new live run (the infra-change graph rehearses inside its own run with a script).
- 2026-12-05: a live run's judges review the worker's reply as their change, so the reviewed sha256 rule still holds with no git diff; a live run binds no script command, so a script fails closed.
- 2026-12-05: the provider status `auth_required` is a CHECK change, made idempotently (`DROP CONSTRAINT IF EXISTS` then `ADD`, as `runs_status_check` already is); no row changes.
- 2026-12-05: the Codex review also found that a workbench change and its trail row committed separately on PostgreSQL, that a priced model with unreported counts recorded no cost (so it slipped past a dollar cap), and that two dependency changes on different tasks at once could close a cycle. Each change and its row are now one transaction, the estimate is priced, and dependency checks take one advisory lock; each has a regression test.
- 2026-12-05: a further Codex review found that in-flight calls reserved requests and tokens but not dollars, so two priced calls at once could pass the cap together; each reservation now holds its estimated cost too (the prompt and a 1,024-token reply, Anthropic's `max_tokens` here), and the cap is checked against spent plus in flight plus the call. A reply longer than the reservation can still overshoot by its excess; the next call then sees it spent.
- 2026-12-05: the same review then found the library wrapper `GatedProvider` (spec 0032) reserving no dollars and assuming every call priced; under a cap it now needs both `cost_of` and `estimate_cost`, else it fails closed (`cost_unpriced`), and it reserves the estimate. The next pass found a `priced` override that could admit a call with no `cost_of`; it is gone, and under a cap a call whose `cost_of` reports nothing is recorded at its reservation, so no admitted call's spend is missing from the ledger.
- 2026-12-05: `--accent` stays reserved by the slate theme's rule, so the DAG's ready and done marks use the validated categorical green (`--cat-3`).
- 2026-12-06 (spec 0061): the two count tests in criterion 8 were renamed from `..._nine_...` to `..._nineteen_...`, since they had counted nineteen graphs since spec 0057; what they check is unchanged.
