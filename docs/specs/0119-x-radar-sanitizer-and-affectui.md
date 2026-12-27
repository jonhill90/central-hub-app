---
id: SPEC-0119
kind: spec
title: X knowledge distiller tool-output sanitizer affectui traces and ztk compactor
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
owners: [owner]
proposed-by: w56-s1c-builder
related: [D-0042, SPEC-0115, SPEC-0118, D-0038, D-0041]
---

# X knowledge distiller tool-output sanitizer affectui traces and ztk compactor

## Context

Agents ingesting external social feeds, raw tool outputs, multi-agent handoff traces, and verbose CLI logs need four lightweight, strictly FOSS (`STD-0006`) capabilities: (1) a deterministic X/social knowledge distiller and noise filter to promote real signals without bloating context, (2) a Stage 10 tool-output prompt-injection sanitizer to quarantine untrusted instructions before model consumption, (3) an `affectui`-inspired agent trace and handoff timeline view, and (4) a `ztk`-style CLI output compactor wrapper.

## Approach

### 1. X Knowledge Distiller & Noise Filter

- Normalize incoming feed items into canonical signal/noise records with deduplication by URL/content hash and topic/novelty scoring.
- Route high-signal entries into `HubBrain` radar while parking low-signal hype or duplicate threads in a reviewable noise bucket with explicit drop reasons.
- Keep extraction deterministic and local-first with zero paid third-party scraping dependencies.

### 2. Stage 10 Tool-Output Prompt-Injection Sanitizer

- Scan untrusted tool outputs for common prompt-injection markers (instruction overrides, hidden system tags, credential-exfiltration directives, and zero-width obfuscation).
- Wrap or redact flagged segments with structured quarantine metadata (`flagged`, `reasons`, `redacted_count`) before returning payloads to agent context.
- Preserve benign structured output and exit codes so normal engineering workflows are unaffected.

### 3. `affectui`-Inspired Agent Trace & Handoff UI

- Render concise, scannable multi-agent trace and handoff timelines showing actor, role, step timing, status badge, and linked verification proof.
- Avoid hidden or buried actions and keep tables scannable across desktop and mobile viewports with zero unintended overlays.

### 4. `ztk`-Style CLI Token Compactor (`scripts/compact-output.sh`)

- Provide an executable POSIX/bash wrapper that delegates to `ztk` when installed on `PATH` and otherwise applies deterministic bounded deduplication and head/tail truncation for noisy git, build, and test logs.
- Preserve exit codes of wrapped commands and avoid masking failure lines.

## Acceptance criteria

- X knowledge distiller deduplicates items, tags noise reasons, and feeds only verified signals into radar views.
- Stage 10 sanitizer detects and quarantines prompt-injection patterns while passing benign tool outputs intact.
- Agent trace/handoff UI surfaces step timing, status, and handoff provenance cleanly on desktop and mobile viewports.
- `scripts/compact-output.sh` runs cleanly with or without `ztk` installed, compacts repeated lines, and preserves command exit status.
- `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py` pass with zero `D-0013` leaks.
