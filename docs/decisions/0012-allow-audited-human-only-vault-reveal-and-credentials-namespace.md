---
id: D-0012
kind: adr
title: Allow audited human-only secret reveal and a credentials namespace in the Vault UI, with zero agent access
status: accepted
date: 2026-12-12
created: 2026-12-23
updated: 2026-12-23
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-12
  approved-commit: 70247d05e4fea7903f02442956d4a94048ae38bc
  approval-ref: PR #122 (spec 0084)
  approval-names: "PR #122 (spec 0084) and commit 70247d05e4fea7903f02442956d4a94048ae38bc"
  check: "merged on main in commit 70247d0 (2026-12-12) with CI passing; promoted from spec 0084 to ADR on 2026-12-23"
  merged: "merged on main as 70247d0 (2026-12-13T02:27:09Z)"
revisit-when: c1's vault backend moves from k8s-secret to openbao (platform D-0010), or human secret viewing moves exclusively to external OpenBao/Vaultwarden UIs
---

# Allow audited human-only secret reveal and a credentials namespace in the Vault UI, with zero agent access

## Context and Problem Statement

Spec 0045 built `loop-engine`'s secret vault (`providers` and `connectors` namespaces) as strictly write-only over HTTP: values went in once and no API route ever returned them. On 2026-12-12, the owner requested a human-usable Vault workspace on `/connect/guardrails?view=vault` (PR #122) to manage personal credentials alongside provider and connector keys — including on-demand reveal, copy, rotate, delete, and a value-free SOPS (`age`) template helper — while preserving zero secret access for agents.

## Decision Drivers

- **Human usability without raw cluster access:** a signed-in admin should inspect, copy, rotate, and delete stored secrets from `/connect/guardrails?view=vault` rather than shelling into Kubernetes Secrets.
- **Strict agent blindness:** `hub-mcp`, agent runs, live boxes, and worker tokens must never reach any secret route or resolve a human credential.
- **Explicit security trade-off and auditability:** relaxing Spec 0045's write-only HTTP rule for humans must require defense-in-depth headers, admin OIDC verification, no-store caching, short client-side display lifetime, and an append-only audit trail.
- **Swappable FOSS backends (`AGENTS.md` rules 4 and 6):** zero new dependencies; keep `disabled`, `file`, `k8s-secret`, and `openbao` backends behind one vault module.

## Considered Options

1. Add a human-only `credentials` namespace (blocked from `resolve()`) and an audited, same-origin admin reveal route (`POST /workbench/secrets/<namespace>/<slug>/reveal`) exposed only in the web app's Vault workspace, while keeping `hub-mcp` completely unwired from secret routes.
2. Keep `loop-engine`'s vault strictly write-only over HTTP and require humans to view or manage all credentials exclusively in external OpenBao or Vaultwarden UIs.
3. Expose secret reads to both web admins and admin-gated `hub-mcp` tools.

## Decision Outcome

Chosen option: **1**. Spec 0045's write-only HTTP rule is relaxed for signed-in human admins on the web app only, and a third `credentials` namespace is added exclusively for human use ([spec 0084](../specs/0084-human-only-vault-workspace-and-credentials.md), merged in PR #122 `70247d0`).

- **Namespace isolation in `loop-engine` (`services/loop-engine/src/loop_engine/secret_vault.py`, `services/loop-engine/src/loop_engine/workbench.py`):** `NAMESPACES` adds `credentials` (`vault:credentials/<slug>`), while `LIVE_NAMESPACES` stays `("providers", "connectors")`. `Vault.resolve()` refuses `credentials`, and provider/connector workbench rows still accept only `vault:providers/*` or `vault:connectors/*`, so no live call or agent can ever resolve a human credential.
- **Audited reveal route in `loop-engine` (`services/loop-engine/src/loop_engine/api.py`):** `POST /workbench/secrets/<namespace>/<slug>/reveal` (empty body) refuses any request missing `X-Central-Hub-Reveal: human` (`403 human_reveal_required`) or a non-blank `X-Central-Hub-Actor` (`400`) before touching the vault. Every reveal writes a `secret` row (`op: executed`, `"secret revealed"`) to the change trail in the same transaction and logs `secret revealed: <ref> by <actor>` without the value or hint. Responses set `Cache-Control: no-store`.
- **Web app enforcement (`services/web/src/lib/secret-vault.ts`, `services/web/src/lib/vault.ts`, `services/web/src/app/api/v1/workbench/secrets/[namespace]/[slug]/reveal/route.ts`):** checks in order: loop control configured (`503`), mandatory same-origin `Origin` header plus `X-Central-Hub-Action: 1` and `X-Central-Hub-Reveal: human` (`403`), valid OIDC session (`401`) in `LOOP_ENGINE_ADMIN_GROUPS` (`403`), no query string and valid namespace/slug (`400`), then calls `loop-engine` and rebuilds the response strictly through `revealedOut` (`502` on contract mismatch) with `Cache-Control: no-store` and zero value logging.
- **Vault workspace UI (`services/web/src/components/VaultWorkspace.tsx`, `services/web/src/app/connect/guardrails/page.tsx`):** shows the reported backend (`openbao`, `k8s-secret`, `file`, or `disabled`), optional HTTPS links to external OpenBao and Vaultwarden UIs (`NEXT_PUBLIC_OPENBAO_URL`, `NEXT_PUBLIC_VAULTWARDEN_URL`), masked rows with 15-second auto-hide (cleared immediately on Hide or tab visibility change), a browser CSPRNG password generator (`crypto.getRandomValues`), and a value-free SOPS (`age`) template helper.
- **Zero agent surface (`services/mcp/tests/test_tool_inventory.py`):** `hub-mcp` registers zero vault or reveal tools and no `hub-mcp` module names any secret route or `X-Central-Hub-Reveal`.

