"""Tests for W26-S1 Event-Driven Feature Intake (`loop_engine.intake` + HTTP API)."""

from __future__ import annotations

import json
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pytest

from loop_engine import api, intake
from loop_engine.intake import IntakeInvalid, IntakeStore, classify_deterministic, classify_intake


class _DummyCheckpointStore:
    def close(self) -> None:
        pass


def _start_api_server(
    tmp_path: Path,
    *,
    token: str = "test-bearer-token-123456",
    mcp_token: str | None = None,
    with_intake: bool = True,
) -> tuple[ThreadingHTTPServer, str, Path]:
    db_path = tmp_path / "intake.sqlite"
    intake_factory = (lambda: IntakeStore(db_path)) if with_intake else None
    handler_cls = api.make_handler(
        store_factory=_DummyCheckpointStore,  # type: ignore[arg-type]
        token=token,
        quiet=True,
        mcp_token=mcp_token,
        intake_factory=intake_factory,
    )
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler_cls)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    host, port = server.server_address
    return server, f"http://{host}:{port}", db_path


def _http_json(
    url: str,
    *,
    method: str = "GET",
    body: dict | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Accept": "application/json", **(headers or {})}
    if data is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def test_deterministic_classifier_fast_and_accurate() -> None:
    start = time.perf_counter()
    for _ in range(100):
        res = classify_deterministic("Fix OAuth token validation", "Prevent secret leak in RBAC auth flow", ["security"])
    elapsed_ms = ((time.perf_counter() - start) / 100.0) * 1000.0
    assert elapsed_ms < 5.0, f"expected <5ms per classification, got {elapsed_ms:.3f}ms"
    assert res.category == "security"
    assert res.route == "security-review"
    assert res.classifier_mode == "deterministic"
    assert 0.0 < res.confidence <= 1.0

    mcp_res = classify_deterministic("Add hub-mcp tool", "Expose intake_list via streamable-http MCP", [])
    assert mcp_res.category == "mcp"
    assert mcp_res.route == "hub-mcp"

    ui_res = classify_deterministic("Dashboard button layout", "Update React CSS modal alignment", [])
    assert ui_res.category == "ui"
    assert ui_res.route == "web"


@pytest.mark.parametrize(
    "bad_payload",
    [
        {"title": "", "prompt": "valid prompt", "source_harness": "agy"},
        {"title": "valid title", "prompt": "   ", "source_harness": "agy"},
        {"title": "x" * 201, "prompt": "valid", "source_harness": "agy"},
        {"title": "valid", "prompt": "x" * 8001, "source_harness": "agy"},
        {"title": "valid", "prompt": "valid", "source_harness": "agy", "priority": "p9"},
        {"title": "valid", "prompt": "valid", "source_harness": "bad harness!"},
        {"title": "valid", "prompt": "valid", "source_harness": "agy", "extra": 1},
        {"title": "valid", "prompt": "leak sk-1234567890abcdef", "source_harness": "agy"},
        {"title": "token ghp_1234567890abcdef1234", "prompt": "valid", "source_harness": "agy"},
        {"title": "valid", "prompt": "key AKIAIOSFODNN7EXAMPLE", "source_harness": "agy"},
        {"title": "valid", "prompt": "-----BEGIN " + "RSA PRIVATE KEY-----\nabc", "source_harness": "agy"},
    ],
)
def test_validation_and_secret_rejection(bad_payload: dict) -> None:
    with pytest.raises(IntakeInvalid):
        intake.validate_intake_payload(bad_payload)


def test_sqlite_wal_persistence_and_immediate_event(tmp_path: Path) -> None:
    db_path = tmp_path / "intake.sqlite"
    store = IntakeStore(db_path)
    try:
        journal = store._conn.execute("PRAGMA journal_mode").fetchone()[0]
        assert journal.lower() == "wal"

        result = store.submit(
            {
                "title": "Add Terraform DNS check",
                "prompt": "Validate tofu dns records in CI",
                "source_harness": "codex",
                "target_repo": "central-hub",
                "priority": "p1",
                "tags": ["infra", "ci"],
            },
            actor="mcp:alice",
        )
        item = result["item"]
        event = result["event"]
        assert item["intake_id"].startswith("intk-")
        assert item["status"] == "new"
        assert item["category"] == "infra"
        assert item["classifier_mode"] == "deterministic"
        assert item["actor"] == "mcp:alice"
        assert event["event_id"].startswith("ievt-")
        assert event["intake_id"] == item["intake_id"]
        assert event["event_type"] == "submitted"

        events = store.list_events(item["intake_id"])
        assert len(events) == 1
        assert events[0]["event_id"] == event["event_id"]

        listed = store.list_items(source_harness="codex", status="new", limit=10)
        assert listed["count"] == 1
        assert listed["items"][0]["intake_id"] == item["intake_id"]
    finally:
        store.close()


def test_system1_hook_success_and_fail_open() -> None:
    class _OkHandler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            body = json.dumps({"category": "custom-sys1", "route": "fast-lane", "confidence": 0.94}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _OkHandler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        host, port = srv.server_address
        ok = classify_intake("New feature", "Add endpoint", system1_url=f"http://{host}:{port}/classify", timeout=0.5)
        assert ok.classifier_mode == "system1"
        assert ok.category == "custom-sys1"
        assert ok.route == "fast-lane"
        assert ok.confidence == 0.94
    finally:
        srv.shutdown()
        srv.server_close()

    # Unreachable endpoint fails open cleanly to deterministic local classifier.
    fallback = classify_intake(
        "Fix bug",
        "Crash on timeout",
        system1_url="http://127.0.0.1:9/unreachable",
        timeout=0.2,
    )
    assert fallback.classifier_mode == "deterministic"
    assert fallback.category == "bugfix"


def test_http_api_round_trip_and_mcp_token_gating(tmp_path: Path) -> None:
    token = "admin-token-0123456789"
    mcp_token = "mcp-token-0123456789ab"
    server, base_url, _ = _start_api_server(tmp_path, token=token, mcp_token=mcp_token, with_intake=True)
    try:
        auth_headers = {"Authorization": f"Bearer {token}", "X-Central-Hub-Actor": "web:jon"}
        status, created = _http_json(
            f"{base_url}/api/v1/intake",
            method="POST",
            body={
                "title": "Add intake UI card",
                "prompt": "Show recent intake items on dashboard",
                "source_harness": "agy",
                "priority": "p1",
                "tags": ["ui"],
            },
            headers=auth_headers,
        )
        assert status == 201
        assert created["item"]["intake_id"].startswith("intk-")
        assert created["event"]["event_type"] == "submitted"

        # Secret literal rejected with 400.
        bad_status, bad_body = _http_json(
            f"{base_url}/api/v1/intake",
            method="POST",
            body={"title": "Oops", "prompt": "ghp_1234567890abcdef12345", "source_harness": "agy"},
            headers=auth_headers,
        )
        assert bad_status == 400
        assert "secret" in bad_body["error"].lower()
        assert "ghp_" not in bad_body["error"]

        # GET lists items with filtering.
        get_status, listed = _http_json(
            f"{base_url}/api/v1/intake?status=new&source_harness=agy&limit=10",
            headers={"Authorization": f"Bearer {mcp_token}"},
        )
        assert get_status == 200
        assert listed["count"] == 1
        assert listed["items"][0]["intake_id"] == created["item"]["intake_id"]

        # MCP token POST without verified mcp:* actor is rejected 403.
        mcp_no_actor, _ = _http_json(
            f"{base_url}/api/v1/intake",
            method="POST",
            body={"title": "From mcp", "prompt": "Create spec doc", "source_harness": "claude"},
            headers={"Authorization": f"Bearer {mcp_token}"},
        )
        assert mcp_no_actor == 403

        # MCP token POST with verified mcp:* actor succeeds 201.
        mcp_ok, mcp_created = _http_json(
            f"{base_url}/api/v1/intake",
            method="POST",
            body={"title": "From mcp", "prompt": "Create spec doc", "source_harness": "claude"},
            headers={"Authorization": f"Bearer {mcp_token}", "X-Central-Hub-Actor": "mcp:alice"},
        )
        assert mcp_ok == 201
        assert mcp_created["item"]["actor"] == "mcp:alice"

        # Unsupported method returns 405.
        del_status, _ = _http_json(
            f"{base_url}/api/v1/intake",
            method="DELETE",
            headers=auth_headers,
        )
        assert del_status == 405
    finally:
        server.shutdown()
        server.server_close()


def test_http_api_returns_503_when_intake_disabled(tmp_path: Path) -> None:
    token = "admin-token-0123456789"
    server, base_url, _ = _start_api_server(tmp_path, token=token, with_intake=False)
    try:
        status, body = _http_json(
            f"{base_url}/api/v1/intake",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert status == 503
        assert "intake" in body["error"].lower()
    finally:
        server.shutdown()
        server.server_close()


def test_word_boundary_build_not_ui() -> None:
    res = classify_deterministic("Build pipeline", "Run nightly build steps", [])
    assert res.category != "ui"
    assert res.route != "web"
    assert res.category == "feature"


def test_unknown_field_not_echoed_and_actor_secret_rejected(tmp_path: Path) -> None:
    with pytest.raises(IntakeInvalid) as exc_info:
        intake.validate_intake_payload(
            {"title": "Valid", "prompt": "Valid", "source_harness": "agy", "secret_field_name_xyz": "1"}
        )
    assert "secret_field_name_xyz" not in str(exc_info.value)
    assert "unknown fields" in str(exc_info.value).lower()

    store = IntakeStore(tmp_path / "actor.sqlite")
    try:
        with pytest.raises(IntakeInvalid, match="actor"):
            store.submit(
                {"title": "Valid", "prompt": "Valid", "source_harness": "agy"},
                actor="sk-1234567890abcdef",
            )
    finally:
        store.close()


def test_system1_malformed_ipv6_redirect_and_invalid_slug_fail_open() -> None:
    # Malformed IPv6 URL must fail open cleanly, never raise ValueError.
    bad_v6 = classify_intake("Fix bug", "Crash on timeout", system1_url="http://[invalid-ipv6]/classify")
    assert bad_v6.classifier_mode == "deterministic"
    assert bad_v6.category == "bugfix"

    # 302 redirect must be rejected by _NoRedirectHandler and fail open.
    class _RedirectHandler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:9/evil")
            self.end_headers()

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            pass

    srv = ThreadingHTTPServer(("127.0.0.1", 0), _RedirectHandler)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    try:
        host, port = srv.server_address
        res = classify_intake("Fix bug", "Crash on timeout", system1_url=f"http://{host}:{port}/classify", timeout=0.5)
        assert res.classifier_mode == "deterministic"
    finally:
        srv.shutdown()
        srv.server_close()

    # Invalid slug / secret in System-1 category/route must fall back to deterministic.
    class _BadSlugHandler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:  # noqa: N802
            body = json.dumps({"category": "sk-1234567890abcdef", "route": "bad route!", "confidence": 0.99}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

        def log_message(self, format: str, *args: object) -> None:  # noqa: A002
            pass

    srv2 = ThreadingHTTPServer(("127.0.0.1", 0), _BadSlugHandler)
    t2 = threading.Thread(target=srv2.serve_forever, daemon=True)
    t2.start()
    try:
        host, port = srv2.server_address
        res2 = classify_intake("Fix bug", "Crash on timeout", system1_url=f"http://{host}:{port}/classify", timeout=0.5)
        assert res2.classifier_mode == "deterministic"
        assert res2.category == "bugfix"
    finally:
        srv2.shutdown()
        srv2.server_close()


def test_production_wiring_intake_factory_and_make_server(tmp_path: Path) -> None:
    import argparse

    from loop_engine import cli

    args = argparse.Namespace(db=str(tmp_path / "prod_intake.sqlite"))
    factory = cli._intake_factory(args)
    token = "prod-wiring-token-123456"
    server = api.make_server(
        store_factory=_DummyCheckpointStore,  # type: ignore[arg-type]
        host="127.0.0.1",
        port=0,
        token=token,
        quiet=True,
        intake_factory=factory,
    )
    t = threading.Thread(target=server.serve_forever, daemon=True)
    t.start()
    try:
        host, port = server.server_address
        status, body = _http_json(
            f"http://{host}:{port}/api/v1/intake",
            method="POST",
            body={"title": "Prod wire test", "prompt": "Add feature", "source_harness": "agy"},
            headers={"Authorization": f"Bearer {token}", "X-Central-Hub-Actor": "web:jon"},
        )
        assert status == 201
        assert body["item"]["intake_id"].startswith("intk-")
    finally:
        server.shutdown()
        server.server_close()


def test_auto_dedupe_exact_jaccard_and_already_shipped(tmp_path: Path) -> None:
    db_path = tmp_path / "dedupe.sqlite"
    store = IntakeStore(db_path)
    try:
        first = store.submit(
            {
                "title": "Add speedrun cockpit view",
                "prompt": "Build quick drop intake input and active splits list",
                "source_harness": "agy",
            }
        )
        assert first["disposition"] == "queued"
        assert first["matched_id"] is None
        assert first["similarity_score"] == 0.0
        assert first["hit_count"] == 1
        first_id = first["item"]["intake_id"]

        # Exact normalized duplicate merges and increments hit_count without new row.
        dup = store.submit(
            {
                "title": "  add SPEEDRUN cockpit view! ",
                "prompt": "Build quick-drop intake input and active splits list.",
                "source_harness": "codex",
            }
        )
        assert dup["disposition"] == "merged_duplicate"
        assert dup["matched_id"] == first_id
        assert dup["similarity_score"] == 1.0
        assert dup["hit_count"] == 2
        assert store.list_items()["count"] == 1

        # Token-Jaccard near-duplicate merges cleanly.
        near = store.submit(
            {
                "title": "Add speedrun cockpit views",
                "prompt": "Build quick drop intake input and active splits list today",
                "source_harness": "claude",
            }
        )
        assert near["disposition"] == "merged_duplicate"
        assert near["matched_id"] == first_id
        assert near["similarity_score"] >= intake.DEDUPE_JACCARD_THRESHOLD
        assert near["hit_count"] == 3
        assert store.list_items()["count"] == 1

        # Mark item shipped and verify subsequent submission is dropped_already_shipped.
        store._conn.execute("UPDATE intake_items SET status = 'shipped' WHERE intake_id = ?", (first_id,))
        store._conn.commit()
        shipped_dup = store.submit(
            {
                "title": "Add speedrun cockpit view",
                "prompt": "Build quick drop intake input and active splits list",
                "source_harness": "agy",
            }
        )
        assert shipped_dup["disposition"] == "dropped_already_shipped"
        assert shipped_dup["matched_id"] == first_id
        assert shipped_dup["hit_count"] == 4
        assert store.list_items()["count"] == 1

        summary = store.speedrun_summary()
        assert set(summary.keys()) == {"active_splits", "needs_you", "dedupe_stats"}
        assert summary["dedupe_stats"] == {"queued": 1, "merged": 2, "dropped": 1}
        assert summary["needs_you"] == []
    finally:
        store.close()


def test_speedrun_api_sections_cap_and_owner_gated_filter(tmp_path: Path) -> None:
    token = "speedrun-token-0123456789"
    server, base_url, _ = _start_api_server(tmp_path, token=token, with_intake=True)
    try:
        headers = {"Authorization": f"Bearer {token}", "X-Central-Hub-Actor": "web:jon"}
        distinct_items = [
            ("Rotate Keycloak signing keys", "Update realm certificate expiry check in CI"),
            ("Optimize PostgreSQL vacuum schedule", "Tune autovacuum cost limit for telemetry table"),
            ("Document backup restore drill", "Record monthly snapshot recovery timings in runbook"),
            ("Add Caddy rate limit header", "Expose retry after seconds on gateway throttling"),
            ("Refactor Valkey cache prefix", "Namespace session entries by tenant identifier"),
            ("Upgrade OpenTofu provider pin", "Bump cloudflare provider version inside lockfile"),
            ("Audit MCP tool permissions", "Verify read only scopes for anonymous queries"),
        ]
        for i, (title, prompt) in enumerate(distinct_items):
            tags = ["owner-gated"] if i == 0 else []
            status, _ = _http_json(
                f"{base_url}/api/v1/intake",
                method="POST",
                body={
                    "title": title,
                    "prompt": prompt,
                    "source_harness": "agy",
                    "tags": tags,
                },
                headers=headers,
            )
            assert status == 201

        get_status, summary = _http_json(
            f"{base_url}/api/v1/speedrun",
            headers={"Authorization": f"Bearer {token}"},
        )
        assert get_status == 200
        assert set(summary.keys()) == {"active_splits", "needs_you", "dedupe_stats", "timing_summary", "wave_spans"}
        assert len(summary["active_splits"]) == 5
        assert len(summary["needs_you"]) == 1
        assert summary["needs_you"][0]["title"] == "Rotate Keycloak signing keys"
        assert summary["dedupe_stats"]["queued"] == 7

        post_status, _ = _http_json(
            f"{base_url}/api/v1/speedrun",
            method="POST",
            body={},
            headers=headers,
        )
        assert post_status == 405
    finally:
        server.shutdown()
        server.server_close()


def test_cross_repo_and_different_prompt_not_deduped(tmp_path: Path) -> None:
    store = IntakeStore(tmp_path / "cross_repo.sqlite")
    try:
        a = store.submit(
            {
                "title": "Add CI check",
                "prompt": "Validate linting and formatting on every pull request",
                "source_harness": "agy",
                "target_repo": "repo-a",
            }
        )
        b = store.submit(
            {
                "title": "Add CI check",
                "prompt": "Validate linting and formatting on every pull request",
                "source_harness": "agy",
                "target_repo": "repo-b",
            }
        )
        # Same title, completely different prompt in same repo must NOT merge.
        c = store.submit(
            {
                "title": "Add CI check",
                "prompt": "Verify container image signatures using cosign before deployment",
                "source_harness": "agy",
                "target_repo": "repo-a",
            }
        )
        assert a["disposition"] == "queued"
        assert b["disposition"] == "queued"
        assert c["disposition"] == "queued"
        assert store.list_items()["count"] == 3
    finally:
        store.close()


def test_concurrent_duplicate_submit_atomic_hit_count(tmp_path: Path) -> None:
    db_path = tmp_path / "concurrent.sqlite"
    payload = {
        "title": "Concurrent dedupe stress test",
        "prompt": "Ensure BEGIN IMMEDIATE transaction prevents duplicate rows and lost increments",
        "source_harness": "agy",
        "target_repo": "central-hub-app",
    }
    errors: list[Exception] = []

    def _worker() -> None:
        s = IntakeStore(db_path)
        try:
            s.submit(payload)
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)
        finally:
            s.close()

    threads = [threading.Thread(target=_worker) for _ in range(5)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

    assert not errors, f"unexpected concurrent errors: {errors}"
    check = IntakeStore(db_path)
    try:
        items = check.list_items()["items"]
        assert len(items) == 1
        row = check._conn.execute("SELECT hit_count FROM intake_items").fetchone()
        assert row["hit_count"] == 5
    finally:
        check.close()


def test_legacy_backfill_and_unicode_dedupe(tmp_path: Path) -> None:
    db_path = tmp_path / "legacy.sqlite"
    store = IntakeStore(db_path)
    first = store.submit(
        {
            "title": "日本語テスト",
            "prompt": "重複検出のユニコード対応を確認する",
            "source_harness": "agy",
        }
    )
    # Simulate legacy row with empty normalized_text.
    store._conn.execute("UPDATE intake_items SET normalized_text = '' WHERE intake_id = ?", (first["item"]["intake_id"],))
    store.close()

    # Re-opening must backfill normalized_text.
    reopened = IntakeStore(db_path)
    try:
        row = reopened._conn.execute(
            "SELECT normalized_text FROM intake_items WHERE intake_id = ?",
            (first["item"]["intake_id"],),
        ).fetchone()
        assert row["normalized_text"] != ""

        dup = reopened.submit(
            {
                "title": "日本語テスト",
                "prompt": "重複検出のユニコード対応を確認する",
                "source_harness": "codex",
            }
        )
        assert dup["disposition"] == "merged_duplicate"
        assert dup["matched_id"] == first["item"]["intake_id"]
        assert dup["similarity_score"] == 1.0

        # Non-matching Unicode item must NOT merge.
        other = reopened.submit(
            {
                "title": "別のタスク",
                "prompt": "まったく異なる内容のテスト",
                "source_harness": "codex",
            }
        )
        assert other["disposition"] == "queued"
        assert intake.compute_similarity("!!!!!", "!!!!!", "?????", "?????") == 0.0
    finally:
        reopened.close()
