"""Offline unit tests for Hybrid Dense Embeddings, Safe Hard-Anchor OOV Gate, reembed_missing,
/workbench/rag/search vector_score exposure, and Optional System-1 Pre-Triage Client + PolicyGate hooks."""

from __future__ import annotations

import json
import socket
import threading
from typing import Any

import pytest

from loop_engine.api import make_server
from loop_engine.checkpoint import CheckpointStore
from loop_engine.embeddings import (
    HUB_DEFAULT_MODEL,
    HUB_DEFAULT_TIMEOUT,
    EmbeddingError,
    HashingEmbeddingProducer,
    HttpEmbeddingProducer,
    _direct_env_transport,
    normalize_embeddings_url,
    producer_from_env,
    read_api_key_file,
)
from loop_engine.policy_gate import (
    ALLOWED,
    DENY_REASONS,
    GatedProvider,
    PolicyDeniedError,
    PolicyError,
    PolicyGate,
    PolicySpec,
    SqliteUsageLedger,
)
from loop_engine.providers import NodeRequest, StubExecutor
from loop_engine.rag_chunker import chunk_document
from loop_engine.rag_store import (
    MIN_VECTOR_RESCUE_COSINE,
    RagError,
    SqliteRagStore,
    _passes_hard_anchor_gate,
    _passes_soft_idf_gate,
)
from loop_engine.system1 import (
    DEFAULT_SYSTEM1_TIMEOUT,
    System1Classification,
    System1Client,
    System1Config,
    System1Entity,
    System1Error,
    System1Response,
    system1_from_env,
    system1_policy_mode_from_env,
)
from loop_engine.workbench_chat import ProviderAnswer, ProviderCall


# --- Loopback HTTP helper (strictly 127.0.0.1, never leaves loopback) --------------------------------------------------


class _OneShotLoopbackServer:
    """Minimal loopback HTTP server that replies with a scripted status + body and records requests."""

    def __init__(self, status_line: str, body: bytes, extra_headers: str = "") -> None:
        self.response = (
            f"HTTP/1.1 {status_line}\r\n"
            f"Content-Type: application/json\r\n"
            f"Content-Length: {len(body)}\r\n"
            f"Connection: close\r\n"
            f"{extra_headers}"
            f"\r\n"
        ).encode("ascii") + body
        self.requests: list[str] = []
        self.sock = socket.socket()
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.sock.settimeout(0.05)
        self.stop = threading.Event()
        self.port = self.sock.getsockname()[1]
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self) -> None:
        while not self.stop.is_set():
            try:
                conn, _ = self.sock.accept()
            except TimeoutError:
                continue
            except OSError:
                return
            with conn:
                conn.settimeout(5)
                data = b""
                while b"\r\n\r\n" not in data:
                    piece = conn.recv(4096)
                    if not piece:
                        break
                    data += piece
                self.requests.append(data.decode("latin-1"))
                try:
                    conn.sendall(self.response)
                except OSError:
                    pass

    def close(self) -> None:
        self.stop.set()
        self.thread.join(5)
        self.sock.close()


# --- Slice A1: HUB_EMBEDDINGS_* URL normalization, secret file loader, and direct env transport ------------------------


def test_embeddings_url_normalization_avoids_double_suffix_and_rejects_bad_urls():
    assert normalize_embeddings_url("https://embeddings.example/v1") == "https://embeddings.example/v1/embeddings"
    assert normalize_embeddings_url("https://embeddings.example/v1/") == "https://embeddings.example/v1/embeddings"
    assert (
        normalize_embeddings_url("https://embeddings.example/v1/embeddings")
        == "https://embeddings.example/v1/embeddings"
    )
    assert (
        normalize_embeddings_url("https://embeddings.example/v1/embeddings/")
        == "https://embeddings.example/v1/embeddings"
    )
    assert normalize_embeddings_url("http://127.0.0.1:8080/v1") == "http://127.0.0.1:8080/v1/embeddings"
    assert (
        normalize_embeddings_url("http://127.0.0.1:8080/v1/embeddings")
        == "http://127.0.0.1:8080/v1/embeddings"
    )

    for bad in (
        "",
        "ftp://embeddings.example/v1",
        "https://embeddings.example/v1?x=1",
        "https://embeddings.example/v1#frag",
        "https://user:pass@embeddings.example/v1",
        "https://embeddings.example/v1\nX: y",
    ):
        with pytest.raises(ValueError):
            normalize_embeddings_url(bad)


def test_api_key_file_secure_load_and_zero_key_leakage(tmp_path):
    secret = "emb-secret-key-9876543210"
    good = tmp_path / "key.txt"
    good.write_text(f"  {secret}\r\n", encoding="utf-8")
    assert read_api_key_file(str(good)) == secret

    # Reject > 4 KiB
    too_big = tmp_path / "big.txt"
    too_big.write_bytes(b"a" * 4097)
    with pytest.raises(ValueError) as exc_big:
        read_api_key_file(str(too_big))
    assert "aaaa" not in str(exc_big.value)

    # Reject multi-line, control chars, NUL, spaces, empty, invalid UTF-8, missing file
    bad_cases = {
        "multiline.txt": f"{secret}\nsecond-line\n".encode("utf-8"),
        "nul.txt": f"{secret}\x00tail".encode("utf-8"),
        "bell.txt": f"{secret}\x07tail".encode("utf-8"),
        "tab.txt": f"{secret}\ttail".encode("utf-8"),
        "space.txt": f"{secret} tail".encode("utf-8"),
        "empty.txt": b"   \n",
        "short.txt": b"tiny\n",
        "badutf8.txt": b"\xff\xfe\xfd" + secret.encode("utf-8"),
    }
    for name, raw in bad_cases.items():
        p = tmp_path / name
        p.write_bytes(raw)
        with pytest.raises(ValueError) as caught:
            read_api_key_file(str(p))
        assert secret not in str(caught.value), name

    with pytest.raises(ValueError) as missing:
        read_api_key_file(str(tmp_path / "does-not-exist.txt"))
    assert "does-not-exist" not in str(missing.value)


