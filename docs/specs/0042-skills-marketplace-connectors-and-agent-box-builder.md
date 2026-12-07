---
id: SPEC-0042
kind: spec
title: The capability substrate — a pinned skills marketplace (jonhill90/skills, 44 skills), persisted system connectors with an honest keyless probe, and a hardened agent-box Kubernetes Job and NetworkPolicy builder
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #48, commit 1755f1d"
done-evidence: "PR #48, commit 1755f1d"
supersedes: []
superseded-by:
---

# Spec 0042: the skills marketplace, connectors and the agent-box builder

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). The box-spec builder, connectors and marketplace ship in c1's loop-engine with no switch; c1's box image is a stock Python image, not an agent-box image, and no connector probe on c1 is proven here. Manual checks below: 0 of 2 ticked.
>
> **Terminology (2026-12-06, spec 0061):** in this spec "the agent box" and "the box" mean an agent's Kubernetes Job in `hub-agents`, built from this spec's manifests; once launched ([spec 0046](0046-live-agent-boxes-and-authenticated-connectors.md)) it is a **live box**. "Agent box" alone, elsewhere, is the platform's jumpbox VM (platform D-0009, proposed), where [spec 0044](0044-acpx-meta-harness-leases-and-context-injection.md)'s acpx worker runs. The agent-box image of [spec 0058](0058-usable-agent-boxes-image-token-tty-and-watch.md) is the image a live box runs.

## Context

The workbench (specs 0035 to 0038) keeps agents, model providers and models, but what an agent may use beyond a model was not real. Its skills were a list of 37 slugs made up in `workbench-catalog.ts`, none of them the skills the agents actually load (jonhill90/skills). The systems an agent may reach (Proxmox, Grafana, OPNsense, Keycloak, Obsidian, Azure through OpenTofu) were a static "planned seam" roadmap on `/connect`, saved nowhere. And an agent's box (`box_runtime`, `box_target`, `box_gui_vnc`) was three saved fields with nothing built from them.

### What and why

- **A pinned skills catalog.** The skills are jonhill90/skills at one commit, `8f57ba5`, each with the sha256 of its `SKILL.md`, so a skill an agent names can be checked against what was reviewed, and a slug that is not one is visible as such.
- **Installed skills and plugins.** `loop.workbench_plugins` records what is installed and switched on, and a marketplace merges it with the catalog.
- **Connectors.** `loop.workbench_connectors` keeps each system with the same key hygiene as a provider (a reference and a masked hint, never a key), an access mode, and what its last keyless probe honestly found.
- **The agent box.** A deterministic, hardened Kubernetes `Job` and default-deny `NetworkPolicy` for any agent, for a person to read and apply, with a readiness that says plainly which targets are not attached yet.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`)

Additive and idempotent. `loop.workbench_connectors` (`CREATE TABLE IF NOT EXISTS`): `id` (a slug), `name` (1 to 120), `kind` (`proxmox`, `grafana`, `opnsense`, `keycloak`, `obsidian`, `azure_tofu`, `mcp_server`, `git_forge`), `endpoint_url` (1 to 512, `http(s)://`), `access_mode` (`read_only` by default, or `approval_gated`), `secret_ref`, `key_hint` (at most 16), `enabled`, `status` (`not_tested` by default, `connected`, `auth_required`, `unreachable`, `error`), `last_latency_ms`, `last_checked_at`, `notes` (at most 1,000), `version` (at least 1) and `updated_at`; the CHECK `workbench_connectors_no_key` is `workbench_providers_no_key`'s rule (no key's prefix, no long hex or token run, a hint showing at most 6 letters or digits), applied to `endpoint_url` too, replaced with the same text each time. `loop.workbench_plugins`: `id` (`<kind>:<name>`, at most 80, its prefix its `kind`), `kind` (`skill`, `plugin`, `mcp_bundle`), `name`, `source_repo` (empty or `owner/repo`), `pinned_ref`, `sha256` (empty or 64 hex), `category`, `description` (at most 500), `enabled`, `installed_by`, `version` and `updated_at`. `loop.workbench_changes`'s `entity_kind` CHECK is dropped and added again with `connector` and `plugin`. Where facts-db's roles exist, `facts_reader` gets `SELECT` and `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on both tables. No trigger is added (twenty in the file, as before); a database migrated before keeps every row.

