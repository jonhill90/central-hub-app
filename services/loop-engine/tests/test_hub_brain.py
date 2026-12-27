"""Tests for HubBrain SQLite WAL + FTS5 knowledge & search engine (W52)."""

from __future__ import annotations

import datetime
import json
import math
import os
import sqlite3
import stat
import subprocess
import sys
from pathlib import Path
from typing import Sequence

import pytest

from loop_engine.embeddings import EmbeddingError
from loop_engine.hub_brain import HubBrain, is_excluded_path, scrub_document_text

REPO_ROOT = Path(__file__).resolve().parents[3]
CLI_SCRIPT = REPO_ROOT / "scripts" / "hub-brain-index.py"


class FakeEmbeddingProducer:
    """Deterministic stub embedding producer for offline RRF tests."""

    def __init__(self, vectors_by_substring: dict[str, tuple[float, ...]], default: tuple[float, ...] = (0.0, 0.0, 0.0, 1.0)) -> None:
        self.name = "fake:qwen3-embedding-0.6b"
        self._map = vectors_by_substring
        self._default = default
        self.calls = 0

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]:
        self.calls += 1
        out: list[tuple[float, ...] | None] = []
        for t in texts:
            low = t.lower()
            matched = self._default
            for key, vec in self._map.items():
                if key.lower() in low:
                    matched = vec
                    break
            norm = math.sqrt(sum(x * x for x in matched)) or 1.0
            out.append(tuple(x / norm for x in matched))
        return out


class FailingEmbeddingProducer:
    name = "failing:qwen3-embedding-0.6b"

    def embed(self, texts: Sequence[str]) -> list[tuple[float, ...] | None]:
        raise EmbeddingError("connection refused to embeddings endpoint")


def test_incremental_sha256_indexing_and_delete(tmp_path: Path) -> None:
    root = tmp_path / "docs"
    root.mkdir()
    f1 = root / "alpha.md"
    f2 = root / "beta.md"
    f1.write_text("# Alpha\nFirst document about Keycloak OAuth.\n", encoding="utf-8")
    f2.write_text("# Beta\nSecond document about OPNsense DNS.\n", encoding="utf-8")

    db = tmp_path / "brain.sqlite"
    with HubBrain(db) as brain:
        s1 = brain.index_roots([("repo", root)])
        assert s1.indexed == 2
        assert s1.updated == 0
        assert s1.skipped_unchanged == 0
        assert s1.total_docs == 2

        # File permissions enforced to 0600
        assert stat.S_IMODE(db.stat().st_mode) == 0o600

        # Second run skips all unchanged
        s2 = brain.index_roots([("repo", root)])
        assert s2.indexed == 0
        assert s2.updated == 0
        assert s2.skipped_unchanged == 2
        assert s2.total_docs == 2

        # Modify 1 doc -> updates only that doc
        f1.write_text("# Alpha\nUpdated document about Keycloak PKCE.\n", encoding="utf-8")
        s3 = brain.index_roots([("repo", root)])
        assert s3.indexed == 0
        assert s3.updated == 1
        assert s3.skipped_unchanged == 1

        # Delete 1 doc -> removed from both documents and documents_fts
        f2.unlink()
        s4 = brain.index_roots([("repo", root)], delete_missing=True)
        assert s4.deleted == 1
        assert s4.total_docs == 1

        assert brain.search("OPNsense").results == []
        assert len(brain.search("PKCE").results) == 1

    conn = sqlite3.connect(db)
    assert conn.execute("SELECT COUNT(*) FROM documents").fetchone()[0] == 1
    assert conn.execute("SELECT COUNT(*) FROM documents_fts").fetchone()[0] == 1
    conn.close()


