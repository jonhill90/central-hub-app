"""The engine: runs a validated graph, step by step, checkpointing every settled step (spec 0019).

    receipt = run_graph(graph_data, store, executors, artifacts, run_id="r1", inputs={...})
    receipt = run_graph(graph_data, store, executors, artifacts, run_id="r1", resume=True)

Before anything runs, `validate_graph` must find no error (V01 to V08) and every node must have an executor: an
invalid graph spends no token. A run is a walk from the entry. Each node entered takes the next step index; a panel
takes one per judge and one for its join. A resumed run walks again from the entry and, at every step index with a
settled row, takes the recorded result instead of running the node, so no settled step runs twice, round counters
come back exactly, and the walk reaches the recovery frontier where new work begins. A run is held by one controller
at a time: `store.lock_run` before anything is read, `store.unlock_run` when the call returns (spec 0020).

Judges in a panel run at the same time, each in its own call, and see only the run's inputs, their own criteria and
the change under review with its sha256; never a worker's notes or another judge's verdict. Their verdicts join by
the panel's rule: any ESCALATE gives ESCALATE; enough PASSes (all, or the quorum) give PASS; otherwise BLOCKED when
a judge was blocked, FAIL when not. A judge that errs, answers malformed, or passes a hash other than the one under
review is BLOCKED, never PASS.

A deliver node's action is applied by the script executor's `deliver(request, action)` when it has one (spec 0050:
operational.py's puts a plan on the board); its answer is the receipt's `delivery`, and DeliveryFailed FAILs the run.

Spec 0056: a script executor may raise `ParkRun` (operational.py's task_dag_verify and eval_passk, while child runs
they started are RUNNING): the step is not recorded, the run stops WAITING_CHILDREN with a receipt naming what it waits
on, and holds no slot; the dispatcher resumes it when the children stop, and the walk runs that step again.

Every run that stops (delivered, aborted, paused for an ask, parked, failed) gets a receipt: canonical JSON with its own
sha256, the graph's sha256, the last reviewed diff's sha256, token totals, round counters and every settled step.
"""

from __future__ import annotations

import concurrent.futures
import hashlib
import uuid
from dataclasses import dataclass, field
from typing import Any, Sequence

from . import risk
from .checkpoint import FINAL_STATUSES, STEP_STATUSES, CheckpointStore, StepRecord, canonical_json
from .providers import (
    JUDGE_VERDICTS,
    SCRIPT_VERDICTS,
    Artifact,
    ArtifactSource,
    NodeExecutor,
    NodeRequest,
    NodeResult,
    ProviderError,
    redact,
)
from .schema import OTHERWISE, TERMINAL_KINDS, Edge, Graph
from .validator import ValidationError, validate_graph

RECEIPT_FORMAT = "loop-engine-receipt/v1"
MAX_STEPS = 10_000  # a validated graph is finite; this is a second guard, never reached by one


class GraphInvalid(Exception):
    """The graph failed validation, or a node has no executor; nothing ran."""

    def __init__(self, errors: Sequence[ValidationError | str]) -> None:
        self.errors = list(errors)
        super().__init__("; ".join(map(str, self.errors)))


class DeliveryFailed(Exception):
    """A deliver node's action (spec 0050: a plan published to the task board) could not be applied; the run FAILs
    there, and a resume tries the delivery again (it is idempotent by run id)."""


class ParkRun(Exception):
    """Spec 0056: a script check that must wait for child runs this run started: the run parks WAITING_CHILDREN at
    that node, its step unrecorded, and is resumed when they stop. `waiting_on` names them."""

    def __init__(self, waiting_on: Sequence[str], reason: str = "child runs are still running") -> None:
        super().__init__(reason)
        self.waiting_on = list(waiting_on)[:50]
        self.reason = reason


class CancelRun(Exception):
    """Spec 0056: the run was asked to stop (a rollback cancels its child runs): it ends ABORTED, outcome `cancelled`,
    before the node it was about to run."""


