"""Starting and resuming runs from the API (spec 0023): `POST /runs` and `POST /runs/<run id>/resume`. Standard library.

    dispatcher = Dispatcher(store_factory, "graphs/", max_concurrent=2)
    make_server(store_factory, dispatcher=dispatcher)

A graph is named by its file name in `graphs_dir` and nothing else: a path, `..`, or a link that leads out of the
folder is refused before any file is read. The graph is validated (V01 to V08) and every node checked for an
executor before a run row is written or a thread started; then the run row is created in the request, so a second
request for the same run id is `409`, and a background thread runs the graph with its own store, checkpointing every
step as `loop-engine run` does. At most `max_concurrent` runs go at once; one more is `429`.

Dry runs only by default: stub executors and an empty change, so no model is called and no token spent. A dry run may
name its change's paths in `changed_files` (as `loop-engine run --dry-run --changed-file`), so a risk diamond sees
them: at most MAX_CHANGED relative paths, each 1 to MAX_PATH printable ASCII characters with no leading '/', no
backslash and no '..' segment; anything else, or changed files for a live run, is `422` before a graph is read. A
resume runs with an empty change, as before. A caller of the library may pass `live`, a function giving the
executors and diff source of a live run (given the graph and the run id when it takes them, as workbench_live.py's
does); without it a request for one is `403`. Spec 0040: the run row records `dry_run`; a resume with no `dry_run`
keeps the run's own, and a run resumes only as it started: a live run asked to resume dry is `409`
(`live_run_dry_resume`), and a dry run asked to resume live is `409` (`dry_run_live_resume`). A resume finds the run's graph in `graphs_dir` by its sha256, so a graph that changed since the run
started is not used for it.

`catalog()` is what `GET /graphs` answers (spec 0026): each plain `*.json` file in the folder (no link that leads
out of it, no subfolder), validated, as its file name, graph id, description, node count and largest `max_rounds`.
A file that is not a valid graph is listed with `valid: false` and its diagnostic codes only, never their text, its
content or a path. `topology(name)` is what `GET /graphs/<name>` answers (spec 0028): one valid graph's nodes, panels
and edges, each with only its routing fields (never a connection, a path or the file's text).

Guards before a run starts (spec 0028), all under the dispatcher's lock and before a slot is taken, so two requests
at once see each other:

- Collision: a run that names `changed_files` is refused `409` (`changed_files_conflict`) when a path is also named
  by an open run (RUNNING, PAUSED_ASK or UNKNOWN in the store, or starting on this server), unless it gives
  `force_reason` (1 to MAX_REASON characters once trimmed); then it starts and a `collision_override` event records
  the reason and the conflicts.
- Pressure: with a `pressure` gate (`pressure.py`), a refusal is `503` (`pressure_gate_refused`) with its reasons.
- Slots: a run in the store that is UNKNOWN holds a slot as one running here does; `429` when none is free.

Spec 0031 adds two routes, each reading the store under the same lock:

- `reclaim(run_id, body)`, `POST /runs/<id>/reclaim`: an UNKNOWN run (`404` when missing, `409` `not_unknown`
  otherwise, so a DELIVERED or ABORTED run is never touched) is assessed by `reclaim.assess`, on the controller's
  `evidence` from the body (each field typed; `400` for anything else) or else on the host's probes the dispatcher was
  given (`reclaim_probes`, `/proc` under `serve`). With neither, or a probe that fails, it is kept. Freed, the run is
  FAILED with a `reclaim_freed` event (`reclaim_unknown`), and so stops holding its slot and its changed files. Kept,
  it is `409` `reclaim_kept` with the decision's reason; a run held by a controller, here or on another server, is
  kept as `held`. No pid is stored on a run, so without evidence only a reboot frees one.
- `pressure_status()`, `GET /pressure`: the gate's verdict now, with the in-flight count `_launch` would use (read
  under the lock; the probes run after it, so a slow swap sample never holds a start); with the gate off,
  `enabled: false` and `ok: null`, never a pass that was not measured.

Spec 0044 (Audit #11): every run this server starts or resumes holds a lease in its row, owned by the dispatcher
(`lease_owner`, `serve-<hex>` by default) for `lease_ttl` seconds and renewed by a heartbeat thread every third of that
while the run goes; a run that pauses or fails lets it go. Before a run is started or resumed and before a reclaim, the
dispatcher reclaims every RUNNING or UNKNOWN run whose lease has run out and that no controller holds (not one of its
own, and its lock free): it is FAILED with a `reclaim_freed` event (`lease_expired`), so a crashed worker never keeps a
slot. A store without the lease columns (a schema not yet migrated) runs as before, unleased.

Spec 0041: with `runtime_facts` (a factory of the runtime facts store, `runtime_facts.py`), a run this server takes to
DELIVERED, started or resumed, has its receipt's facts appended once: `verdict DELIVERED`, `status delivered` and
`delivered_receipt`, `measured_live` from a `run_receipt` whose sha256 is the one the run's row holds. They are written
after the run is final, so a failure to write them is logged and never changes the run.

Spec 0047: every run this server starts or resumes has operational.py's checks in front of its script executor, with
the checkpoint store, the task board (`work_factory`), the runtime facts and this dispatcher, so task-dag-execute,
error-recovery and contradiction-resolve run end to end, dry (reading, changing nothing) or live; every other check
goes to the executor as before. Spec 0048 adds the workbench store (`workbench_factory`), which topology-route reads
and, approved and live, writes; saga-compensate, ontology-evolve and graph-evolve use the stores above.

Spec 0056:

- **Parents and parked runs.** `start(body, parent_run_id=...)` (operational.py's child runs and eval trials) records the
  parent on the child's row. A run whose check parks it (`runner.ParkRun`) stops WAITING_CHILDREN and lets its slot go;
  every time a run this server holds stops, `wake_parked` resumes each parked run none of whose children is RUNNING or
  UNKNOWN (a refusal, a 429 say, leaves it parked for the next stop). `serve` calls it once at its start, for runs a
  previous process parked. `join` waits for the runs those wakes started too.
- **Cancel.** `cancel_run(run_id, reason)` stops a child for a rollback: a run going here is stopped before its next
  node (ABORTED, `cancelled`); a PAUSED_ASK, WAITING_CHILDREN or FAILED one is made ABORTED at once; a run going on
  another server, or UNKNOWN, is left and said so.
- **Fork.** `fork(run_id, body)`, `POST /runs/<id>/fork` `{"step": N, "run_id"?, "start"?}`: a new run of the same graph
  (found by its sha256) and mode, its inputs the source's plus `forked_from_run_id` and `forked_from_step`, holding a
  copy of the source's settled steps 0 to N; then it is resumed from step N + 1 (unless `start` is false), so the
  source is never touched. A fork that cannot start now (a 429) stays FAILED with its fork receipt, to resume later.
- **Concurrency.** `serve`'s default is MAX_CONCURRENT_DEFAULT (8) runs at once, `--max-concurrent-runs` or
  LOOP_ENGINE_MAX_CONCURRENT_RUNS overriding it, from 1 to MAX_CONCURRENT.
"""

