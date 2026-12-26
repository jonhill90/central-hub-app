---
id: SPEC-0103
kind: spec
title: Live workstation harness bridge and 19-pack telemetry
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0103: Live workstation harness bridge and 19-pack telemetry

## Context

Cluster-hosted `loop-engine` cannot open inbound connections to operator workstations where local CLI harnesses (`agy`, `claude`, `codex`, `hermes`) and local infrastructure tools run. Operators need both remote prompt dispatch to `antigravity` and real, non-fabricated health telemetry across all 19 Integration Packs.

## Approach

- **Expanded harness fleet (`workbench.py`, `harness_worker.py`, `loop_schema.sql`):**
  - Keep `claude-acpx`, `codex-acpx`, and `gemini-acpx` backwards-compatible.
  - Add `antigravity`, `hermes`, `claude-code`, and `codex` across SQLite and PostgreSQL constraints (with an idempotent `DO $$` constraint migration block).
  - Dispatch official direct harnesses via `build_harness_invocation` with `shell=False` and strict model/prompt validation (`agy_adapter.build_agy_command` for `antigravity`, stdin prompts for `claude-code`, `codex`, and `hermes`), scrubbing stdout/stderr via `scrub_text` + `redact`.
- **Remote-worker `agy` routes (`api.py`):**
  - `GET /api/v1/harnesses/agy/status`: returns loopback status when connected locally, otherwise checks online/busy `antigravity` workers and returns `mode: "remote-worker"`, `connected: true`, `worker_id`, `workers_online`, `models`, and `live_telemetry`.
  - `POST /api/v1/harnesses/agy/conversations`: validates `{ prompt, model?, agent_id? }`, requires at least one online `antigravity` worker (`503` otherwise), enqueues a `chat` job via `harness_dispatch.enqueue_job`, and returns `202`.
  - `GET /api/v1/harnesses/agy/jobs/{job_id}`: returns status, result/error text, timing, and timestamps without ever exposing `prompt_text`.
- **Parallel pure-stdlib 19-pack probe engine (`pack_probes.py`):**
  - Covers all 19 packs across Harnesses & Control Planes (9) and Lab Infra, Identity & Knowledge (10).
  - Runs in parallel via `ThreadPoolExecutor(max_workers=10)` with strict `shell=False` and `2.0s` per-probe timeouts (`< 4s` wall-clock).
  - Reports honest `live`, `degraded`, `offline`, or `unconfigured` status; scrubs all output; never reads secrets.
  - CLI entrypoint: `python3 -m loop_engine.pack_probes --once`.
- **Telemetry ingest & widget enrichment (`pack_telemetry.py`, `api.py`):**
  - `POST /workbench/harness/packs/telemetry` (primary worker path forwarded by the `c1` `loop-engine-worker` HTTPRoute) and `POST /api/v1/packs/telemetry` (alias): accept worker bearer token (same boundary as `/workbench/harness/*` POST routes) or main API token, reject MCP-only and unauthorized tokens, validate/scrub payloads, and store per-pack snapshots with TTL (default `300s`, optional atomic JSON persistence via `HUB_PACK_TELEMETRY_PATH`).
  - `GET /api/v1/packs/widgets`: enriches each pack entry with its latest fresh `telemetry` snapshot (or `null` when absent/expired).
- **One-command bridge launcher (`scripts/run-workstation-bridge.sh`):**
  - Parameterized via `HUB_URL`, `HUB_WORKER_TOKEN_FILE`, `HUB_WORKER_ID`, `HUB_HARNESSES`, and `HUB_TELEMETRY_INTERVAL`.
  - Enables `--push-pack-telemetry` heartbeat inside `harness_worker.py`.

## D-0005 6+2 Pillars

- **Reliability:** Bounded `2.0s` probe timeouts, TTL expiration, lease heartbeats, and non-fatal telemetry push errors.
- **Security:** Outbound-only polling (zero inbound workstation ports), worker bearer token scoping, `shell=False`, scrubbed outputs, and prompt omission on job reads.
- **Operational Excellence:** Single launcher script, `--once` CLI probe mode, and structured JSON receipts.
- **Cost Optimization:** Pure Python standard library (`$0` extra dependencies).
- **Performance Efficiency:** Parallel `ThreadPoolExecutor` execution completes all 19 probes in `< 4s`.
- **Sustainability:** Configurable heartbeat cadence (`60s` default) without busy loops.
- **Replaceability:** Standard HTTP+JSON contracts and modular probe registry.
- **Understandability:** Explicit honest statuses (`live`/`degraded`/`offline`/`unconfigured`) and full unit tests.

## Acceptance criteria

- `pytest -q` in `services/loop-engine` passes cleanly including new probe, telemetry, worker, and remote `agy` tests.
- `PYTHONPATH=services/loop-engine/src python3 -m loop_engine.pack_probes --once` exits `0` in `< 4s` with all 19 pack IDs.
- `python3 scripts/check_docs.py` exits `0`.
- `bash -n scripts/run-workstation-bridge.sh` exits `0`.
- Zero private hostnames, private IPs, or local user paths appear in tracked files.
