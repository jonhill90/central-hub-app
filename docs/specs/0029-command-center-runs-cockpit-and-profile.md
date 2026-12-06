---
id: SPEC-0029
kind: spec
title: The Command Center, the /runs loop cockpit with GET /api/v1/runs/graphs/{name}, the top bar's account menu and live bell, and /profile
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #34, commit 36933fb"
done-evidence: "PR #34, commit 36933fb"
supersedes: []
superseded-by:
---

# Spec 0029: the Command Center, the runs cockpit, the account menu and /profile

## Context

The web app's home page still says that nothing is connected and nothing waits, although the runs view ([spec 0022](0022-loop-runs-view.md)) and the fact graph ([spec 0015](0015-facts-postgres-reader.md)) can now be read. `/runs` is one table: a run's graph cannot be seen, though `loop-engine serve` now answers each graph's nodes, panels and edges at `GET /graphs/<name>` ([spec 0028](0028-supervisor-graph-pressure-gate-and-topology-api.md)). The top bar's bell says that nothing reports to it, and its avatar is a plain mark that knows nobody, even with sign-in on ([spec 0009](0009-top-bar-search-bell-theme-avatar.md)). A signed-in person has no page to see who they are signed in as, reach the identity provider's account page, or sign out.

### What and why

The owner's brief for this slice, on 2026-12-04, asked for five things in `services/web/`, with no new dependency:

- a route that passes one graph's topology on, under the graph list's rules;
- the top bar's avatar as an account menu, and the bell as a live list of the runs waiting on a person;
- a `/profile` page: identity, a link to change the password and 2FA in Keycloak, sign out, an avatar studio, and display defaults kept in the browser;
- a Command Center at `/` whose every number is live or says it is unavailable;
- four views of `/runs` (graph, terminal tree, night-shift grid, verdict sorter and table), and a graph and timeline on each run's page.

## Approach

### 1. `GET /api/v1/runs/graphs/{name}`

`src/lib/loop-control.ts`'s `getGraph` follows the graph list's order ([spec 0026](0026-loop-graph-catalog-and-discovery.md)), and each refusal makes no call:

1. With `LOOP_ENGINE_API_URL` unset, it answers `503` `loop_control_not_configured` without reading the cookie: the route passes the cookie as a function, called only once the setting is on. The sign-in proxy lets the `GET` through while the setting is unset (`isGraphGet`).
2. Without a valid `hub_session` of any admitted group, it answers `401` `sign_in_required`.
3. A name that is not a plain file name (`GRAPH_FILE`, no `/` or `..`) is `400` `bad_request`.
4. Otherwise it makes one `GET /graphs/<name>`, with the same timeout, no redirect, size cap and redaction as every loop-engine call.

`graphTopology` keeps only `name`, `id`, `format`, `description`, `entry`, `max_rounds`, `valid`, `nodes`, `panels` and `edges`, each checked:

- a node is its `id`, `kind`, `description`, routing fields and model alias;
- a panel is its `id`, `judges`, `join`, `quorum` and `description`;
- an edge is `from`, `to`, `on`, and `max_rounds` and `on_exhausted` where set.

An answer that names a node it does not have, or a different file, is `502` `loop_api_bad_response`. An invalid graph passes on as its name and codes only. A refusal from loop-engine (`404` for a missing file, say) passes on as its fixed reason and sentence and loop-engine's status, never loop-engine's own text, even redacted. No URL, token, path, connection or `node_count` passes. The OpenAPI file has the operation and the schemas `LoopGraphTopologyResult`, `LoopGraphTopology`, `LoopGraphNode` and `LoopNodeId`.

### 2. The account menu, the live bell and `/profile`

`src/lib/viewer.ts` runs on the server only, and the layout passes what it reads to the top bar:

