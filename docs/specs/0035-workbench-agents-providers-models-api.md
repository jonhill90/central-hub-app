---
id: SPEC-0035
kind: spec
title: The workbench's agents, model providers and models in loop-engine (loop.workbench_*), its /workbench/* API with a pinned provider probe and today's usage, and the web app's /api/v1/workbench/* proxy and contract
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #41, commit 3a94e36"
done-evidence: "PR #41, commit 3a94e36"
supersedes: []
superseded-by:
---

# Spec 0035: the workbench's persistence, API and proxy

## Context

The web app's workbench menu (spec 0034) has places for agents, model providers and models, but nothing keeps them. An agent's sheet is a read-only file (spec 0002), a model provider has nowhere to be named, and the policy gate's ledger (spec 0032) counts every model call with no way to see today's total. A page that edits these needs a store, an API and a proxy that keep the app's rules: off by default, reads for anyone signed in, changes for admins from the app's own pages, and no secret anywhere.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for the backend only, in three layers kept apart (AGENTS.md rule 9), with no new dependency:

- three mutable configuration tables in schema `loop`, added to `sql/loop_schema.sql` (and its hub-mcp copy) so `migrate` brings an older database up to date, with the run tables and ledgers left append-only;
- a store with a SQLite twin and strict checks in loop-engine, and `/workbench/*` routes on `serve` behind its bearer token, with a probe that tests a provider without reaching the network it runs in;
- the web app's `/api/v1/workbench/*`, under the security model of specs 0025 and 0026, in the OpenAPI contract and its tests.

A provider must never hold a key. It names where the key is kept (`secret_ref`) and may show a masked hint (`key_hint`); text that looks like a key is refused in both.

## Approach

### 1. The tables (`sql/loop_schema.sql`)

`loop.workbench_agents`, `loop.workbench_providers` and `loop.workbench_models`, created `IF NOT EXISTS` with the columns, defaults and CHECKs of the brief. `workbench_models.provider_id` references `workbench_providers` `ON DELETE CASCADE`, with an index. One more CHECK, `workbench_providers_no_key` (dropped `IF EXISTS` and added again with the same text), restates the store's rule of section 2 in SQL, so a row written around the store cannot hold a key either: `secret_ref` an upper-case variable or a path of segments with no key prefix and no long hex or token run, `key_hint` with no key prefix and at most 6 letters or digits. They have no trigger: a row changes in place. `services/mcp/tests/loop_schema.sql` stays the same file below its two-line header. `tests/loop_schema_before_0035.sql` keeps the file as it was, for the migration test.

### 2. The store (`src/loop_engine/workbench.py`, `PgWorkbenchStore`)

`WorkbenchStore` holds the checks, merging and answers; `SqliteWorkbenchStore` (standard library) and `PgWorkbenchStore` (in `pg_checkpoint.py`, still the only module importing psycopg) supply only their statements. Both take a clock, so tests fix "today".

