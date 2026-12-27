# Observability Stack (`observability-stack`)

Prometheus metrics, alerting, and telemetry health integration.

## License & Posture
- License: `Apache-2.0` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `http`
- Path: `/-/healthy`
- Env Var: `PROMETHEUS_URL`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