def test_fts5_punctuation_safety_and_hybrid_rrf(tmp_path: Path) -> None:
    root = tmp_path / "kb"
    root.mkdir()
    (root / "exact.md").write_text("# Hub Gateway\nRouting for hub-mcp:443 via Keycloak.\n", encoding="utf-8")
    (root / "semantic.md").write_text("# Identity Proxy\nToken exchange and browser PKCE sign-in flow.\n", encoding="utf-8")
    (root / "unrelated.md").write_text("# Cooking Notes\nSourdough starter hydration ratio.\n", encoding="utf-8")

    producer = FakeEmbeddingProducer(
        {
            "identity proxy": (1.0, 0.0, 0.0, 0.0),
            "authentication flow": (0.98, 0.1, 0.0, 0.0),
            "hub gateway": (0.3, 0.9, 0.0, 0.0),
        }
    )

    db = tmp_path / "hybrid.sqlite"
    with HubBrain(db, embedding_producer=producer) as brain:
        stats = brain.index_roots([("kb", root)], embed=True)
        assert stats.embedded_count == 3
        assert stats.embedding_error is None

        # Punctuation / FTS5 syntax chars must never raise
        safe_resp = brain.search('hub-mcp:443 "broken (quote* [syntax]', hybrid=False)
        assert safe_resp.mode == "fts5"
        assert safe_resp.results
        assert safe_resp.results[0].rel_path == "exact.md"

        # Hybrid RRF returns semantic hit via dense vectors even with zero lexical overlap
        hybrid_resp = brain.search("authentication flow", hybrid=True, limit=3)
        assert hybrid_resp.mode == "hybrid_rrf"
        assert hybrid_resp.results[0].rel_path == "semantic.md"
        assert hybrid_resp.results[0].dense_rank == 1


def test_graceful_fallback_when_embeddings_fail(tmp_path: Path) -> None:
    root = tmp_path / "kb"
    root.mkdir()
    (root / "note.md").write_text("# Valkey\nSession caching on palapapps01.\n", encoding="utf-8")

    db = tmp_path / "fallback.sqlite"
    with HubBrain(db, embedding_producer=FailingEmbeddingProducer()) as brain:
        stats = brain.index_roots([("kb", root)], embed=True)
        assert stats.indexed == 1
        assert stats.embedding_error is not None

        # Even if an embedding row exists, search falls back cleanly to FTS5 on error
        conn = sqlite3.connect(db)
        conn.execute(
            "INSERT INTO embeddings(doc_id, model, dims, vector_blob, sha256) VALUES (?, ?, ?, ?, ?)",
            ("kb:note.md", "fake", 1, b"\x00\x00\x80?", "abc"),
        )
        conn.commit()
        conn.close()

        resp = brain.search("Valkey", hybrid=True)
        assert resp.mode == "fts5"
        assert resp.embedding_error is not None
        assert len(resp.results) == 1
        assert resp.results[0].rel_path == "note.md"


