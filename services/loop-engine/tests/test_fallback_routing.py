"""Graph Engineering Slice #3 (§6.2): Runtime `fallback_model` substitution in `workbench_chat` and `workbench_live`,
plus optional `usage_ledger` efficiency tie-breaker in `operational.score_models` and `routing_plan`.

Pure stdlib; zero DB schema migrations; no network traffic beyond loopback.
"""

from __future__ import annotations

import datetime
import json
import ssl
from decimal import Decimal

import pytest

from loop_engine.operational import EFFICIENCY_FLOOR, routing_plan, score_models
from loop_engine.policy_gate import PolicyDeniedError, PolicyGate, PolicySpec, SqliteUsageLedger
from loop_engine.providers import NodeRequest
from loop_engine.safe_fetch import FetchError, RedirectRefusedError, SsrfBlockedError
from loop_engine.workbench import EgressNotAllowed, SqliteWorkbenchStore
from loop_engine.workbench_chat import ChatRefused, ProviderAnswer, fetch_retryable_reason, run_workbench_chat
from loop_engine.workbench_live import ReplyArtifact, WorkbenchNodeExecutor

NOW = datetime.datetime(2026, 12, 10, 12, 0, 0, tzinfo=datetime.timezone.utc)
KEY_PRIMARY = "test-primary-secret-key-9X1a"
KEY_FALLBACK = "test-fallback-secret-key-4M8z"
ENV = {
    "OPENAI_API_KEY": KEY_PRIMARY,
    "ANTHROPIC_API_KEY": KEY_FALLBACK,
}
HELLO = [{"role": "user", "content": "Give a one-line status summary."}]


def _clock() -> datetime.datetime:
    return NOW


def _openai_body(text: str = "reply from primary", tin: int = 100, tout: int = 20) -> bytes:
    return json.dumps({
        "choices": [{"message": {"role": "assistant", "content": text}, "finish_reason": "stop"}],
        "usage": {"prompt_tokens": tin, "completion_tokens": tout},
    }).encode("utf-8")


def _anthropic_body(text: str = "reply from fallback", tin: int = 80, tout: int = 25) -> bytes:
    return json.dumps({
        "content": [{"type": "text", "text": text}],
        "stop_reason": "end_turn",
        "usage": {"input_tokens": tin, "output_tokens": tout},
    }).encode("utf-8")


def _seed_dual(
    store: SqliteWorkbenchStore,
    *,
    primary_enabled: bool = True,
    primary_provider_enabled: bool = True,
    fallback_enabled: bool = True,
    fallback_provider_enabled: bool = True,
    primary_prices: tuple[str | None, str | None] = ("5.0", "15.0"),
    fallback_prices: tuple[str | None, str | None] = ("1.0", "3.0"),
    fallback_model: str | None = "m-fallback",
    rpm_limit: int = 10,
    daily_tokens_limit: int = 100_000,
    daily_cost_usd_limit: str | None = None,
    primary_secret_ref: str | None = "env:OPENAI_API_KEY",
) -> None:
    store.upsert_provider({
        "provider_id": "p-primary",
        "display_name": "Primary OpenAI",
        "kind": "openai",
        "base_url": "https://api.openai.com/v1",
        "secret_ref": primary_secret_ref,
        "enabled": primary_provider_enabled,
    }, mode="create")
    store.upsert_provider({
        "provider_id": "p-fallback",
        "display_name": "Fallback Anthropic",
        "kind": "anthropic",
        "base_url": "https://api.anthropic.com",
        "secret_ref": "env:ANTHROPIC_API_KEY",
        "enabled": fallback_provider_enabled,
    }, mode="create")
    store.upsert_model({
        "model_id": "m-primary",
        "provider_id": "p-primary",
        "display_name": "Primary Model",
        "enabled": primary_enabled,
        "input_cost_per_mtok": primary_prices[0],
        "output_cost_per_mtok": primary_prices[1],
    }, mode="create")
    if fallback_model == "m-fallback":
        store.upsert_model({
            "model_id": "m-fallback",
            "provider_id": "p-fallback",
            "display_name": "Fallback Model",
            "enabled": fallback_enabled,
            "input_cost_per_mtok": fallback_prices[0],
            "output_cost_per_mtok": fallback_prices[1],
        }, mode="create")
    agent_row = {
        "agent_id": "builder-core",
        "display_name": "Builder Core",
        "role": "Builds verified slices",
        "soul_md": "Be concise and accurate.",
        "primary_model": "m-primary",
        "fallback_model": fallback_model,
        "rpm_limit": rpm_limit,
        "daily_tokens_limit": daily_tokens_limit,
        "daily_cost_usd_limit": daily_cost_usd_limit,
    }
    store.upsert_agent(agent_row, mode="create")


