"""Spec 0032: the deny-all policy, delegation narrowing, disclosed truncation, the usage ledger on SQLite and on a real
PostgreSQL 16 server (conftest's `pg_db`), the fail-closed gate, `usage_write_gaps`, and the gated provider."""

import datetime
import random
import sqlite3
import threading
from decimal import Decimal

import pytest
from conftest import SERVICE, starter
from fakes import Fake, artifact

from loop_engine.checkpoint import CheckpointStore
from loop_engine.providers import NodeRequest, NodeResult
from loop_engine.runner import Executors, run_graph
from loop_engine.policy_gate import (
    DENY_REASONS,
    DelegationError,
    GatedProvider,
    LedgerError,
    PolicyDeniedError,
    PolicyError,
    PolicyGate,
    PolicySpec,
    SqliteUsageLedger,
    TruncatedText,
    UsageSummary,
    narrow_policy,
    truncate_disclosed,
)

UTC = datetime.timezone.utc
NOON = datetime.datetime(2026, 12, 4, 12, 0, 0, tzinfo=UTC)


def at(base, **delta):
    return base + datetime.timedelta(**delta)


def uncapped(**overrides) -> PolicySpec:
    """open_policy with no dollar cap: a GatedProvider that cannot price a call is refused under one (spec 0040)."""
    return open_policy(daily_cost_usd_limit=None, **overrides)


def open_policy(**overrides) -> PolicySpec:
    values = dict(
        principal="builder",
        allowed_models=frozenset({"m1", "m2"}),
        allowed_tools=frozenset({"git", "pytest"}),
        rpm_limit=3,
        daily_tokens_limit=1000,
        daily_cost_usd_limit=Decimal("1.00"),
        max_delegation_depth=2,
    )
    values.update(overrides)
    return PolicySpec(**values)


# --- Deny-all defaults and validation ----------------------------------------------------------------------------------


def test_a_default_policy_allows_no_model_no_tool_and_no_call():
    policy = PolicySpec(principal="agent-1")
    assert (policy.allowed_models, policy.allowed_tools) == (frozenset(), frozenset())
    assert (policy.rpm_limit, policy.daily_tokens_limit, policy.max_delegation_depth) == (0, 0, 0)
    assert policy.daily_cost_usd_limit is None
    gate = PolicyGate(SqliteUsageLedger())
    assert gate.admit_model(policy, "m1", now=NOON).reason == "model_not_allowed"
    assert gate.admit_tool(policy, "git") == gate.admit_tool(policy, "git")
    assert not gate.admit_tool(policy, "git").allowed and gate.admit_tool(policy, "git").reason == "tool_not_allowed"
    # Allowed models but zero limits still refuse, each with its own reason.
    assert gate.admit_model(PolicySpec("a", allowed_models={"m1"}), "m1", now=NOON).reason == "rpm_denied"
    assert gate.admit_model(PolicySpec("a", allowed_models={"m1"}, rpm_limit=5), "m1", now=NOON).reason == (
        "tokens_denied"
    )
    with pytest.raises(DelegationError) as caught:
        narrow_policy(policy, policy)
    assert caught.value.reason == "delegation_depth_exceeded"


@pytest.mark.parametrize(
    "bad",
    [
        {"principal": ""},
        {"principal": " padded "},
        {"principal": "x" * 129},
        {"principal": 7},
        {"principal": "line\nbreak"},
        {"allowed_models": frozenset({"*"})},
        {"allowed_models": frozenset({"gpt-*"})},
        {"allowed_tools": frozenset({"*"})},
        {"allowed_models": "m1"},
        {"allowed_models": frozenset({""})},
        {"allowed_tools": frozenset({3})},
        {"rpm_limit": -1},
        {"rpm_limit": True},
        {"rpm_limit": 1.5},
        {"daily_tokens_limit": -5},
        {"max_delegation_depth": -1},
        {"daily_cost_usd_limit": Decimal("NaN")},
        {"daily_cost_usd_limit": Decimal("Infinity")},
        {"daily_cost_usd_limit": Decimal("-0.01")},
        {"daily_cost_usd_limit": 1.0},
        {"daily_cost_usd_limit": 1},
    ],
)
def test_a_policy_refuses_negative_limits_empty_principals_nan_and_wildcards(bad):
    values = {"principal": "agent-1", **bad}
    with pytest.raises(PolicyError):
        PolicySpec(**values)


def test_a_policy_is_immutable_and_its_sets_are_frozen():
    policy = PolicySpec("agent-1", allowed_models=["m1", "m1"], allowed_tools={"git"})
    assert policy.allowed_models == frozenset({"m1"}) and isinstance(policy.allowed_tools, frozenset)
    with pytest.raises(AttributeError):
        policy.rpm_limit = 10  # type: ignore[misc]