def test_sub_50ms_search_latency_200_docs(tmp_path: Path) -> None:
    root = tmp_path / "scale"
    root.mkdir()
    topics = ["keycloak", "valkey", "opnsense", "caddy", "postgresql", "proxmox", "tailscale", "prometheus"]
    for i in range(200):
        t = topics[i % len(topics)]
        (root / f"doc_{i:03d}.md").write_text(
            f"# Service Note {i} ({t})\nDetailed operational runbook covering {t} failover, TLS renewal, and monitoring {i}.\n",
            encoding="utf-8",
        )

    db = tmp_path / "scale.sqlite"
    with HubBrain(db) as brain:
        stats = brain.index_roots([("scale", root)])
        assert stats.total_docs == 200

        latencies = []
        for q in ("keycloak failover", "opnsense TLS", "postgresql monitoring", "tailscale runbook", "caddy renewal"):
            resp = brain.search(q, limit=10, hybrid=False)
            assert resp.results
            latencies.append(resp.latency_ms)

        latencies.sort()
        p50 = latencies[len(latencies) // 2]
        p95 = latencies[-1]
        assert p50 < 50.0, f"p50 too slow: {p50}ms"
        assert p95 < 50.0, f"p95 too slow: {p95}ms"


def test_secret_redaction_in_storage_and_snippets(tmp_path: Path) -> None:
    root = tmp_path / "secrets"
    root.mkdir()
    secret_doc = (
        "# Leak Check\n"
        "OPENAI_KEY sk-1234567890abcdefghijklmnop\n"
        "GH_TOKEN ghp_1234567890abcdefghijklmnop\n"
        "AWS_KEY AKIAIOSFODNN7EXAMPLE\n"
        "Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.supersecret.sig\n"
        "password=SuperSecretPassword123!\n"
        "Contact admin@example.org for access.\n"
        "-----BEGIN " + "RSA PRIVATE KEY-----\n"
        "MIIEowIBAAKCAQEAv1234567890\n"
        "-----END " + "RSA PRIVATE KEY-----\n"
    )
    (root / "leak.md").write_text(secret_doc, encoding="utf-8")

    scrubbed = scrub_document_text(secret_doc)
    for leaked in (
        "sk-1234567890abcdefghijklmnop",
        "ghp_1234567890abcdefghijklmnop",
        "AKIAIOSFODNN7EXAMPLE",
        "eyJhbGciOiJIUzI1NiJ9",
        "SuperSecretPassword123!",
        "admin@example.org",
        "MIIEowIBAAKCAQEAv1234567890",
    ):
        assert leaked not in scrubbed

    db = tmp_path / "redact.sqlite"
    with HubBrain(db) as brain:
        brain.index_roots([("sec", root)])
        raw_content = sqlite3.connect(db).execute("SELECT content FROM documents").fetchone()[0]
        hit = brain.search("Leak Check").results[0]
        for leaked in (
            "sk-1234567890abcdefghijklmnop",
            "ghp_1234567890abcdefghijklmnop",
            "AKIAIOSFODNN7EXAMPLE",
            "eyJhbGciOiJIUzI1NiJ9",
            "SuperSecretPassword123!",
            "admin@example.org",
            "MIIEowIBAAKCAQEAv1234567890",
        ):
            assert leaked not in raw_content
            assert leaked not in hit.snippet


def test_profile_jon_strict_exclusion_and_symlinks(tmp_path: Path) -> None:
    profile_dir = tmp_path / "profile" / "Jon"
    profile_dir.mkdir(parents=True)
    secret_file = profile_dir / "private_notes.md"
    secret_file.write_text("# Private\nSensitive personal journal.\n", encoding="utf-8")

    assert is_excluded_path(secret_file) is True
    assert is_excluded_path("/tmp/foo/Profile/Jon/notes.md") is True
    assert is_excluded_path("/home/dev/source/profile/Jon/bio.md") is True

    repo = tmp_path / "repo"
    repo.mkdir()
    (repo / "public.md").write_text("# Public\nSafe engineering doc.\n", encoding="utf-8")
    link = repo / "linked_private.md"
    link.symlink_to(secret_file)
    assert is_excluded_path(link) is True

    db = tmp_path / "privacy.sqlite"
    with HubBrain(db) as brain:
        stats = brain.index_roots([("repo", repo), ("priv", profile_dir)])
        assert stats.total_docs == 1
        assert stats.excluded >= 2
        assert brain.search("Sensitive personal journal").results == []
        assert len(brain.search("Safe engineering").results) == 1


def test_contradiction_and_staleness_radar(tmp_path: Path) -> None:
    root = tmp_path / "hub"
    decisions = root / "docs" / "decisions"
    specs = root / "docs" / "specs"
    decisions.mkdir(parents=True)
    specs.mkdir(parents=True)

    (root / "ledger.md").write_text(
        "---\nexpires: 2026-01-15\n---\n# Wave Ledger\nLive ref central-hub-app abc1234 needs sync.\n",
        encoding="utf-8",
    )
    (decisions / "D-0099-gateway.md").write_text(
        "---\nstatus: proposed\n---\n# D-0099 Gateway Design\nProposed ADR text.\n",
        encoding="utf-8",
    )
    (specs / "SPEC-0042-auth.md").write_text(
        "---\nstatus: accepted\n---\n# SPEC-0042 Auth\nAccepted spec.\n",
        encoding="utf-8",
    )
    (specs / "SPEC-0042-auth-mirror.md").write_text(
        "---\nstatus: deprecated\n---\n# SPEC-0042 Auth Mirror\nConflicting status.\n",
        encoding="utf-8",
    )

    db = tmp_path / "radar.sqlite"
    with HubBrain(db) as brain:
        brain.index_roots([("hub", root)])
        report = brain.scan_radar(
            live_heads={"central-hub-app": "d8d15709"},
            now=datetime.datetime(2026, 12, 27, tzinfo=datetime.timezone.utc),
        )
        assert report.summary["expired_ledger_items"] == 1
        assert report.expired_ledger_items[0]["date"] == "2026-01-15"

        assert report.summary["stale_shas"] == 1
        assert report.stale_shas[0]["mentioned_sha"] == "abc1234"
        assert report.stale_shas[0]["live_head"] == "d8d15709"

        assert report.summary["proposed_adrs"] == 1
        assert report.proposed_adrs[0]["rel_path"].endswith("D-0099-gateway.md")

        assert report.summary["contradictions"] == 1
        assert report.contradictions[0]["id"] == "SPEC-0042"


def test_cli_smoke_json_and_0600(tmp_path: Path) -> None:
    root = tmp_path / "sample"
    root.mkdir()
    (root / "readme.md").write_text("# Sample Hub\nTesting CLI indexer with FTS5.\n", encoding="utf-8")
    db = tmp_path / "cli.sqlite"

    proc = subprocess.run(
        [
            sys.executable,
            str(CLI_SCRIPT),
            "--db",
            str(db),
            "--root",
            f"sample={root}",
            "--query",
            "FTS5",
            "--benchmark",
            "--radar",
            "--json",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    payload = json.loads(proc.stdout)
    assert payload["index"]["indexed"] == 1
    assert payload["query"]["results"][0]["rel_path"] == "readme.md"
    assert payload["benchmark"]["p95_ms"] < 50.0
    assert "summary" in payload["radar"]
    assert stat.S_IMODE(db.stat().st_mode) == 0o600


def test_cli_include_transcripts_indexes_jsonl_and_excludes_sensitive(tmp_path: Path) -> None:
    docs = tmp_path / "docs"
    docs.mkdir()
    (docs / "note.md").write_text("# Doc\nGeneral hub architecture.\n", encoding="utf-8")

    transcripts = tmp_path / "transcripts"
    transcripts.mkdir()
    fake_secret = "sk-" + "A" * 24
    (transcripts / "session-001.jsonl").write_text(
        json.dumps({"role": "user", "text": f"UniqueTranscriptToken99 token={fake_secret}"}) + "\n",
        encoding="utf-8",
    )
    # Sensitive directories/paths must never be indexed
    for bad_dir in (".ssh", ".aws", ".gnupg", ".kube"):
        d = transcripts / bad_dir
        d.mkdir()
        (d / "leak.jsonl").write_text(f"ShouldNeverAppear_{bad_dir.strip('.')}\n", encoding="utf-8")
    profile_jon = transcripts / "profile" / "Jon"
    profile_jon.mkdir(parents=True)
    (profile_jon / "private.jsonl").write_text("ShouldNeverAppearProfileJon\n", encoding="utf-8")

    db = tmp_path / "brain-transcripts.sqlite"
    proc = subprocess.run(
        [
            sys.executable,
            str(CLI_SCRIPT),
            "--db",
            str(db),
            "--root",
            f"docs={docs}",
            "--include-transcripts",
            "--transcripts-dir",
            str(transcripts),
            "--query",
            "UniqueTranscriptToken99",
            "--json",
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    payload = json.loads(proc.stdout)
    assert payload["transcripts_index"]["indexed"] == 1
    hits = payload["query"]["results"]
    assert len(hits) == 1
    assert hits[0]["source"] == "transcripts"
    assert hits[0]["rel_path"] == "session-001.jsonl"
    assert fake_secret not in hits[0]["snippet"]

    with HubBrain(db) as brain:
        assert brain.search("ShouldNeverAppear_ssh").results == []
        assert brain.search("ShouldNeverAppear_aws").results == []
        assert brain.search("ShouldNeverAppear_gnupg").results == []
        assert brain.search("ShouldNeverAppear_kube").results == []
        assert brain.search("ShouldNeverAppearProfileJon").results == []
