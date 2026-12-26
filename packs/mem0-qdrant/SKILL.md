# Mem0 + Qdrant Pack (`mem0-qdrant`)

Connect an existing Qdrant or Mem0 vector memory instance in read-only mode, or attach an optional local Docker deployment recipe.

## Quick Start (Connect Existing)

1. Point the connector at your existing Qdrant/Mem0 endpoint (default local example: `http://127.0.0.1:6333`).
2. Provide credentials via environment variable only when authentication is enabled:
   - `QDRANT_API_KEY`
3. Verify connectivity with the read-only probe:
   - `GET /collections` -> HTTP `200`
4. Default actions are strictly read-only:
   - `list_collections`
   - `collection_health`
   - `search_memories`

## Optional Local Deploy

This pack declares `deploy.supported: true` with `optional: true` so operators can attach a local Docker Compose recipe when no existing Qdrant instance is running.

## Security Notes

- Never commit API keys or inline credentials into `pack.json`.
- Keep vector memory endpoints on localhost or private authenticated networks.
