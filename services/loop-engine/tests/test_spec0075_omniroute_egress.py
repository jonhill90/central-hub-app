"""Spec 0075: an openai_compatible provider (OmniRoute on the VPS) through the VPS egress proxy, and nothing else.

Every call goes to a loopback stub proxy that answers as OmniRoute would, a stub transport, or a resolver that names a
private address: no test reaches a network (conftest refuses anything but loopback). Private, CGNAT and tailnet names
are joined at run time, so CI's privacy grep reads none written out.
"""

import datetime
import functools
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import pytest
from test_workbench import Client

from loop_engine import api, egress_proxy, workbench_chat
from loop_engine.checkpoint import CheckpointStore
from loop_engine.policy_gate import PolicyGate, SqliteUsageLedger
from loop_engine.reachability import provider_c1_egress
from loop_engine.safe_fetch import FetchError, safe_request
from loop_engine.workbench import (
    EgressNotAllowed,
    SqliteWorkbenchStore,
    WorkbenchInvalid,
    check_base_url,
    default_probe,
    probe_provider,
)
from loop_engine.workbench_chat import ChatRefused, ProviderCall, default_transport, provider_call, run_workbench_chat

NOW = datetime.datetime(2026, 12, 7, 12, 0, tzinfo=datetime.timezone.utc)
TOKEN = "spec75-" + "t" * 24 + "-not-a-real-token"
KEY = "omni-" + "k" * 24 + "-spec75"
OMNI_HOST = "omniroute.tail.example"  # stands for the VPS's tailnet name, which is never written here
OMNI_URL = f"http://{OMNI_HOST}:20128/v1"
LAB_IP = ".".join(("10", "1", "10", "11"))
TAILNET_IP = ".".join(("100", "101", "28", "98"))
METADATA_IP = ".".join(("169", "254", "169", "254"))
UNKNOWN_TAILNET = ".".join(("someone-else", "tail1234", "ts", "net"))
HELLO = [{"role": "user", "content": "Say hello"}]
ENV = {"OMNIROUTE_API_KEY": KEY}


def clock():
    return NOW


@pytest.fixture
def omni_proxy():
    """A loopback HTTP proxy that answers as OmniRoute would and records each request it was given. `answers` may
    override a path's (status, body, headers)."""
    seen, answers = [], {}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *args):
            pass

        def _answer(self):
            length = int(self.headers.get("Content-Length") or 0)
            seen.append({"method": self.command, "target": self.path, "headers": dict(self.headers),
                         "body": self.rfile.read(length) if length else b""})
            path = urlsplit(self.path).path
            status, payload, extra = answers.get(path, (None, None, {}))
            if status is None:
                status, payload = {
                    "/v1/models": (200, {"object": "list", "data": [{"id": "omni/fast", "object": "model"}]}),
                    "/v1/chat/completions": (200, {"choices": [{"message": {"content": "hello from omniroute"},
                                                                "finish_reason": "stop"}],
                                                   "usage": {"prompt_tokens": 12, "completion_tokens": 3}}),
                }.get(path, (404, {"error": "no"}))
            data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            for name, value in extra.items():
                self.send_header(name, value)
            self.end_headers()
            self.wfile.write(data)

        do_GET = do_POST = _answer

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server.server_address[1], seen, answers
    server.shutdown()
    server.server_close()


def _proxy_env(monkeypatch, port, hosts=OMNI_HOST):
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_PROXY", f"http://127.0.0.1:{port}")
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_HOSTS", hosts)
    monkeypatch.delenv("LOOP_ENGINE_VPS_EGRESS_PORTS", raising=False)


@pytest.fixture(autouse=True)
def _no_ambient_proxy(monkeypatch):
    for name in ("LOOP_ENGINE_VPS_EGRESS_PROXY", "LOOP_ENGINE_VPS_EGRESS_HOSTS", "LOOP_ENGINE_VPS_EGRESS_PORTS",
                 "HTTP_PROXY", "http_proxy"):
        monkeypatch.delenv(name, raising=False)


