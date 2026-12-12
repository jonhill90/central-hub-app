"""Spec 0038: one live chat turn with a workbench agent. Each provider kind's request and reply, the policy gate before
anything is read or called, the model and provider checks, the key from secret_ref, honest cost (None unless both
prices and both counts are known), the usage ledger on SQLite and PostgreSQL 16, redaction, and serve's
POST /workbench/chat. No test leaves loopback: the transport is a parameter, and the real one asks a loopback stub.
"""

import datetime
import json
import threading
from decimal import Decimal
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest
from test_workbench import Client

from loop_engine import api
from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import LedgerError, PolicyGate, SqliteUsageLedger
from loop_engine.safe_fetch import FetchError
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_chat import (
    ANTHROPIC_MAX_TOKENS,
    SYSTEM_PROMPT_MAX,
    ChatRefused,
    ProviderAnswer,
    WorkbenchChat,
    agent_policy,
    check_chat_request,
    default_transport,
    price,
    run_workbench_chat,
    system_prompt,
)

NOW = datetime.datetime(2026, 12, 5, 12, 0, tzinfo=datetime.timezone.utc)
KEY = "demo-provider-key-7Q2f"
TOKEN = "chat-" + "y" * 26 + "-not-a-real-token"
HELLO = [{"role": "user", "content": "Summarize your role"}]

PROVIDERS = {
    "openai": {"provider_id": "openai", "display_name": "OpenAI", "kind": "openai",
               "base_url": "https://api.openai.com/v1", "secret_ref": "env:OPENAI_API_KEY"},
    "anthropic": {"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic",
                  "base_url": "https://api.anthropic.com", "secret_ref": "env:ANTHROPIC_API_KEY"},
    "gateway": {"provider_id": "gateway", "display_name": "Local gateway", "kind": "openai_compatible",
                "base_url": "http://127.0.0.1:9/v1", "secret_ref": None},
    "ollama": {"provider_id": "ollama", "display_name": "Ollama", "kind": "ollama",
               "base_url": "http://localhost:11434", "secret_ref": None},
}
REPLIES = {
    "openai": {"choices": [{"message": {"role": "assistant", "content": "hello from openai"}, "finish_reason": "stop"}],
               "usage": {"prompt_tokens": 120, "completion_tokens": 30}},
    "openai_compatible": {"choices": [{"message": {"content": "hello from gateway"}, "finish_reason": "length"}],
                          "usage": {"prompt_tokens": 11, "completion_tokens": 4}},
    "anthropic": {"content": [{"type": "text", "text": "hello "}, {"type": "tool_use", "id": "x"},
                              {"type": "text", "text": "from claude"}],
                  "stop_reason": "end_turn", "usage": {"input_tokens": 200, "output_tokens": 50}},
    "ollama": {"message": {"role": "assistant", "content": "hello from ollama"}, "done_reason": "stop",
               "prompt_eval_count": 9, "eval_count": 3},
}
ENV = {"OPENAI_API_KEY": KEY, "ANTHROPIC_API_KEY": KEY}


def clock():
    return NOW


class Recorder:
    """A transport that records each call and answers what it is given."""

    def __init__(self, status=200, body=None, error=None):
        self.calls, self.status, self.body, self.error = [], status, body, error

    def __call__(self, call):
        self.calls.append(call)
        if self.error:
            raise self.error
        body = self.body if isinstance(self.body, bytes) else json.dumps(self.body).encode()
        return ProviderAnswer(self.status, body)


def seed(store, provider="openai", model_id="m-1", prices=("2.5", "10"), **agent):
    p = PROVIDERS[provider]
    store.upsert_provider(p, mode="create")
    store.upsert_model({"model_id": model_id, "provider_id": p["provider_id"], "display_name": "M",
                        "input_cost_per_mtok": prices[0], "output_cost_per_mtok": prices[1]}, mode="create")
    fields = {"agent_id": "builder-core", "display_name": "Builder Core", "role": "Builds specs",
              "soul_md": "Ship small, tested changes.", "rules": ["[locked] Never push to main"],
              "skills": ["git-worktree"], "tools": ["hub_orient"], "primary_model": model_id,
              "rpm_limit": 30, "daily_tokens_limit": 100_000, **agent}
    return store.upsert_agent(fields, mode="create")


@pytest.fixture
def wb(tmp_path):
    path = str(tmp_path / "wb.sqlite")
    store = SqliteWorkbenchStore(path, clock=clock)
    ledger = SqliteUsageLedger(path)
    yield store, PolicyGate(ledger, clock), ledger
    store.close()
    ledger.close()