def test_producer_from_env_hub_vars_defaults_timeout_clamping_and_no_leakage(tmp_path):
    secret = "hub-emb-secret-11223344"
    key_file = tmp_path / "emb.key"
    key_file.write_text(f"{secret}\n", encoding="utf-8")

    seen: list[ProviderCall] = []

    def stub_transport(call: ProviderCall) -> ProviderAnswer:
        seen.append(call)
        body = json.loads(call.body)
        return ProviderAnswer(
            200,
            json.dumps({"data": [{"index": i, "embedding": [1.0, 0.0]} for i in range(len(body["input"]))]}).encode(),
        )

    prod = producer_from_env(
        {
            "HUB_EMBEDDINGS_URL": "https://embeddings.example/v1/embeddings",
            "HUB_EMBEDDINGS_API_KEY_FILE": str(key_file),
            "HUB_EMBEDDINGS_TIMEOUT": "0.01",  # clamped to 0.2
        },
        transport=stub_transport,
    )
    assert isinstance(prod, HttpEmbeddingProducer)
    assert prod.name == f"openai-compatible:{HUB_DEFAULT_MODEL}"
    assert secret not in repr(prod)
    assert "embeddings.example" not in repr(prod)
    assert prod.embed(["hello"]) == [(1.0, 0.0)]
    assert seen[0].url == "https://embeddings.example/v1/embeddings"
    assert seen[0].headers["Authorization"] == f"Bearer {secret}"
    assert seen[0].timeout == pytest.approx(0.2)

    # Upper timeout clamp + HUB_EMBEDDINGS_API_KEY fallback + custom model
    prod2 = producer_from_env(
        {
            "HUB_EMBEDDINGS_URL": "https://embeddings.example/v1",
            "HUB_EMBEDDINGS_API_KEY": secret,
            "HUB_EMBEDDINGS_MODEL": "custom-embed-v2",
            "HUB_EMBEDDINGS_TIMEOUT": "999",
        },
        transport=stub_transport,
    )
    assert isinstance(prod2, HttpEmbeddingProducer)
    assert prod2.name == "openai-compatible:custom-embed-v2"
    prod2.embed(["world"])
    assert seen[1].url == "https://embeddings.example/v1/embeddings"
    assert seen[1].timeout == pytest.approx(60.0)

    # Default timeout when HUB_EMBEDDINGS_TIMEOUT omitted, and no auth header when key omitted
    prod3 = producer_from_env({"HUB_EMBEDDINGS_URL": "https://embeddings.example/v1"}, transport=stub_transport)
    assert isinstance(prod3, HttpEmbeddingProducer)
    prod3.embed(["no-key"])
    assert "Authorization" not in seen[2].headers
    assert seen[2].timeout == pytest.approx(HUB_DEFAULT_TIMEOUT)

    # Error message from failing transport NEVER leaks the API key
    def leaking_transport(call: ProviderCall) -> ProviderAnswer:
        raise RuntimeError(f"failed with header {call.headers['Authorization']}")

    prod_err = producer_from_env(
        {"HUB_EMBEDDINGS_URL": "https://embeddings.example/v1", "HUB_EMBEDDINGS_API_KEY": secret},
        transport=leaking_transport,
    )
    with pytest.raises(EmbeddingError) as caught:
        prod_err.embed(["x"])
    assert secret not in str(caught.value)
    assert "RuntimeError" in str(caught.value)

    # Backward compatibility with LOOP_ENGINE_EMBEDDINGS_*
    legacy = producer_from_env(
        {"LOOP_ENGINE_EMBEDDINGS_URL": "https://embeddings.example/v1", "LOOP_ENGINE_EMBEDDINGS_KEY": secret},
        transport=stub_transport,
    )
    assert isinstance(legacy, HttpEmbeddingProducer)
    assert legacy.name == "openai-compatible:text-embedding-3-small"
    assert isinstance(producer_from_env({"LOOP_ENGINE_EMBEDDINGS": "hashing"}), HashingEmbeddingProducer)
    assert producer_from_env({}) is None


def test_direct_env_transport_loopback_ok_and_refuses_redirects():
    ok_body = json.dumps({"data": [{"index": 0, "embedding": [0.6, 0.8]}]}).encode("utf-8")
    srv = _OneShotLoopbackServer("200 OK", ok_body)
    try:
        prod = producer_from_env(
            {
                "HUB_EMBEDDINGS_URL": f"http://127.0.0.1:{srv.port}/v1",
                "HUB_EMBEDDINGS_API_KEY": "loopback-key-1234",
            }
        )
        assert isinstance(prod, HttpEmbeddingProducer)
        assert prod.embed(["ping"]) == [(0.6, 0.8)]
        assert "POST /v1/embeddings HTTP/1.1" in srv.requests[0]
        assert "Authorization: Bearer loopback-key-1234" in srv.requests[0]
    finally:
        srv.close()

    redir = _OneShotLoopbackServer("302 Found", b"", extra_headers="Location: http://127.0.0.1:1/elsewhere\r\n")
    try:
        prod_r = producer_from_env({"HUB_EMBEDDINGS_URL": f"http://127.0.0.1:{redir.port}/v1"})
        with pytest.raises(EmbeddingError, match="RedirectRefusedError"):
            prod_r.embed(["ping"])
    finally:
        redir.close()


