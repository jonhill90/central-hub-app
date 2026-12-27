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

Spec 0044:

- **Context.** A worker's or judge's system prompt carries `context_builder.build_context` for its agent and brief (the
  verified skills' summaries, the most relevant runtime facts, the ontology), and its output says what was injected.
- **Subscription harnesses.** An agent whose model is an `acpx_harness` provider's is run through the harness queue
  (harness_dispatch.py): no key is read; the step is queued as a `loop_step` job (its run and node named) once a worker
  that runs the harness is online, and waited for up to `harness_wait` seconds (then cancelled: a crash, to resume). A
  completed job is the node's reply, recorded in the ledger with the run's id at cost 0; a failed one a crash. The
  factory refuses (422) a graph whose agent runs a harness no online worker runs, before anything is written.
- **Engine judges.** A judge naming `engine` is decided here, never by a model: `blast_radius` walks the runtime facts
  from the run's `target` input (an entity key, graph_analyze.blast_radius) and PASSes only when the worker's reply
  names every entity hit; `contradictions` (graph_analyze.contradictions) FAILs on each single-valued predicate with two
  active values whose subject the reply or the inputs name. No facts store, or no target for blast_radius, is BLOCKED,
  never a PASS. Such a judge needs no agent, and spends no token.

Spec 0056:

- **The planner's schema.** A planner node (agent `planner`, or a node named decompose or plan) is given
  `providers.PLANNER_INSTRUCTIONS`, so its reply ends with the fenced plan JSON task_dag_valid and deliver_plan read.
- **The assignee.** A worker of a child run whose inputs name `assignee_agent_id` (operational.py's capability-based
  choice) runs as that agent when it is an active agent with a primary model and is not one of the graph's judges (no
  self-verification, V07); otherwise as the node's own agent, and its output says why (`assignee`).
- **The repo gate.** A script node whose check the `repo_gate` (repo_gate.py, `serve --repo-gate-config`) binds runs
  it and gets a real PASS or FAIL with its evidence receipt, recorded in the run's effect ledger; any other script node
  is still BLOCKED.
- **Tools.** A worker whose agent is granted connector actions calls them as structured tools (worker_tools.py), each
  call through the policy gate and connector_exec, each recorded in the run's effect ledger.
