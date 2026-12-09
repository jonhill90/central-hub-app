"""Tests for `loop-engine rag-sync` (unit + real loopback `make_server` + `SqliteRagStore` integration)."""

from __future__ import annotations

import contextlib
import http.server
import json
import os
import socket
import subprocess
import sys
import threading
from pathlib import Path

import pytest
from conftest import SERVICE

from loop_engine.api import make_server
from loop_engine.checkpoint import CheckpointStore
from loop_engine.cli import main as cli_main
from loop_engine.rag_store import SqliteRagStore, source_prior
from loop_engine.rag_sync import (
    RagIngestClient,
    RootSpec,
    extract_title,
    format_source_ref,
    walk_root,
)

ADMIN_TOKEN = "rag-sync-admin-" + "a" * 24
WORKER_TOKEN = "rag-sync-worker-" + "w" * 24
WRONG_TOKEN = "rag-sync-wrong-" + "z" * 24
RAW_KEY = "sk-ant-api03-" + "Qx7" * 20  # credential-like test string; never echoed anywhere


@contextlib.contextmanager
def run_rag_server(tmp_path: Path, *, enable_rag: bool = True, worker_token: str | None = None):
    db_path = str(tmp_path / "loop.sqlite")
    CheckpointStore(db_path).close()
    rag_path = str(tmp_path / "rag.sqlite")
    rag_factory = (lambda: SqliteRagStore(rag_path)) if enable_rag else None
    server = make_server(
        lambda: CheckpointStore(db_path),
        "127.0.0.1",
        0,
        ADMIN_TOKEN,
        rag_factory=rag_factory,
        worker_token=worker_token,
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address[:2]
    try:
        yield f"http://{host}:{port}", rag_path
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()


def _write_token_file(tmp_path: Path, token: str, name: str = "token") -> Path:
    path = tmp_path / name
    path.write_text(f"  {token}\n", encoding="utf-8")
    return path


def _free_closed_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


# --- Unit tests: source_ref, title extraction, directory walking -------------------------------------------------------


def test_format_source_ref_matches_source_prior():
    assert format_source_ref("central-hub:", "docs/decisions/0046-vps.md") == "central-hub:docs/decisions/0046-vps.md"
    assert format_source_ref("central-hub:docs", "decisions/0046-vps.md") == "central-hub:docs/decisions/0046-vps.md"
    assert format_source_ref("central-hub", "docs/decisions/0046-vps.md") == "central-hub/docs/decisions/0046-vps.md"
    assert format_source_ref("central-hub/", "docs/decisions/0046-vps.md") == "central-hub/docs/decisions/0046-vps.md"
    assert (
        format_source_ref("agent-notebook:", "01-notes/01a-atomic/n.md")
        == "agent-notebook:01-notes/01a-atomic/n.md"
    )
    assert source_prior(format_source_ref("central-hub:", "docs/decisions/0046-vps.md")) == 1.25
    assert source_prior(format_source_ref("central-hub", "docs/runbooks/deploy.md")) == 1.25
    assert source_prior(format_source_ref("agent-notebook:", "01-notes/01a-atomic/n.md")) == 1.25
    assert source_prior(format_source_ref("agent-notebook:", "01-notes/01r-research/r.md")) == 0.75
    assert source_prior(format_source_ref("agent-notebook:", "04-resources/04r-repos/x.md")) == 0.5
    assert source_prior(format_source_ref("misc", "notes/plain.md")) == 1.0


def test_extract_title_precedence_and_edge_cases():
    # Front-matter title wins over H1 and stem
    doc_fm = "---\nid: D-0046\ntitle: Canonical Front Matter Title\n---\n# Body Heading\nText.\n"
    assert extract_title(doc_fm, "0046-slug") == "Canonical Front Matter Title"

    # Quoted YAML strings (double and single quotes)
    doc_dq = '---\ntitle: "Quoted: Title with \\"Escapes\\" and \\\\slash"\n---\nBody\n'
    assert extract_title(doc_dq, "stem") == 'Quoted: Title with "Escapes" and \\slash'

    doc_sq = "---\ntitle: 'Operator''s Runbook'\n---\nBody\n"
    assert extract_title(doc_sq, "stem") == "Operator's Runbook"

    # Empty/null YAML title falls back to first H1, ignoring fenced code comments
    doc_fence = (
        "---\ntitle: \"\"\n---\n"
        "```bash\n# shell comment not a title\n```\n"
        "~~~python\n# another comment\n~~~\n"
        "## Subheading ignored\n"
        "# Real Heading ###\n"
    )
    assert extract_title(doc_fence, "fallback-stem") == "Real Heading"

    # Preserves '#' inside title like C#
    assert extract_title("# C# Guide ##\nBody\n", "stem") == "C# Guide"
    assert extract_title("# C#\nBody\n", "stem") == "C#"

    # Falls back to file stem when neither front-matter title nor H1 exists
    assert extract_title("## Only Subheading\nPlain paragraph.\n", "0046-vps-secrets") == "0046-vps-secrets"

    # BOM and long title truncation (<= 512 chars)
    long_title = "T" * 700
    extracted = extract_title(f"\ufeff---\ntitle: {long_title}\n---\nBody\n", "stem")
    assert extracted is not None and len(extracted) == 512


def test_walk_root_deterministic_ignores_hidden_and_refuses_escaping_symlinks(tmp_path: Path):
    root = tmp_path / "corpus"
    outside = tmp_path / "outside"
    (root / "b").mkdir(parents=True)
    (root / "a").mkdir(parents=True)
    (root / ".git").mkdir()
    (root / ".obsidian").mkdir()
    outside.mkdir()

    (root / "b" / "second.md").write_text("# Second\nBody\n", encoding="utf-8")
    (root / "a" / "first.md").write_text("# First\nBody\n", encoding="utf-8")
    (root / "a" / "ignore.txt").write_text("plain text", encoding="utf-8")
    (root / "a" / ".hidden.md").write_text("# Hidden file", encoding="utf-8")
    (root / ".git" / "ignored.md").write_text("# Git internal", encoding="utf-8")
    (root / ".obsidian" / "workspace.md").write_text("# Obsidian internal", encoding="utf-8")

    # Outside file and escaping symlinks (file symlink + dir symlink + broken symlink)
    secret_file = outside / "outside-secret.md"
    secret_file.write_text("# Outside Secret\nNever read this.\n", encoding="utf-8")
    (root / "escape.md").symlink_to(secret_file)
    (root / "escape-dir").symlink_to(outside, target_is_directory=True)
    (root / "broken.md").symlink_to(outside / "does-not-exist.md")

    # Safe in-root symlink to an in-root markdown file
    (root / "a" / "alias.md").symlink_to(root / "a" / "first.md")

    files, skipped = walk_root(RootSpec(prefix="docs:", directory=root))
    assert [f.rel_posix for f in files] == ["a/alias.md", "a/first.md", "b/second.md"]
    assert [f.source_ref for f in files] == ["docs:a/alias.md", "docs:a/first.md", "docs:b/second.md"]
    # escape.md and broken.md are counted as skipped_invalid; escape-dir and hidden dirs are pruned
    assert skipped == 2
    assert all("outside-secret" not in str(f.path) for f in files)


# --- CLI usage & fail-closed validation (exit 2) -----------------------------------------------------------------------


def test_usage_errors_fail_closed_with_exit_2(tmp_path: Path, capsys, monkeypatch):
    corpus = tmp_path / "docs"
    corpus.mkdir()
    (corpus / "a.md").write_text("# Doc\nHello world.\n", encoding="utf-8")
    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)
    empty_token_file = tmp_path / "empty-token"
    empty_token_file.write_text("   \n", encoding="utf-8")
    not_a_dir = tmp_path / "plain.txt"
    not_a_dir.write_text("x", encoding="utf-8")
    monkeypatch.delenv("MISSING_RAG_TOKEN", raising=False)
    monkeypatch.setenv("RAG_TOKEN_VAR", ADMIN_TOKEN)

    bad_invocations = [
        # Missing --root
        ["rag-sync", "--url", "http://127.0.0.1:8090", "--token-file", str(token_file)],
        # Malformed --root
        ["rag-sync", "--dry-run", "--root", "no-equals-sign"],
        ["rag-sync", "--dry-run", "--root", f"={corpus}"],
        ["rag-sync", "--dry-run", "--root", f"p={tmp_path / 'nope'}"],
        ["rag-sync", "--dry-run", "--root", f"p={not_a_dir}"],
        # Missing --url without --dry-run
        ["rag-sync", "--token-file", str(token_file), "--root", f"p={corpus}"],
        # Bad URL scheme / userinfo / query
        ["rag-sync", "--url", "ftp://127.0.0.1:8090", "--token-file", str(token_file), "--root", f"p={corpus}"],
        ["rag-sync", "--url", "file:///etc/passwd", "--token-file", str(token_file), "--root", f"p={corpus}"],
        ["rag-sync", "--url", "http://user:pw@127.0.0.1:8090", "--token-file", str(token_file), "--root", f"p={corpus}"],
        ["rag-sync", "--url", "http://127.0.0.1:8090?x=1", "--token-file", str(token_file), "--root", f"p={corpus}"],
        ["rag-sync", "--dry-run", "--url", "ftp://127.0.0.1:8090", "--root", f"p={corpus}"],
        # Missing or conflicting token sources
        ["rag-sync", "--url", "http://127.0.0.1:8090", "--root", f"p={corpus}"],
        [
            "rag-sync",
            "--url",
            "http://127.0.0.1:8090",
            "--token-file",
            str(token_file),
            "--token-env",
            "RAG_TOKEN_VAR",
            "--root",
            f"p={corpus}",
        ],
        # Unreadable/empty token file or bad/missing env var
        ["rag-sync", "--url", "http://127.0.0.1:8090", "--token-file", str(tmp_path / "none"), "--root", f"p={corpus}"],
        ["rag-sync", "--url", "http://127.0.0.1:8090", "--token-file", str(empty_token_file), "--root", f"p={corpus}"],
        ["rag-sync", "--url", "http://127.0.0.1:8090", "--token-env", "not-an-env-var!", "--root", f"p={corpus}"],
        ["rag-sync", "--url", "http://127.0.0.1:8090", "--token-env", "MISSING_RAG_TOKEN", "--root", f"p={corpus}"],
        # Invalid numeric bounds
        ["rag-sync", "--dry-run", "--timeout", "0", "--root", f"p={corpus}"],
        ["rag-sync", "--dry-run", "--max-chars", "0", "--root", f"p={corpus}"],
    ]

    for argv in bad_invocations:
        rc = cli_main(argv)
        out = capsys.readouterr()
        assert rc == 2, (argv, out)
        assert ADMIN_TOKEN not in out.out and ADMIN_TOKEN not in out.err