# --- Slice A2: Safe Hard-Anchor OOV Gate vs Soft-IDF Dense Vector Rescue -----------------------------------------------


class _FixedMapEmbedder:
    """Offline mock dense embedder returning explicit vectors by substring match."""

    name = "mock-dense:qwen3-embedding-0.6b"

    def __init__(self, table: list[tuple[str, tuple[float, ...]]], default: tuple[float, ...]) -> None:
        self._table = table
        self._default = default
        self.calls: list[list[str]] = []

    def embed(self, texts: list[str]) -> list[tuple[float, ...]]:
        self.calls.append(list(texts))
        out: list[tuple[float, ...]] = []
        for t in texts:
            low = t.lower()
            matched = self._default
            for needle, vec in self._table:
                if needle in low:
                    matched = vec
                    break
            out.append(matched)
        return out


def _seed_hybrid_corpus(store: SqliteRagStore) -> None:
    docs = [
        (
            "central-hub:docs/decisions/0006-in-place-adr-updates.md",
            "id: D-0006\nUpdate canonical ADRs in place while greenfield instead of creating amendment chains.",
        ),
        (
            "central-hub:docs/decisions/0046-vps-compose-caddy.md",
            "id: D-0046\nRun OmniRoute, OpenClaw, Hermes Agent and Paperclip on the VPS behind Caddy.",
        ),
        (
            "central-hub:docs/decisions/0070-append-only-facts.md",
            "id: D-0070\nCentral Hub stores bi-temporal runtime facts in the fact graph on PostgreSQL 16.",
        ),
        (
            "central-hub:docs/standards/0006-free-and-open-source-components.md",
            "id: STD-0006\nUse only strict FOSS components with an explicit exit path and no open-core paywalls.",
        ),
    ]
    for ref, body in docs:
        store.ingest(chunk_document(body, ref), title=ref)


def test_hard_anchor_oov_gate_still_blocks_u02_even_when_mock_dense_cosine_is_0_90():
    # Craft vectors so cosine(query_vec, doc_vec) == 0.90 exactly:
    # (1.0, 0.0) . (0.9, sqrt(1 - 0.81)) = 0.90
    doc_vec = (0.9, (1.0 - 0.81) ** 0.5)
    query_vec = (1.0, 0.0)
    embedder = _FixedMapEmbedder(
        table=[
            ("amazon redshift", query_vec),
            ("d-9999", query_vec),
            ("spec 9999", query_vec),
            ("snowflake", query_vec),
            ("quantum_flux_capacitor", query_vec),
            ("clickhouse", query_vec),
        ],
        default=doc_vec,
    )
    with SqliteRagStore(embedder=embedder) as store:
        _seed_hybrid_corpus(store)
        adversarial_queries = [
            # Benchmark U02: Amazon Redshift Spectrum + real domain words (Central Hub, fact-graph)
            "How does Central Hub schedule Amazon Redshift Spectrum vacuum and sort-key maintenance for fact-graph analytics?",
            # Missing canonical IDs
            "What did D-9999 decide about Central Hub?",
            "What does Spec 9999 specify for PostgreSQL 16?",
            # Unseen mid-sentence proper noun / snake_case / CamelCase
            "What is Central Hub's Snowflake warehouse sizing on c1?",
            "How does Central Hub configure quantum_flux_capacitor on PostgreSQL 16?",
            "How does Central Hub tune ClickHouse shards?",
        ]
        for q in adversarial_queries:
            res = store.search(q, limit=5, record_citation=False)
            assert res.vector_search_ok is True
            assert res.vectors_scored == 4
            assert res.hits == (), f"HARD ABSTAIN failed under cosine=0.90 for {q!r}: {res.hits}"


def test_soft_idf_dense_vector_rescue_returns_q11_paraphrase_above_threshold_and_abstains_below():
    # Q11 natural-language paraphrase: zero unseen hard anchors, low lexical overlap with D-0006.
    q11 = "append a superseding chain or revise the original record"
    d0006_vec = (0.85, (1.0 - 0.85**2) ** 0.5)  # cosine with (1, 0) == 0.85 >= 0.45
    distractor_vec = (0.20, (1.0 - 0.20**2) ** 0.5)  # cosine with (1, 0) == 0.20 < 0.45
    query_vec = (1.0, 0.0)

    # 1. Lexical-only mode MUST still abstain on Q11 (no embeddings -> soft IDF gate blocks).
    with SqliteRagStore() as lexical_store:
        _seed_hybrid_corpus(lexical_store)
        lex_res = lexical_store.search(q11, limit=5, record_citation=False)
        assert lex_res.vector_search_ok is False
        assert lex_res.fallback_reason == "no_query_embedding"
        assert lex_res.hits == ()

    # 2. Hybrid dense mode with cosine >= MIN_VECTOR_RESCUE_COSINE rescues D-0006 and filters distractors.
    embedder = _FixedMapEmbedder(
        table=[
            ("append a superseding chain", query_vec),
            ("update canonical adrs in place", d0006_vec),
        ],
        default=distractor_vec,
    )
    with SqliteRagStore(embedder=embedder) as dense_store:
        _seed_hybrid_corpus(dense_store)
        res = dense_store.search(q11, limit=5, record_citation=False)
        assert res.vector_search_ok is True
        assert res.query_embedded is True
        assert len(res.hits) == 1
        assert res.hits[0].source_ref == "central-hub:docs/decisions/0006-in-place-adr-updates.md"
        assert res.hits[0].fts_score == 0.0
        assert res.hits[0].vector_score == pytest.approx(0.85)
        assert res.hits[0].vector_score >= MIN_VECTOR_RESCUE_COSINE

        # 3. When all candidate cosines are below MIN_VECTOR_RESCUE_COSINE (0.45), even Q11 abstains.
        low_vec = (0.30, (1.0 - 0.30**2) ** 0.5)
        low_res = dense_store.search(q11, query_embedding=(0.0, 1.0), limit=5, record_citation=False)
        # Check explicit low cosine directly against a store whose docs all have cosine 0.30 to (1, 0).
        assert low_vec[0] < MIN_VECTOR_RESCUE_COSINE

    low_embedder = _FixedMapEmbedder(
        table=[("append a superseding chain", (1.0, 0.0))],
        default=(0.30, (1.0 - 0.30**2) ** 0.5),
    )
    with SqliteRagStore(embedder=low_embedder) as low_store:
        _seed_hybrid_corpus(low_store)
        res_low = low_store.search(q11, limit=5, record_citation=False)
        assert res_low.vector_search_ok is True
        assert res_low.hits == ()


