---
id: D-0023
kind: adr
title: Add two-tool FOSS agent belt to hub-mcp
status: proposed
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: fetched web content or video ingestion needs a dedicated sandboxed worker service
---

# Add two-tool FOSS agent belt to hub-mcp

## Context and Problem Statement

`hub-mcp` exposes 39 default tools focused on notebook search, cluster reads, GitHub reads, facts, loops, work items, and gateway forwarding. Agents also need lightweight, strict-FOSS web reading (`fetch_page`) and video ingestion (`watch_video`) without expanding the default tool count or introducing paywalled dependencies, SSRF exposure, or prompt-injection ambiguity.

## Decision Drivers

- **Security:** Block SSRF against loopback, RFC1918, link-local, CGNAT, multicast, and reserved IPs with DNS-pinned connections (anti-rebinding) across redirect hops, enforce end-to-end monotonic deadlines, require `shell=False` and `--proto https,http` / `--max-filesize` for external CLI adapters, escape embedded framing tags before wrapping content in `[UNTRUSTED WEB CONTENT]...[/UNTRUSTED WEB CONTENT]`, and rely on the pod egress proxy / NetworkPolicy boundary (`HUB_MCP_TOOLBELT_EGRESS_PROXY`, optional `HUB_MCP_WATCH_VIDEO_REQUIRE_PROXY=1`) for secondary `watch_video` downloader requests.
- **FOSS Compliance (STD-0006):** Use only pure-FOSS optional tools (`trafilatura` Apache-2.0, `yt-dlp` Unlicense, `ffmpeg` LGPL/GPL, `whisper`/`faster-whisper` MIT) with a stdlib HTML-to-markdown fallback.
- **Contract Stability:** Keep `fetch_page` and `watch_video` opt-in behind `HUB_MCP_ENABLE_TOOLBELT` so the default 39-tool contract tested by `services/mcp/tests/test_tool_inventory.py` and `services/web/tests/hub-mcp-tools.test.ts` stays unchanged.
- **Graceful Degradation:** Missing video binaries on minimal containers return `status: "unavailable_binary"` instead of raising unhandled errors.

## Considered Options

1. Add `services/mcp/src/hub_mcp/toolbelt.py` with strictly 2 opt-in tools (`fetch_page`, `watch_video`) behind `HUB_MCP_ENABLE_TOOLBELT`.
2. Register `fetch_page` and `watch_video` unconditionally, updating the 39-tool contract across `services/mcp` and `services/web`.
3. Deploy a separate headless-browser scraping and media microservice.

## Decision Outcome

Chosen option: **1**. Implement `services/mcp/src/hub_mcp/toolbelt.py` and gate registration in `services/mcp/src/hub_mcp/server.py` on `HUB_MCP_ENABLE_TOOLBELT` ([spec 0099](../specs/0099-hub-mcp-agent-toolbelt-fetch-and-video.md)).

### Consequences

- Good: Zero new hard dependencies in `services/mcp/pyproject.toml`.
- Good: Default 39-tool inventory stays untouched until operators opt in.
- Good: Untrusted web content is explicitly delimited in every `fetch_page` receipt.
- Bad: Hosts without `yt-dlp`, `ffmpeg`, or `whisper` cannot transcribe videos and receive `status: "unavailable_binary"`.

### Confirmation

- `cd services/mcp && uv run pytest -q` passes including `tests/test_toolbelt.py`, `tests/test_hub_mcp.py`, and `tests/test_tool_inventory.py`.
- `python3 scripts/check_docs.py` exits `0`.

### Exit path

Remove `services/mcp/src/hub_mcp/toolbelt.py`, `services/mcp/tests/test_toolbelt.py`, the `toolbelt` import/wrappers in `services/mcp/src/hub_mcp/server.py`, and `docs/specs/0099-hub-mcp-agent-toolbelt-fetch-and-video.md`.

## Pros and Cons of the Options

### Option 1: Opt-in 2-tool module in `hub-mcp`

- Good: Smallest blast radius, strict SSRF and `shell=False` boundaries, zero new required packages.
- Bad: Runs on the `hub-mcp` host when enabled.

### Option 2: Unconditional registration

- Good: Enabled everywhere without env configuration.
- Bad: Breaks the existing 39-tool contract across `services/mcp` and `services/web`.

### Option 3: Dedicated scraping/media microservice

- Good: Stronger process isolation.
- Bad: Unnecessary operational complexity for an opt-in 2-tool belt.

## More Information

- [Spec 0099](../specs/0099-hub-mcp-agent-toolbelt-fetch-and-video.md)