# --- Integration tests against real `make_server` + `SqliteRagStore` ---------------------------------------------------


def test_sync_creates_then_is_idempotent_on_second_run(tmp_path: Path, capsys):
    corpus = tmp_path / "repo"
    (corpus / "docs" / "decisions").mkdir(parents=True)
    (corpus / "docs" / "decisions" / "0046-vps.md").write_text(
        "---\ntitle: VPS Secrets Policy\n---\n# Ignored\nVPS secrets stay on host.\n",
        encoding="utf-8",
    )
    (corpus / "docs" / "overview.md").write_text(
        "# Platform Overview\nCentral Hub coordinates declarative loops.\n",
        encoding="utf-8",
    )
    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)

    with run_rag_server(tmp_path) as (url, rag_path):
        # First sync: creates both documents
        rc1 = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-file",
            str(token_file),
            "--root",
            f"central-hub:={corpus}",
            "--json",
        ])
        out1 = capsys.readouterr()
        assert rc1 == 0, out1.err
        summary1 = json.loads(out1.out)
        assert summary1 == {
            "created": 2,
            "unchanged": 0,
            "skipped_credential": 0,
            "skipped_oversize": 0,
            "skipped_invalid": 0,
            "failed": 0,
            "total": 2,
        }
        assert "\n" not in out1.out.strip()  # compact single-line JSON

        # Second sync: 100% idempotent
        rc2 = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-file",
            str(token_file),
            "--root",
            f"central-hub:={corpus}",
            "--json",
        ])
        out2 = capsys.readouterr()
        assert rc2 == 0, out2.err
        summary2 = json.loads(out2.out)
        assert summary2 == {
            "created": 0,
            "unchanged": 2,
            "skipped_credential": 0,
            "skipped_oversize": 0,
            "skipped_invalid": 0,
            "failed": 0,
            "total": 2,
        }

        # Verify stored rows and extracted titles directly in SqliteRagStore
        with SqliteRagStore(rag_path) as store:
            rows = store._db.execute(
                "SELECT source_ref, title FROM rag_documents ORDER BY source_ref"
            ).fetchall()
            chunk_count = store._db.execute("SELECT COUNT(*) FROM rag_chunks").fetchone()[0]
        assert rows == [
            ("central-hub:docs/decisions/0046-vps.md", "VPS Secrets Policy"),
            ("central-hub:docs/overview.md", "Platform Overview"),
        ]
        assert chunk_count == 2


