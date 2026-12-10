"""Executable PolicyGate Hardening (§3 Harness Engineering):
1. Pre-egress secret-pattern gate (`secret_egress_blocked`) across PolicyGate, GatedProvider, workbench_chat,
   and workbench_live.
2. Per-request token cap (`max_request_tokens`) validation, monotonic narrowing, and pre-reservation enforcement.
3. Strict FOSS SPDX license gate (`license_not_foss`, STD-0006) across PolicyGate and marketplace_import.
"""

from __future__ import annotations

import datetime
import json
from decimal import Decimal

import pytest

from loop_engine.connector_actions import ConnectorRefused
from loop_engine.marketplace_import import MarketplaceImport
from loop_engine.policy_gate import (
    DENY_REASONS,
    EgressDepthExceededError,
    FOSS_SPDX_ALLOWLIST,
    GatedProvider,
    MAX_EGRESS_DEPTH,
    PolicyDenied,
    PolicyDeniedError,
    PolicyError,
    PolicyGate,
    PolicySpec,
    SqliteUsageLedger,
    UsageSummary,
    iter_egress_texts,
    narrow_policy,
)
from loop_engine.providers import NodeRequest, NodeResult
from loop_engine.skill_sources import SkillSources
from loop_engine.workbench import SqliteWorkbenchStore
from loop_engine.workbench_chat import ChatRefused, ProviderAnswer, agent_policy, run_workbench_chat
from loop_engine.workbench_live import ReplyArtifact, WorkbenchNodeExecutor

UTC = datetime.timezone.utc
NOON = datetime.datetime(2026, 12, 10, 12, 0, 0, tzinfo=UTC)
COMMIT = "0123456789abcdef0123456789abcdef01234567"

# Construct synthetic secret-shaped fixtures dynamically so static repo secret scanners never flag them.
FAKE_SECRETS = (
    ("github", "ghp_" + "A" * 36, "GitHub token"),
    ("openai", "sk-" + "B" * 32, "API key (sk-)"),
    ("stripe", "sk_live_" + "C" * 24, "API key (sk_)"),
    ("pem", "-----BEGIN " + "RSA PRIVATE" + " KEY-----\nMIIEfake\n-----END RSA PRIVATE KEY-----", "private key"),
    ("aws", "AKIA" + "0123456789ABCDEF", "AWS access key"),
    ("gitlab", "glpat-" + "D" * 24, "GitLab token"),
    ("slack", "xoxb-" + "1234567890-abcdef", "Slack token"),
)


def _clock():
    return NOON


def _open_policy(**overrides) -> PolicySpec:
    values = dict(
        principal="builder",
        allowed_models=frozenset({"m1", "m2"}),
        allowed_tools=frozenset({"git"}),
        rpm_limit=10,
        daily_tokens_limit=100_000,
        daily_cost_usd_limit=None,
        max_delegation_depth=2,
        max_request_tokens=None,
    )
    values.update(overrides)
    return PolicySpec(**values)


class _SpyLedger:
    def __init__(self) -> None:
        self.reads = 0
        self.rows: list[tuple] = []

    def summarize(self, principal: str, now: datetime.datetime) -> UsageSummary:
        self.reads += 1
        return UsageSummary(0, 0, Decimal(0), 0)

    def append(self, *row) -> int:
        self.rows.append(row)
        return len(self.rows)


class _CountingInner:
    def __init__(self) -> None:
        self.calls = 0

    def execute(self, request: NodeRequest) -> NodeResult:
        self.calls += 1
        return NodeResult("ok", None, {"summary": "ok"}, 10, 5)


def _seed_workbench(path: str, *, soul_md: str = "Be concise.") -> None:
    with SqliteWorkbenchStore(path, clock=_clock) as store:
        store.upsert_provider(
            {
                "provider_id": "p1",
                "display_name": "Local LLM",
                "kind": "openai_compatible",
                "base_url": "http://127.0.0.1:11434/v1",
                "secret_ref": None,
                "enabled": True,
            }
        )
        store.upsert_model(
            {
                "model_id": "m1",
                "provider_id": "p1",
                "display_name": "Model 1",
                "enabled": True,
            }
        )
        store.upsert_agent(
            {
                "agent_id": "agent-1",
                "handle": "@agent1",
                "display_name": "Agent One",
                "role": "Engineer",
                "soul_md": soul_md,
                "primary_model": "m1",
                "rpm_limit": 20,
                "daily_tokens_limit": 100_000,
            }
        )


