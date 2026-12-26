# OpenClaw Pack (`openclaw`)

Connect an existing OpenClaw gateway in read-only mode to inspect health, channels, and recent agent runs.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `OPENCLAW_GATEWAY_URL` (e.g., `http://127.0.0.1:18789`)
   - `OPENCLAW_GATEWAY_TOKEN` (optional bearer token)
2. Default read-only actions:
   - `openclaw_status` — read gateway health and channel statuses.
   - `openclaw_runs` — list recent execution runs.

## Security Notes

- Read-only by default; never reads local token or pairing stores.
- Use `OPENCLAW_GATEWAY_TOKEN` env-var injection only.
