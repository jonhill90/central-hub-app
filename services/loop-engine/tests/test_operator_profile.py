"""SPEC-0128: the operator profile on SQLite and PostgreSQL 16, over the real HTTP routes. Every rule text is made up."""

import json
import time

import pytest
from test_workbench import TOKEN, factory, pg, serve  # noqa: F401 (fixtures)

from loop_engine import api, cli
from loop_engine.operator_profile import (
    BLOCK_END,
    BLOCK_START,
    GATE_INFO,
    GATES,
    REPLY_MAX,
    SLICE_LIMIT,
    check_reply,
    compile_profile,
    merge_block,
)

PATH = "/workbench/operator-rules"
VIEW = PATH + "?view=profile"


def table(rows):
    return "| a | b |\n|---|---|\n" + "| 1 | 2 |\n" * rows


def save(call, directive, gate="preference", **more):
    return call("POST", PATH, {"action": "save", "directive": directive, "gate": gate, **more})


def row(n, directive, mode="inject", pattern=None, key=None, priority=0):
    return {"id": f"r{n}", "rule_key": key or f"k{n}", "directive": directive, "enforcement_mode": mode,
            "regex_check": pattern, "priority": priority}


def test_auth_is_needed_and_actors_are_apart(serve, factory):  # noqa: F811
    call = serve(factory)
    assert save(call, "Mine")[0] == 200
    for method, path, body in (("GET", VIEW, None), ("POST", PATH, {"action": "test", "reply": "x"})):
        assert call(method, path, body, headers={"Authorization": "Bearer wrong"})[0] == 401
    assert call("GET", VIEW, headers={api.ACTOR_HEADER: "web:other"})[1]["soft"] == []
    mine = call("GET", VIEW)[1]["soft"][0]["id"]
    assert call("POST", PATH, {"action": "deactivate", "id": mine}, headers={api.ACTOR_HEADER: "web:other"})[0] == 409
    assert call("GET", VIEW + "&scope=chat")[0] == 400


def test_save_supersede_and_deactivate(serve, factory):  # noqa: F811
    call = serve(factory)
    first = save(call, "Short  answers", priority=5)[1]
    second = save(call, "Shorter answers", id=first["id"])[1]
    third = save(call, "No tables over five rows", "max_table_rows", id=second["id"])[1]
    assert (second["supersedes_id"], third["supersedes_id"]) == (first["id"], second["id"])
    assert save(call, "Stale edit", id=first["id"])[0] == 409
    profile = call("GET", VIEW)[1]
    assert profile["soft"] == [] and [r["gate"] for r in profile["hard"]] == ["max_table_rows"]
    assert call("POST", PATH, {"action": "deactivate", "id": third["id"]})[1]["status"] == "revoked"
    assert call("POST", PATH, {"action": "deactivate", "id": third["id"]})[0] == 409
    assert call("GET", VIEW)[1]["hard"] == []
    for bad in ({"gate": "nope"}, {"gate": []}, {"priority": 101}, {"priority": True}, {"directive": "x" * 281},
                {"directive": "two\nlines"}, {"regex_check": ".*"}):
        body = {"action": "save", "directive": "x", "gate": "preference", **bad}
        assert call("POST", PATH, body)[0] == 400, bad


def test_the_chain_is_append_only_on_postgres(serve, pg_db):  # noqa: F811
    from loop_engine.pg_checkpoint import PgWorkbenchStore

    call = serve(lambda: PgWorkbenchStore(pg_db))
    first = save(call, "One")[1]["id"]
    second = save(call, "Two", id=first)[1]["id"]
    save(call, "Stale", id=first)  # refused: neither its candidate nor a status change is kept
    call("POST", PATH, {"action": "deactivate", "id": second})
    rows = pg(pg_db, "SELECT id, directive, status, supersedes_id FROM loop.operator_rules ORDER BY directive")
    assert rows == [(first, "One", "superseded", None), (second, "Two", "revoked", first)]


