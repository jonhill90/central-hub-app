"""A live chat turn with a workbench agent, behind the policy gate and written to the usage ledger (spec 0038).
Standard library only.

`run_workbench_chat` takes `{"agent_id", "messages", "model_id"?}` and, in this order:

 1. checks the request: 1 to 40 messages of role user or assistant, each 1 to 32,000 characters (200,000 in all),
    the last from the user; else 400;
 2. reads the agent (404) and picks the model: the one asked for, or the agent's primary (400 no_model_configured);
 3. builds the agent's `PolicySpec` (principal `agent:<id>`, its primary and fallback models, its ceilings), reads
    the model's prices only, and asks `PolicyGate.admit_model` BEFORE the provider or its key is read or called, with
    the prompt's estimated tokens, reserving an in-flight slot (spec 0040) that is let go once the turn ends: a
    ceiling reached is 429, an unreadable ledger 503 (budget_probe_error, fail-closed), an unpriced model for an
    agent with a dollar cap 403 (cost_unpriced), any other refusal 403;
 4. checks the model and its provider, each enabled (else 422 model_not_available or provider_disabled), and reads
    the provider's key through `secret_resolver` (503 with the secret's code, naming the provider and its secret_ref,
    never the key);
 5. sends the agent's system prompt (its role, SOUL.md, rules, skills, tools and box, cut at 16 KiB and said so) and
    the messages to the provider's chat endpoint, the key in a header only;
 6. prices the call only when the model has both prices (else cost None, never 0), records it in the ledger
    (`usage_recorded` False and one more `usage_write_gaps` when the write is lost) and answers the reply with its
    receipt: provider, model, tokens, cost, latency. A count the provider did not report is recorded as a quarter of
    the text's characters (at least 1), never 0, and `tokens_estimated` says so (spec 0040); a priced model's call is
    priced from those counts, so it still spends against a dollar cap.

Spec 0043: every turn is kept in a thread (chat_threads.py). The body may name `thread_id`, a thread of the same agent
that is not archived (else 404 thread_not_found, 409 thread_archived or 409 thread_agent_mismatch, and nothing is
called or kept); without one a new thread is made, titled from the prompt. Once the agent and thread are known, the
prompt and the reply are appended to the thread in one transaction with its counts, and the answer names `thread_id`,
`user_message_id`, `assistant_message_id`, `thread_created` and `history_recorded`. A refusal from step 2 on is kept as a
`system` receipt (`blocked`, or `error` for a provider's failure) and its refusal names the same ids. With
`usage_in_store` (serve: the ledger is the workbench's database) the reply's usage ledger row is written in that same
transaction, so the row, the prompt and the reply are kept or lost together; should that transaction fail, the usage
row is written alone through the gate (a lost bill is worse than a lost transcript) and `history_recorded` is false.
Without it the gate writes the row first and the reply names its `usage_id`.

Spec 0044: the system prompt also carries the context `context_builder.build_context` assembles for the agent and the
prompt (its verified skills' summaries, the most relevant runtime facts when `facts_factory` names the store, and the
ontology's summary), and the answer and the reply's metadata say what was injected (`context`). An `acpx_harness`
model's turn is not sent to a provider: once the gate admits it (its in-flight slot is let go at once, the worker's
pace being the queue's) and a worker that runs the harness is online (else 503 harness_unavailable, kept as a
receipt), the prompt is kept in the thread, the system prompt and the conversation are queued as a `chat` job
(harness_dispatch.py) and the turn waits up to `harness_wait` seconds. Completed, the answer is the reply the job's
completion kept (with its usage row, cost 0: a subscription) and names `harness_job_id`; failed or expired, 502
harness_failed with its receipt; still open, the answer is 202 with `status` queued, claimed or running and `job_id`,
and the reply is kept in the thread when the worker completes it.

A provider is reached through `transport`, a parameter, so tests never leave loopback. The default sends a public
provider through `safe_fetch.safe_request` (every address the name resolves to must be public, the first is pinned,
no redirect is followed) and an `ollama` or `openai_compatible` provider on loopback or a cluster Service straight
to that host, still with no redirect. Every error text is redacted (`providers.redact`) of the key and of anything
that looks like one, and names no URL or address.

Spec 0075: an `openai_compatible` provider whose base_url's host the VPS egress proxy allowlists (OmniRoute on the VPS,
egress_proxy.py) is sent through that proxy alone (`ProviderCall.proxied`), with the same timeout, size limit and no
redirect; the allowlist is read again at the call and by `egress_proxy.send`. A base_url c1 cannot reach (http to a
host neither local nor allowlisted, an address that is not public, or a proxied host once the proxy is unset) is 409
`egress_not_allowed`, and nothing is dialled.
"""

from __future__ import annotations

import contextlib
import datetime
import http.client
import json
import re
import ssl
import threading
import time
import unicodedata
from dataclasses import dataclass, field, replace
from decimal import ROUND_CEILING, Decimal, InvalidOperation
from typing import Any, Callable, Mapping
from urllib.parse import urlsplit

from . import egress_proxy
from .system1 import System1Client, system1_from_env, system1_policy_mode_from_env
from .policy_gate import (
    COST_STEP,
    PolicyDeniedError,
    PolicyError,
    PolicyGate,
    PolicySpec,
    UsageLedger,
    UsageSummary,
    estimate_tokens,
    truncate_disclosed,
    utc_now,
)
from .chat_threads import (
    ChatThreadRefused,
    append_prompt,
    append_turn,
    check_idempotency_key,
    check_parent_thread_link,
    check_participants,
    check_project_id,
    check_sender_agent_id,
    check_thread_id,
    check_thread_mode,
    find_idempotent_turn,
    resolve_thread,
)
from .context_builder import bound_connectors, build_context, context_summary
from .harness_dispatch import enqueue_job, job_finalized, online_workers, wait_for_job
from .operator_profile import check_reply, compile_profile
from .providers import redact
from .safe_fetch import USER_AGENT, FetchError, RedirectRefusedError, SsrfBlockedError, UrlRefusedError, safe_request
from .secret_resolver import SecretResolutionError, describe_provider_secret_status, resolve_provider_secret
from .workbench import (
    LOCAL_KINDS,
    SLUG,
    EgressNotAllowed,
    provider_harness,
    WorkbenchConflict,
    WorkbenchError,
    WorkbenchInvalid,
    WorkbenchStore,
    canonical_operator_id,
    check_base_url,
    check_model_id,
    is_local_host,
    looks_like_a_key,
    tokens_per_second,
)

MAX_MESSAGES = 40
MAX_CONTENT = 32_000
MAX_TOTAL = 200_000
MAX_BODY = 1024 * 1024  # 200,000 characters of up to 4 bytes, and the JSON around them
SYSTEM_PROMPT_MAX = 16 * 1024
REPLY_MAX = MAX_CONTENT  # a reply fits in the next turn's history
# Spec 0040: the output a call's reservation prices before the reply is known (Anthropic's max_tokens below).
RESERVED_REPLY_TOKENS = 1024
PROVIDER_TIMEOUT = 90.0
MAX_RESPONSE = 4 * 1024 * 1024
ANTHROPIC_MAX_TOKENS = 1024
ANTHROPIC_VERSION = "2023-06-01"
DETAIL_MAX = 240
HARNESS_WAIT = 25.0  # seconds a /chat turn waits for its harness job before it answers 202 (spec 0044)
HARNESS_PROMPT_MAX = 300_000
EGRESS_DETAIL = ("the provider's base_url is not one c1 can reach: http and the VPS go only through the VPS egress proxy"
                 " (LOOP_ENGINE_VPS_EGRESS_PROXY, with the host in LOOP_ENGINE_VPS_EGRESS_HOSTS)")
CHAT_PATHS = {"openai": "/chat/completions", "openai_compatible": "/chat/completions", "anthropic": "/v1/messages",
              "ollama": "/api/chat"}