from __future__ import annotations

import contextlib
import datetime
import inspect
import math
import re
import sys
import threading
import uuid
from dataclasses import replace
from pathlib import Path
from typing import Any, Callable

from .checkpoint import (
    FINAL_STATUSES,
    RUN_ID,
    SLOT_STATUSES,
    CheckpointError,
    CheckpointStore,
    RunLockedError,
    RunRecord,
)
from .operational import OpsContext, wrap as wrap_ops
from .pressure import PressureLimits, PressureProbes, PressureVerdict, check as check_pressure
from .providers import ArtifactSource, StaticArtifact, StubExecutor
from .reclaim import ReclaimDecision, ReclaimProbes, ReclaimRecord, assess as assess_reclaim
from .runner import CancelRun, Executors, graph_sha256, preflight, run_graph
from .validator import ValidationError, load_file, validate_graph

GRAPH_FILE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\.json$")
INPUT_KEY = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
MAX_INPUTS = 32
MAX_INPUT = 4000
MAX_CONCURRENT = 64
MAX_CONCURRENT_DEFAULT = 8  # spec 0056: serve's default (was 2), so a task DAG's wave runs its children side by side
CONCURRENCY_ENV = "LOOP_ENGINE_MAX_CONCURRENT_RUNS"
AUTHORED_GRAPHS_DIR_ENV = "LOOP_ENGINE_AUTHORED_GRAPHS_DIR"
FORK_KEYS = frozenset({"step", "run_id", "start"})
WAKE_STATUSES = ("RUNNING", "UNKNOWN")  # a parked run's child in one of these keeps it parked
MAX_LISTED = 200
MAX_GRAPH_BYTES = 1024 * 1024
MAX_CHANGED = 200
MAX_PATH = 256
CHANGED_PATH = re.compile(r"[\x20-\x5b\x5d-\x7e]{1,%d}" % MAX_PATH)  # printable ASCII but the backslash
START_KEYS = frozenset({"graph", "run_id", "inputs", "dry_run", "changed_files", "force_reason"})
MAX_REASON = 500
HANDOFF_TIMEOUT = 30.0
# POST /runs/<id>/reclaim's evidence (spec 0031): what a controller saw of the run's process, each field typed.
EVIDENCE_KEYS = frozenset({"pid", "harness", "boot_time", "pid_running", "pid_comm", "pid_start_time"})
MAX_PID = 4194304  # Linux's largest pid_max
MAX_EPOCH = 1e11  # seconds since the epoch: past any real boot or start time
HARNESS = re.compile(r"^[a-z][a-z0-9-]{0,31}$")  # the runs.harness column's rule
COMM = re.compile(r"^[\x20-\x7e]{1,15}$")  # /proc/<pid>/comm: at most 15 characters
PRESSURE_OFF = {"enabled": False, "known": False, "ok": None, "reasons": ["pressure gate is off"]}
LEASE_TTL = 120  # seconds a run's lease lasts unless renewed (spec 0044); renewed every third of it

Bindings = Callable[[], "tuple[Executors, ArtifactSource]"]


def serve_concurrency(flag: int | None, environ: Any = None) -> int:
    """Spec 0056: serve's runs at once: the flag, else LOOP_ENGINE_MAX_CONCURRENT_RUNS, else MAX_CONCURRENT_DEFAULT;
    ValueError unless it is a whole number from 1 to MAX_CONCURRENT."""
    import os

    env = os.environ if environ is None else environ
    limit = flag
    if limit is None:
        raw = str(env.get(CONCURRENCY_ENV, "") or "").strip()
        if raw and not raw.isdigit():
            raise ValueError(f"{CONCURRENCY_ENV} is an integer from 1 to {MAX_CONCURRENT}")
        limit = int(raw) if raw else MAX_CONCURRENT_DEFAULT
    if type(limit) is not int or not 1 <= limit <= MAX_CONCURRENT:
        raise ValueError(f"--max-concurrent-runs ({CONCURRENCY_ENV}) is an integer from 1 to {MAX_CONCURRENT}")
    return limit


class DispatchRefused(Exception):
    """A request refused before anything was written or started: its HTTP status and a fixed message."""

    def __init__(self, status: int, message: str, extra: dict | None = None) -> None:
        super().__init__(message)
        self.status, self.message, self.extra = status, message, extra or {}


def dry_bindings(changed_files: tuple[str, ...] = ()) -> tuple[Executors, ArtifactSource]:
    stub = StubExecutor()
    return Executors(stub, stub, stub), StaticArtifact(changed_files)


