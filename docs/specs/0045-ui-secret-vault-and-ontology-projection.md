---
id: SPEC-0045
kind: spec
title: A write-only secret vault behind /connect's key fields, ontology.json projected into loop.ontology_*, and every shipped spec's status reconciled
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner approval 2026-12-06: Decisions #3A and #8C, Audit #20"
done-evidence: "This spec's pull request, feat/spec0045-ui-vault-and-ontology-projection"
supersedes: []
superseded-by:
---

# Spec 0045: the secret vault, the ontology projection and the spec statuses

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). On c1, `secretVault.backend: k8s-secret`; the `openbao` backend is built but not used there; a key saved through `/connect` on c1 and the projection on c1's facts-db are not proven here. Manual checks below: 0 of 2 ticked.

## Context

Before this spec a provider's or connector's key reached loop-engine only as a reference an operator had already set up by hand: an `env:` variable in `serve`'s environment or an `openbao:` file the platform's OpenBao agent or a Kubernetes Secret volume rendered (specs 0038, 0042). `/connect` asked for that reference, so connecting a provider meant leaving the page, writing the key somewhere else and coming back to name it; the owner's earlier app asked for the key itself and tested it at once. The ontology (spec 0041) was a JSON file in git, copied to hub-mcp and the web app, but nothing in facts-db's database said which kinds and predicates exist, so a SQL reader of the fact graph could not join on them. And every spec from 0001 to 0044 still read `status: proposed`, though each had shipped (Audit #20).

The owner approved, on 2026-12-06, Decisions #3A (a write-only vault behind `/connect`) and #8C (`ontology.json` stays the source; the database holds a generated projection), and Audit #20, as this spec. No third-party part is added.

### What and why

- **A key is pasted once and never shown again.** The web app sends it to loop-engine, which writes it to the vault and answers only where it is (`vault:<namespace>/<slug>`) and, for a long key, its last four characters. Rows, answers, logs and the change trail never hold it.
- **The vault is swappable.** OpenBao KV v2, one Kubernetes Secret, or a local folder; off unless named, so existing deployments behave as before.
- **The ontology has one source.** `ontology.json` in git; the database's tables are rebuilt from it whenever its sha256 changes, and say which sha256 they hold.
- **A spec's status says what happened.** A shipped spec is `done` and names the commit that built it.

## Approach

### 1. The vault (`services/loop-engine/src/loop_engine/secret_vault.py`, standard library only)

- A reference is `vault:providers/<slug>` or `vault:connectors/<slug>`, the slug a workbench slug (`^[a-z0-9][a-z0-9_-]{0,63}$`).
- `LOOP_ENGINE_VAULT_BACKEND` (or `serve --vault-backend`) is one of:
  - `disabled`, the default: writes are `503 vault_disabled`, a `vault:` reference resolves to nothing.
  - `file`: `LOOP_ENGINE_VAULT_DIR`, folders `0700`, files `0600`, each written to a temporary file, synced and renamed over the old one (`os.replace`); a link or a non-directory on the way is refused, never followed.
  - `k8s-secret`: one Secret (`LOOP_ENGINE_VAULT_K8S_SECRET`, default `workbench-secrets`) in the pod's namespace, read with `GET`, changed with a JSON merge patch (a key set to `null` is removed) and made with `POST` on the first write, through `https://kubernetes.default.svc` (or `LOOP_ENGINE_VAULT_K8S_API`) with the projected ServiceAccount token (read again on each call) and CA. Keys are `providers__<slug>` and `connectors__<slug>`.
  - `openbao`: `LOOP_ENGINE_VAULT_ADDR` (https only), its CA in `LOOP_ENGINE_VAULT_CA_FILE`; sign-in `POST /v1/auth/<mount>/login` (`LOOP_ENGINE_VAULT_AUTH_MOUNT`, default `kubernetes`; `LOOP_ENGINE_VAULT_ROLE`) with the ServiceAccount JWT (`LOOP_ENGINE_VAULT_JWT_FILE`); the client token kept in memory until 30 seconds before its lease ends and taken again once on a `403`. KV v2 at `/v1/<kv>/data/<prefix>/<namespace>/<slug>` (`LOOP_ENGINE_VAULT_KV_MOUNT`, default `secret`; `LOOP_ENGINE_VAULT_PREFIX`, default `c1/workbench`; each mount one segment and the prefix 1 to 8, every segment `^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$`, so never `.`, `..` or empty) as `{"value": ...}`; removal deletes the key's metadata (every version), or, where the policy allows only the data path, the latest version there; the list is `LIST .../metadata/<prefix>/<namespace>`.
  - **On c1 (2026-12-06, spec 0061, app commit `b60a2655`):** the app ships both `k8s-secret` and `openbao`, and c1 runs `k8s-secret` (`secretVault.backend: k8s-secret`, Secret `workbench-secrets`). The platform chart can render `openbao` too, but c1 takes it only when the owner moves the vault to OpenBao (platform D-0010, proposed: `k8s-secret` until OpenBao takes it).
- Both HTTPS backends check the server against the CA they were given, follow no redirect, use no proxy, read at most 1 MiB and wait 5 seconds. Every refusal is `VaultError(code, detail)`: `vault_invalid`, `vault_disabled` or `vault_unavailable`, `detail` a fixed sentence naming no value, path, address or response body.
- A value is 1 to 8,192 bytes of UTF-8 once trimmed of spaces and tabs at both ends (the web app and loop-engine trim alike), with no control character (no NUL, no newline). `put` answers `{"secret_ref", "stored": true, "hint"}`, `hint` the last 4 characters only when the value has 12 or more, else `null`; `delete` `{"secret_ref", "deleted": true}`; `status` `{"backend", "writable", "refs"}`.
- `serve` builds the backend at its start and refuses to start (exit 2) with one it cannot build.

### 2. References through the workbench and the resolver

- `workbench.check_secret_ref` takes `vault:providers/<slug>` on a provider and `vault:connectors/<slug>` on a connector, never the other's, and still refuses anything that looks like a key (`sk-...`, a long hex or token run).
- `secret_resolver.py` reads a `vault:` reference from the vault at the call (`resolve_provider_secret`, the new `resolve_connector_secret`), after spec 0040's endpoint pin; nothing there, or the vault off or unreachable, is `secret_not_mounted`, and `secret_status` is `ready` or `not_mounted` accordingly.
- `loop_schema.sql`: `workbench_providers_no_key` and `workbench_connectors_no_key` keep every refusal they had and take one more shape each, `^vault:providers/<slug>$` and `^vault:connectors/<slug>$`; the columns' own `secret_ref` CHECKs are replaced to take the `vault:` scheme. `loop.workbench_changes` takes `entity_kind` `secret`.

### 3. The routes (`api.py`)

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/secrets/status` | | `{"backend", "writable", "refs"}` (refs: the `vault:` references stored; never a value) |
| `POST /workbench/secrets` | `{"namespace", "slug", "value"}` and nothing else | `201 {"secret_ref", "stored": true, "hint"}`; `400` for a bad namespace, slug or value; `503` with the vault off or unreachable |
| `DELETE /workbench/secrets/<namespace>/<slug>` | | `{"secret_ref", "deleted": true}` |

Behind the bearer token, as every route. A write or removal appends `secret` `<namespace>/<slug>` to the change trail (`op` `updated` with summary `secret saved`, or `deleted` with `secret removed`; never the value or its hint), in one transaction with the vault call, so a write the vault refuses leaves no row; it needs the workbench store (`503` without). The log shows `/workbench/secrets/*/*`, never a body or a slug. `serve`'s listen backlog is 64, so `/connect`'s burst of reads is never refused by the kernel.

The write-only flow, drawn 2026-12-06 (spec 0061):

```mermaid
sequenceDiagram
    participant B as Browser on /connect
    participant W as Web app
    participant L as loop-engine
    participant V as Vault backend
    participant P as Provider or connector
    B->>W: POST /api/v1/workbench/secrets with the key
    W->>L: POST /workbench/secrets, namespace, slug and value
    L->>V: write, to k8s-secret or openbao
    L-->>W: 201 secret_ref and hint, never the value
    W-->>B: Key saved in vault
    B->>W: save the row with its vault reference
    Note over B,L: GET /workbench/secrets/status answers references only
    L->>V: resolve the reference, at a live call only
    V-->>L: the value, held for that call
    L->>P: the call, the key in its header
```

*In words:* the key travels once, from the browser through the web app to loop-engine and into the backend (`k8s-secret` on c1, or `openbao`); every answer after that is a `vault:` reference, a hint of at most four characters or a list of references, and the value is read back only by `secret_resolver.py` on the server, at the moment of a live call to the provider's or connector's own endpoint.

### 4. The web app

- `/api/v1/workbench/secrets/status`, `/api/v1/workbench/secrets` and `/api/v1/workbench/secrets/{namespace}/{slug}` (`src/lib/secret-vault.ts`): admins only, even to read; a change needs the action header and a same-origin `Origin`; every answer `Cache-Control: no-store`; namespace, slug and value checked before any call; no body logged; an answer passed on only when it is the contract's shape and holds no value; off (`503 loop_control_not_configured`) without `LOOP_ENGINE_API_URL`. In `openapi/hub-api.yaml` (65 operations), the contract tests, `/harness` and CI's sign-in step.
- `/connect` (`VaultKeyField.tsx`, in every provider modal and every system connector's drawer): with the vault writable, an **API Key / Token** password field (`autoComplete="new-password"`, a show/hide toggle) and **Save & Test**, which clears the typed key from React state before any request, stores it, saves the row with its `vault:` reference and `••••<hint>`, and runs the probe. A stored key shows a green **Key saved in vault** pill with **Replace key** and **Remove key**. The `openbao:` or `env:` reference sits in a closed **Advanced** disclosure. With the vault off, a muted note names the backend and the reference field shows directly.
- `/facts?view=ontology`: **Projected to facts-db** with the first 12 hex digits of the sha256, the counts and the sync time, or **Projection out of date** or **Not projected to facts-db**.

### 5. The ontology projection (`ontology.py`)

- Three tables in `loop_schema.sql` (copied to `services/mcp/tests/loop_schema.sql`) and the SQLite store: `loop.ontology_meta` (`version` key, `sha256`, `kind_count`, `predicate_count`, `synced_at`), `loop.ontology_kinds` (`kind` key, `label`, `description`, `version`, `synced_at`) and `loop.ontology_predicates` (`predicate` key, `subject_kinds_json`, `object_kinds_json`, `object_scalar`, `cardinality` `one` or `many`, `description`, `version`, `synced_at`). `object_scalar` is one column beyond the approved list: without it a predicate that takes a value (`status`) could not be told from one that takes nothing.
- Grants, where the roles exist: `facts_reader` `SELECT` on all three; `facts_loader` `SELECT, INSERT, UPDATE, DELETE`, so a sync removes a kind the source no longer has.
- `sync_ontology_projection(store)` compares the stored rows with what `ontology.json` makes (one meta row of this version and sha256, every kind and predicate the same, none extra) and writes nothing when they match; otherwise it deletes all three tables' rows and writes them again in one transaction. `serve` runs it at its start (a store that refuses is one stderr line, and the start goes on); `python -m loop_engine ontology-sync (--db FILE | --pg-dsn-env [VAR]) [--json]` runs it once.
- The file and its three tables are drawn in [spec 0041's diagram](0041-knowledge-graph-engine-ontology-and-runtime-facts.md#2-loop-engine) (added 2026-12-06, spec 0061).
- `GET /workbench/ontology` keeps the ontology's keys and adds `projection` (`db_projected`, `db_sha256`, `synced_at`, `source_sha256`, `version`, `kind_count`, `predicate_count`, `in_sync`) and, at the top, `db_projected`, `db_sha256` and `synced_at`.

### 6. The spec statuses (Audit #20)

`scripts/check_docs.py` allows a spec `draft`, `proposed`, `accepted`, `superseded`, `done` or `dropped`. Specs 0001 to 0044 are `done`, each with `accepted-evidence` (the commit that put the spec on `main`) and `done-evidence` (the commit that built it), both as `"PR #N, commit <sha>"`, quoted because the checker reads ` #` as a comment. The pull request numbers are as each commit's subject gives them (0001 to 0010 from the repository's earlier numbering). None was superseded or dropped.

## Components (STD-0001)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are unchanged; the vault is the standard library (`urllib.request`, `ssl`, `base64`, `tempfile`).

## Out of scope

- Writing the OpenBao role, policy and Kubernetes auth method, or the RBAC that lets the pod patch its one Secret (the platform repository's).
- Rotating a key on a schedule, or keeping a key's history.
- Moving an existing `env:` or `openbao:` reference into the vault: an admin pastes the key again.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0045.py`, each web test in `services/web/tests/spec0045.test.ts`, unless named otherwise; loop-engine's run on SQLite and PostgreSQL 16 where they take a store.

1. The rules: `test_a_value_is_one_line_of_at_most_8192_bytes_and_a_refusal_never_repeats_it`, `test_the_hint_is_the_last_four_characters_only_of_a_value_of_twelve_or_more`, `test_a_namespace_is_providers_or_connectors_and_a_slug_a_workbench_slug`, `test_a_vault_reference_is_taken_in_its_own_namespace_and_a_raw_key_still_refused`.
2. The file backend: `test_the_file_vault_writes_0600_files_in_0700_folders_by_rename_and_answers_no_value`, `test_the_file_vault_never_follows_a_link`, `test_the_disabled_vault_refuses_writes_and_reports_itself`, `test_the_backend_comes_from_the_environment_and_a_bad_setting_is_refused`.
3. The HTTPS backends, against a loopback mock with a CA made for the test: `test_the_k8s_secret_vault_creates_patches_reads_lists_and_removes_keys_of_one_secret`, `test_the_k8s_secret_vault_trusts_only_its_ca_and_says_nothing_of_the_value_when_refused`, `test_the_openbao_vault_signs_in_with_the_service_account_and_keeps_kv_v2_secrets`, `test_the_openbao_vault_refuses_a_wrong_role_a_redirect_and_plain_http`.
4. End to end through the resolver, each backend: `test_resolve_secret_reads_each_backend_end_to_end_for_a_provider_and_a_connector`.
5. The stores and schema: `test_a_provider_and_a_connector_keep_a_vault_reference_and_never_the_key`, `test_postgres_takes_a_vault_reference_in_its_own_namespace_and_still_refuses_a_key`, `test_migrating_a_spec_0044_database_keeps_every_row_and_runs_twice` (over `tests/loop_schema_before_0045.sql`), `test_sqlite_an_old_file_gains_the_secret_change_kind_and_the_projection_tables_and_keeps_its_rows`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; CI's `docs` job (hub-mcp's copy is the same file).
6. The routes' hygiene: `test_the_secret_routes_write_list_and_remove_and_no_answer_or_row_ever_holds_the_value` (no answer, table row, change-trail row or log line holds the value, its base64 or its hint), `test_a_bad_write_is_400_and_never_echoes_the_value`, `test_the_routes_refuse_a_disabled_vault_bad_paths_methods_and_a_missing_token`.
7. The projection: `test_the_projection_is_written_once_and_then_a_no_op_and_answers_its_rows`, `test_a_drifted_or_stale_projection_is_detected_and_replaced_whole`, `test_a_changed_ontology_json_replaces_the_rows_of_the_old_one`, `test_get_ontology_says_whether_the_store_holds_its_projection`, `test_the_grants_give_facts_reader_select_and_facts_loader_replace_on_the_projection` (a `SELECT` as `facts_reader` itself), `test_the_ontology_sync_command_writes_once_then_reports_in_sync`, `test_serve_syncs_the_projection_at_its_start_and_names_its_vault`; `test_spec0041.py` `test_the_routes_serve_the_ontology_assert_list_and_analyze`.
8. The web routes and pages: `tests/spec0045.test.ts` (non-admin `403`, missing or foreign `Origin` `403`, bad namespace, slug, size or control character `400` before any call, `no-store` on every answer, the value never echoed, the reference rules, the vault field and the projection badge); contract `workbench.test.ts` and `openapi.test.ts`; `harness.test.ts` (65 operations); CI's sign-in step (`503` while off, `401` without a session once on).
9. The spec statuses: `python3 scripts/check_docs.py` reports 0 violations with every spec 0001 to 0045 `done`.
10. hub-mcp, unchanged but for its copy of the schema: its suite on PostgreSQL 16; `scripts/e2e_loop_mcp_facts.py`.

### Manual (what the owner checks)

- [ ] (c1 runs `k8s-secret` today, so this check waits for the move to OpenBao; the same check with `k8s-secret` is not made either.) With `LOOP_ENGINE_VAULT_BACKEND=openbao` on c1, pasting a provider's key on `/connect` and choosing Save & Test stores it in OpenBao, shows Key saved in vault, and the probe and a `/chat` turn use it.
- [ ] `/facts?view=ontology` shows Projected to facts-db with the sha256 of the deployed `ontology.json`.

## Not tested

- `[not tested]` A real OpenBao or Kubernetes API server: the tests use a loopback HTTPS mock that answers as their documented APIs do.
- `[not tested]` A browser end-to-end run: the pages are tested rendered on the server; the screenshots for review were taken with headless Chromium against a real `serve` (file vault) on loopback, and are not kept here.

## Exit path

- **The vault:** set the backend to `disabled` (the default) and name keys by `env:` or `openbao:` again; `secret_vault.py`, its three routes and `VaultKeyField` can then be removed. Keys already written stay in the backend until an operator removes them (`bao kv metadata delete`, `kubectl delete secret workbench-secrets`, or the folder).
- **The projection:** stop calling `sync_ontology_projection` (one call in `serve`, one command); `DROP TABLE loop.ontology_predicates, loop.ontology_kinds, loop.ontology_meta`. Nothing reads them but SQL readers and the badge.

## Points to (read when)

- [Spec 0038](0038-secret-resolver-policy-gated-workbench-chat.md) and [spec 0042](0042-skills-marketplace-connectors-and-agent-box-builder.md): read for the references and connectors this extends.
- [Spec 0041](0041-knowledge-graph-engine-ontology-and-runtime-facts.md): read for the ontology the projection copies.
- [loop-engine's README](../../services/loop-engine/README.md#the-secret-vault): read for the backends' settings and the routes.
- [The web app reference](../reference/web-app.md#the-workbench-pages): read for `/connect`'s key fields.

## Decision log

- 2026-12-06: write-only: no route reads a value back, so a stolen admin session can replace or remove a key but never learn one.
- 2026-12-06: the trail row and the vault call share one transaction, so the trail never says a key was saved when it was not.
- 2026-12-06: one Secret, not one per key, for `k8s-secret`: the pod's RBAC names a single resource, and nothing else in the namespace is reachable.
- 2026-12-06: the projection is replaced whole on any difference, not patched: a row changed by hand or left by an older version cannot outlive a sync.
- 2026-12-06: a spec's evidence names the commit that built it, read from `main`'s history, not from memory.
- 2026-12-12: [spec 0084](0084-human-only-vault-workspace-and-credentials.md) relaxes write-only for people: a signed-in admin, from the app's own Vault page, can reveal a value, each reveal recorded. Agents, rows and hub-mcp keep this spec's rule.