def test_credential_oversize_empty_non_utf8_and_escaping_symlink_skipped_cleanly(tmp_path: Path, capsys):
    corpus = tmp_path / "docs"
    outside = tmp_path / "outside"
    corpus.mkdir()
    outside.mkdir()

    (corpus / "01-good.md").write_text("# Good Doc\nClean platform documentation.\n", encoding="utf-8")
    (corpus / "02-cred.md").write_text(f"# Cred Doc\nLeaked token {RAW_KEY} in example.\n", encoding="utf-8")
    (corpus / "03-oversize.md").write_text("# Big\n" + ("word " * 80), encoding="utf-8")
    (corpus / "04-empty.md").write_text("   \n\t\r\n", encoding="utf-8")
    (corpus / "05-binary.md").write_bytes(b"\xff\xfe\x00invalid-utf8")
    (corpus / "06-nul.md").write_text("# Nul\nhas \x00 byte", encoding="utf-8")
    (corpus / "07-good-after.md").write_text("# After Bad\nStill ingested after skips.\n", encoding="utf-8")

    # Escaping symlink must never be read or sent
    outside_secret = outside / "outside.md"
    outside_secret.write_text("# Outside\nTOP_SECRET_OUTSIDE_SENTINEL\n", encoding="utf-8")
    (corpus / "08-escape.md").symlink_to(outside_secret)
    (corpus / "09-escape-dir").symlink_to(outside, target_is_directory=True)

    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)

    with run_rag_server(tmp_path) as (url, rag_path):
        rc = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-file",
            str(token_file),
            "--root",
            f"central-hub:docs={corpus}",
            "--max-chars",
            "120",
            "--json",
        ])
        out = capsys.readouterr()
        assert rc == 0, out.err
        assert RAW_KEY not in out.out and RAW_KEY not in out.err
        assert ADMIN_TOKEN not in out.out and ADMIN_TOKEN not in out.err
        summary = json.loads(out.out)
        assert summary == {
            "created": 2,
            "unchanged": 0,
            "skipped_credential": 1,
            "skipped_oversize": 1,
            "skipped_invalid": 4,  # empty + binary + nul + escaping symlink
            "failed": 0,
            "total": 8,
        }

        with SqliteRagStore(rag_path) as store:
            refs = [
                r[0]
                for r in store._db.execute("SELECT source_ref FROM rag_documents ORDER BY source_ref").fetchall()
            ]
            contents = [r[0] for r in store._db.execute("SELECT content FROM rag_chunks").fetchall()]
        assert refs == ["central-hub:docs/01-good.md", "central-hub:docs/07-good-after.md"]
        assert all("TOP_SECRET_OUTSIDE_SENTINEL" not in c for c in contents)
        assert all(RAW_KEY not in c for c in contents)