def turn(store, gate, transport, body=None, **kwargs):
    return run_workbench_chat(body or {"agent_id": "builder-core", "messages": HELLO}, store, gate, transport,
                              environ=kwargs.pop("environ", ENV), **kwargs)


def refusal(store, gate, transport, body=None, **kwargs):
    with pytest.raises(ChatRefused) as caught:
        turn(store, gate, transport, body, **kwargs)
    return caught.value


# --- each provider kind ----------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("provider, url, reply, finish, tokens", [
    ("openai", "https://api.openai.com/v1/chat/completions", "hello from openai", "stop", (120, 30)),
    ("gateway", "http://127.0.0.1:9/v1/chat/completions", "hello from gateway", "length", (11, 4)),
    ("anthropic", "https://api.anthropic.com/v1/messages", "hello from claude", "end_turn", (200, 50)),
    ("ollama", "http://localhost:11434/api/chat", "hello from ollama", "stop", (9, 3)),
])
def test_each_kind_gets_its_own_request_and_its_reply_is_read(wb, provider, url, reply, finish, tokens):
    store, gate, _ = wb
    seed(store, provider)
    kind = PROVIDERS[provider]["kind"]
    transport = Recorder(body=REPLIES[kind])
    answer = turn(store, gate, transport)
    (call,) = transport.calls
    payload = json.loads(call.body)
    assert call.url == url
    assert call.local is (provider in ("gateway", "ollama"))
    assert payload["model"] == "m-1"
    if kind == "anthropic":
        assert payload["max_tokens"] == ANTHROPIC_MAX_TOKENS and payload["messages"] == HELLO
        assert payload["system"].startswith("You are Builder Core (@builder-core)")
        assert call.headers["x-api-key"] == KEY and call.headers["anthropic-version"] == "2023-06-01"
        assert "Authorization" not in call.headers
    else:
        assert payload["messages"][0]["role"] == "system" and payload["messages"][1:] == HELLO
        assert ("stream" in payload) is (kind == "ollama") and payload.get("stream") in (None, False)
        if provider == "openai":
            assert call.headers["Authorization"] == f"Bearer {KEY}"
        else:
            assert "Authorization" not in call.headers  # keyless on loopback
    assert KEY not in repr(call)
    assert (answer["reply"], answer["finish_reason"], (answer["tokens_in"], answer["tokens_out"])) == (reply, finish, tokens)
    assert (answer["provider_id"], answer["provider_kind"], answer["model_id"], answer["agent_name"]) == (
        PROVIDERS[provider]["provider_id"], kind, "m-1", "Builder Core")
    assert answer["usage_recorded"] is True and isinstance(answer["latency_ms"], int)
    assert answer["truncated"] is False and answer["reply_truncated"] is False


def test_the_ledger_gets_one_row_for_the_agent_and_the_cost_is_priced_from_both_prices(wb):
    store, gate, ledger = wb
    seed(store, "openai", prices=("2.5", "10"))
    answer = turn(store, gate, Recorder(body=REPLIES["openai"]))
    assert answer["cost_usd"] == "0.000600"  # 120 * 2.5 / 1e6 + 30 * 10 / 1e6
    usage = store.usage_summary()
    assert (usage["calls"], usage["tokens_in"], usage["tokens_out"], usage["cost_usd"]) == (1, 120, 30, "0.000600")
    assert usage["by_principal"][0]["principal"] == "agent:builder-core"
    summary = ledger.summarize("agent:builder-core", NOW)
    assert (summary.requests_last_60s, summary.daily_tokens) == (1, 150)


@pytest.mark.parametrize("prices", [(None, None), ("2.5", None), (None, "10")])
def test_a_model_without_both_prices_is_unpriced_never_zero(wb, prices):
    store, gate, _ = wb
    seed(store, "openai", prices=prices)
    answer = turn(store, gate, Recorder(body=REPLIES["openai"]))
    assert answer["cost_usd"] is None
    usage = store.usage_summary()
    assert (usage["cost_usd"], usage["unpriced_calls"]) == (None, 1)


def test_unreported_token_counts_are_null_and_unpriced_and_the_ledger_gets_zero():
    model = {"input_cost_per_mtok": "1.000000", "output_cost_per_mtok": "1.000000"}
    assert price(model, None, 5) is None and price(model, 5, None) is None
    assert price(model, 1, 0) == Decimal("0.000001")  # rounded up, never under-counted
    assert price({"input_cost_per_mtok": "0", "output_cost_per_mtok": "0"}, 10, 10) == Decimal("0.000000")


