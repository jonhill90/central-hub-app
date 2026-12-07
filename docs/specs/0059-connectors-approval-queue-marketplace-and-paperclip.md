---
id: SPEC-0059
kind: spec
title: Actionable connectors, an approval queue for every write, marketplace import, the Paperclip adapter, proxy and MCP tools, and recorded harness receipts
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner's Wave 6B brief, 2026-12-06: the thirteen remaining Wave 6 backlog items (CONN-APPROVAL-QUEUE, CONN-READ-PROXMOX, CONN-READ-GRAFANA, CONN-READ-OPNSENSE, CONN-READ-KEYCLOAK, CONN-READ-OPENBAO, CONN-READ-K8S, CONN-UNREACHABLE-BADGES, CONN-MARKETPLACE, PAPER-PROXY, PAPER-ADAPTER, PAPER-MCP, MCP-HARNESS-RECEIPTS), standard library and existing dependencies only, every new switch off by default, hub-mcp's default 29 tools unchanged, and no ADR in this repository"
done-evidence: "This spec's pull request, feat/wave6b-spec0059-connectors-paperclip"
supersedes: []
superseded-by:
---

# Spec 0059: actionable connectors, the approval queue, marketplace import and Paperclip

## Context

Spec 0046 made two connector kinds do work, GitHub and Obsidian, and only their reads. The round-3 audit listed what was left:

- **Writes were refused, not queued.** `comment_issue` and `append_note` were declared and answered 409 "no approval queue yet". A deliver node's `ready_pull_request` did nothing at all.
- **Six kinds were probes.** Proxmox, Grafana, OPNsense, Keycloak, OpenBao and Kubernetes connectors asked one keyless path and had no actions.
- **The pages promised what c1 cannot reach.** loop-engine's NetworkPolicy on c1 allows DNS, facts-db and public HTTPS on 443, and no RFC 6890 range. Lab systems and the VPS's tailnet are out of reach, yet `/connect` offered them like any other.
- **The marketplace fetched nothing.** A registered skill source (spec 0049) was a row; installing was typing a plugin row by hand.
- **Paperclip had no path.** No proxy support, no action catalog, no adapter and no MCP tools.
- **The harness runbook was stale.** It said hub-mcp lists 9 tools (it lists 29) and had no receipts.

This spec closes all thirteen items in this repository. The platform's switches stay with the owner (see Not in scope).

## Approach

### 1. CONN-APPROVAL-QUEUE: every write waits for a person

`connector_approvals.py` is standard library only. A new table holds the queue: `loop.connector_approvals` on PostgreSQL, and `connector_approvals` in the workbench's SQLite file, with the same columns.

```sql
CREATE TABLE IF NOT EXISTS loop.connector_approvals (
  approval_id   TEXT PRIMARY KEY CHECK (approval_id ~ '^apr-[0-9a-f]{24}$'),
  connector_id  TEXT NOT NULL CHECK (length(connector_id) BETWEEN 1 AND 64),
  kind          TEXT NOT NULL CHECK (length(kind) BETWEEN 1 AND 32),
  action        TEXT NOT NULL CHECK (length(action) BETWEEN 1 AND 64),
  params_json   TEXT NOT NULL CHECK (length(params_json) <= 8192 AND params_json LIKE '{%}'),
  run_id        TEXT CHECK (run_id IS NULL OR length(run_id) BETWEEN 1 AND 128),
  requested_by  TEXT NOT NULL CHECK (length(requested_by) BETWEEN 1 AND 128),
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending', 'approved', 'rejected', 'executed', 'failed')),
  decided_by    TEXT CHECK (decided_by IS NULL OR length(decided_by) BETWEEN 1 AND 128),
  decided_at    TIMESTAMPTZ,
  decision_note TEXT NOT NULL DEFAULT '' CHECK (length(decision_note) <= 500),
  receipt_json  TEXT CHECK (receipt_json IS NULL OR receipt_json LIKE '{%}'),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((status = 'pending') = (decided_by IS NULL)),
  CHECK ((status IN ('executed', 'failed')) = (receipt_json IS NOT NULL))
);
```

