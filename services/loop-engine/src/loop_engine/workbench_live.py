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
from .workbench import WorkbenchError, WorkbenchInvalid, WorkbenchStore, provider_harness, tokens_per_second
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
        facts_factory: Callable[[], Any] | None = None,
        harness_wait: float = HARNESS_WAIT,
        harness_interval: float = 0.5,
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

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind == "script":
            return NodeResult("crash", "BLOCKED", {"error": "a live workbench run binds no script command; a person decides"})
        if request.kind == "judge" and request.engine:
            return engine_judge(request, self._facts)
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
            connectors = bound_connectors(store, agent)  # spec 0046
        try:
            policy = agent_policy(agent)
        except Exception:  # noqa: BLE001 - a policy that cannot be built refuses the call
            raise _Refused("crash", GATE_DETAIL["policy_invalid"]) from None
        system, _ = system_prompt(agent)
        brief = _brief(request)
        bundle = build_context(agent, brief, self._facts, connectors=connectors)
        system = f"{system}\n\n{bundle.text}\n\n{_instructions(request)}"
        messages = [{"role": "user", "content": brief}]
        subscription = provider is not None and provider["kind"] == "acpx_harness"  # spec 0044: costs 0
        priced = subscription or model is None or (model.get("input_cost_per_mtok") is not None
                                                   and model.get("output_cost_per_mtok") is not None)
        prompt_tokens = estimate_tokens(system, messages[0]["content"])
        decision = self._gate.admit_model(
            policy, model_id, prompt_tokens, priced=priced, reserve=True,
            estimated_cost=Decimal(0) if subscription else None if model is None else price(
                model, prompt_tokens, RESERVED_REPLY_TOKENS),
        )
        if not decision.allowed:
            raise _Refused("crash", f"the policy gate refused the call ({decision.reason})")
        try:
            if model is None or not model["enabled"] or provider is None or not provider["enabled"]:
                raise _Refused("crash", "the agent's model or its provider is missing or switched off")
            if provider["kind"] == "acpx_harness":
                return self._via_harness(request, agent, policy, model_id, provider, system, brief, bundle.meta)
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
        speed = tokens_per_second(tokens_out, latency)
        self._record_speed(model_id, latency, speed)
        meta = {
            "agent": agent["agent_id"], "model": model_id, "provider_id": provider["provider_id"],
            "cost_usd": None if cost is None else str(cost), "latency_ms": latency, "tokens_per_sec": speed,
            "usage_recorded": recorded,
            "tokens_estimated": reply.tokens_in is None or reply.tokens_out is None,
            "context": context_summary(bundle.meta),
        }
        return text, tokens_in, tokens_out, meta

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
    ) -> None:
        self._workbench = workbench_factory
        self._store = store_factory
        self.gate = gate
        self._transport = transport
        self._environ = environ
        self._secrets_dir = secrets_dir
        self._facts = facts_factory
        self._harness_wait = harness_wait
        self._harness_interval = harness_interval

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
        executor = WorkbenchNodeExecutor(self._workbench, self.gate, artifact, self._transport,
                                         environ=self._environ, secrets_dir=self._secrets_dir,
                                         facts_factory=self._facts, harness_wait=self._harness_wait,
                                         harness_interval=self._harness_interval)
        return Executors(executor, executor, executor), artifact
