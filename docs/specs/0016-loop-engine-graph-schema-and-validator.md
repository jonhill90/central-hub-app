---
id: SPEC-0016
kind: spec
title: loop-engine slice 1, a declarative JSON graph format and a static validate-only pre-flight validator
status: done
date: 2026-12-02
created: 2026-12-02
updated: 2026-12-06
accepted-evidence: "PR #16, commit 3775966"
done-evidence: "PR #16, commit 3775966"
supersedes: []
superseded-by:
---

# Spec 0016: loop-engine slice 1, a declarative graph format and a static pre-flight validator

## Context

A new service, `services/loop-engine/`, holds a declarative format for the agents' work loops (build, check, judge, ask, deliver) and a validator that proves a graph well formed before any agent starts. This slice runs nothing: it spends no model tokens, opens no network connection, touches no host and writes nothing but its own output. The runner, checkpoints and judge panels that will execute these graphs are later slices, each with its own spec.

### What and why

Today the agents' review loop is hard-coded in their harness: its bounds are command-line flags and its verdict is read from the last line of a reply. A loop written as data can be read, reviewed and checked like any other file, and a loop that is checked before it starts cannot spin forever, strand a run in a dead end, ship work no one verified, or carry a credential.

On 2026-12-02 the owner chose, for the agents' loop-engine proposal (working material in the agents' notebook, not linked from here):

- **O1:** go ahead with slice 1 only: the graph format and the `--validate-only` validator, with no host change and no model call.
- **O2:** the service folder is `services/loop-engine/`.
- **O4:** OmniRoute is the model routing layer for the runner's jobs, so graphs name a routing connection and a model alias per node, never a vendor endpoint.
- **P4:** where the engine's code lives for good stays open. This spec writes no decision record fixing the repository's boundaries; the service follows [D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md)'s layout, whose exit path (its own repository) stays available.

## Approach

### The graph format