- **Migration:** `sql/loop_schema.sql` creates the table, its `(status, created_at)` index and three triggers with `IF NOT EXISTS` and `OR REPLACE`, so applying the file again is safe. A database made before this spec gains the table and keeps every row. hub-mcp's copy (`services/mcp/tests/loop_schema.sql`) is the same bytes after its two header lines.
- **Triggers:** `connector_approvals_moves_once` allows only `pending → approved | rejected` and `approved → executed | failed`, and never a change to the request (connector, kind, action, parameters, run, requester, time). `connector_approvals_no_delete` and `_no_truncate` refuse removal. SQLite has the same two guards.
- **Grants:** `facts_loader` (loop-engine) gets `SELECT, INSERT, UPDATE`, never `DELETE`. `facts_reader` gets nothing: a queued comment's body is read only through loop-engine, by an admin.

The flow:

1. **Asked.** `POST /workbench/connectors/<id>/execute` with a write (`comment_issue`, `create_pr`, `append_note`, `paperclip_create_task`, `paperclip_update_status`):
   - On a `read_only` connector it is 403 `read_only_connector`, and nothing is queued.
   - On an `approval_gated` one, its parameters are checked by the action's own builder. Anything shaped like a key is refused (400 `invalid_params`). Then it is queued and answered **202** `{"status": "queued", "reason": "approval_required", "data": {"approval_id", "approval_status": "pending"}}`. **No call is made.**
2. **Decided.** `POST /workbench/approvals/<id>/approve` or `/reject`, with `{"note"?}`:
   - Approving is a compare-and-set of `pending` to `approved`. Only the caller whose update changed the row runs the action.
   - The action runs once, with the connector's key resolved then and never kept. The connector must still exist, be on, be the same kind and be approval-gated, else the approval ends `failed` with no call.
   - The outcome is a second compare-and-set, `approved` to `executed` (status `ok`) or `failed`.
   - Anything else is 409 `approval_not_pending`: a second approve, a reject after an approve, or an approve after a reject. It runs nothing.
3. **Receipted.** The row's `receipt` is `{status, http_status, latency_ms, reason, data, executed_at, effect_id}`. `data` is the cut answer, or its sha256 and size when over 4 KiB. When the write was a run's, it is also one `connector_call` effect of that run's ledger with status `irreversible`, since a rollback does not undo a comment or a pull request.
4. **Idempotent per run.** A run's write has an id made from the run, connector, action and parameters, so a resumed step queues nothing new. A page's write gets a random id.

What is wired to the queue:

