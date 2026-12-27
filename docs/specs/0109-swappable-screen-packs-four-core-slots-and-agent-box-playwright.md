---
id: SPEC-0109
kind: spec
title: Swappable screen packs, four core slots, and Agent-Box Playwright runtime
status: proposed
created: 2026-12-27
updated: 2026-12-27
supersedes: []
superseded-by:
---

# Spec 0109: Swappable screen packs, four core slots, and Agent-Box Playwright runtime

## Context

Central Hub needs to keep agent compute, interactive screens, and automated browser verification modular and replaceable without bloating the core container image or locking the platform into a single screen or browser backend. Adding a companion headless Playwright Chromium image in `services/agent-box/` and a standalone UI done-gate runner completes Runtime #3 while keeping the default `agent-box` image minimal.

## Approach

- **Four core swappable pack slots:** Organize compute, terminal screens, desktop/browser screens, and automated browser verification behind swappable pack boundaries so each backend can be replaced independently.
- **Agent-Box Playwright runtime (`services/agent-box/Dockerfile.playwright`):**
  - Pin the exact same `python:3.12.12-slim-bookworm` digest as `services/agent-box/Dockerfile`.
  - Install headless Chromium and required shared libraries into `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`.
  - Preserve non-root `USER 1000:1000`, `HOME=/workspace`, read-only rootfs compatibility, and zero baked-in secrets.
- **Entrypoint inventory reporting (`services/agent-box/agent-box-entrypoint.sh`):**
  - Extend `--self-check` with `playwright: ready (...) | absent` so minimal boxes pass cleanly while Playwright-enabled boxes prove browser availability.
- **Executable UI done-gate runner (`scripts/agent-box-ui-gate.mjs`):**
  - Support `--url`, `--out-dir`, `--dry-run`, and `--help`.
  - Attach `console`, `pageerror`, `requestfailed`, and `response >= 400` listeners before navigation.
  - Capture Desktop (`1440x900`) and Mobile (`390x844`) PNGs with `0600` permissions (`fs.chmodSync`).
  - Audit horizontal overflow and unintended full-screen overlays.
  - Guarantee `await browser?.close()` inside `finally`.

## D-0005 6+2 Pillars

- **Reliability:** Guaranteed `finally` browser teardown and non-fatal `playwright: absent` reporting on minimal boxes.
- **Security:** Non-root UID/GID `1000`, digest-pinned base image, `0600` screenshots, zero baked-in secrets, and zero `D-0013` private hostnames/IPs.
- **Operational Excellence:** Deterministic dry-run and live exit codes (`0` pass, `1` fail, `2` usage error).
- **Cost Optimization:** `$0` extra spend; FOSS Chromium and Playwright only.
- **Performance Efficiency:** Minimal default `agent-box` image remains untouched; Chromium lives in the companion `Dockerfile.playwright`.
- **Sustainability:** Reuses the platform's existing pinned base image and entrypoint script.
- **Replaceability:** Each slot and the `agent-box-ui-gate.mjs` script can be swapped or removed independently.
- **Understandability:** Clear `--self-check` output and JSON plan/result output from the gate runner.

## Acceptance criteria

- `pytest -q services/loop-engine/tests/test_agent_box_playwright.py` exits `0`.
- `bash -n services/agent-box/agent-box-entrypoint.sh` exits `0`.
- `node --check scripts/agent-box-ui-gate.mjs` exits `0`.
- `python3 scripts/check_docs.py` exits `0`.

## Exit Path

Remove `services/agent-box/Dockerfile.playwright`, `scripts/agent-box-ui-gate.mjs`, and `services/loop-engine/tests/test_agent_box_playwright.py`, and revert the `playwright_state` helper in `services/agent-box/agent-box-entrypoint.sh`.
