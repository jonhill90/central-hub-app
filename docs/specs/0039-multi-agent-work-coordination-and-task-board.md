---
id: SPEC-0039
kind: spec
title: A shared task board for agents, loop.work_tasks with an append-only loop.work_events, loop-engine's /workbench/tasks/*, hub-mcp's work_* tools and the web app's live /work board
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #45, commit be7a2c5"
done-evidence: "PR #45, commit be7a2c5"
supersedes: []
superseded-by:
---

# Spec 0039: the shared task board

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). The task board's routes ship in c1's loop-engine with no switch; no use of the board on c1 is recorded here. Manual checks below: 0 of 2 ticked.

## Context

`/work` shows the notebook's work graph (spec 0012): a read of thread files that no agent can change. The agents that build this lab (a Claude Code builder, Codex, the loop-engine workers, the owner) have no shared queue to pick work from, so two of them can start the same task, and a handoff is a message that may be lost. Spec 0035 gave loop-engine a mutable, versioned store for the workbench, and spec 0024 gave hub-mcp admin-only tools that call loop-engine; neither holds work.

### What and why

On 2026-12-05 the owner asked for one live task and handoff board, wired end to end, with no new dependency (Python's standard library and psycopg; React 19, TypeScript and `lucide-react`) and the three services kept apart (AGENTS.md rule 9):

- **facts-db, schema `loop`:** `loop.work_tasks`, a task's state, changed in place with a `version` for optimistic concurrency; and `loop.work_events`, the append-only log of what happened to each task (created, claimed, released, handed off, status changed, commented, run linked), guarded like `loop.events`;
- **loop-engine** answers `/workbench/tasks/*`: a list with filters, one task with its events, a new task, a change at the version read, and an atomic claim, a release, a handoff and a comment;
- **hub-mcp** gives every agent front end the same board: `work_list` and `work_get` read schema loop directly, and `work_create`, `work_claim`, `work_update`, `work_handoff`, `work_release` and `work_comment` call loop-engine, admins only;
- **the web app** turns `/work` into a live board: Kanban and table views, filters, a New Task drawer and a task inspector with its checklist, claim, handoff and history.

## Approach

### 1. The tables (`services/loop-engine/sql/loop_schema.sql`)

Added with `CREATE TABLE IF NOT EXISTS`, so a database made by an older file gains them and keeps every row; nothing is dropped.

- **`loop.work_tasks`:** `id` (`^[a-z0-9][a-z0-9._-]{0,79}$`), `title` (1 to 200), `description` (markdown, at most 16,000), `status` (`backlog`, `ready` (default), `in_progress`, `review`, `blocked`, `done`, `cancelled`), `priority` (`p0` to `p3`, default `p1`), `assignee_agent_id`, `created_by` (default `owner`), `claimed_by` and `claimed_at` (both or neither), `parent_task_id`, `run_id` (a `loop.runs` id, not a foreign key, so a run kept in a SQLite file can be named), `repo`, `spec_ref`, `labels` (a JSON list of at most 20), `acceptance` (a JSON list of at most 30 `{"text", "done"}`), `version` (from 1), `created_at`, `updated_at`. Agents are loose text checked as a slug (`^[a-z0-9][a-z0-9._-]{0,63}$`), not a foreign key, so a catalog agent or an outside harness can hold a task as a workbench agent can. Indexes on `(status, priority, updated_at DESC)`, `assignee_agent_id` and `run_id`.
- **`loop.work_events`:** `seq` (an identity), `task_id` (`REFERENCES loop.work_tasks ON DELETE RESTRICT`), `kind` (the eight above), `actor`, `from_agent`, `to_agent`, `body` (at most 8,000), `meta` (a JSON object), `created_at`; indexed on `(task_id, seq)`. `loop.refuse_change()` refuses every `UPDATE`, `DELETE` and `TRUNCATE`, so a task with events cannot be deleted either: it is closed as `done` or `cancelled`.
- **Least privilege:** where facts-db's roles exist, the file grants `facts_reader` `SELECT` on both tables, and `facts_loader` `SELECT, INSERT, UPDATE` on tasks (no `DELETE`) and `SELECT, INSERT` on events. It still creates no role, and `USAGE` on schema `loop` stays the platform's to grant. hub-mcp's copy in `services/mcp/tests/loop_schema.sql` is the same file.

### 2. The store (`services/loop-engine/src/loop_engine/work_store.py`, `pg_checkpoint.py`)

`WorkStore` holds the checks and rules once; `SqliteWorkStore` keeps the same tables in serve's `--db` file, and `PgWorkStore` (the only psycopg import stays in `pg_checkpoint.py`) in schema `loop`. Every change is one transaction: the task is read (`FOR UPDATE` on PostgreSQL, `BEGIN IMMEDIATE` on SQLite), checked against `expected_version`, written with `WHERE id = ? AND version = ?` and `version = version + 1`, and its events appended in the same transaction.

- **Create:** `title` required, the rest defaulted; the id, when not given, is the title as a slug and a short random tail. A new task is not `done` or `cancelled`; `parent_task_id` names a task that exists. One `created` event.
- **Update (PATCH):** `expected_version` required; only the fields named change. A status change is a `status_changed` event (`meta` from and to), a new `run_id` a `run_linked` one, and any other change one `updated` event naming the fields, never their values. Moving to `done` or `cancelled` clears the hold. Nothing changed is no event and no new version.
- **Claim:** `actor` becomes the holder and the assignee; a `backlog` or `ready` task moves to `in_progress`. Held by the same actor: nothing changes. Held by another: refused (409) unless `force` with a `force_reason` (1 to 500 characters), which the `claimed` event keeps with the holder it displaced. A `done` or `cancelled` task is not claimed.
- **Release:** by the holder, or another with `force` and a `force_reason`; `in_progress` goes back to `ready`; an optional note.
- **Handoff:** `to_agent` (another agent than the actor) and a note (1 to 8,000) are required. The assignee becomes `to_agent`, the hold is cleared so the new agent claims it when it starts, and the status is the one named (any but `done` and `cancelled`), or `ready` for a task that was in progress. A task held by someone else, or closed, is not handed off. The `handoff` event keeps `from_agent`, `to_agent`, the note and the statuses.
- **Comment:** one `comment` event; the task row is not changed.
- **Text:** no control character (tab and line breaks only where text is multiline), and nothing that looks like a credential (a key's prefix such as `sk-` or `ghp_`, `Bearer ` and a token, a private key block): a task names where a secret is kept, never the secret. A commit SHA, a long hex run, is allowed. No refusal repeats the value it refuses, nor an unknown field's name.

A task's `status` (`TASK_STATUSES` in `work_store.py`), drawn 2026-12-06 (spec 0061):

```mermaid
stateDiagram-v2
    [*] --> ready: create, the default
    [*] --> backlog: create
    backlog --> in_progress: claim
    ready --> in_progress: claim
    in_progress --> ready: release, or hand off
    in_progress --> review: PATCH status
    in_progress --> blocked: PATCH status
    blocked --> ready: PATCH status
    review --> done: PATCH status
    review --> in_progress: PATCH status
    in_progress --> cancelled: PATCH status
    done --> ready: PATCH, reopened
    cancelled --> ready: PATCH, reopened
    done --> [*]
    cancelled --> [*]
```

*In words:* a new task is open (`ready` unless named), a claim moves `backlog` or `ready` to `in_progress`, a release or handoff moves `in_progress` back to `ready` (a handoff may name another open status), and `PATCH` at the version read may set any status, so the arrows marked PATCH are the usual ones, not the only ones; `done` and `cancelled` clear the hold and refuse a claim or handoff until a `PATCH` reopens the task.

### 3. `serve`'s routes (`api.py`, `cli.py`)

Behind serve's bearer token, on the same database as the checkpoints (`--db` or `--pg-dsn-env`), opened per request; `migrate` adds the tables.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/tasks?status&assignee&priority&repo&label&limit` | | `{"tasks", "count", "total", "limit", "counts_by_status"}`: p0 first, then the last changed first; `limit` 1 to 500 (200); `counts_by_status` counts the whole board |
| `POST /workbench/tasks` | the fields, `actor` | `201` `{"task", "events"}` |
| `GET /workbench/tasks/<id>` | | `{"task", "events", "events_total"}`, its newest 200 events in order |
| `PATCH /workbench/tasks/<id>` | `expected_version`, the fields to change, `actor` | `{"task", "events"}` |
| `POST /workbench/tasks/<id>/claim` | `actor`, `expected_version`?, `force`?, `force_reason`? | `{"task", "events"}` |
| `POST /workbench/tasks/<id>/release` | `actor`, `expected_version`?, `note`?, `force`?, `force_reason`? | `{"task", "events"}` |
| `POST /workbench/tasks/<id>/handoff` | `actor`, `to_agent`, `note`, `status`?, `expected_version`? | `{"task", "events"}` |
| `POST /workbench/tasks/<id>/comment` | `actor`, `body` | `201` `{"task", "events"}` |

A refusal is `400` (the field, never its value), `404` (no such task), `409` (the version read is old, or another agent holds it) or `503` (the store, a fixed sentence; `the task board is off` without a store). The access log shows `/workbench/tasks/*/claim` and the like: the route's own names only, never an id or a query.

### 4. hub-mcp (`services/mcp/src/hub_mcp/work.py`, `server.py`)

- **`work_list`** (`status`, `assignee`, `priority`, `repo`, `label`, `limit` 1 to 200) and **`work_get`** (`task_id`, its newest 100 events) read `work_tasks` and `work_events` straight from schema loop in `HUB_MCP_GRAPH_DSN` (or the SQLite file in `HUB_MCP_LOOP_DB`), through `loops.py`'s read-only connections, now told which tables to look for; `{"available": false, "reason"}` when the board is not there (`loop_schema_unavailable`), not readable or missing a task (`task_not_found`). Any caller hub-mcp admits may read.
- **`work_create`, `work_claim`, `work_update`, `work_handoff`, `work_release`, `work_comment`** are each one call to serve's routes above through `loop_control.py` (now able to send `PATCH`), so they are off until `HUB_MCP_LOOP_API_URL` is set, need a group in `HUB_MCP_ADMIN_GROUPS` over HTTP with sign-in, check each argument's shape before any call (`ValueError`) and get loop-engine's answer back redacted; a 409 is `conflict`. hub-mcp never writes the database itself.
- hub-mcp now lists 22 tools; `hub_orient` names the two reads always and the six changes in mode `read+loop-control`.

### 5. The web app (`services/web/`)

- **`/api/v1/workbench/tasks`** (`GET`, `POST`), **`/{taskId}`** (`GET`, `PATCH`) and **`/{taskId}/claim`, `/release`, `/handoff`, `/comment`** (`POST`), in `src/lib/work-board.ts` under the workbench's rules (spec 0035): off with no call while `LOOP_ENGINE_API_URL` is unset; a change from the app's own pages (`X-Central-Hub-Action: 1`, same origin) by a session in `LOOP_ENGINE_ADMIN_GROUPS`; reads for any signed-in person; the query and body checked as loop-engine checks them; the answer kept to the contract. **The actor is the signed-in person's own user name** (the session's name, lower-cased, made to fit the slug, else `owner`), never one the page sends: a body naming `actor` is refused, since the history keeps it for good. `openapi/hub-api.yaml` names the six paths and the `Work*` schemas.
- **`/work`** (`src/app/work/page.tsx`, `src/components/WorkBoardClient.tsx`) reads the board and the workbench's agents on the server. A header with the live counts (`ready · in progress · in review · blocked`), a **Kanban Board** / **Table / Queue** toggle and **New Task**; a filter strip (search, `All`/`P0`–`P3`, assignee from the workbench's agents and `Unassigned`, repo); six columns (Backlog, Ready, In Progress, Review, Blocked, Done, a cancelled count under Done), each card with its priority badge (P0 red, P1 amber, P2 blue, P3 slate), repo and spec, assignee with a lock while claimed, checklist progress, a link to its loop run and **Inspect**. The inspector (`?task=<id>`): the fields to edit, the checklist to tick (a `PATCH` at the version read), **Claim as** the person (or **Take over** with a reason) and **Release**, a **Handoff** form (an agent, the next status, a note), and the append-only **History** with an Add Comment box. A 409 reloads the task and says so. Read-only for anyone but an admin with loop control on; with loop control off it reads the board from schema loop through the runs reader (`HUB_FACTS_DSN`), read-only and without history, or says Not connected. Under 900px the columns stack and nothing is wider than the screen. The notebook's work graph stays below, folded shut as **Legacy Catalog Threads**.
- The Command Center's Work card reads "Live task board"; `/connect` and the Agents Studio list hub-mcp's 22 tools.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json`, `services/loop-engine/requirements.txt`, `services/mcp/requirements.txt` and both `uv.lock` files are byte for byte the same.

## Out of scope

- Deleting a task, task dependencies beyond one `parent_task_id`, due dates and notifications.
- A loop run that claims or finishes a task by itself: `run_id` is a link a person or agent sets.
- Who an agent is over MCP: hub-mcp's control tools take `actor` as given by an admin caller; the web app alone derives it from a session.
- The platform's grant of `USAGE` on schema `loop` and its deployment.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_work_store.py`, each hub-mcp test in `services/mcp/tests/test_work_board.py` and each web test in `services/web/tests/` unless named otherwise.