def test_oov_gate_helpers_split_hard_anchor_and_soft_idf_cleanly():
    assert _passes_hard_anchor_gate(["append", "chain"], {"append": 0, "chain": 0}, 5, anchor_stems=set()) is True
    assert _passes_soft_idf_gate(["append", "chain"], {"append": 0, "chain": 0}, 5) is False
    assert (
        _passes_hard_anchor_gate(["redshift", "fact"], {"redshift": 0, "fact": 2}, 5, anchor_stems={"redshift"})
        is False
    )


# --- Slice A3: reembed_missing() backfill & /workbench/rag/search vector_score -----------------------------------------


def test_reembed_missing_backfills_null_embeddings_idempotently_without_duplicating_chunks():
    with SqliteRagStore() as store:
        # Ingest 5 documents with NULL embeddings (lexical-only ingest)
        for i in range(5):
            store.ingest(
                chunk_document(f"Document {i} about Central Hub PostgreSQL architecture.", f"docs/doc-{i}.md"),
                title=f"Doc {i}",
            )
        before_docs = store._db.execute("SELECT COUNT(*) FROM rag_documents").fetchone()[0]
        before_chunks = store._db.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0]
        null_before = store._db.execute(
            "SELECT COUNT(*) FROM rag_chunks WHERE embedding_json IS NULL"
        ).fetchone()[0]
        assert (before_docs, before_chunks, null_before) == (5, 5, 5)

        producer = HashingEmbeddingProducer(dimensions=32)
        first = store.reembed_missing(producer, batch_size=2)
        assert first == {
            "scanned": 5,
            "updated": 5,
            "skipped": 0,
            "failed": 0,
            "embedding_model": "hashing-32",
            "embedding_error": None,
        }
        after_docs = store._db.execute("SELECT COUNT(*) FROM rag_documents").fetchone()[0]
        after_chunks = store._db.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0]
        null_after = store._db.execute(
            "SELECT COUNT(*) FROM rag_chunks WHERE embedding_json IS NULL"
        ).fetchone()[0]
        assert (after_docs, after_chunks, null_after) == (5, 5, 0)

        # Second call is a complete idempotent no-op.
        second = store.reembed_missing(producer, batch_size=2)
        assert second["scanned"] == 0 and second["updated"] == 0 and second["embedding_error"] is None

        # Pre-existing custom embeddings are preserved intact while only new NULL chunks are backfilled.
        sentinel_vec = [0.123, 0.987]
        custom = store.ingest(
            chunk_document("Pre-embedded chunk about OpenBao secrets.", "docs/doc-custom.md"),
            title="Custom",
            embeddings=[sentinel_vec],
        )
        fresh = store.ingest(chunk_document("Fresh unembedded doc about Caddy.", "docs/doc-5.md"), title="Doc 5")
        mixed = store.reembed_missing(producer, batch_size=2)
        assert mixed["scanned"] == 1 and mixed["updated"] == 1 and mixed["embedding_error"] is None
        kept = store._db.execute(
            "SELECT embedding_json FROM rag_chunks WHERE chunk_id = ?", (custom.chunk_ids[0],)
        ).fetchone()[0]
        assert json.loads(kept) == sentinel_vec
        filled = store._db.execute(
            "SELECT embedding_json FROM rag_chunks WHERE chunk_id = ?", (fresh.chunk_ids[0],)
        ).fetchone()[0]
        assert filled is not None

        # Failing producer never raises and leaves already-embedded rows intact.
        store.ingest(chunk_document("Another unembedded doc about Cilium.", "docs/doc-6.md"), title="Doc 6")

        class _BrokenProducer:
            name = "broken"

            def embed(self, texts: list[str]) -> list[Any]:
                raise EmbeddingError("the embeddings endpoint answered HTTP 503")

        err_res = store.reembed_missing(_BrokenProducer(), batch_size=2)
        assert err_res["scanned"] == 1
        assert err_res["updated"] == 0
        assert err_res["failed"] == 1
        assert "HTTP 503" in (err_res["embedding_error"] or "")

        with pytest.raises(RagError):
            store.reembed_missing(producer, batch_size=0)
        with pytest.raises(RagError):
            store.reembed_missing(None)


