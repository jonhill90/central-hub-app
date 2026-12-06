"""The operational loops' deterministic script checks (spec 0047, arXiv:2608.21156v2). Standard library only.

Three graphs in graphs/ are made only of script nodes, asks and ends, so they spend no model token and every step is
decided here, from the stores, never by a model:

- `task-dag-execute.json` (G-Exec): `task_dag_plan`, `task_dag_dispatch`, `task_dag_verify`, `task_dag_close`.
- `error-recovery.json` (G-Recover, Fig. 8): `recovery_inspect`, `recovery_classify`, `recovery_attempt`,
  `recovery_verify`.
- `contradiction-resolve.json` (G-Contradict): `contradictions_pull`, `contradictions_evaluate`,
  `contradictions_draft`, `contradictions_apply`.

`OpsExecutor` wraps a run's script executor: a check named above runs here, any other goes to the executor it wraps
(the stub of a dry run, the bound commands of `loop-engine run`, the live workbench's), so the other graphs run as
before. The dispatcher wraps every run it starts. Each check reads the stores as they are now, so a run resumed in
another process, or after a pause at its ask, decides from the board and the facts again rather than from memory; what
an earlier step settled (a draft's sha256, an attempt's run id) is read back from the run's own checkpointed steps.

Dry and live. In a dry run (the run row's dry_run) nothing is changed: reads are real, a write says what it would do
(`"applied": false`), and the task DAG's later waves are walked as if the earlier ones were done (the wave a round is
on is its round number), so a dry run shows the whole wave plan and delivers. A live run writes: sub-tasks move to
in_progress linked to the run, the parent to review; a failed run is resumed or its graph started again; superseding
facts are appended. A store a check needs and does not have is BLOCKED, never a PASS.
"""

from __future__ import annotations

import contextlib
import datetime
import re
import time
from dataclasses import dataclass
from typing import Any, Callable

from .checkpoint import RUN_ID, canonical_json
from .graph_analyze import contradictions
from .ontology import GRADE_NAMES
from .providers import NodeRequest, NodeResult
from .runner import sha256_hex
from .work_store import CLOSED_STATUSES, READY_STATUSES, TASK_ID
from .workbench import WorkbenchConflict, WorkbenchError, WorkbenchInvalid, WorkbenchNotFound

TASK_DAG_CHECKS = ("task_dag_plan", "task_dag_dispatch", "task_dag_verify", "task_dag_close")
RECOVERY_CHECKS = ("recovery_inspect", "recovery_classify", "recovery_attempt", "recovery_verify")
CONTRADICTION_CHECKS = ("contradictions_pull", "contradictions_evaluate", "contradictions_draft",
                        "contradictions_apply")
OPS_CHECKS = frozenset(TASK_DAG_CHECKS + RECOVERY_CHECKS + CONTRADICTION_CHECKS)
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
        if self.dry_run:
            chunk = _dry_chunks(children, cap)
            wave = chunk[request.round_num - 1] if request.round_num <= len(chunk) else []
            out = {"parent_task_id": parent["id"], "applied": False, "round": request.round_num,
                   "would_dispatch": [t["id"] for t in wave]}
            return ("PASS" if wave else "FAIL"), out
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

    def _task_dag_verify(self, request: NodeRequest) -> tuple[str, dict]:
        parent, children = self._dag(request)
        if self.dry_run:
            rounds = len(_dry_chunks(children, _max_parallel(request)))
            done = request.round_num >= rounds
            return ("PASS" if done else "FAIL"), {"parent_task_id": parent["id"], "applied": False,
                                                  "simulated": True, "round": request.round_num, "rounds": rounds}
        statuses = self._statuses(request, children)
        open_tasks = [t for t in children if t["status"] not in CLOSED_STATUSES]
        in_flight = [t["id"] for t in open_tasks if t["status"] in ("in_progress", "review")]
        ready = [t["id"] for t in children if _dispatchable(t, children, statuses)]
        stuck = [t["id"] for t in open_tasks if t["id"] not in in_flight and t["id"] not in ready]
        out = {"parent_task_id": parent["id"], "open": len(open_tasks), "in_flight": in_flight[:LISTED],
               "ready": ready[:LISTED], "stuck": stuck[:LISTED]}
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

    # --- G-Recover: Fig. 8's error-recovery loop ------------------------------------------------------------------------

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
        wait = _whole(request.inputs.get("wait_seconds"), WAIT_DEFAULT, 0, WAIT_MAX)
        before = attempt.get("events_before") if isinstance(attempt.get("events_before"), int) else 0
        deadline = time.monotonic() + wait
        status = None
        while True:
            with contextlib.closing(self.context.store_factory()) as store:  # type: ignore[misc]
                run = store.get_run(target)
                # A resumed run is judged only once its own `resumed` (or a restart's first) event is written: until
                # then its row still says how it failed before the attempt.
                moved = run is not None and len(store.events(target)) > before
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


def _neg_time(value: Any) -> float:
    if not isinstance(value, str):
        return 0.0
    try:
        return -datetime.datetime.fromisoformat(value).timestamp()
    except ValueError:
        return 0.0


def _max_parallel(request: NodeRequest) -> int:
    return _whole(request.inputs.get("max_parallel"), MAX_PARALLEL_DEFAULT, 1, MAX_PARALLEL_MAX)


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


def wrap(executors: Any, context: OpsContext | None, *, dry_run: bool) -> Any:
    """The run's executors with OpsExecutor in front of its scripts (worker and judge as they are)."""
    from .runner import Executors

    if context is None:
        return executors
    return Executors(executors.worker, executors.judge, OpsExecutor(executors.script, context, dry_run=dry_run),
                     executors.adapters)


__all__ = ["FAILURE_MODES", "OPS_CHECKS", "OpsContext", "OpsExecutor", "classify_failure", "decide",
           "topological_waves", "wrap"]
