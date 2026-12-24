"""Spec 0019: the OmniRoute adapter against a loopback mock server, the script executor, the git diff source and the
judge reply parser. Nothing here leaves the machine (conftest refuses any non-loopback connection)."""

import hashlib
import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from loop_engine.providers import (
    DEFAULT_MAX_TOKENS,
    MAX_TOKENS_ENV,
    TAIL,
    GitDiffArtifact,
    NodeRequest,
    EMPTY_REPLY_NUDGE,
    OmniRouteAdapter,
    ProviderError,
    ScriptExecutor,
    parse_judge_reply,
    redact,
)

KEY = "test-key-7f3a9c1e5b"  # a fixed value for the loopback mock server, not a secret
SHA = hashlib.sha256(b"the diff").hexdigest()


def judge_request(**kw):
    base = dict(
        run_id="r1",
        node_id="security",
        kind="judge",
        round_num=1,
        model="judge-security",
        criteria="security",
        artifact="the diff",
        reviewed_diff_sha256=SHA,
        inputs={"task": "t"},
    )
    return NodeRequest(**{**base, **kw})


def completion(content, prompt_tokens=120, completion_tokens=30):
    return {
        "choices": [{"message": {"role": "assistant", "content": content}}],
        "usage": {"prompt_tokens": prompt_tokens, "completion_tokens": completion_tokens},
    }


def verdict(v="PASS", sha=SHA, **extra):
    return json.dumps(
        {
            "verdict": v,
            "judge": "security",
            "reviewed_diff_sha256": sha,
            "findings": [],
            "feedback_for_builder": "",
            **extra,
        }
    )


class Mock:
    """A loopback OpenAI-compatible server. Each reply is (status, body) or a callable(handler)."""

    def __init__(self, replies):
        self.replies = list(replies)
        self.requests = []
        mock = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
                mock.requests.append({"path": self.path, "headers": dict(self.headers), "body": json.loads(body)})
                reply = mock.replies.pop(0) if len(mock.replies) > 1 else mock.replies[0]
                if callable(reply):
                    return reply(self)
                status, payload = reply
                data = payload if isinstance(payload, bytes) else json.dumps(payload).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, args=(0.05,), daemon=True).start()

    def close(self):
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def mock():
    servers = []

    def make(*replies):
        servers.append(Mock(replies))
        return servers[-1]

    yield make
    for s in servers:
        s.close()


def no_key_anywhere(result):
    assert KEY not in json.dumps(result.output)
    assert KEY not in repr(result)


# --- OmniRoute --------------------------------------------------------------------------------------------------------


def test_judge_sends_bearer_and_parses_a_structured_verdict(mock):
    server = mock((200, completion(verdict("PASS"))))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("ok", "PASS")
    assert result.output["reviewed_diff_sha256"] == SHA
    assert (result.tokens_in, result.tokens_out) == (120, 30)
    [req] = server.requests
    assert req["path"] == "/v1/chat/completions"
    assert req["headers"]["Authorization"] == f"Bearer {KEY}"
    assert req["body"]["model"] == "judge-security"
    assert req["body"]["max_tokens"] == DEFAULT_MAX_TOKENS
    assert req["body"]["response_format"] == {"type": "json_object"}
    user = json.loads(req["body"]["messages"][1]["content"])
    assert (user["reviewed_diff_sha256"], user["diff"]) == (SHA, "the diff")
    assert set(user) == {"task", "criteria", "description", "reviewed_diff_sha256", "diff"}  # nothing else
    no_key_anywhere(result)


@pytest.mark.parametrize("v", ["FAIL", "BLOCKED", "ESCALATE"])
def test_judge_other_verdicts(mock, v):
    server = mock(
        (200, completion(verdict(v, findings=[{"severity": "high", "claim": "c"}], feedback_for_builder="fix")))
    )
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert result.verdict == v
    assert result.output["findings"] == [{"severity": "high", "claim": "c"}]


