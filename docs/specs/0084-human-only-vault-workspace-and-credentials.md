---
id: SPEC-0084
kind: spec
title: A human-only reveal, a credentials namespace and the Vault workspace on /connect/guardrails
status: proposed
created: 2026-12-12
updated: 2026-12-12
supersedes: []
superseded-by:
---

# Spec 0084: A human-only reveal, a credentials namespace and the Vault workspace on /connect/guardrails

## Context

Spec 0045 made loop-engine's secret vault write-only: no route read a value back, so a stolen admin session could replace or remove a key but never learn one. The owner asked, for PR #122, for a vault a person can work in: their own credentials kept beside the providers' and connectors' keys, each revealed to them on demand, copied, rotated and deleted, and a SOPS (`age`) template for GitOps bundles. This spec relaxes spec 0045's rule for people only. The trade is stated: a stolen admin session, from the app's own pages, can now read a value; every reveal is recorded with its actor. Agents keep spec 0045's rule whole: hub-mcp has no tool that reaches a secret route, and no live call ever reads a credential.

## Approach

- **loop-engine** (`secret_vault.py`): a third namespace, `credentials` (`vault:credentials/<slug>`). `resolve`, a live call's read, refuses it, and the workbench's reference rule (`workbench.py`) still takes only `vault:providers/*` on a provider and `vault:connectors/*` on a connector, so no row names a credential. `Vault.reveal(namespace, slug)` answers `{secret_ref, found: true, value, hint, revealed_at}`, or `vault_not_found` (404) with a fixed sentence.
- **loop-engine** (`api.py`): `POST /workbench/secrets/<namespace>/<slug>/reveal`, no body. Without `X-Central-Hub-Reveal: human` it is `403 human_reveal_required`; without a non-blank `X-Central-Hub-Actor` it is `400`; both before the vault is touched. A reveal appends a `secret` row to the change trail (op `executed`, "secret revealed") in the same transaction and writes one log line, `secret revealed: <ref> by <actor>`; neither holds the value or its hint. Every answer is `Cache-Control: no-store`.
- **The web app** (`src/lib/secret-vault.ts` `revealSecret`, route `src/app/api/v1/workbench/secrets/[namespace]/[slug]/reveal/route.ts`): in order, loop control on (503); a same-origin `Origin` (required, where a change allows none), `X-Central-Hub-Action: 1` and `X-Central-Hub-Reveal: human` (403); a valid OIDC session (401) in `LOOP_ENGINE_ADMIN_GROUPS`, default `lab-admins` (403); no query and a good namespace and slug (400); then one call carrying `X-Central-Hub-Reveal: human` and the admin's actor, its answer kept to four checked fields (`revealedOut`, else 502). Nothing is logged; a refusal never carries the value.
- **The Vault workspace** (`src/components/VaultWorkspace.tsx`, `/connect/guardrails?view=vault`): the backend loop-engine reports (OpenBao KV v2, Kubernetes Secret, Local File or Disabled; nothing guessed); a SOPS line saying bundles are not read here; links to OpenBao's and Vaultwarden's own UIs from `NEXT_PUBLIC_OPENBAO_URL` and `NEXT_PUBLIC_VAULTWARDEN_URL` (https only, read on the server at request time; unset is "Not configured"). Namespace tabs (All, Credentials, Providers, Connectors) and a search over a bounded scroll table of references, each masked, with Reveal (15 seconds, then hidden; Hide, or the tab hidden, hides it at once), Copy, Rotate / Edit and Delete (with a confirmation). An add / update form (namespace `credentials` by default, slug, a masked value with show / hide and a 32-character CSPRNG password from `crypto.getRandomValues`), and **Copy SOPS template**: key names and placeholders with the `sops -e` command, never a value.

## Acceptance criteria

- `credentials` is a namespace of the vault and of its references, and no live call (`resolve`, a provider's or a connector's key) reads one (`services/loop-engine/tests/test_secret_vault.py::test_no_live_call_ever_resolves_a_credential`).
- A reveal with `X-Central-Hub-Reveal: human` and an actor answers the value no-store and records only the actor and the reference on the trail and in the log; without the header it is 403, without an actor 400, with nothing stored 404, with the vault off 503, each leaving no trail row (`services/loop-engine/tests/test_secret_vault.py`).
- hub-mcp still has exactly 37 tools, none named for a secret, and no hub-mcp module names a secret route or `X-Central-Hub-Reveal` (`services/mcp/tests/test_tool_inventory.py::test_no_tool_reveals_a_vault_secret`).
- The web app's reveal refuses, before any call, a request with no `Origin`, another site's, no action header, no or another `X-Central-Hub-Reveal`, no session (401), a viewer (403), loop control off (503) and a bad namespace, slug or query (400); an admin's answer is the four fields, no-store; an answer outside the contract is 502 without the value (`services/web/tests/vault-workspace.test.ts`).
- The Vault workspace shows the reported backend, masked rows with Reveal, Copy, Rotate and Delete, namespace tabs with counts, "Not configured" for an unset external UI, the CSPRNG generator and a value-free SOPS template; the touched files name no private host (`services/web/tests/vault-workspace.test.ts`, `services/web/tests/spec0049.test.ts`).
- No new npm or Python dependency, no hex colour outside `tokens.css`, 15 pages and the Screenfit layout unchanged (`services/web/tests/slate.test.ts`, `services/web/tests/screenfit-layout.test.ts`, `python3 docs/reference/images/build.py --check`).

## Not in scope

- Reading SOPS bundles or their posture from the GitOps repository; the page says so rather than guessing.
- Moving c1's vault from `k8s-secret` to `openbao` (platform D-0010, proposed).
- A reveal for any caller but a signed-in admin on the web app: hub-mcp, agents, boxes and the worker token never reach it.
