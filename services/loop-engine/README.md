# loop-engine

Declarative graphs for the agents' work loops, a static validator that checks a graph before any agent starts ([spec 0016](../../docs/specs/0016-loop-engine-graph-schema-and-validator.md)), and a runner that executes a valid graph with parallel judge panels, risk routing, bounded rounds, asks and append-only checkpoints ([spec 0019](../../docs/specs/0019-loop-engine-runtime-and-checkpoints.md)), in SQLite or in PostgreSQL with one controller per run, and with a CLI builder that changes code in its own git worktree ([spec 0020](../../docs/specs/0020-loop-engine-pg-checkpoints-and-cli-builder.md)); `migrate` applies its PostgreSQL schema, `emit-facts` turns a finished run's receipt into facts for the fact graph, and `serve` is a small read and control API over HTTP ([spec 0021](../../docs/specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md)). `run` binds the CLI builder from its flags and resumes a builder's run in another process, and `serve --graphs-dir` starts and resumes dry runs over HTTP ([spec 0023](../../docs/specs/0023-loop-engine-cli-builder-wiring-and-run-dispatch.md)) and lists the graphs it can start (`GET /graphs`, [spec 0026](../../docs/specs/0026-loop-graph-catalog-and-discovery.md)). Nothing is deployed: it runs from a checkout or in CI. `validate` and `run --dry-run` spend no model tokens and open no network connection.

Python 3.11 or later, standard library only, but for the optional extra `pg` (psycopg 3.3.9) that the PostgreSQL store and `migrate` need; the dev group adds pytest, jsonschema and psycopg for the tests. The PostgreSQL tests use `psql`, psycopg and either `TEST_PG_DSN` or a local PostgreSQL 16 `initdb`.

## Run it

```
cd services/loop-engine
uv run pytest
uv run loop-engine validate --validate-only graphs/*.json        # or: PYTHONPATH=src python3 -m loop_engine validate ...
uv run loop-engine validate --json graphs/pr-review-loop.json
uv run loop-engine run --dry-run graphs/pr-review-loop.json                               # stub executors, no tokens
uv run loop-engine run --dry-run graphs/pr-review-loop.json --changed-file hosts/x.yaml   # routes to full_panel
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
| `maturity` | no | `verified` (phase-1 live-executed) or `experimental` (awaiting live proof) |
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

A legend of the seven node kinds, the panel and the edge kinds, as one small graph:

```mermaid
flowchart LR
    subgraph P ["panel: join all or quorum"]
        J1{{"judge"}}
        J2{{"judge"}}
    end
    W["worker: one edge, no on"] --> S[["script: PASS, FAIL, BLOCKED"]]
    S -->|PASS| D{"diamond: YES or NO"}
    S -->|OTHERWISE| X((("abort: ends the run")))
    D -->|NO| P
    D -->|YES| A[/"ask: YES or NO"/]
    A -->|YES| P
    A -->|NO| X
    P -->|PASS| V(["deliver: ends the run"])
    P -.->|"FAIL, bounded by max_rounds"| W
    P ==>|"on_exhausted"| X
```

*In words:* a worker has one plain edge; a script, judge or panel routes its verdicts (`OTHERWISE` takes the rest), a diamond and an ask route `YES` and `NO`, the dotted edge is a bounded loop back and the thick one is where the run goes when its `max_rounds` are spent, and `deliver` and `abort` end the run.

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

| File | Maturity | What it is |
|---|---|---|
| [`graphs/pr-review-loop.json`](graphs/pr-review-loop.json) | `verified` | Build, deterministic gate, risk diamond, two- or three-judge panel, deliver; bounded return to the builder; an ask when it cannot finish |
| [`graphs/scheduled-eval-loop.json`](graphs/scheduled-eval-loop.json) | `verified` | Scheduled pass^k suite, KEEP_BASE judge, ingest as facts or alert a person (phase-3 uncached live run passed 3/3 on the no-regression `KEEP_BASE` path: `run_suite` deterministic `eval_passk` PASS -> `keep_base` LLM judge PASS -> `ingest`; the regression `alert` path remains human-gated) |
| [`graphs/bugfix-reproduce-loop.json`](graphs/bugfix-reproduce-loop.json) | `verified` | Reproduce or abort, fix, tests, two-judge panel, deliver; bounded retries |
| [`graphs/deep-research-verify-loop.json`](graphs/deep-research-verify-loop.json) | `experimental` | Gather sources, synthesize a cited report, a citation-resolving script, then two blind verifiers (source fidelity, counter-evidence), `all` must pass; bounded re-research, and an ask when the claims cannot be verified (spec 0026; phase-2 uncached live run passed 1/3, a re-run after the empty-reply retry 0/3: the verifiers returned FAIL and one `gather` still ended malformed) |
| [`graphs/supervised-lane-loop.json`](graphs/supervised-lane-loop.json) | `verified` | One lane under supervision: a health gate (degraded asks a person, unreadable aborts), the settled conclusions read first, one defect-family seam fixed in its own worktree, positive-control tests and CI run independently of the builder, then a blind three-judge panel on the actual diff (`all`, anything else escalates); bounded retries, an ask, then `deliver_or_park` (spec 0028; phase-4 uncached live run passed 3/3 on the healthy path: `health_gate` -> `read_do_not_relearn` -> `lane_worker` -> `external_gate` -> `diff_judges` -> `deliver_or_park`; `health_degraded_ask` and `escalate` remain human-gated) |
| [`graphs/research-synthesize-loop.json`](graphs/research-synthesize-loop.json) | `experimental` | Gather sources, a blind two-judge cross-check (coverage, contradictions, `all`), synthesize from what passed, a fidelity judge on the synthesis; bounded re-gathering and re-writing, then the owner decides (spec 0040; phase-2 uncached live run passed 1/3) |
| [`graphs/plan-decompose-loop.json`](graphs/plan-decompose-loop.json) | `experimental` | Intake, decompose into a task graph with dependencies, a script that checks it is acyclic and complete, a blind feasibility and risk panel, then the owner's sign-off before the tasks go on the board; its dry run stops at that sign-off, exit 3 (spec 0040; phase-4 live run passed 0/3, 3 `ABORTED` at `not_feasible`). Served, its `dag_check` and `deliver_plan` are real (spec 0050, below) |
| [`graphs/infra-change-loop.json`](graphs/infra-change-loop.json) | `experimental` | Preflight script, a planned change rehearsed as a dry-run script, a blind blast-radius and rollback panel, a mandatory owner approval, then apply and a live-verification script; anything unsafe or unverified aborts; its dry run stops at the approval, exit 3 (spec 0040; phase-1 live run passed 2/3, with 1 `plan_change` timeout) |
| [`graphs/high-risk-security-audit-loop.json`](graphs/high-risk-security-audit-loop.json) | `verified` | Scan, risk diamond, a blind three-judge panel (security, privacy, least privilege), `all` must pass; a blocked scan or judge aborts (fail closed), a high-risk change needs a person's sign-off, findings go to a bounded remediation (spec 0026; phase-2 uncached live run passed 3/3 on the low-risk `audit_panel` path, high-risk `signoff` remains human-gated). Its dry run with `--changed-file hosts/x.yaml` stops at that sign-off, exit 3 |
| [`graphs/task-dag-execute.json`](graphs/task-dag-execute.json) | `verified` | G-Exec: a parent task's sub-task DAG on the board, its topological waves (a cycle aborts), the ready sub-tasks dispatched up to `max_parallel`, each wave verified, then the parent up for review; scripts only, no model (spec 0047). Its dry run walks every wave and changes nothing |
| [`graphs/error-recovery.json`](graphs/error-recovery.json) | `verified` | G-Recover: a FAILED, ABORTED or UNKNOWN run's receipt inspected, its failure classified (`transient_network`, `lease_expired`, `judge_fail`, `policy_blocked`), a bounded resume or restart verified, or a person's approval asked (spec 0047; post-fix deterministic live run passed 3/3 plus 10/10 stress, 0 LLM nodes, 0 OmniRoute calls, via real `OpsExecutor` and `Dispatcher` after fixing the `resume`/`verify_recovery` status-vs-event ordering race) |
| [`graphs/contradiction-resolve.json`](graphs/contradiction-resolve.json) | `verified` | G-Contradict: the runtime facts' contradictions, each value weighed by trust grade and validity window, a superseding plan drafted, and no fact changed before a person approves it and the facts still match it (spec 0047; phase-5 deterministic live run passed 3/3 via real `OpsExecutor` with `owner_approval` answered `YES` by harness; human-gated in production) |
| [`graphs/saga-compensate.json`](graphs/saga-compensate.json) | `verified` | G-Saga: a failed run's (or a parent task's) completed steps, a reverse-order compensation plan (done work flagged irreversible), a person's approval, then each in-flight sub-task back to ready and the invariants verified (spec 0048; phase-6 deterministic live run passed 3/3, 0 LLM nodes, 0 OmniRoute calls, via real `OpsExecutor` with `owner_approval` answered `YES` by harness; human-gated in production) |
| [`graphs/ontology-evolve.json`](graphs/ontology-evolve.json) | `verified` | G-Onto: the predicates, entity kinds and domains the runtime facts use and the ontology in force does not name, an additive patch and the versioned document it makes validated, approved and recorded as a proposed version (and a task); with `inputs.apply`, the version put in force, the one before its rollback snapshot (spec 0048, versions spec 0057; deterministic live run passed 3/3 on both `inputs.apply=false` and `inputs.apply=true` with rollback restoration verified, 0 LLM nodes, 0 OmniRoute calls, via real `OpsExecutor` with `owner_approval` answered `YES` by harness; human-gated in production); `ontology.json` itself is never written |
| [`graphs/graph-evolve.json`](graphs/graph-evolve.json) | `verified` | G-Evolve: the recent runs' telemetry by graph (completion, aborts, rounds, exhausted bounds, the slowest and flakiest node), classified by fixed rules into a bounded tuning proposal; each structural change a candidate graph checked by V01 to V08 and replayed over the recorded runs, then recorded on a task with the candidate attached (spec 0048, candidates spec 0057; phase-6 deterministic live run passed 3/3, 0 LLM nodes, 0 OmniRoute calls, via real `OpsExecutor`) |
| [`graphs/topology-route.json`](graphs/topology-route.json) | `verified` | G-Topology: each model scored reliability x health x speed from the workbench and recent steps, a primary and fallback for the fast, heavy and verify lanes, and, asked and approved, each agent's models set to its lane's (spec 0048; phase-5 deterministic live run passed 3/3 via real `OpsExecutor` with `owner_approval` answered `YES` by harness; human-gated in production) |
| [`graphs/provenance-loop.json`](graphs/provenance-loop.json) | `experimental` | A provenance audit: an auditor lists each claim with its tag (`measured_live`, `sourced`, `inferred`, `not_tested`), `provenance_tags` checks every tag and its source or basis, a blind citation and grounding panel must both pass; bounded re-audits, then a person (spec 0057; phase-3 uncached live run passed 0/3, 3 `PAUSED_ASK` at `unresolved`) |
| [`graphs/hook-loop.json`](graphs/hook-loop.json) | `verified` | A pre/post-change verification hook: `hook_static` (lint, secret-looking literals, path boundaries) on the diff, the targeted test gate `hook_tests` (a repo gate check), bounded repairs, and when they run out `hook_rollback` drafts the rollback without running it (spec 0057; phase-4 uncached live run passed 3/3 via `static_hooks` FAIL -> live `repair` -> `static_hooks` PASS -> `targeted_tests` PASS -> `hooks_passed`; `owner_check` on `BLOCKED` remains human-gated) |
| [`graphs/zeroshot-loop.json`](graphs/zeroshot-loop.json) | `verified` | Zeroshot-style delivery: one plan with a declared scope, a build, `diff_scope` holding the diff to it, a blind verifier on the acceptance criteria alone, at most three repairs (spec 0057; phase-3 uncached live run passed 2/3, 1 `FAILED` worker `'build'` ended malformed because the model answered `content: null`; after the empty-reply retry in `providers.py` an uncached live run passed 3/3, `plan` -> `build` -> `scope_gate` -> `blind_verify` -> `ship`) |

The nineteen files are the loop definitions `GET /graphs` lists: twelve delivery loops (the first nine and the last
three) and seven operational loops (the seven between). The operational loops and their G-* nicknames (G-Exec, G-Recover, G-Contradict,
G-Saga, G-Onto, G-Evolve, G-Topology) are Central Hub's own deterministic designs, inspired by the runtime-state recovery
of Fig. 8 of arXiv:2608.21156v2 and by SagaLLM's compensation; the paper defines no operational loop and none of these
names (spec 0049 corrected the earlier attribution). hub-mcp exposes 37 tools, `loop_graphs` among them, which lists
these nineteen.

## Run a graph

`loop-engine run GRAPH` validates the graph first and runs nothing when it is invalid (exit 1, the problems printed as `validate` prints them). Then it walks the graph and ends with a receipt. Exit codes: 0 delivered, 1 aborted or failed, 2 usage or configuration error, 3 paused for an answer, 4 another controller holds the run.

| Option | Meaning |
|---|---|
| `--dry-run` | Stub executors: a worker does nothing, a judge passes the change it was given, a script passes. With `--changed-file PATH` (repeatable) as the change, so the risk diamond can be tried. Checkpoints stay in memory unless `--db` is given |
| `--db FILE` | The SQLite checkpoint file. Needed by every run but a dry run, and by `--resume`, unless `--pg-dsn-env` is given |
| `--pg-dsn-env [VAR]` | Checkpoint in PostgreSQL's schema `loop` instead, through the libpq DSN in `VAR` (default `LOOP_ENGINE_PG_DSN`); needs the `pg` extra. The DSN holds no password: libpq reads it from the file `PGPASSFILE` names. Use `sslmode=verify-full` with `sslrootcert` for a server across the network |
| `--run-id ID`, `--resume ID` | Name a new run, or continue one from its recovery frontier: settled steps are taken from the checkpoints, not run again |
| `--answer YES\|NO`, `--steer TEXT` | With `--resume`: answer the waiting ask, or leave a message for the next worker |
| `--base REV`, `--repo DIR` | The change under review is `git diff REV..HEAD` in `DIR` (default `.`); scripts run in `DIR` |
| `--checks FILE` | JSON binding each script node's `check` to an argument list, `{"repo_gate": ["make", "check"]}`. Never a shell line |
| `--input KEY=VALUE` | A run input, given to workers and judges (repeatable) |
| `--json` | Print the receipt as JSON |
| `--branch NAME`, `--builder-cmd ARG` | A builder run (spec 0023): the CLI builder does the worker steps on a new branch `NAME` of `--repo`, in its own worktree, and is the diff source; scripts run in that worktree. The command is a JSON array (`'["my-builder", "--prompt-file", "{prompt_file}"]'`) or the flag once per argument; a program with a space or shell character is refused. Not with `--dry-run`, `--base` or `--changed-file` |
| `--base-ref REV` | Builder run: the revision the branch starts from (default `HEAD`) |
| `--builder-env-allow VAR` | Builder run: pass `VAR` to the builder (repeatable); its value is redacted from every output, checkpoint and receipt. `LOOP_ENGINE_*`, the DSN's variable, `PGPASSFILE` and `PGPASSWORD` are refused |
| `--worktree-root DIR` | Builder run: keep the worktree under `DIR`, so a run that pauses or fails keeps it and its branch, and `--resume` in another process takes them up again. Needed by `--resume` of a builder run |

A real run (not `--dry-run`) sends worker and judge nodes to OmniRoute, any OpenAI-compatible `/v1/chat/completions` endpoint, set only by the environment: `LOOP_ENGINE_OMNIROUTE_URL`, and `LOOP_ENGINE_OMNIROUTE_API_KEY_FILE` (preferred) or `LOOP_ENGINE_OMNIROUTE_API_KEY`. A graph never holds either. The key is redacted from every output, and scripts do not get it.

```
loop-engine run graphs/pr-review-loop.json --db runs.sqlite --base main --checks checks.json --run-id pr-42
loop-engine run graphs/pr-review-loop.json --db runs.sqlite --resume pr-42 --answer YES
```

**A builder run.** The same, with the CLI builder as the worker; the judges still go to OmniRoute:

```
B='["my-builder", "--prompt-file", "{prompt_file}"]'
loop-engine run graphs/pr-review-loop.json --pg-dsn-env --repo . --base-ref main --branch loop/fix-1 \
  --builder-cmd "$B" --checks checks.json --worktree-root /var/lib/loop/worktrees --run-id fix-1
# exit 3: paused at the ask. Later, in any process on the same repository and worktree root:
loop-engine run graphs/pr-review-loop.json --pg-dsn-env --repo . --base-ref main --branch loop/fix-1 \
  --builder-cmd "$B" --checks checks.json --worktree-root /var/lib/loop/worktrees --resume fix-1 --answer YES
```

The run is locked before the worktree is touched (exit 4 while another controller holds it). With `--worktree-root`, each worker step that changed something is also a checkpoint commit on the branch, and a run that is not `DELIVERED` or `ABORTED` keeps its worktree and branch. A resume re-attaches to the worktree, or, when its folder is gone, checks the branch out again into a fresh one; no settled step runs again. Once the run is `DELIVERED`, the reviewed change is committed as one commit on the base (checked by sha256), the worktree is removed and the branch kept; nothing is pushed. An `ABORTED` run's branch is deleted.

**How a run decides.** Risk diamonds read facts the engine computes from the changed paths (`touches.hosts`, `.ci`, `.migrations`, `.secrets`, `.foss_register`; the rules are in `src/loop_engine/risk.py`). A panel's judges run at the same time and see only the run's inputs, their criteria and the change with its sha256. A judge that errs, answers malformed, or passes a different hash is BLOCKED, never PASS. Any ESCALATE makes the panel ESCALATE; `all` or `quorum` PASSes make it PASS; otherwise BLOCKED if a judge was blocked, else FAIL. The next worker gets only the failed judges' findings. The details are in [spec 0019](../../docs/specs/0019-loop-engine-runtime-and-checkpoints.md#how-a-run-goes).

**Checkpoints and receipts.** Each settled step is appended to the store before the run moves on; steps and events are never updated or deleted. [`sql/loop_schema.sql`](sql/loop_schema.sql) is the same tables as a PostgreSQL 16 schema `loop`, which `PgCheckpointStore` (`--pg-dsn-env`) writes once the database's owner has applied it. A run there is held by one controller at a time: `pg_try_advisory_lock` on a key from the run id's sha256, so a second controller gets `RunLockedError` (exit 4) before it runs anything, and a killed controller's lock goes with its connection. Every run that stops returns a receipt (`loop-engine-receipt/v1`) with the graph's and the reviewed diff's sha256, token totals, round counts, every settled step and its own `receipt_sha256`.

**A worker that changes code.** `CliBuilder(repo, base_ref, branch, command)` (`src/loop_engine/cli_builder.py`) runs a CLI builder, an argument list with `{prompt_file}` and `{worktree}` placeholders, in a new git worktree on a new branch, with a timeout and an environment of plain variables plus those named in `env_allow`. The brief, with the failed judges' `feedback_for_builder`, is a JSON file outside the worktree. It is both the worker and the diff source, so the judges review the staged diff against the base, and `deliver(receipt)` commits exactly that diff (checked by sha256) without pushing. A library in this slice:

```python
with CliBuilder(repo, "main", "loop/fix-1", ["my-builder", "--prompt-file", "{prompt_file}"]) as builder:
    receipt = run_graph(graph, store, Executors(builder, judges, scripts), builder, run_id="fix-1")
    if receipt["status"] == "DELIVERED":
        builder.deliver(receipt)  # a commit on loop/fix-1; the worktree is removed on leaving the block
