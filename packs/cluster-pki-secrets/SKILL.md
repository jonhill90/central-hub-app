# Cluster PKI & Secrets (`cluster-pki-secrets`)

cert-manager certificate lifecycle and External Secrets Operator sync status.

## License & Posture
- License: `MIT` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `http`
- Path: `/healthz`
- Env Var: `CERT_MANAGER_URL`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
