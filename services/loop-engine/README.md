# loop-engine

Declarative graphs for the agents' work loops, and a static validator that checks a graph before any agent starts ([spec 0016](../../docs/specs/0016-loop-engine-graph-schema-and-validator.md)). This is slice 1: it validates and runs nothing. It spends no model tokens, opens no network connection and touches no host.

Python 3.11 or later, standard library only; the dev group adds pytest and jsonschema for the tests.

## Run it

```
cd services/loop-engine
uv run pytest
uv run loop-engine validate --validate-only graphs/*.json        # or: PYTHONPATH=src python3 -m loop_engine validate ...
uv run loop-engine validate --json graphs/pr-review-loop.json
```

`validate` exits 0 when every file is valid, 1 when any is not, and 2 on a usage error. Each problem is printed as its code, a JSON pointer into the file, and the node and edge it concerns:

```
graphs/broken.json: invalid, 1 problem(s)
  V05 /edges/3 [node tests] [edge 3]: tests -> build: unbounded cycle build -> tests -> build: every cycle needs an edge with max_rounds, and an on_exhausted that does not lead back around it
```

The full steps, as CI runs them, are in [the runbook](../../docs/runbooks/run-and-test-loop-engine.md).

## The graph format

One JSON file per graph, checked against [`schemas/graph.schema.json`](schemas/graph.schema.json). Unknown fields are refused everywhere. Ids are lower-case `snake_case`, unique across nodes and panels.

| Top-level field | Required | Meaning |
|---|---|---|
| `format` | yes | `loop-engine-graph/v1` |
| `graph` | yes | Name and version, `<name>/v<n>`, for example `pr-review-loop/v1` |
| `description` | no | One or two sentences |
| `trigger` | no | `{"schedule": "<five-field cron>"}`; without it the graph is started by a caller |
| `entry` | yes | The node or panel the run starts at |
| `connections` | when any node has a runner | `{"<name>": {"adapter": "openai-compatible" \| "claude-code" \| "codex" \| "gemini", "description": "..."}}`. A name only: the endpoint and credential are bound by the runner at run time |
| `nodes` | yes | 1 to 256 nodes, below |
| `panels` | no | Parallel judge panels, below |
| `edges` | yes | Routes, below |

| Node `kind` | Its own fields | Routes on |
|---|---|---|
| `worker` | `runner` | one edge, no `on` |
| `judge` | `runner`, `criteria` (an id such as `acceptance`) | `PASS`, `FAIL`, `BLOCKED`, `ESCALATE` |
| `script` | `check` (the id of a deterministic check the runner binds) | `PASS`, `FAIL`, `BLOCKED` |
| `diamond` | `condition`: `{"any": [facts]}` or `{"all": [facts]}`, facts from `touches.hosts`, `touches.secrets`, `touches.ci`, `touches.migrations`, `touches.foss_register` | `YES`, `NO` |
| `ask` | `question`, `deadline_days` (1 to 30) | `YES`, `NO` |
| `deliver` | `action` (an id) | nothing: it ends the run |
| `abort` | `reason` (an id) | nothing: it ends the run |

Every node also takes `id`, `kind` and an optional `description`. A `runner` is `{"connection": "<declared name>", "model": "<alias>"}`; the alias is what the connection resolves (for OmniRoute, a model or combo name), so swapping a model never changes the graph's shape.

A **panel** is `{"id", "judges": [2 to 16 judge ids], "join": "all" | "quorum", "quorum": n}` (`quorum` only with `"join": "quorum"`, `1 <= n <= judges`). Edges go to and from the panel, never its members, and a panel routes the same verdicts as a judge.

An **edge** is `{"from", "to", "on", "max_rounds", "on_exhausted"}`. `on` names the verdict it routes; `OTHERWISE` takes every verdict a judge, panel or script has no edge of its own for (`PASS` always needs its own). `max_rounds` (1 to 10) and `on_exhausted` come together, on the edge that closes a loop: the edge is taken at most `max_rounds` times in a run, and after that the run goes to `on_exhausted` instead. Every cycle must pass through at least one such bounded edge, counting the `on_exhausted` routes as unbounded edges, so an escape that leads straight back around the same loop is refused.

## The checks

| Code | Check |
|---|---|
| V01 | Schema, JSON syntax, unique ids, ceilings (including nesting at most 64 levels deep) |
| V02 | The entry, every edge end, panel member and runner connection exists |
| V03 | Everything is reachable from the entry |
| V04 | Everything can reach a `deliver` or an `abort` |
| V05 | Every cycle, `on_exhausted` routes included, passes an edge with `max_rounds` |
| V06 | Every verdict is routed, once; quorums are valid |
| V07 | A worker reaches `deliver` only through a judge, panel or script, and no judge shares a worker's runner |
| V08 | No secret-looking literal anywhere |

What each refuses, with examples: [spec 0016, "The checks"](../../docs/specs/0016-loop-engine-graph-schema-and-validator.md#the-checks).

## Starter graphs

| File | What it is |
|---|---|
| [`graphs/pr-review-loop.json`](graphs/pr-review-loop.json) | Build, deterministic gate, risk diamond, two- or three-judge panel, deliver; bounded return to the builder; an ask when it cannot finish |
| [`graphs/scheduled-eval-loop.json`](graphs/scheduled-eval-loop.json) | Scheduled pass^k suite, KEEP_BASE judge, ingest as facts or alert a person |
| [`graphs/bugfix-reproduce-loop.json`](graphs/bugfix-reproduce-loop.json) | Reproduce or abort, fix, tests, two-judge panel, deliver; bounded retries |

## Change it

- **The format:** edit `JSON_SCHEMA` in `src/loop_engine/schema.py`, then regenerate the published copy with `PYTHONPATH=src python3 -m loop_engine schema > schemas/graph.schema.json`. `tests/test_schema.py` fails until the two agree, and checks the result with jsonschema.
- **A check:** edit `src/loop_engine/validator.py` and add a test in `tests/test_validator.py` that a mutation of a starter graph fails with exactly that check's code.
- **A dependency:** follow the runbook's "Refresh the lock" steps and add the package to [the component register](../../docs/standards/components.md).

## Code

| File | What |
|---|---|
| `src/loop_engine/schema.py` | The vocabulary, the JSON Schema, its small evaluator and the typed model |
| `src/loop_engine/validator.py` | `validate_graph(data) -> list[ValidationError]`, `validate_file(path)`, checks V01 to V08 |
| `src/loop_engine/cli.py` | `loop-engine validate` and `loop-engine schema` |
| `schemas/graph.schema.json` | The published JSON Schema, draft 2020-12, generated |
| `graphs/` | The starter graphs |
| `tests/` | pytest: the checks, the schema's agreement with jsonschema, the command line, and a termination property over random graphs |
