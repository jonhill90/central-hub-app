---
id: SPEC-0057
kind: spec
title: Graph evolution with counterfactual candidates, versioned ontology apply and rollback, an embedding producer, agent-to-agent messages, a loop composer, three new loops and an end-to-end Wave 5 test
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 5B brief, 2026-12-06: the seven runtime items left after spec 0056 (RT-GRAPH-EVOLVE, RT-ONTOLOGY-EVOLVE, RT-EMBEDDINGS, RT-COMMUNICATION, RT-LOOP-COMPOSER, RT-NEW-LOOPS, RT-E2E), with no new third-party dependency, an additive and idempotent schema, and one end-to-end test on SQLite and PostgreSQL 16"
done-evidence: "This spec's pull request, feat/wave5b-spec0057-evolution-composer-e2e"
supersedes: []
superseded-by:
---

# Spec 0057: graph evolution, the composer and the Wave 5 end-to-end test

## Context

Spec 0056 made loop-engine a graph-engineering runtime. The round-3 audit's last seven runtime gaps were still open:

- **Graph evolution was a memo.** `graph-evolve` turned telemetry into a bounded tuning list on a `/work` ticket. No candidate graph was written, none was validated, and nothing showed whether the change would have helped the runs already recorded.
- **Ontology evolution never applied anything.** `ontology-evolve` drafted an additive patch and opened a task to apply it by pull request. There was no versioned document, no apply and no rollback.
- **Nothing computed an embedding.** The RAG store (spec 0033) ranks by vectors only when the caller supplies them; no code produced one, so every search fell back to text.
- **Runs could not talk to each other.** The paper's communication graph was missing: no message between runs, nothing on a run's timeline.
- **No loop composer.** A loop graph was written by hand; nothing turned a description into a validated file and a pull request.
- **Three loops were missing:** a provenance audit, a deterministic change-verification hook, and a zeroshot-style plan, build and blind-verify loop.
- **No end-to-end proof.** Each Wave 5 piece had its own test; none drove one goal through all of them.

## Approach

```mermaid
flowchart LR
  G["goal"] --> P["plan-decompose-loop<br/>fenced plan JSON"]
  P -->|"deliver_plan + start_dag"| W["/work epic + sub-tasks"]
  W --> D["task-dag-execute<br/>parks WAITING_CHILDREN"]
  D --> C1["pr-review child"]
  D --> C2["pr-review child"]
  C1 <-->|"agent_messages"| C2
  C1 --> RG["repo_gate verdict"]
  D --> AC["ask child (waits)"]
  E["scheduled-eval-loop<br/>pass@k, pass^k"]
  S["saga-compensate<br/>archive_epic"] -->|"cancel, compensate"| D
  GE["graph-evolve"] --> CA["candidate graph<br/>V01-V08 + replay"]
  CA -->|"JSON + comment"| T["/work ticket"]
  OE["ontology-evolve"] --> OV["ontology_versions<br/>apply / rollback"]
```

### RT-GRAPH-EVOLVE: a candidate graph, validated and replayed

`graph-evolve.json` gains two script nodes between `draft_tuning` and `record_recommendation` (`graph_evolve.py`, `operational.py`):

- **`synthesize_candidate` (`evolve_candidate`):** for each graph a finding changes structurally, a candidate `loop-engine-graph/v1` graph:
  - `excessive_rounds` and `low_pass_rate`: each bounded edge's `max_rounds` one higher, never past 10;
  - `noisy_judge`: that judge told to decide by an explicit checklist with pass thresholds;
  - its id's version one higher (`research-synthesize-loop/v1` becomes `/v2`).

  An `unstable` finding changes no structure, so it makes no candidate. `inputs.candidate` (a whole graph JSON a person or a model drafted) is checked instead, against its namesake's runs. Every candidate is checked by the validator's V01 to V08. PASS when all are valid (none is valid too), FAIL when one is not, which ends at the `candidate_invalid` abort with nothing recorded.
