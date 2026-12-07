---
id: SPEC-0043
kind: spec
title: Persisted /chat threads with append-only turns and one-click Create Task and Assert Fact, an agent coordination and capability graph on /agents, and hub-mcp's 29 tools on /connect
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #49, commit 7cffc1b"
done-evidence: "PR #49, commit 7cffc1b"
supersedes: []
superseded-by:
---

# Spec 0043: chat threads, the coordination graph and hub-mcp's 29 tools

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). The threads and the coordination graph ship with no switch; a live `/chat` turn on c1 needs a key in the `k8s-secret` vault or a harness worker (`workerToken` and `workerRoute` are off), and none is proven here. Manual checks below: 0 of 3 ticked.

## Context

`/chat` (spec 0038) kept a conversation in the page only: a reload lost it, and nothing tied a useful reply to the task board (spec 0039) or the fact graph (spec 0041). `/agents` showed each agent alone; how agents hand work to each other, which skills, systems and models they share, and where their boxes run (arXiv:2608.21156v2, §4.3 Fig. 7, the agent coordination graph, and §6.2, the capability graph) was nowhere drawn. `/connect` listed 22 of hub-mcp's tools after spec 0041 had brought it to 29, and the skills catalog was pinned at `8f57ba5` while jonhill90/skills had moved to `dc7989d` (which updated `central-hub-mcp` and `supervised-lane-loop`).

### What and why