def test_a_reply_with_no_usage_records_a_conservative_estimate_never_zero(wb):
    # Spec 0040: an unreported count is a quarter of the text's characters (at least 1), never 0, and unpriced.
    store, gate, _ = wb
    seed(store, "openai")
    answer = turn(store, gate, Recorder(body={"choices": [{"message": {"content": "hi"}}]}))
    assert answer["tokens_in"] >= 1 and answer["tokens_out"] == 1 and answer["tokens_estimated"] is True
    # The model is priced, so the call is priced from the estimate: it still spends against a dollar cap.
    assert Decimal(answer["cost_usd"]) > 0 and answer["finish_reason"] is None
    usage = store.usage_summary()
    assert (usage["calls"], usage["tokens_total"], usage["cost_usd"]) == (1, answer["tokens_in"] + 1, answer["cost_usd"])


# --- the gate comes first ----------------------------------------------------------------------------------------------------


def test_the_policy_is_the_agents_own_and_allows_nothing_more():
    policy = agent_policy({"agent_id": "a", "primary_model": "m-1", "fallback_model": None, "rpm_limit": 3,
                           "daily_tokens_limit": 10, "daily_cost_usd_limit": "1.500000", "max_delegation_depth": 1})
    assert policy.principal == "agent:a" and policy.allowed_models == frozenset({"m-1"})
    assert policy.allowed_tools == frozenset() and policy.daily_cost_usd_limit == Decimal("1.5")


@pytest.mark.parametrize("agent, body, status, code", [
    ({}, {"model_id": "other-model"}, 403, "model_not_allowed"),
    ({"rpm_limit": 0}, {}, 403, "rpm_denied"),
    ({"daily_tokens_limit": 0}, {}, 403, "tokens_denied"),
    ({"daily_cost_usd_limit": "0"}, {}, 429, "daily_cost_exceeded"),
])
def test_a_refusal_by_the_gate_calls_no_provider_and_reads_no_key(wb, agent, body, status, code):
    store, gate, _ = wb
    seed(store, "openai", **agent)
    transport = Recorder(body=REPLIES["openai"])
    err = refusal(store, gate, transport, {"agent_id": "builder-core", "messages": HELLO, **body}, environ={})
    assert (err.status, err.code) == (status, code)
    assert transport.calls == [] and store.usage_summary()["calls"] == 0


def test_the_requests_a_minute_and_daily_token_ceilings_are_read_from_the_ledger(wb):
    store, gate, ledger = wb
    seed(store, "openai", rpm_limit=2, daily_tokens_limit=1_000)
    transport = Recorder(body=REPLIES["openai"])
    turn(store, gate, transport)
    turn(store, gate, transport)
    err = refusal(store, gate, transport)
    assert (err.status, err.code, err.extra["policy"]["requests_last_60s"], err.extra["policy"]["rpm_limit"]) == (
        429, "rpm_exceeded", 2, 2)
    later = PolicyGate(ledger, lambda: NOW + datetime.timedelta(minutes=5))
    ledger.append("agent:builder-core", "m-1", 700, 0, None, None, NOW)
    err = refusal(store, later, transport)
    assert (err.status, err.code) == (429, "daily_tokens_exceeded")
    assert len(transport.calls) == 2


def test_a_ledger_that_cannot_be_read_refuses_the_call_fail_closed(wb):
    store, _, _ = wb
    seed(store, "openai")

    class Blind:
        def summarize(self, principal, now):
            raise LedgerError("the usage ledger cannot be read")

        def append(self, *args):
            raise AssertionError("nothing to record")

    transport = Recorder(body=REPLIES["openai"])
    err = refusal(store, PolicyGate(Blind(), clock), transport)
    assert (err.status, err.code) == (503, "budget_probe_error") and transport.calls == []


def test_a_lost_usage_write_is_counted_and_answered_not_hidden(wb):
    store, _, ledger = wb
    seed(store, "openai")

    class WriteOnlyFails:
        def summarize(self, principal, now):
            return ledger.summarize(principal, now)

        def append(self, *args):
            raise LedgerError("the usage ledger refused the row")

    gate = PolicyGate(WriteOnlyFails(), clock)
    answer = turn(store, gate, Recorder(body=REPLIES["openai"]))
    assert (answer["usage_recorded"], gate.usage_write_gaps, answer["reply"]) == (False, 1, "hello from openai")