def test_server_side_oversize_400_and_413_classified_as_skipped_oversize(tmp_path: Path, capsys):
    corpus = tmp_path / "docs"
    corpus.mkdir()
    # Longer than api.py's RAG_TEXT_MAX (200_000) but under client's overridden --max-chars
    (corpus / "huge.md").write_text("# Huge\n" + ("a" * 205_000), encoding="utf-8")
    (corpus / "ok.md").write_text("# Ok\nSmall valid document.\n", encoding="utf-8")
    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)

    with run_rag_server(tmp_path) as (url, _):
        rc = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-file",
            str(token_file),
            "--root",
            f"docs={corpus}",
            "--max-chars",
            "250000",
            "--json",
        ])
        out = capsys.readouterr()
        assert rc == 0, out.err
        summary = json.loads(out.out)
        assert summary["created"] == 1
        assert summary["skipped_oversize"] == 1
        assert summary["failed"] == 0


def test_source_ref_prefixes_boost_canonical_docs_in_rag_search(tmp_path: Path, capsys):
    hub_repo = tmp_path / "central-hub"
    notebook = tmp_path / "agent-notebook"
    (hub_repo / "docs" / "decisions").mkdir(parents=True)
    (notebook / "01-notes" / "01r-research").mkdir(parents=True)
    (notebook / "04-resources" / "04r-repos").mkdir(parents=True)

    shared_body = (
        "Tailscale Split DNS forwards private hostnames to OPNsense Unbound overrides "
        "while Cloudflare serves ACME DNS-01 wildcard challenges only."
    )
    (hub_repo / "docs" / "decisions" / "0046-dns.md").write_text(
        f"---\ntitle: Private DNS Decision\n---\n{shared_body}\n", encoding="utf-8"
    )
    (notebook / "01-notes" / "01r-research" / "dns-notes.md").write_text(
        f"# DNS Research\n{shared_body}\n", encoding="utf-8"
    )
    (notebook / "04-resources" / "04r-repos" / "dns-repo.md").write_text(
        f"# DNS Repo Link\n{shared_body}\n", encoding="utf-8"
    )
    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)

    with run_rag_server(tmp_path) as (url, rag_path):
        rc = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-file",
            str(token_file),
            "--root",
            f"central-hub:={hub_repo}",
            "--root",
            f"agent-notebook:={notebook}",
            "--json",
        ])
        out = capsys.readouterr()
        assert rc == 0, out.err
        assert json.loads(out.out)["created"] == 3

        with SqliteRagStore(rag_path) as store:
            result = store.search("Tailscale Split DNS OPNsense Unbound", limit=5)
        assert [h.source_ref for h in result.hits] == [
            "central-hub:docs/decisions/0046-dns.md",
            "agent-notebook:01-notes/01r-research/dns-notes.md",
            "agent-notebook:04-resources/04r-repos/dns-repo.md",
        ]
        assert result.hits[0].score > result.hits[1].score > result.hits[2].score


