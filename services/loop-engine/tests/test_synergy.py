"""Spec 0082: zero-collision multi-agent synergy seams (leases, handoff packets, atomic id mint, glossary guard).

Covers, on SQLite and (when PostgreSQL 16 is available) PostgreSQL:
1. Deterministic POSIX path/glob normalization and intersection.
2. Leases: `400 protected_branch_write_refused`, `409 branch_lease_conflict`, `409 path_overlap_conflict` (and its
   `force_reason` override with a `collision_override` event), TTL expiry auto-reclaim, heartbeat, holder and fencing
   checks, downgrade to `read_verify`, release, and monotonic fencing tokens.
3. Handoff packets: `hp-*` creation that atomically downgrades the builder's lease, rollback on a mismatched lease,
   credential refusal, and a deterministic resume payload of at most 4,000 bytes.
4. The id mint: `note_id` in `note_ids.py`'s format, unique across concurrent same-second callers on separate
   connections, rolling to the next second after 99; monotonic per-repo `spec_id` / `decision_id`.
5. The glossary guard: deprecated terms flagged with exact replacements, in sync with `docs/glossary.md`.
6. The HTTP routes end to end through `make_server`, and serve's CLI factory.
"""

from __future__ import annotations

import datetime
import http.client
import json
import threading
from pathlib import Path
from typing import Any

import pytest

from loop_engine import api, glossary
from loop_engine.api import _logged_route
from loop_engine.checkpoint import CheckpointStore
from loop_engine.handoffs import RESUME_MAX_BYTES, resume_payload
from loop_engine.leases import SynergyRefused, globs_overlap, normalize_globs, normalize_path
from loop_engine.synergy import SqliteSynergyStore
from loop_engine.synergy_ids import eastern, eastern_fallback, valid_note_id
from loop_engine.workbench import WorkbenchInvalid, WorkbenchNotFound

REPO_ROOT = Path(__file__).resolve().parents[3]
ADMIN_TOKEN = "synergy-test-token-0123456789abcdef"
SHA_A = "a" * 40
SHA_B = "b" * 40
DIFF = "c" * 64
RECEIPT = "d" * 64


class ManualClock:
    def __init__(self, start: datetime.datetime | None = None) -> None:
        self.now = start or datetime.datetime(2026, 12, 12, 7, 15, 4, 250000, tzinfo=datetime.timezone.utc)

    def __call__(self) -> datetime.datetime:
        return self.now

    def advance(self, seconds: float) -> None:
        self.now += datetime.timedelta(seconds=seconds)


# --- 1. path & glob normalization / intersection ---------------------------------------------------------------------


@pytest.mark.parametrize(
    ("raw", "normalized"),
    [
        ("services/web/src/lib/hub-workspace-doc.ts", "services/web/src/lib/hub-workspace-doc.ts/**"),
        ("services/web/src/lib/**", "services/web/src/lib/**"),
        ("services/web/", "services/web/**"),
        ("./services//web/./src", "services/web/src/**"),
        ("services/**/**/x.py", "services/**/x.py"),
        ("services/*.py", "services/*.py"),
        ("  docs/specs/  ", "docs/specs/**"),
    ],
)
def test_normalize_path(raw: str, normalized: str):
    assert normalize_path(raw) == normalized


@pytest.mark.parametrize("bad", ["", "   ", "/etc/passwd", "../outside", "a/../../b", "a\\b", "a\x00b", "x" * 513, 7, None])
def test_normalize_path_refuses_unsafe_input(bad: Any):
    with pytest.raises(WorkbenchInvalid):
        normalize_path(bad)


def test_normalize_globs_bounds_dedup_and_order():
    assert normalize_globs(["b/**", "a", "b/**"]) == ("a/**", "b/**")
    with pytest.raises(WorkbenchInvalid):
        normalize_globs([])
    with pytest.raises(WorkbenchInvalid):
        normalize_globs([f"p{i}" for i in range(201)])
    assert len(normalize_globs([f"p{i}" for i in range(200)])) == 200
    with pytest.raises(WorkbenchInvalid):
        normalize_path("services/*.py", allow_glob=False)


