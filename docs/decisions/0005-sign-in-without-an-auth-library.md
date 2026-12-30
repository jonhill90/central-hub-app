---
id: D-0005
kind: adr
title: Sign in with OpenID Connect on node:crypto, no auth library
status: superseded
date: 2026-11-21
created: 2026-11-20
updated: 2026-12-29
decision-makers: [agents]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by: D-0047
accepted-evidence:
  approved-by: agents
  approved-at: 2026-11-21, the date in the record; no time was recorded
  approved-commit: not recorded in this repository
  approval-ref: not recorded in this repository; the record says a reviewer pass is required
  approval-names: not recorded in this repository
  check: "taken from the record's own status line (accepted by the agents, reviewer pass required) when it moved to this template on 2026-12-01; no approval message was re-read"
  merged: "first on main in commit 304d0d4 (2026-11-21T01:43Z)"
revisit-when: the hand-written flow gets an outside review that finds a fault, or a move to an auth library is wanted (the record calls that cheap and acceptable); the owner can change this agent pick
---

# Sign in with OpenID Connect on node:crypto, no auth library

## Context and Problem Statement

The app must sign visitors in through the platform's Keycloak. The decider is an agent pick; the owner can change it. Should the flow use an auth library or be written on the standard library?

## Decision Drivers

- **Few parts:** AGENTS.md rule 6 wants each part listed, pinned and at least 14 days old, and each library would pull its own transitive tree.
- **A light build:** the build at pod start runs `npm ci` on a small node, so a smaller tree is also a faster, lighter build.
- **Testable here:** the flow is small (one redirect, one token call, one signature check).
- **Hold down the risk of hand-written crypto.**

## Considered Options

1. The authorization code flow written on `node:crypto`.
2. Auth.js.
3. openid-client.
4. A proxy in front (oauth2-proxy).

## Decision Outcome

Chosen option: **1**. The app signs visitors in through the platform's Keycloak with the authorization code flow, written on `node:crypto` ([spec 0007](../specs/0007-sign-in-with-openid-connect.md)). No auth library is added.

The flow is small (one redirect, one token call, one signature check) and fully testable here. A library (Auth.js, openid-client, jose) would add a dependency to a repository whose rule 6 wants each part listed, pinned and at least 14 days old, and each would pull its own transitive tree; the build at pod start runs `npm ci` on a small node, so a smaller tree is also a faster, lighter build. The risk of hand-written crypto is held down by using only primitives from the standard library (RS256 verify, HMAC, HKDF, SHA-256), refusing everything but RS256, and testing each rejection (spec 0007 requirement 1).

Diagram: [the architecture page](../architecture.md) shows the sign-in path.

### Consequences

- Good: no new dependency and no transitive tree.
- Bad: the code has had no outside review; the reviewer thread's pass and the tests are the review.

### Confirmation

- Each rejection in spec 0007 requirement 1 has a test (`services/web/tests/auth.test.ts`), and CI's `app` job checks that the built app enforces sign-in.

### Exit path

Delete `src/proxy.ts`, `src/lib/auth/`, `src/app/auth/`; or swap the files in `src/lib/auth/` for a library behind the same `decide()` guard.

## Pros and Cons of the Options

| Option | Why not |
|---|---|
| Auth.js | Large tree, its own session and database ideas, moves fast |
| openid-client | Good, but one more pin, and the flow is two HTTP calls here |
| A proxy in front (oauth2-proxy) | A second part to run per app; the app would still need to know the user. Reasonable later if more apps want the same front |

## More Information

- Not proven: the code has had no outside review; the reviewer thread's pass and the tests are the review. A later move to a library is cheap and acceptable.
- Related: [spec 0007](../specs/0007-sign-in-with-openid-connect.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