def test_top_five_is_locked(serve, factory):  # noqa: F811
    call = serve(factory)
    for slot in (2, 1, 5):
        assert save(call, f"Goal {slot}", "top5", priority=slot)[0] == 200
    assert save(call, "Again", "top5", priority=1)[0] == 409
    assert [save(call, "x", "top5", priority=n)[0] for n in (0, 6)] == [400, 400]
    assert save(call, "Pref", priority=100)[0] == 200
    profile = call("GET", VIEW)[1]
    assert [p["directive"] for p in profile["priorities"]] == ["Goal 1", "Goal 2", None, None, "Goal 5"]
    one, two = (p["id"] for p in profile["priorities"][:2])
    assert call("POST", PATH, {"action": "deactivate", "id": one})[0] == 409
    assert save(call, "Move", "top5", priority=3, id=one)[0] == 409
    assert save(call, "Demote", id=one)[0] == 409
    assert save(call, "Promote", "top5", priority=3, id=profile["soft"][0]["id"])[0] == 409
    assert save(call, "New goal", "top5", priority=1, id=one)[0] == 200
    # The general SPEC-0125 actions cannot get around the lock either.
    proposal = {"action": "propose", "rule_key": "plain", "directive": "x", "enforcement_mode": "inject", "evidence_ref": "e"}
    assert call("POST", PATH, {**proposal, "rule_key": "top5:1:x"})[0] == 400
    plain = call("POST", PATH, proposal)[1]["id"]
    assert call("POST", PATH, {"action": "supersede", "id": plain, "supersedes_id": two})[0] == 409
    after = call("GET", VIEW)[1]
    assert [p["directive"] for p in after["priorities"][:2]] == ["New goal", "Goal 2"]
    assert after["slice"].index("1. New goal") < after["slice"].index("2. Goal 2") < after["slice"].index("- Pref")
    assert save(lambda *a: call(*a, headers={api.ACTOR_HEADER: "web:other"}), "Theirs", "top5", priority=1)[0] == 200


def test_a_save_past_two_kib_is_refused_whole(serve, factory):  # noqa: F811
    call = serve(factory)
    saved = 0
    while (answer := save(call, "é" * 140))[0] == 200:
        saved += 1
    assert answer[0] == 409 and "2048" in answer[1]["error"]
    profile = call("GET", VIEW)[1]
    assert (saved, len(profile["soft"]), profile["omitted"]) == (7, 7, [])
    assert profile["bytes"] == len(profile["slice"].encode()) <= SLICE_LIMIT


def test_compile_never_cuts_a_line_and_names_what_it_left_out():
    rows = [row(1, "a" * 1900), row(2, "b" * 200), row(3, "short")]
    profile = compile_profile(rows)
    assert profile["omitted"] == ["r2"] and "- short\n" in profile["slice"]
    assert profile["bytes"] <= SLICE_LIMIT
    exact = SLICE_LIMIT - len(compile_profile([row(1, "")])["slice"].encode())
    assert compile_profile([row(1, "a" * exact)])["bytes"] == SLICE_LIMIT
    assert compile_profile([row(1, "a" * (exact + 1))])["omitted"] == ["r1"]


@pytest.mark.parametrize("gate,reply,rejected", [
    ("no_promises", "I promise I won't do that again", True),
    ("no_promises", "Sorry, it won’t happen again.", True),
    ("no_promises", "I will never skip the tests again.", True),
    ("no_promises", "The compromise I made is in the diff. Run it again.", False),
    ("max_table_rows", "Here:\n" + table(6), True),
    ("max_table_rows", table(6).replace("\n", "\r\n"), True),
    ("max_table_rows", "a | b\n--- | ---\n" + "1 | 2\n" * 6, True),
    ("max_table_rows", table(6).rstrip("\n"), True),
    ("max_table_rows", table(5), False),
    ("max_table_rows", table(5) + "\n" + table(5), False),
    ("evidence_required", "All live.", True),
    ("evidence_required", "Merged.\nEverything is now working", True),
    ("evidence_required", "All tests passing!", True),
    ("evidence_required", "All live. [measured]", False),
    ("evidence_required", "Everything is live [source: https://example.com/run/1].", False),
    ("evidence_required", "[measured] The build is green.\nAll live.", True),
    ("evidence_required", "Not all working directories are clean.", False),
])
def test_the_built_in_gates(gate, reply, rejected):
    result = check_reply(compile_profile([row(1, "d", "both", GATES[gate])]), reply)
    assert result["verdict"] == ("REJECT" if rejected else "PASS")
    assert [v["gate"] for v in result["violations"]] == ([gate] if rejected else [])


