"""Production Event-to-Graph Trigger Subscribers (W54-S1a).

Wires production event-to-graph dispatch subscribers onto ``TriggerBus`` / ``PgTriggerBus``
at ``loop-engine`` startup with:

- Five canonical production subscriptions:
  ``pr.merged``, ``signal.created``, ``pack.degraded``, ``trust.expired``, ``brain.contradiction``.
- Idempotent event-ID (and optional ``idempotency_key``) deduplication via bounded LRU cache.
- Bounded concurrency via ``threading.BoundedSemaphore`` so bursts cannot exhaust slots or threads.
- Real wall-clock timing spans recorded to ``StepTimingStore`` (when configured).
- Introspection (``list_subscriptions``) for ``GET /api/v1/triggers/subscriptions`` and live
  non-mocked dispatch testing (``test_fire``) for ``POST /api/v1/triggers/test-fire``.

Pure Python standard library only. Never imports ``loop_engine.api`` or ``loop_engine.cli``.
"""

from __future__ import annotations

import collections
import contextlib
import hashlib
import json
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any, Callable, Mapping, Protocol, Sequence

from .agy_adapter import scrub_text
from .trigger_bus import TriggerBusInvalid, validate_event_type

PRODUCTION_EVENT_TYPES: tuple[str, ...] = (
    "pr.merged",
    "signal.created",
    "pack.degraded",
    "trust.expired",
    "brain.contradiction",
)

DEFAULT_MAX_CONCURRENT = 4
MAX_CONCURRENT_CEILING = 32
DEFAULT_DEDUP_MAX_ENTRIES = 4096
DEFAULT_HISTORY_LIMIT = 200
MAX_GRAPH_INPUTS = 32
MAX_GRAPH_INPUT_LEN = 4000
TRIGGERS_DRY_RUN_ENV = "HUB_TRIGGERS_DRY_RUN"


def triggers_dry_run_from_env(default: bool = True) -> bool:
    """Resolve trigger subscriber ``dry_run`` default from ``HUB_TRIGGERS_DRY_RUN``."""
    import os

    raw = str(os.environ.get(TRIGGERS_DRY_RUN_ENV, "") or "").strip().lower()
    if raw in ("0", "false", "no", "off"):
        return False
    if raw in ("1", "true", "yes", "on"):
        return True
    return default

_SUB_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,63}$")
_INPUT_KEY_RE = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
_RUN_ID_SAFE_RE = re.compile(r"[^A-Za-z0-9._-]+")
_GRAPH_FILE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,122}\.json$")


class TriggerBusLike(Protocol):
    """Duck-typed protocol satisfied by both ``TriggerBus`` and ``PgTriggerBus``."""

    def subscribe(self, event_type: str, callback: Callable[[dict[str, Any]], Any]) -> None: ...

    def emit(
        self,
        event_type: str,
        payload: dict[str, Any] | None = None,
        *,
        actor: str | None = None,
    ) -> dict[str, Any]: ...


class DispatcherLike(Protocol):
    """Duck-typed protocol satisfied by ``loop_engine.dispatch.Dispatcher``."""

    def start(self, body: dict[str, Any], *, actor: str | None = None) -> dict[str, Any]: ...


class StepTimingStoreLike(Protocol):
    """Duck-typed protocol satisfied by ``loop_engine.step_timing.StepTimingStore``."""

    def upsert_span(self, payload: Any, *, actor: str | None = None) -> dict[str, Any]: ...


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


@dataclass(frozen=True)
class SubscriptionSpec:
    """Declarative event-type to loop-graph dispatch subscription."""

    subscription_id: str
    event_type: str
    graph: str
    description: str
    dry_run: bool = True
    enabled: bool = True
    timing_category: str = "intake"

    def to_dict(self) -> dict[str, Any]:
        return {
            "subscription_id": self.subscription_id,
            "event_type": self.event_type,
            "graph": self.graph,
            "description": self.description,
            "dry_run": self.dry_run,
            "enabled": self.enabled,
            "timing_category": self.timing_category,
        }