class _RoutingTransport:
    """Routes transport calls by model id in the JSON payload and tracks per-model call counts."""

    def __init__(self, handlers: dict[str, object]) -> None:
        self.handlers = handlers
        self.calls: list[tuple[str, object]] = []

    def count(self, model_id: str) -> int:
        return sum(1 for m, _ in self.calls if m == model_id)

    def __call__(self, call) -> ProviderAnswer:
        payload = json.loads(call.body.decode("utf-8"))
        model_id = payload["model"]
        self.calls.append((model_id, call))
        handler = self.handlers[model_id]
        if isinstance(handler, BaseException):
            raise handler
        if callable(handler):
            return handler(call)
        return handler


def _usage_rows(ledger: SqliteUsageLedger) -> list[dict]:
    rows = ledger._db.execute(
        "SELECT principal, run_id, model, tokens_in, tokens_out, cost_usd FROM usage_ledger ORDER BY usage_id"
    ).fetchall()
    return [
        {"principal": r[0], "run_id": r[1], "model": r[2], "tokens_in": r[3], "tokens_out": r[4], "cost_usd": r[5]}
        for r in rows
    ]


@pytest.fixture
def wb(tmp_path):
    path = str(tmp_path / "wb.sqlite")
    store = SqliteWorkbenchStore(path, clock=_clock)
    ledger = SqliteUsageLedger(path)
    gate = PolicyGate(ledger, _clock)
    yield path, store, gate, ledger
    store.close()
    ledger.close()


# --- 1. workbench_chat retryable fallback substitution ---------------------------------------------------------------


@pytest.mark.parametrize("primary_handler, expected_reason, expected_primary_calls", [
    (ProviderAnswer(503, b'{"error": {"message": "service unavailable"}}'), "http_5xx", 1),
    (ProviderAnswer(500, b'{"error": "internal server error"}'), "http_5xx", 1),
    (ProviderAnswer(429, b'{"error": {"message": "rate limit exceeded"}}'), "http_429", 1),
    (FetchError("cannot connect", "connect_failed"), "provider_unreachable", 1),
    (FetchError("timed out", "timeout"), "timeout", 1),
    (TimeoutError("socket timeout"), "timeout", 1),
    (ConnectionError("connection reset"), "provider_unreachable", 1),
])
def test_chat_falls_back_cleanly_on_retryable_primary_failures(
    wb, primary_handler, expected_reason, expected_primary_calls
):
    _, store, gate, ledger = wb
    # rpm_limit=1 proves primary's reservation was cleanly released before fallback admitted!
    _seed_dual(store, rpm_limit=1)
    transport = _RoutingTransport({
        "m-primary": primary_handler,
        "m-fallback": ProviderAnswer(200, _anthropic_body("recovered via fallback", tin=80, tout=25)),
    })

    answer = run_workbench_chat(
        {"agent_id": "builder-core", "messages": HELLO},
        store,
        gate,
        transport,
        environ=ENV,
    )

    assert transport.count("m-primary") == expected_primary_calls
    assert transport.count("m-fallback") == 1
    assert answer["reply"] == "recovered via fallback"
    assert answer["model_id"] == "m-fallback"
    assert answer["model"] == "m-fallback"
    assert answer["provider_id"] == "p-fallback"
    assert answer["fallback_used"] is True
    assert answer["fallback_from"] == "m-primary"
    assert answer["fallback_reason"] == expected_reason
    # Primary reservation released and fallback reservation released after ledger write.
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert gate.in_flight_cost("agent:builder-core") == Decimal(0)
    # Usage ledger charges ONLY the fallback call (80 * 1.0 + 25 * 3.0) / 1e6 = 0.000155.
    rows = _usage_rows(ledger)
    assert len(rows) == 1
    assert rows[0]["model"] == "m-fallback"
    assert (rows[0]["tokens_in"], rows[0]["tokens_out"], rows[0]["cost_usd"]) == (80, 25, "0.000155")
    # Thread assistant message metadata records fallback provenance.
    from loop_engine import chat_threads
    detail = chat_threads.thread_detail(store, answer["thread_id"])
    assistant_msg = detail["messages"][-1]
    assert assistant_msg["model_id"] == "m-fallback"
    assert assistant_msg["metadata"]["fallback_used"] is True
    assert assistant_msg["metadata"]["fallback_from"] == "m-primary"
    assert assistant_msg["metadata"]["fallback_reason"] == expected_reason


