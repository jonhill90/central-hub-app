---
id: D-0003
kind: adr
title: Put an OpenAPI contract between the pages and the data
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
revisit-when: the API needs writes or sign-in, or a second client appears
---

# Put an OpenAPI contract between the pages and the data

## Context and Problem Statement

Pages read files directly today, so the seam is code, not a contract. Per the coordinator's brief of 2026-11-19, the owner wants a Rust backend later and every part swappable (the Central Hub replaceability pillar); both are recorded in the project's private agent notebook, so this public repository cannot link to them. The shape of this seam is an agent pick.

## Decision Drivers

- **Swap the backend cheaply:** one URL and a passing test suite, not a rewrite.
- **Usable from Rust:** the contract is a file, not code.
- **Replaceable** (the Central Hub replaceability pillar).

## Considered Options

1. A read-only HTTP API described in OpenAPI 3.1, with a contract test suite written against the HTTP API only.
2. Reading files directly from pages (today).
3. GraphQL.

## Decision Outcome

Chosen option: **1**. Pages get data from one client. The client talks to a read-only HTTP API described in OpenAPI 3.1. A contract test suite, written against the HTTP API only, decides whether a backend is acceptable. The first backend is a thin TypeScript layer in this app.

Diagram: [the architecture page](../architecture.md) shows the seam between the pages and the API.

### Consequences

- Good: swapping a backend then costs one URL and a passing test suite, not a rewrite.
- Good: describing the contract as a file, not as code, keeps it usable from Rust.
- Bad: one more layer and one more test suite to keep in step with the pages.

### Confirmation

- `npm run contract` against a running backend passes ([spec 0003](../specs/0003-api-contract-and-contract-tests.md)); CI runs it in the `app` and `image` jobs.

### Exit path

Delete `src/app/api/v1/` and point the client at another service that passes `npm run contract`. The OpenAPI file stays valid on its own.

## Pros and Cons of the Options

### Option 1: An OpenAPI contract

- Good: a backend in any language is acceptable when it passes the contract tests.
- Bad: the contract file and the pages must change together.

### Option 2: Reading files directly from pages

- Good: fastest.
- Bad: the seam is code, not a contract.

### Option 3: GraphQL

- Bad: more machinery than two read-only lists need.

## More Information

- Related: [spec 0003](../specs/0003-api-contract-and-contract-tests.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
