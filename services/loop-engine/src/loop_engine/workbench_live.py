"""Gated live loop dispatch through the workbench (spec 0040). Standard library only.

`serve --allow-live-workbench` (or LOOP_ENGINE_ALLOW_LIVE_WORKBENCH=1) gives the dispatcher a `WorkbenchLive`, and only
then does `POST /runs` with `"dry_run": false` start a live run; off, as by default, it is 403 and `GET /healthz` and
`GET /graphs` say `live_enabled: false`. A live run's worker and judge nodes each name a workbench agent (`"agent"`,
schema.py); before anything is written the factory refuses (422) a graph with a worker or judge that names none, or an
agent that is missing or has no primary model. Each call then goes, in order, through:

 1. the agent's row, read again at the call (a change on /agents takes effect at the next node);
 2. `PolicyGate.admit_model` with the agent's own policy (`workbench_chat.agent_policy`), the prompt's estimated tokens
    and whether the model is priced, reserving an in-flight slot (the same gate as /chat, so both count together);
 3. the model and its provider from the workbench, each enabled, and the key through `secret_resolver` (which pins the
    key to its endpoint);
 4. one request through the same transport as /chat (`workbench_chat.default_transport`: safe_fetch for a public
    provider, no redirect), the agent's system prompt with the worker's or judge's instructions;
 5. the usage ledger, with the run's id, the call's cost when the model is priced and tokens estimated when the provider
    did not count them; then the slot is let go.

Any refusal or failure is the node's: a worker `crash` (the run FAILED, to resume), a judge BLOCKED, never a PASS. A
worker's reply, redacted, is the change its judges review (`ReplyArtifact`): its sha256 is what a PASS must name, and a
resumed run finds it again in its last settled worker step. A live workbench run binds no script command, so a script
node is BLOCKED (a person decides at the graph's ask). No output, receipt or error holds the key, a URL or an address.
"""

from __future__ import annotations

import contextlib
import json
import threading
import time
from typing import Any, Callable, Mapping

from .checkpoint import CheckpointStore
from .dispatch import DispatchRefused
from .policy_gate import PolicyGate, estimate_tokens
from .providers import (
    JUDGE_INSTRUCTIONS,
    WORKER_INSTRUCTIONS,
    Artifact,
    NodeRequest,
    NodeResult,
    parse_judge_reply,
    redact,
)
from .runner import Executors
from .safe_fetch import FetchError
from .secret_resolver import SecretResolutionError, resolve_provider_secret
from .workbench import WorkbenchInvalid, WorkbenchStore
from .workbench_chat import (
    GATE_DETAIL,
    RESERVED_REPLY_TOKENS,
    Transport,
    agent_policy,
    default_transport,
    parse_reply,
    price,
    provider_call,
    system_prompt,
)

LIVE_ENV = "LOOP_ENGINE_ALLOW_LIVE_WORKBENCH"
MODEL_KINDS = ("worker", "judge")
REPLY_MAX = 16_000  # a worker's reply kept as its output and its judges' change
BRIEF_MAX = 120_000  # characters of a node's brief: its task and feedback, or the change under review


class ReplyArtifact:
    """The change a live run's judges review: the last worker reply, as UTF-8 bytes, with no changed paths."""

    def __init__(self, seed: str = "") -> None:
        self._lock = threading.Lock()
        self._text = seed

    def set(self, text: str) -> None:
        with self._lock:
            self._text = text

    def snapshot(self) -> Artifact:
        with self._lock:
            return Artifact((), self._text.encode("utf-8"))


class _Refused(Exception):
    """A call the live path refused before or at the provider; its message is a fixed sentence."""

    def __init__(self, status: str, message: str) -> None:
        super().__init__(message)
        self.status = status