class Dispatcher:
    def __init__(
        self,
        store_factory: Callable[[], CheckpointStore],
        graphs_dir: str | Path,
        max_concurrent: int = 2,
        *,
        live: Bindings | None = None,
        quiet: bool = False,
        pressure: PressureProbes | None = None,
        pressure_limits: PressureLimits = PressureLimits(),
        reclaim_probes: ReclaimProbes | None = None,
        runtime_facts: Callable[[], Any] | None = None,
        lease_ttl: int = LEASE_TTL,
        lease_owner: str | None = None,
        work_factory: Callable[[], Any] | None = None,
        workbench_factory: Callable[[], Any] | None = None,
        governance_factory: Callable[[], Any] | None = None,
        authored_graphs_dir: str | Path | None = None,
    ) -> None:
        import os

        root = Path(graphs_dir)
        if not root.is_dir():
            raise ValueError("--graphs-dir is not a folder")
        if type(max_concurrent) is not int or not 1 <= max_concurrent <= MAX_CONCURRENT:
            raise ValueError(f"max_concurrent is an integer from 1 to {MAX_CONCURRENT}")
        self.root = root.resolve()
        raw_authored = (
            authored_graphs_dir
            if authored_graphs_dir is not None
            else os.environ.get(AUTHORED_GRAPHS_DIR_ENV, "").strip() or None
        )
        self.authored_root: Path | None = Path(raw_authored).resolve() if raw_authored else None
        self.store_factory = store_factory
        self.max_concurrent = max_concurrent
        self.live = live
        self.quiet = quiet
        self.pressure = pressure
        self.pressure_limits = pressure_limits
        self.reclaim_probes = reclaim_probes
        self.runtime_facts = runtime_facts
        self.work_factory = work_factory
        self.workbench_factory = workbench_factory
        self.governance_factory = governance_factory
        if type(lease_ttl) is not int or not 1 <= lease_ttl <= 3600:
            raise ValueError("lease_ttl is a whole number of seconds from 1 to 3600")
        self.lease_ttl = lease_ttl
        self.lease_owner = lease_owner or f"serve-{uuid.uuid4().hex[:12]}"
        self._slots = threading.BoundedSemaphore(max_concurrent)
        self._lock = threading.Lock()
        self._active: set[str] = set()
        self._claims: dict[str, tuple[str, ...]] = {}  # changed files of runs starting here, until their row exists
        self._threads: list[threading.Thread] = []
        self._cancelled: dict[str, str] = {}  # spec 0056: runs going here asked to stop, and why

    # --- the graph ---------------------------------------------------------------------------------------------------

    @property
    def writable_root(self) -> Path:
        """Directory where authored graphs are saved (defaults to ``self.root`` when unset)."""
        return self.authored_root if self.authored_root is not None else self.root

    def _safe_child(self, base: Path, name: str) -> Path:
        path = (base / name).resolve()
        if path.parent != base:
            raise DispatchRefused(400, "the graph file leads out of --graphs-dir")
        return path

    def graph_path(self, name: Any) -> Path:
        """The file `name` in authored_root (if set, overriding) or --graphs-dir: 400 for invalid path, 404 if missing."""
        if not isinstance(name, str) or not GRAPH_FILE.match(name) or ".." in name:
            raise DispatchRefused(
                400, "graph is a file name in --graphs-dir: letters, digits, '.', '_' or '-', ending .json; no path"
            )
        if self.authored_root is not None:
            authored_path = self._safe_child(self.authored_root, name)
            if authored_path.is_file():
                return authored_path
        path = self._safe_child(self.root, name)
        if not path.is_file():
            raise DispatchRefused(404, "no such graph in --graphs-dir")
        return path

    def load(self, name: Any) -> dict:
        data, errors = load_file(str(self.graph_path(name)))
        errors = errors or validate_graph(data)
        if errors:
            raise DispatchRefused(
                422, "the graph is invalid; nothing was started", {"errors": [e.to_dict() for e in errors]}
            )
        return data

    def graph_files(self) -> list[Path]:
        """Graph files from --graphs-dir and optional authored_root (authored overrides built-in), sorted by name."""
        by_name: dict[str, Path] = {}
        for path in sorted(self.root.glob("*.json")):
            if GRAPH_FILE.match(path.name) and path.resolve().parent == self.root and path.is_file():
                by_name[path.name] = path
        if self.authored_root is not None and self.authored_root.is_dir():
            for path in sorted(self.authored_root.glob("*.json")):
                if GRAPH_FILE.match(path.name) and path.resolve().parent == self.authored_root and path.is_file():
                    by_name[path.name] = path
        return [by_name[name] for name in sorted(by_name)]

    def graph_for(self, digest: str) -> dict | None:
        """The valid graph in the folder whose sha256 is `digest` (the one a run started from), or None."""
        for path in self.graph_files():
            data, errors = load_file(str(path))
            if not errors and not validate_graph(data) and graph_sha256(data) == digest:
                return data
        return None

    def catalog(self) -> list[dict]:
        """GET /graphs: the first MAX_LISTED graph files, each validated and summed up; never a path or file text."""
        return [_entry(path) for path in self.graph_files()[:MAX_LISTED]]

    def topology(self, name: Any) -> dict:
        """GET /graphs/<name>: the graph's entry, nodes, panels and edges, for drawing it; an invalid graph is its
        catalog entry (codes only). 400 for a name that is not a plain file name, 404 for no such file."""
        path = self.graph_path(name)
        entry = _entry(path)
        if not entry["valid"]:
            return entry
        data, _ = load_file(str(path))
        return {
            **entry,
            "format": data["format"],
            "entry": data["entry"],
            "nodes": [_pick(n, NODE_FIELDS) for n in data["nodes"]],
            "panels": [_pick(p, PANEL_FIELDS) for p in data.get("panels", [])],
            "edges": [
                {"from": e["from"], "to": e["to"], "on": e.get("on"), **_pick(e, ("max_rounds", "on_exhausted"))}
                for e in data["edges"]
            ],
        }

    def ops_context(self) -> OpsContext:
        """What operational.py's checks read and write (specs 0047 and 0048)."""
        return OpsContext(store_factory=self.store_factory, work_factory=self.work_factory,
                          facts_factory=self.runtime_facts, dispatcher=self, workbench_factory=self.workbench_factory)

    @property
    def live_enabled(self) -> bool:
        """Whether this server starts live runs (spec 0040): GET /healthz and GET /graphs say so."""
        return self.live is not None

    def _bindings(
        self, data: dict, dry_run: Any, changed_files: tuple[str, ...] = (), *, run_id: str | None = None
    ) -> tuple[Executors, ArtifactSource]:
        if not isinstance(dry_run, bool):
            raise DispatchRefused(400, "dry_run is true or false")
        if not dry_run and self.live is None:
            raise DispatchRefused(403, "this server starts dry runs only; nothing was started")
        if dry_run:
            executors, artifacts = dry_bindings(changed_files)
        else:
            executors, artifacts = _live(self.live, data, run_id)  # type: ignore[arg-type]
        executors = wrap_ops(executors, self.ops_context(), dry_run=dry_run)  # spec 0047
        if run_id is not None:  # spec 0056: a run asked to stop stops before its next node
            executors = _cancellable(executors, lambda: self._cancelled.get(run_id))
        errors = preflight(data, executors)
        if errors:
            raise DispatchRefused(
                422, "the graph cannot run here; nothing was started", {"errors": list(map(str, errors))}
            )
        return executors, artifacts

    # --- the routes ----------------------------------------------------------------------------------------------------

    def _check_governance(
        self,
        inputs: dict[str, Any] | None,
        *,
        agent_id: Any = None,
        domain: Any = None,
        graph_data: dict[str, Any] | None = None,
    ) -> None:
        """Enforce persisted emergency-stop states and hard_exclusion rules before starting or resuming a run."""
        if self.governance_factory is None:
            return
        candidates: list[str] = []
        if isinstance(agent_id, str) and agent_id.strip():
            candidates.append(agent_id.strip())
        if isinstance(inputs, dict):
            for key in ("agent_id", "assignee_agent_id"):
                inp_agent = inputs.get(key)
                if isinstance(inp_agent, str) and inp_agent.strip() and inp_agent.strip() not in candidates:
                    candidates.append(inp_agent.strip())
        if isinstance(graph_data, dict):
            for node in graph_data.get("nodes") or ():
                if isinstance(node, dict):
                    node_agent = node.get("agent")
                    if isinstance(node_agent, str) and node_agent.strip() and node_agent.strip() not in candidates:
                        candidates.append(node_agent.strip())
        if not candidates:
            return
        gov_domain = domain.strip() if isinstance(domain, str) and domain.strip() else None
        if gov_domain is None and isinstance(inputs, dict):
            inp_domain = inputs.get("domain")
            if isinstance(inp_domain, str) and inp_domain.strip():
                gov_domain = inp_domain.strip()
        from .agent_governance import AgentGovernanceInvalid, check_launch_allowed

        for aid in candidates:
            try:
                with contextlib.closing(self.governance_factory()) as gov_store:
                    blocked = check_launch_allowed(gov_store, aid, domain=gov_domain)
            except AgentGovernanceInvalid:
                continue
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
                raise DispatchRefused(blocked["status"], blocked["detail"], extra)

    def start(
        self,
        body: dict,
        *,
        parent_run_id: str | None = None,
        actor: str | None = None,
        agent_id: str | None = None,
    ) -> dict:
        """POST /runs: validate everything, take a slot, create the run row, and run it on a thread. `parent_run_id`
        (spec 0056, never from the body) is the run that starts this one."""
        unknown = set(body) - START_KEYS
        if unknown or "graph" not in body:
            raise DispatchRefused(
                400, 'the body is {"graph": "<file>.json", "run_id"?, "inputs"?, "dry_run"?, "changed_files"?}'
            )
        run_id = body.get("run_id")
        if run_id is not None and (not isinstance(run_id, str) or not RUN_ID.match(run_id)):
            raise DispatchRefused(400, "a run id is 1 to 128 letters, digits, '.', '_' or '-'")
        inputs = _inputs(body.get("inputs", {}))
        self._check_governance(inputs, agent_id=agent_id)
        changed_files = changed_paths(body.get("changed_files", []))
        force_reason = _force_reason(body.get("force_reason"))
        if changed_files and body.get("dry_run", True) is False:
            raise DispatchRefused(422, "changed_files is for a dry run; a live run reads its own change")
        data = self.load(body["graph"])
        self._check_governance(inputs, agent_id=agent_id, graph_data=data)
        dry_run = body.get("dry_run", True)
        run_id = run_id or f"run-{uuid.uuid4().hex[:16]}"
        executors, artifacts = self._bindings(data, dry_run, changed_files, run_id=run_id)
        overridden: list[dict] = []

        def create(store: CheckpointStore) -> None:
            if store.get_run(run_id) is not None:
                raise DispatchRefused(409, "the run already exists")
            clean_owner = agent_id.strip() if isinstance(agent_id, str) and agent_id.strip() else None
            try:
                store.create_run(run_id, data["graph"], graph_sha256(data), inputs, changed_files, dry_run=dry_run,
                                 **({"parent_run_id": parent_run_id} if parent_run_id else {}),
                                 **({"actor": actor} if actor else {}),
                                 **({"owner_agent_id": clean_owner} if clean_owner else {}))
            except CheckpointError:
                if store.get_run(run_id) is not None:
                    raise DispatchRefused(409, "the run already exists") from None
                raise
            if overridden:  # under the run's lock, before the run takes a step
                override_body: dict[str, Any] = {"reason": force_reason, "conflicts": overridden}
                if actor:
                    override_body["actor"] = actor
                store.record_event(run_id, "collision_override", override_body)

        def guard(open_runs: list[dict]) -> None:
            conflicts = _conflicts(run_id, changed_files, open_runs, self._claims)
            if conflicts and force_reason is None:
                raise DispatchRefused(
                    409,
                    "a changed file is also changed by an open run; nothing was started "
                    "(give force_reason to start it anyway)",
                    {"reason": "changed_files_conflict", "conflicts": conflicts},
                )
            overridden[:] = conflicts

        self._launch(run_id, data, executors, artifacts, create, adopt=True, guard=guard, claim=changed_files)
        return {"run_id": run_id, "graph_id": data["graph"], "status": "RUNNING"}

    def resume(self, run_id: str, body: dict, *, actor: str | None = None) -> dict:
        """POST /runs/<id>/resume: a PAUSED_ASK run whose question is answered, or a FAILED run, runs again. With no
        `dry_run` it resumes as it started (spec 0040); a run is never resumed in the other mode (409)."""
        if set(body) - {"dry_run"}:
            raise DispatchRefused(400, 'the body is {} or {"dry_run": true|false}')
        owner_agent_id: str | None = None
        with contextlib.closing(self.store_factory()) as store:
            run = _resumable(store, run_id)
            try:
                events = store.events(run_id)
            except CheckpointError as exc:
                raise DispatchRefused(
                    503,
                    "cannot verify run owner governance from checkpoint events",
                    {"reason": "owner_lookup_failed"},
                ) from exc
            for ev in events:
                if ev.get("kind") == "created":
                    body_ev = ev.get("body")
                    if isinstance(body_ev, dict):
                        raw_owner = body_ev.get("owner_agent_id")
                        if isinstance(raw_owner, str) and raw_owner.strip():
                            owner_agent_id = raw_owner.strip()
                            break
        self._check_governance(run.inputs, agent_id=owner_agent_id)
        dry_run = body.get("dry_run", run.dry_run)
        if dry_run is True and not run.dry_run:
            raise DispatchRefused(409, "cannot resume a live run as a dry run", {"reason": "live_run_dry_resume"})
        if dry_run is False and run.dry_run:
            # The row's dry_run never changes, so a dry run resumed live would be dry again at its next resume.
            raise DispatchRefused(409, "cannot resume a dry run as a live run; start a live run instead",
                                  {"reason": "dry_run_live_resume"})
        data = self.graph_for(run.graph_sha256)
        if data is None:
            raise DispatchRefused(409, "no graph in --graphs-dir is the one the run started from")
        self._check_governance(run.inputs, agent_id=owner_agent_id, graph_data=data)
        executors, artifacts = self._bindings(data, dry_run, run_id=run_id)
        self._launch(run_id, data, executors, artifacts, lambda store: _resumable(store, run_id), adopt=False,
                     resume_actor=actor)
        return {"run_id": run_id, "graph_id": run.graph_id, "status": "RUNNING"}

    def fork(self, run_id: str, body: dict) -> dict:
        """POST /runs/<id>/fork (spec 0056): a new run holding the source's settled steps 0 to `step`, resumed from the
        next one; the source is never changed."""
        if not isinstance(body, dict) or set(body) - FORK_KEYS or "step" not in body:
            raise DispatchRefused(400, 'the body is {"step": N, "run_id"?, "start"?}')
        step, new_id, go = body["step"], body.get("run_id"), body.get("start", True)
        if type(step) is not int or step < 0:
            raise DispatchRefused(400, "step is a whole number, the last settled step to copy")
        if new_id is not None and (not isinstance(new_id, str) or not RUN_ID.match(new_id)):
            raise DispatchRefused(400, "a run id is 1 to 128 letters, digits, '.', '_' or '-'")
        if not isinstance(go, bool):
            raise DispatchRefused(400, "start is true or false")
        source_owner_agent_id: str | None = None
        with contextlib.closing(self.store_factory()) as store:
            source = store.get_run(run_id)
            if source is None:
                raise DispatchRefused(404, "no such run")
            frontier = store.load_frontier(run_id)
            try:
                source_events = store.events(run_id)
            except CheckpointError as exc:
                raise DispatchRefused(
                    503,
                    "cannot verify source run owner governance from checkpoint events",
                    {"reason": "owner_lookup_failed"},
                ) from exc
            for ev in source_events:
                if ev.get("kind") == "created":
                    body_ev = ev.get("body")
                    if isinstance(body_ev, dict):
                        raw_owner = body_ev.get("owner_agent_id")
                        if isinstance(raw_owner, str) and raw_owner.strip():
                            source_owner_agent_id = raw_owner.strip()
                            break
        if step >= frontier.next_step_index:
            raise DispatchRefused(409, f"the run has settled steps 0 to {frontier.next_step_index - 1} only; fork from "
                                       "one of them", {"reason": "step_not_settled",
                                                       "settled_steps": frontier.next_step_index})
        data = self.graph_for(source.graph_sha256)
        if data is None:
            raise DispatchRefused(409, "no graph in --graphs-dir is the one the run started from")
        if not source.dry_run and self.live is None:
            raise DispatchRefused(403, "this server starts dry runs only; a live run's fork is live")
        inputs = {k: v for k, v in source.inputs.items() if k not in ("forked_from_run_id", "forked_from_step")}
        inputs.update(forked_from_run_id=run_id, forked_from_step=str(step))
        inputs = _inputs(inputs)
        new_id = new_id or f"{run_id[:100]}-fork-{uuid.uuid4().hex[:8]}"
        receipt = {"format": "loop-engine-fork/v1", "run_id": new_id, "status": "FAILED",
                   "forked_from_run_id": run_id, "forked_from_step": step,
                   "note": "a fork waits to be resumed from the step after forked_from_step"}
        with self._lock, contextlib.closing(self.store_factory()) as store:
            if new_id in self._active or store.get_run(new_id) is not None:
                raise DispatchRefused(409, "the run already exists")
            store.create_run(
                new_id,
                data["graph"],
                source.graph_sha256,
                inputs,
                dry_run=source.dry_run,
                owner_agent_id=source_owner_agent_id,
            )
            copied = store.copy_steps(run_id, new_id, step)
            from .runner import sha256_hex

            store.set_run_status(new_id, "FAILED", None, receipt, sha256_hex(receipt))
        out = {"run_id": new_id, "graph_id": data["graph"], "forked_from_run_id": run_id, "forked_from_step": step,
               "copied_steps": copied, "dry_run": source.dry_run, "status": "FAILED", "started": False}
        if not go:
            return out
        try:
            self.resume(new_id, {})
        except DispatchRefused as exc:
            return {**out, "start_refused": f"{exc.status}: {exc.message}"}
        return {**out, "status": "RUNNING", "started": True}

    def cancel_run(self, run_id: str, reason: str) -> str:
        """Stop a run for a rollback (spec 0056): `cancelling` (going here: it stops before its next node), `cancelled`
        (PAUSED_ASK, WAITING_CHILDREN or FAILED, made ABORTED now), `already_ended`, `not_here` (RUNNING on another
        server, or UNKNOWN: left as it is) or `missing`."""
        with self._lock:
            if run_id in self._active:
                self._cancelled[run_id] = reason[:200]
                return "cancelling"
        with contextlib.closing(self.store_factory()) as store:
            run = store.get_run(run_id)
            if run is None:
                return "missing"
            if run.status in FINAL_STATUSES:
                return "already_ended"
            if run.status not in ("PAUSED_ASK", "WAITING_CHILDREN", "FAILED"):
                return "not_here"
            try:
                store.lock_run(run_id)
            except RunLockedError:
                return "not_here"
            try:
                now = store.get_run(run_id)
                if now is None or now.status not in ("PAUSED_ASK", "WAITING_CHILDREN", "FAILED"):
                    return "already_ended" if now is not None and now.status in FINAL_STATUSES else "not_here"
                _abort(store, now, reason)
            finally:
                store.unlock_run(run_id)
        self._log(f"run {run_id} cancelled ({reason[:80]})")
        return "cancelled"

    def wake_parked(self) -> list[str]:
        """Resume every WAITING_CHILDREN run none of whose children is RUNNING or UNKNOWN (spec 0056); the run ids
        resumed. A refusal (a 429, a run another server holds) leaves it parked, for the next run that stops."""
        try:
            with contextlib.closing(self.store_factory()) as store:
                parked = [(r, store.child_runs(r)) for r in store.parked_runs()]
        except (CheckpointError, AttributeError) as exc:
            self._log(f"parked runs were not read ({exc.__class__.__name__})")
            return []
        woken = []
        for run_id, children in parked:
            with self._lock:
                busy = run_id in self._active or any(c["run_id"] in self._active for c in children)
            if busy or any(c["status"] in WAKE_STATUSES for c in children):
                continue
            try:
                self.resume(run_id, {})
            except DispatchRefused as exc:
                self._log(f"run {run_id} stays parked ({exc.status})")
                continue
            except Exception as exc:  # noqa: BLE001 - a wake never takes the server down
                self._log(f"run {run_id} stays parked ({exc.__class__.__name__})")
                continue
            woken.append(run_id)
        return woken

    def reclaim(self, run_id: str, body: dict) -> dict:
        """POST /runs/<id>/reclaim: free an UNKNOWN run's slot on evidence that its process is gone, or keep it."""
        if set(body) - {"evidence"}:
            raise DispatchRefused(400, 'the body is {} or {"evidence": {...}}')
        given = None if body.get("evidence") is None else _evidence(body["evidence"])
        with self._lock, contextlib.closing(self.store_factory()) as store:
            self._reclaim_expired(store)
            run = store.get_run(run_id)
            if run is None:
                raise DispatchRefused(404, "no such run")
            if run.status != "UNKNOWN":
                raise _not_unknown(run.status)
            if run_id in self._active:
                raise _kept("held")
            try:
                store.lock_run(run_id)
            except RunLockedError:
                raise _kept("held") from None
            try:
                summary = store.run_summary(run_id) or {}
                pid, harness, probes, source = given or (None, None, self.reclaim_probes, "host")
                decision = _assess(run_id, run.harness or harness, pid, summary.get("updated_at"), probes)
                if decision.action != "free":
                    raise _kept(decision.reason)
                if not store.reclaim_unknown(run_id, decision.reason, source):
                    raise _not_unknown("no longer UNKNOWN")
                self._claims.pop(run_id, None)
            finally:
                store.unlock_run(run_id)
        self._log(f"run {run_id} reclaimed to FAILED ({decision.reason})")
        return {"run_id": run_id, "status": "FAILED", "action": "free", "reason": decision.reason}

    def reclaim_expired_leases(self) -> list[str]:
        """Every RUNNING or UNKNOWN run whose lease ran out and that no controller holds, made FAILED (spec 0044); the
        run ids freed."""
        with self._lock, contextlib.closing(self.store_factory()) as store:
            return self._reclaim_expired(store)

    def _reclaim_expired(self, store: CheckpointStore) -> list[str]:
        """Under the dispatcher's lock: a run going on this server is skipped, as is one whose lock another controller
        holds; a store that cannot say (no lease columns, a lost connection) frees nothing."""
        try:
            expired = store.expired_leases()
        except CheckpointError:
            return []
        freed = []
        for run_id in expired:
            if run_id in self._active:
                continue
            try:
                store.lock_run(run_id)
            except RunLockedError:
                continue
            try:
                if store.reclaim_expired_lease(run_id):
                    freed.append(run_id)
                    self._claims.pop(run_id, None)
            except CheckpointError as exc:
                self._log(f"run {run_id}: its expired lease was not reclaimed ({exc.__class__.__name__})")
            finally:
                store.unlock_run(run_id)
        for run_id in freed:
            self._log(f"run {run_id} reclaimed to FAILED (lease_expired)")
        return freed

    def pressure_status(self) -> dict:
        """GET /pressure: may one more run start now? Off, `ok` is None: an unmeasured pass is never shown."""
        if self.pressure is None:
            return dict(PRESSURE_OFF, reasons=list(PRESSURE_OFF["reasons"]))
        with self._lock:
            with contextlib.closing(self.store_factory()) as store:
                open_runs = store.open_runs()
            in_flight = len({r["run_id"] for r in open_runs if r["status"] in SLOT_STATUSES} | self._active)
        verdict = self._verdict(in_flight)
        return {"enabled": True, "known": True, "ok": verdict.ok, "reasons": list(verdict.reasons)}

    # --- the threads -------------------------------------------------------------------------------------------------

    def _launch(
        self,
        run_id: str,
        data: dict,
        executors: Executors,
        artifacts: ArtifactSource,
        prepare: Callable[[CheckpointStore], object],
        adopt: bool,
        guard: Callable[[list[dict]], None] | None = None,
        claim: tuple[str, ...] = (),
        resume_actor: str | None = None,
    ) -> None:
        """Under the lock: read the open runs, run the collision `guard` and the pressure gate, count UNKNOWN runs
        against the limit, then take a slot and the run id on this server. Then start the thread and wait for its
        handoff: the thread takes the run's lock and runs `prepare` (create the row, or check again that it resumes)
        while holding it, and keeps the lock until the run stops. So the answer is 202 only once this server holds
        the run, and a refusal found under the lock comes back here."""
        with self._lock:
            with contextlib.closing(self.store_factory()) as store:
                self._reclaim_expired(store)
                open_runs = store.open_runs()
            if run_id in self._active:
                raise DispatchRefused(409, "the run is going on this server")
            if guard is not None:
                guard(open_runs)
            holding = {r["run_id"] for r in open_runs if r["status"] in SLOT_STATUSES} | self._active
            if self.pressure is not None:
                self._check_pressure(len(holding - {run_id}))
            unknown = sum(1 for r in open_runs if r["status"] == "UNKNOWN" and r["run_id"] not in self._active)
            if unknown + len(self._active) >= self.max_concurrent or not self._slots.acquire(blocking=False):
                raise DispatchRefused(
                    429, f"the server's limit of {self.max_concurrent} runs at once is reached; try again later"
                )
            self._active.add(run_id)
            if claim:
                self._claims[run_id] = claim
        try:  # from here on the slot, the run id and its claim are held: any failure lets them go
            handoff = _Handoff()
            thread = threading.Thread(
                target=self._work,
                args=(run_id, data, executors, artifacts, prepare, adopt, handoff, resume_actor),
                name=f"loop-engine-run-{run_id}",
                daemon=True,
            )
            thread.start()
        except BaseException:
            self._release(run_id)
            raise
        with self._lock:
            self._threads = [t for t in self._threads if t.is_alive()] + [thread]
        handoff.result(HANDOFF_TIMEOUT)

    def _work(
        self,
        run_id: str,
        data: dict,
        executors: Executors,
        artifacts: ArtifactSource,
        prepare: Callable[[CheckpointStore], object],
        adopt: bool,
        handoff: _Handoff,
        resume_actor: str | None = None,
    ) -> None:
        started = False
        try:
            if not handoff.claim():  # the request gave up waiting and answered 503: start nothing
                return
            with contextlib.closing(self.store_factory()) as store:
                try:
                    _lock(store, run_id)
                    prepare(store)
                except BaseException as exc:
                    handoff.refuse(exc)
                    return
                started = True
                leased = self._take_lease(store, run_id)
                handoff.accept()
                beat = _Heartbeat(self, run_id) if leased else None
                try:
                    # The lock is held already, so run_graph's lock_run holds it on; it lets it go when the run stops.
                    receipt = run_graph(
                        data, store, executors, artifacts, run_id=run_id, resume=True, adopt=adopt,
                        resume_actor=resume_actor,
                    )
                finally:
                    if beat is not None:
                        beat.stop()
                if leased and receipt.get("status") not in FINAL_STATUSES:
                    with contextlib.suppress(CheckpointError):
                        store.release_lease(run_id, self.lease_owner)
            self._log(f"run {run_id} stopped {receipt.get('status')}")
            if receipt.get("status") == "DELIVERED":
                self.emit_receipt_facts(run_id)
            elif run_id in self._cancelled and receipt.get("status") not in FINAL_STATUSES:
                self._abort_cancelled(run_id)  # it paused or parked before its next node: stopped now
        except Exception as exc:  # noqa: BLE001 - a fixed line, never the store's or driver's text
            if not started:
                handoff.refuse(exc)
                return
            self._log(f"run {run_id} stopped on {exc.__class__.__name__}")
            self._mark_failed(run_id)
        finally:
            self._release(run_id)
            with self._lock:
                self._cancelled.pop(run_id, None)
        if started:
            self.wake_parked()  # spec 0056: a parent parked on this run, or on runs that stopped before, goes on

    def _take_lease(self, store: CheckpointStore, run_id: str) -> bool:
        """The run's lease for this dispatcher (spec 0044); False, logged, when the store keeps none."""
        try:
            store.take_lease(run_id, self.lease_owner, self.lease_ttl)
        except CheckpointError as exc:
            self._log(f"run {run_id}: no lease was taken ({exc.__class__.__name__})")
            return False
        return True

    def heartbeat(self, run_id: str) -> bool:
        """Renew this dispatcher's lease of a run it is going; False when the store refused (logged by the caller)."""
        try:
            with contextlib.closing(self.store_factory()) as store:
                store.take_lease(run_id, self.lease_owner, self.lease_ttl)
        except Exception:  # noqa: BLE001 - a lost heartbeat is retried at the next beat
            return False
        return True

    def _verdict(self, in_flight: int) -> PressureVerdict:
        probes = self.pressure
        if probes.in_flight_runs is None:  # type: ignore[union-attr]
            probes = replace(probes, in_flight_runs=lambda: in_flight)  # type: ignore[arg-type]
        return check_pressure(probes, self.pressure_limits)  # type: ignore[arg-type]

    def _check_pressure(self, in_flight: int) -> None:
        verdict = self._verdict(in_flight)
        if not verdict.ok:
            self._log("pressure gate refused a run: " + "; ".join(verdict.reasons))
            raise DispatchRefused(
                503,
                "pressure gate refused dispatch",
                {"reason": "pressure_gate_refused", "reasons": list(verdict.reasons)},
            )

    def _release(self, run_id: str) -> None:
        with self._lock:
            self._active.discard(run_id)
            self._claims.pop(run_id, None)
        self._slots.release()

    def emit_receipt_facts(self, run_id: str) -> dict | None:
        """A DELIVERED run's receipt facts into the runtime facts store, once (spec 0041); None when there is no store,
        the run is not DELIVERED, or the write failed (logged as a fixed line)."""
        if self.runtime_facts is None:
            return None
        try:
            with contextlib.closing(self.store_factory()) as store:
                run = store.get_run(run_id)
            if run is None or run.status != "DELIVERED" or not run.receipt_sha256:
                return None
            with contextlib.closing(self.runtime_facts()) as facts:
                done = facts.emit_run_receipt(run_id, run.receipt_sha256)
        except Exception as exc:  # noqa: BLE001 - the run is final either way; a fixed line, never the store's text
            self._log(f"run {run_id}: its receipt facts were not written ({exc.__class__.__name__})")
            return None
        self._log(f"run {run_id}: {done['emitted']} receipt facts written")
        return done

    def _abort_cancelled(self, run_id: str) -> None:
        with contextlib.suppress(Exception), contextlib.closing(self.store_factory()) as store:
            run = store.get_run(run_id)
            if run is not None and run.status not in FINAL_STATUSES:
                _abort(store, run, self._cancelled.get(run_id) or "cancelled")

    def _mark_failed(self, run_id: str) -> None:
        """A run whose thread died on an error (a lost store, say) is FAILED, so it can be resumed."""
        with contextlib.suppress(Exception), contextlib.closing(self.store_factory()) as store:
            store.lock_run(run_id)
            try:
                run = store.get_run(run_id)
                if run is not None and run.status == "RUNNING":
                    store.set_run_status(run_id, "FAILED")
            finally:
                store.unlock_run(run_id)

    def _log(self, line: str) -> None:
        if not self.quiet:
            sys.stderr.write(f"loop-engine serve: {line}\n")

    def active(self) -> set[str]:
        with self._lock:
            return set(self._active)

    def join(self, timeout: float | None = None) -> None:
        """Wait for the runs going now, and for those their ends wake (spec 0056) (tests, and a clean stop)."""
        import time

        deadline = None if timeout is None else time.monotonic() + timeout
        while True:
            with self._lock:
                threads = [t for t in self._threads if t.is_alive()]
            if not threads:
                return
            for thread in threads:
                left = None if deadline is None else max(0.0, deadline - time.monotonic())
                thread.join(left)
            if deadline is not None and time.monotonic() >= deadline:
                return


