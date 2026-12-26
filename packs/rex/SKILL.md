# Rex Pack (`rex`)

Connect a local Rex multiplexer in read-only mode to inspect sessions, windows, and tabs.

## Quick Start (Connect Existing)

1. Ensure `rex` is installed and on `PATH` (or set `REX_CLI_BIN`).
2. Default read-only actions:
   - `rex_status` — verify CLI availability and daemon health.
   - `rex_windows` — list active sessions, windows, and tabs.

## Security Notes

- Read-only discovery by default; no secret output or unapproved shell injection.
- Pack manifest and adapter metadata are MIT-licensed; the external `rex` CLI binary is governed by its own vendor terms.
