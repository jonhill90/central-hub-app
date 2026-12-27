# Memory Providers Pack (`memory-providers`)

Strict-FOSS (`STD-0006`) memory integration with three interchangeable providers:

- **Built-in `sqlite-fts5`** (default, zero external dependencies, live out of the box)
- **Optional `pgvector`** (PostgreSQL extension, configured via `PGVECTOR_URL`)
- **Optional `qdrant`** (Apache-2.0 vector store, configured via `QDRANT_URL` and optional `QDRANT_API_KEY`)

## Quick Start

1. Built-in `sqlite-fts5` is active immediately with no extra services required.
2. To add optional external vector search:
   - Set `PGVECTOR_URL` for PostgreSQL `pgvector`, or
   - Set `QDRANT_URL` (and `QDRANT_API_KEY` if auth is enabled) for Apache-2.0 Qdrant.
3. Default actions are strictly read-only:
   - `sqlite_fts5_health`
   - `list_collections`
   - `search_memories`

## Security Notes

- Never commit API keys, database URLs with credentials, or tokens into `pack.json`.
- Keep optional vector memory endpoints on localhost or private authenticated networks.