def test_a_base_url_ending_in_v1_is_not_doubled(mock):
    server = mock((200, completion(verdict())))
    OmniRouteAdapter(server.url + "/v1/", KEY).execute(judge_request())
    assert server.requests[0]["path"] == "/v1/chat/completions"


def test_malformed_once_is_asked_again_with_the_reason(mock):
    server = mock((200, completion("Looks good to me!")), (200, completion(verdict("FAIL"))))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("ok", "FAIL")
    assert (result.tokens_in, result.tokens_out) == (240, 60)
    assert len(server.requests) == 2
    assert "malformed" in server.requests[1]["body"]["messages"][-1]["content"]


@pytest.mark.parametrize(
    "content",
    [
        "Looks good to me!",
        "PASS",
        json.dumps({"verdict": "UNKNOWN"}),
        json.dumps({"verdict": "pass"}),
        json.dumps([{"verdict": "PASS"}]),
        '{"verdict": "PASS", "score": NaN}',
        json.dumps({"verdict": "PASS", "reviewed_diff_sha256": "not-a-hash"}),
        json.dumps({"verdict": "PASS", "findings": "none"}),
        "Sure! " + verdict("PASS"),
    ],
)
def test_malformed_twice_is_blocked_never_pass(mock, content):
    server = mock((200, completion(content)))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("malformed", "BLOCKED")
    assert len(server.requests) == 2


@pytest.mark.parametrize(
    "payload", [b"not json", {"choices": []}, {"choices": [{"message": {"content": None}}]}, {"error": "x"}]
)
def test_an_answer_that_is_not_a_chat_completion_is_blocked(mock, payload):
    server = mock((200, payload))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert result.verdict == "BLOCKED"


def test_http_error_is_blocked_and_never_echoes_the_key_or_the_body(mock):
    server = mock((401, {"error": f"bad key {KEY}"}))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("crash", "BLOCKED")
    assert result.output == {"error": "the endpoint answered HTTP 401"}
    assert server.url not in json.dumps(result.output)
    no_key_anywhere(result)


def test_a_redirect_is_refused_so_the_key_goes_nowhere_else(mock):
    other = mock((200, completion(verdict())))

    def redirect(handler):
        handler.send_response(307)
        handler.send_header("Location", other.url + "/v1/chat/completions")
        handler.send_header("Content-Length", "0")
        handler.end_headers()

    server = mock(redirect)
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert result.verdict == "BLOCKED"
    assert other.requests == []


def test_a_timeout_is_blocked(mock):
    def slow(handler):
        time.sleep(1.0)

    server = mock(slow)
    result = OmniRouteAdapter(server.url, KEY, timeout=0.2).execute(judge_request())
    assert (result.status, result.verdict) == ("timeout", "BLOCKED")