@pytest.mark.parametrize(
    ("a", "b", "overlap"),
    [
        ("services/web/src/lib/hub-workspace-doc.ts", "services/web/src/lib/**", True),
        ("services/web/**", "services/web/src/components/studio/**", True),
        ("services/web/**", "services/mcp/**", False),
        ("services/web", "services/webhooks", False),
        ("services/*.py", "services/api.py", True),
        ("services/*.py", "services/web/api.py", False),
        ("services/*.py", "services/*.ts", False),
        ("services/**/test_*.py", "services/mcp/tests/test_synergy_tools.py", True),
        ("**/*.md", "docs/specs/0082.md", True),
        ("docs/a?.md", "docs/ab.md", True),
        ("docs/a?.md", "docs/abc.md", False),
        ("**", "anything/at/all", True),
        ("a/b/c.txt", "a/b/c.txt", True),
        ("a/b/c.txt", "a/b/d.txt", False),
    ],
)
def test_globs_overlap_is_deterministic_and_symmetric(a: str, b: str, overlap: bool):
    na, nb = normalize_path(a), normalize_path(b)
    assert globs_overlap(na, nb) is overlap
    assert globs_overlap(nb, na) is overlap


# --- 2. leases (shared SQLite / PostgreSQL contract) -------------------------------------------------------------------


def _code(exc: pytest.ExceptionInfo) -> tuple[int, str]:
    return exc.value.status, exc.value.code