# --- Delegation narrowing ---------------------------------------------------------------------------------------------


def test_narrowing_takes_the_intersection_the_smaller_limit_and_one_level_less():
    parent = open_policy()
    child = PolicySpec(
        "sub-agent",
        allowed_models={"m2", "m3"},
        allowed_tools={"pytest", "curl"},
        rpm_limit=10,
        daily_tokens_limit=500,
        daily_cost_usd_limit=Decimal("5"),
        max_delegation_depth=9,
    )
    narrowed = narrow_policy(parent, child)
    assert narrowed == PolicySpec(
        "sub-agent",
        allowed_models={"m2"},
        allowed_tools={"pytest"},
        rpm_limit=3,
        daily_tokens_limit=500,
        daily_cost_usd_limit=Decimal("1.00"),
        max_delegation_depth=1,
    )


@pytest.mark.parametrize(
    "parent_cost, child_cost, expected",
    [
        (None, None, None),
        (None, Decimal("2"), Decimal("2")),
        (Decimal("3"), None, Decimal("3")),
        (Decimal("3"), Decimal("2"), Decimal("2")),
        (Decimal("0"), Decimal("2"), Decimal("0")),
    ],
)
def test_narrowing_a_cost_cap_keeps_the_tighter_of_the_two(parent_cost, child_cost, expected):
    parent = open_policy(daily_cost_usd_limit=parent_cost)
    child = open_policy(principal="child", daily_cost_usd_limit=child_cost)
    assert narrow_policy(parent, child).daily_cost_usd_limit == expected


def test_delegation_depth_counts_down_to_zero_and_then_refuses():
    policy = open_policy(max_delegation_depth=2)
    child = narrow_policy(policy, open_policy(principal="c1", max_delegation_depth=99))
    grandchild = narrow_policy(child, open_policy(principal="c2", max_delegation_depth=99))
    assert (child.max_delegation_depth, grandchild.max_delegation_depth) == (1, 0)
    with pytest.raises(DelegationError, match="delegation_depth_exceeded"):
        narrow_policy(grandchild, open_policy(principal="c3", max_delegation_depth=99))


def _random_policy(rng: random.Random, name: str) -> PolicySpec:
    pool = ["m1", "m2", "m3", "m4"]
    tools = ["git", "pytest", "curl"]
    cost = rng.choice([None, Decimal(rng.randint(0, 500)) / 100])
    return PolicySpec(
        name,
        allowed_models=frozenset(rng.sample(pool, rng.randint(0, 4))),
        allowed_tools=frozenset(rng.sample(tools, rng.randint(0, 3))),
        rpm_limit=rng.randint(0, 100),
        daily_tokens_limit=rng.randint(0, 10_000),
        daily_cost_usd_limit=cost,
        max_delegation_depth=rng.randint(0, 4),
    )


def test_a_child_can_never_widen_any_field_of_its_parent():
    """2,000 random parent and child pairs: every narrowed field is a subset of, or no larger than, the parent's."""
    rng = random.Random(32)
    for _ in range(2000):
        parent, child = _random_policy(rng, "p"), _random_policy(rng, "c")
        if parent.max_delegation_depth == 0:
            with pytest.raises(DelegationError):
                narrow_policy(parent, child)
            continue
        n = narrow_policy(parent, child)
        assert n.allowed_models <= parent.allowed_models and n.allowed_models <= child.allowed_models
        assert n.allowed_tools <= parent.allowed_tools and n.allowed_tools <= child.allowed_tools
        assert n.rpm_limit <= parent.rpm_limit and n.rpm_limit <= child.rpm_limit
        assert n.daily_tokens_limit <= parent.daily_tokens_limit and n.daily_tokens_limit <= child.daily_tokens_limit
        assert n.max_delegation_depth < parent.max_delegation_depth
        assert n.max_delegation_depth <= child.max_delegation_depth
        if parent.daily_cost_usd_limit is not None:
            assert n.daily_cost_usd_limit is not None and n.daily_cost_usd_limit <= parent.daily_cost_usd_limit
        if child.daily_cost_usd_limit is not None:
            assert n.daily_cost_usd_limit is not None and n.daily_cost_usd_limit <= child.daily_cost_usd_limit


# --- Disclosed truncation ---------------------------------------------------------------------------------------------


def test_text_that_fits_is_kept_whole_and_says_so():
    assert truncate_disclosed("hello", 5) == TruncatedText("hello", False, 5, 5)
    assert truncate_disclosed("hello", 99) == TruncatedText("hello", False, 5, 5)
    assert truncate_disclosed("", 0) == TruncatedText("", False, 0, 0)


