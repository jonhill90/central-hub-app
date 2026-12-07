---
id: SPEC-0041
kind: spec
title: The knowledge graph engine — runtime facts in loop.runtime_facts, a versioned ontology, traversal, blast radius and contradictions, facts_assert and rag_search, receipt facts on DELIVERED, and the upgraded /facts
status: done
created: 2026-12-05
updated: 2026-12-06
accepted-evidence: "PR #47, commit ee462bf"
done-evidence: "PR #47, commit ee462bf"
supersedes: []
superseded-by:
---

# Spec 0041: the knowledge graph engine, its ontology and the runtime facts

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). The runtime facts, ontology and analysis routes ship in c1's loop-engine with no switch; facts written or read on c1 are not proven here. Manual checks below: 0 of 3 ticked.

## Context

The fact graph (specs 0014, 0015, 0030) is facts-db's `public.entities`, `public.evidence` and `public.facts`, which the platform refills from the agents' notebook every six hours by emptying them first. That works for what the notebook knows and fails for what agents learn while they work: a fact an agent asserts, or the receipt a delivered loop run proves, would be wiped by the next refill (a split brain between the live system and the notebook). The graph also had no agreed vocabulary (any subject, any predicate), no way to ask what depends on what, and nothing that said when two facts disagree. Retrieval (spec 0033) was a library with no route to reach it.

### What and why

- **Runtime facts that survive the refill.** An append-only `loop.runtime_facts` in schema `loop`, which no notebook refresh touches; readers merge it with `public.facts`, each fact labelled `notebook` or `runtime`.
- **An ontology** (version 2.0): entity kinds, predicates with their domain, range and whether each holds one value at a time, trust grades with the evidence that may carry each, and evidence kinds. Every runtime fact is checked against it before it is kept.
- **Reasoning over the merged graph:** neighbours, a shortest path, the blast radius along the dependency predicates, and contradictions on single-valued predicates; in loop-engine, hub-mcp and the web app alike.
- **Facts from work itself:** a run that `serve` takes to `DELIVERED` appends its receipt's facts; agents assert facts through hub-mcp's `facts_assert` and admins through `/facts`.

## Approach

### 1. The schema (`services/loop-engine/sql/loop_schema.sql`, copied to `services/mcp/tests/loop_schema.sql`)

One new table, `loop.runtime_facts` (`CREATE TABLE IF NOT EXISTS`): `fact_id` (`rf-` and 8 to 64 lower-case hex digits), `subject` (an entity key `<kind>:<slug>`), `predicate`, `object` (1 to 500), `trust_grade` (the four grades), `evidence_kind` (`probe`, `doc`, `run_receipt`, `test_output`, `operator_assertion`, `inferred`), `evidence_ref` (1 to 500), `evidence_sha256` (64 lower-case hex), `valid_from`, `valid_to` (after `valid_from` when set), `supersedes_fact_id` (a foreign key to the table, `ON DELETE RESTRICT`, never the row itself), `source_run_id` (a run id), `actor` (`loop-engine` by default) and `recorded_at`. Indexes on `(subject, predicate, recorded_at DESC)`, `(object)` and `(source_run_id)`, and a **unique** partial index on `supersedes_fact_id`, so a fact is superseded at most once even by two writers at once. `loop.refuse_change()` refuses `UPDATE`, `DELETE` and `TRUNCATE` (two triggers; twenty in the file). Where facts-db's roles exist, `facts_reader` gets `SELECT` on it and on `loop.rag_documents` and `loop.rag_chunks` (never the retrieval log), and `facts_loader` `SELECT, INSERT` on it (no `UPDATE`, no `DELETE`). Nothing else changes; a database migrated before keeps every row.

### 2. loop-engine

