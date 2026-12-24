"""The operational loops' deterministic script checks (specs 0047 and 0048). Standard library only.

These seven loops and their G-* nicknames are Central Hub's own design (spec 0049 corrected the attribution): the
recovery and compensation ideas are inspired by Fig. 8 of arXiv:2608.21156v2 and by SagaLLM, but the paper defines
no operational loop and none of these names.

Seven graphs in graphs/ are made only of script nodes, asks and ends, so they spend no model token and every step is
decided here, from the stores, never by a model:

- `task-dag-execute.json` (G-Exec): `task_dag_plan`, `task_dag_dispatch`, `task_dag_verify`, `task_dag_close`.
- `error-recovery.json` (G-Recover): `recovery_inspect`, `recovery_classify`, `recovery_attempt`,
  `recovery_verify`.
- `contradiction-resolve.json` (G-Contradict): `contradictions_pull`, `contradictions_evaluate`,
  `contradictions_draft`, `contradictions_apply`.
- `saga-compensate.json` (G-Saga, spec 0048): `saga_inspect`, `saga_plan`, `saga_compensate`, `saga_verify`.
- `ontology-evolve.json` (G-Onto, spec 0048): `ontology_scan`, `ontology_draft`, `ontology_validate`,
  `ontology_propose`.
- `graph-evolve.json` (G-Evolve, spec 0048): `evolve_collect`, `evolve_classify`, `evolve_draft`, `evolve_record`.
- `topology-route.json` (G-Topology, spec 0048): `topology_collect`, `topology_score`, `topology_recommend`,
  `topology_apply`.

Spec 0050 adds two checks of delivery graphs, `task_dag_valid` (plan-decompose-loop's dag_check) and `eval_passk`
(scheduled-eval-loop's run_suite), so a served live run binds them instead of BLOCKing; `deliver`, the runner's hook,
which puts a delivered plan on the board once per run; and task-dag-execute's child runs (`dispatch_child_runs`).

Spec 0056 makes them a runtime. A plan may use the planner's schema (`epic_title`, tasks of `id`, `title`, `role`,
`capabilities`, `depends_on`, `acceptance_criteria`), normalized to the one above; a task's role and capabilities become
its `role:` and `cap:` labels. A child run is started with its parent's run id on its row, the task's assignee or the
active workbench agent whose skills, tools and model capabilities cover the task's `cap:` labels
(`assignee_agent_id`, `required_capabilities`, `agent_selection` in its inputs). task_dag_verify, while a child it
started is RUNNING, parks the run (`runner.ParkRun`, WAITING_CHILDREN: no slot held) and is woken when the children stop;
a child PAUSED_ASK on a question blocks its sub-task with the question named (it is moved again when the child ends), so
the DAG never waits on a slot for a person. eval_passk with `inputs.suite` runs real trials: `trials` (n) child runs per
suite task (n and k at most 10), grouped by the task's inputs' sha256, each trial's inputs exactly the task's; a trial
whose run took a person's answer is counted `assisted`, never as an autonomous pass. `deliver` also applies
`ingest_facts`: the run's measured eval result, `inputs.facts` and a worker's fenced `{"facts": [...]}` become runtime
facts, all or none, deduplicated by content. Every effect (a child run, a task created, a fact asserted) is a row of
the run's effect ledger, and saga-compensate, given a failed run, also rolls back its ledger: child runs still going are
cancelled, tasks it created and not done are cancelled, each such row marked compensated, and an immutable rollback
receipt is recorded.

Spec 0059: `deliver` also applies `ready_pull_request` (the review loops' deliver node) when the run's inputs name
`pr_connector` (a saved git_forge connector) with `owner`, `repo`, `head`, `base` and `title` (`pr_body`?, `draft`?):
a `create_pr` is queued in the connector approval queue under the run's id, never run, and the delivery answers the
approval's id; a person's approval on /connect opens the pull request and records its irreversible effect on this run.
Without `pr_connector` the action is not this module's, as before.

`OpsExecutor` wraps a run's script executor: a check named above runs here, any other goes to the executor it wraps
(the stub of a dry run, the bound commands of `loop-engine run`, the live workbench's), so the other graphs run as
before. The dispatcher wraps every run it starts. Each check reads the stores as they are now, so a run resumed in
another process, or after a pause at its ask, decides from the board and the facts again rather than from memory; what
an earlier step settled (a draft's sha256, an attempt's run id) is read back from the run's own checkpointed steps.

Dry and live. In a dry run (the run row's dry_run) nothing is changed: reads are real, a write says what it would do
(`"applied": false`), and the task DAG's later waves are walked as if the earlier ones were done (the wave a round is
on is its round number), so a dry run shows the whole wave plan and delivers. A live run writes: sub-tasks move to
in_progress linked to the run, the parent to review; a failed run is resumed or its graph started again; superseding
facts are appended; compensated sub-tasks go back to ready; an ontology or tuning proposal becomes a task on the
board; agents get their recommended primary and fallback models. A store a check needs and does not have is BLOCKED,
never a PASS. Every plan a person approves (a contradiction's resolution, a saga's compensation, an ontology patch, a
routing change) is drafted with its sha256 and drafted again before it is applied: when the stores moved under it, the
check FAILs and nothing is written. No check ever writes `ontology.json` or a graph file.
"""

from __future__ import annotations

import contextlib
import datetime
import inspect
import json
import math
import re
import time
from dataclasses import dataclass
from typing import Any, Callable, Mapping

from .checkpoint import RUN_ID, CheckpointError, canonical_json
from .graph_analyze import contradictions
from .ontology import GRADE_NAMES
from .providers import NodeRequest, NodeResult
from .runner import DeliveryFailed, ParkRun, sha256_hex
from .work_store import CLOSED_STATUSES, READY_STATUSES, TASK_ID
from .workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid, WorkbenchNotFound

TASK_DAG_CHECKS = ("task_dag_plan", "task_dag_dispatch", "task_dag_verify", "task_dag_close")
RECOVERY_CHECKS = ("recovery_inspect", "recovery_classify", "recovery_attempt", "recovery_verify")
CONTRADICTION_CHECKS = ("contradictions_pull", "contradictions_evaluate", "contradictions_draft",
                        "contradictions_apply")
SAGA_CHECKS = ("saga_inspect", "saga_plan", "saga_compensate", "saga_verify")
ONTOLOGY_CHECKS = ("ontology_scan", "ontology_draft", "ontology_validate", "ontology_propose", "ontology_apply")
EVOLVE_CHECKS = ("evolve_collect", "evolve_classify", "evolve_draft", "evolve_candidate", "evolve_counterfactual",
                 "evolve_record")
TOPOLOGY_CHECKS = ("topology_collect", "topology_score", "topology_recommend", "topology_apply")
EXECUTION_CHECKS = ("task_dag_valid", "eval_passk")  # spec 0050: plan-decompose-loop's and scheduled-eval-loop's
# Spec 0057: provenance-loop's, hook-loop's and zeroshot-loop's deterministic checks (hook_tests is the repo gate's).
LOOP_CHECKS = ("provenance_tags", "hook_static", "hook_rollback", "diff_scope")
# Spec 0062 (RT-COMMUNICATION): a running run sends a message to another running run, or reads and acknowledges its own.
MESSAGE_CHECKS = ("send_message", "read_messages")
OPS_CHECKS = frozenset(TASK_DAG_CHECKS + RECOVERY_CHECKS + CONTRADICTION_CHECKS + SAGA_CHECKS + ONTOLOGY_CHECKS
                       + EVOLVE_CHECKS + TOPOLOGY_CHECKS + EXECUTION_CHECKS + LOOP_CHECKS + MESSAGE_CHECKS)
PEER_ACTIVE = ("RUNNING", "PAUSED_ASK", "WAITING_CHILDREN")  # a run a message can still reach while it runs
MESSAGE_SUMMARY_MAX = 200
PROVENANCE_TAGS = ("measured_live", "sourced", "inferred", "not_tested")
CLAIMS_MAX = 200
SCOPE_FILES_DEFAULT = 20
_LINT = (("a merge conflict marker", re.compile(r"^\+(?:<{7}|>{7}|={7})(?:\s|$)", re.M)),
         ("a debugger call left in", re.compile(r"^\+.*\b(?:breakpoint\(\)|pdb\.set_trace\(\)|debugger;)", re.M)))
EVAL_K_DEFAULT = 3
EVAL_WINDOW_DEFAULT = 7
EVAL_TOLERANCE_DEFAULT = 0.1
EVAL_TRIALS_MAX = 10  # spec 0056: n and k of a real trial suite
EVAL_SUITE_MAX = 10
INGEST_ACTIONS = ("ingest_facts",)
CHILD_WAIT_STATUSES = ("RUNNING", "UNKNOWN", "WAITING_CHILDREN", None)  # a child in one of these is still going
ACTOR = "loop-engine"
MAX_PARALLEL_DEFAULT = 3
MAX_PARALLEL_MAX = 16
WAIT_DEFAULT = 30
WAIT_MAX = 300
LISTED = 50
FAILURE_MODES = ("transient_network", "lease_expired", "judge_fail", "policy_blocked", "unknown")
AUTO_RECOVERABLE = ("transient_network", "lease_expired")
RECOVERABLE_STATUSES = ("FAILED", "ABORTED", "UNKNOWN")
_TRANSIENT = re.compile(r"could not be reached|timed? ?out|did not end in|HTTP (?:429|5\d\d)|unreachable|"
                        r"connection (?:refused|reset)|temporar", re.IGNORECASE)
_POLICY = re.compile(r"policy gate refused|policy_invalid|budget|rate limit|over (?:the|its) (?:cap|limit)", re.IGNORECASE)
_GRADE_RANK = {g: i for i, g in enumerate(GRADE_NAMES)}


@dataclass
class OpsContext:
    """What the checks may read and write: each a factory of a store the check opens and closes, or None."""

    store_factory: Callable[[], Any] | None = None  # the checkpoint store (runs, steps, events)
    work_factory: Callable[[], Any] | None = None  # the task board
    facts_factory: Callable[[], Any] | None = None  # the runtime facts
    dispatcher: Any = None  # resumes and starts runs for recovery_attempt
    workbench_factory: Callable[[], Any] | None = None  # agents, providers, models (topology-route, spec 0048)
    clock: Callable[[], datetime.datetime] = lambda: datetime.datetime.now(datetime.timezone.utc)
    sleep: Callable[[float], None] = time.sleep


