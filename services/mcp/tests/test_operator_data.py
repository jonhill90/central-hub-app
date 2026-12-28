"""SPEC-0125. Exercise registration and loop control, substituting only the outgoing HTTP call."""

import os
import subprocess
import sys

import pytest

from hub_mcp import auth, loop_control, operator_data, profile


def test_operator_registration():
    names = {"get_active_rules", "commit_idea_batch", "list_idea_ledger"}
    assert not profile.filter_tools(sorted(names), "lean")
    for enabled in ("0", "1"):
        result = subprocess.run(
            [sys.executable, "-c", "import asyncio; from hub_mcp.server import mcp; "
             "print(' '.join(t.name for t in asyncio.run(mcp.list_tools())))"],
            env={**os.environ, "HUB_MCP_OPERATOR_DATA_ENABLED": enabled, "HUB_MCP_PROFILE": "full"},
            check=True, text=True, capture_output=True,
        )
        assert names.intersection(result.stdout.split()) == (names if enabled == "1" else set())


def test_operator_auth_and_routes(monkeypatch):
    seen = []
    drops = [{"raw_text": "one"}]

    def call(path, body, **kwargs):
        seen.append((path, body))
        return {"ok": True, "result": {}}

    monkeypatch.setattr(loop_control, "_call", call)
    monkeypatch.delenv(loop_control.URL_ENV, raising=False)
    assert operator_data.get_active_rules()["reason"] == "loop_control_not_configured"
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.setenv(loop_control.ADMIN_GROUPS_ENV, "lab-admins")
    viewer = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        assert operator_data.get_active_rules("a&b")["ok"]
        assert operator_data.commit_idea_batch("test", [])["reason"] == "forbidden_admin_required"
        assert operator_data.list_idea_ledger()["reason"] == "forbidden_admin_required"
    finally:
        auth._caller.reset(viewer)
    admin = auth._caller.set(frozenset({"lab-admins"}))
    try:
        with pytest.raises(ValueError):
            operator_data.commit_idea_batch("test", [])
        with pytest.raises(ValueError):
            operator_data.list_idea_ledger("OTHER")
        assert operator_data.commit_idea_batch("test", drops)["ok"]
        assert operator_data.list_idea_ledger("ACT")["ok"]
    finally:
        auth._caller.reset(admin)
    assert seen == [
        ("/workbench/operator-rules?scope=a%26b", None),
        ("/workbench/ideas/batch", {"source_harness": "test", "drops": drops}),
        ("/workbench/ideas?offset=0&disposition=ACT", None),
    ]
