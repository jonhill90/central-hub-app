---
id: SPEC-0131
kind: spec
title: Profile calibration studio
status: proposed
created: 2026-12-28
updated: 2026-12-28
supersedes: []
superseded-by:
---

# Profile calibration studio

## Context

[SPEC-0128](0128-live-operator-profile-ui-and-harness-sync.md) put the operator rules on `/profile` as a form. Writing
rules from a blank box is hard, and there is no way to see what a rule would change before saving it.

## Approach

`/profile` has four tabs, picked by `?tab=`: `quiz` (default), `test-drive`, `rules` and `display`.

- **Quiz.** Ten A/B questions with Both, Depends and Skip, and three presets that fill all ten. Each pick maps to one
  fixed sentence in `services/web/src/lib/calibration.ts`. Picks are kept in the browser. Saving stores the sentences as
  `preference` rules through `/api/v1/profile/rules`; no engine change. Save reads the rules first, replaces or removes
  only sentences the quiz wrote itself, and leaves hand-written rules and skipped questions alone. A pick changes how an
  agent presents things and never grants a permission.
- **Test drive.** Three scenarios answered in a standard style and in the picked style. Both are written examples and
  the page says so; no model is called. The SPEC-0128 reply check sits under them.
- **Rules.** The saved rules as cards, and one-click copy of the export command for the four harnesses.
- **Display.** The SPEC-0029 identity and display cards, unchanged.

When the rules cannot be read, the page says why; the quiz and test drive still work and nothing reports as saved.

## Acceptance criteria

- `services/web/tests/calibration.test.ts` proves the picks, presets, derived sentences, test drive, save requests and
  refusals, and the four tabs.
- `services/web/tests/operator-profile.test.ts` and `services/web/tests/profile.test.ts` pass unchanged: the rules door,
  what the rules view shows, and the identity and display cards.
