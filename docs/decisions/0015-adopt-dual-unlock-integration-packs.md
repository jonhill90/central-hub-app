---
id: D-0015
kind: adr
title: Adopt Dual-Unlock Integration Pack schema and starter packs
status: accepted
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-26T09:13:49Z
  approved-commit: 42888eed14904b978327c1f41e6b13398e69d16e
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0015 approved by owner overnight directive and authored in commit 42888eed14904b978327c1f41e6b13398e69d16e"
  check: "merged on main in commit 42888ee with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 42888ee"
revisit-when: integration packs require signed remote registries or executable install hooks
---

# Adopt Dual-Unlock Integration Pack schema and starter packs

## Context and Problem Statement

Hardcoding every external integration inside `loop-engine` and `hub-mcp` does not scale and obscures licensing posture. PR #161 (`ada10a1`) introduced the Dual-Unlock Integration Pack schema (`packs/schema/pack.schema.json`), loader, API, and `hub-mcp` discovery tools (`pack_list`, `pack_inspect`), and PR #163 (`1bf2395`) shipped three starter strict-FOSS packs: `docker`, `github`, and `mem0-qdrant`.

## Decision Drivers

- **Security:** packs are declarative JSON + `SKILL.md` manifests validated against a strict JSON Schema; no arbitrary code execution occurs on load.
- **Replaceability (strict FOSS):** every starter pack declares its license and exit path; packs are plain files under version control.
- **Understandability and Operational Excellence:** both humans (`SKILL.md`) and agents (`pack_list`, `pack_inspect`) read the same canonical pack definition.
- **Reliability:** malformed packs fail schema validation loudly at load time.

## Considered Options

1. Store integrations as declarative Dual-Unlock packs (`pack.json` + `SKILL.md`) validated by `packs/schema/pack.schema.json`.
2. Hardcode every integration in Python inside `services/loop-engine/` and `services/mcp/`.
3. Execute arbitrary remote install scripts from third-party repositories.

## Decision Outcome

Chosen option: **1**. Central Hub adopts declarative Dual-Unlock Integration Packs loaded by `services/loop-engine/src/loop_engine/packs.py` and surfaced read-only via `services/loop-engine/src/loop_engine/api.py` and `services/mcp/src/hub_mcp/connector_bridge.py` ([spec 0087](../specs/0087-dual-unlock-integration-packs.md)).

### Consequences

- Good: single source of truth for both operator skills and agent discovery.
- Good: adding a new strict-FOSS integration requires only a validated `pack.json` and `SKILL.md`.
- Bad: packs currently describe capabilities declaratively and do not auto-install host binaries.

### Confirmation

- `services/loop-engine/tests/test_packs.py` and `services/loop-engine/tests/test_starter_packs.py` validate schema enforcement and starter packs.
- `services/mcp/tests/test_pack_tools.py` and `services/mcp/tests/test_starter_packs_smoke.py` validate MCP discovery.

### Exit path

Remove `packs/` and `services/loop-engine/src/loop_engine/packs.py`, and unregister `pack_list` and `pack_inspect` from `services/mcp/src/hub_mcp/server.py`. Existing connector definitions continue operating unchanged.

## Pros and Cons of the Options

### Option 1: Declarative Dual-Unlock packs

- Good: safe, inspectable, version-controlled, strict FOSS.
- Bad: no automatic remote package installation.

### Option 2: Hardcoded Python integrations

- Good: fewer schema files initially.
- Bad: couples core services to every external tool.

### Option 3: Arbitrary remote install scripts

- Good: zero manual setup.
- Bad: severe supply-chain security risk.

## More Information

- Related: [spec 0087](../specs/0087-dual-unlock-integration-packs.md), [D-0014](0014-introduce-pluggable-memory-provider-and-readonly-connectors.md).