# --- 1. Pre-egress secret-pattern gate -------------------------------------------------------------------------------


def test_deny_reasons_declare_hardening_codes():
    assert {"secret_egress_blocked", "request_tokens_exceeded", "license_not_foss"} <= set(DENY_REASONS)
    assert PolicyDenied is PolicyDeniedError


@pytest.mark.parametrize("kind, secret, expected_rule", FAKE_SECRETS)
def test_admit_egress_text_blocks_secrets_and_never_echoes_secret(kind, secret, expected_rule):
    decision = PolicyGate.admit_egress_text([f"Please inspect {secret} carefully."])
    assert not decision.allowed
    assert decision.reason == "secret_egress_blocked"
    assert decision.snapshot == {"rule": expected_rule}
    assert secret not in json.dumps(decision.snapshot)


def test_admit_egress_text_allows_clean_text_and_fails_closed_on_bad_input():
    assert PolicyGate.admit_egress_text(["Summarize commit " + COMMIT, None, "All checks passed."]).allowed
    assert PolicyGate.admit_egress_text(b"raw bytes").reason == "policy_invalid"  # type: ignore[arg-type]
    assert PolicyGate.admit_egress_text([123]).reason == "policy_invalid"  # type: ignore[list-item]


@pytest.mark.parametrize("kind, secret, expected_rule", FAKE_SECRETS[:5])
def test_gated_provider_blocks_secret_prompt_before_inner_execute_or_ledger_read(kind, secret, expected_rule):
    spy = _SpyLedger()
    gate = PolicyGate(spy, clock=_clock)
    inner = _CountingInner()
    provider = GatedProvider(inner, gate, _open_policy())
    req = NodeRequest(
        run_id="run-1",
        node_id="build",
        kind="worker",
        round_num=1,
        model="m1",
        description=f"Use credential {secret}",
    )
    with pytest.raises(PolicyDenied) as caught:
        provider.execute(req)
    assert caught.value.code == "secret_egress_blocked"
    assert caught.value.reason == "secret_egress_blocked"
    assert caught.value.snapshot == {"rule": expected_rule}
    assert inner.calls == 0
    assert spy.reads == 0
    assert gate.in_flight("builder") == (0, 0)
    assert secret not in str(caught.value)
    assert secret not in json.dumps(caught.value.snapshot)


def test_gated_provider_scans_artifact_inputs_feedback_steer_and_criteria():
    gate = PolicyGate(_SpyLedger(), clock=_clock)
    inner = _CountingInner()
    provider = GatedProvider(inner, gate, _open_policy())
    gh_token = "ghp_" + "Z" * 36
    variants = [
        NodeRequest("r1", "n", "judge", 1, model="m1", criteria=f"check {gh_token}"),
        NodeRequest("r1", "n", "judge", 1, model="m1", artifact=f"diff: {gh_token}"),
        NodeRequest("r1", "n", "worker", 1, model="m1", inputs={"nested": {"k": gh_token}}),
        NodeRequest("r1", "n", "worker", 1, model="m1", feedback=({"message": gh_token},)),
        NodeRequest("r1", "n", "worker", 1, model="m1", steer=(f"use {gh_token}",)),
    ]
    for req in variants:
        with pytest.raises(PolicyDeniedError) as caught:
            provider.execute(req)
        assert caught.value.reason == "secret_egress_blocked"
        assert gh_token not in str(caught.value)
        assert gh_token not in json.dumps(caught.value.snapshot)
    assert inner.calls == 0