- **Agents:** `list_agents`, `get_agent`, `upsert_agent(data, mode=create|update|upsert)`, `delete_agent`. A new agent needs `agent_id` and `display_name`; the rest take the schema's defaults, `handle` `@<agent_id>`. A change names only what changes and may name the `version` it read; a different version, or a change between the read and the write (the `UPDATE` matches the version read), is `WorkbenchConflict`. `version` grows by one with each change.
- **Providers:** `list_providers`, `get_provider`, `upsert_provider`, `delete_provider` (its models with it), `record_provider_probe(id, status, latency_ms)`. A change of `base_url` or `kind` is checked against the other's merged value and sets the status to `unknown` until the next probe. An answer adds `has_secret_ref`.
- **Models:** `list_models`, `get_model`, `upsert_model` (a provider that exists, else `WorkbenchInvalid`), `set_model_enabled`, `delete_model`.
- **Usage:** `usage_summary()` reads `loop.usage_ledger` (or the SQLite file's `usage_ledger`, which `SqliteWorkbenchStore` creates if missing so `SqliteUsageLedger` on the same file is what it reads) from midnight UTC to now: `calls`, `tokens_in`, `tokens_out`, `tokens_total`, `cost_usd` (the sum of reported costs as a 6-place decimal string; `null` when no call reported one, never `0`), `priced_calls`, `unpriced_calls`, `principals`, and `by_principal` (the 100 with the most tokens). PostgreSQL sums in one `GROUP BY` statement, costs as `NUMERIC`.

Every value is checked before any statement; a refusal is `WorkbenchInvalid` naming the field, never the value:

- ids: `^[a-z0-9][a-z0-9_-]{0,63}$`; a model id `^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,255}$`; a handle `@` and a slug;
- text: within its length, not only spaces where required, no `Cc` or `Cs` character (a NUL, an escape, a lone surrogate), but `soul_md` may hold tab, line feed and carriage return;
- numbers: whole, not booleans, from 0 to 2^31-1; `max_delegation_depth` 0 to 5; a cost limit `null` or 0 to 9999.999999 with at most 6 decimal places, never rounded;
- lists: at most 64 strings (`rules` 500 characters each, `skills` and `tools` 128), and at most 32 capabilities `^[a-z][a-z0-9_-]{0,31}$`;
- unknown fields refused, `api_key` among them;
- `secret_ref`: `null`, `env:<VARIABLE>` (upper-case letters, digits, `_`) or `openbao:<path>` (segments of letters, digits, `_`, `.`, `-`, none `.` or `..`), and nothing that looks like a key;
- `key_hint`: `null`, or 1 to 16 characters with at most 6 letters or digits, and nothing that looks like a key. Text looks like a key when it holds `sk-`, `sk_`, `ghp_`, `gho_`, `ghs_`, `ghu_`, `github_pat_`, `xox?-` or `Bearer ` at its start or after a separator, a run of 32 hex digits, or a run of 40 token characters;
- `base_url`: printable ASCII with no space or backslash, at most 512 characters, no user, password, query or fragment, a port from 1 to 65535. `https` to a host that is not local and, when it is an address, a public one by `safe_fetch.validate_public_ip`. Only an `ollama` provider may name loopback (`localhost`, `127.0.0.1`, `::1`) or a `*.svc.cluster.local` Service, over `http` or `https`. Stored without a trailing `/`.

### 3. The probe

`probe_provider(store, id, probe=default_probe)` re-checks the stored `base_url` and asks the kind's model list (`/v1/models`, `/models` or `/api/tags`) once, with no credential:

- not local: `safe_fetch(url, timeout=5, max_bytes=64 KiB, allow_truncated=True)`, so `https` only, every resolved address public, the connection pinned to the address checked, and no redirect;
- a local `ollama`: one `http.client` request to that loopback or cluster host, no redirect followed (`redirect_refused`).

An HTTP answer below 500 is `connected` (the server answered; with no key sent it says nothing of the key), 500 or above `degraded` (`server_error`), a `FetchError` `not_connected` with its code, anything else `not_connected` (`probe_error`), and an answer that is not a status `unknown`. It records `status`, `latency_ms` (`null` unless an answer came) and `last_checked_at`, and answers `{"provider_id", "status", "latency_ms", "http_status", "reason", "checked_at"}`: never the URL or the address reached. The probe is a parameter of `make_server`, so tests never reach the internet.

### 4. loop-engine's routes (`api.py`, `serve`)

`GET`/`POST /workbench/agents`, `GET`/`PUT`/`DELETE /workbench/agents/<id>`, `GET`/`POST /workbench/providers`, `PUT`/`DELETE /workbench/providers/<id>`, `POST /workbench/providers/<id>/test` (`{}` only), `GET`/`POST /workbench/models`, `PATCH` (`{"enabled": bool}` only)/`DELETE /workbench/models/<id>` and `GET /workbench/usage`. They sit behind `serve`'s bearer token like every path but `/healthz`. A known path with another method is `405`, any other path `404`; then `503` when `serve` has no workbench store; a query is `400`; an id is checked (`400`); a body is JSON of at most 64 KiB (`413`, `415`, `411`). A `POST` answers `201` with a `Location`; a `PUT` whose body names another id is `400`. `WorkbenchInvalid` is `400`, `WorkbenchNotFound` `404`, `WorkbenchConflict` `409`, `WorkbenchError` `503` with a fixed sentence. `serve` opens the workbench on its own database, per request: `SqliteWorkbenchStore` on the `--db` file, or `PgWorkbenchStore` on `--pg-dsn-env`'s DSN, so a database migrated after the start serves it at once.

### 5. The web app (`src/lib/workbench-control.ts`, `src/app/api/v1/workbench/`)

Eight route files call `respondWorkbench(req, op, id)`. Each request is one call through `loop-control.ts`'s `call`, now exported with a method parameter and otherwise unchanged, so the setting (`LOOP_ENGINE_API_URL`), token file, redaction, 10-second timeout, no redirect and 256 KiB answer cap are spec 0025's. In order, each refusal making no call:

1. off: `503` `loop_control_not_configured`, for anyone; the sign-in proxy lets every `/api/v1/workbench` path through while the setting is unset;
2. a change (`POST`, `PUT`, `PATCH`, `DELETE`) not from this site: `403` `forbidden_cross_origin` (spec 0025's `sameOrigin`: `X-Central-Hub-Action: 1`, a same-origin `Origin` and `Sec-Fetch-Site`);
3. no valid `hub_session`: `401` `sign_in_required`; for a change, no group in `LOOP_ENGINE_ADMIN_GROUPS` (default `lab-admins`): `403` `forbidden_admin_required`;
4. a query, an id or a body loop-engine would refuse: `400` `bad_request`, with a sentence naming the field. The checks restate section 2 (not imported), but `base_url` must name a host, not an address literal;
5. the call. A success is `{"ok": true, "status", "result"}`, the result rebuilt from the fields the contract names, each checked: a field not named is dropped, and a value out of shape (a `secret_ref` that looks like a key among them) is `502` `loop_api_bad_response`. A refusal is `{"error", "reason", "status"}` with the app's fixed sentence for the reason (`WB_REASONS`), never loop-engine's text, its URL or the token.

`openapi/hub-api.yaml` gains the eight paths (fifteen operations, the changes' summaries saying "admins only"), their schemas and shared refusal responses; `src/lib/api-surface.ts` is regenerated from it, so `/harness` lists them. CI's `app` job checks the built app: off, `503` for a workbench read and change without a session; on, `401`.

## Acceptance criteria

1. The checks accept a reference, a masked hint, `https` to a named or public host and a local `ollama`, and refuse a key as `secret_ref` or `key_hint` (in any position the brief names), an unmasked hint, `http` to a public host, loopback or a cluster Service for a kind other than `ollama`, a private, link-local or metadata address, a user, query, fragment, backslash or bad port, an unknown field, a NUL or control character, a negative or boolean limit, a delegation depth of 6, and a cost with 7 decimal places; no refusal repeats the value. Tests: `services/loop-engine/tests/test_workbench.py::test_a_secret_ref_names_where_a_key_is`, `::test_a_secret_ref_that_is_a_key_or_not_a_reference_is_refused_and_not_echoed`, `::test_a_key_hint_is_masked`, `::test_a_key_hint_that_is_a_key_or_shows_too_much_is_refused`, `::test_a_base_url_is_https_or_a_local_ollama`, `::test_a_base_url_that_could_reach_the_network_it_runs_in_is_refused`, `::test_an_agent_with_a_bad_field_is_refused_naming_the_field_not_the_value`, `::test_a_new_agent_takes_the_defaults_and_its_handle_from_its_id`, `::test_a_provider_with_a_bad_field_is_refused`, `::test_a_model_with_a_bad_field_is_refused`.
2. On SQLite and on PostgreSQL 16: an agent is made with its defaults at version 1, changed with its version growing by one and its other fields kept, refused for a stale version, a taken id or a missing agent, and deleted; a provider keeps `secret_ref` and `key_hint`, its status goes to `unknown` on a new `base_url`, a kind change that its URL does not allow is refused, and deleting it deletes its models; a model of no provider is refused, and one is switched off, replaced and deleted. Tests: `::test_an_agent_is_made_read_changed_with_its_version_and_deleted`, `::test_a_provider_keeps_a_reference_never_a_key_and_its_models_go_with_it`, `::test_a_model_belongs_to_a_provider_and_is_switched_on_and_off`, each run on both stores; `::test_the_sqlite_workbench_shares_a_checkpoint_file_without_touching_its_tables`.
3. Usage, on both stores, is honest zeroes and a `null` cost on an empty ledger. Otherwise it sums today's rows only (not yesterday's, not after now) by principal, with `cost_usd` the sum of reported costs, `null` for a principal that reported none, and `priced_calls` and `unpriced_calls`. Tests: `::test_usage_is_honest_zeroes_and_no_cost_when_the_ledger_is_empty`, `::test_usage_sums_todays_ledger_by_principal_and_says_which_calls_reported_no_cost`.
4. On PostgreSQL 16, the CHECKs refuse a bad row written around the store: a raw key as `secret_ref`, or one after `openbao:` or in a path, a lower-case `env:` name, a `..` segment, a 17-character `key_hint`, or one that shows 7 letters or digits or starts `Bearer ` or `ghp_`, a bad kind, status, latency, id, handle, JSON shape, delegation depth, limit, cost, box target or version, and a model of no provider. The workbench tables have no trigger and change in place, while `loop.usage_ledger`, `loop.steps`, `loop.events` and `loop.rag_retrievals` still refuse `DELETE` or `TRUNCATE`. The store refuses a DSN with a password, a database with only the pre-0035 schema, and a lost connection, without repeating the password. A good reference and hint written straight to the table are taken. Tests: `::test_postgres_checks_refuse_a_bad_workbench_row`, `::test_postgres_takes_what_the_store_takes`, `::test_the_workbench_tables_change_in_place_and_the_ledgers_stay_append_only`, `::test_the_pg_store_refuses_a_password_a_schema_without_its_tables_and_a_lost_connection`.
5. `loop-engine migrate` runs three times over a database made by `tests/loop_schema_before_0035.sql` holding a run, a step, a steer, a usage row and a retrieval document. It keeps every one, gains the three tables, keeps the workbench rows written after the first migration, and ends with the same columns, defaults, indexes, triggers and constraint definitions as a new database. The schema parity tests include the three tables. Tests: `::test_migrate_three_times_over_a_pre_0035_schema_keeps_every_row_and_adds_the_workbench`, `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file`, `tests/test_loop_schema_pg.py::test_columns_match_the_sqlite_store`, `tests/test_loop_schema_pg.py::test_the_schema_applies_cleanly_on_postgres_16`, and `tests/test_migrate_and_facts_emit.py`'s migrate tests (14 triggers, eleven tables).
6. The probe asks the kind's model list with no credential. A local `ollama` answering 200 or 401 is `connected` with its latency, 503 is `degraded`, and a redirect is `not_connected` `redirect_refused`. A provider whose name resolves to a metadata address is `not_connected` `ssrf_blocked`, through `safe_fetch`. The public probe asks `https` only, with a 64 KiB cap. A probe that raises anything else is `probe_error`, and one that answers no status `unknown`. No answer names the URL or the address. Tests: `::test_a_local_ollama_probe_asks_its_model_list_follows_no_redirect_and_records_what_it_found`, `::test_a_probe_goes_through_safe_fetch_so_a_private_address_is_refused_and_recorded`, `::test_the_public_probe_asks_https_only_with_a_bounded_body_and_the_kinds_model_list`, `::test_a_probe_that_raises_anything_else_is_not_connected_never_an_error`.
7. `serve`'s `/workbench/*` makes, reads, changes, probes and deletes over HTTP on both stores, with `201` and `Location` for a new row and a model id with `/` as `%2F`. It refuses unknown paths (`404`), other methods (`405`), a query, a bad id or body, an id changed by a `PUT`, a probe body and a model of no provider (`400`), a large body (`413`) and a non-JSON type (`415`), without echoing a key or address. It needs the bearer token (`401`), is `503` without a workbench store or when the store fails (a fixed sentence), and `serve` opens it on its own `--db` file or DSN. Tests: `::test_the_workbench_routes_make_read_change_probe_and_delete`, `::test_the_workbench_routes_refuse_bad_paths_methods_bodies_and_keys_without_echoing_them`, `::test_the_workbench_needs_the_token_and_is_off_without_a_store`, `::test_serve_opens_the_workbench_on_its_own_database`.
8. The web app's fifteen operations, against a live loopback mock of loop-engine, answer `503` with no call while off, for anyone. An admin reaches loop-engine with the token, method and path, and gets the answer kept to the contract. A viewer may read and gets `403` for each change, signed out or a bad cookie is `401`, and a change from another site or without the action header is `403`, all with no call. A bad id, query or body is `400` with no call and no key or address echoed. loop-engine's refusals come back as fixed sentences without its text, URL or token. A field not named is dropped, and a bad value is `502`, a `secret_ref` that is not a reference or a `key_hint` that shows too much among them. The sign-in proxy lets every workbench path through while off and needs a session once on. The restated checks agree with section 2. Tests: `services/web/tests/workbench-control.test.ts` (each `it` of "the workbench routes (spec 0035)" and "the workbench's checks, restated from loop-engine (spec 0035)").
9. `openapi/hub-api.yaml` has the eight paths with exactly their methods, `src/lib/api-surface.ts` is its copy with the ten changes marked admin, and `/harness` counts 33 operations. Against the built app, each operation answers `503` valid against `WorkbenchError` while off, another method `405` and another path `404`. The request schemas refuse a key, an unmasked hint, a URL with a user, query or address literal, and unknown fields. The answer schemas refuse a key, a probe's URL or address, a `0` cost for "none reported", and unknown fields. CI's `app` job checks `503` off and `401` on for workbench paths. Tests: `services/web/contract/openapi.test.ts`, `services/web/contract/workbench.test.ts`, `services/web/tests/harness.test.ts::the harness catalog (spec 0030)`, and CI's "Sign-in is enforced by the built app" step.
10. No dependency is added (`package.json`, `package-lock.json`, each `pyproject.toml` and `uv.lock` unchanged). hub-mcp's copy of the schema is the same file (CI's `docs` job), and hub-mcp's tests and `scripts/e2e_loop_mcp_facts.py` pass with the three tables in schema `loop`. Every doc passes `python3 scripts/check_docs.py`, `scripts/check-links.py` and `python3 -I docs/reference/images/build.py --check`.

### Manual (what the owner checks)

- [ ] With `serve --pg-dsn-env` on a scratch database after `migrate`, `curl -H "Authorization: Bearer ..." -X POST -H 'content-type: application/json' -d '{"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic", "base_url": "https://api.anthropic.com", "secret_ref": "env:ANTHROPIC_API_KEY"}' .../workbench/providers` answers `201`, and `POST .../workbench/providers/anthropic/test` with `{}` answers `connected` (the API answers 401 without a key).

## Not tested

- `[not tested]` A real provider over the internet: the tests' probes are a loopback server, an injected resolver, or a parameter. The default probe's `safe_fetch` path is spec 0033's, tested there.
- `[not tested]` Resolving a `secret_ref`: nothing reads the key yet. A later spec that calls a provider reads it from OpenBao or the environment at call time and never stores it.
- `[not tested]` A page: this spec is the backend; the workbench's screens are a later spec.

## Exit path

Each layer goes on its own:

- **The web app's proxy:** delete `src/lib/workbench-control.ts`, `src/app/api/v1/workbench/`, the workbench paths and schemas in `openapi/hub-api.yaml` (then regenerate `src/lib/api-surface.ts`), the `isWorkbenchPath` line in `src/proxy.ts` and the tests. Nothing else uses them.
- **loop-engine's routes and store:** delete `workbench.py`, `PgWorkbenchStore`, the `/workbench/*` routes in `api.py` and `_workbench_factory` in `cli.py`. Then `DROP TABLE loop.workbench_models, loop.workbench_providers, loop.workbench_agents` (export first with `pg_dump -t 'loop.workbench_*'`) and delete their block from `sql/loop_schema.sql` and hub-mcp's copy. No other table refers to them.

Replacing it: any service that answers the same `/workbench/*` routes and bodies can stand behind `LOOP_ENGINE_API_URL`; the contract tests and the web app's checks say what it must keep, above all that a provider holds a reference to its key, never the key.

## Points to (read when)

- [Spec 0025](0025-web-loop-control-actions.md): read for the security model the proxy reuses (the setting, origin, admin group, token, redaction).
- [Spec 0032](0032-ai-policy-budget-and-delegation-gate.md): read for the usage ledger `usage_summary` reads, and the policy fields an agent's limits mirror.
- [Spec 0033](0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md): read for `safe_fetch`, the probe's path to a public provider.
- [The loop-engine README](../../services/loop-engine/README.md#the-workbench): read for the routes and fields.
- [The web app reference](../reference/web-app.md#the-workbench-optional-off-by-default): read for the proxy's rules.

## Decision log

- 2026-12-04: a probe answer below 500 counts as `connected`, a 401 included, since the probe sends no key and so proves only that the provider answers; checking a key waits for the spec that resolves `secret_ref`.
- 2026-12-04: the web app refuses an address literal in `base_url` and takes names only, while loop-engine also takes a public address; the app's rule is the narrower one, and loop-engine checks again.
- 2026-12-04: an `env:` reference names an upper-case variable, which rules out most keys by their shape before the key-like checks run; `openbao:` paths are segments, so `openbao:kv/risk-models` is not taken for an `sk-` key.
- 2026-12-04: `PATCH /workbench/models/<id>` takes only `enabled`, as the brief's `set_model_enabled`; a model's other fields change through `upsert_model` in the library, not yet over HTTP. There is no `GET /workbench/providers/<id>`; the list holds every field.
- 2026-12-04: on review, the table gained `workbench_providers_no_key`, the store's no-key rule in SQL, beside the brief's own CHECKs, and the web app's answer check applies the request rules to `secret_ref` and `key_hint`, so neither a write around the store nor an odd answer can carry a key.
- 2026-12-04: an agent's `PUT` takes an optional `version`, so two editors cannot overwrite each other unseen; without it the change applies to the version it finds.