def test_text_that_is_cut_says_so_with_exact_counts():
    assert truncate_disclosed("hello world", 5) == TruncatedText("hello", True, 11, 5)
    assert truncate_disclosed("héllo wörld ✓", 7) == TruncatedText("héllo w", True, 13, 7)
    assert truncate_disclosed("abc", 0) == TruncatedText("", True, 3, 0)


@pytest.mark.parametrize("bad", [-1, -100, 1.5, True, "5", None])
def test_truncation_refuses_a_negative_or_non_integer_limit(bad):
    with pytest.raises(PolicyError):
        truncate_disclosed("abc", bad)


def test_truncation_refuses_text_that_is_not_a_string():
    with pytest.raises(PolicyError):
        truncate_disclosed(b"abc", 2)  # type: ignore[arg-type]


# --- The usage ledger, on SQLite and on PostgreSQL 16 -----------------------------------------------------------------


@pytest.fixture(params=["sqlite", "postgres"])
def ledger(request):
    if request.param == "sqlite":
        with SqliteUsageLedger() as store:
            yield store
    else:
        from loop_engine.pg_checkpoint import PgUsageLedger

        with PgUsageLedger(request.getfixturevalue("pg_db")) as store:
            yield store


def add(ledger, when, tokens_in=10, tokens_out=5, cost=None, principal="builder", model="m1", run_id=None):
    ledger.append(principal, model, tokens_in, tokens_out, cost, run_id, when)


def test_the_rpm_window_is_the_60_seconds_up_to_now(ledger):
    add(ledger, at(NOON, seconds=-60))  # exactly 60 s ago: out
    add(ledger, at(NOON, seconds=-59, microseconds=-999_999))  # in
    add(ledger, at(NOON, seconds=-1))  # in
    add(ledger, NOON)  # in
    add(ledger, at(NOON, seconds=1))  # after now: out of both windows
    add(ledger, at(NOON, seconds=-10), principal="someone-else")  # another principal: out
    summary = ledger.summarize("builder", NOON)
    assert summary.requests_last_60s == 3
    assert summary.daily_tokens == 4 * 15  # the row 60 s ago is still today
    assert ledger.summarize("nobody", NOON) == UsageSummary(0, 0, Decimal(0), 0)


def test_the_daily_budget_resets_at_midnight_utc(ledger):
    midnight = datetime.datetime(2026, 12, 5, 0, 0, 0, tzinfo=UTC)
    now = at(midnight, seconds=30)
    add(ledger, at(midnight, microseconds=-1), tokens_in=700, tokens_out=0, cost=Decimal("0.70"))  # yesterday
    add(ledger, midnight, tokens_in=20, tokens_out=1, cost=Decimal("0.02"))  # today, exactly midnight
    # 05:00:10 at +05:00 is 00:00:10 UTC: today in UTC, whatever the clock's zone.
    add(ledger, datetime.datetime(2026, 12, 5, 5, 0, 10, tzinfo=datetime.timezone(datetime.timedelta(hours=5))))
    summary = ledger.summarize("builder", now)
    assert summary.requests_last_60s == 3  # yesterday's last row is 30 s old: in the minute, not in today
    assert (summary.daily_tokens, summary.daily_cost_usd, summary.daily_unpriced) == (36, Decimal("0.02"), 1)
    # A non-UTC `now` reads the same UTC day.
    assert ledger.summarize("builder", now.astimezone(datetime.timezone(datetime.timedelta(hours=-8)))) == summary


def test_an_unreported_cost_is_null_not_zero_and_sums_without_error(ledger):
    add(ledger, at(NOON, hours=-2))
    add(ledger, at(NOON, hours=-1))
    only_null = ledger.summarize("builder", NOON)
    assert (only_null.daily_cost_usd, only_null.daily_unpriced) == (Decimal(0), 2)
    add(ledger, at(NOON, minutes=-5), cost=Decimal("0.123456"))
    add(ledger, at(NOON, minutes=-4), cost=Decimal("0"))  # a reported zero is a zero, and priced
    add(ledger, at(NOON, minutes=-3), cost=Decimal("0.0000004"))  # rounds up to a micro-dollar, never down to 0
    summary = ledger.summarize("builder", NOON)
    assert (summary.daily_cost_usd, summary.daily_unpriced) == (Decimal("0.123457"), 2)


@pytest.mark.parametrize(
    "bad",
    [
        {"tokens_in": -1},
        {"tokens_out": True},
        {"tokens_in": 2**31},
        {"cost": 0.5},
        {"cost": Decimal("NaN")},
        {"cost": Decimal("-1")},
        {"cost": Decimal("10000")},
        {"when": datetime.datetime(2026, 12, 4, 12, 0)},  # no time zone
        {"run_id": "bad id"},
        {"model": ""},
        {"principal": ""},
    ],
)
def test_the_ledger_refuses_a_bad_row_and_writes_nothing(ledger, bad):
    values = {"when": NOON, **bad}
    with pytest.raises((PolicyError, LedgerError)):
        add(ledger, **values)
    assert ledger.summarize("builder", NOON).requests_last_60s == 0