PRODUCTION_SUBSCRIPTIONS: tuple[SubscriptionSpec, ...] = (
    SubscriptionSpec(
        subscription_id="sub-pr-merged",
        event_type="pr.merged",
        graph="pr-review-loop.json",
        description="Dispatch post-merge verification and provenance checks on merged PRs.",
        dry_run=True,
        timing_category="ci",
    ),
    SubscriptionSpec(
        subscription_id="sub-signal-created",
        event_type="signal.created",
        graph="plan-decompose-loop.json",
        description="Decompose newly promoted signals into bounded execution plans.",
        dry_run=True,
        timing_category="intake",
    ),
    SubscriptionSpec(
        subscription_id="sub-pack-degraded",
        event_type="pack.degraded",
        graph="error-recovery.json",
        description="Run bounded error-recovery triage when an integration pack degrades.",
        dry_run=True,
        timing_category="intake",
    ),
    SubscriptionSpec(
        subscription_id="sub-trust-expired",
        event_type="trust.expired",
        graph="scheduled-eval-loop.json",
        description="Trigger re-verification eval loop when a trust ledger entry expires.",
        dry_run=True,
        timing_category="review",
    ),
    SubscriptionSpec(
        subscription_id="sub-brain-contradiction",
        event_type="brain.contradiction",
        graph="contradiction-resolve.json",
        description="Draft provenance-ranked resolution plan for detected Hub-Brain contradictions.",
        dry_run=True,
        timing_category="review",
    ),
)


def _validate_spec(spec: SubscriptionSpec) -> SubscriptionSpec:
    if not isinstance(spec.subscription_id, str) or not _SUB_ID_RE.fullmatch(spec.subscription_id):
        raise TriggerBusInvalid("subscription_id must match ^[a-z0-9][a-z0-9._-]{1,63}$")
    validate_event_type(spec.event_type)
    if not isinstance(spec.graph, str) or not _GRAPH_FILE_RE.fullmatch(spec.graph) or ".." in spec.graph:
        raise TriggerBusInvalid("graph must be a plain .json filename")
    if not isinstance(spec.description, str) or not spec.description.strip():
        raise TriggerBusInvalid("description must be a non-empty string")
    return spec


def _normalize_input_key(raw_key: str) -> str | None:
    cleaned = re.sub(r"[^a-z0-9_]+", "_", raw_key.strip().lower()).strip("_")
    if not cleaned:
        return None
    if not cleaned[0].isalpha():
        cleaned = f"k_{cleaned}"
    cleaned = cleaned[:64]
    return cleaned if _INPUT_KEY_RE.fullmatch(cleaned) else None


def _coerce_input_value(value: Any) -> str:
    if isinstance(value, str):
        raw = value
    elif isinstance(value, bool):
        raw = "true" if value else "false"
    elif isinstance(value, (int, float)):
        raw = str(value)
    else:
        raw = json.dumps(value, separators=(",", ":"), sort_keys=True, default=str)
    scrubbed = scrub_text(raw).replace("\x00", "")
    return scrubbed[:MAX_GRAPH_INPUT_LEN]


def build_graph_inputs(
    spec: SubscriptionSpec,
    record: Mapping[str, Any],
) -> dict[str, str]:
    """Convert a trigger event record into Dispatcher-safe ``inputs`` (str values, <= 32 keys)."""
    inputs: dict[str, str] = {
        "trigger_event_id": _coerce_input_value(str(record.get("event_id", ""))),
        "trigger_event_type": _coerce_input_value(str(record.get("event_type", spec.event_type))),
        "trigger_subscription_id": spec.subscription_id,
    }
    actor = record.get("actor")
    if isinstance(actor, str) and actor.strip():
        inputs["trigger_actor"] = _coerce_input_value(actor.strip())

    payload = record.get("payload")
    if isinstance(payload, Mapping):
        for raw_key, raw_val in sorted(payload.items(), key=lambda kv: str(kv[0])):
            if len(inputs) >= MAX_GRAPH_INPUTS:
                break
            if not isinstance(raw_key, str) or raw_val is None:
                continue
            norm_key = _normalize_input_key(raw_key)
            if not norm_key or norm_key in inputs:
                continue
            inputs[norm_key] = _coerce_input_value(raw_val)
    return inputs


def build_run_id(subscription_id: str, dedup_token: str) -> str:
    """Build a deterministic, ``RUN_ID``-compliant run identifier for an event dispatch."""
    slug = _RUN_ID_SAFE_RE.sub("-", subscription_id).strip("-")[:48] or "sub"
    digest = hashlib.sha256(f"{subscription_id}:{dedup_token}".encode("utf-8")).hexdigest()[:16]
    return f"trig-{slug}-{digest}"