1. The checks: `test_a_task_with_a_bad_field_is_refused_naming_the_field_not_the_value`, `test_a_commit_sha_or_a_secret_reference_is_not_taken_for_a_credential`, `test_a_new_task_takes_its_defaults_and_a_change_needs_the_version_it_read`.
2. The rules on SQLite and PostgreSQL 16: `test_a_task_is_made_with_its_created_event_and_read_back`, `test_the_list_filters_orders_p0_first_and_counts_every_status`, `test_a_change_with_a_stale_version_is_refused_and_nothing_is_written`, `test_a_change_writes_a_status_a_run_link_and_one_updated_event_naming_fields_not_values`, `test_a_claim_is_atomic_refuses_a_second_agent_and_a_force_keeps_its_reason`, `test_two_agents_claiming_at_once_get_one_holder`, `test_a_release_is_its_holders_or_forced`, `test_a_handoff_moves_the_task_to_another_agent_with_its_note_on_the_audit_trail`, `test_a_comment_appends_an_event_and_leaves_the_task_alone`, `test_the_sqlite_board_refuses_to_change_or_delete_an_event`.
3. PostgreSQL 16's own rules: `test_postgres_refuses_to_change_delete_or_truncate_an_event`, `test_postgres_checks_refuse_a_bad_task_or_event_row`, `test_postgres_refuses_an_event_of_an_unknown_kind`, `test_the_grants_give_facts_reader_reads_and_facts_loader_no_delete`, `test_the_pg_board_refuses_a_password_a_schema_without_its_tables_and_a_lost_connection`; and the schema's shape in `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`, `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`, and `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row` (16 triggers).
4. `serve`: `test_the_task_routes_create_claim_handoff_comment_and_read_the_trail`, `test_the_task_routes_refuse_bad_paths_methods_queries_and_bodies_without_echoing_them`, `test_the_task_board_needs_the_token_is_off_without_a_store_and_hides_store_errors`, `test_the_log_keeps_the_task_routes_names_and_hides_ids`, `test_serve_opens_the_task_board_on_its_own_database`.
5. hub-mcp's reads: `test_work_list_orders_p0_first_counts_every_status_and_filters`, `test_a_label_is_matched_in_the_statement_so_no_task_is_cut_off`, `test_work_get_has_the_task_and_its_handoff_timeline_in_order`, `test_bad_read_arguments_raise_before_any_store_is_opened`, `test_a_store_without_the_board_is_schema_unavailable_and_off_is_not_configured`, `test_the_reads_change_nothing_and_every_reason_is_a_fixed_code`, `test_the_server_lists_and_calls_the_read_tools`, and on PostgreSQL 16 `test_pg_answers_equal_sqlite_for_the_same_rows` and `test_pg_reader_reads_the_board_but_cannot_write_it_and_reads_change_nothing`.
6. hub-mcp's changes: `test_unconfigured_control_tools_answer_not_configured_and_make_no_call`, `test_create_claim_update_handoff_release_comment_lifecycle_over_loopback`, `test_bad_arguments_are_refused_before_any_call`, `test_a_refusal_echoing_the_token_or_url_is_redacted`, `test_a_viewer_is_refused_every_change_but_reads_over_oidc`; the tool count (22) in `test_loop_control.py`, `test_orient.py`, `test_graph_read.py`, `test_http_auth.py` and `test_hub_mcp.py`.
7. Across the services, `scripts/e2e_loop_mcp_facts.py`'s check "task board" in CI's `e2e` job: `work_create`, `work_claim` (a second agent `409 conflict`, a stale version `409`), `work_handoff` and `work_comment` through hub-mcp and `serve`, `work_get` as `facts_reader` (with only the schema's own grant) reading the four events in order, `facts_reader` unable to write the board, and an event that cannot be deleted.
8. The routes, in `work-board.test.ts` "/api/v1/workbench/tasks/* (spec 0039)": `is off with no call while loop control is off, whoever asks, and the sign-in proxy lets it through to say so`, `an admin's request reaches loop-engine once with the token, the method, the path and the signed-in actor, and its answer is kept to the contract`, `the actor is always the signed-in person's own name, never one the page sends`, `a viewer may read but not change; signed out is 401; a change from another site is 403; none of them calls`, `refuses a bad id, query or body with 400 naming the field, never its value, and text that looks like a credential, before any call`, `loop-engine's 409 is passed on as conflict, a 404 as not_found, and an answer outside the contract is a 502`; and "the task board's rules, restated from loop-engine (spec 0039)": `restates work_store.py's patterns, statuses and priorities (copied, since no service reads another's files)`, `counts, filters, columns and the history read in words`.
9. The page, in `work-board.test.ts` "the /work coordination board (spec 0039)": `shows the live counts, the view toggle, New Task, the filter strip and the six columns`, `each card carries its priority badge, repo and spec, assignee with its claim lock, acceptance progress, run link and Inspect`, `the table view lists the same tasks with status, claim, acceptance and run`, `the inspector shows the fields, the checklist, claim, the handoff form and the append-only history with a handoff A → B`, `the holder sees Release; a viewer reads the same board but cannot change it`, `with loop control off it says Not connected, or shows the read-only copy from the facts database`, `/work reads the board and the agents on the server for a signed-in admin, opens ?task=, and keeps the notebook's work graph folded below`; the fallback on PostgreSQL 16 in `work-board-pg.test.ts` "the task board's read-only fallback against a PostgreSQL 16 server (spec 0039)": `server: reads the board p0 first with UTC times, every count by status and each row checked as loop-engine's answer is`, `server: a login without a grant on schema loop is an answer, never an error, and naming nothing of the DSN`, `server: the reader's connection refuses writes to the board`; `workbench-ui.test.ts` `grants hub-mcp's tools by name, and every skill and tool is a short unique slug`; `harness.test.ts` `its copy of the API operations is what the OpenAPI file says`; `work.test.ts` and `command-center.test.ts` unchanged and green.
10. The contract, in `services/web/contract/`: `openapi.test.ts` and `work-board.test.ts` "/api/v1/workbench/tasks/* (spec 0039)": `every operation answers 503 loop_control_not_configured, valid against WorkbenchError, while loop control is off`, `a method a path does not take is 405`, `the request schemas take good input and refuse a credential, a control character, a closed new task, an actor and unknown fields`, `the answer schemas hold a task, its claim and its append-only history, and nothing the contract does not name`.
11. The theme and boundaries: `slate.test.ts` and `contrast.test.ts` (no hex colour outside `tokens.css`), `seam.test.ts`; the built app in `.github/workflows/ci.yml`'s `app` job, which also checks `/api/v1/workbench/tasks` answers `503` with loop control off and `401` without a session once on; the `docs` job, among it that hub-mcp's copy of `loop_schema.sql` is the same file and that the drawings are what `build.py` draws.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark and light, against `loop-engine serve` on PostgreSQL 16 seeded with three workbench agents, a real dry run and seven tasks (one claimed and linked to the run, one handed off to review with comments, one blocked, one done): `/work` shows all six columns with the counts `2 ready · 1 in progress · 1 in review · 1 blocked`; `/work?task=mcp-work-tools` shows the checklist, the handoff form and the history with `codex → neon`; `/work?view=table` the queue; **New Task** its drawer.
- [ ] At 390 by 844, `/work` and an open task with the columns stacked and nothing wider than the screen.

## Not tested

- `[not tested]` A deployed facts-db: no platform database has the two tables or their grants until `migrate` runs there and the platform grants `USAGE` on schema loop.
- `[not tested]` Clicking through a write in a browser in CI: the routes are tested with a stand-in for loop-engine and the page is rendered on the server; the screenshot run seeds the board through `serve` itself.

## Exit path

- **The board:** drop the `tasks` branch in `api.py`'s dispatch and `serve`'s `work_factory`; `work_store.py` is then unused. The tables are removed with `DROP TABLE loop.work_events, loop.work_tasks` (export first with `pg_dump -t 'loop.work_*'`), and the two `CREATE TABLE`, the two triggers and the grant block come out of `loop_schema.sql`.
- **hub-mcp:** removing `work.py` and the eight tools in `server.py` (and `orient.py`'s and `smoke.py`'s names) leaves spec 0024's tools.
- **The web app:** removing the task routes, `work-board.ts`, `WorkBoardClient.tsx` and the board in `work/page.tsx` leaves the work graph of spec 0012 as it was, unfolded.
- **Another store:** the store's interface (`list_tasks`, `task_detail`, `create_task`, `update_task`, `claim`, `release`, `handoff`, `comment`) is all `serve` calls; a tracker elsewhere is one class with the same rules.

## Points to (read when)

- [Spec 0035](0035-workbench-agents-providers-models-api.md): read for the workbench store and routes this follows.
- [Spec 0024](0024-hub-mcp-loop-control-tools.md): read for hub-mcp's admin-only calls to loop-engine.
- [Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md): read for hub-mcp's reads of schema loop and the append-only tables.
- [loop-engine's README](../../services/loop-engine/README.md#the-task-board): read for `serve`'s routes and rules.
- [hub-mcp's README](../../services/mcp/README.md): read for the tools and their settings.
- [The web app reference](../reference/web-app.md#the-task-board): read for what `/work` shows and its routes' rules.

## Decision log

- 2026-12-05: agents are loose text checked as a slug, not a foreign key to `loop.workbench_agents`, so a catalog agent or an outside harness can hold a task, and deleting a workbench agent cannot break a task's history.
- 2026-12-05: a handoff clears the hold rather than passing it: the agent taking the task claims it when it starts, so the board never shows an agent working on something it has not picked up.
- 2026-12-05: the schema file grants the two facts-db roles their table rights only where the roles exist, so it still applies on a database without them and creates no role; `USAGE` on schema loop stays the platform's.
- 2026-12-05: the credential check is narrower than the workbench's (no long hex or token run), since a task often quotes a commit SHA; key prefixes, `Bearer ` with a token and private key blocks are refused.
- 2026-12-05: the web app writes as the signed-in person and refuses an `actor` from the page, since the history keeps it for good; hub-mcp's admin callers name theirs, as its tokens carry groups, not agent names.
- 2026-12-05: the Codex review found that `PgWorkStore` accepted a database with `loop.work_events` but no `loop.work_tasks`, and that `work_list` matched a label in Python after reading at most 4,000 rows, so a labelled task behind them was missed. The store now needs both tables, and the label is matched in the statement on both stores (`jsonb_exists` on PostgreSQL, `json_each` on SQLite), before the limit.
- 2026-12-05: the screenshot run found the sixth column cut off at 1440px and the history below the inspector's fold; the columns now shrink to 150px before the board scrolls, the inspector is two columns from 1200px, and the repo and spec are two pills that wrap.
