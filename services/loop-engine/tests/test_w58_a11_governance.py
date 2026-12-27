"""Tests for W58-S1a: chbx1 scope attenuation, A11 governance persistence, PG parity & canary hook."""

from __future__ import annotations

import json
import threading
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

import pytest

from loop_engine.agent_governance import AgentGovernanceInvalid, AgentGovernanceStore
from loop_engine.api import make_server
from loop_engine.box_auth import BoxScopeEscalation, BoxTokens, attenuate_scopes
from loop_engine.box_live import BoxController
from loop_engine.box_score import BoxScoreStore
from loop_engine.pg_stores import (
    ALL_PG_TABLES,
    STORE_NAMES,
    PgAgentGovernanceStore,
    PgBoxScoreStore,
    PgStoreFactory,
)


def _http_json(
    url: str,
    method: str = "GET",
    body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, Any]]:
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req_headers = {"Accept": "application/json"}
    if body is not None:
        req_headers["Content-Type"] = "application/json"
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        return exc.code, json.loads(exc.read().decode("utf-8"))


def _receipt(agent_id: str, config_hash: str, run_id: str) -> dict[str, Any]:
    return {
        "run_id": run_id,
        "agent_id": agent_id,
        "config_hash": config_hash,
        "task_class": "coding",
        "claimed_done": True,
        "verified_done": True,
        "first_pass_ci": True,
        "builder_family": "google",
        "verifier_family": "openai",
        "verifier_verdict": "PASS",
        "wall_clock_sec": 12.5,
        "tokens_used": 1000,
        "cost_usd": 0.01,
    }


def test_attenuate_scopes_subset_and_escalation() -> None:
    assert attenuate_scopes(["box:read", "box:events", "work:read"], ["box:read", "work:read"]) == [
        "box:read",
        "work:read",
    ]
    with pytest.raises(BoxScopeEscalation) as exc_info:
        attenuate_scopes(["box:read"], ["box:read", "box:events"])
    assert exc_info.value.escalated == ["box:events"]

    with pytest.raises(BoxScopeEscalation):
        attenuate_scopes(["box:read"], ["admin:all"])

    with pytest.raises(ValueError):
        attenuate_scopes(["box:read"], [])


def test_box_tokens_mint_child_attenuates_and_blocks_escalation() -> None:
    key = b"k" * 32
    tokens = BoxTokens(key, ttl=600)
    parent_tok, parent_claims = tokens.mint(
        "bx-1111222233334444",
        "builder-1",
        run_id="run-1",
        scopes=["box:read", "box:events"],
    )
    assert parent_claims["scopes"] == ["box:read", "box:events"]

    child_tok, child_claims = tokens.mint_child(
        parent_tok,
        "bx-aaaa222233334444",
        requested_scopes=["box:read"],
    )
    verified = tokens.verify(child_tok)
    assert verified["scopes"] == ["box:read"]
    assert verified["agent_id"] == "builder-1"
    assert child_claims["exp"] <= parent_claims["exp"]

    with pytest.raises(BoxScopeEscalation) as exc_info:
        tokens.mint_child(parent_tok, "bx-bbbb222233334444", requested_scopes=["box:read", "work:read"])
    assert exc_info.value.escalated == ["work:read"]


