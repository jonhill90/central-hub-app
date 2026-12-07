---
id: D-0002
kind: adr
title: Show agent sheets from files, read-only, and reject secrets
status: proposed
date: 2026-11-20
created: 2026-11-19
updated: 2026-12-01
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: the owner accepts or changes the sheet schema, or sheets move to another repository
---

# Show agent sheets from files, read-only, and reject secrets

## Context and Problem Statement

Each agent has a sheet. The app needs to show it, and the sheet has to live somewhere. The decision rests on the owner's three answers of 2026-10-13 on the sheet; the build order is an agent pick.

## Decision Drivers

- **Every change reviewed and reversible:** files in git give both.
- **Usable without this app:** a sheet stays readable on its own.
- **No credential to start:** read-only first needs none. Saving comes later, only with a write credential the owner gives.
- **No secrets in a public repository.**

## Considered Options

1. Sheets as Markdown files with YAML on top, read-only first, through one reader module that rejects secret-looking content.

No other option is recorded.

## Decision Outcome

Chosen option: **1**. The app shows an agent's sheet from a Markdown file with YAML on top, read-only first. The sheet reader is one module. Sheets with secret-looking content are rejected at load.

Diagram: not applicable. One reader module.

### Consequences

- Good: files in git keep every change reviewed and reversible, and they keep the sheet usable without this app.
- Good: read-only first needs no credential.
- Bad: pickers and saving come later, saving only with a write credential the owner gives.

### Confirmation

- [Spec 0002](../specs/0002-read-only-agent-sheet-page.md) names the tests that prove the page and the secret check.

### Exit path

Swap `src/lib/agents.ts` for an API client; the sheet files stay valid on their own.

## Pros and Cons of the Options

### Option 1: Sheets from files

- Good: reviewed, reversible and readable without the app.
- Bad: no editing in the app until a write credential exists.

## More Information

- Related: [spec 0002](../specs/0002-read-only-agent-sheet-page.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