- `readViewer()` unseals `hub_session` with the existing `deriveKey` and `unseal`. It gives the browser the name, subject, groups (without Keycloak's leading `/`), expiry, and `${issuer}/account` as `accountUrl`; never the cookie or a secret. With sign-in off it reads no cookie and answers local mode. Broken sign-in is signed out with no account link.
- `readPendingAsks()` asks the data client for at most 10 `PAUSED_ASK` runs. Any failure is `{ known: false }`, never 0.

The avatar opens a menu with these items:

- who is signed in, with group pills, or "Local mode (sign-in off)", or "Not signed in";
- **Profile & preferences**;
- with sign-in on, **Change password & 2FA**, a new tab to `accountUrl`;
- **Sign out** (`/auth/logout`) or **Sign in** (`/auth/login`), as plain `<a>` links, so nothing fetches them ahead.

The bell shows a count only when the asks are known. It lists each waiting run with a link to its page, or says "No runs waiting for you", or "Runs database not connected".

`src/lib/profile-prefs.ts` keeps the person's choices in `localStorage` (`hub_profile_prefs_v1`) and shares them across tabs (the `hub:prefs-changed` event and the storage event):

- an avatar: initials, one of eight drawn presets, or an image. The image is a PNG, JPEG or WebP data URL of at most 64 KB, cut to a centred 128 by 128 square on a canvas; SVG is never taken, so it cannot carry script;
- motion: `system` or `reduced`, which sets `data-motion="reduced"` on `<html>`, honoured as `prefers-reduced-motion` is;
- the default `/runs` view, and the default `/facts` view (kept for when `/facts` has views; it shows its table today).

Every stored value is checked on reading, and a bad one falls back to its default.

`/profile` (in the side menu and the palette) has four cards:

- **Identity & access:** the name, subject, groups, session end and auth mode.
- **Security & session:** the account page, for the password, 2FA and active sessions, which live in Keycloak; Central Hub keeps none of them. Sign out or sign in.
- **Avatar studio:** a preview, the eight presets, an upload and a reset to initials.
- **Display & cockpit defaults:** the theme (the same choice as the top bar's toggle), motion, and the two default views.

### 3. The Command Center at `/`

`src/lib/command-center.ts` is pure. Each number is `{ known, value, detail }`, and an unknown one shows "Unavailable" with its reason. `deriveRunBoard` sorts the runs into Running, Needs Jon, Delivered, Blocked / Failed and Unknown each time the page is read; nothing is stored. The page reads the newest 50 runs, the fact graph's counts, the catalog and the agent sheets. It shows:

- five numbers: runs, the asks waiting, verified facts, agents and areas;
- every waiting ask, with how long it has waited, "Default if no reply: stays paused (fail-closed)" and a **Review & answer** link; or "All clear"; or "Not connected";
- the board as a bar, a legend, and a link per status to `/runs?status=`;
- links to the workspaces, and the areas.

### 4. The `/runs` cockpit and each run's page

`src/lib/graph-layout.ts` lays a topology out, and is pure and deterministic:

- A depth-first walk from the entry, in the file's edge order, finds the edges that go back (the retries).
- The main lane keeps the top row of every column. It runs from the entry along each step's first `PASS` or plain edge, else `YES`, and never to an abort.
- Every other step sits one column after its furthest predecessor. An edge from off the lane back onto it does not count.
- A forward edge is a curve, with its label in the gap after its source. A retry is an arc above the lane, or below the boxes. An edge within a column is a short line, or a bracket. Labels in one gap are pushed apart.
- A panel's judges are drawn inside the panel's box.

`GraphTopologySvg` draws the layout with the theme's tokens: a coloured rail and a label for each kind, and each verdict as a word on a chip.

`/runs` takes `?view=` (`graph`, `tree`, `grid`, `table`), and the views are links, so they work without script. With no `?view=`, the browser's default from `/profile` applies, else the table. The page passes `view` and `graph` on to no query.

- **Graph:** a picker of loop-engine's graphs, and the chosen graph drawn, with the latest run's final node lit and, once delivered, the verified receipt stamp. The page reads the list and the first topology on the server only when the address asks for this view; another graph comes from the route in section 1. With loop control off, signed out or unreachable, it says why, in read-only mode.
- **Terminal tree:** the runs grouped by graph in box-drawing lines, each with a glyph, status, final node, tokens and receipt prefix. Above it, the escalation bar: paused, unknown and blocked against running and delivered.
- **Night-shift grid:** one card per run, with a status rail, graph, tokens, receipt chip and link.
- **Verdict & table:** the verdict sorter (Delivered, Running / Paused, Blocked / Failed, Unknown) as a bar and filter buttons, over the full table of spec 0022.

Each run's page keeps its summary and the controls of [spec 0025](0025-web-loop-control-actions.md). A tab chooses one of two views:

- **Visual cockpit:** the run's graph, from its `graph_id`'s file, with each step's latest verdict on it (`nodeMarks`; a paused run's ask is PAUSED). A delivered run gets the receipt stamp. A timeline merges steps and events, oldest first.
- **Detailed tables:** the step and event tables of spec 0022, unchanged and always in the page.

### 5. Theme

`--info` and `--danger` (with `-bg`) join `tokens.css` in both themes, for slate rule 4's "doing blue" and "blocked red". `RUNNING` and `FAILED` pills use them. Every colour stays a token, and `--accent` keeps to links. Animations stop under `prefers-reduced-motion: reduce` or `html[data-motion="reduced"]`.

## Components (STD-0006)

None added. `services/web/package.json` and `package-lock.json` are byte-identical. The views are React 19, TypeScript, CSS and inline SVG with the existing `lucide-react`.

## Out of scope

- Views on `/facts`; the stored default waits for them.
- Answering an ask from the bell or the Command Center: both link to the run's page, where the spec 0025 controls are.
- Live updates without a reload.
- A profile stored on a server, or anything written to Keycloak.

## Acceptance criteria

1. The topology route answers as section 1 says, in `services/web/tests/loop-graphs.test.ts` "GET /api/v1/runs/graphs/<name> (spec 0029)":
   - off, `503` with no call and no cookie read, for anyone: `answers 503 loop_control_not_configured with no call and no cookie read while loop control is off, whoever asks`;
   - no session, `401` before the name is looked at: `answers 401 sign_in_required with no call without a valid session, before the name is looked at`;
   - a bad name, `400`: `refuses a name that is not a plain .json file name with 400 bad_request and no call`;
   - a viewer and an admin get the topology from one bodiless `GET`: `gives a lab-viewers and a lab-admins session the graph's nodes, panels and edges from one bodiless GET`;
   - only the named fields pass: `passes on only the named fields, checked, and never the token, URL, a connection or a path`;
   - fixed reasons, with loop-engine's own refusal text never passed on: `an invalid graph is its name and codes; a bad shape, another graph, a refusal and a redirect are fixed reasons`;
   - the proxy: `the sign-in proxy lets the GET through to its 503 while off, and needs a session once on`.
2. The OpenAPI file has `GET /api/v1/runs/graphs/{name}` (`contract/openapi.test.ts`). Against the built app it is `503`, valid against `LoopControlError`, and `405` for other methods. `LoopGraphTopologyResult` takes all six starter graphs and an invalid one, and refuses a connection, a path or an unknown field: `contract/loop-control.test.ts` "GET /api/v1/runs/graphs/{name} (spec 0029)". CI's step "Sign-in is enforced by the built app" checks `503` off, `401` on and `307` for `/profile`, without a session.
3. The layout places every step of all six starter graphs once, with no two boxes overlapping, every edge and label inside the picture, and arcs only for edges that go back; the same input gives the same output (`tests/graph-layout.test.ts`, one case per graph). The supervised lane is six columns with its two retries as arcs: `lays out the supervised lane from health_gate in six columns, with its two retries as arcs back to lane_worker`. pr-review-loop's escalation comes after its panels: `puts pr-review-loop's escalation after both panels, so only its three retries go back`. Edge cases: `handles a self-loop, a cycle with no way out and a step nothing reaches`.
4. The graphs in `tests/fixtures/loop-graphs/` are this app's own copy of loop-engine's `GET /graphs/<name>` answers (AGENTS.md rule 9). CI's `docs` job step "The web app's copy of the starter graphs' topology is what loop-engine's GET /graphs/<name> draws (spec 0029)" fails on any difference.
5. The viewer and the asks, in `tests/profile.test.ts`:
   - local mode reads no cookie: `is local mode with sign-in off, and never reads a cookie for it`;
   - a session gives only its named fields: `gives a signed-in person their name, subject, groups (no leading slash), expiry and the account page, and nothing else`;
   - signed out: `is signed out, with the account page, for no cookie, a bad one or an expired one; broken sign-in offers no link`;
   - the asks, or not known: `lists the runs paused on a question, or is not known when the runs cannot be read`.
6. The preferences, in `tests/profile.test.ts`:
   - bad values fall back: `reads back only allowed values, each falling back to its default`;
   - images: `takes a PNG, JPEG or WebP data URL of at most 64 KB, and never SVG, a link or script`;
   - the store: `saves and loads through the store, checked on the way in`;
   - initials: `makes initials from a name`.
7. The top bar, in `tests/profile.test.ts`: `the avatar is a menu button that names who is signed in`, `the avatar face is an image, a preset, the initials or the person mark` and `the bell counts the asks only when they are known, and links none it does not have`. `tests/topbar.test.ts` (spec 0009) checks that the shell passes the viewer and the asks.
8. `/profile`, in `tests/profile.test.ts`:
   - local mode: `in local mode: the four cards, no account link and no sign-out`;
   - signed in: `signed in: name, subject, groups, session end, the account page in a new tab and sign out as a plain link`;
   - the menu and the palette: `the client renders the same for a viewer passed in, and is in the menu and the palette`.
9. The Command Center, in `tests/command-center.test.ts`:
   - the board: `puts every status in one bucket, the shares adding up to 100`, `an empty board is all zeroes, and a status it does not know counts as unknown`;
   - the asks: `lists the asks longest-waiting first and says how long they have waited`;
   - typed absence: `a closed, unconnected or failing source is unknown, never 0`;
   - the page: `shows the live numbers, the ask waiting with its fail-closed default, the board and the workspaces`, `says all clear with no ask waiting, and not connected when the runs cannot be read`.
10. The views, in `tests/runs-cockpit.test.ts`:
    - links: `switches between four views by link, keeping the runs query`;
    - each view: `table: the verdict sorter over the full table`, `tree: runs grouped by graph in box-drawing lines, with the escalation bar`, `grid: one card per run with its status rail, graph, tokens and receipt chip`, `graph: read-only mode explained when the graphs cannot be listed, and the drawing when they can`;
    - the stamp: `a delivered run gets the verified receipt stamp on its graph`;
    - marks and timeline: `finds a run's graph file by its id, else by the id's stem`, `marks each step's latest verdict, and the step a paused run asks at`, `the timeline merges steps and events oldest first, an event before a step at the same instant`;
    - served: `draws the chosen graph for a viewer on the first paint, and calls nothing for the other views`, `says why there is no drawing while loop control is off, reading no cookie`, `the run page keeps every table, and draws the graph only when the run's graph file is there`.
11. The earlier pages still pass: `tests/runs-page.test.ts` (spec 0022) and `tests/runs-control-page.test.ts` (spec 0025). The latter now names the control buttons, since the sorter and tabs add plain buttons.
12. The theme: `tests/contrast.test.ts` checks `--info`, `--danger` and `--warn` at 4.5:1 on their own fill and on every surface, in both themes. `tests/slate.test.ts` still finds no hex colour outside `tokens.css` and `--accent` only where allowed.
13. Every doc passes `python3 scripts/check_docs.py` and `scripts/check-links.py`.

### Manual (what the owner checks)

- [ ] Signed in on the deployed app, open the account menu, follow **Change password & 2FA** to Keycloak, and sign out from it.
- [ ] Pick each `/runs` view, set a default on `/profile`, and open `/runs` with no `?view=`.

## Not tested

- `[not tested]` A real Keycloak account page; the tests check the link only.
- `[not tested]` The canvas resize of an uploaded image in a browser. The data URL check that guards what is kept is tested; the look was checked in headless Chromium.
- `[not tested]` The look. It was checked by rendering every view in headless Chromium at 1440 by 900 and 390 by 844, in both themes, with no console error and no horizontal overflow; screenshots are not kept in the repository.

## Exit path

Each piece goes on its own:

- **The route:** delete `src/app/api/v1/runs/graphs/[name]/`, the topology block in `src/lib/loop-control.ts`, `isGraphGet` in `src/proxy.ts`, the operation and four schemas in `openapi/hub-api.yaml`, the tests, and CI's lines. Unsetting `LOOP_ENGINE_API_URL` turns it off without a change.
- **The cockpit:** delete `RunsCockpit`, `GraphTopologySvg`, `RunDetailCockpit`, `src/lib/graph-layout.ts`, the fixtures and the CI step. Put the spec 0022 table back in `/runs` and the tables in the run's page.
- **The Command Center:** put back the tiles page, and delete `src/lib/command-center.ts`.
- **The account menu and `/profile`:** delete `src/lib/viewer.ts`, `src/lib/profile-prefs.ts`, `AvatarFace`, `ProfileClient` and `src/app/profile/`. Put back the plain bell and avatar, and the layout's catalog-only read. The browser's `hub_profile_prefs_v1` key is then unused.

Replacing them: any other drawing of the same topology answer, or any other source for the viewer and the asks behind the same two functions.

## Points to (read when)

- [Spec 0026](0026-loop-graph-catalog-and-discovery.md) and [spec 0028](0028-supervisor-graph-pressure-gate-and-topology-api.md): read for the graph list and loop-engine's `GET /graphs/<name>`, which section 1 passes on.
- [Spec 0022](0022-loop-runs-view.md) and [spec 0025](0025-web-loop-control-actions.md): read for the runs view and its controls, which the cockpit keeps.
- [The web app reference](../reference/web-app.md): read for the routes, pages and settings.
- [The slate theme](../standards/0002-slate-theme.md): read for the tokens.

## Decision log

- 2026-12-04: `GET /api/v1/runs/graphs/{name}` checks the session before the name, as the control routes check the caller before the body, so a signed-out probe learns nothing about names.
- 2026-12-04: unlike the control routes, which pass on loop-engine's refusal sentence redacted and clipped, this read route answers only the fixed sentence for each reason, so a path or connection name in loop-engine's text can never reach the browser. The cookie is read only after the off check (review of the first push).
- 2026-12-04: an invalid graph passes on its `error_codes` as well as `name` and `valid`, as the graph list does, so the picker can say why it cannot draw one. `node_count` is dropped, since the nodes are there.
- 2026-12-04: the default `/runs` view is the table, both on the server and as the stored default. A page with no script and no `?view=` then shows what it showed before, and the spec 0022 tests hold.
- 2026-12-04: the graph view reads loop-engine only when `?view=graph` is in the address, so the other views and every viewer's default page make no call (spec 0026's "a viewer's page asks nothing").
- 2026-12-04: `--info` and `--danger` were added for slate rule 4's blue and red, which the theme named but had no tokens for. Delivered stays the neutral `--text`, since green is not for badges (rule 3).
- 2026-12-04: a branch's or an ask's `YES` or `NO` is shown as a plain mark, not as pass or fail: it is a choice, not a verdict.
- 2026-12-04: `.sys-table` gets row lines and padding, so the tables on `/systems`, `/work`, `/facts` and `/runs` read alike.
- 2026-12-04: the layout gives an empty icon (`data:,`), so the browser asks for no `/favicon.ico`, which the app does not serve.
