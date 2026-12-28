---
id: SPEC-0127
kind: spec
title: Deterministic Ask-to-Live Runner
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Deterministic Ask-to-Live Runner

## Context

The controller must be able to judge the loop engine while the engine's own
crash recovery is under test. A Python standard-library process owns the queue
and journal. It delegates external work through a replaceable executable.
The checked-in queue records the initial observations and expectations. Only
a fresh baseline determines whether work starts.

## Approach

Run from the repository root with Python 3.11 or newer.

```sh
python3 -m ops.runner.run_wave lint --queue ops/runner/delivery_queue.json
python3 -m ops.runner.run_wave baseline --queue ops/runner/delivery_queue.json --wave W65
python3 -m ops.runner.run_wave run --queue ops/runner/delivery_queue.json --dry-run
pytest -q ops/runner/selftest
```

Lint and dry runs are offline. The schema, ordered dependencies, family assignments,
counts (5, 8, 5, 4, 5, 2) and exact plan digest must agree. Review any queue
edit against the original inventory, STD-0007 and the Python predicates before
updating PLAN using `ops.runner.lint.digest` on the parsed JSON. The queue's
predicate strings describe the checks. Python implements them without a shell.
The two human gates are separate from wave readiness. Keep prompt sync locked
until HG1 and W67 are complete.

Live commands require a trusted operator-supplied DELIVERY_ADAPTER executable
at an absolute path and four distinct private DNS bindings in HUB_HOST,
MCP_HOST, JUMP_HOST and VPS_HOST. The suffix digest pins the STD-0007 zone
without publishing private names. Keep authentication in the adapter's
credential store. No production adapter or credentials ship here.
Baseline is read-only. For execution also set DELIVERY_JOURNAL to a durable,
private local file outside builder access and omit `--dry-run`. Never share a
writable checkout or journal with a builder.

## Adapter contract

Each invocation reads one JSON object on stdin and returns one JSON object on
stdout within 300 seconds. Requests include action, wave, context and hosts.
Use a fresh supervised orchestrator per wave. The adapter is trusted to isolate
the builder, reviewer and observer, inspect authoritative systems and retain
raw evidence privately. Never forward builder-supplied reports as evidence.
Use the action names and response fields below.

- `preflight` resolves branch, base commit and prior immutable pin. Return
  branch, base, pin and true flags resolved, commands, paths, playbooks and
  columns only after checking the bindings, including planned test locations,
  read-only SQL and the supervised-lane-loop.json graph.
- `observe` runs all requests in order as Hermes on the requested host role.
  Return observer, host and responses with numeric status and raw JSON body
  strings. Map successful non-HTTP transport to 200. Preserve transport
  failures separately from test outcomes. Bind the context nonce and honor
  wrong by targeting a known negative control. Never execute interpolated
  queue strings as arbitrary shell scripts.
- `LEASE` uses lease_acquire with bounded waiting and returns acquired.
  `BUILD` runs the supervised graph for the red indices and returns only
  head. Independent `inspect` compares base through head across repositories
  and returns deleted_tests, normalized paths and protected probe_files.
  Include removed test cases even when their files remain.
- `L1` returns reports in command order. `L2` returns family, approved and
  executable test source. Run `edge` in isolated checkouts of the requested
  revision with the supplied test. Reports carry collected, skipped, errors,
  failed and exit counts. Edge reports also carry test, the SHA-256 of the
  executed source. Only an assertion failure on base and success on head
  advance. Allow two rebuilds.
- `MERGE` returns verified head and squash sha. `DEPLOY` returns the observed
  running image SHA. `ROLLBACK` restores and verifies the prior pin, returning
  pin. Two independent green observations and a red negative control are
  required before `RECEIPT` stores and echoes the controller's hash.
  `HANDOFF` calls handoff_create and returns saved. `RELEASE` returns released
  after releasing only this wave's lease, including an absent-lease no-op.
- `usage` returns tokens. At 100000 drain. At 120000 or unreadable usage kill.
  `ROTATE_N` performs the requested mode, writes a handoff, starts a fresh
  process via session_resume and returns resumed with the same HEAD. Park
  after more than three rotations.
- For every keyed action, `lookup` reconciles the key against durable evidence
  including GitHub and the deployment target. Return present and the original
  result if committed. Return false only for confirmed absence. Fail transport
  on uncertainty. Atomically deduplicate keyed calls in the adapter.

## Recovery and exit

LINT → BASELINE → LEASE → BUILD → L1 → L2 → MERGE → DEPLOY → L3 →
RECEIPT → HANDOFF → EXIT. Invalid evidence blocks build. All green skips it.
A failed image or live proof goes through ROLLBACK. Independent siblings
continue after a park. Only DELIVERED and ALREADY_LIVE satisfy dependencies.

Reinvoke with the same journal after interruption or a pending effect. The
controller locks the file, verifies the SHA-256 chain and drops only a torn
final line. Each checkpoint is flushed and fsynced. Keys hash the JSON array
of wave, effect and HEAD. The adapter must retain keys across restarts. A
chain cannot detect deliberate replacement of the entire file. Preserve
journals and adapter evidence for audit. Investigate a park before starting a
new campaign. Never delete evidence to force a retry.

## Acceptance criteria

- `test_st1_false_red`, `test_st1_invalid_fields` and
  `test_all_live_predicates_and_mixed_baseline` cover invalid inputs, all
  six waves, selective build and already-live behavior.
- `test_st2_lying_builder`, `test_st2_manifest_and_journal` and
  `test_st2_effect_checks` cover fabricated evidence, manifest constraints,
  independent edge execution, tampering and failed effects.
- `test_st3_kill_replay` and `test_st3_remote_replay` exercise SIGKILL,
  durable effect reconciliation and lease cleanup with a simulated remote.
- `test_st4_context_rot` checks thresholds, resume identity and the cap.
  `test_st5_stall_and_rollback` checks sibling progress and pin restoration.
- `test_mutation_kills_every_guard` disables each named predicate, usage
  gating and effect reconciliation individually. Require three consecutive
  green runs with zero skips before trialing any live adapter. Local tests
  establish controller behavior only.