class ResumeError(Exception):
    """A run cannot be resumed as asked: no such run, or the graph is not the one it started with."""


@dataclass(frozen=True)
class Executors:
    """What runs each kind of node. `adapters`, when set, is every connection adapter the worker and judge executors
    can serve; a graph naming another is refused before it starts."""

    worker: NodeExecutor
    judge: NodeExecutor
    script: NodeExecutor
    adapters: tuple[str, ...] | None = None


def sha256_hex(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode("utf-8")).hexdigest()


def graph_sha256(data: dict) -> str:
    """The graph's identity: the sha256 of its canonical JSON, so layout and key order do not change it."""
    return sha256_hex(data)


def preflight(data: Any, executors: Executors) -> list[ValidationError | str]:
    """Every reason not to start: validation errors first; when there are none, nodes no executor can run."""
    errors: list[ValidationError | str] = list(validate_graph(data))
    if errors:
        return errors
    graph = Graph.from_data(data)
    if executors.adapters is not None:
        for name, adapter in sorted(graph.connections.items()):
            if adapter not in executors.adapters:
                errors.append(f"connection {name!r} uses adapter {adapter!r}, which this runner cannot serve")
    bound = getattr(executors.script, "bound_checks", None)
    if bound is not None:
        for node in data["nodes"]:
            if node["kind"] == "script" and node["check"] not in bound:
                errors.append(f"script {node['id']!r}: no command is bound to check {node['check']!r}")
    return errors


def run_graph(
    data: dict,
    store: CheckpointStore,
    executors: Executors,
    artifacts: ArtifactSource,
    *,
    run_id: str | None = None,
    inputs: dict | None = None,
    resume: bool = False,
    max_steps: int = MAX_STEPS,
    adopt: bool = False,
    dry_run: bool | None = None,
    resume_actor: str | None = None,
) -> dict:
    """Start (or, with resume=True, continue) a run and return its receipt. Raises GraphInvalid before anything runs,
    and ResumeError when the run to resume does not exist or was started from a different graph. With adopt=True the
    caller has created the run row itself (`POST /runs`, spec 0023): it is continued like a resume, with no `resumed`
    event. `dry_run` (spec 0040) is what a new run's row records (None is True: stub executors); on a resume, a value
    other than the run's own is ResumeError: a run keeps the mode it started in, so a live run is never continued dry."""
    errors = preflight(data, executors)
    if errors:
        raise GraphInvalid(errors)
    resume = resume or adopt
    if resume and run_id is None:
        raise ResumeError("resume needs a run id")
    run_id = run_id or f"run-{uuid.uuid4().hex[:16]}"
    # One controller per run (spec 0020): a second one is refused here, before it reads the frontier or runs a step.
    store.lock_run(run_id)
    try:
        return _start(data, store, executors, artifacts, run_id, inputs, resume, max_steps, adopt, dry_run, resume_actor)
    finally:
        store.unlock_run(run_id)


def _start(
    data: dict,
    store: CheckpointStore,
    executors: Executors,
    artifacts: ArtifactSource,
    run_id: str,
    inputs: dict | None,
    resume: bool,
    max_steps: int,
    adopt: bool = False,
    dry_run: bool | None = None,
    resume_actor: str | None = None,
) -> dict:
    digest = graph_sha256(data)
    if resume:
        run = store.get_run(run_id)
        if run is None:
            raise ResumeError(f"no run {run_id!r} to resume")
        if run.graph_sha256 != digest:
            raise ResumeError(f"run {run_id!r} started from another graph (its sha256 differs); resume refused")
        if dry_run is not None and dry_run != run.dry_run:
            started = "dry" if run.dry_run else "live"
            raise ResumeError(f"run {run_id!r} was started {started}; it resumes only as it started")
        if run.status in FINAL_STATUSES:
            return dict(run.receipt or {})
        if not (adopt and run.status == "RUNNING"):
            resumed_body: dict[str, Any] = {"from_status": run.status}
            if resume_actor:
                resumed_body["actor"] = resume_actor
            # Mark RUNNING before recording `resumed` (matching `finished` below) so pollers that read events
            # before run status never observe a new `resumed` event paired with the prior FAILED status.
            store.set_run_status(run_id, "RUNNING")
            store.record_event(run_id, "resumed", resumed_body)
    else:
        run = store.create_run(run_id, data["graph"], digest, dict(inputs or {}), dry_run=dry_run is not False)
    return _Run(data, digest, store, executors, artifacts, run_id, run.inputs, max_steps).walk()