# The gate's refusals and what each answers (spec 0038): a ceiling reached is 429, a blind ledger 503, the rest 403.
GATE_STATUS = {
    "rpm_exceeded": 429, "daily_tokens_exceeded": 429, "daily_cost_exceeded": 429, "budget_probe_error": 503,
    "model_not_allowed": 403, "rpm_denied": 403, "tokens_denied": 403, "policy_invalid": 403, "cost_unpriced": 403,
    "request_tokens_exceeded": 403, "secret_egress_blocked": 403, "system1_probe_error": 503,
}
GATE_DETAIL = {
    "rpm_exceeded": "the agent is at its requests-a-minute ceiling; try again in a minute",
    "daily_tokens_exceeded": "the agent has used its daily tokens",
    "daily_cost_exceeded": "the agent has spent its daily US dollar cap",
    "budget_probe_error": "the usage ledger cannot be read, so the call is refused",
    "model_not_allowed": "the model is not the agent's primary or fallback model",
    "rpm_denied": "the agent's requests-a-minute ceiling is 0",
    "tokens_denied": "the agent's daily token ceiling is 0",
    "policy_invalid": "the agent's policy is not well formed",
    "cost_unpriced": "the model has no price and the agent has a daily US dollar cap; price the model first",
    "request_tokens_exceeded": "the prompt exceeds the agent's per-request token cap",
    "secret_egress_blocked": "the outbound prompt matched a secret pattern and was blocked before egress",
    "system1_probe_error": "the system-1 pre-triage probe failed, so the call is refused",
}


RETRYABLE_FETCH_REASONS = frozenset({
    "timeout",
    "connect_failed",
    "dns_failed",
    "connection_reset",
    "eof",
    "protocol_error",
    "unreachable",
    "provider_unreachable",
})


def http_retryable_reason(status: int) -> str | None:
    """Canonical fallback reason for retryable upstream HTTP status codes (429 and 5xx); None for 4xx/other."""
    if status == 429:
        return "http_429"
    if 500 <= status < 600:
        return "http_5xx"
    return None


def fetch_retryable_reason(reason: str | None) -> str | None:
    """Strict allowlist of transient network FetchError reasons; unknown/security/TLS/size errors fail closed (None)."""
    if reason not in RETRYABLE_FETCH_REASONS:
        return None
    if reason == "timeout":
        return "timeout"
    return "provider_unreachable"


def transport_exception_retryable_reason(exc: BaseException) -> str | None:
    """Strict allowlist for non-FetchError transport exceptions: only transient timeout/network OS errors retry.
    PolicyDeniedError, SSRF/egress/TLS/permission, and arbitrary exceptions always fail closed (None)."""
    if isinstance(
        exc,
        (
            PolicyDeniedError,
            PolicyError,
            SsrfBlockedError,
            RedirectRefusedError,
            UrlRefusedError,
            FetchError,
            EgressNotAllowed,
            SecretResolutionError,
            ssl.SSLError,
            PermissionError,
        ),
    ):
        return None
    if isinstance(exc, TimeoutError):
        return "timeout"
    if isinstance(exc, (ConnectionError, OSError)):
        return "provider_unreachable"
    return None


class _ViaHarness(Exception):
    """Spec 0044: the turn's model is an acpx_harness provider's; what the queued turn needs (not an error)."""

    def __init__(self, provider: dict, model_id: str, system: str, truncated: bool, context: dict,
                 *, fallback_from: str | None = None, fallback_reason: str | None = None) -> None:
        super().__init__("via harness")
        self.provider, self.model_id, self.system, self.truncated, self.context = (provider, model_id, system,
                                                                                   truncated, context)
        self.fallback_from = fallback_from
        self.fallback_reason = fallback_reason


class ChatRefused(Exception):
    """A chat turn that was refused or failed: the HTTP status, a code, a sentence and what the page may show."""

    def __init__(self, status: int, code: str, detail: str, *, retryable_reason: str | None = None,
                 **extra: Any) -> None:
        super().__init__(detail)
        self.status, self.code, self.detail, self.extra = status, code, detail, extra
        self.retryable_reason = retryable_reason

    def body(self) -> dict:
        return {"error": self.detail, "refusal": {"code": self.code, "detail": self.detail, **self.extra}}


# --- the request ---------------------------------------------------------------------------------------------------------


def _bad(detail: str) -> ChatRefused:
    return ChatRefused(400, "bad_request", detail)


CHAT_BODY_FIELDS = (
    "agent_id",
    "messages",
    "model_id",
    "thread_id",
    "project_id",
    "mode",
    "parent_thread_id",
    "participants",
    "sender_agent_id",
    "idempotency_key",
)


def check_chat_request(body: Any) -> tuple[str, list[dict], str | None]:
    """(agent_id, messages, model_id or None), or ChatRefused(400) naming the field, never its value."""
    if not isinstance(body, dict):
        raise _bad("the body is a JSON object")
    if any(k not in CHAT_BODY_FIELDS for k in body):
        # A fixed sentence: a field's name is the caller's text, and could carry anything.
        raise _bad(
            "the body takes only agent_id, messages, model_id, thread_id, project_id, mode, parent_thread_id,"
            " participants, sender_agent_id and idempotency_key"
        )
    agent_id = body.get("agent_id")
    if not isinstance(agent_id, str) or not SLUG.match(agent_id):
        raise _bad("agent_id is 1 to 64 lower-case letters, digits, '_' or '-'")
    model_id = body.get("model_id")
    if model_id is not None:
        try:
            check_model_id(model_id)
        except WorkbenchInvalid as exc:
            raise _bad(str(exc)) from None
    messages = body.get("messages")
    if not isinstance(messages, list) or not 1 <= len(messages) <= MAX_MESSAGES:
        raise _bad(f"messages is a list of 1 to {MAX_MESSAGES} messages")
    out, total = [], 0
    for message in messages:
        if not isinstance(message, dict) or set(message) != {"role", "content"}:
            raise _bad('each message is {"role", "content"} and nothing else')
        role, content = message["role"], message["content"]
        if role not in ("user", "assistant"):
            raise _bad("a message's role is user or assistant")
        if not isinstance(content, str) or not 1 <= len(content) <= MAX_CONTENT or not content.strip():
            raise _bad(f"a message's content is 1 to {MAX_CONTENT} characters, not only spaces")
        if any(unicodedata.category(c) in ("Cc", "Cs") and c not in "\n\r\t" for c in content):
            raise _bad("a message's content has a control character or a lone surrogate")
        total += len(content)
        out.append({"role": role, "content": content})
    if total > MAX_TOTAL:
        raise _bad(f"the messages are at most {MAX_TOTAL} characters in all")
    if out[-1]["role"] != "user":
        raise _bad("the last message is the user's")
    return agent_id, out, model_id


def check_thread_ref(body: dict) -> str | None:
    """Spec 0043: the thread a turn appends to, or None for a new one; ChatRefused(400) when it is not a thread id."""
    if body.get("thread_id") is None:
        return None
    try:
        return check_thread_id(body["thread_id"])
    except WorkbenchInvalid as exc:
        raise _bad(str(exc)) from None


def check_turn_room_options(body: dict) -> dict[str, Any]:
    """Spec 0083: optional room/project/idempotency fields on POST /workbench/chat."""
    try:
        return {
            "project_id": None if body.get("project_id") is None else check_project_id(body["project_id"]),
            "mode": None if body.get("mode") is None else check_thread_mode(body["mode"]),
            "parent_thread_id": check_parent_thread_link(body.get("parent_thread_id")),
            "participants": None if body.get("participants") is None else check_participants(body["participants"]),
            "sender_agent_id": check_sender_agent_id(body.get("sender_agent_id")),
            "idempotency_key": check_idempotency_key(body.get("idempotency_key")),
        }
    except WorkbenchInvalid as exc:
        raise _bad(str(exc)) from None


# --- the agent's policy and prompt ---------------------------------------------------------------------------------------


def agent_policy(agent: Mapping[str, Any]) -> PolicySpec:
    """The agent's PolicySpec: its own principal, only its primary and fallback models, its ceilings, no tool."""
    limit = agent.get("daily_cost_usd_limit")
    return PolicySpec(
        principal=f"agent:{agent['agent_id']}",
        allowed_models=frozenset(m for m in (agent.get("primary_model"), agent.get("fallback_model")) if m),
        rpm_limit=agent["rpm_limit"],
        daily_tokens_limit=agent["daily_tokens_limit"],
        daily_cost_usd_limit=None if limit is None else Decimal(str(limit)),
        max_delegation_depth=agent.get("max_delegation_depth", 0),
        max_request_tokens=agent.get("max_request_tokens"),
    )


