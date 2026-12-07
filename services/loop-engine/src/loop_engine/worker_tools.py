"""A live worker's tool calls, run through connector_exec under the policy gate (spec 0056). Standard library only.

Before spec 0056 a served live worker was one chat completion with no `tools` payload: the tools an agent was granted
were a line of its prompt and nothing more. Now a worker node whose agent is granted connector actions gets them as the
provider's own structured tools, and each call the model makes is run, not described:

- **What is granted.** A tool is `<connector id>.<action>` (or `<connector id>.*`, every read) in the agent's `tools`,
  of a connector bound to the agent (`connector_ids`) and switched on, the action one of connector_exec's catalog.
  Spec 0059: a write (`comment_issue`, `create_pr`, `append_note`, Paperclip's) is offered only when granted by its
  own name (never by `.*`) on an `approval_gated` connector, and calling it runs nothing: connector_exec queues it in
  the approval queue under the run's id (so a step tried again queues it once) and the model hears `queued` with the
  approval's id. It runs only when a person approves it on /connect.
- **Fail closed.** Each call is admitted by `PolicyGate.admit_tool` with a policy whose allowed tools are exactly those
  granted, so a name the model makes up, or one not granted, is refused (`tool_not_allowed`) and never run; its
  refusal is the tool's answer, and the model may go on. Arguments must be a JSON object of the action's parameters.
- **Run as on /connect.** `ConnectorExecutor.execute` runs the action with the connector's key (never shown to the
  model, every answer redacted), and appends its `connector executed` row to the change trail; a refusal there
  (`ConnectorRefused`) is the tool's answer too.
- **Bounded.** At most MAX_ROUNDS model calls a step and MAX_CALLS calls a round, each answer cut to RESULT_MAX
  characters; every round past the first is admitted by the gate again. The provider kinds with tool calling here are
  openai, openai_compatible and anthropic; an agent on another kind (ollama, a subscription harness) runs as before.
- **Audited.** The step's output lists every call (`tool_calls`: round, tool, status, reason, latency), and each run
  call is an effect of the run's ledger (`connector_call`, recorded).
"""

from __future__ import annotations

import json
import re
from dataclasses import dataclass
from typing import Any, Mapping

TOOL_PROVIDER_KINDS = ("openai", "openai_compatible", "anthropic")
MAX_ROUNDS = 4
MAX_CALLS = 4
RESULT_MAX = 8000
TOOL_NAME = re.compile(r"^[a-zA-Z0-9_-]{1,64}$")
INTEGER_PARAMS = ("limit", "number")
BOOLEAN_PARAMS = ("draft",)


@dataclass(frozen=True)
class Tool:
    name: str  # the provider-facing function name: <connector id>__<action>
    grant: str  # the agent's grant it came from: <connector id>.<action>
    connector_id: str
    action: str
    summary: str
    params: tuple[str, ...]
    writes: bool = False  # spec 0059: queued for a person's approval when called, never run then


@dataclass(frozen=True)
class ToolCall:
    call_id: str
    name: str
    arguments: dict | None  # None when the model's arguments are not a JSON object


@dataclass(frozen=True)
class ToolReply:
    text: str
    calls: tuple[ToolCall, ...]
    message: Any  # the assistant's message, as the provider wants it back in the next round
    tokens_in: int | None
    tokens_out: int | None


def granted_tools(agent: Mapping[str, Any], connectors: list[dict]) -> dict[str, Tool]:
    """The tools the agent may call, by provider-facing name (the module says which)."""
    from .connector_exec import CATALOG

    grants = {g for g in agent.get("tools") or [] if isinstance(g, str)}
    out: dict[str, Tool] = {}
    for connector in connectors:
        if not connector.get("enabled", True):
            continue
        cid = connector["id"]
        for action, spec in CATALOG.get(connector.get("kind", ""), {}).items():
            grant = f"{cid}.{action}"
            if spec.writes:
                if grant not in grants or connector.get("access_mode") != "approval_gated":
                    continue  # a write only by its own name, and only where a person approves it
            elif grant not in grants and f"{cid}.*" not in grants:
                continue
            name = f"{cid}__{action}".replace(".", "_")
            if TOOL_NAME.match(name):
                out[name] = Tool(name, grant, cid, action, spec.summary, spec.params, spec.writes)
    return out


def tool_definitions(kind: str, tools: Mapping[str, Tool]) -> list[dict]:
    """The `tools` payload of a chat request of the provider `kind`."""
    out = []
    for tool in tools.values():
        schema = {"type": "object", "additionalProperties": False,
                  "properties": {p: {"type": "integer" if p in INTEGER_PARAMS else "boolean" if p in BOOLEAN_PARAMS
                                     else "string"} for p in tool.params}}
        description = (f"{tool.summary} (connector {tool.connector_id}, a write: it is queued for a person's approval"
                       " and not run now)" if tool.writes else f"{tool.summary} (connector {tool.connector_id}, read only)")
        if kind == "anthropic":
            out.append({"name": tool.name, "description": description, "input_schema": schema})
        else:
            out.append({"type": "function", "function": {"name": tool.name, "description": description,
                                                         "parameters": schema}})
    return out