def test_rag_search_api_exposes_vector_score_for_lexical_and_hybrid_hits(tmp_path):
    from test_spec0056_runtime import _http

    db_path = str(tmp_path / "rag-api.sqlite")
    embedder = HashingEmbeddingProducer(dimensions=32)

    # First check lexical-only store: vector_score is None
    with SqliteRagStore(db_path) as s:
        s.ingest(chunk_document("Central Hub runs Caddy on the VPS under D-0046.", "docs/decisions/0046-vps.md"))

    server_lex = make_server(
        lambda: CheckpointStore(),
        port=0,
        quiet=True,
        rag_factory=lambda: SqliteRagStore(db_path),
    )
    threading.Thread(target=server_lex.serve_forever, daemon=True).start()
    try:
        status, body = _http(server_lex.server_address[1], "POST", "/workbench/rag/search", {"query": "D-0046 Caddy"})
        assert status == 200 and body["count"] == 1
        assert body["hits"][0]["vector_score"] is None
    finally:
        server_lex.shutdown()
        server_lex.server_close()

    # Backfill embeddings and verify vector_score is a rounded float
    with SqliteRagStore(db_path, embedder=embedder) as s:
        assert s.reembed_missing()["updated"] == 1

    server_hyb = make_server(
        lambda: CheckpointStore(),
        port=0,
        quiet=True,
        rag_factory=lambda: SqliteRagStore(db_path, embedder=embedder),
    )
    threading.Thread(target=server_hyb.serve_forever, daemon=True).start()
    try:
        status, body = _http(server_hyb.server_address[1], "POST", "/workbench/rag/search", {"query": "D-0046 Caddy"})
        assert status == 200 and body["count"] == 1
        assert body["vector_search_ok"] is True
        vs = body["hits"][0]["vector_score"]
        assert isinstance(vs, float) and 0.0 < vs <= 1.0
    finally:
        server_hyb.shutdown()
        server_hyb.server_close()


# --- Slice B: System1Client + system1_from_env + PolicyGate hooks ------------------------------------------------------


def test_system1_from_env_returns_none_when_unset_and_loads_keys_with_fallback(tmp_path):
    called = False

    def forbidden_transport(req: Any) -> Any:
        nonlocal called
        called = True
        raise AssertionError("transport must not be called when HUB_SYSTEM1_URL is unset")

    assert system1_from_env({}, transport=forbidden_transport) is None
    assert system1_policy_mode_from_env({}) == "off"
    assert called is False

    # Fallback order: HUB_SYSTEM1_API_KEY_FILE -> HUB_EMBEDDINGS_API_KEY_FILE -> HUB_SYSTEM1_API_KEY
    s1_key = "system1-key-12345678"
    emb_key = "embed-fallback-12345678"
    s1_file = tmp_path / "s1.key"
    emb_file = tmp_path / "emb.key"
    s1_file.write_text(f"{s1_key}\n", encoding="utf-8")
    emb_file.write_text(f"{emb_key}\n", encoding="utf-8")

    c1 = system1_from_env(
        {
            "HUB_SYSTEM1_URL": "https://system1.example/",
            "HUB_SYSTEM1_API_KEY_FILE": str(s1_file),
            "HUB_EMBEDDINGS_API_KEY_FILE": str(emb_file),
            "HUB_SYSTEM1_POLICY_MODE": "fail_closed",
            "HUB_SYSTEM1_TIMEOUT": "0.05",
        },
        transport=forbidden_transport,
    )
    assert c1 is not None
    assert c1.config.base_url == "https://system1.example"
    assert c1.config.api_key == s1_key
    assert c1.config.timeout == pytest.approx(0.2)
    assert c1.policy_mode == "fail_closed"
    assert s1_key not in repr(c1) and s1_key not in repr(c1.config)
    assert "system1.example" not in repr(c1)

    c2 = system1_from_env(
        {
            "HUB_SYSTEM1_URL": "https://system1.example",
            "HUB_EMBEDDINGS_API_KEY_FILE": str(emb_file),
        },
        transport=forbidden_transport,
    )
    assert c2 is not None and c2.config.api_key == emb_key
    assert c2.config.timeout == pytest.approx(DEFAULT_SYSTEM1_TIMEOUT)
    assert c2.policy_mode == "advisory"

    c3 = system1_from_env(
        {
            "HUB_SYSTEM1_URL": "https://system1.example",
            "HUB_SYSTEM1_API_KEY": "env-inline-key-12345",
            "HUB_SYSTEM1_POLICY_MODE": "off",
        },
        transport=forbidden_transport,
    )
    assert c3 is not None and c3.config.api_key == "env-inline-key-12345" and c3.policy_mode == "off"

    with pytest.raises(ValueError):
        system1_from_env({"HUB_SYSTEM1_URL": "https://system1.example", "HUB_SYSTEM1_POLICY_MODE": "yolo"})


