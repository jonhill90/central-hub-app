---
id: SPEC-0126
kind: spec
title: Remote Studio code edit and live pack probes
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Remote Studio code edit and live pack probes

## Context

A server-hosted Studio has no local editor checkout. The pack catalog also
cannot infer workstation availability from a manifest. Both operations need
fresh evidence from a workstation that can reach the relevant tools.

## Approach

Deploy loop-engine first with the workbench store, API credential and separate
worker credential enabled. Configure the web service for OIDC, admin groups,
the loop-engine URL and API token file as for loop control. Leave
`STUDIO_CODE_EDIT_WORKTREE` unset on the server. Setting it selects only
the existing loopback development flow, even when that checkout is invalid.

Run the following from the installed loop-engine environment on a trusted
workstation. Supply credentials through the existing secret manager. Give
the publisher exactly one credential source. Use `--token-file` to reuse
the worker's existing mode 0600 file or `--bearer-token-env` to name an
environment variable containing the worker credential.
Set `PACK_DNS_DOMAIN` to the private DNS suffix. Override individual full
probe URLs with `PACK_URL_<ID>` using uppercase and underscores for hyphens.
In particular set `PACK_URL_APPS_HOST` to the application host HTTPS URL.
Verify each service alias and path in `pack_probe_daemon.py` against the site
before interpreting an unreachable endpoint as a service outage.

```sh
python -m loop_engine probe-packs --once --api-url "$ENGINE_URL" --bearer-token-env PACK_WORKER
python -m loop_engine probe-packs --loop --api-url "$ENGINE_URL" --token-file "$WORKER_FILE"
python -m loop_engine worker --studio --harnesses antigravity --worker-id studio-editor \
  --hub-url "$ENGINE_URL" --token-file "$WORKER_FILE" --workdir "$EDIT_TREE"
```

Supervise the two long-running processes independently. Run one publisher
per store and disable overlapping worker snapshots. Every 30 seconds after
a sweep, the publisher repeats the checks. It posts to
`/workbench/harness/packs/telemetry`. CLI versions establish availability only.
Antigravity also checks sign-in and Docker queries the server version.
HTTPS GETs discard bodies and never follow redirects. HTTP 401 and 403
mean authentication is needed. Success maps from `ok` to the widget
contract's `live`. Service Integrations at `/connect/systems` shows fresh
measurements including the three endpoints without widget manifests.

Use an isolated worker account with a signed-in agy CLI and a clean linked
worktree of this repository under `/tmp/wt-*` on a dedicated `feat/` branch.
The working directory alone provides no OS sandbox. Keep unrelated credentials
and writable checkouts outside the worker's access. The worker accepts tracked
edits only. Review and commit or discard changes before reusing that worktree.
It never automatically pushes or opens a PR. It looks up an existing branch
PR via gh and returns a null link if none is available.

The dock posts to `/api/v1/studio/code-edit` and polls the returned job ID
under the same route with the action header. The server fixes the repository
and harness. Ordinary workers skip these jobs. Stop the publisher and Studio
worker to withdraw the integration, cancel pending edits before rollback,
and revert web then loop-engine. Stored snapshots expire under the existing
TTL. No schema migration is required.

## Acceptance criteria

- `test_real_once`, `test_worker_snapshot_contract`, `test_reject_cleartext`
  and `test_cli_auth_and_sanitization` verify coverage, CLI outcomes, HTTP
  publication, credential boundaries and the fresh status feed.
- `test_studio_queue` and `test_real_git_receipt` verify scoped submission,
  claim isolation, completion, polling and tracked Git output.
- `loop-control.test.ts` covers the authenticated remote routes, origin,
  path and prompt checks, output scrubbing and PR restrictions.
  `studio-code-edit.test.ts` verifies local mode.