1. **`ontology.py`**: `ONTOLOGY` (format `central-hub-ontology/v2`, version `2.0`): 14 entity kinds (`system`, `svc`, `host`, `db`, `agent`, `loop-run`, `task`, `repo`, `skill`, `provider`, `model`, `connector`, `spec`, `decision`), 18 predicates (`runs_on`, `reads`, `writes`, `depends_on`, `includes`, `status`, `version`, `verdict`, `ran_by`, `owns`, `uses`, `model`, `backup`, `delivered_receipt`, `blocked_by`, `implements`, `supersedes`, `targets`), five of them single-valued (`status`, `version`, `verdict`, `model`, `delivered_receipt`), the dependency predicates (`runs_on`, `reads`, `writes`, `depends_on`, `uses`, `blocked_by`, `includes`), four trust grades with their evidence (`measured_live` only from a probe, a run receipt or a test's output), six evidence kinds and seven rules. `ontology_json()` is published as `schemas/ontology.json`; hub-mcp (`src/hub_mcp/ontology.json`) and the web app (`src/lib/ontology.json`) keep byte-for-byte copies, which CI's `docs` job compares. `validate_fact(...)` answers every problem as `{field, code, message}`: `unknown_entity_kind`, `unknown_predicate`, `domain_mismatch`, `range_mismatch`, `unknown_trust_grade`, `unknown_evidence_kind`, `evidence_mismatch`, `invalid_sha256`, `invalid_text`, `secret_like`; no message holds a value.
2. **`runtime_facts.py`** (and `PgRuntimeFactsStore` in `pg_checkpoint.py`): `assert_fact(body)` checks every field, takes `evidence_sha256` or `evidence_text` (hashed, never kept; exactly one), runs the ontology, and appends one row; a `supersedes_fact_id` must name a runtime fact of the same subject and predicate (`400` otherwise) not yet superseded (`409`). `list_facts(...)` answers rows newest first with `superseded_at` and `superseded_by` derived from the row that names each, `active` (not superseded, `valid_to` not passed) and `source: "runtime"`. `emit_run_receipt(run_id, receipt_sha256)` appends `verdict DELIVERED`, `status delivered` and `delivered_receipt <first 16 hex>`, `measured_live` from `run_receipt` `run:<id>`, with ids derived from the run, so a second emit adds nothing.
3. **`graph_analyze.py`**: `neighbors` (depth 1 or 2), `shortest_path` (breadth-first, edges either way, ties by neighbour key, predicate and fact id; up to 8 hops), `blast_radius` (a dependency fact `X p Y` hits X when Y fails, hop by hop) and `contradictions` (two or more different active objects of one single-valued predicate), over any list of facts with `active` and `source`, so one code serves runtime facts alone or merged ones.
4. **Receipt facts on `DELIVERED`** (`dispatch.py`): `Dispatcher(..., runtime_facts=factory)`; after a run it started or resumed stops `DELIVERED`, it reads the run's own `receipt_sha256` and emits the three facts. A failure is one log line and never changes the run.
5. **Routes** (`api.py`, behind the bearer token): `GET /workbench/ontology` (needs no store); `GET /workbench/facts?subject&predicate&trust_grade&include_superseded&limit` (1 to 1,000); `POST /workbench/facts` (`201`; `400` with `errors`; `409`; the actor from the body, else `X-Central-Hub-Actor`, else `api`); `GET /workbench/facts/analyze?op=neighbors|path|blast_radius|contradictions&entity&target&depth&max_hops`; `POST /workbench/rag/ingest` (`{source_ref, text, title?, target_tokens?, overlap_tokens?}`, text up to 200,000 characters, a credential-like text refused, `201` new or `200` already stored) and `POST /workbench/rag/search` (`{query, top_k?, run_id?}`, `top_k` 1 to 20, written to the retrieval log). Off (`503`) without a store. The log line names these routes and hides every id and query. `serve` builds both stores on its own database (`cli.py`).

The ontology file and the tables it reaches, drawn 2026-12-06 (spec 0061). `loop.runtime_facts` is this spec's; the three projection tables came with [spec 0045](0045-ui-secret-vault-and-ontology-projection.md) and the versions with [spec 0057](0057-graph-evolution-composer-and-e2e.md). Every table is in schema `loop` (`sql/loop_schema.sql`).

```mermaid
erDiagram
    ONTOLOGY_JSON ||--|| ontology_meta : "projected as"
    ONTOLOGY_JSON ||--o{ ontology_kinds : "entity_kinds"
    ONTOLOGY_JSON ||--o{ ontology_predicates : "predicates"
    ontology_kinds }o--o{ ontology_predicates : "subject and object kinds"
    ontology_predicates ||--o{ runtime_facts : "checks each fact"
    runtime_facts |o--o| runtime_facts : "supersedes_fact_id"
    ONTOLOGY_JSON ||--o{ ontology_versions : "base_sha256"
    ontology_versions ||--o{ ontology_history : "version_id"
    ONTOLOGY_JSON {
        text format "central-hub-ontology/v2"
        text version "2.0"
        json entity_kinds
        json predicates
        json dependency_predicates
        json trust_grades
        json evidence_kinds
        json rules
    }
    ontology_meta {
        text version PK
        text sha256
        integer kind_count
        integer predicate_count
        timestamptz synced_at
    }
    ontology_kinds {
        text kind PK
        text label
        text description
        text version
    }
    ontology_predicates {
        text predicate PK
        text subject_kinds_json
        text object_kinds_json
        boolean object_scalar
        text cardinality "one or many"
        text version
    }
    runtime_facts {
        text fact_id PK
        text subject "kind and slug"
        text predicate
        text object
        text trust_grade
        text evidence_kind
        text evidence_sha256
        timestamptz valid_from
        timestamptz valid_to
        text supersedes_fact_id FK
        text source_run_id
    }
    ontology_versions {
        text version_id PK
        text version
        text base_sha256
        jsonb document_json
        text status
    }
    ontology_history {
        bigint seq PK
        text version_id FK
        text action "propose, apply or rollback"
        text snapshot_sha256
    }
```

*In words:* `schemas/ontology.json` is the source; `sync_ontology_projection` copies it whole into `ontology_meta`, `ontology_kinds` and `ontology_predicates`; `validate_fact` checks each runtime fact's subject kind and predicate against it before the append-only row is written, one fact superseding at most one other; and G-Onto's proposed documents live in `ontology_versions`, with every propose, apply and rollback in `ontology_history`.

### 3. hub-mcp (`knowledge.py`, `server.py`)

Read tools, any caller hub-mcp admits: `ontology_read`; `facts_neighbors(entity, depth=1)`, `facts_path(source, target, max_hops=6)`, `facts_blast_radius(entity, max_hops=4)` and `facts_contradictions(limit=50)` over the notebook's facts in force (`HUB_MCP_GRAPH_DB`, or `public.facts` in `HUB_MCP_GRAPH_DSN`, through graph.py's read-only reader) merged with every runtime fact (`HUB_MCP_LOOP_DB`, or `loop.runtime_facts` in `HUB_MCP_GRAPH_DSN`, through loops.py's), each answer with `sources` (what each source answered, a reason code when it did not; `no_fact_source` with neither); and `rag_search(query, top_k=5)`: with loop control on, loop-engine's `POST /workbench/rag/search` (`mode: audited`, written to its retrieval log), else a read-only full-text rank of `rag_chunks` (`mode: read_only`, `retrieval_recorded: false`). The traversal and the contradictions are graph_analyze.py restated; nothing imports loop-engine. Admin tool: `facts_assert(subject, predicate, object, trust_grade, evidence_kind, evidence_ref, evidence_sha256?, evidence_text?, supersedes_fact_id?, source_run_id?, actor?)`, one call to `POST /workbench/facts` through loop_control.py (off without `HUB_MCP_LOOP_API_URL`, `forbidden_admin_required` for a non-admin, shapes checked before any call, `actor` `hub-mcp` by default). 29 tools in all.

### 4. The web app

1. **Routes** (`src/lib/facts-control.ts`, under the workbench's rules: off `503` with no call, sign-in, admin and same-origin for a change): `GET /api/v1/workbench/ontology`, `GET /api/v1/workbench/facts` (the same filters, checked) and `POST /api/v1/workbench/facts` (the body checked against the bundled ontology's shapes; `actor` is `web:` and the signed-in person's user name, never the page's; an ontology refusal keeps loop-engine's `errors`). In `openapi/hub-api.yaml`, the contract tests and `/harness`.
2. **The reader** (`facts-pg.ts`, `facts.ts`): in the same read-only transaction, `loop.runtime_facts` when the catalogs say it is there and granted (else none, never a failure), with the same filters, merged into the notebook's rows in the readers' order before `limit`; each fact carries `source`. `/api/v1/facts/stats` adds the runtime counts (and `runtime`, their share).
3. **`/facts`**: a fourth view, **Ontology** (`?view=ontology`; also `/profile`'s default view choices): the version and where it came from (live from loop-engine, else the bundled copy), the entity kinds as cards, the predicates with `single-valued` and `dependency` badges, the trust grades with their evidence, the evidence kinds and the rules. A **Contradictions (N)** strip (amber) over the facts shown, each with its values and sources and a **Focus** that opens the subject on the graph. A **source badge** on every fact (runtime blue, notebook slate) in the table, the inspector and the cells. In the graph's inspector, for a picked entity: **Blast radius (N impacted downstream)** as hop-numbered pills and **Find path to…**, whose shortest path is listed and lit on the graph (the rest dimmed); a contradicted subject is ringed amber. `?focus=` and `?path_to=` open the graph so. **+ Assert Fact** (admins, loop control on): a drawer with the kind prefix and slug, the live ontology's predicates, the object, the trust grade with only the evidence kinds it allows, the evidence reference and text, and the runtime facts it may supersede; it posts, then reads the page again.

## Components (STD-0006)

None added. `services/web/package.json`, `package-lock.json`, `services/loop-engine/requirements.txt`, `services/mcp/requirements.txt` and both `uv.lock` files are byte for byte the same.

## Out of scope

- Writing `public.facts`: the notebook's graph stays the platform's loader's; runtime facts never leave schema `loop`.
- Vector search over HTTP: the routes take no embedding (nothing here calls a model), so a search says `no_query_embedding` and ranks by text.
- A cap on a fact's chain of supersessions, or retiring old runtime facts.
- `hub_orient`'s tool guide: its 6,000-byte budget has no room, so the new tools are found through `tools/list`.

## Acceptance criteria

### Automated

Each loop-engine test is in `services/loop-engine/tests/test_spec0041.py`, each hub-mcp test in `services/mcp/tests/test_knowledge.py` and each web test in `services/web/tests/spec0041.test.ts` unless named otherwise.

1. The schema: `test_postgres_refuses_to_change_delete_truncate_or_supersede_twice`, `test_two_writers_superseding_one_fact_at_once_get_one_winner_on_postgres`, `test_the_grants_give_facts_reader_select_and_facts_loader_append_only`; `test_loop_schema_pg.py` `test_the_schema_applies_cleanly_on_postgres_16` and `test_columns_match_the_sqlite_store`; `test_checkpoint.py` `test_sqlite_tables_match_the_postgres_schema_file`; `test_migrate_and_facts_emit.py` `test_migrate_runs_twice_on_postgres_16_and_keeps_every_row` (20 triggers); CI's `docs` job (hub-mcp's copy is the same file).
2. The ontology: `test_the_ontology_is_version_2_and_published_byte_for_byte`, `test_validate_fact_names_each_problem_by_field_and_code_never_the_value`, `test_a_commit_sha_a_long_slug_and_a_scalar_fit_and_a_trust_grade_needs_its_evidence`; hub-mcp `test_ontology_read_is_the_bundled_version_2_contract`; web `bundles ontology 2.0, loop-engine's schemas/ontology.json byte for byte (CI compares the files)`; CI's `docs` job compares the three copies.
3. The store: `test_facts_append_and_supersede_once_with_superseded_derived` (SQLite and PostgreSQL 16), `test_a_bad_assertion_is_refused_naming_the_field_and_nothing_is_written`, `test_the_pg_store_refuses_a_password_and_a_schema_without_the_table`.
4. The reasoning, one graph in all three services: `test_neighbors_path_blast_radius_and_contradictions_over_notebook_and_runtime_facts`; hub-mcp `test_the_tools_read_notebook_and_runtime_facts_as_one_graph`; web `walks the same paths, blast radius and contradictions as graph_analyze.py`.
5. Receipt facts on `DELIVERED`: `test_a_delivered_run_emits_its_three_receipt_facts_once`, `test_an_unfinished_run_emits_nothing_and_a_broken_store_never_fails_the_run`.
6. loop-engine's routes: `test_the_routes_serve_the_ontology_assert_list_and_analyze` (SQLite and PostgreSQL 16), `test_the_routes_refuse_bad_facts_queries_and_bodies_without_echoing_them`, `test_rag_ingest_and_search_record_every_search_and_refuse_a_credential`, `test_the_log_line_keeps_the_knowledge_routes_and_hides_ids_and_queries`.
7. hub-mcp: `test_one_source_alone_answers_and_says_the_other_is_off`, `test_bad_read_arguments_raise_before_any_store_is_opened`, `test_rag_search_is_read_only_without_loop_control_and_records_nothing`, `test_pg_answers_equal_sqlite_for_the_same_rows`, `test_pg_rag_search_ranks_by_full_text_and_the_reader_cannot_write`, `test_pg_without_runtime_facts_is_the_notebook_alone`, `test_facts_assert_is_off_unconfigured_and_admin_only`, `test_facts_assert_posts_the_fact_and_passes_refusals_on`, `test_facts_assert_refuses_a_bad_shape_before_any_call`, `test_rag_search_with_loop_control_on_is_loop_engines_audited_search`, `test_the_server_lists_and_calls_the_knowledge_tools`; `test_loop_control.py` and `test_orient.py` (29 tools).
8. The web routes: `are off with no call while loop control is off`, `reads the ontology and the runtime facts for any signed-in person, checked; none for the signed out`, `asserts a fact as the signed-in admin, from this site only, and never takes the actor from the page`, `passes an ontology refusal on with its field errors, and a second supersession as 409`, `checks a body and a query as loop-engine checks their shapes`; `contract/openapi.test.ts`, `contract/workbench.test.ts`; `harness.test.ts` `its copy of the API operations is what the OpenAPI file says`.
9. The merged reader: `server: without a grant on loop.runtime_facts, the notebook's facts alone, as before`, `server: with it, both sources merged in the readers' order, filtered alike, each labelled, and the counts summed`; `facts.test.ts` `G4: joins evidence and never returns a fact without its evidence row` (the `source` key).
10. `/facts`: `the page reads the live ontology and shows Assert Fact to an admin only; off, the bundled copy and no button`, `the ontology view shows every kind, predicate with its single-valued badge, grade and rule`, `shows a contradictions strip with a Focus for each, and each fact's source`, `a picked entity shows its blast radius, and a path target lights the shortest path on the graph`; `seam.test.ts`, `slate.test.ts` and `contrast.test.ts`.
11. Across the services: `scripts/e2e_loop_mcp_facts.py` check 11, knowledge graph (a delivered run's three receipt facts read as `facts_reader`; `ontology_read` equal to `GET /workbench/ontology`; `facts_assert` refused for `lab-viewers` and for an ontology violation; `facts_neighbors`, `facts_blast_radius`, `facts_path` over both sources; `facts_contradictions`, then a supersession that resolves it and a second that is `409`; `rag_search` audited and read-only), in CI's `e2e` job: `e2e: 12 checks passed`.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark and light, `/facts?view=graph&focus=host:node-b&path_to=agent:builder-core` against `serve` on PostgreSQL 16 with notebook and runtime facts: the Contradictions strip, the blast radius pills, the lit path, both source badges.
- [ ] `+ Assert Fact` opens the drawer for an admin and is absent for a viewer; a fact asserted there appears at once.
- [ ] `/facts?view=ontology` in both themes, and at 390 by 844 with nothing wider than the screen.

## Not tested

- `[not tested]` A deployed facts-db: the table, its triggers and grants arrive when `migrate` runs there; until then the web app and hub-mcp read the notebook alone.
- `[not tested]` A vector half over HTTP: no embedding is taken by the routes.

## Exit path

- **Runtime facts:** stop passing `runtime_facts` to the dispatcher and `facts_factory` to `make_server`; readers that find no table read the notebook alone. `DROP TABLE loop.runtime_facts` after `pg_dump -t loop.runtime_facts`.
- **The ontology:** one file, `schemas/ontology.json`, and its two copies; a new version is a new file with the same keys, and `validate_fact` is the only gate.
- **hub-mcp's tools** are one module (`knowledge.py`) and seven registrations; **the web's** are `facts-control.ts`, `kg.ts`, `FactsKnowledge.tsx` and two routes.

## Points to (read when)

- [Spec 0015](0015-facts-postgres-reader.md): read for the facts reader this merges into.
- [Spec 0033](0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md): read for the retrieval store the routes now reach.
- [Spec 0039](0039-multi-agent-work-coordination-and-task-board.md): read for the workbench route rules the facts routes follow.
- [loop-engine's README](../../services/loop-engine/README.md#the-knowledge-graph): read for the routes and the store.
- [hub-mcp's README](../../services/mcp/README.md#tools): read for the tools.
- [The web app reference](../reference/web-app.md#the-knowledge-graph): read for `/facts`.

## Decision log

- 2026-12-05: runtime facts live in schema `loop`, never in `public.facts`, because facts-db's notebook refresh empties `public.*`; readers merge the two, which keeps the notebook's loader the only writer of its tables.
- 2026-12-05: secret detection in facts uses the task board's credential rule (a key's prefix, `Bearer `, a private key block) and workbench.py's prefixes, not `looks_like_a_key`'s long hex and long token runs: those would refuse a commit SHA as a `version` and any long entity slug, and a fact's evidence hash is its own field.
- 2026-12-05: a fact supersedes only a runtime fact of the same subject and predicate; replacing a notebook fact is the notebook's job, and a contradiction with one stays visible until the notebook changes.
- 2026-12-05: hub-mcp's `rag_search` falls back to a read-only text rank that writes no retrieval row, and says so (`retrieval_recorded: false`), rather than writing the log through a read-only role.
- 2026-12-05: `hub_orient`'s tool guide is unchanged: its 6,000-byte budget is spent (a test keeps a typical hub untrimmed), and the tools' own descriptions reach a client through `tools/list`.
- 2026-12-05: the inspector puts the blast radius and the path finder above the picked entity's fact lists, so they show without scrolling it; found while checking the page's look at 1440 by 900.
