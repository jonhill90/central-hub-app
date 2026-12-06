---
id: SPEC-0023
kind: spec
title: loop-engine slice 3c, the CLI builder bound by `loop-engine run`, resumed across processes, and `POST /runs` on `loop-engine serve`
status: done
date: 2026-12-03
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #25, commit 8853173"
done-evidence: "PR #25, commit 8853173"
supersedes: []
superseded-by:
---

# Spec 0023: loop-engine slice 3c, the CLI builder from the command line, cross-process resume, and run dispatch

## Context

[Spec 0020](0020-loop-engine-pg-checkpoints-and-cli-builder.md) made the CLI builder a library and left two things out: binding it from the command line, and resuming a builder's run in another process, since its worktree went with the process. [Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) gave `serve` reads, steer and answer, and left "resuming a run from the API" out. This slice does those three things and still deploys nothing: no host, chart, role or grant changes, and no test calls a model or pushes.

### What and why

A controller restarts: a pod is replaced, a laptop sleeps, a person answers an ask a day later. A builder's run must then go on from its checkpoints in a new process, with the edits round 1 made, and commit exactly the change the judges reviewed. And a person or an agent that can read a run over HTTP should be able to start one there too, without a shell on the controller's machine, but only from graphs someone put in place and only within a fixed number at once.

The owner's brief for this slice, on 2026-12-03, asked for the CLI builder's flags on `loop-engine run`, a resume in a brand-new process that re-attaches to the branch and worktree (or checks the branch out again) without repeating a settled step, and a fail-closed `POST /runs` with `POST /runs/<id>/resume` on `serve`, all with the standard library and the `pg` extra's psycopg only, tested against a real PostgreSQL 16 with a mock builder and no model.

## Approach

### 1. `loop-engine run` with the CLI builder

```
loop-engine run GRAPH (--db FILE | --pg-dsn-env [VAR]) --branch NAME --builder-cmd ARG... [--repo DIR] [--base-ref REV]
                [--builder-env-allow VAR]... [--worktree-root DIR] [--checks FILE] [--run-id ID | --resume ID ...]
```

Any of `--branch`, `--builder-cmd`, `--base-ref`, `--builder-env-allow` or `--worktree-root` makes it a builder run. The builder is the worker executor and the diff source; the judges are the OmniRoute adapter (spec 0019, from `LOOP_ENGINE_OMNIROUTE_*`); `--checks` commands run in the builder's worktree.

- `--repo DIR` (default `.`) is the source repository; `--base-ref REV` (default `HEAD`) and `--branch NAME` are checked as spec 0020 checks them.
- `--builder-cmd` is an argument list: one JSON array of strings, or the flag repeated once per argument. Its program (the first argument) may hold no whitespace or shell character, so a shell line is refused; nothing runs through a shell.
- `--builder-env-allow VAR` (repeatable) passes `VAR` to the builder, its value redacted from every output, checkpoint and receipt (spec 0020). `LOOP_ENGINE_*`, the DSN's variable, `PGPASSFILE` and `PGPASSWORD` are refused: the engine's own settings never reach a builder.
- Refused with `--dry-run`, `--base` or `--changed-file`, and without `--db` or `--pg-dsn-env`. Every refusal is exit 2, before a builder runs.

**Order.** The graph is validated and every node checked for an executor (`preflight`) first; then the store takes the run's lock (exit 4 while another controller holds it), so only one process is ever in the worktree; a new run whose id exists, or a resume of a run that does not, is refused; only then is the worktree opened. When the run is `DELIVERED`, the lock is taken again and `deliver` commits the reviewed change; the line `delivered commit <sha> on branch <name> (not pushed)` is printed (to stderr with `--json`, whose stdout stays the receipt). A `DELIVERED` receipt with nothing committed (the worktree's change is not the reviewed one) exits 1.

### 2. Resume across processes

With `--worktree-root DIR` the worktree is `DIR/loop-builder-<key>/wt`, `<key>` the first 16 hex characters of sha256 of the repository's path and the branch, so any process with the same flags finds it. Without it a builder run behaves as in spec 0020 (a temporary worktree, removed with the branch when the process ends undelivered), and `--resume` of a builder run is refused.