def test_bad_token_401_and_403_and_503_and_transport_error_fail_closed_without_leaking_token(
    tmp_path: Path, capsys, monkeypatch
):
    corpus = tmp_path / "docs"
    corpus.mkdir()
    (corpus / "doc.md").write_text("# Doc\nSome content.\n", encoding="utf-8")

    # 401 with bad token via --token-env
    monkeypatch.setenv("RAG_SYNC_BAD_TOKEN", WRONG_TOKEN)
    with run_rag_server(tmp_path, worker_token=WORKER_TOKEN) as (url, _):
        rc401 = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-env",
            "RAG_SYNC_BAD_TOKEN",
            "--root",
            f"docs={corpus}",
            "--json",
        ])
        out401 = capsys.readouterr()
        assert rc401 == 1
        assert json.loads(out401.out)["failed"] == 1
        assert "http_401" in out401.err
        assert WRONG_TOKEN not in out401.out and WRONG_TOKEN not in out401.err

        # 403 with worker token (not permitted on /workbench/rag/ingest)
        worker_file = _write_token_file(tmp_path, WORKER_TOKEN, name="worker-token")
        rc403 = cli_main([
            "rag-sync",
            "--url",
            url,
            "--token-file",
            str(worker_file),
            "--root",
            f"docs={corpus}",
            "--json",
        ])
        out403 = capsys.readouterr()
        assert rc403 == 1
        assert json.loads(out403.out)["failed"] == 1
        assert "http_403" in out403.err
        assert WORKER_TOKEN not in out403.out and WORKER_TOKEN not in out403.err

    # 503 when server has RAG disabled
    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)
    with run_rag_server(tmp_path, enable_rag=False) as (url_no_rag, _):
        rc503 = cli_main([
            "rag-sync",
            "--url",
            url_no_rag,
            "--token-file",
            str(token_file),
            "--root",
            f"docs={corpus}",
            "--json",
        ])
        out503 = capsys.readouterr()
        assert rc503 == 1
        assert json.loads(out503.out)["failed"] == 1
        assert "http_503" in out503.err
        assert ADMIN_TOKEN not in out503.out and ADMIN_TOKEN not in out503.err

    # Transport error against closed loopback port
    closed_port = _free_closed_port()
    rc_conn = cli_main([
        "rag-sync",
        "--url",
        f"http://127.0.0.1:{closed_port}",
        "--token-file",
        str(token_file),
        "--timeout",
        "2",
        "--root",
        f"docs={corpus}",
        "--json",
    ])
    out_conn = capsys.readouterr()
    assert rc_conn == 1
    assert json.loads(out_conn.out)["failed"] == 1
    assert "transport_error:" in out_conn.err
    assert ADMIN_TOKEN not in out_conn.out and ADMIN_TOKEN not in out_conn.err

    # Client repr never contains token
    client = RagIngestClient("http://127.0.0.1:8090", ADMIN_TOKEN)
    assert ADMIN_TOKEN not in repr(client)