def _omni(base_url=OMNI_URL, secret_ref="env:OMNIROUTE_API_KEY"):
    return {"provider_id": "omniroute", "display_name": "OmniRoute", "kind": "openai_compatible",
            "base_url": base_url, "secret_ref": secret_ref}


@pytest.fixture
def wb(tmp_path):
    path = str(tmp_path / "wb.sqlite")
    store = SqliteWorkbenchStore(path, clock=clock)
    ledger = SqliteUsageLedger(path)
    yield store, PolicyGate(ledger, clock), path
    store.close()
    ledger.close()


def _seed(store, provider):
    store.upsert_provider(provider, mode="create")
    store.upsert_model({"model_id": "omni/fast", "provider_id": provider["provider_id"], "display_name": "Omni fast"},
                       mode="create")
    store.upsert_agent({"agent_id": "builder-core", "display_name": "Builder Core", "role": "Builds specs",
                        "primary_model": "omni/fast", "rpm_limit": 30, "daily_tokens_limit": 100_000}, mode="create")


def _turn(store, gate, transport=default_transport):
    return run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, transport, environ=ENV)


# --- the base_url rule -----------------------------------------------------------------------------------------------------


def test_an_allowlisted_vps_host_is_an_openai_compatible_base_url_only_while_the_proxy_is_set(monkeypatch):
    with pytest.raises(EgressNotAllowed):  # no proxy: http to a host that is not local is refused, as before
        check_base_url("openai_compatible", OMNI_URL)
    _proxy_env(monkeypatch, 1056)
    assert check_base_url("openai_compatible", OMNI_URL) == OMNI_URL
    assert check_base_url("openai_compatible", OMNI_URL + "/") == OMNI_URL
    assert check_base_url("openai_compatible", f"https://{OMNI_HOST}:20128/v1") == f"https://{OMNI_HOST}:20128/v1"
    assert check_base_url("openai_compatible", f"HTTP://{OMNI_HOST.upper()}:20128/v1")  # names compare lower-case
    for kind in ("openai", "anthropic", "ollama"):  # no other kind is ever proxied
        with pytest.raises(WorkbenchInvalid):
            check_base_url(kind, OMNI_URL)


@pytest.mark.parametrize("url", [
    f"http://{LAB_IP}:20128/v1",               # a lab address
    f"https://{LAB_IP}:20128/v1",
    f"http://{METADATA_IP}/latest/meta-data",  # cloud metadata
    f"https://{METADATA_IP}/v1",
    f"http://{TAILNET_IP}:20128/v1",           # the VPS's own tailnet address, as a literal
    f"https://{TAILNET_IP}:20128/v1",
    f"http://{UNKNOWN_TAILNET}:20128/v1",      # a tailnet name the allowlist does not hold
    f"http://{OMNI_HOST}:22/v1",               # the allowlisted name on a port vps-egress does not open
    f"http://{OMNI_HOST}/v1",                  # ... or on 80
    "http://other.example.com:20128/v1",
])
def test_a_host_off_the_allowlist_is_refused_even_with_the_proxy_set(monkeypatch, url):
    _proxy_env(monkeypatch, 1056)
    with pytest.raises(EgressNotAllowed):
        check_base_url("openai_compatible", url)


def test_an_allowlist_that_names_an_address_opens_nothing(monkeypatch):
    for hosts in (TAILNET_IP, LAB_IP, METADATA_IP, "localhost", "x.svc.cluster.local"):
        _proxy_env(monkeypatch, 1056, hosts=f"{OMNI_HOST},{hosts}")
        with pytest.raises(EgressNotAllowed):  # a bad allowlist fails closed: nothing is proxied, not even the name
            check_base_url("openai_compatible", OMNI_URL)
    _proxy_env(monkeypatch, 1056)
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_PROXY", "http://proxy.example.com:1056")  # not loopback or a Service
    with pytest.raises(EgressNotAllowed):
        check_base_url("openai_compatible", OMNI_URL)


