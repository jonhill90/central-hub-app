---
id: D-0013
kind: adr
title: Adopt Starter Hub Docker runtime and pluggable auth modes
status: accepted
date: 2026-12-26
created: 2026-12-26
updated: 2026-12-26
decision-makers: [owner]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: owner
  approved-at: 2026-12-26T09:13:49Z
  approved-commit: 42888eed14904b978327c1f41e6b13398e69d16e
  approval-ref: "owner overnight approval directive (2026-12-26)"
  approval-names: "D-0013 approved by owner overnight directive and authored in commit 42888eed14904b978327c1f41e6b13398e69d16e"
  check: "merged on main in commit 42888ee with CI passing; accepted on 2026-12-26"
  merged: "merged on main as 42888ee"
revisit-when: production deployments stop using node:crypto OIDC or Starter Hub drops Docker Compose
---

# Adopt Starter Hub Docker runtime and pluggable auth modes

## Context and Problem Statement

Running Central Hub previously assumed a Kubernetes cluster with an external OpenID Connect identity provider. Contributors and operators needed a single-command local Docker Compose runtime (`compose.starter.yaml`, PR #157 `fbc83b9`) and pluggable authentication modes (`HUB_AUTH_MODE=loopback-none|local|oidc`, PR #162 `76d9102`) that stay fail-closed on non-loopback network binds.

## Decision Drivers

- **Security:** `loopback-none` must fail closed on non-loopback hosts; OIDC continues using `node:crypto` (`D-0005`) with `.well-known` discovery.
- **Cost Optimization and Sustainability:** local-first `$0` Docker Compose runtime with zero required cloud services.
- **Operational Excellence and Reliability:** single-command startup with health checks and `scripts/starter_hub_smoke.py`.
- **Replaceability (strict FOSS):** Docker Compose and standards-compliant OIDC avoid any proprietary runtime or auth vendor lock-in.
- **Understandability:** three explicit auth modes (`loopback-none`, `local`, `oidc`) with clear environment configuration in `.env.starter.example`.

## Considered Options

1. Add `compose.starter.yaml` with `HUB_AUTH_MODE=loopback-none|local|oidc` and a fail-closed non-loopback guard.
2. Require full Kubernetes and Keycloak OIDC for all local development and smoke testing.
3. Bundle a third-party SaaS auth widget inside the starter runtime.

## Decision Outcome

Chosen option: **1**. Central Hub ships a single-command Docker Compose starter runtime ([spec 0085](../specs/0085-starter-hub-runtime-and-pluggable-auth.md)) backed by `services/loop-engine/Dockerfile`, `services/mcp/Dockerfile`, and pluggable auth modules in `services/web/src/lib/auth/config.ts`, `services/web/src/lib/auth/local.ts`, and `services/web/src/lib/auth/guard.ts`.

### Consequences

- Good: zero-cost local onboarding and automated end-to-end smoke testing via `scripts/starter_hub_smoke.py`.
- Good: fail-closed non-loopback protection prevents accidental unauthenticated exposure outside loopback.
- Bad: operators must keep `.env.starter.example` aligned when new required environment variables are added.

### Confirmation

- `services/web/tests/pluggable-auth.test.ts` verifies all three auth modes and the non-loopback fail-closed guard.
- `scripts/starter_hub_smoke.py` verifies the starter Compose runtime against loopback endpoints.

### Exit path

Remove `compose.starter.yaml`, `.env.starter.example`, and `services/web/src/lib/auth/local.ts`, and default `HUB_AUTH_MODE` exclusively back to `oidc` (`D-0005`). No production database schema migration is required.

## Pros and Cons of the Options

### Option 1: Docker Compose Starter Hub + pluggable auth modes

- Good: fast local startup, strict FOSS, zero cloud spend, fail-closed defaults.
- Bad: adds a second deployment topology alongside Kubernetes that must stay tested.

### Option 2: Kubernetes + Keycloak only

- Good: single topology to maintain.
- Bad: high barrier to local testing and contributor onboarding.

### Option 3: Bundled SaaS auth widget

- Good: quick login UI.
- Bad: violates strict-FOSS and zero-spend requirements.

## More Information

- Related: [spec 0085](../specs/0085-starter-hub-runtime-and-pluggable-auth.md), [D-0005](0005-sign-in-without-an-auth-library.md), [run-starter-hub-locally.md](../runbooks/run-starter-hub-locally.md).