- **`ready_pull_request`** (the review loops' deliver node) applies when the run's inputs name `pr_connector` (a saved `git_forge` connector) with `owner`, `repo`, `head`, `base` and `title` (`pr_body`?, `draft`?):
  - A live run queues a `create_pr` and answers `{"queued": true, "approval_id"}`. It records a `recorded` effect.
  - A dry run says what it would queue.
  - Without `pr_connector` the action does nothing, as before, so the nineteen graphs' dry runs are unchanged.
- **A worker's tool call** (spec 0056): a write is offered as a tool only when granted by its own name (never by `<id>.*`) on an approval-gated connector. Calling it queues it under the run's id, and the model hears `queued`.

Routes (`api.py`), each behind serve's bearer token:

| Route | Answer |
|---|---|
| `GET /workbench/approvals?status&limit` | `{"approvals", "count", "pending"}`, newest first; `status` one of the five or `all`; `limit` 1 to 200 (default 50) |
| `GET /workbench/approvals/<id>` | `{"approval"}` |
| `POST /workbench/approvals/<id>/approve` | `{"approval", "result"}`; `result` is the call's answer, or null when refused before a call |
| `POST /workbench/approvals/<id>/reject` | `{"approval"}` |

The web app passes these on as `/api/v1/workbench/approvals`, `.../{approvalId}/approve` and `.../{approvalId}/reject` (`approvals-control.ts`). Reads are admin-only too, because the parameters may hold a comment's body. Changes come only from the app's own pages. An **Approval Queue** panel on `/connect/systems` lists the pending writes with Approve and Reject. With none pending it says "No write actions are waiting for approval".

### 2. CONN-READ-*: real reads for the six lab systems

`connector_reads.py` declares three typed, read-only actions per kind. `connector_exec.py` runs them as it runs GitHub's: a checked endpoint, path segments from fixed alphabets each percent-encoded, no redirect, 10 s, at most 1 MiB read, and every answer cut to named fields and redacted of the key.

| Kind | Actions (path) | Key sent as |
|---|---|---|
| `proxmox` | `list_nodes` (`/api2/json/nodes`), `list_vms` (`/api2/json/cluster/resources?type=vm`), `node_status` (`/api2/json/nodes/{node}/status`) | `Authorization: PVEAPIToken=<user@realm!id=secret>` |
| `grafana` | `health` (`/api/health`, keyless), `list_dashboards` (`/api/search`), `list_alerts` (`/api/v1/provisioning/alert-rules`) | `Authorization: Bearer` |
| `opnsense` | `firmware_status` (`/api/core/firmware/status`), `interface_stats` (`/api/diagnostics/interface/getInterfaceStatistics`), `gateway_status` (`/api/routes/gateway/status`) | HTTP Basic of the key's `<key>:<secret>` (anything else is 409 `secret_invalid`) |
| `keycloak` | `realm_info` (`/realms/{realm}`, keyless), `list_clients` (`/admin/realms/{realm}/clients`), `list_groups` (`/admin/realms/{realm}/groups`) | `Authorization: Bearer` |
| `openbao` | `sys_health` (`/v1/sys/health`, keyless), `list_mounts` (`/v1/sys/mounts`), `list_kv_keys` (`/v1/{mount}/metadata/{prefix}?list=true`) | `X-Vault-Token` |
| `kubernetes` | `list_namespaces` (`/api/v1/namespaces`), `list_pods` (`/api/v1/namespaces/{ns}/pods`), `list_deployments` (`/apis/apps/v1/namespaces/{ns}/deployments`) | `Authorization: Bearer`; the cluster's CA from `LOOP_ENGINE_KUBERNETES_CA_FILE` or the pod's ServiceAccount CA |

What the reads never return:

- **Keycloak:** a client's `secret`, redirect URIs or mappers.
- **Kubernetes:** a pod's or deployment's spec, environment or annotations. A pod is its name, phase, node and container counts.
- **OpenBao:** a secret's value. `list_kv_keys` asks KV v2's metadata path and answers `data.keys` only, the key names. It never builds a `/data/` path, and `sys`, `auth`, `identity` and `cubbyhole` are refused as a mount.

Shared rules:

- **Keys.** A health path is keyless and every other read needs the key (409 `secret_ref_missing`). For OPNsense, both halves of the key and its Basic encoding are redacted too.
- **Shared parts.** `connector_actions.py` holds what every action is made of (`Request`, `Action`, `ConnectorRefused` and the parameter checks), so `connector_reads.py` and `paperclip.py` never import the executor.
- **Test transport.** `ConnectorExecutor(transport=...)` replaces the network after every check, for tests only; `serve` never sets it.

### 3. CONN-UNREACHABLE-BADGES: honest about c1

`reachability.py` answers `c1_egress(kind, endpoint_url)` as `{"status", "reason"}`. It reads no DNS and opens no socket. The answer is the policy's, read from central-hub's `apps/loop-engine` chart:

| Status | When |
|---|---|
| `unreachable_from_c1` | the kinds that live on the lab network (`proxmox`, `opnsense`, `grafana`, `keycloak`, `obsidian`); any loopback, private, CGNAT or tailnet address, or a `.lan`, `.local`, `.internal` or `.home.arpa` name or a tailnet MagicDNS name; a cluster Service other than the two below; a public name on a port other than 443 |
| `needs_egress_switch` | `paperclip` without the vps-egress proxy; the Kubernetes API server while `liveBoxes` is off (no `LOOP_ENGINE_BOX_NAMESPACE`); an in-cluster OpenBao that is not the vault `secretVault: openbao` already reaches |
| `reachable` | a public HTTPS name on 443; a path one of those switches opens and this deployment has on |

- **Where it shows.** Every connector of `GET /workbench/connectors` carries `c1_egress`. The web app's `c1-egress.ts` applies the same rule to the quick-connect templates, and to the connectors of an older loop-engine.
- **The badges.** `C1EgressBadge` draws **Unreachable from c1** or **Needs egress switch** on `/connect/systems`, with the reason as its title. The text is 11.5px in the danger and warning colours on their own tints, at least 4.5:1 in both themes.

### 4. CONN-MARKETPLACE: fetch and install from a registered source

`marketplace_import.py` serves `POST /workbench/marketplace/import` with `{"source_id", "path"?, "item"?, "install"?, "sha256"?}`. Each step has its own refusal:

1. **The source.** It must be a registered `skill_sources` row and enabled (409 `source_disabled`). A `custom_skill` is its own SKILL.md text and is never fetched.
2. **The host.** A git source's host must be one of `LOOP_ENGINE_MARKETPLACE_HOSTS` (default `github.com`), else 403 `host_not_allowed`. github.com is read from `raw.githubusercontent.com/<owner>/<repo>/<ref>/<path>`. Any other allowed host is read from `<repo_url>/raw/<ref>/<path>`.
3. **The pin.**
   - The source must name a ref (409 `ref_not_pinned`).
   - An install is pinned: the ref is a full 40-digit commit, or the request names the manifest's `sha256`, which an inspection answers. So what is installed is what was inspected.
   - A named sha256 that is not the fetched bytes' is 409 `sha256_mismatch`.
4. **The fetch.** One GET through `safe_fetch.safe_request`. Every address the name resolves to must be public (403 `ssrf_blocked`); the first is pinned and no redirect is followed. The cap is 256 KiB (413 `manifest_too_large`) and 10 s; any other failure is 502 `fetch_failed`.
5. **The structure.**
   - The path defaults to `.claude-plugin/marketplace.json` (a `git_marketplace`) or `.claude-plugin/plugin.json` (a `plugin_repo`), or names a `SKILL.md`. It is a checked relative path.
   - A marketplace lists 1 to 200 plugin objects with distinct names. A plugin manifest has a name. A SKILL.md has front matter with `name` and `description`.
   - Anything else is 422 `manifest_invalid`, and so is any text shaped like a key.
6. **The answer.** `{"source_id", "repo_url", "ref", "path", "manifest_sha256", "manifest_kind", "items", "installed"}`. Each item has its declared capabilities (`commands`, `agents`, `skills`, `hooks`, `mcp_servers`; a SKILL.md's `instructions`). Nothing is kept unless `install` is true.
7. **The install.**
   - One item becomes a `workbench_plugins` row `<kind>:<slug>` (201), pinned to the ref and the manifest's sha256.
   - A marketplace's install names its `item` (400 `item_required`, 404 `no_such_item`).
   - Two change-trail rows go in the same transaction: `plugin created`, and `plugin executed` naming the source, the ref's first 12 characters and the sha256's first 16.

The web app passes it on as `POST /api/v1/workbench/marketplace/import`, admins only, from the app's pages. `/connect/extensions` gives each skill source **Inspect**, then **Install**.

### 5. PAPER-PROXY: through vps-egress, and only there

`egress_proxy.py` is the one way loop-engine goes through central-hub's vps-egress pod (tailscaled's HTTP proxy). It goes there only when the deployment sets two things:

- **`LOOP_ENGINE_VPS_EGRESS_PROXY`** names the proxy, else `HTTP_PROXY` (or `http_proxy`) under the same rule. It must be `http://` to loopback or a `*.svc.cluster.local` Service, a port and nothing else.
- **`LOOP_ENGINE_VPS_EGRESS_HOSTS`** is the allowlist: at most 16 host names, never an address, loopback or a cluster Service.

With either unset, nothing is proxied. A setting that is present but wrong is refused, never guessed. Only a listed name, on one of `LOOP_ENGINE_VPS_EGRESS_PORTS` (default 3100, 20128 and 18789, the ports vps-egress lets through), goes through the proxy:

- **http** is one absolute-form request to the proxy.
- **https** is a CONNECT tunnel, then TLS with the target's own name.

No redirect is followed, and `send` checks the allowlist again itself. `check_endpoint_url` lets an allowlisted name use http (with a key) while the proxy is set; every other rule is unchanged. RFC 1918, CGNAT, link-local and metadata addresses stay refused for any host the list does not name. The web app's `checkEndpointUrl` restates the rule from the same two variables.

### 6. PAPER-ADAPTER: Paperclip's catalog behind a switch

`paperclip.py` is a `paperclip` connector's catalog, run by connector_exec with the key as `Authorization: Bearer`. The actions:

- **Reads:** `paperclip_health` (`GET /api/health`, keyless), `paperclip_list_tasks` (`company`, `status`?, `limit`; `GET /api/companies/{company}/issues`) and `paperclip_get_task` (`task_id`; `GET /api/issues/{task_id}`).
- **Writes, through the approval queue:** `paperclip_create_task` (`company`, `title`, `description`?; `POST /api/companies/{company}/issues`) and `paperclip_update_status` (`task_id`, `status` one of Paperclip's seven; `PATCH /api/issues/{task_id}`).

The switches:

- **`LOOP_ENGINE_PAPERCLIP_ENABLED=1`** turns the adapter on; it is off by default. Off, every Paperclip action is 503 `paperclip_disabled` and makes no call.
- **The proxy.** An http endpoint without the proxy and allowlist is 409 `egress_not_allowed`, never a direct try at a tailnet address.

Routes:

- **`GET /workbench/paperclip/status`** answers `{"enabled", "proxy": {"configured", "hosts"}, "c1_egress", "actions", "connectors"}`, always 200. The web app passes it on as `GET /api/v1/workbench/paperclip/status` to any signed-in caller. A card on `/connect/systems` says "Paperclip: off (disabled switch)".
- **`GET /workbench/paperclip/tasks?connector_id&company&status&limit`** runs `paperclip_list_tasks`. `company` defaults to `LOOP_ENGINE_PAPERCLIP_COMPANY_ID`.

The paths follow Paperclip's REST API as documented for its release in the platform's compose file. They have not been called against a live Paperclip (see Not in scope).

### 7. PAPER-MCP: two hub-mcp tools behind their own switch

`services/mcp/src/hub_mcp/paperclip.py` adds `paperclip_status` and `paperclip_tasks` (`connector_id`, `status`?, `limit` 1 to 20, `company`?). They are registered only when `HUB_MCP_PAPERCLIP_ENABLED` is exactly `1`, after the 29. **With the switch off, the server has exactly the 29 tools it had, in the same order**, so the tool inventory, `/connect`'s card, the e2e job and the docs checks are unchanged.

- **Calls:** each tool is one GET to the two loop-engine routes above, through `loop_control.py`'s `_control`. That gives the same URL, token file, timeout, no redirect and redaction as `loop_graphs`.
- **Who:** an unknown caller of the HTTP app is refused before any call.
- **Codes:** loop-engine's `paperclip_disabled` is passed on as `code`. It is the only code `_call` passes on.

### 8. MCP-HARNESS-RECEIPTS

`docs/runbooks/connect-harnesses-to-hub-mcp.md` now says 29 tools (31 with the Paperclip switch on), and its FE-READ-PROOF checklist names all 29. Its new **Receipts** section records what was run on 2026-12-06:

- **Loopback smoke:** hub-mcp on 127.0.0.1, `verdict: PASS` with 29 tools.
- **Claude Code 2.1.280:** `claude mcp add/list/get`, `✔ Connected`.
- **Codex CLI 0.172.0:** `codex mcp add … --bearer-token-env-var`, then `list/get`. The config was written with no token in it. `codex mcp list` never connects, so a Codex session's connection is not claimed.
- **Copilot CLI:** not installed on the authoring machine.

Each client's configuration lived in a throwaway folder (`HOME`, `CLAUDE_CONFIG_DIR`, `CODEX_HOME`), and the only token was a random throwaway value, never printed. `[not tested]` stays only on the live `mcp.<zone>` sign-in, the in-session checks and Copilot.

### Security boundaries

| Boundary | Holds because |
|---|---|
| No write runs unapproved | A write is queued or refused before any call; only the approve compare-and-set's winner runs it; triggers refuse every other move, any change to the request and any delete, on both stores |
| A write runs at most once | Two compare-and-sets (`pending → approved`, `approved → executed/failed`); a crash between them leaves it `approved`, never run again |
| No key in the queue, an answer or a log | Parameters shaped like a key are refused; keys are resolved at the call and redacted from every answer (both OPNsense halves and their Basic form too); the change trail names an action, a status and a time; the log shows `/workbench/approvals/*/approve` |
| Secret values stay unread | OpenBao lists key names from the metadata path only; Keycloak never returns a client secret; Kubernetes never a spec or environment |
| SSRF protection is not weakened | Reads go through `safe_request` (public addresses only, pinned, no redirect); only an allowlisted name goes through the proxy; addresses, loopback, metadata and private ranges stay refused |
| Imports are pinned and bounded | A registered, enabled source on an allowlisted host; a commit or the inspected sha256; 256 KiB, 10 s; verified structure; key-shaped text refused |
| Paperclip is off twice | `LOOP_ENGINE_PAPERCLIP_ENABLED` and `HUB_MCP_PAPERCLIP_ENABLED` both default off; off, nothing is called and hub-mcp keeps 29 tools |
| Admins only | The approval and import routes need an admin from the app's own pages, reads included; loop-engine needs serve's bearer token |

## Rules

1. A connector write is never run on the call that asks for it: it is queued on an approval-gated connector, refused on a read-only one, and run once only after a person approves it.
2. No new dependency. `connector_actions.py`, `connector_reads.py`, `connector_approvals.py`, `reachability.py`, `egress_proxy.py`, `paperclip.py` and `marketplace_import.py` are standard library only; the web app adds no package.
3. Every new switch is off by default: `LOOP_ENGINE_PAPERCLIP_ENABLED`, `HUB_MCP_PAPERCLIP_ENABLED` and the egress proxy (`LOOP_ENGINE_VPS_EGRESS_PROXY` with `LOOP_ENGINE_VPS_EGRESS_HOSTS`).
4. No read action returns a secret's value, and no queued row holds a key.
5. `sql/loop_schema.sql` and hub-mcp's copy stay the same bytes.

## Not in scope

These are owner gates in the platform repository (`jonhill90/central-hub`), named here so they are not lost:

- **Lab egress for loop-engine.** Widening loop-engine's NetworkPolicy to a lab host is an exception to "no lab path". Until then, the six lab kinds' reads work wherever loop-engine can reach them (a laptop, a test), and c1's pages say "Unreachable from c1".
- **vps-egress for loop-engine.** This needs `vpsEgressEnabled`, `vpsEgressHost`, `{namespace: loop-engine, name: loop-engine}` in vps-egress's `allowedClients`, a matching egress rule on 1056, and Paperclip's tailnet listener (D-0046 rule 16).
- **Paperclip live.** Turning on `LOOP_ENGINE_PAPERCLIP_ENABLED` with a Paperclip API key, after the dispatch-plane decision (D-0046 rule 14 against the loop-engine harness queue). The adapter's paths are unverified against a live Paperclip until then.
- **Write-scoped keys.** A GitHub token that may comment and open pull requests, and an Obsidian key, saved on an approval-gated connector.
- **Live harness proof.** A signed-in `mcp.<zone>` session for Claude Code, Codex and Copilot, to drop the remaining `[not tested]`.

## Acceptance criteria

### Automated

In `services/loop-engine/tests/test_spec0059.py`, on SQLite and on PostgreSQL 16 where the `factory` fixture runs both:

1. **CONN-READ-*:**
   - `test_every_lab_kind_has_its_three_typed_reads_and_none_writes`;
   - `test_proxmox_reads_send_a_pve_api_token_and_answer_named_fields_only`;
   - `test_grafana_reads_use_a_bearer_token_and_health_needs_none`;
   - `test_opnsense_reads_send_http_basic_and_never_echo_either_half_of_the_key`;
   - `test_an_opnsense_key_that_is_not_key_colon_secret_is_refused_before_any_call`;
   - `test_keycloak_reads_never_carry_a_client_secret`;
   - `test_openbao_lists_key_names_from_the_metadata_path_and_never_reads_a_value`;
   - `test_kubernetes_reads_answer_names_and_counts_never_a_spec`;
   - `test_a_bad_parameter_is_refused_before_any_call` (seven cases);
   - `test_upstream_errors_map_to_a_status_never_their_text` (401, 403, 404, 429, 500);
   - `test_an_answer_that_is_not_the_expected_shape_is_upstream_error_and_an_echoed_key_is_redacted`;
   - `test_a_lab_name_that_resolves_to_a_private_address_is_ssrf_blocked`.
2. **CONN-UNREACHABLE-BADGES:**
   - `test_c1_egress_is_the_network_policy_s_answer_for_each_kind` (sixteen cases);
   - `test_the_connector_list_carries_each_connector_s_c1_egress`.
3. **PAPER-PROXY:**
   - `test_the_proxy_config_fails_closed_and_refuses_anything_but_a_local_http_proxy_and_named_hosts`;
   - `test_check_endpoint_url_allows_http_with_a_key_only_to_an_allowlisted_name_while_the_proxy_is_set`;
   - `test_a_paperclip_call_goes_through_the_configured_proxy_in_absolute_form_with_its_key`, through a loopback stub proxy;
   - `test_without_the_proxy_a_tailnet_paperclip_fails_closed_and_nothing_is_dialled`;
   - `test_the_proxy_refuses_a_target_off_its_allowlist_even_when_called_directly`.
4. **PAPER-ADAPTER:**
   - `test_paperclip_is_off_by_default_and_answers_paperclip_disabled_with_no_call`;
   - `test_paperclip_on_reads_and_queues_its_writes_for_approval`;
   - `test_the_paperclip_routes_say_off_by_default_and_run_tasks_when_on`.
5. **CONN-APPROVAL-QUEUE:**
   - `test_a_write_is_queued_not_run_and_an_approval_runs_it_exactly_once_with_a_receipt` (SQLite and PostgreSQL 16);
   - `test_a_rejected_write_never_runs_and_a_read_only_connector_queues_nothing` (both);
   - `test_an_approval_whose_connector_turned_read_only_fails_without_a_call` (both);
   - `test_the_store_refuses_any_other_move_a_changed_request_and_a_delete` (both);
   - `test_a_run_s_write_is_queued_once_and_its_approval_is_an_irreversible_effect_of_that_run`, through the `ready_pull_request` deliver hook;
   - `test_the_approval_routes_check_ids_queries_and_bodies_and_are_on_the_log_as_routes`;
   - `test_a_worker_s_granted_write_is_offered_on_an_approval_gated_connector_only_and_its_call_is_queued`;
   - `test_a_queued_write_never_holds_a_key`;
   - `test_the_approval_queue_s_postgres_grants_and_trigger_hold`.
6. **CONN-MARKETPLACE:**
   - `test_import_fetches_a_pinned_manifest_inspects_it_then_installs_one_item_with_an_audit_trail`: fetch, validate, install, list;
   - `test_import_refuses_unlisted_hosts_unpinned_installs_wrong_hashes_big_or_bad_manifests`;
   - `test_import_installs_a_custom_skill_and_a_repo_skill_md_without_any_key`;
   - `test_import_through_the_real_fetcher_refuses_a_name_that_resolves_to_a_private_address`.
7. **The schema:**
   - `test_loop_schema_pg.py`: the table is applied on PostgreSQL 16 with the SQLite store's columns;
   - `test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file`;
   - `test_migrate_and_facts_emit.py`: three more triggers, and two migrations at once still take turns.
8. **Earlier specs, with writes queued:** `test_spec0046.py`, whose write and context cases now expect a queue, and `test_spec0056_runtime.py`, whose worker still never sees an ungranted write.

In `services/mcp/tests/test_paperclip_tools.py`:

- `test_off_by_default_the_server_keeps_its_29_tools` (unset, empty, `0`, `true`, `yes`, ` 1`);
- `test_on_the_two_paperclip_tools_are_registered_after_the_29`;
- `test_each_tool_is_one_get_to_loop_engine_with_the_bearer_token`;
- `test_loop_engines_switch_off_is_passed_on_honestly`;
- `test_an_unknown_caller_of_the_http_app_is_refused_before_any_call`;
- `test_off_without_the_loop_api_url_and_arguments_checked_before_any_call`;
- `test_a_status_answer_without_enabled_is_a_bad_response`;
- `test_company_is_passed_as_a_query_param_only_when_given`.

`test_tool_inventory.py` still asserts exactly 29 tools.

In `services/web/tests/spec0059.test.ts`:

- **c1 egress:**
  - `names every kind honestly: lab systems unreachable, Paperclip and an in-cluster OpenBao behind a switch, public HTTPS reachable`;
  - `renders readable badges for blocked systems and none for a reachable one, on saved connectors and quick-connect templates`;
  - `a connector row passes loop-engine's c1_egress through, computes it for an older loop-engine, and refuses a bad one`.
- **The proxy rule:**
  - `allows http with a key to a named, allowlisted VPS host only while the proxy is set`;
  - `fails closed: no proxy, a host not on the list, or an address literal`.
- **Connector actions:**
  - `restates loop-engine's catalog: every kind's reads, and the writes it queues`;
  - `checks each new action's params, a boolean draft and a long body, and refuses an unknown one`;
  - `passes a queued write's answer on, and offers a write in the drawer only on an approval-gated connector`.
- **Approvals:**
  - `lists for an admin only, passes the checked query on, and keeps the contract's fields`;
  - `approves and rejects from this site with the actor, and passes the outcome on`;
  - `refuses off, cross-origin, a viewer, a bad id or note before any call, and a decided one is 409 with its code`;
  - `checks its answers field by field`;
  - the panel's off, signed-out, viewer, pending and empty states.
- **Marketplace import:**
  - `inspects then installs for an admin from this site, the install pinned to the inspected sha256`;
  - its refusals before any call.
- **Paperclip:** `reads for any signed-in caller, off by default, and the card says the switch is off`.
- **`/connect/systems`:** `an admin's page shows the approval queue with its honest empty state and the Paperclip card`.

The contract (`contract/openapi.test.ts`) lists the five new paths of `openapi/hub-api.yaml`.

### Manual

1. **Approve a write end to end, on a laptop.**
   - **How:** run `loop-engine serve` with a workbench store, save an approval-gated GitHub connector with a write-scoped key on `/connect/systems`, and Run Action `comment_issue` on a test issue.
   - **Expect:**
     - the answer is `queued` and the issue has no comment;
     - Approve in the Approval Queue posts it once, and the row shows `executed` with the comment's URL;
     - a second Approve is refused.
2. **On c1, after the owner's gates above.**
   - **How:** turn on vps-egress for loop-engine, `LOOP_ENGINE_VPS_EGRESS_PROXY`, `LOOP_ENGINE_VPS_EGRESS_HOSTS` and `LOOP_ENGINE_PAPERCLIP_ENABLED`.
   - **Expect:**
     - the Paperclip card says on;
     - the connector's badge clears;
     - `paperclip_health` answers through the proxy.

## Verification

Run from the repository root and each service's folder, as CI does:

| Check | Command | Result on this change |
|---|---|---|
| Docs standards | `python3 -I scripts/check_docs.py` | 82 documents, 0 violations |
| Links | `scripts/check-links.py` | ok |
| The doc checker's own tests | `python3 -m unittest discover -s scripts -p 'test_*.py'` | all pass |
| Every other `ci/docs` step | the job's inline checks, in order, on a copy of the tracked and new files | all pass: topology fixtures 19, 0 differences; the runs fixture's tables all in loop-engine; 36 brand marks; 1,453 words and 996 PDF terms; the drawings, catalog, ontology and bundled graphs unchanged; hygiene clean (no dotted private address or tailnet name: tests join them at run time) |
| hub-mcp's schema copy | `tail -n +3 services/mcp/tests/loop_schema.sql \| cmp - services/loop-engine/sql/loop_schema.sql` | identical |
| loop-engine | `pytest -q -p no:cacheprovider -rs` (a throwaway PostgreSQL 16 cluster) | 2,231 passed, none skipped; `test_spec0059.py` 64 |
| loop-engine's graphs | `validate --validate-only graphs/*.json` and `run --dry-run` of each, with and without a changed file | 19 valid; every dry run exits 0 or 3 |
| hub-mcp | `HUB_MCP_REQUIRE_PG=1 pytest` with `TEST_PG_DSN` (PostgreSQL 16.16, en_US.UTF-8, scram) | 819 passed; 29 tools by default, 31 with the switch |
| Web app | `npm audit --omit=dev`, `npm run lint`, `npm test`, `npm run build`, `npm run contract` against the built app | 0 vulnerabilities; clean; 717 passed (15 skipped: the PostgreSQL reader cases without `HUB_FACTS_TEST_DSN`); build clean; 63 contract tests passed |
| Cross-check | loop-engine's real answers (approvals, approve, reject, a failed approval, connectors, import preview and install, Paperclip status) passed through the web app's validators | every one accepted |
| Visual harness | `scripts/realdata_visual_harness.py --allow-fixture-self-test` (the notebook's real `facts-graph.sql` is not on the authoring machine), and `/connect/systems` photographed dark and light | no route failure; the badges read at 11.5px in both themes |