class OpsExecutor:
    """A run's script executor with the operational checks in front (the module says how)."""

    def __init__(self, inner: Any, context: OpsContext, *, dry_run: bool) -> None:
        self.inner = inner
        self.context = context
        self.dry_run = dry_run
        bound = getattr(inner, "bound_checks", None)
        if bound is not None:
            self.bound_checks = frozenset(bound) | OPS_CHECKS

    def redaction_values(self) -> tuple:
        return tuple(getattr(self.inner, "redaction_values", lambda: ())() or ())

    def execute(self, request: NodeRequest) -> NodeResult:
        if request.kind != "script" or request.check not in OPS_CHECKS:
            return self.inner.execute(request)
        try:
            verdict, output = getattr(self, "_" + request.check)(request)
        except _Blocked as exc:
            verdict, output = "BLOCKED", {"error": str(exc)}
        except (WorkbenchError, WorkbenchInvalid, WorkbenchConflict, WorkbenchNotFound) as exc:
            verdict, output = "BLOCKED", {"error": f"a store refused the check ({exc.__class__.__name__})"}
        return NodeResult("ok", verdict, {"check": request.check, "dry_run": self.dry_run, **output})

    # --- spec 0050: a plan checked and put on the board ----------------------------------------------------------------

    def _task_dag_valid(self, request: NodeRequest) -> tuple[str, dict]:
        plan, source = self._find_plan(request)
        if plan is None:
            if self.dry_run:  # a dry run's stub planner writes no plan: the walk is checked, not a plan
                return "PASS", {"simulated": True, "plan_source": None,
                                "note": "no structured plan in the inputs or the planner's reply; a dry run walks on"}
            return "FAIL", {"plan_source": None, "error": "no structured plan: give inputs.plan, or the planner replies "
                            "with a fenced json block {\"title\", \"tasks\": [...]}"}
        problems = validate_plan(plan)
        out = {"plan_source": source, "tasks": len(plan.get("tasks") or []) if isinstance(plan, dict) else 0}
        if problems:
            return "FAIL", {**out, "problems": problems[:LISTED]}
        waves, _ = topological_waves([{"id": t["key"], "depends_on": t.get("depends_on", [])} for t in plan["tasks"]])
        return "PASS", {**out, "waves": [[t["id"] for t in w] for w in waves][:LISTED]}

    def deliver(self, request: NodeRequest, action: str) -> dict | None:
        """The runner's deliver hook (spec 0050): `publish_task_graph` (plan-decompose-loop's deliver_plan node) puts
        the run's plan on the board as an epic and its sub-tasks with their depends_on, once per run (the ids come from
        the run id: a delivery tried again creates nothing). A dry run creates nothing and says what it would. Any
        other action is not this module's (None)."""
        if action in INGEST_ACTIONS:
            return self._ingest_facts(request, action)
        if action in PR_ACTIONS and request.inputs.get("pr_connector") is not None:
            return self._queue_pull_request(request, action)
        if action not in PLAN_ACTIONS and not action.startswith("deliver_plan"):
            return None
        plan, source = self._find_plan(request)
        base = {"action": action, "plan_source": source, "dry_run": self.dry_run}
        if plan is None:
            if self.dry_run:
                return {**base, "applied": False, "would_create": [], "note": "no structured plan to put on the board"}
            raise DeliveryFailed("no structured plan to put on the board")
        problems = validate_plan(plan)
        if problems:
            if self.dry_run:
                return {**base, "applied": False, "would_create": [], "problems": problems[:LISTED]}
            raise DeliveryFailed("the plan is not valid: " + "; ".join(problems[:5]))
        rows = plan_tasks(plan, request.run_id)
        listed = [{"id": r["id"], "title": r["title"], "depends_on": r.get("depends_on", [])} for r in rows][:LISTED + 1]
        if self.dry_run:
            return {**base, "applied": False, "epic_id": rows[0]["id"], "would_create": listed}
        if self.context.work_factory is None:  # a server with no board delivers as before, and says so
            return {**base, "applied": False, "epic_id": rows[0]["id"], "would_create": listed,
                    "note": "no task board on this server: nothing was put on the board"}
        with contextlib.closing(self.context.work_factory()) as board:
            existing = board.get_task(rows[0]["id"])
            if existing is not None:
                if existing.get("run_id") != request.run_id:
                    raise DeliveryFailed("the epic's id is taken by another task")
                return {**base, "applied": True, "epic_id": rows[0]["id"], "created": [],
                        "already_delivered": [r["id"] for r in rows][:LISTED + 1]}
            with board.atomic():  # all or nothing: a refused sub-task undoes the epic too
                for row in rows:
                    board.create_task(row)
        for row in rows:  # spec 0056: each task the delivery created, for a rollback
            self._effect(request, "task_created", f"task:{row['id']}", {"title": row["title"][:200],
                                                                       "epic_id": rows[0]["id"]})
        out = {**base, "applied": True, "epic_id": rows[0]["id"], "created": [r["id"] for r in rows][:LISTED + 1],
               "edges": sum(len(r.get("depends_on", [])) for r in rows)}
        if _flag(request.inputs.get("start_dag")):
            out["dag_run"] = self._start_dag(request, rows[0]["id"])
        return out

    def _queue_pull_request(self, request: NodeRequest, action: str) -> dict:
        """Spec 0059: the run's pull request queued for a person's approval (create_pr), once per run; never opened."""
        inputs = request.inputs
        params = {k: inputs[k] for k in ("owner", "repo", "head", "base", "title") if inputs.get(k) is not None}
        if inputs.get("pr_body") is not None:
            params["body"] = inputs["pr_body"]
        if inputs.get("draft") is not None:
            params["draft"] = inputs["draft"] is True or _flag(inputs["draft"])
        base = {"action": action, "connector_id": inputs.get("pr_connector"), "dry_run": self.dry_run, "applied": False}
        if self.dry_run:
            return {**base, "queued": False, "would_queue": {"action": "create_pr", "params": sorted(params)}}
        if self.context.workbench_factory is None:
            raise DeliveryFailed("no workbench store on this server: the pull request cannot be queued")
        from .connector_exec import ConnectorExecutor, ConnectorRefused  # here: connector_exec is heavier to import

        try:
            with contextlib.closing(self.context.workbench_factory()) as store:
                ran = ConnectorExecutor().execute(store, str(inputs["pr_connector"]),
                                                  {"action": "create_pr", "params": params}, actor=ACTOR,
                                                  run_id=request.run_id)
        except ConnectorRefused as exc:
            raise DeliveryFailed(f"the pull request was not queued ({exc.code})") from None
        except WorkbenchNotFound:
            raise DeliveryFailed("pr_connector names no saved connector") from None
        approval_id = ran["data"]["approval_id"]
        self._effect(request, "connector_call", f"approval:{approval_id}",
                     {"action": "create_pr", "queued": True, "connector_id": ran["connector_id"]},
                     status="recorded", key="queued")
        return {**base, "queued": True, "approval_id": approval_id, "approval_status": ran["data"]["approval_status"]}

    def _start_dag(self, request: NodeRequest, epic_id: str) -> dict:
        """Spec 0056: with inputs.start_dag, a delivered plan's epic is run at once by task-dag-execute with child
        runs (inputs.child_graph, default pr-review-loop.json; inputs.max_parallel), a child run of this one. A refusal
        is reported and never undoes the delivery: Run Task DAG on /work starts it later."""
        dispatcher = self.context.dispatcher
        dag_run = "dagof-" + sha256_hex([request.run_id, epic_id])[:20]
        if dispatcher is None:
            return {"run_id": None, "refused": "no dispatcher on this server"}
        from .dispatch import DispatchRefused  # here: dispatch imports this module

        child = request.inputs.get("child_graph")
        inputs = {"parent_task_id": epic_id, "dispatch_child_runs": "true",
                  "child_graph": child if isinstance(child, str) and PLAN_GRAPH.match(child) else "pr-review-loop.json",
                  "max_parallel": str(_whole(request.inputs.get("max_parallel"), MAX_PARALLEL_DEFAULT, 1,
                                             MAX_PARALLEL_MAX))}
        try:
            _start_child(dispatcher, {"graph": "task-dag-execute.json", "run_id": dag_run, "inputs": inputs,
                                      "dry_run": self.dry_run}, request.run_id)
        except DispatchRefused as exc:
            if not (exc.status == 409 and "already exists" in exc.message):
                return {"run_id": dag_run, "refused": f"{exc.status}: {exc.message}"}
        self._effect(request, "child_run", f"run:{dag_run}", {"graph": "task-dag-execute.json", "epic_id": epic_id})
        return {"run_id": dag_run, "graph": "task-dag-execute.json", "child_graph": inputs["child_graph"]}

    # --- spec 0056: the effect ledger, and verified facts ---------------------------------------------------------------

    def _effect(self, request: NodeRequest, kind: str, target: str, payload: dict, *, status: str = "applied",
                key: Any = None) -> str | None:
        """One effect of this run in its ledger, once; None (never a failed step) when the store keeps no ledger."""
        if self.context.store_factory is None or self.dry_run:
            return None
        try:
            with contextlib.closing(self.context.store_factory()) as store:
                row = store.record_effect(request.run_id, kind, target[:300], payload,
                                          step_id=f"{request.node_id}:r{request.round_num}", status=status, key=key)
        except Exception:  # noqa: BLE001 - an older store has no ledger: the effect still happened
            return None
        return row["effect_id"] if row else None

    def _ingest_facts(self, request: NodeRequest, action: str) -> dict:
        """`ingest_facts`: the run's verified result as runtime facts, all or none, each deduplicated by its content."""
        facts, sources = self._facts_to_ingest(request)
        base = {"action": action, "dry_run": self.dry_run, "sources": sources}
        listed = [{k: f[k] for k in ("subject", "predicate", "object", "trust_grade")} for f in facts][:LISTED]
        if not facts:
            return {**base, "applied": False, "asserted": [], "note": "no fact to ingest"}
        if self.dry_run:
            return {**base, "applied": False, "would_assert": listed}
        if self.context.facts_factory is None:
            return {**base, "applied": False, "would_assert": listed,
                    "note": "no runtime facts store on this server: nothing was asserted"}
        from .runtime_facts import FactInvalid

        try:
            with contextlib.closing(self.context.facts_factory()) as store:
                done = store.ingest_facts(facts, run_id=request.run_id)
        except FactInvalid as exc:
            raise DeliveryFailed("a fact does not fit the ontology: " + "; ".join(e["message"] for e in exc.errors[:5]))
        written = set(done["asserted"])
        for fact in facts:
            fact_id = _ingest_id(fact)
            if fact_id in written:
                self._effect(request, "fact_asserted", f"fact:{fact_id}", {"subject": fact["subject"],
                                                                          "predicate": fact["predicate"]}, key=fact_id)
        return {**base, "applied": True, "asserted": done["asserted"][:LISTED], "duplicates": done["duplicates"][:LISTED],
                "facts": listed}

    def _facts_to_ingest(self, request: NodeRequest) -> tuple[list[dict], list[str]]:
        """The facts a delivery ingests, each with its evidence's sha256: the eval result this run measured (one
        `verdict` per graph or suite task, measured_live, the run's receipt its evidence), `inputs.facts` and the last
        fenced {"facts": [...]} a worker of this run replied (inferred, unless they name not_tested)."""
        out: list[dict] = []
        sources: list[str] = []
        measured = self._last_output(request.run_id, "eval_passk")
        for group in (measured.get("graphs") or [])[:LISTED]:
            if not isinstance(group, dict) or not isinstance(group.get("graph_id"), str):
                continue
            slug = re.sub(r"[^A-Za-z0-9._:/@+-]", "-", group["graph_id"])[:60]
            obj = (f"pass@1 {group.get('pass_at_1')}; pass@k {group.get('pass_at_k')}; pass^k {group.get('pass_hat_k')}"
                   f"; n {group.get('n')}; c {group.get('c')}; assisted {group.get('assisted', 0)}; k {measured.get('k')}")
            if group.get("inputs_sha256"):
                obj += f"; inputs_sha256 {str(group['inputs_sha256'])[:16]}"
            out.append({"subject": f"loop-run:{request.run_id[:60]}/{slug}", "predicate": "verdict", "object": obj,
                        "trust_grade": "measured_live" if not self.dry_run else "not_tested",
                        "evidence_kind": "run_receipt"})
        if out:
            sources.append("eval_passk")
        claimed = _fact_list(request.inputs.get("facts"))
        if claimed:
            sources.append("inputs.facts")
        else:
            claimed = self._replied_facts(request)
            if claimed:
                sources.append("worker reply")
        for fact in claimed:
            grade = fact.get("trust_grade") if fact.get("trust_grade") in ("inferred", "not_tested") else "inferred"
            out.append({"subject": fact.get("subject"), "predicate": fact.get("predicate"), "object": fact.get("object"),
                        "trust_grade": grade, "evidence_kind": "inferred"})
        for fact in out:
            fact["evidence_sha256"] = sha256_hex({"run_id": request.run_id, "subject": fact["subject"],
                                                  "predicate": fact["predicate"], "object": fact["object"]})
        return out[:200], sources

    def _replied_facts(self, request: NodeRequest) -> list[dict]:
        if self.context.store_factory is None:
            return []
        with contextlib.closing(self.context.store_factory()) as store:
            steps = store.steps(request.run_id) if store.get_run(request.run_id) is not None else []
        for step in reversed(steps):
            out = step.output if isinstance(step.output, dict) else {}
            if step.status == "ok" and step.verdict is None and isinstance(out.get("summary"), str):
                for raw in reversed(_PLAN_FENCE.findall(out["summary"])):
                    found = _fact_list(raw)
                    if found:
                        return found
        return []

    def _find_plan(self, request: NodeRequest) -> tuple[dict | None, str | None]:
        """The run's plan: inputs.plan (a JSON string), else the last fenced json plan a worker of this run replied."""
        plan = find_plan(request.inputs.get("plan"))
        if plan is not None:
            return plan, "inputs.plan"
        if request.inputs.get("plan") is not None:
            return {"invalid": True}, "inputs.plan"  # named but not a plan: validate_plan says why
        if self.context.store_factory is None:
            return None, None
        with contextlib.closing(self.context.store_factory()) as store:
            steps = store.steps(request.run_id) if store.get_run(request.run_id) is not None else []
        for step in reversed(steps):
            out = step.output if isinstance(step.output, dict) else {}
            if step.status == "ok" and step.verdict is None and isinstance(out.get("summary"), str):
                found = find_plan(out["summary"])
                if found is not None:
                    return found, f"step {step.step_index} ({step.node_id})"
        return None, None

    # --- spec 0050: pass@1, pass@k and pass^k over the recorded runs ----------------------------------------------------

    def _eval_passk(self, request: NodeRequest) -> tuple[str, dict]:
        """scheduled-eval-loop's run_suite: the ended runs of the last `window_days` (of the 50 last changed), dry runs
        left out unless `include_dry_runs`, grouped by graph; pass@1, pass@k and pass^k each; a regression is a graph
        whose pass^k fell more than `tolerance` below the baseline (inputs.baseline, a JSON object of graph id to
        pass^k, else the last delivered run of this graph's own numbers). PASS with none, FAIL with any."""
        if self.context.store_factory is None:
            raise _Blocked("no checkpoint store")
        if request.inputs.get("suite") is not None:
            return self._eval_trials(request)
        k = _whole(request.inputs.get("k"), EVAL_K_DEFAULT, 1, 20)
        window = _whole(request.inputs.get("window_days"), EVAL_WINDOW_DEFAULT, 1, 365)
        tolerance = _fraction(request.inputs.get("tolerance"), EVAL_TOLERANCE_DEFAULT)
        with_dry = _flag(request.inputs.get("include_dry_runs"))
        since = self.context.clock() - datetime.timedelta(days=window)
        samples: list[tuple[str, str, bool]] = []
        previous: dict | None = None
        with contextlib.closing(self.context.store_factory()) as store:
            me = store.get_run(request.run_id)
            own_graph = me.graph_id if me is not None else None
            for summary in store.list_runs(50):
                if summary["run_id"] == request.run_id:
                    continue
                run = store.get_run(summary["run_id"])
                if run is None:
                    continue
                if run.graph_id == own_graph:
                    if previous is None and run.status == "DELIVERED":
                        previous = next((s.output for s in reversed(store.steps(run.run_id))
                                         if isinstance(s.output, dict) and s.output.get("check") == "eval_passk"
                                         and s.status == "ok"), None)
                        previous = {**previous, "run_id": run.run_id} if previous else None
                    continue
                when = _when(summary.get("created_at"))
                if run.status not in ENDED_STATUSES or (run.dry_run and not with_dry) or when is None or when < since:
                    continue
                samples.append((run.graph_id, run.status, _assisted(store.events(run.run_id))))
        metrics = eval_metrics(samples, k)
        baseline, baseline_source = _baseline(request.inputs.get("baseline"), previous)
        if baseline is None:
            return "FAIL", {"error": "inputs.baseline is a JSON object of graph id to a number from 0 to 1"}
        found = regressions(metrics, baseline, tolerance)
        out = {"k": k, "window_days": window, "tolerance": tolerance, "include_dry_runs": with_dry,
               "runs": len(samples), "graphs": metrics[:LISTED], "baseline_source": baseline_source,
               "regressions": found[:LISTED], "mode": "recorded_runs", "estimator": "unbiased: pass@k = 1 - "
               "C(n-c,k)/C(n,k); pass^k = C(c,k)/C(n,k); c counts autonomous deliveries only, a run a person answered "
               "is `assisted`"}
        return ("FAIL" if found else "PASS"), out

    def _eval_trials(self, request: NodeRequest) -> tuple[str, dict]:
        """Spec 0056: real repeated trials of a fixed suite. Each task of inputs.suite (a JSON list of at most
        EVAL_SUITE_MAX {"graph", "inputs"?, "id"?}) is run `trials` times (n, default k, at most EVAL_TRIALS_MAX) as
        child runs of this one, each trial's inputs exactly the task's, so every trial's receipt has the task's
        inputs_sha256; dry trials unless `trials_dry_run` is false on a live run. While any trial is going the run
        parks; then per task n, c (autonomous deliveries), assisted (delivered after a person's answer), pass@1,
        unbiased pass@k and pass^k, and the plug-in (c/n)^k, judged against the baseline as the recorded mode is."""
        suite, problem = _suite(request.inputs.get("suite"))
        if problem:
            return "FAIL", {"mode": "trials", "error": problem}
        k = _whole(request.inputs.get("k"), EVAL_K_DEFAULT, 1, EVAL_TRIALS_MAX)
        n = _whole(request.inputs.get("trials"), k, 1, EVAL_TRIALS_MAX)
        if k > n:
            return "FAIL", {"mode": "trials", "error": f"k ({k}) is at most the trials per task ({n})"}
        tolerance = _fraction(request.inputs.get("tolerance"), EVAL_TOLERANCE_DEFAULT)
        trials_dry = self.dry_run or request.inputs.get("trials_dry_run", "true") != "false"
        dispatcher = self.context.dispatcher
        if dispatcher is None:
            raise _Blocked("no dispatcher on this server: trials start through serve's --graphs-dir")
        from .dispatch import DispatchRefused  # here: dispatch imports this module

        refused, started, never = [], [], set()
        with contextlib.closing(self.context.store_factory()) as store:  # type: ignore[misc]
            existing = {c["run_id"]: c["status"] for c in store.child_runs(request.run_id)}
        full = False
        for index, task in enumerate(suite):
            for trial in range(n):
                trial_id = trial_run_id(request.run_id, index, trial)
                if trial_id in existing or full:
                    continue
                try:
                    _start_child(dispatcher, {"graph": task["graph"], "run_id": trial_id, "inputs": task["inputs"],
                                              "dry_run": trials_dry}, request.run_id)
                except DispatchRefused as exc:
                    if exc.status == 409 and "already exists" in exc.message:
                        continue
                    refused.append({"task": task["id"], "trial": trial, "refused": f"{exc.status}: {exc.message}"})
                    if exc.status in (429, 503):
                        full = True  # the server is full: the rest start when the run is woken
                    else:
                        never.add(trial_id)  # an invalid graph or input: this trial never runs
                    continue
                started.append(trial_id)
                self._effect(request, "child_run", f"run:{trial_id}", {"graph": task["graph"], "task": task["id"],
                                                                         "trial": trial, "dry_run": trials_dry})
        with contextlib.closing(self.context.store_factory()) as store:  # type: ignore[misc]
            runs = {tid: store.get_run(tid) for i in range(len(suite)) for tid in
                    (trial_run_id(request.run_id, i, t) for t in range(n))}
            assisted = {tid: _assisted(store.events(tid)) for tid, run in runs.items()
                        if run is not None and run.status in ENDED_STATUSES}
        going = sorted(tid for tid, run in runs.items() if tid not in never and (
            run is None or run.status in CHILD_WAIT_STATUSES))
        if going:
            raise ParkRun(going, f"{len(going)} trial run(s) are still going or waiting for a slot")
        groups = []
        for index, task in enumerate(suite):
            ids = [trial_run_id(request.run_id, index, t) for t in range(n)]
            ended = [runs[t] for t in ids if runs[t] is not None and runs[t].status in ENDED_STATUSES]
            paused = sum(1 for t in ids if runs[t] is not None and runs[t].status == "PAUSED_ASK")
            c = sum(1 for r in ended if r.status == "DELIVERED" and not assisted.get(r.run_id))
            helped = sum(1 for r in ended if r.status == "DELIVERED" and assisted.get(r.run_id))
            m = len(ended) + paused  # a trial waiting on a person counts as one that did not pass on its own
            at_k, hat_k = pass_at_k(m, c, k), pass_hat_k(m, c, k)
            groups.append({"graph_id": task["id"], "graph": task["graph"], "inputs_sha256": task["inputs_sha256"],
                           "n": m, "c": c, "assisted": helped, "awaiting_answer": paused,
                           "pass_at_1": round(c / m, 4) if m else None,
                           "pass_at_k": None if at_k is None else round(at_k, 4),
                           "pass_hat_k": None if hat_k is None else round(hat_k, 4),
                           "p_hat_pow_k": round((c / m) ** k, 4) if m else None,
                           "trial_run_ids": ids})
        baseline, baseline_source = _baseline(request.inputs.get("baseline"), None)
        if baseline is None:
            return "FAIL", {"mode": "trials", "error": "inputs.baseline is a JSON object of task id to a number from 0 to 1"}
        found = regressions([g for g in groups if g["pass_at_1"] is not None], baseline, tolerance)
        out = {"mode": "trials", "k": k, "trials": n, "trials_dry_run": trials_dry, "tasks": len(suite),
               "runs": sum(g["n"] for g in groups), "graphs": groups[:LISTED], "baseline_source": baseline_source,
               "regressions": found[:LISTED], "refused": refused[:LISTED], "tolerance": tolerance,
               "estimator": "unbiased over n fixed-task trials: pass@k = 1 - C(n-c,k)/C(n,k); pass^k = C(c,k)/C(n,k); "
               "p_hat_pow_k = (c/n)^k; c counts autonomous deliveries, assisted ones are apart"}
        if refused and not any(g["n"] for g in groups):
            return "BLOCKED", out
        return ("FAIL" if found else "PASS"), out

    # --- spec 0057: provenance-loop, hook-loop and zeroshot-loop ----------------------------------------------------

    def _provenance_tags(self, request: NodeRequest) -> tuple[str, dict]:
        """Every claim (inputs.claims, else the auditor's last fenced {"claims": [...]}) has one of the four tags;
        measured_live and sourced name their source, inferred its basis; not_tested is counted, and FAILs only with
        inputs.require_tested. A dry run with no claims walks on."""
        claims, source = self._claims(request)
        if not claims:
            if self.dry_run:
                return "PASS", {"simulated": True, "claims_source": None, "note": "no claims to check in a dry run"}
            return "FAIL", {"claims_source": None, "error": 'no claims: the auditor replies with a fenced json '
                            '{"claims": [{"claim", "tag", "source", "basis"}]}, or give inputs.claims'}
        strict = _flag(request.inputs.get("require_tested"))
        counts = {t: 0 for t in PROVENANCE_TAGS}
        problems, flagged = [], []
        for i, c in enumerate(claims[:CLAIMS_MAX]):
            where = f"claim {i + 1}"
            if not isinstance(c, dict):
                problems.append(f"{where}: not an object with a claim and a tag")
                continue
            text, tag = c.get("claim"), c.get("tag")
            if not isinstance(text, str) or not text.strip():
                problems.append(f"{where}: no claim text")
                continue
            if tag not in PROVENANCE_TAGS:
                problems.append(f"{where}: the tag is not one of {', '.join(PROVENANCE_TAGS)}")
                continue
            counts[tag] += 1
            if tag in ("measured_live", "sourced") and not (isinstance(c.get("source"), str) and c["source"].strip()):
                problems.append(f"{where}: {tag} names no source")
            elif tag == "inferred" and not (isinstance(c.get("basis"), str) and c["basis"].strip()):
                problems.append(f"{where}: inferred names no basis")
            elif tag == "not_tested":
                flagged.append(text[:200])
                if strict:
                    problems.append(f"{where}: not_tested, and inputs.require_tested is true")
        out = {"claims_source": source, "claims": len(claims), "tags": counts, "not_tested": flagged[:LISTED],
               "problems": problems[:LISTED], "require_tested": strict}
        return ("FAIL" if problems else "PASS"), out

    def _claims(self, request: NodeRequest) -> tuple[list[dict], str | None]:
        given = _json_list(request.inputs.get("claims"), "claims")
        if given:
            return given, "inputs.claims"
        for step in reversed(self._own_steps(request)):
            out = step.output if isinstance(step.output, dict) else {}
            if step.status == "ok" and step.verdict is None and isinstance(out.get("summary"), str):
                for raw in reversed(_PLAN_FENCE.findall(out["summary"])):
                    found = _json_list(raw, "claims")
                    if found:
                        return found, f"step {step.step_index} ({step.node_id})"
        return [], None

    def _hook_static(self, request: NodeRequest) -> tuple[str, dict]:
        """hook-loop's static hooks over the change: inputs.diff (unified) has no conflict marker or debugger call
        added and no secret-looking literal (the validator's V08 patterns); every changed file (inputs.changed_files,
        comma-separated, else the run's own) is under one of inputs.allowed_paths (when given) and none of
        inputs.forbidden_paths."""
        from .validator import SECRET_PATTERNS

        diff = request.inputs.get("diff")
        files = self._changed(request)
        if not isinstance(diff, str) and not files:
            if self.dry_run:
                return "PASS", {"simulated": True, "note": "no diff or changed files to check in a dry run"}
            raise _Blocked("nothing to check: give inputs.diff or the run's changed files")
        diff = diff if isinstance(diff, str) else ""
        findings = []
        for what, pattern in _LINT:
            if pattern.search(diff):
                findings.append({"hook": "lint", "finding": what})
        added = "\n".join(line[1:] for line in diff.splitlines() if line.startswith("+") and not line.startswith("+++"))
        for what, pattern in SECRET_PATTERNS:
            if pattern.search(added) or any(pattern.search(f) for f in files):
                findings.append({"hook": "secret", "finding": f"a {what} looks to be added"})
        allowed, forbidden = _paths(request.inputs.get("allowed_paths")), _paths(request.inputs.get("forbidden_paths"))
        for path in files:
            if allowed and not any(_under(path, a) for a in allowed):
                findings.append({"hook": "boundary", "finding": f"{path} is outside the allowed paths"})
            if any(_under(path, f) for f in forbidden):
                findings.append({"hook": "boundary", "finding": f"{path} is in a forbidden path"})
        out = {"files": len(files), "diff_lines": diff.count("\n"), "hooks": ["lint", "secret", "boundary"],
               "findings": findings[:LISTED]}
        return ("FAIL" if findings else "PASS"), out

    def _hook_rollback(self, request: NodeRequest) -> tuple[str, dict]:
        """hook-loop's rollback, drafted and recorded, never run: `git revert` of inputs.base_sha..inputs.head_sha,
        or, with no commit named, discarding the working tree's change."""
        base, head = request.inputs.get("base_sha"), request.inputs.get("head_sha")
        sha = re.compile(r"^[0-9a-f]{7,64}$")
        if base is not None or head is not None:
            if not (isinstance(base, str) and sha.match(base) and isinstance(head, str) and sha.match(head)):
                return "FAIL", {"error": "base_sha and head_sha are both commit ids, or neither is given"}
            plan = [["git", "revert", "--no-edit", f"{base}..{head}"]]
        else:
            plan = [["git", "restore", "--staged", "--worktree", "--", "."]]
        receipt = {"format": "loop-engine-hook-rollback/v1", "run_id": request.run_id, "plan": plan, "executed": False,
                   "why": "the hooks still failed after the repairs"}
        receipt["receipt_sha256"] = sha256_hex(receipt)
        recorded = self._effect(request, "rollback", f"hook:{request.run_id}", receipt, status="recorded",
                                key="hook_rollback")
        return "PASS", {**receipt, "receipt_effect_id": recorded}

    def _diff_scope(self, request: NodeRequest) -> tuple[str, dict]:
        """zeroshot-loop's scope gate: every changed file (inputs.changed_files, else the run's own) matches the
        declared scope (inputs.scope, comma-separated paths or globs, else the planner's fenced {"scope": [...]}), and
        there are at most inputs.max_files of them."""
        import fnmatch

        scope = _paths(request.inputs.get("scope"))
        source = "inputs.scope" if scope else None
        if not scope:
            for step in reversed(self._own_steps(request)):
                out = step.output if isinstance(step.output, dict) else {}
                if step.status == "ok" and step.verdict is None and isinstance(out.get("summary"), str):
                    for raw in reversed(_PLAN_FENCE.findall(out["summary"])):
                        found = _json_list(raw, "scope")
                        if found and all(isinstance(x, str) for x in found):
                            scope, source = [x.strip() for x in found if x.strip()][:LISTED], f"step {step.step_index}"
                            break
                if scope:
                    break
        files = self._changed(request)
        cap = _whole(request.inputs.get("max_files"), SCOPE_FILES_DEFAULT, 1, 500)
        if not scope:
            if self.dry_run:
                return "PASS", {"simulated": True, "scope_source": None, "note": "no declared scope in a dry run"}
            return "FAIL", {"scope_source": None, "error": 'the plan declares no scope: a fenced json {"scope": [...]} '
                            "or inputs.scope"}
        outside = [f for f in files if not any(_under(f, s) or fnmatch.fnmatchcase(f, s) for s in scope)]
        out = {"scope_source": source, "scope": scope[:LISTED], "files": len(files), "max_files": cap,
               "outside_scope": outside[:LISTED]}
        if len(files) > cap:
            out["too_many_files"] = True
        return ("FAIL" if outside or len(files) > cap else "PASS"), out

    def _changed(self, request: NodeRequest) -> list[str]:
        given = _paths(request.inputs.get("changed_files"))
        if given or self.context.store_factory is None:
            return given
        with contextlib.closing(self.context.store_factory()) as store:
            run = store.get_run(request.run_id)
        return list(run.changed_files) if run is not None else []

    def _own_steps(self, request: NodeRequest) -> list:
        if self.context.store_factory is None:
            return []
        with contextlib.closing(self.context.store_factory()) as store:
            return store.steps(request.run_id) if store.get_run(request.run_id) is not None else []

    # --- spec 0062 (RT-COMMUNICATION): messages between running runs ------------------------------------------------

    def _send_message(self, request: NodeRequest) -> tuple[str, dict]:
        """One typed message from this run, while it runs, to inputs.peer_run_id, which must still be going (RUNNING,
        PAUSED_ASK or WAITING_CHILDREN): spec 0057's agent_messages row and a metadata-only `agent_message` event on
        both timelines (raw inputs.message stays in payload.body, never copied into timeline events).
        inputs.message_channel (default `default`), inputs.message_type (default `note`) and inputs.message (its
        body, at most MESSAGE_SUMMARY_MAX characters). Sent once per node and round: a step run again adds nothing.
        A dry run sends nothing and says what it would."""
        if self.context.store_factory is None:
            raise _Blocked("no run store on this server")
        peer = request.inputs.get("peer_run_id")
        if not isinstance(peer, str) or not RUN_ID.match(peer) or peer == request.run_id:
            return "FAIL", {"error": "inputs.peer_run_id names no other run"}
        channel = _input_text(request, "message_channel", "default", 64)
        message_type = _input_text(request, "message_type", "note", 64)
        body = _input_text(request, "message", f"{request.node_id} of run {request.run_id} (round "
                                                f"{request.round_num})", MESSAGE_SUMMARY_MAX)
        out = {"to_run_id": peer, "channel": channel, "message_type": message_type}
        with contextlib.closing(self.context.store_factory()) as store:
            target = store.get_run(peer)
            if target is None or target.status not in PEER_ACTIVE:
                return "FAIL", {**out, "peer_status": getattr(target, "status", None),
                                "error": "the peer run is not running: a message goes only to a run still going"}
            if self.dry_run:
                return "PASS", {**out, "applied": False, "peer_status": target.status, "would_send": True}
            try:
                row, created = store.send_agent_message(
                    request.run_id, peer, {"body": body, "node": request.node_id, "round": request.round_num},
                    channel=channel, message_type=message_type, from_agent=_agent_of(request),
                    to_agent=_text_or_none(target.inputs.get("assignee_agent_id")),
                    key=[request.node_id, request.round_num])
            except CheckpointError as exc:  # the store's own sentence: a field it refused, never a value
                return "FAIL", {**out, "error": str(exc)}
        return "PASS", {**out, "applied": True, "message_id": row["message_id"], "created": created,
                        "peer_status": target.status}

    def _read_messages(self, request: NodeRequest) -> tuple[str, dict]:
        """This run's messages not yet acknowledged on inputs.message_channel (default `default`), waiting up to
        inputs.wait_seconds (default WAIT_DEFAULT, at most WAIT_MAX) for the first while the run goes on. Each one read
        is acknowledged, which is an `agent_message` ack event on this run's timeline: ids, channel and runs only,
        never the payload. The step's output is the same metadata. PASS when at least one came, else FAIL. A dry run
        reads and acknowledges nothing."""
        if self.context.store_factory is None:
            raise _Blocked("no run store on this server")
        channel = _input_text(request, "message_channel", "default", 64)
        wait = _whole(request.inputs.get("wait_seconds"), WAIT_DEFAULT, 0, WAIT_MAX)
        if self.dry_run:
            return "PASS", {"channel": channel, "applied": False, "would_read": True}
        deadline = time.monotonic() + wait
        while True:
            with contextlib.closing(self.context.store_factory()) as store:
                found = store.agent_messages(request.run_id, direction="in", channel=channel, unacked=True)
                for m in found:
                    store.ack_agent_message(m["message_id"], request.run_id)
            if found or time.monotonic() >= deadline:
                break
            self.context.sleep(0.2)
        seen = [{"message_id": m["message_id"], "from_run_id": m["from_run_id"], "from_agent": m["from_agent"],
                 "message_type": m["message_type"]} for m in found]
        out = {"channel": channel, "applied": True, "received": len(seen), "messages": seen[:LISTED]}
        return ("PASS" if seen else "FAIL"), out

    # --- G-Exec: the task DAG ----------------------------------------------------------------------------------------

    def _task_dag_plan(self, request: NodeRequest) -> tuple[str, dict]:
        parent, children = self._dag(request)
        waves, cycle = topological_waves(children)
        out = {"parent_task_id": parent["id"], "subtasks": len(children), "max_parallel": _max_parallel(request),
               "waves": [[t["id"] for t in w] for w in waves][:LISTED]}
        if cycle:
            return "FAIL", {**out, "cycle": cycle[:LISTED], "error": "the sub-tasks' depends_on close a cycle"}
        return "PASS", out

    def _task_dag_dispatch(self, request: NodeRequest) -> tuple[str, dict]:
        parent, children = self._dag(request)
        cap = _max_parallel(request)
        children_runs = _flag(request.inputs.get("dispatch_child_runs"))
        if self.dry_run:
            chunk = _dry_chunks(children, cap)
            wave = chunk[request.round_num - 1] if request.round_num <= len(chunk) else []
            out = {"parent_task_id": parent["id"], "applied": False, "round": request.round_num,
                   "would_dispatch": [t["id"] for t in wave]}
            if children_runs:
                out["would_start"] = [{"task_id": t["id"], "graph": _child_graph(t, request),
                                       "run_id": child_run_id(request.run_id, t["id"]), **self._assignment(t)}
                                      for t in wave]
            return ("PASS" if wave else "FAIL"), out
        if children_runs:
            return self._dispatch_children(request, parent, children, cap)
        order = {t["id"]: i for i, t in enumerate(t for w in topological_waves(children)[0] for t in w)}
        in_flight = [t for t in children if t["status"] in ("in_progress", "review")]
        ready = sorted((t for t in children if _dispatchable(t, children, self._statuses(request, children))),
                       key=lambda t: (order.get(t["id"], 0), t["priority"], t["id"]))
        slots = max(0, cap - len(in_flight))
        dispatched = []
        with contextlib.closing(self.context.work_factory()) as board:  # type: ignore[misc]
            for task in ready[:slots]:
                board.update_task(task["id"], {"expected_version": task["version"], "status": "in_progress",
                                               "run_id": request.run_id, "actor": ACTOR})
                board.comment(task["id"], {"actor": ACTOR, "body": f"Dispatched by task-dag-execute run "
                                                                   f"{request.run_id} (round {request.round_num})."})
                dispatched.append(task["id"])
        out = {"parent_task_id": parent["id"], "applied": True, "round": request.round_num, "dispatched": dispatched,
               "in_flight": [t["id"] for t in in_flight][:LISTED], "ready_left": len(ready) - len(dispatched)}
        return ("PASS" if dispatched else "FAIL"), out

    def _dispatch_children(self, request: NodeRequest, parent: dict, children: list[dict],
                           cap: int) -> tuple[str, dict]:
        """Spec 0050: each ready sub-task, in wave order and up to max_parallel open at once, gets a child run started
        through the dispatcher (POST /runs' own path, so its concurrency cap and pressure gate decide), live, with the
        sub-task in its inputs; only then is the task moved to in_progress and linked to the child (`run_linked`). A
        refusal leaves the task ready and is reported; a 429 or 503 stops the wave there."""
        dispatcher = self.context.dispatcher
        if dispatcher is None:
            raise _Blocked("no dispatcher on this server: child runs start through serve's --graphs-dir")
        from .dispatch import DispatchRefused  # here: dispatch imports this module

        statuses = self._statuses(request, children)
        order = {t["id"]: i for i, t in enumerate(t for w in topological_waves(children)[0] for t in w)}
        in_flight = [t for t in children if t["status"] in ("in_progress", "review")]
        ready = sorted((t for t in children if _dispatchable(t, children, statuses)),
                       key=lambda t: (order.get(t["id"], 0), t["priority"], t["id"]))
        slots = max(0, cap - len(in_flight))
        started, refused = [], []
        for task in ready[:slots]:
            graph = _child_graph(task, request)
            child = child_run_id(request.run_id, task["id"])
            if graph is None:
                refused.append({"task_id": task["id"], "refused": "no graph: label the task graph:<file>.json or give "
                                "inputs.child_graph"})
                continue
            inputs = {"task_id": task["id"], "parent_task_id": parent["id"], "goal": task["title"][:4000],
                      "dag_run_id": request.run_id, **self._assignment(task)}
            try:
                _start_child(dispatcher, {"graph": graph, "run_id": child, "inputs": inputs, "dry_run": False},
                             request.run_id)
            except DispatchRefused as exc:
                if not (exc.status == 409 and "already exists" in exc.message):
                    refused.append({"task_id": task["id"], "graph": graph, "refused": f"{exc.status}: {exc.message}"})
                    if exc.status in (429, 503):
                        break  # the server is full or under pressure: the rest wait for the next wave
                    continue
            with contextlib.closing(self.context.work_factory()) as board:  # type: ignore[misc]
                now = board.get_task(task["id"]) or task
                board.update_task(task["id"], {"expected_version": now["version"], "status": "in_progress",
                                               "run_id": child, "actor": ACTOR})
                board.comment(task["id"], {"actor": ACTOR, "body": f"Child run {child} ({graph}) started by "
                                                                   f"task-dag-execute run {request.run_id} (round "
                                                                   f"{request.round_num})."})
            started.append({"task_id": task["id"], "graph": graph, "run_id": child,
                            "assignee_agent_id": inputs.get("assignee_agent_id")})
            self._effect(request, "child_run", f"run:{child}", {"task_id": task["id"], "graph": graph,
                                                                  "assignee_agent_id": inputs.get("assignee_agent_id")})
        out = {"parent_task_id": parent["id"], "applied": True, "round": request.round_num, "child_runs": True,
               "dispatched": [s_["task_id"] for s_ in started], "started": started[:LISTED],
               "refused": refused[:LISTED], "in_flight": [t["id"] for t in in_flight][:LISTED],
               "ready_left": len(ready) - len(started)}
        return ("PASS" if started else "FAIL"), out

    def _assignment(self, task: dict) -> dict:
        """Spec 0056, the first real use of the agent capability graph: the child run's agent. The task's assignee
        when it is an active workbench agent, else the active agent whose capabilities (its skills, its tools and its
        primary model's capabilities, and its id and role as `role:` labels name them) cover every `cap:` label of the
        task. Spec 0062 ranks those by skills AND reliability (agent_reliability): an agent with a poor record
        (reliability below LOW_RELIABILITY over at least RELIABILITY_MIN_OUTCOMES outcomes) comes after every other,
        then the one covering most of the task's labels, then the more reliable, then by id. String inputs only."""
        required = sorted(lb[4:] for lb in task.get("labels") or [] if lb.startswith("cap:"))
        roles = sorted(lb[5:] for lb in task.get("labels") or [] if lb.startswith("role:"))
        out = {"required_capabilities": ",".join(required)} if required else {}
        agents = self._agents()
        assignee = task.get("assignee_agent_id")
        if assignee and (agents is None or assignee in agents):
            return {**out, "assignee_agent_id": assignee, "agent_selection": "assignee"}
        if not agents or not (required or roles):
            return {**out, "agent_selection": "graph"} if required or roles else out
        record = self._reliability()
        ranked = rank_agents(agents, required, roles, record)
        if not ranked:
            return {**out, "agent_selection": "none_matched"}
        best = ranked[0]
        return {**out, "assignee_agent_id": best["agent_id"], "agent_selection": "capabilities",
                "agent_reliability": f"{best['reliability']:.4f}"}

    def _reliability(self) -> dict[str, dict]:
        """Spec 0062: each agent's record over the newest LIST_MAX runs of loop.runs and loop.steps, as
        {agent_id: {"ok", "outcomes"}}: a settled step whose output names the agent (ok when the step is ok), and an
        ended run started for the agent (inputs.assignee_agent_id; DELIVERED ok, FAILED or ABORTED not). Empty without
        a run store; read once per run (an OpsExecutor is made for each run)."""
        if self.context.store_factory is None:
            return {}
        cache = getattr(self, "_reliability_cache", None)
        if cache is not None:
            return cache
        record: dict[str, dict] = {}

        def count(agent: Any, ok: bool) -> None:
            if isinstance(agent, str) and agent:
                row = record.setdefault(agent, {"ok": 0, "outcomes": 0})
                row["outcomes"] += 1
                row["ok"] += int(ok)

        try:
            with contextlib.closing(self.context.store_factory()) as store:
                for summary in store.list_runs(RELIABILITY_RUNS):
                    for step in store.steps(summary["run_id"]):
                        out = step.output if isinstance(step.output, dict) else {}
                        count(out.get("agent"), step.status == "ok")
                    if summary["status"] in RUN_OUTCOME:
                        run = store.get_run(summary["run_id"])
                        if run is not None:
                            count(run.inputs.get("assignee_agent_id"), RUN_OUTCOME[summary["status"]])
        except Exception:  # noqa: BLE001 - no history to read: every agent keeps the neutral prior
            record = {}
        self._reliability_cache = record
        return record

    def _agents(self) -> dict[str, set[str]] | None:
        """Each active (not paused, not draft) workbench agent's capabilities, or None without a workbench."""
        if self.context.workbench_factory is None:
            return None
        cache = getattr(self, "_agent_cache", None)
        if cache is not None:
            return cache
        try:
            with contextlib.closing(self.context.workbench_factory()) as store:
                models = {m["model_id"]: set(m.get("capabilities") or []) for m in store.list_models()}
                agents = {a["agent_id"]: ({*a.get("skills", []), *a.get("tools", []), a["agent_id"],
                                           *(_role_words(a.get("role")))} | models.get(a.get("primary_model"), set()))
                          for a in store.list_agents() if a.get("status") not in ("paused", "draft")}
        except Exception:  # noqa: BLE001 - no workbench to read: the graph's own agents run the child
            return None
        self._agent_cache = agents
        return agents

    def _settle_children(self, request: NodeRequest, children: list[dict]) -> tuple[list[dict], list[dict]]:
        """Spec 0050, made event-driven by spec 0056: each sub-task linked to a child run this run started (in progress,
        or blocked by an earlier settling) is moved by that run's status: DELIVERED to done, FAILED or ABORTED to
        blocked, PAUSED_ASK to blocked with the child's question named (a comment; it moves again when the child ends).
        While a child is still going (RUNNING, UNKNOWN or itself parked), a served run parks (ParkRun: its slot is let
        go and the dispatcher wakes it when the children stop); with no dispatcher to wake it, it waits up to
        inputs.wait_seconds as before. Answers (the sub-tasks read again, what moved)."""
        if self.context.store_factory is None:
            return children, []
        linked = {t["id"]: t["run_id"] for t in children
                  if t["status"] in ("in_progress", "blocked") and t.get("run_id") == child_run_id(request.run_id, t["id"])}
        if not linked:
            return children, []
        parks = hasattr(self.context.dispatcher, "wake_parked")
        wait = 0 if parks else _whole(request.inputs.get("wait_seconds"), WAIT_DEFAULT, 0, WAIT_MAX)
        deadline = time.monotonic() + wait
        while True:
            with contextlib.closing(self.context.store_factory()) as store:
                runs = {tid: store.get_run(rid) for tid, rid in linked.items()}
                asks = {tid: store.pending_ask(r.run_id) for tid, r in runs.items()
                        if r is not None and r.status == "PAUSED_ASK"}
            states = {tid: getattr(run, "status", None) for tid, run in runs.items()}
            if not any(st in CHILD_WAIT_STATUSES for st in states.values()) or time.monotonic() >= deadline:
                break
            self.context.sleep(0.2)
        moved = []
        with contextlib.closing(self.context.work_factory()) as board:  # type: ignore[misc]
            for task_id, status in sorted(states.items()):
                to = ("done" if status == "DELIVERED" else "blocked" if status in ("FAILED", "ABORTED", "PAUSED_ASK")
                      else None)
                task = board.get_task(task_id)
                if to is None or task is None or task["status"] == to or task["status"] not in ("in_progress", "blocked"):
                    continue
                board.update_task(task_id, {"expected_version": task["version"], "status": to, "actor": ACTOR})
                why = f"Child run {linked[task_id]} ended {status}"
                if status == "PAUSED_ASK":
                    question = ((asks.get(task_id) or {}).get("body") or {}).get("question") or "a question"
                    why = (f"Child run {linked[task_id]} waits on a person's answer at "
                           f"{(asks.get(task_id) or {}).get('node_id')}: {str(question)[:300]}")
                board.comment(task_id, {"actor": ACTOR, "body": f"{why}; task-dag-execute run {request.run_id} moved it "
                                                                f"to {to}."})
                moved.append({"task_id": task_id, "run_id": linked[task_id], "run_status": status, "to": to})
            fresh = board.subtasks(request.inputs["parent_task_id"])
        going = sorted(linked[t] for t, st in states.items() if st in CHILD_WAIT_STATUSES)
        if going and parks:
            raise ParkRun(going, f"{len(going)} child run(s) are still going")
        return fresh, moved

    def _task_dag_verify(self, request: NodeRequest) -> tuple[str, dict]:
        parent, children = self._dag(request)
        if self.dry_run:
            rounds = len(_dry_chunks(children, _max_parallel(request)))
            done = request.round_num >= rounds
            return ("PASS" if done else "FAIL"), {"parent_task_id": parent["id"], "applied": False,
                                                  "simulated": True, "round": request.round_num, "rounds": rounds}
        moved: list[dict] = []
        if _flag(request.inputs.get("dispatch_child_runs")):
            children, moved = self._settle_children(request, children)
        statuses = self._statuses(request, children)
        open_tasks = [t for t in children if t["status"] not in CLOSED_STATUSES]
        in_flight = [t["id"] for t in open_tasks if t["status"] in ("in_progress", "review")]
        ready = [t["id"] for t in children if _dispatchable(t, children, statuses)]
        stuck = [t["id"] for t in open_tasks if t["id"] not in in_flight and t["id"] not in ready]
        out = {"parent_task_id": parent["id"], "open": len(open_tasks), "in_flight": in_flight[:LISTED],
               "ready": ready[:LISTED], "stuck": stuck[:LISTED]}
        if moved:
            out["child_runs_settled"] = moved[:LISTED]
            waiting = [m for m in moved if m["run_status"] == "PAUSED_ASK"]
            if waiting:
                out["awaiting_answer"] = waiting[:LISTED]
        if not open_tasks:
            return "PASS", out
        if ready and len(in_flight) < _max_parallel(request):
            return "FAIL", out
        return "BLOCKED", {**out, "waiting": "dispatched sub-tasks are still open" if in_flight
                           else "the open sub-tasks wait on a task that is blocked, cancelled or not done"}

    def _task_dag_close(self, request: NodeRequest) -> tuple[str, dict]:
        parent, children = self._dag(request)
        summary = (f"task-dag-execute run {request.run_id}: {len(children)} sub-task(s) closed "
                   f"({sum(1 for t in children if t['status'] == 'done')} done).")
        if self.dry_run:
            return "PASS", {"parent_task_id": parent["id"], "applied": False, "would_move_to": "review"}
        with contextlib.closing(self.context.work_factory()) as board:  # type: ignore[misc]
            if parent["status"] not in ("review", *CLOSED_STATUSES):
                board.update_task(parent["id"], {"expected_version": parent["version"], "status": "review",
                                                 "actor": ACTOR})
            board.comment(parent["id"], {"actor": ACTOR, "body": summary})
        return "PASS", {"parent_task_id": parent["id"], "applied": True, "status": "review"}

    def _dag(self, request: NodeRequest) -> tuple[dict, list[dict]]:
        if self.context.work_factory is None:
            raise _Blocked("no task board on this server")
        parent_id = request.inputs.get("parent_task_id")
        if not isinstance(parent_id, str) or not TASK_ID.match(parent_id):
            raise _Blocked("the run names no parent task (inputs.parent_task_id)")
        with contextlib.closing(self.context.work_factory()) as board:
            parent = board.get_task(parent_id)
            if parent is None:
                raise _Blocked("no such parent task")
            children = board.subtasks(parent_id)
        if not children:
            raise _Blocked("the parent task has no sub-task")
        return parent, children

    def _statuses(self, request: NodeRequest, children: list[dict]) -> dict[str, str]:
        """Every sub-task's status, and that of each task outside the DAG one of them waits on."""
        statuses = {t["id"]: t["status"] for t in children}
        outside = {d for t in children for d in t["depends_on"] if d not in statuses}
        if outside:
            with contextlib.closing(self.context.work_factory()) as board:  # type: ignore[misc]
                for task_id in sorted(outside):
                    task = board.get_task(task_id)
                    statuses[task_id] = task["status"] if task is not None else "missing"
        return statuses

    # --- G-Recover: the error-recovery loop ---------------------------------------------------------------------------

    def _recovery_inspect(self, request: NodeRequest) -> tuple[str, dict]:
        run, _, _ = self._failed_run(request)
        out = {"failed_run_id": run.run_id, "graph": run.graph_id, "status": run.status, "dry_run_run": run.dry_run}
        if run.status not in RECOVERABLE_STATUSES:
            return "FAIL", {**out, "reason": f"the run is {run.status}: nothing to recover"}
        return "PASS", out

    def _recovery_classify(self, request: NodeRequest) -> tuple[str, dict]:
        run, steps, events = self._failed_run(request)
        mode, evidence = classify_failure(run, steps, events)
        out = {"failed_run_id": run.run_id, "status": run.status, "failure_mode": mode, "evidence": evidence}
        return ("PASS" if mode in AUTO_RECOVERABLE else "FAIL"), out

    def _recovery_attempt(self, request: NodeRequest) -> tuple[str, dict]:
        run, _, _ = self._failed_run(request)
        target = _attempt_run_id(request.run_id, request.round_num)
        if run.status == "ABORTED":
            action = "restart"
        elif run.status in ("FAILED", "UNKNOWN"):
            action, target = "resume", run.run_id
        else:
            return "FAIL", {"failed_run_id": run.run_id, "reason": f"the run is {run.status}; nothing to attempt"}
        out = {"failed_run_id": run.run_id, "action": action, "attempt_run_id": target, "round": request.round_num,
               "events_before": len(self._events(target))}
        if self.dry_run:
            return "PASS", {**out, "applied": False}
        dispatcher = self.context.dispatcher
        if dispatcher is None:
            raise _Blocked("no dispatcher on this server: a recovery attempt starts runs through serve's --graphs-dir")
        from .dispatch import DispatchRefused  # here: dispatch imports this module

        try:
            if action == "resume":
                dispatcher.reclaim_expired_leases()  # an UNKNOWN run whose lease ran out becomes FAILED first
                dispatcher.resume(run.run_id, {})
            else:
                graph = dispatcher.graph_for(run.graph_sha256)
                if graph is None:
                    return "FAIL", {**out, "reason": "no graph in --graphs-dir is the one the run started from"}
                name = next((e["name"] for e in dispatcher.catalog() if e.get("id") == run.graph_id), None)
                if name is None:
                    return "FAIL", {**out, "reason": "the run's graph is not in --graphs-dir"}
                dispatcher.start({"graph": name, "run_id": target, "inputs": dict(run.inputs), "dry_run": run.dry_run})
        except DispatchRefused as exc:
            if exc.status == 409 and ("already exists" in exc.message or "going on" in exc.message):
                return "PASS", {**out, "applied": True, "note": "the attempt was already started"}
            return ("BLOCKED" if exc.status in (429, 503) else "FAIL"), {**out, "applied": False,
                                                                         "refused": f"{exc.status}: {exc.message}"}
        return "PASS", {**out, "applied": True}

    def _recovery_verify(self, request: NodeRequest) -> tuple[str, dict]:
        attempt = self._last_output(request.run_id, "recovery_attempt")
        target = attempt.get("attempt_run_id") if isinstance(attempt, dict) else None
        if not isinstance(target, str) or not RUN_ID.match(target):
            raise _Blocked("no recovery attempt to verify")
        if self.dry_run:
            return "PASS", {"attempt_run_id": target, "applied": False, "simulated": True}
        action = attempt.get("action") if isinstance(attempt, dict) else None
        wait = _whole(request.inputs.get("wait_seconds"), WAIT_DEFAULT, 0, WAIT_MAX)
        before = attempt.get("events_before") if isinstance(attempt.get("events_before"), int) else 0
        deadline = time.monotonic() + wait
        status = None
        while True:
            with contextlib.closing(self.context.store_factory()) as store:  # type: ignore[misc]
                # Read events before run status: runner.py writes status=RUNNING before recording `resumed`,
                # so for resume attempts requiring a new `resumed` event (not `reclaim_freed` or other events)
                # guarantees the subsequent get_run sees RUNNING or a newer state.
                new_events = store.events(target)[before:]
                if action == "resume":
                    moved = any(e.get("kind") == "resumed" for e in new_events)
                else:
                    moved = bool(new_events)
                run = store.get_run(target) if moved else None
            status = None if run is None or not moved else run.status
            if status not in ("RUNNING", None) or time.monotonic() >= deadline:
                break
            self.context.sleep(0.2)
        out = {"attempt_run_id": target, "status": status, "waited_up_to_seconds": wait}
        if status in ("DELIVERED", "PAUSED_ASK"):
            return "PASS", out
        if status in ("FAILED", "ABORTED", "UNKNOWN"):
            return "FAIL", out
        return "BLOCKED", {**out, "reason": "the recovered run has not stopped yet" if status else "no such run"}

    def _failed_run(self, request: NodeRequest) -> tuple[Any, list, list]:
        if self.context.store_factory is None:
            raise _Blocked("no checkpoint store")
        run_id = request.inputs.get("failed_run_id")
        if not isinstance(run_id, str) or not RUN_ID.match(run_id) or run_id == request.run_id:
            raise _Blocked("the run names no other run to recover (inputs.failed_run_id)")
        with contextlib.closing(self.context.store_factory()) as store:
            run = store.get_run(run_id)
            if run is None:
                raise _Blocked("no such run")
            return run, store.steps(run_id), store.events(run_id)

    def _events(self, run_id: str) -> list[dict]:
        if self.context.store_factory is None:
            return []
        with contextlib.closing(self.context.store_factory()) as store:
            return store.events(run_id) if store.get_run(run_id) is not None else []

    def _last_output(self, run_id: str, check: str) -> dict:
        """The output of this run's last settled step of `check`, from its own checkpoints."""
        if self.context.store_factory is None:
            return {}
        with contextlib.closing(self.context.store_factory()) as store:
            for step in reversed(store.steps(run_id)):
                if isinstance(step.output, dict) and step.output.get("check") == check and step.status == "ok":
                    return step.output
        return {}

    # --- G-Contradict: bi-temporal contradiction resolution -----------------------------------------------------------

    def _contradictions_pull(self, request: NodeRequest) -> tuple[str, dict]:
        found, _ = self._conflicts(request)
        out = {"contradictions": len(found), "filters": _filters(request),
               "items": [{"subject": c["subject"], "predicate": c["predicate"], "objects": c["objects"]}
                         for c in found[:LISTED]]}
        return ("PASS" if found else "FAIL"), out

    def _contradictions_evaluate(self, request: NodeRequest) -> tuple[str, dict]:
        found, facts = self._conflicts(request)
        if not found:
            raise _Blocked("the contradictions are gone since they were pulled")
        decisions = [decide(c, facts) for c in found]
        ties = [d for d in decisions if d["tie"]]
        return ("FAIL" if ties else "PASS"), {"decided": len(decisions) - len(ties), "ties": len(ties),
                                              "decisions": decisions[:LISTED]}

    def _contradictions_draft(self, request: NodeRequest) -> tuple[str, dict]:
        plan = self._plan(request)
        return "PASS", {"plan": plan[:LISTED], "supersedes": sum(len(p["supersede"]) for p in plan),
                        "plan_sha256": sha256_hex(plan), "applied": False}

    def _contradictions_apply(self, request: NodeRequest) -> tuple[str, dict]:
        drafted = self._last_output(request.run_id, "contradictions_draft").get("plan_sha256")
        plan = self._plan(request)
        digest = sha256_hex(plan)
        if digest != drafted:
            return "FAIL", {"plan_sha256": digest, "approved_sha256": drafted,
                            "reason": "the facts changed since the plan was drafted and approved"}
        if self.dry_run:
            return "PASS", {"plan_sha256": digest, "applied": False,
                            "would_supersede": [f for p in plan for f in p["supersede"]][:LISTED]}
        appended, skipped = [], []
        with contextlib.closing(self.context.facts_factory()) as store:  # type: ignore[misc]
            for item in plan:
                for loser in item["supersede"]:
                    try:
                        made = store.assert_fact({
                            "subject": item["subject"], "predicate": item["predicate"], "object": item["keep_object"],
                            "trust_grade": "inferred", "evidence_kind": "inferred",
                            "evidence_ref": f"run:{request.run_id}",
                            "evidence_text": canonical_json({"resolution": item, "plan_sha256": digest}),
                            "supersedes_fact_id": loser, "source_run_id": request.run_id,
                        }, actor=ACTOR)
                    except WorkbenchConflict:
                        skipped.append(loser)  # superseded meanwhile (a resumed apply): nothing more to do for it
                        continue
                    appended.append(made["fact_id"])
        return "PASS", {"plan_sha256": digest, "applied": True, "appended": appended[:LISTED],
                        "superseded": sum(len(p["supersede"]) for p in plan) - len(skipped), "skipped": skipped}

    def _conflicts(self, request: NodeRequest) -> tuple[list[dict], dict[str, dict]]:
        if self.context.facts_factory is None:
            raise _Blocked("no runtime facts store on this server")
        with contextlib.closing(self.context.facts_factory()) as store:
            facts = store.all_facts()
        subject, predicate = _filters(request).values()
        found = [c for c in contradictions(facts)
                 if (subject is None or c["subject"] == subject) and (predicate is None or c["predicate"] == predicate)]
        return found, {f["fact_id"]: f for f in facts}

    def _plan(self, request: NodeRequest) -> list[dict]:
        found, facts = self._conflicts(request)
        plan = []
        for c in found:
            d = decide(c, facts)
            plan.append({"subject": c["subject"], "predicate": c["predicate"], "keep_fact_id": d["keep_fact_id"],
                         "keep_object": d["keep_object"], "supersede": d["supersede"], "tie": d["tie"]})
        return plan

    # --- G-Saga: compensating rollback (spec 0048) ----------------------------------------------------------------------

    def _saga_inspect(self, request: NodeRequest) -> tuple[str, dict]:
        run, parent, tasks, compensated = self._saga_scope(request)
        out = {"failed_run_id": run.run_id if run else None, "run_status": run.status if run else None,
               "parent_task_id": parent["id"] if parent else None, "tasks": len(tasks)}
        if run is not None and run.status not in RECOVERABLE_STATUSES:
            return "FAIL", {**out, "reason": f"the run is {run.status}: a saga compensates a stopped, failed run only"}
        plan = compensation_plan(parent, tasks, compensated)
        acting = [s for s in plan if s["action"] in SAGA_ACTIONS]
        ledger = self._ledger_plan(run, _flag(request.inputs.get("archive_epic")))
        if ledger:
            out["ledger_effects"] = len(ledger)
        if not acting and not any(e["action"] in LEDGER_ACTIONS for e in ledger):
            return "FAIL", {**out, "reason": "no completed step to compensate",
                            "irreversible": [s["task_id"] for s in plan if s["action"] == "irreversible"][:LISTED]}
        return "PASS", {**out, "to_compensate": len(acting)}

    def _saga_plan(self, request: NodeRequest) -> tuple[str, dict]:
        run, parent, tasks, compensated = self._saga_scope(request)
        plan = compensation_plan(parent, tasks, compensated)
        counts = {a: sum(1 for s in plan if s["action"] == a) for a in SAGA_ALL_ACTIONS}
        ledger = self._ledger_plan(run, _flag(request.inputs.get("archive_epic")))
        return "PASS", {"failed_run_id": run.run_id if run else None, "failed_run_status": run.status if run else None,
                        "parent_task_id": parent["id"] if parent else None, "plan": plan[:LISTED], "counts": counts,
                        "ledger_plan": ledger[:LISTED], "plan_sha256": _saga_sha256(run, plan, ledger), "applied": False}

    def _saga_compensate(self, request: NodeRequest) -> tuple[str, dict]:
        approved = self._last_output(request.run_id, "saga_plan")
        drafted = approved.get("plan_sha256")
        run, parent, tasks, compensated = self._saga_scope(request)
        status = run.status if run else None
        if run is not None and (status not in RECOVERABLE_STATUSES or status != approved.get("failed_run_status")):
            return "FAIL", {"failed_run_status": status, "approved_run_status": approved.get("failed_run_status"),
                            "applied": False, "reason": f"the failed run is {status} now, not the "
                            f"{approved.get('failed_run_status')} run the plan was approved for: nothing was compensated"}
        plan = compensation_plan(parent, tasks, compensated)
        ledger = self._ledger_plan(run, _flag(request.inputs.get("archive_epic")))
        digest = _saga_sha256(run, plan, ledger)
        if digest != drafted:
            return "FAIL", {"plan_sha256": digest, "approved_sha256": drafted,
                            "reason": "the board changed since the compensation plan was drafted and approved"}
        acting = [s for s in plan if s["action"] in SAGA_ACTIONS]
        if self.dry_run:
            return "PASS", {"plan_sha256": digest, "applied": False,
                            "would_compensate": [f"{s['task_id']}: {s['from']} -> {s['to']}" for s in acting][:LISTED],
                            "would_roll_back": [f"{e['effect_kind']} {e['target_ref']}: {e['action']}" for e in ledger
                                                if e["action"] in LEDGER_ACTIONS][:LISTED],
                            "irreversible": [s["task_id"] for s in plan if s["action"] == "irreversible"][:LISTED]}
        note = f"{SAGA_MARK} run {request.run_id}" + (f" (failed run {run.run_id})" if run else "")
        done = []
        try:
            # One transaction: every step names the version the approved plan read, so a task changed meanwhile undoes
            # the whole batch, never a part of it.
            with contextlib.closing(self.context.work_factory()) as board, board.atomic():  # type: ignore[misc]
                for step in plan:
                    if step["action"] not in (*SAGA_ACTIONS, "irreversible"):
                        continue
                    task = board.get_task(step["task_id"])
                    if task is None or (task["version"], task["status"]) != (step["version"], step["from"]):
                        raise WorkbenchConflict(f"{step['task_id']} changed since the plan was approved")
                    if step["action"] == "irreversible":
                        board.comment(task["id"], {"actor": ACTOR, "body": f"{note}: done work is kept, not undone; "
                                                                           "a person decides what to do with it."})
                        continue
                    if task["claimed_by"] is not None:
                        task = board.release(task["id"], {"actor": ACTOR, "expected_version": task["version"],
                                                          "force": True, "force_reason": f"{note}: compensating"})["task"]
                    if task["status"] != step["to"]:
                        board.update_task(task["id"], {"expected_version": task["version"], "status": step["to"],
                                                       "actor": ACTOR})
                    board.comment(task["id"], {"actor": ACTOR, "body": f"{note}: {step['from']} -> {step['to']}."})
                    done.append(task["id"])
                if run is not None and self._run_status(run.run_id) != status:  # the last moment before the commit
                    raise WorkbenchConflict("the failed run changed status while the compensation was applied")
        except (WorkbenchConflict, WorkbenchNotFound) as exc:
            return "FAIL", {"plan_sha256": digest, "applied": False, "reason": f"{exc}: the whole compensation was "
                            "undone and nothing was compensated"}
        rollback = self._ledger_rollback(request, run, ledger, digest, set(done)) if ledger else None
        superseded = self._saga_fact(request, run, digest)
        out = {"plan_sha256": digest, "applied": True, "compensated": done[:LISTED],
               "irreversible": [s["task_id"] for s in plan if s["action"] == "irreversible"][:LISTED],
               "run_fact": superseded}
        if rollback is not None:
            out["rollback"] = rollback
        return "PASS", out

    def _ledger_plan(self, run: Any, archive: bool = False) -> list[dict]:
        """Spec 0056: what a rollback of the failed run does to each effect in its ledger (and its child runs'), in
        reverse order: `cancel_run` (a child run not ended), `cancel_task` (a task it created, not done), `kept` (an
        effect nothing undoes: a fact asserted, a connector read, a child that ended), `already_compensated`. Pure
        over the stores: the same ledger and board give the same plan. Spec 0057: with inputs.archive_epic, the tasks
        the failed run's parent created (a delivered plan's epic and sub-tasks, when the failed run is its DAG run) are
        in it too, so the epic is archived (cancelled) with the work still open under it; done work is kept."""
        if run is None or self.context.store_factory is None:
            return []
        try:
            with contextlib.closing(self.context.store_factory()) as store:
                effects = list(store.effects(run.run_id))
                kids = [c["run_id"] for c in store.child_runs(run.run_id)]
                for kid in kids[:LISTED]:
                    effects += [e for e in store.effects(kid) if e["effect_kind"] == "task_created"]
                if archive and getattr(run, "parent_run_id", None):
                    effects += [e for e in store.effects(run.parent_run_id) if e["effect_kind"] == "task_created"]
                statuses = {}
                for e in effects:
                    if e["effect_kind"] == "child_run":
                        child = store.get_run(e["target_ref"].removeprefix("run:"))
                        statuses[e["effect_id"]] = child.status if child else None
        except Exception:  # noqa: BLE001 - a store with no ledger has nothing to roll back
            return []
        tasks: dict[str, dict | None] = {}
        if self.context.work_factory is not None:
            with contextlib.closing(self.context.work_factory()) as board:
                for e in effects:
                    if e["effect_kind"] == "task_created":
                        tasks[e["effect_id"]] = board.get_task(e["target_ref"].removeprefix("task:"))
        plan = []
        for e in reversed(effects):
            row = {"effect_id": e["effect_id"], "effect_kind": e["effect_kind"], "target_ref": e["target_ref"]}
            if e["status"] != "applied":
                action = "already_compensated" if e["status"] == "compensated" else "kept"
            elif e["effect_kind"] == "child_run":
                action = "kept" if statuses.get(e["effect_id"]) in FINAL_ENDED else "cancel_run"
                row["run_status"] = statuses.get(e["effect_id"])
            elif e["effect_kind"] == "task_created":
                task = tasks.get(e["effect_id"])
                action = "cancel_task" if task is not None and task["status"] not in CLOSED_STATUSES else "kept"
                row["task_status"] = task["status"] if task else None
                row["version"] = task["version"] if task else None
            else:
                action = "kept"
            plan.append({**row, "action": action})
        return plan

    def _ledger_rollback(self, request: NodeRequest, run: Any, ledger: list[dict], digest: str,
                         reopened: set[str]) -> dict:
        """Apply the approved ledger plan: cancel the child runs, cancel the tasks (a task the board's compensation
        just reopened stays reopened), mark each undone effect compensated by the rollback, and record the rollback's
        receipt, immutable, in the saga run's own ledger."""
        # The id the ledger gives the receipt below (checkpoint._effect_row), so each undone effect can name it first.
        receipt_id = "fx-" + sha256_hex([request.run_id, "rollback", f"run:{run.run_id}", "rollback"])[:24]
        cancelled, tasks_cancelled, left = [], [], []
        dispatcher = self.context.dispatcher
        for item in ledger:
            if item["action"] == "cancel_run":
                outcome = dispatcher.cancel_run(item["target_ref"].removeprefix("run:"), f"rolled back by saga run "
                                                f"{request.run_id}") if dispatcher is not None else "no_dispatcher"
                if outcome in ("cancelled", "cancelling", "already_ended"):
                    cancelled.append({"run_id": item["target_ref"].removeprefix("run:"), "outcome": outcome})
                    self._compensate(item["effect_id"], receipt_id)
                else:
                    left.append({**item, "outcome": outcome})
            elif item["action"] == "cancel_task":
                task_id = item["target_ref"].removeprefix("task:")
                if task_id in reopened:
                    left.append({**item, "outcome": "reopened by the board's compensation"})
                    continue
                with contextlib.closing(self.context.work_factory()) as board:  # type: ignore[misc]
                    task = board.get_task(task_id)
                    if task is None or task["status"] in CLOSED_STATUSES:
                        left.append({**item, "outcome": "gone or closed"})
                        continue
                    if task["claimed_by"] is not None:
                        task = board.release(task_id, {"actor": ACTOR, "expected_version": task["version"],
                                                       "force": True, "force_reason": "rolled back by a saga"})["task"]
                    board.update_task(task_id, {"expected_version": task["version"], "status": "cancelled",
                                                "actor": ACTOR})
                    board.comment(task_id, {"actor": ACTOR, "body": f"{SAGA_MARK} run {request.run_id}: rolled back "
                                                                    f"with failed run {run.run_id}; cancelled."})
                tasks_cancelled.append(task_id)
                self._compensate(item["effect_id"], receipt_id)
        receipt = {"format": "loop-engine-rollback/v1", "saga_run_id": request.run_id, "failed_run_id": run.run_id,
                   "plan_sha256": digest, "runs_cancelled": cancelled[:LISTED], "tasks_cancelled": tasks_cancelled[:LISTED],
                   "kept": [{"effect_kind": i["effect_kind"], "target_ref": i["target_ref"]} for i in ledger
                            if i["action"] == "kept"][:LISTED], "left": left[:LISTED]}
        receipt["receipt_sha256"] = sha256_hex(receipt)
        recorded = self._effect(request, "rollback", f"run:{run.run_id}", receipt, status="recorded",
                                key="rollback")
        return {**receipt, "receipt_effect_id": recorded}

    def _compensate(self, effect_id: str, by: str) -> None:
        with contextlib.suppress(Exception), contextlib.closing(self.context.store_factory()) as store:  # type: ignore[misc]
            store.compensate_effect(effect_id, by)

    def _saga_verify(self, request: NodeRequest) -> tuple[str, dict]:
        applied = self._last_output(request.run_id, "saga_compensate")
        if not applied:
            raise _Blocked("no compensation to verify")
        run, parent, tasks, _ = self._saga_scope(request)
        if self.dry_run or not applied.get("applied"):
            return "PASS", {"applied": False, "simulated": True, "invariants": []}
        by_id = {t["id"]: t for t in tasks}
        broken = []
        for task_id in applied.get("compensated", []):
            task = by_id.get(task_id) or (parent if parent and parent["id"] == task_id else None)
            if task is None:
                broken.append(f"{task_id}: gone")
            elif task_id != (parent or {}).get("id") and (task["status"] not in READY_STATUSES
                                                           or task["claimed_by"] is not None):
                broken.append(f"{task_id}: {task['status']}, not ready and free")
        if run is not None:
            broken += [f"{t['id']}: still {t['status']} for the failed run" for t in tasks
                       if t["run_id"] == run.run_id and t["status"] in ("in_progress", "review")]
        broken += [f"{t}: no longer done" for t in applied.get("irreversible", []) if by_id.get(t, {}).get("status")
                   not in (None, "done")]
        if parent is not None and parent["status"] == "review":
            broken.append(f"{parent['id']}: still up for review")
        checked = ["compensated sub-tasks are ready and unclaimed", "no sub-task is in flight for the failed run",
                   "done work is untouched", "the parent is not up for review"]
        return ("FAIL" if broken else "PASS"), {"applied": True, "invariants": checked, "broken": broken[:LISTED]}

    def _saga_scope(self, request: NodeRequest) -> tuple[Any, dict | None, list[dict], set[str]]:
        """(the failed run or None, the parent task or None, the tasks in scope, the ids compensated before)."""
        if self.context.work_factory is None:
            raise _Blocked("no task board on this server")
        run_id, parent_id = request.inputs.get("failed_run_id"), request.inputs.get("parent_task_id")
        if not run_id and not parent_id:
            raise _Blocked("the run names no failed run (inputs.failed_run_id) or parent task (inputs.parent_task_id)")
        run = None
        if run_id:
            if self.context.store_factory is None:
                raise _Blocked("no checkpoint store")
            if not isinstance(run_id, str) or not RUN_ID.match(run_id) or run_id == request.run_id:
                raise _Blocked("inputs.failed_run_id names no other run")
            with contextlib.closing(self.context.store_factory()) as store:
                run = store.get_run(run_id)
            if run is None:
                raise _Blocked("no such run")
        parent = None
        with contextlib.closing(self.context.work_factory()) as board:
            if parent_id:
                if not isinstance(parent_id, str) or not TASK_ID.match(parent_id):
                    raise _Blocked("inputs.parent_task_id is not a task id")
                parent = board.get_task(parent_id)
                if parent is None:
                    raise _Blocked("no such parent task")
            tasks = {t["id"]: t for t in board.subtasks(parent_id)} if parent else {}
            if run is not None:
                tasks.update({t["id"]: t for t in board.list_tasks(limit=500)["tasks"]
                              if t["run_id"] == run.run_id and t["id"] != parent_id})
            compensated = {i for i, t in tasks.items() if t["status"] in READY_STATUSES
                           and any(e["kind"] == "comment" and (e["body"] or "").startswith(SAGA_MARK)
                                   for e in (board.task_detail(i) or {}).get("events", []))}
        return run, parent, sorted(tasks.values(), key=lambda t: t["id"]), compensated

    def _run_status(self, run_id: str) -> str | None:
        with contextlib.closing(self.context.store_factory()) as store:  # type: ignore[misc]
            run = store.get_run(run_id)
        return run.status if run else None

    def _saga_fact(self, request: NodeRequest, run: Any, digest: str) -> str | None:
        """A failed run's `status compensated` runtime fact, superseding its active status fact: None without one."""
        if run is None or self.context.facts_factory is None:
            return None
        subject = f"loop-run:{run.run_id}"
        with contextlib.closing(self.context.facts_factory()) as store:
            active = [f for f in store.list_facts(subject=subject, predicate="status")["facts"] if f["active"]]
            if any(f["object"] == "compensated" for f in active):
                return None
            made = store.assert_fact({
                "subject": subject, "predicate": "status", "object": "compensated", "trust_grade": "inferred",
                "evidence_kind": "inferred", "evidence_ref": f"run:{request.run_id}",
                "evidence_text": canonical_json({"saga": request.run_id, "plan_sha256": digest}),
                "supersedes_fact_id": active[0]["fact_id"] if active else None, "source_run_id": request.run_id,
            }, actor=ACTOR)
        return made["fact_id"]

    # --- G-Onto: ontology evolution (spec 0048) -----------------------------------------------------------------------

    def _ontology_scan(self, request: NodeRequest) -> tuple[str, dict]:
        scan = self._onto_scan(request)
        found = len(scan["predicates"]) + len(scan["kinds"]) + len(scan["domains"])
        out = {"facts_scanned": scan["facts"], "min_count": scan["min_count"], "projection": scan["projection"],
               "unmapped_predicates": [p["predicate"] for p in scan["predicates"]][:LISTED],
               "unmapped_kinds": [k["kind"] for k in scan["kinds"]][:LISTED],
               "out_of_domain": [f"{d['predicate']}<-{','.join(d['add_kinds'])}" for d in scan["domains"]][:LISTED],
               "below_min_count": scan["rare"][:LISTED]}
        return ("PASS" if found else "FAIL"), out

    def _ontology_draft(self, request: NodeRequest) -> tuple[str, dict]:
        doc, sha, version_id = self._in_force()
        patch = ontology_patch(self._onto_scan(request), doc, sha)
        return "PASS", {"patch": patch, "patch_sha256": sha256_hex(patch), "applied": False,
                        "in_force_version_id": version_id}

    def _ontology_validate(self, request: NodeRequest) -> tuple[str, dict]:
        """The patch's rules, then (spec 0057) the whole versioned document it makes, checked against the one in force:
        schema, version above it, backward compatible."""
        from .ontology_evolve import OntologyInvalid, proposed_version

        draft = self._last_output(request.run_id, "ontology_draft")
        patch = draft.get("patch")
        if not isinstance(patch, dict):
            raise _Blocked("no drafted patch to validate")
        doc, sha, _ = self._in_force()
        problems = validate_ontology_patch(patch, doc, sha)
        version = None
        if not problems:
            try:
                version = proposed_version(patch, doc, sha)
            except OntologyInvalid as exc:
                problems = exc.problems
        out = {"patch_sha256": draft.get("patch_sha256"), "problems": problems, "additive": not problems,
               "removals": 0}
        if version is not None:
            out.update({"version_id": version["version_id"], "target_version": version["version"],
                        "document_sha256": version["document_sha256"]})
        return ("FAIL" if problems else "PASS"), out

    def _ontology_propose(self, request: NodeRequest) -> tuple[str, dict]:
        from .ontology import source_sha256
        from .ontology_evolve import proposed_version

        drafted = self._last_output(request.run_id, "ontology_draft").get("patch_sha256")
        doc, sha, _ = self._in_force()
        patch = ontology_patch(self._onto_scan(request), doc, sha)
        digest = sha256_hex(patch)
        if digest != drafted:
            return "FAIL", {"patch_sha256": digest, "approved_sha256": drafted,
                            "reason": "the facts changed since the patch was drafted and approved"}
        before = source_sha256()
        version = proposed_version(patch, doc, sha)
        receipt = {"patch_sha256": digest, "base_sha256": patch["base_sha256"], "target_version": patch["target_version"],
                   "ontology_json_changed": False, "version_id": version["version_id"],
                   "document_sha256": version["document_sha256"]}
        wanted = request.inputs.get("create_task", "true") != "false"
        task = {"title": f"Apply the ontology patch {digest[:12]} ({patch['base_version']} -> {patch['target_version']})",
                "description": "A G-Onto proposal approved in run " + request.run_id + ". Apply it to "
                               "services/loop-engine/schemas/ontology.json and ontology.py by pull request, additive "
                               f"only. Version {version['version_id']} (`loop-engine ontology-versions export`).\n\n"
                               + canonical_json(patch)[:15_000],
                "labels": ["ontology", "loop:ontology-evolve"], "spec_ref": "spec:0048", "run_id": request.run_id,
                "actor": ACTOR}
        if self.dry_run:
            return "PASS", {**receipt, "applied": False, "would_create_task": task["title"] if wanted else None,
                            "would_record_version": version["version_id"]}
        if self.context.store_factory is not None:  # spec 0057: the version, recorded proposed
            with contextlib.closing(self.context.store_factory()) as store:
                _, created = store.propose_ontology_version(version, actor=ACTOR, run_id=request.run_id)
            receipt["version_recorded"] = True
            receipt["version_created"] = created
        if not wanted or self.context.work_factory is None:
            return "PASS", {**receipt, "applied": False, "would_create_task": task["title"] if wanted else None}
        with contextlib.closing(self.context.work_factory()) as board:
            made = board.create_task(task)["task"]
        if source_sha256() != before:  # pragma: no cover - nothing here writes the file
            raise _Blocked("ontology.json changed while the proposal was recorded")
        return "PASS", {**receipt, "applied": True, "task_id": made["id"]}

    def _ontology_apply(self, request: NodeRequest) -> tuple[str, dict]:
        """Spec 0057: with inputs.apply "true", the approved version is put in force (the one before kept as the
        rollback snapshot, an ontology_change effect of this run); FAIL when apply was not asked (the proposal is
        delivered as it is). A dry run says what it would apply."""
        from .ontology_evolve import OntologyInvalid, apply_version

        proposed = self._last_output(request.run_id, "ontology_propose")
        version_id = proposed.get("version_id")
        if not version_id:
            raise _Blocked("no proposed version to apply")
        if request.inputs.get("apply") != "true":
            return "FAIL", {"version_id": version_id, "applied": False, "reason": "inputs.apply is not true: the "
                            "version stays proposed (loop-engine ontology-versions apply puts it in force)"}
        if self.dry_run or self.context.store_factory is None:
            return "PASS", {"version_id": version_id, "applied": False, "would_apply": version_id}
        try:
            with contextlib.closing(self.context.store_factory()) as store:
                done = apply_version(store, version_id, actor=ACTOR, run_id=request.run_id)
        except OntologyInvalid as exc:
            return "FAIL", {"version_id": version_id, "applied": False, "problems": exc.problems[:LISTED]}
        except Exception as exc:  # noqa: BLE001 - a version drafted against another ontology, or no such table
            if getattr(exc, "status", None) in (404, 409):
                return "FAIL", {"version_id": version_id, "applied": False, "reason": str(exc)}
            raise
        return "PASS", {**done, "applied": True}

    def _in_force(self) -> tuple[dict, str, str | None]:
        from .ontology_evolve import in_force

        if self.context.store_factory is None:
            return in_force(None)
        with contextlib.closing(self.context.store_factory()) as store:
            return in_force(store)

    def _onto_scan(self, request: NodeRequest) -> dict:
        if self.context.facts_factory is None:
            raise _Blocked("no runtime facts store on this server")
        with contextlib.closing(self.context.facts_factory()) as store:
            facts = store.all_facts()
        projection = None
        if self.context.workbench_factory is not None:
            from .ontology import projection_status

            status = projection_status(self.context.workbench_factory)
            projection = {"in_sync": status["in_sync"], "db_projected": status["db_projected"]}
        doc, _, _ = self._in_force()
        return {**ontology_gaps(facts, _whole(request.inputs.get("min_count"), 2, 1, 1000), doc),
                "projection": projection}

    # --- G-Evolve: self-improving graph metrics (spec 0048) ------------------------------------------------------------

    def _evolve_collect(self, request: NodeRequest) -> tuple[str, dict]:
        metrics = self._evolve_metrics(request)
        out = {"runs": sum(m["runs"] for m in metrics), "graphs": len(metrics),
               "metrics": [{k: m[k] for k in ("graph_id", "runs", "completion_rate", "abort_rate", "failure_rate",
                                              "avg_rounds", "exhausted_rate", "slowest_node", "flakiest_node")}
                           for m in metrics][:LISTED]}
        return ("PASS" if metrics else "FAIL"), out

    def _evolve_classify(self, request: NodeRequest) -> tuple[str, dict]:
        metrics = self._evolve_metrics(request)
        found = classify_graphs(metrics, _whole(request.inputs.get("min_runs"), 3, 1, 50))
        return ("PASS" if found else "FAIL"), {"opportunities": found[:LISTED], "count": len(found)}

    def _evolve_draft(self, request: NodeRequest) -> tuple[str, dict]:
        metrics = self._evolve_metrics(request)
        proposal = tuning_proposal(classify_graphs(metrics, _whole(request.inputs.get("min_runs"), 3, 1, 50)), metrics)
        return "PASS", {"proposal": proposal[:LISTED], "proposal_sha256": sha256_hex(proposal), "applied": False}

    def _evolve_candidate(self, request: NodeRequest) -> tuple[str, dict]:
        """Spec 0057: a candidate loop graph for each graph whose findings change its structure (graph_evolve.py), or
        inputs.candidate (a whole graph JSON a person or a model drafted, replayed against its namesake's runs), each
        checked by every V01-V08 rule. PASS when every candidate is valid (none is a valid outcome: the recommendation
        is recorded without one), FAIL when any is not."""
        from .graph_evolve import candidate_graph, check_candidate

        runs, graphs = self._evolve_runs(request)
        metrics = graph_metrics(runs, graphs)
        found = classify_graphs(metrics, _whole(request.inputs.get("min_runs"), 3, 1, 50))
        baselines = {run.graph_id: graphs.get(run.graph_sha256) for run, _ in runs}
        out: list[dict] = []
        raw = request.inputs.get("candidate")
        if raw is not None:
            try:
                given = json.loads(raw) if isinstance(raw, str) else None
            except ValueError:
                given = None
            name = str(given.get("graph", "")).split("/")[0] if isinstance(given, dict) else ""
            base = next((g for g in baselines if g.split("/")[0] == name), None)
            errors = check_candidate(given)
            if base is None and not errors:
                errors = [{"code": "V00", "path": "/graph", "message": "no recorded run of a graph of this name to "
                                                                       "replay the candidate against"}]
            out.append({"graph_id": base, "candidate_graph_id": given.get("graph") if isinstance(given, dict) else None,
                        "source": "inputs.candidate", "changes": ["drafted outside G-Evolve"], "candidate": given,
                        "valid": not errors, "errors": errors[:LISTED]})
        else:
            for graph_id in sorted({f["graph_id"] for f in found}):
                data = baselines.get(graph_id)
                if data is None:
                    continue  # its graph file is not in the folder any more: nothing to change
                candidate, changes = candidate_graph(data, [f for f in found if f["graph_id"] == graph_id])
                if candidate is None:
                    continue
                errors = check_candidate(candidate)
                out.append({"graph_id": graph_id, "candidate_graph_id": candidate["graph"], "source": "g-evolve",
                            "changes": changes[:LISTED], "candidate": candidate, "valid": not errors,
                            "errors": errors[:LISTED]})
        for item in out:
            item["candidate_sha256"] = sha256_hex(item["candidate"]) if item["valid"] else None
        invalid = [c["candidate_graph_id"] for c in out if not c["valid"]]
        return ("FAIL" if invalid else "PASS"), {"candidates": out[:5], "count": len(out), "invalid": invalid,
                                                 "rules": "V01-V08"}

    def _evolve_counterfactual(self, request: NodeRequest) -> tuple[str, dict]:
        """Spec 0057: each valid candidate replayed over its baseline graph's recorded runs (graph_evolve.counterfactual:
        the real runner, an in-memory store, the runs' own verdicts; no side effect). Fails closed: PASS only when no
        candidate turns a delivered run into one that does not deliver AND no replay errors occur; FAIL otherwise."""
        from .graph_evolve import counterfactual

        drafted = self._last_output(request.run_id, "evolve_candidate").get("candidates")
        if not isinstance(drafted, list):
            raise _Blocked("no candidate to replay")
        runs, _ = self._evolve_runs(request)
        results = []
        for item in drafted:
            if not item.get("valid") or not isinstance(item.get("candidate"), dict):
                continue
            mine = [(r, st) for r, st in runs if r.graph_id == item["graph_id"]]
            replay = counterfactual(item["candidate"], mine)
            results.append({"graph_id": item["graph_id"], "candidate_graph_id": item["candidate_graph_id"],
                            "candidate_sha256": item["candidate_sha256"], **replay})
        regressed = [r["candidate_graph_id"] for r in results if r["regressions"] or r["errors"]]
        errored = [r["candidate_graph_id"] for r in results if r["errors"]]
        out = {"replays": results[:5], "regressed": regressed, "errored": errored,
               "replayed_runs": sum(r["runs_replayed"] for r in results)}
        return ("FAIL" if regressed else "PASS"), out

    def _evolve_record(self, request: NodeRequest) -> tuple[str, dict]:
        draft = self._last_output(request.run_id, "evolve_draft")
        proposal = draft.get("proposal")
        if not isinstance(proposal, list) or not proposal:
            raise _Blocked("no drafted proposal to record")
        candidates = [c for c in self._last_output(request.run_id, "evolve_candidate").get("candidates") or []
                      if c.get("valid")]
        replays = {r["candidate_sha256"]: r for r in
                   self._last_output(request.run_id, "evolve_counterfactual").get("replays") or []}
        receipt = {"proposal_sha256": draft.get("proposal_sha256"), "recommendations": len(proposal),
                   "graphs_changed": False, "candidates": [c["candidate_sha256"] for c in candidates]}
        lines = [f"- {p['graph_id']}: {p['finding']} -> {p['change']} ({p['why']})" for p in proposal]
        description = (f"Recommendations of graph-evolve run {request.run_id}, from the runs' own telemetry. "
                       "Change a graph file by pull request; nothing was changed.\n\n" + "\n".join(lines))
        for c in candidates:
            replay = replays.get(c["candidate_sha256"]) or {}
            block = (f"\n\nCandidate {c['candidate_graph_id']} (sha256 {c['candidate_sha256'][:16]}, valid V01-V08; "
                     f"counterfactual: {replay.get('runs_replayed', 0)} run(s) replayed, "
                     f"{replay.get('baseline_delivered', 0)} -> {replay.get('candidate_delivered', 0)} delivered, "
                     f"{replay.get('regressions', 0)} regression(s)):\n```json\n{canonical_json(c['candidate'])}\n```")
            if len(description) + len(block) <= 15_500:
                description += block
        attachment = {"format": "loop-engine-graph-candidate/v1", "evolve_run_id": request.run_id,
                      "proposal_sha256": draft.get("proposal_sha256"), "candidates": [
                          {"graph_id": c["graph_id"], "candidate_graph_id": c["candidate_graph_id"],
                           "candidate_sha256": c["candidate_sha256"], "changes": c["changes"][:10],
                           "validation": {"rules": "V01-V08", "valid": True, "errors": []},
                           "counterfactual": {k: (replays.get(c["candidate_sha256"]) or {}).get(k) for k in (
                               "runs_replayed", "baseline_delivered", "candidate_delivered", "regressions",
                               "improvements", "unchanged", "extrapolated_runs")}} for c in candidates][:5]}
        task = {"title": f"Tune {len({p['graph_id'] for p in proposal})} loop graph(s) (G-Evolve "
                         f"{str(draft.get('proposal_sha256'))[:12]})",
                "description": description[:15_900],
                "labels": ["loop:graph-evolve"] + (["graph-candidate"] if candidates else []), "spec_ref": "spec:0057",
                "run_id": request.run_id, "actor": ACTOR}
        if self.dry_run or self.context.work_factory is None:
            return "PASS", {**receipt, "applied": False, "would_create_task": task["title"],
                            "would_attach": attachment if candidates else None}
        with contextlib.closing(self.context.work_factory()) as board:
            made = board.create_task(task)["task"]
            if candidates:
                body = canonical_json(attachment)
                if len(body) > 7_900:  # a comment holds 8,000: the candidates' graphs are in the description
                    attachment["candidates"] = [{k: c[k] for k in ("graph_id", "candidate_graph_id", "candidate_sha256",
                                                                   "counterfactual")} for c in attachment["candidates"]]
                    body = canonical_json(attachment)[:7_900]
                board.comment(made["id"], {"actor": ACTOR, "body": body})
        self._effect(request, "task_created", f"task:{made['id']}", {"title": task["title"][:200],
                                                                    "candidates": receipt["candidates"][:5]})
        return "PASS", {**receipt, "applied": True, "task_id": made["id"], "attached": bool(candidates)}

    def _evolve_metrics(self, request: NodeRequest) -> list[dict]:
        runs, graphs = self._evolve_runs(request)
        return graph_metrics(runs, graphs)

    def _evolve_runs(self, request: NodeRequest) -> tuple[list[tuple[Any, list]], dict[str, dict | None]]:
        """The ended runs graph-evolve reads (at most inputs.limit, 50, of the last changed; inputs.graph_id's only)
        with their steps, and each run's graph by its sha256 (the dispatcher's folder, or None)."""
        if self.context.store_factory is None:
            raise _Blocked("no checkpoint store")
        limit = _whole(request.inputs.get("limit"), 50, 1, 50)
        only = request.inputs.get("graph_id") or None
        graphs: dict[str, dict | None] = {}
        with contextlib.closing(self.context.store_factory()) as store:
            runs = []
            for summary in store.list_runs(limit):
                if summary["run_id"] == request.run_id or summary["status"] not in ENDED_STATUSES:
                    continue
                run = store.get_run(summary["run_id"])
                if run is None or (only and run.graph_id != only):
                    continue
                if run.graph_sha256 not in graphs:
                    finder = getattr(self.context.dispatcher, "graph_for", None)
                    graphs[run.graph_sha256] = finder(run.graph_sha256) if finder else None
                runs.append((run, store.steps(run.run_id)))
        return runs, graphs

    # --- G-Topology: reliability-weighted routing (spec 0048) ----------------------------------------------------------

    def _topology_collect(self, request: NodeRequest) -> tuple[str, dict]:
        data = self._topology(request)
        enabled = [m for m in data["models"] if _usable(m, data["providers"])]
        out = {"providers": len(data["providers"]), "models": len(data["models"]), "usable_models": len(enabled),
               "agents": len(data["agents"]), "runs_read": data["runs_read"],
               "calls": {m: c["calls"] for m, c in sorted(data["model_calls"].items())}}
        return ("PASS" if enabled else "FAIL"), out

    def _topology_score(self, request: NodeRequest) -> tuple[str, dict]:
        data = self._topology(request)
        scores = score_models(data)
        return "PASS", {"models": scores[:LISTED], "agents": score_agents(data)[:LISTED]}

    def _topology_recommend(self, request: NodeRequest) -> tuple[str, dict]:
        plan = routing_plan(self._topology(request))
        apply = request.inputs.get("apply") == "true"
        out = {"lanes": plan["lanes"], "assignments": plan["assignments"][:LISTED], "changes": len(plan["assignments"]),
               "plan_sha256": sha256_hex(plan), "apply_requested": apply, "applied": False}
        return ("PASS" if apply and plan["assignments"] else "FAIL"), out

    def _topology_apply(self, request: NodeRequest) -> tuple[str, dict]:
        drafted = self._last_output(request.run_id, "topology_recommend").get("plan_sha256")
        plan = routing_plan(self._topology(request))
        digest = sha256_hex(plan)
        if digest != drafted:
            return "FAIL", {"plan_sha256": digest, "approved_sha256": drafted,
                            "reason": "the agents, models or outcomes changed since the routing was approved"}
        changes = [f"{a['agent_id']}: {a['primary_model']} / {a['fallback_model']}" for a in plan["assignments"]]
        if self.dry_run:
            return "PASS", {"plan_sha256": digest, "applied": False, "would_update": changes[:LISTED]}
        updated = []
        with contextlib.closing(self.context.workbench_factory()) as store:  # type: ignore[misc]
            for item in plan["assignments"]:
                store.upsert_agent({"agent_id": item["agent_id"], "version": item["version"],
                                    "primary_model": item["primary_model"], "fallback_model": item["fallback_model"]},
                                   mode="update", actor=ACTOR)
                updated.append(item["agent_id"])
        return "PASS", {"plan_sha256": digest, "applied": True, "updated": updated[:LISTED], "changes": changes[:LISTED]}

    def _topology(self, request: NodeRequest) -> dict:
        if self.context.workbench_factory is None:
            raise _Blocked("no workbench store on this server")
        with contextlib.closing(self.context.workbench_factory()) as store:
            providers = {p["provider_id"]: p for p in store.list_providers()}
            models = store.list_models()
            agents = store.list_agents()
        calls: dict[str, list] = {"model": [], "agent": []}
        runs_read = 0
        if self.context.store_factory is not None:
            limit = _whole(request.inputs.get("limit"), 50, 1, 50)
            with contextlib.closing(self.context.store_factory()) as store:
                for summary in store.list_runs(limit):
                    if summary["run_id"] == request.run_id:
                        continue
                    runs_read += 1
                    for step in store.steps(summary["run_id"]):
                        out = step.output if isinstance(step.output, dict) else {}
                        if isinstance(out.get("agent"), str):
                            calls["agent"].append((out["agent"], out.get("model"), step.status == "ok"))
        primary = {a["agent_id"]: a["primary_model"] for a in agents}
        model_calls: dict[str, dict] = {}
        agent_calls: dict[str, dict] = {}
        for agent_id, model_id, ok in calls["agent"]:
            # A refused call names its agent only: it is the agent's primary model's, as it is configured now.
            model_id = model_id if isinstance(model_id, str) else primary.get(agent_id)
            for table, key in ((agent_calls, agent_id), (model_calls, model_id)):
                if key:
                    row = table.setdefault(key, {"calls": 0, "ok": 0})
                    row["calls"] += 1
                    row["ok"] += int(ok)
        return {"providers": providers, "models": models, "agents": agents, "runs_read": runs_read,
                "model_calls": model_calls, "agent_calls": agent_calls}


