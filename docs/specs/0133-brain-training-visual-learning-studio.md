---
id: SPEC-0133
kind: spec
title: Brain training visual learning studio
status: accepted
created: 2026-12-28
updated: 2026-12-28
supersedes: []
superseded-by:
---

# Brain training visual learning studio

## Context

A reader looking at a graph needs to tell a claim from a dependency and decide when work can run in parallel.
Brain Training gives that reader a diagram and a decision to try in three to five minutes.

## Approach

`/learn` sits in Knowledge. A `?topic=` link selects the first matching module and marks all matches.
The module list stays beside the diagram on desktop and moves above it on narrow screens.

- **Make-It.** Pick a diagram node to inspect its role, then choose a link or route. A correct choice completes the phase.
- **Take-It.** Two short engineering decisions explain each result. Both must be correct to complete the phase.
- **Review.** Recall the answer before revealing it. Grade each card once to complete the phase. The shared Review
  Queue draws from the same cards. New cards are due immediately. The first grade starts box 1, later correct answers
  advance one box up to box 5 and a miss returns to box 1. The intervals are 1, 3, 7, 14 and 30 days from grading.
- **Progress.** Each of the five modules contributes three phases. The browser stores choices, completed phases and
  review dates in `hub_brain_training_v1`. Reset clears only that record. A failed write leaves the session usable
  and shows a warning. No server stores grades.

The first track covers typed memory, extraction and fusion, parallel tasks, bounded retries and human approval.
The nine stages follow the [Graph Engineering adaptation](https://github.com/codejunkie99/graph-engineering)
of [Southeast University's course](https://github.com/npubird/KnowledgeGraphCourse). The 90% precision gate is
an exercise threshold. The scaling figures refer to the [180-configuration study, version 1](https://arxiv.org/abs/2512.08296v1).
The single merge owner and the four guardrails are design choices for the exercises.

## Acceptance criteria

- `services/web/tests/brain-training.test.ts` proves curriculum structure, topic selection, diagram changes, drill
  persistence, phase switching, grading, due dates, initial progress, storage validation and reset.
- `services/web/tests/nav.test.ts` and `services/web/tests/ia-v4-nav-and-split.test.ts` prove the Knowledge entry and
  unique default paths. `services/web/tests/ux-v5-clean-kills.test.ts` checks the page count.