- **Threads.** Every chat turn is kept in loop-engine, in a thread of one agent, so a reload loses nothing, a refused turn is kept as what it was (a receipt, never a reply), and a reply names the usage ledger row that billed it.
- **Bridges.** A reply often is a task or a fact. Create Task and Assert Fact turn it into one in two clicks, through the routes those features already have, and the task is linked back onto the thread.
- **The coordination graph.** One drawing of the agents, what they can use and where they run, and the handoffs between them on `/work`, from live data only.
- **The catalog and the tool list**, made true again.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`)

Additive and idempotent; a database migrated before keeps every row (`tests/loop_schema_before_0043.sql` is the file as it was).

- `loop.chat_threads`: `thread_id` (`ct-` and 8 to 64 hex digits), `agent_id` (a workbench slug), `title` (1 to 120), `task_id` and `run_id` (null, or the task board's and a run's id patterns; loose text, as the task board's links are), `archived` (false), `message_count` (from 0), `last_message_at`, `created_at`, `updated_at`; an index on `(agent_id, archived, updated_at)`. Changed in place, never deleted.
- `loop.chat_messages`: `message_id` (`cm-` and 8 to 64 hex digits), `thread_id` (a foreign key, `ON DELETE RESTRICT`), `seq` (from 1, `UNIQUE (thread_id, seq)`), `role` (`user`, `assistant`, `system`), `content` (at most 32,000), `provider_id`, `model_id`, `usage_id` (the ledger row's id as digits), `tokens_in` and `tokens_out` (from 0), `cost_usd` (`NUMERIC(10,6)`, null when unpriced), `status` (`ok`, `blocked`, `error`; `CHECK (status = 'ok' OR role = 'system')`, so only a receipt is refused or failed), `metadata_json` (a JSON object), `created_at`. Append-only: `chat_messages_append_only` refuses UPDATE and DELETE and `chat_messages_no_truncate` TRUNCATE, with `loop.refuse_change()` as `work_events` and `runtime_facts` have (22 triggers in the file).
- The grants, where the platform's roles exist: `facts_loader` (the role loop-engine signs in as, and so `loop_app`, which copies its `loop.*` grants, when enabled) gets `SELECT, INSERT, UPDATE` on `chat_threads` (no DELETE: a thread is archived, never removed) and `SELECT, INSERT` on `chat_messages` (append-only: no UPDATE, DELETE or TRUNCATE). `facts_reader` gets nothing on either table: a transcript is read only through loop-engine, never by hub-mcp.

The SQLite store (`SqliteWorkbenchStore`) has the same columns, its own two triggers, and gains both tables when it opens a file made before them.

### 2. loop-engine

1. **The threads** (`chat_threads.py`, functions over a `WorkbenchStore`, so the SQLite file and schema loop answer the same): `list_threads` (by agent, without the archived unless asked, the last changed first, at most 200), `thread_detail` (the thread and its newest 1,000 messages in order, `messages_total`, `truncated`), `create_thread` (an agent that exists; titled "Chat with <agent>" unless a title is given), `update_thread` (`title`, `archived`, `task_id`, `run_id`, at least one; null unlinks), `resolve_thread` and `append_turn`. A title is one line of 1 to 120 characters and is refused when it looks like a key. What a message keeps is redacted first (`providers.redact`: a key's prefix, a token, a credential in a URL or an assignment) and its metadata says `redacted` when anything was taken out; a commit SHA is not mistaken for a key.
2. **The turn** (`workbench_chat.py`): `POST /workbench/chat` also takes `thread_id`. After the agent is read, the thread is resolved: missing `404 thread_not_found`, archived `409 thread_archived`, another agent's `409 thread_agent_mismatch`, and nothing is called or kept. Without one, a new thread is made, titled from the prompt's first line (cut at 60 characters, redacted). From then on every outcome is kept: the prompt and the reply, or the prompt and a `system` receipt (`error` for a provider's failure, `blocked` for every other refusal, its metadata the code and HTTP status). With `usage_in_store` (what `serve` sets: its ledger is the workbench's own database) the reply's usage ledger row, the thread's counts and both messages are one transaction (`WorkbenchStore._append_usage` writes the row on the store's connection); if it fails the row is written alone through the gate, since a lost bill is worse than a lost transcript, and `history_recorded` is false. Without it the gate writes the row first and the reply names its `usage_id` (`PolicyGate.record_usage_row`; the ledgers' `append` returns the id). The gate's in-flight slot is let go only once the row is written. Two turns on one thread at once take turns: the thread's row is updated before the next `seq` is read.
3. **The answer** adds `thread_id`, `user_message_id`, `assistant_message_id`, `thread_created`, `history_recorded` and `usage_id`; a refusal's `refusal` names the same ids (the receipt as `assistant_message_id`).
4. **Routes** (`api.py`, behind the bearer token; `X-Central-Hub-Actor` checked): `GET`/`POST /workbench/chat/threads` (`?agent_id&include_archived&limit`) and `GET`/`PATCH /workbench/chat/threads/<id>`. They need the workbench store only, not the ledger. The log keeps `threads` and hides every id.

### 3. The web app

1. **Routes** (`src/lib/workbench-chat.ts`): `/api/v1/workbench/chat/threads` and `.../threads/{threadId}`, off (503, no call) without `LOOP_ENGINE_API_URL`, admins only even to read (a transcript is what an admin typed), a change from this site with the actor; the query, id and body checked as loop-engine checks them; every answer rebuilt to the contract's fields (`threadOut`, `messageOut`: a receipt is a `system` message and its text cleaned of URLs, addresses and paths; its metadata only the keys loop-engine writes). The chat route takes `thread_id` and keeps the new fields (`null` when loop-engine names none, never an invented id); `CHAT_CODES` has the three thread codes. In `openapi/hub-api.yaml`, the contract tests and `/harness` (60 operations).
2. **`/chat`** (`ChatWorkspaceClient.tsx`, `ChatActionDrawers.tsx`, `src/lib/chat-threads.ts`): a **Threads** column beside the agents for an admin with loop control on: the selected agent's threads (Show archived), **+ New thread**, a click reads the thread back, an archive or restore button on each, and pills for its linked task (to `/work?task=<id>`) and run (to `/runs/<id>`); the address keeps `?agent=<id>&thread=<id>`. The history sent to the model is the thread's answered prompts and replies, never a refused prompt or its receipt. A refused turn stays in the thread as an amber (blocked) or red (error) receipt with its code. Every reply has **Create Task** (a drawer: the reply's first line as the title, the reply and its thread and message as the description, the agent as assignee, label `from-chat`; posted to `/api/v1/workbench/tasks`, then linked onto the thread with `PATCH`, then **Open in /work**) and **Assert Fact** (a drawer on loop-engine's live ontology, or the bundled copy and saying so: `agent:<id>` `status` the reply's first line, graded `inferred` from `inferred` evidence, the evidence `chat:<thread>/<message>` and the reply as its text, hashed and not kept; then **Open /facts**). Under 1,240px the agents become a picker; under 900px the threads do too.
3. **`/agents`** (`CoordinationGraphSvg.tsx`, `src/lib/coordination-graph.ts`): a switch above the Studio, **Roster & Studio** | **Coordination Graph** (`?view=graph`, `&filter=handoffs|capabilities|runtime`). The graph is pure SVG, laid out deterministically in lanes: Agents, Capabilities (skills, with an unverified slug marked; granted tools; saved connectors, which no agent is bound to yet and the inspector says so) and Runtime (models, their providers, box targets). Edges between agents come from the `/work` board read on the server: handoff events (from the timelines of at most 12 recently changed tasks), `depends_on`, assignee to claimer and creator to assignee; an actor that is not a workbench agent is named in a note, not drawn. A click (or Enter) lights a node's neighbourhood and opens the Node Inspector (an agent's role, skills, model and provider, box, active tasks, **Edit in Studio** and **Open /work**; for any other node, the agents that use it). Filters `All`, `Agents & Handoffs`, `Capabilities`, `Runtime` with counts. Empty states say what is true (no agents yet, no handoffs yet, tasks unavailable and why).
4. **`/connect`**: hub-mcp's card lists all 29 tools in `server.py`'s order, **Read-only (18)** and **Admin-gated control (11)** (`loop_start`, `loop_steer`, `loop_approve`, `loop_resume`, the six `work_*` changes and `facts_assert`, each behind `HUB_MCP_ADMIN_GROUPS`), and the badge `jonhill90/skills @ dc7989d`.

### 4. The catalog

`python3 -I scripts/sync_skills_catalog.py --skills-repo <checkout> --ref dc7989d` wrote the three byte-identical copies: still 44 skills, two of them (`central-hub-mcp`, `supervised-lane-loop`) with a new `SKILL.md` sha256.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are byte for byte the same.

## Out of scope

- Streaming a reply, editing or deleting a message, or a thread shared between agents.
- Searching across threads, or a hub-mcp tool that reads them.
- Binding a connector to an agent (the graph shows connectors unbound and says so), and drawing every task's handoffs (at most 12 timelines are read).

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0043.py`, each web test in `services/web/tests/spec0043-chat.test.ts` unless named otherwise; loop-engine's run on SQLite and PostgreSQL 16 where they take a store.