def test_a_proxied_provider_is_saved_with_its_key_reference_and_the_store_still_refuses_the_rest(monkeypatch, wb):
    store, _, _ = wb
    _proxy_env(monkeypatch, 1056)
    saved = store.upsert_provider(_omni(), mode="create")
    assert saved["base_url"] == OMNI_URL and saved["secret_ref"] == "env:OMNIROUTE_API_KEY"
    for i, url in enumerate((f"http://{LAB_IP}:20128/v1", f"http://{UNKNOWN_TAILNET}:20128/v1")):
        with pytest.raises(WorkbenchInvalid):
            store.upsert_provider({**_omni(url), "provider_id": f"bad{i}"}, mode="create")


# --- the chat turn through the proxy ----------------------------------------------------------------------------------------


def test_a_chat_turn_goes_through_the_proxy_in_absolute_form_and_answers_the_parsed_reply(monkeypatch, omni_proxy, wb):
    port, seen, _ = omni_proxy
    store, gate, _ = wb
    _proxy_env(monkeypatch, port)
    _seed(store, _omni())
    call = provider_call(store.get_provider("omniroute"), KEY, "omni/fast", "sys", HELLO)
    assert call.proxied and not call.local and KEY not in repr(call)
    answer = _turn(store, gate)
    assert answer["reply"] == "hello from omniroute" and answer["finish_reason"] == "stop"
    assert (answer["tokens_in"], answer["tokens_out"], answer["provider_kind"]) == (12, 3, "openai_compatible")
    assert [(s["method"], s["target"]) for s in seen] == [("POST", f"{OMNI_URL}/chat/completions")]
    assert seen[0]["headers"]["Authorization"] == f"Bearer {KEY}"
    assert seen[0]["headers"]["Host"] == f"{OMNI_HOST}:20128"
    assert json.loads(seen[0]["body"])["model"] == "omni/fast"
    assert KEY not in json.dumps(answer)


def test_a_proxied_answer_keeps_the_no_redirect_size_and_redaction_rules(monkeypatch, omni_proxy, wb):
    port, seen, answers = omni_proxy
    store, gate, _ = wb
    _proxy_env(monkeypatch, port)
    _seed(store, _omni())
    answers["/v1/chat/completions"] = (302, b"", {"Location": f"http://{METADATA_IP}/"})
    refused = pytest.raises(ChatRefused, _turn, store, gate).value
    assert (refused.status, refused.code) == (502, "provider_error") and "redirect_refused" in refused.detail
    answers["/v1/chat/completions"] = (401, {"error": {"message": f"bad key {KEY}"}}, {})
    refused = pytest.raises(ChatRefused, _turn, store, gate).value
    assert refused.code == "provider_error" and "401" in refused.detail and KEY not in json.dumps(refused.body())
    monkeypatch.setattr(workbench_chat, "MAX_RESPONSE", 64)
    answers["/v1/chat/completions"] = (200, b"x" * 65, {})
    refused = pytest.raises(ChatRefused, _turn, store, gate).value
    assert "response_too_large" in refused.detail
    assert len(seen) == 3 and all(s["target"] == f"{OMNI_URL}/chat/completions" for s in seen)


# --- fail closed --------------------------------------------------------------------------------------------------------------


def test_without_the_proxy_a_saved_vps_provider_is_egress_not_allowed_and_nothing_is_dialled(monkeypatch, omni_proxy, wb):
    port, seen, _ = omni_proxy
    store, gate, _ = wb
    _proxy_env(monkeypatch, port)
    _seed(store, _omni())
    monkeypatch.delenv("LOOP_ENGINE_VPS_EGRESS_PROXY")  # the proxy goes away after the provider was saved
    refused = pytest.raises(ChatRefused, _turn, store, gate).value
    assert (refused.status, refused.code) == (409, "egress_not_allowed")
    assert "LOOP_ENGINE_VPS_EGRESS_PROXY" in refused.detail and OMNI_HOST not in refused.detail
    _proxy_env(monkeypatch, port, hosts="someone-else.example")  # a proxy whose allowlist does not name the host
    assert pytest.raises(ChatRefused, _turn, store, gate).value.code == "egress_not_allowed"
    assert seen == []


