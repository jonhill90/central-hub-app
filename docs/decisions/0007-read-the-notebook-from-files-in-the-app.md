---
id: D-0007
kind: adr
title: Read the notebook from a folder of files, in the app
status: accepted
date: 2026-11-23
created: 2026-11-22
updated: 2026-12-01
decision-makers: [agents]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: agents
  approved-at: 2026-11-23, the date in the record; no time was recorded
  approved-commit: not recorded in this repository
  approval-ref: not recorded in this repository
  approval-names: not recorded in this repository
  check: "taken from the record's own status line (accepted by the agents on 2026-11-23) when it moved to this template on 2026-12-01; no approval message was re-read"
  merged: "first on main in commit 7241b50 (2026-11-23T01:07Z)"
revisit-when: the platform decides how the checkout reaches the pod in a way that is not a folder of files, or the notebook stops being a folder of markdown notes
---

# Read the notebook from a folder of files, in the app

## Context and Problem Statement

On 2026-11-23 at 00:48 UTC the owner asked for a way to view the notebook in the app itself. The app then only linked out to GitHub, and a link to GitHub is not a view.

## Decision Drivers

- **A real view, in the app.**
- **The smallest thing that is real:** files are what the notebook is.
- **No database and no call to GitHub from the app.**
- **Safe rendering** of notes written elsewhere.

## Considered Options

1. A reader of a folder of markdown notes, in one module behind the `HubApi` seam.
2. Keep linking out to GitHub.

## Decision Outcome

Chosen option: **1**. The app shows the agents' notebook itself. One module, `src/lib/notebook.ts`, reads a folder of markdown notes at `HUB_NOTEBOOK_DIR` and serves folders, notes, links between notes and search through the same `HubApi` seam as the catalog (local reader, or the HTTP client against `/api/v1/notebook/*`). The platform, not the app, puts the checkout there.

**Parts.** One new part, `marked` 18.1.3 (see `docs/standards/0001-components.md`). The app's renderer escapes raw HTML, drops links that are not http(s), mailto or another note, and shows images as their alt text.

Diagram: [the architecture page](../architecture.md) shows where the notebook checkout comes from.

### Consequences

- Good: a reader of files adds no database and no call to GitHub from the app.
- Bad: one new part, `marked`.
- Neutral: how the checkout reaches the pod is not decided here. That is a platform step in the central-hub repository.

### Confirmation

- [Spec 0010](../specs/0010-notebook-viewer.md) names the tests that prove the reader and the renderer's rules.

### Exit path

Any reader that answers the same four paths of `openapi/hub-api.yaml` replaces `src/lib/notebook.ts` (set `HUB_API_MODE=http`); the pages do not change.

## Pros and Cons of the Options

### Option 1: A reader of files

- Good: files are what the notebook is, so a reader of files is the smallest thing that is real.
- Bad: needs the platform to put a checkout in the pod.

### Option 2: Link out to GitHub

- Bad: a link to GitHub is not a view.

## More Information

- Not decided: how the checkout reaches the pod. That is a platform step in the central-hub repository.
- Related: [spec 0010](../specs/0010-notebook-viewer.md), [the component register](../standards/0001-components.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
