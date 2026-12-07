---
id: SPEC-0044
kind: spec
title: Run leases, a subscription meta-harness pull queue with an off-cluster acpx worker, injected prompt context, and deterministic engine judges for the live graphs
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "PR #50, commit d5c439c"
done-evidence: "PR #50, commit d5c439c"
supersedes: []
superseded-by:
---

# Spec 0044: run leases, the acpx meta-harness and injected context

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). On c1, run leases are on with no switch, but `workerToken.enabled: false` and `workerRoute.enabled: false`, so no acpx worker can reach c1's loop-engine; no harness turn or live harness run is proven. Manual checks below: 0 of 3 ticked.
>
> **Record and terminology (2026-12-06, spec 0061):** the platform record for this subscription lane is platform D-0009 (proposed): acpx harness jobs on the agent box, pulled over a worker route that admits only the worker's paths. Platform D-0046 rule 8 ("Never the owner's Claude subscription. Only API keys") says the opposite as written; D-0009 would narrow it, on acceptance, to a subscription used only by the provider's own command-line client on the agent box through acpx. Until then the rule and this lane disagree. "The agent box" in this spec is that platform jumpbox VM, where the worker runs; it is not a **live box**, an agent's Kubernetes Job in `hub-agents` ([spec 0046](0046-live-agent-boxes-and-authenticated-connectors.md), [spec 0050](0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md)). The worker and its routes are built; on c1 (app commit `b60a2655`) `workerToken.enabled: false` and `workerRoute.enabled: false`, so the platform chart adds neither the worker token nor the route.

## Context

Before this spec, loop-engine could reach a model only through a pay-per-token HTTP API with its own key (spec 0038), which the owner does not want to pay for yet, while the owner's Claude Max and Codex subscriptions sat unused on an agent box. Eight of the nine loop graphs could not run live: six named no workbench agent at all (spec 0040's `check_live_graph` refused them), and the two that did asked a model to guess a blast radius and contradictions that `graph_analyze.py` (spec 0041) already computes from the fact graph. A prompt named its agent's skills only by slug and carried none of the fact graph. And a run in `loop.runs` had no lease or heartbeat (Audit #11): a server killed mid-run left its run `RUNNING`, holding a slot, until a person reclaimed it.

The owner approved, on 2026-12-06, Decisions #1A and #7A, Audit #11 and the Agent 2 and Agent 3 findings, as this spec.

### What and why

