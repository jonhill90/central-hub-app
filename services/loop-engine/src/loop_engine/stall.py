"""Is a loop moving? N ticks in a row with no artifact is a stall (spec 0028). Pure; standard library only.

    verdict = assess_stall([{"kind": "tick", "artifact": "pr/12"}, {"kind": "tick"}, ...], threshold=3)
    verdict.state, verdict.code, verdict.idle_ticks

An event is a tick, `{"kind": "tick", "artifact": <anything>}` (an artifact is any value but None, "", [] or {}: a
commit, a PR, a receipt), or an escalation of the stall now going on, `{"kind": "escalated"}`. The states, with the
exit codes of the director loop they come from:

    0  moving                     fewer than `threshold` ticks since the last artifact
    1  stalled_unacknowledged     `threshold` or more, and no escalation since the last artifact: escalate now
    3  stalled_already_escalated  the same stall was escalated already: say so, but do not escalate again
    2  unreadable                 an event that is not one of the above; it is treated as a stall, never as moving

So the caller escalates once per stall, on state 1 only, and records an escalation event; an artifact ends the stall
and the next one is escalated afresh.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Iterable

CODES = {"moving": 0, "stalled_unacknowledged": 1, "unreadable": 2, "stalled_already_escalated": 3}


@dataclass(frozen=True)
class StallVerdict:
    state: str
    idle_ticks: int

    @property
    def code(self) -> int:
        return CODES[self.state]

    @property
    def stalled(self) -> bool:
        return self.state != "moving"


def assess_stall(events: Iterable[Any], threshold: int = 3) -> StallVerdict:
    if type(threshold) is not int or threshold < 1:
        raise ValueError("threshold is a positive integer")
    idle, escalated = 0, False
    try:
        for event in events:
            kind = event.get("kind") if isinstance(event, dict) else None
            if kind == "tick":
                if event.get("artifact") not in (None, "", [], {}):
                    idle, escalated = 0, False
                else:
                    idle += 1
            elif kind == "escalated":
                escalated = idle > 0 or escalated
            else:
                return StallVerdict("unreadable", idle)
    except TypeError:  # not iterable
        return StallVerdict("unreadable", 0)
    if idle < threshold:
        return StallVerdict("moving", idle)
    return StallVerdict("stalled_already_escalated" if escalated else "stalled_unacknowledged", idle)
