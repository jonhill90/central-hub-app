---
id: D-0018
kind: adr
title: Integrate Antigravity via official CLI, ACP, and loopback Conversations API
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
  approved-commit: 8258dbaa14337fa69256f55d0a6ee5804aa0e702
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0018 approved by owner overnight directive and authored in commit 8258dbaa14337fa69256f55d0a6ee5804aa0e702"
  check: "merged on main in commit 8258dba with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 8258dba"
revisit-when: Antigravity exposes a remote authenticated API that replaces loopback Conversations HTTP+JSON
---

# Integrate Antigravity via official CLI, ACP, and loopback Conversations API

## Context and Problem Statement

Central Hub needs read-only visibility into Google Antigravity (`agy`) harness status, conversations, and usage without scraping private OAuth/cookie/keychain files or adding third-party SDK dependencies.

## Decision Drivers

- **Security:** zero OAuth/token scraping, loopback-only SSRF guard for `AGY_CONVERSATIONS_URL`, `shell=False` subprocess execution, strict allowlisted CLI flags, and email/secret scrubbing on all output.
- **Reliability:** offline or uninstalled environments degrade cleanly to `not_connected` / `not_installed` with bounded timeouts (`<= 3 s` HTTP, `<= 5 s` CLI).
- **Replaceability:** pure-stdlib adapter behind a narrow module boundary (`agy_adapter.py`) and declarative Dual-Unlock Pack (`packs/antigravity/`) can be swapped for any ACP/CLI harness.
- **Cost Optimization:** zero extra Python dependencies or paid SDKs.

## Considered Options

1. Integrate via official `agy` CLI (`shell=False`), allowlisted ACP command builder, and loopback Conversations HTTP+JSON API in a pure-stdlib adapter plus Dual-Unlock Pack.
2. Scrape local auth/cookie/keychain files to call undocumented endpoints.
3. Add a third-party wrapper library or daemon service.

## Decision Outcome

Chosen option: **1**. Add `packs/antigravity/` and `services/loop-engine/src/loop_engine/agy_adapter.py`, exposing `GET /api/v1/harnesses/agy/status` and `GET /api/v1/harnesses/agy/conversations` ([spec 0090](../specs/0090-antigravity-pack-and-adapter.md)).

### Consequences

- Good: zero secret exposure, zero external dependencies, deterministic offline behavior, and automatic discovery via `list_packs()` and `capability_manifest`.
- Bad: requires a local `agy` binary or loopback Conversations API for live (`measured: true`) telemetry.

### Confirmation

- `services/loop-engine/tests/test_agy_adapter.py` verifies SSRF rejection, offline fallbacks, scrubbing, command builder allowlists, and HTTP routes.
- `services/loop-engine/tests/test_starter_packs.py` verifies all 4 packs validate against `pack.schema.json`.

### Exit path

Remove `packs/antigravity/`, `services/loop-engine/src/loop_engine/agy_adapter.py`, and the two `/api/v1/harnesses/agy/*` routes from `services/loop-engine/src/loop_engine/api.py`.

## Pros and Cons of the Options

### Option 1: Official CLI, ACP builder, and loopback Conversations API

- Good: secure, pure stdlib, replaceable, offline-safe.
- Bad: loopback-only by default.

### Option 2: Scrape local auth/cookie/keychain files

- Good: none.
- Bad: violates credential hygiene and breaks on format changes.

### Option 3: Third-party wrapper library or daemon

- Good: may bundle extra helpers.
- Bad: extra dependency and maintenance surface.

## More Information

- Related: [spec 0090](../specs/0090-antigravity-pack-and-adapter.md), [D-0015](0015-adopt-dual-unlock-integration-packs.md).