# --- One run's walk --------------------------------------------------------------------------------------------------


@dataclass
class _Outcome:
    status: str
    verdict: str | None
    output: dict
    tokens_in: int = 0
    tokens_out: int = 0
    reviewed_diff_sha256: str | None = None
    recorded: StepRecord | None = None


class _Paused(Exception):
    pass


class _Failed(Exception):
    pass


@dataclass
class _Run:
    data: dict
    digest: str
    store: CheckpointStore
    executors: Executors
    artifacts: ArtifactSource
    run_id: str
    inputs: dict
    max_steps: int
    graph: Graph = field(init=False)
    spec: dict = field(init=False)
    by_source: dict = field(init=False)

    def __post_init__(self) -> None:
        self.graph = Graph.from_data(self.data)
        self.spec = {n["id"]: n for n in self.data["nodes"]}
        self.by_source: dict[str, list[Edge]] = {}
        for edge in self.graph.edges:
            self.by_source.setdefault(edge.source, []).append(edge)
        self.settled = self.store.load_frontier(self.run_id).settled()
        self.index = 0
        self.counters: dict[int, int] = {}
        self.entries: dict[str, int] = {}
        self.feedback: list[dict] = []
        self.artifact: Artifact | None = None
        self.expected_sha: str | None = None
        self.paths: tuple[str, ...] | None = None
        self.reviewed_sha: str | None = None
        # Values an executor knows to be secret (the model key): never written to a checkpoint or receipt.
        self.secrets = tuple(
            v
            for ex in (self.executors.worker, self.executors.judge, self.executors.script)
            for v in (getattr(ex, "redaction_values", lambda: ())() or ())
            if isinstance(v, str) and v
        )

    # The walk ---------------------------------------------------------------------------------------------------------

    def walk(self) -> dict:
        current = self.graph.entry
        try:
            for _ in range(self.max_steps):
                kind = self.graph.kind(current)
                if kind in TERMINAL_KINDS:
                    delivery = self._deliver(current) if kind == "deliver" else None
                    return self._finish("DELIVERED" if kind == "deliver" else "ABORTED", current, delivery=delivery)
                self.entries[current] = self.entries.get(current, 0) + 1
                round_num = self.entries[current]
                if kind == "panel":
                    outcome, index = self._panel(current, round_num)
                else:
                    index = self.index
                    outcome = getattr(self, "_" + kind)(current, round_num, index)
                    self.index += 1
                nxt = self._route(current, outcome.verdict)
                self._settle(index, current, round_num, outcome, nxt)
                current = nxt
            raise _Failed(f"the run passed {self.max_steps} steps")
        except _Paused:
            return self._finish("PAUSED_ASK", current)
        except ParkRun as park:
            return self._finish("WAITING_CHILDREN", current, parked={"waiting_on": park.waiting_on,
                                                                      "reason": park.reason})
        except CancelRun as cancel:
            return self._finish("ABORTED", current, cancelled=str(cancel)[:200] or "cancelled")
        except _Failed as exc:
            return self._finish("FAILED", current, error=str(exc))

    def _deliver(self, node_id: str) -> dict | None:
        """Spec 0050: a deliver node's action, applied by the script executor's `deliver(request, action)` when it has
        one (operational.py's, on a served run); None when it has none or the action is not one it applies, so a run
        with no such executor ends as before. DeliveryFailed, or any error, FAILs the run at this node."""
        hook = getattr(self.executors.script, "deliver", None)
        if not callable(hook):
            return None
        request = self._request(node_id, "deliver", self.entries.get(node_id, 0) + 1)
        try:
            result = hook(request, str(self.spec[node_id].get("action") or ""))
        except DeliveryFailed as exc:
            raise _Failed(f"the delivery failed: {exc}") from None
        except Exception as exc:  # noqa: BLE001 - a store's error FAILs the run, never escapes the walk
            raise _Failed(f"the delivery failed ({exc.__class__.__name__})") from None
        return _as_dict(result) if result is not None else None

    def _replayed(self, index: int, node_id: str) -> StepRecord | None:
        recorded = self.settled.get(index)
        if recorded is not None and recorded.node_id != node_id:
            raise _Failed(f"step {index} was {recorded.node_id!r} but the walk reached {node_id!r}")
        return recorded

    def _from_record(self, recorded: StepRecord) -> _Outcome:
        if recorded.reviewed_diff_sha256 and self.expected_sha is None:
            self.expected_sha = recorded.reviewed_diff_sha256
        return _Outcome(
            recorded.status,
            recorded.verdict,
            recorded.output,
            recorded.tokens_in,
            recorded.tokens_out,
            recorded.reviewed_diff_sha256,
            recorded,
        )

    def _settle(self, index: int, node_id: str, round_num: int, outcome: _Outcome, nxt: str | None) -> None:
        if outcome.recorded is not None:
            if outcome.recorded.next_node != nxt:
                raise _Failed(f"step {index} routed to {outcome.recorded.next_node!r}, the walk to {nxt!r}")
            return
        self._record(index, node_id, round_num, outcome, nxt)

    def _record(self, index: int, node_id: str, round_num: int, outcome: _Outcome, nxt: str | None) -> None:
        output = _scrub(outcome.output, self.secrets)
        row = {
            "run_id": self.run_id,
            "step_index": index,
            "node_id": node_id,
            "round_num": round_num,
            "status": outcome.status,
            "verdict": outcome.verdict,
            "output": output,
            "reviewed_diff_sha256": outcome.reviewed_diff_sha256,
            "tokens_in": outcome.tokens_in,
            "tokens_out": outcome.tokens_out,
            "next_node": nxt,
        }
        receipt = sha256_hex(row)
        self.store.record_step(
            self.run_id,
            index,
            node_id,
            round_num,
            outcome.status,
            outcome.verdict,
            output,
            receipt,
            outcome.tokens_in,
            outcome.tokens_out,
            reviewed_diff_sha256=outcome.reviewed_diff_sha256,
            next_node=nxt,
        )

    def _route(self, source: str, verdict: str | None) -> str:
        edges = self.by_source[source]
        if self.graph.kind(source) == "worker":
            edge = edges[0]
        else:
            edge = next((e for e in edges if e.on == verdict), None) or next(e for e in edges if e.on == OTHERWISE)
        if edge.max_rounds is None:
            return edge.target
        taken = self.counters.get(edge.index, 0)
        if taken < edge.max_rounds:
            self.counters[edge.index] = taken + 1
            return edge.target
        return edge.on_exhausted  # type: ignore[return-value]

    # The change under review ------------------------------------------------------------------------------------------

    def _current_artifact(self) -> Artifact:
        if self.artifact is None:
            try:
                artifact = self.artifacts.snapshot()
            except (ProviderError, OSError, ValueError) as exc:
                raise _Failed(f"cannot read the change under review ({exc.__class__.__name__})") from None
            if self.expected_sha is not None and artifact.sha256 != self.expected_sha:
                raise _Failed("the change under review is not the one checkpointed; restore it, then resume")
            self.artifact, self.expected_sha, self.paths = artifact, artifact.sha256, artifact.paths
        return self.artifact

    def _request(self, node_id: str, kind: str, round_num: int, **extra: Any) -> NodeRequest:
        spec = self.spec[node_id]
        runner = spec.get("runner") or {}
        return NodeRequest(
            run_id=self.run_id,
            node_id=node_id,
            kind=kind,
            round_num=round_num,
            description=spec.get("description", ""),
            connection=runner.get("connection"),
            model=runner.get("model"),
            criteria=spec.get("criteria"),
            check=spec.get("check"),
            agent=spec.get("agent"),
            engine=spec.get("engine"),
            inputs=dict(self.inputs),
            **extra,
        )

    # Node kinds -------------------------------------------------------------------------------------------------------

    def _worker(self, node_id: str, round_num: int, index: int) -> _Outcome:
        recorded = self._replayed(index, node_id)
        if recorded is not None:
            art = recorded.output.get("artifact", {})
            self.artifact, self.expected_sha, self.paths = None, art.get("sha256"), tuple(art.get("paths", ()))
            self.feedback = []
            return self._from_record(recorded)
        steer = self.store.consume_steer(self.run_id, index)
        request = self._request(node_id, "worker", round_num, feedback=tuple(self.feedback), steer=tuple(steer))
        result = _call(self.executors.worker, request, crash_verdict=None)
        status = result.status if result.status in STEP_STATUSES else "malformed"
        if status != "ok":
            outcome = _Outcome(status, None, result.output, result.tokens_in, result.tokens_out)
            self._record(index, node_id, round_num, outcome, None)  # unsettled: a resumed run tries it again
            raise _Failed(f"worker {node_id!r} ended {status}")
        self.artifact = self.expected_sha = self.paths = None
        artifact = self._current_artifact()
        self.feedback = []
        output = {**result.output, "artifact": {"paths": list(artifact.paths), "sha256": artifact.sha256}}
        return _Outcome("ok", None, output, result.tokens_in, result.tokens_out)

    def _script(self, node_id: str, round_num: int, index: int) -> _Outcome:
        recorded = self._replayed(index, node_id)
        if recorded is not None:
            outcome = self._from_record(recorded)
        else:
            result = _call(self.executors.script, self._request(node_id, "script", round_num), "BLOCKED")
            status, verdict = result.status if result.status in STEP_STATUSES else "malformed", result.verdict
            if status != "ok":
                verdict = "BLOCKED"
            elif verdict not in SCRIPT_VERDICTS:
                status, verdict = "malformed", "BLOCKED"
            outcome = _Outcome(status, verdict, _as_dict(result.output), result.tokens_in, result.tokens_out)
        if outcome.verdict != "PASS":
            self.feedback = [{"source": node_id, "verdict": outcome.verdict, "output": outcome.output}]
        return outcome

    def _diamond(self, node_id: str, round_num: int, index: int) -> _Outcome:
        recorded = self._replayed(index, node_id)
        if recorded is not None:
            return self._from_record(recorded)
        if self.paths is None:
            self._current_artifact()
        facts = risk.facts_for(self.paths or ())
        condition = self.spec[node_id]["condition"]
        output = {"condition": condition, "facts": facts.as_facts(), "changed_paths": len(self.paths or ())}
        return _Outcome("ok", risk.evaluate(condition, facts), output, reviewed_diff_sha256=self.expected_sha)

    def _ask(self, node_id: str, round_num: int, index: int) -> _Outcome:
        recorded = self._replayed(index, node_id)
        if recorded is not None:
            return self._from_record(recorded)
        answer = self.store.answer_for(self.run_id, index)
        if answer is None:
            self.store.pause_for_ask(self.run_id, node_id, self.spec[node_id]["question"], index)
            raise _Paused()
        return _Outcome("ok", answer, {"answer": answer})

    def _judge(self, node_id: str, round_num: int, index: int) -> _Outcome:
        outcomes = self._judges([node_id], index, round_num, panel=None)
        outcome = outcomes[node_id]
        if outcome.verdict != "PASS":
            self.feedback = _feedback(outcomes)
        return outcome

    def _panel(self, panel_id: str, round_num: int) -> tuple[_Outcome, int]:
        panel = self.graph.panels[panel_id]
        base = self.index
        join_index = base + len(panel.judges)
        self.index = join_index + 1
        recorded = self._replayed(join_index, panel_id)
        outcomes = self._judges(list(panel.judges), base, round_num, panel=panel_id)
        verdicts = {j: outcomes[j].verdict for j in panel.judges}
        values = list(verdicts.values())
        if "ESCALATE" in values:
            verdict = "ESCALATE"
        else:
            need = len(values) if panel.join == "all" else (panel.quorum or len(values))
            passes = values.count("PASS")
            verdict = "PASS" if passes >= need else "BLOCKED" if "BLOCKED" in values else "FAIL"
        if verdict != "PASS":
            self.feedback = _feedback(outcomes)
        if recorded is not None:
            if recorded.verdict != verdict:
                raise _Failed(f"panel {panel_id!r} joined {recorded.verdict} before and {verdict} now")
            return self._from_record(recorded), join_index
        # The judges' own rows carry their tokens; the join spends none.
        output = {"join": panel.join, "quorum": panel.quorum, "verdicts": verdicts}
        return _Outcome("ok", verdict, output, reviewed_diff_sha256=self.reviewed_sha), join_index

    def _judges(self, judges: list[str], base: int, round_num: int, panel: str | None) -> dict[str, _Outcome]:
        """Run the judges with no settled row, all at once; take the others from their rows. A panel's judges are
        recorded as each finishes (routing to the panel); a lone judge is recorded by the walk with its route."""
        outcomes: dict[str, _Outcome] = {}
        pending: list[tuple[int, str]] = []
        for k, judge in enumerate(judges):
            recorded = self._replayed(base + k, judge)
            if recorded is not None:
                outcomes[judge] = self._from_record(recorded)
                self.reviewed_sha = recorded.reviewed_diff_sha256 or self.reviewed_sha
            else:
                pending.append((k, judge))
        if not pending:
            return outcomes
        artifact = self._current_artifact()
        sha, text = artifact.sha256, artifact.content.decode("utf-8", errors="replace")
        self.reviewed_sha = sha
        requests = {
            judge: self._request(judge, "judge", round_num, artifact=text, reviewed_diff_sha256=sha)
            for _, judge in pending
        }
        crash: BaseException | None = None
        with concurrent.futures.ThreadPoolExecutor(max_workers=len(pending)) as pool:
            futures = {pool.submit(self.executors.judge.execute, requests[j]): (k, j) for k, j in pending}
            for future in concurrent.futures.as_completed(futures):
                k, judge = futures[future]
                try:
                    result = future.result()
                except Exception as exc:
                    result = NodeResult("crash", "BLOCKED", {"error": f"the judge raised {exc.__class__.__name__}"})
                except BaseException as exc:  # an interrupt: record the others, then stop like a crash would
                    crash = crash or exc
                    continue
                outcome = _judge_outcome(result, sha)
                outcomes[judge] = outcome
                if panel is not None:
                    self._record(base + k, judge, round_num, outcome, panel)
        if crash is not None:
            raise crash
        return outcomes

    # Receipts ---------------------------------------------------------------------------------------------------------

    def _finish(self, status: str, node_id: str, error: str | None = None, delivery: dict | None = None,
                parked: dict | None = None, cancelled: str | None = None) -> dict:
        frontier = self.store.load_frontier(self.run_id)
        rows = self.store.steps(self.run_id)
        spec = self.spec.get(node_id, {})
        outcome = spec.get("action") or spec.get("reason")
        if status == "PAUSED_ASK":
            outcome = spec.get("question")
        receipt: dict[str, Any] = {
            "format": RECEIPT_FORMAT,
            "run_id": self.run_id,
            "graph": self.data["graph"],
            "graph_sha256": self.digest,
            "inputs_sha256": sha256_hex(self.inputs),
            "status": status,
            "final_node": node_id,
            "outcome": outcome if status != "FAILED" else None,
            "reviewed_diff_sha256": self.reviewed_sha,
            "total_tokens_in": sum(r.tokens_in for r in rows),
            "total_tokens_out": sum(r.tokens_out for r in rows),
            "rounds": {_edge_label(e): self.counters.get(e.index, 0) for e in self.graph.edges if e.max_rounds},
            "steps": [
                {
                    "step_index": s.step_index,
                    "node": s.node_id,
                    "round": s.round_num,
                    "status": s.status,
                    "verdict": s.verdict,
                    "receipt_sha256": s.receipt_sha256,
                    "tokens_in": s.tokens_in,
                    "tokens_out": s.tokens_out,
                }
                for s in frontier.completed
            ],
        }
        if delivery is not None:
            receipt["delivery"] = _scrub(delivery, self.secrets)
        if parked is not None:
            receipt["parked"] = _scrub(parked, self.secrets)
        if cancelled is not None:
            receipt["outcome"], receipt["cancelled"] = "cancelled", redact(cancelled, self.secrets)
        if error is not None:
            receipt["error"] = redact(error, self.secrets)
        receipt["receipt_sha256"] = sha256_hex(receipt)
        final = node_id if status != "FAILED" else None
        self.store.set_run_status(self.run_id, status, final, receipt, receipt["receipt_sha256"])
        if status not in ("PAUSED_ASK", "WAITING_CHILDREN"):
            self.store.record_event(self.run_id, "finished", {"status": status}, node_id)
        return receipt


