"""W55 tests: cross-harness event bus, taste->ontology API, and HubBrain transcripts."""

from __future__ import annotations

import json
import threading
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path

import pytest

from loop_engine import api, preferences
from loop_engine.harness_events import (
    ALLOWED_HARNESSES,
    HarnessEventInvalid,
    HarnessEventsStore,
)
from loop_engine.hub_brain import HubBrain, is_excluded_path


def test_allowed_harnesses_includes_rex_t3_grok(tmp_path: Path) -> None:
    for h in ("rex", "t3", "grok"):
        assert h in ALLOWED_HARNESSES

    store = HarnessEventsStore(tmp_path / "events.sqlite")
    try:
        for h in ("rex", "t3", "grok"):
            ev = store.record_event(
                {
                    "harness": h,
                    "session_id": f"sess-{h}",
                    "event_type": "turn_end",
                    "summary": f"Completed {h} run",
                    "brief": 1.25,
                    "build": 12.5,
                    "review": 4.0,
                    "ci": 18.75,
                    "tokens_per_sec": 62.4,
                    "host": "workstation-1",
                    "model": "test-model-1",
                }
            )
            assert ev["harness"] == h
            assert ev["brief"] == 1.25
            assert ev["build"] == 12.5
            assert ev["review"] == 4.0
            assert ev["ci"] == 18.75
            assert ev["tokens_per_sec"] == 62.4
            assert ev["host"] == "workstation-1"
            assert ev["model"] == "test-model-1"
            assert isinstance(ev["id"], int) and ev["id"] >= 1
    finally:
        store.close()


def test_monotonic_cursor_pagination_and_validation(tmp_path: Path) -> None:
    store = HarnessEventsStore(tmp_path / "events.sqlite")
    try:
        ids = []
        for idx in range(5):
            ev = store.record_event(
                {
                    "harness": "rex" if idx % 2 == 0 else "grok",
                    "session_id": "sess-cursor",
                    "event_type": "note",
                    "summary": f"event-{idx}",
                }
            )
            ids.append(ev["id"])
        assert ids == sorted(ids) and len(set(ids)) == 5

        page1 = store.list_events(after_id=0, limit=2)
        assert page1["count"] == 2
        assert [e["summary"] for e in page1["events"]] == ["event-0", "event-1"]
        assert page1["next_after_id"] == ids[1]

        page2 = store.list_events(after_id=page1["next_after_id"], limit=2)
        assert page2["count"] == 2
        assert [e["summary"] for e in page2["events"]] == ["event-2", "event-3"]
        assert page2["next_after_id"] == ids[3]

        page3 = store.list_events(after_id=page2["next_after_id"], limit=2)
        assert page3["count"] == 1
        assert [e["summary"] for e in page3["events"]] == ["event-4"]
        assert page3["next_after_id"] == ids[4]

        page4 = store.list_events(after_id=page3["next_after_id"], limit=2)
        assert page4["count"] == 0
        assert page4["next_after_id"] == ids[4]

        with pytest.raises(HarnessEventInvalid):
            store.record_event({"harness": "rex", "event_type": "note", "brief": -1})
        with pytest.raises(HarnessEventInvalid):
            store.record_event({"harness": "rex", "event_type": "note", "tokens_per_sec": "fast"})
        with pytest.raises(HarnessEventInvalid):
            store.list_events(after_id=-5)
    finally:
        store.close()