def system_prompt(agent: Mapping[str, Any], max_chars: int = SYSTEM_PROMPT_MAX) -> tuple[str, bool]:
    """The agent's system prompt, cut at `max_chars` characters, and whether it was cut.
    Always preserves the chat guardrail footer by trimming SOUL.md first when over budget."""
    head = [f"You are {agent['display_name']} ({agent['handle']}), a Central Hub workbench agent."]
    if agent.get("role"):
        head.append(f"Role: {agent['role']}")
    tail: list[str] = []
    if agent.get("rules"):
        tail += ["", "## RULES.md (hard constraints)"] + [f"- {r}" for r in agent["rules"]]
    tail += ["", "## Context"]
    tail.append("Skills: " + (", ".join(agent["skills"]) if agent["skills"] else "none"))
    tail.append("Tools and MCP granted: " + (", ".join(agent["tools"]) if agent["tools"] else "none"))
    tail.append(f"Box: {agent.get('box_runtime')} on {agent.get('box_target')}"
                + (", GUI/VNC on" if agent.get("box_gui_vnc") else ""))
    tail += ["", "This is a chat turn in the Central Hub's /chat workspace. You cannot call tools, reach systems or "
             "run anything from here: say what you would do, and never claim to have done it."]
    soul = agent.get("soul_md", "").strip()
    lines = (head + ["", "## SOUL.md", soul] + tail) if soul else (head + tail)
    joined = "\n".join(lines)
    if len(joined) <= max_chars:
        return joined, False
    if soul:
        fixed = "\n".join(head + ["", "## SOUL.md", ""] + tail)
        soul_budget = max(0, max_chars - len(fixed))
        if soul_budget >= 64:
            cut_soul = truncate_disclosed(soul, soul_budget)
            rebuilt = "\n".join(head + ["", "## SOUL.md", cut_soul.text] + tail)
            if len(rebuilt) <= max_chars:
                return rebuilt, True
    cut = truncate_disclosed(joined, max_chars)
    return cut.text, cut.truncated

# --- the provider --------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class ProviderCall:
    """One POST to a provider. `local` is True for a LOCAL_KINDS provider on loopback or a cluster Service; `proxied`
    (spec 0075) for an openai_compatible provider on a host the VPS egress proxy allowlists."""

    url: str
    body: bytes
    headers: dict = field(default_factory=dict)
    local: bool = False
    timeout: float = PROVIDER_TIMEOUT
    proxied: bool = False

    def __repr__(self) -> str:  # the headers hold the key
        return f"ProviderCall(local={self.local}, proxied={self.proxied}, bytes={len(self.body)})"


@dataclass(frozen=True)
class ProviderAnswer:
    status: int
    body: bytes


Transport = Callable[[ProviderCall], ProviderAnswer]


def default_transport(call: ProviderCall) -> ProviderAnswer:
    """A public provider through safe_request (pinned, public addresses only, no redirect); a local one straight to its
    loopback or cluster host, no redirect; a proxied one through the VPS egress proxy only (spec 0075), its allowlist
    read again here. FetchError, with its reason code, when it is refused or fails."""
    if call.proxied:
        proxy = egress_proxy.proxy_for(call.url)
        if proxy is None:
            raise FetchError("the VPS egress proxy is not set or does not allow the host", "egress_not_allowed")
        try:
            status, data = egress_proxy.send(
                proxy, call.url, "POST", {"User-Agent": USER_AGENT, "Accept": "application/json", **call.headers},
                call.body, timeout=call.timeout, max_bytes=MAX_RESPONSE)
        except egress_proxy.ProxyRefused:
            raise FetchError("the target is not on the egress proxy's allowlist", "egress_not_allowed") from None
        return ProviderAnswer(status, data)
    if not call.local:
        page = safe_request(call.url, method="POST", body=call.body, headers=call.headers, timeout=call.timeout,
                            max_bytes=MAX_RESPONSE)
        return ProviderAnswer(page.status, page.body)
    split = urlsplit(call.url)
    if not is_local_host(split.hostname) or split.scheme not in ("http", "https"):
        raise FetchError("the local transport asks only loopback or a cluster Service", "url_refused")
    if split.scheme == "https":
        conn: http.client.HTTPConnection = http.client.HTTPSConnection(
            split.hostname, split.port or 443, timeout=call.timeout, context=ssl.create_default_context())
    else:
        conn = http.client.HTTPConnection(split.hostname, split.port or 80, timeout=call.timeout)
    try:
        conn.request("POST", split.path or "/", body=call.body,
                     headers={"User-Agent": USER_AGENT, "Accept": "application/json", **call.headers,
                              "Connection": "close"})
        resp = conn.getresponse()
        if 300 <= resp.status < 400:
            raise RedirectRefusedError(resp.status, None)
        data = resp.read(MAX_RESPONSE + 1)
        if len(data) > MAX_RESPONSE:
            raise FetchError("the answer is too large", "response_too_large")
        return ProviderAnswer(resp.status, data)
    except FetchError:
        raise
    except TimeoutError:
        raise FetchError("the call ran past its timeout", "timeout") from None
    except ssl.SSLError:
        raise FetchError("TLS failed", "tls_failed") from None
    except OSError:
        raise FetchError("cannot connect", "connect_failed") from None
    except http.client.HTTPException:
        raise FetchError("the exchange failed", "protocol_error") from None
    finally:
        conn.close()


def provider_call(provider: Mapping[str, Any], key: str | None, model_id: str, system: str,
                  messages: list[dict], tools: list[dict] | None = None) -> ProviderCall:
    """The kind's chat request: the URL under base_url (checked again), the JSON body and the headers; with `tools`
    (spec 0056, worker_tools.py) the kind's own tool definitions in its body."""
    kind = provider["kind"]
    base = check_base_url(kind, provider["base_url"])
    url = base + CHAT_PATHS[kind]
    headers = {"Content-Type": "application/json"}
    if kind == "anthropic":
        payload: dict = {"model": model_id, "max_tokens": ANTHROPIC_MAX_TOKENS, "system": system, "messages": messages}
        headers["anthropic-version"] = ANTHROPIC_VERSION
        if key:
            headers["x-api-key"] = key
    else:
        payload = {"model": model_id, "messages": [{"role": "system", "content": system}, *messages]}
        if kind == "ollama":
            payload["stream"] = False
        if key:
            headers["Authorization"] = f"Bearer {key}"
    if tools:
        payload["tools"] = tools
    local = kind in LOCAL_KINDS and is_local_host(urlsplit(url).hostname)
    proxied = kind == "openai_compatible" and not local and egress_proxy.proxy_for(url) is not None
    return ProviderCall(url, json.dumps(payload, ensure_ascii=False).encode("utf-8"), headers, local, proxied=proxied)


def _count(value: Any) -> int | None:
    return value if type(value) is int and 0 <= value <= 2**31 - 1 else None


@dataclass(frozen=True)
class ProviderReply:
    text: str
    finish_reason: str | None
    tokens_in: int | None
    tokens_out: int | None


def parse_reply(kind: str, raw: bytes) -> ProviderReply:
    """The reply's text, finish reason and token counts (None when not reported); ValueError when it is not one."""
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("not an object")
    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    if kind == "anthropic":
        blocks = data.get("content")
        if not isinstance(blocks, list):
            raise ValueError("no content")
        texts = [b["text"] for b in blocks if isinstance(b, dict) and b.get("type") == "text" and isinstance(b.get("text"), str)]
        if not texts:
            raise ValueError("no text block")
        return ProviderReply("".join(texts), _reason(data.get("stop_reason")), _count(usage.get("input_tokens")),
                             _count(usage.get("output_tokens")))
    if kind == "ollama":
        message = data.get("message")
        if not isinstance(message, dict) or not isinstance(message.get("content"), str):
            raise ValueError("no message")
        return ProviderReply(message["content"], _reason(data.get("done_reason")), _count(data.get("prompt_eval_count")),
                             _count(data.get("eval_count")))
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("no choice")
    message = choices[0].get("message")
    if not isinstance(message, dict) or not isinstance(message.get("content"), str):
        raise ValueError("no message content")
    return ProviderReply(message["content"], _reason(choices[0].get("finish_reason")), _count(usage.get("prompt_tokens")),
                         _count(usage.get("completion_tokens")))