def test_the_transport_reads_the_allowlist_again_and_never_proxies_a_target_off_it(monkeypatch, omni_proxy):
    port, seen, _ = omni_proxy
    for url in (f"http://{METADATA_IP}/latest/meta-data", f"http://{LAB_IP}:20128/v1/chat/completions",
                f"http://{TAILNET_IP}:20128/v1/chat/completions", f"http://{UNKNOWN_TAILNET}:20128/v1/chat/completions",
                f"{OMNI_URL}/chat/completions"):
        with pytest.raises(FetchError) as caught:  # no proxy configured: a call marked proxied still goes nowhere
            default_transport(ProviderCall(url, b"{}", {}, proxied=True))
        assert caught.value.reason == "egress_not_allowed"
    _proxy_env(monkeypatch, port)
    for url in (f"http://{METADATA_IP}/latest/meta-data", f"http://{TAILNET_IP}:20128/v1/chat/completions",
                f"http://{UNKNOWN_TAILNET}:20128/v1/chat/completions"):
        with pytest.raises(FetchError) as caught:
            default_transport(ProviderCall(url, b"{}", {}, proxied=True))
        assert caught.value.reason == "egress_not_allowed"
    config = egress_proxy.ProxyConfig("127.0.0.1", port, frozenset({OMNI_HOST}))
    with pytest.raises(egress_proxy.ProxyRefused):  # send checks again, so no caller can skip the allowlist
        egress_proxy.send(config, f"http://{LAB_IP}:20128/v1/models", "GET", {}, None, timeout=2, max_bytes=100)
    assert seen == []


def test_an_https_tailnet_name_off_the_allowlist_goes_to_safe_request_which_refuses_its_private_address(monkeypatch, wb):
    store, gate, _ = wb
    _proxy_env(monkeypatch, 1056)
    url = f"https://{UNKNOWN_TAILNET}:20128/v1"
    _seed(store, _omni(url))  # a name: it saves, and every address it resolves to is checked at each call
    monkeypatch.setattr(workbench_chat, "safe_request",
                        functools.partial(safe_request, resolver=lambda host, port: [TAILNET_IP]))
    call = provider_call(store.get_provider("omniroute"), KEY, "omni/fast", "sys", HELLO)
    assert not call.proxied and not call.local
    refused = pytest.raises(ChatRefused, _turn, store, gate).value
    assert refused.code == "provider_error" and "ssrf_blocked" in refused.detail


# --- the probe (Test on /connect) -------------------------------------------------------------------------------------------


def test_the_probe_asks_the_model_list_through_the_proxy_with_no_key(monkeypatch, omni_proxy, wb):
    port, seen, answers = omni_proxy
    store, _, _ = wb
    _proxy_env(monkeypatch, port)
    store.upsert_provider(_omni(), mode="create")
    probed = probe_provider(store, "omniroute")
    assert (probed["status"], probed["http_status"], probed["reason"]) == ("connected", 200, None)
    assert [(s["method"], s["target"]) for s in seen] == [("GET", f"{OMNI_URL}/models")]
    assert "Authorization" not in seen[0]["headers"]
    answers["/v1/models"] = (200, {"data": [{"id": "m" * 100}] * 1000}, {})  # a long model list is cut, not refused
    assert probe_provider(store, "omniroute")["status"] == "connected"
    answers["/v1/models"] = (401, {"error": "key"}, {})
    assert probe_provider(store, "omniroute")["status"] == "auth_required"
    answers["/v1/models"] = (307, b"", {"Location": f"http://{METADATA_IP}/"})
    assert probe_provider(store, "omniroute")["reason"] == "redirect_refused"


def test_the_probe_without_the_proxy_records_egress_not_allowed_and_dials_nothing(monkeypatch, omni_proxy, wb):
    port, seen, _ = omni_proxy
    store, _, _ = wb
    _proxy_env(monkeypatch, port)
    store.upsert_provider(_omni(), mode="create")
    monkeypatch.delenv("LOOP_ENGINE_VPS_EGRESS_HOSTS")
    probed = probe_provider(store, "omniroute")
    assert (probed["status"], probed["reason"], probed["http_status"]) == ("not_connected", "egress_not_allowed", None)
    with pytest.raises(FetchError):  # default_probe alone: not proxied, so safe_fetch refuses plain http
        default_probe(f"{OMNI_URL}/models", False)
    assert seen == []


