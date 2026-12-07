---
id: D-0004
kind: adr
title: Where the app image is stored (open; no registry chosen)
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
revisit-when: the registry is chosen in a later record, before the first deploy; or the secrets store is proven, which the recommended option waits on
---

# Where the app image is stored (open; no registry chosen)

## Context and Problem Statement

The app has a container image that CI builds and tests. Where should it be stored? The decider is the owner; it is an agent pick until they say otherwise. The choice is not made: the registry is chosen in a later record, before the first deploy. This record keeps the options so that choice is quick.

## Decision Drivers

- **No browser step or personal sign-in** that no agent has.
- **Pushes only from `main`**, never from a pull request.
- **No Docker Hub account** (the platform keeps none).

## Considered Options

Why not decide now: every option has a gap that is not closed today.

| Option | Gap |
|---|---|
| Public GitHub Container Registry, pushed from `main` with the built-in token | GitHub's documentation says a package first published to a personal account is private by default, and that making it public is a one-time step in the package settings that cannot be undone. The cluster's anonymous pull fails until someone does it, and that needs the owner's own sign-in, which no agent has |
| Self-hosted Zot registry in the lab | Not built yet; needs a push path from CI that holds a credential outside pull requests |
| Private registry with a read-only pull secret from the secrets store | The secrets store is not proven yet |

## Decision Outcome

Not chosen yet. For now the image is only built and tested in pull-request CI; nothing is pushed anywhere.

**Fixed whatever is chosen.** Pushes happen only from a workflow on a push to `main`, never on `pull_request`; consumers pull by digest, bumped by a reviewed pull request; no image automation; no Docker Hub account (the platform keeps none).

**Recommendation (agent pick).** Zot, once the secrets store is proven, because it is the exit path of every other option and needs no browser step. Until then the app is runnable from source and from a locally built image.

Diagram: not applicable. No registry is in use.

### Consequences

- Good: nothing is published, so nothing has to be undone.
- Bad: nothing can pull the image until a registry is chosen; until then the app runs from source or from a locally built image.

### Confirmation

- CI's `image` job builds the image, runs it read-only as a non-root user, runs the contract tests against it, and pushes nothing ([spec 0004](../specs/0004-container-image-and-test.md)).

### Exit path

The image is a plain file built from `Dockerfile`; any registry takes it. Nothing in the app depends on where it lives.

## Pros and Cons of the Options

The gap of each option is in the table above.

Not proven: the GitHub visibility behaviour is read from its documentation, not tried.

## More Information

- Related: [spec 0004](../specs/0004-container-image-and-test.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
