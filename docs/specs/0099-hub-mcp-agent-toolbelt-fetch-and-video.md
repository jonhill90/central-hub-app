---
id: SPEC-0099
kind: spec
title: Opt-in 2-tool FOSS agent toolbelt in hub-mcp (fetch_page and watch_video)
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0099: Opt-in 2-tool FOSS agent toolbelt in hub-mcp (`fetch_page` and `watch_video`)

## Context

Agents connected to `hub-mcp` occasionally need to read a public web page or ingest a short video into timestamped transcript/keyframe receipts without installing heavyweight, paywalled, or sprawling tool servers. Adding strictly two opt-in pure-FOSS tools (`fetch_page` and `watch_video`) behind `HUB_MCP_ENABLE_TOOLBELT` preserves the default 39-tool contract (`services/mcp/tests/test_tool_inventory.py` and `services/web/tests/hub-mcp-tools.test.ts`).

## Approach

- **Module:** `services/mcp/src/hub_mcp/toolbelt.py` gated by `enabled()` checking `HUB_MCP_ENABLE_TOOLBELT` (truthy: `1`, `true`, `yes`, `on`; default off).
- **`fetch_page(url, timeout_s=10, max_bytes=1048576)`:**
  - Enforces SSRF guard (`validate_url`): allows only `http`/`https`, resolves DNS, blocks loopback (`127.0.0.0/8`, `::1`), RFC1918, link-local (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`), ULA, multicast, reserved, and unspecified addresses unless explicitly listed in `HUB_MCP_TOOLBELT_ALLOW_HOSTS`.
  - Disables automatic redirects and re-validates every redirect target against `validate_url` (max 5 redirects).
  - Enforces bounded timeout (default `10s`, max `30s`) and response size cap (default `1 MiB`, max `4 MiB`).
  - Uses optional `trafilatura` (Apache-2.0) when installed, falling back to a stdlib `HTMLParser` markdown extractor.
  - Returns `{url, final_url, fetched_at, sha256, content_bytes, extractor, markdown}` with `markdown` wrapped in `[UNTRUSTED WEB CONTENT]...[/UNTRUSTED WEB CONTENT]`.
- **`watch_video(url, max_duration_s=None, timeout_s=120)`:**
  - Validates URL with `validate_url`.
  - Checks host binaries (`yt-dlp`, `ffmpeg`, `whisper-cli`/`whisper`/`faster-whisper`); if any are missing, returns `status: "unavailable_binary"`, `summary_ready: false`, and `missing_binaries`.
  - Invokes subprocesses strictly with argv lists and `shell=False` inside a temporary directory with bounded timeout.
  - Returns `{url, duration_s, fetched_at, sha256, transcript_segments, keyframe_timestamps, summary_ready, status, missing_binaries}`.

## D-0005 Pillar Check

- **Reliability:** Bounded timeouts, response size caps, redirect limit, and graceful `unavailable_binary` degradation.
- **Security:** Strict SSRF/private-IP guard on initial and redirected URLs, `shell=False` subprocess calls, untrusted-content framing on fetched markdown.
- **Operational Excellence:** Opt-in via `HUB_MCP_ENABLE_TOOLBELT` preserves existing 39-tool contract and emits deterministic SHA-256 receipts.
- **Cost Optimization:** Zero new required Python dependencies; uses stdlib fallback when optional FOSS libraries/binaries are absent.
- **Performance Efficiency:** Single-pass streaming read up to `max_bytes + 1` and sparse 30s keyframes.
- **Sustainability:** Pure FOSS stack (`trafilatura`, `yt-dlp`, `ffmpeg`, `whisper`).
- **Replaceability:** Self-contained `toolbelt.py` module with clean exit path.
- **Understandability:** Strictly 2 tools with flat typed JSON receipt schemas.

## Acceptance criteria

- `services/mcp/tests/test_toolbelt.py` passes SSRF, redirect, size-cap, untrusted-framing, `shell=False`, missing-binary degradation, and mocked happy-path tests.
- Existing `test_hub_mcp.py` and `test_tool_inventory.py` remain green (39 default tools unchanged).
- `python3 scripts/check_docs.py` exits `0`.

## Not in scope

- Changing the default 39-tool inventory in `services/web/`.
- Running headless browser automation or adding mandatory heavy ML dependencies to `services/mcp/pyproject.toml`.