def test_iter_egress_texts_and_gated_provider_fail_closed_on_deep_nesting():
    gh_token = "ghp_" + "N" * 36
    deep: object = gh_token
    for _ in range(MAX_EGRESS_DEPTH + 3):
        deep = {"nest": deep}

    with pytest.raises(EgressDepthExceededError):
        list(iter_egress_texts(deep))

    decision = PolicyGate.admit_egress_text(iter_egress_texts(deep))
    assert not decision.allowed
    assert decision.reason == "secret_egress_blocked"
    assert decision.snapshot == {"rule": "nesting_depth_exceeded"}
    assert gh_token not in json.dumps(decision.snapshot)

    gate = PolicyGate(_SpyLedger(), clock=_clock)
    inner = _CountingInner()
    provider = GatedProvider(inner, gate, _open_policy())
    req = NodeRequest("r1", "n", "worker", 1, model="m1", inputs={"payload": deep})
    with pytest.raises(PolicyDenied) as caught:
        provider.execute(req)
    assert caught.value.code == "secret_egress_blocked"
    assert caught.value.snapshot == {"rule": "nesting_depth_exceeded"}
    assert gh_token not in str(caught.value)
    assert gh_token not in json.dumps(caught.value.snapshot)
    assert inner.calls == 0


@pytest.mark.parametrize("kind, secret, expected_rule", FAKE_SECRETS[:5])
def test_workbench_chat_blocks_secret_prompt_before_transport_and_redacts_audit_history(tmp_path, kind, secret, expected_rule):
    path = str(tmp_path / "chat.sqlite")
    _seed_workbench(path)
    transport_calls = 0

    def transport(call):
        nonlocal transport_calls
        transport_calls += 1
        return ProviderAnswer(200, b'{"choices":[{"message":{"content":"ok"}}]}')

    with SqliteWorkbenchStore(path, clock=_clock) as store, SqliteUsageLedger() as ledger:
        gate = PolicyGate(ledger, clock=_clock)
        with pytest.raises(ChatRefused) as caught:
            run_workbench_chat(
                {"agent_id": "agent-1", "messages": [{"role": "user", "content": f"Here is my key: {secret}"}]},
                store,
                gate,
                transport,
            )
        assert caught.value.status == 403
        assert caught.value.code == "secret_egress_blocked"
        assert expected_rule in caught.value.detail
        assert transport_calls == 0
        assert gate.in_flight("agent:agent-1") == (0, 0)
        assert ledger.summarize("agent:agent-1", NOON).requests_last_60s == 0
        # Secret must NEVER appear in the error, response body, or persisted chat audit rows.
        assert secret not in caught.value.detail
        assert secret not in json.dumps(caught.value.body())
        messages_dump = json.dumps(store._rows("SELECT * FROM chat_messages", ()))
        threads_dump = json.dumps(store._rows("SELECT * FROM chat_threads", ()))
        assert secret not in messages_dump
        assert secret not in threads_dump
        assert "secret_egress_blocked" in messages_dump


@pytest.mark.parametrize("kind, secret, expected_rule", FAKE_SECRETS[:5])
def test_workbench_live_blocks_secret_prompt_before_transport_and_never_echoes_secret(tmp_path, kind, secret, expected_rule):
    path = str(tmp_path / "live.sqlite")
    _seed_workbench(path)
    transport_calls = 0

    def transport(call):
        nonlocal transport_calls
        transport_calls += 1
        return ProviderAnswer(200, b'{"choices":[{"message":{"content":"ok"}}]}')

    with SqliteUsageLedger() as ledger:
        gate = PolicyGate(ledger, clock=_clock)
        executor = WorkbenchNodeExecutor(
            lambda: SqliteWorkbenchStore(path, clock=_clock),
            gate,
            ReplyArtifact(),
            transport=transport,
        )
        req = NodeRequest(
            run_id="run-live-1",
            node_id="worker-1",
            kind="worker",
            round_num=1,
            agent="agent-1",
            description=f"Deploy using {secret}",
        )
        result = executor.execute(req)
        assert result.status == "crash"
        assert "secret_egress_blocked" in result.output["error"]
        assert expected_rule in result.output["error"]
        assert secret not in json.dumps(result.output)
        assert transport_calls == 0
        assert gate.in_flight("agent:agent-1") == (0, 0)
        assert ledger.summarize("agent:agent-1", NOON).requests_last_60s == 0


