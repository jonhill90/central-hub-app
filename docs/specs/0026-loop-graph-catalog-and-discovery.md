---
id: SPEC-0026
kind: spec
title: Five loop graphs, loop-engine's GET /graphs, hub-mcp's loop_graphs and the /runs graph picker
status: done
created: 2026-12-03
updated: 2026-12-06
accepted-evidence: "PR #30, commit 0b3adab"
done-evidence: "PR #30, commit 0b3adab"
supersedes: []
superseded-by:
---

# Spec 0026: the loop graph catalog and its discovery

## Context

loop-engine shipped three starter graphs ([spec 0016](0016-loop-engine-graph-schema-and-validator.md)), and `loop-engine serve --graphs-dir` starts a run of any graph file in that folder ([spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)). But nothing could list that folder: an agent using `loop_start` ([spec 0024](0024-hub-mcp-loop-control-tools.md)) and an admin using the start form on `/runs` ([spec 0025](0025-web-loop-control-actions.md)) had to know a file name already. This slice adds two graphs, one read route on `serve` that lists the folder, a read-only hub-mcp tool and a web route that pass it on, and a picker in the start form. It deploys nothing: no host, chart, role or grant changes.

### What and why

The owner's brief for this slice, on 2026-12-03, asked for two more graphs (a research loop that verifies its sources, and a security audit whose blind three-judge panel fails closed), for `GET /graphs` on `serve` returning safe summaries and never a path, for a read-only `loop_graphs` hub-mcp tool open to viewers and admins, and for a graph dropdown in the start form that falls back to the text box. Discovery is a read: anyone who may see the runs may see what can be run; only starting one stays admin-only.

## Approach

### 1. Two new graphs (five in all)

Both are `loop-engine-graph/v1`, pass V01 to V08, and dry-run cleanly from the command line and in CI's network-less step. File names follow the starters' `kebab-case-loop.json`.

| File | Shape |
|---|---|
| `deep-research-verify-loop.json` | `gather` (worker) → `synthesize` (worker) → `citations` (script `citations_resolve`: every citation resolves and its quote is in its source) → `verify_panel`, two blind judges `source_check` (`source_fidelity`) and `counter_check` (`counter_evidence`), `join: all`. `PASS` → `deliver_report`; `FAIL` → `gather`, at most 2 more rounds, then `unverifiable`; a citation `FAIL` → `synthesize`, at most 2 more, then `unverifiable`; anything else (`BLOCKED`, `ESCALATE`) → `unverifiable`, an `ask` (deliver marked unverified, `YES`, or abort, `NO`). |
| `high-risk-security-audit-loop.json` | `scan` (script `security_scan`) → `risk` (diamond on every known `touches.*` fact, computed from the diff). `NO` → `audit_panel`, `YES` → `high_risk_panel`; both are the blind three judges `security`, `privacy` and `least_privilege`, `join: all`. `audit_panel` `PASS` delivers; `high_risk_panel` `PASS` goes to `signoff`, an `ask`, so a person signs off every high-risk change. A panel or scan `BLOCKED` aborts `audit_blocked` (fail closed, never to a person who could wave it through); `ESCALATE` goes to `signoff`; `FAIL` → `remediate` (worker) → `scan`, at most 2 more rounds, then `findings_unresolved`. |

A dry run of the audit with a high-risk path stops at `signoff` (`PAUSED_ASK`, exit 3) by design, so CI's dry-run loop now takes exit 3 as a clean stop for the `--changed-file hosts/x.yaml` pass; any other non-zero exit still fails it.

### 2. `GET /graphs` on `loop-engine serve`

Behind the same bearer token as every route but `/healthz` (`401` without it). `GET` only (`405` otherwise), no query (`400`), no sub-path (`404`).

- Without `--graphs-dir`: `200 {"graphs": [], "graphs_dir_configured": false}`.
- With it: `200 {"graphs": [...], "graphs_dir_configured": true}`, one entry per file, sorted by name, at most 200. A file is listed when its name is a plain graph file name (`GRAPH_FILE`, the one `POST /runs` takes), it is a file, it sits directly in the folder, and it does not resolve out of it (a link inside the folder to a file in it is listed; a link out, a subfolder and its files are not).
- A valid graph: `{"name", "valid": true, "id", "description", "node_count", "max_rounds"}`, where `id` is its `graph` field and `max_rounds` the largest `max_rounds` on any one edge (0 for none).
- Any other file (bad JSON, failing V01 to V08, over 1 MiB, unreadable): `{"name", "valid": false, "error_codes": ["V01", ...]}`. Codes only: a diagnostic's message can quote the file, and a file that fails V08 holds what looks like a secret.
- No answer holds a path, the folder's name or file text beyond a valid graph's own description, which V08 has checked.