class WorkbenchNodeExecutor:
    """Runs a worker or judge node as its workbench agent (the module's steps 1 to 5); a script node is BLOCKED."""

    def __init__(
        self,
        workbench_factory: Callable[[], WorkbenchStore],
        gate: PolicyGate,
        artifact: ReplyArtifact,
        transport: Transport = default_transport,
        *,
        environ: Mapping[str, str] | None = None,
        secrets_dir: str | None = None,
    ) -> None:
        self._factory = workbench_factory
        self._gate = gate
        self._artifact = artifact
        self._transport = transport
        self._environ = environ
        self._secrets_dir = secrets_dir

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind == "script":
            return NodeResult("crash", "BLOCKED", {"error": "a live workbench run binds no script command; a person decides"})
        blocked = "BLOCKED" if request.kind == "judge" else None
        try:
            text, tokens_in, tokens_out, meta = self._call(request)
        except _Refused as exc:
            return NodeResult(exc.status, blocked, {"error": str(exc), "agent": request.agent})
        if request.kind == "worker":
            self._artifact.set(text)
            return NodeResult("ok", None, {"summary": text, **meta}, tokens_in, tokens_out)
        parsed, reason = parse_judge_reply(text)
        if parsed is None:
            return NodeResult("malformed", "BLOCKED", {"error": f"malformed judge reply: {reason}", **meta},
                              tokens_in, tokens_out)
        return NodeResult("ok", parsed["verdict"], {**parsed, **meta}, tokens_in, tokens_out)

    def _call(self, request: NodeRequest) -> tuple[str, int, int, dict]:
        if not request.agent:
            raise _Refused("crash", "the node names no workbench agent")
        with contextlib.closing(self._factory()) as store:
            agent = store.get_agent(request.agent)
            if agent is None:
                raise _Refused("crash", "the node's workbench agent does not exist")
            model_id = agent.get("primary_model")
            if not model_id:
                raise _Refused("crash", "the node's workbench agent has no primary model")
            model = store.get_model(model_id)
            provider = store.get_provider(model["provider_id"]) if model is not None else None
        try:
            policy = agent_policy(agent)
        except Exception:  # noqa: BLE001 - a policy that cannot be built refuses the call
            raise _Refused("crash", GATE_DETAIL["policy_invalid"]) from None
        system, _ = system_prompt(agent)
        system = f"{system}\n\n{_instructions(request)}"
        messages = [{"role": "user", "content": _brief(request)}]
        priced = model is None or (model.get("input_cost_per_mtok") is not None
                                    and model.get("output_cost_per_mtok") is not None)
        prompt_tokens = estimate_tokens(system, messages[0]["content"])
        decision = self._gate.admit_model(
            policy, model_id, prompt_tokens, priced=priced, reserve=True,
            estimated_cost=None if model is None else price(model, prompt_tokens, RESERVED_REPLY_TOKENS),
        )
        if not decision.allowed:
            raise _Refused("crash", f"the policy gate refused the call ({decision.reason})")
        try:
            if model is None or not model["enabled"] or provider is None or not provider["enabled"]:
                raise _Refused("crash", "the agent's model or its provider is missing or switched off")
            try:
                key = resolve_provider_secret(provider["kind"], provider["base_url"], provider["secret_ref"],
                                              environ=self._environ, secrets_dir=self._secrets_dir)
                call = provider_call(provider, key, model_id, system, messages)
            except SecretResolutionError as exc:
                raise _Refused("crash", f"the provider's key is not available ({exc.code})") from None
            except WorkbenchInvalid:
                raise _Refused("crash", "the provider's base_url is not one the workbench allows") from None
            started = time.monotonic()
            try:
                answer = self._transport(call)
            except FetchError as exc:
                raise _Refused("crash", f"the provider could not be reached ({exc.reason})") from None
            except Exception:  # noqa: BLE001 - a transport that fails in any other way is a failed call
                raise _Refused("crash", "the provider could not be reached") from None
            latency = int(round((time.monotonic() - started) * 1000))
            if not 200 <= answer.status < 300:
                raise _Refused("crash", f"the provider answered HTTP {answer.status}")
            try:
                reply = parse_reply(provider["kind"], answer.body)
            except (ValueError, UnicodeDecodeError, KeyError, TypeError, RecursionError):
                raise _Refused("malformed", f"the provider's answer is not a {provider['kind']} chat reply") from None
            text = redact(reply.text, [key] if key else [])[:REPLY_MAX]
            tokens_in = reply.tokens_in if reply.tokens_in is not None else prompt_tokens
            tokens_out = reply.tokens_out if reply.tokens_out is not None else estimate_tokens(reply.text)
            cost = price(model, tokens_in, tokens_out)  # from the counts recorded, so a cap still counts it
            recorded = self._gate.record_usage(policy.principal, model_id, tokens_in, tokens_out, cost, request.run_id)
        finally:
            self._gate.release(decision.reservation)
        meta = {
            "agent": agent["agent_id"], "model": model_id, "provider_id": provider["provider_id"],
            "cost_usd": None if cost is None else str(cost), "latency_ms": latency, "usage_recorded": recorded,
            "tokens_estimated": reply.tokens_in is None or reply.tokens_out is None,
        }
        return text, tokens_in, tokens_out, meta


