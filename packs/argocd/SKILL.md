# Argo CD (`argocd`)

Declarative GitOps continuous delivery controller for Kubernetes applications.

## License & Posture
- License: `Apache-2.0` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `http`
- Path: `/healthz`
- Env Var: `ARGOCD_URL`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
