---
id: SPEC-0048
kind: spec
title: Four more operational loops of the hub's own (compensating rollback, ontology evolution, graph metrics and reliability-weighted routing) and the sixteen-graph catalog with its filter
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner approval 2026-12-06: four more operational loops (first framed as the paper's; corrected by spec 0049), no new third-party part"
done-evidence: "This spec's pull request, feat/spec0048-remaining-pdf-loops"
supersedes: []
superseded-by:
---

# Spec 0048: saga, ontology evolution, graph metrics and topology routing loops

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). The four graphs ship in c1's loop-engine (sixteen graphs at `b60a2655`; nineteen on `main` since spec 0057); no saga or topology run on c1 is proven here. Manual checks below: 0 of 3 ticked.

## Context

> **Correction (spec 0049).** This spec first called these the paper's last four operational loops. arXiv:2608.21156v2 defines no operational loop, and no G-Saga, G-Onto, G-Evolve or G-Topology; it has no "Layer 7" either (its Fig. 4 has an Ontology panel ❼). These are Central Hub's own deterministic loops. G-Saga is loosely inspired by SagaLLM's compensation; the G-* names are the hub's.

[Spec 0047](0047-operational-loops-scheduler-and-open-weight-lane.md) built three operational loops of the hub's own: G-Exec, G-Recover and G-Contradict. Four were still missing. Nothing undid the board work a failed run left in flight (G-Saga); nothing noticed when the runtime facts used a predicate or an entity kind the ontology does not name (G-Onto); nothing read the runs' own telemetry to say which graph needs tuning (G-Evolve); and spec 0047 measured each model's speed but did not use it, or any run's outcome, to choose a model (G-Topology).

The owner approved, on 2026-12-06, these four as this spec, with no new third-party part (STD-0006) and no schema change. `/loops` grows to sixteen graphs, so its catalog gains a filter.

### What and why

- **The same shape as spec 0047.** Each graph is script nodes, asks and ends only; each script is a deterministic check in `operational.py`, so a run spends no token, and a check without its store is BLOCKED, never a PASS.
- **A person approves every change.** saga-compensate, ontology-evolve and topology-route (when asked to apply) pause at an `owner_approval` ask before they write anything. Each drafts its plan with a sha256 and drafts it again before applying: when the stores moved under the approved plan, it writes nothing, drafts again and asks again (once; then it aborts).
- **Dry runs are faithful previews.** A dry run reads the real stores and writes nothing (`"applied": false`, with `would_compensate`, `would_create_task` or `would_update`).
- **No file is rewritten.** ontology-evolve proposes an `ontology.json` patch and graph-evolve proposes graph changes; each records the proposal (in the run, and live as a `/work` task), and a person applies it by pull request.

## Approach

### 1. The four graphs (`services/loop-engine/graphs/`, sixteen in all, and `src/loop_engine/operational.py`)

