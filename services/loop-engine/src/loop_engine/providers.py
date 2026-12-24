"""What runs a node: the executor protocol, the OmniRoute adapter, the script executor and the diff sources (spec 0019).

The engine hands an executor a `NodeRequest` and gets a `NodeResult` back; it never asks a model what to route or how
risky a change is. A judge's verdict is one of PASS, FAIL, BLOCKED or ESCALATE, and anything else, an error included,
is BLOCKED: nothing here ever turns a failure into a PASS.

Endpoints and credentials come from the environment only, never from a graph:

    LOOP_ENGINE_OMNIROUTE_URL            base URL of an OpenAI-compatible endpoint (http or https)
    LOOP_ENGINE_OMNIROUTE_API_KEY_FILE   a file holding the key (preferred), or
    LOOP_ENGINE_OMNIROUTE_API_KEY        the key itself

No error, output or receipt repeats the key or the URL.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import socket
import subprocess
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Mapping, Protocol, Sequence

from .validator import SECRET_PATTERNS

JUDGE_VERDICTS = ("PASS", "FAIL", "BLOCKED", "ESCALATE")
SCRIPT_VERDICTS = ("PASS", "FAIL", "BLOCKED")
SHA256_HEX = re.compile(r"^[0-9a-f]{64}$")
TAIL = 4000  # characters of a script's stdout and stderr kept, from the end
MAX_RESPONSE = 4 * 1024 * 1024
MAX_FINDINGS = 100

URL_ENV = "LOOP_ENGINE_OMNIROUTE_URL"
KEY_ENV = "LOOP_ENGINE_OMNIROUTE_API_KEY"
KEY_FILE_ENV = "LOOP_ENGINE_OMNIROUTE_API_KEY_FILE"
MAX_TOKENS_ENV = "LOOP_ENGINE_OMNIROUTE_MAX_TOKENS"
DEFAULT_MAX_TOKENS = 8192
EMPTY_REPLY_PREFIX = "the endpoint returned an empty reply"
EMPTY_REPLY = EMPTY_REPLY_PREFIX + " (finish_reason={reason})"
EMPTY_REPLY_RETRIES = 1  # a well-formed completion whose content is null or blank is asked for once more
EMPTY_REPLY_NUDGE = "Your previous reply was empty. Reply again with the answer itself, not only your reasoning."


@dataclass(frozen=True)
class NodeRequest:
    """One node invocation. A judge gets the artifact under review and its hash, never a worker's notes or another
    judge's output; a worker gets the failed judges' findings and any steer messages."""

    run_id: str
    node_id: str
    kind: str  # worker, judge or script
    round_num: int
    description: str = ""
    connection: str | None = None
    model: str | None = None
    criteria: str | None = None
    check: str | None = None
    inputs: Mapping[str, Any] = field(default_factory=dict)
    artifact: str | None = None
    reviewed_diff_sha256: str | None = None
    feedback: tuple = ()
    steer: tuple[str, ...] = ()
    agent: str | None = None  # spec 0040: the workbench agent a live run's worker or judge runs as
    engine: str | None = None  # spec 0044: a judge a live run decides with graph_analyze, not a model


@dataclass(frozen=True)
class NodeResult:
    status: str = "ok"  # ok, crash, timeout or malformed
    verdict: str | None = None
    output: dict = field(default_factory=dict)
    tokens_in: int = 0
    tokens_out: int = 0


class NodeExecutor(Protocol):
    def execute(self, request: NodeRequest) -> NodeResult: ...


@dataclass(frozen=True)
class Artifact:
    """The change under review: its changed paths (for the risk facts) and its bytes (for the judges)."""

    paths: tuple[str, ...]
    content: bytes

    @property
    def sha256(self) -> str:
        return hashlib.sha256(self.content).hexdigest()


class ArtifactSource(Protocol):
    def snapshot(self) -> Artifact: ...


class ProviderError(Exception):
    """A configuration the adapter refuses. Its message never holds a key or a URL."""


# --- Redaction -------------------------------------------------------------------------------------------------------


def redact(text: str, secrets: Sequence[str] = ()) -> str:
    """Remove every known secret value and every secret-looking string (the validator's V08 patterns)."""
    for value in secrets:
        if value and len(value) >= 4:
            text = text.replace(value, "[redacted]")
    for _, pattern in SECRET_PATTERNS:
        text = re.sub(pattern.pattern + r"\S*", "[redacted]", text)
    return text


def redact_tree(value: Any, secrets: Sequence[str] = ()) -> Any:
    """`redact` applied to every string in a JSON value, field names included."""
    if isinstance(value, dict):
        return {redact(str(k), secrets): redact_tree(v, secrets) for k, v in value.items()}
    if isinstance(value, list):
        return [redact_tree(v, secrets) for v in value]
    if isinstance(value, str):
        return redact(value, secrets)
    return value


# --- Judge output ----------------------------------------------------------------------------------------------------


def _no_constant(name: str) -> Any:
    raise ValueError(f"{name} is not JSON")


def parse_judge_reply(text: str) -> tuple[dict | None, str | None]:
    """A judge's reply as the judge-result/v1 object, or (None, the reason it is malformed). One surrounding ```json
    fence is allowed; anything else around the object is not."""
    body = text.strip() if isinstance(text, str) else ""
    fence = re.fullmatch(r"```(?:json)?\s*\n(.*)\n\s*```", body, re.DOTALL)
    if fence:
        body = fence.group(1).strip()
    try:
        data = json.loads(body, parse_constant=_no_constant)
    except (ValueError, RecursionError):
        return None, "the reply is not one JSON object"
    if not isinstance(data, dict):
        return None, "the reply is not a JSON object"
    verdict = data.get("verdict")
    if verdict not in JUDGE_VERDICTS:
        return None, f"verdict must be one of {', '.join(JUDGE_VERDICTS)}"
    sha = data.get("reviewed_diff_sha256")
    if sha is not None and (not isinstance(sha, str) or not SHA256_HEX.match(sha)):
        return None, "reviewed_diff_sha256 must be 64 lower-case hex characters"
    findings = data.get("findings", [])
    if not isinstance(findings, list) or not all(isinstance(f, dict) for f in findings):
        return None, "findings must be a list of objects"
    feedback = data.get("feedback_for_builder", "")
    if not isinstance(feedback, str):
        return None, "feedback_for_builder must be a string"
    judge = data.get("judge")
    if judge is not None and not isinstance(judge, str):
        return None, "judge must be a string"
    return {
        "verdict": verdict,
        "judge": judge,
        "reviewed_diff_sha256": sha,
        "findings": findings[:MAX_FINDINGS],
        "feedback_for_builder": feedback,
    }, None


JUDGE_INSTRUCTIONS = (
    "You are the {criteria} judge. Review only the change given below, against the criteria named. "
    "Reply with exactly one JSON object and nothing else: "
    '{{"verdict": "PASS" | "FAIL" | "BLOCKED" | "ESCALATE", "judge": "{criteria}", '
    '"reviewed_diff_sha256": "<the reviewed_diff_sha256 given below, copied exactly>", '
    '"findings": [{{"severity": "high" | "medium" | "low", "file": "...", "line": 0, "claim": "...", '
    '"evidence": "..."}}], "feedback_for_builder": "..."}}. '
    "PASS only if the change meets the criteria. ESCALATE when a person must decide. BLOCKED when you cannot review."
)
WORKER_INSTRUCTIONS = (
    "You are the builder. Do the task described below. Address every finding and steer message given. "
    "Reply with a concise summary (under 400 words) of what you changed; keep any code, plan, or rollback steps brief and concrete."
)
# Spec 0056: a planner's worker node (its agent `planner`, or a node named decompose or plan) is told the plan schema
# operational.py's task_dag_valid and deliver_plan read, so a live plan lands on the board as an epic and its sub-tasks.
PLANNER_INSTRUCTIONS = (
    "You are the planner. Decompose the goal described below into tasks that independent agents can work, addressing "
    "every finding and steer message given. Say briefly why the plan is shaped as it is, then end your reply with "
    "exactly one fenced ```json block holding one object and nothing else: "
    '{"epic_title": "<the goal, at most 190 characters>", "description": "<one paragraph>", "tasks": [{"id": '
    '"<1 to 40 lower-case letters, digits, _ or ->", "title": "<what is done>", "role": "<builder, reviewer, ...>", '
    '"capabilities": ["<lower-case names such as python, sql, docs>"], "depends_on": ["<ids of this plan>"], '
    '"acceptance_criteria": ["<a sentence a judge can check>"]}]}. '
    "At most 50 tasks; every depends_on id is a task of this plan and they close no cycle; tasks with no dependency "
    "between them can run side by side. Never put a key, token, password or private address in any field."
)
PLANNER_NODES = ("decompose", "plan")
PLAN_REPLY_MAX = 16_000


def is_planner(request: Any) -> bool:
    """Spec 0056: whether a worker node plans (its agent is `planner`, or it is named decompose or plan)."""
    return getattr(request, "kind", None) == "worker" and (
        getattr(request, "agent", None) == "planner" or getattr(request, "node_id", None) in PLANNER_NODES)


def worker_instructions(request: Any) -> str:
    """The worker's instructions: the planner's plan schema for a planner node, else the builder's."""
    return PLANNER_INSTRUCTIONS if is_planner(request) else WORKER_INSTRUCTIONS


# --- OmniRoute (OpenAI-compatible) -----------------------------------------------------------------------------------


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """A redirect would carry the Authorization header to another address; refuse it instead."""

    def redirect_request(self, *args: Any, **kwargs: Any) -> None:
        raise urllib.error.HTTPError(args[0].full_url, args[2], "redirect refused", args[4], None)


def _chat_url(base: str) -> str:
    url = urllib.parse.urlsplit(base)
    if url.scheme not in ("http", "https") or not url.hostname:
        raise ProviderError(f"{URL_ENV} must be an http or https URL")
    if url.username or url.password or url.query or url.fragment:
        raise ProviderError(f"{URL_ENV} must hold no credentials, query or fragment")
    path = url.path.rstrip("/")
    if not path.endswith("/v1"):
        path += "/v1"
    return urllib.parse.urlunsplit((url.scheme, url.netloc, path + "/chat/completions", "", ""))


class OmniRouteAdapter:
    """Runs worker and judge nodes on an OpenAI-compatible `/v1/chat/completions` endpoint, OmniRoute by decision O4.

    A judge's reply must be the judge-result/v1 JSON object. A malformed reply is asked for once more, with the reason
    shown; a second malformed reply, an HTTP error, a timeout or a refused connection is BLOCKED."""

    def __init__(
        self,
        url: str,
        api_key: str,
        timeout: float = 300.0,
        max_tokens: int | None = DEFAULT_MAX_TOKENS,
    ) -> None:
        if not api_key or any(c in api_key for c in "\r\n"):
            raise ProviderError("the OmniRoute API key is empty or not one line")
        if max_tokens is not None and (isinstance(max_tokens, bool) or not isinstance(max_tokens, int) or max_tokens <= 0):
            raise ProviderError(f"{MAX_TOKENS_ENV} must be a positive integer")
        self._url = _chat_url(url)
        self._key = api_key
        self._timeout = timeout
        self._max_tokens = max_tokens
        self._opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())

    def __repr__(self) -> str:
        return "OmniRouteAdapter(url=<from environment>, api_key=<redacted>)"

    def redaction_values(self) -> tuple[str, ...]:
        """What other executors must redact from their output: the key."""
        return (self._key,)

    @classmethod
    def from_env(cls, environ: Mapping[str, str] | None = None, timeout: float = 300.0) -> OmniRouteAdapter:
        env = os.environ if environ is None else environ
        url = env.get(URL_ENV, "")
        if not url:
            raise ProviderError(f"{URL_ENV} is not set")
        key_file, key = env.get(KEY_FILE_ENV, ""), env.get(KEY_ENV, "")
        if key_file and key:
            raise ProviderError(f"set one of {KEY_FILE_ENV} and {KEY_ENV}, not both")
        if key_file:
            try:
                key = Path(key_file).read_text(encoding="utf-8").strip()
            except (OSError, UnicodeDecodeError) as exc:
                raise ProviderError(f"cannot read {KEY_FILE_ENV}: {exc.__class__.__name__}") from None
        if not key:
            raise ProviderError(f"set {KEY_FILE_ENV} or {KEY_ENV}")
        raw_max_tokens = env.get(MAX_TOKENS_ENV, "").strip()
        if raw_max_tokens:
            try:
                max_tokens: int | None = int(raw_max_tokens)
            except ValueError:
                raise ProviderError(f"{MAX_TOKENS_ENV} must be a positive integer") from None
        else:
            max_tokens = DEFAULT_MAX_TOKENS
        return cls(url, key, timeout, max_tokens=max_tokens)

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind == "judge":
            return self._judge(request)
        if request.kind == "worker":
            return self._worker(request)
        return NodeResult(status="crash", verdict="BLOCKED", output={"error": f"cannot run a {request.kind} node"})

    def _worker(self, request: NodeRequest) -> NodeResult:
        user = {
            "task": dict(request.inputs),
            "node": request.node_id,
            "description": request.description,
            "round": request.round_num,
            "feedback": list(request.feedback),
            "steer": list(request.steer),
        }
        messages = [{"role": "system", "content": worker_instructions(request)},
                    {"role": "user", "content": _dumps(user)}]
        reply, tokens, error = self._call(request.model or "", messages, json_mode=False)
        if error:
            return NodeResult(status=error[0], output={"error": error[1]}, tokens_in=tokens[0], tokens_out=tokens[1])
        keep = PLAN_REPLY_MAX if is_planner(request) else TAIL  # a plan's fenced block ends the reply: keep it whole
        return NodeResult(output={"summary": self._clean(reply)[:keep]}, tokens_in=tokens[0], tokens_out=tokens[1])

    def _judge(self, request: NodeRequest) -> NodeResult:
        criteria = request.criteria or request.node_id
        user = {
            "task": dict(request.inputs),
            "criteria": criteria,
            "description": request.description,
            "reviewed_diff_sha256": request.reviewed_diff_sha256,
            "diff": request.artifact or "",
        }
        messages = [
            {"role": "system", "content": JUDGE_INSTRUCTIONS.format(criteria=criteria)},
            {"role": "user", "content": _dumps(user)},
        ]
        spent = [0, 0]
        for attempt in (1, 2):
            reply, tokens, error = self._call(request.model or "", messages, json_mode=True)
            spent = [spent[0] + tokens[0], spent[1] + tokens[1]]
            if error:
                return NodeResult(error[0], "BLOCKED", {"error": error[1]}, *spent)
            parsed, reason = parse_judge_reply(reply)
            if parsed is not None:
                for name in ("judge", "findings", "feedback_for_builder"):
                    parsed[name] = redact_tree(parsed[name], (self._key,))
                return NodeResult("ok", parsed["verdict"], parsed, *spent)
            if attempt == 1:
                messages += [
                    {"role": "assistant", "content": reply[:TAIL]},
                    {"role": "user", "content": f"That reply was malformed: {reason}. Reply with only the object."},
                ]
        return NodeResult("malformed", "BLOCKED", {"error": f"malformed judge reply twice: {reason}"}, *spent)

    def _call(self, model: str, messages: list[dict], json_mode: bool) -> tuple[str, tuple[int, int], tuple | None]:
        """_call_once, asked again (at most EMPTY_REPLY_RETRIES times) when a well-formed completion carries no content:
        a reasoning model can end with finish_reason=stop and `content: null`. At temperature 0 the same request gets the
        same empty answer, so the retry adds EMPTY_REPLY_NUDGE. The tokens of every attempt are summed. Any other failure,
        and a still-empty last attempt, is returned as it is: nothing is ever passed on an empty reply."""
        spent = (0, 0)
        for attempt in range(EMPTY_REPLY_RETRIES + 1):
            if attempt:
                messages = [*messages, {"role": "user", "content": EMPTY_REPLY_NUDGE}]
            reply, tokens, error = self._call_once(model, messages, json_mode)
            spent = (spent[0] + tokens[0], spent[1] + tokens[1])
            if not (error and error[0] == "malformed" and error[1].startswith(EMPTY_REPLY_PREFIX)):
                return reply, spent, error
        return reply, spent, error

    def _call_once(
        self, model: str, messages: list[dict], json_mode: bool
    ) -> tuple[str, tuple[int, int], tuple | None]:
        """POST one chat completion. Returns (reply text, (tokens in, tokens out), None) or ("", tokens, (status,
        reason)); the reason never holds the key, the URL or the server's own words."""
        payload: dict[str, Any] = {"model": model, "messages": messages, "temperature": 0}
        if self._max_tokens is not None:
            payload["max_tokens"] = self._max_tokens
        if json_mode:
            payload["response_format"] = {"type": "json_object"}
        req = urllib.request.Request(
            self._url,
            data=json.dumps(payload).encode("utf-8"),
            method="POST",
            headers={
                "Authorization": f"Bearer {self._key}",
                "Content-Type": "application/json",
                "Accept": "application/json",
            },
        )
        try:
            with self._opener.open(req, timeout=self._timeout) as resp:
                raw = resp.read(MAX_RESPONSE + 1)
        except urllib.error.HTTPError as exc:
            exc.close()
            return "", (0, 0), ("crash", f"the endpoint answered HTTP {exc.code}")
        except (TimeoutError, socket.timeout):
            return "", (0, 0), ("timeout", "the endpoint did not answer in time")
        except urllib.error.URLError as exc:
            if isinstance(exc.reason, (TimeoutError, socket.timeout)):
                return "", (0, 0), ("timeout", "the endpoint did not answer in time")
            return "", (0, 0), ("crash", f"cannot reach the endpoint ({exc.reason.__class__.__name__})")
        except OSError as exc:
            return "", (0, 0), ("crash", f"cannot reach the endpoint ({exc.__class__.__name__})")
        if len(raw) > MAX_RESPONSE:
            return "", (0, 0), ("malformed", "the endpoint's answer is too large")
        try:
            envelope = json.loads(raw.decode("utf-8"))
            choice = envelope["choices"][0]
            content = choice["message"]["content"]
            finish_reason = choice.get("finish_reason")
        except (ValueError, KeyError, IndexError, TypeError, AttributeError, UnicodeDecodeError):
            return "", (0, 0), ("malformed", "the endpoint's answer is not a chat completion")
        usage = envelope.get("usage") if isinstance(envelope, dict) else None
        tokens = (_count(usage, "prompt_tokens"), _count(usage, "completion_tokens"))
        if finish_reason == "length" and (content is None or (isinstance(content, str) and not content.strip())):
            return (
                "",
                tokens,
                ("malformed", "the endpoint truncated its reply before emitting content (finish_reason=length)"),
            )
        if content is None or (isinstance(content, str) and not content.strip()):
            return "", tokens, ("malformed", EMPTY_REPLY.format(reason=_reason(finish_reason)))
        if not isinstance(content, str):
            return "", (0, 0), ("malformed", "the endpoint's answer is not a chat completion")
        return content, tokens, None

    def _clean(self, text: str) -> str:
        return redact(text, (self._key,))