```

`CliBuilder(..., worktree_root=DIR, resume=True)` and `close(keep=True)` are the cross-process form `run` uses (spec 0023).

## Migrate, emit facts, serve

```
LOOP_ENGINE_PG_DSN='host=... dbname=... user=... sslmode=verify-full sslrootcert=...' loop-engine migrate
loop-engine emit-facts pr-42 --pg-dsn-env | psql -v ON_ERROR_STOP=1 ...    # as the fact graph's loader role
loop-engine serve --db runs.sqlite                                          # http://127.0.0.1:8090
```

**`migrate [--pg-dsn-env [VAR]]`** applies [`sql/loop_schema.sql`](sql/loop_schema.sql) as one transaction. Every statement creates only what is missing or replaces a function or trigger with the same text, so running it again exits 0 and drops nothing; an advisory lock makes two at once take turns. Run it as the role that owns schema `loop` (or may create it). Exit 1 when the database refuses (only the SQLSTATE is printed, and nothing is left half-made), 2 for a usage error.

**`emit-facts RUN_ID (--db FILE | --pg-dsn-env [VAR])`** prints a `DELIVERED` or `ABORTED` run's receipt as SQL for the fact graph's `public.entities`, `public.evidence` and `public.facts`: the entity `loop_run:<run id>`, evidence whose `content_sha256` is the receipt's sha256, and `measured_live` facts `status`, `final_node`, `steps_count`, `tokens_in`, `tokens_out` and `reviewed_diff_sha256`. Each insert is `ON CONFLICT DO NOTHING` and the text is the same every time, so loading it twice adds nothing. It checks the receipt against its sha256 first; exit 1 for a missing, unfinished or mismatched run, with nothing on stdout. It writes no database: apply the text as the loader.

**`serve (--db FILE | --pg-dsn-env [VAR]) [--host H] [--port P] [--bearer-token-env VAR] [--graphs-dir DIR [--max-concurrent-runs N] [--pressure-gate] [--allow-live-workbench [--repo-gate-config FILE]]]`** answers `GET /healthz` (`{"status": "ok", "live_enabled": ...}`), `GET /graphs`, `GET /graphs/<file>.json`, `GET /pressure`, `GET /runs?limit=&status=`, `GET /runs/<id>`, `POST /runs/<id>/steer` (`{"message": "..."}`) and `POST /runs/<id>/answer` (`{"answer": "YES" | "NO"}`, for a paused run). Without `--graphs-dir` it never runs a step: a controller picks up the steer or answer when it resumes the run, and `POST /runs` is `403`.

With `--graphs-dir DIR` (spec 0023) it also starts runs: `POST /runs` with `{"graph": "<file>.json", "run_id": "...", "inputs": {...}, "dry_run": true, "changed_files": ["hosts/x.yaml"]}` (only `graph` is needed) validates the graph file in `DIR`, creates the run and answers `202` with `{"run_id", "graph_id", "status": "RUNNING"}`; a thread runs it, checkpointing every step, and `GET /runs/<id>` shows it. `POST /runs/<id>/resume` (`{}`) runs an answered `PAUSED_ASK` or a `FAILED` run again from the graph in `DIR` with its sha256, as it started: each run row records `dry_run` (spec 0040) and keeps it: a resume with no `dry_run` resumes as it started, asking to resume a live run as a dry one is `409` (`live_run_dry_resume`), and a dry run as a live one `409` too (`dry_run_live_resume`; start a live run instead). A path, `..` or a link out of `DIR` is `400`, an unknown graph `404`, an invalid one `422` (with its problems; no run row), a run id that exists or is held `409`, more than `--max-concurrent-runs` (default `LOOP_ENGINE_MAX_CONCURRENT_RUNS`, else 8 since spec 0056; it was 2) at once `429`. Runs started here are dry runs (stub executors, no token), whose change is the `changed_files` paths, as `run --dry-run --changed-file` (empty when omitted; a resume's change is empty): at most 200 relative paths of 1 to 256 printable ASCII characters, with no leading `/`, backslash or `..` segment, else `422`, as are changed files with `dry_run: false`. `dry_run: false` is `403` unless `serve` was started with `--allow-live-workbench` (or `LOOP_ENGINE_ALLOW_LIVE_WORKBENCH=1`; off by default): see [Live runs](#live-runs). A library caller may pass its own `Dispatcher(..., live=...)`. A run left `RUNNING` when the server stops is resumed with `loop-engine run --resume`.

`GET /graphs` (spec 0026) lists what `POST /runs` can start, with `live_enabled` (spec 0040: whether `dry_run: false` is taken): without `--graphs-dir`, `{"graphs": [], "graphs_dir_configured": false, "live_enabled": false}`; with it, each `*.json` file directly in `DIR` (no subfolder, no link out), sorted, at most 200, as `{"name", "valid": true, "id", "description", "node_count", "max_rounds"}` (`max_rounds` the largest on any one edge), or `{"name", "valid": false, "error_codes": ["V01", ...]}` for a file that is not a valid graph: codes only, never a message, its text or a path. `GET` only, no query.

`GET /graphs/<file>.json` (spec 0028) answers one graph's entry plus `format`, `entry`, `nodes` (each `id`, `kind`, `description`, its routing fields, a worker's or judge's `model` alias and (spec 0040) its workbench `agent`), `panels` and `edges` (`from`, `to`, `on`, and `max_rounds` and `on_exhausted` where set), for drawing it; never a `connection`, a path or the file's text. The name follows `POST /runs`' rule (`400` otherwise, and for a link out of `DIR`); `404` for no such file or no `--graphs-dir`; an invalid graph answers its catalog entry (`valid: false`, codes only).

Guards on `POST /runs` (spec 0028), checked under the dispatcher's lock before a slot is taken, so two requests at once see each other:

- **Collision.** A run's `changed_files` are kept on its row (`changed_files_json`). One whose paths overlap an open run's (`RUNNING`, `PAUSED_ASK` or `UNKNOWN`, or another start not yet written) is `409` `{"reason": "changed_files_conflict", "conflicts": [{"run_id", "files"}]}`, unless the body has `"force_reason"` (1 to 500 characters once trimmed; `422` otherwise): then it starts, and a `collision_override` event records the reason and the conflicts.
- **Pressure.** With `--pressure-gate` or `LOOP_ENGINE_PRESSURE_GATE=1` (off by default; only with `--graphs-dir`), a run starts only while `/proc` shows load per core under 3, `MemAvailable` of 512 MiB or more, no page swapped out over one second, and fewer than 6 runs in flight. A probe that cannot be read refuses, so on a host without `/proc` every run is refused. A refusal is `503` `{"error": "pressure gate refused dispatch", "reason": "pressure_gate_refused", "reasons": [...]}`; the request waits up to a second for the swap sample.
- **`UNKNOWN`.** A run whose end was not seen is `UNKNOWN`: not final, holding a slot (`429` when none is left) and its changed files, and not resumable (`409`) until reclaimed to `FAILED`. `reclaim.assess` (`src/loop_engine/reclaim.py`) frees one only on evidence (the host rebooted, the pid is gone, its process name is not its harness's, or the pid was reused), and keeps it when a probe fails. Nothing in `serve` writes `UNKNOWN` yet.

Spec 0031 adds two routes, with `--graphs-dir`:

- **`POST /runs/<id>/reclaim`** with `{}` or `{"evidence": {"pid", "harness", "boot_time", "pid_running", "pid_comm", "pid_start_time"}}` (each optional and typed; anything else `400`) runs `reclaim.assess` under the dispatcher's lock, on the evidence or else on `/proc`, with the run's harness and last change as its record. No pid is stored on a run, so without evidence only a reboot frees one. Freed: `200` `{"run_id", "status": "FAILED", "action": "free", "reason"}`, the run `FAILED` (its final node and receipt kept) with a `reclaim_freed` event `{"reason", "source"}`, in one transaction. Kept: `409` `{"reason": "reclaim_kept", "reclaim_reason"}`, nothing written; a run going here or locked by another controller is kept as `held`. Only an `UNKNOWN` run is reclaimed: any other is `409` `not_unknown`, `404` for no run.
- **`GET /pressure`** is the gate's verdict now: `{"enabled": true, "known": true, "ok", "reasons"}`, counting runs in flight as `POST /runs` does. With the gate off (or no `--graphs-dir`) it is `{"enabled": false, "known": false, "ok": null, "reasons": ["pressure gate is off"]}`, never a pass it did not measure.

Costs are `NULL` when not reported, never 0: `record_step(..., cost_usd=None, by_model=None)`, and `GET /runs/<id>` shows each step's `cost_usd`. `src/loop_engine/stall.py`'s `assess_stall(events, threshold=3)` tells a moving loop from a stall that is new (escalate once) or already escalated (do not repeat).

Spec 0046 adds `--allow-live-boxes` and the box and connector-action routes: see [Live boxes and connector actions](#live-boxes-and-connector-actions).

Spec 0035 adds the workbench's routes, on the same database as the checkpoints (the `--db` file, or the `loop.workbench_*` tables that `migrate` adds): see [The workbench](#the-workbench). Spec 0038 adds `POST /workbench/chat`, a live chat turn behind the policy gate, its usage in the same database's ledger: see [The chat](#the-chat). Spec 0039 adds `/workbench/tasks/*`, the shared task board: see [The task board](#the-task-board). Spec 0040 adds gated live runs ([Live runs](#live-runs)), each run's `diagnostics` on `GET /runs/<id>` ([Diagnosis](#diagnosis-and-the-recovery-frontier)), the workbench's change trail (`GET /workbench/changes`) and task dependencies.

### Live runs

Spec 0040: `serve --graphs-dir DIR --allow-live-workbench` (or `LOOP_ENGINE_ALLOW_LIVE_WORKBENCH=1`) also takes `POST /runs` with `"dry_run": false` ([`src/loop_engine/workbench_live.py`](src/loop_engine/workbench_live.py)). Every worker and judge of the graph names a workbench agent (`"agent": "<agent_id>"`), and the agent exists with a primary model, else `422` with the nodes named and nothing written. At each node, in order: the agent's row (read again, so a change on `/agents` holds from the next node); the policy gate with the agent's own policy, the prompt's estimated tokens and whether the model is priced, reserving an in-flight slot; the model and provider, each enabled; the key through the resolver (pinned to its endpoint); one call through the same transport as the chat; and one ledger row with the run's id. The gate is the chat's, so `/chat` and live runs count against the same ceilings. A refusal or failure is the node's: a worker `crash` (the run `FAILED`, to resume), a judge `BLOCKED`, never a pass. A worker's reply, redacted, is the change its judges review (its sha256 is what a `PASS` must name), found again from its checkpoint on a resume. A live run binds no script command, so a script node is `BLOCKED` and the graph's own route (an ask, or an abort) decides. Off, as by default, `dry_run: false` is `403`, and `/healthz` and `/graphs` say `live_enabled: false`. The new graphs name agents (`researcher`, `synthesizer`, `planner`, `operator`, `reviewer`); the older ones name none and run dry only.

Spec 0044: a live run's worker or judge whose agent runs on an `acpx_harness` provider goes through the harness queue instead (see [The subscription harnesses](#the-subscription-harnesses)), and a judge that names `"engine": "blast_radius"` or `"contradictions"` is decided by `graph_analyze.py` over the runtime facts, never a model: `blast_radius` walks from the run's `target` input and passes only when the worker's reply names every entity hit; `contradictions` fails on each single-valued predicate with two active values whose subject the reply or the inputs name; no facts store, or no `target`, is `BLOCKED`. `infra-change-loop.json` and `research-synthesize-loop.json` name those engines, and every worker and judge of the bundled graphs (nine then, nineteen now; the seven operational graphs have none) names its agent (`builder`, `operator`, `planner`, `researcher`, `reviewer`, `synthesizer`), so each runs live once those agents exist. Every worker's and judge's system prompt carries the context `context_builder.py` assembles.

### Run leases

Spec 0044 (Audit #11): every run the dispatcher starts or resumes holds a lease on its row (`lease_owner`, `lease_expires_at`, `heartbeat_at`), owned by `serve-<12 hex>` for 120 seconds and renewed by a heartbeat thread every 40; a run that pauses or fails lets it go. Before each start, resume and reclaim, the dispatcher reclaims every `RUNNING` or `UNKNOWN` run whose lease ran out, is not going on this server and whose lock it can take (a live controller on another server holds it): the run is `FAILED` with a `reclaim_freed` event `{"reason": "lease_expired", "source": "lease", "lease_owner"}`. `POST /runs/<id>/heartbeat` `{"lease_owner", "ttl_seconds"?}` (1 to 3,600, default 120) takes or renews a lease for an outside controller: `200` with the lease, `409` `lease_held` while another owner's has not run out or `run_not_open`, `404`. `GET /runs/<id>` answers `run.lease` (`owner`, `expires_at`, `heartbeat_at`, `state`: `active`, `expired`, `released`, `ended` or `none`) and each step's `engine` and `harness`. A run from before the columns, or one `loop-engine run` makes, has no lease and is never reclaimed by one.

### Diagnosis and the recovery frontier

Spec 0040: `GET /runs/<id>` also answers `diagnostics` ([`src/loop_engine/fault_localization.py`](src/loop_engine/fault_localization.py)), from the run's steps, events and, when `--graphs-dir` has the run's graph, its topology: `stall` (`state` from `stall.py` over the steps, a tick of progress for a finished worker, a `PASS` or a `YES`, an ask an escalation; `stalled`, `idle_steps`, `active` and a `reason` in words) and `fault_localization`: the `first_deviation_node` (the earliest crash, timeout, malformed answer, `FAIL` or `BLOCKED` of the run's unrecovered stretch: a later `PASS` or `YES` at a gate, or a `DELIVERED` run, ends one), the `trusted_nodes` before it to keep, the `affected_nodes` reachable from it, and the `recovery_frontier_node` with its `recovery_action`: `retry` where a step crashed (its panel, for a panel's judge), `rework` at the worker whose output a gate failed, or `decide` for an answered `BLOCKED` or `ESCALATE`; beside the checkpoint's own `checkpoint_next_node`. Only ids, kinds, statuses and verdicts are read: never a step's output. The run also shows its `dry_run`.

It listens on `127.0.0.1:8090`; any other host needs `--bearer-token-env`, the name of a variable holding a token of 16 characters or more, which every path but `/healthz` then requires (`401` otherwise). Plain HTTP: put a TLS proxy in front off loopback. No answer or log holds the token, the DSN or a stack trace. Since spec 0038 the access log shows each request as its method, route and status only: the server's own path names, each only in its own place, every id or other segment as `*` (`PUT /workbench/agents/*`, `POST /runs/*/steer`), and no query. The routes and their refusals: [spec 0021](../../docs/specs/0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md#3-the-read-and-control-api).

## The policy gate

Spec 0032 puts an opt-in gate in front of a model call, a library piece with no command-line switch yet (`src/loop_engine/policy_gate.py`, standard library only):

```python
from decimal import Decimal
from loop_engine.policy_gate import GatedProvider, PolicyGate, PolicySpec, SqliteUsageLedger
from loop_engine.providers import OmniRouteAdapter

policy = PolicySpec("builder", allowed_models={"builder"}, rpm_limit=30, daily_tokens_limit=200_000,
                    daily_cost_usd_limit=Decimal("5"), max_delegation_depth=1)
gate = PolicyGate(SqliteUsageLedger("usage.sqlite"))   # or pg_checkpoint.PgUsageLedger.from_env()
worker = GatedProvider(OmniRouteAdapter.from_env(), gate, policy)
```

- **`PolicySpec`** allows nothing by default: no model, no tool, `0` requests a minute and `0` tokens a day. Names are exact, and `*` is refused. A negative limit, an empty principal, or a cost cap that is not a finite `Decimal` is refused. A cost cap of `None` is no cost cap; `Decimal(0)` refuses every call.
- **`narrow_policy(parent, child)`** is a delegate's policy: each set the intersection, each limit the smaller, one level of delegation fewer. A parent with `max_delegation_depth` 0 cannot delegate (`DelegationError("delegation_depth_exceeded")`).
- **`PolicyGate.admit_model(policy, model, estimated_tokens=0)`** answers `GateDecision(allowed, reason, snapshot)`. It refuses `model_not_allowed`, `rpm_denied` or `tokens_denied` from the policy alone. Next it reads the ledger: calls in the last 60 seconds, and tokens and reported cost since midnight UTC. It refuses `rpm_exceeded`, `daily_tokens_exceeded` or `daily_cost_exceeded`. Any error reading the ledger refuses as `budget_probe_error`. `admit_tool(policy, tool)` is `tool_not_allowed` unless the tool is named.
- **`record_usage(...)`** appends one row and never raises: a row the ledger refuses adds one to `usage_write_gaps`, which `health_snapshot()` shows. A cost is `None` when it was not reported, never `0`. A cost is rounded up to the micro-dollar.
- **`GatedProvider(inner, gate, policy, cost_of=..., estimate_cost=...)`** is a `NodeExecutor`. Under a dollar cap (spec 0040) it needs both `cost_of` (what a call spent) and `estimate_cost(request, tokens)` (what it holds in flight), else the call is refused `cost_unpriced`; it reserves the estimate, and records it as the call's cost when `cost_of` reports none. A refused call raises `PolicyDeniedError` before `inner` runs, so the runner records a crash and a judge is `BLOCKED`. After a call it records the result's real tokens, and its cost if `cost_of` reads one.
- **The ledger** is `loop.usage_ledger` in [`sql/loop_schema.sql`](sql/loop_schema.sql), append-only like the steps, or the same columns in a SQLite file.
- **Reservations** (spec 0040): one lock per principal serializes its admissions, and `admit_model(..., priced=..., reserve=True, estimated_cost=...)` holds an in-flight slot (a request, its estimated tokens and its estimated cost) until `release(decision.reservation)`; each admission counts the slots held with the ledger's rows, so N calls at once cannot pass `rpm_limit`, `daily_tokens_limit` or, as far as the estimates go, `daily_cost_usd_limit` together. The chat and live runs reserve a priced call as its prompt plus a 1,024-token reply. `priced=False` with a cost cap is `cost_unpriced`. `GatedProvider` reserves and releases on its own. Two processes still share only the ledger.
- **`truncate_disclosed(text, max_chars)`** keeps the first `max_chars` characters and says so: `TruncatedText(text, truncated, chars_total, chars_kept)`.

## Retrieval and the pinned fetcher

Spec 0033 adds three library pieces, standard library only. Nothing in `run` or `serve` uses them yet.

```python
from loop_engine.rag_chunker import chunk_document
from loop_engine.rag_store import SqliteRagStore
from loop_engine.safe_fetch import safe_fetch