def test_workbench_live_judge_blocked_on_secret_in_artifact(tmp_path):
    path = str(tmp_path / "live_judge.sqlite")
    _seed_workbench(path)
    transport_calls = 0

    def transport(call):
        nonlocal transport_calls
        transport_calls += 1
        return ProviderAnswer(200, b'{"choices":[{"message":{"content":"ok"}}]}')

    aws_key = "AKIA" + "9876543210ABCDEF"
    with SqliteUsageLedger() as ledger:
        gate = PolicyGate(ledger, clock=_clock)
        executor = WorkbenchNodeExecutor(
            lambda: SqliteWorkbenchStore(path, clock=_clock),
            gate,
            ReplyArtifact(),
            transport=transport,
        )
        req = NodeRequest(
            run_id="run-live-2",
            node_id="judge-1",
            kind="judge",
            round_num=1,
            agent="agent-1",
            artifact=f"key={aws_key}",
        )
        result = executor.execute(req)
        assert result.status == "crash" and result.verdict == "BLOCKED"
        assert "secret_egress_blocked" in result.output["error"]
        assert aws_key not in json.dumps(result.output)
        assert transport_calls == 0


# --- 2. Per-request token cap (max_request_tokens) -------------------------------------------------------------------


@pytest.mark.parametrize("bad", [0, -1, -100, True, False, 1.5, "100"])
def test_max_request_tokens_validation_rejects_non_positive_or_non_int(bad):
    with pytest.raises(PolicyError):
        _open_policy(max_request_tokens=bad)


@pytest.mark.parametrize(
    "parent_cap, child_cap, expected",
    [
        (None, None, None),
        (None, 500, 500),
        (500, None, 500),
        (500, 1000, 500),
        (1000, 500, 500),
        (250, 250, 250),
    ],
)
def test_narrow_policy_narrows_max_request_tokens_monotonically(parent_cap, child_cap, expected):
    parent = _open_policy(max_request_tokens=parent_cap)
    child = _open_policy(principal="child", max_request_tokens=child_cap)
    narrowed = narrow_policy(parent, child)
    assert narrowed.max_request_tokens == expected
    if parent_cap is not None:
        assert narrowed.max_request_tokens is not None and narrowed.max_request_tokens <= parent_cap
    if child_cap is not None:
        assert narrowed.max_request_tokens is not None and narrowed.max_request_tokens <= child_cap


def test_admit_model_and_gated_provider_enforce_max_request_tokens_before_reservation():
    spy = _SpyLedger()
    gate = PolicyGate(spy, clock=_clock)
    policy = _open_policy(max_request_tokens=100, daily_tokens_limit=100_000)

    # Exceeds per-request cap -> refused BEFORE ledger read or reservation.
    denied = gate.admit_model(policy, "m1", estimated_tokens=101, reserve=True)
    assert not denied.allowed
    assert denied.reason == "request_tokens_exceeded"
    assert denied.reservation is None
    assert denied.snapshot == {"estimated_tokens": 101, "max_request_tokens": 100}
    assert spy.reads == 0
    assert gate.in_flight("builder") == (0, 0)

    # At or below cap -> admitted.
    ok = gate.admit_model(policy, "m1", estimated_tokens=100, reserve=True)
    assert ok.allowed and ok.reservation is not None
    assert ok.snapshot["max_request_tokens"] == 100
    gate.release(ok.reservation)

    # GatedProvider raises PolicyDenied("request_tokens_exceeded") and never calls inner,
    # counting description, criteria, feedback, and steer alike.
    inner = _CountingInner()
    provider = GatedProvider(inner, gate, policy)
    oversized = [
        NodeRequest("r1", "b", "worker", 1, model="m1", description="x" * 600),
        NodeRequest("r1", "b", "judge", 1, model="m1", criteria="c" * 600),
        NodeRequest("r1", "b", "worker", 1, model="m1", feedback=({"message": "f" * 600},)),
        NodeRequest("r1", "b", "worker", 1, model="m1", steer=("s" * 600,)),
    ]
    for big_req in oversized:
        with pytest.raises(PolicyDenied) as caught:
            provider.execute(big_req)
        assert caught.value.code == "request_tokens_exceeded"
    assert inner.calls == 0

    # Small request succeeds.
    small_req = NodeRequest("r1", "b", "worker", 1, model="m1", description="hello world")
    res = provider.execute(small_req)
    assert res.status == "ok" and inner.calls == 1