def test_chat_falls_back_when_primary_provider_or_model_is_disabled(wb):
    _, store, gate, ledger = wb
    _seed_dual(store, primary_provider_enabled=False, rpm_limit=1)
    transport = _RoutingTransport({
        "m-fallback": ProviderAnswer(200, _anthropic_body("served by fallback")),
    })
    answer = run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, transport, environ=ENV)
    assert transport.count("m-primary") == 0
    assert transport.count("m-fallback") == 1
    assert answer["fallback_used"] is True
    assert answer["fallback_from"] == "m-primary"
    assert answer["fallback_reason"] == "provider_disabled"
    assert answer["model_id"] == "m-fallback"
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert [r["model"] for r in _usage_rows(ledger)] == ["m-fallback"]


# --- 2. workbench_chat NEVER falls back on policy / safety / 4xx errors ----------------------------------------------


def test_chat_never_falls_back_on_secret_egress_blocked(wb):
    _, store, gate, ledger = wb
    _seed_dual(store)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(200, _openai_body()),
        "m-fallback": ProviderAnswer(200, _anthropic_body()),
    })
    fake_secret = "ghp_" + "A" * 36
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat(
            {"agent_id": "builder-core", "messages": [{"role": "user", "content": f"leak {fake_secret}"}]},
            store, gate, transport, environ=ENV,
        )
    assert (caught.value.status, caught.value.code) == (403, "secret_egress_blocked")
    assert transport.count("m-primary") == 0
    assert transport.count("m-fallback") == 0
    assert _usage_rows(ledger) == []
    assert fake_secret not in caught.value.detail


@pytest.mark.parametrize("agent_overrides, body_extra, policy_override, expected_status, expected_code", [
    ({"rpm_limit": 0}, {}, None, 403, "rpm_denied"),
    ({"daily_tokens_limit": 0}, {}, None, 403, "tokens_denied"),
    ({}, {"model_id": "unapproved-model"}, None, 403, "model_not_allowed"),
    ({"daily_tokens_limit": 10}, {}, None, 429, "daily_tokens_exceeded"),
    ({"daily_cost_usd_limit": "5.00", "primary_prices": (None, None)}, {}, None, 403, "cost_unpriced"),
    (
        {},
        {},
        PolicySpec(
            principal="agent:builder-core",
            allowed_models=frozenset({"m-primary", "m-fallback"}),
            rpm_limit=10,
            daily_tokens_limit=100_000,
            max_request_tokens=5,
        ),
        403,
        "request_tokens_exceeded",
    ),
])
def test_chat_never_falls_back_on_policy_or_budget_refusals(
    wb, agent_overrides, body_extra, policy_override, expected_status, expected_code
):
    _, store, gate, ledger = wb
    _seed_dual(store, **agent_overrides)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(200, _openai_body()),
        "m-fallback": ProviderAnswer(200, _anthropic_body()),
    })
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat(
            {"agent_id": "builder-core", "messages": HELLO, **body_extra},
            store, gate, transport, environ=ENV, policy=policy_override,
        )
    assert (caught.value.status, caught.value.code) == (expected_status, expected_code)
    assert transport.count("m-primary") == 0
    assert transport.count("m-fallback") == 0
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


@pytest.mark.parametrize("http_status", [400, 401, 403, 404, 422])
def test_chat_never_falls_back_on_non_retryable_4xx_errors(wb, http_status):
    _, store, gate, ledger = wb
    _seed_dual(store)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(http_status, b'{"error": {"message": "bad request or auth"}}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body()),
    })
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, transport, environ=ENV)
    assert (caught.value.status, caught.value.code) == (502, "provider_error")
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 0
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