def test_a_refused_connection_is_blocked():
    server = Mock([(200, {})])
    url = server.url
    server.close()
    result = OmniRouteAdapter(url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("crash", "BLOCKED")
    no_key_anywhere(result)


def test_a_key_in_the_judges_feedback_is_redacted(mock):
    server = mock((200, completion(verdict("FAIL", feedback_for_builder=f"use {KEY} and sk-abcdefghijklmnop1234"))))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert result.output["feedback_for_builder"] == "use [redacted] and [redacted]"


def test_a_key_in_a_judges_findings_is_redacted(mock):
    finding = {"severity": "high", "file": "a.py", "claim": f"uses {KEY}", "evidence": f"Authorization: {KEY}"}
    server = mock((200, completion(verdict("FAIL", findings=[finding], judge=f"judge {KEY}"))))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert result.verdict == "FAIL"
    assert result.output["findings"][0]["claim"] == "uses [redacted]"
    no_key_anywhere(result)


def test_worker_returns_a_summary_with_feedback_and_steer_sent(mock):
    server = mock((200, completion("Changed page.tsx", 500, 200)))
    request = NodeRequest(
        "r1", "build", "worker", 2, model="builder", feedback=({"judge": "acceptance"},), steer=("keep it small",)
    )
    result = OmniRouteAdapter(server.url, KEY).execute(request)
    assert (result.status, result.verdict, result.output) == ("ok", None, {"summary": "Changed page.tsx"})
    assert (result.tokens_in, result.tokens_out) == (500, 200)
    user = json.loads(server.requests[0]["body"]["messages"][1]["content"])
    assert (user["feedback"], user["steer"], user["round"]) == ([{"judge": "acceptance"}], ["keep it small"], 2)
    assert server.requests[0]["body"]["max_tokens"] == DEFAULT_MAX_TOKENS
    assert "concise summary" in server.requests[0]["body"]["messages"][0]["content"]
    assert "response_format" not in server.requests[0]["body"]


def test_max_tokens_is_configurable_and_validated(mock):
    assert DEFAULT_MAX_TOKENS == 8192
    server = mock((200, completion("ok", 10, 5)))
    req = NodeRequest("r1", "plan_change", "worker", 1, model="operator")
    OmniRouteAdapter(server.url, KEY, max_tokens=1024).execute(req)
    assert server.requests[-1]["body"]["max_tokens"] == 1024

    OmniRouteAdapter(server.url, KEY, max_tokens=None).execute(req)
    assert "max_tokens" not in server.requests[-1]["body"]

    for blank_env in ("", "   "):
        adapter = OmniRouteAdapter.from_env(
            {
                "LOOP_ENGINE_OMNIROUTE_URL": server.url,
                "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY,
                MAX_TOKENS_ENV: blank_env,
            }
        )
        adapter.execute(req)
        assert server.requests[-1]["body"]["max_tokens"] == DEFAULT_MAX_TOKENS

    adapter = OmniRouteAdapter.from_env(
        {
            "LOOP_ENGINE_OMNIROUTE_URL": server.url,
            "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY,
            MAX_TOKENS_ENV: "2048",
        }
    )
    adapter.execute(req)
    assert server.requests[-1]["body"]["max_tokens"] == 2048

    for bad in (0, -5, True, "nope"):
        with pytest.raises(ProviderError):
            OmniRouteAdapter(server.url, KEY, max_tokens=bad)  # type: ignore[arg-type]

    for bad_env in ("1.5", "0", "-5", "abc"):
        with pytest.raises(ProviderError) as info:
            OmniRouteAdapter.from_env(
                {
                    "LOOP_ENGINE_OMNIROUTE_URL": server.url,
                    "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY,
                    MAX_TOKENS_ENV: bad_env,
                }
            )
        msg = str(info.value)
        assert KEY not in msg
        assert server.url not in msg
        assert bad_env not in msg


@pytest.mark.parametrize("content", [None, "", "   \n\t  "])
def test_finish_reason_length_without_content_returns_diagnostic_and_preserves_tokens(mock, content):
    payload = {
        "choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": "length"}],
        "usage": {"prompt_tokens": 541, "completion_tokens": 8192},
    }
    server = mock((200, payload))
    req = NodeRequest("r1", "plan_change", "worker", 2, model="operator")
    result = OmniRouteAdapter(server.url, KEY).execute(req)
    assert result.status == "malformed"
    assert result.output == {
        "error": "the endpoint truncated its reply before emitting content (finish_reason=length)"
    }
    assert (result.tokens_in, result.tokens_out) == (541, 8192)
    no_key_anywhere(result)


def _null_choice(finish="stop"):
    choice = {"message": {"role": "assistant", "content": None, "reasoning": "thinking"}}
    if finish is not None:
        choice["finish_reason"] = finish
    return choice


def _usage(prompt, completion):
    return {"prompt_tokens": prompt, "completion_tokens": completion}