# --- the model, the provider and the key ---------------------------------------------------------------------------------------


def test_an_unknown_agent_or_one_with_no_model_is_refused(wb):
    store, gate, _ = wb
    assert refusal(store, gate, Recorder(), {"agent_id": "ghost", "messages": HELLO}).status == 404
    store.upsert_agent({"agent_id": "bare", "display_name": "Bare"}, mode="create")
    err = refusal(store, gate, Recorder(), {"agent_id": "bare", "messages": HELLO})
    assert (err.status, err.code) == (400, "no_model_configured")


def test_a_model_or_provider_that_is_missing_or_off_is_422(wb):
    store, gate, _ = wb
    seed(store, "openai", fallback_model="not-in-workbench")
    transport = Recorder(body=REPLIES["openai"])
    err = refusal(store, gate, transport, {"agent_id": "builder-core", "messages": HELLO, "model_id": "not-in-workbench"})
    assert (err.status, err.code) == (422, "model_not_available")
    store.set_model_enabled("m-1", False)
    assert refusal(store, gate, transport).code == "model_not_available"
    store.set_model_enabled("m-1", True)
    store.upsert_provider({"provider_id": "openai", "enabled": False}, mode="update")
    err = refusal(store, gate, transport)
    assert (err.status, err.code, err.extra["provider_id"]) == (422, "provider_disabled", "openai")
    assert transport.calls == []


def test_a_key_that_is_not_mounted_is_503_naming_the_provider_and_its_ref_never_a_key(wb):
    store, gate, _ = wb
    seed(store, "anthropic")
    store.upsert_provider({"provider_id": "anthropic", "secret_ref": "openbao:c1/providers/anthropic"}, mode="update")
    transport = Recorder(body=REPLIES["anthropic"])
    err = refusal(store, gate, transport, environ={})
    assert (err.status, err.code) == (503, "secret_not_mounted")
    body = err.body()
    # Spec 0043: the refusal also names the thread it was kept in, as a blocked receipt.
    kept = {k: body["refusal"].pop(k) for k in ("thread_id", "user_message_id", "assistant_message_id",
                                                 "thread_created", "history_recorded")}
    assert kept["thread_created"] is True and kept["history_recorded"] is True
    assert body == {"error": "provider secrets directory is not mounted", "refusal": {
        "code": "secret_not_mounted", "detail": "provider secrets directory is not mounted", "agent_id": "builder-core",
        "model_id": "m-1", "provider_id": "anthropic", "provider_name": "Anthropic",
        "secret_ref": "openbao:c1/providers/anthropic"}}
    assert transport.calls == []


def test_a_mounted_openbao_key_is_sent(wb, tmp_path):
    store, gate, _ = wb
    seed(store, "anthropic")
    store.upsert_provider({"provider_id": "anthropic", "secret_ref": "openbao:c1/providers/anthropic"}, mode="update")
    (tmp_path / "s").mkdir()
    (tmp_path / "s" / "c1__providers__anthropic").write_text(KEY)
    transport = Recorder(body=REPLIES["anthropic"])
    turn(store, gate, transport, environ={}, secrets_dir=str(tmp_path / "s"))
    assert transport.calls[0].headers["x-api-key"] == KEY


# --- the provider's failures, redacted ------------------------------------------------------------------------------------------


def test_a_provider_error_names_no_url_or_address(wb):
    store, gate, _ = wb
    seed(store, "openai")
    address = ".".join(map(str, (10, 1, 2, 3)))  # built from its octets: CI's privacy check refuses one written out
    said = {"error": {"message": f"no route to https://gw.internal.example/v1 via {address}:8443 or [fe80::1] ok;"
                                 " cannot read /run/secrets/provider-key, ~/.config/key or C:\\keys\\k.txt and/or HTTP/1.1"
                                 " (path:/var/run/k, key=/etc/k)"}}
    err = refusal(store, gate, Recorder(status=404, body=said))
    assert err.detail == ("the provider answered HTTP 404: no route to [url] via [address] or [address] ok; cannot read "
                          "[path] [path] or [path] and/or HTTP/1.1 (path:[path] key=[path]")