class _Blocked(Exception):
    """A check that cannot decide: BLOCKED, with this fixed sentence."""


# --- the rules, as functions the tests call directly --------------------------------------------------------------------


def topological_waves(tasks: list[dict]) -> tuple[list[list[dict]], list[str]]:
    """Kahn's layers over the sub-tasks' depends_on (dependencies outside the set are not edges): each wave the tasks
    whose dependencies inside the set are all in earlier waves, by id. The second value is the ids left on a cycle,
    [] when there is none."""
    by_id = {t["id"]: t for t in tasks}
    deps = {t["id"]: {d for d in t["depends_on"] if d in by_id} for t in tasks}
    placed: set[str] = set()
    waves: list[list[dict]] = []
    while len(placed) < len(by_id):
        layer = sorted(i for i in by_id if i not in placed and deps[i] <= placed)
        if not layer:
            return waves, sorted(i for i in by_id if i not in placed)
        waves.append([by_id[i] for i in layer])
        placed.update(layer)
    return waves, []


def _dispatchable(task: dict, children: list[dict], statuses: dict[str, str]) -> bool:
    return task["status"] in READY_STATUSES and all(statuses.get(d) == "done" for d in task["depends_on"])


def _dry_chunks(children: list[dict], cap: int) -> list[list[dict]]:
    """A dry run's dispatch rounds: the open sub-tasks' waves, each cut into pieces of at most `cap`."""
    waves, _ = topological_waves(children)
    chunks = []
    for wave in waves:
        open_ = [t for t in wave if t["status"] not in CLOSED_STATUSES]
        chunks += [open_[i:i + cap] for i in range(0, len(open_), cap)]
    return chunks


