---
title: Run and test loop-engine
status: draft
kind: manual
trigger: before opening a pull request that touches services/loop-engine, when CI's loop-engine job fails, or when a dependency needs a new version
runner: anyone with a checkout, the owner or an agent lane
outcome: loop-engine's lock is checked, its tests pass (also on a hash-checked install), and the starter graphs validate; or its lock is refreshed with every pin at least 14 days old
needs: uv 0.10.10 (CI's version) and Python 3.11 or later
private-values: []
files: [services/loop-engine/pyproject.toml, services/loop-engine/uv.lock, services/loop-engine/requirements.txt, services/loop-engine/tests/, services/loop-engine/graphs/, .github/workflows/ci.yml, docs/standards/components.md]
last-tested: "2026-12-02, builder lane, steps 1 to 4 on a macOS checkout with uv 0.10.10 and Python 3.11; the lock refresh (steps 5 to 7) ran once to make the first lock"
superseded-by:
---

# Run and test loop-engine

`loop-engine` holds the agents' loop graphs and their static validator, in `services/loop-engine/` ([spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md)). It builds and tests from that folder and reads no other service's files ([AGENTS.md](../../AGENTS.md) rule 9). The graph format is in [its README](../../services/loop-engine/README.md). Steps 1 to 4 run the same checks as CI's `loop-engine` job ([`ci.yml`](../../.github/workflows/ci.yml)), apart from the job's network namespace, which needs Linux.

Every step with more than one command is one block in a subshell with `set -e`: the block stops at the first failed check, removes what it made, and ends with an `ok` line only when every check passed. Paste each block whole.

## Before you start

- `uv --version` prints `0.10.10`; `python3 --version` is 3.11 or later.
- Every command below runs in `services/loop-engine/`: `cd services/loop-engine`.
- Nothing here needs a secret, a server or a network connection after the packages are downloaded.

## Steps

1. Check the lock and its export.
   ```
   (
     set -e
     uv lock --check
     uv export --frozen --no-dev --no-emit-project --no-header --format requirements-txt | diff -u requirements.txt -
     echo "lock ok"
   )
   ```
   why: `uv.lock` must match `pyproject.toml`, and `requirements.txt` must be the lock's runtime export ([AGENTS.md](../../AGENTS.md) rule 6). The validator uses only the standard library, so the export is empty.
   expect: `Resolved ... packages`, no diff, then `lock ok`.

2. Run the tests: `uv run pytest`.
   why: uv makes a virtual environment from the lock, with the `dev` group's pytest and jsonschema, and runs `tests/`.
   ※ uses the lock checked in step 1.
   expect: every test passes, none skipped.

3. Run the tests on a hash-checked install.
   ```
   (
     set -e
     t=$(mktemp -d)
     trap 'rm -rf "$t"' EXIT
     uv export --frozen --only-group dev --no-emit-project --no-header --format requirements-txt > "$t/dev.txt"
     python3 -m venv "$t/venv"
     "$t/venv/bin/pip" install --require-hashes -r requirements.txt -r "$t/dev.txt"
     PYTHONPATH=src "$t/venv/bin/python" -B -m pytest -q -p no:cacheprovider -rs
     echo "hash install ok"
   )
   ```
   why: CI installs exactly this way; `--require-hashes` refuses any package whose hash is not in the lock.
   ※ `requirements.txt` was checked against the lock in step 1.
   expect: pip reports no hash error, every test passes, then `hash install ok`.

4. Validate the starter graphs: `uv run loop-engine validate --validate-only graphs/*.json`.
   why: the graphs in `graphs/` are the ones the runner will start from; each must stay valid.
   expect: one `valid` line per graph and exit 0 (`echo $?` prints `0`). With `--json`, one JSON document with `"valid": true`.

## Refresh the lock (a dependency changes)

5. Move `exclude-newer` in `pyproject.toml`'s `[tool.uv]` table forward, to a time at least 14 days ago, and make any version change in `dependencies` or the `dev` group.
   why: uv resolves only releases uploaded before that time, which is how every pin stays at least 14 days old ([AGENTS.md](../../AGENTS.md) rule 6).
   expect: a one-line change to the date, plus your dependency change.

6. Lock and export.
   ```
   (
     set -e
     uv lock
     uv export --frozen --no-dev --no-emit-project --no-header --format requirements-txt -o requirements.txt
     echo "lock and export ok"
   )
   ```
   why: the lock is the source; `requirements.txt` is its export.
   ※ step 1 then passes again.
   expect: `lock and export ok`; `uv.lock` and `requirements.txt` change together.

7. Add any new package to the loop-engine row of [the component register](../standards/components.md), then run steps 1 to 4.
   why: every part is listed with its licence ([AGENTS.md](../../AGENTS.md) rule 6), and CI fails when the lock and the export differ.
   expect: steps 1 to 4 pass.

## If it fails

- Step 1 shows a diff: `requirements.txt` is stale; run step 6 and commit both files.
- Step 2 fails in `tests/test_schema.py::test_published_schema_is_the_generated_one`: `JSON_SCHEMA` in `src/loop_engine/schema.py` changed and the published copy did not; run `PYTHONPATH=src python3 -m loop_engine schema > schemas/graph.schema.json`.
- Step 3 fails on a hash: `requirements.txt` and the lock differ, or a download was cut short; run step 1, then step 3 again.
- Step 4 exits 1: a graph broke a check; the line names the code (V01 to V08), the JSON pointer and the node or edge. The codes are in [spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md#the-checks).

## Afterwards

Nothing to record for a normal run. After a lock refresh, the pull request names the packages that changed. Nothing is deployed from this service in slice 1.

## Related

- [loop-engine's README](../../services/loop-engine/README.md): the graph format, the checks and how to change them.
- [Spec 0016](../specs/0016-loop-engine-graph-schema-and-validator.md).
- [The component register](../standards/components.md).