- **Leases.** A run holds a lease its controller renews; one that ran out with no controller holding it is reclaimed, so a crash never keeps a slot.
- **A pull queue for subscriptions.** A worker on the agent box (the platform's jumpbox VM, not a live box), signed in to the subscriptions, pulls jobs from loop-engine and runs each through `acpx`; loop-engine holds no key and needs no path into the box.
- **Context.** Every prompt carries what the agent's verified skills are for, the facts that matter to it and the ontology's shape, and every reply says what it was given.
- **Deterministic judges, and agents for every graph.** What the engine can compute, it computes; every graph can run live once its agents exist.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`)

Additive and idempotent over `tests/loop_schema_before_0044.sql` (the file as it was); no row is dropped.

- `loop.runs` gains `lease_owner` (null, or 1 to 128 of letters, digits, `.`, `_`, `:`, `-`), `lease_expires_at` and `heartbeat_at` (`TIMESTAMPTZ`, null), and an index on `(status, lease_expires_at)`. `run_identity_fixed` is unchanged: a final run's row, its lease included, never changes.
- `loop.workbench_providers`' kind may be `acpx_harness`; `workbench_providers_harness_keyless` holds that such a provider's `base_url` is `acpx://claude-acpx`, `acpx://codex-acpx` or `acpx://gemini-acpx`, its `secret_ref` and `key_hint` null, and that no other kind's `base_url` is `acpx://`.
- `loop.harness_workers`: `worker_id` (`^[a-z0-9][a-z0-9._-]{0,63}$`), `display_name`, `host_label` (a generic label such as `agent-box`; a label of only digits and dots, an address, is refused), `harnesses_json` (a JSON array), `status` (`online`, `busy`, `offline`), `active_job_id`, `last_heartbeat_at`, `created_at`, `updated_at`.
- `loop.harness_jobs`: `job_id` (`hj-` and 8 to 64 hex digits), `job_kind` (`chat`, `loop_step`), `harness` (the three), `agent_id`, `thread_id`, `run_id`, `step_id` (each null or its pattern), `status` (`queued`, `claimed`, `running`, `completed`, `failed`, `cancelled`, `expired`), `prompt_text` (1 to 400,000), `context_json` (a JSON object), `result_text` (at most 64,000), `error_text`, `tokens_in`, `tokens_out`, `duration_ms` (from 0), `claimed_by`, `lease_expires_at`, `heartbeat_at`, `created_at`, `updated_at`, `completed_at`. A claimed or running job names its worker, and a job has `completed_at` exactly when it ended. Both tables change in place and are never deleted.
- Grants, where the roles exist: `facts_loader` (loop-engine's role) gets `SELECT, INSERT, UPDATE` on both queue tables, no `DELETE`; `facts_reader` gets `SELECT` on `harness_workers` only, never `harness_jobs`, whose prompts may be an admin's chat.

The SQLite store has the same columns; a file made before `acpx_harness` has its providers table made again with the new CHECK (spec 0040's procedure), and gains both queue tables.

### 2. Run leases (`checkpoint.py`, `pg_checkpoint.py`, `dispatch.py`, `api.py`)

- `take_lease(run_id, owner, ttl_seconds)` takes or renews a lease while the run is open (`RUNNING`, `PAUSED_ASK`, `UNKNOWN`) and the lease is free, ran out, or is already the owner's (PostgreSQL reads the row `FOR UPDATE`); else `LeaseHeld`, or `RunNotOpen` for a run that is not open. `release_lease` ends the owner's lease of a run that stopped without finishing. `lease_of` answers `{"owner", "expires_at", "heartbeat_at", "state"}`, the state `active`, `expired`, `released`, `ended` (DELIVERED, ABORTED or FAILED) or `none`.
- `expired_leases()` names the `RUNNING` or `UNKNOWN` runs whose lease ran out; `reclaim_expired_lease(run_id)` checks again and makes one `FAILED` with a `reclaim_freed` event `{"reason": "lease_expired", "source": "lease", "lease_owner"}` in one transaction.
- The dispatcher owns its leases as `serve-<12 hex>` with `lease_ttl` 120 seconds: it takes the lease when it holds a run, a heartbeat thread renews it every third of the TTL, and a run that pauses or fails lets it go. Before every start, resume and reclaim, under its lock, it reclaims each expired lease whose run is not going on this server and whose lock (spec 0020's advisory lock on PostgreSQL) it can take, so a live controller on another server is never reclaimed. A schema without the columns runs as before, unleased.
- `POST /runs/<id>/heartbeat` `{"lease_owner", "ttl_seconds"?}` (1 to 3,600, default 120) takes or renews a lease for an outside controller: `200` with the lease, `409` `lease_held` or `run_not_open`, `404`, `400` for a bad body. `GET /runs/<id>` answers `run.lease`, and each step `engine` and `harness`.

### 3. The pull queue (`harness_dispatch.py`) and its routes

Functions over a `WorkbenchStore`, so the SQLite file and schema `loop` answer the same:

- `register_worker`: made or heartbeated, with `status` `offline` when it stops. A worker's `state` is `online` or `busy` while it heartbeated within 90 seconds, then `stale`.
- `enqueue_job`; `poll(worker_id, harnesses?)` claims the oldest job of the worker's harnesses that is `queued`, or held but whose lease ran out, in one transaction: the row is read with `_claim_lock()` (`FOR UPDATE SKIP LOCKED` on PostgreSQL; on SQLite the store's `BEGIN IMMEDIATE` serializes writers) and changed only while still claimable, so two workers never claim one job. A queued job no worker claimed within 900 seconds is expired first. The claim lasts 120 seconds.
- `heartbeat_job` renews the holder's lease (`running`, a one-line note); `complete_job` ends it `completed` (with `result_text`) or `failed` (with `error_text`, redacted, one line of at most 300 characters), only for the holder (`409` `lease_lost` or `job_ended` otherwise). Counts a worker does not report are estimated from the text, and the job says so.
- A chat job is finalized in the completing transaction: the reply appended to its thread with its usage ledger row at cost `0` (a subscription), or, failed or expired, a `system` receipt `harness_failed`; the ids are kept in the job's context.
- `cancel_job` ends an open job (a live step that waited too long).

Routes (`api.py`), behind the bearer token: `POST /workbench/harness/workers/register`, `GET /workbench/harness/workers` (`{"workers", "count", "online", "stale_after_seconds", "queue"}`, the queue by status and by harness), `POST /workbench/harness/poll` (`200 {"job"}` with its prompt, or `204`), `POST /workbench/harness/jobs/<id>/heartbeat`, `POST /workbench/harness/jobs/<id>/complete`, `GET /workbench/harness/jobs/<id>` (never the prompt; `prompt_chars` instead). `serve --worker-token-env VAR` names a second token that reaches the four worker routes only (`403` elsewhere), so the box never holds the admin token. It is refused at startup unless `--bearer-token-env` is set too and differs from it, so a request without a token is `401` on every route. The log names the routes and hides every id.

**On c1 (2026-12-06, app commit `b60a2655`):** `workerToken.enabled: false` and `workerRoute.enabled: false`, so `serve` there has no worker token and no route reaches it from the agent box; `liveWorkbench.enabled: true`.

### 4. `acpx_harness` providers, the chat and live runs

- An `acpx_harness` provider needs no key: `secret_status` `subscription_harness`, `harness` named in its answers, and its test (`POST /workbench/providers/<id>/test`) is `connected` with `workers_online` while a worker that runs its harness heartbeated within 90 seconds, else `not_connected` with `reason` `worker_offline`. Its calls cost 0, so the gate counts them as priced (a dollar cap never refuses one as unpriced).
- `/workbench/chat` (`workbench_chat.py`): once the gate admits the turn, a harness model's turn checks that a worker is online (else `503 harness_unavailable`, kept as a receipt, nothing queued), keeps the prompt in its thread, queues the system prompt and the conversation as a `chat` job and waits up to `--chat-harness-wait` (25 seconds). Completed: the usual answer with `status: "completed"`, `harness`, `harness_job_id`, `worker_id`, `cost_usd` `"0.000000"`. Failed or expired: `502 harness_failed`. Still open: `202` with `status` (`queued`, `claimed`, `running`), `job_id`, the thread's ids and `context`; the reply is kept when the worker completes it. The gate's in-flight slot is let go when the job is queued.
- Live runs (`workbench_live.py`): a worker's or judge's agent on a harness is queued as a `loop_step` job (its `run_id` and `step_id` `<node>:r<round>`) and waited for up to 600 seconds, then cancelled (a `timeout` step, to resume). The ledger row names the run at cost 0. `WorkbenchLive` refuses (`422`, nothing written) a graph whose agent runs a harness no online worker runs. `--allow-live-workbench` still gates every live run.

### 5. The worker (`harness_worker.py`, `python -m loop_engine worker`)

Standard library only. `--hub-url` is https (http only to loopback), no redirect is followed, and the token comes from `--token-file`, which must not be readable by group or others. It registers, polls, and runs each job as one command from `--command-template` (default `acpx --approve-reads {agent} exec`), split once with `shlex`, with `{agent}` (claude, codex, gemini) and `{harness}` the only placeholders; the prompt goes on stdin only, never in argv (where `ps` or `/proc/<pid>/cmdline` would show it to other users on the box) and never through a shell. The child runs in `--workdir` (a new empty folder by default) in its own process group with `--job-timeout`. A thread heartbeats the job every quarter of its lease and stops the child on a `409`. Exit 0 with output is `completed`; anything else `failed` with the end of stderr, redacted. SIGTERM or SIGINT stops the child, reports its job failed and registers the worker `offline`. No log line holds the token, a prompt or a result.

### 6. Context (`context_builder.py`)

`build_context(agent, topic, facts_factory)` assembles, deterministically and within 8,000 characters:

1. each of the agent's skills that is in the pinned catalog (`skills_catalog.json`, at most 8): its category, summary and where its `SKILL.md` is pinned (path, `jonhill90/skills@<ref>`, sha256); a skill not in the catalog is listed as unverified, with nothing said for it;
2. at most 8 active runtime facts, scored by the words they share with the topic and by trust grade, the agent's own (`agent:<id>`) always in, ties by fact id; each with its grade and evidence, redacted; a missing or unreadable store injects none and says so;
3. the ontology's summary (version 2.0, its entity kinds and predicates).

It is appended to every chat turn's and live step's system prompt. `meta` (`skills`, `skills_injected`, `facts_injected`, `fact_ids`, `ontology_version`) goes into the harness job's `context_json`; the answer and the reply's `metadata` keep `context` (`skills`, `skills_injected`, `facts_injected`, `ontology_version`).

### 7. The graphs

- A judge may name `"engine": "blast_radius" | "contradictions"` (`schema.py`, `schemas/graph.schema.json`, `GET /graphs/<name>`). In a live run such a judge is decided by `engine_judge`, never a model: `blast_radius` walks the runtime facts from the run's `target` input and PASSes only when the worker's reply names every entity hit (each one it misses is a finding); `contradictions` FAILs on each single-valued predicate with two active values whose subject the reply or the inputs name. No facts store, or no `target`, is `BLOCKED`, never a PASS. It needs no agent and spends no token. A dry run stubs it as before.
- `infra-change-loop.json`'s `blast_radius` and `research-synthesize-loop.json`'s `contradiction_check` name their engines.
- The six graphs with no agents name them: workers `builder`, `researcher` or `synthesizer`, judges `reviewer`. All nine of that time (19 bundled graphs today) pass `check_live_graph` once the six agents (`builder`, `operator`, `planner`, `researcher`, `reviewer`, `synthesizer`) exist. The web app's topology copies (`services/web/tests/fixtures/loop-graphs/`) are regenerated, and CI's comparison keeps `engine`.

### 8. The web app

- `/api/v1/workbench/harness/workers` and `/api/v1/workbench/harness/jobs/{jobId}` (`src/lib/harness-workers.ts`): `GET` only, admins only even to read, off (`503`, no call) without `LOOP_ENGINE_API_URL`, the id and query checked before any call, each answer rebuilt to the contract's fields. In `openapi/hub-api.yaml` (62 operations), the contract tests, `/harness` and CI's sign-in step.
- The provider forms and checks take `acpx_harness` with an `acpx://` harness URL and no key; the chat route passes loop-engine's `202` on and knows `harness_failed` and `harness_unavailable`; a kept message keeps `context`, `harness`, `harness_job_id` and `worker_id`.
- `/connect`: **Subscription Harnesses (acpx · Zero API Key)** (`HarnessWorkers.tsx`): each worker with its host label, harnesses, state and heartbeat age, the queue by harness, and Quick Connect for **Claude Max (acpx)** and **Codex Plus (acpx)** (a keyless provider and its unpriced `<provider>/default` model); no worker is an honest empty state with the command to start one.
- `/chat`: a `202` turn shows "Running via claude-acpx on agent-box…" and polls the job every 1.5 seconds for at most ten minutes, then reads the thread back; every reply with a context has a provenance pill such as `3 skills · 4 facts · ontology v2.0` (and `via claude-acpx`).
- `/runs/[runId]`: a Lease panel (owner, state, heartbeat age, expiry; read from `loop.runs` through `to_jsonb`, so an older schema reads as no lease) and a `deterministic · blast_radius` or `via codex-acpx` badge on a step.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are byte for byte the same; the worker is the standard library.

## Out of scope

- Streaming a harness reply, or running more than one job at a time on one worker.
- Tool use or file writes by a harness beyond what its acpx mode allows (`--approve-reads` by default); the worker runs in an empty folder.
- Reading a subscription's real token counts: the worker reports what it can, and the rest is estimated and said so.
- Deploying the worker on the agent box (the platform repository's runbook; platform D-0009, proposed, is its record).

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0044.py`, each web test in `services/web/tests/spec0044.test.ts`, unless named otherwise; loop-engine's run on SQLite and PostgreSQL 16 where they take a store.

1. The schema: `test_migrating_a_spec_0043_database_adds_leases_and_the_harness_queue_keeps_every_row_and_runs_twice`, `test_postgres_refuses_a_harness_row_or_keyed_harness_provider_written_around_the_store`, `test_the_grants_give_facts_loader_the_queue_without_delete_and_facts_reader_only_the_workers`, `test_sqlite_an_old_file_gains_acpx_harness_and_the_queue_and_keeps_its_providers`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row`; CI's `docs` job (hub-mcp's copy is the same file).
2. Leases: `test_a_lease_is_taken_renewed_held_against_another_owner_released_and_ended`, `test_an_expired_lease_is_reclaimed_before_dispatch_and_a_run_whose_controller_holds_it_never_is`, `test_the_dispatcher_heartbeats_its_runs_lease_while_it_goes_and_lets_a_paused_run_go`, `test_post_runs_heartbeat_takes_renews_and_refuses_and_get_run_answers_the_lease`.
3. The queue: `test_workers_register_heartbeat_go_stale_and_offline`, `test_a_job_is_claimed_once_even_when_many_workers_poll_at_once`, `test_a_job_whose_lease_ran_out_is_claimed_again_and_its_first_worker_is_refused`, `test_a_completion_names_its_result_and_a_failure_is_one_redacted_line`, `test_a_chat_job_no_worker_claims_in_time_is_expired_with_its_receipt`, `test_the_harness_routes_need_a_token_and_the_worker_token_reaches_only_the_worker_routes`, `test_every_harness_route_is_401_without_a_token_once_tokens_are_set`, `test_the_log_names_the_harness_routes_and_hides_every_id`.
4. The provider: `test_an_acpx_harness_provider_needs_no_key_and_its_test_asks_the_queue`; `test_secret_resolver.py` `test_the_status_is_only_ever_one_of_five_words` (the other kinds).
5. Context: `test_the_context_names_verified_skills_relevant_facts_and_the_ontology_bounded_and_the_same_each_time`, `test_a_chat_turn_carries_the_context_and_its_reply_says_what_was_injected`.
6. A harness chat turn: `test_a_harness_turn_with_no_online_worker_is_503_kept_as_a_receipt_and_nothing_is_queued`, `test_a_harness_turn_completed_within_the_wait_is_one_reply_with_its_zero_cost_usage_row`, `test_a_harness_turn_still_running_answers_queued_and_its_reply_is_kept_when_it_completes`, `test_a_failed_harness_job_is_502_harness_failed_with_its_receipt`.
7. The graphs: `test_engine_judges_decide_from_the_facts_never_a_model`, `test_every_bundled_graph_passes_check_live_graph_once_its_agents_exist_and_engine_judges_need_none` (renamed by spec 0061 from `test_all_nine_graphs_...`; it checks all nineteen), `test_a_live_graph_whose_agent_runs_on_a_harness_with_no_online_worker_is_refused_before_anything`; `test_spec0040.py` `test_a_live_run_goes_through_each_agents_workbench_gate_and_ledger` (the contradictions judge by the engine, four model calls); `test_schema.py` (the published schema is the generated one); CI's topology comparison.
8. The worker: `test_the_command_is_split_once_and_the_prompt_never_reaches_a_shell_or_the_argv`, `test_the_worker_refuses_a_shared_token_file_http_off_loopback_and_bad_settings`, `test_the_worker_process_stops_cleanly_on_sigterm_and_reports_its_job_failed`.
9. End to end: `test_end_to_end_chat_and_a_live_run_go_through_a_real_worker_and_a_stub_acpx`: a real `serve` on loopback, a real worker with the worker token and a stub acpx; `POST /workbench/chat` goes to `loop.harness_jobs`, the worker claims it, heartbeats, runs the stub with the prompt on stdin and completes it, and the reply is in `loop.chat_messages`; then `POST /runs` live (research-synthesize) reaches `DELIVERED` with every model step through the queue, the contradictions judge by the engine and the run's lease `ended` under the dispatcher's owner.
10. The web routes and pages: `is off with no call while loop control is off, and lies under the workbench path the sign-in proxy lets through`, `is an admin's only, even to read: signed out is 401 and a viewer 403, before any call`, `refuses a bad job id or any query with 400, never echoing it, before any call`, `reads the workers and a job through loop-engine with the token, each answer rebuilt to the contract's fields`, `refuses an answer that is not the contract's shape, and passes on a refusal as the app's sentence`, the provider's five, the chat's four, the pages' three, the run's five, and the rest of that file; contract `workbench.test.ts` (`the acpx subscription harnesses (spec 0044)`) and `openapi.test.ts`; `harness.test.ts` (62 operations, both new ones admins only).
11. hub-mcp, unchanged but for its copy of the schema: its suite on PostgreSQL 16; `scripts/e2e_loop_mcp_facts.py`.

### Manual (what the owner checks)

- [ ] The agent box (the jumpbox VM) runs `python -m loop_engine worker` against a deployment's loop-engine with the worker token; `/connect` shows it online, and Quick Connect adds Claude Max (acpx) and Codex Plus (acpx).
- [ ] A `/chat` turn with an agent on Claude Max (acpx) is answered by the real subscription, with its provenance pill, and a long one shows "Running via claude-acpx…" and then the reply.
- [ ] A live research-synthesize run with its agents on the harnesses reaches `DELIVERED`, its run page showing the lease and the deterministic contradictions step.

## Not tested

- `[not tested]` A real acpx and a real subscription: the tests use a stub acpx that answers from its stdin; the real one's output is passed through unchanged.
- `[not tested]` A browser end-to-end run: the pages are tested rendered on the server; the screenshots for review were taken with headless Chromium against a `serve` and a worker with a stub acpx on loopback, and are not kept here.

## Exit path

- **Leases:** stop calling `take_lease` (the dispatcher's three lines) and drop the route; the three columns stay null and harmless, or `ALTER TABLE loop.runs DROP COLUMN` each after `pg_dump -t loop.runs`.
- **The queue and the worker:** delete the `acpx_harness` providers, stop the workers, drop the six routes, `harness_dispatch.py` and `harness_worker.py`; `DROP TABLE loop.harness_jobs, loop.harness_workers` after `pg_dump -t` each. Chat turns and live steps go back to the HTTP providers.
- **Context:** one call in each of two places; without it a prompt is spec 0043's.
- **Engine judges:** remove `engine` from the two graphs and the judge is a model's again.

## Points to (read when)

- [Spec 0040](0040-security-hardening-gated-live-loops-and-task-dag.md): read for the live dispatch this extends.
- [Spec 0041](0041-knowledge-graph-engine-ontology-and-runtime-facts.md) and [spec 0042](0042-skills-marketplace-connectors-and-agent-box-builder.md): read for the facts, the analysis and the pinned skills the context draws on.
- [Spec 0043](0043-persistent-chat-threads-and-coordination-graph.md): read for the threads a harness turn is kept in.
- [loop-engine's README](../../services/loop-engine/README.md#the-subscription-harnesses): read for the queue, the worker and the leases.
- [Run an acpx harness worker](../runbooks/run-an-acpx-harness-worker.md): read to start one.
- [The web app reference](../reference/web-app.md#the-workbench-pages): read for `/connect`, `/chat` and `/runs/[runId]`.

## Decision log

- 2026-12-06: a pull queue, not a push: the agent box opens every connection, so loop-engine needs no route, address or key for it, and a worker that dies only lets its lease run out.
- 2026-12-06: the queue lives on the workbench's store, as the threads do: a chat job's completion appends its reply and usage row in its own transaction, so a reply and its bill are kept or lost together.
- 2026-12-06: a second, worker-only token, so a compromised box can claim and complete jobs but not read threads, change agents or start runs.
- 2026-12-06: a harness turn's in-flight slot is let go when it is queued: the worker's pace bounds it, and its usage row (cost 0) counts against the agent's minute and day as any other.
- 2026-12-06: the prompt goes on stdin and the command is split once from a template with two placeholders, so no text from a chat ever reaches a shell or an argument.
- 2026-12-06: an engine judge is BLOCKED, never PASS, when it cannot read the facts or has no target: a check that did not run is never a pass.
- 2026-12-06: leases are reclaimed only when the run's lock can be taken, so on PostgreSQL a live controller that merely missed heartbeats is never failed under it.
- 2026-12-06 (spec 0061): criterion 7's graph test was renamed from `test_all_nine_graphs_...` to `test_every_bundled_graph_passes_...`; it has covered every bundled graph since spec 0047. The lane's platform record is D-0009 (proposed), noted above.