def test_chat_never_falls_back_on_ssrf_or_egress_refusal(wb):
    _, store, gate, ledger = wb
    _seed_dual(store)
    for reason, expected_status, expected_code in (
        ("egress_not_allowed", 409, "egress_not_allowed"),
        ("ssrf_blocked", 502, "provider_error"),
    ):
        transport = _RoutingTransport({
            "m-primary": FetchError("blocked", reason),
            "m-fallback": ProviderAnswer(200, _anthropic_body()),
        })
        with pytest.raises(ChatRefused) as caught:
            run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, transport, environ=ENV)
        assert (caught.value.status, caught.value.code) == (expected_status, expected_code)
        assert transport.count("m-fallback") == 0
        assert _usage_rows(ledger) == []


@pytest.mark.parametrize("reason", [
    "unknown_custom_reason",
    "fetch_failed",
    "tls_failed",
    "response_too_large",
    "redirect_refused",
    "ssrf_blocked",
    "url_refused",
    None,
])
def test_unknown_or_non_allowlisted_fetch_reason_fails_closed_without_fallback(wb, reason):
    path, store, gate, ledger = wb
    _seed_dual(store)
    assert fetch_retryable_reason(reason) is None

    # workbench_chat: 0 fallback attempts
    chat_transport = _RoutingTransport({
        "m-primary": FetchError("blocked or unknown", reason),
        "m-fallback": ProviderAnswer(200, _anthropic_body("must not run")),
    })
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, chat_transport, environ=ENV)
    assert caught.value.code == "provider_error"
    assert chat_transport.count("m-primary") == 1
    assert chat_transport.count("m-fallback") == 0

    # workbench_live: 0 fallback attempts
    live_transport = _RoutingTransport({
        "m-primary": FetchError("blocked or unknown", reason),
        "m-fallback": ProviderAnswer(200, _anthropic_body("must not run")),
    })
    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        ReplyArtifact(),
        live_transport,
        environ=ENV,
    )
    res = executor.execute(NodeRequest(
        run_id="run-unknown-fetch", node_id="build", kind="worker", round_num=1,
        agent="builder-core", description="clean prompt",
    ))
    assert res.status == "crash"
    assert live_transport.count("m-primary") == 1
    assert live_transport.count("m-fallback") == 0
    assert _usage_rows(ledger) == []


@pytest.mark.parametrize("exc_factory", [
    lambda: PolicyDeniedError("secret_egress_blocked", {"rule": "API key"}),
    lambda: SsrfBlockedError("private address refused"),
    lambda: RedirectRefusedError(302, "https://evil.example"),
    lambda: EgressNotAllowed("egress denied"),
    lambda: ssl.SSLError("certificate verify failed"),
    lambda: RuntimeError("unexpected transport bug"),
])
def test_policy_ssrf_tls_or_arbitrary_transport_exception_never_triggers_fallback(wb, exc_factory):
    path, store, gate, ledger = wb
    _seed_dual(store)

    # workbench_chat: 0 fallback attempts
    chat_transport = _RoutingTransport({
        "m-primary": exc_factory(),
        "m-fallback": ProviderAnswer(200, _anthropic_body("must not run")),
    })
    with pytest.raises(ChatRefused):
        run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, chat_transport, environ=ENV)
    assert chat_transport.count("m-primary") == 1
    assert chat_transport.count("m-fallback") == 0

    # workbench_live: 0 fallback attempts
    live_transport = _RoutingTransport({
        "m-primary": exc_factory(),
        "m-fallback": ProviderAnswer(200, _anthropic_body("must not run")),
    })
    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        ReplyArtifact(),
        live_transport,
        environ=ENV,
    )
    res = executor.execute(NodeRequest(
        run_id="run-nonretry-exc", node_id="build", kind="worker", round_num=1,
        agent="builder-core", description="clean prompt",
    ))
    assert res.status == "crash"
    assert live_transport.count("m-primary") == 1
    assert live_transport.count("m-fallback") == 0
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


