---
title: hub-mcp hub_orient, a compact read-only boot answer for any front end
status: proposed
date: 2026-12-02
accepted-evidence:
done-evidence:
supersedes: []
superseded-by:
---

# Spec 0017: `hub_orient`, a compact read-only boot answer from hub-mcp

`hub-mcp` gets a seventh tool, `hub_orient()`, which takes no arguments and answers in one call what a new agent session needs before its first real step: which notebook commit it reads and which folders are authoritative or frozen, what the fact graph holds and its newest facts, what c1's Argo CD applications are doing, the working contract, and when to use each tool. It is read-only like every other tool, and it never fails because one backend is off or broken.

## What and why

Every front end (a CLI, a chat client, an agent harness) starts a session knowing nothing about the hub. Today it learns the basics by calling `graph_stats`, `graph_query`, `c1_read` and `notebook_search` one by one, and each front end does it differently or not at all. One fixed, small answer that any front end can make its first call gives every session the same grounded starting point, and costs the front end's context window a known, bounded amount.

## The answer

`hub_orient()` returns one JSON object, the same for the same state (it reads no clock):

| Key | Holds |
|---|---|
| `schema_version` | `"hub-orient/v1"` |
| `mode` | `"read-only"` |
| `notebook` | `configured`, `available`, `head_sha` (12 hexadecimal characters of the commit `HEAD` points to in `HUB_MCP_NOTEBOOK_DIR`, or `null`), `authoritative_roots`, `frozen_roots`, and `searchable_roots` (the folders `notebook_search` and `notebook_read` reach, from `notebook.ALLOWED_SUBTREES`), with a `note` when unavailable |
| `graph` | `configured`, `store` (`postgres`, `sqlite`, `none`, or `both` when both variables are set, which is an error), `stats` (`entities`, `evidence`, `facts`, `active_facts`, `by_kind` (entities per kind, at most 20, largest first), `by_trust_grade`) or `{"available": false, "error": ...}`, and `recent_facts`: at most 8 active facts, most recently recorded first, each `subject_id`, `predicate`, `object_value`, `trust_grade`, `valid_from` |
| `c1` | `configured`, `mode`, then either `available: true`, `total` and `apps` (at most 20, by name: `name`, `sync`, `health`, `revision`), or `available: false` and a `note` |
| `working_contract` | Five rules: FOSS only (STD-0006); tag claims `[measured live]`/`[sourced]`/`[not tested]`; never read or print secrets; WIP = 1; c1 prod is `sandbox: false` |
| `tools` | Each of the seven tools with a one-line "when to use" |
| `trimmed` | Present and `true` only when the budget below removed something |

### Where each part comes from

- **The notebook's HEAD** is read from git's own files in pure Python, with no process started: `.git/HEAD` (or the `gitdir:` file of a worktree or submodule, then its `commondir`), then the loose ref file, then `packed-refs`. A ref must look like `refs/...` with no `..` part, each file read is capped (4 KiB, `packed-refs` 4 MiB), and only a SHA that matches 40 or 64 hexadecimal characters is returned, so no file's text can leave.
- **The graph** is one new read, `graph.overview(recent)`, on one connection to the same store `graph_stats` reads (SQLite opened read-only, or PostgreSQL through `graph_pg.py` in its `BEGIN READ ONLY` transaction): the `graph_stats` counts, then two more fixed statements with every value bound: entities per kind, and the newest facts with `superseded_at IS NULL`, joined to their evidence (G4) and in one of the four grades (G5), ordered by `recorded_at` descending then `fact_id`. In PostgreSQL each text comparison and sort uses `COLLATE "C"`, so both stores give the same answer. `subject_id`, `predicate` and `object_value` are cut to 120 characters, ending in `…`.
- **c1**: in mode `incluster`, the same in-cluster `get` on `applications` that `c1_read` makes; the summary is `c1._summarize`'s (status only, never the spec, so an Application's sources stay unread), plus `status.sync.revision` cut to 12 characters when it is a hexadecimal SHA. In mode `jumpbox`, `c1_read("get", "applications", "all")` through the wrapper, with kubectl's table parsed for name, sync and health; the table shows no revision, so `revision` is `null`. Mode `disabled`, an unknown mode (shown as `unknown`, never the value), or `jumpbox` without its three variables: `configured: false`.

### Fail closed, per part

