"""Focused tests for rag_search v2 improvements: per-doc dedup, canonical ID boost, index/roll-up de-boost,
mixed-token adversarial OOV abstention, and PostgreSQL candidate SQL parity (zero DB schema migrations)."""

from __future__ import annotations

import hashlib
import pytest

from loop_engine.rag_chunker import chunk_document
from loop_engine.rag_store import (
    CANONICAL_ID_FILENAME_BOOST,
    CANONICAL_ID_TOKEN_BOOST,
    INDEX_ROLLUP_FACTOR,
    Candidate,
    SqliteRagStore,
    canonical_id_boost,
    canonical_id_like_patterns,
    extract_canonical_ids,
    matches_canonical_id_filename,
    pg_candidates_query,
    query_terms,
    rank,
    source_prior,
)


def _sha(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


# --- 1. Per-document deduplication -------------------------------------------------------------------------------------


def test_dedup_eliminates_duplicate_doc_chunks_keeping_highest_scoring_chunk():
    with SqliteRagStore() as store:
        # Multi-chunk document repeating the target term across every chunk.
        repeated = " ".join(["D-0046 vps caddy compose"] * 450)
        cor_doc = chunk_document(repeated, "central-hub:docs/decisions/CORRECTIONS.md", target_tokens=120, overlap_tokens=10)
        assert len(cor_doc.chunks) >= 4
        store.ingest(cor_doc, title="Corrections log")

        other_docs = [
            ("central-hub:docs/decisions/0046-vps-docker-compose-caddy.md",
             "id: D-0046\nRun OmniRoute and Paperclip on the VPS in Docker Compose behind Caddy."),
            ("central-hub:docs/decisions/0073-hub-mcp-write-tools.md",
             "D-0073 updates D-0046 rule 21 for admin-gated write tools via loop-engine."),
            ("central-hub:docs/decisions/0032-vps-compose-cutover.md",
             "VPS Docker Compose cutover notes referencing D-0046 and Caddy."),
            ("agent-notebook:01-notes/01a-atomic/2026120106135077.md",
             "Caddy replaced Traefik for the VPS Docker Compose stack under D-0046."),
            ("agent-notebook:01-notes/01a-atomic/2026113020292620.md",
             "Audit note citing D-0046 Caddy Compose rules."),
        ]
        for ref, body in other_docs:
            store.ingest(chunk_document(body, ref), title=ref)

        res = store.search("D-0046", limit=5, record_citation=False)
        assert len(res.hits) == 5
        doc_ids = [h.doc_id for h in res.hits]
        assert len(doc_ids) == len(set(doc_ids)), f"duplicate doc_ids in top-5: {doc_ids}"
        assert res.hits[0].source_ref == "central-hub:docs/decisions/0046-vps-docker-compose-caddy.md"
        # chunk_index and existing SearchHit fields remain intact
        assert all(isinstance(h.chunk_index, int) and h.chunk_index >= 0 for h in res.hits)
        assert all(len(h.content_sha256) == 64 for h in res.hits)


def test_dedup_in_hybrid_mode_keeps_best_blended_chunk_per_doc_and_respects_max_chunks_override():
    candidates = [
        Candidate(10, 1, 0, "docs/decisions/0010-a.md", _sha("a"), "caddy compose vps", "[0.0,1.0]", 1.0, 4),
        Candidate(11, 1, 2, "docs/decisions/0010-a.md", _sha("a"), "caddy compose vps", "[1.0,0.0]", 0.8, 4),
        Candidate(20, 2, 0, "docs/decisions/0020-b.md", _sha("b"), "caddy compose vps", "[0.5,0.5]", 0.9, 4),
    ]
    terms = query_terms("caddy compose vps")
    # Default per-doc dedup keeps chunk 11 (chunk_index=2) for doc 1 because vector similarity wins the blend.
    hits, reason, scored = rank(candidates, (1.0, 0.0), limit=5, terms=terms, query="caddy compose vps")
    assert (reason, scored) == (None, 3)
    assert [(h.doc_id, h.chunk_id, h.chunk_index) for h in hits] == [(1, 11, 2), (2, 20, 0)]

    # Explicit max_chunks_per_doc=2 retains both chunks of doc 1.
    hits2, _, _ = rank(
        candidates, (1.0, 0.0), limit=5, terms=terms, query="caddy compose vps", max_chunks_per_doc=2
    )
    assert [h.chunk_id for h in hits2] == [11, 20, 10]


# --- 2. Canonical filename / ID boost & index/roll-up de-boost ---------------------------------------------------------


def test_canonical_id_extraction_patterns_and_boost_multipliers():
    assert extract_canonical_ids(query_terms("D-0046")) == [("d", "0046", "d-0046")]
    assert extract_canonical_ids(query_terms("STD-0006 and REQ-0013")) == [
        ("std", "0006", "std-0006"),
        ("req", "0013", "req-0013"),
    ]
    assert extract_canonical_ids(query_terms("What does Spec 0013 specify?")) == [("spec", "0013", "spec-0013")]
    assert extract_canonical_ids(query_terms("spec 13")) == [("spec", "0013", "spec-13")]

    assert matches_canonical_id_filename("central-hub:docs/decisions/0046-vps.md", "d", "0046")
    assert matches_canonical_id_filename("docs/decisions/D-0046-vps.md", "d", "0046")
    assert matches_canonical_id_filename("central-hub:docs/standards/0006-foss.md", "std", "0006")
    assert matches_canonical_id_filename("central-hub:docs/specs/0013-facts-graph.md", "spec", "0013")
    assert not matches_canonical_id_filename("central-hub:docs/decisions/CORRECTIONS.md", "d", "0046")
    assert not matches_canonical_id_filename("central-hub:docs/specs/0046-other.md", "d", "0046")

    cids = extract_canonical_ids(query_terms("D-0046"))
    assert canonical_id_boost("central-hub:docs/decisions/0046-vps.md", "VPS", cids) == CANONICAL_ID_FILENAME_BOOST
    assert canonical_id_boost("agent-notebook:01-notes/01a-atomic/note.md", "Audit of D-0046 rules", cids) == (
        CANONICAL_ID_TOKEN_BOOST
    )
    assert canonical_id_boost("agent-notebook:01-notes/01a-atomic/note.md", "General VPS note", cids) == 1.0


def test_index_and_rollup_files_are_deboosted_by_0_70x():
    assert source_prior("central-hub:docs/decisions/0046-vps.md") == pytest.approx(1.25)
    for rollup in (
        "central-hub:docs/decisions/CORRECTIONS.md",
        "central-hub:docs/decisions/README.md",
        "central-hub:docs/decisions/index.md",
        "agent-notebook:01-notes/01a-atomic/01a-atomic.md",
    ):
        assert source_prior(rollup) == pytest.approx(1.25 * INDEX_ROLLUP_FACTOR), rollup
    assert source_prior("central-hub:docs/README.md") == pytest.approx(1.0 * INDEX_ROLLUP_FACTOR)


def test_canonical_id_queries_rank_canonical_files_first_even_when_spec_number_is_filename_only():
    with SqliteRagStore() as store:
        store.ingest(
            chunk_document(
                "CORRECTIONS log: D-0046 rule 2, D-0046 rule 14, D-0046 rule 16, D-0046 rule 21. "
                "STD-0006 check updated. Spec 0013 renamed from dated filename.",
                "central-hub:docs/decisions/CORRECTIONS.md",
            ),
            title="Corrections log",
        )
        store.ingest(
            chunk_document(
                "Decisions index: D-0046 VPS Compose, D-0046 accepted, D-0046 summary.",
                "central-hub:docs/decisions/README.md",
            ),
            title="Decisions README",
        )
        store.ingest(
            chunk_document(
                "id: D-0046\nRun OmniRoute, OpenClaw, Hermes Agent and Paperclip on the VPS behind Caddy.",
                "central-hub:docs/decisions/0046-vps-compose-caddy.md",
            ),
            title="Run VPS apps in Docker Compose behind Caddy",
        )
        store.ingest(
            chunk_document(
                "id: STD-0006\nUse only free and open-source components, with no open core.",
                "central-hub:docs/standards/0006-free-and-open-source-components.md",
            ),
            title="STD-0006: Free and open-source components",
        )
        # Note: body intentionally omits "0013" (just like real central-hub/docs/specs/0013-*.md)
        store.ingest(
            chunk_document(
                "Read the bi-temporal fact graph from PostgreSQL 16 in hub-mcp on c1.",
                "central-hub:docs/specs/0013-c1-facts-graph-postgres-and-delivery.md",
            ),
            title="Read the fact graph from PostgreSQL 16",
        )
        store.ingest(
            chunk_document(
                "Audit note discussing D-0046 repeatedly: D-0046, D-0046, D-0046, and STD-0006, STD-0006.",
                "agent-notebook:01-notes/01a-atomic/2026120100000001.md",
            ),
            title="Audit note",
        )

        d46 = store.search("D-0046", limit=5, record_citation=False)
        assert d46.hits[0].source_ref == "central-hub:docs/decisions/0046-vps-compose-caddy.md"

        std06 = store.search("STD-0006", limit=5, record_citation=False)
        assert std06.hits[0].source_ref == "central-hub:docs/standards/0006-free-and-open-source-components.md"

        spec13 = store.search("Spec 0013", limit=5, record_citation=False)
        assert spec13.hits[0].source_ref == "central-hub:docs/specs/0013-c1-facts-graph-postgres-and-delivery.md"


# --- 3. Mixed-token adversarial OOV abstention -------------------------------------------------------------------------


def _seed_domain_store(store: SqliteRagStore) -> None:
    docs = [
        ("central-hub:docs/decisions/0046-vps-compose-caddy.md",
         "id: D-0046\nCentral Hub runs OmniRoute, OpenClaw, Hermes Agent and Paperclip on the VPS in Docker Compose "
         "behind tailnet-only Caddy. Traefik was blocked under STD-0006."),
        ("central-hub:docs/decisions/0073-hub-mcp-write-tools.md",
         "id: D-0073\nLet hub-mcp offer admin-gated write tools through loop-engine on c1, changing D-0046 rule 21 "
         "from strictly read-only."),
        ("central-hub:docs/decisions/0038-openbao-secrets.md",
         "id: D-0038\nCentral Hub stores lab secrets in OpenBao, syncs them into c1 Kubernetes pods via External "
         "Secrets Operator, and signs short-lived Linux SSH certificates."),
        ("central-hub:docs/decisions/0039-lldap-keycloak.md",
         "id: D-0039\nThe LLDAP directory stores lab user and group records read by Keycloak OIDC to authenticate "
         "users across Proxmox, OPNsense, and c1 apps."),
        ("central-hub:docs/decisions/0070-append-only-facts.md",
         "id: D-0070\nfacts-db PostgreSQL 16, loop-engine, and the versioned ontology enforce append-only runtime facts "
         "and task board writes in Central Hub."),
        ("central-hub:docs/decisions/0023-argo-cd-gitops.md",
         "id: D-0023\nCilium replaces kube-proxy, Gateway API routes web traffic, and Argo CD reconciles GitOps "
         "deployments on the c1 Kubernetes cluster."),
        ("central-hub:docs/standards/0006-free-and-open-source-components.md",
         "id: STD-0006\nCentral Hub requires strict FOSS components with no open-core paid enterprise tiers."),
        ("central-hub:docs/runbooks/restore-home-lab-from-backups.md",
         "Restore the home lab from off-box Azure Blob backups created with restic, and test etcd restore on c1."),
        ("agent-notebook:01-notes/01a-atomic/2026120912274698.md",
         "Benchmark v1 note: Pure BM25 failed adversarial abstention on U02 Amazon Redshift + fact-graph, "
         "U03 SAP S/4HANA + Central Hub, U04 ScyllaDB Osaka + cluster."),
        ("agent-notebook:03-areas/databases.md",
         "Central Hub databases on c1 use PostgreSQL 16 with quorum backups and telemetry configuration."),
        ("agent-notebook:03-areas/ops-notes.md",
         "Central Hub c1 service pipeline export transport analytics maintenance schedule invoice deploy topology."),
    ]
    for ref, text in docs:
        store.ingest(chunk_document(text, ref), title=ref)


@pytest.mark.parametrize("adversarial_query", [
    # Benchmark U01..U04 (exact wording, even with benchmark receipt note in corpus!)
    "What is Central Hub's ZooKeeper quorum configuration for ClickHouse telemetry sharding on c1?",
    "How does Central Hub schedule Amazon Redshift Spectrum vacuum and sort-key maintenance for fact-graph analytics?",
    "What is the SAP S/4HANA ABAP transport pipeline for exporting Central Hub invoices?",
    "What is the ScyllaDB multi-datacenter GossipingPropertyFileSnitch topology deployed on Central Hub's Osaka cluster?",
    # All-lowercase variants of U01..U04
    "what is central hub's zookeeper quorum configuration for clickhouse telemetry sharding on c1?",
    "how does central hub schedule amazon redshift spectrum vacuum and sort-key maintenance for fact-graph analytics?",
    "what is the sap s/4hana abap transport pipeline for exporting central hub invoices?",
    "what is the scylladb multi-datacenter gossipingpropertyfilesnitch topology deployed on central hub's osaka cluster?",
    # Explicit missing IDs + real domain tokens
    "What did D-9999 decide about Central Hub?",
    "What does Spec 9999 specify for loop-engine on c1?",
    "What does STD-9999 say about Central Hub?",
    "What does RB-9999 say for c1?",
    "What does TASK-9999 track in Central Hub?",
    # snake_case, technical kebab-case, and nonexistent proper nouns mixed with real domain words
    "What does the quantum_flux_capacitor service depend on in c1?",
    "How does Central Hub configure quantum-flux routing on c1?",
    "What is Central Hub's Snowflake warehouse sizing on c1?",
])
def test_mixed_token_adversarial_queries_abstain_100_percent(adversarial_query: str):
    with SqliteRagStore() as store:
        _seed_domain_store(store)
        res = store.search(adversarial_query, limit=5, record_citation=False)
        assert res.hits == (), f"expected abstention for {adversarial_query!r}, got {[h.source_ref for h in res.hits]}"


@pytest.mark.parametrize("answerable_query,expected_ref_substr", [
    ("Did hub-mcp stay strictly read-only under D-0046 rule 21, or was it changed to allow admin-gated write tools through loop-engine?",
     "0073-hub-mcp-write-tools.md"),
    ("How does the lab authenticate users across Proxmox, OPNsense, and c1 apps, and which directory stores the records?",
     "0039-lldap-keycloak.md"),
    ("Which components store lab secrets, sync them into c1 Kubernetes pods, and sign short-lived Linux SSH certificates?",
     "0038-openbao-secrets.md"),
    ("How do Cilium, Gateway API, and Argo CD connect to route web traffic and reconcile GitOps deployments on c1?",
     "0023-argo-cd-gitops.md"),
    ("How do we restore the home lab from off-box Azure Blob backups created with restic?",
     "restore-home-lab-from-backups.md"),
    ("D-0046", "0046-vps-compose-caddy.md"),
    ("STD-0006", "0006-free-and-open-source-components.md"),
    ("RESTORE HOME LAB AZURE BLOB RESTIC", "restore-home-lab-from-backups.md"),
    ("Restore Home Lab Backups With Restic", "restore-home-lab-from-backups.md"),
])
def test_answerable_queries_have_zero_false_abstentions(answerable_query: str, expected_ref_substr: str):
    with SqliteRagStore() as store:
        _seed_domain_store(store)
        res = store.search(answerable_query, limit=5, record_citation=False)
        assert res.hits, f"false abstention on {answerable_query!r}"
        assert any(expected_ref_substr in h.source_ref for h in res.hits), (
            f"expected {expected_ref_substr!r} in {[h.source_ref for h in res.hits]}"
        )


def test_kebab_case_anchor_matches_space_separated_docs_while_unknown_kebab_abstains():
    with SqliteRagStore() as store:
        store.ingest(
            chunk_document(
                "Central Hub stores entities and bi-temporal edges in the fact graph on PostgreSQL 16. "
                "Here is how the fact graph works during read queries.",
                "central-hub:docs/decisions/0070-fact-graph.md",
            ),
            title="Fact Graph Design",
        )
        store.ingest(
            chunk_document(
                "Central Hub runs Caddy on the VPS for reverse proxy work.",
                "central-hub:docs/decisions/0046-vps.md",
            ),
            title="VPS Stack",
        )

        # Hyphenated query "fact-graph" matches space-separated "fact graph" without false abstention.
        for q in ("How does fact-graph work?", "fact-graph"):
            res = store.search(q, limit=5, record_citation=False)
            assert res.hits, f"false abstention for {q!r}"
            assert res.hits[0].source_ref == "central-hub:docs/decisions/0070-fact-graph.md"

        # Unknown kebab-case, snake_case, and missing explicit IDs still abstain 100%.
        for bad in (
            "How does nonexistent-widget work?",
            "nonexistent-widget",
            "How does quantum_flux_capacitor work?",
            "What did D-9999 decide about Central Hub?",
        ):
            res = store.search(bad, limit=5, record_citation=False)
            assert res.hits == (), f"expected abstention for {bad!r}, got {[h.source_ref for h in res.hits]}"

    # Parity check on PG-shaped candidates via rank() directly.
    pg_cands = [
        Candidate(
            1, 1, 0, "central-hub:docs/decisions/0070-fact-graph.md", _sha("fg"),
            "The fact graph stores bi-temporal entities and works over read-only PostgreSQL.", None, 0.25, 10,
            "Fact Graph",
        ),
    ]
    hits, _, _ = rank(pg_cands, None, limit=5, terms=query_terms("How does fact-graph work?"), query="How does fact-graph work?")
    assert [h.source_ref for h in hits] == ["central-hub:docs/decisions/0070-fact-graph.md"]
    bad_hits, _, _ = rank(
        pg_cands, None, limit=5, terms=query_terms("How does nonexistent-widget work?"), query="How does nonexistent-widget work?"
    )
    assert bad_hits == []


# --- 4. PostgreSQL query generation & ranking parity -------------------------------------------------------------------


def test_pg_candidates_query_includes_id_hits_title_and_uses_existing_gin_expression():
    sql_id, params_id = pg_candidates_query(query_terms("D-0046"), want_vectors=False, limit=5)
    assert "to_tsvector('english', c.content) @@ q.tsq" in sql_id
    assert "id_hits AS (SELECT DISTINCT ON (c.doc_id) c.chunk_id FROM loop.rag_chunks c" in sql_id
    assert "ORDER BY c.doc_id, c.chunk_index LIMIT %(cap)s)" in sql_id
    assert "lower(d.source_ref) LIKE ANY (%(id_patterns)s::text[])" in sql_id
    assert "corpus.n, d.title" in sql_id
    assert params_id["tsq"] == "d | 0046"
    assert params_id["has_id_patterns"] is True
    assert "%docs/decisions/0046-%" in params_id["id_patterns"]
    assert "%docs/decisions/d-0046-%" in params_id["id_patterns"]
    assert params_id["vectors"] is False
    assert params_id["cap"] == 200

    sql_spec, params_spec = pg_candidates_query(query_terms("Spec 0013"), want_vectors=True, limit=5)
    assert params_spec["has_id_patterns"] is True
    assert "%docs/specs/0013-%" in params_spec["id_patterns"]
    assert params_spec["vectors"] is True

    _, params_plain = pg_candidates_query(query_terms("Cilium Gateway API"), want_vectors=False, limit=5)
    assert params_plain["has_id_patterns"] is False
    assert params_plain["id_patterns"] == []
    assert canonical_id_like_patterns(query_terms("Cilium Gateway API")) == []


def test_pg_candidate_rows_rank_identically_for_dedup_boost_and_abstention():
    # Simulate candidate rows returned by PgRagStore._candidates (raw ts_rank values, duplicate CORRECTIONS chunks).
    pg_candidates = [
        Candidate(1, 10, 6, "central-hub:docs/decisions/CORRECTIONS.md", _sha("c1"),
                  "D-0046 rule 2, D-0046 rule 14, D-0046 rule 21.", None, 0.097, 812, "Corrections log"),
        Candidate(2, 10, 21, "central-hub:docs/decisions/CORRECTIONS.md", _sha("c1"),
                  "D-0046 cutover update and D-0046 rule 16.", None, 0.088, 812, "Corrections log"),
        Candidate(3, 20, 4, "agent-notebook:01-notes/01a-atomic/2026113020292620.md", _sha("a1"),
                  "Audit note mentioning D-0046 multiple times.", None, 0.099, 812, "Audit note"),
        Candidate(4, 30, 0, "central-hub:docs/decisions/0046-vps-compose-caddy.md", _sha("d46"),
                  "id: D-0046\nRun OmniRoute, OpenClaw, Hermes Agent and Paperclip on the VPS.", None, 0.065, 812,
                  "Run VPS apps in Docker Compose"),
    ]
    terms = query_terms("D-0046")
    hits, reason, _ = rank(pg_candidates, None, limit=5, terms=terms, query="D-0046")
    assert reason == "no_query_embedding"
    assert [h.source_ref for h in hits] == [
        "central-hub:docs/decisions/0046-vps-compose-caddy.md",
        "agent-notebook:01-notes/01a-atomic/2026113020292620.md",
        "central-hub:docs/decisions/CORRECTIONS.md",
    ]
    # Duplicate CORRECTIONS chunk 21 is deduplicated out; canonical 0046 is rank #1.
    assert len({h.doc_id for h in hits}) == len(hits) == 3

    # Adversarial mixed-token query against the same PG-shaped candidates abstains.
    adv = "What did D-9999 decide about Central Hub?"
    adv_hits, _, _ = rank(pg_candidates, None, limit=5, terms=query_terms(adv), query=adv)
    assert adv_hits == []