def test_the_sqlite_ledger_is_append_only():
    with SqliteUsageLedger() as ledger:
        add(ledger, NOON, run_id="run-1")
        for sql in ("UPDATE usage_ledger SET tokens_in = 0", "DELETE FROM usage_ledger"):
            with pytest.raises(sqlite3.IntegrityError, match="append-only"):
                ledger._db.execute(sql)
        assert ledger.summarize("builder", NOON).daily_tokens == 15


def test_a_sqlite_ledger_file_keeps_its_rows_across_opens(tmp_path):
    path = tmp_path / "usage.sqlite"
    with SqliteUsageLedger(path) as ledger:
        add(ledger, NOON, cost=Decimal("0.5"))
    with SqliteUsageLedger(path) as ledger:
        add(ledger, NOON, cost=Decimal("0.25"))
        assert ledger.summarize("builder", NOON) == UsageSummary(2, 30, Decimal("0.75"), 0)


# --- The gate ---------------------------------------------------------------------------------------------------------


class SpyLedger:
    def __init__(self, summary=None, fail_read=False, fail_write=False):
        self.summary = summary or UsageSummary(0, 0, Decimal(0), 0)
        self.fail_read, self.fail_write = fail_read, fail_write
        self.reads, self.rows = 0, []

    def summarize(self, principal, now):
        self.reads += 1
        if self.fail_read:
            raise ConnectionError("the database went away")
        return self.summary

    def append(self, *row):
        if self.fail_write:
            raise ConnectionError("the database went away")
        self.rows.append(row)


def test_a_policy_refusal_never_reads_the_ledger():
    spy = SpyLedger()
    gate = PolicyGate(spy, clock=lambda: NOON)
    assert gate.admit_model(open_policy(), "m9").reason == "model_not_allowed"
    assert gate.admit_model(open_policy(rpm_limit=0), "m1").reason == "rpm_denied"
    assert gate.admit_model(open_policy(daily_tokens_limit=0), "m1").reason == "tokens_denied"
    assert gate.admit_model("not a policy", "m1").reason == "policy_invalid"  # type: ignore[arg-type]
    assert gate.admit_model(open_policy(), "m1", estimated_tokens=-1).reason == "policy_invalid"
    assert gate.admit_model(open_policy(), None).reason == "model_not_allowed"  # type: ignore[arg-type]
    assert spy.reads == 0


def test_the_gate_admits_within_budget_and_refuses_each_exceeded_limit():
    with SqliteUsageLedger() as store:
        gate = PolicyGate(store, clock=lambda: NOON)
        policy = open_policy(rpm_limit=2, daily_tokens_limit=100, daily_cost_usd_limit=Decimal("0.50"))
        first = gate.admit_model(policy, "m1")
        assert first.allowed and first.reason == "allowed" and first.snapshot["requests_last_60s"] == 0
        assert gate.record_usage("builder", "m1", 10, 5, now=at(NOON, seconds=-30))
        assert gate.record_usage("builder", "m1", 10, 5, now=at(NOON, seconds=-20))
        assert gate.admit_model(policy, "m1").reason == "rpm_exceeded"
        assert gate.admit_model(policy, "m1", now=at(NOON, seconds=31)).allowed  # one row has left the minute
        # Tokens: 30 used of 100; an estimate that would pass the limit is refused, one that fits is not.
        later = at(NOON, minutes=5)
        assert gate.admit_model(policy, "m1", estimated_tokens=70, now=later).allowed
        refused = gate.admit_model(policy, "m1", estimated_tokens=71, now=later)
        assert refused.reason == "daily_tokens_exceeded" and refused.snapshot["daily_tokens"] == 30
        gate.record_usage("builder", "m1", 70, 0, now=at(NOON, minutes=6))
        assert gate.admit_model(policy, "m1", now=at(NOON, minutes=10)).reason == "daily_tokens_exceeded"
        # Tomorrow (UTC) the tokens are spent no more.
        assert gate.admit_model(policy, "m1", now=at(NOON, hours=12)).allowed