def _call(executor: NodeExecutor, request: NodeRequest, crash_verdict: str | None) -> NodeResult:
    try:
        result = executor.execute(request)
    except (ParkRun, CancelRun):
        raise
    except Exception as exc:
        return NodeResult("crash", crash_verdict, {"error": f"the executor raised {exc.__class__.__name__}"})
    if not isinstance(result, NodeResult):
        return NodeResult("malformed", crash_verdict, {"error": "the executor returned no NodeResult"})
    return result


def _judge_outcome(result: Any, sha: str) -> _Outcome:
    """Fail closed: an error, an unknown verdict, or a PASS for any diff but this one is BLOCKED."""
    if not isinstance(result, NodeResult):
        return _Outcome("malformed", "BLOCKED", {"error": "the judge returned no NodeResult"}, reviewed_diff_sha256=sha)
    output = _as_dict(result.output)
    status, verdict = (result.status if result.status in STEP_STATUSES else "malformed"), result.verdict
    if status != "ok":
        verdict = "BLOCKED"
    elif verdict not in JUDGE_VERDICTS:
        status, verdict = "malformed", "BLOCKED"
    elif verdict == "PASS" and output.get("reviewed_diff_sha256") != sha:
        status, verdict = "malformed", "BLOCKED"
        output = {**output, "refused": "a PASS must name the sha256 of the change under review"}
    return _Outcome(status, verdict, output, _tokens(result.tokens_in), _tokens(result.tokens_out), sha)