"""

from __future__ import annotations

import contextlib
import json
import threading
import time
from typing import Any, Callable, Mapping

from decimal import Decimal

from .checkpoint import CheckpointStore
from .context_builder import bound_connectors, build_context, context_summary, read_facts
from .dispatch import DispatchRefused
from .graph_analyze import blast_radius, contradictions
from .harness_dispatch import cancel_job, enqueue_job, online_workers, wait_for_job
from .ontology import parse_entity
from .policy_gate import PolicyGate, PolicySpec, estimate_tokens, iter_egress_texts
from .providers import (
    JUDGE_INSTRUCTIONS,
    worker_instructions,
    Artifact,
    NodeRequest,
    NodeResult,
    parse_judge_reply,
    redact,
)
from .runner import Executors
from .worker_tools import MAX_CALLS as MAX_TOOL_CALLS
from .worker_tools import MAX_ROUNDS as MAX_TOOL_ROUNDS
from .worker_tools import TOOL_PROVIDER_KINDS, granted_tools, parse_tool_reply, result_messages, run_call, tool_definitions
from .safe_fetch import FetchError
from .secret_resolver import SecretResolutionError, resolve_provider_secret
from .workbench import EgressNotAllowed, WorkbenchError, WorkbenchInvalid, WorkbenchStore, provider_harness, tokens_per_second
from .workbench_chat import (
    GATE_DETAIL,
    RESERVED_REPLY_TOKENS,
    Transport,
    agent_policy,
    default_transport,
    fetch_retryable_reason,
    http_retryable_reason,
    parse_reply,
    price,
    provider_call,
    system_prompt,
    transport_exception_retryable_reason,
)

LIVE_ENV = "LOOP_ENGINE_ALLOW_LIVE_WORKBENCH"
MODEL_KINDS = ("worker", "judge")
REPLY_MAX = 16_000  # a worker's reply kept as its output and its judges' change
BRIEF_MAX = 120_000  # characters of a node's brief: its task and feedback, or the change under review
HARNESS_WAIT = 600.0  # seconds a live step waits for its harness job (spec 0044)
BLAST_HOPS = 4
FINDINGS_MAX = 50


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

    def __init__(self, status: str, message: str, *, code: str | None = None,
                 retryable_reason: str | None = None, extra: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.status = status
        self.code = code
        self.retryable_reason = retryable_reason
        self.extra = dict(extra) if extra else {}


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
        facts_factory: Callable[[], Any] | None = None,
        harness_wait: float = HARNESS_WAIT,
        harness_interval: float = 0.5,
        repo_gate: Any = None,
        connectors: Any = None,
        store_factory: Callable[[], Any] | None = None,
        judge_agents: frozenset[str] = frozenset(),
        policy: PolicySpec | None = None,
        governance_factory: Callable[[], Any] | None = None,
    ) -> None:
        self._factory = workbench_factory
        self._gate = gate
        self._artifact = artifact
        self._transport = transport
        self._environ = environ
        self._secrets_dir = secrets_dir
        self._facts = facts_factory
        self._harness_wait = harness_wait
        self._harness_interval = harness_interval
        self._repo_gate = repo_gate  # spec 0056
        self._connectors = connectors
        self._store = store_factory
        self._judge_agents = judge_agents
        self._policy_override = policy
        self._governance_factory = governance_factory

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind == "script":
            if self._repo_gate is not None and self._repo_gate.handles(request.check):
                return self._run_repo_gate(request)
            return NodeResult("crash", "BLOCKED", {"error": "a live workbench run binds no script command; a person decides"})
        if request.kind == "judge" and request.engine:
            return engine_judge(request, self._facts)
        blocked = "BLOCKED" if request.kind == "judge" else None
        try:
            text, tokens_in, tokens_out, meta = self._call(request)
        except _Refused as exc:
            err_output: dict[str, Any] = {"error": str(exc), "agent": request.agent}
            if exc.extra:
                err_output.update(exc.extra)
            return NodeResult(exc.status, blocked, err_output)
        if request.kind == "worker":
            self._artifact.set(text)
            return NodeResult("ok", None, {"summary": text, **meta}, tokens_in, tokens_out)
        parsed, reason = parse_judge_reply(text)
        if parsed is None:
            return NodeResult("malformed", "BLOCKED", {"error": f"malformed judge reply: {reason}", **meta},
                              tokens_in, tokens_out)
        return NodeResult("ok", parsed["verdict"], {**parsed, **meta}, tokens_in, tokens_out)

    def _run_repo_gate(self, request: NodeRequest) -> NodeResult:
        """Spec 0056: the configured check, in its worktree, under the gate; its receipt is an effect of the run."""
        result = self._repo_gate.run(request, self._gate)
        receipt = result.output.get("repo_gate") if isinstance(result.output, dict) else None
        if receipt is not None:
            self._effect(request, "repo_gate", f"check:{request.check}", {
                "verdict": result.verdict, "revision": receipt.get("revision"),
                "receipt_sha256": receipt.get("receipt_sha256")}, status="recorded", key=request.round_num)
        return result

    def _effect(self, request: NodeRequest, kind: str, target: str, payload: dict, *, status: str = "recorded",
                key: Any = None) -> str | None:
        if self._store is None:
            return None
        try:
            with contextlib.closing(self._store()) as store:
                return store.record_effect(request.run_id, kind, target[:300], payload, status=status, key=key,
                                           step_id=f"{request.node_id}:r{request.round_num}")["effect_id"]
        except Exception:  # noqa: BLE001 - an older store keeps no ledger; the effect still happened
            return None

    def _agent_for(self, request: NodeRequest, store: WorkbenchStore) -> tuple[dict | None, dict]:
        """The agent a node runs as (spec 0056): a worker's run may name its assignee; anything else, the node's."""
        wanted = request.inputs.get("assignee_agent_id") if request.kind == "worker" else None
        if isinstance(wanted, str) and wanted and wanted != request.agent:
            agent = store.get_agent(wanted)
            if wanted in self._judge_agents:
                note = {"assignee": wanted, "used": False, "why": "the assignee judges this graph (no self-review)"}
            elif agent is None or agent.get("status") in ("paused", "draft") or not agent.get("primary_model"):
                note = {"assignee": wanted, "used": False, "why": "not an active agent with a primary model"}
            else:
                return agent, {"assignee": wanted, "used": True}
            return store.get_agent(request.agent), note
        return store.get_agent(request.agent), {}

    def _check_governance(self, agent_id: str | None, request: NodeRequest) -> None:
        """Enforce emergency-stop states and hard_exclusion rules on every resolved/fallback node agent."""
        if self._governance_factory is None or not isinstance(agent_id, str) or not agent_id.strip():
            return
        from .agent_governance import AgentGovernanceInvalid, check_launch_allowed

        domain = request.inputs.get("domain")
        gov_domain = domain.strip() if isinstance(domain, str) and domain.strip() else None
        try:
            with contextlib.closing(self._governance_factory()) as gov_store:
                blocked = check_launch_allowed(gov_store, agent_id.strip(), domain=gov_domain)
        except AgentGovernanceInvalid:
            return
        if blocked is not None:
            extra: dict[str, Any] = {
                "reason": blocked["error"],
                "agent_id": blocked["agent_id"],
                "detail": blocked["detail"],
            }
            if "state" in blocked:
                extra["state"] = blocked["state"]
            if "rule" in blocked:
                extra["rule"] = blocked["rule"]
            raise _Refused("crash", blocked["detail"], code=blocked["error"], extra=extra)

    def _call(self, request: NodeRequest) -> tuple[str, int, int, dict]:
        if not request.agent:
            raise _Refused("crash", "the node names no workbench agent", code="no_agent")
        self._check_governance(request.agent, request)
        with contextlib.closing(self._factory()) as store:
            agent, assigned = self._agent_for(request, store)
            if agent is None:
                raise _Refused("crash", "the node's workbench agent does not exist", code="agent_not_found")
            resolved_id = str(agent.get("agent_id") or request.agent)
            if resolved_id != request.agent:
                self._check_governance(resolved_id, request)
            if assigned.get("assignee"):
                self._check_governance(str(assigned["assignee"]), request)
            model_id = agent.get("primary_model")
            if not model_id:
                raise _Refused("crash", "the node's workbench agent has no primary model", code="no_model_configured")
            connectors = bound_connectors(store, agent)  # spec 0046
        try:
            policy = self._policy_override if self._policy_override is not None else agent_policy(agent)
        except Exception:  # noqa: BLE001 - a policy that cannot be built refuses the call
            raise _Refused("crash", GATE_DETAIL["policy_invalid"], code="policy_invalid") from None
        system, _ = system_prompt(agent)
        brief = _brief(request)
        bundle = build_context(agent, brief, self._facts, connectors=connectors)
        system = f"{system}\n\n{bundle.text}\n\n{_instructions(request)}"
        messages = [{"role": "user", "content": brief}]
        prompt_tokens = estimate_tokens(system, messages[0]["content"])
        try:
            return self._call_model(
                request, agent, assigned, connectors, policy, model_id, system, brief, messages,
                prompt_tokens, bundle.meta,
            )
        except _Refused as primary_exc:
            retry_reason = primary_exc.retryable_reason
            fallback_id = agent.get("fallback_model")
            if not retry_reason or not fallback_id or fallback_id == model_id:
                raise
            try:
                text, tokens_in, tokens_out, meta = self._call_model(
                    request, agent, assigned, connectors, policy, fallback_id, system, brief, messages,
                    prompt_tokens, bundle.meta,
                )
            except _Refused as fallback_exc:
                primary_code = primary_exc.code or retry_reason
                fallback_code = fallback_exc.code or "provider_error"
                raise _Refused(
                    primary_exc.status,
                    f"primary model {model_id} failed ({primary_code}); fallback model {fallback_id} failed ({fallback_code})",
                    code=primary_code,
                    extra={
                        "primary_model": model_id,
                        "primary_error_code": primary_code,
                        "primary_reason": retry_reason,
                        "fallback_model": fallback_id,
                        "fallback_error_code": fallback_code,
                    },
                ) from None
            meta["fallback_used"] = True
            meta["fallback_from"] = model_id
            meta["fallback_reason"] = retry_reason
            meta["model"] = fallback_id
            return text, tokens_in, tokens_out, meta

    def _call_model(
        self,
        request: NodeRequest,
        agent: dict,
        assigned: dict,
        connectors: list[dict],
        policy: PolicySpec,
        model_id: str,
        system: str,
        brief: str,
        messages: list[dict],
        prompt_tokens: int,
        context_meta: dict,
    ) -> tuple[str, int, int, dict]:
        egress = self._gate.admit_egress_text((system, brief))
        if not egress.allowed:
            rule = egress.snapshot.get("rule", "secret")
            raise _Refused("crash", f"the policy gate refused the call ({egress.reason}: {rule})",
                           code=egress.reason)
        with contextlib.closing(self._factory()) as store:
            model = store.get_model(model_id)
            provider = store.get_provider(model["provider_id"]) if model is not None else None
        subscription = provider is not None and provider["kind"] == "acpx_harness"  # spec 0044: costs 0
        priced = subscription or model is None or (model.get("input_cost_per_mtok") is not None
                                                   and model.get("output_cost_per_mtok") is not None)
        decision = self._gate.admit_model(
            policy, model_id, prompt_tokens, priced=priced, reserve=True,
            estimated_cost=Decimal(0) if subscription else None if model is None else price(
                model, prompt_tokens, RESERVED_REPLY_TOKENS),
        )
        if not decision.allowed:
            raise _Refused("crash", f"the policy gate refused the call ({decision.reason})", code=decision.reason)
        try:
            if model is None or not model["enabled"]:
                raise _Refused("crash", "the agent's model or its provider is missing or switched off",
                               code="model_not_available", retryable_reason="model_not_available")
            if provider is None or not provider["enabled"]:
                raise _Refused("crash", "the agent's model or its provider is missing or switched off",
                               code="provider_disabled", retryable_reason="provider_disabled")
            if provider["kind"] == "acpx_harness":
                return self._via_harness(request, agent, policy, model_id, provider, system, brief, context_meta)
            try:
                key = resolve_provider_secret(provider["kind"], provider["base_url"], provider["secret_ref"],
                                              environ=self._environ, secrets_dir=self._secrets_dir)
                tools = self._tools(request, agent, provider, connectors)
                call = provider_call(provider, key, model_id, system, messages,
                                     tools=tool_definitions(provider["kind"], tools) if tools else None)
            except SecretResolutionError as exc:
                raise _Refused("crash", f"the provider's key is not available ({exc.code})", code=exc.code) from None
            except EgressNotAllowed:  # spec 0075
                raise _Refused("crash", "the provider's base_url is not one c1 can reach (egress_not_allowed)",
                               code="egress_not_allowed") from None
            except WorkbenchInvalid:
                raise _Refused("crash", "the provider's base_url is not one the workbench allows",
                               code="provider_error") from None
            started = time.monotonic()
            if tools:
                reply, tool_audit = self._tool_loop(request, agent, policy, model_id, provider, key, system, messages,
                                                    tools, call, priced, model)
            else:
                answer = self._send(call)
                try:
                    reply = parse_reply(provider["kind"], answer.body)
                except (ValueError, UnicodeDecodeError, KeyError, TypeError, RecursionError):
                    raise _Refused("malformed", f"the provider's answer is not a {provider['kind']} chat reply",
                                   code="malformed_reply") from None
                tool_audit = None
            latency = int(round((time.monotonic() - started) * 1000))
            text = redact(reply.text, [key] if key else [])[:REPLY_MAX]
            tokens_in = reply.tokens_in if reply.tokens_in is not None else prompt_tokens
            tokens_out = reply.tokens_out if reply.tokens_out is not None else estimate_tokens(reply.text)
            cost = price(model, tokens_in, tokens_out)  # from the counts recorded, so a cap still counts it
            recorded = self._gate.record_usage(policy.principal, model_id, tokens_in, tokens_out, cost, request.run_id)
        finally:
            self._gate.release(decision.reservation)
        speed = tokens_per_second(tokens_out, latency)
        self._record_speed(model_id, latency, speed)
        meta = {
            "agent": agent["agent_id"], "model": model_id, "provider_id": provider["provider_id"],
            "cost_usd": None if cost is None else str(cost), "latency_ms": latency, "tokens_per_sec": speed,
            "usage_recorded": recorded,
            "tokens_estimated": reply.tokens_in is None or reply.tokens_out is None,
            "context": context_summary(context_meta),
        }
        if assigned:
            meta["assignee"] = assigned
        if tool_audit is not None:
            meta["tool_calls"] = tool_audit
        return text, tokens_in, tokens_out, meta

    def _send(self, call: Any) -> Any:
        try:
            answer = self._transport(call)
        except FetchError as exc:
            raise _Refused("crash", f"the provider could not be reached ({exc.reason})",
                           code="provider_error", retryable_reason=fetch_retryable_reason(exc.reason)) from None
        except Exception as exc:  # noqa: BLE001 - a transport that fails in any other way is a failed call
            raise _Refused("crash", "the provider could not be reached",
                           code="provider_error",
                           retryable_reason=transport_exception_retryable_reason(exc)) from None
        if not 200 <= answer.status < 300:
            raise _Refused("crash", f"the provider answered HTTP {answer.status}",
                           code="provider_error", retryable_reason=http_retryable_reason(answer.status))
        return answer

    def _tools(self, request: NodeRequest, agent: dict, provider: dict, connectors: list[dict]) -> dict:
        """Spec 0056: the tools this worker step may call; none for a judge, another provider kind, or no executor."""
        if request.kind != "worker" or self._connectors is None or provider["kind"] not in TOOL_PROVIDER_KINDS:
            return {}
        return granted_tools(agent, connectors)

    def _tool_loop(self, request: NodeRequest, agent: dict, policy: Any, model_id: str, provider: dict,
                   key: str | None, system: str, messages: list[dict], tools: dict, call: Any, priced: bool,
                   model: Any) -> tuple[Any, list[dict]]:
        """Spec 0056: up to MAX_ROUNDS model calls, each tool call run fail closed (worker_tools.run_call)."""
        kind = provider["kind"]
        tool_policy = PolicySpec(principal=policy.principal, allowed_tools=frozenset(tools))
        convo = list(messages)
        audit: list[dict] = []
        tokens_in = tokens_out = 0
        counted = True
        for round_num in range(1, MAX_TOOL_ROUNDS + 1):
            if round_num > 1:
                egress = self._gate.admit_egress_text(iter_egress_texts((system, convo)))
                if not egress.allowed:
                    rule = egress.snapshot.get("rule", "secret")
                    raise _Refused("crash", f"the policy gate refused a tool round ({egress.reason}: {rule})")
                again = self._gate.admit_model(policy, model_id, estimate_tokens(system, json.dumps(convo)),
                                               priced=priced, reserve=False)
                if not again.allowed:
                    raise _Refused("crash", f"the policy gate refused a tool round ({again.reason})")
                call = provider_call(provider, key, model_id, system, convo, tools=tool_definitions(kind, tools))
            try:
                answer = self._send(call)
            except _Refused as exc:
                if round_num > 1:
                    raise _Refused(exc.status, str(exc), code=exc.code) from None
                raise
            try:
                reply = parse_tool_reply(kind, answer.body)
            except (ValueError, UnicodeDecodeError, KeyError, TypeError, RecursionError):
                raise _Refused("malformed", f"the provider's answer is not a {kind} chat reply") from None
            if reply.tokens_in is None or reply.tokens_out is None:
                counted = False
            tokens_in += reply.tokens_in or 0
            tokens_out += reply.tokens_out or 0
            if not reply.calls or round_num == MAX_TOOL_ROUNDS:
                if reply.calls:
                    audit.append({"round": round_num, "status": "not_run", "reason": "the tool rounds ran out"})
                break
            results = []
            with contextlib.closing(self._factory()) as store:
                for item in reply.calls[:MAX_TOOL_CALLS]:
                    answer_body, line = run_call(item, tools, self._gate, tool_policy, self._connectors, store,
                                                 actor=f"agent:{agent['agent_id']}", run_id=request.run_id)
                    if line.get("status") not in ("refused", "error"):
                        line["effect_id"] = self._effect(request, "connector_call", f"connector:{tools[item.name].connector_id}",
                                                         {"action": tools[item.name].action, "status": line.get("status"),
                                                          "round": round_num}, key=[round_num, item.call_id])
                    audit.append({"round": round_num, **line})
                    results.append((item, answer_body, line.get("status") in ("refused", "error")))
            convo += [reply.message, *result_messages(kind, results)]
        from .workbench_chat import ProviderReply

        final = ProviderReply(reply.text or "", None, tokens_in if counted else None, tokens_out if counted else None)
        return final, audit

    def _via_harness(self, request: NodeRequest, agent: dict, policy: Any, model_id: str, provider: dict, system: str,
                     brief: str, context: dict) -> tuple[str, int, int, dict]:
        """Spec 0044: the step as a loop_step job, waited for; the caller lets the gate's slot go."""
        harness = provider_harness(provider)
        step_id = f"{request.node_id}:r{request.round_num}"
        with contextlib.closing(self._factory()) as store:
            if harness is None or not online_workers(store, harness):
                raise _Refused("crash", f"no online worker runs {harness or 'the harness'}")
            job = enqueue_job(store, job_kind="loop_step", harness=harness, agent_id=agent["agent_id"],
                              prompt_text=f"{system}\n\n## The step's brief (JSON)\n\n{brief}",
                              context={**context, "model_hint": model_id}, run_id=request.run_id, step_id=step_id)
            job = wait_for_job(store, job["job_id"], self._harness_wait, interval=self._harness_interval)
            if job["status"] in ("queued", "claimed", "running"):
                cancel_job(store, job["job_id"], f"the step waited {int(self._harness_wait)} seconds")
                raise _Refused("timeout", f"the {harness} job did not end in {int(self._harness_wait)} seconds")
        if job["status"] != "completed":
            raise _Refused("crash", f"the {harness} job ended {job['status']}")
        text = redact(job["result_text"] or "")[:REPLY_MAX]
        tokens_in, tokens_out = job["tokens_in"], job["tokens_out"]
        recorded = self._gate.record_usage(policy.principal, model_id, tokens_in, tokens_out, Decimal("0"),
                                           request.run_id)
        speed = tokens_per_second(tokens_out, job["duration_ms"])
        self._record_speed(model_id, job["duration_ms"], speed)
        meta = {
            "agent": agent["agent_id"], "model": model_id, "provider_id": provider["provider_id"], "cost_usd": "0.000000",
            "latency_ms": job["duration_ms"], "tokens_per_sec": speed, "usage_recorded": recorded, "tokens_estimated": False,
            "harness": harness, "harness_job_id": job["job_id"], "worker_id": job["claimed_by"],
            "context": context_summary(context),
        }
        return text, tokens_in, tokens_out, meta


    def _record_speed(self, model_id: str, latency: Any, speed: float | None) -> None:
        """Spec 0047: the step's measured speed on its model and provider; a store that cannot keep it fails no step."""
        with contextlib.suppress(WorkbenchError, WorkbenchInvalid), contextlib.closing(self._factory()) as store:
            store.record_call_speed(model_id, latency, speed)