def test_reported_costs_enforce_the_daily_cost_cap_and_unreported_ones_are_disclosed():
    with SqliteUsageLedger() as store:
        gate = PolicyGate(store, clock=lambda: NOON)
        policy = open_policy(rpm_limit=100, daily_tokens_limit=10**6, daily_cost_usd_limit=Decimal("1.00"))
        for minute, cost in ((1, None), (2, Decimal("0.60")), (3, None)):
            gate.record_usage("builder", "m1", 1, 1, cost_usd=cost, now=at(NOON, minutes=-minute))
        ok = gate.admit_model(policy, "m1")
        assert ok.allowed and (ok.snapshot["daily_cost_usd"], ok.snapshot["daily_unpriced"]) == ("0.600000", 2)
        gate.record_usage("builder", "m1", 1, 1, cost_usd=Decimal("0.40"), now=at(NOON, seconds=-1))
        over = gate.admit_model(policy, "m1")
        assert (over.allowed, over.reason, over.snapshot["daily_cost_usd"]) == (False, "daily_cost_exceeded", "1.000000")
        # No cost cap: the same spend is admitted; a cap of 0 refuses even an unspent principal.
        assert gate.admit_model(open_policy(rpm_limit=100, daily_tokens_limit=10**6, daily_cost_usd_limit=None),
                                "m1").allowed
        zero = open_policy(principal="fresh", rpm_limit=100, daily_tokens_limit=10**6, daily_cost_usd_limit=Decimal(0))
        assert gate.admit_model(zero, "m1").reason == "daily_cost_exceeded"


@pytest.mark.parametrize(
    "ledger_kind",
    ["raises", "returns_garbage", "naive_now", "clock_raises"],
)
def test_any_error_reading_the_budget_refuses_the_call(ledger_kind):
    clock = lambda: NOON  # noqa: E731
    spy = SpyLedger(fail_read=ledger_kind == "raises")
    if ledger_kind == "returns_garbage":
        spy.summary = {"requests_last_60s": 0}
    if ledger_kind == "clock_raises":
        def clock():
            raise OSError("no clock")
    gate = PolicyGate(spy, clock=clock)
    now = datetime.datetime(2026, 12, 4, 12, 0) if ledger_kind == "naive_now" else None
    decision = gate.admit_model(open_policy(), "m1", now=now)
    assert (decision.allowed, decision.reason, decision.snapshot) == (False, "budget_probe_error", {})


@pytest.mark.parametrize(
    "summary",
    [
        UsageSummary(0, 0, Decimal("NaN"), 0),
        UsageSummary(0, 0, Decimal("Infinity"), 0),
        UsageSummary(0, 0, Decimal("-1"), 0),
        UsageSummary(0, 0, 0.5, 0),  # type: ignore[arg-type]
        UsageSummary(-1, 0, Decimal(0), 0),
        UsageSummary(True, 0, Decimal(0), 0),  # type: ignore[arg-type]
        UsageSummary(0, 1.5, Decimal(0), 0),  # type: ignore[arg-type]
        UsageSummary(0, 0, Decimal(0), None),  # type: ignore[arg-type]
    ],
)
@pytest.mark.parametrize("cap", [None, Decimal("1")])
def test_a_malformed_usage_summary_refuses_the_call_with_or_without_a_cost_cap(summary, cap):
    gate = PolicyGate(SpyLedger(summary=summary), clock=lambda: NOON)
    decision = gate.admit_model(open_policy(daily_cost_usd_limit=cap), "m1")
    assert (decision.allowed, decision.reason, decision.snapshot) == (False, "budget_probe_error", {})


@pytest.mark.parametrize("stored", ["NaN", "-0.5", "Infinity", "abc"])
def test_a_sqlite_ledger_holding_a_cost_that_is_not_an_amount_refuses_the_call(stored):
    with SqliteUsageLedger() as store:
        store._db.execute(
            "INSERT INTO usage_ledger (principal, model, tokens_in, tokens_out, cost_usd, recorded_at)"
            " VALUES ('builder', 'm1', 1, 1, ?, ?)",
            (stored, NOON.isoformat(timespec="microseconds")),
        )
        with pytest.raises(LedgerError):
            store.summarize("builder", NOON)
        assert PolicyGate(store, clock=lambda: NOON).admit_model(open_policy(), "m1").reason == "budget_probe_error"


