---
id: SPEC-0090
kind: spec
title: Google Antigravity Dual-Unlock Pack and official CLI/ACP/Conversations adapter
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0090: Google Antigravity Dual-Unlock Pack and official CLI/ACP/Conversations adapter

## Context

Central Hub's Dual-Unlock Integration Pack system ([SPEC-0087](0087-dual-unlock-integration-packs.md)) ships strict-FOSS declarative packs under `packs/`. To expose Google Antigravity (`agy`) harness health, recent conversations, and usage safely to both humans and agents without scraping OAuth tokens or installing third-party dependencies, we add the `packs/antigravity/` pack and a pure-stdlib adapter module in `loop-engine`.

## Approach

- **Pack manifest and skill** (`packs/antigravity/pack.json`, `packs/antigravity/SKILL.md`): declares read-only actions (`agy_status`, `agy_conversations`, `agy_usage`) and typed UI widgets (`stat-strip`, `status-list`, `data-table`) conforming to `packs/schema/pack.schema.json`.
- **Pure-stdlib adapter** (`services/loop-engine/src/loop_engine/agy_adapter.py`):
  - Loopback-only Conversations HTTP+JSON API client (`AGY_CONVERSATIONS_URL`, default `http://127.0.0.1:42424`), rejecting non-loopback hosts to prevent SSRF, with a 3 s timeout and graceful `not_connected` / `measured: False` fallback.
  - Official `agy usage` CLI parser invoked with `subprocess.run(..., shell=False, timeout=5)` that redacts email addresses, bearer tokens, and secret-like strings, and returns `not_installed` when `agy` is absent.
  - Pure `build_agy_command(...)` builder for allowlisted `agy` CLI/ACP invocations (`--model`, `--cwd`, `--prompt`, `--acp`), rejecting unknown flags, flag injection, and shell metacharacters.
- **HTTP API routes** (`services/loop-engine/src/loop_engine/api.py`): exposes `GET /api/v1/harnesses/agy/status` and `GET /api/v1/harnesses/agy/conversations`.
- **Pack loader & manifest**: `packs/antigravity` auto-loads alongside `docker`, `github`, and `mem0-qdrant` (`4` valid packs total).

## Acceptance criteria

- `packs/antigravity/pack.json` and `SKILL.md` pass schema and loader validation (`services/loop-engine/tests/test_starter_packs.py`).
- Offline Conversations API, mocked HTTP+JSON success, SSRF non-loopback rejection, `agy usage` email/secret scrubbing, missing-binary fallback, and `build_agy_command` allowlist/injection checks pass (`services/loop-engine/tests/test_agy_adapter.py`).
- `GET /api/v1/harnesses/agy/status` and `GET /api/v1/harnesses/agy/conversations` return JSON cleanly (`services/loop-engine/tests/test_agy_adapter.py`).
- Existing pack loader and MCP discovery tests pass with the 4th pack (`services/loop-engine/tests/test_packs.py`, `services/mcp/tests/test_pack_tools.py`).

## Not in scope

- Executing `agy` task dispatches automatically from HTTP routes.
- Reading OAuth, cookie, session, or keychain files.
- Supporting non-loopback remote Conversations API hosts.
