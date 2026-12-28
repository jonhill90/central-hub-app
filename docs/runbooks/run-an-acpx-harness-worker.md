---
id: RB-run-an-acpx-harness-worker
kind: runbook
title: Run an acpx harness worker
status: draft
created: 2026-12-06
updated: 2026-12-23
mode: manual
trigger: an agent box signed in to a Claude Max, Codex or Gemini subscription should answer /chat turns and live loop steps, or /connect shows its worker stale
runner: the owner, on the agent box
outcome: /connect shows the worker online with its harnesses, an acpx_harness provider's test says connected, and a /chat turn on it is answered with its provenance pill
needs: an agent box with Python 3.11 or later, acpx and the harnesses' own sign-ins; a checkout of this repository; loop-engine serve reachable from the box over https, started with --worker-token-env; the worker token
private-values: [loop-engine's URL, written <loop-engine-url>]
files: [services/loop-engine/src/loop_engine/harness_worker.py, services/loop-engine/src/loop_engine/harness_dispatch.py, services/loop-engine/README.md, docs/specs/0044-acpx-meta-harness-leases-and-context-injection.md]
last-tested: "not yet replayed on an agent box; the worker was run on 2026-12-06 against a loopback serve with a stub acpx (macOS, Python 3.14) in tests/test_spec0044.py's end-to-end and SIGTERM tests"
superseded-by:
---

# Run an acpx harness worker

An `acpx_harness` provider ([spec 0044](../specs/0044-acpx-meta-harness-leases-and-context-injection.md)) has no key: its turns are queued in loop-engine and pulled by a worker on a box that is signed in to the subscription, which runs each through `acpx`. The worker opens every connection, so loop-engine needs no route into the box. This page starts one and proves it answers.

Here "box" is the agent box, the platform's jumpbox VM, not a live box (a Kubernetes Job in `hub-agents`; see [the glossary](../glossary.md)). On c1, `workerToken.enabled` and `workerRoute.enabled` are `true` in the platform's `loop-engine` chart values, exposing only `POST /workbench/harness/*` and `GET /healthz` through Gateway `apps` (platform D-0009, proposed, [index](https://github.com/jonhill90/central-hub/blob/main/docs/decisions/README.md)).

`<loop-engine-url>` stands for loop-engine's address as the box reaches it, which is not written in this public repository ([AGENTS.md](../../AGENTS.md) rule 3).

## Prerequisites

- On the box, each harness answers by itself: `acpx --approve-reads claude exec <<< "say ok"` (and `codex`, `gemini` for the others) prints a reply. ※ the worker's default command, [harness_worker.py](../../services/loop-engine/src/loop_engine/harness_worker.py).
- loop-engine's `serve` runs with `--worker-token-env VAR` and its own `--bearer-token-env` (serve refuses a worker token without one); the worker token is not the admin token. ※ [loop-engine's README](../../services/loop-engine/README.md#the-subscription-harnesses).
- A checkout of this repository on the box (the worker is the standard library: no install).

## Steps

1. Put the worker token in a file only you can read.
   ```
   install -m 600 /dev/null ~/.config/hub-worker-token
   ${EDITOR:-vi} ~/.config/hub-worker-token
   ```
   why: the worker reads the token from a file, never an argument or a log, and refuses a file group or others can read.
   expect: `ls -l ~/.config/hub-worker-token` shows `-rw-------`.

2. Start the worker from the checkout.
   ```
   (
     cd services/loop-engine
     PYTHONPATH=src python3 -m loop_engine worker --hub-url <loop-engine-url> \
       --token-file ~/.config/hub-worker-token --worker-id agent-box-1 --host-label agent-box \
       --harnesses claude-acpx,codex-acpx
   )
   ```
   why: it registers, then polls for jobs of those harnesses; each runs as `acpx --approve-reads <agent> exec` with the prompt on stdin only (never in argv, where `ps` would show it to other users), in a new empty folder. ※ `--command-template` changes the command (only `{agent}` and `{harness}`).
   expect: `loop-engine worker: agent-box-1 registered for claude-acpx, codex-acpx`, then nothing until a job comes.

3. See it on `/connect`, and add the subscriptions.
   why: the **Harness workers** panel on `/connect` reads loop-engine's `GET /workbench/harness/workers`; Quick Connect in **Providers & Harnesses** saves a keyless provider and its default model.
   expect: agent-box-1 `online`, its two harnesses, a heartbeat seconds old; after Quick Connect, Claude Max (acpx) and Codex Plus (acpx) are listed, and each provider's Test says `connected` with one worker.

4. Answer a turn through it.
   why: proves the whole path: the queue, the worker, acpx, and the reply kept in its thread.
   expect: on `/chat`, with an agent whose primary model is `claude-max-acpx/default`, a reply with a pill such as `2 skills · 3 facts · ontology v2.0 · via claude-acpx`; the worker logs `job hj-… completed in … ms`.

5. Let `/connect/systems` sign harnesses in (optional, spec 0130): add `--auth-broker`, and list the subscription harnesses (`antigravity`, `claude-code`, `codex`) in `--harnesses`.
   why: the worker then also claims brokered CLI sign-ins started from a pack card's **Connect → 1-Click Sign-In**, runs the CLI's own headless login (`~/.local/bin/agy login --no-browser`, `claude auth login`, `codex login`) with no shell, reports its https sign-in URL and types the pasted code into it. Sessions live in loop-engine's memory only, 180 seconds; the CLI's output and the code are never logged.
   expect: `brokered sign-in claimed for antigravity`, then `brokered sign-in for antigravity: signed_in`; without a running `--auth-broker` worker, **Start sign-in** answers an honest 503.

6. Keep it running (optional): run step 2's command under the box's service manager, with `Restart=on-failure`.
   why: SIGTERM stops it cleanly: a running job is reported failed and the worker says `offline`.
   expect: after a restart, `/connect` shows it `online` again within seconds.

## If it fails

- `--token-file is readable by group or others; chmod 600 it`: step 1's mode.
- `--hub-url is https; http only to loopback`: the token is never sent in clear across a network.
- `loop-engine refused the registration (HTTP 401)`: the file holds the wrong token, or serve has no `--worker-token-env`. `HTTP 403`: the admin token is fine, but only the worker routes take the worker token: check which one is in the file.
- `/connect` shows it `stale`: no heartbeat for 90 seconds; the worker stopped or cannot reach loop-engine (its log says why).
- A job ends `failed` with `the harness failed (exit code 1)`: run the first prerequisite's `acpx` command by hand; a harness signed out answers that way.
- A `/chat` turn says `harness_unavailable`: no online worker runs that harness (`--harnesses`).

## Cleanup

- Stop the worker (Ctrl-C, or the service manager); it registers `offline`.
- Remove the token file: `rm ~/.config/hub-worker-token`.

## Afterwards

- Turn on live runs on the harnesses: give the graphs' agents (`builder`, `operator`, `planner`, `researcher`, `reviewer`, `synthesizer`) a primary model on an `acpx_harness` provider, and start `serve` with `--allow-live-workbench`.

## Related

- [Spec 0044](../specs/0044-acpx-meta-harness-leases-and-context-injection.md).
- [Run and test loop-engine](run-and-test-loop-engine.md).
