# Codex CLI Pack (`codex`)

Connect an already-installed official `codex` CLI binary via a documented, read-only CLI adapter.

## Quick Start (Connect Existing)

1. Ensure the official `codex` CLI is installed and on `PATH` (or set `CODEX_CLI_BIN`).
2. Default read-only actions:
   - `codex_status` — verify binary availability and version via `codex --version`.
   - `codex_capabilities` — report supported sandbox and review flags.

## Security Notes

- Official CLI only; never reads local credential or auth cache files.
- Read-only probe only (`shell=False`).