def _exercise_lease_contract(store: Any, clock: ManualClock) -> None:
    repo = "example-org/central-hub-app"
    a = store.acquire_lease({"repo": repo, "branch": "feat/studio", "paths": ["services/web/src/lib/**"],
                             "task_id": "t-studio", "host_label": "mac", "ttl_seconds": 1800}, actor="mcp:builder-a")
    lease_a = a["lease"]
    assert lease_a["lease_id"].startswith("ls-") and len(lease_a["lease_id"]) == 19
    assert lease_a["mode"] == "exclusive_write" and lease_a["paths"] == ["services/web/src/lib/**"]
    assert lease_a["expires_at"] == (clock.now + datetime.timedelta(seconds=1800)).isoformat(timespec="microseconds")
    first_token = lease_a["fencing_token"]

    # Rule 1: protected branches refuse exclusive_write; read_verify is fine.
    for protected in ("main", "master"):
        with pytest.raises(SynergyRefused) as exc:
            store.acquire_lease({"repo": repo, "branch": protected, "paths": ["README.md"]}, actor="mcp:builder-b")
        assert _code(exc) == (400, "protected_branch_write_refused")
    verify = store.acquire_lease({"repo": repo, "branch": "main", "paths": ["**"], "mode": "read_verify"},
                                 actor="mcp:verifier")["lease"]
    assert verify["mode"] == "read_verify"

    # Rule 3: the same (repo, branch) is held.
    with pytest.raises(SynergyRefused) as exc:
        store.acquire_lease({"repo": repo, "branch": "feat/studio", "paths": ["docs/**"]}, actor="mcp:builder-b")
    assert _code(exc) == (409, "branch_lease_conflict")
    body = exc.value.body()
    assert body["lease_id"] == lease_a["lease_id"] and body["holder_actor"] == "mcp:builder-a"
    assert body["task_id"] == "t-studio" and body["expires_at"] == lease_a["expires_at"]

    # Rule 4: an overlapping path on another branch of the same repo.
    with pytest.raises(SynergyRefused) as exc:
        store.acquire_lease({"repo": repo, "branch": "feat/other",
                             "paths": ["services/web/src/lib/hub-workspace-doc.ts"]}, actor="mcp:builder-b")
    assert _code(exc) == (409, "path_overlap_conflict")
    assert exc.value.body()["held_path"] == "services/web/src/lib/**"

    # A read_verify lease and another repo never conflict; disjoint paths on another branch are fine.
    store.acquire_lease({"repo": repo, "branch": "feat/studio", "paths": ["services/web/**"], "mode": "read_verify"},
                        actor="mcp:verifier")
    other_repo = store.acquire_lease({"repo": "example-org/central-hub", "branch": "feat/studio",
                                      "paths": ["services/web/src/lib/**"]}, actor="mcp:builder-b")["lease"]
    disjoint = store.acquire_lease({"repo": repo, "branch": "feat/mcp", "paths": ["services/mcp/**"]},
                                   actor="mcp:builder-b")["lease"]

    # force_reason overrides a path overlap and is recorded.
    forced = store.acquire_lease({"repo": repo, "branch": "feat/hotfix", "paths": ["services/web/src/lib/x.ts"],
                                  "force_reason": "owner approved a one-line hotfix"}, actor="mcp:builder-c")["lease"]
    assert forced["force_reason"] == "owner approved a one-line hotfix"
    events = store.lease_events(forced["lease_id"])
    assert [e["kind"] for e in events] == ["acquired", "collision_override"]
    assert events[1]["detail"]["overridden_lease_id"] == lease_a["lease_id"]
    tokens = [lease_a["fencing_token"], verify["fencing_token"], other_repo["fencing_token"],
              disjoint["fencing_token"], forced["fencing_token"]]
    assert tokens == sorted(tokens) and len(set(tokens)) == len(tokens)

    listed = store.list_leases(repo=repo)
    assert {lease["branch"] for lease in listed["leases"]} == {"feat/studio", "main", "feat/mcp", "feat/hotfix"}
    assert store.list_leases(task_id="t-studio")["count"] == 1

    # Heartbeat by the holder; refusals for another actor and a stale fencing token; no upgrade.
    clock.advance(600)
    beat = store.update_lease(lease_a["lease_id"], {"fencing_token": first_token}, actor="mcp:builder-a")["lease"]
    assert beat["expires_at"] == (clock.now + datetime.timedelta(seconds=1800)).isoformat(timespec="microseconds")
    with pytest.raises(SynergyRefused) as exc:
        store.update_lease(lease_a["lease_id"], {}, actor="mcp:builder-b")
    assert _code(exc) == (403, "lease_holder_mismatch")
    with pytest.raises(SynergyRefused) as exc:
        store.update_lease(lease_a["lease_id"], {"fencing_token": first_token + 999}, actor="mcp:builder-a")
    assert _code(exc) == (409, "stale_fencing_token")
    with pytest.raises(SynergyRefused) as exc:
        store.update_lease(verify["lease_id"], {"mode": "exclusive_write"}, actor="mcp:verifier")
    assert _code(exc) == (400, "lease_upgrade_refused")
    with pytest.raises(WorkbenchInvalid):
        store.update_lease(lease_a["lease_id"], {"ttl_seconds": 299}, actor="mcp:builder-a")

    # TTL expiry auto-reclaims before the conflict check.
    short = store.acquire_lease({"repo": "example-org/demo", "branch": "feat/a", "paths": ["src/**"], "ttl_seconds": 300},
                                actor="mcp:crashed-cli")["lease"]
    with pytest.raises(SynergyRefused):
        store.acquire_lease({"repo": "example-org/demo", "branch": "feat/a", "paths": ["src/**"]}, actor="mcp:next")
    clock.advance(300)
    took = store.acquire_lease({"repo": "example-org/demo", "branch": "feat/a", "paths": ["src/**"]},
                               actor="mcp:next")
    assert took["reclaimed"] >= 1 and took["lease"]["fencing_token"] > short["fencing_token"]
    assert [e["kind"] for e in store.lease_events(short["lease_id"])] == ["acquired", "reclaimed"]
    with pytest.raises(WorkbenchNotFound):
        store.update_lease(short["lease_id"], {}, actor="mcp:crashed-cli")

    # Release, then a fresh lease still gets a larger fencing token.
    gone = store.release_lease(disjoint["lease_id"], actor="mcp:builder-b")
    assert gone == {"released": True, "lease_id": disjoint["lease_id"], "fencing_token": disjoint["fencing_token"]}
    with pytest.raises(WorkbenchNotFound):
        store.release_lease(disjoint["lease_id"], actor="mcp:builder-b")
    again = store.acquire_lease({"repo": repo, "branch": "feat/mcp", "paths": ["services/mcp/**"]},
                                actor="mcp:builder-b")["lease"]
    assert again["fencing_token"] > took["lease"]["fencing_token"]
    with pytest.raises(SynergyRefused) as exc:
        store.release_lease(again["lease_id"], actor="mcp:someone-else")
    assert _code(exc) == (403, "lease_holder_mismatch")
    assert store.release_lease(again["lease_id"], {"force_reason": "holder's session crashed"},
                               actor="mcp:someone-else")["released"] is True

    for bad in (
        {"repo": repo, "branch": "feat/x", "paths": ["a"], "ttl_seconds": 7201},
        {"repo": repo, "branch": "feat/x", "paths": ["../a"]},
        {"repo": repo, "branch": "feat/../x", "paths": ["a"]},
        {"repo": "bad repo", "branch": "feat/x", "paths": ["a"]},
        {"repo": repo, "branch": "feat/x", "paths": ["a"], "mode": "write"},
        {"repo": repo, "branch": "feat/x", "paths": ["a"], "unknown": 1},
        {"repo": repo, "branch": "feat/x", "paths": "a"},
    ):
        with pytest.raises(WorkbenchInvalid):
            store.acquire_lease(bad, actor="mcp:builder-z")


def test_sqlite_lease_contract(tmp_path: Path):
    clock = ManualClock()
    with SqliteSynergyStore(str(tmp_path / "synergy.sqlite"), clock=clock) as store:
        _exercise_lease_contract(store, clock)


def test_pg_lease_contract(pg_db: str):
    from loop_engine.pg_checkpoint import PgSynergyStore

    clock = ManualClock()
    with PgSynergyStore(pg_db, clock=clock) as store:
        _exercise_lease_contract(store, clock)


