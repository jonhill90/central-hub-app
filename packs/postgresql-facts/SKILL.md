# PostgreSQL Facts (`postgresql-facts`)

Read-only PostgreSQL schema, extension, and row-count telemetry pack.

## License & Posture
- License: `MIT` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `tcp`
- Env Var: `POSTGRES_HOST`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