- **`counterfactual_replay` (`evolve_counterfactual`):** each valid candidate is walked by the real runner (`runner.run_graph`) over its baseline graph's recorded runs, at most 20. Each walk uses a throwaway in-memory checkpoint store. `ReplayExecutor` answers every worker, judge, script and ask from that run's own recorded steps, in order. The runner decides the route as a live run would: rounds, bounds, panels, and diamonds over the run's changed files. Nothing reaches a model, a board, a store or a network, and there is no deliver hook.
  - A node asked more often than the run recorded repeats its last recorded verdict, and the run is marked `extrapolated`.
  - A node the run never reached answers BLOCKED (`unobserved`).
  - A run that delivered and would not is a regression; the reverse is an improvement.

  PASS when no candidate regresses; FAIL goes to the `candidate_regressed` abort.
- **`record_recommendation`:** the live `/work` ticket now carries each candidate:
  - its JSON in a fenced `json` block of the description;
  - a structured comment (`loop-engine-graph-candidate/v1`): each candidate's id, sha256, changes, V01 to V08 result and replay summary;
  - the label `graph-candidate` and a `task_created` effect.

  No graph file is written.

### RT-ONTOLOGY-EVOLVE: versioned apply and rollback

`ontology_evolve.py` turns a G-Onto patch into a whole versioned document drafted against the ontology **in force**: the version last applied, or `ontology.json`'s when none is. `validate_document` checks:

- the format, and a version above the one in force;
- names the ontology's own patterns accept, each used once, and every kind a predicate names known;
- backward compatibility: every prior kind and predicate kept, no predicate turned single-valued or narrowed in domain or range, the trust grades, evidence kinds and rules unchanged, every new predicate many-valued.

The checkpoint stores (SQLite and `loop.*`) keep the versions in `ontology_versions`, at most one `active`, the content of each never changed. Every propose, apply and rollback is a row of the append-only `ontology_history`, which names the sha256 of the document in force before it: the rollback snapshot.

