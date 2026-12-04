"""The fail-closed pressure gate (spec 0028): may the host take one more run now? Standard library only.

    verdict = check(PressureProbes(load_per_core=..., free_mem_mb=...), PressureLimits())
    verdict.ok, verdict.reasons, verdict.reading

Each probe is a function that measures one thing; a probe left None is off. A probe that raises, returns None, or
returns something that is not a finite number refuses: a reading that cannot be taken is never read as "no
pressure". Every refusal is one fixed reason line naming the probe and its reading, never a path or a host's name.

`linux_probes()` reads Linux's /proc: load per core from /proc/loadavg (the 1-minute load over the CPUs Python
sees), free memory from MemAvailable in /proc/meminfo, and swapping from the cumulative `pswpout` counter in
/proc/vmstat, sampled twice `interval` seconds apart. A counter that goes backwards refuses, as one that cannot be
read does. Swap that is used but not growing is not pressure; pages swapped out now are. On a host with no /proc
(macOS) every probe refuses, so a gate turned on there starts nothing.

The dispatcher (`dispatch.py`) checks the gate under its own slot lock, before a slot is taken, so two requests at
once cannot both pass a check that only one of them may pass. Its in-flight count is the runs running or UNKNOWN in
the store plus those starting on this server.
"""

from __future__ import annotations

import math
import os
import time
from dataclasses import dataclass, field
from typing import Callable

Probe = Callable[[], "float | int | None"]


@dataclass(frozen=True)
class PressureLimits:
    """A run starts only below these: load per core, free memory (MiB, at least), pages swapped out between two
    samples (at most), runs in flight and worktrees (at most, counting the one it would add)."""

    max_load_per_core: float = 3.0
    min_free_mem_mb: float = 512.0
    max_swapouts_delta: int = 0
    max_in_flight: int = 6
    max_worktrees: int = 40


@dataclass(frozen=True)
class PressureProbes:
    load_per_core: Probe | None = None
    free_mem_mb: Probe | None = None
    swapouts_delta: Probe | None = None
    in_flight_runs: Probe | None = None
    worktree_count: Probe | None = None


@dataclass(frozen=True)
class PressureVerdict:
    ok: bool
    reasons: tuple[str, ...] = ()
    reading: dict = field(default_factory=dict)


# (probe, the reading refuses when, the reason's words)
_RULES = (
    ("load_per_core", lambda v, lim: v >= lim.max_load_per_core, lambda lim: f">= {lim.max_load_per_core:g}"),
    ("free_mem_mb", lambda v, lim: v < lim.min_free_mem_mb, lambda lim: f"< {lim.min_free_mem_mb:g}"),
    ("swapouts_delta", lambda v, lim: v > lim.max_swapouts_delta, lambda lim: f"> {lim.max_swapouts_delta}"),
    ("in_flight_runs", lambda v, lim: v >= lim.max_in_flight, lambda lim: f">= {lim.max_in_flight}"),
    ("worktree_count", lambda v, lim: v >= lim.max_worktrees, lambda lim: f">= {lim.max_worktrees}"),
)


def check(probes: PressureProbes, limits: PressureLimits = PressureLimits()) -> PressureVerdict:
    """Run every probe that is on; ok only when each was measured and each is within its limit."""
    reasons: list[str] = []
    reading: dict = {}
    for name, refuses, words in _RULES:
        probe = getattr(probes, name)
        if probe is None:
            continue
        try:
            value = probe()
        except Exception:  # noqa: BLE001 - blindness refuses; the exception's text may name a path
            value = None
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value) or value < 0:
            reading[name] = None
            reasons.append(f"{name} unmeasurable")
            continue
        reading[name] = value
        if refuses(value, limits):
            reasons.append(f"{name} {value:g} {words(limits)}")
    return PressureVerdict(ok=not reasons, reasons=tuple(reasons), reading=reading)


# --- Linux /proc readers ---------------------------------------------------------------------------------------------


def read_load_per_core(path: str = "/proc/loadavg", cpus: int | None = None) -> float:
    with open(path, encoding="ascii") as f:
        load = float(f.read().split()[0])
    cpus = os.cpu_count() if cpus is None else cpus
    if not cpus or cpus < 1:
        raise ValueError("no CPU count")
    return load / cpus


def read_free_mem_mb(path: str = "/proc/meminfo") -> float:
    """MemAvailable, in MiB: what the kernel says can be given to a new process without swapping."""
    with open(path, encoding="ascii") as f:
        for line in f:
            key, _, rest = line.partition(":")
            if key == "MemAvailable":
                number, unit = rest.split()
                if unit != "kB":
                    raise ValueError("MemAvailable is not in kB")
                return int(number) / 1024
    raise ValueError("no MemAvailable")


def read_swapouts(path: str = "/proc/vmstat") -> int:
    """The kernel's count of pages swapped out since boot (`pswpout`)."""
    with open(path, encoding="ascii") as f:
        for line in f:
            key, _, value = line.partition(" ")
            if key == "pswpout":
                return int(value)
    raise ValueError("no pswpout")


def swapouts_delta(
    read: Callable[[], int] = read_swapouts, interval: float = 1.0, sleep: Callable[[float], None] = time.sleep
) -> int:
    """Pages swapped out between two samples `interval` seconds apart. A counter that went backwards (a reset, or a
    reading that cannot be trusted) raises, so the gate refuses."""
    first = read()
    sleep(interval)
    second = read()
    if second < first:
        raise ValueError("the swap-out counter went backwards")
    return second - first


def linux_probes(
    interval: float = 1.0,
    in_flight_runs: Probe | None = None,
    worktree_count: Probe | None = None,
    proc: str = "/proc",
) -> PressureProbes:
    """The /proc probes; the in-flight count is the dispatcher's own when left None, and worktrees are off unless a
    counter is given."""
    return PressureProbes(
        load_per_core=lambda: read_load_per_core(f"{proc}/loadavg"),
        free_mem_mb=lambda: read_free_mem_mb(f"{proc}/meminfo"),
        swapouts_delta=lambda: swapouts_delta(lambda: read_swapouts(f"{proc}/vmstat"), interval),
        in_flight_runs=in_flight_runs,
        worktree_count=worktree_count,
    )
