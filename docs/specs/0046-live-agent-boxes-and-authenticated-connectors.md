---
id: SPEC-0046
kind: spec
title: An agent's live Kubernetes box with a watched log and terminal, connectors bound to agents, and GitHub and Obsidian actions run with the vault's key
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner approval 2026-12-06: Decisions #5A and #6A"
done-evidence: "This spec's pull request, feat/spec0046-live-agent-boxes-and-connectors"
supersedes: []
superseded-by:
---

# Spec 0046: live agent boxes, bound connectors and authenticated connector actions

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). On c1, `liveBoxes.enabled: true` (Jobs in `hub-agents`); no live box launched on c1, and no connector action with a real key, is proven here. Manual checks below: 0 of 2 ticked.
>
> **Terminology (2026-12-06, spec 0061):** a box here is a **live box**: an agent's Kubernetes Job and NetworkPolicy in `hub-agents` (platform D-0014, proposed). It is not "the agent box" of [spec 0044](0044-acpx-meta-harness-leases-and-context-injection.md), the platform's jumpbox VM (platform D-0009, proposed). "Live agent boxes" in the title means live boxes.

## Context

Spec 0042 built each agent's box as a hardened Kubernetes Job and default-deny NetworkPolicy, and spec 0045 gave connectors a write-only vault for their keys, but nothing ran either: the Box tab on `/agents` showed YAML for a person to apply by hand, "Dispatch: not live yet", and a connector was a row with a keyless probe that no agent was bound to (the coordination graph drew every connector unlinked and said "the workbench binds no connector to one agent"). The owner's earlier app watched an agent's box live, its log and a terminal side by side.

The owner approved, on 2026-12-06, Decisions #5A (a real box runner with a live log and terminal watch, off by default) and #6A (connectors bound to agents, and GitHub and Obsidian as the first connectors that act with their key), as this spec. No third-party part is added (STD-0006): the Kubernetes client, its exec WebSocket and the connector executor are the standard library.

### What and why