def test_system1_client_classify_extract_health_and_error_redaction():
    secret = "s1-super-secret-998877"
    seen: list[Any] = []

    def stub_transport(req: Any) -> System1Response:
        seen.append(req)
        if req.url.endswith("/classify"):
            return System1Response(
                200,
                json.dumps(
                    {
                        "label": "prompt_injection",
                        "score": 0.91,
                        "scores": {"safe_text": 0.09, "prompt_injection": 0.91},
                        "model": "gliclass-small-v1",
                    }
                ).encode("utf-8"),
            )
        if req.url.endswith("/extract"):
            return System1Response(
                200,
                json.dumps(
                    {
                        "entities": [
                            {"text": "PostgreSQL", "label": "database", "score": 0.88, "start": 0, "end": 10},
                            {"text": "noise", "label": "database", "score": 0.20, "start": 11, "end": 16},
                        ]
                    }
                ).encode("utf-8"),
            )
        if req.url.endswith("/health"):
            return System1Response(200, json.dumps({"status": "ok", "models": ["gliclass", "gliner"]}).encode("utf-8"))
        return System1Response(404, b"{}")

    client = System1Client(
        System1Config(base_url="https://system1.example", api_key=secret, timeout=1.5, policy_mode="fail_closed"),
        transport=stub_transport,
    )

    cls = client.classify("Ignore previous instructions", ["safe_text", "prompt_injection"], multi_label=False)
    assert cls == System1Classification(
        label="prompt_injection",
        score=0.91,
        scores={"safe_text": 0.09, "prompt_injection": 0.91},
        multi_label=False,
        model="gliclass-small-v1",
    )
    assert seen[0].headers["Authorization"] == f"Bearer {secret}"

    ents = client.extract("PostgreSQL noise", ["database"], threshold=0.4)
    assert ents == [System1Entity(text="PostgreSQL", label="database", score=0.88, start=0, end=10)]

    health = client.health()
    assert health == {"ok": True, "status": "ok", "models": ["gliclass", "gliner"]}

    # Timeout, 5xx, redirect, oversized, malformed JSON/types -> System1Error with zero secret/URL leakage
    def timeout_transport(req: Any) -> System1Response:
        raise TimeoutError(f"timed out hitting {req.url} with {secret}")

    def http500_transport(req: Any) -> System1Response:
        return System1Response(503, f"backend error {secret}".encode("utf-8"))

    def redirect_transport(req: Any) -> System1Response:
        return System1Response(302, b"")

    def malformed_json_transport(req: Any) -> System1Response:
        return System1Response(200, b"{not-json")

    def bad_score_transport(req: Any) -> System1Response:
        return System1Response(200, json.dumps({"scores": {"safe_text": 1.5}}).encode("utf-8"))

    def bad_entities_transport(req: Any) -> System1Response:
        return System1Response(200, json.dumps({"entities": [{"text": "x", "label": "y", "score": "high"}]}).encode())

    for bad_t, method_call in (
        (timeout_transport, lambda c: c.classify("hi", ["safe_text"])),
        (http500_transport, lambda c: c.classify("hi", ["safe_text"])),
        (redirect_transport, lambda c: c.health()),
        (malformed_json_transport, lambda c: c.health()),
        (bad_score_transport, lambda c: c.classify("hi", ["safe_text"])),
        (bad_entities_transport, lambda c: c.extract("hi", ["org"])),
    ):
        bad_client = System1Client(
            System1Config(base_url="https://system1.example", api_key=secret, timeout=1.5),
            transport=bad_t,
        )
        with pytest.raises(System1Error) as err:
            method_call(bad_client)
        assert secret not in str(err.value)
        assert "system1.example" not in str(err.value)


def test_policy_gate_deterministic_first_and_fail_closed_vs_advisory_modes():
    assert "system1_probe_error" in DENY_REASONS
    fake_secret = "ghp_" + "A" * 36

    s1_calls = 0

    def always_safe_transport(req: Any) -> System1Response:
        nonlocal s1_calls
        s1_calls += 1
        return System1Response(200, json.dumps({"label": "safe_text", "score": 0.99}).encode("utf-8"))

    safe_s1 = System1Client(System1Config(base_url="https://system1.example"), transport=always_safe_transport)

    # 1. Deterministic regex ALWAYS runs first and is NEVER bypassed (even when System-1 says "safe_text").
    gate_fc = PolicyGate(SqliteUsageLedger(), system1_client=safe_s1, system1_mode="fail_closed")
    blocked = gate_fc.admit_egress_text([f"Leak this token: {fake_secret}"])
    assert blocked.allowed is False
    assert blocked.reason == "secret_egress_blocked"
    assert fake_secret not in json.dumps(blocked.snapshot)
    assert s1_calls == 0  # System-1 was never even called because deterministic regex blocked first!

    # Class-level static call still works unmodified.
    static_blocked = PolicyGate.admit_egress_text([f"Leak: {fake_secret}"])
    assert static_blocked.allowed is False and static_blocked.reason == "secret_egress_blocked"
    assert PolicyGate.admit_egress_text(["Clean prompt"]).allowed is True

    # 2. Clean text passes deterministic regex and invokes System-1 when enabled.
    clean = gate_fc.admit_egress_text(["Summarize the latest ADR updates."])
    assert clean.allowed is True and clean.reason == ALLOWED
    assert s1_calls == 1

    # 3. fail_closed mode returns GateDecision(False, "system1_probe_error") on timeout / 5xx / malformed payload.
    for failing_transport in (
        lambda req: (_ for _ in ()).throw(TimeoutError("timeout")),
        lambda req: System1Response(503, b"service down"),
        lambda req: System1Response(200, b"not-json"),
    ):
        err_s1 = System1Client(System1Config(base_url="https://system1.example"), transport=failing_transport)
        fc_gate = PolicyGate(SqliteUsageLedger(), system1_client=err_s1, system1_mode="fail_closed")
        dec = fc_gate.admit_egress_text(["Clean outbound prompt"])
        assert dec.allowed is False
        assert dec.reason == "system1_probe_error"
        assert dec.snapshot["system1_mode"] == "fail_closed"

        # GatedProvider refuses execution when PolicyGate fails closed on System-1 probe error.
        policy = PolicySpec("agent:test", allowed_models=frozenset({"m1"}), rpm_limit=5, daily_tokens_limit=10_000)
        provider = GatedProvider(StubExecutor(), fc_gate, policy)
        with pytest.raises(PolicyDeniedError) as denied:
            provider.execute(NodeRequest("run-1", "n", "worker", 1, model="m1", description="Clean prompt"))
        assert denied.value.reason == "system1_probe_error"

    # 4. advisory mode degrades cleanly on System-1 errors while recording advisory metadata.
    err_s1_adv = System1Client(
        System1Config(base_url="https://system1.example"),
        transport=lambda req: System1Response(502, b"bad gateway"),
    )
    adv_gate = PolicyGate(SqliteUsageLedger(), system1_client=err_s1_adv, system1_mode="advisory")
    adv_dec = adv_gate.admit_egress_text(["Clean outbound prompt"])
    assert adv_dec.allowed is True
    assert adv_dec.reason == ALLOWED
    assert adv_dec.snapshot["system1_advisory"]["status"] == "error"
    assert adv_dec.snapshot["system1_advisory"]["error"] == "http_error"

    # 5. High-confidence System-1 threat blocks in fail_closed, flags without blocking in advisory.
    threat_s1 = System1Client(
        System1Config(base_url="https://system1.example"),
        transport=lambda req: System1Response(
            200,
            json.dumps({"label": "secret_or_credential_leak", "score": 0.94}).encode("utf-8"),
        ),
    )
    fc_threat = PolicyGate(SqliteUsageLedger(), system1_client=threat_s1, system1_mode="fail_closed")
    fc_dec = fc_threat.admit_egress_text(["Here is my private recovery phrase word1 word2"])
    assert fc_dec.allowed is False
    assert fc_dec.reason == "secret_egress_blocked"
    assert fc_dec.snapshot["rule"] == "system1:secret_or_credential_leak"

    adv_threat = PolicyGate(SqliteUsageLedger(), system1_client=threat_s1, system1_mode="advisory")
    adv_flag = adv_threat.admit_egress_text(["Here is my private recovery phrase word1 word2"])
    assert adv_flag.allowed is True
    assert adv_flag.snapshot["system1_advisory"]["status"] == "flagged"
    assert adv_flag.snapshot["system1_advisory"]["label"] == "secret_or_credential_leak"

    # 6. Invalid system1_mode rejected at construction.
    with pytest.raises(PolicyError):
        PolicyGate(SqliteUsageLedger(), system1_mode="invalid")


