---
id: SPEC-0050
kind: spec
title: A living knowledge graph on /facts, a visual dictionary, a box builder with reusable templates and a live coordination timeline on /agents, and real plan delivery, DAG dispatch and pass@k evaluation
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner approval 2026-12-06: the spec 0050 scope (the living knowledge graph as /facts' default, /dictionary, box templates and the box builder, the coordination timeline, two box_runner fixes, real deliver_plan, task-dag-execute child runs and eval_passk, /work's Max parallel in the dark theme), with no new third-party dependency"
done-evidence: "This spec's pull request, feat/spec0050-living-knowledge-graph-visual-dictionary-box-builder"
supersedes: []
superseded-by:
---

# Spec 0050: the living knowledge graph, the visual dictionary, box templates and real execution

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). On c1, `liveBoxes.enabled: true` but its image is a stock Python image, and `b60a2655` predates spec 0056's parked waves and spec 0058's box token; no live box, plan delivery or child run on c1 is proven here. Manual checks below: 0 of 6 ticked.
>
> **Terminology (2026-12-06, spec 0061):** "box", "agent box" and "Agent-Box" in this spec mean a **live box**: an agent's Kubernetes Job and NetworkPolicy in `hub-agents` ([spec 0046](0046-live-agent-boxes-and-authenticated-connectors.md), platform D-0014, proposed), built here from a box template. They are not the platform's jumpbox VM, "the agent box" of [spec 0044](0044-acpx-meta-harness-leases-and-context-injection.md) (platform D-0009, proposed).

## Context

An audit of the app against arXiv:2608.21156v2 (Feng et al., *Graph Engineering in the Era of LLM Agents*, 2026-12-06) and a review of the pages found these gaps:

- **`/facts` opened on a table.** Its graph was a static SVG capped at 60 nodes: no pan, no zoom, no search, no valid-time filter, nothing showing which agents had touched a fact.
- **The words were muddled.** "Loop" named a graph file, a run and a cron; "graph" named four different things. No page said what a Loop, a Run, a Graph, a Harness or a Box is, or which of the paper's six graph types the hub has built.
- **Boxes were one shape.** Every agent box used the same image, bounds and egress. Two bugs surfaced in Wave 1:
  - **The wrong namespace.** `box_runner.py` named loop-engine's namespace as the fixed `central-hub`, so a box's `HUB_LOOP_ENGINE_URL` and its NetworkPolicy's egress rule pointed at the wrong place.
  - **Boxes exited at once.** A box ran the image's own entrypoint, so a launched box exited `Completed` within a second and the terminal had nothing to `exec` into.
- **`/agents` showed no recent activity.** The Coordination Graph drew bindings, but nothing listed what the agents had just done.
- **Execution was a stub.** The audit graded three parts TOY:
  - **`deliver_plan`.** Nothing read it, so `plan-decompose-loop` never put its plan on the board.
  - **`task-dag-execute`.** It moved task statuses and asked a person to poll.
  - **`eval_passk`.** It had no implementation, so `scheduled-eval-loop` was BLOCKED when served live.
- **A white box on `/work`.** In the dark theme, the **Max parallel** field beside **Run Task DAG** was the browser's white default.

The owner approved this scope on 2026-12-06. It adds no third-party dependency: the parts list in [STD-0001](../standards/0001-components.md) is unchanged. The graph is drawn on an HTML canvas, the diagrams are inline SVG, and loop-engine uses only the Python standard library.

## Approach

### The living knowledge graph (`/facts`)

The graph is now the page's default view (`?view=graph`, and the default on `/profile`); the table is one click away.