def classify_failure(run: Any, steps: list, events: list[dict]) -> tuple[str, list[str]]:
    """The failure mode of a FAILED, ABORTED or UNKNOWN run, first match: lease_expired (a reclaim_freed event for an
    expired lease, or the run still UNKNOWN), policy_blocked (the policy gate refused a call), transient_network (a
    provider unreachable, a timeout, HTTP 429 or 5xx), judge_fail (ABORTED, or a judge or panel that did not pass),
    else unknown. The evidence is the matching lines, cut."""
    texts = []
    for step in steps:
        out = step.output if isinstance(step.output, dict) else {}
        for key in ("error", "refused", "reason"):
            if isinstance(out.get(key), str):
                texts.append(out[key][:200])
        if step.status == "timeout":
            texts.append(f"step {step.node_id} timed out")
    receipt = run.receipt or {}
    if isinstance(receipt.get("error"), str):
        texts.append(receipt["error"][:200])
    freed = [e for e in events if e["kind"] == "reclaim_freed"]
    if run.status == "UNKNOWN" or any(e["body"].get("reason") == "lease_expired" for e in freed):
        return "lease_expired", ["the run's lease ran out or its end was not observed"]
    policy = [t for t in texts if _POLICY.search(t)]
    if policy:
        return "policy_blocked", policy[:5]
    transient = [t for t in texts if _TRANSIENT.search(t)]
    if transient:
        return "transient_network", transient[:5]
    failed_judges = [f"{s.node_id} {s.verdict}" for s in steps if s.verdict in ("FAIL", "BLOCKED", "ESCALATE")
                     and not (isinstance(s.output, dict) and "check" in s.output and "judge" not in s.output)]
    if run.status == "ABORTED" or failed_judges:
        return "judge_fail", failed_judges[:5] or [f"the run aborted at {run.final_node}"]
    return "unknown", texts[:5]