class _Heartbeat:
    """Renews a run's lease every third of its TTL on its own thread, with its own store, until `stop`."""

    def __init__(self, dispatcher: Dispatcher, run_id: str) -> None:
        self._dispatcher, self._run_id = dispatcher, run_id
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._beat, name=f"loop-engine-lease-{run_id}", daemon=True)
        self._thread.start()

    def _beat(self) -> None:
        interval = max(0.2, self._dispatcher.lease_ttl / 3)
        while not self._stop.wait(interval):
            if not self._dispatcher.heartbeat(self._run_id):
                self._dispatcher._log(f"run {self._run_id}: a lease heartbeat failed; retrying")

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(5)


class _Handoff:
    """Between the request and the run's thread. The thread `claim`s it before it touches the store, then says
    whether it holds the run (`accept`) or the refusal it met (`refuse`). A request that waits `timeout` for the claim
    cancels it, and a cancelled handoff is never claimed: a 503 starts nothing. Once claimed, the request waits for
    the outcome, which takes one connection (its own timeout), one lock that never waits, and a row."""

    def __init__(self) -> None:
        self._cond = threading.Condition()
        self._state = "pending"
        self._error: BaseException | None = None

    def claim(self) -> bool:
        with self._cond:
            if self._state != "pending":
                return False
            self._state = "claimed"
            return True

    def accept(self) -> None:
        with self._cond:
            self._state = "accepted"
            self._cond.notify_all()

    def refuse(self, exc: BaseException) -> None:
        with self._cond:
            self._state, self._error = "refused", exc
            self._cond.notify_all()

    def result(self, timeout: float) -> None:
        with self._cond:
            if not self._cond.wait_for(lambda: self._state != "pending", timeout):
                self._state = "cancelled"
                raise DispatchRefused(503, "the server could not start the run in time; nothing was started")
            self._cond.wait_for(lambda: self._state in ("accepted", "refused"))
            if self._error is not None:
                raise self._error