`Dispatcher.catalog()` in `dispatch.py` builds the list from the same file walk `POST /runs/<id>/resume` uses (`graph_files()`), and validates with the existing validator.

### 3. hub-mcp's `loop_graphs()`

One `GET /graphs` through `loop_control.py`'s existing call: no proxy, no redirect followed, a 10-second timeout, at most 256 KiB read, the bearer token from `HUB_MCP_LOOP_API_TOKEN_FILE`, and the token, URL and token path redacted wherever they appear. Never an import of loop-engine (AGENTS.md rule 9).

- Unset `HUB_MCP_LOOP_API_URL`: `{"available": false, "reason": "loop_control_not_configured"}`, no call.
- The caller: read-only, so any signed-in caller hub-mcp admits (`HUB_MCP_ALLOWED_GROUPS`, `lab-viewers` and `lab-admins` by default) may call it; `HUB_MCP_ADMIN_GROUPS` does not apply. Without a token the HTTP app answers `401` before any tool, as for every tool. A request served by an HTTP app with no caller is `forbidden_sign_in_required`.
- Otherwise `{"available": true, "ok": true, "status": 200, "result": <loop-engine's answer>}`, or loop-engine's refusal as for the control tools; an answer without a `graphs` list is `loop_api_bad_response`.

hub-mcp now has 14 tools. `hub_orient` lists `loop_graphs` only in mode `read+loop-control`, as the control tools, and stays within 6,000 bytes. `hub_mcp.smoke` expects the 14 tools and still calls only `hub_orient` and `graph_stats`.

### 4. The web app: `GET /api/v1/runs/graphs` and the picker

`GET /api/v1/runs/graphs` (a static segment, matched before `/api/v1/runs/{runId}`, so a run named `graphs` has no detail route) calls `GET /graphs` through `src/lib/loop-control.ts`'s existing call, which now sends a bodiless `GET` when given no body.

| Status | Body | When |
|---|---|---|
| `503` | `loop_control_not_configured` | `LOOP_ENGINE_API_URL` unset; no call, no cookie read, whoever asks. The sign-in proxy lets this `GET` through while unset, as the four control `POST`s. |
| `401` | `sign_in_required` | no valid session, once it is set (the proxy answers first, the route again) |
| `200` | `{"ok": true, "status": 200, "result": {"graphs_dir_configured", "graphs"}}` (`LoopGraphsResult`) | any valid session, `lab-viewers` or `lab-admins` |
| `502`, `503`, `504` | as the control routes | loop-engine unreachable, redirecting, refusing the token, answering without a graph list, unavailable or slow |

No `X-Central-Hub-Action` header is needed: it changes nothing. The route passes on only the named fields, each checked (`graphList`): a name that is not a plain graph file name is dropped; an `id` that is not a graph id, a negative or fractional count, an invalid graph's description and any unknown field are left out; a description has control characters replaced and is clipped to 500 characters.

On `/runs`, the start form (still shown only to an admin while loop control is on) gets the valid graphs from the server page (`startGraphs()` in `src/app/runs/control.ts`, which calls the same `graphChoices()`). With one or more it is a `<select name="graph">` of `name (id)` options, the first chosen, with the chosen graph's description under it; with none, or when the list cannot be had, it is the text box it was. A viewer's page asks loop-engine nothing.

## Components (STD-0006)

None added. `pyproject.toml`, `uv.lock`, `requirements.txt`, `package.json` and `package-lock.json` are unchanged in all three services.

## Out of scope

- Live runs, and the executors the new graphs name: `citations_resolve` and `security_scan` need a command bound by `--checks` for a live run, and the judges' models need routes; dry runs need neither.
- Reading a graph's nodes or edges through the API; the summary is all that is listed.
- Per-graph permissions, and deploying anything.

## Acceptance criteria

### Automated