def _instructions(request: NodeRequest) -> str:
    if request.kind == "judge":
        return JUDGE_INSTRUCTIONS.format(criteria=request.criteria or request.node_id)
    return WORKER_INSTRUCTIONS


def _brief(request: NodeRequest) -> str:
    """What the node is given: a worker its task, findings and steer notes; a judge only the change and its hash."""
    if request.kind == "judge":
        body = {"task": dict(request.inputs), "criteria": request.criteria or request.node_id,
                "description": request.description, "reviewed_diff_sha256": request.reviewed_diff_sha256,
                "diff": request.artifact or ""}
    else:
        body = {"task": dict(request.inputs), "node": request.node_id, "description": request.description,
                "round": request.round_num, "feedback": list(request.feedback), "steer": list(request.steer)}
    return json.dumps(body, ensure_ascii=False, sort_keys=True)[:BRIEF_MAX]


def check_live_graph(data: dict, store: WorkbenchStore) -> list[str]:
    """Every reason a graph cannot run live here: a worker or judge with no agent, or whose agent is missing or has
    no primary model. Names node and agent ids only."""
    errors = []
    for node in data.get("nodes", []):
        if node.get("kind") not in MODEL_KINDS:
            continue
        agent_id = node.get("agent")
        if not agent_id:
            errors.append(f"{node['kind']} {node['id']!r} names no workbench agent")
            continue
        agent = store.get_agent(agent_id)
        if agent is None:
            errors.append(f"{node['kind']} {node['id']!r}: no workbench agent {agent_id!r}")
        elif not agent.get("primary_model"):
            errors.append(f"{node['kind']} {node['id']!r}: agent {agent_id!r} has no primary model")
    return errors


def last_reply(store: CheckpointStore, run_id: str) -> str:
    """The last settled worker step's reply of a run, which its judges review on a resume; "" when there is none."""
    try:
        frontier = store.load_frontier(run_id)
    except Exception:  # noqa: BLE001 - no run yet: nothing to review
        return ""
    for step in reversed(frontier.completed):
        summary = step.output.get("summary") if isinstance(step.output, dict) else None
        if isinstance(summary, str) and "artifact" in step.output:
            return summary
    return ""


class WorkbenchLive:
    """The dispatcher's `live` factory: `(graph, run_id) -> (Executors, ReplyArtifact)`, or 422 for a graph that cannot
    run live. One gate is shared with /chat (pass WorkbenchChat's), so both count against the same ceilings."""

    def __init__(
        self,
        workbench_factory: Callable[[], WorkbenchStore],
        store_factory: Callable[[], CheckpointStore],
        gate: PolicyGate,
        transport: Transport = default_transport,
        *,
        environ: Mapping[str, str] | None = None,
        secrets_dir: str | None = None,
    ) -> None:
        self._workbench = workbench_factory
        self._store = store_factory
        self.gate = gate
        self._transport = transport
        self._environ = environ
        self._secrets_dir = secrets_dir

    def __call__(self, data: dict, run_id: str | None) -> tuple[Executors, ReplyArtifact]:
        with contextlib.closing(self._workbench()) as store:
            errors = check_live_graph(data, store)
        if errors:
            raise DispatchRefused(422, "the graph cannot run live here; nothing was started", {"errors": errors})
        seed = ""
        if run_id is not None:
            with contextlib.closing(self._store()) as checkpoints:
                if checkpoints.get_run(run_id) is not None:
                    seed = last_reply(checkpoints, run_id)
        artifact = ReplyArtifact(seed)
        executor = WorkbenchNodeExecutor(self._workbench, self.gate, artifact, self._transport,
                                         environ=self._environ, secrets_dir=self._secrets_dir)
        return Executors(executor, executor, executor), artifact