def _extract_dedup_token(record: Mapping[str, Any]) -> str:
    payload = record.get("payload")
    if isinstance(payload, Mapping):
        idem = payload.get("idempotency_key")
        if isinstance(idem, str) and idem.strip():
            return f"idem:{idem.strip()[:128]}"
    event_id = str(record.get("event_id") or "").strip()
    if event_id:
        return f"evt:{event_id[:128]}"
    canonical = json.dumps(
        {"event_type": record.get("event_type"), "payload": payload},
        separators=(",", ":"),
        sort_keys=True,
        default=str,
    )
    return "hash:" + hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]


class TriggerSubscriberManager:
    """Manages production event-to-graph subscribers with deduplication, concurrency limits, and timing."""

    def __init__(
        self,
        bus: TriggerBusLike,
        *,
        dispatcher: DispatcherLike | None = None,
        dispatch_fn: Callable[[dict[str, Any], str | None], dict[str, Any]] | None = None,
        timing_store: StepTimingStoreLike | None = None,
        timing_factory: Callable[[], StepTimingStoreLike] | None = None,
        governance_factory: Callable[[], Any] | None = None,
        subscriptions: Sequence[SubscriptionSpec] | None = None,
        max_concurrent: int = DEFAULT_MAX_CONCURRENT,
        dedup_max_entries: int = DEFAULT_DEDUP_MAX_ENTRIES,
        history_limit: int = DEFAULT_HISTORY_LIMIT,
        default_dry_run: bool | None = None,
        concurrency_timeout_s: float = 0.0,
    ) -> None:
        if isinstance(max_concurrent, bool) or not isinstance(max_concurrent, int):
            raise TriggerBusInvalid("max_concurrent must be an integer")
        if not 1 <= max_concurrent <= MAX_CONCURRENT_CEILING:
            raise TriggerBusInvalid(f"max_concurrent must be between 1 and {MAX_CONCURRENT_CEILING}")
        if isinstance(dedup_max_entries, bool) or not isinstance(dedup_max_entries, int) or dedup_max_entries < 1:
            raise TriggerBusInvalid("dedup_max_entries must be a positive integer")
        if isinstance(history_limit, bool) or not isinstance(history_limit, int) or history_limit < 1:
            raise TriggerBusInvalid("history_limit must be a positive integer")

        self.bus = bus
        self._dispatcher = dispatcher
        self._dispatch_fn = dispatch_fn
        self._timing_store = timing_store
        self._timing_factory = timing_factory
        self._governance_factory = governance_factory
        self._max_concurrent = max_concurrent
        self._dedup_max_entries = dedup_max_entries
        self._history_limit = history_limit
        self._default_dry_run = (
            triggers_dry_run_from_env(True) if default_dry_run is None else bool(default_dry_run)
        )
        self._concurrency_timeout_s = max(0.0, float(concurrency_timeout_s))

        self._lock = threading.RLock()
        self._sem = threading.BoundedSemaphore(max_concurrent)
        self._in_flight = 0
        self._specs: dict[str, SubscriptionSpec] = {}
        self._registered_ids: set[str] = set()
        self._stats: dict[str, dict[str, Any]] = {}
        self._seen: collections.OrderedDict[str, dict[str, Any]] = collections.OrderedDict()
        self._in_flight_keys: dict[str, dict[str, Any]] = {}
        self._recent: collections.deque[dict[str, Any]] = collections.deque(maxlen=history_limit)

        initial = PRODUCTION_SUBSCRIPTIONS if subscriptions is None else tuple(subscriptions)
        for spec in initial:
            validated = _validate_spec(spec)
            if subscriptions is None and not self._default_dry_run and validated.dry_run:
                validated = SubscriptionSpec(
                    subscription_id=validated.subscription_id,
                    event_type=validated.event_type,
                    graph=validated.graph,
                    description=validated.description,
                    dry_run=False,
                    enabled=validated.enabled,
                    timing_category=validated.timing_category,
                )
            if validated.subscription_id in self._specs:
                raise TriggerBusInvalid(f"duplicate subscription_id: {validated.subscription_id}")
            self._specs[validated.subscription_id] = validated
            self._stats[validated.subscription_id] = self._blank_stats()

    @staticmethod
    def _blank_stats() -> dict[str, Any]:
        return {
            "dispatched_count": 0,
            "deduplicated_count": 0,
            "throttled_count": 0,
            "failed_count": 0,
            "last_event_id": None,
            "last_run_id": None,
            "last_status": "idle",
            "last_dispatched_at": None,
            "last_duration_ms": None,
            "last_error": None,
        }

    def register_all(self) -> list[dict[str, Any]]:
        """Idempotently bind all enabled subscriptions onto the underlying trigger bus."""
        registered: list[dict[str, Any]] = []
        with self._lock:
            for sub_id, spec in self._specs.items():
                if not spec.enabled:
                    continue
                if sub_id not in self._registered_ids:
                    self._bind_to_bus(spec)
                    self._registered_ids.add(sub_id)
                registered.append(spec.to_dict())
        return registered

    def register_subscription(self, spec: SubscriptionSpec) -> dict[str, Any]:
        """Validate, store, and bind an additional subscription onto the trigger bus."""
        validated = _validate_spec(spec)
        with self._lock:
            if validated.subscription_id in self._specs:
                raise TriggerBusInvalid(f"subscription already exists: {validated.subscription_id}")
            self._specs[validated.subscription_id] = validated
            self._stats[validated.subscription_id] = self._blank_stats()
            if validated.enabled:
                self._bind_to_bus(validated)
                self._registered_ids.add(validated.subscription_id)
        return validated.to_dict()

    def _bind_to_bus(self, spec: SubscriptionSpec) -> None:
        def _callback(record: dict[str, Any], _spec: SubscriptionSpec = spec) -> dict[str, Any]:
            return self.handle_event(_spec, record)

        self.bus.subscribe(spec.event_type, _callback)

    def _acquire_slot(self) -> bool:
        if self._concurrency_timeout_s > 0.0:
            acquired = self._sem.acquire(timeout=self._concurrency_timeout_s)
        else:
            acquired = self._sem.acquire(blocking=False)
        if acquired:
            with self._lock:
                self._in_flight += 1
        return acquired

    def _release_slot(self) -> None:
        with self._lock:
            self._in_flight = max(0, self._in_flight - 1)
        self._sem.release()

    def _record_timing_span(
        self,
        *,
        spec: SubscriptionSpec,
        event_id: str,
        run_id: str | None,
        started_at: str,
        ended_at: str,
        duration_ms: int,
        status: str,
        actor: str | None,
    ) -> str | None:
        span_payload = {
            "run_id": run_id,
            "step_name": f"trigger:{spec.subscription_id}:{spec.event_type}",
            "category": spec.timing_category,
            "started_at": started_at,
            "ended_at": ended_at,
            "duration_ms": max(0, int(duration_ms)),
            "status": status,
        }
        try:
            if self._timing_store is not None:
                res = self._timing_store.upsert_span(span_payload, actor=actor or "trigger-subscriber")
                return str(res.get("span_id")) if isinstance(res, dict) and res.get("span_id") else None
            if self._timing_factory is not None:
                store = self._timing_factory()
                closer = getattr(store, "close", None)
                ctx = contextlib.closing(store) if callable(closer) else contextlib.nullcontext(store)
                with ctx:
                    res = store.upsert_span(span_payload, actor=actor or "trigger-subscriber")
                    return str(res.get("span_id")) if isinstance(res, dict) and res.get("span_id") else None
        except Exception:  # noqa: BLE001 - timing telemetry must never break event dispatch
            return None
        return None

    def _invoke_dispatch(self, body: dict[str, Any], actor: str | None) -> dict[str, Any]:
        if self._governance_factory is not None:
            gov_agent = body.get("agent_id")
            gov_domain = body.get("domain")
            if not isinstance(gov_agent, str) and isinstance(body.get("inputs"), Mapping):
                gov_agent = body["inputs"].get("agent_id")
            if not isinstance(gov_domain, str) and isinstance(body.get("inputs"), Mapping):
                gov_domain = body["inputs"].get("domain")
            if isinstance(gov_agent, str) and gov_agent.strip():
                from .agent_governance import check_launch_allowed

                gov_store = self._governance_factory()
                closer = getattr(gov_store, "close", None)
                ctx = contextlib.closing(gov_store) if callable(closer) else contextlib.nullcontext(gov_store)
                with ctx:
                    blocked = check_launch_allowed(
                        gov_store,
                        gov_agent.strip(),
                        domain=gov_domain if isinstance(gov_domain, str) else None,
                    )
                if blocked is not None:
                    raise PermissionError(f"{blocked['error']}: {blocked['detail']}")
        if self._dispatch_fn is not None:
            return self._dispatch_fn(body, actor)
        if self._dispatcher is not None:
            return self._dispatcher.start(body, actor=actor or "trigger-subscriber")
        raise RuntimeError("trigger subscriber has no dispatcher configured")

    def _remember_seen(self, dedup_key: str, entry: dict[str, Any]) -> None:
        with self._lock:
            self._seen[dedup_key] = dict(entry)
            self._seen.move_to_end(dedup_key)
            while len(self._seen) > self._dedup_max_entries:
                self._seen.popitem(last=False)

    def handle_event(self, spec: SubscriptionSpec, record: Mapping[str, Any]) -> dict[str, Any]:
        """Process one trigger event for ``spec`` with dedup, concurrency cap, and timing."""
        event_id = str(record.get("event_id") or "")
        event_type = str(record.get("event_type") or spec.event_type)
        actor = record.get("actor") if isinstance(record.get("actor"), str) else None
        dedup_token = _extract_dedup_token(record)
        dedup_key = f"{spec.subscription_id}:{dedup_token}"

        with self._lock:
            existing = self._seen.get(dedup_key)
            if existing is not None:
                self._seen.move_to_end(dedup_key)
                stats = self._stats.setdefault(spec.subscription_id, self._blank_stats())
                stats["deduplicated_count"] += 1
                stats["last_event_id"] = event_id or stats["last_event_id"]
                stats["last_status"] = "deduplicated"
                receipt = {
                    "subscription_id": spec.subscription_id,
                    "event_id": event_id,
                    "event_type": event_type,
                    "graph": spec.graph,
                    "dedup_key": dedup_key,
                    "deduplicated": True,
                    "dispatched": False,
                    "status": "deduplicated",
                    "run_id": existing.get("run_id"),
                    "graph_id": existing.get("graph_id"),
                    "span_id": None,
                    "duration_ms": 0,
                    "started_at": _utc_now(),
                    "ended_at": _utc_now(),
                    "error": None,
                }
                self._recent.appendleft(receipt)
                return receipt

        if not self._acquire_slot():
            now = _utc_now()
            receipt = {
                "subscription_id": spec.subscription_id,
                "event_id": event_id,
                "event_type": event_type,
                "graph": spec.graph,
                "dedup_key": dedup_key,
                "deduplicated": False,
                "dispatched": False,
                "status": "throttled",
                "run_id": None,
                "graph_id": None,
                "span_id": None,
                "duration_ms": 0,
                "started_at": now,
                "ended_at": now,
                "error": f"max_concurrent ({self._max_concurrent}) reached",
            }
            with self._lock:
                stats = self._stats.setdefault(spec.subscription_id, self._blank_stats())
                stats["throttled_count"] += 1
                stats["last_event_id"] = event_id or stats["last_event_id"]
                stats["last_status"] = "throttled"
                stats["last_error"] = receipt["error"]
                self._recent.appendleft(receipt)
            return receipt

        started_at = _utc_now()
        t0 = time.perf_counter()
        run_id = build_run_id(spec.subscription_id, dedup_token)
        dry_run = bool(spec.dry_run if self._default_dry_run else False)
        dispatch_body: dict[str, Any] = {
            "graph": spec.graph,
            "run_id": run_id,
            "inputs": build_graph_inputs(spec, record),
            "dry_run": dry_run,
        }

        reserved_in_flight = False
        try:
            # Atomically check seen + in-flight keys and reserve dedup_key before dispatch
            # so concurrent deliveries of the same event never double-dispatch.
            with self._lock:
                existing = self._seen.get(dedup_key)
                if existing is not None:
                    self._seen.move_to_end(dedup_key)
                else:
                    existing = self._in_flight_keys.get(dedup_key)
                if existing is not None:
                    stats = self._stats.setdefault(spec.subscription_id, self._blank_stats())
                    stats["deduplicated_count"] += 1
                    stats["last_status"] = "deduplicated"
                    now = _utc_now()
                    receipt = {
                        "subscription_id": spec.subscription_id,
                        "event_id": event_id,
                        "event_type": event_type,
                        "graph": spec.graph,
                        "dedup_key": dedup_key,
                        "deduplicated": True,
                        "dispatched": False,
                        "status": "deduplicated",
                        "run_id": existing.get("run_id"),
                        "graph_id": existing.get("graph_id"),
                        "span_id": None,
                        "duration_ms": 0,
                        "started_at": now,
                        "ended_at": now,
                        "error": None,
                    }
                    self._recent.appendleft(receipt)
                    return receipt
                self._in_flight_keys[dedup_key] = {
                    "run_id": run_id,
                    "graph_id": None,
                    "event_id": event_id,
                }
                reserved_in_flight = True

            dispatch_result = self._invoke_dispatch(dispatch_body, actor)
            elapsed_ms = max(0, int(round((time.perf_counter() - t0) * 1000.0)))
            ended_at = _utc_now()
            resolved_run_id = str(dispatch_result.get("run_id") or run_id)
            graph_id = dispatch_result.get("graph_id")
            span_id = self._record_timing_span(
                spec=spec,
                event_id=event_id,
                run_id=resolved_run_id,
                started_at=started_at,
                ended_at=ended_at,
                duration_ms=elapsed_ms,
                status="completed",
                actor=actor,
            )
            receipt = {
                "subscription_id": spec.subscription_id,
                "event_id": event_id,
                "event_type": event_type,
                "graph": spec.graph,
                "dedup_key": dedup_key,
                "deduplicated": False,
                "dispatched": True,
                "status": "dispatched",
                "run_id": resolved_run_id,
                "graph_id": graph_id,
                "dry_run": dry_run,
                "span_id": span_id,
                "duration_ms": elapsed_ms,
                "started_at": started_at,
                "ended_at": ended_at,
                "error": None,
            }
            self._remember_seen(
                dedup_key,
                {"run_id": resolved_run_id, "graph_id": graph_id, "event_id": event_id},
            )
            with self._lock:
                stats = self._stats.setdefault(spec.subscription_id, self._blank_stats())
                stats["dispatched_count"] += 1
                stats["last_event_id"] = event_id
                stats["last_run_id"] = resolved_run_id
                stats["last_status"] = "dispatched"
                stats["last_dispatched_at"] = ended_at
                stats["last_duration_ms"] = elapsed_ms
                stats["last_error"] = None
                self._recent.appendleft(receipt)
            return receipt
        except Exception as exc:  # noqa: BLE001 - capture and scrub error cleanly
            elapsed_ms = max(0, int(round((time.perf_counter() - t0) * 1000.0)))
            ended_at = _utc_now()
            safe_error = scrub_text(f"{type(exc).__name__}: {exc}")[:240]
            span_id = self._record_timing_span(
                spec=spec,
                event_id=event_id,
                run_id=run_id,
                started_at=started_at,
                ended_at=ended_at,
                duration_ms=elapsed_ms,
                status="failed",
                actor=actor,
            )
            receipt = {
                "subscription_id": spec.subscription_id,
                "event_id": event_id,
                "event_type": event_type,
                "graph": spec.graph,
                "dedup_key": dedup_key,
                "deduplicated": False,
                "dispatched": False,
                "status": "failed",
                "run_id": None,
                "graph_id": None,
                "dry_run": dry_run,
                "span_id": span_id,
                "duration_ms": elapsed_ms,
                "started_at": started_at,
                "ended_at": ended_at,
                "error": safe_error,
            }
            with self._lock:
                stats = self._stats.setdefault(spec.subscription_id, self._blank_stats())
                stats["failed_count"] += 1
                stats["last_event_id"] = event_id
                stats["last_status"] = "failed"
                stats["last_duration_ms"] = elapsed_ms
                stats["last_error"] = safe_error
                self._recent.appendleft(receipt)
            return receipt
        finally:
            if reserved_in_flight:
                with self._lock:
                    self._in_flight_keys.pop(dedup_key, None)
            self._release_slot()

    def list_subscriptions(
        self,
        *,
        event_type: str | None = None,
        include_recent: bool = True,
        recent_limit: int = 25,
    ) -> dict[str, Any]:
        """Return active subscriptions, live metrics, and recent dispatches (GET /api/v1/triggers/subscriptions)."""
        if event_type is not None:
            event_type = validate_event_type(event_type)
        if isinstance(recent_limit, bool) or not isinstance(recent_limit, int) or not 1 <= recent_limit <= 200:
            raise TriggerBusInvalid("recent_limit must be an integer from 1 to 200")

        with self._lock:
            items: list[dict[str, Any]] = []
            totals = {"dispatched": 0, "deduplicated": 0, "throttled": 0, "failed": 0}
            for sub_id, spec in self._specs.items():
                if event_type is not None and spec.event_type != event_type:
                    continue
                stats = dict(self._stats.get(sub_id, self._blank_stats()))
                totals["dispatched"] += int(stats["dispatched_count"])
                totals["deduplicated"] += int(stats["deduplicated_count"])
                totals["throttled"] += int(stats["throttled_count"])
                totals["failed"] += int(stats["failed_count"])
                items.append({
                    **spec.to_dict(),
                    "registered": sub_id in self._registered_ids,
                    **stats,
                })
            recent = (
                self._filtered_recent(event_type=event_type, limit=recent_limit)
                if include_recent
                else []
            )
            return {
                "subscriptions": items,
                "count": len(items),
                "max_concurrent": self._max_concurrent,
                "in_flight": self._in_flight,
                "dedup_cache_size": len(self._seen),
                "totals": totals,
                "recent_dispatches": recent,
            }

    def _filtered_recent(self, *, event_type: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        out: list[dict[str, Any]] = []
        for item in self._recent:
            if event_type is not None and item.get("event_type") != event_type:
                continue
            out.append(dict(item))
            if len(out) >= limit:
                break
        return out

    def recent_dispatches(self, *, event_type: str | None = None, limit: int = 50) -> list[dict[str, Any]]:
        """Return newest-first dispatch receipts recorded by this manager."""
        if event_type is not None:
            event_type = validate_event_type(event_type)
        if isinstance(limit, bool) or not isinstance(limit, int) or not 1 <= limit <= 200:
            raise TriggerBusInvalid("limit must be an integer from 1 to 200")
        with self._lock:
            return self._filtered_recent(event_type=event_type, limit=limit)

    def test_fire(
        self,
        event_type: str,
        payload: dict[str, Any] | None = None,
        *,
        actor: str | None = None,
        idempotency_key: str | None = None,
    ) -> dict[str, Any]:
        """Emit a real event through ``TriggerBus.emit`` and return all resulting dispatch receipts.

        Designed to back ``POST /api/v1/triggers/test-fire`` with zero mocks: the event is
        persisted to the trigger bus, delivered synchronously to registered subscribers,
        dispatched to ``Dispatcher.start``, and measured in ``StepTimingStore``.
        """
        clean_type = validate_event_type(event_type)
        if payload is None:
            effective_payload: dict[str, Any] = {}
        elif isinstance(payload, dict):
            effective_payload = dict(payload)
        else:
            raise TriggerBusInvalid("payload must be a JSON object")

        if idempotency_key is not None:
            if not isinstance(idempotency_key, str) or not idempotency_key.strip() or len(idempotency_key.strip()) > 128:
                raise TriggerBusInvalid("idempotency_key must be a non-empty string up to 128 chars")
            effective_payload["idempotency_key"] = idempotency_key.strip()

        effective_payload.setdefault("test_fire", True)

        emit_result = self.bus.emit(clean_type, effective_payload, actor=actor or "trigger-test-fire")
        event_id = str(emit_result.get("event_id") or "")

        with self._lock:
            matched_ids = [
                sub_id
                for sub_id, spec in self._specs.items()
                if spec.enabled and spec.event_type == clean_type and sub_id in self._registered_ids
            ]
            dispatches = [dict(r) for r in self._recent if r.get("event_id") == event_id]
        dispatches.reverse()  # chronological order for this event

        return {
            "event": emit_result,
            "event_id": event_id,
            "event_type": clean_type,
            "matched_subscriptions": matched_ids,
            "dispatches": dispatches,
            "dispatched_count": sum(1 for d in dispatches if d.get("status") == "dispatched"),
            "deduplicated_count": sum(1 for d in dispatches if d.get("status") == "deduplicated"),
            "throttled_count": sum(1 for d in dispatches if d.get("status") == "throttled"),
            "failed_count": sum(1 for d in dispatches if d.get("status") == "failed"),
        }


def register_production_subscribers(
    bus: TriggerBusLike,
    *,
    dispatcher: DispatcherLike | None = None,
    dispatch_fn: Callable[[dict[str, Any], str | None], dict[str, Any]] | None = None,
    timing_store: StepTimingStoreLike | None = None,
    timing_factory: Callable[[], StepTimingStoreLike] | None = None,
    governance_factory: Callable[[], Any] | None = None,
    subscriptions: Sequence[SubscriptionSpec] | None = None,
    max_concurrent: int = DEFAULT_MAX_CONCURRENT,
    default_dry_run: bool = True,
) -> TriggerSubscriberManager:
    """Create a ``TriggerSubscriberManager``, bind all production subscribers, and return it."""
    manager = TriggerSubscriberManager(
        bus,
        dispatcher=dispatcher,
        dispatch_fn=dispatch_fn,
        timing_store=timing_store,
        timing_factory=timing_factory,
        governance_factory=governance_factory,
        subscriptions=subscriptions,
        max_concurrent=max_concurrent,
        default_dry_run=default_dry_run,
    )
    manager.register_all()
    return manager


def register_canary_subscriber(
    bus: TriggerBusLike,
    *,
    box_score_factory: Callable[[], Any],
    canary_check_fn: Callable[[dict[str, Any]], tuple[bool, int]] | None = None,
) -> Callable[[dict[str, Any]], dict[str, Any]]:
    """Bind a bounded ``canary.triggered`` subscriber that runs a canary check and updates ``canary_runs``.

    When ``box_score.py`` records a ``config_hash`` change it creates a ``canary_runs`` row with status
    ``triggered``. This subscriber runs either the supplied ``canary_check_fn(record)`` (returning
    ``(passed: bool, sample_size: int)``) or a default deterministic validation against the box-score bucket
    and transitions the row to ``passed`` or ``failed``.
    """

    def _handle_canary(record: dict[str, Any]) -> dict[str, Any]:
        payload = record.get("payload") if isinstance(record, Mapping) else {}
        if not isinstance(payload, Mapping):
            payload = {}
        canary_id = str(payload.get("canary_id") or "").strip()
        agent_id = str(payload.get("agent_id") or "").strip()
        task_class = str(payload.get("task_class") or "").strip()
        config_hash = str(payload.get("config_hash") or "").strip()

        if not canary_id:
            return {"status": "skipped", "reason": "missing_canary_id"}

        passed = False
        sample_size = 0
        if canary_check_fn is not None:
            try:
                ok, n = canary_check_fn(dict(record))
                passed = bool(ok)
                sample_size = max(0, int(n))
            except Exception:  # noqa: BLE001 - failed check transitions row to failed
                passed = False
        else:
            if agent_id and config_hash:
                with contextlib.closing(box_score_factory()) as store:
                    scores = store.get_box_scores(
                        agent_id=agent_id,
                        task_class=task_class or None,
                        include_stale=True,
                    )
                    buckets = scores.get("buckets", []) if isinstance(scores, Mapping) else []
                    match = next((b for b in buckets if b.get("config_hash") == config_hash), None)
                    if match is not None:
                        sample_size = int(match.get("sample_size") or 0)
                        ci_ok = int(match.get("first_pass_ci_count") or 0)
                        ver_ok = int(match.get("verifier_pass_count") or 0)
                        passed = (
                            sample_size >= 1
                            and ci_ok >= 1
                            and ver_ok >= 1
                            and (ci_ok / sample_size) >= 0.5
                            and (ver_ok / sample_size) >= 0.5
                        )
                    else:
                        passed = False

        next_status = "passed" if passed else "failed"
        with contextlib.closing(box_score_factory()) as store:
            updated = store.update_canary_status(canary_id, next_status, sample_size=sample_size)
        return {
            "canary_id": canary_id,
            "status": next_status,
            "sample_size": sample_size,
            "updated": updated is not None,
        }

    bus.subscribe("canary.triggered", _handle_canary)
    return _handle_canary


__all__ = [
    "DEFAULT_DEDUP_MAX_ENTRIES",
    "DEFAULT_HISTORY_LIMIT",
    "DEFAULT_MAX_CONCURRENT",
    "MAX_CONCURRENT_CEILING",
    "PRODUCTION_EVENT_TYPES",
    "PRODUCTION_SUBSCRIPTIONS",
    "SubscriptionSpec",
    "TriggerSubscriberManager",
    "build_graph_inputs",
    "build_run_id",
    "register_canary_subscriber",
    "register_production_subscribers",
]
