"""Spec 0043: hub-mcp's tool inventory, the list the web app's /connect card shows. The server registers exactly 39 tools
(37 before ASK-25, 35 before spec 0080, 29 before spec 0078), in this order; 25 are read-only and 14 are admin-gated control tools, each refused to a signed-in
caller who is not in HUB_MCP_ADMIN_GROUPS before any argument is checked or any call is made. Spec 0078: three of the
read-only tools (chat_list_threads, chat_read_thread, approval_list) are admin only as well, as the web app's /chat is.
"""

import asyncio
from pathlib import Path

import pytest

from hub_mcp import auth, loop_control, server

READ_ONLY = (
    "hub_orient", "notebook_search", "notebook_read", "c1_read", "github_read", "graph_query", "graph_stats",
    "loop_runs", "loop_run_detail", "loop_graphs", "work_list", "work_get", "ontology_read", "facts_neighbors",
    "facts_path", "facts_blast_radius", "facts_contradictions", "rag_search", "chat_list_threads", "chat_read_thread",
    "approval_list", "gateway_policy_status", "gateway_list_tools", "hub_capability_list", "hub_capability_query",
)
ADMIN_READS = ("chat_list_threads", "chat_read_thread", "approval_list")
ADMIN_GATED = (
    "loop_start", "loop_steer", "loop_approve", "loop_resume", "work_create", "work_claim", "work_update",
    "work_handoff", "work_release", "work_comment", "facts_assert", "chat_send", "approval_decide",
    "gateway_invoke",
)
ORDER = (
    "hub_orient", "notebook_search", "notebook_read", "c1_read", "github_read", "graph_query", "graph_stats",
    "loop_runs", "loop_run_detail", "loop_graphs", "loop_start", "loop_steer", "loop_approve", "loop_resume",
    "work_list", "work_get", "work_create", "work_claim", "work_update", "work_handoff", "work_release",
    "work_comment", "ontology_read", "facts_neighbors", "facts_path", "facts_blast_radius", "facts_contradictions",
    "rag_search", "facts_assert", "chat_list_threads", "chat_read_thread", "chat_send", "approval_list",
    "approval_decide", "gateway_policy_status", "gateway_list_tools", "gateway_invoke",
    "hub_capability_list", "hub_capability_query",
)
# The fewest arguments each admin tool takes; the caller is refused before any of them is checked.
ADMIN_CALLS = {
    "loop_start": ("x.json",), "loop_steer": ("r", "m"), "loop_approve": ("r", "YES"), "loop_resume": ("r",),
    "work_create": ("t",), "work_claim": ("t", "a"), "work_update": ("t", 1), "work_handoff": ("t", "a", "b", "n"),
    "work_release": ("t", "a"), "work_comment": ("t", "a", "b"),
    "facts_assert": ("svc:a", "status", "up", "sourced", "doc", "ref"),
    "chat_list_threads": (), "chat_read_thread": ("ct-00000000",), "chat_send": ("hi", "a"), "approval_list": (),
    "approval_decide": ("apr-" + "0" * 24, "approve"), "gateway_invoke": ("docs", "search"),
}


def _tools() -> list:
    return asyncio.run(server.mcp.list_tools())


def test_the_server_registers_39_tools_25_read_only_and_14_admin_gated():
    names = [t.name for t in _tools()]
    assert tuple(names) == ORDER and len(names) == 39 == len(set(names))
    assert len(READ_ONLY) == 25 and len(ADMIN_GATED) == 14
    assert set(READ_ONLY) | set(ADMIN_GATED) == set(names) and not set(READ_ONLY) & set(ADMIN_GATED)
    admin_doc = {t.name for t in _tools() if "Admin only" in (t.description or "")}
    assert admin_doc == set(ADMIN_GATED)  # the marker of a control tool; the three admin reads say HUB_MCP_ADMIN_GROUPS


def test_each_admin_gated_tool_refuses_a_signed_in_caller_who_is_not_an_admin(monkeypatch):
    monkeypatch.setenv(loop_control.URL_ENV, "http://127.0.0.1:9")
    monkeypatch.delenv(loop_control.ADMIN_GROUPS_ENV, raising=False)
    calls = []
    monkeypatch.setattr(loop_control, "_call", lambda *a, **k: calls.append(a) or {"ok": True, "result": {"graphs": []}})
    token = auth._caller.set(frozenset({"lab-viewers"}))
    try:
        for name, args in ADMIN_CALLS.items():
            assert getattr(server, name)(*args) == {"available": False, "reason": "forbidden_admin_required"}, name
        assert server.loop_graphs().get("available") is not False  # a reader may list graphs
    finally:
        auth._caller.reset(token)
    assert set(ADMIN_CALLS) == set(ADMIN_GATED) | set(ADMIN_READS) and calls == [("/graphs", None)]


@pytest.mark.parametrize("name", READ_ONLY)
def test_no_read_only_tool_says_it_is_admin_only(name):
    tool = next(t for t in _tools() if t.name == name)
    assert "Admin only" not in (tool.description or "")


def test_no_tool_reveals_a_vault_secret():
    """Spec 0084: a vault secret is revealed only to a person, through the web app. No tool is named for it, and no
    hub-mcp module names loop-engine's secret routes or sends X-Central-Hub-Reveal, so no agent can reach a reveal."""
    names = [t.name for t in _tools()]
    assert len(names) == 39
    assert not [n for n in names if any(w in n for w in ("secret", "vault", "reveal", "credential"))]
    for source in sorted(Path(server.__file__).parent.glob("*.py")):
        text = source.read_text(encoding="utf-8").lower()
        for word in ("workbench/secrets", "/reveal", "x-central-hub-reveal"):
            assert word not in text, f"{source.name} names {word}"
