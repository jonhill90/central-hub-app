---
id: D-0041
kind: adr
title: Cross-harness event bus lean hub-mcp profile and taste ontology
status: proposed
date: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
decision-makers: [owner]
proposed-by: w55-s1a-builder
consulted: []
waits-on: []
supersedes: []
superseded-by:
revisit-when: cross-harness event throughput exceeds single-node SQLite WAL capacity or MCP clients standardize dynamic tool subsets natively
---

# Cross-harness event bus lean hub-mcp profile and taste ontology

## Context and Problem Statement

Coordination across `rex`, `t3`, `grok`, and existing agent harnesses lacked monotonic cursor pagination and step-timing fields on a shared `/api/v1/events` surface, `hub-mcp` exposed all tools by default even for tight-context callers, stored preferences were not exposed as Living Knowledge Graph provenance edges, and `HubBrain` did not support opt-in scrubbed session transcript recall.

## Decision Drivers

- Never miss events across polling harnesses via monotonic `after_id` cursor pagination and `next_after_id`.
- Reduce tool-schema prompt overhead with an opt-in `<= 18`-tool `hub-mcp` lean profile while keeping `full` backward-compatible.
- Reuse a single Living Knowledge Graph model (`PREFERS`, `CONSTRAINS`, `DECIDED_BY`) for both preferences and ontology views.
- Keep all storage strictly FOSS (`STD-0006`) with secret scrubbing and hard `profile/Jon` exclusion.

## Considered Options

1. **Extend existing SQLite WAL stores (`HarnessEventsStore`, `PreferencesStore`, `HubBrain`) and add an opt-in `hub-mcp` profile filter with `notifications/tools/list_changed`.**
2. Introduce a separate external message broker (e.g., Kafka/NATS) and a standalone graph database for preferences.
3. Hard-code a permanently reduced `hub-mcp` tool inventory, breaking existing `full` callers.

## Decision Outcome

Adopt Option 1:

- Add `rex`, `t3`, and `grok` to `ALLOWED_HARNESSES`, store step-timing fields (`brief`, `build`, `review`, `ci`, `tokens_per_sec`, `host`, `model`), and serve monotonic `?after_id=...` pagination on `GET /api/v1/events` and `GET /api/v1/workbench/harness/events`.
- Add `hub_mcp.profile` supporting `HUB_MCP_PROFILE=lean` and `?profile=lean` (15 curated tools, `<= 18`) while keeping `full` as default, plus `notify_tools_list_changed` for `notifications/tools/list_changed`.
- Wire `taste_ontology.project_preferences_to_graph` into `GET /api/v1/preferences/ontology` while preserving `GET /api/v1/preferences`.
- Add opt-in `--include-transcripts` / `--transcripts-dir` to `scripts/hub-brain-index.py` and `HubBrain.index_transcripts` with SHA-256 skip, `scrub_document_text()`, and `profile/Jon` exclusion.

### Consequences

- **Positive:** Lossless cross-harness event tailing, lower token overhead for lean MCP clients, unified preference/ontology provenance graph, and fast scrubbed transcript recall with zero new dependencies.
- **Negative:** Slight schema expansion on `harness_events` (handled via idempotent `ALTER TABLE` migration).

### Confirmation

Verified by `pytest` in `services/loop-engine` and `services/mcp`, plus `python3 scripts/check_docs.py` and `python3 scripts/codex_lint.py`.

### Exit path

Set `HUB_MCP_PROFILE=full` (default), omit `--include-transcripts`, and continue calling `GET /api/v1/preferences` and `/api/v1/workbench/harness/events` without `after_id`.

## Pros and Cons of the Options

### Option 1: In-place FOSS extensions

- **Good:** Zero new infrastructure or paid dependencies (`STD-0006`), preserves all existing contracts.
- **Bad:** Single-node SQLite WAL throughput limits apply until backed by PostgreSQL where needed.

### Option 2: External broker and graph DB

- **Good:** Higher horizontal scale.
- **Bad:** Unnecessary operational weight and resource cost for current lab scale.

### Option 3: Replace default `hub-mcp` inventory

- **Good:** Smaller default schema.
- **Bad:** Breaks existing `full` inventory contract and admin workflows.

## More Information

- Specification: `docs/specs/0118-cross-harness-event-bus-lean-mcp-and-taste-ontology.md` (`SPEC-0118`).
- Related decisions: `D-0038`, `D-0040`.
