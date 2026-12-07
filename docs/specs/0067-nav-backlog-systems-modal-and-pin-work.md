---
id: SPEC-0067
kind: spec
title: A four-section side menu, the program backlog on /work, a centered Agent Builder, the Box Builder and system status cards on /systems, and Pin to /work
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's review of spec 0066: the menu's Operate, Build, Connect and Account groups mix running work with tools; the program's backlog lives in the notebook but /work does not show it; the New Agent drawer is cramped; box templates are infrastructure, not agent identity; /systems shows only Proxmox; and a pin should carry the element's measurements and become a task"
done-evidence: "This spec's pull request, feat/spec0067-nav-backlog-systems-modal"
supersedes: []
superseded-by:
---

# Spec 0067: four-section menu, program backlog, centered Agent Builder, systems cards and Pin to /work

## Context

After spec 0066 the owner reviewed the app page by page and asked for six changes:

- **The side menu.** Its groups (Operate, Build, Connect, Account) put running work beside the dictionary, and Profile is a menu entry even though the avatar already opens it.
- **The program backlog.** The notebook keeps the program's backlog as one JSON file, `04-resources/04a-assets/04ad-data/central-hub-backlog.json`, but `/work` shows only the live task board and the older work graph.
- **New Agent.** The drawer that creates an agent slides in from the right edge and is too narrow for its templates.
- **The Box Builder.** Box templates and the box launcher are infrastructure: an image, bounds and egress. They sat on `/agents` beside agent identity.
- **`/systems`.** The page showed only Proxmox. The hub's other systems were not on it.
- **The Pin.** A pin named an element but not its size, place or style, and the only way to hand one to an agent was to copy it.

## Approach

### The side menu

`src/lib/nav.ts` groups twelve links in four sections:

| Section | Links |
|---|---|
| Command | Home `/`, Work `/work`, Runs `/runs`, Chat `/chat` |
| Fleet & Infra | Agents `/agents`, Systems `/systems`, Connect `/connect` |
| Knowledge | Notebook `/notebook`, Facts `/facts` |
| Tools | Studio `/studio`, Architecture `/harness`, Dictionary `/dictionary` |

- **`/harness` keeps its address.** The menu names it Architecture and gives it a tooltip that says it holds the harness, its loops and services.
- **The runs page is Runs.** `/loops` is still served as the same page and marks Runs in the menu.
- **Profile is not in the side menu.** `Nav.account` holds it, the avatar menu links to it, and the breadcrumb and `⌘K` palette still find it.
- **Old words still work in search.** A link may carry `keywords`. The palette and the top bar's search match them, so "loops" finds Runs and "harness" finds Architecture.
- **CI's "Menu is plain links without scripts"** now counts 15 links: the twelve menu links and the home page's three quick actions.

### `/work`: the Program Backlog

The panel sits under the live task board and above Legacy Catalog Threads.

**Reading the file.** `readNotebookBacklog()` in `src/lib/notebook.ts` reads the backlog file. It never throws; when it cannot read the file it returns the reason. It:
- needs the notebook open (`HUB_AUTH=oidc` or `HUB_ALLOW_OPEN_DATA=yes`) and `HUB_NOTEBOOK_DIR` set;
- refuses a path that climbs out, has a hidden segment or is not `.json`;
- resolves symlinks with `realpath` and refuses a target outside the notebook root;
- refuses a file over 512 KiB rather than cutting it, and bounds the read itself, so a file that grows after the size check is refused too.

**Parsing.** `src/lib/backlog.ts` keeps only what the panel shows: id, title, wave, status, repo, owner, owner gate, gate type, group, dependencies, pull request, done-when and note. Source paths, ask and finding references and proof paths are dropped. A missing optional field becomes empty, and an item with no id or title, or a repeated id, is skipped. At most 2,000 items are kept. Statuses fall into three buckets:
- **Done:** `done`, `merged`, `verified` and the like.
- **Waiting on owner:** `blocked_owner`, or any item with `owner_gated` that is not done.
- **Open:** everything else.

**Reaching the page.** `hub.ts`'s `notebook.backlog()` joins the reader and the parser. A remote (`http`) data client says the backlog is read from a mounted notebook only.