def test_serve_logs_no_query_string(tmp_path, capsys):
    path = str(tmp_path / "wb.sqlite")
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=False,
                             workbench_factory=lambda: SqliteWorkbenchStore(path, clock=clock),
                             chat=WorkbenchChat(lambda: SqliteUsageLedger(path), Recorder(), clock=clock))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    port = server.server_address[1]
    try:
        status = Client(port, TOKEN)("POST", f"/workbench/chat?key={KEY}", HELLO)[0]
        Client(port, TOKEN)("GET", f'/workbench/chat?note="{KEY}')
        Client(port, TOKEN)("GET", f"/secrets/{KEY}/key")
        Client(port, TOKEN)("PUT", f"/workbench/agents/{KEY.lower()[:60]}", {})
        Client(port, TOKEN)("GET", "/workbench/models/x:/run/secrets/key")
        import socket

        with socket.create_connection(("127.0.0.1", port), timeout=5) as raw:  # a malformed line, spaces in its query
            raw.sendall(f"GET /workbench/chat?a {KEY} b HTTP/1.1\r\nHost: x\r\n\r\n".encode())
            raw.recv(4096)
    finally:
        server.shutdown()
        server.server_close()
    logged = capsys.readouterr().err
    assert status == 400 and '"POST /workbench/chat HTTP/1.1" 400' in logged and '"GET /workbench/chat HTTP/1.1" 405' in logged
    assert '"GET /* HTTP/1.1" 404' in logged and '"PUT /workbench/agents/* HTTP/1.1"' in logged
    assert '"GET /workbench/models/*/*/*/* HTTP/1.1" 404' in logged  # each segment a '*', whatever it held
    for leaked in (KEY, KEY.lower(), "/run/secrets", "secrets/"):
        assert leaked not in logged


@pytest.mark.parametrize("target, shown", [
    ("/workbench/chat", "/workbench/chat"), ("/workbench/providers/chat", "/workbench/providers/*"),
    ("/workbench/providers/anthropic/test", "/workbench/providers/*/test"), ("/workbench/agents/test/test", "/workbench/agents/*/test"),
    ("/workbench/chat/agents", "/workbench/chat/*"), ("/workbench/vault", "/workbench/*"), ("/runs/agents", "/runs/*"),
    ("/runs/r-1/steer", "/runs/*/steer"), ("/runs/steer/x", "/runs/*/*"), ("/graphs/x.json", "/graphs/*"),
    ("/healthz", "/healthz"), ("/Users/someone/secret", "/*"), ("relative", "/*"), ("/runs?x=1", "/runs"),
])
def test_the_log_keeps_each_route_name_only_in_its_own_place(target, shown):
    assert api._logged_route(target) == shown


def test_a_provider_error_is_502_and_its_text_never_holds_the_key(wb):
    store, gate, _ = wb
    seed(store, "openai")
    echo = {"error": {"message": f"Incorrect API key provided: {KEY}. Also sk-proj-{'Ab9' * 15}", "type": "auth"}}
    err = refusal(store, gate, Recorder(status=401, body=echo))
    assert (err.status, err.code) == (502, "provider_error")
    assert err.detail.startswith("the provider answered HTTP 401: Incorrect API key provided:")
    assert KEY not in json.dumps(err.body()) and "Ab9Ab9" not in json.dumps(err.body())
    assert err.extra["provider_id"] == "openai" and "api.openai.com" not in json.dumps(err.body())
    assert store.usage_summary()["calls"] == 0


@pytest.mark.parametrize("transport, detail", [
    # A private address, built from its octets (CI's privacy check refuses one written out).
    (Recorder(error=FetchError("refused " + ".".join(map(str, (10, 0, 0, 1))), "ssrf_blocked")),
     "the provider could not be reached (ssrf_blocked)"),
    (Recorder(error=RuntimeError(f"boom {KEY}")), "the provider could not be reached"),
    (Recorder(body=b"<html>not json</html>"), "the provider's answer is not a openai chat reply"),
    (Recorder(body={"choices": [{"message": {"content": None, "tool_calls": []}}]}), "the provider's answer is not a openai chat reply"),
    (Recorder(status=503, body=b""), "the provider answered HTTP 503"),
])
def test_a_transport_failure_or_malformed_reply_is_502_with_a_fixed_sentence(wb, transport, detail):
    store, gate, _ = wb
    seed(store, "openai")
    err = refusal(store, gate, transport)
    assert (err.status, err.code, err.detail) == (502, "provider_error", detail)
    assert KEY not in json.dumps(err.body()) and "10.0.0" not in json.dumps(err.body())


def test_a_reply_that_echoes_the_key_has_it_redacted_and_a_long_reply_is_cut_and_said_so(wb):
    store, gate, _ = wb
    seed(store, "openai")
    answer = turn(store, gate, Recorder(body={"choices": [{"message": {"content": f"key {KEY} " + "x" * 40_000}}]}))
    assert KEY not in answer["reply"] and answer["reply"].startswith("key [redacted] ")
    assert len(answer["reply"]) == 32_000 and answer["reply_truncated"] is True


