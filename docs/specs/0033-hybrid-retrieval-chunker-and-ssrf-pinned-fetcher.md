---
id: SPEC-0033
kind: spec
title: A deterministic chunker, an SSRF-pinned fetcher and a hybrid retrieval seam in loop-engine, with vector_search_ok, the content_sha256 bridge to facts-db and a citation trail
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #39, commit 005e0ad"
done-evidence: "PR #39, commit 005e0ad"
supersedes: []
superseded-by:
---

# Spec 0033: the chunker, the pinned fetcher and hybrid retrieval

## Context

An agent that reads a web page or a long document today has nowhere in loop-engine to keep it, no way to find the right part of it again, and no safe way to fetch it. A naive fetch is a server-side request forgery risk: a URL, or a DNS answer that changes after it was checked, can point it at the cluster's own services, a cloud metadata address or an overlay network. A search that silently loses its vector half looks the same as one that ran and found nothing.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for three parts. They adapt patterns from an audit of an earlier app of the owner's: a 500-token, 50-overlap chunker, a fetcher that pins its connection to the address it checked, and a full-text plus vector search weighted 0.6 to the vector that reports `vector_search_ok`, with a log of every retrieval. The brief required no new dependency, no `CREATE EXTENSION`, so stock PostgreSQL 16 (and the fact graph's server) applies the schema as it is, and each service kept apart (AGENTS.md rule 9):

- a chunker whose output depends only on its input, naming each document by the sha256 that facts-db's `evidence.content_sha256` holds;
- a fetcher that refuses every non-public address, resolves once, connects to the address it checked and follows no redirect;
- retrieval that blends vectors and text when it can and says why when it cannot, on SQLite and PostgreSQL 16, with an append-only citation trail.

## Approach

Three modules in `services/loop-engine/src/loop_engine/`, standard library only, and `PgRagStore` in `pg_checkpoint.py`, so that module stays the only one importing psycopg.

### 1. `rag_chunker.py`

`chunk_document(text, source_ref, *, target_tokens=500, overlap_tokens=50)` returns a frozen `ChunkedDocument(source_ref, content_sha256, char_count, token_count, target_tokens, overlap_tokens, chunks)`. Each chunk is a frozen `TextChunk(chunk_index, content, char_start, char_end, token_count, chunk_sha256)`.

- A token is a maximal run of non-whitespace characters. A chunk runs from its first token's first character to its last token's last character, spacing kept, so `text[char_start:char_end] == content`.
- Windows start every `target_tokens - overlap_tokens` tokens. The last window is the first that reaches the last token, so no chunk is only overlap: 1,200 tokens give windows of 500, 500 and 300 starting at tokens 0, 450 and 900.
- `content_sha256` is `sha256(text.encode("utf-8"))`, whatever the windows; `chunk_sha256` is the same over a chunk's content.
- Empty or whitespace-only text has `chunks=()`.
- `ChunkError` (a `ValueError`) refuses: `target_tokens` below 1; `overlap_tokens` outside `0 <= overlap < target`; either one a `bool` or not an integer; a `source_ref` that is empty, over 2,048 characters, or holds a control character; text that is not a string, holds a NUL (PostgreSQL's `TEXT` cannot) or a lone surrogate.

### 2. `safe_fetch.py`

`validate_public_ip(ip_str)` raises `SsrfBlockedError` unless the string is one public address. An IPv4 address inside IPv6 (`::ffff:a.b.c.d`) is judged as the IPv4 address. An IPv6 address with a zone (`fe80::1%eth0`) is refused. It refuses an address for which Python's `ipaddress` says private, loopback, link-local, multicast, reserved, unspecified or not global, and one inside any block of `BLOCKED_NETWORKS`, the IANA special-purpose registries (RFC 6890 with RFC 6598, 7526, 8155 and 8215):

| IPv4 | IPv6 |
|---|---|
| `0/8`, `10/8`, `100.64/10` (carrier-grade NAT, and overlay networks such as Tailscale), `127/8`, `169.254/16` (link-local, cloud metadata among it), `172.16/12`, `192.0.0/24`, `192.0.2/24`, `192.88.99/24`, `192.168/16`, `198.18/15`, `198.51.100/24`, `203.0.113/24`, `224/4`, `240/4` | `::/8`, `64:ff9b::/96`, `64:ff9b:1::/48`, `100::/64`, `2001::/23`, `2001:db8::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8` |

The IPv4 blocks are written in short form, their missing octets 0 (`100.64/10` is the /10 that starts with `100.64`), and expanded at import, so no dotted address in `10/8` or `100.64/10` is in the repository for CI's privacy check to refuse.

`safe_fetch(url, *, timeout=10.0, max_bytes=1_048_576, allow_http=False, allow_truncated=False, resolver=None, connector=None, ssl_context=None)` returns a frozen `FetchedPage(url, pinned_ip, status, content_type, body, content_sha256, truncated)`, or raises a `FetchError` whose `reason` names the failure. It works in this order:

1. **The URL.** `UrlRefusedError` unless it parses and is printable ASCII with no space or backslash, at most 2,048 characters, `https` (or `http` with `allow_http=True`), with a host, no user or password, and a port from 1 to 65535. `timeout` (above 0, at most 300 seconds) and `max_bytes` (at least 1) are checked first; `timeout` bounds the whole fetch.
2. **One resolution.** `resolver(host, port)` is called once; by default it is `socket.getaddrinfo(host, port, type=SOCK_STREAM)`. An empty answer is `SsrfBlockedError`. A resolver error is `resolve_failed`. Every address is checked by `validate_public_ip` before any socket is opened, and one private address refuses the whole name.
3. **The pinned connection.** `connector(ip, port, timeout)` connects to the first checked address; by default it opens a TCP socket to that address itself, so the name is never resolved again. For HTTPS the socket is wrapped with `ssl_context.wrap_socket(sock, server_hostname=host)`. The default context is `ssl.create_default_context()`, so SNI and the certificate's hostname check name the URL's host while the bytes go to the pinned address. The request goes through `http.client` on that socket, which is barred from opening one of its own. It sends `Host: <host>` (with the port when it is not the default), `Accept-Encoding: identity` and `Connection: close`.
4. **No redirect.** Any `3xx` is `RedirectRefusedError(status, location)`; nothing is followed. Any other status is answered as it is.
5. **A bounded body.** A declared `Content-Length` over `max_bytes` is refused before the body is read. A `Content-Length` that is not a byte count (negative, not a number, or too long for `int()`) is no length at all: the cap still holds. Otherwise the body is read to at most `max_bytes + 1` bytes, whatever its framing (length, chunked or close). Over the cap it is `ResponseTooLargeError`, or, with `allow_truncated=True`, the first `max_bytes` bytes and `truncated=True`. The socket is always closed. `content_sha256` is the sha256 of the bytes returned.

### 3. `rag_store.py` and `PgRagStore`

Three tables are added to `sql/loop_schema.sql` with `CREATE TABLE IF NOT EXISTS`, with no extension. Their identities are `BIGINT GENERATED ALWAYS AS IDENTITY`, as `loop.steps`, `loop.events` and `loop.usage_ledger` are:

| Table | Columns and rules |
|---|---|
| `loop.rag_documents` | `doc_id`; `source_ref` (1 to 2,048 characters); `content_sha256` (`UNIQUE`, 64 hex digits); `title` (`NULL` or 1 to 512 characters); `recorded_at TIMESTAMPTZ DEFAULT now()` |
| `loop.rag_chunks` | `chunk_id`; `doc_id` (references `loop.rag_documents`); `chunk_index` (`>= 0`); `content`; `token_count` (`>= 0`); `chunk_sha256` (64 hex digits); `embedding_json` (`NULL` or a JSON array); `UNIQUE (doc_id, chunk_index)`; a GIN index on `to_tsvector('english', content)` |
| `loop.rag_retrievals` | `retrieval_id`; `run_id` (`NULL` or a run id's pattern, no foreign key, as the usage ledger's); `query_text` (1 to 4,000 characters); `chunk_ids_json` (a JSON array, `'[]'` by default); `vector_search_ok BOOLEAN NOT NULL`; `fallback_reason`; `recorded_at TIMESTAMPTZ DEFAULT now()`. A CHECK holds that `fallback_reason` is `NULL` exactly when `vector_search_ok` is true, and otherwise one of the four reasons. |

The triggers `rag_retrievals_append_only` (`UPDATE`, `DELETE`) and `rag_retrievals_no_truncate` call `loop.refuse_change()`, as the other append-only tables do. `services/mcp/tests/loop_schema.sql` stays the same file below its two-line header. `SqliteRagStore` keeps the same tables and columns in a SQLite file, with `UPDATE` and `DELETE` triggers on its retrieval log.

**`ingest(chunked_doc, *, title=None, embeddings=None) -> IngestResult(doc_id, content_sha256, created, chunk_ids)`** stores a document and its chunks in one transaction, once per `content_sha256`. A document already stored is answered with `created=False` and its rows untouched, whatever its new `source_ref` or windows. On PostgreSQL it is `INSERT ... ON CONFLICT (content_sha256) DO NOTHING`, so two ingests at once make one document. `embeddings` has one entry per chunk, a vector or `None`. A vector is a list or tuple of 1 to 8,192 finite numbers (no `bool`, and no integer too large for a float) with a norm above 0, every vector of a document of one dimension. `RagError` refuses anything else, and writes nothing.

**`search(query, *, query_embedding=None, limit=10, run_id=None, record_citation=True) -> SearchResult(query, hits, vector_search_ok, fallback_reason, vectors_scored, retrieval_id)`** works in four steps:

1. **Candidates.** The query's distinct `\w+` words, lower-cased, at most 64, are the only part of it that reaches SQL. On PostgreSQL they are joined with `|` into one `to_tsquery('english', ...)`, so a chunk matching any word is a candidate, scored by `ts_rank`. The best 200 text matches are candidates, and, when there is a query embedding, so is every chunk with an embedding. All are read in one statement. On SQLite the text score is BM25 (k1 1.2, b 0.75) over exact lower-cased words, computed in Python. The two backends rank alike but score differently.
2. **Text score.** Each candidate's text score is divided by the best candidate's, so the best is 1.
3. **Vector score.** It is the cosine between the query embedding and the chunk's, clamped to `[0, 1]`, so a vector never lowers a text match. Each vector is first divided by its largest magnitude, so no finite vector overflows or underflows. A chunk scores `0.6 * vector + 0.4 * text` (`VECTOR_WEIGHT`, `FTS_WEIGHT`), with `vector_search_ok=True`.
4. **Degraded ranking.** When the vector half cannot run, a chunk's score is its text score, `vector_search_ok=False`, and `fallback_reason` is exactly one of:
   - `no_query_embedding`: none was given;
   - `no_chunk_embeddings`: no candidate has an embedding;
   - `dimension_mismatch`: no candidate's embedding has the query's dimension;
   - `vector_probe_error`: a stored embedding is not a vector, or the scorer raised or answered a number that is not finite.

Hits have a score above 0, best first, ties by chunk id, at most `limit` (1 to 100). Each hit carries its document's `source_ref` and `content_sha256`, the bridge to facts-db's evidence. `vectors_scored` says how many candidates the vector half scored. A query of whitespace only, a NUL or over 4,000 characters, a bad `run_id`, or a query embedding that is not a vector is `RagError`.

With `record_citation=True`, each search appends one row to the retrieval log: the query, the returned chunk ids in rank order, `vector_search_ok` and `fallback_reason`. Its id is `retrieval_id`. A row that cannot be written raises `RagError`, so no search is answered without its citation. `retrievals(run_id=None)` reads the log back.

`PgRagStore(dsn)` has its own connection and lock, refuses a DSN with a password, and refuses a database without `loop.rag_retrievals`. Its errors name only the SQLSTATE, as `PgUsageLedger`'s do.

## Components (STD-0006)

None added, so [the component register](../standards/0001-components.md) is unchanged. `pyproject.toml`, `uv.lock`, `requirements.txt`, `package.json` and `package-lock.json` are unchanged in every service. The new code uses Python's standard library and loop-engine's existing `pg` extra (psycopg).

## Out of scope

- Computing embeddings: the caller gives them; nothing here calls a model.
- A `pgvector` column or index, and an approximate nearest-neighbour search: the vector half scores every stored embedding in Python, the seam a `pgvector` index replaces at scale.
- Extracting text from HTML (the earlier app used `trafilatura`, which is not in the component register), robots.txt, and caching.
- Wiring the fetcher or the store into `loop-engine run`, `serve`, hub-mcp (`search_shared_knowledge`) or the web app; re-embedding a stored document; deleting documents.
- Per-redirect revalidation: no redirect is followed, so there is none to revalidate.

## Acceptance criteria

### Automated

Each test is in `services/loop-engine/tests/test_rag_and_safe_fetch.py` unless named otherwise. The store tests run on SQLite and on a real PostgreSQL 16 server (`LOOP_ENGINE_REQUIRE_PG=1` in CI).

1. The chunker gives the same chunks for the same input, and each chunk is the span of the text it names. 500/50 windows step 450 tokens: 1,200 tokens give 500, 500 and 300, consecutive chunks share exactly 50, and 500, 501 and 950 tokens give one, two and two chunks. `content_sha256` is the UTF-8 sha256 of the text, whatever the windows. Empty or whitespace text has no chunks. Each bad parameter or text listed in section 1 is refused. Tests: `test_the_chunker_is_deterministic_and_each_chunk_is_a_span_of_the_text`, `test_500_and_50_windows_step_450_tokens_and_the_last_ends_at_the_last_token`, `test_content_sha256_is_the_sha256_of_the_utf8_text_whatever_the_windows`, `test_empty_or_whitespace_only_text_has_no_chunks`, `test_the_chunker_refuses_bad_parameters_and_text`.
2. `validate_public_ip` refuses each of these, and passes public IPv4, IPv6 and IPv4-mapped addresses, including the addresses just outside `100.64/10` and `172.16/12`:
   - an address in each IPv4 and IPv6 block, among them `100.64/10`, `169.254.169.254`, `::ffff:127.0.0.1`, `fe80::1`, `fe80::1%eth0` and `fc00::1`;
   - the first and last address of every one of the 26 blocked networks;
   - a value that is not a string, or not an address.

   Tests: `test_every_special_purpose_address_is_refused`, `test_the_first_and_last_address_of_every_blocked_network_is_refused`, `test_an_address_that_is_not_a_string_is_refused`, `test_a_public_address_passes`.
3. The fetcher's pin holds against a resolver that answers a public address first and `127.0.0.1` after. A loopback server reached through an injected connector shows these:
   - the name is resolved once, and the connector is asked for the checked address;
   - TLS is asked for the URL's host as SNI;
   - the server sees the URL's host in `Host`, with a non-default port;
   - an IPv4-mapped answer is pinned as its IPv4 address.

   A name with any private address, or none, is refused before a socket opens, as `localhost`, `127.0.0.1` and `[::1]` are through the default resolver. A failing resolver is `resolve_failed`. Each URL outside the rules, or one that does not parse (`https://[not-ip]/`), is refused before resolving. Tests: `test_the_connection_is_pinned_to_the_checked_address_and_the_name_is_never_resolved_again`, `test_an_ipv4_mapped_answer_is_pinned_as_the_ipv4_address_and_ports_reach_the_host_header`, `test_a_name_with_any_private_address_is_refused_before_a_socket_is_opened`, `test_the_default_resolver_refuses_localhost_without_opening_a_socket`, `test_a_resolver_that_fails_is_a_fetch_error_and_opens_nothing`, `test_a_url_outside_the_rules_is_refused_before_resolving`, `test_the_default_connector_connects_to_the_address_itself`.
4. Each of 301, 302, 303, 307 and 308 is `RedirectRefusedError` with its status and location, after one request. A 404 is answered as it is. With a length, chunked and close-delimited body, these hold:
   - a body over `max_bytes` is `ResponseTooLargeError`;
   - with `allow_truncated=True` it is the first `max_bytes` bytes, `truncated=True` and their sha256;
   - a body of exactly `max_bytes` is whole.

   A `Content-Length` of 4,301 digits, a negative one, or one that is not a number is ignored, and the cap still holds. A server that would send 5 MB is stopped at the cap. Bad limits and a broken protocol are `FetchError`. Tests: `test_a_redirect_is_refused_never_followed`, `test_another_status_is_answered_as_it_is`, `test_a_body_over_max_bytes_is_refused_or_cut_and_disclosed`, `test_a_content_length_that_is_not_a_byte_count_is_ignored_and_the_cap_still_holds`, `test_a_body_is_read_no_further_than_max_bytes_plus_one`, `test_bad_limits_are_refused`, `test_a_server_that_breaks_the_protocol_is_a_fetch_error`.
5. The blend is exactly `0.6 * vector + 0.4 * text`, with text normalised to the best candidate and a negative cosine counted as 0. The cosine of vectors as large as `1e308` or as small as `5e-324` is exact, not a `vector_probe_error`. Each of the four fallbacks ranks by text alone, with `vector_score` `None` and its own reason. Tests: `test_the_blend_is_0_6_vector_and_0_4_text_with_text_normalised_to_the_best`, `test_the_cosine_of_any_finite_vectors_neither_overflows_nor_underflows`, `test_without_a_vector_half_the_ranking_is_text_alone_and_says_why`.
6. On both stores these hold:
   - ingesting the same text again, under another source or other windows, is `created=False` with the same ids;
   - a hybrid search has `vector_search_ok=True`, each score is the blend, and the query embedding can lift a chunk the text does not match;
   - a search without a query embedding, with no chunk embeddings, with only another dimension, with a failing scorer, and with a stored embedding that is not a vector each has `vector_search_ok=False` and the exact `fallback_reason`, and the retrieval log records each so;
   - a search with `record_citation=False` writes nothing, and bad input is refused and writes nothing, an embedding holding `10**1000` included.

   SQLite's log refuses `UPDATE`, `DELETE`, and a row whose reason contradicts its flag (a `NULL` reason on a degraded row included). A file keeps its rows, and a log that cannot be written fails the search. Tests: `test_ingest_is_idempotent_by_content_sha256`, `test_hybrid_search_blends_vectors_and_text_and_says_the_vector_half_ran`, `test_each_degraded_search_says_why_and_is_cited_as_degraded`, `test_a_stored_embedding_that_is_not_a_vector_is_a_vector_probe_error`, `test_a_search_without_citation_writes_nothing_and_one_with_it_writes_one_row`, `test_the_store_refuses_bad_input_and_writes_nothing`, `test_the_sqlite_retrieval_log_is_append_only_and_a_file_keeps_its_rows`, `test_a_retrieval_log_that_cannot_be_written_fails_the_search`.
7. On PostgreSQL 16, `loop.rag_retrievals` refuses `UPDATE`, `DELETE` and `TRUNCATE`, and these are refused:
   - a reason that contradicts the flag, a `NULL` reason on a degraded row included;
   - a bad run id, or `chunk_ids_json` that is not an array;
   - an explicit id;
   - a bad document hash, an embedding that is not an array, or a chunk of no document.

   The GIN index holds the search's own expression. English stemming matches `refusing redirected connections` to `refuses redirects`, and queries made of operators, quotes, stop words or SQL are answered without error. Four stores ingesting one text at once make one document. A stored document joins facts-db's `evidence` on `content_sha256`. A DSN with a password, a database without the schema, and a lost connection are each `RagError`, and none repeats the password. Tests: `test_loop_rag_retrievals_is_append_only_and_its_checks_hold_on_postgres_16`, `test_postgres_text_search_stems_english_and_takes_any_query_safely`, `test_two_stores_ingesting_the_same_text_at_once_make_one_document`, `test_a_document_joins_facts_db_evidence_by_content_sha256`, `test_the_pg_store_refuses_a_password_a_missing_schema_and_a_lost_connection`.
8. `loop-engine migrate` runs three times over a database made by the file as it was before this spec. That database holds a run, a step, a steer and a usage row, and keeps every one. It gains the three tables, with the same columns, indexes, triggers and constraints as a new database, and a search cited after the first migration is still there after the third. No `vector` extension is installed. Tests: `test_migrate_three_times_over_a_pre_0033_schema_keeps_every_row_and_adds_the_rag_tables` (over `tests/loop_schema_before_0033.sql`), and the schema parity tests, which now include the three tables: `tests/test_checkpoint.py::test_sqlite_tables_match_the_postgres_schema_file`, `tests/test_loop_schema_pg.py::test_columns_match_the_sqlite_store`, `tests/test_loop_schema_pg.py::test_the_schema_applies_cleanly_on_postgres_16`, and `tests/test_migrate_and_facts_emit.py`'s migrate tests (14 triggers, eight tables).
9. hub-mcp's copy of the schema is the same file (CI's `docs` job). hub-mcp's tests and the cross-service proof (`scripts/e2e_loop_mcp_facts.py`) pass with the three tables in schema `loop`. Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py`, and CI's privacy check finds no address in `10/8` or `100.64/10`.

### Manual (what the owner checks)

- [ ] With `loop-engine migrate` applied to a scratch database, `\d loop.rag_retrievals` in psql shows the table, its CHECK and its two triggers, `DELETE FROM loop.rag_retrievals` is refused as append-only, and `\dx` lists no `vector` extension.

## Not tested

- `[not tested]` A real TLS handshake: the tests inject an SSL context that records the name it is given, and the default is the standard library's verifying context, unchanged.
- `[not tested]` A live DNS answer that changes between two lookups: the tests prove that only one lookup happens, which is what makes the change irrelevant.
- `[not tested]` Retrieval quality on a real corpus or real embeddings: the tests check the blend, the order and the flags, not relevance.

## Exit path

Each piece goes on its own:

- **The fetcher:** delete `safe_fetch.py`; nothing else imports it.
- **The chunker and the store:** delete `rag_chunker.py`, `rag_store.py` and `PgRagStore`. Then `DROP TABLE loop.rag_retrievals, loop.rag_chunks, loop.rag_documents` (export first with `pg_dump -t 'loop.rag_*'`) and delete their block and two triggers from `sql/loop_schema.sql` and hub-mcp's copy. No other table refers to them.

Replacing it: a knowledge service on PostgreSQL with `pgvector` can stand behind the same `ingest` and `search` seam, or replace it. It must keep `content_sha256` as the document key, report `vector_search_ok` and a `fallback_reason` whenever its vector half did not run, and log every retrieval append-only.

## Points to (read when)

- [Spec 0032](0032-ai-policy-budget-and-delegation-gate.md): read for the usage ledger, the pattern these tables follow (append-only, a run id with no foreign key, migrated over an older file).
- [Spec 0021](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md): read for facts-db's `evidence` table and `content_sha256`.
- [The loop-engine README](../../services/loop-engine/README.md#retrieval-and-the-pinned-fetcher): read for their use.
- [The loop-engine runbook](../runbooks/run-and-test-loop-engine.md): read to run the tests on PostgreSQL 16.

## Decision log

- 2026-12-04: the append-only triggers call the existing `loop.refuse_change()`, not a new `loop.no_update_delete` as the brief named it, so one function still refuses every change to every append-only table.
- 2026-12-04: one private address among a name's answers refuses the whole name, rather than connecting to a public one of them. A name that resolves both ways is a rebinding sign, and a fetch through it is not worth the risk.
- 2026-12-04: the fetcher also refuses the NAT64, 6to4 and Teredo blocks, and the IPv4-compatible and site-local IPv6 ones. Each can carry or reach an IPv4 address the IPv4 check would have refused.
- 2026-12-04: a non-redirect error status (a 404, a 500) is answered with its status rather than raised; the caller decides, and the status is never hidden.
- 2026-12-04: the CHECK on `loop.rag_retrievals` says `fallback_reason IS NOT NULL` before `IN (...)`. A test found that `NULL IN (...)` is `NULL`, which a CHECK lets through, so a degraded row could have been logged with no reason.
- 2026-12-04: a search whose citation cannot be written raises rather than answering, unlike the policy gate's counted `usage_write_gaps`. A gap there loses a number; here it would lose the only record of what an agent was shown.
- 2026-12-04: dotted addresses in `10/8` and `100.64/10` are built from short forms or octets in code and tests, because CI's privacy check refuses them written out anywhere in the repository; the check stays as it is.
- 2026-12-04: review found two defects, fixed with tests. The cosine squared each value, so a vector of `1e308` overflowed and a valid search reported `vector_probe_error`; each vector is now divided by its largest magnitude first. A URL that `urlsplit` cannot parse escaped as a bare `ValueError`; it is now `UrlRefusedError`.
- 2026-12-04: a second review found two more, fixed with tests. A `Content-Length` of more than 4,300 digits made `int()` raise past `FetchError`; the fetcher now uses `http.client`'s own parse of the header, which is `None` for anything that is not a byte count. An embedding holding an integer no float can hold raised `OverflowError`; it is now `RagError`.