Diagram: [the architecture page](../architecture.md) shows the web-to-`loop-engine` vault path and `hub-mcp`'s separation from the vault.

### Consequences

- Good: a human admin has one audited workspace to manage credentials and keys, generate strong values, and copy SOPS templates without touching raw Kubernetes Secrets.
- Good: agents remain strictly isolated from all secret values (`hub-mcp` has zero vault routes; `resolve()` refuses `credentials`).
- Bad (stated trade-off): a compromised admin OIDC session used from the web app's own origin can now read stored secret values back, whereas Spec 0045 restricted a stolen session to overwrite or delete. Every reveal is recorded with its actor and reference.
- Bad: SOPS GitOps bundles are not read or decrypted in the UI (the workspace states this explicitly and emits placeholders only).

### Confirmation

- `services/loop-engine/tests/test_secret_vault.py` (including `test_no_live_call_ever_resolves_a_credential`), `services/mcp/tests/test_tool_inventory.py::test_no_tool_reveals_a_vault_secret`, and `services/web/tests/vault-workspace.test.ts` run in CI (`loop-engine`, `hub-mcp`, and `app` jobs).
- Deployment status (platform D-0074): built and merged on `main` (`70247d0`). As recorded in [the architecture page](../architecture.md), `c1` currently runs the `k8s-secret` backend (`workbench-secrets`); moving `c1` to the `openbao` backend remains proposed under platform D-0010.

### Exit path

Delete `services/web/src/app/api/v1/workbench/secrets/[namespace]/[slug]/reveal/route.ts`, `revealSecret` in `services/web/src/lib/secret-vault.ts`, and the `/reveal` handler in `services/loop-engine/src/loop_engine/api.py` to restore Spec 0045's strict write-only behavior immediately without migrating or losing stored secrets. Switch vault storage backends at any time via `LOOP_ENGINE_VAULT_BACKEND` (`openbao`, `k8s-secret`, `file`, or `disabled`), or retire the in-app `credentials` namespace in favor of the linked external OpenBao/Vaultwarden UIs.

## Pros and Cons of the Options

### Option 1: Audited human-only reveal + `credentials` namespace in web + `loop-engine`

- Good: meets the owner's single-workspace operational need while keeping `hub-mcp` and live agent calls completely blind to `credentials` and secret reveals.
- Bad: widens the impact of a stolen admin browser session to secret exfiltration (mitigated by same-origin enforcement, explicit reveal header, 15-second auto-hide, and mandatory audit trail).

### Option 2: Strict write-only vault forever

- Good: a stolen admin session can never read a stored secret back through the web app.
- Bad: forces context-switching to external UIs or raw `kubectl` inspection for routine key verification and credential rotation.

### Option 3: Expose secret reads to admin-gated `hub-mcp` tools

- Good: fewer boundary differences between web and MCP admins.
- Bad: violates prompt-injection and agent-isolation principles by allowing secret values into LLM context windows.

## More Information

- Related: [spec 0084](../specs/0084-human-only-vault-workspace-and-credentials.md), [spec 0045](../specs/0045-ui-secret-vault-and-ontology-projection.md), [the architecture page](../architecture.md), [the web app reference](../reference/web-app.md), platform D-0010 (proposed).
