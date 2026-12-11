"""A deny-all AI policy, delegation that only narrows, a usage ledger, the gate in front of a model, and disclosed
truncation (spec 0032). Standard library only; the PostgreSQL ledger is `pg_checkpoint.PgUsageLedger`.

A `PolicySpec` allows nothing by default: no model, no tool, zero requests a minute and zero tokens a day. Names are
exact; `*` is refused, so no wildcard can stand in for an explicit list. `narrow_policy` gives a delegate the
intersection of its parent's scope and its own, and one less level of delegation, so a child never holds more than
its parent.

`PolicyGate.admit_model` checks the policy, then the principal's usage in the ledger: requests in the last 60
seconds, and tokens and reported cost since midnight UTC. Any error reading the ledger refuses the call
(`budget_probe_error`): blindness is never a pass. `record_usage` never raises: a write the ledger refuses adds one
to `usage_write_gaps`, so a lost billing row is counted, not silent. A cost is None when it was not reported, never 0.

Spec 0040: admission reserves. One lock per principal serializes its admissions, and an admitted call asked with
`reserve=True` holds an in-flight slot (one request, its estimated tokens and its estimated cost) until `release`;
each admission counts the principal's in-flight slots with its ledger rows, so N calls at once cannot together pass
`rpm_limit`, `daily_tokens_limit` or, as far as the estimates go, `daily_cost_usd_limit`. A principal with a dollar ceiling is refused a model that has no price (`cost_unpriced`): a call
that cannot be priced can never slip past a cost cap. Two processes still share only the ledger: the reservation is
this process's.
"""

from __future__ import annotations

import datetime
import re
import sqlite3
import threading
import unicodedata
from dataclasses import dataclass, field
from decimal import ROUND_CEILING, Decimal, InvalidOperation
from typing import Any, Callable, Iterable, Iterator, Mapping, Protocol

from .checkpoint import RUN_ID
from .providers import NodeExecutor, NodeRequest, NodeResult
from .system1 import MAX_TEXT_LEN as _SYSTEM1_MAX_TEXT_LEN, SYSTEM1_POLICY_MODES, System1Classification, System1Client, System1Error
from .validator import SECRET_PATTERNS

MAX_PRINCIPAL = 128
MAX_NAME = 256
MAX_TOKENS = 2**31 - 1  # INTEGER in both ledgers
COST_STEP = Decimal("0.000001")  # NUMERIC(10,6)
MAX_ROW_COST = Decimal("9999.999999")
RPM_WINDOW = datetime.timedelta(seconds=60)
MAX_LICENSE_LEN = 256
MAX_EGRESS_DEPTH = 16

ALLOWED = "allowed"
# Every reason a gate refuses, in the order admit_model checks them, plus egress and license gates.
DENY_REASONS = (
    "policy_invalid",
    "model_not_allowed",
    "rpm_denied",
    "tokens_denied",
    "request_tokens_exceeded",
    "budget_probe_error",
    "rpm_exceeded",
    "daily_tokens_exceeded",
    "daily_cost_exceeded",
    "tool_not_allowed",
    "cost_unpriced",
    "secret_egress_blocked",
    "system1_probe_error",
    "license_not_foss",
)

SYSTEM1_EGRESS_LABELS: tuple[str, ...] = ("safe_text", "secret_or_credential_leak", "prompt_injection")
SYSTEM1_EGRESS_BLOCK_LABELS: frozenset[str] = frozenset({"secret_or_credential_leak", "prompt_injection"})
SYSTEM1_EGRESS_BLOCK_THRESHOLD = 0.8

# Canonical secret detectors reused from validator.SECRET_PATTERNS (V08), plus Stripe-style sk_ prefixes.
EGRESS_SECRET_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = SECRET_PATTERNS + (
    ("API key (sk_)", re.compile(r"\bsk_[A-Za-z0-9_-]{16,}")),
)

# Strict OSI/FSF FOSS SPDX allowlist (STD-0006). BSL-1.0 is Boost Software License 1.0 (FOSS), distinct from BUSL-1.1.
FOSS_SPDX_ALLOWLIST: frozenset[str] = frozenset({
    "MIT",
    "Apache-2.0",
    "BSD-2-Clause",
    "BSD-3-Clause",
    "ISC",
    "MPL-2.0",
    "GPL-2.0-only",
    "GPL-2.0-or-later",
    "GPL-3.0-only",
    "GPL-3.0-or-later",
    "LGPL-2.1-only",
    "LGPL-2.1-or-later",
    "LGPL-3.0-only",
    "LGPL-3.0-or-later",
    "AGPL-3.0-only",
    "AGPL-3.0-or-later",
    "Unlicense",
    "0BSD",
    "CC0-1.0",
    "Zlib",
    "BSL-1.0",
})
_FOSS_SPDX_LOWER: frozenset[str] = frozenset(lid.lower() for lid in FOSS_SPDX_ALLOWLIST)

