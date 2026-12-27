# OPNsense (`opnsense`)

Open-source firewall, routing, and Unbound split-DNS appliance.

## License & Posture
- License: `BSD-2-Clause` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `http`
- Path: `/api/core/firmware/status`
- Env Var: `OPNSENSE_URL`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