def engine_judge(request: NodeRequest, facts_factory: Callable[[], Any] | None) -> NodeResult:
    """Spec 0044: a judge decided from the runtime facts, as the module says; BLOCKED, never a PASS, without them."""
    engine = request.engine
    out: dict[str, Any] = {"engine": engine, "judge": request.criteria or request.node_id,
                           "reviewed_diff_sha256": request.reviewed_diff_sha256}
    if facts_factory is None:
        return NodeResult("ok", "BLOCKED", {**out, "verdict": "BLOCKED", "error": "no runtime facts store for the engine"})
    facts, why = read_facts(facts_factory)
    if why is not None:
        return NodeResult("ok", "BLOCKED", {**out, "verdict": "BLOCKED", "error": why})
    reviewed = request.artifact or ""
    inputs = {k: v for k, v in request.inputs.items() if isinstance(v, str)}
    out["facts_read"] = len(facts)
    if engine == "blast_radius":
        target = inputs.get("target") or inputs.get("entity")
        if not target or parse_entity(target) is None:
            return NodeResult("ok", "BLOCKED", {**out, "verdict": "BLOCKED",
                                                "error": "the run names no target entity (inputs.target, such as svc:loop-engine)"})
        found = blast_radius(facts, target, BLAST_HOPS)
        missed = [i for i in found["impacted"] if i["entity"] not in reviewed]
        findings = [{"severity": "high", "entity": i["entity"], "hops": i["hops"], "via": i["via"]["predicate"],
                     "message": f"the plan does not name {i['entity']}, which fails with {target} "
                                f"({i['hops']} hop(s) via {i['via']['predicate']})"} for i in missed[:FINDINGS_MAX]]
        out.update(entity=target, impacted=found["count"], unnamed=len(missed),
                   impacted_entities=[i["entity"] for i in found["impacted"][:FINDINGS_MAX]])
    elif engine == "contradictions":
        found = contradictions(facts)
        named = reviewed + " " + " ".join(inputs.values())
        hits = [c for c in found if c["subject"] in named]
        findings = [{"severity": "high", "entity": c["subject"], "predicate": c["predicate"], "objects": c["objects"],
                     "message": f"{c['subject']} {c['predicate']} has {len(c['objects'])} active values: "
                                + ", ".join(c["objects"][:5])} for c in hits[:FINDINGS_MAX]]
        out.update(contradictions_total=len(found), relevant=len(hits))
    else:
        return NodeResult("ok", "BLOCKED", {**out, "verdict": "BLOCKED", "error": "an engine this server does not know"})
    verdict = "FAIL" if findings else "PASS"
    feedback = "" if not findings else "Address each finding: " + "; ".join(f["message"] for f in findings[:10])
    return NodeResult("ok", verdict, {**out, "verdict": verdict, "findings": findings, "feedback_for_builder": feedback})