def test_live_double_failure_emits_only_safe_structured_codes_never_transport_exception_text(wb):
    path, store, gate, ledger = wb
    _seed_dual(store)
    leaked_primary = "synth-primary-cred-99AAbbCC"
    leaked_fallback = "synth-fallback-cred-77XXyyZZ"
    transport = _RoutingTransport({
        "m-primary": ConnectionError(f"upstream failed with bearer {leaked_primary}"),
        "m-fallback": FetchError(f"fallback exploded with {leaked_fallback}", f"bad_{leaked_fallback}"),
    })
    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        ReplyArtifact(),
        transport,
        environ=ENV,
    )
    res = executor.execute(NodeRequest(
        run_id="run-double-fail", node_id="build", kind="worker", round_num=1,
        agent="builder-core", description="clean prompt",
    ))
    assert res.status == "crash"
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 1
    assert res.output["primary_model"] == "m-primary"
    assert res.output["fallback_model"] == "m-fallback"
    assert res.output["primary_error_code"] == "provider_error"
    assert res.output["fallback_error_code"] == "provider_error"
    serialized = json.dumps(res.output)
    assert leaked_primary not in serialized
    assert leaked_fallback not in serialized
    assert KEY_PRIMARY not in serialized
    assert KEY_FALLBACK not in serialized
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


# --- 3. workbench_chat fails closed when fallback is disallowed or also fails ----------------------------------------


def test_chat_fails_closed_if_fallback_model_not_in_allowed_models(wb):
    _, store, gate, ledger = wb
    _seed_dual(store)
    narrowed = PolicySpec(
        principal="agent:builder-core",
        allowed_models=frozenset({"m-primary"}),  # m-fallback explicitly excluded!
        rpm_limit=10,
        daily_tokens_limit=100_000,
    )
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(503, b'{"error": "primary down"}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body()),
    })
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat(
            {"agent_id": "builder-core", "messages": HELLO},
            store, gate, transport, environ=ENV, policy=narrowed,
        )
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 0
    assert caught.value.extra["primary_error_code"] == "provider_error"
    assert caught.value.extra["fallback_error_code"] == "model_not_allowed"
    assert caught.value.extra["fallback_model"] == "m-fallback"
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


def test_chat_fails_closed_if_fallback_exceeds_max_request_tokens(wb):
    _, store, gate, ledger = wb
    _seed_dual(store)
    # Simulate a policy whose max_request_tokens refuses fallback admission even after primary fails.
    class _TightFallbackGate(PolicyGate):
        def admit_model(self, policy, model, estimated_tokens=0, *args, **kwargs):
            if model == "m-fallback":
                tighter = PolicySpec(
                    principal=policy.principal,
                    allowed_models=policy.allowed_models,
                    rpm_limit=policy.rpm_limit,
                    daily_tokens_limit=policy.daily_tokens_limit,
                    daily_cost_usd_limit=policy.daily_cost_usd_limit,
                    max_delegation_depth=policy.max_delegation_depth,
                    max_request_tokens=1,
                )
                return super().admit_model(tighter, model, estimated_tokens, *args, **kwargs)
            return super().admit_model(policy, model, estimated_tokens, *args, **kwargs)

    tight_gate = _TightFallbackGate(ledger, _clock)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(503, b'{"error": "down"}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body()),
    })
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat(
            {"agent_id": "builder-core", "messages": HELLO},
            store, tight_gate, transport, environ=ENV,
        )
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 0
    assert caught.value.extra["primary_error_code"] == "provider_error"
    assert caught.value.extra["fallback_error_code"] == "request_tokens_exceeded"
    assert tight_gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


def test_chat_reports_both_primary_and_fallback_codes_when_both_fail_without_leaking_keys(wb):
    _, store, gate, ledger = wb
    _seed_dual(store)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(503, f'{{"error": "primary failed with {KEY_PRIMARY}"}}'.encode()),
        "m-fallback": ProviderAnswer(502, f'{{"error": "fallback failed with {KEY_FALLBACK}"}}'.encode()),
    })
    with pytest.raises(ChatRefused) as caught:
        run_workbench_chat({"agent_id": "builder-core", "messages": HELLO}, store, gate, transport, environ=ENV)
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 1
    assert caught.value.extra["primary_error_code"] == "provider_error"
    assert caught.value.extra["primary_reason"] == "http_5xx"
    assert caught.value.extra["fallback_error_code"] == "provider_error"
    assert caught.value.extra["fallback_model"] == "m-fallback"
    body_text = json.dumps(caught.value.body())
    assert KEY_PRIMARY not in body_text
    assert KEY_FALLBACK not in body_text
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


# --- 4. workbench_live node execution fallback -----------------------------------------------------------------------


