# Hermes Agent Pack (`hermes`)

Connect an existing Hermes Agent runtime in read-only mode via its CLI/ACP adapter or loopback HTTP API.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `HERMES_API_URL` (e.g., `http://127.0.0.1:8787`)
   - `HERMES_API_TOKEN` (optional bearer token placeholder)
2. Default read-only actions:
   - `hermes_status` — verify CLI availability and gateway `/health`.
   - `hermes_sessions` — list active and recent agent sessions.
   - `hermes_skills` — list registered skills and tool capabilities.

## Security Notes

- Read-only by default; no secret or session-file scraping.
- Configure credentials strictly through environment variables.
- Offline hosts degrade gracefully to `not_connected`.