def _live(live: Callable[..., Any], data: dict, run_id: str | None) -> tuple[Executors, ArtifactSource]:
    """A live run's executors: `live(data, run_id)` when the factory takes the graph and run (workbench_live.py, spec
    0040), else `live()` as spec 0023's factories are."""
    try:
        takes = len(inspect.signature(live).parameters)
    except (TypeError, ValueError):
        takes = 0
    return live(data, run_id) if takes >= 2 else live()


def _entry(path: Path) -> dict:
    entry: dict = {"name": path.name, "valid": False}
    try:
        too_big = path.stat().st_size > MAX_GRAPH_BYTES
    except OSError:
        too_big = True
    too_big_error = ValidationError("V01", "/", f"larger than {MAX_GRAPH_BYTES} bytes")
    data, errors = (None, [too_big_error]) if too_big else load_file(str(path))
    errors = errors or validate_graph(data)
    if errors:
        # Codes only: a message can quote the file, and an invalid file may hold what V08 refuses.
        return {**entry, "error_codes": sorted({e.code for e in errors})}
    return {
        **entry,
        "valid": True,
        "id": data["graph"],
        "description": data.get("description"),
        "node_count": len(data["nodes"]),
        "max_rounds": max((e.get("max_rounds", 0) for e in data["edges"]), default=0),
    }