page = safe_fetch("https://docs.example.org/guide")             # https only; refuses private addresses and redirects
doc = chunk_document(page.body.decode("utf-8"), "https://docs.example.org/guide")
store = SqliteRagStore("rag.sqlite")                            # or pg_checkpoint.PgRagStore.from_env()
store.ingest(doc, embeddings=None)                              # once per content_sha256
result = store.search("how to resume a run", query_embedding=None, run_id="run-1")
result.vector_search_ok, result.fallback_reason                  # False, "no_query_embedding"
```

- **`chunk_document(text, source_ref, target_tokens=500, overlap_tokens=50)`** splits text into windows of whitespace-separated tokens, each sharing `overlap_tokens` with the next, and names the document by `content_sha256`, the sha256 of its UTF-8 bytes: the key facts-db's `evidence.content_sha256` holds. The same input always gives the same chunks.
- **`safe_fetch(url)`** resolves the host once and refuses unless every address is public (`validate_public_ip`: no private, loopback, link-local, carrier-grade NAT such as `100.64/10`, metadata, documentation or other special-purpose block, IPv4-mapped IPv6 included). It then connects to the address it checked, never resolving again, with the URL's host in `Host`, TLS SNI and the certificate check. A redirect is `RedirectRefusedError`; a body over `max_bytes` (1 MiB) is `ResponseTooLargeError`, or cut and `truncated=True` with `allow_truncated=True`. `resolver` and `connector` can be injected, as the tests do.
- **`search(query, query_embedding=...)`** scores `0.6 * cosine + 0.4 * text` (text normalised so the best is 1) and says `vector_search_ok=True`. When the vector half cannot run, it ranks by text alone with `vector_search_ok=False` and one `fallback_reason`: `no_query_embedding`, `no_chunk_embeddings`, `dimension_mismatch` or `vector_probe_error`. Embeddings are a JSON array per chunk: the caller's, or (spec 0057) the store's producer's.
- **The embedding producer (spec 0057, `embeddings.py`):** `SqliteRagStore(path, embedder=...)` and `PgRagStore(dsn, embedder=...)` take an `HttpEmbeddingProducer` (an OpenAI-compatible `POST <base>/embeddings` through the pinned transport, the key only in its header) or the offline `HashingEmbeddingProducer`. With one, an ingest given no embeddings computes and stores one per chunk (`embedded`, `embedding_model`), and a search given no query embedding computes the query's (`query_embedded`). A failing producer never fails either: the chunks are stored without vectors, the search ranks by text, `embedding_error` says why. `serve` takes it from `LOOP_ENGINE_EMBEDDINGS_URL` and `LOOP_ENGINE_EMBEDDINGS_KEY` (and `LOOP_ENGINE_EMBEDDINGS_MODEL`), or `LOOP_ENGINE_EMBEDDINGS=hashing`; with neither, retrieval is by text, as before.
- **The citation trail** is `loop.rag_retrievals` (or its SQLite twin), append-only: each search's query, returned chunk ids, `vector_search_ok` and `fallback_reason`. A search whose row cannot be written raises.
- **The tables** are `loop.rag_documents`, `loop.rag_chunks` (a GIN index on `to_tsvector('english', content)`) and `loop.rag_retrievals` in [`sql/loop_schema.sql`](sql/loop_schema.sql), with no extension. The vector half scores every stored embedding in Python, the seam a `pgvector` index replaces at scale.

## The workbench

Spec 0035: the agents, model providers and models the web app's workbench edits, and today's usage, kept by `serve` in `loop.workbench_agents`, `loop.workbench_providers` and `loop.workbench_models` (or the same tables in the `--db` file). They are configuration, changed in place: no append-only trigger, and the ledgers and run tables keep theirs. A CHECK, `workbench_providers_no_key`, restates the no-key rule below in SQL, so a row written around the store cannot hold a key either. [`src/loop_engine/workbench.py`](src/loop_engine/workbench.py) checks every value before any statement, so the SQLite and PostgreSQL stores refuse the same input with the same sentence, which names the field and never its value.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/agents` | | `{"agents": [...], "count"}` |
| `POST /workbench/agents` | `agent_id`, `display_name`, and any other field | `201` `{"agent"}`, version 1; `409` when the id is taken |
| `GET /workbench/agents/<id>` | | `{"agent"}`, `404` for none |
| `PUT /workbench/agents/<id>` | the fields to change, and the `version` read (optional) | `{"agent"}`, version + 1; `409` when it changed since that version |
| `DELETE /workbench/agents/<id>` | | `{"deleted": true, "agent_id"}` |
| `GET /workbench/providers` | | `{"providers": [...], "count"}`, each with `secret_status` (spec 0038) |
| `POST /workbench/providers` | `provider_id`, `display_name`, `kind`, `base_url`, and `secret_ref`, `key_hint`, `enabled` | `201` `{"provider"}`, status `not_connected` |
| `PUT /workbench/providers/<id>` | the fields to change; a new `base_url` or `kind` sets status `unknown` | `{"provider"}` |
| `DELETE /workbench/providers/<id>` | | `{"deleted": true, "provider_id"}`, its models with it |
| `POST /workbench/providers/<id>/test` | `{}` | `{"provider_id", "status", "latency_ms", "http_status", "reason", "checked_at"}` |
| `GET /workbench/models` | | `{"models": [...], "count"}` |
| `POST /workbench/models` | `model_id`, `provider_id` (one that exists), `display_name`, and `context_window`, `capabilities`, `enabled`, `input_cost_per_mtok`, `output_cost_per_mtok` (spec 0038: US dollars a million tokens, null when unpriced) | `201` `{"model"}` |
| `PATCH /workbench/models/<id>` | `{"enabled": true \| false}` | `{"model"}`; a `/` in the id is sent as `%2F` |
| `DELETE /workbench/models/<id>` | | `{"deleted": true, "model_id"}` |
| `GET /workbench/usage` | | today's (UTC) `calls`, `tokens_in`, `tokens_out`, `tokens_total`, `cost_usd`, `priced_calls`, `unpriced_calls`, and `by_principal` |
| `POST /workbench/chat` | `agent_id`, `messages`, and `model_id` (spec 0038) and `thread_id` (spec 0043) | the reply and its receipt, and the thread it was kept in; see [The chat](#the-chat) |
| `GET /workbench/chat/threads` | `?agent_id&include_archived=true\|false&limit=1..200` (100) | `{"threads", "count", "total", "limit", "filters"}`, the last changed first (spec 0043) |
| `POST /workbench/chat/threads` | `agent_id`, and `title`, `task_id`, `run_id` | `201` `{"thread"}`, empty, titled "Chat with <agent>" unless named |
| `GET /workbench/chat/threads/<id>` | | `{"thread", "messages", "messages_total", "truncated"}`, the newest 1,000 messages in order; `404` for none |
| `PATCH /workbench/chat/threads/<id>` | `title`, `archived`, `task_id`, `run_id` (at least one; null unlinks) | `{"thread"}` |

An agent's fields and defaults: `handle` (`@` and its id), `role` (`''`, at most 500), `status` (`idle`; `running`, `paused`, `draft`), `owner` (the owner's first name, the code's default), `soul_md` (`''`, at most 16,000 characters, line breaks and tabs allowed), `rules`, `skills`, `tools` (lists of at most 64 strings), `primary_model` and `fallback_model` (null or a model id), `rpm_limit` (30), `daily_tokens_limit` (1,000,000), `daily_cost_usd_limit` (null, or dollars with at most 6 decimal places), `max_delegation_depth` (1, from 0 to 5), `box_runtime` (`k8s-job`; `container`, `none`), `box_target` (`c1`; `talos`, `azure`) and `box_gui_vnc` (false). No text holds a control character. Other fields are refused (`400`).

**A key is pinned to its endpoint** (spec 0040, `check_key_endpoint`, run on every create and change and again by the resolver before a key is read): an `anthropic` provider's `base_url` is `https://api.anthropic.com` and an `openai` one's `https://api.openai.com` (with its path), unless `LOOP_ENGINE_ALLOWED_PROVIDER_HOSTS` (comma-separated host names, empty by default) names the host; a provider with a `secret_ref` on a `*.svc.cluster.local` Service is `https`, so a key never crosses the cluster in plaintext. A keyless loopback or cluster provider is unchanged.

**The change trail** (spec 0040): every create, change and delete of an agent, provider or model appends one row to `loop.workbench_changes` (or the `--db` file's `workbench_changes`), in the same transaction as the change, append-only like `loop.events`: `entity_kind`, `entity_id`, `op` (`created`, `updated`, `deleted`), `actor` (the `X-Central-Hub-Actor` header the web app sends for its signed-in person, else `api`; 1 to 128 letters, digits, `.`, `_`, `:`, `@` or `-`, else `400`), `changed_fields` (names only) and a `summary` of safe metadata (a `base_url`'s host, a `secret_ref`, `key_hint changed`; never a key or free text). `GET /workbench/changes?kind=agent|provider|model&id=...&limit=1..500` (100) answers `{"changes", "count", "limit"}`, newest first. Where facts-db's roles exist, `facts_reader` may read it and `facts_loader` only append.

**A provider never holds a key.** `secret_ref` says where it is kept: `openbao:<path>` or `env:<VARIABLE>`. `key_hint` is at most 16 characters with at most 6 letters or digits shown, such as `••••7Q2f`. Text that looks like a key (`sk-`, `ghp_`, `Bearer `, a hex run of 32 or a token run of 40) is refused in both. `base_url` is `https` to a host that is not local, and not a private or special-purpose address when it is one; only an `ollama` or (spec 0038) `openai_compatible` provider may name loopback or a `*.svc.cluster.local` Service, over `http` or `https`. No user, password, query or fragment. An OpenAI-style `base_url` ends at its API version (`https://api.openai.com/v1`): the chat posts to `<base_url>/chat/completions`.

**The probe** (`POST .../test`) asks the kind's model list once (`/v1/models` for `anthropic`, `/models` for `openai` and `openai_compatible`, `/api/tags` for `ollama`) with no credential. It goes through `safe_fetch` (public address only, pinned, no redirect, at most 64 KiB read, 5 seconds), or, for a local `ollama` or `openai_compatible` only, straight to that host, still following no redirect. Spec 0040 makes it honest: a `2xx` answer is `connected`, `401` or `403` `auth_required` (the server is there and wants a key, which the probe never sends), any other `4xx` `not_connected` (`client_error`: an unauthenticated `404` never claims a connection), 500 and above `degraded`, a `1xx` or `3xx` `unknown`, and a refusal or failure `not_connected` with the fetcher's code in `reason` (`ssrf_blocked`, `redirect_refused`, `timeout`, ...). The answer never names the URL or the address reached. `make_server(..., provider_probe=...)` takes another probe, as the tests do.

**Usage** sums `loop.usage_ledger` (spec 0032) from midnight UTC to now: a cost is the sum of the costs reported, `null` when no call reported one, never `0`, and `unpriced_calls` counts the calls that reported none.

## The chat

Spec 0038: `POST /workbench/chat` with `{"agent_id", "messages": [{"role": "user" | "assistant", "content"}], "model_id"?}` (1 to 40 messages of 1 to 32,000 characters, 200,000 in all, the last the user's; a 1 MiB body) is one live turn with a workbench agent ([`src/loop_engine/workbench_chat.py`](src/loop_engine/workbench_chat.py)). In order: the agent (`404`) and its model (the one asked, else its primary; `400 no_model_configured`); the policy gate on the agent's own `PolicySpec` (principal `agent:<id>`, only its primary and fallback models, its ceilings) **before the provider or its key** (`429` rpm, tokens or cost reached, with the gate's counts; `503 budget_probe_error`; `403` otherwise, among them spec 0040's `cost_unpriced`: an agent with a dollar cap is refused a model with no price), with the prompt's estimated tokens and an in-flight slot held until the turn ends, so turns at once cannot pass a ceiling together; the model and provider enabled (`422`); the key (`503` with the resolver's code, the provider and its `secret_ref`); then one call with the agent's system prompt (cut at 16 KiB and said so), 90 seconds at most, and one row in the ledger. The answer: `reply`, `finish_reason`, `tokens_in`, `tokens_out` (spec 0040: a count the provider did not report is a quarter of the text's characters, at least 1, never 0, and `tokens_estimated` says so; a priced model's call is priced from those counts, so it still spends against a dollar cap), `cost_usd` (only when the model has both prices; null, never 0, otherwise), `latency_ms`, `usage_recorded` (false when the row was lost, counted in `usage_write_gaps` and logged as a count), `truncated` and the agent, provider and model. A refusal is `{"error", "refusal": {"code", "detail", ...}}`; a provider's own error text is redacted of the key and anything that looks like one, and no answer names a URL or address.

**Threads** (spec 0043, [`src/loop_engine/chat_threads.py`](src/loop_engine/chat_threads.py)): every turn is kept in `loop.chat_threads` and `loop.chat_messages` (or the `--db` file's tables of those names), on the workbench's store. The body may name `thread_id`: a thread of the same agent that is not archived, else `404 thread_not_found`, `409 thread_archived` or `409 thread_agent_mismatch`, and nothing is called or kept; without one a thread is made, titled from the prompt's first line (60 characters, redacted). From there every outcome is kept: the prompt and the reply (with its provider, model, tokens, cost and `usage_id`), or the prompt and a `system` receipt, `error` for a provider's failure and `blocked` for any other refusal. `serve` writes the reply's usage ledger row, both messages and the thread's counts in one transaction (`WorkbenchChat(..., usage_in_store=True)`; the ledger is the same database); should it fail, the row is written alone through the gate and the answer says `history_recorded: false`. The answer, and a refusal's `refusal`, add `thread_id`, `user_message_id`, `assistant_message_id` (the receipt's, for a refusal), `thread_created` and `history_recorded`; a reply also `usage_id`. Messages are append-only (`chat_messages_append_only`, `chat_messages_no_truncate`), numbered by `seq` in their thread, and redacted (`providers.redact`) before they are kept; a title that looks like a key is refused. Threads are renamed, archived or linked to a task or run with `PATCH`, never deleted.

A public provider is called through `safe_fetch.safe_request` (the pinned fetcher, with a `POST` body; no redirect); an `ollama` or `openai_compatible` provider on loopback or a cluster Service straight, no redirect. The kinds: `openai` and `openai_compatible` `POST <base_url>/chat/completions` with `Authorization: Bearer`; `anthropic` `POST <base_url>/v1/messages` with `x-api-key`, `anthropic-version: 2023-06-01` and `max_tokens` 1024; `ollama` `POST <base_url>/api/chat` with `stream: false`.

**Where `serve` finds a key** ([`src/loop_engine/secret_resolver.py`](src/loop_engine/secret_resolver.py)), at each call, never stored:

| `secret_ref` | Read from |
|---|---|
| none | nothing, for `ollama`, and `openai_compatible` on loopback or a cluster Service (`not_required`); any other is refused `secret_ref_missing` |
| `env:<VARIABLE>` | `serve`'s environment, only for `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `OMNIROUTE_API_KEY`, or a name starting `LOOP_ENGINE_PROVIDER_` or `HUB_PROVIDER_`, but never `LOOP_ENGINE_PROVIDER_SECRETS_DIR` or any name ending `_DIR`, `_PATH`, `_FILE`, `_URL` or `_DSN` (spec 0040); any other is `secret_ref_disallowed`, so no row can send `serve`'s token, DSN or a path to a provider |
| `openbao:<path>` | a file under `LOOP_ENGINE_PROVIDER_SECRETS_DIR`: `<path>` as folders, or the one file named by the path with each `/` as `__` (`openbao:c1/providers/anthropic` is `c1/providers/anthropic` or `c1__providers__anthropic`), as the platform's OpenBao agent or a Kubernetes Secret volume renders it, walked on directory descriptors with no link followed but a relative one that only descends (a Secret volume's `..data` links); one line of at most 4,096 bytes |

| `vault:providers/<slug>` | spec 0045: the workbench's own vault (see [The secret vault](#the-secret-vault)); a connector's is `vault:connectors/<slug>`. Nothing stored there, or the vault off or unreachable, is `secret_not_mounted` |

Each provider answer's `secret_status` says which applies now: `ready`, `not_required`, `not_mounted` (or not usable), `missing_ref` or `disallowed`; never the key.

## The secret vault

Spec 0045 ([`src/loop_engine/secret_vault.py`](src/loop_engine/secret_vault.py), standard library only): `/connect` sends a key once, `serve` writes it to the vault and answers only where it is, `vault:providers/<slug>` or `vault:connectors/<slug>`, and its last 4 characters when it has 12 or more. No route reads a value back; the resolver reads it at the call.