1. Both new graphs pass `loop-engine validate --validate-only` and the JSON Schema, with the three starters: `tests/test_cli.py::test_starter_graphs_exit_0` and `test_json_output_for_valid_graphs` (now five) and `tests/test_schema.py::test_jsonschema_accepts_starter_graphs` (parametrized over every file in `graphs/`); CI's step "Validate and dry-run the starter graphs with no network and no package" dry-runs all five, with and without a high-risk path.
2. The research graph delivers only after the citations script and both verifiers pass, retries within its bounds, and asks a person when the claims cannot be verified: in `services/loop-engine/tests/test_graph_catalog.py`, `test_research_delivers_only_after_citations_and_both_verifiers_pass`, `test_research_retries_a_failed_verification_twice_then_asks_a_person`, `test_research_retries_then_delivers_when_verification_passes_on_a_later_round`, `test_research_asks_a_person_when_the_claims_cannot_be_verified` and `test_research_citation_failures_resynthesize_within_bounds`.
3. The audit graph's low-risk change passes the three-judge panel without a person, a high-risk change needs sign-off, any blocked judge or scan aborts, and findings are remediated within bounds: `test_a_low_risk_change_passes_the_blind_three_judge_panel_and_delivers_without_a_person`, `test_a_high_risk_change_needs_a_persons_signoff_after_the_panel`, `test_any_blocked_judge_fails_the_audit_closed`, `test_a_blocked_scan_fails_closed_and_an_escalating_judge_asks_a_person` and `test_audit_findings_are_remediated_within_bounds_then_abort`.
4. The catalog lists the five graphs with exact summaries, flags bad JSON, a V08 graph and an oversized file by codes only, skips a non-graph name, a subfolder and a link out, lists a link in, and holds no path or secret: `test_the_catalog_lists_valid_graphs_and_flags_invalid_ones_without_their_text`.
5. `GET /graphs` without `--graphs-dir` is an empty unconfigured list: `test_get_graphs_without_a_graphs_dir_is_an_empty_unconfigured_list`; it needs the bearer token and takes only a plain `GET`: `test_get_graphs_is_behind_the_bearer_token_and_read_only`; the `serve` command as a process lists all five valid graphs: `test_the_serve_command_lists_the_five_starter_graphs`. With `LOOP_ENGINE_REQUIRE_PG=1`, every earlier loop-engine test passes too.
6. hub-mcp, in `services/mcp/tests/test_loop_control.py`: unset, no call: `test_loop_graphs_unconfigured_answers_not_configured_and_makes_no_call`; one bodiless `GET` with the token lists five graphs: `test_loop_graphs_lists_all_five_graphs_with_one_get_over_loopback`; `lab-viewers` and `lab-admins` are both admitted: `test_loop_graphs_admits_viewers_and_admins`; a missing caller under an HTTP app is refused: `test_loop_graphs_refuses_a_missing_caller_under_an_http_app`; redaction: `test_loop_graphs_redacts_the_token_url_and_token_path`; a bad shape, a wrong token and a redirect: `test_loop_graphs_refuses_an_answer_without_a_graph_list` and `test_loop_graphs_maps_a_wrong_token_and_a_redirect_to_fixed_reasons`; over real OIDC a viewer and an admin read the five graphs and no token is `401`: `test_loop_graphs_over_oidc_viewers_and_admins_read_it_and_no_token_is_401`.
7. hub-mcp registers 14 tools and `loop_graphs` takes no argument: `test_the_server_registers_the_control_tools_and_loop_graphs`; the smoke client expects 14 and calls no control tool: `test_smoke_passes_in_loop_control_mode_and_calls_no_control_tool`; `hub_orient` lists it only when configured and stays within budget: `test_unconfigured_tools_answer_not_configured_and_make_no_call` and `test_configured_healthz_and_orient_say_read_plus_loop_control`. With `HUB_MCP_REQUIRE_PG=1`, every earlier hub-mcp test passes.
8. The web route, in `services/web/tests/loop-graphs.test.ts`: off is `503` with no call for anyone (`answers 503 loop_control_not_configured with no call while loop control is off, whoever asks`); no session is `401` (`answers 401 sign_in_required with no call without a valid session`); a viewer and an admin get the five graphs from one bodiless `GET` (`lists all five graphs to a lab-viewers and a lab-admins session, with one bodiless GET carrying the token`); only named, checked fields pass and nothing secret (`passes on only the named fields, checked, and never the token, URL or a path`); caps and `502` reasons (`caps the list and maps a bad shape, a refused token and a redirect to 502 with fixed reasons`); the proxy lets the `GET` through only while off (`lets the GET through to its 503 while loop control is off, and needs a session once it is on`); CI's step "Sign-in is enforced by the built app" checks `503` off and `401` on, without a session.
9. The picker: a select with descriptions, or the text box when the list is empty or unavailable (`offers a select of the graphs, the first chosen, with its description shown`, `falls back to typing a file name when the list is empty or unavailable`); on the page, an admin gets the valid graphs, a viewer's page asks nothing, and an unreachable loop-engine falls back: `tests/runs-control-page.test.ts` `offers an admin a picker of loop-engine's valid graphs (spec 0026), and a text box when it cannot list them`.
10. The OpenAPI file has `GET /api/v1/runs/graphs`: `contract/openapi.test.ts`; against the built app it is `503` valid against `LoopControlError`, `405` for other methods, and `LoopGraphsResult` takes five graphs and refuses a path or an unknown field: `contract/loop-control.test.ts` "GET /api/v1/runs/graphs (spec 0026)".
11. Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py` in CI's `docs` job.