A graph is one JSON file. Its JSON Schema (draft 2020-12) is published at [`services/loop-engine/schemas/graph.schema.json`](../../services/loop-engine/schemas/graph.schema.json) and generated from `src/loop_engine/schema.py`, the one source of truth. Unknown fields are refused everywhere. The fields of each part are listed in [the service's README](../../services/loop-engine/README.md#the-graph-format); the rules are:

- **Nodes** have one of seven kinds: `worker` (does the work), `judge` (an agent that checks it), `script` (a deterministic check), `diamond` (a yes/no branch on facts the engine computes from the diff, such as `touches.hosts`; never a model's opinion), `ask` (waits for a person), and the terminals `deliver` and `abort`.
- **Panels** run two or more judges in parallel and join their verdicts: `all` (every judge passes) or `quorum` with `1 <= quorum <= judges`. Any `ESCALATE` makes the panel `ESCALATE`; otherwise too few passes give `BLOCKED` when a judge was blocked and `FAIL` when not. Edges go to and from the panel, never its members.
- **Edges** are typed by the verdict they route (`on`): `PASS`, `FAIL`, `BLOCKED`, `ESCALATE` from judges, panels and scripts (scripts give no `ESCALATE`); `YES` and `NO` from diamonds and asks; none from a worker, which has one edge. `OTHERWISE` takes every verdict a judge, panel or script has no edge of its own for; `PASS` always needs its own.
- **Loops** are bounded on the edge that goes back: `max_rounds` (1 to 10) is how many times the edge may be taken in one run, and `on_exhausted` names where the run goes instead once it is used up.
- **Runners** are model-agnostic: a worker or judge names `{"connection": "<name>", "model": "<alias>"}`, and the graph declares each connection with its adapter (`openai-compatible`, `claude-code`, `codex`, `gemini`). The starter graphs use one connection, `omniroute`. No endpoint, address or credential field exists in the format; the runner binds them at run time in a later slice.

### The checks

`loop-engine validate --validate-only FILE...` (or `python -m loop_engine validate`) exits 0 when every file is valid and 1 otherwise, printing each problem with its code, its JSON pointer, and the node and edge it concerns; `--json` prints the same as one JSON document.

| Code | Check | Refused, for example |
|---|---|---|
| V01 | Schema: JSON syntax (a duplicate field or `NaN` is refused), types, required and unknown fields, node kinds, ids unique across nodes and panels, ceilings (256 nodes, 1,024 edges, 16 judges a panel, `max_rounds` 1 to 10, `deadline_days` 1 to 30, nesting 64 levels deep) | a `step` node; a worker with no runner; a connection with an `endpoint` field |
| V02 | References: the entry names a node or panel that is not a terminal or a panel member; every edge's `from`, `to` and `on_exhausted`, every panel member (a judge) and every runner's connection exists | an edge to a node that does not exist |
| V03 | Every node and panel is reachable from the entry | a branch nothing leads to |
| V04 | Every node and panel can reach a `deliver` or an `abort` | a worker with no way on |
| V05 | Every cycle passes through at least one edge with `max_rounds`, counting each `on_exhausted` route as an unbounded edge, since it can be taken any number of times (found within strongly connected components); a bound on an edge that closes no cycle is refused. This makes every run finite: bounded edges are taken finitely often, and once they are spent no cycle is left to go round. It is a static check, so it also refuses an unbounded cycle that the bounds elsewhere make impossible to complete at run time | a `FAIL` edge back to the worker with no `max_rounds`; an `on_exhausted` that leads back to the loop's start |
| V06 | Verdicts are routed exhaustively and once: judges and panels route `PASS`, `FAIL`, `BLOCKED` and `ESCALATE` (or `PASS` plus `OTHERWISE`), scripts `PASS`, `FAIL` and `BLOCKED`, diamonds and asks `YES` and `NO`; no terminal has an outgoing edge; a quorum is set exactly when the join is `quorum`, and is within range | a judge with no `FAIL` edge; a quorum of 3 on a two-judge panel |
| V07 | No self-verification: from any worker, every route to a `deliver` passes a judge, a panel or a script (a diamond or an ask is not a gate), and no judge runs on the same connection and model as a worker | a worker whose edge leads straight to `deliver` |
| V08 | No secret-looking literal in any field name or value: `sk-` keys, GitHub, GitLab and Slack tokens, AWS access keys, private keys, JSON web tokens, bearer tokens, `password=`-style assignments and credentials in a URL. The message names the place and the kind, never the value | an API key pasted into a description |

V08 always runs, and no diagnostic of any code repeats a value it refused: enum and kind errors name what is allowed, not what was written, and any secret-looking text in an id, field name or path is printed as `[redacted]`. When V01 or V02 fails, V03 to V07 are skipped, because the graph is not well formed enough to walk.

**Relation to the proposal's draft codes.** The proposal sketched V01 to V10 for a YAML format with `step`, `panel`, `choice`, `loop`, `map`, `succeed` and `fail` nodes. This slice uses the owner's brief's seven kinds instead, with panels as their own list, and numbers its eight checks as above. Not built here, and left to the slice that needs them: YAML input; typed node inputs and outputs (draft V07); `map` ceilings (draft V08); binding slots to a runner file (draft V09; here a runner names its connection directly, and only "a judge differs from the builder" is checked, in V07); token budgets (draft V10); `choice` guard shadowing (draft V06; a diamond has exactly two outcomes, so it cannot shadow); and the dry run with stub runners.

### Starter graphs

Each one passes with no error, and CI validates all three:

| File | Shape |
|---|---|
| [`pr-review-loop.json`](../../services/loop-engine/graphs/pr-review-loop.json) | worker `build` → script `gate` → diamond `risk` (`touches.hosts`, `.secrets`, `.ci` or `.migrations`) → `full_panel` (acceptance, code review, security) or `base_panel` (acceptance, code review), both `all` → `deliver`; `FAIL` goes back to `build` at most twice, then to the `escalate` ask; a failing gate goes back at most twice, then aborts |
| [`scheduled-eval-loop.json`](../../services/loop-engine/graphs/scheduled-eval-loop.json) | on a schedule: script `run_suite` (pass^k) → judge `keep_base` (KEEP_BASE against the kept baseline) → deliver `ingest` (facts), or the `alert` ask on a regression; a blocked suite or judge retries within bounds |
| [`bugfix-reproduce-loop.json`](../../services/loop-engine/graphs/bugfix-reproduce-loop.json) | script `reproduce` → abort `cannot_reproduce`, or worker `fix` → script `tests` → `review_panel` (acceptance, code review, `all`) → `deliver`; test failures go back at most three times and review failures at most twice, then to the `escalate` ask |

## Components (STD-0006)

The validator uses the Python standard library only (Python 3.11 or later), so `requirements.txt`, the lock's runtime export, is empty. The dev group adds pytest and jsonschema (MIT), with their dependencies, every one the same version already locked and registered for hub-mcp; jsonschema is used only by the tests, to show that the published schema agrees with the validator. Both are in [the component register](../standards/0001-components.md), locked in `services/loop-engine/uv.lock` with `exclude-newer` 14 days back.

## Out of scope

- Running anything: the controller, runner jobs, adapters, panels in motion, PostgreSQL checkpoints, resume, steer, ask notifications, and G8/G9 facts. Those are later slices and need their own specs and the owner's go.
- Any change to `jonhill90/central-hub` (chart, namespaces, network policy, database role), and any deploy.
- A decision record on where the engine lives for good (P4 stays open).

## Acceptance criteria

### Automated

All in `services/loop-engine/`, run by CI's `loop-engine` job ([`ci.yml`](../../.github/workflows/ci.yml)) and by [its runbook](../runbooks/run-and-test-loop-engine.md):

- [ ] The three starter graphs are valid, with no error: `tests/test_validator.py::test_starter_graphs_are_valid` and `test_there_are_five_starter_graphs` (three until [spec 0026](0026-loop-graph-catalog-and-discovery.md) added two).
- [ ] The validator reaches no network and starts no process: `tests/test_validator.py::test_validator_needs_no_network_and_starts_no_process`, and CI's `loop-engine` job runs `validate` again in a network namespace with only loopback.
- [ ] Each check refuses its mutations with exactly its own code, so each code is proved on its own:
  - V01 (bad schema): `tests/test_validator.py::test_v01_schema` (23 cases, including duplicate ids and a node kind that is a list or an object, refused rather than raised), `test_v01_names_the_path`, `test_v01_bad_json`, `test_v01_deep_nesting_is_refused_not_raised` (up to 200,000 levels, refused as V01 rather than a recursion error);
  - V02 (missing references): `test_v02_references` (9 cases);
  - V03 (unreachable branch): `test_v03_unreachable_node`, `test_v03_unreachable_branch`, `test_v03_unreachable_panel`;
  - V04 (dead end): `test_v04_dead_end_node`, `test_v04_trap_with_no_way_out`;
  - V05 (unbounded loop): `test_v05_unbounded_loop` (names the loop-back edge), `test_v05_unbounded_self_loop`, `test_v05_bound_on_only_one_of_two_cycles`, `test_v05_escape_inside_the_cycle`, `test_v05_escapes_that_chase_each_other`, `test_v05_bound_on_an_edge_that_closes_no_cycle`, and `test_v05_bounded_retry_chain_is_valid` (escapes that stay in the same component but still pass a bound are accepted);
  - V04 and V05 together, as a property: `tests/test_termination.py` explores every run of 3,000 random graphs (every verdict, every bound counted) and shows that each accepted graph always ends, and that each cycle refused as unbounded either runs for ever or has a step no run can take;
  - V06 (missing verdict, invalid quorum): `test_v06_routes` (20 cases) and `test_v06_valid_quorum_passes`;
  - V07 (worker to deliver self-verification shortcut): `test_v07_worker_to_deliver_shortcut`, `test_v07_shortcut_through_a_diamond`, `test_v07_shortcut_through_an_ask`, `test_v07_judge_on_the_builders_model`;
  - V08 (secret literal): `test_v08_secret_literal` (9 kinds, the value never echoed), `test_v08_runs_even_when_the_schema_fails`, `test_v08_secret_in_a_question`, `test_no_diagnostic_prints_a_secret` (8 places: no message, path or node name repeats a secret-looking value, whichever check reports it), `test_no_path_prints_a_secret_field_name` (a URL with credentials as a field name, redacted in the JSON pointer too), `test_duplicate_secret_field_is_not_echoed` (the JSON parser's own error is redacted too), and `test_plain_words_are_not_secrets`.
- [ ] The published schema is the generated one, is valid draft 2020-12, and agrees with V01: `tests/test_schema.py` (jsonschema accepts the starter graphs, rejects every V01 case a JSON Schema can express, and accepts the V02 and V06 cases, which are graph rules).
- [ ] The command line exits 0 on valid graphs, 1 with codes and locations on invalid ones, and 2 on a usage error, in text and `--json`, and prints text it cannot encode escaped rather than failing: `tests/test_cli.py`. `validate_graph` used as an API refuses data no JSON file could hold (keys that are not strings, `NaN`, bytes) as V01 rather than raising: `tests/test_cli.py::test_non_json_python_values_are_refused_not_raised`.
- [ ] `uv.lock` matches `pyproject.toml`, `requirements.txt` is its export, and the tests pass on a `pip --require-hashes` install: CI's `loop-engine` job.

### Manual (what the owner checks)

- [ ] Read one starter graph, for example `pr-review-loop.json`, and see the loop you expect: where it builds, checks, branches, judges, goes back, asks and stops.
- [ ] Break it by hand (remove a `max_rounds`, or point `build` at `deliver_pr`) and see `validate` exit 1 naming V05 or V07 and the edge.

## Not tested

- `[not tested]` No graph has been run: there is no runner in this slice. That the starter graphs describe the right loops is a reading, not a measurement.
- `[not tested]` The diamond facts (`touches.*`) are names only; the engine that computes them from a diff is a later slice.
- `[not tested]` V08's patterns catch the common credential shapes listed above; a secret of another shape, or one split across fields, would pass. The format's lack of any credential field is the first guard; V08 is the second.
- `[not tested]` The ceilings (256 nodes, 10 rounds, 16 judges, 64 levels) are picks for small graphs, not measured limits.

## Exit path

Graphs are plain JSON with a published schema, so another runner can read them; the service has no runtime dependency and no state. Removing it: delete `services/loop-engine/`, its CI job, its runbook and its register row. Nothing else reads it.

## Points to (read when)

- [The service's README](../../services/loop-engine/README.md): read to write or change a graph.
- [Run and test loop-engine](../runbooks/run-and-test-loop-engine.md): read to run the checks CI runs.
- [D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md): read for the services layout this follows.

## Decision log

- 2026-12-02: JSON only in slice 1, to keep the validator on the standard library. YAML can be added as a loader in front of the same checks.
- 2026-12-02: the JSON Schema is generated from Python, and V01 evaluates it with a small built-in evaluator rather than a library, so the published schema and the check cannot drift; jsonschema checks the agreement in tests only.
- 2026-12-02: panels are a list of their own, not an eighth node kind, so the seven kinds stay as the brief named them and a judge can sit on more than one panel.
- 2026-12-02: a script's work is named by a `check` id the runner binds, not a command line, so a graph holds routes, never code.
- 2026-12-02: V05 first required each `on_exhausted` to leave its whole strongly connected component; the independent verifier showed this refused a valid bounded retry chain. The rule now is the one that makes runs finite (every cycle, escapes included, passes a bound), checked against exhaustive run exploration in `tests/test_termination.py`.
- 2026-12-02: an `ask` is not a gate for V07: a person's yes after an escalation is an override of a failed check, which the graph shows, not a check of the work.
