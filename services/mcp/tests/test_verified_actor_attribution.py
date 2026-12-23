"""D-0073 rule 5 / S3-P1: verified OIDC actor attribution and fail-closed principal enforcement in hub-mcp.

Proves over both direct calls and a real OIDC BearerAuthMiddleware uvicorn HTTP server:
1. Authenticated OIDC principal (`preferred_username` -> `sub` -> `azp`) is derived server-side, validated after
   truncation, and always overwrites/wins over caller-supplied `actor` arguments on write tools (`work_*`,
   `facts_assert`).
2. Lossy normalization (punctuation, case-folding, truncation) cannot collide distinct verified principals in
   task-board ownership (`work_actor_from_principal`).
3. Unauthenticated callers and OIDC admin tokens lacking any usable identity claim (including punctuation-only
   prefixes that lose their trailing alphanumeric character after 128-char truncation) fail closed on write tools
   (`forbidden_verified_actor_required` / `forbidden_admin_required`) with zero upstream calls, while read-only
   tools remain backward-compatible.
"""

from __future__ import annotations

import asyncio
import hashlib
import re
import time

import jwt
import pytest

from hub_mcp import auth, knowledge, loop_control, server, work
from test_http_auth import AUDIENCE, ISSUER, KEY, _config, _Uvicorn
from test_knowledge import ASSERT, MockFacts
from test_loop_control import LOOP_TOKEN, MockLoopEngine, _session_calls
from test_work_board import CONTROL as WORK_CONTROL
from test_work_board import MockTasks

SHA = hashlib.sha256(b"verified-evidence").hexdigest()
WORK_ACTOR_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")


def _signed_token(claims: dict) -> str:
    now = int(time.time())
    full = {"iss": ISSUER, "aud": AUDIENCE, "iat": now, "exp": now + 300, **claims}
    return jwt.encode(full, KEY, algorithm="RS256", headers={"kid": "k1"})


@pytest.fixture
def clean_env(monkeypatch):
    for var in (
        loop_control.URL_ENV,
        loop_control.TOKEN_FILE_ENV,
        loop_control.ADMIN_GROUPS_ENV,
        "HUB_MCP_GRAPH_DB",
        "HUB_MCP_GRAPH_DSN",
        "HUB_MCP_LOOP_DB",
        "HUB_MCP_NOTEBOOK_DIR",
    ):
        monkeypatch.delenv(var, raising=False)
    monkeypatch.setenv("HUB_MCP_C1_MODE", "disabled")
    monkeypatch.setattr(auth, "_http_app_built", False)
    return monkeypatch


@pytest.mark.parametrize(
    "claims,expected",
    [
        ({"preferred_username": "alice", "sub": "sub-1", "azp": "client-1"}, "mcp:alice"),
        ({"preferred_username": "   ", "sub": "sub-1", "azp": "client-1"}, "mcp:sub-1"),
        ({"azp": "svc-runner"}, "mcp:svc-runner"),
        ({"preferred_username": "<>", "sub": "---", "azp": "ci-bot"}, "mcp:ci-bot"),
        ({"preferred_username": "<>", "sub": "---", "azp": "   "}, None),
        # Regression: 124 hyphens + trailing 'a' loses 'a' upon 128-char truncation; must fail closed after truncation.
        ({"sub": "-" * 124 + "a"}, None),
        ({"preferred_username": "-" * 124 + "a", "sub": "valid-sub"}, "mcp:valid-sub"),
        ({}, None),
    ],
)
def test_actor_from_claims_prefers_username_then_sub_then_azp_and_validates_after_truncation(claims, expected):
    assert auth.actor_from_claims(claims) == expected


def test_work_actor_from_principal_avoids_lossy_normalization_and_truncation_collisions():
    principals = [
        "mcp:a@b",
        "mcp:a-b",
        "mcp:A@b",
        "mcp:a:b",
        "mcp:Alice.Smith@example.com",
        "mcp:alice.smith-example.com",
        "mcp:" + "x" * 80 + "-one",
        "mcp:" + "x" * 80 + "-two",
    ]
    mapped = [auth.work_actor_from_principal(p) for p in principals]
    assert len(set(mapped)) == len(principals), mapped
    assert all(WORK_ACTOR_RE.fullmatch(m) for m in mapped)