1. The schema: `test_migrating_a_spec_0042_database_adds_the_chat_tables_keeps_every_row_and_runs_twice`, `test_postgres_keeps_chat_messages_append_only_and_refuses_a_bad_row_written_around_the_store`, `test_sqlite_keeps_chat_messages_append_only_and_an_old_file_gains_the_tables`, `test_the_grants_give_facts_loader_thread_changes_and_append_only_messages_and_facts_reader_nothing`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row` (22 triggers); CI's `docs` job (hub-mcp's copy is the same file).
2. The threads: `test_threads_are_made_listed_by_agent_renamed_linked_archived_and_restored`, `test_a_thread_with_a_bad_field_is_refused_naming_the_field_never_the_value`, `test_a_thread_change_takes_only_its_fields_each_checked`.
3. The turn kept in its thread: `test_a_turn_without_a_thread_makes_one_titled_from_the_prompt_and_keeps_both_messages_with_its_usage_row`, `test_a_turn_with_its_thread_appends_in_order_and_a_long_prompt_is_titled_short`, `test_an_archived_missing_or_other_agents_thread_is_refused_before_any_call_and_nothing_is_kept`, `test_a_bad_thread_id_is_400_and_the_body_takes_thread_id`, `test_a_refused_or_failed_turn_is_kept_as_a_system_receipt_and_the_refusal_names_it`, `test_a_key_in_a_prompt_is_redacted_before_it_is_kept_and_never_titles_a_thread`, `test_with_the_usage_in_store_the_usage_row_and_the_messages_are_kept_or_lost_together`, `test_without_the_usage_in_store_the_gate_writes_the_row_first_and_the_reply_names_its_usage_id`, `test_serve_builds_its_chat_with_the_usage_row_in_the_turns_transaction`, `test_two_turns_at_once_on_one_thread_on_postgres_take_turns`; `test_workbench_chat.py` (spec 0038's turn, unchanged but for the refusal naming its thread).
4. The routes: `test_the_thread_routes_make_list_read_and_change_a_thread_and_chat_names_its_thread`, `test_the_thread_routes_need_the_token_and_are_off_without_a_store`, `test_the_log_names_the_thread_routes_and_hides_every_id`.
5. The web routes: `is off with no call while loop control is off`, `is an admin's only, even to read, and a change comes from this site, before any call`, `refuses a bad id, query or body with 400 naming the field, never the value, before any call`, `lists, makes, reads and changes a thread through loop-engine with the token and the actor, each answer rebuilt`, `passes loop-engine's refusal on as the app's fixed sentence, and refuses an answer that is not a thread`, `keeps a message to the contract: a receipt is a system message, its text cleaned, its metadata only the known keys`, `takes thread_id, checked, and sends it on`, `a refusal says where it was kept; a thread that is archived, missing or another agent's is the app's conflict or not found`; contract `workbench.test.ts` (`/api/v1/workbench/chat/threads (spec 0043)`: three tests; each new operation `503` while off, the wrong methods `405`) and `openapi.test.ts`; `harness.test.ts` (60 operations, the four thread operations admins only).
6. The page: `sends back answered prompts and their replies only, never a refused prompt or its receipt`, `Create Task takes the reply's first line as the title, the reply and its source as the description, the agent as assignee`, `Assert Fact prefills the agent's status, inferred from the reply as evidence, and refuses a credential`, `an admin gets the Threads column with + New thread and Show archived; a viewer is told threads are an admin's`, `the drawers open prefilled from a reply: Create Task with the agent as assignee, Assert Fact reading the ontology`, `the page sends only through the app's routes, and the styles stack the threads on a narrow screen`.
7. The coordination graph (`services/web/tests/coordination-graph.test.ts`): `puts agents, capabilities and runtime in their three lanes, each shared node once`, `draws handoff, dependency, claim and delegation edges between workbench agents from tasks and handoff events`, `ignores assignees, claimers and handoff ends that are not workbench agents, and counts them honestly`, `builds an empty graph with no fake data when no agent could be read`, `gives the same picture for the same graph, whatever order the input came in`, `places every node inside the canvas, lanes left to right, and no two nodes of a column overlap`, `always keeps the Agents lane; each filter shows only its own lanes and edges`, `a selection lights a node and its immediate neighbours only`, `says loop control is off, and that tasks are unavailable, with nothing drawn`, `with an agent named, selects it: its neighbourhood lit, the rest dimmed, and the inspector shows its skills, model, box, tasks and actions`, `signed in, reads the workbench with its connectors and the tasks with their handoff timelines on one cookie read, and draws the handoff`, `when the task list fails, still draws the agents and says why tasks are unavailable`, and the rest of that file.
8. hub-mcp's tools: `services/mcp/tests/test_tool_inventory.py` `test_the_server_registers_29_tools_18_read_only_and_11_admin_gated`, `test_each_admin_gated_tool_refuses_a_signed_in_caller_who_is_not_an_admin`, `test_no_read_only_tool_says_it_is_admin_only`; web `services/web/tests/hub-mcp-tools.test.ts` `lists exactly the 29 tools the server registers, in its order: 18 read-only and 11 admin-gated`, `every agent template grants only tools that exist`, `the card states 29 tools, shows the read-only and admin-gated groups apart, and badges the skills pin`.
9. The catalog: `scripts/test_skills_catalog.py` (the three copies, 44 skills at `dc7989d`); `test_spec0042.py` `test_the_catalog_is_44_skills_pinned_at_dc7989d_and_published_byte_for_byte`; web `spec0042.test.ts` `bundles jonhill90/skills @ dc7989d: ...`; CI's `docs` job compares the copies.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark and light: `/chat` against `serve` on PostgreSQL 16 with two threads, one linked to a task; reload and see the thread come back; Create Task from a reply and see its pill.
- [ ] `/agents?view=graph` with three agents and a handoff on `/work`; click an agent and see its neighbourhood and inspector.
- [ ] `/chat` and `/agents?view=graph` at 390 by 844 with nothing wider than the screen but the graph's own scroll.

