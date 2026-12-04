"""May an UNKNOWN run's slot be freed? Only on positive evidence that its process is gone (spec 0028).

    decision = assess(ReclaimRecord("run-1", "codex", pid=4242, recorded_at=t), linux_reclaim_probes())
    decision.action  # "free" or "keep"
    decision.reason  # rebooted, pid_gone, comm_mismatch, pid_reused, alive, no_pid, unknown_harness, probe_error

A run is UNKNOWN when its end was not observed. Its slot is freed when one of these is seen, in this order:

    rebooted       the host booted after the run was recorded, so its process cannot be running
    pid_gone       no process has the recorded pid
    comm_mismatch  the pid's process name is not the one the run's harness runs as
    pid_reused     the pid's process started more than REUSE_SLACK seconds after the run was recorded

Anything else keeps the slot. A probe that raises or answers something other than its type (None, say) is
"probe_error", and blindness is not evidence: the slot is kept.
The process name expected is looked up by the run's harness (`HARNESS_COMM`): a live `codex` run is never read as a
reused pid because its process is not named `claude`. A harness not in the table keeps its slot.

Pure: the probes are injected; `linux_reclaim_probes()` reads /proc. It decides only; marking the run FAILED is
the caller's.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Callable, Mapping

REUSE_SLACK = 10.0
# The process name (/proc/<pid>/comm, at most 15 characters) each harness's turn runs as.
HARNESS_COMM: Mapping[str, str] = {"claude": "claude", "codex": "codex"}


@dataclass(frozen=True)
class ReclaimRecord:
    run_id: str
    harness: str | None
    pid: int | None
    recorded_at: float  # seconds since the epoch


@dataclass(frozen=True)
class ReclaimProbes:
    boot_time: Callable[[], float]
    pid_running: Callable[[int], bool]
    pid_comm: Callable[[int], str]
    pid_start_time: Callable[[int], float]


@dataclass(frozen=True)
class ReclaimDecision:
    action: str  # "free" or "keep"
    reason: str


def assess(
    record: ReclaimRecord,
    probes: ReclaimProbes,
    harness_comm: Mapping[str, str] = HARNESS_COMM,
    reuse_slack: float = REUSE_SLACK,
) -> ReclaimDecision:
    try:
        if probes.boot_time() > record.recorded_at:
            return ReclaimDecision("free", "rebooted")
        if not isinstance(record.pid, int) or isinstance(record.pid, bool) or record.pid <= 0:
            return ReclaimDecision("keep", "no_pid")
        expected = harness_comm.get(record.harness or "")
        if expected is None:
            return ReclaimDecision("keep", "unknown_harness")
        running = probes.pid_running(record.pid)
        if not isinstance(running, bool):  # an answer that is not yes or no is not evidence
            return ReclaimDecision("keep", "probe_error")
        if not running:
            return ReclaimDecision("free", "pid_gone")
        if probes.pid_comm(record.pid).strip() != expected[:15]:
            return ReclaimDecision("free", "comm_mismatch")
        if probes.pid_start_time(record.pid) > record.recorded_at + reuse_slack:
            return ReclaimDecision("free", "pid_reused")
    except Exception:  # noqa: BLE001 - blindness is not evidence
        return ReclaimDecision("keep", "probe_error")
    return ReclaimDecision("keep", "alive")


# --- Linux /proc probes ----------------------------------------------------------------------------------------------


def _boot_time(proc: str) -> float:
    with open(f"{proc}/stat", encoding="ascii") as f:
        for line in f:
            if line.startswith("btime "):
                return float(line.split()[1])
    raise ValueError("no btime")


def _pid_running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True  # it exists; it is another user's
    return True


def _pid_comm(proc: str, pid: int) -> str:
    with open(f"{proc}/{pid}/comm", encoding="utf-8", errors="replace") as f:
        return f.read()


def _pid_start_time(proc: str, pid: int) -> float:
    with open(f"{proc}/{pid}/stat", encoding="utf-8", errors="replace") as f:
        text = f.read()
    # The name in parentheses may hold spaces; the fields after its last ')' start at field 3, so starttime (22) is
    # the 20th of them, in clock ticks since boot.
    ticks = int(text[text.rindex(")") + 2 :].split()[19])
    return _boot_time(proc) + ticks / os.sysconf("SC_CLK_TCK")


def linux_reclaim_probes(proc: str = "/proc") -> ReclaimProbes:
    return ReclaimProbes(
        boot_time=lambda: _boot_time(proc),
        pid_running=_pid_running,
        pid_comm=lambda pid: _pid_comm(proc, pid),
        pid_start_time=lambda pid: _pid_start_time(proc, pid),
    )
