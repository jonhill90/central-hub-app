---
id: D-0008
kind: adr
title: Run the pickup loop in the app
status: proposed
date: 2026-11-29
created: 2026-11-29
updated: 2026-12-01
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: a live run against the real routines fails or shows the app is the wrong runner, or the owner changes this pick (it is an agent pick until they say otherwise)
---

# Run the pickup loop in the app

## Context and Problem Statement

Something has to wake the agents' pickup workers when there is work. The owner said the agent box is the agents' machine, not a scheduler, and that the app is what this work is for. The decider is the owner; it is an agent pick until they say otherwise.

## Decision Drivers

- **The box is not a service host.**
- **One place for the lab's view:** the app already shows the lab and reads the notebook.

## Considered Options

1. Run the loop in this app.
2. A timer on the agent box.

## Decision Outcome

Chosen option: **1**. The loop that wakes the agents' pickup workers runs in this app ([spec 0013](../specs/0013-pickup-loop.md)), not as a timer on the agent box.

Diagram: [the architecture page](../architecture.md) shows the loop's outbound call.

### Consequences

- Bad: one more thing in the app that makes an outbound call (to the Anthropic routine API, only with a mounted token).
- Bad: wake tokens must reach the cluster through the secrets store; today they exist only on the box.

### Confirmation

- [Spec 0013](../specs/0013-pickup-loop.md) names the tests that prove the loop's decisions. Not proven: a live run against the real routines.

### Exit path

`loop.ts` is pure and takes the board and its memory as input. Another runner (a cron job, a cloud task) can call the same decisions, or drop them: set `HUB_LOOP` off and nothing runs.

## Pros and Cons of the Options

### Option 1: The app

- Good: the app is already the place that shows the lab and reads the notebook.
- Bad: an outbound call and tokens in the cluster.

### Option 2: A box timer

- Good: it works.
- Bad: it makes the box a service host.

## More Information

- Not proven: a live run against the real routines.
- Related: [spec 0013](../specs/0013-pickup-loop.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