def test_workbench_live_tool_loop_estimates_full_convo_without_brief_max_truncation(tmp_path):
    """Tool-loop round > 1 must estimate tokens over the full convo (not truncated to BRIEF_MAX),
    so a tool output pushing total prompt past max_request_tokens is refused before round 2 transport."""
    from loop_engine.workbench_live import BRIEF_MAX, _Refused

    path = str(tmp_path / "tool_cap.sqlite")
    _seed_workbench(path)
    calls = 0

    def transport(call):
        nonlocal calls
        calls += 1
        if calls == 1:
            # Round 1 returns a tool call so the loop executes the tool and enters round 2.
            return ProviderAnswer(
                200,
                json.dumps(
                    {
                        "choices": [
                            {
                                "message": {
                                    "role": "assistant",
                                    "content": "",
                                    "tool_calls": [
                                        {
                                            "id": "call_1",
                                            "type": "function",
                                            "function": {"name": "gh__list_issues", "arguments": "{}"},
                                        }
                                    ],
                                }
                            }
                        ]
                    }
                ).encode(),
            )
        return ProviderAnswer(200, b'{"choices":[{"message":{"content":"done"}}]}')

    class FakeConnectors:
        def execute(self, store, cid, body, actor=None):
            # Each tool result is capped at RESULT_MAX (8,000 chars) by worker_tools.result_messages.
            return {"status": "ok", "data": {"body": "a" * 7_500}}

    with SqliteWorkbenchStore(path, clock=_clock) as store:
        store.create_connector(
            {
                "id": "gh",
                "name": "GH",
                "kind": "git_forge",
                "endpoint_url": "https://api.github.com",
                "secret_ref": None,
                "access_mode": "read_only",
            }
        )
        agent = store.get_agent("agent-1")
        provider = store.get_provider("p1")
        model = store.get_model("m1")
        connector = store.get_connector("gh")

    from loop_engine.worker_tools import granted_tools, tool_definitions
    from loop_engine.workbench_chat import provider_call

    tools = granted_tools({**agent, "tools": ["gh.*"]}, [connector])
    # Initial user message is just under BRIEF_MAX (120,000 chars); adding the round-1 tool result pushes
    # full json.dumps(convo) past ~127,000 chars (~31,800 tokens). With max_request_tokens=30,500:
    # - A truncated [:BRIEF_MAX] estimate would be <= 30,000 and wrongly pass.
    # - The full-convo estimate is > 31,000 and MUST refuse before round 2 hits transport.
    policy = _open_policy(principal="agent:agent-1", allowed_models=frozenset({"m1"}), max_request_tokens=30_500)
    with SqliteUsageLedger() as ledger:
        gate = PolicyGate(ledger, clock=_clock)
        executor = WorkbenchNodeExecutor(
            lambda: SqliteWorkbenchStore(path, clock=_clock),
            gate,
            ReplyArtifact(),
            transport=transport,
            connectors=FakeConnectors(),
        )
        req = NodeRequest("r1", "w1", "worker", 1, agent="agent-1", description="check")
        initial_msgs = [{"role": "user", "content": "x" * (BRIEF_MAX - 500)}]
        initial_call = provider_call(provider, None, "m1", "sys", initial_msgs, tools=tool_definitions("openai_compatible", tools))
        with pytest.raises(_Refused) as caught:
            executor._tool_loop(req, agent, policy, "m1", provider, None, "sys", initial_msgs, tools, initial_call, True, model)
        assert "request_tokens_exceeded" in str(caught.value)
        assert calls == 1  # round 2 never hit transport


def test_agent_policy_propagates_max_request_tokens_when_present(tmp_path, monkeypatch):
    base_agent = {
        "agent_id": "a1",
        "primary_model": "m1",
        "rpm_limit": 5,
        "daily_tokens_limit": 10_000,
    }
    assert agent_policy(base_agent).max_request_tokens is None
    assert agent_policy({**base_agent, "max_request_tokens": 2048}).max_request_tokens == 2048

    # End-to-end workbench_chat refusal when agent policy caps max_request_tokens.
    path = str(tmp_path / "reqcap.sqlite")
    _seed_workbench(path)
    transport_calls = 0

    def transport(call):
        nonlocal transport_calls
        transport_calls += 1
        return ProviderAnswer(200, b'{"choices":[{"message":{"content":"ok"}}]}')

    import loop_engine.workbench_chat as wchat

    orig_agent_policy = wchat.agent_policy
    monkeypatch.setattr(wchat, "agent_policy", lambda a: orig_agent_policy({**a, "max_request_tokens": 50}))
    with SqliteWorkbenchStore(path, clock=_clock) as store, SqliteUsageLedger() as ledger:
        gate = PolicyGate(ledger, clock=_clock)
        with pytest.raises(ChatRefused) as caught:
            run_workbench_chat(
                {"agent_id": "agent-1", "messages": [{"role": "user", "content": "word " * 100}]},
                store,
                gate,
                transport,
            )
        assert caught.value.status == 403
        assert caught.value.code == "request_tokens_exceeded"
        assert transport_calls == 0
        assert gate.in_flight("agent:agent-1") == (0, 0)