def decide(conflict: dict, facts: dict[str, dict]) -> dict:
    """Which of a contradiction's active facts is kept: the best trust grade, then the newest valid_from, then an open
    validity window (no valid_to), then the newest record. A tie on the first three is flagged for the person (the
    newest record is still drafted as the winner). Every other fact of the contradiction is superseded."""
    rows = [facts.get(f["fact_id"], f) for f in conflict["facts"]]

    def key(f: dict) -> tuple:
        return (_GRADE_RANK.get(f.get("trust_grade"), len(_GRADE_RANK)), _neg_time(f.get("valid_from")),
                0 if f.get("valid_to") is None else 1)

    ordered = sorted(rows, key=lambda f: (key(f), _neg_time(f.get("recorded_at")), f["fact_id"]))
    keep = ordered[0]
    tie = len(ordered) > 1 and key(ordered[1]) == key(keep) and ordered[1]["object"] != keep["object"]
    losers = [f["fact_id"] for f in ordered[1:] if f["object"] != keep["object"]]
    return {"subject": conflict["subject"], "predicate": conflict["predicate"], "keep_fact_id": keep["fact_id"],
            "keep_object": keep["object"], "supersede": sorted(losers), "tie": tie,
            "why": (f"{keep.get('trust_grade')} from {keep.get('valid_from')}"
                    + ("; a tie on grade and validity, newest record drafted" if tie else ""))}


