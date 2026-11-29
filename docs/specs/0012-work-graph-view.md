# Spec 0012: the work graph view

The app shows every open task and plan step the agents' notebook tracks, who owns it, what state its owner thread is in, and what is stuck. It never builds the graph and never changes a task.

## How the data arrives

The notebook's agents build the graph from a live read of the threads and pull requests and write it as one JSON file into the notebook. The pod already holds a copy of the notebook (`HUB_NOTEBOOK_DIR`, pulled every `feed.syncSeconds`), so no new feed, token or timer is needed. `HUB_WORK_FILE` names the file, as a `.json` path inside that folder; a path that leaves the folder is refused. The app keeps only the fields the page shows. Like the notebook and systems views it is closed while `HUB_AUTH` is not `oidc` (`HUB_ALLOW_OPEN_DATA=yes` for tests).

## Requirements

| # | Requirement | Test that proves it |
|---|---|---|
| 1 | Only known fields with checked types are kept; an unknown field, such as a secret-looking one, never reaches the page | `tests/work.test.ts` "keeps only known fields…" |
| 2 | The page says how old the graph's snapshot is and marks it old after 35 minutes, the notebook's own rule | `tests/work.test.ts` "says how old…" |
| 3 | A file that is not JSON or has no items or time shows a reason; no notebook or no file says so | `tests/work.test.ts` "a file that is not JSON…", "reads the file from the notebook folder…" |
| 4 | While sign-in is off the view is closed | `tests/work.test.ts` "reads the file from the notebook folder, and is closed while sign-in is off" |
| 5 | Only `src/lib/work.ts` reads the file, and pages reach it only through `src/lib/hub.ts` | `tests/seam.test.ts` |
| 6 | `/api/v1/work` is in `openapi/hub-api.yaml` and read-only | `contract/openapi.test.ts` |
| 7 | Tasks of every project show with their project and state, from claim to done, and `/work?project=<name>` shows one project's | `tests/work.test.ts` "keeps only known fields…" (tasks) |

## Not in this spec

Buttons that change a task or wake a thread. The graph's findings name who should act; acting stays with the agents. Exit path: delete `src/lib/work.ts`, the `/work` page and route, and the nav entry; the notebook keeps the graph.
