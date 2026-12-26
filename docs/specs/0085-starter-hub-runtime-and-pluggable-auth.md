---
id: SPEC-0085
kind: spec
title: Starter Hub single-command Docker runtime and pluggable auth modes
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0085: Starter Hub single-command Docker runtime and pluggable auth modes

## Context

Previously, running Central Hub required a full Kubernetes cluster with Keycloak OIDC and external secrets infrastructure. To make local evaluation, onboarding, and CI smoke testing possible with a single command and zero external cloud spend, PR #157 (`fbc83b9`) introduced the Starter Hub Docker Compose runtime and PR #162 (`76d9102`) added pluggable authentication modes so operators can start on loopback with zero external IdP or plug in local password auth or bring-your-own OIDC.

## Approach

- **Starter Hub Compose runtime** (`compose.starter.yaml`, `.env.starter.example`, `docs/runbooks/run-starter-hub-locally.md`): builds and wires `services/loop-engine/Dockerfile` (`services/loop-engine/docker/starter-entrypoint.sh`) and `services/mcp/Dockerfile` (`services/mcp/docker/starter-entrypoint.sh`, `services/mcp/docker/tcp_forward.py`) with persistent volumes and health checks.
- **Smoke verification** (`scripts/starter_hub_smoke.py`): exercises the running Starter Hub stack end to end against loopback endpoints.
- **Pluggable auth modes** (`services/web/src/lib/auth/config.ts`, `services/web/src/lib/auth/local.ts`, `services/web/src/lib/auth/guard.ts`, `services/web/src/app/auth/login/route.ts`, `services/web/src/lib/viewer.ts`, `services/web/src/proxy.ts`): supports `HUB_AUTH_MODE=loopback-none|local|oidc`.
  - `loopback-none`: permits unauthenticated access strictly on loopback binds; fails closed on non-loopback hosts.
  - `local`: lightweight local session authentication without an external OIDC provider.
  - `oidc`: preserves the existing `node:crypto` OpenID Connect flow (`D-0005`) with `.well-known` discovery for any standards-compliant IdP.

## Acceptance criteria

- `compose.starter.yaml` brings up `loop-engine` and `hub-mcp` with health checks and loopback-safe defaults (`scripts/starter_hub_smoke.py`, `docs/runbooks/run-starter-hub-locally.md`).
- `HUB_AUTH_MODE` selects `loopback-none`, `local`, or `oidc`, and `loopback-none` fails closed when bound to a non-loopback host (`services/web/tests/pluggable-auth.test.ts`).
- No new proprietary identity dependency is introduced; OIDC continues to run on `node:crypto` (`D-0005`).
- All configuration examples in `.env.starter.example` use placeholder values only with zero private hostnames or secrets.

## Not in scope

- Replacing production OIDC/Keycloak deployments with `loopback-none` or `local`.
- Bundling an identity provider container inside `compose.starter.yaml`.