**The panel.** `src/components/WorkBacklog.tsx`, `data-testid="work-backlog"`, shows:
- a KPI bar: total, Verified / Done, Open, Waiting on owner and percent complete;
- a pill per wave with its done count, and a click on a pill filters to that wave;
- filters for status (All, Open, Waiting on owner, Done), wave and repo, and a search box;
- a table of at most 50 rows, with **Show more**;
- with no file, the reason in the panel's place.

### The Agent Builder as a centered modal

New Agent on `/agents` opens as a dialog in the middle of the screen (`role="dialog"`, `aria-modal="true"`):
- It sits over the dimmed `.wb-scrim` backdrop, at most 780px wide and 88% of the viewport tall.
- Its form scrolls inside it, and the Cancel and Create buttons stay pinned at the foot.
- Escape, a click on the backdrop and the close button each shut it.
- The template picker has three columns, or two on a narrow screen.

`/agents/<id>` (for example `/agents/builder`, the builder agent's sheet) is unchanged.

### The Box Builder on `/systems`

- **`/agents`** keeps Roster & Studio and the Coordination Graph, with its timeline. Beside the view switch, a link reads "Manage container boxes & templates on Systems →".
- **An old link** to `/agents?view=boxes` is redirected to `/systems#systems-box-builder`. `/harness`'s Agent boxes spoke links there too.
- **`/systems`** draws `BoxTemplateBuilder` in a section `id="systems-box-builder"` (`data-testid="systems-box-builder"`). It keeps creating, editing, deleting and launching. Its agents, connectors and templates come from `systemsView()` in `app/workbench-view.ts`. `agentsView()` no longer reads the templates.

### `/systems`: the Connected Systems cards

`src/lib/systems-overview.ts` builds eight cards from this request's reads, and the page draws them above the Proxmox racks (`data-testid="systems-overview"`). Each card is in one of four states:
- **live:** it answered now;
- **configured:** it is set up but was not checked by this read;
- **degraded:** it is set up and failing or stale;
- **off:** it is not set up, or could not be read.

| Card | What decides it |
|---|---|
| c1 Cluster | Whether this process runs in a Kubernetes pod (`KUBERNETES_SERVICE_HOST` is set; its value is not kept), and whether loop-engine answered |
| Proxmox | The platform's feed: nodes, guests running, the snapshot's age, stale or partial; or the feed's reason |
| facts-db | The fact graph's counts (entities, active facts), or why it cannot be read |
| hub-mcp | The build's tool count, and the last test of a saved MCP connector for it, or Not linked |
| loop-engine | `LOOP_ENGINE_API_URL` set, whether its workbench API answered, and the active and listed runs |
| OpenBao | The secret vault's backend: `openbao` is live; `k8s-secret` and `file` are shown as local; `disabled` is off |
| GitHub | The saved git forge connector's last test, or Not linked |
| App VPS | For Paperclip, OmniRoute, OpenClaw and Hermes, whether a saved connector names it, plus Paperclip's adapter and egress-proxy switches |

- **No card shows an address.** A connector's endpoint is never read. Its name is matched against the four VPS apps and never shown. Every reason passes through `scrub()`, which replaces URLs and IPv4 and IPv6 addresses with `[address]`.
- **The reads.** `systemsView()` reads the workbench with its connectors, the box templates, the vault's status and Paperclip's, one after the other on one cookie. With loop control off, nothing is called.

### The Pin: geometry, Copy JSON and Send to `/work`

- **Measuring.** When an element is pinned, `PinFeedbackOverlay.tsx` measures it: its rounded width × height, its viewport `(x, y)`, its computed font size, its text colour and the first painted background behind it, and its own or nearest test id.
  - The measurement is kept with the pin (`geom`, checked by `parseGeometry` when read back). A pin saved before this spec has none.
  - It is shown in the popover and the drawer, and added to the Markdown brief and the JSON.
- **The drawer's buttons:** **Copy Markdown**, **Copy JSON**, **Download JSON** and **Clear all**.
- **Send to /work.** `pinTaskBody()` turns one pin into a new task:
  - **title:** the severity, note and route, at most 200 characters;
  - **description:** Markdown with the route, element, selector, geometry, click place and time;
  - **priority:** `p1` for Fix, `p3` for Idea, `p2` otherwise;
  - **status:** `ready`;
  - **labels:** `feedback` and `pin:<severity>`.

  It posts the task to `POST /api/v1/workbench/tasks`, the route `/work`'s New Task uses, and shows the new task's id with a link, or the route's error. The root layout passes `canSendTasks` (loop control on and the viewer an admin, `controlAllowed()`). Without it, the button is off and a line in the drawer says why.
- **Nothing is sent by itself.** Send to /work is the only request, and only on a click.

### The real-data gate

`scripts/realdata_visual_harness.py`'s routes are unchanged (22). The menu's new labels change no `data-testid` the gate reads.

## Rules

- No new package. The menu, panel, modal, cards and Pin use the existing components, tokens and `workbench-api.ts`'s `send`.
- `notebook.ts` stays the only reader of the notebook checkout, and only `hub.ts` imports it. `backlog.ts` and `systems-overview.ts` are pure.
- Nothing is made up. A count that was not read is not shown, and an off card says why.
- No card, test or fixture holds a private address, path or name. The tests use synthetic files in a temporary folder and documentation address ranges.
- Every old address still answers: `/loops`, `/harness`, `/profile`, `/agents/builder` and `/agents?view=boxes` (by redirect).

## Not in scope

- **Writing the backlog.** The panel reads the notebook's file and never changes it. The notebook's own tools update the file.
- **A live probe of each system.** The cards use the reads the app already makes. They do not ping hub-mcp, GitHub or the VPS from the app.
- **Sending many pins at once.** Each pin is sent on its own, so a failed one is clear.

## Acceptance criteria

1. **The menu:** `services/web/tests/spec0067.test.ts` covers the four sections and twelve links, Architecture at `/harness`, Profile in the account menu, Runs on `/loops`, the keyword search and CI's count of 15. `tests/nav.test.ts`, `tests/shell.test.ts`, `tests/palette.test.ts`, `tests/harness.test.ts`, `tests/spec0050.test.ts`, `tests/spec0053.test.ts` and `tests/spec0066.test.ts` follow the new labels.
2. **The backlog reader:** `spec0067.test.ts` on a temporary notebook covers:
   - the file read, and a symlink inside the root;
   - refusal of a symlink out of the root, a climb, a hidden segment, a non-JSON file and a file over 512 KiB;
   - each reason when there is no file, no notebook or the notebook is closed;
   - the data client.
3. **The backlog:** `spec0067.test.ts` covers the parsing (missing fields, duplicates, rows with no id), the buckets, the wave order and counts, the summary, the filters, the panel's KPI bar, wave pills, filters, 50-row page and empty state, and the panel's place under the board.
4. **The modal and the Box Builder:** `spec0067.test.ts` covers the dialog's markup and styles (centered, 780px, 88vh, scrolling body), Escape and a backdrop click, `/agents` without the builder and with its link, the `?view=boxes` redirect, and `/systems` with the cards, the racks and the builder in that order. `tests/spec0050.test.ts` covers the builder itself.
5. **The cards:** `spec0067.test.ts` covers the eight cards in order, every card off when nothing is set up, each card live, and stale, local, failing and unreachable states. It also checks that no address, connector name or private path appears.
6. **The Pin:** `spec0067.test.ts` covers the geometry line, its checks in storage, the brief and JSON, and a task body that `checkNewTask` accepts, with a title of at most 200 characters and valid labels. It also checks that the overlay posts only to the task route on a click, with the button off and its reason when sending is not allowed.
7. **The checks:** `python3 scripts/check_docs.py`, and `npm run lint`, `npm test` and `npm run build` in `services/web`.

## Decision log

- 2026-12-07: Profile moved to the account menu, not removed. The avatar already opens it, and the breadcrumb and palette still need its label, so `Nav.account` keeps it in `top`.
- 2026-12-07: The backlog reader refuses a file over the cap instead of reading its first 512 KiB, because JSON cut short does not parse and the panel would mislead.
- 2026-12-07: The cards match a VPS app by a saved connector's name and never show that name, so an operator's naming cannot leak a host into the page.
- 2026-12-07: Send to /work reuses the task route and its checks instead of adding a pin endpoint. The route already keeps the actor, admin rule and same-origin rule.