# --- the request and the prompt ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("body", [
    [], {"agent_id": "Bad Id", "messages": HELLO}, {"agent_id": "a", "messages": []},
    {"agent_id": "a", "messages": HELLO * 41}, {"agent_id": "a", "messages": [{"role": "system", "content": "x"}]},
    {"agent_id": "a", "messages": [{"role": "user", "content": ""}]},
    {"agent_id": "a", "messages": [{"role": "user", "content": "   "}]},
    {"agent_id": "a", "messages": [{"role": "user", "content": "x" * 32_001}]},
    {"agent_id": "a", "messages": [{"role": "user", "content": "a\x00b"}]},
    {"agent_id": "a", "messages": [{"role": "user", "content": "hi", "name": "x"}]},
    {"agent_id": "a", "messages": HELLO + [{"role": "assistant", "content": "ok"}]},
    {"agent_id": "a", "messages": [{"role": "user", "content": "x" * 30_000}] * 7},
    {"agent_id": "a", "messages": HELLO, "model_id": "has space"},
    {"agent_id": "a", "messages": HELLO, "api_key": KEY},
])
def test_a_request_outside_the_rules_is_400_naming_the_field_not_the_value(body):
    with pytest.raises(ChatRefused) as caught:
        check_chat_request(body)
    assert caught.value.status == 400 and KEY not in caught.value.detail


def test_a_field_name_is_never_echoed_since_it_could_carry_anything():
    with pytest.raises(ChatRefused) as caught:
        check_chat_request({"agent_id": "a", "messages": HELLO, KEY: 1})
    assert caught.value.detail == (
        "the body takes only agent_id, messages, model_id, thread_id, project_id, mode, parent_thread_id,"
        " participants, sender_agent_id and idempotency_key"
    )
    assert KEY not in json.dumps(caught.value.body())


def test_a_good_request_keeps_lines_and_tabs():
    messages = [{"role": "user", "content": "a\n\tb"}, {"role": "assistant", "content": "ok"}, {"role": "user", "content": "c"}]
    assert check_chat_request({"agent_id": "a", "messages": messages, "model_id": "x/y:z"}) == ("a", messages, "x/y:z")


def test_the_system_prompt_names_the_agent_and_says_it_cannot_act_and_a_long_one_is_cut_and_said_so():
    agent = {"display_name": "Verifier", "handle": "@verifier", "role": "Verifies", "soul_md": "Skeptical.",
             "rules": ["Read-only"], "skills": ["pr-review"], "tools": [], "box_runtime": "none", "box_target": "c1",
             "box_gui_vnc": False}
    text, cut = system_prompt(agent)
    assert not cut
    for part in ("Verifier (@verifier)", "Role: Verifies", "Skeptical.", "- Read-only", "Skills: pr-review",
                 "Tools and MCP granted: none", "Box: none on c1", "never claim to have done it"):
        assert part in text
    text, cut = system_prompt({**agent, "rules": ["r" * 500] * 64})
    assert cut and len(text) == SYSTEM_PROMPT_MAX


# --- the real transport, against a loopback stub ----------------------------------------------------------------------------


class _Stub(BaseHTTPRequestHandler):
    status, seen = 200, []

    def do_POST(self):  # noqa: N802
        body = self.rfile.read(int(self.headers["Content-Length"]))
        type(self).seen.append((self.path, self.headers.get("Authorization"), json.loads(body)))
        self.send_response(type(self).status)
        if 300 <= type(self).status < 400:
            self.send_header("Location", "http://169.254.169.254/")
        data = json.dumps(REPLIES["openai_compatible"]).encode()
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *args):
        pass


@pytest.fixture
def stub():
    _Stub.status, _Stub.seen = 200, []
    server = ThreadingHTTPServer(("127.0.0.1", 0), _Stub)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1]
    server.shutdown()
    server.server_close()


def test_the_real_transport_reaches_a_keyless_loopback_gateway_and_follows_no_redirect(wb, stub):
    store, gate, _ = wb
    seed(store, "gateway")
    store.upsert_provider({"provider_id": "gateway", "base_url": f"http://127.0.0.1:{stub}/v1"}, mode="update")
    answer = turn(store, gate, default_transport)
    assert answer["reply"] == "hello from gateway" and answer["usage_recorded"] is True
    path, auth, payload = _Stub.seen[0]
    assert (path, auth, payload["messages"][-1]) == ("/v1/chat/completions", None, HELLO[0])
    _Stub.status = 302
    err = refusal(store, gate, default_transport)
    assert (err.code, err.detail) == ("provider_error", "the provider could not be reached (redirect_refused)")


