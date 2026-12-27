# OpenTofu & Ansible (`opentofu-ansible`)

Infrastructure-as-code provisioning and host configuration management.

## License & Posture
- License: `MPL-2.0` (STD-0006 strict-FOSS)
- Mode: `connect-existing` (read-only by default)

## Connectivity Probe
- Type: `cli`

## Safety Rules
- Never store literal secrets, private hostnames, or local user paths.
- Never mutate production infrastructure directly; use GitOps PRs only.
