---
id: SPEC-0024
kind: spec
title: hub-mcp's opt-in, admin-only loop control tools, loop_start, loop_steer, loop_approve and loop_resume
status: done
date: 2026-12-03
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #26, commit 2dddc2b"
done-evidence: "PR #26, commit 2dddc2b"
supersedes: []
superseded-by:
---

# Spec 0024: hub-mcp's opt-in, admin-only loop control tools

## Context

[Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) gave hub-mcp two reads of loop-engine's runs, and gave `loop-engine serve` a steer and an answer over HTTP; [spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md) added starting and resuming runs there. This slice lets an agent that already talks to hub-mcp do those four things through it, as four tools that call `serve`'s API. They are off unless a setting turns them on, and over HTTP with sign-in only an admin may use them. It deploys nothing: no host, chart, role or grant changes.

### What and why

An agent working in a session should be able to start a dry run of a graph, steer it, answer its question and resume it without a shell on the controller's machine. hub-mcp is already where agents sign in and read runs, so it is the place, but until now it changed nothing, and most of its callers are viewers. So the tools are opt-in for the whole server and admin-only for each caller, and with the setting off hub-mcp is the read-only server it was, call for call.

The owner's brief for this slice, on 2026-12-03, asked for these four tools in `services/mcp/`, talking to `serve` only over HTTP (never importing loop-engine, AGENTS.md rule 9), with the standard library only, failing closed: off by default with no network call, a viewer refused before any call, no redirect, proxy or leak of the URL or token.

## Approach

### 1. The tools

| Tool | Calls | Body |
|---|---|---|
| `loop_start(graph, run_id?, inputs?, dry_run=true, changed_files?)` | `POST /runs` | `{"graph", "dry_run", "run_id"?, "inputs"?, "changed_files"?}`; `changed_files` only when given |
| `loop_steer(run_id, message)` | `POST /runs/<run_id>/steer` | `{"message"}` |
| `loop_approve(run_id, answer)` | `POST /runs/<run_id>/answer` | `{"answer"}` |
| `loop_resume(run_id)` | `POST /runs/<run_id>/resume` | `{}`, so the resume is a dry run |

They are always listed (13 tools in all). Each answer is one of:

- `{"available": false, "reason": <code>}`: nothing reached loop-engine, or nothing came back from it. Codes: `loop_control_not_configured`, `forbidden_admin_required`, `loop_control_misconfigured`, `loop_api_unreachable`, `loop_api_timeout`, `loop_api_redirect_refused`, `loop_api_bad_response`.
- `{"available": true, "ok": true, "status": <2xx>, "result": <loop-engine's JSON object>}`, with the token, the URL and the token file's path replaced by `[redacted]` in every string and key, however deep.
- `{"available": true, "ok": false, "status": <code>, "reason": <code>, "detail"?: <loop-engine's sentence>, "errors"?: [...]}`: loop-engine refused. The reason maps its status: `400`, `405`, `411`, `413`, `415` `bad_request`; `401` `loop_api_unauthorized`; `403` `loop_api_forbidden`; `404` `not_found`; `409` `conflict`; `422` `invalid_graph` (with `errors`, at most 20); `429` `too_many_runs`; `503` `loop_api_unavailable`; any other `loop_api_error`. `detail` is clipped to 300 characters, with the token, the URL and the token file's path replaced by `[redacted]`.

Every code is fixed (`loop_control.REASONS`); none is built from an exception, a URL or a path.

### 2. The order of a call

1. **Off by default.** With `HUB_MCP_LOOP_API_URL` unset or empty, every tool answers `loop_control_not_configured` and makes no call, whatever its arguments. `/healthz` and `hub_orient` say `"mode": "read-only"`, and `hub_orient`'s `tools` does not list the four. With it set, both say `"read+loop-control"` and `hub_orient` lists them, still within its 6,000 bytes.
2. **The caller.** `auth.py` keeps the request's caller in a `contextvars.ContextVar`, set by the middleware and reset in its `finally`:
   - Over HTTP with sign-in on, `BearerAuthMiddleware` still lets in only `HUB_MCP_ALLOWED_GROUPS` (default `lab-admins,lab-viewers`) and stores the verified token's groups (leading `/` removed). A control tool then needs one of `HUB_MCP_ADMIN_GROUPS` (comma-separated, default `lab-admins`); a `lab-viewers` caller is answered `forbidden_admin_required`, before its arguments are checked and before any call. An empty `HUB_MCP_ADMIN_GROUPS` admits nobody.
   - The unauthenticated loopback app (`--allow-insecure-local`) marks its caller local, and stdio has no request at all; there is no token to ask either, so setting `HUB_MCP_LOOP_API_URL` is the opt-in, as the process's own user is for every other tool.
   - Once an HTTP app has been built in the process, a tool that finds no caller refuses (`forbidden_admin_required`) rather than taking itself for stdio.