# Explicit source-available / open-core denylist traps (STD-0006).
NON_FOSS_LICENSE_DENYLIST: frozenset[str] = frozenset({
    "BUSL-1.1",
    "ELv2",
    "SSPL-1.0",
    "Commons-Clause",
    "Elastic-2.0",
    "Proprietary",
})
_NON_FOSS_DENY_EXACT: frozenset[str] = frozenset({
    *(lid.lower() for lid in NON_FOSS_LICENSE_DENYLIST),
    "source-available",
    "unlicensed",
    "all-rights-reserved",
})
_NON_FOSS_DENY_PREFIXES: tuple[str, ...] = (
    "busl-",
    "sspl-",
    "fsl-",
    "polyform-",
    "elastic-",
    "commons-clause",
)
_SPDX_TOKEN = re.compile(r"\(|\)|[A-Za-z0-9.+_-]+")


class PolicyError(ValueError):
    """A policy, usage row or argument that is not well formed."""


class EgressDepthExceededError(PolicyError):
    """An outbound payload nested deeper than MAX_EGRESS_DEPTH cannot be safely scanned."""


class DelegationError(PolicyError):
    """A delegation the parent's policy does not allow; `reason` is its code."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


class PolicyDeniedError(Exception):
    """The gate refused a model call; the inner provider was never called."""

    def __init__(self, reason: str, snapshot: Mapping[str, Any] | None = None) -> None:
        super().__init__(f"the policy gate refused the call: {reason}")
        self.reason = reason
        self.snapshot = dict(snapshot or {})

    @property
    def code(self) -> str:
        return self.reason


PolicyDenied = PolicyDeniedError


class LedgerError(Exception):
    """The ledger refused a read or write. Its message names no DSN, path or driver text."""


# --- The policy ------------------------------------------------------------------------------------------------------


def _name(value: Any, what: str, limit: int) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= limit or value != value.strip():
        raise PolicyError(f"{what} is 1 to {limit} characters with no surrounding space")
    if "*" in value:
        raise PolicyError(f"{what} is an exact name: '*' is not a wildcard here")
    if any(unicodedata.category(c).startswith("C") for c in value):
        raise PolicyError(f"{what} has a control or unassigned character")
    return value


def _names(value: Any, what: str) -> frozenset[str]:
    if isinstance(value, (str, bytes)) or not isinstance(value, Iterable):
        raise PolicyError(f"{what} is a set of exact names, not one string")
    return frozenset(_name(v, f"each of {what}", MAX_NAME) for v in value)


def _count(value: Any, what: str, limit: int | None = None) -> int:
    if type(value) is not int or value < 0 or (limit is not None and value > limit):
        raise PolicyError(f"{what} is a whole number from 0" + (f" to {limit}" if limit is not None else ""))
    return value


def _positive_count(value: Any, what: str, limit: int | None = None) -> int:
    if type(value) is not int or value <= 0 or (limit is not None and value > limit):
        raise PolicyError(f"{what} is a positive whole number" + (f" up to {limit}" if limit is not None else ""))
    return value


def _money(value: Any, what: str) -> Decimal:
    if not isinstance(value, Decimal):
        raise PolicyError(f"{what} is a Decimal")
    if not value.is_finite() or value < 0:
        raise PolicyError(f"{what} is a finite Decimal from 0")
    return value


@dataclass(frozen=True)
class PolicySpec:
    """What one principal may do. Every default allows nothing; 0 refuses every call. `daily_cost_usd_limit` None is
    no cost cap (tokens still are one); Decimal 0 refuses every call. `max_request_tokens` None is no per-request cap."""

    principal: str
    allowed_models: frozenset[str] = frozenset()
    allowed_tools: frozenset[str] = frozenset()
    rpm_limit: int = 0
    daily_tokens_limit: int = 0
    daily_cost_usd_limit: Decimal | None = None
    max_delegation_depth: int = 0
    max_request_tokens: int | None = None

    def __post_init__(self) -> None:
        _name(self.principal, "principal", MAX_PRINCIPAL)
        object.__setattr__(self, "allowed_models", _names(self.allowed_models, "allowed_models"))
        object.__setattr__(self, "allowed_tools", _names(self.allowed_tools, "allowed_tools"))
        _count(self.rpm_limit, "rpm_limit")
        _count(self.daily_tokens_limit, "daily_tokens_limit")
        _count(self.max_delegation_depth, "max_delegation_depth")
        if self.daily_cost_usd_limit is not None:
            _money(self.daily_cost_usd_limit, "daily_cost_usd_limit")
        if self.max_request_tokens is not None:
            _positive_count(self.max_request_tokens, "max_request_tokens")


def narrow_policy(parent: PolicySpec, child: PolicySpec) -> PolicySpec:
    """The child's policy as a delegate of the parent: each set the intersection, each limit the smaller, and one
    level of delegation fewer. DelegationError("delegation_depth_exceeded") when the parent may not delegate."""
    if not isinstance(parent, PolicySpec) or not isinstance(child, PolicySpec):
        raise PolicyError("narrow_policy takes two PolicySpec")
    if parent.max_delegation_depth <= 0:
        raise DelegationError("delegation_depth_exceeded")
    if parent.daily_cost_usd_limit is None:
        cost = child.daily_cost_usd_limit
    elif child.daily_cost_usd_limit is None:
        cost = parent.daily_cost_usd_limit
    else:
        cost = min(parent.daily_cost_usd_limit, child.daily_cost_usd_limit)
    if parent.max_request_tokens is None:
        req_tokens = child.max_request_tokens
    elif child.max_request_tokens is None:
        req_tokens = parent.max_request_tokens
    else:
        req_tokens = min(parent.max_request_tokens, child.max_request_tokens)
    return PolicySpec(
        principal=child.principal,
        allowed_models=parent.allowed_models & child.allowed_models,
        allowed_tools=parent.allowed_tools & child.allowed_tools,
        rpm_limit=min(parent.rpm_limit, child.rpm_limit),
        daily_tokens_limit=min(parent.daily_tokens_limit, child.daily_tokens_limit),
        daily_cost_usd_limit=cost,
        max_delegation_depth=min(parent.max_delegation_depth - 1, child.max_delegation_depth),
        max_request_tokens=req_tokens,
    )


# --- Disclosed truncation --------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class TruncatedText:
    text: str
    truncated: bool
    chars_total: int
    chars_kept: int


def truncate_disclosed(text: str, max_chars: int) -> TruncatedText:
    """The first `max_chars` characters of `text`, saying whether any were cut and how many there were in all."""
    if not isinstance(text, str):
        raise PolicyError("text is a string")
    _count(max_chars, "max_chars")
    kept = text[:max_chars]
    return TruncatedText(kept, len(kept) < len(text), len(text), len(kept))


# --- The usage ledger ------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class UsageSummary:
    """One principal's usage at a moment: requests in the 60 seconds up to it, and since midnight UTC its tokens,
    the sum of its reported costs, and how many of its rows reported no cost."""

    requests_last_60s: int
    daily_tokens: int
    daily_cost_usd: Decimal
    daily_unpriced: int


def check_summary(value: Any) -> UsageSummary:
    """A ledger's answer as a well-formed UsageSummary: whole non-negative counts and a finite, non-negative cost.
    Anything else is LedgerError, so the gate refuses the call rather than compare a NaN."""
    if not isinstance(value, UsageSummary):
        raise LedgerError("the ledger answered no UsageSummary")
    for count in (value.requests_last_60s, value.daily_tokens, value.daily_unpriced):
        if type(count) is not int or count < 0:
            raise LedgerError("the ledger answered a count that is not a whole number from 0")
    cost = value.daily_cost_usd
    if not isinstance(cost, Decimal) or not cost.is_finite() or cost < 0:
        raise LedgerError("the ledger answered a cost that is not a finite Decimal from 0")
    return value


class UsageLedger(Protocol):
    def append(
        self,
        principal: str,
        model: str,
        tokens_in: int,
        tokens_out: int,
        cost_usd: Decimal | None,
        run_id: str | None,
        recorded_at: datetime.datetime,
    ) -> int | None: ...  # spec 0043: the row's usage_id, when the ledger has one

    def summarize(self, principal: str, now: datetime.datetime) -> UsageSummary: ...


def utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def as_utc(value: Any) -> datetime.datetime:
    if not isinstance(value, datetime.datetime) or value.tzinfo is None:
        raise PolicyError("a time is a datetime with a time zone")
    return value.astimezone(datetime.timezone.utc)


def windows(now: datetime.datetime) -> tuple[datetime.datetime, datetime.datetime]:
    """(start of the 60-second window, exclusive; midnight UTC of `now`, inclusive)."""
    now = as_utc(now)
    return now - RPM_WINDOW, now.replace(hour=0, minute=0, second=0, microsecond=0)


def check_usage(
    principal: Any, model: Any, tokens_in: Any, tokens_out: Any, cost_usd: Any, run_id: Any, recorded_at: Any
) -> tuple[Decimal | None, datetime.datetime]:
    """Refuse a usage row that is not well formed; return its cost, rounded up to the micro-dollar so a cost is
    never under-counted, and its time in UTC."""
    _name(principal, "principal", MAX_PRINCIPAL)
    _name(model, "model", MAX_NAME)
    _count(tokens_in, "tokens_in", MAX_TOKENS)
    _count(tokens_out, "tokens_out", MAX_TOKENS)
    if run_id is not None and (not isinstance(run_id, str) or not RUN_ID.match(run_id)):
        raise PolicyError("run_id is None or a loop run id")
    if cost_usd is not None:
        cost_usd = _money(cost_usd, "cost_usd").quantize(COST_STEP, rounding=ROUND_CEILING)
        if cost_usd > MAX_ROW_COST:
            raise PolicyError(f"cost_usd is at most {MAX_ROW_COST} a row")
    return cost_usd, as_utc(recorded_at)


SQLITE_USAGE_SCHEMA = """
CREATE TABLE IF NOT EXISTS usage_ledger (
  usage_id    INTEGER PRIMARY KEY AUTOINCREMENT,
  principal   TEXT NOT NULL CHECK (length(principal) BETWEEN 1 AND 128),
  run_id      TEXT,
  model       TEXT NOT NULL CHECK (length(model) BETWEEN 1 AND 256),
  tokens_in   INTEGER NOT NULL CHECK (tokens_in >= 0),
  tokens_out  INTEGER NOT NULL CHECK (tokens_out >= 0),
  cost_usd    TEXT,
  recorded_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS usage_ledger_principal_time ON usage_ledger (principal, recorded_at);
CREATE TRIGGER IF NOT EXISTS usage_ledger_append_only_u BEFORE UPDATE ON usage_ledger
  BEGIN SELECT RAISE(ABORT, 'usage_ledger is append-only'); END;
CREATE TRIGGER IF NOT EXISTS usage_ledger_append_only_d BEFORE DELETE ON usage_ledger
  BEGIN SELECT RAISE(ABORT, 'usage_ledger is append-only'); END;
"""


def _iso(value: datetime.datetime) -> str:
    # One fixed-width UTC form, so SQLite's text comparison is time order.
    return value.astimezone(datetime.timezone.utc).isoformat(timespec="microseconds")


class SqliteUsageLedger:
    """The ledger in a SQLite file (or memory), table `usage_ledger`, with the columns of PostgreSQL's
    `loop.usage_ledger`. A cost is kept as its decimal text and summed as a Decimal, so no float rounds it."""

    def __init__(self, path: str = ":memory:") -> None:
        self._lock = threading.Lock()
        self._db = sqlite3.connect(str(path), isolation_level=None, check_same_thread=False)
        self._db.executescript(SQLITE_USAGE_SCHEMA)

    def close(self) -> None:
        self._db.close()

    def __enter__(self) -> SqliteUsageLedger:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def append(
        self,
        principal: str,
        model: str,
        tokens_in: int,
        tokens_out: int,
        cost_usd: Decimal | None,
        run_id: str | None,
        recorded_at: datetime.datetime,
    ) -> int:
        cost, at = check_usage(principal, model, tokens_in, tokens_out, cost_usd, run_id, recorded_at)
        try:
            with self._lock:
                return self._db.execute(
                    "INSERT INTO usage_ledger (principal, run_id, model, tokens_in, tokens_out, cost_usd, recorded_at)"
                    " VALUES (?, ?, ?, ?, ?, ?, ?)",
                    (principal, run_id, model, tokens_in, tokens_out, None if cost is None else str(cost), _iso(at)),
                ).lastrowid
        except sqlite3.Error as exc:
            raise LedgerError(f"the usage ledger refused the row ({exc.__class__.__name__})") from None

    def summarize(self, principal: str, now: datetime.datetime) -> UsageSummary:
        rpm_from, day = windows(now)
        try:
            with self._lock:
                # One statement: one consistent read of every row either window needs.
                rows = self._db.execute(
                    "SELECT recorded_at, tokens_in, tokens_out, cost_usd FROM usage_ledger"
                    " WHERE principal = ? AND recorded_at >= ? AND recorded_at <= ?",
                    (principal, _iso(min(rpm_from, day)), _iso(now)),
                ).fetchall()
        except sqlite3.Error as exc:
            raise LedgerError(f"the usage ledger cannot be read ({exc.__class__.__name__})") from None
        rpm_key, day_key = _iso(rpm_from), _iso(day)
        requests = tokens = unpriced = 0
        cost = Decimal(0)
        for at, t_in, t_out, row_cost in rows:
            if at > rpm_key:
                requests += 1
            if at >= day_key:
                tokens += t_in + t_out
                if row_cost is None:
                    unpriced += 1
                else:
                    try:
                        value = Decimal(row_cost)
                    except (InvalidOperation, TypeError):
                        value = None
                    if value is None or not value.is_finite() or value < 0:
                        raise LedgerError("the usage ledger holds a cost that is not a finite amount from 0")
                    cost += value
        return UsageSummary(requests, tokens, cost, unpriced)


# --- The gate --------------------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class Reservation:
    """An admitted call's in-flight slot: one request and its estimated tokens, held until `PolicyGate.release`."""

    principal: str
    tokens: int
    slot: int
    cost: Decimal = Decimal(0)


@dataclass(frozen=True)
class GateDecision:
    allowed: bool
    reason: str
    snapshot: dict = field(default_factory=dict)
    reservation: Reservation | None = None


def estimate_tokens(*texts: str | None) -> int:
    """A conservative token count for text a provider did not count: a quarter of its characters, at least 1."""
    return max(1, sum(len(t) for t in texts if t) // 4)


def _scan_egress_text_deterministic(texts: Iterable[str | None]) -> tuple[GateDecision, list[str]]:
    """Deterministic regex pre-egress scan. Always runs first and is never bypassed."""
    if isinstance(texts, str):
        items: Iterable[Any] = (texts,)
    elif isinstance(texts, bytes) or not isinstance(texts, Iterable):
        return GateDecision(False, "policy_invalid"), []
    else:
        items = texts
    collected: list[str] = []
    try:
        for item in items:
            if item is None:
                continue
            if not isinstance(item, str):
                return GateDecision(False, "policy_invalid"), []
            for label, pattern in EGRESS_SECRET_PATTERNS:
                if pattern.search(item):
                    return GateDecision(False, "secret_egress_blocked", {"rule": label}), []
            if item.strip():
                collected.append(item)
    except EgressDepthExceededError:
        return GateDecision(False, "secret_egress_blocked", {"rule": "nesting_depth_exceeded"}), []
    return GateDecision(True, ALLOWED), collected


def _admit_egress_text_deterministic(texts: Iterable[str | None]) -> GateDecision:
    decision, _ = _scan_egress_text_deterministic(texts)
    return decision


class _EgressGateDescriptor:
    """Allows both `PolicyGate.admit_egress_text(texts)` (deterministic regex only) and
    `gate.admit_egress_text(texts)` (deterministic regex first, then optional System-1 pre-triage)."""

    def __get__(self, instance: PolicyGate | None, owner: type[PolicyGate]) -> Callable[[Iterable[str | None]], GateDecision]:
        if instance is None:
            return _admit_egress_text_deterministic
        return instance._admit_egress_text_instance


class PolicyGate:
    """Admits a model call or a tool by a `PolicySpec` and the principal's usage in a `UsageLedger`, and records what a
    call used. Fails closed on every error it reads; never raises on a write it loses, and counts it."""

    def __init__(
        self,
        ledger: UsageLedger,
        clock: Callable[[], datetime.datetime] = utc_now,
        *,
        system1_client: System1Client | None = None,
        system1_mode: str = "off",
    ) -> None:
        if not isinstance(system1_mode, str) or system1_mode not in SYSTEM1_POLICY_MODES:
            raise PolicyError(f"system1_mode must be one of {SYSTEM1_POLICY_MODES}")
        self._ledger = ledger
        self._clock = clock
        self._system1_client = system1_client
        self._system1_mode = system1_mode
        self._lock = threading.Lock()  # guards the maps below; each principal's own lock serializes its admissions
        self._principal_locks: dict[str, threading.Lock] = {}
        self._in_flight: dict[str, dict[int, tuple[int, Decimal]]] = {}
        self._slots = 0
        self._gaps_lock = threading.Lock()
        self._gaps = 0

    @property
    def usage_write_gaps(self) -> int:
        with self._gaps_lock:
            return self._gaps

    def health_snapshot(self) -> dict:
        return {"usage_write_gaps": self.usage_write_gaps}

    def now(self) -> datetime.datetime:
        """The gate's clock: the time a usage row it did not write itself is recorded at (spec 0043)."""
        return as_utc(self._clock())

    def _principal_lock(self, principal: str) -> threading.Lock:
        with self._lock:
            return self._principal_locks.setdefault(principal, threading.Lock())

    def in_flight(self, principal: str) -> tuple[int, int]:
        """(requests, estimated tokens) the principal's admitted calls hold now."""
        with self._lock:
            slots = self._in_flight.get(principal, {})
            return len(slots), sum(t for t, _ in slots.values())

    def in_flight_cost(self, principal: str) -> Decimal:
        """The estimated US dollars the principal's admitted calls hold now."""
        with self._lock:
            return sum((c for _, c in self._in_flight.get(principal, {}).values()), Decimal(0))

    def admit_model(
        self,
        policy: PolicySpec,
        model: str,
        estimated_tokens: int = 0,
        now: datetime.datetime | None = None,
        *,
        priced: bool = True,
        reserve: bool = False,
        estimated_cost: Decimal | None = None,
    ) -> GateDecision:
        """Admit one model call. `priced` says whether the model has both prices (spec 0040: a principal with a dollar
        ceiling is refused an unpriced one); with `reserve`, an admitted call holds an in-flight slot, with its
        `estimated_cost`, until `release`."""
        if not isinstance(policy, PolicySpec) or type(estimated_tokens) is not int or estimated_tokens < 0:
            return GateDecision(False, "policy_invalid")
        if estimated_cost is not None and (not isinstance(estimated_cost, Decimal) or not estimated_cost.is_finite()
                                           or estimated_cost < 0):
            return GateDecision(False, "policy_invalid")
        if not isinstance(model, str) or model not in policy.allowed_models:
            return GateDecision(False, "model_not_allowed")
        if policy.rpm_limit <= 0:
            return GateDecision(False, "rpm_denied")
        if policy.daily_tokens_limit <= 0:
            return GateDecision(False, "tokens_denied")
        if policy.max_request_tokens is not None and estimated_tokens > policy.max_request_tokens:
            return GateDecision(
                False,
                "request_tokens_exceeded",
                {"estimated_tokens": estimated_tokens, "max_request_tokens": policy.max_request_tokens},
            )
        if policy.daily_cost_usd_limit is not None and priced is not True:
            return GateDecision(False, "cost_unpriced")
        with self._principal_lock(policy.principal):
            try:
                at = as_utc(self._clock() if now is None else now)
                usage = check_summary(self._ledger.summarize(policy.principal, at))
            except Exception:  # noqa: BLE001 - any failure to read the budget refuses the call
                return GateDecision(False, "budget_probe_error")
            held_requests, held_tokens = self.in_flight(policy.principal)
            held_cost = self.in_flight_cost(policy.principal)
            asked_cost = estimated_cost or Decimal(0)
            snapshot = {
                "requests_last_60s": usage.requests_last_60s,
                "rpm_limit": policy.rpm_limit,
                "daily_tokens": usage.daily_tokens,
                "estimated_tokens": estimated_tokens,
                "max_request_tokens": policy.max_request_tokens,
                "in_flight_requests": held_requests,
                "in_flight_tokens": held_tokens,
                "in_flight_cost_usd": str(held_cost),
                "daily_tokens_limit": policy.daily_tokens_limit,
                "daily_cost_usd": str(usage.daily_cost_usd),
                "daily_unpriced": usage.daily_unpriced,
                "daily_cost_usd_limit": None if policy.daily_cost_usd_limit is None else str(policy.daily_cost_usd_limit),
            }
            tokens = usage.daily_tokens + held_tokens
            if usage.requests_last_60s + held_requests >= policy.rpm_limit:
                return GateDecision(False, "rpm_exceeded", snapshot)
            if tokens >= policy.daily_tokens_limit or tokens + estimated_tokens > policy.daily_tokens_limit:
                return GateDecision(False, "daily_tokens_exceeded", snapshot)
            spent = usage.daily_cost_usd + held_cost
            if policy.daily_cost_usd_limit is not None and (
                spent >= policy.daily_cost_usd_limit or spent + asked_cost > policy.daily_cost_usd_limit
            ):
                return GateDecision(False, "daily_cost_exceeded", snapshot)
            reservation = None
            if reserve:
                with self._lock:
                    self._slots += 1
                    reservation = Reservation(policy.principal, estimated_tokens, self._slots, asked_cost)
                    self._in_flight.setdefault(policy.principal, {})[reservation.slot] = (estimated_tokens, asked_cost)
            return GateDecision(True, ALLOWED, snapshot, reservation)

    def release(self, reservation: Reservation | None) -> None:
        """Let an admitted call's in-flight slot go, once its usage row is written (or it failed). None is a no-op."""
        if reservation is None:
            return
        with self._lock:
            slots = self._in_flight.get(reservation.principal, {})
            slots.pop(reservation.slot, None)
            if not slots:
                self._in_flight.pop(reservation.principal, None)

    def admit_tool(self, policy: PolicySpec, tool: str) -> GateDecision:
        if not isinstance(policy, PolicySpec):
            return GateDecision(False, "policy_invalid")
        if not isinstance(tool, str) or tool not in policy.allowed_tools:
            return GateDecision(False, "tool_not_allowed")
        return GateDecision(True, ALLOWED)

    def _admit_egress_text_instance(self, texts: Iterable[str | None]) -> GateDecision:
        """Pre-egress secret-pattern gate: deterministic regex ALWAYS runs first and is never bypassed.
        When `system1_mode` is `'advisory'` or `'fail_closed'`, runs optional System-1 pre-triage on clean text.
        In `'fail_closed'` mode, a missing/unconfigured client denies admission with `system1_probe_error`."""
        decision, collected = _scan_egress_text_deterministic(texts)
        if not decision.allowed:
            return decision
        if self._system1_mode == "off" or not collected:
            return decision
        sample = "\n".join(collected).replace("\x00", " ")[:_SYSTEM1_MAX_TEXT_LEN]
        if not sample.strip():
            return decision
        if self._system1_client is None:
            if self._system1_mode == "fail_closed":
                return GateDecision(
                    False,
                    "system1_probe_error",
                    {"system1_mode": "fail_closed", "system1_error": "client_unconfigured"},
                )
            return GateDecision(
                True,
                ALLOWED,
                {"system1_advisory": {"status": "error", "error": "client_unconfigured"}},
            )
        try:
            classified = self._system1_client.classify(sample, SYSTEM1_EGRESS_LABELS, multi_label=False)
            if not isinstance(classified, System1Classification):
                raise System1Error("system1 classify returned malformed payload", code="malformed_payload")
        except Exception as exc:  # noqa: BLE001 - fail_closed denies on any probe error; advisory degrades cleanly
            err_code = exc.code if isinstance(exc, System1Error) else exc.__class__.__name__
            if self._system1_mode == "fail_closed":
                return GateDecision(
                    False,
                    "system1_probe_error",
                    {"system1_mode": "fail_closed", "system1_error": err_code},
                )
            return GateDecision(
                True,
                ALLOWED,
                {"system1_advisory": {"status": "error", "error": err_code}},
            )
        blocking_scores = [
            (lbl, sc)
            for lbl, sc in classified.scores.items()
            if lbl in SYSTEM1_EGRESS_BLOCK_LABELS and sc >= SYSTEM1_EGRESS_BLOCK_THRESHOLD
        ]
        if classified.label in SYSTEM1_EGRESS_BLOCK_LABELS and classified.score >= SYSTEM1_EGRESS_BLOCK_THRESHOLD:
            flagged_label, flagged_score = classified.label, classified.score
        elif blocking_scores:
            flagged_label, flagged_score = max(blocking_scores, key=lambda kv: (kv[1], kv[0]))
        else:
            flagged_label, flagged_score = None, 0.0
        if flagged_label is not None:
            if self._system1_mode == "fail_closed":
                return GateDecision(
                    False,
                    "secret_egress_blocked",
                    {
                        "rule": f"system1:{flagged_label}",
                        "system1_mode": "fail_closed",
                        "system1_label": flagged_label,
                        "system1_score": round(flagged_score, 6),
                    },
                )
            return GateDecision(
                True,
                ALLOWED,
                {
                    "system1_advisory": {
                        "status": "flagged",
                        "label": flagged_label,
                        "score": round(flagged_score, 6),
                    }
                },
            )
        if self._system1_mode == "advisory":
            return GateDecision(
                True,
                ALLOWED,
                {
                    "system1_advisory": {
                        "status": "ok",
                        "label": classified.label,
                        "score": round(classified.score, 6),
                    }
                },
            )
        return GateDecision(
            True,
            ALLOWED,
            {
                "system1": {
                    "status": "ok",
                    "label": classified.label,
                    "score": round(classified.score, 6),
                }
            },
        )

    admit_egress_text = _EgressGateDescriptor()

    @staticmethod
    def admit_license(license_id: str | None) -> GateDecision:
        """Strict fail-closed FOSS SPDX license gate (STD-0006). Rejects missing, unknown, proprietary, and
        source-available/open-core licenses (e.g. BUSL-1.1, ELv2, SSPL-1.0, Commons-Clause, FSL-*, PolyForm-*)."""
        if not isinstance(license_id, str):
            return GateDecision(False, "license_not_foss", {"reason": "missing_license"})
        cleaned = license_id.strip()
        if not cleaned or len(cleaned) > MAX_LICENSE_LEN:
            return GateDecision(False, "license_not_foss", {"reason": "missing_license"})
        if any(unicodedata.category(c).startswith("C") for c in cleaned):
            return GateDecision(False, "license_not_foss", {"reason": "invalid_spdx_expression"})
        ok, detail = _evaluate_spdx(cleaned)
        if not ok:
            return GateDecision(False, "license_not_foss", {"reason": detail})
        return GateDecision(True, ALLOWED, {"reason": detail})

    def record_usage(
        self,
        principal: str,
        model: str,
        tokens_in: int,
        tokens_out: int,
        cost_usd: Decimal | None = None,
        run_id: str | None = None,
        now: datetime.datetime | None = None,
    ) -> bool:
        """Append one usage row. False, and one more `usage_write_gaps`, when it could not be written."""
        return self.record_usage_row(principal, model, tokens_in, tokens_out, cost_usd, run_id, now)[0]

    def record_usage_row(
        self,
        principal: str,
        model: str,
        tokens_in: int,
        tokens_out: int,
        cost_usd: Decimal | None = None,
        run_id: str | None = None,
        now: datetime.datetime | None = None,
    ) -> tuple[bool, int | None]:
        """`record_usage`, and the row's usage_id when the ledger answers one (spec 0043), else None."""
        try:
            at = self._clock() if now is None else now
            usage_id = self._ledger.append(principal, model, tokens_in, tokens_out, cost_usd, run_id, at)
        except Exception:  # noqa: BLE001 - a lost write is counted, never raised into a finished step
            with self._gaps_lock:
                self._gaps += 1
            return False, None
        return True, usage_id if type(usage_id) is int else None


# --- SPDX license expression evaluator (STD-0006) -------------------------------------------------------------------


class _SpdxSyntaxError(ValueError):
    """Malformed SPDX license expression."""


def _is_denied_license(token_lower: str) -> bool:
    if token_lower in _NON_FOSS_DENY_EXACT:
        return True
    return any(token_lower.startswith(prefix) for prefix in _NON_FOSS_DENY_PREFIXES)


def _tokenize_spdx(expr: str) -> list[str] | None:
    tokens: list[str] = []
    pos = 0
    length = len(expr)
    while pos < length:
        if expr[pos].isspace():
            pos += 1
            continue
        match = _SPDX_TOKEN.match(expr, pos)
        if match is None:
            return None
        tokens.append(match.group(0))
        pos = match.end()
    return tokens or None


def _evaluate_spdx(expr: str) -> tuple[bool, str]:
    tokens = _tokenize_spdx(expr)
    if not tokens:
        return False, "invalid_spdx_expression"
    idx = 0

    def parse_or(depth: int) -> tuple[bool, str]:
        nonlocal idx
        ok, reason = parse_and(depth)
        while idx < len(tokens) and tokens[idx].lower() == "or":
            idx += 1
            r_ok, r_reason = parse_and(depth)
            if ok or r_ok:
                ok, reason = True, "foss_spdx"
            elif reason != "denied_license":
                reason = r_reason
        return ok, reason

    def parse_and(depth: int) -> tuple[bool, str]:
        nonlocal idx
        ok, reason = parse_primary(depth)
        while idx < len(tokens) and tokens[idx].lower() == "and":
            idx += 1
            r_ok, r_reason = parse_primary(depth)
            if ok and r_ok:
                ok, reason = True, "foss_spdx"
            else:
                fail_reason = "denied_license" if "denied_license" in (reason, r_reason) else (
                    r_reason if ok else reason
                )
                ok, reason = False, fail_reason
        return ok, reason

    def parse_primary(depth: int) -> tuple[bool, str]:
        nonlocal idx
        if depth > 16 or idx >= len(tokens):
            raise _SpdxSyntaxError("unexpected end or excessive nesting")
        tok = tokens[idx]
        if tok == "(":
            idx += 1
            ok, reason = parse_or(depth + 1)
            if idx >= len(tokens) or tokens[idx] != ")":
                raise _SpdxSyntaxError("unclosed parenthesis")
            idx += 1
            return ok, reason
        low = tok.lower()
        if tok == ")" or low in ("and", "or", "with"):
            raise _SpdxSyntaxError("unexpected operator")
        idx += 1
        if idx < len(tokens) and tokens[idx].lower() == "with":
            idx += 1
            if idx >= len(tokens) or tokens[idx] in ("(", ")") or tokens[idx].lower() in ("and", "or", "with"):
                raise _SpdxSyntaxError("missing exception after WITH")
            exc_low = tokens[idx].lower()
            idx += 1
            if _is_denied_license(low) or _is_denied_license(exc_low):
                return False, "denied_license"
            return False, "not_in_foss_allowlist"
        if _is_denied_license(low):
            return False, "denied_license"
        if low in _FOSS_SPDX_LOWER:
            return True, "foss_spdx"
        return False, "not_in_foss_allowlist"

    try:
        ok, reason = parse_or(0)
        if idx != len(tokens):
            return False, "invalid_spdx_expression"
        return ok, reason
    except _SpdxSyntaxError:
        return False, "invalid_spdx_expression"


def iter_egress_texts(value: Any, *, _depth: int = 0) -> Iterator[str]:
    """Yield every text string inside a nested prompt/request payload for pre-egress secret scanning and token
    estimation. Fails closed (`EgressDepthExceededError`) when nesting exceeds MAX_EGRESS_DEPTH so secrets cannot be
    smuggled past the scan in deeply nested containers."""
    if _depth > MAX_EGRESS_DEPTH:
        raise EgressDepthExceededError(f"outbound payload nested deeper than {MAX_EGRESS_DEPTH} levels")
    if value is None:
        return
    if isinstance(value, str):
        yield value
    elif isinstance(value, Mapping):
        for k, v in value.items():
            yield k if isinstance(k, str) else str(k)
            yield from iter_egress_texts(v, _depth=_depth + 1)
    elif isinstance(value, (list, tuple, set, frozenset)):
        for item in value:
            yield from iter_egress_texts(item, _depth=_depth + 1)
    else:
        yield str(value)


# --- The provider wrapper --------------------------------------------------------------------------------------------


class GatedProvider:
    """A `NodeExecutor` that asks the gate before its inner executor runs a model, and records what it used after.

    A refused call raises `PolicyDeniedError` without calling the inner executor; the runner records it as a crash, so
    a judge is BLOCKED. Wrap model executors (workers, judges) only: a request with no model is refused. `cost_of`
    reads a result's reported cost, or None when it reported none; with no `cost_of`, every cost is None.

    Spec 0040: under a dollar cap the wrapper must be able to price both ends: `cost_of` for what a call spent and
    `estimate_cost(request, estimated_tokens)` for what an admitted call holds while in flight (its reservation).
    Without either, or when the estimate is None, the call is `cost_unpriced` (fail closed); and a call whose `cost_of`
    reports nothing under a cap is recorded at its reserved estimate, so no admitted call's spend is missing."""

    def __init__(
        self,
        inner: NodeExecutor,
        gate: PolicyGate,
        policy: PolicySpec,
        run_id: str | None = None,
        cost_of: Callable[[NodeResult], Decimal | None] | None = None,
        estimate_cost: Callable[[NodeRequest, int], Decimal | None] | None = None,
    ) -> None:
        if not isinstance(policy, PolicySpec):
            raise PolicyError("policy is a PolicySpec")
        self._inner = inner
        self._gate = gate
        self._policy = policy
        self._run_id = run_id
        self._cost_of = cost_of
        self._estimate_cost = estimate_cost

    def redaction_values(self) -> tuple[str, ...]:
        return tuple(getattr(self._inner, "redaction_values", lambda: ())() or ())

    def execute(self, request: NodeRequest) -> NodeResult:
        payload = (
            request.description,
            request.criteria,
            request.artifact,
            request.inputs,
            request.feedback,
            request.steer,
        )
        egress = self._gate.admit_egress_text(iter_egress_texts(payload))
        if not egress.allowed:
            raise PolicyDeniedError(egress.reason, egress.snapshot)
        model = request.model or ""
        estimate = estimate_tokens(*iter_egress_texts(payload))
        try:
            cost = None if self._estimate_cost is None else self._estimate_cost(request, estimate)
        except Exception:  # noqa: BLE001 - an estimate that cannot be had is no estimate
            cost = None
        capped = self._policy.daily_cost_usd_limit is not None
        reserved = cost if isinstance(cost, Decimal) else None
        priced = self._cost_of is not None and (not capped or reserved is not None)
        decision = self._gate.admit_model(self._policy, model, estimate, priced=priced, reserve=True,
                                          estimated_cost=reserved)
        if not decision.allowed:
            raise PolicyDeniedError(decision.reason, decision.snapshot)
        try:
            result = self._inner.execute(request)
            if isinstance(result, NodeResult):
                try:
                    cost = None if self._cost_of is None else self._cost_of(result)
                except Exception:  # noqa: BLE001 - an unreadable cost is unreported, never 0
                    cost = None
                if cost is None and capped:
                    cost = reserved  # under a cap, an unreported spend is the reservation, never missing
                self._gate.record_usage(
                    self._policy.principal,
                    model,
                    result.tokens_in,
                    result.tokens_out,
                    cost,
                    self._run_id or request.run_id,
                )
            return result
        finally:
            self._gate.release(decision.reservation)
