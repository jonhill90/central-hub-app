---
id: D-0001
kind: adr
title: Start from a new repository, with a catalog seam behind one module
status: proposed
date: 2026-11-19
created: 2026-11-19
updated: 2026-12-23
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: the owner wants the app inside the platform repository
---

# Start from a new repository, with a catalog seam behind one module

## Context and Problem Statement

The Central Hub needs a web app. The earlier platform's repository already has a UI, but it carries eight services, deploys and history with private details. Central Hub's PRD puts apps in their own repositories. Where should the app's code start, and how should it read its catalog?

The owner's answer of 2026-11-19 at 05:15 UTC accepted a new repository for now.

## Decision Drivers

- **No private history:** this repository is public, and the old one's history holds private details.
- **Apps in their own repositories** (Central Hub's PRD).
- **Keep what worked:** the earlier UI's data-driven side menu and proxy seam.

## Considered Options

1. A new public repository, written fresh with patterns taken from the earlier platform's UI, and no copied history.
2. Build on the earlier platform's repository, with its services, deploys and history.

## Decision Outcome

Chosen option: **1**. A new public repository, written fresh with patterns taken from the earlier platform's UI (a data-driven side menu and a proxy seam), and no copied history. The catalog is read by one module.

Diagram: not applicable. One repository and one module; [the architecture page](../architecture.md) shows how the parts fit.

### Consequences

- Good: no private history comes along, and the app follows the PRD's one-repository-per-app rule.
- Good: the catalog seam is one module, so the store behind it can change without touching pages.
- Bad: the earlier UI's patterns are rewritten, not reused as code.

### Confirmation

- Only `services/web/src/lib/catalog.ts` reads the catalog; components never touch files or databases ([spec 0001](../specs/0001-screen-shell-and-catalog.md), proved by `services/web/tests/seam.test.ts`).

### Exit path

Merge the code into another repository by copying `src/`, `catalog/` and `docs/`; nothing depends on this repository's name.

## Pros and Cons of the Options

### Option 1: A new repository

- Good: public from the first commit, with nothing private in its history.
- Bad: starts with no code.

### Option 2: The earlier platform's repository

- Good: its UI exists already.
- Bad: eight services, deploys and history with private details come with it.

## More Information

- Related: [spec 0001](../specs/0001-screen-shell-and-catalog.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