@pytest.mark.parametrize("content", [None, "", "  \n "])
def test_empty_worker_reply_is_asked_again_once_and_a_real_reply_wins(mock, content):
    """W21-S2: a reasoning model can end with finish_reason=stop and `content: null`; that was a FAILED run."""
    empty = {"choices": [{"message": {"role": "assistant", "content": content}, "finish_reason": "stop"}],
             "usage": _usage(120, 101)}
    good = {"choices": [{"message": {"role": "assistant", "content": "done"}, "finish_reason": "stop"}],
            "usage": _usage(120, 30)}
    server = mock((200, empty), (200, good))
    req = NodeRequest("r1", "build", "worker", 1, model="operator")
    result = OmniRouteAdapter(server.url, KEY).execute(req)
    assert (result.status, result.output) == ("ok", {"summary": "done"})
    assert len(server.requests) == 2
    first, second = (r["body"]["messages"] for r in server.requests)
    assert second == [*first, {"role": "user", "content": EMPTY_REPLY_NUDGE}]  # same prompt would get the same null
    assert (result.tokens_in, result.tokens_out) == (240, 131)  # both attempts are counted
    no_key_anywhere(result)


@pytest.mark.parametrize("finish,label", [("stop", "stop"), (None, "unknown"), ("weird words!", "unknown")])
def test_worker_that_stays_empty_is_malformed_after_exactly_one_retry(mock, finish, label):
    payload = {"choices": [_null_choice(finish)], "usage": _usage(120, 30)}
    server = mock((200, payload), (200, payload))
    req = NodeRequest("r1", "plan_change", "worker", 1, model="operator")
    result = OmniRouteAdapter(server.url, KEY).execute(req)
    assert result.status == "malformed"
    assert result.output == {"error": f"the endpoint returned an empty reply (finish_reason={label})"}
    assert len(server.requests) == 2
    assert (result.tokens_in, result.tokens_out) == (240, 60)
    no_key_anywhere(result)


def test_empty_reply_never_becomes_a_pass_for_a_judge(mock):
    payload = {"choices": [_null_choice()], "usage": _usage(10, 5)}
    server = mock((200, payload), (200, payload))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("malformed", "BLOCKED")
    assert len(server.requests) == 2


def test_judge_recovers_from_one_empty_reply(mock):
    empty = {"choices": [_null_choice()], "usage": _usage(10, 5)}
    server = mock((200, empty), (200, completion(verdict("PASS"))))
    result = OmniRouteAdapter(server.url, KEY).execute(judge_request())
    assert (result.status, result.verdict) == ("ok", "PASS")
    assert len(server.requests) == 2


def test_only_empty_replies_are_retried(mock):
    """A truncated reply, an HTTP error and a non-completion answer are not retried: one request each."""
    for reply in (
        (200, {"choices": [{"message": {"content": None}, "finish_reason": "length"}], "usage": _usage(1, 8192)}),
        (500, {"error": "x"}),
        (200, {"choices": []}),
    ):
        server = mock(reply, reply)
        req = NodeRequest("r1", "build", "worker", 1, model="operator")
        result = OmniRouteAdapter(server.url, KEY).execute(req)
        assert result.status in ("malformed", "crash")
        assert len(server.requests) == 1