def test_verified_actor_from_claims_preserves_uniqueness_beyond_header_limit_and_sanitization():
    # Principals differing across claim namespaces (preferred_username vs sub vs azp), reserved prefixes,
    # >124-char suffixes, sanitized chars, surrounding whitespace, or crafted digest suffixes stay strictly distinct.
    first_sanitized = auth.verified_actor_from_claims({"sub": "a/b"})
    assert first_sanitized is not None and first_sanitized.startswith("mcp:sub:") and ":h:" in first_sanitized
    crafted_sub_impersonator = first_sanitized[len("mcp:sub:"):]
    distinct_claims = [
        {"preferred_username": "shared", "sub": "one"},
        {"sub": "shared"},
        {"azp": "shared"},
        {"preferred_username": "sub:shared"},
        {"preferred_username": "azp:shared"},
        {"sub": "u" * 124 + "1"},
        {"sub": "u" * 124 + "2"},
        {"sub": "a/b"},
        {"sub": crafted_sub_impersonator},
        {"preferred_username": "alice:h:ABCDEF123456"},
        {"preferred_username": "alice:H:abcdef123456"},
        {"sub": "a b"},
        {"sub": "a<b"},
        {"sub": "a-b"},
        {"sub": " alice "},
        {"sub": "alice"},
        {"preferred_username": "a b"},
    ]
    derived = [auth.verified_actor_from_claims(c) for c in distinct_claims]
    assert all(d is not None and len(d) <= 128 and auth.is_valid_verified_actor(d) for d in derived), derived
    assert len(set(derived)) == len(distinct_claims), derived
    # Corresponding task-board actors are also mutually distinct.
    work_actors = [auth.work_actor_from_principal(d) for d in derived]
    assert len(set(work_actors)) == len(distinct_claims), work_actors
    # Degenerate 124-hyphen prefix with trailing alnum still fails closed.
    assert auth.verified_actor_from_claims({"sub": "-" * 124 + "a"}) is None
    # Clean lossless preferred_username stays unchanged verbatim; sub/azp fallbacks are namespaced.
    assert auth.verified_actor_from_claims({"preferred_username": "rex"}) == "mcp:rex"
    assert auth.verified_actor_from_claims({"preferred_username": "Alice.Dev"}) == "mcp:Alice.Dev"
    assert auth.verified_actor_from_claims({"sub": "user-1"}) == "mcp:sub:user-1"
    assert auth.verified_actor_from_claims({"azp": "hub-mcp"}) == "mcp:azp:hub-mcp"