NODE_FIELDS = (
    "id", "kind", "description", "check", "criteria", "question", "deadline_days", "action", "reason", "condition",
    "agent", "engine",
)
PANEL_FIELDS = ("id", "description", "judges", "join", "quorum")


def _pick(item: dict, keys: tuple[str, ...]) -> dict:
    """The named fields of a node, panel or edge, and a worker's or judge's model alias (never its connection)."""
    out = {k: item[k] for k in keys if k in item}
    if isinstance(item.get("runner"), dict) and "model" in item["runner"]:
        out["model"] = item["runner"]["model"]
    return out


def _conflicts(
    run_id: str, changed: tuple[str, ...], open_runs: list[dict], claims: dict[str, tuple[str, ...]]
) -> list[dict]:
    """Each open run (in the store, or starting here) other than `run_id` that names one of `changed`'s paths."""
    if not changed:
        return []
    wanted = set(changed)
    named = {r["run_id"]: r["changed_files"] for r in open_runs}
    for other, files in claims.items():
        named.setdefault(other, list(files))
    return [
        {"run_id": other, "files": sorted(wanted & set(files))}
        for other, files in sorted(named.items())
        if other != run_id and wanted & set(files)
    ]


def _force_reason(value: Any) -> str | None:
    if value is None:
        return None
    if not isinstance(value, str) or not 1 <= len(value.strip()) <= MAX_REASON or "\x00" in value:
        raise DispatchRefused(422, f"force_reason is 1 to {MAX_REASON} characters once trimmed, with no NUL")
    return value.strip()