def test_live_worker_falls_back_on_retryable_error_and_preserves_artifact_and_usage(wb):
    path, store, gate, ledger = wb
    _seed_dual(store, rpm_limit=1)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(503, b'{"error": "overloaded"}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body("worker artifact via fallback", tin=90, tout=30)),
    })
    artifact = ReplyArtifact()
    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        artifact,
        transport,
        environ=ENV,
    )
    req = NodeRequest(
        run_id="run-fallback-1",
        node_id="build",
        kind="worker",
        round_num=1,
        agent="builder-core",
        description="Build the slice",
        inputs={"task": "slice-3"},
    )
    result = executor.execute(req)

    assert result.status == "ok"
    assert result.verdict is None
    assert result.output["summary"] == "worker artifact via fallback"
    assert artifact.snapshot().content == b"worker artifact via fallback"
    assert result.output["model"] == "m-fallback"
    assert result.output["provider_id"] == "p-fallback"
    assert result.output["fallback_used"] is True
    assert result.output["fallback_from"] == "m-primary"
    assert result.output["fallback_reason"] == "http_5xx"
    assert (result.tokens_in, result.tokens_out) == (90, 30)
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 1
    assert gate.in_flight("agent:builder-core") == (0, 0)
    rows = _usage_rows(ledger)
    assert len(rows) == 1
    assert rows[0]["model"] == "m-fallback"
    assert rows[0]["run_id"] == "run-fallback-1"


def test_live_judge_falls_back_on_http_429_and_preserves_verdict_and_sha(wb):
    path, store, gate, ledger = wb
    _seed_dual(store, rpm_limit=1)
    diff_sha = "a" * 64
    judge_json = json.dumps({
        "verdict": "PASS",
        "reviewed_diff_sha256": diff_sha,
        "findings": [],
        "feedback_for_builder": "",
    })
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(429, b'{"error": "rate limited"}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body(judge_json, tin=70, tout=40)),
    })
    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        ReplyArtifact("diff text"),
        transport,
        environ=ENV,
    )
    req = NodeRequest(
        run_id="run-fallback-2",
        node_id="review",
        kind="judge",
        round_num=1,
        agent="builder-core",
        criteria="Check correctness",
        artifact="diff text",
        reviewed_diff_sha256=diff_sha,
    )
    result = executor.execute(req)

    assert result.status == "ok"
    assert result.verdict == "PASS"
    assert result.output["reviewed_diff_sha256"] == diff_sha
    assert result.output["fallback_used"] is True
    assert result.output["fallback_from"] == "m-primary"
    assert result.output["fallback_reason"] == "http_429"
    assert result.output["model"] == "m-fallback"
    assert [r["model"] for r in _usage_rows(ledger)] == ["m-fallback"]


def test_live_node_does_not_fall_back_on_secret_egress_or_4xx_and_fails_closed_when_fallback_denied(wb):
    path, store, gate, ledger = wb
    _seed_dual(store)
    transport = _RoutingTransport({
        "m-primary": ProviderAnswer(401, b'{"error": "unauthorized"}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body("should not run")),
    })
    executor = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        ReplyArtifact(),
        transport,
        environ=ENV,
    )
    # 1. Secret egress blocked -> 0 calls to primary or fallback
    fake_secret = "sk-" + "Z" * 32
    secret_res = executor.execute(NodeRequest(
        run_id="run-sec", node_id="build", kind="worker", round_num=1,
        agent="builder-core", description=f"token {fake_secret}",
    ))
    assert secret_res.status == "crash"
    assert "secret_egress_blocked" in secret_res.output["error"]
    assert fake_secret not in secret_res.output["error"]
    assert transport.count("m-primary") == 0
    assert transport.count("m-fallback") == 0

    # 2. HTTP 401 on primary -> no fallback
    auth_res = executor.execute(NodeRequest(
        run_id="run-401", node_id="build", kind="worker", round_num=1,
        agent="builder-core", description="clean prompt",
    ))
    assert auth_res.status == "crash"
    assert transport.count("m-primary") == 1
    assert transport.count("m-fallback") == 0

    # 3. Fallback excluded from policy.allowed_models -> fails closed on 503 with both error codes
    transport2 = _RoutingTransport({
        "m-primary": ProviderAnswer(503, b'{"error": "unavailable"}'),
        "m-fallback": ProviderAnswer(200, _anthropic_body("should not run")),
    })
    narrowed = PolicySpec(
        principal="agent:builder-core",
        allowed_models=frozenset({"m-primary"}),
        rpm_limit=10,
        daily_tokens_limit=100_000,
    )
    restricted_exec = WorkbenchNodeExecutor(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        gate,
        ReplyArtifact(),
        transport2,
        environ=ENV,
        policy=narrowed,
    )
    denied_res = restricted_exec.execute(NodeRequest(
        run_id="run-denied-fb", node_id="build", kind="worker", round_num=1,
        agent="builder-core", description="clean prompt",
    ))
    assert denied_res.status == "crash"
    assert transport2.count("m-primary") == 1
    assert transport2.count("m-fallback") == 0
    assert denied_res.output["primary_error_code"] == "provider_error"
    assert denied_res.output["fallback_error_code"] == "model_not_allowed"
    assert gate.in_flight("agent:builder-core") == (0, 0)
    assert _usage_rows(ledger) == []