def _reason(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    clean = "".join(c for c in value if c.isalnum() or c in "_-.")[:64]
    return clean or None


_URL = re.compile(r"[A-Za-z][A-Za-z0-9+.-]*://\S+")
_PATH = re.compile(r"(?<![\w./])(?:~|\.{1,2})?/[^\s\"'<>]+|\b[A-Za-z]:\\[^\s\"'<>]+")
_ADDRESS = re.compile(r"\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b|\[?\b(?:[0-9A-Fa-f]{0,4}:){2,7}[0-9A-Fa-f]{0,4}\b\]?")


def _detail(text: str, key: str | None) -> str:
    """Error text as the page may show it: redacted of the key and of every word that looks like one, with no URL,
    address or file path, one line, short."""
    text = _PATH.sub("[path]", _ADDRESS.sub("[address]", _URL.sub("[url]", redact(text, [key] if key else []))))
    words = ["[redacted]" if looks_like_a_key(w) else w for w in text.split()]
    out = " ".join(words)
    return out if len(out) <= DETAIL_MAX else out[: DETAIL_MAX - 1] + "…"


def _provider_message(raw: bytes) -> str:
    """A provider's own error sentence, when its answer has one (error.message, error, or message)."""
    try:
        data = json.loads(raw[:65_536].decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return ""
    if not isinstance(data, dict):
        return ""
    error = data.get("error")
    if isinstance(error, dict) and isinstance(error.get("message"), str):
        return error["message"]
    if isinstance(error, str):
        return error
    return data["message"] if isinstance(data.get("message"), str) else ""


# --- the turn ------------------------------------------------------------------------------------------------------------


def is_subscription(store: WorkbenchStore, model: Mapping[str, Any] | None) -> bool:
    """Spec 0044: whether the model is an acpx_harness provider's, whose calls cost 0 (a subscription), never unpriced."""
    if model is None:
        return False
    provider = store.get_provider(model["provider_id"])
    return provider is not None and provider["kind"] == "acpx_harness"


def price(model: Mapping[str, Any], tokens_in: int | None, tokens_out: int | None) -> Decimal | None:
    """The call's cost in US dollars: only when the model has both prices and the provider reported both counts;
    rounded up to the micro-dollar, never under-counted. None otherwise, never 0 for unknown."""
    p_in, p_out = model.get("input_cost_per_mtok"), model.get("output_cost_per_mtok")
    if p_in is None or p_out is None or tokens_in is None or tokens_out is None:
        return None
    try:
        cost = (Decimal(tokens_in) * Decimal(str(p_in)) + Decimal(tokens_out) * Decimal(str(p_out))) / Decimal(1_000_000)
    except InvalidOperation:
        return None
    return cost.quantize(COST_STEP, rounding=ROUND_CEILING)


_IDEM_LOCK = threading.Lock()
_IN_FLIGHT_IDEMPOTENCY: dict[tuple[str, str], threading.Event] = {}


def _injected_count(profile: dict) -> int:
    return (sum(bool(p["id"]) for p in profile["priorities"]) + len(profile["soft"])
            + sum(r["injected"] for r in profile["hard"]) - len(profile["omitted"]))


def _profile_context(answer: dict, profile: dict | None) -> None:
    if profile:
        context = answer["context"]
        context["operator_profile"] = {"bytes": profile["bytes"], "hard": len(profile["hard"]),
                                       "soft": len(profile["soft"])}
        if "reply" in answer:
            context["stop_gate"] = check_reply(profile, answer["reply"])


def _run_workbench_chat_once(
    store: WorkbenchStore,
    thread: dict | None,
    agent: Mapping[str, Any],
    agent_id: str,
    messages: list[dict],
    asked: str | None,
    room_opts: dict[str, Any],
    gate: PolicyGate,
    transport: Transport,
    environ: Mapping[str, str] | None,
    secrets_dir: str | None,
    timer: Callable[[], float],
    usage_in_store: bool,
    facts_factory: Callable[[], Any] | None,
    harness_wait: float,
    sleep: Callable[[float], None],
    actor: str | None,
    policy: PolicySpec | None,
) -> dict:
    prompt = messages[-1]["content"]
    profile = store.active_rules(canonical_operator_id(actor), profile=True) if actor else None
    if profile and not (profile["hard"] or profile["soft"] or any(p["id"] for p in profile["priorities"])):
        profile = None
    try:
        answer, usage, reservation = _admitted(agent, agent_id, asked, messages, store, gate, transport, environ,
                                               secrets_dir, timer, facts_factory, policy_override=policy, profile=profile)
    except _ViaHarness as via:
        answer = _harness_turn(store, via, thread, agent, messages, harness_wait, sleep, actor, room_opts)
        _profile_context(answer, profile)
        return answer
    except ChatRefused as exc:
        exc.extra.update(_keep_refusal(store, thread, agent, prompt, exc, actor, room_opts))
        raise
    try:
        _profile_context(answer, profile)
        kept = _keep_turn(store, gate, thread, agent, prompt, answer, usage, usage_in_store, actor, room_opts)
    finally:
        gate.release(reservation)
    _record_speed(store, answer)
    out = {**answer, **kept}
    if room_opts["idempotency_key"] is not None:
        out["idempotency_key"] = room_opts["idempotency_key"]
    if room_opts["sender_agent_id"] is not None:
        out["sender_agent_id"] = room_opts["sender_agent_id"]
    return out


def run_workbench_chat(
    body: Any,
    store: WorkbenchStore,
    gate: PolicyGate,
    transport: Transport = default_transport,
    *,
    environ: Mapping[str, str] | None = None,
    secrets_dir: str | None = None,
    timer: Callable[[], float] = time.monotonic,
    usage_in_store: bool = False,
    facts_factory: Callable[[], Any] | None = None,
    harness_wait: float = HARNESS_WAIT,
    sleep: Callable[[float], None] = time.sleep,
    actor: str | None = None,
    policy: PolicySpec | None = None,
) -> dict:
    """One chat turn, in the order the module names, kept in its thread; ChatRefused for every refusal or failure.
    Spec 0078: `actor`, who sent it, is kept on the user message's metadata."""
    agent_id, messages, asked = check_chat_request(body)
    thread_id = check_thread_ref(body)
    room_opts = check_turn_room_options(body)
    agent = store.get_agent(agent_id)
    if agent is None:
        raise ChatRefused(404, "agent_not_found", "no such agent")
    try:
        thread = resolve_thread(store, thread_id, agent_id)
    except ChatThreadRefused as exc:
        raise ChatRefused(exc.status, exc.code, exc.detail, agent_id=agent_id) from None
    idem_key = room_opts["idempotency_key"]
    if thread is None or idem_key is None:
        return _run_workbench_chat_once(
            store, thread, agent, agent_id, messages, asked, room_opts, gate, transport,
            environ, secrets_dir, timer, usage_in_store, facts_factory, harness_wait, sleep, actor, policy,
        )

    slot_key = (thread["thread_id"], idem_key)
    wait_timeout = max(float(harness_wait), 30.0)
    while True:
        with _IDEM_LOCK:
            in_flight = _IN_FLIGHT_IDEMPOTENCY.get(slot_key)
            if in_flight is None:
                my_event = threading.Event()
                _IN_FLIGHT_IDEMPOTENCY[slot_key] = my_event
                break
        if not in_flight.wait(timeout=wait_timeout):
            raise ChatRefused(409, "bad_request", "concurrent idempotent turn is still in progress")
        existing = find_idempotent_turn(store, thread["thread_id"], idem_key)
        if existing is not None:
            return _replay_idempotent_turn(store, agent, thread, existing, idem_key)

    try:
        existing = find_idempotent_turn(store, thread["thread_id"], idem_key)
        if existing is not None:
            return _replay_idempotent_turn(store, agent, thread, existing, idem_key)
        return _run_workbench_chat_once(
            store, thread, agent, agent_id, messages, asked, room_opts, gate, transport,
            environ, secrets_dir, timer, usage_in_store, facts_factory, harness_wait, sleep, actor, policy,
        )
    finally:
        with _IDEM_LOCK:
            if _IN_FLIGHT_IDEMPOTENCY.get(slot_key) is my_event:
                del _IN_FLIGHT_IDEMPOTENCY[slot_key]
        my_event.set()


def _replay_idempotent_turn(store: WorkbenchStore, agent: Mapping[str, Any], thread: dict, existing: dict,
                            idempotency_key: str) -> dict:
    """Return the previously recorded receipt for `(thread_id, idempotency_key)` without calling any provider."""
    user_msg = existing["user_message"]
    reply_msg = existing["reply_message"]
    if reply_msg is None:
        rows = store._rows(
            "SELECT job_id, harness, status, context_json FROM harness_jobs WHERE thread_id = ? ORDER BY created_at DESC LIMIT 1",
            (thread["thread_id"],),
        )
        if rows:
            j = rows[0]
            ctx = json.loads(j["context_json"]) if isinstance(j["context_json"], str) else dict(j["context_json"])
            chat_ctx = ctx.get("chat") if isinstance(ctx.get("chat"), dict) else {}
            return {
                "status": j["status"] if j["status"] in _PENDING else "queued",
                "job_id": j["job_id"],
                "harness": j["harness"],
                "agent_id": agent["agent_id"],
                "agent_name": agent["display_name"],
                "model_id": chat_ctx.get("model_id") or agent.get("primary_model") or j["harness"],
                "provider_id": chat_ctx.get("provider_id") or "acpx",
                "provider_name": chat_ctx.get("provider_name") or j["harness"],
                "provider_kind": "acpx_harness",
                "thread_id": thread["thread_id"],
                "user_message_id": user_msg["message_id"],
                "thread_created": False,
                "history_recorded": True,
                "idempotency_key": idempotency_key,
                "idempotent_replay": True,
            }
        raise ChatRefused(409, "bad_request", "idempotent turn is still pending without a completed reply")
    meta = reply_msg["metadata"]
    if reply_msg["role"] == "system":
        raise ChatRefused(
            int(meta.get("http_status") or 403),
            str(meta.get("code") or "policy_invalid"),
            reply_msg["content"],
            agent_id=agent["agent_id"],
            thread_id=thread["thread_id"],
            user_message_id=user_msg["message_id"],
            assistant_message_id=reply_msg["message_id"],
            thread_created=False,
            history_recorded=True,
        )
    ans_agent_id = (
        reply_msg["sender_agent_id"]
        if isinstance(reply_msg.get("sender_agent_id"), str) and SLUG.match(reply_msg["sender_agent_id"])
        else agent["agent_id"]
    )
    ans_agent = store.get_agent(ans_agent_id) or agent
    model_id = reply_msg["model_id"] or ans_agent.get("primary_model") or "unknown"
    provider_id = reply_msg["provider_id"]
    provider = store.get_provider(provider_id) if isinstance(provider_id, str) else None
    if provider is None and isinstance(model_id, str):
        model_row = store.get_model(model_id)
        if model_row is not None:
            provider_id = model_row["provider_id"]
            provider = store.get_provider(provider_id)
    provider_id = provider_id or (provider["provider_id"] if provider else "openai")
    provider_name = meta.get("provider_name") or (provider["display_name"] if provider else provider_id)
    provider_kind = meta.get("provider_kind") or (provider["kind"] if provider else "openai_compatible")
    out: dict[str, Any] = {
        "agent_id": ans_agent_id,
        "agent_name": ans_agent["display_name"],
        "provider_id": provider_id,
        "provider_name": provider_name,
        "provider_kind": provider_kind,
        "model_id": model_id,
        "reply": reply_msg["content"],
        "reply_truncated": bool(meta.get("reply_truncated")),
        "finish_reason": meta.get("finish_reason"),
        "tokens_in": reply_msg["tokens_in"],
        "tokens_out": reply_msg["tokens_out"],
        "cost_usd": reply_msg["cost_usd"],
        "latency_ms": int(meta.get("latency_ms") or 0),
        "usage_recorded": reply_msg["usage_id"] is not None,
        "usage_id": reply_msg["usage_id"],
        "truncated": bool(meta.get("truncated")),
        "thread_id": thread["thread_id"],
        "user_message_id": user_msg["message_id"],
        "assistant_message_id": reply_msg["message_id"],
        "thread_created": False,
        "history_recorded": True,
        "idempotency_key": idempotency_key,
        "idempotent_replay": True,
    }
    if isinstance(meta.get("tokens_estimated"), bool):
        out["tokens_estimated"] = meta["tokens_estimated"]
    if "tokens_per_sec" in meta:
        out["tokens_per_sec"] = meta["tokens_per_sec"]
    if isinstance(meta.get("context"), dict):
        out["context"] = meta["context"]
    if provider_kind == "acpx_harness" and meta.get("harness") and meta.get("harness_job_id") and meta.get("worker_id"):
        out.update({
            "status": "completed",
            "harness": meta["harness"],
            "harness_job_id": meta["harness_job_id"],
            "worker_id": meta["worker_id"],
        })
    if user_msg.get("sender_agent_id") is not None:
        out["sender_agent_id"] = user_msg["sender_agent_id"]
    return out


def _record_speed(store: WorkbenchStore, answer: dict) -> None:
    """Spec 0047: the call's measured speed on its model and provider; a store that cannot keep it changes no answer."""
    with contextlib.suppress(WorkbenchError, WorkbenchInvalid, WorkbenchConflict):
        store.record_call_speed(answer["model_id"], answer.get("latency_ms"), answer.get("tokens_per_sec"))


def _combined_fallback_refusal(
    primary_exc: ChatRefused,
    fallback_exc: ChatRefused,
    primary_id: str,
    fallback_id: str,
    retry_reason: str,
) -> ChatRefused:
    """Combine a retryable primary failure and a subsequent fallback failure using structured safe codes only
    (never interpolating raw upstream/transport exception text)."""
    detail = f"primary model {primary_id} failed ({primary_exc.code}); fallback model {fallback_id} failed ({fallback_exc.code})"
    extra = {
        **primary_exc.extra,
        "primary_model": primary_id,
        "primary_error_code": primary_exc.code,
        "primary_reason": retry_reason,
        "fallback_model": fallback_id,
        "fallback_error_code": fallback_exc.code,
        "fallback_status": fallback_exc.status,
    }
    return ChatRefused(primary_exc.status, primary_exc.code, detail, **extra)


def _try_model_turn(
    agent: Mapping[str, Any],
    agent_id: str,
    model_id: str,
    policy: PolicySpec,
    system: str,
    truncated: bool,
    messages: list[dict],
    prompt_tokens: int,
    store: WorkbenchStore,
    gate: PolicyGate,
    transport: Transport,
    environ: Mapping[str, str] | None,
    secrets_dir: str | None,
    timer: Callable[[], float],
    bundle_meta: dict,
) -> tuple[dict, tuple, Any]:
    """Run egress check, PolicyGate admission + reservation, and provider execution for one model.
    Releases the reservation cleanly on any exception before propagating."""
    named = {"agent_id": agent_id, "model_id": model_id}
    egress = gate.admit_egress_text((system, *(m["content"] for m in messages)))
    if not egress.allowed:
        rule = egress.snapshot.get("rule", "secret")
        raise ChatRefused(
            GATE_STATUS.get(egress.reason, 403),
            egress.reason,
            f"{GATE_DETAIL.get(egress.reason, 'the policy gate refused the call')} ({rule})",
            **named,
            rule=rule,
        )
    model = store.get_model(model_id)
    subscription = is_subscription(store, model)
    priced = subscription or model is None or (model.get("input_cost_per_mtok") is not None
                                               and model.get("output_cost_per_mtok") is not None)
    estimated = Decimal(0) if subscription else None if model is None else price(model, prompt_tokens,
                                                                                 RESERVED_REPLY_TOKENS)
    decision = gate.admit_model(policy, model_id, prompt_tokens, priced=priced, reserve=True, estimated_cost=estimated)
    if not decision.allowed:
        raise ChatRefused(GATE_STATUS.get(decision.reason, 403), decision.reason,
                          GATE_DETAIL.get(decision.reason, "the policy gate refused the call"), **named,
                          policy=_snapshot(decision.snapshot))
    try:
        answer, usage = _turn(agent, agent_id, model, model_id, named, policy, system, truncated, messages,
                              prompt_tokens, store, transport, environ, secrets_dir, timer, bundle_meta)
    except BaseException:
        gate.release(decision.reservation)
        raise
    answer["context"] = context_summary(bundle_meta)
    return answer, usage, decision.reservation


def _admitted(agent: Mapping[str, Any], agent_id: str, asked: str | None, messages: list[dict], store: WorkbenchStore,
              gate: PolicyGate, transport: Transport, environ: Mapping[str, str] | None, secrets_dir: str | None,
              timer: Callable[[], float], facts_factory: Callable[[], Any] | None = None,
              *, policy_override: PolicySpec | None = None, profile: dict | None = None) -> tuple[dict, tuple, Any]:
    """Steps 2 to 6 but the ledger: the answer, its usage row's values and the gate's reservation, which the caller lets
    go once the row is written. The reservation is let go here when the turn is refused, and when falling back from a
    retryable primary failure to the agent's configured `fallback_model`."""
    model_id = asked or agent.get("primary_model")
    if not model_id:
        raise ChatRefused(400, "no_model_configured", "the agent has no primary model; set one on /agents")
    named = {"agent_id": agent_id, "model_id": model_id}

    try:
        policy = policy_override if policy_override is not None else agent_policy(agent)
    except (PolicyError, KeyError, InvalidOperation, TypeError):
        raise ChatRefused(403, "policy_invalid", GATE_DETAIL["policy_invalid"], **named) from None
    reserve = (len(profile["slice"]) + 2) if profile else 0
    system, truncated = system_prompt(agent, max_chars=max(2048, SYSTEM_PROMPT_MAX - reserve))
    # Spec 0044; spec 0046: and the connectors bound to the agent.
    bundle = build_context(agent, messages[-1]["content"], facts_factory, connectors=bound_connectors(store, agent))
    if profile:
        system = f"{profile['slice']}\n\n{system}\n\n{bundle.text}"
    else:
        system = f"{system}\n\n{bundle.text}"
    prompt_tokens = estimate_tokens(system, *(m["content"] for m in messages))
    try:
        return _try_model_turn(agent, agent_id, model_id, policy, system, truncated, messages,
                               prompt_tokens, store, gate, transport, environ, secrets_dir, timer, bundle.meta)
    except ChatRefused as primary_exc:
        retry_reason = primary_exc.retryable_reason
        fallback_id = agent.get("fallback_model")
        if not retry_reason or not fallback_id or fallback_id == model_id:
            raise
        try:
            answer, usage, reservation = _try_model_turn(
                agent, agent_id, fallback_id, policy, system, truncated, messages,
                prompt_tokens, store, gate, transport, environ, secrets_dir, timer, bundle.meta,
            )
        except _ViaHarness as via:
            via.fallback_from = model_id
            via.fallback_reason = retry_reason
            raise
        except ChatRefused as fallback_exc:
            raise _combined_fallback_refusal(primary_exc, fallback_exc, model_id, fallback_id, retry_reason) from None
        answer["fallback_used"] = True
        answer["fallback_from"] = model_id
        answer["fallback_reason"] = retry_reason
        answer["model"] = fallback_id
        return answer, usage, reservation


def _turn(agent: Mapping[str, Any], agent_id: str, model: Mapping[str, Any] | None, model_id: str, named: dict,
          policy: PolicySpec, system: str, truncated: bool, messages: list[dict], prompt_tokens: int,
          store: WorkbenchStore, transport: Transport, environ: Mapping[str, str] | None,
          secrets_dir: str | None, timer: Callable[[], float], context: dict | None = None) -> tuple[dict, tuple]:
    """Steps 4 to 6, once the gate has admitted the call and holds its slot: the answer and the usage row's values
    (principal, model, tokens_in, tokens_out, cost), which `_keep_turn` writes."""
    if model is None or not model["enabled"]:
        raise ChatRefused(422, "model_not_available", "the model is not in the workbench or is switched off",
                          retryable_reason="model_not_available", **named)
    provider = store.get_provider(model["provider_id"])
    if provider is None or not provider["enabled"]:
        raise ChatRefused(422, "provider_disabled", "the model's provider is missing or switched off",
                          retryable_reason="provider_disabled", **named, provider_id=model["provider_id"])
    where = {"provider_id": provider["provider_id"], "provider_name": provider["display_name"]}
    if provider["kind"] == "acpx_harness":
        raise _ViaHarness(provider, model_id, system, truncated, context or {})
    try:
        key = resolve_provider_secret(provider["kind"], provider["base_url"], provider["secret_ref"],
                                      environ=environ, secrets_dir=secrets_dir)
    except SecretResolutionError as exc:
        raise ChatRefused(503, exc.code, exc.detail, **named, **where, secret_ref=provider["secret_ref"]) from None

    try:
        call = provider_call(provider, key, model_id, system, messages)
    except EgressNotAllowed:
        raise ChatRefused(409, "egress_not_allowed", EGRESS_DETAIL, **named, **where) from None
    except WorkbenchInvalid:
        raise ChatRefused(502, "provider_error", "the provider's base_url is not one the workbench allows",
                          **named, **where) from None
    started = timer()
    try:
        answer = transport(call)
    except FetchError as exc:
        if exc.reason == "egress_not_allowed":
            raise ChatRefused(409, "egress_not_allowed", EGRESS_DETAIL, **named, **where) from None
        raise ChatRefused(502, "provider_error", f"the provider could not be reached ({exc.reason})",
                          retryable_reason=fetch_retryable_reason(exc.reason), **named, **where) from None
    except Exception as exc:  # noqa: BLE001 - a transport that fails in any other way is a failed call, never a 500
        raise ChatRefused(502, "provider_error", "the provider could not be reached",
                          retryable_reason=transport_exception_retryable_reason(exc), **named, **where) from None
    latency = max(0, min(2**31 - 1, int(round((timer() - started) * 1000))))
    if not 200 <= answer.status < 300:
        said = _provider_message(answer.body)
        raise ChatRefused(502, "provider_error",
                          _detail(f"the provider answered HTTP {answer.status}" + (f": {said}" if said else ""), key),
                          retryable_reason=http_retryable_reason(answer.status), **named, **where)
    try:
        reply = parse_reply(provider["kind"], answer.body)
    except (ValueError, UnicodeDecodeError, KeyError, TypeError, RecursionError):
        raise ChatRefused(502, "provider_error", f"the provider's answer is not a {provider['kind']} chat reply",
                          **named, **where) from None

    tokens_in = reply.tokens_in if reply.tokens_in is not None else prompt_tokens
    tokens_out = reply.tokens_out if reply.tokens_out is not None else estimate_tokens(reply.text)
    # Spec 0040: a priced model's call is priced from the counts recorded, estimated or not, so a provider that reports
    # no counts still spends against the agent's dollar cap.
    cost = price(model, tokens_in, tokens_out)
    text = reply.text.replace(key, "[redacted]") if key else reply.text
    return {
        "agent_id": agent_id, "agent_name": agent["display_name"], "provider_id": provider["provider_id"],
        "provider_name": provider["display_name"], "provider_kind": provider["kind"], "model_id": model_id,
        "reply": text[:REPLY_MAX], "reply_truncated": len(text) > REPLY_MAX, "finish_reason": reply.finish_reason,
        "tokens_in": tokens_in, "tokens_out": tokens_out,
        "tokens_estimated": reply.tokens_in is None or reply.tokens_out is None,
        "cost_usd": None if cost is None else str(cost), "latency_ms": latency,
        "tokens_per_sec": tokens_per_second(tokens_out, latency), "truncated": truncated,
    }, (policy.principal, model_id, tokens_in, tokens_out, cost)


_KEPT_FAILURES = (WorkbenchError, WorkbenchInvalid, WorkbenchConflict, PolicyError)
_PENDING = ("queued", "claimed", "running")


def harness_prompt(system: str, messages: list[dict]) -> str:
    """What a harness is sent for a chat turn: the system prompt, then the conversation, the last prompt last; cut
    from the oldest turns first so the system prompt and the prompt always fit."""
    turns = [f"{'User' if m['role'] == 'user' else 'Assistant'}: {m['content']}" for m in messages]
    head = f"{system}\n\n## Conversation (answer the last user message)\n\n"
    while len(turns) > 1 and len(head) + sum(len(t) + 2 for t in turns) > HARNESS_PROMPT_MAX:
        turns.pop(0)
    return (head + "\n\n".join(turns))[:HARNESS_PROMPT_MAX]


def _harness_turn(store: WorkbenchStore, via: _ViaHarness, thread: dict | None, agent: Mapping[str, Any],
                  messages: list[dict], wait: float, sleep: Callable[[float], None], actor: str | None = None,
                  room_opts: Mapping[str, Any] | None = None) -> dict:
    """Spec 0044: the turn queued for its harness, kept and waited for as the module says."""
    opts = dict(room_opts or {})
    provider, model_id = via.provider, via.model_id
    harness = provider_harness(provider)
    prompt = messages[-1]["content"]
    named = {"agent_id": agent["agent_id"], "model_id": model_id, "provider_id": provider["provider_id"],
             "provider_name": provider["display_name"]}
    if harness is None or not online_workers(store, harness):
        refused = ChatRefused(503, "harness_unavailable",
                              f"no online worker runs {harness or 'the harness'}; start one (see /connect)", **named,
                              harness=harness)
        refused.extra.update(_keep_refusal(store, thread, agent, prompt, refused, actor, opts))
        raise refused
    try:
        kept = append_prompt(store, thread=thread, agent=dict(agent), prompt=prompt, actor=actor, **opts)
    except _KEPT_FAILURES:
        raise ChatRefused(503, "harness_unavailable", "the turn could not be kept, so it was not queued", **named,
                          harness=harness) from None
    principal = f"agent:{agent['agent_id']}"
    context = {**via.context, "model_hint": model_id,
               "chat": {"user_message_id": kept["user_message_id"], "provider_id": provider["provider_id"],
                        "provider_name": provider["display_name"], "model_id": model_id, "principal": principal,
                        "system_truncated": via.truncated}}
    job = enqueue_job(store, job_kind="chat", harness=harness, agent_id=agent["agent_id"],
                      prompt_text=harness_prompt(via.system, messages), context=context, thread_id=kept["thread_id"])
    job = wait_for_job(store, job["job_id"], wait, sleep=sleep)
    ids = {"thread_id": kept["thread_id"], "user_message_id": kept["user_message_id"],
           "thread_created": kept["thread_created"], "history_recorded": True}
    common = {**named, "agent_name": agent["display_name"], "provider_kind": "acpx_harness", "harness": harness,
              "context": context_summary(via.context)}
    if via.fallback_from:
        common.update({
            "fallback_used": True,
            "fallback_from": via.fallback_from,
            "fallback_reason": via.fallback_reason,
            "model": model_id,
        })
    if job["status"] in _PENDING:
        return {**common, **ids, "status": job["status"], "job_id": job["job_id"], "assistant_message_id": None,
                "usage_recorded": False, "usage_id": None}
    done = job_finalized(store, job["job_id"])
    if job["status"] != "completed":
        raise ChatRefused(502, "harness_failed", _detail(f"the {harness} harness job ended {job['status']}"
                                                          + (f": {job['error_text']}" if job["error_text"] else ""), None),
                          **named, harness=harness, harness_job_id=job["job_id"], **ids,
                          assistant_message_id=done.get("assistant_message_id"))
    text = job["result_text"] or ""
    speed = tokens_per_second(job["tokens_out"], job["duration_ms"])
    with contextlib.suppress(WorkbenchError, WorkbenchInvalid, WorkbenchConflict):
        store.record_call_speed(model_id, job["duration_ms"], speed)
    return {
        **common, **ids, "status": "completed", "tokens_per_sec": speed, "harness_job_id": job["job_id"], "worker_id": job["claimed_by"],
        "reply": text[:REPLY_MAX], "reply_truncated": len(text) > REPLY_MAX, "finish_reason": "stop",
        "tokens_in": job["tokens_in"], "tokens_out": job["tokens_out"],
        "tokens_estimated": _estimated(store, job["job_id"]),
        "cost_usd": "0.000000", "latency_ms": job["duration_ms"], "truncated": via.truncated,
        "assistant_message_id": done.get("assistant_message_id"), "usage_id": done.get("usage_id"),
        "usage_recorded": done.get("usage_id") is not None,
    }


def _estimated(store: WorkbenchStore, job_id: str) -> bool:
    rows = store._rows("SELECT context_json FROM harness_jobs WHERE job_id = ?", (job_id,))
    raw = rows[0]["context_json"] if rows else "{}"
    return bool((json.loads(raw) if isinstance(raw, str) else raw).get("tokens_estimated"))


def _no_history() -> dict:
    return {"thread_id": None, "user_message_id": None, "assistant_message_id": None, "thread_created": False,
            "history_recorded": False}


def _keep_turn(store: WorkbenchStore, gate: PolicyGate, thread: dict | None, agent: Mapping[str, Any], prompt: str,
               answer: dict, usage: tuple, usage_in_store: bool, actor: str | None = None,
               room_opts: Mapping[str, Any] | None = None) -> dict:
    """The usage row written and the turn kept in its thread: one transaction with `usage_in_store`, else the gate's row
    first. What the answer adds: usage_recorded, usage_id, the thread's ids, thread_created and history_recorded."""
    opts = dict(room_opts or {})
    reply_meta = {
        **{k: answer.get(k) for k in ("provider_name", "provider_kind", "finish_reason", "latency_ms",
                                      "tokens_per_sec", "tokens_estimated", "reply_truncated", "truncated")},
        "context": answer.get("context"),
    }
    if answer.get("fallback_used"):
        reply_meta["fallback_used"] = True
        reply_meta["fallback_from"] = answer.get("fallback_from")
        reply_meta["fallback_reason"] = answer.get("fallback_reason")
    reply = {"role": "assistant", "content": answer["reply"], "status": "ok", "provider_id": answer["provider_id"],
             "model_id": answer["model_id"], "tokens_in": answer["tokens_in"], "tokens_out": answer["tokens_out"],
             "cost_usd": answer["cost_usd"], "metadata": reply_meta, "sender_agent_id": agent["agent_id"]}
    if usage_in_store:
        try:
            kept = append_turn(store, thread=thread, agent=dict(agent), prompt=prompt, reply=reply,
                               usage=(*usage, gate.now()), actor=actor, **opts)
            return {**_ids(kept), "usage_recorded": kept["usage_id"] is not None, "usage_id": kept["usage_id"],
                    "history_recorded": True}
        except _KEPT_FAILURES:
            recorded, usage_id = gate.record_usage_row(*usage)
            return {**_no_history(), "usage_recorded": recorded, "usage_id": _text_id(usage_id)}
    recorded, usage_id = gate.record_usage_row(*usage)
    try:
        kept = append_turn(store, thread=thread, agent=dict(agent), prompt=prompt, reply=reply, usage_id=usage_id,
                           actor=actor, **opts)
    except _KEPT_FAILURES:
        return {**_no_history(), "usage_recorded": recorded, "usage_id": _text_id(usage_id)}
    return {**_ids(kept), "usage_recorded": recorded, "usage_id": kept["usage_id"], "history_recorded": True}


def _keep_refusal(store: WorkbenchStore, thread: dict | None, agent: Mapping[str, Any], prompt: str,
                  refused: ChatRefused, actor: str | None = None,
                  room_opts: Mapping[str, Any] | None = None) -> dict:
    """A refused or failed turn kept as the prompt and a `system` receipt (blocked, or error for a provider's failure);
    the ids the refusal names, history_recorded false when it could not be kept."""
    opts = dict(room_opts or {})
    meta = {"code": refused.code, "http_status": refused.status,
            **{k: refused.extra[k] for k in ("provider_id", "model_id", "rule",
                                             "primary_error_code", "fallback_error_code",
                                             "fallback_model", "primary_reason")
               if isinstance(refused.extra.get(k), str)}}
    receipt = {"role": "system", "content": refused.detail, "status": "error" if refused.status == 502 else "blocked",
               "model_id": refused.extra.get("model_id"), "provider_id": refused.extra.get("provider_id"),
               "metadata": meta, "sender_agent_id": None}
    stored_prompt = "[redacted: secret egress blocked]" if refused.code == "secret_egress_blocked" else prompt
    try:
        kept = append_turn(store, thread=thread, agent=dict(agent), prompt=stored_prompt, reply=receipt, actor=actor,
                           **opts)
    except _KEPT_FAILURES:
        return _no_history()
    return {**_ids(kept), "history_recorded": True}


def _ids(kept: dict) -> dict:
    return {k: kept[k] for k in ("thread_id", "user_message_id", "assistant_message_id", "thread_created")}


def _text_id(usage_id: int | None) -> str | None:
    return None if usage_id is None else str(usage_id)


_SNAPSHOT_KEYS = ("requests_last_60s", "rpm_limit", "daily_tokens", "daily_tokens_limit", "daily_cost_usd",
                  "daily_cost_usd_limit")


def _snapshot(snapshot: Mapping[str, Any]) -> dict | None:
    """The gate's reading of the ledger, for the page: counts and limits, nothing else; None when it read none."""
    return {k: snapshot.get(k) for k in _SNAPSHOT_KEYS} if snapshot else None


# --- for serve -----------------------------------------------------------------------------------------------------------


class OpeningLedger:
    """A UsageLedger that opens one from `factory` for each read or write and closes it, so serve's threads never share
    a connection while one gate (one lock, one usage_write_gaps count) serves them all."""

    def __init__(self, factory: Callable[[], Any]) -> None:
        self._factory = factory

    def append(self, principal: str, model: str, tokens_in: int, tokens_out: int, cost_usd: Decimal | None,
               run_id: str | None, recorded_at: datetime.datetime) -> int | None:
        with contextlib.closing(self._factory()) as ledger:
            return ledger.append(principal, model, tokens_in, tokens_out, cost_usd, run_id, recorded_at)

    def summarize(self, principal: str, now: datetime.datetime) -> UsageSummary:
        with contextlib.closing(self._factory()) as ledger:
            return ledger.summarize(principal, now)


_EXTRA_SECRET_RE = re.compile(
    r"(?:AIza[0-9A-Za-z_-]{12,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.)"
)


def _compare_profile(store: WorkbenchStore, actor: str, body: dict) -> dict:
    if set(body) - {"prompt", "directives", "agent_id", "model_id"}:
        raise _bad("unexpected compare field")
    directives = body.get("directives", [])
    if not isinstance(directives, list) or len(directives) > 20:
        raise _bad("directives must be a list of at most 20 strings")
    fields = [(body.get("prompt"), 4000)]
    fields.extend((d, 300) for d in directives)
    fields.extend((body[k], 300) for k in ("agent_id", "model_id") if k in body)
    for value, limit in fields:
        if (not isinstance(value, str) or not value.strip() or len(value) > limit
                or looks_like_a_key(value) or _EXTRA_SECRET_RE.search(value)):
            raise _bad(f"expected nonblank text up to {limit} characters without keys or tokens")
    saved = store.active_rules(actor, profile=True)
    if not directives:
        return saved
    rows = [{**r, "rule_key": r["id"], "enforcement_mode": "both" if r["injected"] else "check"}
            for r in saved["hard"]]
    rows.extend({"id": f"candidate-{i}", "rule_key": f"candidate-{i}", "directive": directive,
                 "enforcement_mode": "inject", "priority": 0} for i, directive in enumerate(directives))
    return compile_profile(rows)


def _compare_target(store: WorkbenchStore, body: dict) -> tuple[dict, str]:
    for agent in store.list_agents():
        if agent["status"] not in ("idle", "running") or body.get("agent_id", agent["agent_id"]) != agent["agent_id"]:
            continue
        models = (agent["primary_model"], agent["fallback_model"])
        for model_id in ([body["model_id"]] if "model_id" in body else models):
            if not model_id or model_id not in models:
                continue
            model = store.get_model(model_id)
            if model and model["enabled"]:
                provider = store.get_provider(model["provider_id"])
                if provider and provider["enabled"] and provider["kind"] != "acpx_harness":
                    return agent, model_id
    raise ChatRefused(422, "no_model_configured", "No live direct LLM provider configured for compare")


class WorkbenchChat:
    """serve's chat: one gate over the ledger `ledger_factory` opens, the transport, and where keys are found."""

    def __init__(
        self,
        ledger_factory: Callable[[], UsageLedger],
        transport: Transport = default_transport,
        *,
        environ: Mapping[str, str] | None = None,
        secrets_dir: str | None = None,
        clock: Callable[[], datetime.datetime] = utc_now,
        usage_in_store: bool = False,
        facts_factory: Callable[[], Any] | None = None,
        harness_wait: float = HARNESS_WAIT,
        system1_client: System1Client | None = None,
        system1_mode: str | None = None,
    ) -> None:
        resolved_mode = system1_policy_mode_from_env(environ) if system1_mode is None else system1_mode
        resolved_client = system1_client
        if resolved_client is None and resolved_mode != "off":
            resolved_client = system1_from_env(environ)
        self.gate = PolicyGate(
            OpeningLedger(ledger_factory),
            clock,
            system1_client=resolved_client,
            system1_mode=resolved_mode,
        )
        # Spec 0044: where the context's facts are read, and how long a harness turn is waited for.
        self.facts_factory = facts_factory
        self.harness_wait = harness_wait
        self._transport = transport
        self._environ = environ
        self._secrets_dir = secrets_dir
        # Spec 0043: serve's ledger is the workbench's own database, so a turn's usage row joins its messages' transaction.
        self._usage_in_store = usage_in_store

    def run(self, store: WorkbenchStore, body: Any, actor: str | None = None) -> dict:
        return run_workbench_chat(body, store, self.gate, self._transport, environ=self._environ,
                                  secrets_dir=self._secrets_dir, usage_in_store=self._usage_in_store,
                                  facts_factory=self.facts_factory, harness_wait=self.harness_wait, actor=actor)

    def compare(self, store: WorkbenchStore, body: dict, actor: str) -> dict:
        profile = _compare_profile(store, actor, body)
        agent, model_id = _compare_target(store, body)
        policy = agent_policy(agent)
        prompt = body["prompt"]
        messages = [{"role": "user", "content": prompt}]
        neutral = "You are a helpful assistant. You cannot use tools or take actions."
        result = {"ok": True, "model": model_id, "agent_id": agent["agent_id"], "prompt": prompt,
                  "injected_slice": profile["slice"], "injected_bytes": profile["bytes"],
                  "injected_rules": _injected_count(profile)}
        # Leave room inside the web route's 125 second upstream timeout for admission and accounting.
        def transport(call: ProviderCall) -> ProviderAnswer:
            return self._transport(replace(call, timeout=min(call.timeout, 60.0)))

        for side, system in (("baseline", neutral), ("calibrated", neutral + "\n\n" + profile["slice"])):
            try:
                answer, usage, reservation = _try_model_turn(
                    agent, agent["agent_id"], model_id, policy, system, False, messages,
                    estimate_tokens(system, prompt), store, self.gate, transport, self._environ,
                    self._secrets_dir, time.monotonic, {},
                )
            except _ViaHarness:
                raise ChatRefused(422, "no_model_configured", "No live direct LLM provider configured for compare") from None
            try:
                recorded, _ = self.gate.record_usage_row(*usage)
                if not recorded:
                    raise ChatRefused(503, "usage_unavailable", "could not record comparison usage")
            finally:
                self.gate.release(reservation)
            text = answer["reply"]
            if side == "calibrated" and result["provider"] != answer["provider_id"]:
                raise ChatRefused(409, "provider_changed", "the model provider changed during comparison")
            result["provider"] = answer["provider_id"]
            result[side] = {"text": text, "latency_ms": answer["latency_ms"], "words": len(text.split()),
                            "stop_gate": check_reply(profile, text)}
        return result

    def secret_status(self, provider: Mapping[str, Any]) -> str:
        return describe_provider_secret_status(provider["kind"], provider["base_url"], provider["secret_ref"],
                                               environ=self._environ, secrets_dir=self._secrets_dir)