def _not_unknown(status: str) -> DispatchRefused:
    return DispatchRefused(409, f"the run is {status}; only an UNKNOWN run is reclaimed", {"reason": "not_unknown"})


def _kept(reason: str) -> DispatchRefused:
    return DispatchRefused(
        409,
        "the run's process is not shown gone; its slot is kept",
        {"reason": "reclaim_kept", "reclaim_reason": reason},
    )


def _assess(
    run_id: str, harness: str | None, pid: int | None, updated_at: Any, probes: ReclaimProbes | None
) -> ReclaimDecision:
    """reclaim.assess, with the run's last change as the time it was recorded; no probes, or no time, keeps it."""
    try:
        recorded = datetime.datetime.fromisoformat(updated_at).timestamp()
    except (TypeError, ValueError):
        return ReclaimDecision("keep", "probe_error")
    if probes is None:
        return ReclaimDecision("keep", "probe_error")
    return assess_reclaim(ReclaimRecord(run_id, harness, pid, recorded), probes)


class _NotSeen(Exception):
    """A probe the evidence did not answer: reclaim.assess reads it as probe_error and keeps the slot."""


def _seen(evidence: dict, key: str) -> Any:
    if key not in evidence:
        raise _NotSeen(key)
    return evidence[key]


def _evidence(value: Any) -> tuple[int | None, str | None, ReclaimProbes, str]:
    """The body's evidence as (pid, harness, probes, "evidence"); 400 for an unknown key or a value of another type."""
    if not isinstance(value, dict) or set(value) - EVIDENCE_KEYS:
        raise DispatchRefused(400, f"evidence is an object of {', '.join(sorted(EVIDENCE_KEYS))}, each optional")

    def number(key: str, low: float, high: float) -> None:
        v = value.get(key)
        if v is not None and (
            isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or not low <= v <= high
        ):
            raise DispatchRefused(400, f"evidence.{key} is a time in seconds since the epoch, from 0 to {high:.0f}")

    number("boot_time", 0, MAX_EPOCH)
    number("pid_start_time", 0, MAX_EPOCH)
    pid = value.get("pid")
    if pid is not None and (type(pid) is not int or not 1 <= pid <= MAX_PID):
        raise DispatchRefused(400, f"evidence.pid is an integer from 1 to {MAX_PID}")
    harness = value.get("harness")
    if harness is not None and (not isinstance(harness, str) or not HARNESS.match(harness)):
        raise DispatchRefused(400, "evidence.harness is 1 to 32 lower-case letters, digits or '-'")
    if value.get("pid_running") is not None and not isinstance(value["pid_running"], bool):
        raise DispatchRefused(400, "evidence.pid_running is true or false")
    comm = value.get("pid_comm")
    if comm is not None and (not isinstance(comm, str) or not COMM.match(comm)):
        raise DispatchRefused(400, "evidence.pid_comm is 1 to 15 printable ASCII characters")
    seen = {k: v for k, v in value.items() if v is not None}
    probes = ReclaimProbes(
        boot_time=lambda: _seen(seen, "boot_time"),
        pid_running=lambda _pid: _seen(seen, "pid_running"),
        pid_comm=lambda _pid: _seen(seen, "pid_comm"),
        pid_start_time=lambda _pid: _seen(seen, "pid_start_time"),
    )
    return pid, harness, probes, "evidence"


