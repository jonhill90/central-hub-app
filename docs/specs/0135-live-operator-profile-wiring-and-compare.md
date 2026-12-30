---
id: SPEC-0135
kind: spec
title: Live operator profile wiring and compare
status: accepted
created: 2026-12-28
updated: 2026-12-29
supersedes: []
superseded-by:
---

# Live operator profile wiring and compare

## Context

[SPEC-0131](0131-profile-calibration-studio.md) originally exposed an eight-question A/B wizard and static offline
examples. Operators prefer writing plain-English rules directly and testing them against a real model without
pre-baked quiz questions or canned replies.

## Approach

- **Plain-English `/profile`.** `/profile` opens directly on **Rules & Sync** (3 tabs total: Rules & Sync, Live
  Compare, Account; legacy `?tab=quiz` resolves to `rules`). The eight-question A/B wizard and static offline examples
  are removed. Operators can add single rules or paste multi-line plain-English rules directly.
- **`hub-mcp` preference fallback.** When `GET /api/v1/preferences` returns zero stored entries, `preferences_list`
  and `hub_orient` also read `GET /workbench/operator-rules` (the scoped MCP read route) so connected MCP harnesses
  receive saved `/profile` rules instead of an empty list.

- **Chat.** Each new `/workbench/chat` turn reads the actor's confirmed profile. The bounded system prompt includes
  the compiled slice before agent context. An active profile adds its byte count and hard and soft rule counts to
  the engine response context. When a reply is available, the context also reports the stop gate verdict. The
  verdict is advisory. A pending harness job has no reply to check yet.
- **Compare.** An admin sends a prompt of 1 to 4000 characters to `POST /api/v1/profile/compare`. The route checks
  origin and action header and forwards the session actor to `POST /workbench/operator-rules/compare`. Both ends
  reject key-like input. Up to 20 temporary directives of at most 300 characters each replace the saved preferences
  and priorities for this comparison only. Saved hard gates remain. Empty or absent directives use the saved profile.
- **Model.** Optional `agent_id` and `model_id` narrow the selection. In agent id order, an idle or running agent
  can use its enabled primary or fallback model with an enabled direct provider. No match returns HTTP 422 with
  `no_model_configured`. Each call passes chat egress and budget checks. The baseline usage is recorded before
  admitting the second call, so even a partial comparison can consume budget.
- **Results.** The same model receives the same prompt twice. Only the second system prompt includes the slice.
  The response names the agent, provider and model and reports the slice, its UTF-8 bytes and included rule count.
  Both replies include latency, word count and a check against the same gates. No comparison changes saved rules.

## Acceptance criteria

- `services/loop-engine/tests/test_operator_profile_compare.py` proves actor-specific injection, both provider
  requests, verdicts, temporary and saved profiles, input refusals, missing model handling and usage limits.
- `services/web/tests/operator-profile.test.ts` proves origin, action header, admin session, input validation,
  actor forwarding and propagation of comparison results and refusals.
