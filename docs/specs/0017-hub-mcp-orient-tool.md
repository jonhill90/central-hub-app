---
id: SPEC-0017
kind: spec
title: hub-mcp hub_orient, a compact read-only boot answer for any front end
status: done
date: 2026-12-02
created: 2026-12-02
updated: 2026-12-06
accepted-evidence: "PR #17, commit 1bc83bc"
done-evidence: "PR #17, commit 1bc83bc"
supersedes: []
superseded-by:
---

# Spec 0017: `hub_orient`, a compact read-only boot answer from hub-mcp

## Context

`hub-mcp` gets a seventh tool, `hub_orient()`, which takes no arguments and answers in one call what a new agent session needs before its first real step: which notebook commit it reads and which folders are authoritative or frozen, what the fact graph holds and its newest facts, what c1's Argo CD applications are doing, the working contract, and when to use each tool. It is read-only like every other tool, and it never fails because one backend is off or broken.

### What and why

Every front end (a CLI, a chat client, an agent harness) starts a session knowing nothing about the hub. Today it learns the basics by calling `graph_stats`, `graph_query`, `c1_read` and `notebook_search` one by one, and each front end does it differently or not at all. One fixed, small answer that any front end can make its first call gives every session the same grounded starting point, and costs the front end's context window a known, bounded amount.

## Approach

### The answer

`hub_orient()` returns one JSON object, the same for the same state (it reads no clock):

| Key | Holds |
|---|---|
| `schema_version` | `"hub-orient/v1"` |
| `mode` | `"read-only"`, or `"read+loop-control"` when `HUB_MCP_LOOP_API_URL` turns on the loop control tools ([spec 0024](0024-hub-mcp-loop-control-tools.md)) |
| `notebook` | `configured`, `available`, `head_sha` (12 hexadecimal characters of the commit `HEAD` points to in `HUB_MCP_NOTEBOOK_DIR`, or `null`), `authoritative_roots`, `frozen_roots`, and `searchable_roots` (the folders `notebook_search` and `notebook_read` reach, from `notebook.ALLOWED_SUBTREES`, the same folders as `authoritative_roots`), with a `reason` when unavailable |
| `graph` | `configured`, `store` (`postgres`, `sqlite`, `none`, or `both` when both variables are set, which is an error), `stats` (`entities`, `evidence`, `facts`, `active_facts`, `by_kind` (entities per kind, at most 20, largest first), `by_trust_grade`) or `{"available": false, "reason": ...}`, and `recent_facts`: at most 8 active facts spread over subjects (each subject's newest fact, newest subject first, before any subject's second newest), each `subject_id`, `predicate`, `object_value`, `trust_grade`, `valid_from` |
| `c1` | `configured`, `mode`, then either `available: true` and a summary of every application: `total`, `synced` (sync `Synced`), `healthy` (health `Healthy`), `attention_total` and `attention` (each application not `Synced` or not `Healthy`, at most 20, by name: `name`, `sync`, `health`, `revision`), `core` (the hub's own, `central-hub-app`, `facts-db` and `hub-mcp`, when present, whatever their state, the same four keys) and `apps` (every name, at most 60, by name); or `available: false` and a `reason` |
| `working_contract` | Five rules: FOSS only (STD-0006); tag claims `[measured live]`/`[sourced]`/`[not tested]`; never read or print secrets; WIP = 1; c1 prod is `sandbox: false` |
| `tools` | Each of the seven tools with a one-line "when to use" (nine since [spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) added `loop_runs` and `loop_run_detail`; the four loop control tools of [spec 0024](0024-hub-mcp-loop-control-tools.md) are listed only in mode `read+loop-control`) |
| `trimmed` | Present and `true` only when the budget below removed something |

#### Where each part comes from

- **The notebook's HEAD** is read from git's own files in pure Python, with no process started: `.git/HEAD` (or the `gitdir:` file of a worktree or submodule, then its `commondir`), then the loose ref file, then `packed-refs`. A ref must look like `refs/...` with no `..` part, each file read is capped (4 KiB, `packed-refs` 4 MiB), and only a SHA that matches 40 or 64 hexadecimal characters is returned, so no file's text can leave.
- **The graph** is one new read, `graph.overview(recent)`, on one connection to the same store `graph_stats` reads (SQLite opened read-only, or PostgreSQL through `graph_pg.py` in its `BEGIN READ ONLY` transaction): the `graph_stats` counts, then two more fixed statements with every value bound: entities per kind, and the newest facts with `superseded_at IS NULL`, joined to their evidence (G4) and in one of the four grades (G5), numbered within each subject by `recorded_at` descending then `fact_id` (`ROW_NUMBER() OVER (PARTITION BY subject_id ...)`), and ordered by that number, then `recorded_at` descending, then `fact_id`, so one subject with many new facts takes one slot per round. In PostgreSQL each text comparison and sort uses `COLLATE "C"`, so both stores give the same answer. `subject_id`, `predicate` and `object_value` are cut to 120 characters, ending in `…`.
- **c1**: in mode `incluster`, the same in-cluster `get` on `applications` that `c1_read` makes; the summary is `c1._summarize`'s (status only, never the spec, so an Application's sources stay unread), plus `status.sync.revision` cut to 12 characters when it is a hexadecimal SHA. In mode `jumpbox` c1 is not read at all, because that read runs `ssh` as a process: the part is `available: false` with reason `jumpbox_mode_skipped`, and `configured` says whether the three jumpbox variables are set (`c1_read` itself still serves that mode). Mode `disabled` or an unknown mode (shown as `unknown`, never the value): `configured: false`, reason `not_configured`.