def _reason(finish_reason: Any) -> str:
    """A finish_reason as a short fixed-charset label, so the diagnostic never carries the server's own words."""
    text = finish_reason if isinstance(finish_reason, str) else ""
    return text if re.fullmatch(r"[a-z_]{1,32}", text) else "unknown"


def _count(usage: Any, name: str) -> int:
    value = usage.get(name) if isinstance(usage, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _dumps(value: Any) -> str:
    return json.dumps(value, sort_keys=True, ensure_ascii=False)


# --- Scripts ---------------------------------------------------------------------------------------------------------


class ScriptExecutor:
    """Runs a script node's `check` as a bound command line: never through a shell, with a timeout, in a given
    directory. Exit 0 is PASS; 126 or 127 (cannot run), a signal, a timeout or a missing command is BLOCKED; any
    other exit is FAIL. Output is cut to its last 4,000 characters and redacted."""

    def __init__(
        self,
        checks: Mapping[str, Sequence[str]],
        cwd: str | os.PathLike | None = None,
        timeout: float = 1800.0,
        secrets: Sequence[str] = (),
    ) -> None:
        for check, argv in checks.items():
            if isinstance(argv, str) or not argv or not all(isinstance(a, str) and a for a in argv):
                raise ProviderError(f"check {check!r} must be a non-empty list of arguments, not a shell line")
        self.bound_checks = {k: tuple(v) for k, v in checks.items()}
        self._cwd = cwd
        self._timeout = timeout
        self._secrets = tuple(secrets)

    def execute(self, request: NodeRequest) -> NodeResult:
        argv = self.bound_checks.get(request.check or "")
        if argv is None:
            return NodeResult("crash", "BLOCKED", {"check": request.check, "error": "no command is bound to it"})
        env = {k: v for k, v in os.environ.items() if not k.startswith("LOOP_ENGINE_OMNIROUTE_")}
        env.update(
            LOOP_ENGINE_RUN_ID=request.run_id,
            LOOP_ENGINE_NODE=request.node_id,
            LOOP_ENGINE_ROUND=str(request.round_num),
            LOOP_ENGINE_CHECK=request.check or "",
        )
        try:
            proc = subprocess.run(
                list(argv),
                shell=False,
                cwd=self._cwd,
                env=env,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=self._timeout,
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            return NodeResult("timeout", "BLOCKED", self._output(request, None, exc.stdout, exc.stderr))
        except OSError as exc:
            out = {"check": request.check, "error": f"cannot start the command ({exc.__class__.__name__})"}
            return NodeResult("crash", "BLOCKED", out)
        code = proc.returncode
        verdict = "PASS" if code == 0 else "BLOCKED" if code < 0 or code in (126, 127) else "FAIL"
        return NodeResult("ok", verdict, self._output(request, code, proc.stdout, proc.stderr))

    def _output(self, request: NodeRequest, code: int | None, stdout: Any, stderr: Any) -> dict:
        return {
            "check": request.check,
            "exit_code": code,
            "stdout_tail": self._tail(stdout),
            "stderr_tail": self._tail(stderr),
        }

    def _tail(self, data: Any) -> str:
        if isinstance(data, bytes):
            data = data.decode("utf-8", errors="replace")
        return redact((data or "")[-TAIL:], self._secrets)


# --- Diff sources ----------------------------------------------------------------------------------------------------


class StaticArtifact:
    """A fixed change: for tests and dry runs."""

    def __init__(self, paths: Sequence[str] = (), content: bytes | None = None) -> None:
        self._paths = tuple(paths)
        self._content = content if content is not None else "".join(p + "\n" for p in self._paths).encode()

    def snapshot(self) -> Artifact:
        return Artifact(self._paths, self._content)


class GitDiffArtifact:
    """The change on the task branch: `git diff base..HEAD` in a checkout, its paths from `--name-only -z`."""

    def __init__(self, repo: str | os.PathLike, base: str, timeout: float = 120.0) -> None:
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._/@{}^~-]{0,255}", base or "") or ".." in base:
            raise ProviderError("base must be a plain git revision")
        self._repo = str(repo)
        self._base = base
        self._timeout = timeout

    def _git(self, *args: str) -> bytes:
        proc = subprocess.run(
            ["git", "-C", self._repo, *args],
            shell=False,
            stdin=subprocess.DEVNULL,
            capture_output=True,
            timeout=self._timeout,
            check=False,
        )
        if proc.returncode != 0:
            raise ProviderError(f"git {args[0]} failed with exit {proc.returncode}")
        return proc.stdout

    def snapshot(self) -> Artifact:
        span = f"{self._base}..HEAD"
        names = self._git("diff", "--no-ext-diff", "--name-only", "-z", span, "--")
        content = self._git("diff", "--no-ext-diff", "--no-color", "--binary", span, "--")
        paths = tuple(p.decode("utf-8", errors="surrogateescape") for p in names.split(b"\0") if p)
        return Artifact(paths, content)


# --- Stubs for dry runs ----------------------------------------------------------------------------------------------


class StubExecutor:
    """Spends nothing: a worker does nothing, a judge passes the artifact it was given, a script passes."""

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind == "judge":
            output = {
                "verdict": "PASS",
                "judge": request.criteria,
                "reviewed_diff_sha256": request.reviewed_diff_sha256,
            }
            return NodeResult("ok", "PASS", {**output, "findings": [], "feedback_for_builder": "", "stub": True})
        if request.kind == "script":
            return NodeResult("ok", "PASS", {"check": request.check, "stub": True})
        return NodeResult("ok", None, {"stub": True})
