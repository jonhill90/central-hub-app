"""Property test for V04 and V05 on random graphs (spec 0016): whatever the validator accepts terminates, and every
cycle it refuses as unbounded is one a run can go round for ever, or one with a step no run can take.

Each graph is a worker, two to four scripts and two terminals, with random routes and random bounds. A run is
explored over every verdict a script may give, tracking how often each bounded edge was taken, exactly as the format
defines max_rounds and on_exhausted. A run that never ends is a cycle in that state graph. V05 is a static check, so
it also refuses an unbounded cycle that the bounds elsewhere make impossible to complete at run time: a step of it
(often an on_exhausted escape) can never be taken. That is dead code that would loop, and refusing it is deliberate.
"""

import random

from conftest import minimal, worker

from loop_engine import validate_graph

VERDICTS = ("PASS", "FAIL", "BLOCKED")


def random_graph(rng: random.Random) -> dict:
    scripts = [f"s{i}" for i in range(rng.randint(2, 4))]
    nodes = [worker("w")] + [{"id": s, "kind": "script", "check": s} for s in scripts]
    nodes += [{"id": "done", "kind": "deliver", "action": "ship"}, {"id": "stop", "kind": "abort", "reason": "stop"}]
    edges = [{"from": "w", "to": scripts[0]}]
    bounded = 0
    for i, s in enumerate(scripts):
        later = [*scripts[i + 1 :], "done", "stop"]
        routes = ["PASS", "OTHERWISE"] if rng.random() < 0.3 else list(VERDICTS)
        for on in routes:
            # Mostly forward; a route back (to the worker or an earlier script, or itself) is usually bounded.
            back = rng.random() < 0.35
            e = {"from": s, "on": on, "to": rng.choice(["w", *scripts[: i + 1]] if back else later)}
            if bounded < 4 and rng.random() < (0.75 if back else 0.15):
                e.update(max_rounds=rng.randint(1, 2), on_exhausted=rng.choice(["w", *scripts, "done", "stop"]))
                bounded += 1
            edges.append(e)
    return minimal(nodes, edges, entry="w")


def explore(data: dict) -> tuple[bool, set[tuple[str, str]]]:
    """Whether some run never ends (a cycle among reachable (node, bounded-edge counts) states), and every unbounded
    step (an edge without max_rounds, or an on_exhausted escape) some run takes, as (from, to)."""
    edges = data["edges"]
    bounded = [i for i, e in enumerate(edges) if "max_rounds" in e]
    kinds = {n["id"]: n["kind"] for n in data["nodes"]}

    steps: set[tuple[str, str]] = set()

    def take(i: int, counts: tuple) -> tuple:
        e = edges[i]
        if i not in bounded:
            steps.add((e["from"], e["to"]))
            return e["to"], counts
        k = bounded.index(i)
        if counts[k] < e["max_rounds"]:
            return e["to"], counts[:k] + (counts[k] + 1,) + counts[k + 1 :]
        steps.add((e["from"], e["on_exhausted"]))
        return e["on_exhausted"], counts

    def moves(state: tuple) -> list:
        node, counts = state
        if kinds[node] in ("deliver", "abort"):
            return []
        out = [i for i, e in enumerate(edges) if e["from"] == node]
        if kinds[node] == "worker":
            return [take(out[0], counts)]
        result = []
        for verdict in VERDICTS:
            route = [i for i in out if edges[i]["on"] == verdict] or [i for i in out if edges[i]["on"] == "OTHERWISE"]
            result.append(take(route[0], counts))
        return result

    start = (data["entry"], (0,) * len(bounded))
    forever = False
    colour = {start: 1}
    stack = [(start, iter(moves(start)))]
    while stack:
        state, nexts = stack[-1]
        for nxt in nexts:
            if colour.get(nxt) == 1:
                forever = True
            if nxt not in colour:
                colour[nxt] = 1
                stack.append((nxt, iter(moves(nxt))))
                break
        else:
            colour[state] = 2
            stack.pop()
    return forever, steps


def test_accepted_graphs_terminate_and_refused_cycles_are_real():
    rng = random.Random(16)
    accepted = forever = dead_code = 0
    for _ in range(3000):
        data = random_graph(rng)
        errors = validate_graph(data)
        runs_for_ever, steps = explore(data)
        if not errors:
            accepted += 1
            assert not runs_for_ever, data
        elif {e.code for e in errors} == {"V05"} and all("unbounded cycle" in e.message for e in errors):
            if runs_for_ever:
                forever += 1
                continue
            # Otherwise each refused cycle must have a step that no run ever takes.
            for e in errors:
                cycle = e.message.split("unbounded cycle ")[1].split(":")[0].split(" (")[0].split(" -> ")
                assert not set(zip(cycle, cycle[1:])) <= steps, (data, e)
            dead_code += 1
    # The sample must hold enough of each kind for the property to mean something.
    assert accepted >= 100 and forever >= 100, (accepted, forever, dead_code)