def test_live_graph_run_preserves_checkpoint_step_receipt_on_fallback(wb, tmp_path):
    from conftest import starter

    from loop_engine.checkpoint import CheckpointStore
    from loop_engine.runner import run_graph
    from loop_engine.runtime_facts import SqliteRuntimeFactsStore
    from loop_engine.workbench_live import WorkbenchLive

    path, store, gate, ledger = wb
    _seed_dual(store, rpm_limit=10)
    for agent_id in ("researcher", "reviewer", "synthesizer"):
        store.upsert_agent({
            "agent_id": agent_id,
            "display_name": agent_id.title(),
            "role": "Reviews changes" if agent_id == "reviewer" else "Builds verified slices",
            "primary_model": "m-primary",
            "fallback_model": "m-fallback",
            "rpm_limit": 10,
            "daily_tokens_limit": 100_000,
        }, mode="create")

    cp_path = str(tmp_path / "cp.sqlite")
    worker_text = "implemented slice 3 via fallback"

    def fallback_responder(call):
        payload = json.loads(call.body.decode("utf-8"))
        user_msg = payload["messages"][-1]["content"]
        brief = json.loads(user_msg)
        if "reviewed_diff_sha256" in brief:
            judge_reply = json.dumps({
                "verdict": "PASS",
                "reviewed_diff_sha256": brief["reviewed_diff_sha256"],
                "findings": [],
                "feedback_for_builder": "",
            })
            return ProviderAnswer(200, _anthropic_body(judge_reply, tin=50, tout=20))
        return ProviderAnswer(200, _anthropic_body(worker_text, tin=60, tout=25))

    transport = _RoutingTransport({
        "m-primary": FetchError("connection refused", "connect_failed"),
        "m-fallback": fallback_responder,
    })
    graph = starter("research-synthesize-loop")
    live = WorkbenchLive(
        lambda: SqliteWorkbenchStore(path, clock=_clock),
        lambda: CheckpointStore(cp_path),
        gate,
        transport,
        environ=ENV,
        facts_factory=lambda: SqliteRuntimeFactsStore(cp_path),
    )
    executors, artifact = live(graph, "run-e2e-fb")
    with CheckpointStore(cp_path) as cp:
        receipt = run_graph(graph, cp, executors, artifact, run_id="run-e2e-fb", dry_run=False)
        steps = cp.steps("run-e2e-fb")

    assert receipt["status"] == "DELIVERED"
    by_node = {s.node_id: s for s in steps}
    assert by_node["gather"].output["fallback_used"] is True
    assert by_node["gather"].output["fallback_from"] == "m-primary"
    assert by_node["gather"].output["fallback_reason"] == "provider_unreachable"
    assert by_node["gather"].output["model"] == "m-fallback"
    assert by_node["fidelity_check"].verdict == "PASS"
    assert by_node["fidelity_check"].output["fallback_used"] is True
    assert by_node["fidelity_check"].output["model"] == "m-fallback"
    assert all(r["model"] == "m-fallback" and r["run_id"] == "run-e2e-fb" for r in _usage_rows(ledger))
    assert len(_usage_rows(ledger)) == 4


# --- 5. operational.score_models & routing_plan efficiency tie-breaker -----------------------------------------------