def test_pg_sql_rewrites_only_synergy_tables():
    from loop_engine.pg_checkpoint import PgSynergyStore

    sql = PgSynergyStore._sql(
        "SELECT lease_id FROM workspace_leases WHERE repo = ? AND lease_id IN "
        "(SELECT lease_id FROM workspace_lease_events) -- workspace_leases_repo_branch_idx")
    assert sql == ("SELECT lease_id FROM loop.workspace_leases WHERE repo = %s AND lease_id IN "
                   "(SELECT lease_id FROM loop.workspace_lease_events) -- workspace_leases_repo_branch_idx")
    assert PgSynergyStore._sql("INSERT INTO minted_ids VALUES (?)") == "INSERT INTO loop.minted_ids VALUES (%s)"


def test_sqlite_concurrent_overlapping_acquires_admit_exactly_one(tmp_path: Path):
    path = str(tmp_path / "race.sqlite")
    SqliteSynergyStore(path).close()
    results: list[str] = []
    barrier = threading.Barrier(12)

    def worker(i: int) -> None:
        with SqliteSynergyStore(path) as store:
            barrier.wait()
            try:
                store.acquire_lease({"repo": "example-org/demo", "branch": f"feat/w{i}", "paths": ["services/web/**"]},
                                    actor=f"mcp:w{i}")
                results.append("ok")
            except SynergyRefused as exc:
                results.append(exc.code)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(12)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert sorted(results) == ["ok"] + ["path_overlap_conflict"] * 11


# --- 3. handoff packets -------------------------------------------------------------------------------------------------


def _packet(**over: Any) -> dict[str, Any]:
    base = {
        "task_id": "t-studio", "task_version": 3, "thread_id": "ct-0123abcd", "to_agent": "reviewer",
        "repo": "example-org/central-hub-app", "branch": "feat/studio", "base_sha": SHA_A, "head_sha": SHA_B,
        "changed_files": ["services/web/src/lib/b.ts", "services/web/src/lib/a.ts"], "diff_sha256": DIFF,
        "check_command": "npm --prefix services/web test", "check_receipt_sha256": RECEIPT, "next_action": "verify",
        "summary_md": "Moved the drawer.\n\n- added tests",
    }
    base.update(over)
    return base


def _exercise_handoff_contract(store: Any, clock: ManualClock) -> None:
    lease = store.acquire_lease({"repo": "example-org/central-hub-app", "branch": "feat/studio",
                                 "paths": ["services/web/src/lib/**"], "task_id": "t-studio"},
                                actor="mcp:builder")["lease"]
    # A mismatched lease rolls the whole packet back.
    with pytest.raises(SynergyRefused) as exc:
        store.create_handoff(_packet(branch="feat/other", lease_id=lease["lease_id"]), actor="mcp:builder")
    assert _code(exc) == (400, "lease_mismatch")
    assert store.list_handoffs(task_id="t-studio")["count"] == 0
    with pytest.raises(SynergyRefused) as exc:
        store.create_handoff(_packet(lease_id=lease["lease_id"]), actor="mcp:intruder")
    assert _code(exc) == (403, "lease_holder_mismatch")

    made = store.create_handoff(_packet(lease_id=lease["lease_id"]), actor="mcp:builder")
    packet = made["handoff"]
    assert packet["handoff_id"].startswith("hp-") and len(packet["handoff_id"]) == 19
    assert packet["changed_files"] == ["services/web/src/lib/a.ts", "services/web/src/lib/b.ts"]
    assert packet["from_actor"] == "mcp:builder" and packet["next_action"] == "verify"
    assert made["lease_transferred"] == "read_verify" and made["lease"]["mode"] == "read_verify"
    assert [e["kind"] for e in store.lease_events(lease["lease_id"])] == ["acquired", "downgraded"]

    # The branch is free for another exclusive writer now (the builder only reads).
    store.acquire_lease({"repo": "example-org/central-hub-app", "branch": "feat/studio",
                         "paths": ["services/web/src/lib/**"]}, actor="mcp:fixer")

    clock.advance(5)
    second = store.create_handoff(_packet(next_action="approve", to_agent="owner", lease_id=None,
                                          check_receipt_sha256=None), actor="mcp:reviewer")["handoff"]
    assert second["lease_id"] is None and second["check_receipt_sha256"] is None
    assert store.get_handoff(packet["handoff_id"]) == packet
    listed = store.list_handoffs(task_id="t-studio")
    assert [h["handoff_id"] for h in listed["handoffs"]] == [second["handoff_id"], packet["handoff_id"]]
    assert "summary_md" not in listed["handoffs"][0] and listed["handoffs"][1]["changed_files_count"] == 2
    assert [h["handoff_id"] for h in store.list_handoffs(to_agent="owner")["handoffs"]] == [second["handoff_id"]]
    with pytest.raises(WorkbenchNotFound):
        store.get_handoff("hp-0000000000000000")

    for bad in (
        _packet(base_sha="abc"),
        _packet(head_sha="G" * 40),
        _packet(diff_sha256="0" * 63),
        _packet(check_receipt_sha256="x" * 64),
        _packet(next_action="deploy"),
        _packet(summary_md="x" * 4001),
        _packet(summary_md="token: ghp_" + "A" * 36),
        _packet(check_command="curl -H 'Authorization: Bearer abcdefghijklmnop' https://example.com"),
        _packet(check_command="two\nlines"),
        _packet(changed_files=["services/*.py"]),
        _packet(changed_files=["../escape"]),
        _packet(task_version=-1),
        _packet(thread_id="thread-1"),
        {k: v for k, v in _packet().items() if k != "head_sha"},
    ):
        with pytest.raises(WorkbenchInvalid):
            store.create_handoff(bad, actor="mcp:builder")


