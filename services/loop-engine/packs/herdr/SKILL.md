# Herdr Pack (`herdr`)

Connect a local Herdr multiplexer in read-only mode to inspect workspaces and active agent panes.

## Quick Start (Connect Existing)

1. Ensure `herdr` is installed and on `PATH` (or set `HERDR_CLI_BIN`).
2. Default read-only actions:
   - `herdr_status` — verify CLI availability and version.
   - `herdr_panes` — list workspaces and panes without sending input.

## Security Notes

- Read-only inspection only; never injects shell commands into active panes.