- **The model** (`src/lib/living-graph.ts`) is pure and deterministic:
  - **Size:** up to 250 nodes (`NODE_CAP`). When the facts need more, it keeps the busiest subjects first and says how many facts it left out.
  - **Layout:** each entity kind has its own orbit (agents innermost, then systems, hosts, databases and loop runs). A value hangs off its own subject on a short spring, so two subjects that both say `status = ok` never look linked. A force step (pairs repel, nodes on one orbit repel harder, edges are springs, each entity is pulled to its orbit) settles it, and a pinned node does not move.
  - **The impact neighbourhood:** `blastRadius()` follows facts two hops each way, downstream along a node's own facts and upstream along facts that name it.
  - **Bi-temporal filters:** valid time (`factsValidAt`, when a fact held in the world) and recorded time (spec 0037's as-of, when the graph knew it).
  - **Search and filters:** search by id or label, and filters by kind and trust grade.
- **The view** (`src/components/LivingKnowledgeGraph.tsx`) draws the model on a canvas:
  - **Moving around:** drag the background to pan; zoom with the wheel or the **+**, **−** and **Reset** buttons; drag a node to pin it, and double-click to release it. Search jumps to a node.
  - **Filters:** kind pills, grade pills and the **Bi-temporal validity scrubber** (a **Valid at** slider and an **As recorded at** slider).
  - **Labels:** a predicate is labelled on the edges of the hovered or picked node.
  - **Picking a node** ripples out from it and lights its impact neighbourhood: upstream in the info colour, downstream in `--cat-3`. The inspector shows the neighbourhood's counts, the node's live agent touches, spec 0041's ontology blast radius and path finder, and each fact's provenance.
  - **The keyboard:** a list of every node, hidden on screen, gives keyboard users the same picks.
  - **Without script:** the server, and a browser with no script, draw spec 0030's static SVG of the same facts.
- **Hologram · Living Brain** is on by default:
  - **Dark theme:** a radial field, an orbital lattice, luminous edges, energy pulses along the active edges, and kind halos.
  - **Light theme:** a crisp blueprint grid.
  - **Agent touch rings** come from real rows only:
    - **asserted:** the actor of a runtime fact (`loop.runtime_facts`).
    - **verified:** the actor of a current runtime fact whose evidence is a run receipt, a test output or a probe; and a DELIVERED run with a receipt that a node names.
    - **read:** a RUNNING or PAUSED_ASK run (`loop.runs`) that a node names, and the agent holding a `/work` task linked to that run (`loop.work_tasks`, `loop.work_events`).
  - **Reading those rows:** `factsTouchView()` reads the 40 runs changed most recently, and with loop control on, the board, on the page's one cookie read. A notebook fact's evidence names no agent, so it rings nothing.
- **Colours** are read from the theme's tokens. STD-0002 keeps `--accent` for links and the menu, so the hologram's live colour is `--cat-3`.
- **Motion:** `prefers-reduced-motion`, or **Reduced motion** on `/profile`, stops every animation. The graph is settled before it is drawn, and drawn again only when something changes.

### The visual dictionary (`/dictionary`)

- **The entries** (`src/lib/visual-dictionary.ts`) are 18 terms in four categories: Execution & Loops, Graphs & Memory, Agents & Boxes, and Connect & Security.
  - **The source:** the canonical dictionary drawn up from the paper on 2026-12-06. A Loop is how one agent keeps going until it is done (section 3.4, `Agent = Loop(LLM + Harness)`). A Graph is how many things relate (section 4). A Run is one execution of a Loop.
  - **The terms:** Loop, Run, Task DAG & Waves, Judge Panel & Approval Gate, Recovery Frontier; the paper's six graph types (Goal Decomposition, Workflow, Agent Capability, Agent Team, Communication, State Evolution); Knowledge Graph & Layer ❼ Ontology (the paper's Fig. 4 panel ❼); Coordination Graph, Harness, Agent-Box, Box Template; Connector & Secret Vault; Policy Gate.
  - **Each entry has** a formula, a plain definition, a **Not to be confused with…** box, where it lives in the hub, the paper section it comes from, and an honest status: `built`, `partial` or `not built`. The Communication Graph is `not built`, because agents do not message each other.
- **The page:**
  - **Pictures:** each card draws its own SVG diagram (`src/components/VisualDiagramSvg.tsx`, 18 kinds). Every colour is a token, and every diagram is an image with its name.
  - **Filters:** search and the category pills filter in the browser and are kept in `?category=` and `?q=`.
  - **Links:** **Open in Hub →** goes to the page the term lives on.
- **The menu:** `/dictionary` is under Build in the side menu, and in the ⌘K palette. The menu now has twelve workspaces, so CI's menu link count is 15.

### Box templates and the box runner (loop-engine)