### Manual (what the owner checks)

- [ ] Run `loop-engine serve --graphs-dir graphs` on loopback with a token, and the web app with sign-in and `LOOP_ENGINE_API_URL` set; signed in as an admin, pick `deep-research-verify-loop.json` on `/runs` and start its dry run; ask `loop_graphs` from a harness signed in as a viewer.

## Not tested

- `[not tested]` A live run of either new graph: their checks and judge models are bound only by a deployment.
- `[not tested]` The picker in a real browser; its HTML is checked by rendering.
- `[not tested]` A real Keycloak session; the tests sign their own tokens and seal their own cookies.

## Exit path

Removing this slice: delete the two graph files, `Dispatcher.catalog`, `graph_files` (inline it back into `graph_for`) and `_entry` in `dispatch.py`, the `/graphs` branch in `api.py`, `tests/test_graph_catalog.py`, and CI's `|| [ $? -eq 3 ]`; in hub-mcp, `loop_control.graphs`, the `admin` argument of `_check_caller` and `_control`, the `GET` branch of `_call`, the `loop_graphs` tool, its `orient` line and smoke entry, and its tests (the tool counts back to 13); in the web app, `src/app/api/v1/runs/graphs/`, the graph-list block and `GET` branch in `src/lib/loop-control.ts`, `isGraphsGet` in `src/proxy.ts`, `startGraphs`, `GraphField` and the `graphs` prop, the `.run-graph-description` style, the operation and two schemas in `openapi/hub-api.yaml`, `tests/loop-graphs.test.ts`, the picker test, the contract block and CI's two `runs/graphs` lines. Unsetting `LOOP_ENGINE_API_URL` or `HUB_MCP_LOOP_API_URL` turns the routes and the tool off without a change. Replacing it: any listing of the graphs folder, or a typed file name as before.

## Points to (read when)

- [loop-engine's README](../../services/loop-engine/README.md): read for `serve` and the five graphs.
- [hub-mcp's README](../../services/mcp/README.md): read for `loop_graphs` beside the control tools.
- [The web app reference](../reference/web-app.md): read for the route and the picker.
- [Spec 0023](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md), [spec 0024](0024-hub-mcp-loop-control-tools.md) and [spec 0025](0025-web-loop-control-actions.md): read for the routes, tools and forms this extends.

## Decision log

- 2026-12-03: the new graphs are named `deep-research-verify-loop.json` and `high-risk-security-audit-loop.json`, not the brief's `snake_case` names, to match the starters' `kebab-case-loop.json` and their `graph` ids, whose pattern allows no `_`.
- 2026-12-03: listing is a read, so viewers may list the graphs in hub-mcp and the web app; starting one stays admin-only. Both still need a sign-in, and both are off with loop control off.
- 2026-12-03: an invalid graph is listed with its codes only, never its messages or description: a V08 file holds what looks like a secret, and a message can quote the file.
- 2026-12-03: the audit's `BLOCKED` aborts instead of asking a person, so a scanner or judge that cannot finish never becomes a sign-off; `ESCALATE` asks, since a judge chose to.
- 2026-12-03: CI's dry-run loop takes exit 3 (`PAUSED_ASK`) for the high-risk pass only, because a person's sign-off is that graph's designed stop; the plain pass must still end `DELIVERED`.
- 2026-12-03: the web route answers `503` while off, as the control routes do, instead of `200` with an empty list, so one rule covers every loop route and the start form, shown only while on, never meets it.