def test_sqlite_governance_store_crud_and_validation(tmp_path: Path) -> None:
    store = AgentGovernanceStore(tmp_path / "gov.sqlite")
    try:
        # Anti-resume
        item = store.add_anti_resume(
            "coder-a",
            {"domain": "terraform-destroy", "reason": "needs human sign-off", "hard_exclusion": True},
            actor="jon",
        )
        assert item["hard_exclusion"] is True
        assert len(store.list_anti_resume("coder-a")) == 1

        # Peer review requires non-empty valid artifact_hash
        with pytest.raises(AgentGovernanceInvalid):
            store.add_peer_review(
                "coder-a",
                {"reviewer_id": "codex", "artifact_hash": "", "verdict": "PASS", "summary": "ok"},
            )
        review = store.add_peer_review(
            "coder-a",
            {
                "reviewer_id": "codex",
                "reviewer_family": "openai",
                "artifact_hash": "abc123def456",
                "verdict": "PASS",
                "summary": "Verified diff and CI green",
            },
        )
        assert review["verdict"] == "PASS"
        assert len(store.list_peer_reviews("coder-a")) == 1

        # Channel bindings
        ch = store.replace_channels(
            "coder-a",
            {"channels": [{"channel_type": "github", "target": "org/repo", "mode": "approval_gated", "enabled": True}]},
        )
        assert len(ch) == 1
        assert store.list_channels("coder-a")[0]["mode"] == "approval_gated"

        # Emergency stop
        assert store.get_stop_state("coder-a")["state"] == "running"
        res = store.set_stop_state("coder-a", "kill_all", halted_boxes=2, actor="jon")
        assert res["state"] == "kill_all"
        assert res["halted_boxes"] == 2
        assert res["audit_id"].startswith("gov-")
        assert store.get_stop_state("coder-a")["state"] == "kill_all"

        # Audit events recorded for all mutations
        events = store.list_events(agent_id="coder-a")
        types = {e["event_type"] for e in events}
        assert {"anti_resume_added", "peer_review_added", "channels_updated", "emergency_stop"} <= types
    finally:
        store.close()


def test_box_score_canary_calibration_triggered_on_config_hash_change(tmp_path: Path) -> None:
    store = BoxScoreStore(tmp_path / "score.sqlite")
    try:
        r1 = store.record_receipt(_receipt("agent-x", "cfg-v1", "run-1"))
        assert "canary_run" not in r1
        assert store.list_canary_runs(agent_id="agent-x") == []

        r2 = store.record_receipt(_receipt("agent-x", "cfg-v1", "run-2"))
        assert "canary_run" not in r2

        r3 = store.record_receipt(_receipt("agent-x", "cfg-v2", "run-3"))
        assert "canary_run" in r3
        assert r3["canary_run"]["previous_config_hash"] == "cfg-v1"
        assert r3["canary_run"]["config_hash"] == "cfg-v2"
        assert r3["canary_run"]["trigger_reason"] == "config_hash_changed"

        scores = store.get_box_scores(agent_id="agent-x")
        assert len(scores["canary_runs"]) == 1
        assert scores["canary_runs"][0]["status"] == "triggered"
    finally:
        store.close()


def test_pg_parity_tables_and_methods() -> None:
    assert "agent_governance" in STORE_NAMES
    for tbl in (
        "canary_runs",
        "agent_anti_resume",
        "agent_peer_reviews",
        "agent_channel_bindings",
        "agent_stop_states",
        "agent_governance_events",
    ):
        assert tbl in ALL_PG_TABLES

    factory = PgStoreFactory(pg_dsn="dbname=example host=localhost user=example")
    assert factory.store_class("agent_governance") is PgAgentGovernanceStore
    assert factory.store_class("box_score") is PgBoxScoreStore

    for method in (
        "record_event",
        "list_events",
        "list_anti_resume",
        "add_anti_resume",
        "list_peer_reviews",
        "add_peer_review",
        "list_channels",
        "replace_channels",
        "get_stop_state",
        "set_stop_state",
    ):
        assert hasattr(PgAgentGovernanceStore, method)
        assert hasattr(AgentGovernanceStore, method)
    assert hasattr(PgBoxScoreStore, "list_canary_runs")