def _feedback(outcomes: dict[str, _Outcome]) -> list[dict]:
    """For the builder: the findings and feedback of every judge that did not pass, and nothing from those that did."""
    return [
        {
            "judge": judge,
            "verdict": o.verdict,
            "findings": o.output.get("findings", []),
            "feedback_for_builder": o.output.get("feedback_for_builder", ""),
        }
        for judge, o in sorted(outcomes.items())
        if o.verdict != "PASS"
    ]


def _edge_label(edge: Edge) -> str:
    return f"{edge.source} {edge.on} -> {edge.target}"


def _tokens(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def _as_dict(value: Any) -> dict:
    return dict(value) if isinstance(value, dict) else {}


def _scrub(value: Any, secrets: tuple[str, ...] = ()) -> Any:
    """What goes into a checkpoint: JSON values only, every string and field name redacted (V08's patterns and the
    executors' known secrets)."""
    if isinstance(value, dict):
        return {redact(str(k), secrets): _scrub(v, secrets) for k, v in value.items()}
    if isinstance(value, (list, tuple)):
        return [_scrub(v, secrets) for v in value]
    if isinstance(value, str):
        return redact(value, secrets)
    if value is None or isinstance(value, (bool, int)):
        return value
    if isinstance(value, float):
        return value if value == value and value not in (float("inf"), float("-inf")) else None
    return redact(str(value), secrets)