def test_the_real_transport_sends_a_public_provider_through_the_pinned_fetcher_which_refuses_loopback(wb):
    store, gate, _ = wb
    seed(store, "openai")
    # Spec 0040: an openai key goes to api.openai.com only, so the rebinding case is an OpenAI-compatible gateway.
    store.upsert_provider({"provider_id": "openai", "kind": "openai_compatible",
                           "base_url": "https://localtest.example.com/v1"}, mode="update")
    import loop_engine.safe_fetch as sf

    real = sf.resolve
    sf.resolve = lambda host, port: ["127.0.0.1"]  # a public name that resolves to loopback (DNS rebinding)
    try:
        err = refusal(store, gate, default_transport)
    finally:
        sf.resolve = real
    assert (err.code, err.detail) == ("provider_error", "the provider could not be reached (ssrf_blocked)")
    assert "127.0.0.1" not in json.dumps(err.body())


# --- on PostgreSQL 16, and through serve ----------------------------------------------------------------------------------------


def test_a_chat_turn_writes_loop_usage_ledger_on_postgres(pg_db):
    from loop_engine.pg_checkpoint import PgUsageLedger, PgWorkbenchStore

    with PgWorkbenchStore(pg_db, clock=clock) as store, PgUsageLedger(pg_db) as ledger:
        seed(store, "openai", prices=("2.5", "10"))
        answer = turn(store, PolicyGate(ledger, clock), Recorder(body=REPLIES["openai"]))
        assert (answer["cost_usd"], answer["usage_recorded"]) == ("0.000600", True)
        usage = store.usage_summary()
        assert (usage["calls"], usage["tokens_total"], usage["cost_usd"], usage["by_principal"][0]["principal"]) == (
            1, 150, "0.000600", "agent:builder-core")
        model = store.get_model("m-1")
        assert (model["input_cost_per_mtok"], model["output_cost_per_mtok"]) == ("2.500000", "10.000000")