def test_the_gates_stay_fast_on_hostile_replies():
    profile = compile_profile([row(n, "d", "both", GATES[g]) for n, g in enumerate(GATE_INFO)])
    lines = ["|" * REPLY_MAX, "| a " * (REPLY_MAX // 4), "a|\n" * (REPLY_MAX // 3), "all " * (REPLY_MAX // 4),
             "i will never " * (REPLY_MAX // 13), "|-\n" * (REPLY_MAX // 3), "-" * REPLY_MAX, "\n" * REPLY_MAX,
             "all live" + " " * (REPLY_MAX - 9) + "x"]
    started = time.monotonic()
    for text in lines:
        check_reply(profile, text)
    assert time.monotonic() - started < 5


def test_the_live_stop_gate(serve, factory):  # noqa: F811
    call = serve(factory)
    ask = lambda reply: call("POST", PATH, {"action": "test", "reply": reply})  # noqa: E731
    assert ask("All live.")[1]["verdict"] == "UNCHECKED"
    rule = save(call, "No promises", "no_promises")[1]["id"]
    assert ask("All live.")[1]["verdict"] == "PASS"
    save(call, "Evidence", "evidence_required")
    status, result, _ = ask("I promise.\nAll live.")
    assert status == 200 and result["verdict"] == "REJECT" and result["checked"] == 2
    assert {v["gate"]: v["match"] for v in result["violations"]} == {"no_promises": "I promise", "evidence_required": "All live"}
    call("POST", PATH, {"action": "deactivate", "id": rule})
    assert ask("I promise.")[1]["verdict"] == "PASS"
    for bad in ({"reply": ""}, {"reply": "x" * (REPLY_MAX + 1)}, {"reply": 1}, {}, {"reply": "x", "regex": "x"}):
        assert call("POST", PATH, {"action": "test", **bad})[0] == 400


def test_a_stored_pattern_is_never_run(serve, factory):  # noqa: F811
    call = serve(factory)
    made = call("POST", PATH, {"action": "propose", "rule_key": "custom", "directive": "Custom", "evidence_ref": "e",
                               "enforcement_mode": "both", "regex_check": "(a+)+$"})[1]
    call("POST", PATH, {"action": "confirm", "id": made["id"]})
    result = call("POST", PATH, {"action": "test", "reply": "a" * 60 + "!"})[1]
    assert (result["verdict"], result["checked"], result["unchecked"]) == ("UNCHECKED", 0, [made["id"]])


def test_the_mcp_credential_cannot_save_or_test():
    assert api._mcp_route_allowed("POST", ["workbench", "operator-rules"]) == (False, False)


def test_the_export_cli(serve, factory, tmp_path, monkeypatch, capsys):  # noqa: F811
    call = serve(factory)
    for name in ("web:tester", "web:other"):
        save(lambda *a: call(*a, headers={api.ACTOR_HEADER: name}), f"Rule of {name}")
    token = tmp_path / "token"
    token.write_text(TOKEN)
    token.chmod(0o600)
    base = ["export-profile", "--api-url", f"http://127.0.0.1:{call.port}", "--actor", "web:tester"]
    auth = [*base, "--token-file", str(token)]
    assert cli.main(auth) == 0
    text = capsys.readouterr().out
    assert text == "# Operator profile\n\n## Preferences\n- Rule of web:tester\n"
    monkeypatch.setenv("PROFILE_TOKEN", TOKEN)
    assert cli.main([*base, "--bearer-token-env", "PROFILE_TOKEN", "--format", "json"]) == 0
    assert json.loads(capsys.readouterr().out)["slice"] == text

    target, link = tmp_path / "AGENTS.md", tmp_path / "link.md"
    target.write_text("# Mine\n\nkeep\n")
    target.chmod(0o640)
    link.symlink_to(target)
    for _ in range(2):  # the second run changes nothing
        assert cli.main([*auth, "--into", str(link)]) == 0
        assert target.read_text() == f"# Mine\n\nkeep\n\n{BLOCK_START}\n{text}{BLOCK_END}\n"
    assert link.is_symlink() and target.stat().st_mode & 0o777 == 0o640
    assert sorted(p.name for p in tmp_path.glob(".operator-profile-*")) == []

    home = tmp_path / "home"
    monkeypatch.setenv("HOME", str(home))
    for harness, name in (("antigravity", ".gemini/GEMINI.md"), ("codex", ".codex/AGENTS.md"),
                          ("claude-code", ".claude/CLAUDE.md"), ("hermes", ".hermes/SOUL.md")):
        assert cli.main([*auth, "--harness", harness]) == 1  # the harness is not installed: no folder is made for it
        (home / name).parent.mkdir(parents=True)
        assert cli.main([*auth, "--harness", harness]) == 0
        assert (home / name).read_text() == f"{BLOCK_START}\n{text}{BLOCK_END}\n"

    capsys.readouterr()
    before = target.read_text()
    assert cli.main([*base, "--into", str(target)]) == 1  # no token: 401
    assert cli.main(["export-profile", "--api-url", "http://hub.example.com", "--actor", "a", "--into", str(target)]) == 1
    captured = capsys.readouterr()
    assert captured.out == "" and TOKEN not in captured.err and target.read_text() == before


def test_merge_block_replaces_only_its_own_block():
    old = f"above\n{BLOCK_START}\nold\n{BLOCK_END}\nbelow\n"
    assert merge_block(old, "new\n") == f"above\n{BLOCK_START}\nnew\n{BLOCK_END}\nbelow\n"
    assert merge_block("", "new") == f"{BLOCK_START}\nnew\n{BLOCK_END}\n"
    for bad in (BLOCK_START, BLOCK_END, BLOCK_END + BLOCK_START, old + old):
        with pytest.raises(ValueError):
            merge_block(bad, "new")
    with pytest.raises(ValueError):
        merge_block(old, "a " + BLOCK_END)


# --- SPEC-0129: one profile across the web app (web:<user>) and hub-mcp (mcp:<user>) ---------------------------------

MCP_TOKEN = "mcp-" + "m" * 24 + "-not-a-real-token"


@pytest.fixture
def serve_both():
    import threading

    from test_workbench import TOKEN as ADMIN, Client

    from loop_engine.checkpoint import CheckpointStore

    servers = []

    def start(workbench_factory):
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN, quiet=True,
                                 workbench_factory=workbench_factory, mcp_token=MCP_TOKEN)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        port = server.server_address[1]
        return Client(port, ADMIN), Client(port, MCP_TOKEN)

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def web(user):
    return {api.ACTOR_HEADER: f"web:{user}"}


def mcp(user):
    return {api.ACTOR_HEADER: f"mcp:{user}"}


def test_web_saved_rule_is_read_at_once_by_mcp_get_active_rules(serve_both, factory):  # noqa: F811
    web_call, mcp_call = serve_both(factory)
    saved = web_call("POST", PATH, {"action": "save", "directive": "Lead with a table", "gate": "preference"},
                     headers=web("alice"))
    assert saved[0] == 200
    status, body, _ = mcp_call("GET", PATH + "?scope=*", headers=mcp("Alice"))
    assert status == 200 and body["data_only"] is True and "Lead with a table" in body["digest"]
    # a hard gate saved on the web arrives as a check on the MCP side
    web_call("POST", PATH, {"action": "save", "directive": "No tables over five rows", "gate": "max_table_rows"},
             headers=web("alice"))
    checks = mcp_call("GET", PATH, headers=mcp("alice"))[1]["checks"]
    assert len(checks) == 1 and checks[0]["regex_check"]
    # a deactivation on the web is gone from MCP at once
    rule_id = web_call("GET", VIEW, headers=web("alice"))[1]["soft"][0]["id"]
    assert web_call("POST", PATH, {"action": "deactivate", "id": rule_id}, headers=web("alice"))[0] == 200
    assert "Lead with a table" not in mcp_call("GET", PATH, headers=mcp("alice"))[1]["digest"]


def test_unified_profile_never_leaks_across_users(serve_both, factory):  # noqa: F811
    web_call, mcp_call = serve_both(factory)
    assert web_call("POST", PATH, {"action": "save", "directive": "Alice only", "gate": "preference"},
                    headers=web("alice"))[0] == 200
    for other in ("bob", "alice2", "sub:alice", "azp:alice", "alice:act:bot", "alice:h:0123456789ab", "owner"):
        status, body, _ = mcp_call("GET", PATH, headers=mcp(other))
        assert status == 200 and "Alice only" not in body["digest"], other
    assert web_call("GET", VIEW, headers=web("bob"))[1]["soft"] == []
    # the MCP token still cannot read the web-only profile view nor write rules
    assert mcp_call("GET", VIEW, headers=mcp("alice"))[0] in (400, 403)
    assert mcp_call("POST", PATH, {"action": "save", "directive": "x", "gate": "preference"},
                    headers=mcp("alice"))[0] == 403
    # a missing actor on the MCP token is refused, never mapped to someone
    assert mcp_call("GET", PATH)[0] in (400, 403)


def test_canonical_operator_id_is_strict_and_non_lossy():
    from loop_engine.workbench import canonical_operator_id as canon

    assert canon("web:alice") == "web:alice"
    assert canon("mcp:Alice") == "web:alice"
    assert canon("MCP:alice.smith") == "web:alice.smith"
    assert canon("mcp:" + "a" * 64) == "web:" + "a" * 64
    for kept in ("mcp:jon@example.test", "mcp:-alice", "mcp:--x", "mcp:owner", "mcp:Owner", "mcp:sub:abc",
                 "mcp:azp:hub-mcp", "mcp:alice:act:bot", "mcp:a:h:0123456789ab", "mcp:@@", "mcp:", "mcp:" + "a" * 65,
                 "worker:alice", "agent:alice", "api", "web:owner"):
        assert canon(kept) == kept, kept


def test_distinct_principals_never_collide():
    from loop_engine.workbench import canonical_operator_id as canon

    long_a = "a" * 64
    for x, y in (("mcp:jon@example.test", "mcp:jon-example.test"), ("mcp:-alice", "mcp:alice"),
                 (f"mcp:{long_a}1", f"mcp:{long_a}2"), ("mcp:owner", "web:owner"),
                 ("mcp:jon@example.test", "web:jon-example.test"), ("mcp:-alice", "web:alice"),
                 (f"mcp:{long_a}1", f"web:{long_a}")):
        assert canon(x) != canon(y), (x, y)
