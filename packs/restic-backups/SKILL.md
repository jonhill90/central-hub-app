# Restic Backups (`restic-backups`)

Encrypted, deduplicated backup snapshots and repository integrity checks.

## License & Posture
- License: `BSD-2-Clause` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `cli`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