- **Fix 1: the namespace.** loop-engine's namespace is `LOOP_ENGINE_NAMESPACE` (default `loop-engine`). A value that is not a DNS-1123 label is ignored, and the default is used. It is named in `HUB_LOOP_ENGINE_URL` and in the NetworkPolicy's egress rule, never `central-hub`.
- **Fix 2: the keep-alive command.** A box's container runs an argv `command`: `["sleep", "1800"]` unless a template names another. A live box therefore stays Running for the terminal's `exec`.
  - **`check_command` refuses:** a shell (`sh`, `bash` and the like, `env`, `busybox`); an interpreter given `-c` or `-e`; a shell metacharacter; a control character; anything shaped like a key.
  - **The checklist** gains `argv_command` (15 checks).
- **`loop.box_templates`** (PostgreSQL 16, with SQLite parity) has these columns:
  - `template_id` (`bt-` and 16 hex), `name` (UNIQUE), `description`.
  - `base_image`, pinned by `@sha256:`.
  - `command_json`: an argv, default `["sleep","1800"]`.
  - Bounds: `cpu_millicores` 100–4000, `memory_mb` 128–8192, `ephemeral_mb` 128–10240, `timeout_seconds` 60–7200.
  - `egress_policy`: `deny_all`, `loop_engine_only` or `https_allowlist`.
  - `allowed_hosts_json` (public DNS names only), `connector_ids_json`, `created_by`, `created_at`, `updated_at`.
  - **Checks and grants:** SQL `CHECK`s on every bound and the policy. Every text field is refused when shaped like a key. `facts_loader` may change the table; `facts_reader` may only SELECT.
- **A template's box** (`box_spec(agent, template=...)`):
  - The template's image and argv.
  - Requests equal to limits for CPU, memory and ephemeral storage. The disk is also the `/workspace` emptyDir's size.
  - The Job's deadline is the template's timeout.
  - Egress by policy:
    - `deny_all`: no rule at all, not even DNS.
    - `loop_engine_only`: DNS and loop-engine. **On c1 (2026-12-06, spec 0061):** the box's own egress allows this, but loop-engine's ingress NetworkPolicy admits only hub-mcp and the web app (`clients`), so a live box on c1 is refused there; and every loop-engine route but `/healthz` needs a token, which a box has only with [spec 0058](0058-usable-agent-boxes-image-token-tty-and-watch.md)'s box token (built, off by default, and not in c1's `b60a2655`). Spec 0058 names the platform change that would admit `hub-agents`; platform D-0014 (proposed) records the gap. A live box cannot reach loop-engine on c1 today.
    - `https_allowlist`: DNS, loop-engine, and TCP 443 to any address except the private, shared, loopback and link-local ranges.
  - **The allowlist is not enforced by the NetworkPolicy.** A NetworkPolicy cannot name a host, so the policy lets 443 reach any public address. The hosts go to the `hub-box/allowed-hosts` annotation and `HUB_BOX_ALLOWED_HOSTS`, for an egress proxy to enforce.
- **The routes** are admin-only and checked for same-origin. The app proxies each one, and OpenAPI has all of them (86 operations):
  - `GET` and `POST /workbench/box-templates`.
  - `PATCH` and `DELETE /workbench/box-templates/<id>`.
  - `POST /workbench/box-templates/preview`: the manifests and checklist of an unsaved template, keeping nothing.
- **Launching:** `POST /workbench/boxes` may name a `template_id`. The box's `command_summary` is `<image> (<argv>)`.

The path from a template to a box, drawn 2026-12-06 (spec 0061):

```mermaid
flowchart TD
    T["box template: image, argv, bounds, egress"] --> R["box_spec renders the Job and NetworkPolicy"]
    G["agent: box_runtime, box_target"] --> R
    R --> K["checklist read back from the manifests, 15 checks"]
    K --> Q{"POST /workbench/boxes"}
    Q -->|"box_runtime none"| E1["409 no_box_configured"]
    Q -->|"dry_run true"| DR["recorded, nothing applied, ends succeeded"]
    Q -->|"live, boxes off"| E2["503 boxes_disabled"]
    Q -->|"live, another target or too many"| E3["409 target_not_attached or too_many_boxes"]
    Q -->|"live"| NP["NetworkPolicy in hub-agents"]
    NP -.->|"box tokens on, spec 0058"| S["Secret with the box token"]
    S --> J["Job in hub-agents, its pod runs the argv"]
    NP --> J
```