3. **The arguments**, checked here, a bad one a tool error (`ValueError`, as the read tools do) and no call: `graph` matches `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.json$` with no `..`; `run_id` `^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`; `inputs` at most 32 names matching `^[a-z][a-z0-9_]{0,63}$`, each a string of at most 4,000 characters with no NUL; `dry_run` a boolean; `changed_files`, when given (`None`, or JSON `null` from a client, means not given: the key is left out of the body, so `serve` takes its default `[]`), the same rule as `serve`'s ([spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)), restated in `loop_control.py` rather than imported: a list (not a string or object) of at most 200 strings, each a relative path of 1 to 256 printable ASCII characters with no backslash, no leading `/` and no `..` segment, and only with `dry_run` true; `message` 1 to 2,000 characters, not only spaces, no NUL; `answer` exactly `YES` or `NO`.
4. **The setting**, read on each call, anything else `loop_control_misconfigured` and no call: `HUB_MCP_LOOP_API_URL` is `https://`, or `http://` to a loopback host (`127.0.0.1`, `localhost`, `::1`) or to a cluster Service (a host ending `.svc` or `.svc.cluster.local`, as `auth.py` allows for the JWKS), with no user, password, query or fragment; a path is kept as a prefix. `HUB_MCP_LOOP_API_TOKEN_FILE` names a file holding the bearer token (visible ASCII, at most 4,096 bytes, surrounding whitespace dropped), sent as `Authorization: Bearer <token>`; it is required for any host but loopback.
5. **One request**: `urllib.request` with an empty `ProxyHandler` (no proxy from the environment ever sees the token), a redirect handler that follows nothing (a `3xx` is `loop_api_redirect_refused`, so the token never goes where a redirect points), a fixed 10-second timeout, and at most 256 KiB read back. No log line holds the token or URL.