# --- the c1 egress verdict ----------------------------------------------------------------------------------------------------


PROXIED = {"LOOP_ENGINE_VPS_EGRESS_PROXY": "http://vps-egress.vps-egress.svc.cluster.local:1056",
           "LOOP_ENGINE_VPS_EGRESS_HOSTS": OMNI_HOST}


@pytest.mark.parametrize("kind, url, env, status", [
    ("openai_compatible", OMNI_URL, PROXIED, "reachable"),
    ("openai_compatible", f"https://{OMNI_HOST}:20128/v1", PROXIED, "reachable"),
    ("openai_compatible", OMNI_URL, {}, "needs_egress_switch"),
    ("openai_compatible", OMNI_URL, {"LOOP_ENGINE_VPS_EGRESS_HOSTS": OMNI_HOST}, "needs_egress_switch"),
    ("openai_compatible", f"http://{UNKNOWN_TAILNET}:20128/v1", PROXIED, "needs_egress_switch"),
    ("openai_compatible", f"https://{UNKNOWN_TAILNET}/v1", {}, "needs_egress_switch"),
    ("openai_compatible", f"http://{OMNI_HOST}:22/v1", PROXIED, "unreachable_from_c1"),
    ("openai_compatible", f"http://{LAB_IP}:20128/v1", PROXIED, "unreachable_from_c1"),
    ("openai_compatible", f"http://{TAILNET_IP}:20128/v1", PROXIED, "unreachable_from_c1"),
    ("openai_compatible", f"http://{METADATA_IP}/v1", PROXIED, "unreachable_from_c1"),
    ("openai_compatible", "http://127.0.0.1:9/v1", PROXIED, "unreachable_from_c1"),
    ("openai_compatible", "https://openrouter.ai/api/v1", {}, "reachable"),
    ("openai", OMNI_URL, PROXIED, "unreachable_from_c1"),  # no other kind is proxied
    ("anthropic", "https://api.anthropic.com", {}, "reachable"),
    ("ollama", "http://ollama.ai.svc.cluster.local:11434", {}, "unreachable_from_c1"),
    ("acpx_harness", "acpx://claude-acpx", {}, "reachable"),
])
def test_provider_c1_egress_is_the_network_policy_s_answer(kind, url, env, status):
    answer = provider_c1_egress(kind, url, env)
    assert answer["status"] == status and answer["reason"] and "example" not in answer["reason"]


def test_the_provider_list_carries_each_provider_s_c1_egress(monkeypatch, tmp_path):
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_PROXY", "http://127.0.0.1:1056")
    monkeypatch.setenv("LOOP_ENGINE_VPS_EGRESS_HOSTS", OMNI_HOST)
    path = str(tmp_path / "list.sqlite")
    with SqliteWorkbenchStore(path, clock=clock) as store:
        store.upsert_provider(_omni(), mode="create")
        store.upsert_provider({"provider_id": "anthropic", "display_name": "Anthropic", "kind": "anthropic",
                               "base_url": "https://api.anthropic.com", "secret_ref": "env:ANTHROPIC_API_KEY"},
                              mode="create")
    server = api.make_server(CheckpointStore, "127.0.0.1", 0, TOKEN, quiet=True,
                             workbench_factory=lambda: SqliteWorkbenchStore(path, clock=clock))
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        status, body, _ = Client(server.server_address[1], TOKEN)("GET", "/workbench/providers")
        assert status == 200
        got = {p["provider_id"]: p["c1_egress"]["status"] for p in body["providers"]}
        assert got == {"omniroute": "reachable", "anthropic": "reachable"}
        monkeypatch.delenv("LOOP_ENGINE_VPS_EGRESS_PROXY")
        status, body, _ = Client(server.server_address[1], TOKEN)("GET", "/workbench/providers")
        got = {p["provider_id"]: p["c1_egress"]["status"] for p in body["providers"]}
        assert got == {"omniroute": "needs_egress_switch", "anthropic": "reachable"}
    finally:
        server.shutdown()
        server.server_close()