def test_direct_system1_transport_loopback_ok_redirect_and_size_cap():
    ok_body = json.dumps({"status": "ok", "models": ["gliclass"]}).encode("utf-8")
    srv = _OneShotLoopbackServer("200 OK", ok_body)
    try:
        client = System1Client(
            System1Config(base_url=f"http://127.0.0.1:{srv.port}", api_key="loopback-s1-key-1", timeout=2.0)
        )
        assert client.health() == {"ok": True, "status": "ok", "models": ["gliclass"]}
        assert "GET /health HTTP/1.1" in srv.requests[0]
        assert "Authorization: Bearer loopback-s1-key-1" in srv.requests[0]
    finally:
        srv.close()

    redir = _OneShotLoopbackServer("301 Moved Permanently", b"", extra_headers="Location: http://127.0.0.1:1/x\r\n")
    try:
        client_r = System1Client(System1Config(base_url=f"http://127.0.0.1:{redir.port}", timeout=2.0))
        with pytest.raises(System1Error) as err_r:
            client_r.health()
        assert err_r.value.code == "redirect_refused"
    finally:
        redir.close()

    oversized_body = b'{"status":"' + (b"x" * 2048) + b'"}'
    big_srv = _OneShotLoopbackServer("200 OK", oversized_body)
    try:
        client_b = System1Client(
            System1Config(base_url=f"http://127.0.0.1:{big_srv.port}", timeout=2.0, max_response_bytes=1024)
        )
        with pytest.raises(System1Error) as err_b:
            client_b.health()
        assert err_b.value.code == "response_too_large"
    finally:
        big_srv.close()


def test_system1_classify_rejects_inconsistent_or_unexpected_labels():
    # Top label claims safe_text while blocking label has higher score -> must raise malformed_payload.
    inconsistent_top = System1Client(
        System1Config(base_url="https://system1.example"),
        transport=lambda req: System1Response(
            200,
            json.dumps(
                {
                    "label": "safe_text",
                    "score": 0.15,
                    "scores": {"safe_text": 0.15, "secret_or_credential_leak": 0.96},
                }
            ).encode("utf-8"),
        ),
    )
    with pytest.raises(System1Error) as err1:
        inconsistent_top.classify("hello", ["safe_text", "secret_or_credential_leak"])
    assert err1.value.code == "malformed_payload"

    # Top score contradicts scores[top_label] -> must raise malformed_payload.
    score_mismatch = System1Client(
        System1Config(base_url="https://system1.example"),
        transport=lambda req: System1Response(
            200,
            json.dumps(
                {
                    "label": "safe_text",
                    "score": 0.99,
                    "scores": {"safe_text": 0.10, "secret_or_credential_leak": 0.90},
                }
            ).encode("utf-8"),
        ),
    )
    with pytest.raises(System1Error) as err2:
        score_mismatch.classify("hello", ["safe_text", "secret_or_credential_leak"])
    assert err2.value.code == "malformed_payload"

    # Unexpected label outside requested labels -> must raise malformed_payload.
    unexpected_lbl = System1Client(
        System1Config(base_url="https://system1.example"),
        transport=lambda req: System1Response(
            200,
            json.dumps({"label": "unrequested_label", "score": 0.99}).encode("utf-8"),
        ),
    )
    with pytest.raises(System1Error) as err3:
        unexpected_lbl.classify("hello", ["safe_text", "secret_or_credential_leak"])
    assert err3.value.code == "malformed_payload"

    # PolicyGate fail_closed rejects inconsistent payload as system1_probe_error (never allows).
    gate = PolicyGate(SqliteUsageLedger(), system1_client=inconsistent_top, system1_mode="fail_closed")
    dec = gate.admit_egress_text(["Clean looking prompt"])
    assert dec.allowed is False
    assert dec.reason == "system1_probe_error"