#### Fail closed, per part

Each part is gathered on its own. An unset variable, a missing directory, an unreachable or refusing database, a failed API or SSH read, or any unexpected exception becomes that part's `available: false` with a `reason`; the call still answers. A reason is one of a fixed set of codes (`orient.REASONS`), chosen from which part failed and the settings, never from an exception: `not_configured`, `notebook_unavailable`, `graph_misconfigured` (both graph variables set), `graph_unavailable` (a missing file, a bad schema, an unreachable or refusing database, any exception), `c1_unavailable`, `jumpbox_mode_skipped` and `cut_to_budget`. No exception's message or type, and so no path, DSN, host, user, password or driver text, ever reaches the answer, even though `graph.py` passes SQLite's message on in its own errors.

#### The size budget

The answer is never more than 6,000 bytes, measured two ways: as compact JSON (`json.dumps(payload, separators=(",", ":"))` in UTF-8), and as the text the MCP SDK sends the client, which is the same object indented by 2 (`pydantic_core.to_json(..., indent=2)`), about 40% larger. `orient.py` bounds the second, `rendered_size`, which is never smaller than the first. Over the budget, it drops `c1.apps` (names) from the end, then `recent_facts` from the end, then `by_kind` from the smallest, then `c1.attention` from the end, and sets `trimmed: true`; c1's counts and `core` are never dropped this way; if the fixed parts alone were ever too big, it cuts each backend part to its availability, and if that still does not fit, it answers a minimal object (the version, the mode, `trimmed`, and each part `available: false` with reason `cut_to_budget`). Before answering, it checks both measures against the budget, and raises rather than answer over it. On 2026-12-02, with 40 facts and 15 applications the answer was 3,996 bytes compact and 5,803 as sent, untrimmed; with 100 facts of 5,000 characters and 50 applications it kept 4 facts and 20 applications, 4,126 bytes compact and 5,939 as sent `[measured locally]`. On 2026-12-03, with the c1 summary, 27 applications (4 needing attention, the 3 core ones) and 12 subjects' facts: with short facts (`status`, `merged, CI green`) the answer kept all 8 facts and 27 names, untrimmed, 4,060 bytes compact and 5,624 as sent; with facts of about 100 characters it kept all 8 facts and 10 names, 4,545 compact and 5,994 as sent `[measured locally]`.

### Seam and read-only

- `orient.py` reads only through `graph.py` (which alone picks the store; `graph_pg.py` stays the only module that imports psycopg), `c1.py`'s in-cluster HTTPS read and `notebook.py`'s settings, plus git's files in the notebook checkout. It writes nothing and starts no process, in any c1 mode.
- No new runtime dependency: the standard library and the modules already here.

## Acceptance criteria

### Automated

All in `services/mcp/`, run by CI's `hub-mcp` job ([`ci.yml`](../../.github/workflows/ci.yml)) and by [its runbook](../runbooks/run-and-test-mcp.md):

