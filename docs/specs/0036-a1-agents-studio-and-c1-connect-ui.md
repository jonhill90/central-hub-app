---
id: SPEC-0036
kind: spec
title: The A1 Agents Studio on /agents and C1 Connect & Guardrails on /connect, read on the server and changed live through /api/v1/workbench/*, with a Connect section in the menu
status: done
created: 2026-12-04
updated: 2026-12-06
accepted-evidence: "PR #42, commit 361df38"
done-evidence: "PR #42, commit 361df38"
supersedes: []
superseded-by:
---

# Spec 0036: the A1 Agents Studio and C1 Connect & Guardrails

## Context

Spec 0035 gave loop-engine a store for the workbench's agents, model providers and models, today's usage from the policy ledger, and the web app's `/api/v1/workbench/*` proxy, but no page uses them: `/agents` still lists the read-only agent sheets, and nothing shows a provider, a model or the day's spend. A person cannot create an agent, give it skills and tools, pick its model and ceilings, connect a provider or switch a model on without calling the API by hand.

### What and why

On 2026-12-04 the owner picked two layouts from a design round of agent and provider pages, and asked for them as working pages in one slice, wired to the live API, with no new dependency and only the web app changed (AGENTS.md rule 9):

- **A1, split roster and tabbed workbench,** on `/agents`: the agents on the left, the chosen one's identity, skills, tools, model and policy, and box on the right, saved through the API.
- **C1, multi-provider grid and models matrix,** on `/connect`: every provider with its live status, a slot for each common one not yet connected, then tabs for the models, the MCP server and planned connectors, the skills and tools, and the policy gate with today's spend.
- **A Connect section** in the grouped menu of spec 0034, between Build and Account, also in the breadcrumb, the command palette and the Command Center's workspaces.

Each page must say something true when loop control is off, to a viewer, and when a source cannot be read: no number it did not get, and no button that does something a viewer may not.

## Approach

### 1. The first read (`src/lib/workbench-control.ts`, `src/app/workbench-view.ts`)

`loadWorkbench(cookie)` is what both pages read on the server before their first paint, by the proxy's own rules:

- `LOOP_ENGINE_API_URL` unset: `state: 'off'`, no cookie read and no call (`workbench-view.ts` checks the setting before it asks for the cookie);
- no valid `hub_session`: `state: 'signed_out'`, no call;
- else `state: 'on'` and the four list reads at once (`readWorkbench`: agents, providers, models, usage), each one GET through `loop-control.ts`'s `call` and each answer checked by the same `agentOut`, `providerOut`, `modelOut` and `usageOut` as the routes. A list that fails or is out of shape is `null`, with the app's fixed sentence for its reason in `notes`; the others still show.

`canWrite` is spec 0025's rule: loop control on (its token readable) and the person in `LOOP_ENGINE_ADMIN_GROUPS`. The pages decide only what to offer; every change goes through the routes, which check everything again. `workbench()` and `readWorkbench()` share one function for loop-engine's answer, so a route and a page read pass on the same fields.

### 2. The pages' own data and rules (`src/lib/workbench-catalog.ts`)

A pure module, so the client components import it: the answer shapes (`WbAgent`, `WbProvider`, `WbModel`, `WbUsage`, `WorkbenchView`); the statuses, runtimes, targets, kinds and id, handle and model id patterns, restated from `workbench-control.ts` (a test keeps them equal); and:

- **Skills:** a curated list of 37 slugs in five categories (code, research, security, ops, docs), kept here, not read from the skills repository.
- **Tools:** hub-mcp's fourteen tools by name (`hub_orient`, `notebook_search`, `notebook_read`, `c1_read`, `github_read`, `graph_query`, `graph_stats`, `loop_runs`, `loop_run_detail`, `loop_graphs`, `loop_start`, `loop_steer`, `loop_approve`, `loop_resume`; the last four change state and are opt-in) and four worker tools (`git_worktree`, `test_runner`, `safe_fetch`, `rag_search`).
- **Rules:** a rule kept as policy is stored with the prefix `[locked] `, so the lock is part of the saved text and loop-engine needs no new field.
- **Drafts:** `toDraft` and `draftBody` turn an agent into form text and back into a `PUT` body with the `version` read. An empty daily USD cap is `null` (unset), never `0`; `0` is sent only when typed. Numbers, the depth (0 to 5), the handle and model ids are checked before any call, and the server checks them again.
- **Templates:** Builder, Reviewer, Researcher and Blank; `newAgentBody` adds the typed id, name and handle (default `@<id>`), and loop-engine's defaults fill the rest.
- **Connect:** the four tabs (`?tab=models|connectors|skills|policies`), five provider slots (Anthropic, OpenAI, OmniRoute Gateway, Local Ollama, OpenRouter) each with a `secret_ref`, never a key, six roadmap connectors (Proxmox, Grafana, OPNsense, Keycloak, Azure OpenTofu, Obsidian) badged Read-Only or Approval-Gated, `money` ("Not reported" for a null cost), and `looksLikeKey`, the server's key test, for an early warning.

### 3. `/agents`, the A1 Agents Studio (`src/app/agents/page.tsx`, `src/components/AgentsStudioClient.tsx`)

The page reads the workbench and the agent sheets (`hub().getAgents()`) at once, and passes `?agent=`, `?tab=` and `?new=1` on as the first selection.

- **Roster (260px):** the count, **New Agent** (off with a title saying why for anyone but an admin), a filter, each agent with a two-letter monogram tinted by status, its name, handle and primary model, a status dot, and a link to its sheet when one has the same id. Below them, the agent sheets, read-only, each linking to its page. At the bottom, the fleet summary: spend today (`No calls yet`, the ledger's amount, or `Not reported`), calls today, and configured boxes (agents whose runtime is not `none`); each `Unavailable` when it cannot be read.
- **Workbench:** monogram, name, status pill, `v<version>`, **Delete** with an inline confirm (`DELETE`), and **Save** (`PUT` with the version read; a `409` says the agent changed and to reload). Five tabs:
  1. **Identity & Soul:** display name, handle, role, status, owner, `SOUL.md` with its length out of 16,000, and `RULES.md`: add, lock or unlock, and remove a rule that is not locked.
  2. **Skills:** search, category chips, "Selected only", and a grid of toggles; a saved skill not in the list is shown and can be removed.
  3. **Tools & MCP:** a switch for each tool, hub-mcp's and the worker's, the writing ones marked.
  4. **Model & Policy:** primary and fallback model from the saved models (or none, or a custom id), requests per minute, daily tokens, a daily USD cap whose empty value says "Unset", and the delegation depth, 0 to 5.
  5. **Box / Sandbox:** runtime (`k8s-job`, `container`, `none`), compute target (`c1`, `talos`, `azure`) and an opt-in GUI / VNC profile, with a note that saving keeps the execution spec in PostgreSQL and that nothing is dispatched until C5d.
- **New Agent drawer:** a slide-over with the four templates, agent id, display name and handle, checked before `POST`; the new agent is added and chosen at once. Escape or the scrim closes it.
- With loop control off, no session, or the agents unreadable, the right side says **Not connected** and why, and the sheets still open. A viewer sees the same studio with every field and change button disabled; the skill filters still work.

`/agents/[agent]` is unchanged.

### 4. `/connect`, C1 Connect & Guardrails (`src/app/connect/page.tsx`, `src/components/ConnectClient.tsx`)

- **Provider grid:** each saved provider with its kind, a status pill (`connected`, `not connected`, `degraded`, `unknown`), its latency, or "No answer" when it was probed and did not answer, or "Not tested"; its model count, `secret_ref` and masked `key_hint`; **Test** (`POST .../test`, which updates the status and latency in place), **Configure** and **Remove** (with its models, after a confirm). Then a dashed slot for each of the five common providers not saved, with **Connect**.
- **Connect / Configure Provider modal:** provider id, display name, kind, base URL, `secret_ref` and an optional key hint, and the callout "Raw API keys are never sent to or stored in PostgreSQL; reference a secret in OpenBao or an environment variable." Text that looks like a key is refused before any call; the server's sentence naming the field is shown as it comes.
- **Available Models:** search, a chip per provider, "Enabled only", an **Add Model** form (`POST`), and per model a switch (`PATCH {"enabled"}`) and a delete. The table scrolls inside its box on a phone.
- **MCP & Connectors:** hub-mcp, built in this repository, with its fourteen tools, and the six roadmap connectors, each "Planned seam": no status, uptime or count that does not exist.
- **Skills & Tools:** the same skills and tools as the studio, searchable, read-only.
- **Policies & Spend:** calls, tokens and spend today from `GET /api/v1/workbench/usage` (spend "Not reported" when the ledger has no cost, never a made-up amount), the by-principal table, the policy gate's rules (spec 0032), and each agent's ceilings (USD "Unset" when null).
- The tab is kept in the address (`?tab=`) with `history.replaceState`. With loop control off the page says **Not connected**, shows the slots, connectors and skills, and shows no number.

### 5. The menu and the home page

`SECTIONS` in `src/lib/nav.ts` gains `Connect` (`/connect`) between Build and Account; `Shell.tsx` gives it the `Plug` icon. The breadcrumb (`Central Hub / Connect`) and the command palette follow from the nav. The Command Center's workspaces gain a Connect card, and the Agents card now says what the studio does. CI's "Menu is plain links without scripts" still counts at least 15 links.

### 6. The look

Every new class starts `wb-` and every colour is a token. The accent stays on links and the menu (STD-0002), so a chosen item here is the text colour on `--accent-soft`, a switch that is on is filled with `--text`, and primary buttons are `.btn.primary`. Corners use `--radius` only. The studio's two columns stack under 860px; tabs and tables scroll inside their own boxes, and a table's scroller is `position: relative` so a hidden column label cannot escape its clip on a phone.

## Components (STD-0006)

None added. `services/web/package.json` and `package-lock.json` are byte for byte the same; the icons are `lucide-react`'s (`Plug`, `Cpu`, `Sparkles`, `Wrench`, `Box`, `KeyRound`, `ShieldCheck` and others already in the package).

## Out of scope

- Dispatching an agent's box: the runtime, target and GUI choice are stored only (C5d).
- Reading skills from the skills repository, or hub-mcp's tool list from hub-mcp at run time (AGENTS.md rule 9): both are restated here and tested against their names.
- Any connector beyond hub-mcp: the roadmap cards are labels, not seams.
- Per-provider latency history, uptime or charts: loop-engine keeps only the last probe.
- Editing an agent sheet file.

## Acceptance criteria

### Automated

Each test is in `services/web/tests/` unless named otherwise.

1. The rules restated for the pages equal the server's, and what the pages send is what the server takes: `workbench-ui.test.ts` "the restated rules agree with the server's (spec 0036)": `lists the same statuses, runtimes, targets and kinds, and the same id, handle and model id patterns`, `grants hub-mcp's tools by name, and every skill and tool is a short unique slug` (renamed by spec 0039, which adds eight tools), `every template makes a body the server takes, and a bad id, name or handle is refused before any call`, `a draft saves as a PUT body the server takes: an empty cost cap is null (unset), never 0, and the version read goes with it`, `a locked rule keeps its lock in its saved text, and toggles back`, `the provider slots name only references, which the server takes; a key typed in is caught first`, `money says "Not reported" for an unknown cost, never a made-up amount`, `filters skills by words, category and the chosen ones, and models by words, provider and switch`.
2. The studio, in `workbench-ui.test.ts` "the A1 Agents Studio (spec 0036)": `shows the roster with monograms, handles, models and status, the selected agent's workbench and the fleet summary`, `shows a viewer the same studio read-only: New Agent, Save and Delete off with a reason, the fields disabled`, `the skills, tools, policy and box tabs show what the agent has`, `with no workbench agent, prompts New Agent; the drawer offers the four templates`, `with loop control off or no session, says Not connected and still lists the agent sheets`.
3. Connect, in `workbench-ui.test.ts` "C1 Connect & Guardrails (spec 0036)": `shows each saved provider with its live status, latency and reference, and a slot for each common one not saved`, `lists the models with real switches and the four tabs, honouring ?tab=`, `Policies & Spend shows the ledger's numbers, "Not reported" for a null cost, the gate and each agent's ceilings`, `the provider modal says keys are never stored, and a viewer gets no change button`, `with loop control off, says Not connected, shows the slots to connect and no number`.
4. The first read, against a loopback mock of `loop-engine serve`, in `workbench-ui.test.ts` "the pages' server-side read (spec 0036)": `with LOOP_ENGINE_API_URL unset, reads no cookie and calls nothing; both pages say Not connected`, `with no valid session, is signed_out and calls nothing`, `reads the four lists at once for an admin (canWrite) and a viewer (read-only), each answer checked`, `a list that fails or is out of shape is null with its sentence; the others still show`, `/agents and /connect render the live studio and connect page for a signed-in admin`.
5. The boundaries, in `workbench-ui.test.ts` "the shell and the styles (spec 0036)": `the menu's Connect link has the Plug icon, and the studio keeps a 260px roster that stacks on a phone`, `a server page calls nothing from a client module: it imports only components and types from one`, `the components change data only through /api/v1/workbench with the action header`. `seam.test.ts` still passes: no component imports a database driver or `fs`.
6. The menu: `nav.test.ts` `has the Connect link (spec 0036)` and `groups the workspaces as Operate, Build, Connect and Account, in order, each page once` (with the breadcrumb `Central Hub / Connect` in `builds the breadcrumb from the nav and the path, the last crumb unlinked`); `shell.test.ts` `shows Operate, Build, Connect and Account with their links, and the Lab Map shut on home` and `marks exactly the current workspace, also under it` (now with `/connect`); `palette.test.ts` `still reaches every workspace, area and room, each once`; `command-center.test.ts` `shows the live numbers, the ask waiting with its fail-closed default, the board and the workspaces` (now with the Connect card).
7. The theme: `slate.test.ts` (accent only where allowed, corners through `--radius`, no hex colour outside `tokens.css`) and `contrast.test.ts` `spec 0036: the studio's and Connect's text on their tints reaches 4.5:1`, both themes.
8. The built app, in `.github/workflows/ci.yml`: the `app` job's `npm run lint`, `npm test`, `npm run build`, "Contract tests against the running app", and "Menu is plain links without scripts" (at least 15 links); the `docs` job's doc-standards and link checks.

### Manual (what the owner checks)

- [ ] At 1440 by 900, dark, against a live `loop-engine serve` on PostgreSQL 16: `/agents` with the roster and each of the five tabs, and the New Agent drawer; `/connect` with the provider grid, the models matrix and the provider modal; `/connect?tab=policies` in light.
- [ ] At 390 by 844: `/agents` with the roster above the workbench, `/connect` with the cards in one column, neither wider than the screen.
- [ ] As an admin: save an agent and see its version go up; save the same page again from a second tab and see the 409 sentence; switch a model off; test a provider.

## Not tested

- `[not tested]` Clicking in a browser in CI: the components are rendered on the server in the tests, and their requests are the routes' tested contract (spec 0035); the owner's manual check and the screenshot run cover the clicks.
- `[not tested]` The skill slugs against the skills repository: the list is curated here on purpose.
- `[not tested]` A provider probe reaching the internet in CI: loop-engine's own tests use a stub probe (spec 0035).

## Exit path

- **The studio and Connect:** delete `AgentsStudioClient.tsx`, `ConnectClient.tsx`, `workbench-api.ts` and `src/app/connect/`, and put back the sheet grid in `src/app/agents/page.tsx`; `/api/v1/workbench/*` and loop-engine are untouched.
- **The first read:** `loadWorkbench` and `readWorkbench` are the only page readers; another backend is another implementation of them returning the same `WorkbenchView`.
- **The menu:** remove the `connect` section from `SECTIONS` and its icon in `Shell.tsx`.
- **The lists:** `SKILLS`, `TOOLS`, `TEMPLATES`, `PROVIDER_SLOTS` and `CONNECTORS` in `workbench-catalog.ts` are plain data; reading any of them from a service later replaces one constant.

## Points to (read when)

- [Spec 0035](0035-workbench-agents-providers-models-api.md): read for the API these pages call, its refusals and the provider's key rules.
- [Spec 0034](0034-rolling-hill-logo-grouped-hybrid-nav-and-augmented-slate.md): read for the menu's sections and the augmented slate tokens.
- [Spec 0032](0032-ai-policy-budget-and-delegation-gate.md): read for the policy gate and the usage ledger the spend comes from.
- [Spec 0025](0025-web-loop-control-actions.md): read for who may change anything and the action header.
- [The web app reference](../reference/web-app.md#the-workbench-pages): read for how to run the pages against loop-engine.

## Decision log

- 2026-12-04: a locked rule is stored as text with a `[locked] ` prefix rather than a new field, so loop-engine and its schema stay as spec 0035 left them.
- 2026-12-04: the switches and chosen cards are filled with the text colour, not the accent, so STD-0002's rule that the accent marks only links and the menu holds.
- 2026-12-04: spec 0034's two menu tests are renamed to include Connect, and its acceptance line names them so.
- 2026-12-04: a provider that was probed and did not answer says "No answer", not "Not tested", since loop-engine records the probe's time with no latency.