1. **Checkpoint commits.** After a worker step that changed something, the staged change is committed on the branch: `loop-engine: checkpoint, run <id> <node> round <n>`, with a `Loop-Engine-Base: <base commit>` trailer, the configured author, no hook and no signature. The branch then holds every round's edits.
2. **Keep.** A run that ends `PAUSED_ASK` or `FAILED`, or a process that stops on an error or interrupt, keeps the worktree and branch (`close(keep=True)`). A process killed outright leaves them as they are.
3. **Re-attach.** `--resume` opens the builder with `resume=True`: after `git worktree prune`, if the branch is checked out in the run's own worktree, that worktree is used as it is (uncommitted edits included); if it is checked out in any other worktree, the resume is refused; if it is checked out nowhere, it is checked out again (`git worktree add -- <dir> <branch>`) into the run's folder, which must not already exist. The base is the newest `Loop-Engine-Base:` trailer on the branch and must be an ancestor of it; with no trailer the branch must still be at `--base-ref`. A branch that is gone is refused rather than started again, since its checkpoint commits went with it. Anything else is refused, exit 2, and nothing runs. An `ABORTED` run (its branch deleted) resumes to its receipt without opening a worktree.
4. **No step twice.** The runner replays every settled step from the checkpoints (spec 0019) and checks that the worktree's change has the sha256 checkpointed, so the builder is not called again for a settled round, and a worktree that does not hold the reviewed change stops the run `FAILED` rather than reviewing something else.
5. **Deliver once.** `deliver` squashes the branch back onto the base (`git reset --soft <base>`, the index keeping the change) and makes one commit whose diff is the reviewed diff byte for byte, naming `Reviewed-Diff-SHA256`, `Receipt-SHA256` and `Loop-Engine-Base`. A later `deliver` of the same receipt, in any process, finds that commit at the branch's tip, checks its parent and its diff's sha256 again, and returns it instead of committing again. Then the worktree is removed and the branch kept; an `ABORTED` run's branch is deleted.

### 3. `POST /runs` and `POST /runs/<id>/resume` on `serve`

`loop-engine serve ... --graphs-dir DIR [--max-concurrent-runs N]` (default 2, 1 to 64; `--max-concurrent-runs` alone is a usage error, as is a `DIR` that is not a folder) adds two routes, handled by `src/loop_engine/dispatch.py`. Without `--graphs-dir` both answer `403` and start nothing. The bearer-token rule of spec 0021 covers them: off loopback, no token, no route.

| Route | Answer |
|---|---|
| `POST /runs` | Body `{"graph": "<file>.json", "run_id"?: "...", "inputs"?: {"key": "value"}, "dry_run"?: true, "changed_files"?: ["path", ...]}`, nothing else. `graph` is a file name in `DIR`: letters, digits, `.`, `_`, `-`, ending `.json`, no `/` or `..`, and its resolved path must sit directly in `DIR` (a link out is refused). The graph is validated (V01 to V08) and pre-flighted before any row or thread: then the run row is created and `202 {"run_id", "graph_id", "status": "RUNNING"}` with `Location: /runs/<id>`; a thread runs it with its own store, checkpointing every step |
| `POST /runs/<id>/resume` | Body `{}` or `{"dry_run": ...}`. For a `PAUSED_ASK` run whose question is answered, or a `FAILED` run: the graph in `DIR` whose sha256 is the run's runs it again from its frontier, `202` |

Refusals: a bad body, input, run id or graph name, or a path out of `DIR`: `400`; `dry_run: false` with no live executors configured: `403`; an unknown graph or run: `404`; a run id that exists, a run held by another controller (its advisory lock on PostgreSQL), a run going on this server, a run not resumable (final, `RUNNING`, or a question without an answer), or no graph in `DIR` with the run's sha256: `409`; an invalid graph, or one with a node no executor can run: `422` with the problems as `errors`; a bad `changed_files`, or changed files with `dry_run: false`: `422`, before the graph is read; every slot taken: `429`. None of them writes a row or starts a thread. Inputs are at most 32, each name lower-case snake_case and each value a string of at most 4,000 characters with no NUL.

`changed_files` (optional, default `[]`) is a JSON list of at most 200 strings, never a bare string, an object or a list holding anything but strings. Each is a relative path of 1 to 256 printable ASCII characters (`0x20` to `0x7e`), with no backslash, no leading `/` and no `..` segment, so no control character, NUL or non-ASCII byte. The whole body is still at most 16 KiB (`413` beyond it).