*In words:* a template (or the deployment's defaults) and the agent's row become one hardened Job and one NetworkPolicy, whose checklist is read back from the manifests and reported, not used as a gate; a dry run records them and applies nothing, and a live launch, once live boxes are on and the target and the active count allow it, creates the NetworkPolicy first and then the Job in `hub-agents` (with spec 0058's token Secret between them when box tokens are on).

### `/agents`: the box builder and the coordination timeline

- **The third view** is **Box Builder & Templates** (`?view=boxes`, `src/components/BoxTemplateBuilder.tsx`):
  - **The saved templates**, read with the page's one cookie read in `agentsView()`.
  - **An image:** four digest-pinned public presets (Debian 12 slim, Ubuntu 24.04, Python 3.12 slim, Node 22 slim, each Docker Hub's index digest on 2026-12-06), or your own `@sha256` reference.
  - **The keep-alive argv**, with presets.
  - **Sliders** for CPU, memory, disk and timeout, and the **egress policy** with its hosts.
  - **The connectors** the template is for.
  - **A live preview** of the hardened Job and NetworkPolicy: loop-engine's, with its checklist (`15/15`), for an admin; anyone else, or the moment between answers, sees the browser's preview of the same shape (`src/lib/box-template-preview.ts`).
  - **Save** and **Delete**.
  - **Launch Box from Template** for an agent: a dry run by default, live only when loop-engine runs with live boxes on.
- **Live Coordination Timeline** (`src/components/CoordinationTimeline.tsx`, `src/lib/coordination-timeline.ts`) sits beside the Coordination Graph and the box builder:
  - **What it lists:** handoffs, claims, loop runs (live ones marked) and box launches, newest first, each with the agent's brand mark (a box's is Kubernetes).
  - **Auto-refresh (5s)** is off until it is turned on. It reads the runs, the board and the boxes again.

### Execution made real (loop-engine)

- **`deliver_plan`:** when a live `plan-decompose-loop` run reaches its deliver node, it puts the plan on `/work` in one board transaction:
  - an epic `plan-<10 hex of the run id>`, its sub-tasks and their `depends_on` edges, all linked to the run and labelled `loop:plan-decompose`;
  - **the plan** comes from `inputs.plan`, or the last fenced `json` block of a worker's reply;
  - **a valid plan** has 1 to 50 tasks, unique keys, known dependencies, no cycle and no key-shaped text;
  - **delivering a run again** creates nothing, because the ids are derived from the run;
  - **a dry run** reports `would_create` and writes nothing;
  - **a live run with no plan** now fails `dag_check`, so the loop reworks or ends at `not_feasible`.
- **`task-dag-execute`:** with `dispatch_child_runs: "true"`, each wave starts a live child run through the dispatcher for each ready sub-task, up to `max_parallel`:
  - **The graph** is the task's `graph:<file>.json` label, else `child_graph`.
  - **Through the dispatcher:** the concurrency cap and the pressure gate apply.
  - **On success**, the task moves to `in_progress` and links the child's run id (`run_linked`).
  - **A refusal** leaves the task `ready`, names it and stops the wave.
  - **`verify_wave`** moves each task by its child's end (DELIVERED to `done`, FAILED or ABORTED to `blocked`). It falls back to the ask while a child is still going. (Since [spec 0056](0056-graph-engineering-runtime-execution-and-saga.md) a served run parks instead, holding no slot; correction 2026-12-06, spec 0061.)
  - **A dry run** reports `would_start` and starts nothing.

Plan delivery and the task DAG, drawn 2026-12-06 (spec 0061) as `main` runs them:

```mermaid
sequenceDiagram
    participant P as plan-decompose run
    participant B as Task board
    participant D as task-dag-execute run
    participant X as Dispatcher
    participant C as Child runs
    P->>B: deliver_plan, epic and sub-tasks with depends_on
    P->>D: start_dag (spec 0056) or Run Task DAG starts it
    D->>B: plan_waves, topological waves
    loop each wave, at most 10 rounds
        D->>X: dispatch_wave, POST /runs for each ready sub-task
        alt a slot is free
            X->>C: a live child run
            D->>B: task in_progress, run_linked
        else 429 or 503
            X-->>D: refused, the task stays ready, the wave stops
        end
        D->>B: verify_wave, DELIVERED to done, FAILED or ABORTED to blocked
        alt a child is still going (spec 0056)
            D-->>X: parked as WAITING_CHILDREN, no slot held
            C-->>X: a child stops, wake_parked resumes the parent
        else nothing can move
            D->>D: the await_wave ask, YES verifies again, NO ends dag_stopped
        end
    end
    D->>B: close_parent, the parent up for review
```

*In words:* a delivered plan puts an epic and its sub-tasks on the board, and `task-dag-execute` starts a live child run for each ready sub-task through the dispatcher, a `429` or `503` leaving that task `ready` and stopping the wave; `verify_wave` moves each task by its child's end, and while a child is going the parent parks without a slot (spec 0056; before it, and on c1's `b60a2655`, it waited up to `wait_seconds` and then fell back to the `await_wave` ask), the ask remaining for what no child run can settle.
- **`eval_passk`** (an operational check, so a served live run binds it) measures the runs that ended, grouped by graph, within `window_days`:
  - **Per graph:** `n`, `c`, `pass@1`, `pass@k` = 1 − C(n−c,k)/C(n,k) and `pass^k` = C(c,k)/C(n,k), the unbiased forms.
  - **Regressions:** it flags each graph more than `tolerance` below the baseline. The baseline is `inputs.baseline`, else the last delivered eval's own numbers.
  - **The verdict** is PASS with no regression and FAIL with one.

### `/work`

The **Max parallel** field beside **Run Task DAG** takes the surface, border and text tokens, with a dark `color-scheme` in the dark theme.

## Non-goals

- A graph editor, or 3D. More than 250 nodes; the facts API stays at 200 facts an answer.
- Agents messaging each other: the Communication Graph stays `not built`.
- Enforcing an `https_allowlist` by host name. That needs an egress proxy, and none is added.
- Building or scanning a box image, or adding a preset that is not a public image pinned by digest.
- Planning with a model inside `deliver_plan`: it delivers the plan it is given.

## Acceptance criteria

### Automated

Each web test is in `services/web/tests/spec0050.test.ts` or `services/web/tests/spec0050-box-templates.test.ts`, and each loop-engine test in `services/loop-engine/tests/test_spec0050_boxes.py` or `test_spec0050_execution.py`, unless named otherwise. Every loop-engine store test runs on SQLite and on PostgreSQL 16.

1. The living graph's model: `draws up to 250 nodes, the busiest subjects first, and says how many it left out`; `seeds each kind on its own orbit, deterministically, each value a leaf of its subject`; `steps the simulation toward rest, and a pinned node does not move`; `fits the view and zooms about the cursor, the point under it staying put`; `gives a node's blast radius: downstream along its facts, upstream along facts naming it, two hops`; `filters by valid time (when a fact held) apart from recorded time, and by kind and grade`; `rings the nodes agents touched, from runtime facts, verifying evidence, live runs and claimed tasks only`; `finds nodes by id or label, an exact id first`.
2. `/facts`: `defaults the browser preference to the graph, and draws its toolbar, kind filter and bi-temporal scrubber`; `opens the inspector for a picked node with its provenance, and its agent touches`; `honours reduced motion: no animation runs before the browser says it may, and the CSS stops the rest`; `tests/facts-graph.test.ts` (the graph with no `?view=`, and an unknown view), `tests/facts-page.test.ts`, `tests/spec0041.test.ts`, `tests/shell.test.ts` (the static picture on the dotted canvas) and `tests/slate.test.ts` (no hex colour, `--accent` and radii by the theme's rules).
3. The dictionary: `has at least 14 entries in four categories, the six graph types among them, each with a picture, a contrast and a hub link`; `filters by category and by words in a term, an alias or a definition, terms that start with the query first`; `draws every diagram as a named image with an arrowhead of its own`; `renders /dictionary with every card, the category pills and its first filter from the address`; `is in the side menu under Build and in the command palette`; `tests/nav.test.ts`, `tests/palette.test.ts`; CI's `menu links: 15`.
4. The box runner: `test_loop_engine_s_namespace_comes_from_the_environment_never_a_fixed_name`, `test_a_box_runs_an_argv_keep_alive_so_it_stays_running_for_the_terminal`, `test_a_command_is_an_argv_never_a_shell_a_metacharacter_or_a_key`, `test_a_good_argv_is_kept_as_it_is`, `test_a_live_launch_posts_a_job_that_keeps_running`.
5. Box templates in loop-engine: `test_a_template_sets_the_image_command_bounds_and_deadline_and_every_check_passes`, `test_each_egress_policy_is_its_own_network_policy`, `test_an_allowed_host_is_a_public_dns_name`, `test_a_template_id_is_bt_and_sixteen_hex`, `test_a_template_is_made_changed_and_deleted_with_a_change_row`, `test_a_template_of_the_wrong_shape_is_refused_and_nothing_is_written`, `test_a_launch_names_a_template_and_the_box_is_built_from_it`, `test_the_box_template_routes_through_serve`.
6. The schema: `test_migrating_a_spec_0049_database_keeps_every_row_and_runs_twice` (over `tests/loop_schema_before_0050.sql`), `test_the_grants_give_facts_reader_select_only_on_box_templates`, `test_sqlite_an_old_file_gains_the_templates_and_the_box_template_kind`, `test_the_schema_file_and_hub_mcp_s_copy_are_the_same`; `test_loop_schema_pg.py`, `test_checkpoint.py`, `test_migrate_and_facts_emit.py` and `test_spec0042.py` (the table lists, SQLite parity and the change kinds).
7. Box templates in the web app: `lists, adds, previews, changes and deletes for an admin only, passing the actor and keeping the contract's fields`; `is off with no call while loop control is off, and a change is an admin's from this site`; `refuses a shell, a metacharacter, an unpinned image, a bound out of range, a private host and a key, before any call`; `keeps only the contract's fields of an answer, refuses one out of shape and masks a key that slipped through`; `a box launch may name a template, and only a template id`; `the first read for /agents: off and signed out call nothing, a viewer is not called, an admin gets the templates`; `contract/openapi.test.ts`, `contract/workbench.test.ts` and `tests/harness.test.ts` (86 operations); CI's sign-in checks for the box template routes.
8. `/agents`: `pins every preset image by digest and previews an argv keep-alive Job with requests equal to limits`; `previews each egress policy: deny_all has no rule, https_allowlist opens only 443 to public addresses`; `refuses a shell, a metacharacter, an unpinned image and hosts that are not public names before asking loop-engine`; `writes YAML as box_runner does: block style, every string quoted`; `renders the builder with the saved templates, the live preview and Launch Box from Template, read-only for a viewer`; `merges handoffs, claims, runs and box launches newest first, and counts the active ones`; `renders the timeline with an Auto-refresh toggle, off at first`; `puts the builder and the timeline on /agents?view=boxes, and the timeline beside the coordination graph`; `tests/coordination-graph.test.ts` and `tests/workbench-ui.test.ts` (one cookie read).
9. `deliver_plan`: `test_the_plan_and_eval_checks_are_operational_so_a_live_run_binds_them`, `test_a_plan_is_found_in_inputs_or_in_a_fenced_json_block_of_a_reply`, `test_an_invalid_plan_is_refused_with_a_reason`, `test_a_live_plan_run_puts_the_epic_its_sub_tasks_and_their_edges_on_the_board_once`, `test_the_plan_is_read_from_the_planner_s_reply_when_the_inputs_name_none`, `test_a_live_run_with_no_plan_or_an_invalid_one_puts_nothing_on_the_board`, `test_a_dry_plan_run_says_what_it_would_create_and_changes_nothing`, `test_a_run_whose_executor_has_no_deliver_hook_ends_as_before`; `test_spec0040.py` (a live plan run now passes `inputs.plan`).
10. `task-dag-execute`: `test_child_runs_are_started_wave_by_wave_linked_to_their_tasks_and_close_the_dag`, `test_a_full_server_leaves_the_task_ready_and_says_why`, `test_a_dry_dag_with_child_runs_names_them_and_starts_nothing`.
11. `eval_passk`: `test_pass_at_k_and_pass_hat_k_are_the_unbiased_estimators` (n=5, c=3, k=2 gives pass@k 0.9 and pass^k 0.3), `test_eval_passk_measures_the_recorded_runs_and_flags_a_regression`, `test_eval_passk_keeps_the_last_delivered_eval_as_its_baseline`, `test_eval_passk_reads_only_its_window`.
12. `/work`: `styles the field with the surface, border and text tokens and a dark colour scheme`.
13. The whole: `scripts/e2e_loop_mcp_facts.py` (`e2e: 15 checks passed`), `python3 scripts/check_docs.py` (0 violations), `python3 scripts/test_skills_catalog.py` and `python3 -I docs/reference/images/build.py --check`.

### Manual (what the owner checks)

- [ ] On c1, `/facts` opens on the living graph. It pans, zooms and searches. A picked entity ripples and shows its impact neighbourhood. The dark theme shows the hologram, and the light theme the blueprint.
- [ ] With Reduced motion on `/profile`, nothing on `/facts` moves.
- [ ] `/dictionary` is in the menu and in ⌘K. Each card's **Open in Hub →** lands on the right page.
- [ ] On `/agents?view=boxes`, a saved template previews **15/15**. **Launch Box from Template** as a dry run shows on the timeline.
- [ ] With `serve --allow-live-boxes`, a box launched from a template stays Running, and its terminal runs `ls /workspace`. **Not live-proven (2026-12-06, spec 0061):** the spec is done as built and merged (platform D-0074, proposed), but no box has been launched live from a template on c1 and this check is unticked; the Job is tested only against a mock Kubernetes API.
- [ ] A live `plan-decompose-loop` run with `inputs.plan` puts its epic on `/work`. **Run Task DAG** with child runs on starts them.

## Not tested

- `[not tested]` A browser's pointer drag, wheel zoom, the canvas's pixels and the animation frames. The model under them is tested as pure functions, and the page is tested rendered on the server. Six review screenshots were taken with headless Chromium against a scratch PostgreSQL 16 database, loop-engine `serve` and the built app; they are not kept here.
- `[not tested]` A real cluster running a template's box. The Job a live launch posts is tested against a mock Kubernetes API.
- `[not tested]` An egress proxy honouring `HUB_BOX_ALLOWED_HOSTS`: none ships.

## Exit path

- **The living graph:** set the `graph` view back to the static SVG; it is still `StaticGraph` in `LivingKnowledgeGraph.tsx` and is what the server draws. To make the table the default again, change `DEFAULT_PREFS.defaultFactsView` and the page's fallback.
- **The dictionary:** a data file, a picture component and a page. Delete the three and the menu row.
- **Box templates:** drop the view and the five routes. The table is additive, so `DROP TABLE loop.box_templates` removes it with nothing depending on it. A box launched without a template is unchanged, apart from its keep-alive argv.
- **Execution:** `deliver_plan` and child runs act only when the run's executor has the hook, the run is live and its inputs ask for them. A dry run, the CLI and any executor without the hook behave as before. `eval_passk` is one entry of `OPS_CHECKS`.

## Points to (read when)

- [The web app reference](../reference/web-app.md#the-living-graph-the-dictionary-and-the-box-builder-spec-0050): read for the pages and routes.
- [loop-engine's README](../../services/loop-engine/README.md): read for `box_templates.py`, `LOOP_ENGINE_NAMESPACE`, `deliver_plan`, child runs and `eval_passk`.
- [Spec 0041](0041-knowledge-graph-engine-ontology-and-runtime-facts.md), [spec 0046](0046-live-agent-boxes-and-authenticated-connectors.md), [spec 0047](0047-operational-loops-scheduler-and-open-weight-lane.md): read for what this spec builds on.

## Decision log

- 2026-12-06: the graph is a canvas, not SVG, so that 250 nodes, glow and pulses stay smooth. The server still draws the static SVG, so the page works without script and its markup can be tested.
- 2026-12-06: a value hangs off its subject rather than having its own orbit. An outer ring of values shrank every orbit inside it.
- 2026-12-06: "verified" is drawn only for a known actor or a delivered run. A notebook fact's evidence path names no agent, and guessing one would have drawn rings that are not true.
- 2026-12-06: the picked node's structural neighbourhood is called the **impact neighbourhood**, apart from spec 0041's ontology **blast radius**, which follows only dependency predicates. Two different numbers under one name would mislead.
- 2026-12-06: the image presets are pinned to the index digests Docker Hub served that day, never a tag.
- 2026-12-06: the template routes are admin-only even to read, as spec 0049's skill sources are.