def _http_json(url: str, *, method: str = "GET", body: dict | None = None, headers: dict[str, str] | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    with urllib.request.urlopen(req, timeout=5) as resp:
        return resp.status, json.loads(resp.read().decode("utf-8"))


def test_api_events_cursor_and_preferences_ontology(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    yaml_path = tmp_path / "preferences.yaml"
    yaml_path.write_text(
        """schema_version: 1
updated_at: "2026-12-27T00:00:00Z"

likes:
  - id: like-w55
    text: Keep cursor pagination monotonic.
    scope: api
    created_at: "2026-12-27T00:00:00Z"
    route: /facts
    element: LivingGraph

dislikes: []

active_constraints:
  - id: c-w55
    rule: Strict FOSS only.
    scope: platform
    last_triggered_at: "2026-12-27T00:00:00Z"
    ttl_days: 30

retired_constraints: []
""",
        encoding="utf-8",
    )
    monkeypatch.setenv(preferences.PREFERENCES_PATH_ENV, str(yaml_path))
    monkeypatch.setenv(preferences.PREFERENCES_DB_ENV, str(tmp_path / "prefs.sqlite"))
    monkeypatch.setenv("LOOP_ENGINE_DATA_DIR", str(tmp_path / "w44"))

    handler = api.make_handler(lambda: None, token=None)  # type: ignore[arg-type]
    httpd = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{port}"
    try:
        # POST + GET /api/v1/events with monotonic after_id cursor
        st1, ev1 = _http_json(
            f"{base}/api/v1/events",
            method="POST",
            body={
                "harness": "t3",
                "session_id": "s1",
                "event_type": "turn_end",
                "summary": "first event",
                "brief": 2.0,
                "build": 5.5,
                "review": 1.5,
                "ci": 9.0,
                "tokens_per_sec": 48.2,
                "host": "box-a",
                "model": "m-1",
            },
        )
        assert st1 == 201 and ev1["harness"] == "t3" and ev1["tokens_per_sec"] == 48.2

        st2, ev2 = _http_json(
            f"{base}/api/v1/events",
            method="POST",
            body={
                "harness": "grok",
                "session_id": "s1",
                "event_type": "turn_end",
                "summary": "second event",
            },
        )
        assert st2 == 201 and ev2["id"] > ev1["id"]

        st_get, listed = _http_json(f"{base}/api/v1/events?after_id={ev1['id']}&limit=10")
        assert st_get == 200
        assert listed["count"] == 1
        assert listed["events"][0]["event_id"] == ev2["event_id"]
        assert listed["next_after_id"] == ev2["id"]

        # GET /api/v1/preferences remains backward-compatible
        st_pref, pref_data = _http_json(f"{base}/api/v1/preferences")
        assert st_pref == 200 and len(pref_data["likes"]) == 1

        # GET /api/v1/preferences/ontology returns projected Living Graph nodes/edges
        st_ont, ont_data = _http_json(f"{base}/api/v1/preferences/ontology")
        assert st_ont == 200
        predicates = {f["predicate"] for f in ont_data["facts"]}
        assert predicates == {"PREFERS", "CONSTRAINS", "DECIDED_BY"}
        assert ont_data["counts"]["prefers"] == 1
        assert ont_data["counts"]["constrains"] == 1
        assert ont_data["counts"]["nodes"] == len(ont_data["meta"])
        assert ont_data["counts"]["edges"] == len(ont_data["facts"])
    finally:
        httpd.shutdown()
        httpd.server_close()


def test_hub_brain_transcripts_scrub_exclude_incremental_and_latency(tmp_path: Path) -> None:
    tdir = tmp_path / "transcripts"
    tdir.mkdir()
    secret_tok = "sk-transcriptsecret9876543210"
    (tdir / "session-1.jsonl").write_text(
        json.dumps({"role": "user", "text": f"Cursor pagination uses after_id. token={secret_tok}"}) + "\n",
        encoding="utf-8",
    )
    (tdir / "session-2.md").write_text(
        "# Session 2\nOntology edges PREFERS CONSTRAINS DECIDED_BY.\n",
        encoding="utf-8",
    )
    (tdir / "credentials.txt").write_text("should never be indexed\n", encoding="utf-8")

    # profile/Jon must be hard-excluded
    jon_dir = tmp_path / "profile" / "Jon"
    jon_dir.mkdir(parents=True)
    jon_file = jon_dir / "private.md"
    jon_file.write_text("strictly local secret note\n", encoding="utf-8")
    assert is_excluded_path(jon_file) is True
    assert is_excluded_path(tdir / "credentials.txt") is True

    db = tmp_path / "brain.sqlite"
    with HubBrain(db) as brain:
        s1 = brain.index_transcripts(tdir)
        assert s1.indexed == 2
        assert s1.excluded >= 1

        # Also verify direct attempt to index profile/Jon is excluded
        s_jon = brain.index_transcripts(jon_dir)
        assert s_jon.indexed == 0
        assert s_jon.excluded >= 1

        # Incremental SHA-256 skip on unchanged rerun
        s2 = brain.index_transcripts(tdir)
        assert s2.indexed == 0
        assert s2.updated == 0
        assert s2.skipped_unchanged == 2

        # Search latency < 50ms and secret is scrubbed
        resp = brain.search("after_id cursor pagination", limit=5)
        assert resp.latency_ms < 50.0
        assert len(resp.results) == 1
        assert resp.results[0].doc_type == "transcript"
        assert secret_tok not in resp.results[0].snippet

        # Confirm secret is absent from the raw SQLite tables too
        raw_hits = brain.search(secret_tok, limit=5)
        assert raw_hits.results == []
        assert brain.search("strictly local secret note").results == []
