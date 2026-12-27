# Valkey (`valkey`)

Strict-FOSS in-memory key-value store for caching, queues, and coordination.

## License & Posture
- License: `BSD-3-Clause` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `tcp`
- Env Var: `VALKEY_HOST`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
