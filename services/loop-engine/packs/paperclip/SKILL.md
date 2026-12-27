# Paperclip Pack (`paperclip`)

Connect an existing Paperclip orchestration instance in read-only mode for task queues and run timelines.

## Quick Start (Connect Existing)

1. Set environment variables:
   - `PAPERCLIP_API_URL` (e.g., `https://paperclip.example.test`)
   - `PAPERCLIP_API_TOKEN` (optional bearer token)
2. Default read-only actions:
   - `paperclip_status` — probe `/api/health` and queue counts.
   - `paperclip_tasks` — list queued and in-progress tasks.

## Security Notes

- Read-only actions only; no task mutation or credential storage.
- Offline or unconfigured instances return `not_connected`.