def _instructions(request: NodeRequest) -> str:
    if request.kind == "judge":
        return JUDGE_INSTRUCTIONS.format(criteria=request.criteria or request.node_id)
    return worker_instructions(request)  # spec 0056: a planner node is told the plan schema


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


def check_live_graph(data: dict, store: WorkbenchStore, *, harness_online: bool = False) -> list[str]:
    """Every reason a graph cannot run live here: a worker or judge with no agent, or whose agent is missing or has
    no primary model; with `harness_online` (spec 0044), an agent whose model runs on a subscription harness no online
    worker runs. An engine judge needs no agent. Names node, agent and harness ids only."""
    errors = []
    for node in data.get("nodes", []):
        if node.get("kind") not in MODEL_KINDS or (node.get("kind") == "judge" and node.get("engine")):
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
        elif harness_online:
            model = store.get_model(agent["primary_model"])
            provider = store.get_provider(model["provider_id"]) if model is not None else None
            harness = provider_harness(provider) if provider is not None else None
            if harness is not None and not online_workers(store, harness):
                errors.append(f"{node['kind']} {node['id']!r}: agent {agent_id!r} runs on {harness}, and no online"
                              " worker runs it")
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
        facts_factory: Callable[[], Any] | None = None,
        harness_wait: float = HARNESS_WAIT,
        harness_interval: float = 0.5,
        repo_gate: Any = None,
        connectors: Any = None,
        governance_factory: Callable[[], Any] | None = None,
    ) -> None:
        self.repo_gate = repo_gate  # spec 0056: serve's --repo-gate-config, or None (repo_gate stays BLOCKED)
        self._connectors = connectors  # spec 0056: a ConnectorExecutor for workers' tool calls, or None
        self._workbench = workbench_factory
        self._store = store_factory
        self.gate = gate
        self._transport = transport
        self._environ = environ
        self._secrets_dir = secrets_dir
        self._facts = facts_factory
        self._harness_wait = harness_wait
        self._harness_interval = harness_interval
        self._governance_factory = governance_factory

    def __call__(self, data: dict, run_id: str | None) -> tuple[Executors, ReplyArtifact]:
        with contextlib.closing(self._workbench()) as store:
            errors = check_live_graph(data, store, harness_online=True)
        if errors:
            raise DispatchRefused(422, "the graph cannot run live here; nothing was started", {"errors": errors})
        seed = ""
        if run_id is not None:
            with contextlib.closing(self._store()) as checkpoints:
                if checkpoints.get_run(run_id) is not None:
                    seed = last_reply(checkpoints, run_id)
        artifact = ReplyArtifact(seed)
        judges = frozenset(n["agent"] for n in data.get("nodes", []) if n.get("kind") == "judge" and n.get("agent"))
        executor = WorkbenchNodeExecutor(self._workbench, self.gate, artifact, self._transport,
                                         environ=self._environ, secrets_dir=self._secrets_dir,
                                         facts_factory=self._facts, harness_wait=self._harness_wait,
                                         harness_interval=self._harness_interval, repo_gate=self.repo_gate,
                                         connectors=self._connectors, store_factory=self._store, judge_agents=judges,
                                         governance_factory=self._governance_factory)
        return Executors(executor, executor, executor), artifact
