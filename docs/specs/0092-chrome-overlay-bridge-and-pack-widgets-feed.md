---
id: SPEC-0092
kind: spec
title: Chrome overlay bridge promotion and live pack widgets feed
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0092: Chrome overlay bridge promotion and live pack widgets feed

## Context

Central Hub needs a zero-dependency, strict-FOSS MIT Chrome overlay bridge (`tools/hub-chrome-overlay/`) bound strictly to loopback (`127.0.0.1:3789`) for local UI inspection and agent-assisted edits, plus a dynamic `GET /api/v1/packs/widgets` feed in `loop-engine` so front-end surfaces can render typed widget specs across all installed Dual-Unlock Integration Packs without hardcoding pack lists.

## Approach

- **Overlay bridge promotion** (`tools/hub-chrome-overlay/`): promote the 7 MIT-licensed files (`LICENSE`, `README.md`, `background.js`, `bridge-server.mjs`, `content.js`, `manifest.json`, `overlay.css`) with zero new npm dependencies in `services/web/package.json`. Bind strictly to `127.0.0.1:3789`, restrict `Host` and `Origin` headers to loopback dev origins (plus an explicit `--extension-id` if configured), require `--token` / `HUB_OVERLAY_TOKEN` (`X-Hub-Overlay-Token`) in live mode, and support `--dry-run` with `/health` returning `200 OK`.
- **Pack widgets aggregation endpoint** (`services/loop-engine/src/loop_engine/packs.py`, `services/loop-engine/src/loop_engine/api.py`): add `list_pack_widgets()` and expose `GET /api/v1/packs/widgets`, returning sorted per-pack entries containing `pack_id`, `name`, `version`, `mode`, `read_only`, `status` (`manifest_ready`), `measured` (`false`), `probe`, `widgets[]`, and `widget_count`, plus top-level `count` and `widget_count`.
- **Live tool mastery evidence** (outside repo): run read-only probes against local installed CLIs (`rex`, `t3`, `herdr`, `agy`) and store honest capability verdict cards in `0600` local evidence JSON outside the public repository.

## Acceptance criteria

- `GET /api/v1/packs/widgets` dynamically aggregates typed widget specs across all loaded packs and passes `services/loop-engine/tests/test_pack_widgets_and_overlay.py`.
- `tools/hub-chrome-overlay/` contains all 7 MIT-licensed files, binds to `127.0.0.1:3789`, passes `node --check`, and responds `200 OK` on `/health` in `--dry-run` mode (`test_hub_chrome_overlay_files_and_manifest`).
- Zero private hostnames, private IPs, or local user paths appear in any added or modified repository file (`test_overlay_files_contain_no_private_hostnames_or_paths`).

## Not in scope

- Modifying `services/web/` or adding npm dependencies to `services/web/package.json`.
- Committing local live tool mastery evidence JSON to the public repository.