def test_sqlite_handoff_contract(tmp_path: Path):
    clock = ManualClock()
    with SqliteSynergyStore(str(tmp_path / "synergy.sqlite"), clock=clock) as store:
        _exercise_handoff_contract(store, clock)


def test_pg_handoff_contract(pg_db: str):
    from loop_engine.pg_checkpoint import PgSynergyStore

    clock = ManualClock()
    with PgSynergyStore(pg_db, clock=clock) as store:
        _exercise_handoff_contract(store, clock)


def test_resume_payload_is_deterministic_and_within_4000_bytes():
    with SqliteSynergyStore(clock=ManualClock()) as store:
        small = store.create_handoff(_packet(), actor="mcp:builder")["handoff"]
        big = store.create_handoff(_packet(changed_files=[f"services/web/src/file_{i:03d}.ts" for i in range(500)],
                                           summary_md="é" * 4000), actor="mcp:builder")["handoff"]
    small_body = resume_payload(small)
    assert small_body == resume_payload(small)
    assert small_body["resume"]["changed_files_truncated"] is False
    assert small_body["resume"]["summary_md"] == small["summary_md"]
    assert small_body["resume_bytes"] == len(json.dumps(small_body, sort_keys=True)) + 1
    big_body = resume_payload(big)
    assert big_body == resume_payload(big)
    size = len(json.dumps(big_body, sort_keys=True)) + 1
    assert size <= RESUME_MAX_BYTES and big_body["resume_bytes"] == size
    r = big_body["resume"]
    assert r["changed_files_truncated"] is True and r["changed_files_total"] == 500
    assert r["head_sha"] == SHA_B and r["base_sha"] == SHA_A
    assert r["summary_truncated"] is True and r["changed_files"] == []


# --- 4. the id mint ----------------------------------------------------------------------------------------------------


def test_note_id_format_matches_note_ids_py_and_eastern_time():
    clock = ManualClock(datetime.datetime(2026, 12, 12, 7, 15, 4, 999999, tzinfo=datetime.timezone.utc))
    with SqliteSynergyStore(clock=clock) as store:
        store._pick = lambda: 1
        first = store.mint_id({"namespace": "note_id"}, actor="mcp:a")
        second = store.mint_id({}, actor="mcp:b")
    assert first["id"] == "2026121202150401" and second["id"] == "2026121202150402"  # EST is UTC-5 in December
    assert valid_note_id(first["id"]) and first["namespace"] == "note_id" and first["repo_slug"] is None
    assert not valid_note_id("2026121202150400") and not valid_note_id("2026131202150401")


def test_note_id_rolls_to_the_next_second_after_99(tmp_path: Path):
    with SqliteSynergyStore(str(tmp_path / "ids.sqlite"), clock=ManualClock()) as store:
        ids = [store.mint_id({"namespace": "note_id"}, actor="mcp:a")["id"] for _ in range(120)]
    assert len(set(ids)) == 120 and all(valid_note_id(i) for i in ids)
    seconds = sorted({i[:14] for i in ids})
    assert len(seconds) == 2 and sum(1 for i in ids if i[:14] == seconds[0]) == 99


def _parallel_mints(open_store, n: int) -> list[str]:
    barrier = threading.Barrier(n)
    out: list[str] = []
    errors: list[BaseException] = []
    clock = ManualClock()

    def worker(i: int) -> None:
        try:
            with open_store(clock) as store:
                barrier.wait()
                out.append(store.mint_id({"namespace": "note_id", "task_id": f"t-{i}"}, actor=f"mcp:client-{i}")["id"])
        except BaseException as exc:  # noqa: BLE001
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(n)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert not errors
    return out