def test_oidc_long_principals_differing_past_124_chars_get_distinct_headers_over_http(clean_env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    with MockTasks() as tasks_api:
        clean_env.setenv(loop_control.URL_ENV, tasks_api.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        app = server.build_http_app(oidc=_config(), key_resolver=lambda _t: KEY.public_key())
        jwt_one = _signed_token({"sub": "u" * 124 + "1", "groups": ["lab-admins"]})
        jwt_two = _signed_token({"sub": "u" * 124 + "2", "groups": ["lab-admins"]})
        with _Uvicorn(app) as base:
            asyncio.run(asyncio.wait_for(
                _session_calls(base, jwt_one, [("work_create", {"title": "Long 1", "task_id": "t-long-1"})]),
                timeout=60,
            ))
            asyncio.run(asyncio.wait_for(
                _session_calls(base, jwt_two, [("work_create", {"title": "Long 2", "task_id": "t-long-2"})]),
                timeout=60,
            ))
    h1, h2 = (r["headers"]["X-Central-Hub-Actor"] for r in tasks_api.requests)
    a1, a2 = (r["body"]["actor"] for r in tasks_api.requests)
    assert h1 != h2 and a1 != a2 and len(h1) <= 128 and len(h2) <= 128


def test_oidc_verified_principal_overwrites_spoofed_actor_on_all_work_write_tools(clean_env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    expected_work_actor = auth.work_actor_from_principal("mcp:Alice.Dev")
    with MockTasks() as tasks_api:
        clean_env.setenv(loop_control.URL_ENV, tasks_api.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        app = server.build_http_app(oidc=_config(), key_resolver=lambda _t: KEY.public_key())
        admin_jwt = _signed_token({"preferred_username": "Alice.Dev", "sub": "u-99", "groups": ["lab-admins"]})
        calls = [
            ("work_create", {"title": "Hardened task", "task_id": "t-1", "actor": "owner"}),
            ("work_claim", {"task_id": "t-1", "actor": "spoofed-agent", "expected_version": 1}),
            ("work_update", {"task_id": "t-1", "expected_version": 2, "status": "review", "actor": "spoofed-agent"}),
            ("work_handoff", {"task_id": "t-1", "actor": "spoofed-agent", "to_agent": "codex", "note": "review pls"}),
            ("work_release", {"task_id": "t-1", "actor": "spoofed-agent"}),
            ("work_comment", {"task_id": "t-1", "actor": "spoofed-agent", "body": "verified comment"}),
        ]
        with _Uvicorn(app) as base:
            results = asyncio.run(asyncio.wait_for(_session_calls(base, admin_jwt, calls), timeout=60))

    assert len(results) == len(WORK_CONTROL)
    assert all(not is_err and ans["ok"] is True for is_err, ans in results), results
    assert len(tasks_api.requests) == 6
    for req in tasks_api.requests:
        assert req["headers"]["X-Central-Hub-Actor"] == "mcp:Alice.Dev"
        assert req["body"]["actor"] == expected_work_actor


def test_oidc_azp_only_principal_overwrites_spoofed_actor_on_facts_assert(clean_env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    with MockFacts() as facts_api:
        clean_env.setenv(loop_control.URL_ENV, facts_api.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        app = server.build_http_app(oidc=_config(), key_resolver=lambda _t: KEY.public_key())
        azp_jwt = _signed_token({"azp": "hub-mcp", "groups": ["lab-admins"]})
        calls = [
            ("facts_assert", {**ASSERT, "evidence_sha256": SHA, "actor": "web:spoofed-owner"}),
        ]
        with _Uvicorn(app) as base:
            [(is_err, ans)] = asyncio.run(asyncio.wait_for(_session_calls(base, azp_jwt, calls), timeout=60))

    assert is_err is False and ans["ok"] is True and ans["status"] == 201
    assert facts_api.requests[-1]["headers"]["X-Central-Hub-Actor"] == "mcp:azp:hub-mcp"
    assert facts_api.requests[-1]["body"]["actor"] == "mcp:azp:hub-mcp"


@pytest.mark.parametrize(
    "bad_claims",
    [
        {"groups": ["lab-admins"]},
        {"sub": "-" * 124 + "a", "groups": ["lab-admins"]},
    ],
)
def test_oidc_token_without_valid_principal_fails_closed_on_writes_and_keeps_reads_working(
    clean_env, tmp_path, bad_claims
):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    with MockLoopEngine() as engine:
        clean_env.setenv(loop_control.URL_ENV, engine.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        app = server.build_http_app(oidc=_config(), key_resolver=lambda _t: KEY.public_key())
        bad_admin = _signed_token(bad_claims)
        calls = [
            ("loop_graphs", {}),
            ("loop_start", {"graph": "hello.json"}),
            ("loop_steer", {"run_id": "run-1", "message": "hi"}),
            ("loop_approve", {"run_id": "run-1", "answer": "YES"}),
            ("loop_resume", {"run_id": "run-1"}),
            ("work_create", {"title": "Should fail", "actor": "owner"}),
            ("work_claim", {"task_id": "t-1", "actor": "rex"}),
            ("facts_assert", {**ASSERT, "actor": "web:admin"}),
            ("chat_send", {"message": "hello", "agent_id": "builder-core"}),
            ("approval_decide", {"approval_id": "apr-" + "a" * 24, "decision": "approve"}),
            ("gateway_invoke", {"server": "docs", "tool": "search"}),
        ]
        with _Uvicorn(app) as base:
            results = asyncio.run(asyncio.wait_for(_session_calls(base, bad_admin, calls), timeout=60))

    # Read-only loop_graphs succeeds; every single admin/write tool fails closed before any upstream call.
    assert results[0][0] is False and results[0][1]["ok"] is True
    for (is_err, ans), (name, _) in zip(results[1:], calls[1:]):
        assert is_err is False, name
        assert ans == {"available": False, "reason": "forbidden_verified_actor_required"}, (name, ans)
    assert [r["path"] for r in engine.requests] == ["/graphs"]


def test_work_handoff_refuses_self_handoff_against_verified_principal(clean_env, tmp_path):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    expected_work_actor = auth.work_actor_from_principal("mcp:alice")
    with MockTasks() as tasks_api:
        clean_env.setenv(loop_control.URL_ENV, tasks_api.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        tok_c = auth._caller.set(frozenset({"lab-admins"}))
        tok_a = auth._actor.set("mcp:alice")
        tok_o = auth._oidc_request.set(True)
        try:
            with pytest.raises(ValueError, match="another agent than the actor"):
                work.handoff("board-ui", actor="spoofed", to_agent=expected_work_actor, note="handoff to self")
        finally:
            auth._oidc_request.reset(tok_o)
            auth._actor.reset(tok_a)
            auth._caller.reset(tok_c)
    assert tasks_api.requests == []


@pytest.mark.parametrize("bad_actor", [None, "", "mcp:---", "mcp:" + "-" * 124])
def test_direct_missing_or_malformed_principal_under_oidc_context_fails_closed(clean_env, tmp_path, bad_actor):
    token_file = tmp_path / "loop-token"
    token_file.write_text(LOOP_TOKEN)
    with MockFacts() as facts_api:
        clean_env.setenv(loop_control.URL_ENV, facts_api.url)
        clean_env.setenv(loop_control.TOKEN_FILE_ENV, str(token_file))
        tok_c = auth._caller.set(frozenset({"lab-admins"}))
        tok_a = auth._actor.set(bad_actor)
        tok_o = auth._oidc_request.set(True)
        try:
            assert knowledge.facts_assert(**ASSERT, actor="spoofed") == {
                "available": False,
                "reason": "forbidden_verified_actor_required",
            }
            assert loop_control.start("hello.json") == {
                "available": False,
                "reason": "forbidden_verified_actor_required",
            }
        finally:
            auth._oidc_request.reset(tok_o)
            auth._actor.reset(tok_a)
            auth._caller.reset(tok_c)
    assert facts_api.requests == []