def _routing_data(*, model_calls: dict | None = None, statuses: dict[str, str] | None = None) -> dict:
    st = statuses or {"p1": "connected", "p2": "connected"}
    return {
        "providers": {
            "p1": {"provider_id": "p1", "enabled": True, "status": st["p1"], "lane": "api"},
            "p2": {"provider_id": "p2", "enabled": True, "status": st["p2"], "lane": "api"},
        },
        "models": [
            {"model_id": "m-alpha", "provider_id": "p1", "enabled": True, "tokens_per_sec": 50.0, "latency_ms": 400},
            {"model_id": "m-beta", "provider_id": "p2", "enabled": True, "tokens_per_sec": 50.0, "latency_ms": 400},
        ],
        "agents": [
            {"agent_id": "builder", "role": "Builds", "primary_model": None, "fallback_model": None, "version": 1},
        ],
        "model_calls": model_calls if model_calls is not None else {
            "m-alpha": {"calls": 10, "ok": 9},
            "m-beta": {"calls": 10, "ok": 9},
        },
        "agent_calls": {},
    }


def test_score_models_preserves_exact_default_behavior_when_usage_by_model_is_none():
    data = _routing_data()
    default_scores = score_models(data)
    explicit_none = score_models(data, usage_by_model=None)
    assert default_scores == explicit_none
    assert all("efficiency" not in row for row in default_scores)
    # Tied scores break alphabetically by model_id.
    assert [r["model_id"] for r in default_scores] == ["m-alpha", "m-beta"]


def test_score_models_prefers_more_cost_and_token_efficient_reliable_model():
    data = _routing_data()
    usage = {
        "m-alpha": {"calls": 10, "cost_usd": "0.500000", "tokens_total": 50_000},  # $0.05/call, 5000 tok/call
        "m-beta": {"calls": 10, "cost_usd": "0.020000", "tokens_total": 10_000},   # $0.002/call, 1000 tok/call
    }
    scored = score_models(data, usage_by_model=usage)
    assert [r["model_id"] for r in scored] == ["m-beta", "m-alpha"]
    for row in scored:
        assert EFFICIENCY_FLOOR <= row["efficiency"] <= 1.0
    assert scored[0]["efficiency"] == 1.0
    assert scored[0]["score"] > scored[1]["score"]

    # routing_plan honors usage_by_model too: m-beta primary, m-alpha fallback.
    plan = routing_plan(data, usage_by_model=usage)
    assert plan["lanes"]["heavy"] == {"primary": "m-beta", "fallback": "m-alpha"}


def test_score_models_never_lets_unreliable_cheap_model_outrank_reliable_expensive_model():
    data = _routing_data(model_calls={
        "m-alpha": {"calls": 10, "ok": 10},  # reliability = 11/12 = 0.9167
        "m-beta": {"calls": 10, "ok": 5},    # reliability = 6/12  = 0.5000
    })
    usage = {
        "m-alpha": {"cost_per_call": 10.0, "tokens_per_call": 100_000},  # very expensive
        "m-beta": {"cost_per_call": 0.0, "tokens_per_call": 100},        # free and tiny
    }
    scored = score_models(data, usage_by_model=usage)
    assert [r["model_id"] for r in scored] == ["m-alpha", "m-beta"]
    assert scored[0]["efficiency"] >= EFFICIENCY_FLOOR
    assert scored[1]["efficiency"] == 1.0
    assert scored[0]["score"] > scored[1]["score"]


def test_score_models_handles_zero_cost_tokens_only_and_malformed_usage_entries_gracefully():
    data = _routing_data()
    # Tokens-only efficiency tie-breaker (unpriced models)
    tok_only = score_models(data, usage_by_model={
        "m-alpha": {"calls": 5, "tokens_in": 4000, "tokens_out": 1000},
        "m-beta": {"calls": 5, "tokens_in": 800, "tokens_out": 200},
    })
    assert [r["model_id"] for r in tok_only] == ["m-beta", "m-alpha"]

    # Malformed / negative / NaN values are ignored safely without crashing
    bad_usage = score_models(data, usage_by_model={
        "m-alpha": {"cost_per_call": "not-a-number", "tokens_per_call": -5},
        "m-beta": {"cost_per_call": float("nan"), "calls": 0},
    })
    assert [r["model_id"] for r in bad_usage] == ["m-alpha", "m-beta"]
    assert all(r["efficiency"] == 1.0 for r in bad_usage)