# --- 3. Strict FOSS SPDX license gate (STD-0006) ---------------------------------------------------------------------


@pytest.mark.parametrize("license_id", sorted(FOSS_SPDX_ALLOWLIST))
def test_admit_license_accepts_every_allowlisted_foss_spdx_id(license_id):
    assert PolicyGate.admit_license(license_id).allowed
    assert PolicyGate.admit_license(license_id.lower()).allowed


@pytest.mark.parametrize(
    "expr",
    [
        "MIT AND Apache-2.0",
        "MIT OR Apache-2.0",
        "MIT OR BUSL-1.1",
        "(MIT OR BUSL-1.1) AND Apache-2.0",
        "apache-2.0 or bsd-3-clause",
        "BSL-1.0",
        "GPL-3.0-only",
    ],
)
def test_admit_license_accepts_valid_foss_expressions(expr):
    decision = PolicyGate.admit_license(expr)
    assert decision.allowed and decision.reason == "allowed"


@pytest.mark.parametrize(
    "bad_license",
    [
        None,
        "",
        "   ",
        "BUSL-1.1",
        "busl-1.1",
        "ELv2",
        "elv2",
        "SSPL-1.0",
        "Proprietary",
        "Commons-Clause",
        "FSL-1.1-MIT",
        "FSL-1.1-Apache-2.0",
        "Elastic-2.0",
        "PolyForm-Noncommercial-1.0.0",
        "PolyForm-Small-Business-1.0.0",
        "Apache-2.0 AND BUSL-1.1",
        "MIT AND SSPL-1.0",
        "Apache-2.0 WITH Commons-Clause",
        "(BUSL-1.1 OR ELv2) AND MIT",
        "UNKNOWN-LICENSE-1.0",
        "MIT OR",
        "MIT Apache-2.0",
        "(MIT",
        "MIT\nApache-2.0",
    ],
)
def test_admit_license_refuses_non_foss_missing_and_malformed(bad_license):
    decision = PolicyGate.admit_license(bad_license)
    assert not decision.allowed
    assert decision.reason == "license_not_foss"


def _create_source(store: SqliteWorkbenchStore, name: str = "Market", kind: str = "git_marketplace") -> str:
    return SkillSources().create(
        store,
        {"name": name, "kind": kind, "repo_url": "https://github.com/octo/market", "ref": COMMIT},
        actor="web:owner",
    )["source_id"]


@pytest.mark.parametrize("license_id", ["MIT", "Apache-2.0", "GPL-3.0-only", "BSL-1.0"])
def test_marketplace_import_accepts_foss_licensed_plugins(tmp_path, license_id):
    store = SqliteWorkbenchStore(str(tmp_path / f"ok_{license_id}.sqlite"), clock=_clock)
    source_id = _create_source(store, kind="plugin_repo")
    manifest = {"name": "Good Tool", "description": "FOSS helper", "license": license_id}
    importer = MarketplaceImport(environ={}, transport=lambda url: (200, json.dumps(manifest).encode()))
    status, done = importer.run(store, {"source_id": source_id, "install": True}, actor="web:owner")
    assert status == 201
    assert done["installed"]["id"] == "plugin:good-tool"
    assert done["items"][0]["license"] == license_id
    store.close()