### 2. loop-engine

1. **The store** (`workbench.py`, and `PgWorkbenchStore` in `pg_checkpoint.py`, whose table names now include both): `create_connector`, `update_connector` (the fields named, at the `version` read, else `409`; a new `kind` or `endpoint_url` sets the status back to `not_tested`), `delete_connector`, `record_connector_probe`, and the same four for plugins (a plugin's `installed_by` is the actor who installed it; its `kind` never changes). Each change and its `workbench_changes` row are one transaction; a summary names a kind, an endpoint's host, an access mode, a `secret_ref` or a pin, never a key or the notes. The SQLite store has the same columns; a file made before rebuilds its change trail with the new kinds, keeping every row and both guards.
2. **The checks:** `check_endpoint_url` (https to a named host, never an address literal but loopback; http or https to loopback or a `*.svc.cluster.local` Service; http only with no `secret_ref`, so a key never goes in plaintext; no user, password, query or fragment, and nothing anywhere in it that looks like a key); `check_connector_secret_ref` (`check_secret_ref`, and an `env:` reference only to `LOOP_ENGINE_CONNECTOR_*` or `HUB_CONNECTOR_*`, never one named for a place or a connection); free text with a key's prefix refused. Every refusal names the field, never the value.
3. **The probe** (`probe_connector`): its kind's keyless path under the endpoint (`/api2/json/version`, `/api/health`, `/api/core/firmware/status`, `/.well-known/openid-configuration`, `/`, or the endpoint itself), asked once through the provider probe (`safe_fetch` for a public host, straight for loopback or a cluster Service), no key and no redirect. 2xx is `connected`, 401 or 403 `auth_required`, a refusal or failure `unreachable` with the fetcher's reason, anything else `error`. The answer never names the URL.
4. **The key's status** (`secret_resolver.describe_connector_secret_status`): `not_required`, `ready`, `not_mounted` or `disallowed`, read from the allowlisted variable or a file under `LOOP_ENGINE_CONNECTOR_SECRETS_DIR` (never the providers' directory); never the key.
5. **The catalog and marketplace** (`marketplace.py`): `skills_catalog.json` in the package (also published as `schemas/skills_catalog.json`, and the web app's `src/lib/skills-catalog.json`; the three are the same bytes), built by `scripts/sync_skills_catalog.py` from a checkout of jonhill90/skills at the commit named, read through `git show` only: each skill's slug, a category this repository assigns, its first sentence (refused if anything in it looks private) and the sha256 of its `SKILL.md`; and three plugins (`plugin:chrome-devtools`, `mcp_bundle:hub-mcp`, `plugin:agent-box-k8s`), each unpinned and saying so. `marketplace(installed)` answers every item with `installed`, `enabled`, `installed_version`, `installed_ref` and `pin_matches`, and lists an installed row the catalog does not name as `listed: false`.
6. **The box** (`box_runner.py`, standard library only): `box_spec(agent)` builds a `batch/v1` Job (`hub-box-<id>` in `hub-agents`; `backoffLimit: 0`, `activeDeadlineSeconds: 1800`, `ttlSecondsAfterFinished: 3600`; pod and container `runAsNonRoot`, UID and GID 1000, `readOnlyRootFilesystem`, no privilege escalation, `capabilities.drop: [ALL]`, `seccompProfile: RuntimeDefault`, `automountServiceAccountToken: false`, no host namespaces, no port; requests and limits; `emptyDir` at `/workspace` and `/tmp`; env `HUB_AGENT_ID`, `HUB_BOX_TARGET`, `HUB_BOX_SKILLS_COUNT`, `HUB_LOOP_ENGINE_URL`, no key and no secret reference) and a NetworkPolicy that denies all ingress and allows egress only to kube-dns on 53 and loop-engine on 8090. `box_gui_vnc` adds only the documented profile `vncProfile: "opt-in-sidecar-required"`, bound to the pod's `loopback` and reached by `kubectl port-forward`; no port, Service or ingress rule. The readiness is `manifest_ready_manual_apply` for `c1`, `target_cluster_not_attached` for `talos`, `tofu_provider_not_attached` for `azure`, and `no_box_configured` (no manifest) for `box_runtime: none`. The checklist is read back from the built manifests, so breaking one property fails its check; the image is pinned only when `LOOP_ENGINE_BOX_IMAGE` names one by digest, and until then that check fails and the readiness says to pin it. The YAML is a block subset with every string JSON-quoted; the same bytes every time.
7. **Routes** (`api.py`, behind the bearer token, the actor from `X-Central-Hub-Actor`): `GET`/`POST /workbench/connectors` (each with `secret_status`), `PATCH`/`DELETE /workbench/connectors/<id>`, `POST /workbench/connectors/<id>/test`, `GET`/`POST /workbench/plugins`, `PATCH`/`DELETE /workbench/plugins/<id>`, `GET /workbench/marketplace` and `GET /workbench/agents/<id>/box-spec`. `make_server(..., connector_probe=)` takes the probe, so tests never reach the network. The log keeps `test` and `box-spec` and hides every id.

### 3. The web app

1. **Routes** (`src/lib/workbench-control.ts`, under the workbench's rules): `/api/v1/workbench/connectors`, `.../connectors/{connectorId}`, `.../connectors/{connectorId}/test`, `/api/v1/workbench/plugins`, `.../plugins/{pluginId}` (sent as `skill%3Atdd`), `/api/v1/workbench/marketplace` and `/api/v1/workbench/agents/{agentId}/box-spec`. loop-engine's checks restated (`checkConnector`, `checkEndpointUrl`, `checkPlugin`); every answer rebuilt to the contract's fields (`connectorOut`, `pluginOut`, `marketplaceOut`, `boxSpecOut`, which refuses a box spec whose YAML looks like it holds a key, whose manifests carry a `secretKeyRef`, or whose VNC is exposed). In `openapi/hub-api.yaml`, the contract tests and `/harness` (56 operations).
2. **The catalog** (`workbench-catalog.ts`): `SKILLS` is the bundled catalog's 44 skills in its six categories; the agent templates name only pinned skills; `isPinnedSkill`, `filterMarket`, `bundledMarketplace`, `installBody` and six `CONNECTOR_TEMPLATES`. `loadWorkbench(..., extras)` reads the connectors and the marketplace for `/connect` only.
3. **`/connect`**: the **MCP & Connectors** tab lists the saved connectors live (status pill, endpoint host, latency, access mode, `secret_ref`, masked hint and key status, **Test**, **Configure**, remove) with quick-connect cards for the six systems not yet saved and a **Connect System** drawer (kind, id, name, endpoint, read-only or approval-gated, `secret_ref`, hint, notes). The **Marketplace & Skills** tab (`?tab=marketplace`; spec 0036's `?tab=skills` opens it) is a searchable, category-filtered grid of the 44 skills and three plugins with the pin, each item's sha256 prefix, **Install**, an enabled switch, uninstall and **Assign to agent** (adds the skill to an agent at the version read). With loop control off it shows the bundled catalog and changes nothing.
4. **`/agents`**: the Skills tab shows `pinned @ 8f57ba5`, a pin badge on every skill and an amber **unverified slug** pill for each saved skill not in the catalog. The Box tab keeps its controls and adds **K8s Job & NetworkPolicy Spec**, fetched from the box-spec route: the readiness pill, the security chips (non-root · UID 1000, read-only rootfs, no kube token, default-deny NetPol) and the rest of the checklist, and the YAML in a scrollable block with **Copy YAML**.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json`, both `requirements.txt` and both `uv.lock` files are byte for byte the same.

## Out of scope

- Applying a manifest, or attaching the Talos cluster or an Azure OpenTofu provider: the hub builds and shows; a person applies.
- Sending a connector's key anywhere, or a connector tool for agents: the probe is keyless, and what agents do through a connector is a later spec.
- Fetching the skills catalog at run time: it changes only when `scripts/sync_skills_catalog.py` is run and its output reviewed.
- hub-mcp tools for connectors or plugins.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0042.py`, each web test in `services/web/tests/spec0042.test.ts` and each contract test in `services/web/contract/capabilities.test.ts` unless named otherwise.

1. The schema: `test_postgres_refuses_a_key_or_a_mismatched_kind_written_around_the_store`, `test_the_grants_give_facts_reader_select_and_facts_loader_change_rights_on_connectors_and_plugins`, `test_migrating_a_spec_0041_database_adds_both_tables_keeps_every_row_and_runs_twice`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row` (20 triggers); CI's `docs` job (hub-mcp's copy is the same file).
2. The checks: `test_an_endpoint_is_https_or_a_keyless_local_http`, `test_an_endpoint_that_could_leak_a_key_or_reach_the_inside_is_refused`, `test_a_connector_with_a_bad_field_is_refused_naming_the_field_never_the_value`, `test_a_plugin_with_a_bad_field_is_refused`; web `refuses a key, an endpoint that could leak one or reach the inside, and an env name off the allowlist, naming the field only`.
3. The store and its trail (SQLite and PostgreSQL 16): `test_connectors_are_made_changed_at_their_version_and_deleted_each_with_a_change_row`, `test_a_refused_change_writes_neither_the_row_nor_its_change`, `test_plugins_are_installed_toggled_at_their_version_and_uninstalled_with_a_change_row`, `test_an_old_sqlite_file_gains_the_new_change_kinds_keeps_its_trail_and_its_guards`.
4. The probe and the key's status: `test_a_connector_probe_is_honest_and_never_names_its_url`, `test_each_kind_asks_its_keyless_path_and_only_loopback_or_a_cluster_service_is_local`, `test_a_connectors_secret_status_says_where_its_key_is_never_the_key`.
5. The catalog: `scripts/test_skills_catalog.py` `test_the_three_copies_are_byte_for_byte_the_same` and `test_the_catalog_pins_44_skills_each_hashed_categorised_and_public` (CI's `docs` job); `test_the_catalog_is_44_skills_pinned_at_8f57ba5_and_published_byte_for_byte`; `test_the_marketplace_merges_the_catalog_with_what_is_installed_and_hides_nothing`; web `bundles jonhill90/skills @ 8f57ba5: 44 skills, each with its SKILL.md sha256 (CI compares the copies byte for byte)`.
6. The box: `test_the_box_is_a_hardened_job_and_a_default_deny_policy_its_yaml_the_same_manifests`, `test_the_readiness_is_honest_for_each_target`, `test_vnc_is_an_opt_in_loopback_profile_that_exposes_nothing`, `test_the_checklist_is_read_from_the_manifests_so_breaking_one_property_fails_its_check`, `test_a_long_agent_id_still_makes_a_dns_name_and_the_yaml_quotes_every_string`.
7. The routes: `test_the_spec_0042_routes_connect_test_install_list_and_build_a_box` (SQLite and PostgreSQL 16), `test_the_routes_need_the_token_and_are_off_without_a_store`, `test_the_log_names_the_new_routes_and_hides_every_id`.
8. The web routes: `are off with no call while loop control is off`, `reads for any signed-in person; a change needs an admin, from this site, and carries the actor`, `installs, switches and uninstalls a plugin by its encoded id, and reads the marketplace`, `passes an agent's box spec on as loop-engine built it, and refuses one that would carry a key`, `loadWorkbench reads the connectors and the marketplace only when asked`; contract `openapi.test.ts`, `workbench.test.ts` (each new operation `503` while off, the wrong methods `405`) and `a box spec is valid; one that exposes VNC or names no manifest kind is not`, `the marketplace of the bundled catalog is valid, 44 skills and 3 plugins`, `a connector names a key only by reference, and an env reference only on the connectors' allowlist`; `harness.test.ts` (56 operations).
9. The pages: `MCP & Connectors lists the saved systems live with their status, key reference and secret status, and the templates not yet used`, `Marketplace & Skills shows all 44 pinned skills and the plugins, with installed switches, sha256 and Assign to agent`, `the Skills tab badges pinned skills and warns of a saved slug the catalog does not have`, `the Box tab keeps its controls and has the manifest card, which it fills from box-spec in the browser`; `workbench-ui.test.ts` (the six categories, the marketplace tab, `?tab=skills`).

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark: `/connect?tab=connectors` against `serve` on PostgreSQL 16 with three saved connectors; `/connect?tab=marketplace` with four items installed (and light); `/agents?tab=box` showing the YAML and chips; `/agents?tab=skills` with the pin badges and an unverified slug.
- [ ] `/connect?tab=marketplace` at 390 by 844 with nothing wider than the screen.

## Not tested

- `[not tested]` Applying the Job and NetworkPolicy on the c1 cluster: the hub applies nothing, and no box image exists yet. **Correction (2026-12-06, spec 0061):** spec 0046 made loop-engine apply them (live boxes) and spec 0058 added the agent-box image in `services/agent-box/`; c1 still names a stock Python image, and no box on c1 is proven.
- `[not tested]` A probe of a real Proxmox, Grafana, OPNsense, Keycloak or Obsidian: the tests answer for them.

## Exit path

- **Connectors and plugins:** drop the routes from `WORKBENCH_ROUTES` and the two tabs; `DROP TABLE loop.workbench_connectors, loop.workbench_plugins` after `pg_dump -t` each. The change trail keeps its rows.
- **The catalog:** one file and its two copies; another source is another run of the script, or a catalog of the same shape.
- **The box:** `box_runner.py` is one module and one route; a Helm chart, an OpenTofu module or a controller can replace it, taking the same agent row.

## Points to (read when)

- [Spec 0035](0035-workbench-agents-providers-models-api.md): read for the workbench store and its key hygiene, which the connectors follow.
- [Spec 0040](0040-security-hardening-gated-live-loops-and-task-dag.md): read for the change trail and the honest probe.
- [loop-engine's README](../../services/loop-engine/README.md#connectors-plugins-and-the-agent-box): read for the routes and the store.
- [The web app reference](../reference/web-app.md#the-workbench-pages): read for `/connect` and `/agents`.

## Decision log

- 2026-12-05: the catalog is bundled, three byte-for-byte copies, not fetched: what agents may load changes only through a reviewed pull request, and no service reads another's files (AGENTS.md rule 9).
- 2026-12-05: the VNC bind is the word `loopback`, not an address: the web app redacts loop-engine's own host from every answer, which turned `127.0.0.1` into a redaction mark whenever loop-engine itself ran on loopback.
- 2026-12-05: the box spec's YAML field is `manifest_yaml`: the web app's data-seam test flags any `.yaml` text outside the readers, which `spec.yaml` matched.
- 2026-12-05: `facts_loader` gets `UPDATE` and `DELETE` on the two new tables as the brief asked; it has no rights on `workbench_agents`, `providers` or `models` today, so this is not yet the same as theirs.
- 2026-12-05: from the read-only review: a key in an endpoint's path was accepted and would have been stored and shown, so `endpoint_url` is checked as a key is (in the store, the web app and the table's CHECK), and the web app now checks a connector's endpoint and `env:` reference in every answer as it does in a request; a connector's endpoint is a name, never an address literal, in both services, so the two rules cannot disagree on a stored row.
- 2026-12-05: an unpinned box image keeps `c1` at `manifest_ready_manual_apply` but fails its checklist item and says to pin it; the readiness is about the target, the checklist about the manifest.