## Not tested

- `[not tested]` A turn against a real provider: the tests answer for every kind (spec 0038).
- `[not tested]` A browser end-to-end run: the repository has no browser test runner (no new dependency); the pages are tested rendered on the server, and the screenshots for review were taken by hand with headless Chromium.

## Exit path

- **Threads:** drop the two routes and the Threads column, and `thread_id` from the chat body; `DROP TABLE loop.chat_messages, loop.chat_threads` after `pg_dump -t` each. The usage ledger keeps its rows; a turn is then as spec 0038 left it.
- **The bridges:** two buttons and a drawer file; the task board and the facts keep what they were sent.
- **The coordination graph:** one view, one component and one library; the Studio is unchanged under it.

## Points to (read when)

- [Spec 0038](0038-secret-resolver-policy-gated-workbench-chat.md): read for the chat turn and its gate, which this keeps.
- [Spec 0039](0039-multi-agent-work-coordination-and-task-board.md) and [spec 0041](0041-knowledge-graph-engine-ontology-and-runtime-facts.md): read for the routes Create Task and Assert Fact use.
- [loop-engine's README](../../services/loop-engine/README.md#the-chat): read for the turn and the thread routes.
- [The web app reference](../reference/web-app.md#the-workbench-pages): read for `/chat`, `/agents` and `/connect`.

## Decision log

- 2026-12-05: the threads live on the workbench's store, not a store of their own: a turn already holds that store, its agent is read from it, and its ledger is the same database, so the usage row and the messages can share one transaction.
- 2026-12-05: the usage row joins the messages' transaction only when the ledger is the store's own database (`serve`); a separate ledger (as in some tests) writes first and the reply names its id. When the transaction fails, the bill is written alone: a lost transcript is said (`history_recorded` false), a lost bill would not be.
- 2026-12-05: a refused turn is kept as a `system` receipt, not an assistant message: spec 0038 shows a refusal never as a reply, and the history sent to the model leaves it and its prompt out.
- 2026-12-05: reading threads is an admin's, as sending is: a transcript is what an admin typed. `facts_reader` (hub-mcp's role) is granted neither table; `facts_loader` is granted what loop-engine, which signs in as it, needs to keep them (threads changed in place, messages only appended), else `/chat` would be refused on a deployment's facts-db.
- 2026-12-05: what is kept is redacted with `providers.redact` (a key's prefix and shape), not `looks_like_a_key`, whose long-hex rule would take a commit SHA out of a conversation about code; a title is refused by both.
- 2026-12-05: connectors are drawn unbound on the graph because no agent is bound to a connector yet; the inspector says so rather than draw an edge that is not kept anywhere.
