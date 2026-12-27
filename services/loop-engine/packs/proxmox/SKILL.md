# Proxmox VE Pack (`proxmox`)

Connect an existing Proxmox VE cluster in read-only mode using a scoped `PVEAuditor` API token.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `PROXMOX_HOST` (e.g., `https://pve.example.test:8006`)
   - `PROXMOX_API_TOKEN` (read-only `PVEAuditor` token placeholder)
2. Default read-only actions:
   - `proxmox_nodes` — read node health, CPU, and memory usage.
   - `proxmox_guests` — list VMs and LXC containers with power states.

## Security Notes

- Use least-privilege read-only `PVEAuditor` tokens only.
- Never hardcode hostnames, private IPs, or literal API tokens.
