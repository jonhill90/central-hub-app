---
id: D-0042
kind: adr
title: Adopt X knowledge distiller tool-output sanitizer affectui traces and ztk compactor
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w56-s1c-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: upstream ztk packages become available on all target hosts or prompt-injection detection requires a dedicated classifier
---

# Adopt X knowledge distiller tool-output sanitizer affectui traces and ztk compactor

## Context and Problem Statement

Unfiltered external social feeds waste agent attention, raw tool outputs can carry embedded prompt-injection payloads, multi-agent handoffs lacked a scannable trace view, and verbose CLI logs consume excessive prompt tokens. We need a unified, strictly FOSS (`STD-0006`) approach covering all four surfaces without adding heavy runtime dependencies or paid services.

## Decision Drivers

- Quarantine untrusted tool-output instructions deterministically before they reach agent context (Stage 10 safety gate).
- Reduce prompt token waste on noisy git/build/test logs while preserving failure diagnostics and exit codes.
- Keep social signal distillation local-first, explainable, and deduplicated.
- Present agent traces and handoffs in a clean, scannable layout with zero buried actions.

## Considered Options

1. **Lightweight FOSS pipeline:** deterministic X signal/noise filter, Stage 10 tool-output sanitizer, `affectui`-inspired trace/handoff UI, and `scripts/compact-output.sh` (`ztk` delegate with pure-shell fallback).
2. Rely on raw unfiltered feeds and CLI logs with prompt-only warnings against injection.
3. Introduce a paid external moderation API and proprietary observability SaaS for trace views.

## Decision Outcome

Adopt Option 1:

- Filter and deduplicate external X/social items deterministically before surfacing them in radar views.
- Sanitize untrusted tool outputs at Stage 10 with explicit quarantine metadata rather than silent stripping.
- Surface multi-agent traces and handoffs using an `affectui`-inspired scannable timeline UI.
- Ship `scripts/compact-output.sh` delegating to MIT-licensed `ztk` when present on `PATH` and falling back to deterministic bounded deduplication/truncation otherwise.

### Consequences

- **Positive:** Lower prompt-injection risk, smaller CLI log footprints, cleaner multi-agent handoff visibility, and zero extra spend or mandatory binary dependencies (`STD-0006`).
- **Negative:** Heuristic Stage 10 sanitization may occasionally flag benign text containing instruction-like phrases (mitigated by explicit quarantine metadata).

### Confirmation

Verified by `python3 scripts/check_docs.py`, `python3 scripts/codex_lint.py`, and smoke tests of `scripts/compact-output.sh` with repeated log lines.

### Exit path

Disable the Stage 10 sanitizer wrapper, remove the trace view route, and invoke CLI commands directly instead of `scripts/compact-output.sh`.

## Pros and Cons of the Options

### Option 1: Lightweight FOSS pipeline

- **Good:** Zero new runtime services, strict FOSS (`STD-0006`), deterministic fallback when `ztk` is absent.
- **Bad:** Heuristic filtering requires periodic tuning as noise patterns evolve.

### Option 2: Unfiltered inputs with prompt warnings

- **Good:** Zero implementation cost.
- **Bad:** Leaves agents exposed to indirect prompt injection and token bloat.

### Option 3: Paid moderation and SaaS tracing

- **Good:** Managed updates and UI polish.
- **Bad:** Violates zero-extra-spend and strict FOSS (`STD-0006`) constraints.

## More Information

- Specification: `docs/specs/0119-x-radar-sanitizer-and-affectui.md` (`SPEC-0119`).
- Related decisions: `D-0038`, `D-0041`.