| Setting (`serve`'s environment) | Meaning |
|---|---|
| `LOOP_ENGINE_VAULT_BACKEND` (or `serve --vault-backend`) | `disabled` (default), `file`, `k8s-secret` or `openbao`; `serve` exits 2 when it cannot build the one named |
| `LOOP_ENGINE_VAULT_DIR` | `file`: the folder (`0700`), each key a `0600` file `<namespace>/<slug>`, replaced by rename; for local use and tests |
| `LOOP_ENGINE_VAULT_K8S_SECRET`, `LOOP_ENGINE_VAULT_K8S_API`, `LOOP_ENGINE_VAULT_K8S_NAMESPACE`, `LOOP_ENGINE_VAULT_SA_DIR` | `k8s-secret`: one Secret (default `workbench-secrets`) in the pod's namespace, keys `providers__<slug>` and `connectors__<slug>`, through `https://kubernetes.default.svc` with the ServiceAccount's token and CA from `/var/run/secrets/kubernetes.io/serviceaccount`; the pod needs `get`, `patch` and `create` on that Secret |
| `LOOP_ENGINE_VAULT_ADDR`, `LOOP_ENGINE_VAULT_CA_FILE`, `LOOP_ENGINE_VAULT_ROLE`, `LOOP_ENGINE_VAULT_AUTH_MOUNT` (`kubernetes`), `LOOP_ENGINE_VAULT_KV_MOUNT` (`secret`), `LOOP_ENGINE_VAULT_PREFIX` (`c1/workbench`), `LOOP_ENGINE_VAULT_JWT_FILE` | `openbao`: https only; Kubernetes auth login with the ServiceAccount JWT, then KV v2 at `/v1/<kv>/data/<prefix>/<namespace>/<slug>` as `{"value"}`; removal deletes the key's metadata (or, where the policy allows only that, its data) |

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/secrets/status` | | `{"backend", "writable", "refs"}` |
| `POST /workbench/secrets` | `{"namespace": "providers" \| "connectors", "slug", "value"}` | `201 {"secret_ref", "stored": true, "hint"}`; `400` for a bad namespace, slug or value (1 to 8,192 bytes, no control character), `503` with the vault off or unreachable |
| `DELETE /workbench/secrets/<namespace>/<slug>` | | `{"secret_ref", "deleted": true}` |

Each write or removal appends `secret` `<namespace>/<slug>` (`secret saved` or `secret removed`, never the value or hint) to the change trail in the same transaction as the vault call. Both HTTPS backends trust only the CA they were given, follow no redirect and use no proxy; no error, answer or log line holds a value.

## The subscription harnesses

Spec 0044. An `acpx_harness` provider is a subscription (Claude Max, Codex, Gemini) that a worker on an agent box runs through `acpx` (the Agent Client Protocol's command line): `{"kind": "acpx_harness", "base_url": "acpx://claude-acpx"}` (or `codex-acpx`, `gemini-acpx`), with no `secret_ref` or `key_hint` (`400` otherwise; the schema refuses one written around the store too). Its answers name its `harness` and `secret_status` `subscription_harness`; its test is `connected` with `workers_online` while a worker that runs the harness heartbeated within 90 seconds, else `not_connected` `worker_offline`. Its calls cost 0 and count as priced.

**The queue** ([`src/loop_engine/harness_dispatch.py`](src/loop_engine/harness_dispatch.py)), on the workbench's store (`loop.harness_workers`, `loop.harness_jobs`, or the `--db` file's tables of those names):

| Route | Body | Answer |
|---|---|---|
| `POST /workbench/harness/workers/register` | `worker_id`, `harnesses`, `display_name`?, `host_label`? (a label such as `agent-box`, never an address), `status`? (`offline` when it stops) | `{"worker"}` |
| `GET /workbench/harness/workers` | | `{"workers", "count", "online", "stale_after_seconds", "queue"}`; a worker's `state` is `online`, `busy`, `stale` or `offline` |
| `POST /workbench/harness/poll` | `worker_id`, `harnesses`? | `200 {"job"}` claimed, with its `prompt_text` and `lease_seconds`, or `204` |
| `POST /workbench/harness/jobs/<id>/heartbeat` | `worker_id`, `status`?, `note`? | `{"job"}`, its lease renewed |
| `POST /workbench/harness/jobs/<id>/complete` | `worker_id`, `status` (`completed` with `result_text`, or `failed` with `error_text`), `tokens_in`?, `tokens_out`?, `duration_ms`? | `{"job", "finalized"}` |
| `POST /workbench/harness/auth-sessions` (spec 0130, API token) | `harness` (`antigravity`, `claude-code`, `codex`) | `201 {"session"}` (`session_id`, `harness`, `state`, `auth_url`, `expires_in_s`; never a code), `503` with no fresh sign-in worker |
| `GET /workbench/harness/auth-sessions/<id>` · `POST …/<id>/code` (API token) | — · `code` | `{"session"}`; held in memory only, 180 s, never logged |
| `POST /workbench/harness/auth-sessions/claim` · `…/<id>/url` · `…/<id>/poll` · `…/<id>/complete` (worker token only) | `worker_id` with `harnesses`? · `auth_url` (https, DNS host) · — · `state` (`signed_in`/`failed`) | the claimed session and its login argv · the session · `200 {"code"}` exactly once or `204` · the session |
| `GET /workbench/harness/jobs/<id>` | | `{"job"}`: status, context and result, never the prompt |

A poll claims the oldest job of the worker's harnesses that is queued, or held but whose 120-second lease ran out, in one transaction (`FOR UPDATE SKIP LOCKED` on PostgreSQL, the store's `BEGIN IMMEDIATE` on SQLite), so two workers never claim one job; a job no worker claimed in 900 seconds is expired. Only the holder may heartbeat or complete (`409` `lease_lost` or `job_ended`). A chat job's completion keeps its reply and usage row (cost 0), or a `harness_failed` receipt, in the thread in the same transaction. `serve --worker-token-env VAR` takes a second token that reaches the four worker routes only (`403` elsewhere), so the box never holds the admin token; serve refuses to start with it unless `--bearer-token-env` is set too and the two differ, so a request with neither token is always `401`. Similarly, `serve --mcp-token-env VAR` (`D-0073` rule 5) takes a route-narrowed bearer token for `hub-mcp` that reaches only `hub-mcp`'s routes (refusing `/workbench/secrets*` and unrelated admin routes with `403 mcp_token_route_forbidden`), requires a verified `mcp:*` `X-Central-Hub-Actor` header on mutating calls (`403 verified_actor_required`), and refuses startup unless `--bearer-token-env` is set and distinct from both the admin and worker tokens.

```mermaid
sequenceDiagram
    participant R as Live step or chat turn
    participant L as loop-engine queue
    participant W as Worker on the agent box
    participant A as acpx child
    R->>L: enqueue_job, status queued
    W->>L: POST /workbench/harness/poll
    L-->>W: 204 when nothing is queued
    W->>L: POST /workbench/harness/poll
    L-->>W: 200 job and prompt, claimed, lease 120 s
    W->>A: the prompt on stdin
    loop every quarter of the lease
        W->>L: POST .../jobs/ID/heartbeat
        L-->>W: lease_expires_at moved on, running
    end
    A-->>W: stdout, exit 0
    W->>L: POST .../jobs/ID/complete, completed
    L-->>R: the result, or a chat reply and its usage row
    Note over L,W: A lease that runs out makes the job claimable by the next poll, and its first worker then gets 409 lease_lost
```

*In words:* a live step or chat turn queues a job, a worker on the agent box pulls it with the worker token (on a deployment, over the path-restricted worker route), renews its 120-second lease while acpx runs, and posts the result; a job whose lease ran out goes to the next worker that polls, a job unclaimed for 900 seconds is `expired`, and a live step that waits 600 seconds cancels its job.

**A chat turn** on an `acpx_harness` model is queued once the gate admits it and a worker is online (else `503 harness_unavailable`, kept as a receipt), its prompt kept in the thread; `serve` waits up to `--chat-harness-wait` (25 seconds): the reply (`status: "completed"`, `harness`, `harness_job_id`, `worker_id`, `cost_usd` `"0.000000"`), `502 harness_failed`, or `202` with `status` and `job_id`, the reply kept when the worker completes it. **A live step** is a `loop_step` job (`step_id` `<node>:r<round>`) waited for up to 600 seconds, then cancelled; `WorkbenchLive` refuses (`422`) a graph whose agent runs a harness no worker runs.

**The worker** ([`src/loop_engine/harness_worker.py`](src/loop_engine/harness_worker.py), standard library only; [the runbook](../../docs/runbooks/run-an-acpx-harness-worker.md)):

```
python -m loop_engine worker --hub-url https://loop-engine.example --token-file ~/.config/hub-worker-token \
    --worker-id agent-box-1 --harnesses claude-acpx,codex-acpx
```

It registers, polls, and runs each job as `--command-template` (default `acpx --approve-reads {agent} exec`, split once with `shlex`; `{agent}` and `{harness}` the only placeholders) with the prompt on stdin only (never in argv, where `ps` would show it), never through a shell, in `--workdir` (a new empty folder) with `--job-timeout` (900 seconds). It heartbeats a job every quarter of its lease and stops the child on a `409`; exit 0 with output completes it, anything else fails it with the end of stderr, redacted. SIGTERM stops the child, fails its job and registers `offline`. The token file must be mode 600, the URL https (http only to loopback), and no redirect is followed.

**The context** ([`src/loop_engine/context_builder.py`](src/loop_engine/context_builder.py)) is appended to every chat turn's and live step's system prompt, at most 8,000 characters and the same for the same input: the agent's skills that the pinned catalog has (category, summary, `SKILL.md` path, pin and sha256; others listed as unverified), at most 8 active runtime facts that share the prompt's words or are the agent's own, by score and trust grade, each with its evidence, and the ontology's kinds and predicates. A reply, its message's metadata and a harness job say what was injected: `context` `{"skills", "skills_injected", "facts_injected", "ontology_version"}`. `serve` reads the facts from its runtime facts store.

## The task board

Spec 0039: one shared queue for every agent, kept by `serve` in `loop.work_tasks` and `loop.work_events` (or the same tables in the `--db` file), which `migrate` adds. A task changes in place, its `version` growing by one with each change; its events are append-only, guarded like `loop.events` (no `UPDATE`, `DELETE` or `TRUNCATE`), so a task with history is closed as `done` or `cancelled`, never deleted. [`src/loop_engine/work_store.py`](src/loop_engine/work_store.py) checks every value before any statement and holds the rules once for both stores; each change is one transaction that reads the task (`FOR UPDATE` on PostgreSQL), checks the version and appends its events.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/tasks?status&assignee&priority&repo&label&limit` | | `{"tasks", "count", "total", "limit", "counts_by_status"}`: p0 first, then the last changed first; `limit` 1 to 500 (200); `counts_by_status` counts the whole board |
| `POST /workbench/tasks` | `title`, and `id`, `description`, `status`, `priority`, `assignee_agent_id`, `parent_task_id`, `run_id`, `repo`, `spec_ref`, `labels`, `acceptance`, `depends_on`, `actor` | `201` `{"task", "events"}` with its `created` event; `409` when the id is taken |
| `GET /workbench/tasks/<id>` | | `{"task", "events", "events_total"}`: its newest 200 events, in order |
| `PATCH /workbench/tasks/<id>` | `expected_version` (required), the fields to change, `actor` | `{"task", "events"}`: `status_changed`, `run_linked` or one `updated` naming the fields; `409` when the task changed since that version |
| `POST /workbench/tasks/<id>/claim` | `actor`, and `expected_version`, `force`, `force_reason` | `{"task", "events"}`: the actor holds it and is its assignee, `backlog` or `ready` moves to `in_progress`; `409` when another agent holds it, unless `force` with a reason |
| `POST /workbench/tasks/<id>/release` | `actor`, and `expected_version`, `note`, `force`, `force_reason` | `{"task", "events"}`: the hold goes, `in_progress` back to `ready` |
| `POST /workbench/tasks/<id>/handoff` | `actor`, `to_agent`, `note`, and `status`, `expected_version` | `{"task", "events"}`: `to_agent` is the assignee, the hold is cleared for them to claim, the status the one named (or `ready` for a task in progress); `409` when someone else holds it |
| `POST /workbench/tasks/<id>/comment` | `actor`, `body` | `201` `{"task", "events"}` |

A task's fields: `id` (lower-case letters, digits, `.`, `_` and `-`, 1 to 80; made from the title when not given), `title` (1 to 200, one line), `description` (markdown, at most 16,000), `status` (`ready`; `backlog`, `in_progress`, `review`, `blocked`, `done`, `cancelled`; a new task is never closed), `priority` (`p1`; `p0` to `p3`), `assignee_agent_id`, `parent_task_id` (a task that exists), `run_id` (a run id, not checked against `loop.runs`), `repo`, `spec_ref`, `labels` (at most 20 slugs) and `acceptance` (at most 30 `{"text", "done"}`), and (spec 0040) `depends_on`, the ids of at most 20 tasks it waits on: each must exist, and one naming the task itself or closing a cycle is `400` `dependency_cycle: ...` (on PostgreSQL the check holds one advisory lock for the board, so two changes at once cannot together close a cycle). Every task answered carries two derived fields, never stored: `blocked_by` (the tasks it waits on that are not `done`) and `dag_ready` (`backlog` or `ready`, and waiting on nothing). Agents and actors are slugs of 1 to 64 (`owner` by default), loose text, so a catalog agent or an outside harness can hold a task. Moving to `done` or `cancelled` clears the hold. Text that looks like a credential (`sk-`, `ghp_`, `Bearer ` and a token, a private key block) is refused; a commit SHA is not. No refusal repeats a value or an unknown field's name.

**Grants:** where facts-db's roles exist when `migrate` runs, the schema grants `facts_reader` `SELECT` on both tables and `facts_loader` `SELECT, INSERT, UPDATE` on tasks and `SELECT, INSERT` on events; `USAGE` on schema loop is the platform's.

## The knowledge graph

Spec 0041: the runtime facts, the ontology they are checked against, and the reasoning over them, on the same database as the checkpoints (`loop.runtime_facts`, which `migrate` adds, or the `--db` file's `runtime_facts`). facts-db's `public.facts` is the notebook's graph, refilled from the notebook by emptying it first; a fact learnt while working lives here instead, append-only (no `UPDATE`, `DELETE` or `TRUNCATE`), and readers (the web app, hub-mcp) merge the two.

- **The ontology** ([`src/loop_engine/ontology.py`](src/loop_engine/ontology.py), published as [`schemas/ontology.json`](schemas/ontology.json), version 2.0): 14 entity kinds (an entity is `<kind>:<slug>`, such as `svc:loop-engine` or `loop-run:pr-42`), 18 predicates with their subject kinds, object kinds or a value, and five single-valued ones (`status`, `version`, `verdict`, `model`, `delivered_receipt`), the dependency predicates, four trust grades with the evidence kinds that may carry each (`measured_live` only from `probe`, `run_receipt` or `test_output`), six evidence kinds and seven rules. `validate_fact` answers every problem as `{field, code, message}`, never a value, and refuses text that looks like a credential.
- **The store** ([`src/loop_engine/runtime_facts.py`](src/loop_engine/runtime_facts.py), `PgRuntimeFactsStore` in `pg_checkpoint.py`): a fact names its evidence (`evidence_ref`) and its sha256 (`evidence_sha256`, or `evidence_text`, which is hashed and not kept). A fact `supersedes_fact_id` another runtime fact of the same subject and predicate, at most once (`409`; the schema's unique index holds it on PostgreSQL even for two writers at once); `superseded_at` and `superseded_by` are derived from the row that names it, and `active` is not superseded with `valid_to` not passed.
- **Receipt facts:** a run `serve` takes to `DELIVERED` (started or resumed) appends `loop-run:<id> verdict DELIVERED`, `status delivered` and `delivered_receipt <first 16 hex of the receipt sha256>`, `measured_live` from `run_receipt` `run:<id>` with the receipt's sha256 as evidence; their ids come from the run, so a second emit adds nothing. A failure to write them is one log line.
- **The reasoning** ([`src/loop_engine/graph_analyze.py`](src/loop_engine/graph_analyze.py), pure): `neighbors`, `shortest_path`, `blast_radius` (a dependency fact `X p Y` hits X when Y fails) and `contradictions`, over any list of facts, so the web app and hub-mcp restate the same functions over the merged graph.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/ontology` | | the ontology, and (spec 0045) `projection` (`db_projected`, `db_sha256`, `synced_at`, `source_sha256`, `in_sync`, the counts), with the first three also at the top |
| `GET /workbench/facts?subject&predicate&trust_grade&include_superseded&limit` | | `{"facts", "count", "total", "limit", "truncated", "filters"}`, newest first; `limit` 1 to 1,000 (200); superseded facts only with `include_superseded=true` |
| `POST /workbench/facts` | `subject`, `predicate`, `object`, `trust_grade`, `evidence_kind`, `evidence_ref`, `evidence_sha256` or `evidence_text`, and `valid_from`, `valid_to`, `supersedes_fact_id`, `source_run_id`, `actor` | `201` `{"fact"}`; `400` `{"error", "errors"}`; `409` when the fact it supersedes already is. The actor is the body's, else `X-Central-Hub-Actor`, else `api` |
| `GET /workbench/facts/analyze?op&entity&target&depth&max_hops` | | `op` `neighbors` (`depth` 1 or 2), `path` (`target`, `max_hops` 1 to 8, 6), `blast_radius` (`max_hops`, 4) or `contradictions`, over the runtime facts |
| `POST /workbench/rag/ingest` | `source_ref`, `text` (up to 200,000 characters), and `title`, `target_tokens`, `overlap_tokens` | `201` (or `200` when the same text is stored already) `{"doc_id", "content_sha256", "created", "chunk_ids", "chunks"}`; a credential-like text is `400` |
| `POST /workbench/rag/search` | `query` (1 to 1,000), and `top_k` (1 to 20, 5), `run_id` | the hits, best first, with `vector_search_ok`, `fallback_reason` and `retrieval_id`: every search is written to the retrieval log |

**Grants:** where facts-db's roles exist when `migrate` runs, `facts_reader` gets `SELECT` on `loop.runtime_facts`, `loop.rag_documents` and `loop.rag_chunks`, and `facts_loader` `SELECT, INSERT` on `loop.runtime_facts`.

**The ontology's projection** (spec 0045): `schemas/ontology.json` stays the source. `sync_ontology_projection` writes it into `loop.ontology_meta` (version, sha256, counts, `synced_at`), `loop.ontology_kinds` and `loop.ontology_predicates` (subject and object kinds as JSON, `object_scalar`, `cardinality` `one` or `many`), or the `--db` file's tables of those names, replacing every row in one transaction whenever the stored sha256 or any row differs, and writing nothing otherwise. `serve` runs it at its start (a store that refuses is one stderr line); `python -m loop_engine ontology-sync --pg-dsn-env [VAR]` (or `--db FILE`, `--json`) runs it once. `facts_reader` may read the three tables; `facts_loader` reads and replaces them.

**Offline RDF/Turtle export and CI gate** (platform `central-hub` D-0070): [`scripts/export_ontology_ttl.py`](scripts/export_ontology_ttl.py) (standard library only, `python3 -I` safe) validates `schemas/ontology.json` invariants and emits deterministic sorted RDF/Turtle using named IRIs only (`@prefix ch: <https://example.com/central-hub/ontology#> .`, zero anonymous blank nodes). Run `python3 -I services/loop-engine/scripts/export_ontology_ttl.py --out /tmp/ontology.ttl` (or `--check FILE` for exact byte comparison, exit `1` on drift, exit `2` on malformed JSON or broken references). CI's `ontology-gate` job exports the Turtle and runs pinned `open-ontologies` + `oo-cert` v2.1.0 offline inside `unshare --net` (never `serve` / never MCP; pins and exit path in [the component register](../../docs/standards/0001-components.md)), covered by `tests/test_ontology_ttl.py`.

## Connectors, plugins and the agent box

Spec 0042, on the workbench's store (`loop.workbench_connectors` and `loop.workbench_plugins`, which `migrate` adds, or the `--db` file's tables of the same names):

- **Connectors** (`src/loop_engine/workbench.py`): the systems agents may reach, `proxmox`, `grafana`, `opnsense`, `keycloak`, `obsidian`, `azure_tofu`, `mcp_server`, `git_forge` or (spec 0049) `openbao`, `kubernetes` (a cluster's API server), `paperclip` or `tailscale` (its API; a keyless probe of `/api/v2` honestly answers `auth_required`), or (spec 0078) `cloudflare` (Cloudflare's API, `https://api.cloudflare.com/client/v4`; its keyless probe asks `/user/tokens/verify`, and the 400 Cloudflare answers a call with no key is `auth_required` too), each `read_only` or `approval_gated`. A connector holds no key: `secret_ref` is `openbao:<path>` (a file under `LOOP_ENGINE_CONNECTOR_SECRETS_DIR`, never the providers' directory) or `env:` a `LOOP_ENGINE_CONNECTOR_*` or `HUB_CONNECTOR_*` variable, and `key_hint` shows at most 6 letters or digits; each answer carries `secret_status` (`ready`, `not_required`, `not_mounted` or `disallowed`, from `secret_resolver.describe_connector_secret_status`). Its `endpoint_url` is https to a named host (never an address literal but loopback), or http to loopback or a `*.svc.cluster.local` Service only with no `secret_ref`, and nothing in it may look like a key. **Test** asks its kind's keyless path once (`/api2/json/version`, `/api/health`, `/api/core/firmware/status`, `/.well-known/openid-configuration`, `/`, or the endpoint itself) through the provider probe, and records `connected` (2xx), `auth_required` (401 or 403), `unreachable` (refused or failed, with the fetcher's reason) or `error`.
- **Plugins and the marketplace** (`src/loop_engine/marketplace.py`): `src/loop_engine/skills_catalog.json` is jonhill90/skills at `dc7989d`, 44 skills each with its `SKILL.md` sha256, and three unpinned plugins; [`schemas/skills_catalog.json`](schemas/skills_catalog.json) is the same file. Rebuild all three copies (with the web app's) from a checkout of that repository with `python3 -I scripts/sync_skills_catalog.py --skills-repo <checkout> --ref <commit>` from the repository root; it reads the commit through `git show` and writes nothing there. An installed row is `<kind>:<name>` (`skill:tdd`), its `installed_by` the actor who installed it.
- **The agent box** (`src/loop_engine/box_runner.py`, standard library only): `box_spec(agent, template=None)`, a hardened `Job` (UID 1000, never root, read-only root filesystem, no privilege escalation, every capability dropped, `RuntimeDefault` seccomp, no service account token, `backoffLimit: 0`, a 30-minute deadline and a one-hour TTL, `emptyDir` at `/workspace` and `/tmp`, configuration-only env) and a `NetworkPolicy` allowing only DNS and loop-engine's 8090, as JSON and YAML, the same bytes every time, and a checklist read back from them. `box_gui_vnc` adds only the `opt-in-sidecar-required` profile, bound to the pod's loopback; nothing is exposed. `c1` is `manifest_ready_manual_apply` (a person applies it), `talos` `target_cluster_not_attached`, `azure` `tofu_provider_not_attached`, `box_runtime: none` `no_box_configured`. Set `LOOP_ENGINE_BOX_IMAGE` to an image pinned by `@sha256:` digest; until then the image check fails and says so. Spec 0050: the container runs an argv `command` (spec 0058: the agent-box image's `["/usr/bin/tini", "--", "/usr/local/bin/agent-box-entrypoint"]` for an image whose repository's last name ends in `agent-box`, the default; `["sleep", "1800"]` for a stock image), so a live box stays `Running` for the terminal's exec instead of ending `Completed` at once; the `argv_command` check fails for a shell (`sh -c` and the like). loop-engine's own namespace is `LOOP_ENGINE_NAMESPACE` (default `loop-engine`).

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/connectors` | | `{"connectors", "count"}`, each with `secret_status` |
| `POST /workbench/connectors` | `id`, `name`, `kind`, `endpoint_url`, and `access_mode`, `secret_ref`, `key_hint`, `enabled`, `notes` | `201` `{"connector"}`, version 1, `not_tested`; `409` when the id is taken |
| `PATCH /workbench/connectors/<id>` | the fields to change, and `version` | `{"connector"}`; `409` when it changed since `version` |
| `DELETE /workbench/connectors/<id>` | | `{"deleted": true, "id"}` |
| `POST /workbench/connectors/<id>/test` | `{}` | `{"id", "status", "latency_ms", "http_status", "reason", "checked_at"}`, never the URL |
| `GET /workbench/plugins`, `POST` | `id`, `name`, and `kind`, `source_repo`, `pinned_ref`, `sha256`, `category`, `description`, `enabled` | `{"plugins", "count"}`; `201` `{"plugin"}` |
| `PATCH /workbench/plugins/<id>`, `DELETE` | the fields to change (never `kind`), and `version` | `{"plugin"}`; `{"deleted": true, "id"}` |
| `GET /workbench/marketplace` | | the catalog's items, each with `installed`, `enabled`, `installed_version`, `installed_ref` and `pin_matches`, and an installed row it does not name as `listed: false` |
| `GET /workbench/agents/<id>/box-spec` | | `target_status`, `readiness`, `manifests` (`job`, `network_policy`), `manifest_yaml`, `checklist`, `vnc` |

**Grants:** where facts-db's roles exist, `facts_reader` gets `SELECT` and `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on both tables. Every create, change and delete appends a `connector` or `plugin` row to `loop.workbench_changes`.

## Live boxes and connector actions

Spec 0046, on the workbench's store (`loop.box_executions` and the append-only `loop.box_events`, which `migrate` adds, or the `--db` file's tables of those names).

**An agent's connectors.** An agent names the saved connectors bound to it, `connector_ids` (at most 32, each once, each saved when the list is written: `400` otherwise); a bound connector cannot be deleted (`409`). Every `/chat` turn's and live step's prompt lists them (`context_builder.bound_connectors`): name, id, kind, access mode, probe status and the actions below, never an endpoint or key reference.

**Live boxes** ([`src/loop_engine/box_live.py`](src/loop_engine/box_live.py), standard library only). Off by default: a launch is a dry run (the manifests built and recorded, nothing applied) or `503 boxes_disabled`.

| Setting (`serve`'s environment) | Meaning |
|---|---|
| `serve --allow-live-boxes` or `LOOP_ENGINE_ALLOW_LIVE_BOXES=1` | apply boxes to the Kubernetes API; `serve` exits 2 when it cannot read the token, CA or address below |
| `LOOP_ENGINE_BOX_K8S_API` | the API server, https only (default `https://kubernetes.default.svc`) |
| `LOOP_ENGINE_BOX_SA_DIR` | the folder with `token` (read again on each call) and `ca.crt` (the only CA trusted); default the pod's ServiceAccount folder |
| `LOOP_ENGINE_BOX_NAMESPACE` | where boxes run (default `hub-agents`); loop-engine's ServiceAccount needs `create`, `get`, `delete` on `jobs` and `networkpolicies`, `list` on `pods`, `get` on `pods/log` and `create` on `pods/exec` there |
| `LOOP_ENGINE_BOX_TARGET` | `c1` (default: an agent whose `box_target` is another is `409 target_not_attached`) or `local` (a developer's cluster, which takes every agent's box) |
| `LOOP_ENGINE_BOX_MAX_ACTIVE` | live boxes queued, creating or running at once (default 3; `409 too_many_boxes`) |
| `LOOP_ENGINE_NAMESPACE` | spec 0050: the namespace loop-engine itself runs in (default `loop-engine`; a value that is not a DNS-1123 label is not used), named in a box's `HUB_LOOP_ENGINE_URL` and its NetworkPolicy's egress rule |

A launch names the Job `hub-box-<agent>-<8 hex>`, labels it `hub-box/box-id`, creates the NetworkPolicy first and then the Job (a refused Job takes its NetworkPolicy back and ends the box `failed`). Each read of a running box asks for its pod by label, maps its phase to the status (`creating`, `running`, `succeeded`, `failed`, with the exit code) and appends the complete log lines not yet kept (the first 256 KiB, 500 a read; `log_lines_read`, changed by compare and set, so a line is never kept twice). A command runs through the exec subresource over a WebSocket (`v4.channel.k8s.io`), never a shell: one of `pwd ls whoami id uname date uptime df du ps cat head tail wc stat echo true git` (git's read subcommands only), no shell character, no `..`, absolute paths under `/workspace` or `/tmp`; its line, output (64 KiB, 200 lines) and exit code are events. Every line is redacted before it is kept: of anything shaped like a key, the ServiceAccount token the client read and serve's own tokens and DSN; a PEM or PGP private key printed across many lines is kept as one `<redacted private key>` line, even when a log read starts inside it. A refusal's detail is redacted the same way. Each launch, command (its program only) and stop is a `box` row of the change trail.

A box's `status` (`STATUSES` in `box_live.py`):

```mermaid
stateDiagram-v2
    [*] --> queued: launch
    queued --> succeeded: dry run, nothing applied
    queued --> creating: live, NetworkPolicy then Job
    creating --> running: pod Running
    creating --> succeeded: pod Succeeded
    creating --> failed: refused, pod Failed or Job gone
    running --> succeeded: pod Succeeded
    running --> failed: pod Failed or Job gone
    queued --> stopped: stop
    creating --> stopped: stop
    running --> stopped: stop
    succeeded --> [*]
    failed --> [*]
    stopped --> [*]
```

*In words:* a launch is `queued`; a dry run ends `succeeded` at once, a live one is `creating` until its pod's phase says `running`, `succeeded` or `failed` (a refusal by the API server or a vanished Job is `failed` too), and stop ends any box not yet ended as `stopped`; `queued`, `creating` and `running` count against `LOOP_ENGINE_BOX_MAX_ACTIVE`.

**Connector actions** ([`src/loop_engine/connector_exec.py`](src/loop_engine/connector_exec.py), standard library only): GitHub (`git_forge`: `repo_info`, `list_prs`, `list_issues`, `read_file`) and Obsidian (the Local REST API: `list_folder`, `read_note`, `search_notes`), with the connector's key from `secret_resolver` (its vault reference, `env:` or `openbao:`) as `Authorization: Bearer`, to its own endpoint only. A path is checked segment by segment (no empty, `.` or `..`, no leading `/` or backslash), as written and percent-decoded up to three times, with no encoded `.`, `/`, `\` or NUL at all, and then percent-encoded; a public host goes through `safe_request` (every resolved address public, the first pinned: `403 ssrf_blocked` otherwise), loopback or a cluster Service directly; `LOOP_ENGINE_CONNECTOR_CA_FILE` is trusted besides the system's CAs (a self-signed Local REST API); no redirect is followed. The answer is kept to named fields, a file or note cut at 32 KiB, and redacted of the key and anything shaped like one; an upstream refusal is a status (`auth_required`, `not_found`, `rate_limited`, `upstream_error`, `unreachable`), never its text. Spec 0059: each kind's writes (`comment_issue`, `create_pr`, `append_note`) are never run on the call: `403 read_only_connector`, or on an approval-gated connector `202 queued` in the approval queue (below). Each run appends `connector` `executed` (`action <a>; status <s>; http <n>; <ms> ms`) to the change trail.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/boxes/status` | | `{"live_enabled", "target", "target_namespace", "active_count", "max_active"}`, and (spec 0058) `"box_tokens_enabled"`, `"watch_default_enabled"`, `"watch_available"`, `"tty_transport"` |
| `GET /workbench/boxes?agent_id&status&limit` | | `{"boxes", "count", "limit", "live_enabled", "active_count", "filters"}`, the newest first |
| `POST /workbench/boxes` | `{"agent_id", "run_id"?, "dry_run"?, "template_id"?, "watch"?}` | `201` the detail below; `503 boxes_disabled`, `409 no_box_configured`, `target_not_attached`, `too_many_boxes` |
| `GET /workbench/boxes/<id>?after_seq&limit` | | `{"box", "events", "last_seq", "more", "live_enabled", "refresh_error"}`: the events after `after_seq`, to follow it |
| `POST /workbench/boxes/<id>/exec` | `{"command"}` or `{"note"}` | `{"box", "events", "exit_code", "duration_ms"}`; `400 command_refused`, `409 box_not_running` |
| `POST /workbench/boxes/<id>/stop` | `{}` | the detail, `stopped`; `409 box_ended` |
| `POST /workbench/connectors/<id>/execute` | `{"action", "params"?}` | `{"connector_id", "kind", "action", "status", "http_status", "latency_ms", "reason", "data", "truncated"}` |

**Grants:** where facts-db's roles exist, `facts_loader` gets `SELECT, INSERT, UPDATE` on `loop.box_executions` and `SELECT, INSERT` on `loop.box_events` (and its sequence); `facts_reader` gets `SELECT` on `loop.box_executions` only, never the events.

## Usable boxes: the box token, the terminal and the watch

Spec 0058 ([spec](../../docs/specs/0058-usable-agent-boxes-image-token-tty-and-watch.md)); the image itself is [`services/agent-box`](../agent-box/README.md). Every setting is off by default, and none adds a table or a column.

| Setting (`serve`'s environment) | Meaning |
|---|---|
| `LOOP_ENGINE_BOX_TOKENS=1` | a live launch mints the box's token ([`box_auth.py`](src/loop_engine/box_auth.py)) into Secret `<job>-token`, mounted as a read-only projected file (mode 0400) at `/var/run/secrets/central-hub/box-token`; loop-engine's Role needs `create` and `delete` on `secrets` in the box namespace |
| `LOOP_ENGINE_BOX_TOKEN_SECRET` | the token key, at least 32 characters and never the bearer token; without it, a key derived from the bearer token; with tokens on and neither, `serve` exits 2 |
| `LOOP_ENGINE_BOX_TOKEN_TTL_SECONDS` | a token's life, 60 to 14,400 (default 1800) |
| `LOOP_ENGINE_BOX_TTY` | `off` (default), `k8s` (the pod's exec with stdin and a tty; needs live boxes) or `local` (a PTY on this machine, loopback only, for development and CI); also the watch relay's transport |
| `LOOP_ENGINE_BOX_TTY_SHELL` | `local`'s shell (default `/bin/sh`) |
| `LOOP_ENGINE_BOX_WATCH_IMAGE` | the watch sidecar's image, pinned by digest; without it a launch with `"watch": true` is `409 watch_unavailable` |
| `LOOP_ENGINE_BOX_WATCH=1` | every launch adds the sidecar unless its body says `"watch": false` |
| `LOOP_ENGINE_BOX_WATCH_TARGET` | `local`'s sidecar address, loopback only (default `127.0.0.1:7681`); `k8s` uses the pod's `portforward` (the Role needs `create` on `pods/portforward`) |

A box token (`Authorization: Bearer chbx1...`) reaches only its own box's `POST .../heartbeat` and `POST .../events` (`{"lines": [{"kind": "stdout" | "stderr", "line"}]}`), `GET /workbench/boxes/<its id>` and `GET /runs/<its run id>`, each by its scope; anything else is `403` with a `box_token_*` code, and an expired, revoked or forged token, or one whose box has ended, is `401`. The admin token never posts a box's heartbeat or events.

| Route (admin token) | Body | Answer |
|---|---|---|
| `POST /workbench/boxes/<id>/tty` | `{"cols"?, "rows"?}` | `201 {"session"}`; `503 tty_disabled`, `409 box_not_running`, `too_many_sessions` (2 a box, 8 in all) |
| `GET /workbench/boxes/<id>/tty/<sid>` with `Upgrade: websocket` | | the RFC 6455 relay ([`box_tty.py`](src/loop_engine/box_tty.py), [`ws.py`](src/loop_engine/ws.py)): binary frames are stdin and output, text frames `{"type": "input" \| "resize", ...}`, a last `{"type": "exit", "exit_code", "reason"}` |
| `GET /workbench/boxes/<id>/tty/<sid>?after&wait_ms` | | `{"session", "output_b64", "offset", "next_offset", "closed", "truncated"}` |
| `POST /workbench/boxes/<id>/tty/<sid>` | `{"input"?, "cols"?, "rows"?}` | `{"session"}`; `409 session_closed` |
| `DELETE /workbench/boxes/<id>/tty/<sid>` | | `{"session"}`, closed |
| `GET /workbench/boxes/<id>/watch?snapshot=1` | | `{"box_id", "enabled", "status", "bind", "port", "detail", "snapshot_b64"}`; with `Upgrade: websocket`, the sidecar's output, read-only ([`box_watch.py`](src/loop_engine/box_watch.py)) |

A session closes when its terminal ends, on `DELETE`, after 300 s idle or an hour, or when its box stops; its opening and closing (never a key typed) are lifecycle lines of the box.

## Operational loops and the scheduler

Spec 0047. The three graphs above marked G-Exec, G-Recover and G-Contradict are script nodes, asks and ends only: each script is a deterministic check in [`src/loop_engine/operational.py`](src/loop_engine/operational.py) over the stores, run by `OpsExecutor`, which the dispatcher puts in front of every run's script executor (`Dispatcher(..., work_factory=...)`; `serve` passes its task board, runtime facts and checkpoint store). A run spends no token; a check without its store is BLOCKED. A dry run reads the stores and changes nothing (`"applied": false`), its task DAG walking the later waves as if the earlier were done; a live run (`--allow-live-workbench`) moves sub-tasks and the parent on the board, resumes or restarts the failed run, and appends superseding facts. Their inputs: `parent_task_id` and `max_parallel` (1 to 16, default 3); `failed_run_id` and `wait_seconds` (0 to 300, default 30); `subject` and `predicate`, both optional.

`serve --enable-scheduler` (or `LOOP_ENGINE_ENABLE_SCHEDULER=1`; needs `--graphs-dir`) starts [`src/loop_engine/scheduler.py`](src/loop_engine/scheduler.py)'s thread, a tick every `--scheduler-tick-seconds` (default 15). It starts each enabled trigger in `loop.scheduled_triggers` (or the `--db` file's `scheduled_triggers`) whose `next_run_at` has come, claimed by compare and set on that column, so a firing starts one run however many ticks or servers race for it; its run id is `sch-<id>-<UTC time>`, its inputs and mode the trigger's `payload` (`{"inputs", "dry_run"}`, a dry run unless it says false). Off, nothing starts on its own and `GET /workbench/schedules` says `scheduler_enabled: false`; Run Now still starts a trigger's run.

```mermaid
flowchart TD
    T["tick, every tick_seconds"] --> Q["read up to 20 enabled triggers whose next_run_at is due"]
    Q --> C{"compare and set: next_run_at to now plus interval"}
    C -->|"another tick won"| N["skip this firing"]
    C -->|"claimed"| S["start through the dispatcher, run id sch-ID-UTC time"]
    S --> G{"POST /runs checks: live rule, pressure, slots"}
    G -->|"started"| R["last_run_id kept"]
    G -->|"403 live off, 503 pressure, 429 full"| E["last_error kept, the next firing tries again"]
```

*In words:* each tick claims every due trigger by compare and set, so one firing starts one run, and starts it as `POST /runs` would: a dry run unless the payload says `"dry_run": false` and serve runs live, a refusal (`429` when every slot is taken) kept in `last_error` and never retried before the next firing.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/schedules` | | `{"scheduler_enabled", "tick_seconds", "dispatch_enabled", "schedules", "count"}` |
| `POST /workbench/schedules` | `{"name", "graph_id", "interval_seconds", "agent_id"?, "payload"?, "enabled"?}` | `201 {"schedule"}`; `graph_id` a file name or a graph id in `--graphs-dir` (`400` otherwise); `503` without `--graphs-dir` |
| `PATCH /workbench/schedules/<id>` | the fields to change | `{"schedule"}` |
| `POST /workbench/schedules/<id>/trigger` | `{}` | `202 {"schedule", "run_id", "status"}`, or `POST /runs`' refusal, kept in `last_error` |
| `DELETE /workbench/schedules/<id>` | | `{"deleted": true, "schedule_id"}` |

Each change and Run Now is a `schedule` row of the change trail. **Grants:** `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on `loop.scheduled_triggers`; `facts_reader` `SELECT` only.

**Spec 0048's four loops.** Built the same way, each in `operational.py`; saga-compensate, ontology-evolve and topology-route (when `apply` is `true`) pause at `owner_approval` before they write, and each drafts its plan with a sha256 and drafts it again before applying, writing nothing (and asking again, once) when the stores moved under it. The dispatcher also takes `workbench_factory` (`serve` passes its workbench store).

| Graph | Inputs | What it writes, live and approved | Ends |
|---|---|---|---|
| `saga-compensate.json` (G-Saga) | `failed_run_id` (FAILED, ABORTED or UNKNOWN) and/or `parent_task_id` | the plan in reverse (the parent, then the sub-task waves backwards), applied only while the failed run keeps the status it was approved with, in one board transaction expecting each task's planned version (any change meanwhile undoes it whole): each in-flight sub-task released and back to `ready`, the parent from `review` to `in_progress`, a comment on each (done work kept and flagged), the failed run's `status` fact superseded by `compensated`; then the invariants checked | `compensated`, `nothing_to_compensate`; aborts `saga_unreadable`, `compensation_rejected`, `saga_changed`, `invariant_broken` |
| `ontology-evolve.json` (G-Onto) | `min_count` (default 2), `create_task` (`false` for none) | a `/work` task with the additive patch (new kinds, new many-valued predicates, widened domains) to apply by pull request; `ontology.json` is never written | `proposed`, `ontology_current`; aborts `facts_unavailable`, `patch_invalid`, `proposal_rejected`, `facts_changed` |
| `graph-evolve.json` (G-Evolve) | `limit` (1 to 50), `graph_id`, `min_runs` (default 3) | a `/work` task listing bounded changes (`low_pass_rate`, `unstable`, `excessive_rounds`, `noisy_judge`); no graph file is written; no ask | `recommended`, `graphs_healthy`; abort `telemetry_unavailable` |
| `topology-route.json` (G-Topology) | `apply` (`true` to ask and apply), `limit` | each agent's `primary_model` and `fallback_model` set to its lane's (fast, heavy, verify), scored reliability x health x speed; the change trail names `loop-engine` | `routing_applied`, `routing_recommended`; aborts `no_usable_model`, `workbench_unavailable`, `routing_rejected`, `routing_changed` |

**Spec 0050: execution made real.** Three checks no longer stop at a shape:

- **`plan-decompose-loop` puts its plan on the board.** Its plan is `inputs.plan` (a JSON string) or, when there is none, the last fenced ```` ```json ```` block of a worker's reply holding `{"title", "description"?, "tasks": [{"key", "title", "description"?, "acceptance"?: ["..."], "owner"?, "depends_on"?: ["<key>"], "priority"?, "graph"?: "<file>.json"}]}` (1 to 50 tasks, keys unique, every dependency a key of the plan, no cycle, no credential-shaped text). `dag_check` (`task_dag_valid`) checks it (a live run with no plan FAILs it, so the loop reworks or aborts `not_feasible`; a dry run of the stub planner walks on). After the owner's sign-off, the deliver node (`publish_task_graph`) creates, in one board transaction, an epic `plan-<10 hex of the run id>` and its sub-tasks `<epic>-<key>` (status `ready`, linked to the run, labelled `loop:plan-decompose` and `graph:<file>` when named) with their `depends_on`, and the receipt's `delivery` lists them. The ids come from the run id, so a delivery tried again creates nothing (`already_delivered`); a dry run creates nothing and lists `would_create`; a live delivery that cannot be applied FAILs the run at that node, and a resume tries it again. The runner calls a script executor's `deliver(request, action)` when it has one; one without (the CLI's) ends as before.
- **`task-dag-execute` starts child runs.** With `dispatch_child_runs` `true` (live), `dispatch_wave` starts, for each ready sub-task up to `max_parallel` open, a live child run through the dispatcher (`POST /runs`' path, so its `max_concurrent` and pressure gate decide; a `429` or `503` leaves the task `ready`, reported in `refused`, and stops that wave) of the task's `graph:<file>.json` label or `child_graph`, run id `dag-<20 hex of the run and task ids>` and inputs `task_id`, `parent_task_id`, `goal` and `dag_run_id`; only then is the task moved to `in_progress` with that `run_id` (`run_linked`). `verify_wave` waits up to `wait_seconds` (default 30) while a child runs, then moves each linked task by its child's end: DELIVERED to `done`, FAILED or ABORTED to `blocked`, a comment naming the run; a child still going falls back to the ask. A dry run starts nothing and lists `would_start`.
- **`scheduled-eval-loop`'s `eval_passk` measures.** Over the 50 most recently changed runs, those ended (DELIVERED, FAILED, ABORTED, UNKNOWN) in the last `window_days` (default 7), live only unless `include_dry_runs` is `true`, and of another graph than the eval's own, it answers per graph `n`, `c` (DELIVERED), `pass_at_1` (c/n), `pass_at_k` (1 - C(n-c,k)/C(n,k)) and `pass_hat_k` (C(c,k)/C(n,k), the unbiased pass^k; both null below k runs) for `k` (default 3). A regression is a graph whose pass^k (pass@1 below k runs) is more than `tolerance` (default 0.1) below the baseline: `inputs.baseline` (a JSON object of graph id to 0..1), else the last delivered eval run's own numbers. PASS with none, FAIL with any (the KEEP_BASE judge still compares).

**The open-weight lane.** A provider's `lane` is `api` (the default), `open_weight_fast` or `subscription` (an `acpx_harness` provider's, always, and only its). Each live `/chat` turn and live run step answers `latency_ms` and `tokens_per_sec` (output tokens over the call's wall time) and keeps them on its model (`latency_ms`, `tokens_per_sec`, `measured_at`) and `tokens_per_sec` on its provider, which `GET /workbench/providers` and `/workbench/models` answer.

## The graph-engineering runtime

Spec 0056 ([the spec](../../docs/specs/0056-graph-engineering-runtime-execution-and-saga.md)). What changed in how the loops run:

| Part | Where | What it does |
|---|---|---|
| The planner's schema | `providers.PLANNER_INSTRUCTIONS`, `operational.normalize_plan` | A planner node (agent `planner`, or a node named `decompose` or `plan`) is told to end with a fenced `{"epic_title", "description", "tasks": [{"id", "title", "role", "capabilities", "depends_on", "acceptance_criteria"}]}`; `deliver_plan` puts it on the board, a task's role and capabilities as `role:` and `cap:` labels. With `inputs.start_dag` it then starts `task-dag-execute` on the epic with child runs |
| Parked runs | `runner.ParkRun`, `Dispatcher.wake_parked` | `task_dag_verify` and a trial suite's `eval_passk` park the run `WAITING_CHILDREN` (no slot, no lease) while children it started go on; each run that stops wakes the parked runs whose children stopped, and `serve` does so at its start. A child paused on a question blocks its sub-task, the question named |
| Concurrency | `dispatch.serve_concurrency` | `--max-concurrent-runs`, else `LOOP_ENGINE_MAX_CONCURRENT_RUNS`, else 8, from 1 to 64. The c1 chart's own `maxConcurrentRuns` is the owner's to raise (OWN-G4) |
| Parents and assignment | `loop.runs.parent_run_id`, `OpsExecutor._assignment` | Every child names its parent. A child's inputs carry `assignee_agent_id` (the task's assignee, or the active agent whose skills, tools, model capabilities and role cover the task's `cap:` labels, ranked by spec 0062 by skills and then reliability: `(ok + 1) / (outcomes + 2)` over the newest 50 runs' steps naming the agent and the ended runs started for it, 0.5 with no history, an agent below 0.3 over at least 3 outcomes last), `required_capabilities`, `agent_selection` and `agent_reliability`; a live worker runs as the assignee unless it judges the same graph |
| The repo gate | `repo_gate.RepoGate`, `serve --repo-gate-config FILE` (or `LOOP_ENGINE_REPO_GATE_CONFIG`), with `--allow-live-workbench` | `{"root", "checks": {"repo_gate": [["python3", "-m", "pytest", "-q"]]}, "worktree"?, "timeout_seconds"?}`: allowlisted programs, never a shell, `git` read-only only, run in a detached worktree at `inputs.head_sha` or HEAD, admitted by `PolicyGate.admit_tool`; PASS, FAIL or BLOCKED with an evidence receipt |
| Real pass@k | `OpsExecutor._eval_trials` | `inputs.suite` (a JSON list of at most 10 `{"graph", "inputs"?, "id"?}`), `trials` and `k` (at most 10), `trials_dry_run`: n child trials a task, grouped by the task's inputs sha256; `c` counts autonomous deliveries, `assisted` those after a person's answer; pass@k, pass^k and `p_hat_pow_k` |
| Ingested facts | `OpsExecutor._ingest_facts`, `RuntimeFactsStore.ingest_facts` | The `ingest_facts` delivery: the measured eval result, `inputs.facts` or a worker's fenced `{"facts": [...]}`, all or none, deduplicated by content |
| Worker tools | `worker_tools.py` | A live worker whose agent is granted `<connector>.<action>` (or `<connector>.*`) of a bound connector gets those reads as structured tools; each call through `PolicyGate.admit_tool` and `ConnectorExecutor`, an unknown or ungranted one refused, at most 4 rounds and 4 calls a round |
| The effect ledger | `loop.effect_ledger`, `CheckpointStore.record_effect`, `GET /runs/<id>/effects?limit=` | Every child run, created task, asserted fact, connector call, repo gate and rollback receipt of a run, append-only but for marking an applied effect compensated once. **Grants:** `facts_reader` `SELECT`; `facts_loader` `SELECT, INSERT, UPDATE` |
| Saga rollback | `OpsExecutor._ledger_plan`, `_ledger_rollback`, `Dispatcher.cancel_run` | saga-compensate given a failed run cancels its child runs still going (ABORTED, outcome `cancelled`) and the tasks it created that are not done, marks each compensated by an immutable `rollback` receipt in the saga run's ledger |
| Fork | `Dispatcher.fork`, `POST /runs/<id>/fork` | `{"step": N, "run_id"?, "start"?}`: a new run with the source's settled steps 0 to N copied and `forked_from_run_id` and `forked_from_step` in its inputs, resumed from N + 1 (`202`), or left FAILED to resume later (`201`); the source never changes |

## Skill sources

Spec 0049. Beside the pinned jonhill90/skills catalog, an admin registers where else skills may come from, in `loop.skill_sources` (or the `--db` file's `skill_sources`), through [`src/loop_engine/skill_sources.py`](src/loop_engine/skill_sources.py): a `git_marketplace` (a repository listing plugins or skills) or a `plugin_repo` (one plugin or skill), each an `https` `repo_url` to a named public host (never http, loopback, a cluster Service, a private name such as `.local` or `.internal`, or an address literal; no user, password, query or fragment) and an optional `ref` (a branch, tag or commit; no `..`); or a `custom_skill`, its SKILL.md text in `skill_markdown` (at most 65,536 characters) and no URL or ref. Registering fetches nothing, and nothing a source holds may look like a key: the name, description, URL, ref (a 7 to 40 character lower-case hex commit is allowed) and every word of a skill's text are checked, and a private key block or a credential is refused (`400`). `kind` is fixed once made.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/skill-sources` | | `{"skill_sources", "count"}`, by name, at most 200 |
| `POST /workbench/skill-sources` | `{"name", "kind", "repo_url"?, "ref"?, "description"?, "skill_markdown"?, "enabled"?}` | `201 {"skill_source"}` and a `Location` |
| `PATCH /workbench/skill-sources/<id>` | any of `name`, `repo_url`, `ref`, `description`, `skill_markdown`, `enabled` (never `kind`) | `{"skill_source"}` |
| `DELETE /workbench/skill-sources/<id>` | | `{"deleted": true, "source_id"}` |

A source is `{"source_id": "src-<16 hex>", "name", "kind", "repo_url", "ref", "description", "skill_markdown", "enabled", "created_by", "created_at", "updated_at"}`; `created_by` is the `X-Central-Hub-Actor` that made it. Each create, change and deletion is a `skill_source` row of the change trail. **Grants:** `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on `loop.skill_sources`; `facts_reader` `SELECT` only.

## Studio dashboards

Spec 0080 ([the spec](../../docs/specs/0080-mcp-gateway-proxy-studio-persistence-and-cloudflare-ui-pin.md)). The web app's `/studio` workspace (pages of widget cards) kept on the server, so a dashboard built at one desk opens at another and on a phone: `loop.studio_dashboards` (or the `--db` file's `studio_dashboards`), through [`src/loop_engine/studio_dashboards.py`](src/loop_engine/studio_dashboards.py). A dashboard is `{"id", "name", "payload", "updated_by", "created_at", "updated_at"}`: `id` a slug, `name` one line of at most 120 characters, `payload` an object whose `pages` is 1 to 12 page objects of at most 40 card objects each, at most 8 levels deep and 256 KiB as UTF-8 JSON, with no string in it (key or value) shaped like a key (`looks_like_a_key`; `400`, never echoing it). `updated_by` is the last writer's `X-Central-Hub-Actor`, else `api`. A `PUT` replaces the whole dashboard (the last save wins); at most 100 are kept.

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/studio/dashboards` | | `{"dashboards", "count"}`: each one's `id`, `name`, `updated_by`, `created_at`, `updated_at` and `payload_chars`, never its payload, the last saved first |
| `GET /workbench/studio/dashboards/<id>` | | `{"dashboard"}`, with its payload; `404` when there is none |
| `PUT /workbench/studio/dashboards/<id>` | `{"name", "payload"}` (and `id`, the path's) | `201 {"dashboard"}` when created, `200` when replaced |
| `DELETE /workbench/studio/dashboards/<id>` | | `{"deleted": true, "id"}` |

**Grants:** `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on `loop.studio_dashboards`; `facts_reader` none.

### Box templates

Spec 0050. An admin builds reusable agent boxes on `/agents`, kept in `loop.box_templates` (or the `--db` file's `box_templates`) through [`src/loop_engine/box_templates.py`](src/loop_engine/box_templates.py): a unique `name`, a `base_image` pinned by `@sha256:` digest, an argv `command` (default `["sleep", "1800"]`; never a shell or an interpreter given `-c`/`-e`, no shell metacharacter (`;`, `|`, `&`, `$`, a backtick, `<`, `>`, a backslash or a line break), nothing shaped like a key), `cpu_millicores` 100 to 4000 (500), `memory_mb` 128 to 8192 (512), `ephemeral_mb` 128 to 10240 (1024), `timeout_seconds` 60 to 7200 (1800), an `egress_policy` and up to 16 `connector_ids`. A box built from one has its image and command, requests equal to limits, its disk as the ephemeral-storage limit and `/workspace` size, its timeout as the Job's deadline, and its egress policy: `deny_all` (no egress rule, not even DNS), `loop_engine_only` (DNS and loop-engine, the default) or `https_allowlist` (DNS, loop-engine and TCP 443 to any global address, every private, shared, loopback and link-local range excepted; the 1 to 16 public hosts it names, never an address or a private name, are in the `hub-box/allowed-hosts` annotation and `HUB_BOX_ALLOWED_HOSTS` for an egress proxy, because a NetworkPolicy cannot name a host).

| Route | Body | Answer |
|---|---|---|
| `GET /workbench/box-templates` | | `{"box_templates", "count"}`, by name, at most 200 |
| `POST /workbench/box-templates` | `{"name", "base_image", ...the fields above?}` | `201 {"box_template"}` and a `Location`; `409` for a name taken |
| `POST /workbench/box-templates/preview` | the same and `"agent_id"?` | `{"agent_id", "image", "image_pinned", "command", "egress_policy", "loop_namespace", "manifest_yaml", "checklist", "checks_passed", "checks_total"}`; nothing is kept |
| `PATCH /workbench/box-templates/<id>` | any of the fields | `{"box_template"}` |
| `DELETE /workbench/box-templates/<id>` | | `{"deleted": true, "template_id"}` |

A template is `{"template_id": "bt-<16 hex>", "name", "description", "base_image", "command", "cpu_millicores", "memory_mb", "ephemeral_mb", "timeout_seconds", "egress_policy", "allowed_hosts", "connector_ids", "created_by", "created_at", "updated_at"}` (`command`, `allowed_hosts` and `connector_ids` are arrays). `POST /workbench/boxes` takes an optional `"template_id"` (`404` for none such) and builds the box from it; the box's `command_summary` names the image and argv. Each create, change and deletion is a `box_template` row of the change trail. **Grants:** `facts_loader` `SELECT, INSERT, UPDATE, DELETE` on `loop.box_templates`; `facts_reader` `SELECT` only.

### Starter seed

Spec 0053. An empty workbench stays empty: `migrate`, `serve` and the web app's pages never write a row. An admin who wants a starting point runs [`src/loop_engine/starter_seed.py`](src/loop_engine/starter_seed.py) once:

```
uv run loop-engine seed-starter --pg-dsn-env --dry-run   # what it would write; writes nothing
uv run loop-engine seed-starter --pg-dsn-env --json      # or: --db FILE for a SQLite workbench file
```

| Table | Rows | What they are |
|---|---|---|
| `box_templates` | `python-research`, `node-web-builder`, `ops-readonly` | Python 3.12 slim (PyPI only), Node 22 slim (npm only) and Debian 12 slim (loop-engine only), each pinned by the digest the web app's Box Builder presets use |
| `skill_sources` | `jonhill90/skills` | The skills marketplace, at the commit `skills_catalog.json` pins |
| `workbench_providers` | `anthropic-acpx`, `openai-acpx`, `ollama-local` | Two subscription harnesses through the pull queue and a loopback Ollama, all turned off, none with a `secret_ref` or `key_hint` |
| `workbench_models` | `claude-subscription` | Spec 0062: the starter agents' default primary model, on the `anthropic-acpx` harness, which stays off until an admin turns it on |
| `workbench_agents` | `planner`, `reviewer`, `builder`, `researcher`, `synthesizer`, `operator` | Every agent a bundled graph's workers and judges name, as `draft` with `claude-subscription` as primary model, so every bundled graph passes `check_live_graph` on a seeded workbench (spec 0062); move them out of draft, or pick another model, on `/agents` |
| `scheduled_triggers` | `Nightly eval (dry run)` | `scheduled-eval-loop.json` every 86400 s, turned off, its payload `{"inputs": {}, "dry_run": true}` |
| `work_tasks` | `starter-connect-a-provider`, `starter-pick-agent-models`, `starter-first-dry-run`, `starter-review-nightly-eval` | The starter plan on `/work`, labelled `starter`, each citing the document it comes from |

Every row is checked by its store's own rules and refused if any value looks like a key, then written with `INSERT ... ON CONFLICT DO NOTHING` in one transaction, so a second run writes nothing and a row an admin has since changed is left as it is. A row it writes gets one `created` row on the change trail (a task, its board event), actor `starter-seed`. Exit 0, 1 when the database refuses (nothing is written; for PostgreSQL, run `migrate` first) and 2 for a usage error. Tested in `tests/test_spec0053_starter_seed.py` on SQLite and PostgreSQL 16, which also proves `migrate` alone leaves the six tables empty.

## Actionable connectors, the approval queue, marketplace import and Paperclip

Spec 0059 ([the spec](../../docs/specs/0059-connectors-approval-queue-marketplace-and-paperclip.md)). Every part is standard library only; the new switches are off by default.

| Part | Where | What it does |
|---|---|---|
| Lab reads | `connector_reads.py` (with `connector_actions.py`, the parts every action is made of) | Three typed reads each for `proxmox` (`PVEAPIToken=`), `grafana` (Bearer), `opnsense` (HTTP Basic of `<key>:<secret>`), `keycloak` (Bearer; never a client secret), `openbao` (`X-Vault-Token`; `list_kv_keys` lists key NAMES from the KV v2 metadata path, never a value) and `kubernetes` (Bearer; the cluster CA from `LOOP_ENGINE_KUBERNETES_CA_FILE` or the pod's ServiceAccount CA); each answer cut to named fields and redacted |
| The approval queue | `connector_approvals.py`, `connector_approvals` (SQLite) and `loop.connector_approvals` | A write on an approval-gated connector is queued (`202 queued`, `data.approval_id`) and never run then; `POST /workbench/approvals/<id>/approve` runs it once (two compare-and-sets) with a receipt, `.../reject` closes it; a trigger allows only `pending -> approved/rejected -> executed/failed` and no delete. A run's write (`ready_pull_request` with `inputs.pr_connector`, a worker's granted write tool) is queued once by its run, and its approval is an `irreversible` `connector_call` effect of that run. **Grants:** `facts_loader` `SELECT, INSERT, UPDATE`; `facts_reader` none |
| c1 reachability | `reachability.py`, `c1_egress` on every connector of `GET /workbench/connectors` | `reachable`, `unreachable_from_c1` or `needs_egress_switch`, from the kind, the endpoint's host and this deployment's switches (`LOOP_ENGINE_BOX_NAMESPACE`, `LOOP_ENGINE_VAULT_BACKEND=openbao`, the egress proxy); no DNS, no socket |
| Marketplace import | `marketplace_import.py`, `POST /workbench/marketplace/import` | A registered, enabled skill source's manifest, from a host in `LOOP_ENGINE_MARKETPLACE_HOSTS` (default `github.com`), fetched once through `safe_request` (256 KiB, 10 s), checked, its items and capabilities listed; `install: true` writes one `workbench_plugins` row pinned to a full commit or the inspected `sha256`, with `plugin created` and `plugin executed` on the change trail |
| The egress proxy | `egress_proxy.py` | Only with `LOOP_ENGINE_VPS_EGRESS_PROXY` (else `HTTP_PROXY`; http to loopback or a cluster Service) and `LOOP_ENGINE_VPS_EGRESS_HOSTS` (host names) set: a listed name on one of `LOOP_ENGINE_VPS_EGRESS_PORTS` (default 3100, 20128, 18789) goes through the proxy (absolute-form http, or CONNECT for https); nothing else is proxied and no other SSRF rule changes |
| Paperclip | `paperclip.py`, `GET /workbench/paperclip/status`, `GET /workbench/paperclip/tasks` | A `paperclip` connector's five actions behind `LOOP_ENGINE_PAPERCLIP_ENABLED=1` (`503 paperclip_disabled` otherwise, no call); its two writes go through the queue; a tailnet endpoint without the proxy is `409 egress_not_allowed`; the tasks route's company defaults to `LOOP_ENGINE_PAPERCLIP_COMPANY_ID` |

Spec 0075 ([the spec](../../docs/specs/0075-omniroute-provider-over-vps-egress-proxy.md)) gives the same proxy to an `openai_compatible` model provider, OmniRoute on the VPS:

- **Save.** `check_base_url` accepts its base_url, `http` or `https`, only while `egress_proxy.proxy_for` allows the target: the proxy is set, the host is a name on `LOOP_ENGINE_VPS_EGRESS_HOSTS`, and the port is on `LOOP_ENGINE_VPS_EGRESS_PORTS`.
- **Chat and probe.** `workbench_chat.default_transport` (`ProviderCall.proxied`) and `default_probe` reach it through `egress_proxy.send`, with the same timeout, size cap and no redirect.
- **Without the proxy.** A chat turn is `409 egress_not_allowed`, a probe `not_connected` with that reason, and nothing is dialled.
- **The verdict.** `GET /workbench/providers` carries each provider's `c1_egress` (`reachability.provider_c1_egress`).
- **Unchanged.** No other kind is proxied, and every other host meets `safe_request`'s rules as before.

## Cloudflare, the approver and the actor on a chat turn

Spec 0078 ([the spec](../../docs/specs/0078-rex-chat-mcp-tools-cloudflare-connector-and-mcp-gateway-policy.md)):

| Part | Where | What it does |
|---|---|---|
| Cloudflare | `connector_cloudflare.py` (in `connector_exec.CATALOG`), kind `cloudflare` in both schemas | Reads `verify_token`, `list_zones`, `list_dns_records` and the write `upsert_dns_record` (Cloudflare's batch route: `posts` to make a record, `puts` with `record_id` to replace one), with the API token as `Authorization: Bearer` through `safe_request`. Its `endpoint_url` is pinned: `https://api.cloudflare.com` (with or without `/client/v4`, stored as `https://api.cloudflare.com/client/v4`) and no other host, port, scheme or path, not loopback and not the egress proxy, checked at save, at probe and at each call (a row saved elsewhere before the pin is `409 endpoint_not_allowed`), so the token is never sent elsewhere. A zone or record id is 32 lower-case hex digits; a record is A, AAAA, CNAME or TXT with content checked against its type. The write is `403 read_only_connector` on a read-only connector and queued on an approval-gated one. An `Action`'s `ids` names the parameters that are an upstream's opaque ids, which the queue's look-alike-key test passes (Cloudflare's 32-hex ids would fail it); every other parameter is tested |
| No self-approval | `connector_approvals.Approvals.approve` | An approve by the actor who requested the write (compared without case and without a surface prefix, `web:`, `mcp:`, `cli:`, `rex:` or `agent:`, so `mcp:alice` cannot approve as `web:alice`; `api` included; the row keeps each actor as given) is `403 self_approval_forbidden` and the row stays pending; a reject by the requester (a withdrawal) is allowed |
| The sender | `workbench_chat.run_workbench_chat(actor=)`, `chat_threads.append_turn` and `append_prompt` | `POST /workbench/chat`'s `X-Central-Hub-Actor` (the web app's `web:<user>`, hub-mcp's `mcp:<user>`, else `api`) is kept on the user message's `metadata.actor`. A thread's own row has no actor column: who created or renamed a thread is not recorded |

## Graph evolution, the composer and messages between runs

Spec 0057 ([the spec](../../docs/specs/0057-graph-evolution-composer-and-e2e.md)):

| Part | Where | What it does |
|---|---|---|
| Candidate graphs | `graph_evolve.py`, `OpsExecutor._evolve_candidate`, `_evolve_counterfactual` | graph-evolve turns each structural finding into a candidate graph (bounded `max_rounds` one higher, a noisy judge's explicit checklist, the id's version one higher) or checks `inputs.candidate`, by V01 to V08; then walks it with the real runner over the baseline's recorded runs on a throwaway in-memory store, every node answered from the run's own recorded verdicts (`ReplayExecutor`); a regression aborts. The `/work` ticket carries the candidate's JSON and a `loop-engine-graph-candidate/v1` comment. No graph file is written |
| Ontology versions | `ontology_evolve.py`, `ontology_versions` and `ontology_history`, `loop-engine ontology-versions` | A G-Onto patch becomes a whole document drafted against the ontology in force, validated (schema, version, backward compatibility), recorded `proposed`; `apply` puts it in force in one transaction (the one before superseded, its sha256 the rollback snapshot, an `ontology_change` effect within a run), `rollback` restores the one before. Both idempotent; a stale version is `409`. `ontology-evolve` applies with `inputs.apply` |
| Embeddings | `embeddings.py`, the RAG stores' `embedder` | Above, under Retrieval |
| Messages between runs | `agent_messages`, `CheckpointStore.send_agent_message`, `agent_messages`, `ack_agent_message`; `POST /runs/<id>/messages`, `GET /runs/<id>/messages`, `POST /runs/<id>/messages/<message_id>/ack` | A typed message (`request`, `reply`, `note`, `handoff`, `finding`) from one run to another with its agents, channel, reply and JSON payload; sent once by its id, acknowledged once by the run it is to, never deleted; an `agent_message` event on both timelines (never the payload). **Grants:** `facts_loader` `SELECT, INSERT, UPDATE`; `facts_reader` none |
| Messages while running (spec 0062) | `OpsExecutor._send_message`, `_read_messages` (script checks `send_message`, `read_messages`) | A running run's step sends a message to `inputs.peer_run_id`, refused (FAIL) unless that run is still going; another running run's step waits up to `inputs.wait_seconds` for its unacknowledged messages on `inputs.message_channel`, acknowledges each (a metadata-only `agent_message` ack event) and answers their ids, senders and types, never the payload. A dry run sends and acknowledges nothing. `tests/test_spec0062.py` runs two live runs that exchange one while both run |
| The Loop Composer | `composer.py`, `loop-engine compose`, `POST /graphs/compose` | A structured specification (name, goal, stages, bounds, deliver, escalate) to a graph checked by V01 to V08, written to a file, with a pull request draft (branch, title, body, the graph and its web fixture); `--commit-to` commits on a new local branch, `--push --yes` pushes. `POST /graphs/compose` returns the graph and the draft and writes nothing |
| New loop checks | `OpsExecutor._provenance_tags`, `_hook_static`, `_hook_rollback`, `_diff_scope` | provenance-loop's, hook-loop's and zeroshot-loop's deterministic checks; `hook_tests` is a repo gate check (`--repo-gate-config`'s `checks.hook_tests`) |
| Archiving an epic | `inputs.archive_epic` of saga-compensate | The ledger plan also holds the tasks the failed run's parent created, so rolling back a delivered plan's DAG run cancels the epic and its open sub-tasks; done work is kept |

The end-to-end test, `tests/test_wave5_e2e.py`, drives one goal through all of it on SQLite and PostgreSQL 16.

## Change it

- **The format:** edit `JSON_SCHEMA` in `src/loop_engine/schema.py`, then regenerate the published copy with `PYTHONPATH=src python3 -m loop_engine schema > schemas/graph.schema.json`. `tests/test_schema.py` fails until the two agree, and checks the result with jsonschema.
- **A check:** edit `src/loop_engine/validator.py` and add a test in `tests/test_validator.py` that a mutation of a starter graph fails with exactly that check's code.
- **The engine:** a node kind's behaviour is a `_<kind>` method of `_Run` in `src/loop_engine/runner.py`; a risk rule is a row of `RULES` in `src/loop_engine/risk.py`; a model path is a new `NodeExecutor` in `src/loop_engine/providers.py`. Add a test in `tests/test_runner.py`, `test_risk.py` or `test_providers.py` with the scripted executors in `tests/fakes.py`; no test calls a model.
- **The checkpoint tables:** change `SCHEMA` in `src/loop_engine/checkpoint.py`, `sql/loop_schema.sql` and the statements in `src/loop_engine/pg_checkpoint.py` together; `tests/test_checkpoint.py`, `tests/test_loop_schema_pg.py` and `tests/test_pg_checkpoint.py` fail until they agree. Keep every statement of `sql/loop_schema.sql` safe to run again (`IF NOT EXISTS`, `OR REPLACE`, a CHECK dropped `IF EXISTS` and added again; `tests/test_migrate_and_facts_emit.py` runs it twice). Add a column to an existing table with `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` below its `CREATE TABLE`, never inside it, and to `ADDED_COLUMNS` in `checkpoint.py` in the same order, so a new and an upgraded database match (`tests/test_c3n_guards_and_supervisor.py` migrates over `tests/loop_schema_before_0028.sql`), and copy the file to `services/mcp/tests/loop_schema.sql` below its two-line header: CI's `docs` job fails until they match, and a column hub-mcp reads (`services/mcp/src/hub_mcp/loops.py`) changes there too.
- **A graph:** add a file to `graphs/`, and its topology to `services/web/tests/fixtures/loop-graphs/` (CI's `docs` job compares them); `tests/test_validator.py::test_there_are_nineteen_starter_graphs` names them all (nineteen since spec 0057; rename it, and `tests/test_spec0040.py`'s count test, when the count moves; `loop-engine compose` writes a new one from a specification, with its fixture), regenerate the web app's copy with `python3 -I scripts/sync_bundled_graphs.py` and move the counts in the web app's tests, and CI validates and dry-runs every one (exit 0, or 3 when it stops at an ask by design: a high-risk change, or an owner's sign-off on its happy path). A worker or judge may name its workbench `agent` for live runs. Test its routes in `tests/test_graph_catalog.py`.
- **The guards:** `src/loop_engine/pressure.py`, `reclaim.py` and `stall.py` are pure, their probes injected; the dispatcher's use of them is in `dispatch.py`. Tested in `tests/test_c3n_guards_and_supervisor.py`, and the reclaim and pressure routes in `tests/test_reclaim_and_pressure_api.py`.
- **The API or the emitter:** `src/loop_engine/api.py`, `src/loop_engine/dispatch.py` and `src/loop_engine/facts_emit.py`, standard library only, tested in `tests/test_api.py`, `tests/test_cli_run_and_dispatch.py`, `tests/test_graph_catalog.py` and `tests/test_migrate_and_facts_emit.py`.
- **The builder:** `src/loop_engine/cli_builder.py`, tested in `tests/test_cli_builder.py` and, bound by `run` across processes, `tests/test_cli_run_and_dispatch.py`, with a mock builder script in real git repositories and a loopback mock of OmniRoute; a test never pushes or calls a model.
- **The policy gate:** `src/loop_engine/policy_gate.py`, and `PgUsageLedger` in `src/loop_engine/pg_checkpoint.py`, tested in `tests/test_policy_gate.py` on SQLite and PostgreSQL 16. A ledger column changes in `SQLITE_USAGE_SCHEMA` and `sql/loop_schema.sql` together (`tests/test_checkpoint.py` compares them); `tests/loop_schema_before_0032.sql` is the file it migrates over.
- **Retrieval or the fetcher:** `src/loop_engine/rag_chunker.py`, `rag_store.py` and `safe_fetch.py`, and `PgRagStore` in `src/loop_engine/pg_checkpoint.py`, tested in `tests/test_rag_and_safe_fetch.py` on SQLite and PostgreSQL 16. A `rag_*` column changes in `SQLITE_RAG_SCHEMA` and `sql/loop_schema.sql` together (`tests/test_checkpoint.py` compares them); `tests/loop_schema_before_0033.sql` is the file it migrates over. A blocked network is a row of `BLOCKED_NETWORKS`; write an IPv4 block in short form (`10/8`), as CI's privacy check refuses a dotted address in `10/8` or `100.64/10`.
- **The workbench:** `src/loop_engine/workbench.py` (the checks, `SqliteWorkbenchStore`, the probe), `PgWorkbenchStore` in `src/loop_engine/pg_checkpoint.py` and the `/workbench/*` routes in `api.py`, tested in `tests/test_workbench.py` on SQLite and PostgreSQL 16. A `workbench_*` column changes in `SQLITE_WORKBENCH_SCHEMA` and `sql/loop_schema.sql` together (`tests/test_checkpoint.py` compares them); `tests/loop_schema_before_0035.sql` is the file it migrates over. The web app restates these checks in its own `src/lib/workbench-control.ts`; change both.
- **The harness queue and leases:** `src/loop_engine/harness_dispatch.py`, the two `harness_*` tables and the three `runs.lease_*` columns in `sql/loop_schema.sql`, `SQLITE_WORKBENCH_SCHEMA` and `checkpoint.ADDED_COLUMNS` (keep them the same; copy the SQL file to hub-mcp's tests), tested in `tests/test_spec0044.py` on SQLite and PostgreSQL 16, with the worker and a stub acpx end to end. The web app restates the checks in `src/lib/harness-workers.ts` and `src/lib/workbench-control.ts`.
- **The chat's threads:** `src/loop_engine/chat_threads.py`, the two tables in `sql/loop_schema.sql` and `SQLITE_WORKBENCH_SCHEMA` (keep them the same; copy the SQL file to hub-mcp's tests), tested in `tests/test_spec0043.py` on SQLite and PostgreSQL 16. The web app restates the checks in `src/lib/workbench-chat.ts`.
- **The chat or the resolver:** `src/loop_engine/workbench_chat.py` (the request check, the policy, the prompt, the kinds' requests and replies, the price, `WorkbenchChat` for `serve`) and `src/loop_engine/secret_resolver.py`, tested in `tests/test_workbench_chat.py` (with a transport that records each call, a loopback stub provider, and `serve` on SQLite and PostgreSQL 16) and `tests/test_secret_resolver.py`. The web app restates the request check and the refusal codes in `src/lib/workbench-chat.ts`; change both. A new env name for keys goes in `ALLOWED_ENV_EXACT` or under one of `ALLOWED_ENV_PREFIXES`, never a wildcard.
- **The knowledge graph:** `src/loop_engine/ontology.py`, `runtime_facts.py`, `graph_analyze.py`, `PgRuntimeFactsStore` in `pg_checkpoint.py`, the routes in `api.py` and the receipt facts in `dispatch.py`, tested in `tests/test_spec0041.py` on SQLite and PostgreSQL 16. After changing `ONTOLOGY`, regenerate the published copy with `PYTHONPATH=src python3 -c "from loop_engine.ontology import ontology_json; print(ontology_json(), end='')" > schemas/ontology.json` and copy it to `services/mcp/src/hub_mcp/ontology.json` and `services/web/src/lib/ontology.json`: the test and CI's `docs` job fail until all three agree. hub-mcp's `knowledge.py` and the web app's `src/lib/kg.ts` restate `graph_analyze.py`; change all three.
- **Skill sources (spec 0049):** `src/loop_engine/skill_sources.py`, the `skill_sources` table in `sql/loop_schema.sql` and `SQLITE_WORKBENCH_SCHEMA` (keep them the same; copy the SQL file to hub-mcp's tests) and its routes in `api.py`, tested in `tests/test_spec0049.py` on SQLite and PostgreSQL 16; `tests/loop_schema_before_0049.sql` is the file it migrates over.
- **Box templates (spec 0050):** `src/loop_engine/box_templates.py`, the argv and egress rules in `box_runner.py`, the `box_templates` table in `sql/loop_schema.sql` and `SQLITE_WORKBENCH_SCHEMA` (keep them the same; copy the SQL file to hub-mcp's tests) and its routes in `api.py`, tested in `tests/test_spec0050_boxes.py` on SQLite and PostgreSQL 16; `tests/loop_schema_before_0050.sql` is the file it migrates over.
- **Connectors, plugins or the box:** `src/loop_engine/workbench.py`, `marketplace.py`, `box_runner.py` and their routes in `api.py`, tested in `tests/test_spec0042.py` on SQLite and PostgreSQL 16. A new skills commit is a run of `scripts/sync_skills_catalog.py` (above); a new category is a line of its `CATEGORY`.
- **The operational loops or the scheduler:** `src/loop_engine/operational.py` (a new check is a `_<check>` method and a name in `OPS_CHECKS`) and `scheduler.py`, the `scheduled_triggers` table in `sql/loop_schema.sql` and `SQLITE_WORKBENCH_SCHEMA` (keep them the same; copy the SQL file to hub-mcp's tests), tested in `tests/test_spec0047.py` and (spec 0048's four graphs) `tests/test_spec0048.py` on SQLite and PostgreSQL 16; `tests/loop_schema_before_0047.sql` is the file it migrates over. The web app restates the schedule checks in `src/lib/schedules-control.ts`.
- **Spec 0057's parts:** `graph_evolve.py`, `ontology_evolve.py`, `embeddings.py`, `composer.py`, the messages and ontology versions in `checkpoint.py` (written once for both stores through `_q` and `_qtx`; `PgCheckpointStore` gives the PostgreSQL forms) and their routes in `api.py`, tested in `tests/test_spec0057.py` on SQLite and PostgreSQL 16, and end to end in `tests/test_wave5_e2e.py`.
- **A connector kind (spec 0078's `cloudflare` is the newest):** its name in `workbench.CONNECTOR_KINDS`, `CONNECTOR_PROBE_PATHS`, the SQLite CHECK and `_allow_new_connector_kinds`' test, and `sql/loop_schema.sql`'s two CHECKs (copy the file to hub-mcp's tests); its catalog as a module like `connector_cloudflare.py` added to `connector_exec.CATALOG`; and the web app's `CONNECTOR_KINDS`, `CONNECTOR_KIND_CHOICES`, labels, template, brand mark and pillar entry.
- **Spec 0059's parts:** `connector_actions.py`, `connector_reads.py` (a new read is an `Action` in its kind's table), `connector_exec.py`, `connector_approvals.py` (the `connector_approvals` table in `sql/loop_schema.sql` and `SQLITE_WORKBENCH_SCHEMA`, keep them the same; copy the SQL file to hub-mcp's tests), `reachability.py`, `egress_proxy.py`, `paperclip.py`, `marketplace_import.py` and their routes in `api.py`, tested in `tests/test_spec0059.py` on SQLite and PostgreSQL 16, with a stub transport, a loopback stub proxy and resolvers that name private addresses. The web app restates the catalog, the c1 rule and the proxy rule in `src/lib/workbench-control.ts` and `src/lib/c1-egress.ts`; change both.
- **The starter seed (spec 0053):** the rows are the constants at the top of `src/loop_engine/starter_seed.py`; each goes through its store's checks, so a new column or rule shows up in `tests/test_spec0053_starter_seed.py`. Keep every row keyless and its id fixed, so a second run stays a no-op.
- **A dependency:** follow the runbook's "Refresh the lock" steps and add the package to [the component register](../../docs/standards/0001-components.md).

## Code

| File | What |
|---|---|
| `src/loop_engine/schema.py` | The vocabulary, the JSON Schema, its small evaluator and the typed model |
| `src/loop_engine/validator.py` | `validate_graph(data) -> list[ValidationError]`, `validate_file(path)`, checks V01 to V08 |
| `src/loop_engine/risk.py` | The risk facts from changed paths, and a diamond's YES or NO |
| `src/loop_engine/checkpoint.py` | `CheckpointStore`: runs, append-only steps and events, steer inbox, asks, the recovery frontier (SQLite) |
| `src/loop_engine/pg_checkpoint.py` | `PgCheckpointStore`: the same on PostgreSQL's schema `loop`, the per-run advisory lock, and `migrate`; `PgUsageLedger` on `loop.usage_ledger`; `PgRagStore` on the `loop.rag_*` tables; `PgWorkbenchStore` on the `loop.workbench_*` tables; `PgWorkStore` on `loop.work_tasks` and `loop.work_events`; `PgRuntimeFactsStore` on `loop.runtime_facts`; the only module that imports psycopg |
| `src/loop_engine/policy_gate.py` | `PolicySpec`, `narrow_policy`, `PolicyGate` and `usage_write_gaps`, `SqliteUsageLedger`, `GatedProvider`, `truncate_disclosed` (spec 0032) |
| `src/loop_engine/rag_chunker.py` | `chunk_document`: deterministic overlapping token windows and the document's `content_sha256` (spec 0033) |
| `src/loop_engine/rag_store.py` | `SqliteRagStore`, the hybrid ranking (`0.6` vector, `0.4` text), `vector_search_ok` and its `fallback_reason`, the citation trail (spec 0033) |
| `src/loop_engine/safe_fetch.py` | `validate_public_ip` and `safe_fetch`: one resolution, a connection pinned to the checked address, no redirect, a capped body (spec 0033); `safe_request`, the same with a `POST` body and headers (spec 0038) |
| `src/loop_engine/operational.py` | `OpsExecutor`: the deterministic checks of task-dag-execute, error-recovery and contradiction-resolve (spec 0047), and saga-compensate, ontology-evolve, graph-evolve and topology-route (spec 0048); plan-decompose's plan check and delivery, task-dag-execute's child runs and scheduled-eval's pass@k (spec 0050) |
| `src/loop_engine/graph_evolve.py` | `candidate_graph`, `check_candidate`, `ReplayExecutor` and `counterfactual`: G-Evolve's candidate graphs and their side-effect-free replay over recorded runs (spec 0057) |
| `src/loop_engine/ontology_evolve.py` | `proposed_version`, `validate_document`, `apply_version`, `rollback_version`: versioned ontology documents over the stores' `ontology_versions` (spec 0057) |
| `src/loop_engine/embeddings.py` | `HttpEmbeddingProducer`, `HashingEmbeddingProducer` and `producer_from_env` (spec 0057) |
| `src/loop_engine/composer.py` | `compose`, `write_graph`, `pr_draft`, `submit_pr`: the Loop Composer (spec 0057) |
| `src/loop_engine/starter_seed.py` | `seed_sqlite` and `seed_pg`: the keyless starter rows, written once with `ON CONFLICT DO NOTHING` (spec 0053) |
| `src/loop_engine/scheduler.py` | `Scheduler`: scheduled triggers, their routes' rules, the compare-and-set claim and the opt-in tick thread (spec 0047) |
| `src/loop_engine/workbench.py` | The workbench's checks, `SqliteWorkbenchStore`, `usage_summary` and the provider probe (`probe_provider`, `default_probe`) (spec 0035) |
| `src/loop_engine/secret_resolver.py` | `resolve_provider_secret` and `describe_provider_secret_status`: a provider's key from its `secret_ref`, at the call (spec 0038) |
| `src/loop_engine/workbench_live.py` | `WorkbenchLive`: the dispatcher's gated live executors, each worker and judge as its workbench agent (spec 0040) |
| `src/loop_engine/fault_localization.py` | `diagnose`: a run's stall and fault localization, its trusted and affected nodes and recovery frontier (spec 0040) |
| `src/loop_engine/workbench_chat.py` | `run_workbench_chat` and `WorkbenchChat`: one chat turn behind the policy gate, the four kinds' requests and replies, its price and ledger row (spec 0038), kept in its thread (spec 0043) |
| `src/loop_engine/harness_dispatch.py` | the subscription harnesses' pull queue on the workbench's store: workers, jobs, the atomic claim, leases, completion with a chat job's reply and usage row, the provider test (spec 0044) |
| `src/loop_engine/harness_worker.py` | `python -m loop_engine worker`: the standard-library pull worker that runs each job through acpx, the prompt on stdin (spec 0044) |
| `src/loop_engine/connector_actions.py`, `connector_reads.py`, `connector_approvals.py`, `reachability.py`, `egress_proxy.py`, `paperclip.py`, `marketplace_import.py` | Spec 0059: the action parts, the lab systems' reads, the approval queue, c1 reachability, the VPS egress proxy, the Paperclip catalog and marketplace import |
| `src/loop_engine/connector_cloudflare.py` | Spec 0078: Cloudflare's catalog (zones, DNS records, the approval-gated record upsert) |
| `src/loop_engine/context_builder.py` | the bounded, deterministic context put into every prompt: verified skills, relevant runtime facts, the ontology (spec 0044) |
| `src/loop_engine/chat_threads.py` | /chat's threads and their append-only messages on the workbench's store: the checks, the reads, the changes and `append_turn` (spec 0043) |
| `src/loop_engine/ontology.py` | `ONTOLOGY` (version 2.0), `ontology_json()` (`schemas/ontology.json`) and `validate_fact` (spec 0041) |
| `src/loop_engine/runtime_facts.py` | The runtime facts' checks, `SqliteRuntimeFactsStore` and `emit_run_receipt` (spec 0041); `PgRuntimeFactsStore` is in `pg_checkpoint.py` |
| `src/loop_engine/marketplace.py` | The pinned skills catalog (`skills_catalog.json`) and `marketplace(installed)` (spec 0042) |
| `src/loop_engine/box_runner.py` | `box_spec(agent, template=None)`: an agent's hardened Job and NetworkPolicy, their YAML and checklist (spec 0042); the argv keep-alive and `LOOP_ENGINE_NAMESPACE` (spec 0050) |
| `src/loop_engine/box_templates.py` | the box templates an admin builds on /agents: their checks, store and preview (spec 0050) |
| `src/loop_engine/graph_analyze.py` | `neighbors`, `shortest_path`, `blast_radius` and `contradictions` over a list of facts (spec 0041) |
| `src/loop_engine/facts_emit.py` | `facts_sql(store, run_id)`: a finished run's receipt as append-only SQL for the fact graph |
| `src/loop_engine/api.py` | `make_server`: the read and control API (`serve`), and the workbench's `/workbench/*` (spec 0035) with its chat (spec 0038) the task board's `/workbench/tasks/*` (spec 0039) and the knowledge graph's `/workbench/ontology`, `/workbench/facts` and `/workbench/rag/*` (spec 0041) |
| `src/loop_engine/work_store.py` | The task board's checks and rules and `SqliteWorkStore` (spec 0039); `PgWorkStore` is in `pg_checkpoint.py` |
| `src/loop_engine/repo_gate.py` | `RepoGate`: a live run's allowlisted, worktree-isolated, policy-gated repository checks (spec 0056) |
| `src/loop_engine/worker_tools.py` | A live worker's granted connector reads as structured tool calls, run fail closed through the policy gate and `connector_exec` (spec 0056) |
| `src/loop_engine/dispatch.py` | `Dispatcher`: `POST /runs` and `POST /runs/<id>/resume`, graphs from `--graphs-dir` only, runs on bounded threads; the collision check, pressure gate and `UNKNOWN` slots under its lock; `catalog()` for `GET /graphs`, `topology()` for `GET /graphs/<name>`; `reclaim()` for `POST /runs/<id>/reclaim` and `pressure_status()` for `GET /pressure` (spec 0031) |
| `src/loop_engine/pressure.py` | `check(probes, limits)`: the fail-closed pressure gate, and Linux `/proc` readers |
| `src/loop_engine/reclaim.py` | `assess(record, probes)`: whether an `UNKNOWN` run's slot may be freed, on evidence only, keyed by harness |
| `src/loop_engine/stall.py` | `assess_stall(events, threshold)`: moving, a new stall, an escalated stall, or unreadable |
| `src/loop_engine/cli_builder.py` | `CliBuilder`: a CLI builder in its own git worktree, its diff, its checkpoint commits, re-attaching on resume, and the delivered commit |
| `src/loop_engine/providers.py` | `NodeExecutor`, `OmniRouteAdapter`, `ScriptExecutor`, the git diff source, the dry-run stubs |
| `src/loop_engine/runner.py` | `run_graph`: pre-flight, the walk, parallel panels and joins, rounds, asks, resume, receipts |
| `src/loop_engine/cli.py` | `loop-engine validate`, `run`, `schema`, `migrate`, `emit-facts` and `serve` |
| `sql/loop_schema.sql` | The checkpoint tables, the usage ledger, the retrieval tables and the workbench tables as PostgreSQL 16 schema `loop`, safe to apply again |
| `schemas/graph.schema.json` | The published JSON Schema, draft 2020-12, generated |
| `graphs/` | The five starter graphs |
| `tests/` | pytest: the checks, the schema's agreement with jsonschema, the command line, a termination property over random graphs, the runner on scripted executors, the OmniRoute adapter against a loopback mock, the PostgreSQL schema, store and run lock on a real server, the CLI builder in real git worktrees, `run` with the builder across processes, `migrate` and `emit-facts` against `facts-db`'s tables (`tests/facts_db_tables.sql`), the API with `POST /runs` on loopback, and the two newer graphs and `GET /graphs` (`tests/test_graph_catalog.py`) |

## Step timing & bottleneck detection (W28-S2)

- `POST /api/v1/timings/span`: upsert a timing span (`span_id`, `run_id`, `wave_id`, `slice_id`, `step_name`, `category`, `started_at`, `ended_at`, `duration_ms`, `status`). Allowed categories: `intake`, `build`, `ci`, `review`, `deploy`, `wait`. Open/unmeasured spans keep `duration_ms: null` (never coerced to `0`).
- `GET /api/v1/timings/summary`: optional filters `run_id`, `wave_id`, `slice_id`. Returns per-category shares and flags `bottleneck: true` when unrounded share is `>= 40.0%`. Categories with `0` measured spans report `duration_ms: null` and `share_pct: null`.
- `GET /api/v1/speedrun` includes `timing_summary` from the step timing store (`null` when `step_timing_factory` is not configured).
- `LOOP_ENGINE_STEP_TIMING_DB`: optional SQLite path override for the step timing store (defaults to `--db` or `<tempdir>/step_timing.sqlite`).