def test_sqlite_same_second_parallel_note_id_mints_are_unique(tmp_path: Path):
    path = str(tmp_path / "ids.sqlite")
    SqliteSynergyStore(path).close()
    ids = _parallel_mints(lambda clock: SqliteSynergyStore(path, clock=clock), 40)
    assert len(ids) == 40 and len(set(ids)) == 40
    assert len({i[:14] for i in ids}) == 1  # one frozen second, forty counters


def test_pg_same_second_parallel_note_id_mints_are_unique(pg_db: str):
    from loop_engine.pg_checkpoint import PgSynergyStore

    PgSynergyStore(pg_db).close()
    ids = _parallel_mints(lambda clock: PgSynergyStore(pg_db, clock=clock), 16)
    assert len(ids) == 16 and len(set(ids)) == 16


def _exercise_sequences(store: Any) -> None:
    first = store.mint_id({"namespace": "spec_id", "repo_slug": "central-hub-app", "after": 81}, actor="mcp:a")
    assert first["id"] == "0082" and first["repo_slug"] == "central-hub-app"
    assert store.mint_id({"namespace": "spec_id", "repo_slug": "central-hub-app"}, actor="mcp:b")["id"] == "0083"
    assert store.mint_id({"namespace": "spec_id", "repo_slug": "central-hub-app", "after": 10},
                         actor="mcp:b")["id"] == "0084"
    assert store.mint_id({"namespace": "decision_id", "repo_slug": "central-hub", "after": 67},
                         actor="mcp:c")["id"] == "0068"
    assert store.mint_id({"namespace": "spec_id", "repo_slug": "central-hub"}, actor="mcp:c")["id"] == "0001"
    for bad in ({"namespace": "spec_id"}, {"namespace": "spec_id", "repo_slug": "bad slug"},
                {"namespace": "spec_id", "repo_slug": "x", "after": -1}, {"namespace": "ticket"},
                {"namespace": "note_id", "repo_slug": "x"}, {"namespace": "note_id", "extra": 1}):
        with pytest.raises(WorkbenchInvalid):
            store.mint_id(bad, actor="mcp:a")


def test_sqlite_spec_and_decision_sequences_are_monotonic_per_repo():
    with SqliteSynergyStore(clock=ManualClock()) as store:
        _exercise_sequences(store)


def test_pg_spec_and_decision_sequences_are_monotonic_per_repo(pg_db: str):
    from loop_engine.pg_checkpoint import PgSynergyStore

    with PgSynergyStore(pg_db, clock=ManualClock()) as store:
        _exercise_sequences(store)


def test_eastern_fallback_matches_zoneinfo_across_dst_edges():
    zoneinfo = pytest.importorskip("zoneinfo")
    try:
        et = zoneinfo.ZoneInfo("America/New_York")
    except zoneinfo.ZoneInfoNotFoundError:  # pragma: no cover
        pytest.skip("no time zone database on this host")
    t = datetime.datetime(2026, 1, 1, tzinfo=datetime.timezone.utc)
    edges = [datetime.datetime(2026, 3, 8, 6, 59, 59, tzinfo=datetime.timezone.utc),
             datetime.datetime(2026, 3, 8, 7, 0, 0, tzinfo=datetime.timezone.utc),
             datetime.datetime(2026, 11, 1, 5, 59, 59, tzinfo=datetime.timezone.utc),
             datetime.datetime(2026, 11, 1, 6, 0, 0, tzinfo=datetime.timezone.utc)]
    samples = [t + datetime.timedelta(hours=h) for h in range(0, 24 * 366, 7)] + edges
    for s in samples:
        assert eastern_fallback(s) == s.astimezone(et).replace(tzinfo=None), s
        assert eastern(s) == s.astimezone(et).replace(tzinfo=None)


# --- 5. the glossary guard ---------------------------------------------------------------------------------------------


def test_glossary_pairs_stay_in_sync_with_docs_glossary_md():
    text = (REPO_ROOT / "docs" / "glossary.md").read_text(encoding="utf-8")
    assert glossary.parse_glossary_markdown(text) == glossary.GLOSSARY_PAIRS


