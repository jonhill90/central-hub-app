# Claude Code CLI Pack (`claude-code`)

Connect an already-installed official `claude` CLI binary via a documented, read-only CLI adapter.

## Quick Start (Connect Existing)

1. Ensure the official `claude` CLI is installed and on `PATH` (or set `CLAUDE_CLI_BIN`).
2. Default read-only actions:
   - `claude_status` — verify binary availability and version via `claude --version`.
   - `claude_capabilities` — report supported adapter flags and MCP integration metadata.

## Security Notes

- Official CLI only; never reads auth tokens, cookies, or keychain files.
- Pack manifest is MIT-licensed adapter metadata; the external CLI is governed by its own terms.