# --- spec 0048's rules, as functions the tests call directly ------------------------------------------------------------

SAGA_MARK = "Compensated by saga-compensate"
SAGA_ACTIONS = ("reopen_parent", "reopen")
SAGA_ALL_ACTIONS = (*SAGA_ACTIONS, "irreversible", "already_compensated", "not_started", "skip")
LEDGER_ACTIONS = ("cancel_run", "cancel_task")  # spec 0056: what a rollback does to an effect
FINAL_ENDED = ("DELIVERED", "ABORTED")
ENDED_STATUSES = ("DELIVERED", "FAILED", "ABORTED", "UNKNOWN")
LANES = ("fast", "heavy", "verify")
_VERIFY_ROLE = re.compile(r"review|verif|judge|audit|check", re.IGNORECASE)
_HEALTH = {"connected": 1.0, "auth_required": 0.9, None: 0.8, "unknown": 0.8, "degraded": 0.5, "not_connected": 0.3}


def compensation_plan(parent: dict | None, tasks: list[dict], compensated: set[str]) -> list[dict]:
    """A saga's compensation, in reverse order of how its steps were done: the parent first (a DAG run puts it up for
    review last), then the sub-tasks' topological waves backwards, so a task is undone before what it waited on.
    Each step's action: `reopen` (in progress or in review: back to ready, its hold let go), `irreversible` (done: kept,
    flagged for a person), `already_compensated` (ready again with a saga's comment), `not_started` (backlog or ready),
    `skip` (blocked or cancelled). Each step names the task's `version`, which applying it expects. Pure: the same board
    gives the same plan."""
    plan = []
    if parent is not None and parent["status"] == "review":
        plan.append({"task_id": parent["id"], "from": "review", "action": "reopen_parent", "to": "in_progress",
                     "version": parent.get("version")})
    waves, cycle = topological_waves(tasks)
    ordered = [t for w in waves for t in w] + [t for t in tasks if t["id"] in cycle]
    for task in reversed(ordered):
        status = task["status"]
        if status in ("in_progress", "review"):
            action, to = "reopen", "ready"
        elif status == "done":
            action, to = "irreversible", "done"
        elif status in READY_STATUSES:
            action, to = ("already_compensated" if task["id"] in compensated else "not_started"), status
        else:
            action, to = "skip", status
        plan.append({"task_id": task["id"], "from": status, "action": action, "to": to, "version": task.get("version")})
    return plan


def _saga_sha256(run: Any, plan: list[dict], ledger: list[dict] | None = None) -> str:
    """The approved plan's sha256, over the failed run's status as well as the board's steps and versions, and (spec
    0056) the ledger plan when there is one."""
    body: dict = {"failed_run_id": run.run_id if run else None, "failed_run_status": run.status if run else None,
                  "plan": plan}
    if ledger:
        body["ledger"] = ledger
    return sha256_hex(body)


def ontology_gaps(facts: list[dict], min_count: int, doc: dict | None = None) -> dict:
    """What the runtime facts use that the ontology does not name: predicates (with the subject kinds and object
    shapes seen), entity kinds (a subject's or an entity object's prefix), and known predicates used on a subject kind
    outside their domain. Only what is seen at least `min_count` times is proposed; the rest is listed as rare. Facts
    asserted through the store always fit; these come from facts recorded under an older ontology or loaded around it."""
    from .ontology import ANY, ENTITY_KEY
    from .ontology_evolve import base_document

    doc = doc or base_document()  # spec 0057: the ontology in force, the file's unless a version was applied
    KIND_NAMES = {k["kind"] for k in doc["entity_kinds"]}  # noqa: N806 - the module's names, of this document
    PREDS = {p["predicate"]: p for p in doc["predicates"]}  # noqa: N806
    PREDICATE_NAMES = set(PREDS)  # noqa: N806

    def predicate(name: str) -> dict:
        return PREDS[name]

    def kind_of(key: Any) -> str | None:
        match = ENTITY_KEY.match(key) if isinstance(key, str) else None
        return match.group(1) if match else None

    preds: dict[str, dict] = {}
    kinds: dict[str, dict] = {}
    domains: dict[str, dict] = {}
    for fact in facts:
        if not fact.get("active", True):
            continue
        name, subject, obj = fact.get("predicate"), fact.get("subject"), fact.get("object")
        skind = kind_of(subject)
        okind = kind_of(obj)
        for kind, key in ((skind, subject), (okind, obj)):
            if kind is not None and kind not in KIND_NAMES:
                row = kinds.setdefault(kind, {"kind": kind, "count": 0, "examples": []})
                row["count"] += 1
                if key not in row["examples"] and len(row["examples"]) < 3:
                    row["examples"].append(key)
        if not isinstance(name, str):
            continue
        if name not in PREDICATE_NAMES:
            row = preds.setdefault(name, {"predicate": name, "count": 0, "domain": set(), "objects": set(),
                                          "scalar": False})
            row["count"] += 1
            if skind:
                row["domain"].add(skind)
            if okind:
                row["objects"].add(okind)
            else:
                row["scalar"] = True
            continue
        domain = predicate(name)["domain"]
        if domain != ANY and skind is not None and skind not in domain:
            row = domains.setdefault(name, {"predicate": name, "count": 0, "add_kinds": set()})
            row["count"] += 1
            row["add_kinds"].add(skind)
    rare = sorted([f"predicate {p}" for p, r in preds.items() if r["count"] < min_count]
                  + [f"kind {k}" for k, r in kinds.items() if r["count"] < min_count]
                  + [f"domain {d}" for d, r in domains.items() if r["count"] < min_count])
    return {
        "facts": len(facts), "min_count": min_count, "rare": rare,
        "predicates": [{**r, "domain": sorted(r["domain"]), "objects": sorted(r["objects"])}
                       for _, r in sorted(preds.items()) if r["count"] >= min_count],
        "kinds": [r for _, r in sorted(kinds.items()) if r["count"] >= min_count],
        "domains": [{**r, "add_kinds": sorted(r["add_kinds"])} for _, r in sorted(domains.items())
                    if r["count"] >= min_count],
    }


def ontology_patch(scan: dict, doc: dict | None = None, sha: str | None = None) -> dict:
    """The additive patch a scan asks for: new entity kinds, new many-valued predicates (a new single-valued one could
    turn facts already kept into contradictions), and domains widened. Nothing is removed or renamed. Drafted against
    `doc` and its sha256, the ontology in force (spec 0057), else the file's."""
    from .ontology import VERSION, source_sha256

    version = doc["version"] if doc else VERSION
    major, minor = version.split(".")
    return {
        "format": "central-hub-ontology-patch/v1", "base_version": version, "base_sha256": sha or source_sha256(),
        "target_version": f"{major}.{int(minor) + 1}",
        "add_entity_kinds": [{"kind": k["kind"], "description": f"Seen {k['count']} time(s) in the runtime facts; "
                                                                 "describe it before applying",
                              "examples": k["examples"]} for k in scan["kinds"]][:LISTED],
        "add_predicates": [{"predicate": p["predicate"], "description": f"Seen {p['count']} time(s) in the runtime "
                                                                         "facts; describe it before applying",
                            "domain": p["domain"] or "*", "range": {"entity_kinds": p["objects"], "scalar": p["scalar"]},
                            "single_valued": False} for p in scan["predicates"]][:LISTED],
        "widen_domains": [{"predicate": d["predicate"], "add_kinds": d["add_kinds"]} for d in scan["domains"]][:LISTED],
        "remove": [], "rename": [],
    }