def _resumable(store: CheckpointStore, run_id: str) -> RunRecord:
    run = store.get_run(run_id)
    if run is None:
        raise DispatchRefused(404, "no such run")
    if run.status not in ("PAUSED_ASK", "FAILED", "WAITING_CHILDREN"):
        # UNKNOWN too: its process may still be running; it is reclaimed (reclaim.py) to FAILED first.
        raise DispatchRefused(409, f"the run is {run.status}; only a PAUSED_ASK, WAITING_CHILDREN or FAILED run "
                                   "resumes")
    if run.status == "PAUSED_ASK" and store.pending_ask(run_id) is not None:
        raise DispatchRefused(409, "the run's question has no answer yet; answer it first")
    return run


def _abort(store: CheckpointStore, run: RunRecord, reason: str) -> None:
    """A run stopped for a rollback (spec 0056): ABORTED at the node it stood at, its receipt saying so."""
    from .runner import sha256_hex

    receipt = {**(run.receipt or {}), "format": "loop-engine-receipt/v1", "run_id": run.run_id, "status": "ABORTED",
               "outcome": "cancelled", "cancelled": reason[:200]}
    receipt.pop("receipt_sha256", None)
    receipt["receipt_sha256"] = sha256_hex(receipt)
    store.set_run_status(run.run_id, "ABORTED", run.final_node, receipt, receipt["receipt_sha256"])
    store.record_event(run.run_id, "finished", {"status": "ABORTED", "cancelled": reason[:200]}, run.final_node)


class _CancelGuard:
    """An executor that raises CancelRun, before it runs a node, for a run asked to stop (spec 0056)."""

    def __init__(self, inner: Any, why: Callable[[], str | None]) -> None:
        self.inner, self._why = inner, why
        for name in ("bound_checks", "deliver"):
            if hasattr(inner, name):
                setattr(self, name, getattr(inner, name))

    def redaction_values(self) -> tuple:
        return tuple(getattr(self.inner, "redaction_values", lambda: ())() or ())

    def execute(self, request: Any) -> Any:
        reason = self._why()
        if reason is not None:
            raise CancelRun(reason)
        return self.inner.execute(request)


def _cancellable(executors: Executors, why: Callable[[], str | None]) -> Executors:
    guards: dict[int, _CancelGuard] = {}

    def guard(ex: Any) -> _CancelGuard:  # one guard per executor, so a shared one stays shared
        return guards.setdefault(id(ex), _CancelGuard(ex, why))

    return Executors(guard(executors.worker), guard(executors.judge), guard(executors.script), executors.adapters)


def _lock(store: CheckpointStore, run_id: str) -> None:
    try:
        store.lock_run(run_id)
    except RunLockedError:
        raise DispatchRefused(409, "another controller holds the run; nothing was started") from None


def _inputs(value: Any) -> dict:
    if not isinstance(value, dict) or len(value) > MAX_INPUTS:
        raise DispatchRefused(400, f"inputs is a JSON object of at most {MAX_INPUTS} entries")
    for key, item in value.items():
        if not INPUT_KEY.match(key):
            raise DispatchRefused(400, "an input's name is lower-case snake_case, 1 to 64 characters")
        if not isinstance(item, str) or len(item) > MAX_INPUT or "\x00" in item:
            raise DispatchRefused(400, f"an input's value is a string of at most {MAX_INPUT} characters with no NUL")
    return dict(value)


def changed_paths(value: Any) -> tuple[str, ...]:
    """POST /runs' changed_files: a JSON list of at most MAX_CHANGED safe relative paths, or 422."""
    if not isinstance(value, list) or len(value) > MAX_CHANGED:
        raise DispatchRefused(422, f"changed_files is a JSON list of at most {MAX_CHANGED} paths")
    for path in value:
        if (
            not isinstance(path, str)
            or not CHANGED_PATH.fullmatch(path)
            or path.startswith("/")
            or ".." in path.split("/")
        ):
            raise DispatchRefused(
                422,
                f"a changed file is a relative path of 1 to {MAX_PATH} printable ASCII characters: "
                "no leading '/', no backslash and no '..' segment",
            )
    return tuple(value)