- **Apply:** one transaction. The version in force is superseded and the new one goes in force. Within a run, the change is an `ontology_change` effect. Applying a version already in force changes nothing. A version drafted against a document no longer in force is refused (`409`).
- **Rollback:** one transaction. The version in force is rolled back, and the one its apply superseded (or the file's) is in force again. The apply's effect is marked compensated. Rolling back a version already rolled back changes nothing. A version not in force is refused (`409`).

`ontology-evolve.json` validates the versioned document in `validate_patch` and records it `proposed` in `record_proposal`. It gains `apply_version` (`ontology_apply`): with `inputs.apply` true it puts the approved version in force and delivers `applied`; otherwise it delivers `proposed` as before. `loop-engine ontology-versions list|propose|apply|rollback|export` does the same by hand. `export` prints a version's `ontology.json` text for the pull request that lands it in git. `validate_fact` keeps the file's ontology until then.

### RT-EMBEDDINGS: an embedding producer on ingest

`embeddings.py` has two producers:

- **`HttpEmbeddingProducer`:** an OpenAI-compatible `POST <base>/embeddings`. It goes through workbench_chat's transport: a public host through `safe_fetch`, pinned to public addresses with no redirect; plain http only to loopback or a cluster Service. The key goes only in the Authorization header and is never logged, stored or shown in `repr`. The transport is a parameter, so the tests use a stub.
- **`HashingEmbeddingProducer`:** deterministic and offline. Words and word pairs are hashed into signed buckets and the vector is scaled to unit length.

`producer_from_env` picks one from `LOOP_ENGINE_EMBEDDINGS_URL` and `LOOP_ENGINE_EMBEDDINGS_KEY` (and `LOOP_ENGINE_EMBEDDINGS_MODEL`), or `LOOP_ENGINE_EMBEDDINGS=hashing`. Otherwise there is none. `serve`'s RAG store takes it:

- an ingest given no embeddings computes one per chunk and stores it (`embedded`, `embedding_model` in the answer);
- a search given no query embedding computes the query's, so the hybrid `0.6` vector and `0.4` text ranking runs (`query_embedded`).

A failing producer never fails an ingest or a search: the chunks are stored without vectors, the search ranks by text, and `embedding_error` says why. The schema does not change: embeddings were already JSON arrays.

### RT-COMMUNICATION: typed messages between runs

`agent_messages` (SQLite and `loop.agent_messages`) holds typed messages between runs:

- **Columns:** `from_run_id`, `to_run_id`, `from_agent`, `to_agent`, `channel`, `message_type` (request, reply, note, handoff or finding), `in_reply_to`, a JSON `payload`, `created_at` and `acked_at`.
- **Once only:** a message's id comes from the two runs, channel, type, reply and key (else payload), so it is sent once. It is acknowledged once, and only by the run it is to. It is never deleted, and triggers guard this.
- **Refused:** a payload that looks like a credential, a run sending to itself, and a reply to a message that does not exist.
- **Timeline:** sending writes an `agent_message` event on both runs (`direction` out and in), and acknowledging writes one more (`ack`). The event names the runs, agents, channel, type and a summary, never the payload.

The primitives are `send_agent_message`, `agent_messages` and `ack_agent_message` on both checkpoint stores. loop-engine serves them:

- `POST /runs/<id>/messages`: `201` new, `200` sent before;
- `GET /runs/<id>/messages?direction=&channel=&unacked=&limit=`;
- `POST /runs/<id>/messages/<message_id>/ack`.

The web app's run detail reads an `agent_message` event's body (never a payload). `/runs/[runId]` shows who sent what to whom on which channel, and the activity stream draws it as an `agent_coordination` event between the two agents. OpenAPI's `RunEvent` gains the kind and its optional `message`.

### RT-LOOP-COMPOSER: a specification to a validated graph and a pull request

`composer.py` turns a structured specification into a graph. The specification has a name, a goal, a version, stages in order (worker, script, judge, or panel of judges), bounds, a deliver action and an escalation ask. The rules:

- a gate's PASS goes on to the next stage (the last one delivers);
- its FAIL goes back to the nearest worker before it, within `max_rounds`, then to the ask;
- any other verdict goes to the ask;
- the ask's YES delivers and its NO aborts;
- explicit `edges` are used as given.

The result is checked by V01 to V08, or `ComposeError` lists why. It is deterministic: the same specification gives the same bytes.

- `write_graph` writes the file and refuses to overwrite one unless asked.
- `pr_draft` returns the branch, title, body (with `Author-Lane`) and files: the graph and its web topology fixture.
- `submit_pr` commits them on a new local branch with `git` alone. It pushes only with `push=True` and `confirm=True`. There is no forge API and no token: a person opens the pull request.
- `loop-engine compose SPEC.json [--out FILE [--force]] [--pr-draft FILE] [--commit-to REPO [--push --yes]]` is the CLI.
- `POST /graphs/compose` on `serve` returns the graph and the draft and writes nothing.

### RT-NEW-LOOPS: provenance, hook and zeroshot

Three delivery graphs bring the bundled set to nineteen:

- **`provenance-loop.json`:**
  - an auditor lists each claim with its tag;
  - `provenance_tags` checks every tag deterministically: measured_live and sourced name a source, inferred names a basis, and not_tested is counted (it fails only with `inputs.require_tested`);
  - a blind panel of citation and grounding judges must both pass;
  - it re-audits within two rounds, or asks a person, and delivers `publish_provenance_audit`.
- **`hook-loop.json`:**
  - `hook_static` checks the diff: lint (conflict markers, left-in debugger calls), secret-looking literals (the validator's V08 patterns) and path boundaries (`allowed_paths`, `forbidden_paths`);
  - `hook_tests` is the targeted test gate, bound as a repo gate check (`serve --repo-gate-config`);
  - failures go to a bounded repair;
  - when the repairs run out, `hook_rollback` drafts the rollback (`git revert` of `base_sha..head_sha`, or a restore) as a recorded plan it never runs.
- **`zeroshot-loop.json`:**
  - one plan declares its scope as fenced `{"scope": [...]}`;
  - a build follows;
  - `diff_scope` holds every changed file to the scope and to `max_files`;
  - a blind verifier sees only the acceptance criteria and the diff;
  - repairs are bounded to three, and the loop exits on pass, exhausted repairs or a person's answer.

Each new graph has its fixture in `services/web/tests/fixtures/loop-graphs/` and its copy in `bundled-graphs.json`. Every count of the bundled graphs in loop-engine's and the web app's tests is nineteen.

### Saga: archiving a delivered epic

saga-compensate takes `inputs.archive_epic`. With it, the ledger plan also holds the tasks the failed run's **parent** created. When the failed run is a delivered plan's DAG run, that is the epic and its sub-tasks. A rollback then cancels the epic with the work still open under it, keeps done work, and marks each undone effect compensated by its one immutable receipt.

### RT-E2E: one goal through every Wave 5 piece

`tests/test_wave5_e2e.py` runs on SQLite and PostgreSQL 16. Its only model is a deterministic stub provider: no network, no HTTP 429. The flow:

1. a goal goes into `plan-decompose-loop`;
2. the planner replies a strict fenced plan JSON;
3. the owner signs off, and the plan lands on `/work` as an epic and dependent sub-tasks;
4. `task-dag-execute` starts at once;
5. two `pr-review-loop` children run side by side while the parent is parked `WAITING_CHILDREN`, with nothing refused;
6. the children exchange typed messages, visible on both timelines;
7. each child reaches a live `repo_gate` verdict over a real git checkout;
8. `scheduled-eval-loop` runs a fixed task three times for pass@k and pass^k;
9. the second wave's child waits on a question, and the owner stops the DAG;
10. `saga-compensate` with `archive_epic` cancels the waiting child, archives the epic, keeps done work, and records the compensations and one receipt in the ledger.

### The schema

Every addition to `sql/loop_schema.sql` is additive and idempotent:

- **New tables:** `CREATE TABLE IF NOT EXISTS` for `loop.agent_messages`, `loop.ontology_versions` (with a partial unique index: at most one `active`) and `loop.ontology_history`.
- **Triggers:** `CREATE OR REPLACE` for their functions and eight triggers: acknowledged once, content fixed, no delete, no truncate, history append-only.
- **CHECKs:** the events' kind and the effect ledger's kind are replaced with the `DROP CONSTRAINT IF EXISTS`, then `ADD` pattern. They only widen, with `agent_message` and `ontology_change`.
- **Grants:** `facts_reader` reads the ontology versions and history, never the messages. `facts_loader` reads, sends and acknowledges messages, records and switches versions, and appends history. Neither may DELETE.

The SQLite store has the same tables and columns in the same order. An older SQLite file keeps its event-kind and effect-kind CHECKs until it is made again, as spec 0056's status CHECK did. hub-mcp's copy of the file is kept byte for byte.

## Rules

1. No new third-party dependency: the Python standard library, SQL, TypeScript and React.
2. Schema changes are additive and idempotent. `facts_reader` and `facts_loader` get only the rights above.
3. Fail closed:
   - an invalid candidate, a regressing candidate, an invalid or stale ontology version, a specification that makes no valid graph, and a message to no run are all refused, never written;
   - a push needs two explicit yeses.
4. No side effect in a counterfactual: an in-memory store, replayed verdicts, no deliver hook.
5. A producer, a message or a tag never holds a key. An embedding key travels only in its request's header.
6. No graph file and no `ontology.json` is written by a loop. A person lands them by pull request.

## Not in scope

- **A visual graph editor.** The composer takes a structured specification. A drag-and-drop editor is later work.
- **Opening a pull request on a forge.** `submit_pr` commits and, if asked twice, pushes. It never calls a forge API.
- **`validate_fact` on an applied version.** Runtime facts are checked against `ontology.json` until a version is landed there.
- **A web route for messages.** The full message query is loop-engine's `GET /runs/<id>/messages`. The web app shows the exchange on the run's timeline.
- **A pgvector index.** Vectors stay JSON and are scored in Python (spec 0033's seam).

## Acceptance criteria

### Automated

In `services/loop-engine/tests/test_spec0057.py`, on SQLite and PostgreSQL 16 where a store is touched:

1. **RT-GRAPH-EVOLVE:**
   - `test_a_candidate_graph_bumps_its_version_and_only_the_bounded_changes_its_findings_ask_for`;
   - `test_an_invalid_candidate_is_refused_by_every_v01_to_v08_rule`;
   - `test_the_counterfactual_replays_recorded_verdicts_through_the_real_runner_with_no_side_effect`: unchanged, extrapolated and regressed runs;
   - `test_graph_evolve_emits_validates_replays_and_attaches_its_candidate_to_the_work_ticket`: the candidate's JSON in the ticket's description, its validation and replay in a structured comment, six runs replayed, no regression;
   - `test_an_invalid_candidate_aborts_graph_evolve_before_anything_is_recorded`.
2. **RT-ONTOLOGY-EVOLVE:**
   - `test_a_proposed_document_is_validated_as_a_backward_compatible_successor`;
   - `test_ontology_versions_propose_validate_apply_and_roll_back_idempotently`: two versions, supersede, a refused stale rollback and apply, rollback to the file, the effect compensated;
   - `test_the_ontology_tables_refuse_a_rewrite_or_a_delete_on_sqlite`;
   - `test_ontology_evolve_applies_an_approved_version_and_the_cli_rolls_it_back`;
   - `test_the_ontology_versions_cli_lists_applies_rolls_back_and_exports`.
3. **RT-EMBEDDINGS:**
   - `test_rag_ingest_computes_and_stores_embeddings_and_retrieval_ranks_by_similarity`: a stub `/embeddings` transport, a query with no word in common found by its vector;
   - `test_rag_degrades_to_text_when_no_producer_is_configured_or_the_endpoint_fails`;
   - `test_the_postgres_rag_store_stores_and_ranks_by_the_producer_s_embeddings`.
4. **RT-COMMUNICATION:** `test_two_runs_exchange_typed_messages_with_provenance_and_both_timelines_show_it` and `test_agent_messages_over_http_and_their_trigger_on_sqlite`; in `services/web/tests/spec0057.test.ts`, `reads an agent_message event's body into the run's events and nothing else's` and `draws an exchange between two runs on the activity stream and the run page`.
5. **RT-LOOP-COMPOSER:**
   - `test_the_composer_writes_a_valid_v01_to_v08_graph_file`;
   - `test_the_composer_rejects_a_specification_that_makes_no_valid_graph` (eight cases);
   - `test_the_pr_draft_carries_the_graph_and_its_fixture_and_never_pushes_without_confirmation`;
   - `test_the_compose_cli_and_api_helper`.
6. **RT-NEW-LOOPS:**
   - `test_the_three_new_loops_are_valid_bounded_and_dry_run_to_their_end`;
   - `test_provenance_tags_checks_every_claim_s_tag_and_its_grounds`;
   - `test_hook_static_lints_secrets_and_boundaries_and_hook_rollback_drafts_without_running`;
   - `test_diff_scope_holds_the_change_to_the_plan_s_declared_scope`.
7. **RT-E2E:** `tests/test_wave5_e2e.py::test_goal_to_plan_to_concurrent_children_to_messages_to_repo_verdict_to_pass_k_to_saga`, on both stores, every model answer the stub's `200`.
8. **Earlier specs still hold, with the counts moved:**
   - nineteen graphs in `tests/test_cli.py`, `test_validator.py`, `test_graph_catalog.py`, `test_spec0040.py`, `test_spec0047.py`, `test_spec0048.py` and `test_spec0049.py`;
   - the new tables in `test_checkpoint.py`, `test_loop_schema_pg.py` and `test_migrate_and_facts_emit.py` (35 triggers);
   - in the web app: `spec0047`, `spec0048` (seven operational and twelve delivery graphs), `spec0049`, `spec0053`, `graph-layout`, `harness` and `runs-page`.

### Manual

1. **The real-data gate:**
   - **How:** [run the real-data visual harness](../runbooks/run-the-real-data-visual-harness.md) with `--mode gate` on a clean commit.
   - **Expect:** exit 0, with `loop_rows` 0.
2. **On a live server, an applied ontology version:**
   - **How:** run `ontology-evolve` with `inputs.apply` true, approve it, then run `loop-engine ontology-versions rollback`.
   - **Expect:** `ontology-versions list` shows the version `active`, then `rolled_back`, and `export` prints `ontology.json`'s text again.

## Verification

Run from the repository root and each service's folder, as CI does:

| Check | Command | Result on this change |
|---|---|---|
| Docs standards | `python3 -I scripts/check_docs.py` | 0 violations |
| Topology fixtures and runs fixture | `ci/docs`'s two inline checks | 19 graphs, 0 differences; the runs fixture's tables all in loop-engine |
| Bundled graphs copy | `python3 -I scripts/sync_bundled_graphs.py --check` | in sync, 19 graphs |
| hub-mcp's schema copy | `tail -n +3 services/mcp/tests/loop_schema.sql \| cmp - services/loop-engine/sql/loop_schema.sql` | identical |
| loop-engine | `LOOP_ENGINE_REQUIRE_PG=1 uv run pytest` (a local PostgreSQL 16) | every test passed, none skipped |
| hub-mcp | `HUB_MCP_REQUIRE_PG=1 uv run pytest` with `TEST_PG_DSN` | every test passed |
| Web app | `npm test`, `npm run contract`, `npm run build` | every test passed; contract green; build clean |