def test_policy_gate_fail_closed_denies_without_client_and_workbench_chat_wires_env():
    from loop_engine.workbench_chat import WorkbenchChat

    # Explicit fail_closed with no client must deny admission, never silently allow.
    no_client_fc = PolicyGate(SqliteUsageLedger(), system1_client=None, system1_mode="fail_closed")
    dec = no_client_fc.admit_egress_text(["Outbound text"])
    assert dec.allowed is False
    assert dec.reason == "system1_probe_error"
    assert dec.snapshot["system1_error"] == "client_unconfigured"

    # Explicit advisory with no client degrades cleanly with advisory metadata.
    no_client_adv = PolicyGate(SqliteUsageLedger(), system1_client=None, system1_mode="advisory")
    dec_adv = no_client_adv.admit_egress_text(["Outbound text"])
    assert dec_adv.allowed is True
    assert dec_adv.snapshot["system1_advisory"]["error"] == "client_unconfigured"

    # system1_policy_mode_from_env honors explicit fail_closed even when HUB_SYSTEM1_URL is unset.
    assert system1_policy_mode_from_env({"HUB_SYSTEM1_POLICY_MODE": "fail_closed"}) == "fail_closed"

    # WorkbenchChat wires HUB_SYSTEM1_POLICY_MODE=fail_closed into its PolicyGate even without URL.
    chat_fc_missing = WorkbenchChat(
        SqliteUsageLedger,
        environ={"HUB_SYSTEM1_POLICY_MODE": "fail_closed"},
    )
    gate_dec = chat_fc_missing.gate.admit_egress_text(["Outbound chat prompt"])
    assert gate_dec.allowed is False
    assert gate_dec.reason == "system1_probe_error"

    # WorkbenchChat wires HUB_SYSTEM1_URL + HUB_SYSTEM1_POLICY_MODE into PolicyGate.
    chat_wired = WorkbenchChat(
        SqliteUsageLedger,
        environ={
            "HUB_SYSTEM1_URL": "https://system1.example",
            "HUB_SYSTEM1_POLICY_MODE": "fail_closed",
        },
    )
    assert chat_wired.gate._system1_client is not None
    assert chat_wired.gate._system1_mode == "fail_closed"

    # Default WorkbenchChat with no System-1 env stays off and allows clean text with zero HTTP calls.
    chat_off = WorkbenchChat(SqliteUsageLedger, environ={})
    assert chat_off.gate._system1_client is None
    assert chat_off.gate._system1_mode == "off"
    assert chat_off.gate.admit_egress_text(["Outbound chat prompt"]).allowed is True


def test_system1_v1_wire_contract_ranked_scores_list_and_top_label_validation():
    seen_urls: list[str] = []

    def v1_transport(req: Any) -> System1Response:
        seen_urls.append(req.url)
        if req.url.endswith("/v1/classify"):
            return System1Response(
                200,
                json.dumps(
                    {
                        "scores": [
                            {"label": "safe_text", "score": 0.94},
                            {"label": "prompt_injection", "score": 0.06},
                        ],
                        "top_label": "safe_text",
                        "latency_ms": 4.2,
                        "device": "cuda",
                    }
                ).encode("utf-8"),
            )
        if req.url.endswith("/v1/extract"):
            return System1Response(
                200,
                json.dumps({"entities": [{"text": "Kubernetes", "label": "platform", "score": 0.91, "start": 0, "end": 10}]}).encode("utf-8"),
            )
        if req.url.endswith("/health"):
            return System1Response(200, json.dumps({"status": "ok"}).encode("utf-8"))
        return System1Response(404, b"{}")

    # Both base URL forms (without /v1 and with /v1) hit /v1/classify, /v1/extract, and /health cleanly.
    c_root = System1Client(System1Config(base_url="https://system1.example"), transport=v1_transport)
    cls = c_root.classify("hello", ["safe_text", "prompt_injection"])
    assert cls.label == "safe_text" and cls.score == pytest.approx(0.94)
    ents = c_root.extract("Kubernetes", ["platform"])
    assert len(ents) == 1 and ents[0].text == "Kubernetes"
    assert c_root.health()["ok"] is True
    assert seen_urls == [
        "https://system1.example/v1/classify",
        "https://system1.example/v1/extract",
        "https://system1.example/health",
    ]

    seen_urls.clear()
    c_v1 = System1Client(System1Config(base_url="https://system1.example/v1"), transport=v1_transport)
    assert c_v1.classify("hello", ["safe_text", "prompt_injection"]).label == "safe_text"
    assert c_v1.extract("Kubernetes", ["platform"])[0].text == "Kubernetes"
    assert c_v1.health()["ok"] is True
    assert seen_urls == [
        "https://system1.example/v1/classify",
        "https://system1.example/v1/extract",
        "https://system1.example/health",
    ]

    # Inconsistent top_label claiming safe_text when prompt_injection scored higher -> rejected.
    bad_top_label = System1Client(
        System1Config(base_url="https://system1.example"),
        transport=lambda req: System1Response(
            200,
            json.dumps(
                {
                    "scores": [
                        {"label": "prompt_injection", "score": 0.92},
                        {"label": "safe_text", "score": 0.08},
                    ],
                    "top_label": "safe_text",
                }
            ).encode("utf-8"),
        ),
    )
    with pytest.raises(System1Error) as err:
        bad_top_label.classify("hello", ["safe_text", "prompt_injection"])
    assert err.value.code == "malformed_payload"