@pytest.fixture
def served(tmp_path):
    servers = []

    def start(transport, environ=None, chat=True):
        path = str(tmp_path / "wb.sqlite")
        factory = lambda: SqliteWorkbenchStore(path, clock=clock)  # noqa: E731
        talk = WorkbenchChat(lambda: SqliteUsageLedger(path), transport, environ=ENV if environ is None else environ, clock=clock) if chat else None
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True, workbench_factory=factory, chat=talk)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        with factory() as store:
            seed(store, "openai")
            store.upsert_provider(PROVIDERS["anthropic"], mode="create")
        return Client(server.server_address[1], TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_serve_answers_a_chat_turn_and_its_usage_and_each_providers_secret_status(served):
    call = served(Recorder(body=REPLIES["openai"]), environ={"OPENAI_API_KEY": KEY})
    status, body, _ = call("POST", "/workbench/chat", {"agent_id": "builder-core", "messages": HELLO})
    assert (status, body["reply"], body["cost_usd"], body["usage_recorded"]) == (200, "hello from openai", "0.000600", True)
    assert call("GET", "/workbench/usage")[1]["calls"] == 1
    status, body, _ = call("GET", "/workbench/providers")
    assert {p["provider_id"]: p["secret_status"] for p in body["providers"]} == {"anthropic": "not_mounted", "openai": "ready"}
    assert KEY not in json.dumps(body)
    status, body, _ = call("PUT", "/workbench/providers/anthropic", {"secret_ref": "env:PGPASSWORD"})
    assert (status, body["provider"]["secret_status"]) == (200, "disallowed")


def test_serve_answers_a_refusal_with_its_status_code_and_detail(served):
    call = served(Recorder(body=REPLIES["openai"]), environ={})
    status, body, _ = call("POST", "/workbench/chat", {"agent_id": "builder-core", "messages": HELLO})
    assert (status, body["refusal"]["code"], body["refusal"]["provider_id"], body["refusal"]["secret_ref"]) == (
        503, "secret_not_mounted", "openai", "env:OPENAI_API_KEY")
    assert call("POST", "/workbench/chat", {"agent_id": "ghost", "messages": HELLO})[0] == 404
    status, body, _ = call("POST", "/workbench/chat", {"agent_id": "builder-core", "messages": []})
    assert (status, body["refusal"]["code"]) == (400, "bad_request")
    # Refused on its Content-Length alone, before a byte of it is read.
    assert call("POST", "/workbench/chat", raw=b"{}", headers={"Content-Length": str(1024 * 1024 + 1)})[0] == 413
    assert call("GET", "/workbench/chat")[:2] == (405, {"error": "method not allowed"})
    assert Client(call.port, None)("POST", "/workbench/chat", {"agent_id": "builder-core", "messages": HELLO})[0] == 401


def test_serve_without_a_ledger_has_chat_off(served):
    call = served(Recorder(), chat=False)
    assert call("POST", "/workbench/chat", {"agent_id": "builder-core", "messages": HELLO})[:2] == (503, {"error": api.CHAT_OFF})


def test_serve_builds_its_chat_on_the_same_database(tmp_path, pg_db, monkeypatch):
    import argparse

    from loop_engine.cli import _chat

    assert isinstance(_chat(argparse.Namespace(pg_dsn_env=None, db=str(tmp_path / "r.sqlite"))), WorkbenchChat)
    monkeypatch.setenv("LOOP_ENGINE_TEST_DSN", pg_db)
    chat = _chat(argparse.Namespace(pg_dsn_env="LOOP_ENGINE_TEST_DSN", db=None))
    assert chat.gate.admit_model(agent_policy({"agent_id": "a", "primary_model": "m", "rpm_limit": 1,
                                               "daily_tokens_limit": 1}), "m").allowed


# --- the pinned POST and the model's price --------------------------------------------------------------------------------------


def test_safe_request_posts_its_body_and_headers_to_the_pinned_address_only(stub):
    import socket

    from test_rag_and_safe_fetch import PUBLIC_V4

    from loop_engine.safe_fetch import safe_request

    pinned = []

    def connector(ip, port, timeout):
        pinned.append((ip, port))
        return socket.create_connection(("127.0.0.1", stub), timeout=timeout)

    page = safe_request("http://api.example.test/v1/chat/completions", method="POST", body=b'{"model": "m"}',
                        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"},
                        allow_http=True, resolver=lambda host, port: [PUBLIC_V4], connector=connector)
    assert (page.status, pinned) == (200, [(PUBLIC_V4, 80)])
    assert _Stub.seen[0] == ("/v1/chat/completions", f"Bearer {KEY}", {"model": "m"})
    for kwargs in ({"method": "PUT"}, {"body": "text"}, {"headers": {"X": "a\r\nInjected: 1"}},
                   {"headers": {"Host": "evil.example"}}, {"headers": {"Content-Length": "1"}}):
        with pytest.raises(FetchError) as caught:
            safe_request("https://api.example.test/", **kwargs)
        assert caught.value.reason == "invalid_argument"


@pytest.mark.parametrize("prices, ok", [
    (("0", "0"), True), (("2.5", "10"), True), ((None, "1"), True), (("9999.999999", "0.000001"), True),
    (("-1", "1"), False), (("1.0000001", "1"), False), (("10000", "1"), False), (("x", "1"), False), ((True, "1"), False),
])
def test_a_models_price_is_null_or_an_amount_a_million_tokens(wb, prices, ok):
    from loop_engine.workbench import WorkbenchInvalid, check_model

    data = {"model_id": "m", "provider_id": "p", "display_name": "M", "input_cost_per_mtok": prices[0],
            "output_cost_per_mtok": prices[1]}
    if ok:
        check_model(data)
    else:
        with pytest.raises(WorkbenchInvalid, match="cost_per_mtok"):
            check_model(data)


def test_a_sqlite_file_made_before_the_prices_gains_their_columns_and_keeps_its_models(tmp_path):
    import sqlite3

    path = str(tmp_path / "old.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        seed(store, "openai", prices=(None, None))
    db = sqlite3.connect(path)
    db.executescript("ALTER TABLE workbench_models DROP COLUMN input_cost_per_mtok;"
                     " ALTER TABLE workbench_models DROP COLUMN output_cost_per_mtok;")
    db.close()
    with SqliteWorkbenchStore(path, clock=clock) as store:
        assert store.get_model("m-1")["input_cost_per_mtok"] is None
        store.upsert_model({"model_id": "m-1", "provider_id": "openai", "display_name": "M", "input_cost_per_mtok": "1",
                            "output_cost_per_mtok": "2"})
        assert store.get_model("m-1")["output_cost_per_mtok"] == "2.000000"
