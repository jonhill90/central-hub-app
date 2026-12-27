# Obsidian Knowledge Notebook Pack (`obsidian-notebook`)

Connect a local Markdown knowledge vault in read-only mode to surface note counts and recent updates.

## Quick Start (Connect Existing)

1. Set environment variable:
   - `OBSIDIAN_VAULT_PATH` (path to the local Markdown vault directory)
2. Default read-only actions:
   - `notebook_stats` — count Markdown notes and top-level folders.
   - `notebook_recent` — list recently modified note titles and relative paths.

## Security Notes

- Strictly read-only filesystem inspection; never mutates vault files.
- Never hardcode personal filesystem paths in pack manifests.