- [ ] With a notebook checkout, a SQLite graph and in-cluster c1, the answer has every key above with the right values, newest facts first without the superseded or evidence-less facts, long values cut to 120 characters, and no Application spec text: `tests/test_orient.py::test_happy_path_sqlite_notebook_and_incluster_c1`; the same twice is the same bytes: `test_answer_is_deterministic`.
- [ ] In jumpbox mode, configured or not, c1 is skipped with `jumpbox_mode_skipped` and no process is started (`subprocess.run` and `Popen` refuse, and the jumpbox readers are never called): `test_jumpbox_mode_is_skipped_and_starts_no_process` (2 cases).
- [ ] HEAD is read from loose and packed refs, detached heads and worktrees, and refuses a ref with `..`, an absolute ref, junk, a non-SHA ref file and an oversized HEAD, starting no process: `test_head_sha` (9 cases), `test_head_sha_of_a_worktree_follows_gitdir_and_commondir`, `test_head_sha_without_git_or_with_an_oversized_head`, `test_head_sha_starts_no_process`.
- [ ] Each part failing still gives a whole answer within the budget, naming no path, DSN, host, user or password: `test_nothing_configured`, `test_missing_notebook_dir_names_no_path`, `test_graph_path_that_is_a_directory_names_no_path`, `test_both_graph_variables_set`, `test_broken_postgres_leaks_no_dsn_host_user_or_password` (at connect and at query), `test_unexpected_graph_error_text_never_appears` (3 exception types), `test_c1_failing_is_a_note` (HTTP error and exception), `test_c1_not_configured_modes`; every reason is one of `orient.REASONS` (checked in each of these). A SQLite error whose text holds a password, a table name and a path, which `graph.py` itself passes on, leaves none of it in the answer or the server's text: `test_sqlite_driver_error_text_never_appears`.
- [ ] c1's summary counts every application, lists each one needing attention and the core ones in full, and names them all: `test_c1_summary_covers_every_application` (27 applications), `test_c1_summary_counts_apps_beyond_the_list_caps`; 27 applications and 8 facts from 8 subjects fit, untrimmed with short facts and dropping only names with long ones: `test_27_apps_and_8_facts_from_8_subjects` (2 cases).
- [ ] 100 facts of 5,000 characters, 60 entity kinds and 50 applications stay within 6,000 bytes, compact and as sent through the MCP server: `test_oversized_data_is_trimmed_within_budget`; application names go before facts: `test_trimming_drops_app_names_before_facts`; c1's counts and core applications stay: `test_trimming_keeps_c1_counts_and_core`; the bound holds even when the fixed parts are too big: `test_budget_holds_even_when_the_fixed_parts_are_too_big`; with fixed parts of 9,000 non-ASCII characters and budgets of 6,000, 900 and 400 bytes, both the compact and the indented UTF-8 sizes stay within the budget: `test_final_answer_fits_both_measures_whatever_the_budget`; a budget no answer fits raises instead: `test_fit_refuses_rather_than_answer_over_budget`.
- [ ] `searchable_roots` equal `authoritative_roots` and include no frozen folder: `tests/test_hub_mcp.py::test_searchable_subtrees_equal_hub_orients_authoritative_roots`.
- [ ] The server lists `hub_orient` with no arguments among seven tools (nine since spec 0021, thirteen since spec 0024, which the same tests now count), and its answer through the server equals `orient.orient()`: `test_server_registers_hub_orient_with_no_arguments`; the stdio and HTTP tool lists include it: `tests/test_hub_mcp.py::test_mcp_stdio_initialize_list_call`, `tests/test_http_auth.py`.
- [ ] `graph.overview` counts kinds and returns the newest active facts with evidence, and refuses a bad count: `tests/test_graph_read.py::test_overview_counts_kinds_and_newest_active_facts`, `test_overview_refuses_a_bad_count`; one subject with many newer facts takes one slot per round: `test_overview_spreads_recent_facts_over_subjects`; on PostgreSQL it is the schema check and three fixed statements in one read-only transaction: `tests/test_graph_pg.py::test_overview_is_three_fixed_statements_in_one_read_only_transaction`.
- [ ] On a PostgreSQL 16 server the overview equals SQLite's for the same rows, also when one subject has many newer facts, and `hub_orient` through the server reads it: `tests/test_graph_pg.py::test_pg_overview_equals_sqlite` (5 counts), `test_pg_spread_recent_facts_equal_sqlite` (6 counts), `test_pg_hub_orient_through_the_mcp_server`. CI sets `HUB_MCP_REQUIRE_PG=1`, so these fail rather than skip there.

### Manual (what the owner checks)

- [ ] From a front end connected to hub-mcp, call `hub_orient` first and see the notebook's commit, the graph's counts and newest facts, and c1's applications.

## Not tested

- `[not tested]` A live c1 cluster: the in-cluster read is tested against stubbed answers only. A slow API server can hold the call for up to `c1.py`'s 30-second timeout.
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
- 2026-12-03: `02-projects/` is now in `notebook.ALLOWED_SUBTREES`, so `searchable_roots` equals `authoritative_roots`, and a test keeps them equal; a session was told project notes were authoritative and then could not search them (live finding).
- 2026-12-03: `recent_facts` are spread over subjects, because 8 facts recorded together from one note filled every slot and hid every other subject (live finding).
- 2026-12-03: c1 is a summary of every application (counts, those needing attention, the core ones, every name) in place of the first 20 applications by name, because 27 applications cut 7 silently, whatever their state (live finding). `apps` holds names only, as the details that matter are in `attention` and `core`, and names are dropped before facts to fit; the spec is still proposed, so `schema_version` stays `hub-orient/v1`.
- 2026-12-02: an Application's revision is read in `orient.py`, not added to `c1._summarize`, so `c1_read`'s answers do not change.
- 2026-12-02: c1 is read only in `incluster` mode, and `jumpbox` mode is skipped, so `hub_orient` never starts a process (review finding); a front end on a jumpbox deploy calls `c1_read` for applications.
- 2026-12-02: reasons are fixed codes, not the readers' messages, because `graph.py` puts SQLite's message in its errors and a boot answer has no need for detail (review finding).
- 2026-12-02: the newest facts are a new fixed statement ordered by `recorded_at`, not `graph_query` re-sorted, because `graph_query` orders by trust grade first and would miss newer facts beyond its limit.