Runs started here are **dry runs**: stub executors and a fixed change made of the `changed_files` paths (empty when omitted), no model and no token, as `run --dry-run --changed-file`, so a risk diamond sees those paths: `["hosts/x.yaml"]` takes the audit graph to its `signoff` ask. A resume runs with an empty change, as before; the run's settled steps, the risk diamond's among them, are replayed from its checkpoints. A library caller may pass `Dispatcher(..., live=bindings)`, a function giving the executors and diff source of a live run; the command line does not, so `dry_run: false` is `403` there. **No gap for another controller.** The request takes a slot and the run id on this server, then starts the run's thread and waits for its handoff: the thread opens its own store, takes the run's lock, and only while holding it creates the run row (a start) or checks again that the run resumes (a resume). It answers `202` once the thread holds the run, or the refusal the thread met (`409` for a run that exists, is held, or is no longer resumable), and the thread keeps the lock until the run stops. The thread claims the handoff before it touches the store; a request that has waited 30 seconds for that claim cancels it and answers `503`, and a cancelled handoff is never claimed, so a `503` starts nothing. A new run is handed to `run_graph(..., adopt=True)`, which continues it like a resume but records no `resumed` event. A thread that stops on an error marks its run `FAILED` (resumable); a run left `RUNNING` when the server stops is resumed with `loop-engine run --resume`.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock` and `requirements.txt` are unchanged; `dispatch.py` and the builder's new code use the standard library, and `--pg-dsn-env` the `pg` extra's psycopg 3.3.9 as before.

## Out of scope

- Deploying anything: a controller, its worktree root's volume, the API as a Service.
- Live runs started over HTTP from the command line (the builder needs a branch and repository per run), and a CLI builder bound in `serve`.
- Pushing, pull requests, real `claude-code` or `codex` command lines, cancelling a run, ask deadlines.
- Recording which executors (dry or live) started a run: a resume over HTTP takes `dry_run` from its own body.

## Acceptance criteria

### Automated

All in `services/loop-engine/`, run by CI's `loop-engine` job with `LOOP_ENGINE_REQUIRE_PG=1` against its PostgreSQL 16 service, and by [its runbook](../runbooks/run-and-test-loop-engine.md); the tests in `tests/test_cli_run_and_dispatch.py`:

- [ ] Specs 0016, 0019, 0020 and 0021's 489 tests pass unchanged: `tests/test_schema.py`, `test_validator.py`, `test_cli.py`, `test_termination.py`, `test_risk.py`, `test_providers.py`, `test_runner.py`, `test_checkpoint.py`, `test_loop_schema_pg.py`, `test_pg_checkpoint.py`, `test_cli_builder.py`, `test_migrate_and_facts_emit.py` and `test_api.py`, none of them edited by this slice.
- [ ] `python -m loop_engine run` as a process with `--repo`, `--base-ref`, `--branch`, `--builder-cmd` (JSON), `--builder-env-allow`, `--checks` and `--pg-dsn-env` delivers in PostgreSQL 16 and commits on the branch a diff whose sha256 is the receipt's `reviewed_diff_sha256`; the allowlisted value, the model key and the DSN reach no output, row or builder: `test_cli_run_binds_the_builder_and_delivers_a_verified_commit_in_postgres`.
- [ ] Cross-process resume, ask: process 1 pauses at the ask (exit 3) with a checkpoint commit naming the base; the worktree folder is deleted; process 2 `--resume --answer YES` checks the branch out again and delivers with one build and two judge calls in all, no step index with two settled rows, and the commit's diff matching `reviewed_diff_sha256`; process 3 resumes the delivered run and finds the same commit: `test_cross_process_resume_after_an_ask_checks_the_branch_out_again_and_delivers`.
- [ ] Cross-process resume, kill: process 1 is `SIGKILL`ed while its judges are out; process 2 re-attaches to the live worktree, runs only the judges again and delivers: `test_cross_process_resume_after_a_kill_reattaches_the_live_worktree`.
- [ ] The builder flags fail closed (shell lines, engine variables, resume without `--worktree-root`, a dry run, bad branch or base, an existing branch): `test_builder_flags_fail_closed`; a resume refuses a branch checked out elsewhere and a stray folder, and an `ABORTED` run resumes to its receipt without opening anything: `test_a_resume_refuses_a_branch_held_elsewhere_or_a_stray_folder`; a resume whose branch is gone is refused, never started again from `--base-ref`: `test_a_resume_refuses_a_branch_that_is_gone`; and a base that is not an ancestor or a moved branch with none: `test_a_resumed_builder_trusts_no_base_but_an_ancestor`.
- [ ] `loop-engine serve --graphs-dir` as a process over PostgreSQL 16: `POST /runs` `202`, polled to `DELIVERED` with a receipt matching its sha256; `../evil.json`, absolute and nested paths and a link out `400`; an invalid graph `422` with no row; a duplicate run id `409`; an unknown graph `404`; `dry_run: false` `403`; a paused run's resume `409` until answered, then `202` and `DELIVERED`, then `409`: `test_post_runs_full_lifecycle_on_the_serve_command_over_postgres`.
- [ ] `changed_files` on `POST /runs`: `["hosts/x.yaml"]` takes `high-risk-security-audit-loop.json` to `PAUSED_ASK` at `signoff`, a low-risk path and an omitted field deliver with no ask, and `/etc/passwd`, `../secret`, a backslash, NUL, an empty or 257-character path, a bare string, an object, a non-string item, 201 entries, and changed files with `dry_run: false` are `422` with no row or thread: `test_post_runs_changed_files_drive_the_audit_risk_diamond_and_bad_ones_are_422`; over PostgreSQL 16 the paused run resumes only once answered, then delivers: `test_post_runs_changed_files_pause_resume_and_deliver_over_postgres`; the path rule alone, with its inclusive limits: `test_changed_paths_takes_safe_relative_paths`, `test_changed_paths_refuses_anything_else_with_422`.
- [ ] `429` at the limit with no row or thread, and the slot free again after: `test_the_concurrency_limit_is_429_and_writes_nothing`; validation and pre-flight before any row or thread: `test_validation_comes_before_any_row_or_thread`; `403` without `--graphs-dir`: `test_post_runs_is_off_without_graphs_dir`; `409` on start and resume while another controller holds the run's lock on PostgreSQL: `test_a_locked_run_is_409_on_start_and_resume_over_postgres`; the server already holds the lock when it answers `202`, until the run stops: `test_the_server_holds_the_runs_lock_from_its_202_until_the_run_stops`; a handoff that timed out is never claimed: `test_a_handoff_that_timed_out_is_never_claimed`; bad `serve` settings exit 2: `test_serve_refuses_a_bad_graphs_dir_or_limit`.

### Manual (what the owner checks)

- [ ] Run a builder run with `--worktree-root` to its ask, stop, answer with `--resume` in a new shell, and read the delivered commit's message: three hashes, one commit on the base.

## Not tested

- `[not tested]` A worktree root on a volume shared between machines, and two repositories with the same path on two machines sharing one root.
- `[not tested]` A real CLI builder (`claude-code`, `codex`); the tests use a scripted one, as spec 0020's do.
- `[not tested]` `serve` dispatch behind a TLS proxy or in a cluster; only loopback was served.

## Exit path

Removing this slice: delete `src/loop_engine/dispatch.py`, the builder flags and `_run_with_builder` in `cli.py`, `--graphs-dir` and `--max-concurrent-runs`, the two routes in `api.py`, `adopt` in `runner.py`, `worktree_root`, `resume`, the checkpoint commits and `_delivered_before` in `cli_builder.py`, and `tests/test_cli_run_and_dispatch.py`. Branches with checkpoint commits are ordinary branches; delete them with `git branch -D`. Replacing the dispatcher: any caller of `run_graph` over the same store; replacing the builder's resume: any `NodeExecutor` and `ArtifactSource` that gives the checkpointed change back.

## Points to (read when)

- [loop-engine's README](../../services/loop-engine/README.md): read to run a builder run or start runs over HTTP.
- [Run and test loop-engine](../runbooks/run-and-test-loop-engine.md): read to run the checks CI runs.
- [Spec 0020](0020-loop-engine-pg-checkpoints-and-cli-builder.md): read for the builder, the store and the run lock this slice binds.

## Decision log

- 2026-12-03: a round's edits are kept as checkpoint commits on the branch, not only in the worktree, so a lost worktree folder is not a lost round; `deliver` squashes them, so the delivered commit is still exactly the reviewed diff.
- 2026-12-03: the base comes back from a trailer on the branch, checked to be an ancestor, not from `--base-ref` again, since `HEAD` or `main` may have moved while the run waited.
- 2026-12-03: the run's thread takes the lock and creates (or re-checks) the run under it before the request answers, so a duplicate id or a run taken by another controller is a `409` the caller sees, and no second controller can slip in between the answer and the run; `adopt` keeps the run's events honest (no `resumed`).
- 2026-12-03: `POST /runs` takes a dry run's `changed_files`, so a run started over HTTP can reach a risk diamond's high-risk branch, as `run --changed-file` does; the paths are only a stub change's names, never opened, and the allowlist is strict so nothing that looks like an absolute or parent path is ever stored in a step. A bad value is `422`, the field's own refusal, apart from a malformed body's `400`.
- 2026-12-03: the command line's `serve` dispatches dry runs only; live executors over HTTP are a library hook until a slice gives them a branch and repository per run.