def test_glossary_lint_flags_deprecated_terms_with_exact_replacements():
    found = glossary.lint("Our Workflows keep a confidence score.\nThe dungeon master casts a spell on the pipeline.")
    assert found["ok"] is False and found["count"] == 5 and found["blocking"] is False
    assert [(f["deprecated"], f["use_instead"], f["line"]) for f in found["findings"]] == [
        ("workflow", "loop graph", 1),
        ("confidence score", "trust grade", 1),
        ("dungeon master", "coordinator", 2),
        ("spell", "command", 2),
        ("pipeline", "loop graph", 2),
    ]
    assert found["findings"][0]["match"] == "Workflows" and found["findings"][0]["column"] == 5
    clean = glossary.lint("Manage the spelling of the loop graph; a run writes a receipt. Log out.")
    assert clean == {"ok": True, "mode": "advisory", "blocking": False, "count": 0, "findings": [], "truncated": False}
    strict = glossary.lint("a new quest", mode="strict")
    assert strict["blocking"] is True and strict["findings"][0]["use_instead"] == "task"
    assert glossary.lint("the paper\u2019s loops")["findings"][0]["use_instead"] == "operational loop"
    with pytest.raises(ValueError):
        glossary.lint("x", mode="loud")
    with pytest.raises(ValueError):
        glossary.lint("x" * (glossary.TEXT_MAX + 1))
    cat = glossary.catalog()
    assert cat["count"] == len(glossary.GLOSSARY_PAIRS) + len(glossary.PLAIN_ENGINEERING_BLOCKLIST)
    assert {"deprecated": "workflow", "use_instead": "loop graph", "source": "docs/glossary.md"} in cat["terms"]


# --- 6. HTTP routes end to end -----------------------------------------------------------------------------------------


class HttpClient:
    def __init__(self, port: int, token: str | None = ADMIN_TOKEN) -> None:
        self.port, self.token = port, token

    def __call__(self, method: str, path: str, body: Any = None, *, headers: dict[str, str] | None = None,
                 raw: bytes | None = None) -> tuple[int, dict[str, Any], dict[str, str]]:
        con = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        hdrs = {"Authorization": f"Bearer {self.token}"} if self.token else {}
        hdrs.update(headers or {})
        payload = raw if raw is not None else (None if body is None else json.dumps(body).encode("utf-8"))
        if payload is not None:
            hdrs.setdefault("Content-Type", "application/json")
        con.request(method, path, body=payload, headers=hdrs)
        resp = con.getresponse()
        data = resp.read()
        out = resp.status, (json.loads(data) if data else {}), dict(resp.getheaders())
        con.close()
        return out


@pytest.fixture
def start_server():
    servers: list[Any] = []

    def _start(**kwargs: Any) -> HttpClient:
        server = api.make_server(CheckpointStore, "127.0.0.1", 0, ADMIN_TOKEN, quiet=True, **kwargs)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        servers.append(server)
        return HttpClient(server.server_address[1])

    yield _start
    for srv in servers:
        srv.shutdown()
        srv.server_close()


