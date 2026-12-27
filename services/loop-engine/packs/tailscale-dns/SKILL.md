# Tailscale & Private DNS Pack (`tailscale-dns`)

Inspect private mesh peer status and Split DNS health in read-only mode.

## Quick Start (Connect Existing)

1. Ensure the `tailscale` CLI is installed and authenticated, or set:
   - `TAILSCALE_API_URL` (e.g., `https://api.example.test`)
   - `TAILSCALE_API_TOKEN` (read-only API token placeholder)
2. Default read-only actions:
   - `tailnet_status` — read peer connectivity and relay health.
   - `split_dns_check` — verify private DNS resolution.

## Security Notes

- Zero hardcoded tailnet domains, node IPs, or auth keys.
- Read-only status queries only.
