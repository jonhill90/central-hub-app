---
id: D-0032
kind: adr
title: Keep agent-box compute screens and browser behind four swappable pack slots
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w45-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a new browser engine, remote WebDriver grid, or non-FOSS screen backend is proposed
---

# Keep agent-box compute screens and browser behind four swappable pack slots

## Context and Problem Statement

Live agent boxes need terminal access, optional graphical screens, and automated headless browser verification without inflating the minimal default `agent-box` image or coupling the platform to a single UI/screen implementation.

## Decision Drivers

- Keep the minimal `services/agent-box/Dockerfile` fast and free of Chromium weight.
- Preserve non-root `USER 1000:1000`, digest-pinned base images, read-only rootfs compatibility, and zero baked-in secrets.
- Enforce `0600` screenshot permissions and deterministic browser teardown in automated UI done-gates.
- Maintain strict FOSS-only tooling (`STD-0006`) and public-repo hygiene (`D-0013`).

## Considered Options

1. **Keep compute, terminal screens, graphical screens, and headless Playwright Chromium behind four swappable pack slots, with a companion `Dockerfile.playwright` and `scripts/agent-box-ui-gate.mjs`.**
2. Bake Chromium directly into the default `services/agent-box/Dockerfile`.
3. Run browser checks only on developer workstations with no in-box runtime.

## Decision Outcome

Adopt Option 1:

- Leave `services/agent-box/Dockerfile` minimal and add `services/agent-box/Dockerfile.playwright` using the same pinned base digest and `PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright`.
- Report `playwright: ready|absent` from `agent-box-entrypoint.sh --self-check` without failing minimal boxes.
- Provide `scripts/agent-box-ui-gate.mjs` as a standalone `0755` runner enforcing listeners-before-navigation, `0600` PNGs, overlay/overflow audits, and `finally` `browser?.close()`.

### Consequences

- **Positive:** Minimal boxes stay small; Playwright-enabled boxes run isolated headless Chromium UI gates; every slot remains independently replaceable.
- **Negative:** One additional companion image digest to build and pin when enabling Playwright boxes in production.

### Confirmation

Verified by `pytest -q services/loop-engine/tests/test_agent_box_playwright.py`, `bash -n services/agent-box/agent-box-entrypoint.sh`, `node --check scripts/agent-box-ui-gate.mjs`, and `python3 scripts/check_docs.py`.

### Exit path

Delete `services/agent-box/Dockerfile.playwright`, `scripts/agent-box-ui-gate.mjs`, and `services/loop-engine/tests/test_agent_box_playwright.py`, and remove `playwright_state` from `services/agent-box/agent-box-entrypoint.sh`.

## Pros and Cons of the Options

### Option 1: Four swappable slots + companion `Dockerfile.playwright`

- **Good:** Small default image, clean separation of concerns, strict FOSS, easy rollback.
- **Bad:** Requires maintaining one companion Dockerfile.

### Option 2: Bake Chromium into default `Dockerfile`

- **Good:** Single image.
- **Bad:** Adds hundreds of megabytes of browser libraries to every minimal agent box.

### Option 3: Workstation-only browser checks

- **Good:** Zero container image work.
- **Bad:** No reproducible headless UI gate runtime inside Agent-Box.

## D-0005 6+2 Pillars

- **Reliability:** Guaranteed `finally` browser cleanup and non-fatal minimal-mode self-check.
- **Security:** Non-root UID `1000`, digest-pinned base, `0600` PNGs, zero secrets, zero `D-0013` leaks.
- **Operational Excellence:** Structured JSON plan/result output and crisp exit codes.
- **Cost Optimization:** `$0` extra spend; FOSS Chromium and Playwright.
- **Performance Efficiency:** Minimal default box stays lean; Chromium loads only in the companion image.
- **Sustainability:** Shares `agent-box-entrypoint.sh` and base image digest.
- **Replaceability:** Modular companion image and standalone runner script.
- **Understandability:** Clear `--self-check` and `--dry-run` diagnostics.

## More Information

- Specification: `docs/specs/0109-swappable-screen-packs-four-core-slots-and-agent-box-playwright.md` (`SPEC-0109`).
- Related decisions: `D-0009`, `D-0021`, `D-0031`.