`hub_mcp.smoke` expects the 13 tools and either mode from `/healthz`, and still calls only `hub_orient` and `graph_stats`: it never calls a control tool.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock` and `requirements.txt` are unchanged; `loop_control.py` uses the standard library (`urllib.request`, `json`, `re`) and `auth.py` adds `contextvars`.

## Out of scope

- Deploying anything: the setting on c1, a Service for `serve`, its token as a Secret, a network policy.
- Live runs: `loop_resume` sends `{}`, so loop-engine resumes as a dry run; `loop_start` passes `dry_run: false` on, and the command line's `serve` answers it `403` (spec 0023).
- Cancelling a run, per-graph or per-person permissions, an audit trail in hub-mcp beyond loop-engine's own events.

## Acceptance criteria

### Automated

All in `services/mcp/`, run by CI's `hub-mcp` job with `HUB_MCP_REQUIRE_PG=1` against PostgreSQL 16 and by [its runbook](../runbooks/run-and-test-mcp.md); the tests in `tests/test_loop_control.py`:

- [ ] Unset, every tool answers `loop_control_not_configured` with no network call, even for a bad argument, and `hub_orient` says `read-only` without the four: `test_unconfigured_tools_answer_not_configured_and_make_no_call`; `/healthz` says `read-only` over HTTP: `test_unconfigured_healthz_and_orient_say_read_only_over_http`; set, both say `read+loop-control`, still in budget, with no call: `test_configured_healthz_and_orient_say_read_plus_loop_control`; the server lists the tools with `dry_run` defaulting to true and `changed_files` to `null`: `test_the_server_registers_the_control_tools_and_loop_graphs`.
- [ ] Over a real uvicorn server with `BearerAuthMiddleware` and signed tokens, a `lab-viewers` caller reads `loop_runs` and is refused `forbidden_admin_required` by all four control tools, with no request reaching the mock loop-engine: `test_a_viewer_reads_but_every_control_tool_is_refused_over_oidc`; a `lab-admins` caller runs all four, each `202`, with the bearer token sent: `test_an_admin_runs_all_four_control_tools_over_oidc`; an admin's bad argument is a tool error naming neither token nor URL, with no call: `test_an_admin_with_a_bad_argument_gets_a_tool_error_and_no_call`; the loopback app without sign-in runs them once configured: `test_the_unauthenticated_loopback_app_runs_control_tools_once_configured`.
- [ ] The caller rule: `HUB_MCP_ADMIN_GROUPS` decides, an empty list admits nobody: `test_admin_groups_decide_a_signed_in_caller`; a viewer is refused before argument checks: `test_a_viewer_is_refused_before_argument_checks_and_any_call`; a missing caller under an HTTP app is refused: `test_a_missing_caller_under_an_http_app_is_refused_not_taken_for_stdio`; the middlewares set and reset the caller, also when the app raises: `test_the_middlewares_set_the_caller_for_the_request_and_reset_it`.
- [ ] Against a live loopback mock of `serve` that checks `Authorization: Bearer <token>`: `loop_start` `202`, `loop_steer`, `loop_approve` `YES` and `loop_resume` `202`, with the exact paths and bodies: `test_start_steer_approve_resume_lifecycle_over_loopback`; `dry_run` defaults to true: `test_dry_run_defaults_to_true_and_false_is_sent_as_given`; `409`, `429` and `404` map to fixed reasons with no token, URL or token path in the answer: `test_loop_engine_refusals_map_to_fixed_reasons`; `422` with its problems: `test_invalid_graph_is_422_with_its_problems`; a backend echoing the token or URL is redacted, in a refusal and in a success: `test_a_backend_echoing_the_token_or_url_is_redacted`, `test_a_success_echoing_the_token_or_url_is_redacted_however_deep`; a wrong token is `loop_api_unauthorized`: `test_a_wrong_token_is_loop_api_unauthorized_and_not_echoed`.
- [ ] `301`, `302`, `307` and `308` are refused and the redirect's target gets no request: `test_redirects_are_refused_and_the_token_never_follows`; proxy variables are ignored: `test_no_proxy_from_the_environment_is_used`; a closed port is `loop_api_unreachable`: `test_an_unreachable_api_is_a_fixed_reason`; non-JSON, oversized or malformed HTTP answers (a garbled status line, a bad or cut-off chunked body) are `loop_api_bad_response`, and a refusal whose body is cut off keeps its status's reason: `test_a_non_json_oversized_or_malformed_answer_is_bad_response`.
- [ ] Bad `graph` (`../evil.json`, `a/b.json`, absolute, `..`, not `.json`, too long), `run_id`, `inputs`, `dry_run`, `changed_files` (a string, an object, a tuple, non-string items, 201 entries, `/etc/passwd`, `../secret`, `a/..`, a backslash, empty, 257 characters, NUL, newline, DEL, non-ASCII, or with `dry_run: false`), `message` and `answer` are refused with no call: `test_bad_arguments_are_refused_before_any_call`; `changed_files` goes into the body as given, `[]` included, up to 200 paths of 256 characters, and `None` sends no key: `test_changed_files_are_forwarded_as_given_and_omitted_when_none`; over OIDC an admin's `changed_files` is forwarded, and traversal, absolute or bare-string ones are tool errors with no call: `test_an_admin_forwards_changed_files_over_oidc`, `test_an_admin_with_a_bad_argument_gets_a_tool_error_and_no_call`; the limits are inclusive: `test_limits_are_inclusive`; a bad URL is `loop_control_misconfigured` with no call: `test_a_bad_url_is_misconfigured_with_no_call`; `https`, loopback and cluster Service URLs are accepted: `test_allowed_urls`; a host off loopback needs a readable, well-formed token file: `test_a_host_off_loopback_needs_a_token_file`; loopback needs none: `test_loopback_needs_no_token_file`.
- [ ] The smoke client passes against a server in `read+loop-control` mode, expects 13 tools, and sends loop-engine nothing: `test_smoke_passes_in_loop_control_mode_and_calls_no_control_tool`.
- [ ] Every earlier hub-mcp test passes; the four that count the tool list (`tests/test_hub_mcp.py::test_mcp_stdio_initialize_list_call`, `tests/test_http_auth.py::test_live_streamable_http_mcp_session`, `tests/test_orient.py::test_server_registers_hub_orient_with_no_arguments`, `tests/test_graph_read.py::test_server_registers_graph_tools`) now count 13.

### Manual (what the owner checks)

- [ ] Run `loop-engine serve --graphs-dir graphs` on loopback and `hub-mcp` over stdio with `HUB_MCP_LOOP_API_URL` set; from an agent, `loop_start` a starter graph and read it with `loop_run_detail`.

## Not tested

- `[not tested]` `HUB_MCP_LOOP_API_URL` over `https` with a real certificate, or to a cluster Service on c1; only loopback was served.
- `[not tested]` A real Keycloak token; the tests sign their own, as spec 0018's do.

## Exit path

Removing this slice: delete `src/hub_mcp/loop_control.py`, the four tools in `server.py`, `CONTROL_TOOLS` and `mode()` in `orient.py` (its `mode` back to `"read-only"`), the caller ContextVar, `LocalCallerMiddleware` and `mark_http_app_built` in `auth.py`, the four names and `MODES` in `smoke.py`, and `tests/test_loop_control.py`; set the four tool counts back to 9. Unsetting `HUB_MCP_LOOP_API_URL` turns it off without a change. Replacing it: any client of `serve`'s routes, such as `curl` or another MCP server with the same four tools.

## Points to (read when)

- [hub-mcp's README](../../services/mcp/README.md): read to turn the tools on.
- [Spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md) and [spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md): read for the routes and their refusals.
- [Run and test hub-mcp](../runbooks/run-and-test-mcp.md): read to run the checks CI runs.

## Decision log

- 2026-12-03: the tools are always listed, and answer `loop_control_not_configured` when off, so a front end sees one tool list whatever the setting and learns why a call did nothing.
- 2026-12-03: the caller's groups travel in a ContextVar rather than through the MCP SDK's request object, so the rule is in `auth.py` and `loop_control.py` alone; a missing caller under an HTTP app is refused, so a lost context fails closed.
- 2026-12-03: the caller is checked before the arguments, so a viewer learns nothing from argument errors.
- 2026-12-03: `loop_start` gained an optional `changed_files`, defaulting to `None` so an earlier call sends the same body; hub-mcp checks it with `serve`'s own rule before any call, so a bad path never leaves the process, and `serve` checks it again.