def _count(value: Any) -> int | None:
    return value if type(value) is int and 0 <= value <= 2**31 - 1 else None


def parse_tool_reply(kind: str, raw: bytes) -> ToolReply:
    """The reply's text, its tool calls and the assistant message to send back; ValueError when it is not a reply."""
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict):
        raise ValueError("not an object")
    usage = data.get("usage") if isinstance(data.get("usage"), dict) else {}
    calls: list[ToolCall] = []
    if kind == "anthropic":
        blocks = data.get("content")
        if not isinstance(blocks, list):
            raise ValueError("no content")
        text = "".join(b["text"] for b in blocks if isinstance(b, dict) and b.get("type") == "text"
                       and isinstance(b.get("text"), str))
        for b in blocks:
            if isinstance(b, dict) and b.get("type") == "tool_use" and isinstance(b.get("id"), str):
                calls.append(ToolCall(b["id"][:128], str(b.get("name"))[:128],
                                      b["input"] if isinstance(b.get("input"), dict) else None))
        message = {"role": "assistant", "content": blocks}
        return ToolReply(text, tuple(calls), message, _count(usage.get("input_tokens")),
                         _count(usage.get("output_tokens")))
    choices = data.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        raise ValueError("no choice")
    message = choices[0].get("message")
    if not isinstance(message, dict):
        raise ValueError("no message")
    text = message.get("content") if isinstance(message.get("content"), str) else ""
    raw_calls = message.get("tool_calls") if isinstance(message.get("tool_calls"), list) else []
    for c in raw_calls:
        fn = c.get("function") if isinstance(c, dict) else None
        if not isinstance(fn, dict) or not isinstance(c.get("id"), str):
            continue
        try:
            args = json.loads(fn.get("arguments") or "{}")
        except (TypeError, ValueError):
            args = None
        calls.append(ToolCall(c["id"][:128], str(fn.get("name"))[:128], args if isinstance(args, dict) else None))
    if not text and not calls:
        raise ValueError("no message content")
    back = {"role": "assistant", "content": text or None,
            "tool_calls": [c for c in raw_calls if isinstance(c, dict)]}
    return ToolReply(text, tuple(calls), back, _count(usage.get("prompt_tokens")), _count(usage.get("completion_tokens")))


def result_messages(kind: str, results: list[tuple[ToolCall, dict, bool]]) -> list[dict]:
    """The next round's messages holding each call's answer (an object, cut to RESULT_MAX characters as JSON)."""
    bodies = [(call, json.dumps(answer, ensure_ascii=False, sort_keys=True)[:RESULT_MAX], failed)
              for call, answer, failed in results]
    if kind == "anthropic":
        return [{"role": "user", "content": [{"type": "tool_result", "tool_use_id": call.call_id, "content": body,
                                              "is_error": failed} for call, body, failed in bodies]}]
    return [{"role": "tool", "tool_call_id": call.call_id, "content": body} for call, body, _ in bodies]


def run_call(call: ToolCall, tools: Mapping[str, Tool], gate: Any, policy: Any, executor: Any, store: Any,
             actor: str, run_id: str | None = None) -> tuple[dict, dict]:
    """One call, fail closed: (the answer the model gets, the audit line). Never raises."""
    from .connector_exec import ConnectorRefused

    audit: dict[str, Any] = {"tool": call.name if TOOL_NAME.match(call.name) else "(invalid name)"}
    decision = gate.admit_tool(policy, call.name)
    tool = tools.get(call.name)
    if not decision.allowed or tool is None:
        reason = decision.reason if not decision.allowed else "tool_not_allowed"
        return {"error": f"refused: {reason}"}, {**audit, "status": "refused", "reason": reason}
    if call.arguments is None or set(call.arguments) - set(tool.params):
        return ({"error": f"refused: the arguments are a JSON object of {', '.join(tool.params) or 'nothing'}"},
                {**audit, "status": "refused", "reason": "invalid_arguments"})
    try:
        body = {"action": tool.action, "params": call.arguments}
        answer = (executor.execute(store, tool.connector_id, body, actor=actor, run_id=run_id) if tool.writes
                  else executor.execute(store, tool.connector_id, body, actor=actor))
    except ConnectorRefused as exc:
        return {"error": f"refused: {exc.code}"}, {**audit, "status": "refused", "reason": exc.code}
    except Exception as exc:  # noqa: BLE001 - a failed call is the model's to hear about, never the step's crash
        return {"error": "the call failed"}, {**audit, "status": "error", "reason": exc.__class__.__name__}
    audit.update(status=answer.get("status"), latency_ms=answer.get("latency_ms"), grant=tool.grant)
    return answer, audit


__all__ = ["MAX_CALLS", "MAX_ROUNDS", "TOOL_PROVIDER_KINDS", "Tool", "ToolCall", "ToolReply", "granted_tools",
           "parse_tool_reply", "result_messages", "run_call", "tool_definitions"]