def validate_ontology_patch(patch: dict, doc: dict | None = None, sha: str | None = None) -> list[str]:
    """Why a patch is not a backward-compatible addition, [] when it is: a removal or a rename, a name the ontology's
    own rules refuse or one it has already, a new single-valued predicate, a kind used that is neither known nor added,
    or a base that is not the ontology as it is now (`doc` and `sha`, the one in force, spec 0057; else the file's)."""
    from .ontology import PREDICATE_NAME, VERSION, source_sha256
    from .ontology_evolve import base_document

    doc = doc or base_document()
    KIND_NAMES = {k["kind"] for k in doc["entity_kinds"]}  # noqa: N806
    PREDS = {p["predicate"]: p for p in doc["predicates"]}  # noqa: N806
    PREDICATE_NAMES = set(PREDS)  # noqa: N806
    predicate = PREDS.get
    version = doc.get("version", VERSION)
    problems = []
    if patch.get("remove") or patch.get("rename"):
        problems.append("the patch removes or renames: only additions are backward compatible")
    if patch.get("base_version") != version or patch.get("base_sha256") != (sha or source_sha256()):
        problems.append("the patch is not drafted against the ontology as it is now")
    new_kinds = [k.get("kind") for k in patch.get("add_entity_kinds", [])]
    known = set(KIND_NAMES) | {k for k in new_kinds if isinstance(k, str)}
    for kind in new_kinds:
        if not isinstance(kind, str) or not re.fullmatch(r"[a-z][a-z-]{0,15}", kind):
            problems.append("an added kind is not 1 to 16 lower-case letters or '-'")
        elif kind in KIND_NAMES:
            problems.append(f"the kind {kind} is there already")
    if len(set(new_kinds)) != len(new_kinds):
        problems.append("an added kind is named twice")
    for item in patch.get("add_predicates", []):
        name = item.get("predicate")
        if not isinstance(name, str) or not PREDICATE_NAME.match(name):
            problems.append("an added predicate is not 1 to 32 lower-case letters or '_'")
            continue
        if name in PREDICATE_NAMES:
            problems.append(f"the predicate {name} is there already")
        if item.get("single_valued") is not False:
            problems.append(f"the new predicate {name} is single-valued: kept facts could contradict")
        domain = item.get("domain")
        used = ([] if domain == "*" else list(domain or [])) + list((item.get("range") or {}).get("entity_kinds", []))
        if any(k not in known for k in used):
            problems.append(f"the new predicate {name} names a kind that is neither known nor added")
    for item in patch.get("widen_domains", []):
        current = predicate(item.get("predicate", "")) if isinstance(item.get("predicate"), str) else None
        if current is None:
            problems.append("a widened domain names no predicate of the ontology")
        elif any(k not in known for k in item.get("add_kinds", [])):
            problems.append(f"the widened domain of {item['predicate']} names a kind that is neither known nor added")
    return problems


def graph_metrics(runs: list[tuple[Any, list]], graphs: dict[str, dict | None]) -> list[dict]:
    """Each graph's telemetry over the ended runs given (run, steps): completion (DELIVERED), abort and failure (FAILED
    or UNKNOWN) rates, the mean of each run's highest round, how often a bounded edge was exhausted (the run ended on an
    on_exhausted target), the slowest node (highest mean latency_ms a step measured), the flakiest (the highest share of
    verdicts other than PASS, at least two), and each judged node's flip rate (a FAIL then a PASS in one run)."""
    by_graph: dict[str, list] = {}
    for run, steps in runs:
        by_graph.setdefault(run.graph_id, []).append((run, steps))
    out = []
    for graph_id, items in sorted(by_graph.items()):
        data = graphs.get(items[0][0].graph_sha256)
        exhausted = {e["on_exhausted"] for e in (data or {}).get("edges", []) if "on_exhausted" in e}
        bound = max((e.get("max_rounds", 0) for e in (data or {}).get("edges", [])), default=0)
        kinds = {n["id"]: n["kind"] for n in (data or {}).get("nodes", [])}
        n = len(items)
        statuses = [r.status for r, _ in items]
        latency: dict[str, list[int]] = {}
        verdicts: dict[str, list[str]] = {}
        flips: dict[str, list[bool]] = {}
        rounds = []
        for run, steps in items:
            rounds.append(max((s.round_num for s in steps), default=0))
            seen: dict[str, list[str]] = {}
            judged: set[str] = set()
            for s in steps:
                out_ = s.output if isinstance(s.output, dict) else {}
                if isinstance(out_.get("latency_ms"), int):
                    latency.setdefault(s.node_id, []).append(out_["latency_ms"])
                if s.verdict is not None:
                    verdicts.setdefault(s.node_id, []).append(s.verdict)
                    seen.setdefault(s.node_id, []).append(s.verdict)
                # A judge is known by its graph, or, without the graph, by a judge's reply (its findings).
                if kinds.get(s.node_id) in ("judge", "panel") or (not kinds and "findings" in out_):
                    judged.add(s.node_id)
            for node, vs in seen.items():
                if node in judged and len(vs) >= 2:
                    flips.setdefault(node, []).append(any(a != "PASS" and b == "PASS" for a, b in zip(vs, vs[1:])))
        slow = max(latency.items(), key=lambda kv: (sum(kv[1]) / len(kv[1]), kv[0]), default=None)
        flaky = max(((k, sum(v != "PASS" for v in vs) / len(vs)) for k, vs in verdicts.items() if len(vs) >= 2),
                    key=lambda kv: (kv[1], kv[0]), default=None)
        out.append({
            "graph_id": graph_id, "runs": n, "max_rounds": bound,
            "completion_rate": round(statuses.count("DELIVERED") / n, 3),
            "abort_rate": round(statuses.count("ABORTED") / n, 3),
            "failure_rate": round((statuses.count("FAILED") + statuses.count("UNKNOWN")) / n, 3),
            "avg_rounds": round(sum(rounds) / n, 2),
            "exhausted_rate": round(sum(1 for r, _ in items if r.final_node in exhausted) / n, 3),
            "slowest_node": None if slow is None else {"node": slow[0], "avg_latency_ms": round(sum(slow[1]) / len(slow[1]))},
            "flakiest_node": None if flaky is None or flaky[1] == 0 else {"node": flaky[0], "not_pass_rate": round(flaky[1], 3)},
            "noisy_nodes": sorted(k for k, fs in flips.items() if len(fs) >= 1 and sum(fs) / len(fs) >= 0.5),
        })
    return out


def classify_graphs(metrics: list[dict], min_runs: int) -> list[dict]:
    """The optimization opportunities, each a rule over a graph with at least `min_runs` ended runs: `low_pass_rate`
    (under half delivered), `unstable` (a third or more FAILED or UNKNOWN), `excessive_rounds` (a quarter or more of the
    runs exhausted a bound, or the mean highest round at three quarters of the largest max_rounds or more) and
    `noisy_judge` (a judge that went from FAIL to PASS in at least half the runs it ran twice in)."""
    found = []
    for m in metrics:
        if m["runs"] < min_runs:
            continue
        if m["completion_rate"] < 0.5:
            found.append({"graph_id": m["graph_id"], "finding": "low_pass_rate", "value": m["completion_rate"]})
        if m["failure_rate"] >= 0.33:
            found.append({"graph_id": m["graph_id"], "finding": "unstable", "value": m["failure_rate"]})
        if m["exhausted_rate"] >= 0.25 or (m["max_rounds"] >= 2 and m["avg_rounds"] >= 0.75 * m["max_rounds"]):
            found.append({"graph_id": m["graph_id"], "finding": "excessive_rounds", "value": m["avg_rounds"]})
        for node in m["noisy_nodes"]:
            found.append({"graph_id": m["graph_id"], "finding": "noisy_judge", "value": node})
    return found


def tuning_proposal(found: list[dict], metrics: list[dict]) -> list[dict]:
    """One bounded change for each opportunity: max_rounds up by one and never past 10, a judge's rubric made
    explicit, the worker routed to the heavy lane, or an error-recovery schedule."""
    by_id = {m["graph_id"]: m for m in metrics}
    out = []
    for f in found:
        m = by_id[f["graph_id"]]
        if f["finding"] == "excessive_rounds":
            new = min(max(m["max_rounds"], 1) + 1, 10)
            change = f"max_rounds {m['max_rounds']} -> {new}" if new > m["max_rounds"] else "max_rounds stays 10; split the loop"
            why = f"mean highest round {m['avg_rounds']}, {m['exhausted_rate']:.0%} exhausted"
        elif f["finding"] == "noisy_judge":
            change, why = f"make {f['value']}'s criteria explicit (a checklist with pass thresholds)", "its verdict flips"
        elif f["finding"] == "low_pass_rate":
            change = "route the worker to the heavy lane (topology-route) and review the judge rubric"
            why = f"{m['completion_rate']:.0%} delivered"
        else:
            change, why = "schedule error-recovery over its failed runs", f"{m['failure_rate']:.0%} failed or unknown"
        out.append({"graph_id": f["graph_id"], "finding": f["finding"], "change": change, "why": why})
    return out


def _usable(model: dict, providers: dict[str, dict]) -> bool:
    provider = providers.get(model["provider_id"])
    return bool(model["enabled"]) and provider is not None and bool(provider["enabled"])


EFFICIENCY_FLOOR = 0.85


def _finite_float(value: Any, *, allow_zero: bool) -> float | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(num):
        return None
    if allow_zero:
        return num if num >= 0.0 else None
    return num if num > 0.0 else None


def _usage_per_call(entry: Mapping[str, Any] | None) -> tuple[float | None, float | None]:
    """Extract (cost_per_call, tokens_per_call) from a usage_by_model entry; None for missing or invalid metrics."""
    if not isinstance(entry, Mapping):
        return None, None
    calls = _finite_float(entry.get("calls"), allow_zero=False)
    cost = _finite_float(entry.get("cost_per_call"), allow_zero=True)
    if cost is None:
        cost = _finite_float(entry.get("avg_cost_usd"), allow_zero=True)
    if cost is None and calls is not None:
        total_cost = _finite_float(entry.get("cost_usd"), allow_zero=True)
        if total_cost is None:
            total_cost = _finite_float(entry.get("total_cost_usd"), allow_zero=True)
        if total_cost is not None:
            cost = total_cost / calls
    tokens = _finite_float(entry.get("tokens_per_call"), allow_zero=False)
    if tokens is None:
        tokens = _finite_float(entry.get("avg_tokens"), allow_zero=False)
    if tokens is None and calls is not None:
        total_tokens = _finite_float(entry.get("tokens_total"), allow_zero=False)
        if total_tokens is None:
            total_tokens = _finite_float(entry.get("tokens"), allow_zero=False)
        if total_tokens is None:
            t_in = _finite_float(entry.get("tokens_in"), allow_zero=True)
            t_out = _finite_float(entry.get("tokens_out"), allow_zero=True)
            if t_in is not None or t_out is not None:
                combined = (t_in or 0.0) + (t_out or 0.0)
                total_tokens = combined if combined > 0.0 else None
        if total_tokens is not None:
            tokens = total_tokens / calls
    return cost, tokens


def _efficiency_factors(
    models: list[dict], usage_by_model: Mapping[str, Mapping[str, Any]]
) -> dict[str, float]:
    """Bounded efficiency multiplier in [EFFICIENCY_FLOOR, 1.0] favoring lower observed cost/token burn per call
    without allowing an unreliable model to outrank a reliable one."""
    cost_map: dict[str, float | None] = {}
    tok_map: dict[str, float | None] = {}
    for m in models:
        mid = m["model_id"]
        c, tok = _usage_per_call(usage_by_model.get(mid))
        cost_map[mid] = c
        tok_map[mid] = tok
    costs = [c for c in cost_map.values() if c is not None]
    toks = [t for t in tok_map.values() if t is not None]
    min_cost = min(costs) if costs else None
    max_cost = max(costs) if costs else None
    min_tok = min(toks) if toks else None
    factors: dict[str, float] = {}
    span = 1.0 - EFFICIENCY_FLOOR
    for m in models:
        mid = m["model_id"]
        c_norm: float | None = None
        if costs:
            c = cost_map[mid]
            if c is None:
                c_norm = 0.5
            elif max_cost == 0.0 or max_cost == min_cost:
                c_norm = 1.0
            elif min_cost == 0.0:
                c_norm = max(0.0, 1.0 - (c / max_cost))  # type: ignore[operator]
            else:
                c_norm = min(1.0, min_cost / c)  # type: ignore[operator]
        t_norm: float | None = None
        if toks:
            t = tok_map[mid]
            if t is None:
                t_norm = 0.5
            else:
                t_norm = min(1.0, min_tok / t)  # type: ignore[operator]
        if c_norm is not None and t_norm is not None:
            raw = 0.7 * c_norm + 0.3 * t_norm
        elif c_norm is not None:
            raw = c_norm
        elif t_norm is not None:
            raw = t_norm
        else:
            factors[mid] = 1.0
            continue
        factors[mid] = max(EFFICIENCY_FLOOR, min(1.0, EFFICIENCY_FLOOR + span * raw))
    return factors


def score_models(
    data: dict,
    usage_by_model: Mapping[str, Mapping[str, Any]] | None = None,
) -> list[dict]:
    """Each usable model's score, reliability x health x speed (and optional bounded efficiency from `usage_by_model`),
    highest first: reliability is (ok + 1) / (calls + 2) over the recent steps that ran on it (Laplace's rule, so a
    model never used is 0.5); health is its provider's last probe (connected 1.0, auth_required 0.9, never probed 0.8,
    degraded 0.5, not_connected 0.3); speed is 0.5 + 0.5 x (0.6 x its tokens a second over the fastest's + 0.4 x the
    lowest latency over its own), an unmeasured part 0.5. When `usage_by_model` is provided, a bounded efficiency factor
    in [0.85, 1.0] favors lower observed cost/token burn per call when reliability and health are comparable."""
    providers = data["providers"]
    models = [m for m in data["models"] if _usable(m, providers)]
    tps = [m["tokens_per_sec"] for m in models if m["tokens_per_sec"]]
    lat = [m["latency_ms"] for m in models if m["latency_ms"]]
    best_tps, best_lat = max(tps, default=None), min(lat, default=None)
    efficiencies = _efficiency_factors(models, usage_by_model) if usage_by_model is not None else None
    out = []
    for m in models:
        calls = data["model_calls"].get(m["model_id"], {"calls": 0, "ok": 0})
        reliability = (calls["ok"] + 1) / (calls["calls"] + 2)
        provider = providers[m["provider_id"]]
        health = _HEALTH.get(provider["status"], 0.8)
        t = m["tokens_per_sec"] / best_tps if m["tokens_per_sec"] and best_tps else 0.5
        lt = best_lat / m["latency_ms"] if m["latency_ms"] and best_lat else 0.5
        speed = 0.5 + 0.5 * (0.6 * t + 0.4 * lt)
        base_score = reliability * health * speed
        row: dict[str, Any] = {
            "model_id": m["model_id"], "provider_id": m["provider_id"], "lane": provider["lane"],
            "calls": calls["calls"], "reliability": round(reliability, 4), "health": health,
            "speed": round(speed, 4),
        }
        if efficiencies is not None:
            eff = efficiencies[m["model_id"]]
            row["efficiency"] = round(eff, 4)
            row["score"] = round(base_score * eff, 4)
        else:
            row["score"] = round(base_score, 4)
        out.append(row)
    return sorted(out, key=lambda r: (-r["score"], r["model_id"]))


# Spec 0062: agent reliability in the capability graph's selection.
RELIABILITY_RUNS = 50  # the newest runs read (the run store's own list cap)
LOW_RELIABILITY = 0.3
RELIABILITY_MIN_OUTCOMES = 3
RUN_OUTCOME = {"DELIVERED": True, "FAILED": False, "ABORTED": False}


def agent_reliability(record: dict | None) -> float:
    """An agent's reliability from its record {"ok", "outcomes"}: (ok + 1) / (outcomes + 2), the Laplace estimate the
    topology loop uses for a model, so an agent with no history has the neutral prior 0.5."""
    record = record or {}
    return (record.get("ok", 0) + 1) / (record.get("outcomes", 0) + 2)


def rank_agents(agents: dict[str, set[str]], required: list[str], roles: list[str],
                record: dict[str, dict]) -> list[dict]:
    """Spec 0062: the agents covering every required capability, best first: a poor record (reliability below
    LOW_RELIABILITY over at least RELIABILITY_MIN_OUTCOMES outcomes) last, then skills (each required capability
    covered, each role label twice), then reliability, then id."""
    ranked = []
    for agent_id, caps in agents.items():
        if not set(required) <= caps:
            continue
        rec = record.get(agent_id) or {}
        reliability = agent_reliability(rec)
        poor = rec.get("outcomes", 0) >= RELIABILITY_MIN_OUTCOMES and reliability < LOW_RELIABILITY
        ranked.append({"agent_id": agent_id, "skills": len(set(required) & caps) + 2 * len(set(roles) & caps),
                       "reliability": round(reliability, 4), "outcomes": rec.get("outcomes", 0), "deprioritized": poor})
    return sorted(ranked, key=lambda r: (r["deprioritized"], -r["skills"], -r["reliability"], r["agent_id"]))


def score_agents(data: dict) -> list[dict]:
    """Each agent's reliability over its recent steps, as a model's, and the lane it routes in."""
    out = []
    for a in data["agents"]:
        calls = data["agent_calls"].get(a["agent_id"], {"calls": 0, "ok": 0})
        out.append({"agent_id": a["agent_id"], "lane": agent_lane(a, data), "calls": calls["calls"],
                    "reliability": round((calls["ok"] + 1) / (calls["calls"] + 2), 4)})
    return out


def agent_lane(agent: dict, data: dict) -> str:
    """fast when its primary model's provider is open_weight_fast, verify when its role reviews, judges, audits or
    checks, else heavy."""
    model = next((m for m in data["models"] if m["model_id"] == agent.get("primary_model")), None)
    provider = data["providers"].get(model["provider_id"]) if model else None
    if provider is not None and provider["lane"] == "open_weight_fast":
        return "fast"
    return "verify" if _VERIFY_ROLE.search(agent.get("role") or "") else "heavy"


def routing_plan(
    data: dict,
    usage_by_model: Mapping[str, Mapping[str, Any]] | None = None,
) -> dict:
    """Each lane's primary and fallback model, and the agents whose models would change. fast: the open-weight fast
    models by speed then score (any model when there is none); heavy: the others by score; verify: by reliability x
    health, its primary on another provider than heavy's when one is there. A fallback is on another provider than its
    primary when one is there."""
    scores = score_models(data, usage_by_model=usage_by_model)

    def pick(ranked: list[dict], avoid: str | None = None) -> tuple[str | None, str | None]:
        if not ranked:
            return None, None
        primary = next((r for r in ranked if r["provider_id"] != avoid), ranked[0])
        rest = [r for r in ranked if r is not primary]
        fallback = next((r for r in rest if r["provider_id"] != primary["provider_id"]), rest[0] if rest else None)
        return primary["model_id"], fallback["model_id"] if fallback else None

    fast = [r for r in scores if r["lane"] == "open_weight_fast"] or scores
    fast = sorted(fast, key=lambda r: (-r["speed"], -r["score"], r["model_id"]))
    heavy = [r for r in scores if r["lane"] != "open_weight_fast"] or scores
    verify = sorted(heavy, key=lambda r: (-(r["reliability"] * r["health"]), -r["score"], r["model_id"]))
    lanes = {"fast": pick(fast), "heavy": pick(heavy)}
    heavy_provider = next((r["provider_id"] for r in scores if r["model_id"] == lanes["heavy"][0]), None)
    lanes["verify"] = pick(verify, avoid=heavy_provider)
    assignments = []
    for agent in data["agents"]:
        lane = agent_lane(agent, data)
        primary, fallback = lanes[lane]
        if primary is None or (agent["primary_model"], agent["fallback_model"]) == (primary, fallback):
            continue
        assignments.append({"agent_id": agent["agent_id"], "lane": lane, "version": agent["version"],
                            "from": [agent["primary_model"], agent["fallback_model"]],
                            "primary_model": primary, "fallback_model": fallback})
    return {"lanes": {k: {"primary": v[0], "fallback": v[1]} for k, v in lanes.items()}, "assignments": assignments}


def _neg_time(value: Any) -> float:
    if not isinstance(value, str):
        return 0.0
    try:
        return -datetime.datetime.fromisoformat(value).timestamp()
    except ValueError:
        return 0.0


def _max_parallel(request: NodeRequest) -> int:
    return _whole(request.inputs.get("max_parallel"), MAX_PARALLEL_DEFAULT, 1, MAX_PARALLEL_MAX)


