# Runbooks

A runbook is a page for one job, step by step: `docs/runbooks/<verb>-<object>.md`. It follows the platform repository's runbook format (`jonhill90/central-hub`, D-0012 "Runbook format" and "Runbook steps"): front matter, then `Prerequisites`, `Steps`, `If it fails`, `Cleanup`, `Afterwards` and `Related`, with the section names and front matter of [`doc-standards`](../README.md#the-doc-standards-check) (`kind: runbook`). Each step has a short `why:` line and an `expect:` line, and links back with ※ to what it relies on. Each runbook's `mode:` is `manual` or `automated`.

**Status words.** `draft` until someone replays it on a fresh machine; only a pull request that records that replay sets `tested`, with `last-tested` naming the date, who ran it and on what. Any later change to the steps puts it back to `draft`. `superseded` and `retired` mean what they mean for decisions. (All seven CI jobs in `.github/workflows/ci.yml` execute the automated build, test, contract, container and `e2e` checks on every pull request even while a runbook stays `draft` under the fresh-machine replay rule.)

A runbook is living: it is edited in place, and git keeps the history. No hostnames, addresses, contacts or secrets are written here ([AGENTS.md](../../AGENTS.md) rule 3). Each runnable service has a runbook for building and testing it; hub-mcp also has one for connecting front ends to it. How the platform runs the services on c1 is in the platform repository's runbooks, not here.

| Runbook | Service | Covers (as of 2026-12-16) | Mode | Status |
|---|---|---|---|---|
| [Build and test the web app](build-and-test-web.md) | `services/web` | Lint, Vitest, PostgreSQL 16 reader tests, Next.js standalone build, `105`-op OpenAPI contract tests, OIDC & SSR menu checks, container image | manual | draft |
| [Run and test hub-mcp](run-and-test-mcp.md) | `services/mcp` | `uv.lock` & hash-verified `requirements.txt`, `pytest` (incl. PostgreSQL 16 & `39`-tool inventory: `25` read-only + `14` admin-gated) | manual | draft |
| [Run and test loop-engine](run-and-test-loop-engine.md) | `services/loop-engine` | `uv.lock` & hash-verified `requirements.txt`, `pytest` (PostgreSQL 16), `19` bundled graphs validation & dry-run, cross-service `e2e` | manual | draft |
| [Connect a harness to hub-mcp](connect-harnesses-to-hub-mcp.md) | `services/mcp` | Static `client_id="hub-mcp"` OAuth & `mcp-remote` setup and read-proof receipts across agent front ends (`39` tools) | manual | draft |
| [Build and test the agent-box image](build-and-test-agent-box.md) | `services/agent-box` | Digest-pinned agent-box image (UID 1000, read-only root, tools, SIGTERM) and loopback-only `ttyd` watch sidecar | manual | draft |
| [Run an acpx harness worker](run-an-acpx-harness-worker.md) | `services/loop-engine` | Subscription harness worker polling `loop-engine`'s `workerRoute` (`POST /workbench/harness/*`, enabled on c1) | manual | draft |
| [Run the real-data visual harness](run-the-real-data-visual-harness.md) | `services/web`, `services/loop-engine` | Real-data PostgreSQL 16 screenshot & DOM/WebGL gate across desktop and mobile viewports | manual | draft |