- **A box runs only when asked.** Live boxes are off unless `serve` is started with `--allow-live-boxes`; until then a launch is an honest dry run (manifests built and recorded, nothing applied) or `503 boxes_disabled`.
- **What happens in a box is kept and redacted.** Each lifecycle step, log line, command and its output is an append-only event, cut and redacted before it is written (of key shapes, the ServiceAccount token and serve's own secrets; a multi-line private key kept as one `<redacted private key>` line), and only an admin reads it, through loop-engine: facts-db's reader gets the boxes and never their events.
- **A command is never a shell.** One program from an allowlist, its words split as a shell would and run as a list, paths only under `/workspace` or `/tmp`.
- **An agent's connectors are real.** It names them (`connector_ids`); its prompts list them and their actions; the graph draws the bindings.
- **A key does one thing.** It is read from the vault at the call, sent to the connector's own endpoint and nowhere else, and never answered, logged or kept on the trail.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`, and the SQLite store)

- `loop.workbench_agents` gains `connector_ids_json TEXT NOT NULL DEFAULT '[]'` (a JSON array).
- `loop.box_executions`: `box_id` (`bx-` and 8 to 64 hex digits), `agent_id`, `run_id` (nullable), `target` (`c1`, `talos`, `azure`, `local`), `k8s_namespace`, `k8s_job_name`, `pod_name` (nullable), `status` (`queued`, `creating`, `running`, `succeeded`, `failed`, `stopped`), `exit_code` (0 to 255, nullable), `command_summary`, `created_by`, `started_at`, `finished_at` (set exactly when the status is final), `created_at`, `updated_at`, and two columns beyond the approved list: `dry_run` (without it a dry run could not be told from a real box) and `log_lines_read` (how many of the pod's log lines are kept, so a log is never appended twice).
- `loop.box_events`: `seq` (an identity, so its sequence is `loop.box_events_seq_seq`), `box_id` (references `box_executions`, `ON DELETE RESTRICT`), `kind` (`lifecycle`, `stdout`, `stderr`, `terminal`), `line` (at most 4,000 characters), `created_at`. Append-only: `box_events_append_only` and `box_events_no_truncate` refuse UPDATE, DELETE and TRUNCATE, as `work_events` and `chat_messages` are guarded; SQLite has the same two triggers.
- `loop.workbench_changes` takes `entity_kind` `box` and `op` `executed`.
- Grants, where the roles exist: `facts_loader` `SELECT, INSERT, UPDATE` on `box_executions` (no DELETE), `SELECT, INSERT` on `box_events` and `USAGE, SELECT` on its sequence; `facts_reader` `SELECT` on `box_executions` only.
- A database made by spec 0045's file (`tests/loop_schema_before_0046.sql`) gains all of it by applying the file again, keeping every row; an old SQLite file gains the column and tables and has its change trail rebuilt with the new CHECKs.

### 2. The box controller (`services/loop-engine/src/loop_engine/box_live.py`, standard library only)

- `K8sClient`: HTTPS to `LOOP_ENGINE_BOX_K8S_API` (default `https://kubernetes.default.svc`) trusting only `ca.crt` under `LOOP_ENGINE_BOX_SA_DIR` (default the pod's ServiceAccount folder), the `token` there read again on each call, no proxy, no redirect followed, an answer read up to 1 MiB. Exec is the API server's `exec` subresource over a WebSocket (`v4.channel.k8s.io`, RFC 6455 frames, client frames masked, pings answered), stdout on channel 1, stderr on 2 and the exit status (`metav1.Status`) on 3, bounded to 64 KiB and 20 seconds.
- `BoxController.from_env`: live with `--allow-live-boxes` or `LOOP_ENGINE_ALLOW_LIVE_BOXES=1`; `LOOP_ENGINE_BOX_NAMESPACE` (default `hub-agents`), `LOOP_ENGINE_BOX_TARGET` (`c1`, the default, or `local`, which takes every agent's box), `LOOP_ENGINE_BOX_MAX_ACTIVE` (default 3). With live boxes on and a token, CA or address it cannot use, `serve` refuses to start (exit 2).
  - **On c1 (2026-12-06, spec 0061, app commit `b60a2655`):** `liveBoxes.enabled: true`, so `serve` runs with `--allow-live-boxes` and boxes go to `hub-agents` with a stock Python image pinned by digest. A box's NetworkPolicy lets it reach loop-engine, but loop-engine's own ingress admits only hub-mcp and the web app, so a live box on c1 cannot reach loop-engine (see [spec 0058](0058-usable-agent-boxes-image-token-tty-and-watch.md)).
- A launch: the agent's `box_spec` (spec 0042), renamed `hub-box-<agent>-<8 hex>` and labelled `hub-box/box-id=<id>`; the NetworkPolicy created first, then the Job (a refused Job takes its NetworkPolicy back and ends the box `failed`, naming the HTTP status only). Refusals: `409 no_box_configured`, `409 target_not_attached`, `409 too_many_boxes`, `503 boxes_disabled`.
- Watching: each read of a live box that has not ended asks for its pod by label, maps the phase (Pending `creating`, Running `running`, Succeeded `succeeded`, Failed `failed`, with the container's exit code) and appends the pod log's complete lines not yet kept (the first 256 KiB, 500 a read), by compare and set on the row's status and `log_lines_read`. A Job that is gone ends the box `failed`.
- Commands: `exec` takes `{"command"}` or `{"note"}`. A command is split like shell words and must be one of `pwd ls whoami id uname date uptime df du ps cat head tail wc stat echo true git` (git only `status log diff branch rev-parse show`, never `-c`, `--output` or the like), with no `; & | \` $ < > ( ) { }` or control character, no `..`, and absolute paths only under `/workspace` or `/tmp`; it runs only in a `running` live box (`409 box_not_running`). Its `terminal` line is appended first, then its output and `exit <n> · <ms> ms`. A note is a `# ...` terminal line on any box.
- Stopping: the log read once more, the Job deleted (`propagationPolicy: Background`) and the NetworkPolicy deleted (404 taken as gone), the box `stopped`; a box already ended is `409 box_ended`.
- Each launch, command and stop is a `box` row of the change trail (`created`, `executed` with the program only, `updated`).

### 3. The routes (`api.py`)

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/boxes/status` | | `{"live_enabled", "target", "target_namespace", "active_count", "max_active"}` |
| `GET /workbench/boxes?agent_id&status&limit` | | `{"boxes", "count", "limit", "live_enabled", "active_count", "filters"}` |
| `POST /workbench/boxes` | `{"agent_id", "run_id"?, "dry_run"?}` | `201` the box's detail |
| `GET /workbench/boxes/<id>?after_seq&limit` | | `{"box", "events", "last_seq", "more", "live_enabled", "refresh_error"}` |
| `POST /workbench/boxes/<id>/exec` | `{"command"}` or `{"note"}` | `{"box", "events", "exit_code", "duration_ms"}` |
| `POST /workbench/boxes/<id>/stop` | `{}` | the box's detail |
| `POST /workbench/connectors/<id>/execute` | `{"action", "params"?}` | `{"connector_id", "kind", "action", "status", "http_status", "latency_ms", "reason", "data", "truncated"}` |

Behind the bearer token as every route; a refusal is `{"error", "code"}`, a fixed sentence and code. The log shows `/workbench/boxes/*/exec`, never an id or a body.

### 4. Connectors bound to agents (`workbench.py`, `context_builder.py`)

- An agent's `connector_ids` is at most 32 connector ids, each once, each a saved connector when the list is written (`400` otherwise); a connector bound to an agent cannot be deleted (`409`).
- `context_builder.build_context(..., connectors=bound_connectors(store, agent))` adds **Connectors bound to this agent** to every `/chat` turn's and live run step's prompt: each one's name, id, kind, access mode, probe status (or switched off) and the actions loop-engine runs on it, writes said to wait for a person; never its endpoint or key reference. `meta` gains `connectors` and `connectors_injected`.

### 5. Connector actions (`services/loop-engine/src/loop_engine/connector_exec.py`, standard library only)

- GitHub (`git_forge`): `repo_info`, `list_prs`, `list_issues` (`state` open, closed or all; `limit` 1 to 20; issues without pull requests), `read_file` (`path`, `ref`?; 32 KiB of text, a binary file `unsupported`). Obsidian (`obsidian`, the Local REST API): `list_folder`, `read_note` (32 KiB), `search_notes` (`query`, `limit`). Each kind also names one write (`comment_issue`, `append_note`) that is never run: `403 read_only_connector` or `409 approval_required`.
- The key: `secret_resolver.resolve_connector_secret` (env:, openbao: or `vault:connectors/<id>`), sent as `Authorization: Bearer` to the connector's own endpoint only; a GitHub connector may have none, an Obsidian one must (`409 secret_ref_missing`); a key that cannot be had is `409` with the resolver's code.
- The request: the endpoint checked again; the path built from checked segments (no empty, `.` or `..` segment, no leading `/`, no backslash or control character, as written and percent-decoded up to three times; no encoded `.`, `/`, `\` or NUL at all), each percent-encoded; a public host through `safe_request` (every address it resolves to must be public and the first is pinned: `403 ssrf_blocked` otherwise), loopback or a cluster Service directly; `LOOP_ENGINE_CONNECTOR_CA_FILE` trusted besides the system's CAs (by the keyless probe too, so a self-signed Local REST API probes as its actions reach it); no redirect followed (`unreachable` `redirect_refused`); 1 MiB read.
- The answer: kept to named fields, cut, then redacted of the key itself and anything shaped like one (refused whole, `502 redaction_failed`, if the key survives); an upstream 401 or 403 is `auth_required`, 404 `not_found`, 429 `rate_limited`, any other `upstream_error`, never the upstream's text. Each run appends a `connector` `executed` row: `action <a>; status <s>; http <n>; <ms> ms`, never a parameter or the answer.

### 6. The web app

- Routes, admin only and `no-store`: `/api/v1/workbench/boxes`, `/boxes/status`, `/boxes/{boxId}`, `/boxes/{boxId}/exec`, `/boxes/{boxId}/stop` (`src/lib/box-live.ts`: even reads, since a box's log is an admin's; a change needs the action header and a same-origin `Origin`; id, query and body checked before any call; every line masked again for a key's shape) and `/api/v1/workbench/connectors/{connectorId}/execute` (`workbench-control.ts`, `connectors.execute`: the answer's data refused whole if anything in it is still shaped like a key). loop-engine's refusal `code` is passed on only when it is one of `ACTION_CODES`, with the app's own sentence. In `openapi/hub-api.yaml` (72 operations), the contract tests, `/harness` and CI's sign-in step.
- `/agents`, Box / Sandbox: under the Job and NetworkPolicy card, **Live Box & Watch** (`src/components/AgentBoxWatch.tsx`): the status bar (**Live K8s boxes enabled** with target, namespace and active count, or **Manifest preview mode · dry-run launch available**), **Launch Box** (a dry run while live boxes are off), the agent's recent boxes, and the selected box's feed, lifecycle, stdout, stderr and terminal lines in their own colours, polled with `after_seq` every 2 seconds while it runs (an **Auto-refresh** switch), **Stop Box**, and a terminal bar that sends a command or a `# note`.
- `/agents`, Tools & MCP: a **Connectors** group with a switch for each saved connector, saved with the agent as `connector_ids`.
- `/agents?view=graph`: each binding is an Agent → Connector edge (`bound`, its own colour and legend line), the summary counts the bindings, an unsaved id is a warning node, and the Node Inspector lists an agent's connectors.
- `/connect`, MCP & Connectors: **Run Action** on each GitHub and Obsidian card (`src/components/ConnectorRunAction.tsx`): the read actions, their fields, **Run**, and the answer as cards (pull requests, issues, search hits, a folder), a file or note's text or a repository's facts, with a **JSON** toggle.

## Components (STD-0001)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are unchanged.

## Out of scope

- The platform's RBAC that lets loop-engine's ServiceAccount create and delete Jobs and NetworkPolicies, list pods and read their logs, and `create` on `pods/exec` in `hub-agents`, and the box image itself (the platform repository's). **Correction (2026-12-06, spec 0061):** the box image is now this repository's, `services/agent-box/` (spec 0058).
- Writes through a connector, and an approval queue for them.
- A box's interactive shell (a TTY): commands run one at a time, with no stdin.
- More than the first 256 KiB of a pod's log.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0046.py`, each web test in `services/web/tests/spec0046.test.ts`, unless named otherwise; loop-engine's run on SQLite and PostgreSQL 16 where they take a store.

1. The schema: `test_migrating_a_spec_0045_database_keeps_every_row_and_runs_twice` (over `tests/loop_schema_before_0046.sql`), `test_box_events_are_append_only_and_a_box_with_events_is_never_deleted`, `test_the_grants_give_facts_reader_the_boxes_and_never_their_events` (a `SELECT` on `box_events` as `facts_reader` refused, one on `box_executions` answered), `test_sqlite_an_old_file_gains_connector_ids_the_box_tables_and_the_executed_op`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row`; CI's `docs` job (hub-mcp's copy is the same file).
2. The box against a loopback HTTPS mock of the Kubernetes API with a CA made for the test: `test_a_live_launch_creates_the_networkpolicy_then_the_job_and_follows_the_pod_and_its_log`, `test_two_readers_at_once_never_append_a_log_line_twice`, `test_a_command_runs_over_the_exec_websocket_and_its_output_is_kept_redacted`, `test_a_multi_line_private_key_is_one_redacted_line_even_split_across_reads`, `test_a_box_s_log_and_commands_never_keep_the_sa_token_a_runtime_secret_or_a_key_body`, `test_stop_deletes_the_job_and_networkpolicy_and_ends_the_box_stopped`, `test_a_refused_job_ends_the_box_failed_and_takes_its_networkpolicy_back`, `test_a_job_that_is_gone_ends_the_box_failed`, `test_the_client_trusts_only_its_ca_reads_the_token_each_call_and_wants_https`, `test_the_target_the_limit_and_a_box_less_agent_are_refused`, `test_a_job_name_and_manifests_are_the_box_s_own_and_keep_every_check`.
3. Commands: `test_a_command_off_the_list_or_with_a_shell_s_reach_is_refused_before_any_call`, `test_a_refused_command_or_a_box_not_running_never_reaches_the_api`.
4. The routes through `serve`: `test_boxes_are_off_by_default_and_a_dry_run_builds_and_applies_nothing`, `test_the_box_routes_launch_watch_exec_and_stop_against_the_mock_cluster` (the log names no id or token).
5. Bound connectors: `test_an_agent_binds_saved_connectors_only_and_a_bound_connector_cannot_be_deleted`, `test_the_context_lists_the_bound_connectors_and_their_actions_never_their_endpoint_or_key`, `test_a_chat_turn_s_system_prompt_names_the_agent_s_bound_connectors`.
6. Connector actions against a loopback HTTPS mock of GitHub and the Obsidian Local REST API, keys in a file vault: `test_github_actions_run_with_the_vault_key_and_answer_bounded_data`, `test_obsidian_actions_reach_a_loopback_vault_and_its_key_never_shows`, `test_a_path_that_climbs_or_a_bad_param_is_refused_before_any_call`, `test_a_path_decoded_once_twice_or_three_times_still_never_climbs`, `test_a_public_name_that_resolves_to_a_private_or_loopback_address_is_refused`, `test_writes_off_switches_and_missing_keys_are_refused_by_mode_and_never_called`, `test_an_upstream_refusal_is_a_status_never_its_text_and_a_redirect_is_never_followed`, `test_the_execute_route_runs_an_action_admin_only_and_keeps_the_key_out_of_answers_rows_and_logs`, `test_the_keyless_probe_of_a_loopback_https_connector_trusts_the_connector_ca`.
7. The web routes and pages: `tests/spec0046.test.ts` (boxes admin only, reads too; cross-origin `403`; bad ids, queries, bodies and shell characters `400` before any call; known codes with the app's sentence; key-shaped lines masked; a bad answer `502`; `connector_ids` through the rules, draft and answer; the coordination graph's `bound` edges and inspector; Run Action on GitHub and Obsidian cards only, refusing a viewer, a stranger and a climbing path before any call, and an answer still holding a key `502`; the watch panel for an admin and a viewer); `tests/workbench-ui.test.ts`; contract `workbench.test.ts` and `openapi.test.ts`; `harness.test.ts` (72 operations); CI's sign-in step (`503` while off, `401` without a session once on).
8. The cross-service proof: `scripts/e2e_loop_mcp_facts.py`'s check 12 (a connector bound through `serve`, an unsaved one refused, a live launch `503 boxes_disabled`, a dry run kept, read as `facts_reader`, refused `loop.box_events`).
9. `python3 scripts/check_docs.py` reports 0 violations; hub-mcp's suite on PostgreSQL 16, unchanged but for its copy of the schema.

### Manual (what the owner checks)

- [ ] On c1 with `--allow-live-boxes` and the RBAC above, Launch Box on `/agents` starts a Job in `hub-agents`, its log streams into the feed, `ls /workspace` answers in the terminal bar, and Stop Box removes the Job and NetworkPolicy.
- [ ] Run Action `list_prs` on a GitHub connector with a key in the vault answers the repository's open pull requests, and the change trail shows the run with no key.

## Not tested

- `[not tested]` A real Kubernetes API server, GitHub or Obsidian: the tests use loopback HTTPS mocks that answer as their documented APIs do (the exec WebSocket included).
- `[not tested]` A browser end-to-end run: the pages are tested rendered on the server; the screenshots for review were taken with headless Chromium against a real `serve` with live boxes on a loopback mock cluster and mock GitHub and Obsidian, and are not kept here.

## Exit path

- **Live boxes:** leave `--allow-live-boxes` off (the default): launches are dry runs and nothing reaches a cluster. To remove: `box_live.py`, its routes and `AgentBoxWatch.tsx`; `DROP TABLE loop.box_events, loop.box_executions` (export first). Jobs already applied end by their deadline and TTL.
- **Connector actions:** remove `connector_exec.py`, the `execute` route and `ConnectorRunAction.tsx`; connectors stay as spec 0042 left them.
- **Bindings:** `connector_ids_json` can be ignored (every reader treats a missing list as none) or dropped with `ALTER TABLE loop.workbench_agents DROP COLUMN connector_ids_json`.

## Points to (read when)

- [Spec 0042](0042-skills-marketplace-connectors-and-agent-box-builder.md): read for the Job, NetworkPolicy and connectors this runs.
- [Spec 0045](0045-ui-secret-vault-and-ontology-projection.md): read for the vault the connector keys come from.
- [Spec 0044](0044-acpx-meta-harness-leases-and-context-injection.md): read for the injected context the connectors join.
- [loop-engine's README](../../services/loop-engine/README.md#live-boxes-and-connector-actions): read for the settings and routes.
- [The web app reference](../reference/web-app.md#the-workbench-pages): read for the Box tab, the bindings and Run Action.

## Decision log

- 2026-12-06: the NetworkPolicy is applied before the Job and taken back when the Job is refused, so a pod never runs without it and a refused launch leaves nothing behind.
- 2026-12-06: exec over the API server's WebSocket, not a shell or a sidecar: the command is a list of words from an allowlist, so nothing a person types is ever interpreted by a shell.
- 2026-12-06: `log_lines_read` with compare and set, not timestamps: two readers polling at once never append a line twice, and a restart of loop-engine repeats nothing.
- 2026-12-06: box events are an admin's only, even through facts-db's reader, because a pod's log can hold what the agent saw.
- 2026-12-06: a connector's write is named and refused rather than left out, so the access mode is enforced in code and tested before any write exists.