def _input_text(request: NodeRequest, key: str, default: str, limit: int) -> str:
    value = request.inputs.get(key)
    return value.strip()[:limit] if isinstance(value, str) and value.strip() else default


def _text_or_none(value: Any) -> str | None:
    return value if isinstance(value, str) and value else None


def _agent_of(request: NodeRequest) -> str | None:
    """The agent a run runs as: its node's, else the one its parent assigned (inputs.assignee_agent_id)."""
    return _text_or_none(request.agent) or _text_or_none(request.inputs.get("assignee_agent_id"))


def _whole(value: Any, default: int, low: int, high: int) -> int:
    if isinstance(value, str) and value.isdigit():
        return max(low, min(high, int(value)))
    return default


def _filters(request: NodeRequest) -> dict:
    subject, predicate = request.inputs.get("subject") or None, request.inputs.get("predicate") or None
    return {"subject": subject if isinstance(subject, str) else None,
            "predicate": predicate if isinstance(predicate, str) else None}


def _attempt_run_id(run_id: str, round_num: int) -> str:
    """A restart's run id: this recovery run's and the attempt's round, so an attempt checked again is the same id."""
    return f"{run_id[:100]}-attempt-{round_num}"


# --- spec 0050: a plan made real, and pass@k over the recorded runs ------------------------------------------------------

PLAN_ACTIONS = ("publish_task_graph", "deliver_plan")
PR_ACTIONS = ("ready_pull_request",)  # spec 0059: queued for approval, never opened by the run
PLAN_TASKS_MAX = 50
PLAN_KEY = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
PLAN_GRAPH = re.compile(r"^[a-z0-9][a-z0-9-]{0,48}\.json$")
PLAN_LABEL = "loop:plan-decompose"
_PLAN_FENCE = re.compile(r"```(?:json)?[ \t]*\n(.*?)\n```", re.DOTALL)
_PLAN_TASK_KEYS = frozenset({"key", "title", "description", "acceptance", "owner", "depends_on", "priority", "graph",
                             "role", "capabilities"})
PLAN_CAPS_MAX = 8
PLAN_CAP = re.compile(r"^[a-z0-9][a-z0-9_-]{0,31}$")


def find_plan(text: Any) -> dict | None:
    """The structured plan in a JSON string, or in a worker's reply: the last fenced ```json block holding an object
    with a `tasks` list. None when there is none (a reply in prose)."""
    if not isinstance(text, str) or not text.strip():
        return None
    candidates = [text] if text.lstrip().startswith("{") else []
    candidates += list(reversed(_PLAN_FENCE.findall(text)))
    for raw in candidates:
        try:
            value = json.loads(raw)
        except ValueError:
            continue
        if isinstance(value, dict) and isinstance(value.get("tasks"), list):
            return normalize_plan(value)
    return None


def normalize_plan(plan: Any) -> Any:
    """Spec 0056: the planner's schema ({"epic_title", "tasks": [{"id", "title", "role", "capabilities",
    "depends_on", "acceptance_criteria"}]}) as the board's ({"title", "tasks": [{"key", ..., "acceptance"}]});
    anything else as it is, so validate_plan says what is wrong with it."""
    if not isinstance(plan, dict):
        return plan
    out = dict(plan)
    if "epic_title" in out and "title" not in out:
        out["title"] = out.pop("epic_title")
    if isinstance(out.get("tasks"), list):
        tasks = []
        for task in out["tasks"]:
            if isinstance(task, dict):
                task = dict(task)
                if "id" in task and "key" not in task:
                    task["key"] = task.pop("id")
                if "acceptance_criteria" in task and "acceptance" not in task:
                    task["acceptance"] = task.pop("acceptance_criteria")
            tasks.append(task)
        out["tasks"] = tasks
    return out


def validate_plan(plan: Any) -> list[str]:
    """Every reason a plan cannot go on the board (empty when it can): an object {"title", "description"?, "tasks"}
    of 1 to PLAN_TASKS_MAX tasks, each {"key", "title", "description"?, "acceptance"? (a list of sentences), "owner"?
    (an agent id), "depends_on"? (keys of this plan), "priority"? (p0 to p3), "graph"? (a loop file a task-dag run
    starts for it)}; keys unique, every dependency a key of the plan, no cycle, no text shaped like a credential."""
    from .work_store import ACCEPTANCE_MAX, ACTOR as AGENT, CRITERION_MAX, DEPENDS_MAX, PRIORITIES, TITLE_MAX
    from .work_store import looks_like_a_credential

    plan = normalize_plan(plan)
    if not isinstance(plan, dict) or set(plan) - {"title", "description", "tasks"}:
        return ['the plan is {"title", "description"?, "tasks"} and nothing else']
    problems: list[str] = []

    def text(value: Any, what: str, low: int, high: int) -> None:
        if not isinstance(value, str) or not low <= len(value.strip() if low else value) <= high:
            problems.append(f"{what} is text of {low} to {high} characters")
        elif looks_like_a_credential(value) or "\x00" in value:
            problems.append(f"{what} looks like it holds a credential")

    text(plan.get("title"), "the plan's title", 1, TITLE_MAX - 10)
    if "description" in plan:
        text(plan["description"], "the plan's description", 0, 4000)
    tasks = plan.get("tasks")
    if not isinstance(tasks, list) or not 1 <= len(tasks) <= PLAN_TASKS_MAX:
        return problems + [f"tasks is a list of 1 to {PLAN_TASKS_MAX} tasks"]
    keys: list[str] = []
    for i, task in enumerate(tasks):
        where = f"task {i + 1}"
        if not isinstance(task, dict) or set(task) - _PLAN_TASK_KEYS:
            problems.append(f"{where} is an object of {', '.join(sorted(_PLAN_TASK_KEYS))}")
            continue
        key = task.get("key")
        if not isinstance(key, str) or not PLAN_KEY.match(key):
            problems.append(f"{where}'s key is 1 to 40 lower-case letters, digits, '_' or '-'")
        elif key in keys:
            problems.append(f"{where}'s key is used twice")
        else:
            keys.append(key)
        text(task.get("title"), f"{where}'s title", 1, TITLE_MAX)
        if "description" in task:
            text(task["description"], f"{where}'s description", 0, 4000)
        acceptance = task.get("acceptance", [])
        if not isinstance(acceptance, list) or len(acceptance) > ACCEPTANCE_MAX:
            problems.append(f"{where}'s acceptance is a list of at most {ACCEPTANCE_MAX} sentences")
        else:
            for item in acceptance:
                text(item, f"{where}'s acceptance criterion", 1, CRITERION_MAX)
        if task.get("owner") is not None and (not isinstance(task["owner"], str) or not AGENT.match(task["owner"])):
            problems.append(f"{where}'s owner is an agent id")
        if task.get("priority") is not None and task["priority"] not in PRIORITIES:
            problems.append(f"{where}'s priority is one of {', '.join(PRIORITIES)}")
        if task.get("graph") is not None and (not isinstance(task["graph"], str) or not PLAN_GRAPH.match(task["graph"])):
            problems.append(f"{where}'s graph is a loop file name, such as pr-review-loop.json")
        if task.get("role") is not None and (not isinstance(task["role"], str) or not PLAN_CAP.match(task["role"])):
            problems.append(f"{where}'s role is 1 to 32 lower-case letters, digits, '_' or '-'")
        caps = task.get("capabilities", [])
        if not isinstance(caps, list) or len(caps) > PLAN_CAPS_MAX or not all(
                isinstance(c, str) and PLAN_CAP.match(c) for c in caps):
            problems.append(f"{where}'s capabilities is a list of at most {PLAN_CAPS_MAX} names of 1 to 32 lower-case "
                            "letters, digits, '_' or '-'")
        deps = task.get("depends_on", [])
        if not isinstance(deps, list) or len(deps) > DEPENDS_MAX or not all(isinstance(d, str) for d in deps):
            problems.append(f"{where}'s depends_on is a list of at most {DEPENDS_MAX} keys")
    if problems:
        return problems
    for i, task in enumerate(tasks):
        for dep in task.get("depends_on", []):
            if dep not in keys:
                problems.append(f"task {i + 1} depends on a key the plan does not have")
            elif dep == task["key"]:
                problems.append(f"task {i + 1} depends on itself")
    if not problems:
        _, cycle = topological_waves([{"id": t["key"], "depends_on": t.get("depends_on", [])} for t in tasks])
        if cycle:
            problems.append(f"the tasks' depends_on close a cycle ({', '.join(cycle[:10])})")
    return problems


def plan_task_ids(run_id: str) -> str:
    """The epic's id for a plan delivered by `run_id`: the same run always gives the same id, so a delivery tried
    again finds what it made and makes nothing twice."""
    return "plan-" + sha256_hex(run_id)[:10]


def plan_tasks(plan: dict, run_id: str) -> list[dict]:
    """The board rows a valid plan becomes, in creation order: the epic (status ready, linked to the run), then each
    task as its sub-task (ready, linked to the run), depends_on mapped to the sub-tasks' ids."""
    plan = normalize_plan(plan)
    epic = plan_task_ids(run_id)
    rows = [{"id": epic, "title": plan["title"].strip(), "description": plan.get("description", "")
             or f"Plan delivered by plan-decompose-loop run {run_id}.", "status": "ready", "run_id": run_id,
             "labels": [PLAN_LABEL, "epic"], "actor": ACTOR}]
    ids = {t["key"]: f"{epic}-{t['key']}" for t in plan["tasks"]}
    for t in plan["tasks"]:
        labels = ([PLAN_LABEL] + ([f"graph:{t['graph']}"] if t.get("graph") else [])
                  + ([f"role:{t['role']}"] if t.get("role") else []) + [f"cap:{c}" for c in t.get("capabilities", [])])
        row = {"id": ids[t["key"]], "title": t["title"].strip(), "description": t.get("description", ""),
               "status": "ready", "priority": t.get("priority") or "p1", "parent_task_id": epic, "run_id": run_id,
               "labels": labels, "acceptance": [{"text": a, "done": False} for a in t.get("acceptance", [])],
               "depends_on": [ids[d] for d in t.get("depends_on", [])], "actor": ACTOR}
        if t.get("owner"):
            row["assignee_agent_id"] = t["owner"]
        rows.append(row)
    return rows


def pass_at_k(n: int, c: int, k: int) -> float | None:
    """The unbiased pass@k (Chen et al. 2021): the chance that at least one of k runs drawn without replacement from
    n recorded runs, c of them passing, passes: 1 - C(n-c, k) / C(n, k). None when n < k."""
    if k < 1 or n < k:
        return None
    return 1.0 - math.comb(n - c, k) / math.comb(n, k)


def pass_hat_k(n: int, c: int, k: int) -> float | None:
    """pass^k, the reliability: the chance that all k runs drawn without replacement pass, C(c, k) / C(n, k) (the
    unbiased estimator of p^k). None when n < k."""
    if k < 1 or n < k:
        return None
    return math.comb(c, k) / math.comb(n, k)


def eval_metrics(runs: list[tuple], k: int) -> list[dict]:
    """Per graph, from (graph_id, status) or (graph_id, status, assisted) of ended runs: n, c (DELIVERED on its own:
    spec 0056 counts a run a person answered as `assisted`, never as a pass), pass@1, pass@k and pass^k, rounded."""
    by_graph: dict[str, list[tuple[str, bool]]] = {}
    for item in runs:
        graph_id, status = item[0], item[1]
        by_graph.setdefault(graph_id, []).append((status, bool(item[2]) if len(item) > 2 else False))
    out = []
    for graph_id, rows in sorted(by_graph.items()):
        n = len(rows)
        c = sum(1 for status, helped in rows if status == "DELIVERED" and not helped)
        assisted = sum(1 for status, helped in rows if status == "DELIVERED" and helped)
        at_k, hat_k = pass_at_k(n, c, k), pass_hat_k(n, c, k)
        out.append({"graph_id": graph_id, "n": n, "c": c, "assisted": assisted, "pass_at_1": round(c / n, 4),
                    "pass_at_k": None if at_k is None else round(at_k, 4),
                    "pass_hat_k": None if hat_k is None else round(hat_k, 4)})
    return out


def regressions(metrics: list[dict], baseline: dict[str, float], tolerance: float) -> list[dict]:
    """The graphs whose pass^k (pass@1 when there are fewer than k runs) fell more than `tolerance` below the
    baseline's."""
    out = []
    for m in metrics:
        base = baseline.get(m["graph_id"])
        now = m["pass_hat_k"] if m["pass_hat_k"] is not None else m["pass_at_1"]
        if isinstance(base, (int, float)) and not isinstance(base, bool) and base - now > tolerance + 1e-9:
            out.append({"graph_id": m["graph_id"], "baseline": round(float(base), 4), "now": now,
                        "drop": round(float(base) - now, 4)})
    return out


def _fraction(value: Any, default: float) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return number if 0.0 <= number <= 1.0 else default


def _flag(value: Any) -> bool:
    return isinstance(value, str) and value.strip().lower() in ("true", "1", "yes")


def _when(value: Any) -> datetime.datetime | None:
    if isinstance(value, datetime.datetime):
        return value if value.tzinfo else value.replace(tzinfo=datetime.timezone.utc)
    if isinstance(value, str):
        try:
            parsed = datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
        return parsed if parsed.tzinfo else parsed.replace(tzinfo=datetime.timezone.utc)
    return None


def _baseline(raw: Any, previous: dict | None) -> tuple[dict[str, float] | None, str]:
    """(graph id -> pass^k, where it came from): inputs.baseline when given (None when it is not a valid object), else
    the numbers of the last delivered eval run, else nothing to compare with."""
    if raw is not None:
        try:
            value = json.loads(raw) if isinstance(raw, str) else None
        except ValueError:
            value = None
        if not isinstance(value, dict) or not all(
                isinstance(v, (int, float)) and not isinstance(v, bool) and 0 <= v <= 1 for v in value.values()):
            return None, "inputs.baseline"
        return {str(k): float(v) for k, v in value.items()}, "inputs.baseline"
    if previous and isinstance(previous.get("graphs"), list):
        kept = {g["graph_id"]: (g["pass_hat_k"] if g.get("pass_hat_k") is not None else g.get("pass_at_1"))
                for g in previous["graphs"] if isinstance(g, dict) and isinstance(g.get("graph_id"), str)}
        return {k: v for k, v in kept.items() if isinstance(v, (int, float))}, f"run:{previous.get('run_id')}"
    return {}, "none"


def _child_graph(task: dict, request: NodeRequest) -> str | None:
    """The loop file a sub-task's child run starts: its `graph:<file>.json` label, else inputs.child_graph, else None."""
    for label in task.get("labels") or []:
        if label.startswith("graph:") and PLAN_GRAPH.match(label[6:]):
            return label[6:]
    fallback = request.inputs.get("child_graph")
    return fallback if isinstance(fallback, str) and PLAN_GRAPH.match(fallback) else None


def child_run_id(run_id: str, task_id: str) -> str:
    """The child run a task-dag run starts for a sub-task: the same pair always gives the same id, so a dispatch
    tried again finds the run it started (409) rather than starting a second."""
    return "dag-" + sha256_hex([run_id, task_id])[:20]


def trial_run_id(run_id: str, task_index: int, trial: int) -> str:
    """An eval trial's run (spec 0056): the same eval run, task and trial always give the same id, so a woken run
    finds the trials it started rather than starting them again."""
    return "eval-" + sha256_hex([run_id, task_index, trial])[:20]


def _suite(raw: Any) -> tuple[list[dict], str | None]:
    """inputs.suite as checked tasks {"id", "graph", "inputs", "inputs_sha256"}, or the reason it is not one."""
    try:
        value = json.loads(raw) if isinstance(raw, str) else None
    except ValueError:
        value = None
    shape = (f'inputs.suite is a JSON list of 1 to {EVAL_SUITE_MAX} {{"graph": "<file>.json", "inputs"?: {{...}}, '
             '"id"?}}, each input a string')
    if not isinstance(value, list) or not 1 <= len(value) <= EVAL_SUITE_MAX:
        return [], shape
    out = []
    for i, item in enumerate(value):
        if not isinstance(item, dict) or set(item) - {"graph", "inputs", "id"}:
            return [], shape
        graph, inputs = item.get("graph"), item.get("inputs", {})
        if not isinstance(graph, str) or not PLAN_GRAPH.match(graph):
            return [], f"suite task {i + 1}'s graph is a loop file name, such as pr-review-loop.json"
        if not isinstance(inputs, dict) or len(inputs) > 32 or not all(
                isinstance(k, str) and re.fullmatch(r"[a-z][a-z0-9_]{0,63}", k) and isinstance(v, str) and len(v) <= 4000
                for k, v in inputs.items()):
            return [], f"suite task {i + 1}'s inputs are at most 32 snake_case names, each a string"
        digest = sha256_hex(inputs)
        task_id = item.get("id") if isinstance(item.get("id"), str) and PLAN_KEY.match(item["id"]) else (
            f"{graph.removesuffix('.json')}#{digest[:12]}")
        out.append({"id": task_id, "graph": graph, "inputs": dict(inputs), "inputs_sha256": digest})
    if len({t["id"] for t in out}) != len(out):
        return [], "suite tasks' ids are used once each"
    return out, None


def _json_list(raw: Any, key: str) -> list:
    """A JSON list, or an object's `key` list (a string is parsed first): its items, at most CLAIMS_MAX."""
    try:
        value = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        return []
    if isinstance(value, dict):
        value = value.get(key)
    if not isinstance(value, list):
        return []
    return [v for v in value if isinstance(v, (dict, str))][:CLAIMS_MAX]


def _paths(raw: Any) -> list[str]:
    """Comma- or newline-separated paths (or a JSON list), each trimmed, empty ones left out."""
    if isinstance(raw, list):
        items = raw
    elif isinstance(raw, str):
        items = re.split(r"[,\n]", raw)
    else:
        return []
    return [p.strip() for p in items if isinstance(p, str) and p.strip()][:500]


def _under(path: str, prefix: str) -> bool:
    prefix = prefix.rstrip("/")
    return path == prefix or path.startswith(prefix + "/")


def _assisted(events: list[dict]) -> bool:
    """Whether a person answered the run's ask (spec 0056): such a delivery is assisted, not an autonomous pass."""
    return any(e.get("kind") == "answer" for e in events)


def _fact_list(raw: Any) -> list[dict]:
    """A JSON list of facts, or an object {"facts": [...]}: the dicts in it, at most 100; [] for anything else."""
    try:
        value = json.loads(raw) if isinstance(raw, str) else raw
    except ValueError:
        return []
    if isinstance(value, dict):
        value = value.get("facts")
    if not isinstance(value, list):
        return []
    return [f for f in value if isinstance(f, dict)][:100]


def _ingest_id(fact: dict) -> str:
    from .runtime_facts import ingest_fact_id

    return ingest_fact_id(fact["subject"], fact["predicate"], fact["object"])


def _role_words(role: Any) -> list[str]:
    """An agent's role as capability names: each lower-case word of it."""
    return re.findall(r"[a-z0-9][a-z0-9_-]{0,31}", role.lower()) if isinstance(role, str) else []


def _start_child(dispatcher: Any, body: dict, parent_run_id: str) -> Any:
    """dispatcher.start with the parent named (spec 0056), or without for a dispatcher that takes no parent."""
    try:
        params = inspect.signature(dispatcher.start).parameters
    except (TypeError, ValueError):
        params = {}
    if "parent_run_id" in params:
        return dispatcher.start(body, parent_run_id=parent_run_id)
    return dispatcher.start(body)


def wrap(executors: Any, context: OpsContext | None, *, dry_run: bool) -> Any:
    """The run's executors with OpsExecutor in front of its scripts (worker and judge as they are)."""
    from .runner import Executors

    if context is None:
        return executors
    return Executors(executors.worker, executors.judge, OpsExecutor(executors.script, context, dry_run=dry_run),
                     executors.adapters)


__all__ = ["FAILURE_MODES", "OPS_CHECKS", "OpsContext", "OpsExecutor", "child_run_id", "classify_failure",
           "normalize_plan", "trial_run_id",
           "classify_graphs", "compensation_plan", "decide", "eval_metrics", "find_plan", "graph_metrics",
           "ontology_gaps", "ontology_patch", "pass_at_k", "pass_hat_k", "plan_task_ids", "plan_tasks", "regressions",
           "routing_plan", "score_models", "topological_waves", "tuning_proposal", "validate_ontology_patch",
           "validate_plan", "wrap"]
