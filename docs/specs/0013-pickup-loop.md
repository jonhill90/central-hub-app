---
id: SPEC-0013
kind: spec
title: The pickup loop
status: done
created: 2026-11-29
updated: 2026-12-06
accepted-evidence: "PR #6, commit e0ccbf9"
done-evidence: "PR #6, commit e0ccbf9"
---
# Spec 0013: the pickup loop

## Context

The app keeps the agents' pickup loop moving. It reads the notebook's task board and wakes a project's worker through that worker's API trigger. It runs inside the app, not on the agent box. It is off unless `HUB_LOOP=on` and sign-in is on.

## Approach

### How it works

Every 2 minutes (`src/lib/loop-run.ts`, started by `src/instrumentation.ts`) it reads the task notes' front matter from `HUB_NOTEBOOK_DIR` and asks `src/lib/loop.ts` what to wake, per project:

- a `doing` task: wake the worker for its `work` step; else the project's first ready task (`ready`, `pickup`, a `done-when`, no `jon-action`, every `waits-on` done, `plan-order` first): wake for `claim`; else nothing, and the ring is answered.
- A wake that is not answered is tried again after 30, then 60, then 120 minutes. After the third it reports `unanswered` once, stays quiet 60 minutes, then restarts the ring with fresh tries. A loop whose worker was paused or died starts again by itself.
- At most 12 wakes per project in 24 hours, restarts included.

The worker decides its step itself from the board; the wake carries no text. The loop never waits for a person.

### Settings

`HUB_LOOP_DIR` (default `/var/run/hub/loop`): `projects.json` as `{"projects": {"<name>": {"trigger": "trig_..."}}}`, and one file `token-<name>` per project. The platform mounts these; the app holds no token of its own and prints none. `HUB_LOOP_TASK_DIR`: the notebook folder that holds the task notes (no default; empty means no tasks). `HUB_LOOP_STATE_DIR` (default `/tmp/hub-loop`): its memory, so a restart forgets the rings and starts them again.

## Acceptance criteria

1. Ready follows the board's rule: done-when, no Jon action, waits-on done, plan-order first. Test that proves it: `tests/loop.test.ts` "ready follows the board rule…".
2. One wake per step, then its gaps of 30, 60 and 120 minutes. Test that proves it: `tests/loop.test.ts` "wakes the project for its first ready task…".
3. A doing task wakes its work step; nothing to do answers the ring. Test that proves it: `tests/loop.test.ts` "a doing task is woken…".
4. After 3 unanswered wakes it reports once, waits 60 minutes, then restarts. Test that proves it: `tests/loop.test.ts` "after 3 unanswered wakes…".
5. No more than 12 wakes per project in 24 hours. Test that proves it: `tests/loop.test.ts` "never wakes a project more than DAY_FIRES…".
6. Off unless `HUB_LOOP=on` and `HUB_AUTH=oidc`; the token goes only as a header and is never logged. Test that proves it: `tests/loop-run.test.ts`.
7. Only `src/lib/loop-run.ts` writes the memory file; pages never import it. Test that proves it: `tests/seam.test.ts`.

## Projects covered

The app's loop reads its project list from `HUB_LOOP_DIR/projects.json`, which the platform builds from the chart's `loop.projects` values. A project is only woken when it is listed there with a trigger and has a token file.

| Project | In the app's loop | Source |
|---|---|---|
| the notebook project | Yes, trigger listed; no token stored | `hosts/kubernetes/home/c1/apps/central-hub-app/values.yaml` lines 55-64 in `jonhill90/central-hub` (`loop.projects`, one entry for the notebook project; `tokens: false`) |
| central-hub | Not in the app's loop. It is in the agent box's pickup scan only | `hosts/ansible/roles/agent_box/defaults/main.yml` lines 482-485 in `jonhill90/central-hub` (`agent_box_pickup_projects`) |
| hub | Not in the app's loop. It is in the agent box's pickup scan only | same file and lines |
| hill90-app | Not found. Two board tasks carry `pickup: hill90-app`, but no loop configuration lists it | the task notes folder of the notebook repository (`grep "^pickup:"`) |

The agent box's pickup scan is a separate runner with its own list (`agent_box_pickup_projects`: the notebook project, hub, central-hub). Its wake (`agent_box_hub_fire_mode`) is `off` and `agent_box_hub_fire_projects` is empty (same file, lines 491-492).

## Proven live?

No. The app's loop is `loop.mode: dry-run` with `tokens: false`, so it logs what it would wake and calls nothing (`values.yaml` lines 56-61, and `docs/runbooks/run-the-central-hub-app-on-c1.md`, "The pickup loop in the app"). Going to wakes needs each project's token in the secrets store and `loop.mode: "on"`, by pull request. Decision 0008 also says "Not proven. A live run against the real routines." Tests 1 to 7 above prove the decisions, not a live wake.

## Not in this spec

Pull-request state (the box's scan also reads open pull requests, so a `doing` task with a work pull request is still woken every hour; the worker stops cheaply), the `close` and `repair` steps as separate wakes, and the notebook's stale-claim reset (the worker does it). Not proven live: see the pull request.
