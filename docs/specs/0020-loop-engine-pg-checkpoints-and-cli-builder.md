---
id: SPEC-0020
kind: spec
title: loop-engine slice 3a, a PostgreSQL checkpoint store with a per-run advisory lock, and a CLI builder in its own git worktree
status: done
date: 2026-12-03
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #22, commit 948b84e"
done-evidence: "PR #22, commit 948b84e"
supersedes: []
superseded-by:
---

# Spec 0020: loop-engine slice 3a, PostgreSQL checkpoints and a CLI builder

## Context

[Spec 0019](0019-loop-engine-runtime-and-checkpoints.md) gave `services/loop-engine/` a runner that checkpoints every settled step in SQLite, with the same tables written as a PostgreSQL 16 schema `loop` but never used by the engine. Its "Out of scope" left three things for later, and this slice does them: a store that writes schema `loop` itself, a lock so two controllers never run one run at once, and a worker that changes code, not just text. It is still a library and a command line. Nothing is deployed, no host changes, and no test calls a model or pushes to a remote.

### What and why

A run that lives in one SQLite file can be resumed only where that file is. A controller in a cluster restarts in another pod, so its checkpoints must be in a shared database, and once they are, two controllers could pick up the same run: the lock keeps that from double-running a step. A worker that only returns text (spec 0019's OmniRoute worker) cannot be reviewed as a diff; a CLI builder that edits a real checkout gives the judges and the risk diamond the real changed paths and bytes, and the commit it delivers is exactly what they reviewed.

The owner's brief for this slice, on 2026-12-03, asked for the two pieces the council agreed at its second gate: a PostgreSQL `loop` store with a per-run `pg_try_advisory_lock`, and a sandboxed git-worktree CLI builder, both tested offline against a real PostgreSQL 16 and with no live model call; `psycopg[binary]` only at the version hub-mcp already pins, with `validate` still needing no network and no database.

## Approach

### The PostgreSQL store

`PgCheckpointStore(dsn)` (`src/loop_engine/pg_checkpoint.py`, the only module that imports psycopg) is `CheckpointStore` with its rows in `loop.runs`, `loop.steps`, `loop.events` and `loop.steer_inbox`, from [`sql/loop_schema.sql`](../../services/loop-engine/sql/loop_schema.sql) unchanged. It subclasses the SQLite store, keeps its interface and rules, and inherits its pure methods (the recovery frontier, ask and answer); only the statements are its own. It opens one connection in autocommit, wraps multi-row writes (a run and its `created` event, a steer and its event, a steer consumed) in a transaction, and refuses a database where `loop.runs` does not exist: the schema is applied by the database's owner, never by the engine. JSON columns are written as the same canonical JSON the SQLite store writes, so a run gives the same receipt in either store.

**The DSN.** A libpq connection string, from `LOOP_ENGINE_PG_DSN` (or the variable `--pg-dsn-env` names). It may not hold `password`: libpq reads it from the password file `PGPASSFILE` names (or the DSN's `passfile`), and a server across the network is reached with `sslmode=verify-full` and `sslrootcert` in the DSN, as hub-mcp's reader of `facts-db` does. No error, log, `repr`, row or receipt repeats the DSN, the password or the driver's own text: a failed connection, sign-in or TLS handshake is one fixed sentence, a refused statement names only its SQLSTATE, and the driver's exception is never chained.

### One controller per run

`run_graph` calls `store.lock_run(run_id)` before it creates or reads a run, and `store.unlock_run(run_id)` when it returns or raises.

- The PostgreSQL store takes `pg_try_advisory_lock(key)`, a session-level advisory lock, where `key` is the first eight bytes of `sha256(run_id)` read as a signed 64-bit integer. It never waits: when another session holds the key, `RunLockedError` (a `CheckpointError`) is raised at once, before the frontier is read or any step runs, so nothing is written and no step runs twice.
- The lock goes with `unlock_run`, with `close`, or with the session itself: a controller killed outright (a pod's `SIGKILL`) loses its connection, and PostgreSQL frees its locks with it.
- The SQLite store's `lock_run` holds nothing: a SQLite file has one controller.
- `loop-engine run` exits 4 when the run is held.

### The CLI builder

`CliBuilder(repo, base_ref, branch, command)` (`src/loop_engine/cli_builder.py`, standard library only) is a `NodeExecutor` for worker nodes and the run's diff source (`ArtifactSource`) at once.

1. **Refusals first.** `branch` and `base_ref` must be plain names: letters, digits, `.`, `_`, `/` and `-`, starting with a letter or digit (so never an option), with no `..`, `//`, `@{`, trailing `/` or `.`, or `.lock`; `git check-ref-format --branch` checks the branch again. `command` must be a list of arguments, never a shell line. `open()` resolves `base_ref` to a commit (`git rev-parse --verify --end-of-options`) and refuses a branch that already exists.
2. **Its own worktree.** `git worktree add -b <branch> -- <dir> <base commit>` in a new temporary directory.
3. **A step.** The brief (the run's inputs, the node, its round, the failed judges' findings and their `feedback_for_builder`, and steer messages) is written as JSON to a prompt file outside the worktree. The command runs with `shell=False` in the worktree, `{prompt_file}` and `{worktree}` in an argument replaced by those paths, no stdin, a timeout, and its own process group. Its environment is `PATH`, `HOME`, `LANG`, `LC_ALL`, `LC_CTYPE`, `TMPDIR`, `TZ`, `TERM`, `USER` and `LOGNAME` when set, the variables allowlisted by name (`env_allow`), and `LOOP_ENGINE_RUN_ID`, `_NODE`, `_ROUND` and `_PROMPT_FILE`; every other variable, the model key and the checkpoint DSN included, is dropped.
4. **The change.** After the command, every change in the worktree is staged (`git add --all`, so the worktree's `.gitignore` decides what counts) and diffed against the base commit (`git diff --cached --no-ext-diff --no-renames --binary --full-index`). Its paths feed `risk.py`, its bytes go to the judges, and its sha256 is the `reviewed_diff_sha256` a judge's PASS must name.
5. **Fail closed.** A non-zero exit or a missing command is `crash`, a timeout (the whole process group is killed) is `timeout`, and an empty diff is `malformed`: each is a worker that did not finish, so the run stops `FAILED` and a resume tries the worker again. Stdout and stderr keep their last 4,000 characters, redacted with V08's patterns and the value of every allowlisted variable of 4 characters or more (spec 0019's `redact` rule: no credential is shorter, and removing a `1` or an `on` everywhere would garble the output, so a shorter value is passed but not redacted); the builder hands those values to the engine (`redaction_values`), so none reaches a checkpoint or receipt either.
6. **Deliver.** `deliver(receipt)` commits only for a `DELIVERED` receipt whose `receipt_sha256` matches its contents and whose `reviewed_diff_sha256` is the sha256 of the worktree's diff now; otherwise it raises and commits nothing. The commit has the configured author and committer, runs no hook, is not signed, and names both hashes in its message. It never pushes: a `publish` callable, when given, gets the commit to push or open a pull request.
7. **Clean up.** `close()` (or leaving the `with` block, an exception included) removes the worktree and the prompt files, and deletes the branch unless a commit was delivered on it.

The builder is not a security sandbox: it keeps the command's environment, working directory, input and lifetime apart, but the command runs as the controller's user, with its file system and network. A runner Job's container is the boundary the deploying slice adds.

### Command line

```
loop-engine run GRAPH [--db FILE | --pg-dsn-env [VAR]] ...
```

`--pg-dsn-env` checkpoints in PostgreSQL through the DSN in `VAR` (default `LOOP_ENGINE_PG_DSN`) and needs the `pg` extra; with `--db` too, or a variable that is unset or holds a password, it is a usage error (exit 2) that never prints the DSN. Exit 4: another controller holds the run. `--db` and everything else work as in spec 0019. The CLI builder is a library in this slice; the command line does not bind it.

## Components (STD-0006)

`psycopg[binary]==3.3.9` (psycopg and psycopg-binary, LGPL-3.0-only, imported unmodified) is the optional extra `pg`, the same version and hashes as hub-mcp's lock, with `typing-extensions` (Python below 3.13) and `tzdata` (Windows only) as there. `requirements.txt` is the lock's export with that extra (`uv export --no-dev --extra pg`); the dev group carries the same pin so `uv run pytest` reaches PostgreSQL. Nothing else imports psycopg: `validate`, `schema`, `run --dry-run` and `run --db` still need only the standard library, with no network and no database.

## Out of scope

- Deploying anything: the controller, runner Jobs and their containers, the `loop` schema on `facts-db`, its role and grants, the CA file for `verify-full`.
- Binding the CLI builder from the command line, and resuming a builder's run across processes (its worktree is removed on close): a resumed run needs the controller that owns the worktree.
- Pushing and pull requests (the `publish` hook is the caller's), real `claude-code`, `codex` or `gemini` command lines, and their sign-in.
- Ask deadlines, notifying a person, and the facts evidence written from a receipt (slice 3b).

## Acceptance criteria

### Automated

All in `services/loop-engine/`, run by CI's `loop-engine` job ([`ci.yml`](../../.github/workflows/ci.yml)) with `LOOP_ENGINE_REQUIRE_PG=1` against its PostgreSQL 16 service, and by [its runbook](../runbooks/run-and-test-loop-engine.md):

- [ ] Specs 0016 and 0019's 391 tests pass unchanged.
- [ ] A `pr-review-loop` run (a FAIL round, an escalation, a steer, an answer) is written in schema `loop`, with the same receipt as the SQLite store gives: `tests/test_pg_checkpoint.py::test_a_pr_review_loop_run_is_persisted_in_the_loop_schema`; the store's rules (duplicates, steer once, ask and answer, final runs, append-only) hold: `test_the_pg_store_keeps_the_store_rules`; a database without the schema is refused: `test_a_database_without_the_loop_schema_is_refused`.
- [ ] Crash and resume on PostgreSQL: a run that dies mid-panel resumes on a new store and connection, with no settled step run twice and no step index with two `ok` rows, and delivers: `test_a_crash_mid_panel_resumes_on_a_new_connection_without_repeating_a_step`.
- [ ] The lock: its key is the sha256 prefix as a signed bigint (`test_the_lock_key_is_sha256_of_the_run_id_as_a_signed_bigint`); while connection A holds a run, B's resume and a new run under that id raise `RunLockedError` at once and run, read and write nothing; once A closes, B resumes and delivers: `test_a_second_controller_is_refused_while_the_first_holds_the_run`; a SIGKILLed controller process's lock is freed with its session: `test_a_killed_controllers_lock_goes_with_its_session`.
- [ ] The DSN never shows: a DSN with a password is refused without repeating it, a failed sign-in or connection names neither DSN nor password nor password file, and no row, receipt or `repr` holds them: `test_a_dsn_with_a_password_is_refused_without_repeating_it`, `test_a_failed_sign_in_names_neither_the_dsn_nor_the_password`, `test_no_dsn_or_password_reaches_a_row_receipt_or_repr`; the command line runs, resumes and exits 4 on a held run with `--pg-dsn-env`, and its usage errors print no DSN: `test_cli_runs_and_resumes_in_postgres`, `test_cli_pg_usage_errors_never_print_the_dsn`.
- [ ] The builder's full loop, in a real git repository and worktree with a mock builder script and the real gate run in the worktree: round 1 writes a bug, real risk facts on the real paths pick `base_panel`, acceptance FAILs with feedback; round 2 gets that `feedback_for_builder`, fixes it, both judges PASS; `deliver` commits on the branch a diff whose sha256 is the receipt's `reviewed_diff_sha256`, with both hashes in its message, nothing pushed, the worktree removed, and the whole run in PostgreSQL: `tests/test_cli_builder.py::test_two_rounds_fix_on_feedback_and_deliver_a_verified_commit_checkpointed_in_postgres`; a change to `.github/` routes to the three-judge panel: `test_a_change_to_ci_routes_to_the_full_panel_from_the_real_paths`.
- [ ] The builder fails closed: bad branch names and base revisions (option injection, shell metacharacters, `..`) are refused, as are a missing base, an existing branch and a shell line: `test_a_bad_branch_name_is_refused`, `test_a_bad_base_ref_is_refused`, `test_a_missing_base_an_existing_branch_or_a_shell_line_is_refused`; a timeout, a non-zero exit and an empty diff stop the run FAILED with no judge called: `test_a_timeout_is_fail_closed_and_kills_the_builder`, `test_a_failed_or_empty_build_is_fail_closed`; secrets are dropped from the builder's environment and an allowlisted value is never echoed into output, checkpoint or receipt: `test_secrets_are_scrubbed_from_the_builders_environment_and_never_echoed`; a value under 4 characters is passed and left as it is: `test_a_short_allowlisted_value_is_passed_but_not_redacted`; inputs never reach a shell: `test_inputs_are_data_never_shell`; the worktree is removed even when the run raises: `test_the_worktree_is_removed_even_when_the_run_raises`; `deliver` refuses any receipt or change but the one reviewed: `test_deliver_refuses_anything_but_the_reviewed_change`.
- [ ] `validate --validate-only` and `run --dry-run` still need no package, network or database: `tests/test_pg_checkpoint.py::test_validate_and_a_dry_run_need_no_driver` (no site-packages), and CI's last `loop-engine` step runs them in a bare venv in a network namespace with only loopback.

### Manual (what the owner checks)

- [ ] Read one delivered commit's message from the builder test and see the two hashes; compare `git diff BASE COMMIT | sha256sum` with the receipt.

## Not tested

- `[not tested]` No real CLI builder (`claude-code`, `codex`) has run in a worktree; the tests use a scripted one.
- `[not tested]` No server across the network: the tests sign in over a Unix socket or loopback, so `sslmode=verify-full` against `facts-db` has not been tried, nor any role or grant.
- `[not tested]` The builder's process group is killed on timeout; a command that leaves its group (a daemon that calls `setsid`) is not caught.

## Exit path

Removing this slice: delete `src/loop_engine/pg_checkpoint.py`, `src/loop_engine/cli_builder.py`, their tests, the `pg` extra and `--pg-dsn-env`; `lock_run` and `unlock_run` on the SQLite store already do nothing. Checkpoints move back to SQLite by `--db`, and a deployed schema leaves as in spec 0019 (`pg_dump -n loop`, then `DROP SCHEMA loop CASCADE`). Replacing psycopg: any PostgreSQL driver behind the same `CheckpointStore` methods. Replacing the builder: any `NodeExecutor` that also serves `snapshot()`.

## Points to (read when)

- [The service's README](../../services/loop-engine/README.md): read to run a graph on PostgreSQL or bind a CLI builder.
- [Run and test loop-engine](../runbooks/run-and-test-loop-engine.md): read to run the checks CI runs.
- [Spec 0019](0019-loop-engine-runtime-and-checkpoints.md): read for the walk, resume and receipts this slice keeps.

## Decision log

- 2026-12-03: the PostgreSQL store subclasses the SQLite one and replaces only its statements, so the frontier, ask and answer logic is one copy, and a run's receipt is the same in either store (tested).
- 2026-12-03: the lock is `pg_try_advisory_lock`, never the waiting form: a second controller learns at once that the run is taken and does nothing, rather than queueing to run it after the first.
- 2026-12-03: the builder is its own diff source and stages the worktree's changes, so the judges review, and `deliver` commits, the same bytes, checked again by sha256 before the commit.
- 2026-12-03: `psycopg` is an optional extra, not a runtime dependency, so the validator and the SQLite runner stay standard library only.