| Graph | Steps (each a script check) | Ends |
|---|---|---|
| `saga-compensate.json` (G-Saga) | `saga_inspect`: the run `inputs.failed_run_id` names (FAILED, ABORTED or UNKNOWN; any other status FAILs) and the board tasks linked to it, and/or `inputs.parent_task_id`'s sub-tasks; PASS when a step can be compensated. `saga_plan`: the compensation plan in reverse order, the parent first (a DAG run puts it up for review last), then the sub-task waves backwards; each step `reopen` (in progress or in review), `irreversible` (done: kept, flagged), `already_compensated` (ready with a saga's comment), `not_started` or `skip`; its sha256. The `owner_approval` ask. `saga_compensate`: the failed run's status read again (still FAILED, ABORTED or UNKNOWN and the status the plan was drafted for, or it FAILs and writes nothing) and the plan again; when its sha256 (over the run's status and each step's task `version`) is the approved one, in one board transaction that expects each task's version and is undone whole when any changed meanwhile, each hold released (forced, with the reason), each step back to `ready`, the parent from `review` to `in_progress`, a comment on each (done work too), and the failed run's `status` runtime fact superseded by `compensated`. `saga_verify`: the post-rollback invariants (every compensated step ready and unclaimed, none in flight for the failed run, done work untouched, the parent not up for review) | `saga_compensated`, `no_compensation`; aborts `saga_unreadable`, `compensation_rejected`, `saga_changed`, `saga_invariant_broken` |
| `ontology-evolve.json` (G-Onto) | `ontology_scan`: the runtime facts' unmapped predicates (with the subject kinds and object shapes seen), unmapped entity kinds and known predicates used outside their domain, each seen at least `inputs.min_count` times (default 2; the rest listed as rare), and whether `loop.ontology_*` is in sync with the source. `ontology_draft`: an additive patch (`central-hub-ontology-patch/v1`: new kinds, new many-valued predicates, widened domains; `remove` and `rename` empty) against the source's version and sha256, the next minor version as its target. `ontology_validate`: names the ontology's own patterns accept and it does not have yet, no removal or rename, no new single-valued predicate (kept facts could turn into contradictions), every kind used known or added, the base the ontology as it is now. The `owner_approval` ask. `ontology_propose`: the patch again; when its sha256 is the approved one, the receipt and, live (unless `inputs.create_task` is `false`), a `/work` task labelled `ontology` with the patch to apply by pull request | `ontology_patch_proposed`, `ontology_current`; aborts `facts_unavailable`, `patch_invalid`, `proposal_rejected`, `facts_changed` |
| `graph-evolve.json` (G-Evolve) | `evolve_collect`: up to `inputs.limit` (1 to 50, default 50) ended runs (optionally `inputs.graph_id`'s) and their steps, by graph: completion, abort and failure rates, the mean highest round, the share that ended on an `on_exhausted` target, the slowest node (mean `latency_ms`), the flakiest (highest share of verdicts other than PASS) and each judge's flip rate (FAIL then PASS in one run). `evolve_classify`, over graphs with at least `inputs.min_runs` (default 3) runs: `low_pass_rate` (under half delivered), `unstable` (a third or more FAILED or UNKNOWN), `excessive_rounds` (a quarter or more exhausted, or the mean highest round at three quarters of the largest `max_rounds` or more), `noisy_judge` (flips in half the runs it ran twice in or more). `evolve_draft`: one bounded change each (`max_rounds` up by one, never past 10; the judge's criteria made explicit; the heavy lane; an error-recovery schedule). `evolve_record`: the receipt and, live with a board, one `/work` task listing the changes | `graph_tuning_recommended`, `graphs_healthy`; abort `telemetry_unavailable` |
| `topology-route.json` (G-Topology) | `topology_collect`: the workbench's providers, models and agents, and each agent's and model's calls and successes over up to `inputs.limit` recent runs (a live step names its agent and model; a refused one only its agent, counted against the agent's primary model). `topology_score`: each usable model's reliability (`(ok + 1) / (calls + 2)`) x its provider's health (its last probe: connected 1.0, auth_required 0.9, never probed 0.8, degraded 0.5, not_connected 0.3) x its speed (`0.5 + 0.5 x (0.6 x tok/s over the fastest's + 0.4 x the lowest latency over its own)`, an unmeasured part 0.5). `topology_recommend`: fast (the `open_weight_fast` models by speed), heavy (the others by score) and verify (by reliability x health, on another provider than heavy's when there is one), each a primary and a fallback on another provider; each agent's lane (fast when its primary model is open-weight fast, verify when its role reviews, verifies, judges, audits or checks, else heavy) and the agents whose models would change; PASS only when `inputs.apply` is `true` and one would. The `owner_approval` ask. `topology_apply`: the plan again; when its sha256 is the approved one, each agent's `primary_model` and `fallback_model` at the version read (the change trail names `loop-engine`) | `routing_applied`, `routing_recommended`; aborts `no_usable_model`, `workbench_unavailable`, `routing_rejected`, `routing_changed` |

`Dispatcher` takes `workbench_factory` and passes it to the checks with its checkpoint store, task board and runtime facts; `serve` passes its workbench store. `OpsExecutor` is unchanged otherwise: a check named above runs there, any other goes to the executor it wraps.

The saga's route through `saga-compensate.json`, drawn 2026-12-06 (spec 0061):

```mermaid
flowchart TD
    I[["saga_inspect"]] -->|PASS| PL[["saga_plan: reverse order, sha256"]]
    I -->|FAIL| N(["no_compensation"])
    I -->|BLOCKED| U((("saga_unreadable")))
    PL -->|PASS| A[/"owner_approval"/]
    PL -->|OTHERWISE| U
    A -->|YES| C[["saga_compensate: plan again, same sha256"]]
    A -->|NO| R((("compensation_rejected")))
    C -->|PASS| V[["saga_verify: invariants"]]
    C -.->|"FAIL, once"| I
    C ==>|"on_exhausted"| CH((("saga_changed")))
    C -->|BLOCKED| U
    V -->|PASS| OK(["saga_compensated"])
    V -->|FAIL| IB((("saga_invariant_broken")))
    V -->|BLOCKED| U
```

*In words:* the saga reads the failed run and its tasks, plans the compensation in reverse, waits for a person, then applies the plan only when drafting it again gives the approved sha256 (once it goes back and asks again, a second time it aborts `saga_changed`), and checks the invariants after; since [spec 0056](0056-graph-engineering-runtime-execution-and-saga.md) the same plan also reads the run's effect ledger, cancelling child runs not ended and tasks the run created (`cancel_run`, `cancel_task`), keeping what nothing undoes, and recording an immutable `rollback` receipt.

### 2. The web app

- `src/lib/operational-graphs.ts` names the seven operational graphs with their badges: `G-Exec · parallel task DAG`, `G-Recover · error recovery`, `G-Contradict · contradictions`, `G-Saga · compensating rollback`, `G-Onto · ontology evolution`, `G-Evolve · graph metrics`, `G-Topology · reliability routing`.
- `/loops` (and `/runs`): the **Graph catalog** (`src/components/GraphCatalog.tsx`, now a client component) shows all sixteen graphs (nineteen since spec 0057; correction 2026-12-06, spec 0061), each operational one with its badge, and a pill bar beside its heading, **All 16**, **Operational 7**, **Delivery 9** (counts from the graphs listed; `aria-pressed` on the one shown). The filter is the browser's own state and makes no call.
- A run's page shows its graph's badge beside the graph id, and the graph view's picker adds the short badge (`G-Saga`) to an operational graph's option.

### 3. Docs and the cross-service proof

`scripts/e2e_loop_mcp_facts.py` reads the sixteen graphs over HTTP and MCP and adds check 14: a dry `topology-route` run asked to apply pauses at its approval with no agent changed, is approved, and delivers at `routing_applied` writing nothing; a dry `graph-evolve` run delivers.

## Components (STD-0001)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are unchanged; the schema files are unchanged.

## Out of scope

- Applying an ontology patch or a graph tuning by itself: both are proposals a person merges by pull request.
- Undoing done work: a saga flags it and leaves it.
- Routing by anything but the three lanes, or changing a node's agent in a graph file.
- A run event for a compensation: `loop.events`' kinds are unchanged; the board's events, the runtime fact and the saga's own run are the record.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0048.py`, each web test in `services/web/tests/spec0048.test.ts`, unless named otherwise; every end-to-end loop-engine test runs on SQLite and on PostgreSQL 16.

1. The graphs: `test_the_seven_operational_graphs_are_valid_and_every_script_is_an_operational_check`, `test_without_its_store_each_new_check_is_blocked_never_a_pass`; `test_validator.py` `test_there_are_nine_starter_graphs` (sixteen then; renamed `test_there_are_nineteen_starter_graphs` by spec 0061), `test_cli.py` `test_starter_graphs_exit_0`; CI's `topology fixtures: 16 differences: none`.
2. G-Saga: `test_saga_compensate_plans_in_reverse_waits_for_approval_then_reopens_and_verifies`, `test_a_dry_saga_records_would_compensate_and_changes_nothing_even_when_approved`, `test_a_saga_the_board_moved_under_is_asked_again_and_a_rejection_changes_nothing`, `test_a_saga_needs_a_failed_run_or_a_parent_and_a_delivered_run_has_nothing_to_compensate`, `test_compensation_plan_is_reverse_topological_and_names_every_kind_of_step`, `test_a_saga_whose_failed_run_changed_status_after_approval_compensates_nothing`, `test_a_board_edit_racing_the_compensation_rolls_back_the_whole_batch`.
3. G-Onto: `test_ontology_evolve_drafts_an_additive_patch_and_records_it_only_after_approval` (ontology.json byte for byte unchanged), `test_a_dry_ontology_run_records_nothing_and_a_covered_ontology_is_current`, `test_an_ontology_proposal_the_facts_moved_under_is_asked_again_and_a_rejection_records_nothing`, `test_validate_ontology_patch_refuses_anything_but_an_addition`.
4. G-Evolve: `test_graph_evolve_classifies_the_telemetry_and_records_a_bounded_proposal`, `test_excessive_rounds_and_a_low_pass_rate_give_bounded_changes`.
5. G-Topology: `test_topology_route_scores_reliability_and_speed_and_applies_only_when_asked_and_approved`, `test_a_dry_topology_run_previews_and_a_rejection_or_no_model_changes_nothing`, `test_scores_and_the_routing_plan_are_pure_and_an_unreliable_model_loses_its_lane`.
6. The web app: `tests/spec0048.test.ts` (sixteen valid fixtures, each new graph's checks and approval, exactly the seven badges, the pills' counts 16 / 7 / 9 with All pressed, every badge rendered); `tests/spec0047.test.ts`, `tests/graph-layout.test.ts` (sixteen) and `tests/harness.test.ts` (seventeen with a broken one).
7. The cross-service proof: `scripts/e2e_loop_mcp_facts.py` check 14 and `e2e: 15 checks passed`; `python3 scripts/check_docs.py` reports 0 violations.

### Manual (what the owner checks)

- [ ] On c1, `/loops` shows **Graph catalog 16** with **All 16 / Operational 7 / Delivery 9** (c1's `b60a2655` has sixteen; `main` has nineteen, **All 19 / Operational 7 / Delivery 12**, since spec 0057), and **Operational 7** leaves the seven badged graphs.
- [ ] A `saga-compensate` run over a failed `task-dag-execute` run pauses at its approval, and after **YES** its in-progress sub-tasks are back to ready on `/work`.
- [ ] A `topology-route` run with `apply=true` lists the agents it would change, and after **YES** `/agents` shows their new primary and fallback models.

## Not tested

- `[not tested]` A live model's real reliability: the scores are tested against runs made with stub and failing executors.
- `[not tested]` A browser click on a pill: the catalog is tested rendered on the server; the screenshots for review were taken with headless Chromium and are not kept here.

## Exit path

- Delete the four files from `graphs/` and their fixtures; `OpsExecutor` then never sees their checks. Or remove the four check families from `operational.py` and `workbench_factory` from the dispatcher.
- The web app: `GraphCatalog.tsx` goes back to a plain list by dropping the pills; `operational-graphs.ts` is data only.
- Nothing to migrate: no table or column was added. The proposals left on `/work` are ordinary tasks.

## Points to (read when)

- [Spec 0047](0047-operational-loops-scheduler-and-open-weight-lane.md): read for the operational-check architecture, the scheduler that can run these loops, and the measured speed G-Topology uses.
- [Spec 0041](0041-knowledge-graph-engine-ontology-and-runtime-facts.md): read for the ontology and runtime facts G-Onto reads.
- [Spec 0040](0040-security-hardening-gated-live-loops-and-task-dag.md): read for the task DAG G-Saga compensates.
- [loop-engine's README](../../services/loop-engine/README.md#operational-loops-and-the-scheduler): read for the inputs and ends.
- [The web app reference](../reference/web-app.md#scheduled-loops-the-open-weight-lane-and-run-task-dag): read for the catalog.

## Decision log

- 2026-12-06: compensation reopens what was in flight and never undoes done work: a sub-task's result may already be merged or deployed, and only a person knows its inverse.
- 2026-12-06: the saga's record is the board's events, a superseding runtime fact and its own run, not a new `loop.events` kind, so no schema changes.
- 2026-12-06: a new predicate in an ontology patch is many-valued: a single-valued one could make facts already kept contradict each other, which is not backward compatible.
- 2026-12-06: reliability uses Laplace's rule, so a model with no history scores 0.5 and one failure does not zero a model; a refused step names only its agent and counts against that agent's primary model as configured when the loop reads it.
- 2026-12-06: graph-evolve has no approval ask: it records a recommendation and changes nothing a person has not merged.