Each part is gathered on its own. An unset variable, a missing directory, an unreachable or refusing database, a failed API or SSH read, or any unexpected exception becomes that part's `available: false` with a reason; the call still answers. No reason names a path, DSN, host, user, password or the driver's or the wrapper's text: the graph's reasons are `graph.py`'s and `graph_pg.py`'s fixed messages (and are replaced if one ever holds either variable's value), any other exception is reduced to its type name, and the jumpbox wrapper's stderr is never passed on.

### The size budget

The answer is never more than 6,000 bytes, measured two ways: as compact JSON (`json.dumps(payload, separators=(",", ":"))` in UTF-8), and as the text the MCP SDK sends the client, which is the same object indented by 2 (`pydantic_core.to_json(..., indent=2)`), about 40% larger. `orient.py` bounds the second, `rendered_size`, which is never smaller than the first. Over the budget, it drops `recent_facts` from the oldest end, then `c1.apps` from the end, then `by_kind` from the smallest, and sets `trimmed: true`; if the fixed parts alone were ever too big, it cuts each backend part to its availability. On 2026-12-02, with 40 facts and 15 applications the answer was 3,996 bytes compact and 5,803 as sent, untrimmed; with 100 facts of 5,000 characters and 50 applications it kept 4 facts and 20 applications, 4,126 bytes compact and 5,939 as sent `[measured locally]`.

## Seam and read-only

- `orient.py` reads only through `graph.py` (which alone picks the store; `graph_pg.py` stays the only module that imports psycopg), `c1.py` and `notebook.py`'s settings, plus git's files in the notebook checkout. It writes nothing and starts no process.
- No new runtime dependency: the standard library and the modules already here.

## Acceptance criteria

### Automated

All in `services/mcp/`, run by CI's `hub-mcp` job ([`ci.yml`](../../.github/workflows/ci.yml)) and by [its runbook](../runbooks/run-and-test-mcp.md):

- [ ] With a notebook checkout, a SQLite graph and in-cluster c1, the answer has every key above with the right values, newest facts first without the superseded or evidence-less facts, long values cut to 120 characters, and no Application spec text: `tests/test_orient.py::test_happy_path_sqlite_notebook_and_incluster_c1`; the same twice is the same bytes: `test_answer_is_deterministic`.
- [ ] The jumpbox table is parsed and the wrapper's stderr never appears: `test_jumpbox_table_is_parsed_and_stderr_never_passed_on`.
- [ ] HEAD is read from loose and packed refs, detached heads and worktrees, and refuses a ref with `..`, an absolute ref, junk, a non-SHA ref file and an oversized HEAD, starting no process: `test_head_sha` (9 cases), `test_head_sha_of_a_worktree_follows_gitdir_and_commondir`, `test_head_sha_without_git_or_with_an_oversized_head`, `test_head_sha_starts_no_process`.
- [ ] Each part failing still gives a whole answer within the budget, naming no path, DSN, host, user or password: `test_nothing_configured`, `test_missing_notebook_dir_names_no_path`, `test_graph_path_that_is_a_directory_names_no_path`, `test_both_graph_variables_set`, `test_broken_postgres_leaks_no_dsn_host_user_or_password` (at connect and at query), `test_unexpected_graph_error_is_reduced_to_its_type`, `test_a_value_error_naming_the_dsn_is_replaced`, `test_c1_failing_is_a_note` (HTTP error and exception), `test_c1_not_configured_modes`.
- [ ] 100 facts of 5,000 characters, 60 entity kinds and 50 applications stay within 6,000 bytes, compact and as sent through the MCP server: `test_oversized_data_is_trimmed_within_budget`; facts go before applications: `test_trimming_drops_facts_before_apps`; the bound holds even when the fixed parts are too big: `test_budget_holds_even_when_the_fixed_parts_are_too_big`.
- [ ] The server lists `hub_orient` with no arguments among seven tools, and its answer through the server equals `orient.orient()`: `test_server_registers_hub_orient_with_no_arguments`; the stdio and HTTP tool lists include it: `tests/test_hub_mcp.py::test_mcp_stdio_initialize_list_call`, `tests/test_http_auth.py`.
- [ ] `graph.overview` counts kinds and returns the newest active facts with evidence, and refuses a bad count: `tests/test_graph_read.py::test_overview_counts_kinds_and_newest_active_facts`, `test_overview_refuses_a_bad_count`; on PostgreSQL it is the schema check and three fixed statements in one read-only transaction: `tests/test_graph_pg.py::test_overview_is_three_fixed_statements_in_one_read_only_transaction`.
- [ ] On a PostgreSQL 16 server the overview equals SQLite's for the same rows, and `hub_orient` through the server reads it: `tests/test_graph_pg.py::test_pg_overview_equals_sqlite` (5 counts), `test_pg_hub_orient_through_the_mcp_server`. CI sets `HUB_MCP_REQUIRE_PG=1`, so these fail rather than skip there.

### Manual (what the owner checks)

- [ ] From a front end connected to hub-mcp, call `hub_orient` first and see the notebook's commit, the graph's counts and newest facts, and c1's applications.

## Not tested

- `[not tested]` A live c1 cluster: the in-cluster and jumpbox reads are tested against stubbed answers only. In those modes a slow API server or jumpbox can hold the call for up to `c1.py`'s and `remote.py`'s 30-second timeouts.
- `[not tested]` A notebook checkout using git's `reftable` format or a symbolic ref chain longer than one step; `head_sha` answers `null` for those.
- `[not tested]` The budget counts bytes, not a model's tokens; 6,000 bytes of JSON is a few thousand tokens for common tokenizers.

## Exit path

`hub_orient` is one module and one tool over the existing readers. Removing it: delete `orient.py`, its tool in `server.py`, `graph.overview` with its two statements in `graph.py` and `graph_pg.py`, and their tests; no other tool changes. A front end that stops calling it loses nothing the other six tools cannot give.

## Points to (read when)

- [hub-mcp's README](../../services/mcp/README.md): read for every tool and setting.
- [Run and test hub-mcp](../runbooks/run-and-test-mcp.md): read to run the checks CI runs.

## Decision log

- 2026-12-02: the budget bounds the indented text the MCP SDK sends, not only compact JSON, because the indented form is what reaches a front end's context and was measured about 40% larger.
- 2026-12-02: `searchable_roots` is added next to the brief's `authoritative_roots`, because `02-projects/` is authoritative but not reachable by `notebook_search`, and a front end should not be told it can search there.
- 2026-12-02: an Application's revision is read in `orient.py`, not added to `c1._summarize`, so `c1_read`'s answers do not change.
- 2026-12-02: the newest facts are a new fixed statement ordered by `recorded_at`, not `graph_query` re-sorted, because `graph_query` orders by trust grade first and would miss newer facts beyond its limit.