def test_a_lost_usage_write_is_counted_never_raised():
    spy = SpyLedger(fail_write=True)
    gate = PolicyGate(spy, clock=lambda: NOON)
    assert gate.health_snapshot() == {"usage_write_gaps": 0}
    assert gate.record_usage("builder", "m1", 10, 5) is False
    assert gate.usage_write_gaps == 1
    # A row the ledger refuses as malformed is a lost write too.
    with SqliteUsageLedger() as store:
        real = PolicyGate(store, clock=lambda: NOON)
        assert real.record_usage("builder", "m1", -1, 5) is False
        assert real.record_usage("builder", "m1", 1, 5, cost_usd=0.5) is False  # type: ignore[arg-type]
        assert real.record_usage("builder", "m1", 1, 5) is True
        assert real.health_snapshot() == {"usage_write_gaps": 2}

    threads = [threading.Thread(target=lambda: [gate.record_usage("b", "m1", 1, 1) for _ in range(50)])
               for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    assert gate.health_snapshot() == {"usage_write_gaps": 1 + 8 * 50}


def test_admit_tool_is_deny_all_unless_named():
    gate = PolicyGate(SpyLedger())
    policy = open_policy()
    assert gate.admit_tool(policy, "git").allowed
    for tool in ("curl", "*", "", None, "GIT"):
        decision = gate.admit_tool(policy, tool)  # type: ignore[arg-type]
        assert (decision.allowed, decision.reason) == (False, "tool_not_allowed")
    assert gate.admit_tool("nope", "git").reason == "policy_invalid"  # type: ignore[arg-type]


def test_every_refusal_reason_is_declared():
    assert set(DENY_REASONS) >= {
        "model_not_allowed", "rpm_denied", "tokens_denied", "budget_probe_error", "rpm_exceeded",
        "daily_tokens_exceeded", "daily_cost_exceeded", "tool_not_allowed", "policy_invalid",
    }


def test_the_gate_on_postgres_16_admits_and_refuses_by_the_ledger(pg_db):
    from loop_engine.pg_checkpoint import PgUsageLedger

    with PgUsageLedger(pg_db) as store:
        gate = PolicyGate(store, clock=lambda: NOON)
        policy = open_policy(rpm_limit=2, daily_tokens_limit=10**6, daily_cost_usd_limit=Decimal("0.10"))
        assert gate.record_usage("builder", "m1", 5, 5, cost_usd=Decimal("0.05"), run_id="run-1",
                                 now=at(NOON, seconds=-5))
        assert gate.admit_model(policy, "m1").allowed
        assert gate.record_usage("builder", "m1", 5, 5, cost_usd=None, now=at(NOON, seconds=-4))
        assert gate.admit_model(policy, "m1").reason == "rpm_exceeded"
        assert gate.record_usage("builder", "m1", 5, 5, cost_usd=Decimal("0.05"), now=at(NOON, minutes=-5))
        assert gate.admit_model(policy, "m1", now=at(NOON, minutes=2)).reason == "daily_cost_exceeded"
    # The ledger's connection gone: the next read refuses the call, the next write is counted.
    store_closed = PgUsageLedger(pg_db)
    gate = PolicyGate(store_closed, clock=lambda: NOON)
    store_closed.close()
    assert gate.admit_model(policy, "m1").reason == "budget_probe_error"
    assert gate.record_usage("builder", "m1", 1, 1) is False and gate.usage_write_gaps == 1


# --- The gated provider -----------------------------------------------------------------------------------------------


def request(model="m1", kind="worker", node="build"):
    return NodeRequest(run_id="run-7", node_id=node, kind=kind, round_num=1, model=model)


class Inner:
    def __init__(self, result=None):
        self.calls = 0
        self.result = result or NodeResult("ok", None, {"summary": "done"}, 120, 45)

    def execute(self, req):
        self.calls += 1
        return self.result

    def redaction_values(self):
        return ("the-key",)


def test_a_denied_call_never_reaches_the_inner_provider():
    with SqliteUsageLedger() as store:
        gate, inner = PolicyGate(store, clock=lambda: NOON), Inner()
        provider = GatedProvider(inner, gate, uncapped())
        for model in ("m9", None, ""):
            with pytest.raises(PolicyDeniedError) as caught:
                provider.execute(request(model=model))
            assert caught.value.reason == "model_not_allowed"
        with pytest.raises(PolicyDeniedError, match="rpm_denied"):
            GatedProvider(inner, gate, open_policy(rpm_limit=0)).execute(request())
        with pytest.raises(PolicyDeniedError, match="budget_probe_error"):
            GatedProvider(inner, PolicyGate(SpyLedger(fail_read=True)), uncapped()).execute(request())
        assert inner.calls == 0
        assert store.summarize("builder", NOON).requests_last_60s == 0
        assert provider.redaction_values() == ("the-key",)


def test_an_allowed_call_records_its_real_tokens_and_a_null_or_reported_cost():
    with SqliteUsageLedger() as store:
        gate, inner = PolicyGate(store, clock=lambda: NOON), Inner()
        result = GatedProvider(inner, gate, uncapped()).execute(request())
        assert (result.tokens_in, result.tokens_out, inner.calls) == (120, 45, 1)
        rows = store._db.execute("SELECT principal, run_id, model, tokens_in, tokens_out, cost_usd FROM usage_ledger")
        assert rows.fetchall() == [("builder", "run-7", "m1", 120, 45, None)]
        priced = GatedProvider(inner, gate, uncapped(), run_id="run-8", cost_of=lambda r: Decimal("0.0123"))
        priced.execute(request(model="m2"))
        broken = GatedProvider(inner, gate, uncapped(), cost_of=lambda r: 1 / 0)
        broken.execute(request())
        rows = store._db.execute("SELECT run_id, model, cost_usd FROM usage_ledger ORDER BY usage_id").fetchall()
        assert rows[1:] == [("run-8", "m2", "0.012300"), ("run-7", "m1", None)]
        assert gate.usage_write_gaps == 0


def test_under_a_dollar_cap_the_wrapper_must_price_both_ends_and_reserves_its_estimate():
    # Spec 0040 (Codex review): with no cost_of or no estimate_cost under a cap, the call is cost_unpriced, never let
    # through; with both, each in-flight call holds its estimated dollars, so two at once cannot pass the cap together.
    with SqliteUsageLedger() as store:
        gate, inner = PolicyGate(store, clock=lambda: NOON), Inner()
        for wrapper in (GatedProvider(inner, gate, open_policy(rpm_limit=100)),
                        GatedProvider(inner, gate, open_policy(rpm_limit=100), cost_of=lambda r: Decimal("0.01")),
                        GatedProvider(inner, gate, open_policy(rpm_limit=100), cost_of=lambda r: Decimal("0.01"),
                                      estimate_cost=lambda req, tokens: None)):
            with pytest.raises(PolicyDeniedError, match="cost_unpriced"):
                wrapper.execute(request())
        assert inner.calls == 0
        held = []

        class Holds(Inner):
            def execute(self, req):
                held.append(gate.in_flight_cost("builder"))
                return super().execute(req)

        priced = GatedProvider(Holds(), gate, open_policy(rpm_limit=100), cost_of=lambda r: Decimal("0.01"),
                               estimate_cost=lambda req, tokens: Decimal("0.25"))
        priced.execute(request())
        assert held == [Decimal("0.25")] and gate.in_flight_cost("builder") == Decimal(0)
        # A cost_of that reports nothing under the cap is recorded at the reservation, never left out of the ledger.
        silent = GatedProvider(inner, gate, open_policy(rpm_limit=100), cost_of=lambda r: None,
                               estimate_cost=lambda req, tokens: Decimal("0.05"))
        silent.execute(request())
        costs = [r[0] for r in store._db.execute("SELECT cost_usd FROM usage_ledger ORDER BY usage_id")]
        assert costs == ["0.010000", "0.050000"]
        first = gate.admit_model(open_policy(rpm_limit=100), "m1", reserve=True, estimated_cost=Decimal("0.8"))
        with pytest.raises(PolicyDeniedError, match="daily_cost_exceeded"):
            priced.execute(request())  # 0.06 spent + 0.8 held + 0.25 asked > 1.00
        gate.release(first.reservation)


def test_a_lost_write_after_a_finished_call_returns_the_result_and_counts_the_gap():
    gate, inner = PolicyGate(SpyLedger(fail_write=True), clock=lambda: NOON), Inner()
    result = GatedProvider(inner, gate, uncapped()).execute(request())
    assert result is inner.result and inner.calls == 1
    assert gate.health_snapshot() == {"usage_write_gaps": 1}


def test_in_a_run_a_judge_the_policy_refuses_is_blocked_and_never_called():
    """pr-review-loop with the code-review judge's model left out of the policy: that judge is BLOCKED (fail closed),
    its executor never sees the request, and the builder's and other judges' real tokens are in the ledger."""
    data = starter("pr-review-loop")
    policy = open_policy(allowed_models={"builder", "judge-acceptance", "judge-security"}, rpm_limit=100,
                         daily_tokens_limit=10**6, daily_cost_usd_limit=None)
    worker, judge, script = Fake(), Fake(), Fake()
    with SqliteUsageLedger() as ledger, CheckpointStore() as store:
        gate = PolicyGate(ledger)
        executors = Executors(GatedProvider(worker, gate, policy), GatedProvider(judge, gate, policy), script)
        receipt = run_graph(data, store, executors, artifact(), run_id="gated-1")
        assert judge.calls["code_review"] == 0 and judge.calls["acceptance"] == 1
        blocked = [s for s in store.steps("gated-1") if s.node_id == "code_review"]
        assert [(s.status, s.verdict) for s in blocked] == [("crash", "BLOCKED")]
        assert blocked[0].output == {"error": "the judge raised PolicyDeniedError"}
        assert receipt["status"] == "PAUSED_ASK"  # BLOCKED routes to the person, never to delivery
        models = ledger._db.execute("SELECT model, tokens_in, tokens_out FROM usage_ledger ORDER BY usage_id")
        assert sorted(models.fetchall()) == [("builder", 100, 50), ("judge-acceptance", 10, 5)]
        assert gate.usage_write_gaps == 0


# --- loop.usage_ledger on PostgreSQL 16: append-only, and migrated in over an older schema ---------------------------

BEFORE_0032 = SERVICE / "tests" / "loop_schema_before_0032.sql"
ENV = "LOOP_ENGINE_TEST_DSN"


def pg(dsn, sql, *params):
    import psycopg

    with psycopg.connect(dsn, autocommit=True) as con:
        cur = con.execute(sql, params)
        return cur.fetchall() if cur.description else None


def test_loop_usage_ledger_is_append_only_on_postgres_16(pg_db):
    import psycopg

    from loop_engine.pg_checkpoint import PgUsageLedger

    with PgUsageLedger(pg_db) as store:
        add(store, NOON, cost=Decimal("0.5"), run_id="run-1")
    for sql in ("UPDATE loop.usage_ledger SET tokens_in = 0", "DELETE FROM loop.usage_ledger",
                "TRUNCATE loop.usage_ledger"):
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(pg_db, sql)
    for sql in ("INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out, cost_usd)"
                " VALUES ('b', 'm1', 1, 1, -0.01)",
                "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out) VALUES ('b', 'm1', -1, 1)",
                "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out, run_id)"
                " VALUES ('b', 'm1', 1, 1, 'bad id')",
                "INSERT INTO loop.usage_ledger (usage_id, principal, model, tokens_in, tokens_out)"
                " VALUES (99, 'b', 'm1', 1, 1)"):
        with pytest.raises(psycopg.Error):
            pg(pg_db, sql)
    # A row written without a time gets the server's, and NULL cost stays NULL.
    pg(pg_db, "INSERT INTO loop.usage_ledger (principal, model, tokens_in, tokens_out) VALUES ('b', 'm1', 1, 1)")
    assert pg(pg_db, "SELECT cost_usd, recorded_at IS NOT NULL FROM loop.usage_ledger WHERE principal = 'b'") == [
        (None, True)
    ]
    assert pg(pg_db, "SELECT tokens_in, cost_usd FROM loop.usage_ledger WHERE principal = 'builder'") == [
        (10, Decimal("0.500000"))
    ]


def test_migrate_three_times_over_a_pre_0032_schema_keeps_every_row_and_adds_the_ledger(pg_server, monkeypatch):
    import psycopg

    from loop_engine.cli import main
    from loop_engine.pg_checkpoint import PgCheckpointStore, PgUsageLedger

    name = pg_server.fresh_db(schema=False)
    old, new = pg_server.dsn(name), None
    try:
        with psycopg.connect(old, autocommit=True) as con:
            con.execute(BEFORE_0032.read_text(encoding="utf-8"))
        assert pg(old, "SELECT to_regclass('loop.usage_ledger')") == [(None,)]
        with PgCheckpointStore(old) as store:
            store.create_run("old-run", "g/v1", "a" * 64, {"k": 1}, ("a.py",))
            store.record_step("old-run", 0, "w", 1, "ok", None, {}, "b" * 64, 3, 2)
            store.enqueue_steer("old-run", "kept")
        counts = ("SELECT (SELECT count(*) FROM loop.runs), (SELECT count(*) FROM loop.steps),"
                  " (SELECT count(*) FROM loop.events), (SELECT count(*) FROM loop.steer_inbox)")
        before = pg(old, counts)
        monkeypatch.setenv(ENV, old)
        for attempt in range(3):
            assert main(["migrate", "--pg-dsn-env", ENV]) == 0
            if attempt == 0:
                with PgUsageLedger(old) as store:
                    add(store, NOON, cost=Decimal("0.25"), run_id="old-run")
        assert pg(old, counts) == before
        assert pg(old, "SELECT count(*), sum(cost_usd) FROM loop.usage_ledger") == [(1, Decimal("0.250000"))]
        # The upgraded database has the same tables, columns, indexes and triggers as a new one.
        new_name = pg_server.fresh_db()
        new = pg_server.dsn(new_name)
        shape = (
            "SELECT table_name, string_agg(column_name || ':' || data_type, ',' ORDER BY ordinal_position)"
            " FROM information_schema.columns WHERE table_schema = 'loop' GROUP BY 1 ORDER BY 1"
        )
        assert pg(old, shape) == pg(new, shape)
        for sql in (
            "SELECT indexname FROM pg_indexes WHERE schemaname = 'loop' ORDER BY 1",
            "SELECT tgname FROM pg_trigger WHERE NOT tgisinternal AND tgrelid::regclass::text LIKE 'loop.%%'"
            " ORDER BY 1",
        ):
            assert pg(old, sql) == pg(new, sql)
        with pytest.raises(psycopg.Error, match="append-only"):
            pg(old, "DELETE FROM loop.usage_ledger")
    finally:
        pg_server.drop_db(name)
        if new is not None:
            pg_server.drop_db(new_name)