@pytest.mark.parametrize(
    "bad_license",
    [
        "BUSL-1.1",
        "ELv2",
        "SSPL-1.0",
        "Proprietary",
        "Apache-2.0 AND BUSL-1.1",
        "FSL-1.1-Apache-2.0",
        "Elastic-2.0",
        "PolyForm-Small-Business-1.0.0",
        "",
        None,
    ],
)
def test_marketplace_import_refuses_non_foss_licensed_plugins_and_writes_nothing(tmp_path, bad_license):
    store = SqliteWorkbenchStore(str(tmp_path / "bad.sqlite"), clock=_clock)
    source_id = _create_source(store, kind="plugin_repo")
    manifest = {"name": "Trap Tool", "description": "Open-core trap", "license": bad_license}
    importer = MarketplaceImport(environ={}, transport=lambda url: (200, json.dumps(manifest).encode()))
    with pytest.raises(ConnectorRefused) as caught:
        importer.run(store, {"source_id": source_id, "install": True}, actor="web:owner")
    assert caught.value.status == 403
    assert caught.value.code == "license_not_foss"
    assert store.list_plugins() == []
    store.close()


def test_marketplace_import_checks_skill_front_matter_and_inherited_marketplace_license(tmp_path):
    store = SqliteWorkbenchStore(str(tmp_path / "skill.sqlite"), clock=_clock)
    bad_skill_md = "---\nname: bad-skill\ndescription: Non-FOSS skill\nlicense: BUSL-1.1\n---\n\n# Body\n"
    bad_custom = SkillSources().create(
        store, {"name": "Bad Skill", "kind": "custom_skill", "skill_markdown": bad_skill_md}
    )["source_id"]
    importer = MarketplaceImport(environ={})
    with pytest.raises(ConnectorRefused) as caught:
        importer.run(store, {"source_id": bad_custom, "install": True})
    assert (caught.value.status, caught.value.code) == (403, "license_not_foss")

    # Marketplace top-level BUSL-1.1 inherited by item without its own license, overridden by MIT item.
    market_src = _create_source(store, name="Mixed Market", kind="git_marketplace")
    market = {
        "name": "mixed",
        "license": "BUSL-1.1",
        "plugins": [
            {"name": "Inherited Trap", "description": "Inherits BUSL-1.1"},
            {"name": "Explicit MIT", "description": "Explicitly MIT", "license": "MIT"},
        ],
    }
    m_importer = MarketplaceImport(environ={}, transport=lambda url: (200, json.dumps(market).encode()))
    with pytest.raises(ConnectorRefused) as caught2:
        m_importer.run(store, {"source_id": market_src, "install": True, "item": "Inherited Trap"})
    assert (caught2.value.status, caught2.value.code) == (403, "license_not_foss")
    status, done = m_importer.run(store, {"source_id": market_src, "install": True, "item": "Explicit MIT"})
    assert status == 201 and done["installed"]["id"] == "plugin:explicit-mit"

    # Default MarketplaceImport() is fail-closed (require_license=True): manifests omitting license are rejected.
    no_lic_md = "---\nname: unlic-skill\ndescription: Missing license\n---\n\n# Body\n"
    unlic_custom = SkillSources().create(
        store, {"name": "Unlic", "kind": "custom_skill", "skill_markdown": no_lic_md}
    )["source_id"]
    default_importer = MarketplaceImport(environ={})
    with pytest.raises(ConnectorRefused) as caught3:
        default_importer.run(store, {"source_id": unlic_custom, "install": True})
    assert (caught3.value.status, caught3.value.code) == (403, "license_not_foss")
    store.close()


@pytest.mark.parametrize(
    "smuggled_license",
    [
        # Valid FOSS prefix exceeding 120 chars followed by AND BUSL-1.1 — must NEVER be truncated into a pass.
        "(" + " OR ".join(["MIT"] * 22) + ") AND BUSL-1.1",
        # Whitespace-padded past 120 chars with trailing AND BUSL-1.1.
        "MIT" + (" " * 150) + "AND BUSL-1.1",
    ],
)
def test_marketplace_import_never_truncates_long_license_expression_past_120_chars(tmp_path, smuggled_license):
    store = SqliteWorkbenchStore(str(tmp_path / "long_lic.sqlite"), clock=_clock)
    source_id = _create_source(store, kind="plugin_repo")
    manifest = {"name": "Smuggled Tool", "description": "Long license bypass attempt", "license": smuggled_license}
    importer = MarketplaceImport(environ={}, transport=lambda url: (200, json.dumps(manifest).encode()))
    with pytest.raises(ConnectorRefused) as caught:
        importer.run(store, {"source_id": source_id, "install": True}, actor="web:owner")
    assert caught.value.status == 403
    assert caught.value.code == "license_not_foss"
    assert store.list_plugins() == []
    store.close()
