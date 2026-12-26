---
id: SPEC-0093
kind: spec
title: Complete 19-pack lab integration fleet
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0093: Complete 19-pack lab integration fleet

## Context

Following the Dual-Unlock Integration Pack schema (`SPEC-0087`), the Antigravity adapter pack (`SPEC-0090`), and the dynamic `GET /api/v1/packs/widgets` feed (`SPEC-0092`), Central Hub starts with 4 packs (`antigravity`, `docker`, `github`, `mem0-qdrant`). Operating a full multi-harness homelab requires declarative, read-only manifests across all core coding harnesses, control planes, infrastructure services, identity providers, and knowledge vaults.

## Approach

Add 15 new Dual-Unlock Integration Packs under `packs/` (strict-FOSS upstream integrations plus MIT adapter-only manifests for external vendor CLIs), each with a schema-validated `pack.json` and a concise `SKILL.md` (`<= 80` lines), bringing the fleet to **19 packs**:

- **Existing (4):** `antigravity`, `docker`, `github`, `mem0-qdrant`
- **Harnesses & Control Planes (8):** `claude-code` (MIT adapter-only), `codex`, `herdr`, `hermes`, `openclaw`, `paperclip`, `rex` (MIT adapter-only), `t3-code`
- **Lab Infra, Identity & Knowledge (7):** `keycloak`, `kubernetes`, `local-gpu`, `obsidian-notebook`, `openbao`, `proxmox`, `tailscale-dns`

`rex` and `claude-code` are tagged `cli-adapter` (not `foss`): their pack manifests and adapter metadata are MIT-licensed, while the external CLI binaries are governed by their own vendor terms.

All 15 new packs:
- Declare `connector.mode = "connect-existing"` and `connector.read_only = true` with read-only probe definitions and scoped actions.
- Use env-var placeholders (`${...}`) only for endpoints and credentials; zero hardcoded secrets, internal domains, private IPs, or personal paths (`D-0013`).
- Declare typed widgets strictly from the 8 core primitives (`stat-strip`, `status-list`, `data-table`, `log-stream`, `timeline`, `key-value`, `action-bar`, `live-feed`).
- Are auto-discovered by `loop_engine.packs.list_packs()`, `GET /api/v1/packs/widgets`, and `hub-mcp` `pack_list` with zero code changes to the loader.

## Acceptance criteria

- All 19 checked-in packs validate against `packs/schema/pack.schema.json`, pass secret/credential linting, and are discovered in sorted order by `hub-mcp` `pack_list` (`services/mcp/tests/test_starter_packs_smoke.py`).
- `python3 scripts/check_docs.py` exits `0` with `0` errors.
- Zero occurrences of private domains, tailnet hostnames, private IPs, or local user paths appear in `packs/` or `docs/specs/0093-complete-lab-integration-pack-fleet.md`.

## Not in scope

- Implementing live runtime connectors or mutations for the 15 newly declared packs.
- Modifying `services/web/`, `docs/decisions/`, or `tools/hub-chrome-overlay/`.