def test_from_env(tmp_path, mock):
    server = mock((200, completion(verdict())))
    key_file = tmp_path / "key"
    key_file.write_text(KEY + "\n")
    adapter = OmniRouteAdapter.from_env(
        {"LOOP_ENGINE_OMNIROUTE_URL": server.url, "LOOP_ENGINE_OMNIROUTE_API_KEY_FILE": str(key_file)}
    )
    adapter.execute(judge_request())
    assert server.requests[0]["headers"]["Authorization"] == f"Bearer {KEY}"
    assert KEY not in repr(adapter)
    adapter = OmniRouteAdapter.from_env({"LOOP_ENGINE_OMNIROUTE_URL": server.url, "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY})
    assert adapter.redaction_values() == (KEY,)


@pytest.mark.parametrize(
    "env",
    [
        {},
        {"LOOP_ENGINE_OMNIROUTE_URL": "http://127.0.0.1:9"},
        {
            "LOOP_ENGINE_OMNIROUTE_URL": "http://127.0.0.1:9",
            "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY,
            "LOOP_ENGINE_OMNIROUTE_API_KEY_FILE": "/nonexistent",
        },
        {"LOOP_ENGINE_OMNIROUTE_URL": "http://127.0.0.1:9", "LOOP_ENGINE_OMNIROUTE_API_KEY_FILE": "/nonexistent"},
        {"LOOP_ENGINE_OMNIROUTE_URL": "ftp://127.0.0.1", "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY},
        {"LOOP_ENGINE_OMNIROUTE_URL": f"http://user:{KEY}@127.0.0.1", "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY},
        {"LOOP_ENGINE_OMNIROUTE_URL": "http://127.0.0.1/?k=1", "LOOP_ENGINE_OMNIROUTE_API_KEY": KEY},
        {"LOOP_ENGINE_OMNIROUTE_URL": "http://127.0.0.1", "LOOP_ENGINE_OMNIROUTE_API_KEY": "a\nb"},
    ],
)
def test_from_env_refuses_without_echoing_values(env):
    with pytest.raises(ProviderError) as info:
        OmniRouteAdapter.from_env(env)
    assert KEY not in str(info.value)
    assert "127.0.0.1" not in str(info.value)


def test_a_script_node_is_not_sent_to_a_model(mock):
    server = mock((200, completion(verdict())))
    result = OmniRouteAdapter(server.url, KEY).execute(NodeRequest("r1", "gate", "script", 1))
    assert result.verdict == "BLOCKED"
    assert server.requests == []


# --- Judge reply parsing ---------------------------------------------------------------------------------------------


def test_parse_judge_reply_accepts_one_fence():
    parsed, error = parse_judge_reply("```json\n" + verdict("FAIL") + "\n```")
    assert error is None and parsed["verdict"] == "FAIL"


def test_parse_judge_reply_keeps_only_known_fields():
    parsed, _ = parse_judge_reply(verdict("PASS", extra="ignored"))
    assert set(parsed) == {"verdict", "judge", "reviewed_diff_sha256", "findings", "feedback_for_builder"}


# --- Scripts ----------------------------------------------------------------------------------------------------------

PY = sys.executable


def script(argv, **kw):
    return ScriptExecutor({"c": argv}, **kw).execute(NodeRequest("r1", "gate", "script", 2, check="c"))


@pytest.mark.parametrize(
    "code,expected",
    [
        ("0", ("ok", "PASS")),
        ("1", ("ok", "FAIL")),
        ("3", ("ok", "FAIL")),
        ("126", ("ok", "BLOCKED")),
        ("127", ("ok", "BLOCKED")),
    ],
)
def test_script_exit_codes(code, expected):
    result = script([PY, "-c", f"import sys; sys.exit({code})"])
    assert (result.status, result.verdict) == expected
    assert result.output["exit_code"] == int(code)


def test_a_signal_is_blocked():
    result = script([PY, "-c", "import os, signal; os.kill(os.getpid(), signal.SIGKILL)"])
    assert result.verdict == "BLOCKED"


def test_a_missing_command_is_blocked():
    result = script(["/nonexistent/loop-engine-check"])
    assert (result.status, result.verdict) == ("crash", "BLOCKED")


def test_a_timeout_is_blocked_with_its_output():
    result = script([PY, "-c", "import time; print('started', flush=True); time.sleep(5)"], timeout=0.5)
    assert (result.status, result.verdict) == ("timeout", "BLOCKED")


def test_no_shell_is_involved(tmp_path):
    marker = tmp_path / "marker"
    result = script([PY, "-c", "import sys; print(sys.argv[1])", f"x; touch {marker}"], cwd=tmp_path)
    assert result.verdict == "PASS"
    assert not marker.exists()
    assert f"x; touch {marker}" in result.output["stdout_tail"]


def test_a_shell_line_is_refused():
    with pytest.raises(ProviderError):
        ScriptExecutor({"c": "make test"})
    with pytest.raises(ProviderError):
        ScriptExecutor({"c": []})


def test_output_is_truncated_and_redacted():
    code = f"import sys; print('x' * 10000); print('token: sk-abcdefghijklmnopqrstu'); print('{KEY}', file=sys.stderr)"
    result = script([PY, "-c", code], secrets=(KEY,))
    assert len(result.output["stdout_tail"]) <= TAIL
    assert "sk-abcdefghijklmnopqrstu" not in result.output["stdout_tail"]
    assert KEY not in result.output["stderr_tail"]
    assert "[redacted]" in result.output["stderr_tail"]


def test_the_script_never_sees_the_model_key(monkeypatch):
    monkeypatch.setenv("LOOP_ENGINE_OMNIROUTE_API_KEY", KEY)
    monkeypatch.setenv("LOOP_ENGINE_OMNIROUTE_URL", "http://127.0.0.1:9")
    code = "import os, json; print(json.dumps({k: v for k, v in os.environ.items() if k.startswith('LOOP_ENGINE')}))"
    result = script([PY, "-c", code])
    env = json.loads(result.output["stdout_tail"])
    assert not [k for k in env if k.startswith("LOOP_ENGINE_OMNIROUTE_")]
    assert KEY not in result.output["stdout_tail"]
    assert {
        k: env.get(k) for k in ("LOOP_ENGINE_RUN_ID", "LOOP_ENGINE_NODE", "LOOP_ENGINE_ROUND", "LOOP_ENGINE_CHECK")
    } == {
        "LOOP_ENGINE_RUN_ID": "r1",
        "LOOP_ENGINE_NODE": "gate",
        "LOOP_ENGINE_ROUND": "2",
        "LOOP_ENGINE_CHECK": "c",
    }


def test_an_unbound_check_is_blocked():
    result = ScriptExecutor({}).execute(NodeRequest("r1", "gate", "script", 1, check="repo_gate"))
    assert result.verdict == "BLOCKED"


def test_redact_known_values_and_patterns():
    assert redact(f"a {KEY} b ghp_abcdefghijklmnopqrstuvwxyz", (KEY,)) == "a [redacted] b [redacted]"


# --- Git diff source --------------------------------------------------------------------------------------------------


def git(repo, *args):
    subprocess.run(
        [
            "git",
            "-C",
            str(repo),
            "-c",
            "user.name=t",
            "-c",
            "user.email=t@example.invalid",
            "-c",
            "commit.gpgsign=false",
            *args,
        ],
        check=True,
        capture_output=True,
    )


def test_git_diff_artifact(tmp_path):
    git(tmp_path, "init", "-q", "-b", "main")
    (tmp_path / "README.md").write_text("a\n")
    git(tmp_path, "add", ".")
    git(tmp_path, "commit", "-q", "-m", "base")
    git(tmp_path, "tag", "base")
    (tmp_path / "hosts").mkdir()
    (tmp_path / "hosts" / "values.yaml").write_text("x: 1\n")
    (tmp_path / "README.md").write_text("b\n")
    git(tmp_path, "add", ".")
    git(tmp_path, "commit", "-q", "-m", "change")
    first = GitDiffArtifact(tmp_path, "base").snapshot()
    assert sorted(first.paths) == ["README.md", "hosts/values.yaml"]
    assert b"+x: 1" in first.content
    assert GitDiffArtifact(tmp_path, "base").snapshot().sha256 == first.sha256
    (tmp_path / "uncommitted.txt").write_text("not part of the change")
    assert GitDiffArtifact(tmp_path, "base").snapshot().paths == first.paths


@pytest.mark.parametrize("base", ["", "--output=/tmp/x", "a..b", "a b", "-x"])
def test_git_diff_refuses_a_base_that_is_not_a_revision(tmp_path, base):
    with pytest.raises(ProviderError):
        GitDiffArtifact(tmp_path, base)


def test_git_diff_of_an_unknown_base_fails(tmp_path):
    git(tmp_path, "init", "-q")
    with pytest.raises(ProviderError):
        GitDiffArtifact(tmp_path, "nope").snapshot()