def test_api_governance_and_delegate_endpoints(tmp_path: Path) -> None:
    gov_db = tmp_path / "gov.sqlite"
    score_db = tmp_path / "score.sqlite"
    tokens = BoxTokens(b"s" * 32, ttl=600)
    boxes = BoxController(tokens=tokens)
    server = make_server(
        lambda: None,  # type: ignore[arg-type]
        "127.0.0.1",
        0,
        None,
        box_controller=boxes,
        box_score_factory=lambda: BoxScoreStore(score_db),
        agent_governance_factory=lambda: AgentGovernanceStore(gov_db),
    )
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    base = f"http://127.0.0.1:{server.server_address[1]}"
    try:
        # 1. Parent->child delegation success & escalation 403 + audit event
        parent_tok, _ = tokens.mint("bx-0000111122223333", "agent-a", scopes=["box:read", "box:events"])
        status, ok_body = _http_json(
            f"{base}/api/v1/boxes/delegate",
            method="POST",
            body={
                "parent_token": parent_tok,
                "box_id": "bx-0000111122224444",
                "agent_id": "agent-a",
                "requested_scopes": ["box:read"],
            },
        )
        assert status == 201
        assert ok_body["scopes"] == ["box:read"]
        assert ok_body["token"].startswith("chbx1.")

        status, esc_body = _http_json(
            f"{base}/api/v1/boxes/delegate",
            method="POST",
            body={
                "parent_token": parent_tok,
                "box_id": "bx-0000111122225555",
                "agent_id": "agent-a",
                "requested_scopes": ["box:read", "work:read"],
            },
        )
        assert status == 403
        assert esc_body["error"] == "scope_escalation"
        assert esc_body["escalated_scopes"] == ["work:read"]
        assert esc_body["audit_id"].startswith("gov-")

        # 2. Anti-resume GET/POST
        status, ar = _http_json(
            f"{base}/api/v1/agents/agent-a/anti-resume",
            method="POST",
            body={"domain": "prod-drop", "reason": "disallowed", "hard_exclusion": True},
        )
        assert status == 201
        assert ar["item"]["domain"] == "prod-drop"
        status, ar_list = _http_json(f"{base}/api/v1/agents/agent-a/anti-resume")
        assert status == 200
        assert ar_list["count"] == 1

        # 3. Peer reviews GET/POST
        status, bad_pr = _http_json(
            f"{base}/api/v1/agents/agent-a/peer-reviews",
            method="POST",
            body={"reviewer_id": "codex", "artifact_hash": "", "verdict": "PASS", "summary": "missing hash"},
        )
        assert status == 422
        status, pr = _http_json(
            f"{base}/api/v1/agents/agent-a/peer-reviews",
            method="POST",
            body={
                "reviewer_id": "codex",
                "reviewer_family": "openai",
                "artifact_hash": "deadbeef1234",
                "verdict": "PASS",
                "summary": "LGTM",
            },
        )
        assert status == 201
        assert pr["review"]["artifact_hash"] == "deadbeef1234"
        status, pr_list = _http_json(f"{base}/api/v1/agents/agent-a/peer-reviews")
        assert status == 200
        assert pr_list["count"] == 1

        # 4. Channels GET/PUT
        status, ch_put = _http_json(
            f"{base}/api/v1/agents/agent-a/channels",
            method="PUT",
            body={"channels": [{"channel_type": "slack", "target": "#ops", "mode": "notify", "enabled": True}]},
        )
        assert status == 200
        assert ch_put["count"] == 1
        status, ch_get = _http_json(f"{base}/api/v1/agents/agent-a/channels")
        assert status == 200
        assert ch_get["channels"][0]["target"] == "#ops"

        # 5. Emergency stop POST/GET
        status, stop_res = _http_json(
            f"{base}/api/v1/agents/agent-a/emergency-stop",
            method="POST",
            body={"state": "pause"},
        )
        assert status == 200
        assert stop_res["state"] == "pause"
        assert stop_res["audit_id"].startswith("gov-")
        assert "halted_boxes" in stop_res
        status, stop_get = _http_json(f"{base}/api/v1/agents/agent-a/emergency-stop")
        assert status == 200
        assert stop_get["state"] == "pause"

        # 6. Preflight POST
        status, pf = _http_json(f"{base}/api/v1/agents/agent-a/preflight", method="POST", body={})
        assert status == 200
        assert pf["agent_id"] == "agent-a"
        assert len(pf["checks"]) == 4
        assert all(isinstance(c["latencyMs"], (int, float)) for c in pf["checks"])

        # 7. Governance audit log contains scope escalation
        status, evs = _http_json(f"{base}/api/v1/agents/agent-a/governance-events")
        assert status == 200
        ev_types = {e["event_type"] for e in evs["events"]}
        assert "scope_escalation_denied" in ev_types
        assert "preflight_run" in ev_types
        assert "emergency_stop" in ev_types
    finally:
        server.shutdown()
        server.server_close()
