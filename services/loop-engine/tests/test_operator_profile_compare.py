"""SPEC-0135: HTTP through the real chat gate, SQLite ledger and a recording provider transport."""

import json
import socket
import threading
from http.client import HTTPResponse

import pytest
from test_workbench_chat import ENV, HELLO, REPLIES, TOKEN, Recorder, clock, seed

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import SqliteUsageLedger
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_chat import WorkbenchChat


@pytest.fixture
def served(tmp_path):
    path = str(tmp_path / "compare.sqlite")

    def factory():
        return SqliteWorkbenchStore(path, clock=clock)

    with factory() as store:
        seed(store)

    def start(transport):
        chat = WorkbenchChat(lambda: SqliteUsageLedger(path), transport, environ=ENV, clock=clock)
        handler = api.make_handler(CheckpointStore, TOKEN, quiet=True, workbench_factory=factory, chat=chat)

        def call(method, url, body=None, headers=None):
            data = json.dumps(body).encode() if body is not None else b""
            fields = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json",
                      "Content-Length": len(data), **(headers or {})}
            lines = [f"{method} {url} HTTP/1.0", *(f"{k}: {v}" for k, v in fields.items()), "", ""]
            payload = "\r\n".join(lines).encode() + data
            client, server = socket.socketpair()
            with client, server, HTTPResponse(client) as response:
                srv = threading.Thread(target=handler, args=(server, ("localhost", 0), None), daemon=True)
                srv.start()
                client.sendall(payload)
                response.begin()
                body_bytes = response.read()
                srv.join(timeout=5)
                return response.status, json.loads(body_bytes), response.headers

        return call

    return start


RULES = "/workbench/operator-rules"
COMPARE = RULES + "/compare"
ACTOR = {"X-Central-Hub-Actor": "web:person"}


def test_chat_and_compare(served):
    transport = Recorder(body=REPLIES["openai"])
    call = served(transport)
    for gate, directive in [("no_promises", "Avoid promises"), ("preference", "Saved preference")]:
        assert call("POST", RULES, {"action": "save", "directive": directive, "gate": gate}, headers=ACTOR)[0] == 200
    saved = call("GET", RULES + "?view=profile", headers=ACTOR)[1]
    chat = {"agent_id": "builder-core", "messages": HELLO}
    status, answer, _ = call("POST", "/workbench/chat", chat, headers={"X-Central-Hub-Actor": "mcp:person"})
    assert status == 200
    assert saved["slice"] in json.loads(transport.calls[0].body)["messages"][0]["content"]
    assert answer["context"]["operator_profile"] == {"bytes": saved["bytes"], "hard": 1, "soft": 1}
    assert answer["context"]["stop_gate"]["verdict"] == "PASS"
    assert "operator_profile" not in call("POST", "/workbench/chat", chat)[1]["context"]
    transport.body = {"choices": [{"message": {"content": "I promise"}}]}
    status, result, _ = call("POST", COMPARE, {"prompt": "Hello", "directives": ["Be concise"]}, headers=ACTOR)
    assert status == 200
    assert result["injected_rules"] == 2
    assert result["injected_bytes"] == len(result["injected_slice"].encode())
    baseline, calibrated = [json.loads(c.body)["messages"] for c in transport.calls[-2:]]
    assert baseline[1:] == calibrated[1:] == [{"role": "user", "content": "Hello"}]
    assert "Operator profile" not in baseline[0]["content"]
    assert calibrated[0]["content"] == baseline[0]["content"] + "\n\n" + result["injected_slice"]
    assert "Saved preference" not in result["injected_slice"]
    assert "Be concise" in result["injected_slice"]
    for side in ("baseline", "calibrated"):
        assert result[side]["stop_gate"]["verdict"] == "REJECT"
        assert result[side]["words"] == 2
    assert call("GET", "/workbench/usage")[1]["calls"] == 4
    assert call("GET", RULES + "?view=profile", headers=ACTOR)[1] == saved
    assert call("POST", COMPARE, {"prompt": "Hi", "directives": []}, headers=ACTOR)[1]["injected_slice"] == saved["slice"]


def test_refusals(served):
    transport = Recorder(body=REPLIES["openai"])
    call = served(transport)
    for fields in ({"prompt": ""}, {"prompt": "x" * 4001}, {"actor": "other"}, {"directives": ["x"] * 21},
                   {"directives": ["x" * 301]}, {"directives": ["ghp_" + "a" * 36]},
                   {"directives": ["AIzaSyTestKey1234567890"]}, {"directives": [1]}):
        assert call("POST", COMPARE, {"prompt": "Hi", **fields})[0] == 400
    status, body, _ = call("POST", COMPARE, {"prompt": "Hi", "agent_id": "missing"})
    assert status == 422
    assert body == {"ok": False, "code": "no_model_configured", "error": "No live direct LLM provider configured for compare"}
    assert not transport.calls
    assert call("PUT", "/workbench/agents/builder-core", {"rpm_limit": 1})[0] == 200
    assert call("POST", COMPARE, {"prompt": "Hi"})[0] == 429
    assert len(transport.calls) == call("GET", "/workbench/usage")[1]["calls"] == 1


def test_large_soul_preserves_profile_guardrail_and_context(served):
    transport = Recorder(body=REPLIES["openai"])
    call = served(transport)
    assert call("POST", RULES, {"action": "save", "directive": "Lead with a compact table", "gate": "preference"},
                headers=ACTOR)[0] == 200
    assert call("PUT", "/workbench/agents/builder-core", {"soul_md": "S" * 16000})[0] == 200
    status, answer, _ = call("POST", "/workbench/chat", {"agent_id": "builder-core", "messages": HELLO}, headers=ACTOR)
    assert status == 200
    sent_system = json.loads(transport.calls[-1].body)["messages"][0]["content"]
    assert "Lead with a compact table" in sent_system
    assert "never claim to have done it" in sent_system
    assert answer["truncated"] is True