def test_workbench_synergy_routes_end_to_end(tmp_path: Path, start_server):
    db = str(tmp_path / "serve.sqlite")
    call = start_server(synergy_factory=lambda: SqliteSynergyStore(db))
    builder = {"X-Central-Hub-Actor": "mcp:builder"}
    other = {"X-Central-Hub-Actor": "mcp:other"}

    status, body, headers = call("POST", "/workbench/leases", {
        "repo": "example-org/central-hub-app", "branch": "feat/studio", "paths": ["services/web/src/lib/**"],
        "task_id": "t-studio", "host_label": "mac"}, headers=builder)
    assert status == 201 and body["lease"]["holder_actor"] == "mcp:builder"
    lease_id = body["lease"]["lease_id"]
    assert headers["Location"] == f"/workbench/leases/{lease_id}"

    status, body, _ = call("POST", "/workbench/leases", {"repo": "example-org/central-hub-app", "branch": "feat/studio",
                                                         "paths": ["docs/**"]}, headers=other)
    assert status == 409 and body["code"] == "branch_lease_conflict" and body["holder_actor"] == "mcp:builder"
    assert body["task_id"] == "t-studio" and body["lease_id"] == lease_id and body["expires_at"]
    status, body, _ = call("POST", "/workbench/leases", {"repo": "example-org/central-hub-app", "branch": "feat/b",
                                                         "paths": ["services/web/src/lib/hub-workspace-doc.ts"]},
                           headers=other)
    assert status == 409 and body["code"] == "path_overlap_conflict"
    status, body, _ = call("POST", "/workbench/leases", {"repo": "example-org/central-hub-app", "branch": "main",
                                                         "paths": ["README.md"]}, headers=other)
    assert status == 400 and body["code"] == "protected_branch_write_refused"
    status, body, _ = call("POST", "/workbench/leases", {"repo": "x", "branch": "feat/x", "paths": []}, headers=other)
    assert status == 400 and "paths" in body["error"]

    status, body, _ = call("GET", "/workbench/leases?repo=example-org/central-hub-app&limit=5")
    assert status == 200 and body["count"] == 1 and body["leases"][0]["lease_id"] == lease_id
    assert call("GET", "/workbench/leases?bogus=1")[0] == 400
    assert call("GET", "/workbench/leases?limit=999")[0] == 400

    status, body, _ = call("PATCH", f"/workbench/leases/{lease_id}", {"ttl_seconds": 3600}, headers=builder)
    assert status == 200 and body["lease"]["ttl_seconds"] == 3600
    status, body, _ = call("PATCH", f"/workbench/leases/{lease_id}", {}, headers=other)
    assert status == 403 and body["code"] == "lease_holder_mismatch"
    assert call("PATCH", "/workbench/leases/not-a-lease", {}, headers=builder)[0] == 400

    status, body, headers = call("POST", "/workbench/handoffs", _packet(lease_id=lease_id), headers=builder)
    assert status == 201 and body["lease_transferred"] == "read_verify"
    handoff_id = body["handoff"]["handoff_id"]
    assert headers["Location"] == f"/workbench/handoffs/{handoff_id}"
    status, body, headers = call("GET", f"/workbench/handoffs/{handoff_id}")
    assert status == 200 and body["resume"]["head_sha"] == SHA_B and int(headers["Content-Length"]) <= RESUME_MAX_BYTES
    assert body["resume_bytes"] == int(headers["Content-Length"])
    status, body, _ = call("GET", "/workbench/handoffs?task_id=t-studio&to_agent=reviewer")
    assert status == 200 and body["count"] == 1
    assert call("GET", "/workbench/handoffs/hp-ffffffffffffffff")[0] == 404
    assert call("POST", "/workbench/handoffs", _packet(summary_md="sk-" + "a" * 40), headers=builder)[0] == 400

    status, body, _ = call("DELETE", f"/workbench/leases/{lease_id}", headers=builder)
    assert status == 200 and body["released"] is True
    assert call("DELETE", f"/workbench/leases/{lease_id}", headers=builder)[0] == 404

    status, body, _ = call("POST", "/workbench/ids/mint", {"namespace": "note_id"}, headers=builder)
    assert status == 201 and valid_note_id(body["id"]) and body["actor"] == "mcp:builder"
    status, body, _ = call("POST", "/workbench/ids/mint", {"namespace": "spec_id", "repo_slug": "central-hub-app",
                                                           "after": 81}, headers=builder)
    assert status == 201 and body["id"] == "0082"

    status, body, _ = call("GET", "/workbench/glossary")
    assert status == 200 and body["count"] >= 15
    status, body, _ = call("POST", "/workbench/glossary/lint", {"text": "a workflow quest"})
    assert status == 200 and [f["use_instead"] for f in body["findings"]] == ["loop graph", "task"]
    assert call("POST", "/workbench/glossary/lint", {"text": "x", "mode": "loud"})[0] == 400
    assert call("POST", "/workbench/glossary/lint", {"txt": "x"})[0] == 400

    assert call("PUT", "/workbench/leases", {})[0] == 405
    assert call("GET", "/workbench/ids/mint")[0] == 405
    assert call("GET", "/workbench/ids")[0] == 404
    assert call("GET", "/workbench/glossary/lint/extra")[0] == 404
    assert call("GET", "/workbench/glossary?x=1")[0] == 400
    assert call("POST", "/workbench/leases", {}, headers={"X-Central-Hub-Actor": "bad actor!"})[0] == 400
    assert HttpClient(call.port, token=None)("GET", "/workbench/leases")[0] == 401


def test_synergy_off_answers_503_but_glossary_still_works(start_server):
    call = start_server()
    status, body, _ = call("GET", "/workbench/leases")
    assert status == 503 and "synergy store" in body["error"]
    assert call("POST", "/workbench/ids/mint", {})[0] == 503
    assert call("GET", "/workbench/handoffs/hp-0123456789abcdef")[0] == 503
    assert call("GET", "/workbench/glossary")[0] == 200


def test_logged_routes_hide_ids():
    assert _logged_route("/workbench/leases/ls-0123456789abcdef") == "/workbench/leases/*"
    assert _logged_route("/workbench/handoffs/hp-0123456789abcdef?x=1") == "/workbench/handoffs/*"
    assert _logged_route("/workbench/ids/mint") == "/workbench/ids/mint"
    assert _logged_route("/workbench/glossary/lint") == "/workbench/glossary/lint"


def test_cli_synergy_factory_sqlite(tmp_path: Path):
    import argparse

    from loop_engine.cli import _synergy_factory

    factory = _synergy_factory(argparse.Namespace(pg_dsn_env=None, db=str(tmp_path / "cli.sqlite")))
    with factory() as store:
        assert isinstance(store, SqliteSynergyStore)
        assert store.mint_id({}, actor="api")["namespace"] == "note_id"
