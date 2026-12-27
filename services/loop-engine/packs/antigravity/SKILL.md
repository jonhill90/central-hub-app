# Google Antigravity Pack (`antigravity`)

Connect a local Google Antigravity (`agy`) harness in read-only mode using official first-party interfaces only.

## Quick Start (Connect Existing)

1. Ensure the official `agy` CLI is installed and on `PATH` (optional for API-only status).
2. If using the local Conversations HTTP+JSON API, set:
   - `AGY_CONVERSATIONS_URL` (must be a loopback URL such as `http://127.0.0.1:42424`; non-loopback hosts are rejected to prevent SSRF)
3. Default read-only actions:
   - `agy_status` — CLI availability, loopback API connectivity, and scrubbed usage summary.
   - `agy_conversations` — list recent conversations from the loopback HTTP+JSON API.
   - `agy_usage` — execute `agy usage` with `shell=False` and redact emails, tokens, and API keys.

## ACP / CLI Dispatch Builder

The adapter exposes a pure `build_agy_command(...)` helper that builds an allowlisted `argv` list (`shell=False`) for official `agy` CLI/ACP invocations (`--model`, `--cwd`, `--prompt`, `--acp`). Unknown flags, shell metacharacters, and flag injection values are rejected.

## Security Notes

- Zero OAuth/token scraping: never read auth, cookie, session, or keychain files.
- All outputs are scrubbed for email addresses and secret-like patterns before returning.
- Offline or unconfigured environments degrade gracefully to `not_connected` / `not_installed`.