def test_redirect_is_refused_and_never_followed(tmp_path: Path, capsys):
    corpus = tmp_path / "docs"
    corpus.mkdir()
    (corpus / "doc.md").write_text("# Doc\nBody.\n", encoding="utf-8")
    token_file = _write_token_file(tmp_path, ADMIN_TOKEN)
    seen_paths: list[str] = []

    class RedirectHandler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            seen_paths.append(self.path)
            self.send_response(302)
            self.send_header("Location", "/stolen-target")
            self.end_headers()

        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RedirectHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address[:2]
    try:
        rc = cli_main([
            "rag-sync",
            "--url",
            f"http://{host}:{port}",
            "--token-file",
            str(token_file),
            "--root",
            f"docs={corpus}",
            "--json",
        ])
        out = capsys.readouterr()
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    assert rc == 1
    assert seen_paths == ["/workbench/rag/ingest"]
    assert json.loads(out.out)["failed"] == 1
    assert "http_302" in out.err
    assert ADMIN_TOKEN not in out.out and ADMIN_TOKEN not in out.err


def test_dry_run_makes_zero_http_calls(tmp_path: Path, capsys):
    corpus = tmp_path / "docs"
    corpus.mkdir()
    (corpus / "a.md").write_text("# A\nFirst doc.\n", encoding="utf-8")
    (corpus / "b.md").write_text("# B\nSecond doc.\n", encoding="utf-8")
    (corpus / "empty.md").write_text("   \n", encoding="utf-8")
    (corpus / "big.md").write_text("x" * 200, encoding="utf-8")

    requests_received: list[str] = []

    class CountingHandler(http.server.BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            requests_received.append(self.path)
            self.send_response(500)
            self.end_headers()

        def log_message(self, format: str, *args) -> None:  # noqa: A002
            return

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), CountingHandler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address[:2]
    try:
        # Works without --url or token
        rc1 = cli_main([
            "rag-sync",
            "--dry-run",
            "--max-chars",
            "100",
            "--root",
            f"docs={corpus}",
            "--json",
        ])
        out1 = capsys.readouterr()
        assert rc1 == 0, out1.err
        data1 = json.loads(out1.out)
        assert data1["dry_run"] is True
        assert data1["would_send"] == 2
        assert data1["skipped_invalid"] == 1
        assert data1["skipped_oversize"] == 1
        assert data1["created"] == 0
        assert data1["unchanged"] == 0
        assert data1["failed"] == 0
        assert data1["total"] == 4

        # Even when --url is given, makes zero HTTP requests
        rc2 = cli_main([
            "rag-sync",
            "--url",
            f"http://{host}:{port}",
            "--dry-run",
            "--max-chars",
            "100",
            "--root",
            f"docs={corpus}",
        ])
        out2 = capsys.readouterr()
        assert rc2 == 0, out2.err
        assert "would_send=2" in out2.out
    finally:
        server.shutdown()
        thread.join(timeout=5)
        server.server_close()

    assert requests_received == []


def test_subprocess_cli_entrypoint_end_to_end(tmp_path: Path):
    corpus = tmp_path / "docs"
    corpus.mkdir()
    (corpus / "readme.md").write_text("# Entrypoint Test\nSubprocess sync body.\n", encoding="utf-8")

    with run_rag_server(tmp_path) as (url, _):
        env = {
            **os.environ,
            "PYTHONPATH": str(SERVICE / "src"),
            "LOOP_ENGINE_RAG_TOKEN": ADMIN_TOKEN,
        }
        proc = subprocess.run(
            [
                sys.executable,
                "-B",
                "-m",
                "loop_engine",
                "rag-sync",
                "--url",
                url,
                "--token-env",
                "LOOP_ENGINE_RAG_TOKEN",
                "--root",
                f"central-hub:docs={corpus}",
                "--json",
            ],
            capture_output=True,
            text=True,
            env=env,
            cwd=SERVICE,
        )
        assert proc.returncode == 0, proc.stdout + proc.stderr
        assert json.loads(proc.stdout) == {
            "created": 1,
            "unchanged": 0,
            "skipped_credential": 0,
            "skipped_oversize": 0,
            "skipped_invalid": 0,
            "failed": 0,
            "total": 1,
        }
        assert ADMIN_TOKEN not in proc.stdout and ADMIN_TOKEN not in proc.stderr
