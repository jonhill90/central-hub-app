---
id: SPEC-0132
kind: spec
title: Live parallel Kanban, delivery speed graph and the graphs and loops split
status: proposed
created: 2026-12-28
updated: 2026-12-28
supersedes: []
superseded-by:
---

# Live parallel Kanban, delivery speed graph and the graphs and loops split

## Context

`/graphs` re-exported the `/loops` page, which was headed `Workflows`, so acyclic execution topologies and bounded
iterative cycles had one name and one page. The delivery pipeline from an operator prompt to a verified deployment was
not drawn anywhere. `/work` ([SPEC-0081](0081-native-workspace-studio-work-manager-and-agent-profiles.md)) read the
board once, so parallel work did not move until a reload.

## Approach

- **`/loops`** is headed `Loops`: bounded iterative execution cycles. `Blueprints` lists the topologies with a retry
  loop (and any topology named by `?graph=`), `Governance` lists each one's round limit, what happens when it is used
  up, its judging steps and its terminal steps, all read from the topology, and `Schedules` is unchanged.
- **`/graphs`** is its own page with three tabs, picked by `?view=`: `dags` (default), `speed` and `knowledge`.
  `Execution DAGs` draws every live or bundled topology; a retry edge there is a bounded loop inside the graph.
  `Knowledge Graphs` links to `/facts` and `/notebook` with counts read on the server, or says why there is none.
- **Speed graph.** Sixteen steps `N01..N16` and seventeen hand-offs `E01..E17` in
  `services/web/src/lib/speed-pipeline-graph.ts`. The model is written by hand: `observed` means this repository holds
  tooling or a written rule for the step (named as evidence), `missing` means none was found here, `unmeasured` means it
  happens outside what this repository shows, and `slow` is only for a step with a measurement behind it. No step has a
  live timing feed, so no time reads `measured live`; a time is a `configured limit` or `not measured`. Severity and
  concrete fix are assessments, and the page says so. With no timings, the critical path is the longest chain of steps.
- **Live parallel Kanban.** With the task board live, `/work` reads `/api/v1/workbench/tasks`,
  `/api/v1/runs?limit=20` and `/api/v1/harnesses/status` every 10 seconds (`Live Sync`, on by default), with a manual
  `Refresh` and the time of the last full sync. A read that a change overtook is dropped, and an older task version
  never replaces a newer one. A strip above the board shows online worker harnesses and active or recent runs, and says
  when one of those cannot be read. Columns are `Queued`, `Running`, `Verifying`, `Needs Decision` and `Done`, over the
  same statuses as before.

No card moves unless a server read says it did.

## Acceptance criteria

- `services/web/tests/speed-pipeline-graph.test.ts` proves the sixteen steps and seventeen hand-offs, that the graph is
  acyclic, the provenance of every time, the filters, selection and the three tabs of `/graphs`.
- `services/web/tests/work-live-sync.test.ts` proves the polling, its toggle, the merge rules, the strip's empty and
  unavailable states, and the governance rows of `/loops`.
- `services/web/tests/spec0076.test.ts` and `services/web/tests/spec0076-loops.test.ts` prove the `Loops` naming.
