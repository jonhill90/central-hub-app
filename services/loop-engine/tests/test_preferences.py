"""Tests for the Taste & Constraint Ledger (preferences.yaml -> SQLite) and Visual A/B Decision Cards."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from loop_engine import api, preferences


def _seed_yaml(path: Path) -> Path:
    path.write_text(
        """schema_version: 1
updated_at: "2026-12-27T00:00:00Z"

likes:
  - id: like-1
    text: Keep tables concise.
    scope: global
    created_at: "2026-12-01T00:00:00Z"

dislikes:
  - id: dislike-1
    text: Avoid walls of text.
    scope: global
    created_at: "2026-12-02T00:00:00Z"

active_constraints:
  - id: c-fresh
    rule: Always use private DNS hostnames.
    scope: infra
    last_triggered_at: "2026-12-26T00:00:00Z"
    ttl_days: 30
  - id: c-stale
    rule: Keep legacy CSV column order.
    scope: reporting
    last_triggered_at: "2026-11-01T00:00:00Z"
    ttl_days: 30

retired_constraints: []
""",
        encoding="utf-8",
    )
    return path


def test_preferences_store_stale_detection_and_retire_restore(tmp_path: Path) -> None:
    yaml_path = _seed_yaml(tmp_path / "preferences.yaml")
    db_path = tmp_path / "prefs.sqlite"
    store = preferences.PreferencesStore(yaml_path=yaml_path, db_path=db_path)
    try:
        data = store.get_payload()
        assert data["schema_version"] == 1
        assert len(data["likes"]) == 1
        assert len(data["dislikes"]) == 1
        assert len(data["active_constraints"]) == 2
        assert data["stale_count"] == 1
        assert data["compiled_slice_bytes"] <= preferences.COMPILED_SLICE_MAX_BYTES

        by_id = {c["id"]: c for c in data["active_constraints"]}
        assert by_id["c-stale"]["stale"] is True
        assert by_id["c-fresh"]["stale"] is False

        retired = store.retire("c-stale", reason="no longer needed")
        assert retired is not None
        assert retired["stale_count"] == 0
        assert len(retired["active_constraints"]) == 1
        assert len(retired["retired_constraints"]) == 1

        restored = store.restore("c-stale")
        assert restored is not None
        assert restored["stale_count"] == 0
        assert len(restored["active_constraints"]) == 2
        assert len(restored["retired_constraints"]) == 0
    finally:
        store.close()


def test_compiled_slice_capped_at_2048_bytes() -> None:
    likes = [{"id": f"l-{i}", "text": "x" * 200, "scope": "global"} for i in range(20)]
    dislikes = [{"id": f"d-{i}", "text": "y" * 200, "scope": "global"} for i in range(20)]
    constraints = [{"id": f"c-{i}", "rule": "z" * 200, "scope": "infra", "stale": False} for i in range(20)]
    compiled, byte_len = preferences.compile_preferences_slice(likes, dislikes, constraints)
    assert byte_len == len(compiled.encode("utf-8"))
    assert byte_len <= preferences.COMPILED_SLICE_MAX_BYTES


def test_preferences_voting_and_decision_cards(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("HUB_DEMO_SEED", "1")
    yaml_path = _seed_yaml(tmp_path / "preferences.yaml")
    db_path = tmp_path / "prefs.sqlite"
    store = preferences.PreferencesStore(yaml_path=yaml_path, db_path=db_path)
    try:
        voted = store.upsert_item({
            "vote": "never_again",
            "text": "Do not hide status badges behind hover tooltips.",
            "scope": "ui",
            "element": "pack-status-badge",
            "route": "/studio",
            "as_constraint": True,
        })
        assert voted["item"]["scope"] == "ui"
        assert any("hover tooltips" in c["rule"] for c in voted["active_constraints"])

        cards = store.list_decision_cards()
        assert cards["pending_count"] == 2
        first_id = cards["cards"][0]["card_id"]

        decided = store.apply_decision_card({
            "card_id": first_id,
            "decision": "approve_a",
            "rationale": "Compact grid fits desktop screens cleanly.",
        })
        assert decided["pending_count"] == 1
        assert decided["card"]["status"] == "decided"
        assert decided["card"]["decision"] == "approve_a"

        created = store.apply_decision_card({
            "title": "Telemetry TTL",
            "context": "Choose stale threshold for pack health snapshots.",
            "option_a": {"label": "5 min", "summary": "Fast expiry", "tradeoffs": {"cost": "$0", "risk": "Low", "speed": "Fast"}},
            "option_b": {"label": "15 min", "summary": "Fewer flaps", "tradeoffs": {"cost": "$0", "risk": "Med", "speed": "Slow"}},
        })
        assert created["pending_count"] == 2
        assert created["card"]["title"] == "Telemetry TTL"
    finally:
        store.close()


def test_preferences_and_decisions_http_routes(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    yaml_path = _seed_yaml(tmp_path / "preferences.yaml")
    db_path = tmp_path / "prefs.sqlite"
    monkeypatch.setenv(preferences.PREFERENCES_PATH_ENV, str(yaml_path))
    monkeypatch.setenv(preferences.PREFERENCES_DB_ENV, str(db_path))

    handler = api.make_handler(lambda: None, token=None, quiet=True)  # type: ignore[arg-type,return-value]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{port}"
    try:
        with urllib.request.urlopen(f"{base}/api/v1/preferences") as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["stale_count"] == 1
            assert data["compiled_slice_bytes"] <= 2048

        req = urllib.request.Request(
            f"{base}/api/v1/preferences/c-stale/retire",
            data=json.dumps({"reason": "retired via api"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req) as resp:
            assert resp.status == 200
            retired = json.loads(resp.read().decode("utf-8"))
            assert retired["stale_count"] == 0

        req_restore = urllib.request.Request(
            f"{base}/api/v1/preferences/c-stale/restore",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_restore) as resp:
            assert resp.status == 200
            restored = json.loads(resp.read().decode("utf-8"))
            assert len(restored["active_constraints"]) == 2

        req_404 = urllib.request.Request(
            f"{base}/api/v1/preferences/does-not-exist/retire",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with pytest.raises(urllib.error.HTTPError) as exc_info:
            urllib.request.urlopen(req_404)
        assert exc_info.value.code == 404

        with urllib.request.urlopen(f"{base}/api/v1/decisions/cards") as resp:
            assert resp.status == 200
            empty_cards = json.loads(resp.read().decode("utf-8"))
            assert empty_cards["cards"] == []
            assert empty_cards["pending_count"] == 0

        with urllib.request.urlopen(f"{base}/api/v1/decisions/cards?demo=1") as resp:
            assert resp.status == 200
            cards = json.loads(resp.read().decode("utf-8"))
            assert cards["pending_count"] == 2

        create_card_req = urllib.request.Request(
            f"{base}/api/v1/decisions/cards",
            data=json.dumps({
                "card_id": "card-real-test",
                "title": "Real Card",
                "context": "Testing real decision card flow without demo seeding.",
                "option_a": {"label": "A", "summary": "Option A"},
                "option_b": {"label": "B", "summary": "Option B"},
            }).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(create_card_req) as resp:
            assert resp.status == 200
            created_card = json.loads(resp.read().decode("utf-8"))
            assert created_card["pending_count"] == 1
            card_id = created_card["card"]["card_id"]

        req_card = urllib.request.Request(
            f"{base}/api/v1/decisions/cards",
            data=json.dumps({"card_id": card_id, "decision": "approve_b"}).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib.request.urlopen(req_card) as resp:
            assert resp.status == 200
            updated = json.loads(resp.read().decode("utf-8"))
            assert updated["pending_count"] == 0
            assert updated["card"]["decision"] == "approve_b"

        # Canonical plural buckets: both create and edit succeed with HTTP 200
        for bucket in ("likes", "dislikes", "active_constraints", "retired_constraints"):
            item_id = f"plural-{bucket.replace('_', '-')}"
            create_req = urllib.request.Request(
                f"{base}/api/v1/preferences",
                data=json.dumps({"id": item_id, "bucket": bucket, "text": f"Create {bucket}"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(create_req) as resp:
                assert resp.status == 200
                created = json.loads(resp.read().decode("utf-8"))
                assert created["item"]["id"] == item_id
                assert any(i["id"] == item_id for i in created[bucket])

            edit_req = urllib.request.Request(
                f"{base}/api/v1/preferences",
                data=json.dumps({"id": item_id, "bucket": bucket, "text": f"Edited {bucket}"}).encode("utf-8"),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(edit_req) as resp:
                assert resp.status == 200
                edited = json.loads(resp.read().decode("utf-8"))
                assert any(i["id"] == item_id for i in edited[bucket])
                assert f"Edited {bucket}" in (edited["item"].get("text") or edited["item"].get("rule") or "")
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_default_preferences_path_prefers_repo_root_over_service_copy(monkeypatch) -> None:
    """In a repo checkout, _default_preferences_path() must pick repo-root preferences.yaml, not services/loop-engine/preferences.yaml."""
    monkeypatch.delenv(preferences.PREFERENCES_PATH_ENV, raising=False)
    resolved = preferences._default_preferences_path().resolve()
    repo_root = Path(__file__).resolve().parents[3]
    assert resolved == repo_root / "preferences.yaml"
    assert resolved.parent.name != "loop-engine"
