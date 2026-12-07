---
id: SPEC-0049
kind: spec
title: Brand marks in place of monograms, no Lab Map, a five-section Connect workspace with a custom skill source registry, /work epics with auto-refresh, and honest words about the loops
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "Owner approval 2026-12-06: the spec 0049 scope (brand logos, the Lab Map removed, /connect split, custom marketplaces and skills, /work epics and live refresh, the loops' attribution fixed), with no new third-party dependency"
done-evidence: "This spec's pull request, feat/spec0049-logos-connect-split-kill-lab-map-work-epics"
supersedes: []
superseded-by:
---

# Spec 0049: brand marks, the Connect workspace, skill sources and /work epics

> **Live-proven (2026-12-06, spec 0061):** built and merged (done means built and merged, platform D-0074, proposed); c1 runs app commit `b60a2655` (spec 0055). The pages and the skill source registry ship with no switch; none of the checks below has been made on c1. Manual checks below: 0 of 5 ticked.

## Context

A UI audit of the app (2026-12-06) found six problems:

- **Colliding monograms.** Spec 0036's `monogram()` drew two capital letters for every provider, connector and agent, and they collided:
  - OpenAI, OpenRouter and OPNsense were all `OP`.
  - The `ollama` slot and spec 0047's `local-ollama` preset were both `LO`, two ids for one local server.
- **A stale Lab Map.** Spec 0001's catalog of areas and rooms sat in a shut **Lab Map** at the bottom of the menu and again at the bottom of the home page. Its static rooms said `keycloak` was "not connected" whatever the live connectors said.
- **An overloaded `/connect`.** It carried about seven concerns on one page. Spec 0047's lane, open-weight, was a section of its own ("Fast Open-Weight") above three more provider-shaped grids. Identity was managed nowhere, and OpenBao, Kubernetes, Paperclip and Tailscale could not be saved as connectors.
- **No skill source but the pinned one.** There was no way to add a marketplace, a plugin repository or a custom skill: only the one pinned `jonhill90/skills` commit (spec 0042).
- **No epic or sub-task authoring on `/work`.** `parent_task_id` powered **Run Task DAG** (spec 0047), but no form could set it. The board never refreshed itself.
- **False attribution.** Specs 0047 and 0048 called their seven operational loops "the paper's" (arXiv:2608.21156v2). The paper names no operational loop and no G-Exec, G-Recover, G-Contradict, G-Saga, G-Onto, G-Evolve or G-Topology. These are Central Hub's own deterministic loops, loosely inspired by its Fig. 8 and by SagaLLM. `/loops` also called its list of loop files a "Graph catalog", beside the Knowledge Graph on `/facts` and the Coordination Graph on `/agents`.

The owner approved this scope on 2026-12-06, with no new third-party dependency (STD-0006).

### What and why

- **Real marks, no package.** Each mark is vendored 24 by 24 path data, as hill90-app does it, but nothing is copied from hill90-app (which has no licence).
  - The marks come from Simple Icons 16.37.0 (CC0) and Lobe Icons 1.104.0 (MIT), both at least 14 days old.
  - Where neither offers a free file, the mark is plain geometry drawn here.
  - [brand-icons-provenance](../reference/brand-icons-provenance.md) lists every mark's source and licence.
  - Colours are theme tokens: the app keeps no hex colour outside `tokens.css`.
- **One provider, one card.** Open-weight is a lane: a filter pill, not a place. A provider appears once, whether it is saved or offered.
- **Each concern its own route.** Five sections share one tab strip, and every old `?tab=` link still lands, through a `307`.
- **A registry, not a fetcher.** A skill source records where skills may come from. Nothing is cloned or run, so a source needs no new network path. Agents are still given the pinned, hashed catalog until a person reviews and pins a source.

## Approach

### Brand marks

- `services/web/src/lib/brand-icons.ts` holds 36 marks. Each has its title, source, upstream file, whether it has an accent, and its path (filled, or stroked for a drawing made here).
  - The model marks: `anthropic`, `claude`, `openai`, `chatgpt` (OpenAI's drawing in ChatGPT's colour), `codex`, `google`, `gemini`, `groq`, `cerebras`, `together`, `openrouter`, `ollama`, `vllm`, `mistral` and `huggingface`.
  - The identity and systems marks: `github`, `obsidian`, `authentik`, `oidc`, `kubernetes`, `proxmox`, `opnsense`, `grafana`, `tailscale`, `docker`, `postgres`, `argocd`, `opentofu` and `mcp`.
  - The marks drawn here: `omniroute`, `acpx`, `hub-mcp`, `entra`, `keycloak`, `openbao` and `paperclip`.
- Every mark but `chatgpt` is its own drawing.
- `FALLBACK_MARK`, a plain box, is what any other slug draws.
- Three resolvers decide which mark is shown. None of them reads a display name:
  - `providerSlug`: by kind, then the `acpx://` harness, then the base URL's host, then the provider id.
  - `connectorSlug`: by connector kind.
  - `agentSlug`: by the agent's primary model's provider.
- `BrandIcon.tsx` draws a mark, and `BrandTile` puts it in spec 0036's tile. They replace `monogram()`, which is deleted, at every place it was used:
  - provider cards and model rows;
  - the harness Quick Connect;
  - connector cards and templates;
  - the hub-mcp card;
  - the Agents Studio roster and editor, and the `/chat` roster, header and messages;
  - the coordination graph's agent nodes.
- A catalog sheet's tile is a document glyph.
- `tokens.css` gains `--brand-<slug>` for the 27 coloured marks in all three theme blocks. Each starts from the vendor's colour and is moved toward white (dark theme) or black (light theme) until it reaches 3.2:1 against both the surface and the raised fill.

### No Lab Map

- **Menu.** `Shell.tsx` loses the Lab Map `<details>` and its area groups.
- **Home page.** `CommandCenter.tsx` loses its folded Lab Map, and the home page no longer reads the catalog.
- **Palette.** `palette.ts` no longer lists areas or rooms; it lists the Connect workspace's sub-routes instead.
- **Catalog pages.** `/areas/<id>` and `/rooms/<id>` are still served by link. Their breadcrumb is `Central Hub / Catalog / …`. Only `src/lib/catalog.ts` reads the catalog (rule 5).

### The Connect workspace

`CONNECT_TABS` names five sections, each its own page under `src/app/connect/`, all read by `connectView()`:

| Route | Section | Holds |
|---|---|---|
| `/connect` | AI Models & Harnesses | The **Providers & Harnesses** grid, **Available Models** and the acpx **Harness workers** |
| `/connect/identity` | Identity & Access | The sign-in provider as set, and five identity provider cards |
| `/connect/systems` | Systems & Infrastructure | hub-mcp's 29 tools, the saved connectors and eleven quick-connect cards |
| `/connect/extensions` | Marketplaces, Plugins & Skills | The skill source registry above the bundled marketplace |
| `/connect/guardrails` | Guardrails & Vault | The vault's status, the policy gate, the ceilings and today's spend |

- **Old links.** `/connect?tab=connectors|marketplace|skills|policies|identity` and the words `systems`, `extensions` and `guardrails` redirect (`307`) to their section. Anything else stays on `/connect`. `?connect=1` still opens the provider form.
- **The grid** (`src/lib/connect-catalog.ts`). `PROVIDER_CATALOG` is the Quick Connect harnesses, then the direct-API slots, then the open-weight presets, each once:
  - Spec 0036's `ollama` slot is dropped. The local Ollama is the `local-ollama` preset, and a saved Ollama on loopback or a cluster Service takes its place.
  - The lane pills, **All**, **Subscriptions**, **Open-Weight**, **API** and **Local**, filter saved and unsaved cards alike and show their counts.
  - A saved preset keeps **Add N suggested models**, and a saved harness keeps **Add model**.
  - The "Fast Open-Weight" section and the "Zero API Key" copy are gone.
- **Identity** (`src/lib/identity.ts`, `ConnectIdentity.tsx`):
  - It reads the same settings sign-in reads (`loadConfig`), never the client secret.
  - It shows the mode (off, misconfigured with its reason, or OpenID Connect on), the issuer, the Keycloak realm, the client, the allowed and admin groups, the discovery link and the signed-in person with their role.
  - It shows a saved Keycloak connector's status.
  - Five cards cover Keycloak, authentik, Microsoft Entra ID, GitHub OAuth (through a broker, since GitHub issues no ID token) and generic OIDC. Each names its issuer form and what it needs. The one the issuer belongs to says **in use**.
- **Connectors.**
  - The kinds `openbao`, `kubernetes`, `paperclip` and `tailscale` are added. loop-engine probes them with no key, at `/v1/sys/health`, `/version`, the URL itself and `/api/v2`.
  - The templates add GitHub, OpenBao, Kubernetes (c1), Paperclip and Tailscale to spec 0042's six.
  - On c1 only GitHub (`git_forge`) does useful work. Paperclip (on the VPS, behind the off vps-egress switch), an in-cluster OpenBao, Obsidian and the lab hosts are probe-only cards: loop-engine's c1 egress policy does not let it reach them, and spec 0059's c1 badges say so (corrected by spec 0062 to match [the web app reference](../reference/web-app.md)).
  - The kinds are restated in `workbench-control.ts` and the OpenAPI enum.
- **Guardrails.** The Secret Vault card names the backend in use (Kubernetes Secret, OpenBao or file), whether it is writable and the references it holds. It is an admin's only. The policy gate, the agent ceilings and today's spend follow.

### The skill source registry

- **Schema.** `loop.skill_sources` is additive, in PostgreSQL 16 and with SQLite parity:
  - `source_id`: `src-` and 8 to 64 hex digits.
  - `name`: 1 to 128 characters.
  - `kind`: `git_marketplace`, `plugin_repo` or `custom_skill`.
  - `repo_url` and `ref`: each nullable.
  - `description`: up to 1,000 characters.
  - `skill_markdown`: nullable, up to 64 KiB.
  - `enabled`, `created_by`, `created_at` and `updated_at`.
  - A table check ties the shape to the kind: a custom skill has markdown and no URL or ref, and a git source has a URL and no markdown.
- **Grants.** `facts_reader` gets `SELECT`. `facts_loader` gets `SELECT, INSERT, UPDATE, DELETE`.
- **Change trail.** It gains the `skill_source` kind. The connector kind `CHECK` is replaced additively, and SQLite's tables are rebuilt with their rows kept.
- **Upgrade test.** `tests/loop_schema_before_0049.sql` is the schema as it stood before this spec. hub-mcp's `tests/loop_schema.sql` is the new file.
- **loop-engine.** `src/loop_engine/skill_sources.py` validates every field:
  - `repo_url` is https to a named public host: never loopback, a cluster Service, a private suffix or an address. It names no user, query or fragment, and has no `..`.
  - `ref` is `[A-Za-z0-9._/+-]{1,128}` with no `..`; a 7 to 40 digit lower-case hex commit is allowed.
  - No name, description, URL, ref or markdown word may look like a key, a credential or private-key armour.
  - `kind` is fixed once made.
  - Routes: `GET` and `POST /workbench/skill-sources`, and `PATCH` and `DELETE /workbench/skill-sources/<id>`. Each change is a change-trail row in the same transaction.
- **The web app.**
  - Proxies: `GET` and `POST /api/v1/workbench/skill-sources`, and `PATCH` and `DELETE .../{sourceId}`, in `src/lib/skill-sources-control.ts`. They are admin-only, reads too.
  - Checks: a change needs this site's action header and origin. Every body is checked before any call, every answer is rebuilt to the contract's fields, and every answer is `no-store`.
  - The OpenAPI file describes the four new operations, 81 in all.
  - `/connect/extensions` lists the bundled `jonhill90/skills` first, then the added sources, each with a switch, Edit and Delete. It has **Add Marketplace / Plugin Repo** and **Author Custom Skill**, a `SKILL.md` editor that starts from a template.

### /work epics and auto-refresh

- **Parent Task / Epic.** The New Task drawer and the inspector take `parent_task_id`. `parentChoices` offers open tasks only, never the task itself or one of its descendants, epics first.
- **Depends On.** It is a multi-selector whose chosen tasks are chips. The ids may still be typed.
- **Add sub-task.** The inspector says whether a task is an epic, a sub-task or top-level. **Add sub-task** opens the drawer as **New Sub-task** under that epic, with its priority, repo and spec.
- **Auto-refresh (5s).** The live board and the open task's history are read again every 5 seconds while the tab is showing. The choice is kept in `localStorage` (`hub-work-auto-refresh`) and is off until chosen.

### Honest words

- **The loop files.** The seven operational loop files' descriptions now begin "G-X, one of Central Hub's own deterministic operational loops (not the paper's)". G-Recover's says it is Fig. 8-inspired and G-Saga's that it is SagaLLM-inspired. The same correction is made in `operational.py`, loop-engine's README and its tests, and the web app's fixtures follow (CI's topology check).
- **The labels.** `operational-graphs.ts` says the loops are the hub's own, and the badge `G-Exec · parallel task DAG` becomes `G-Exec · task DAG waves`.
- **Specs 0047 and 0048.** Each opens with a correction note, and their titles and accepted evidence no longer claim the paper.
- **`/loops`.** The catalog is headed **Loop Definitions (16)**, with a line telling it apart from the Knowledge Graph (`/facts`) and the Coordination Graph (`/agents`). `/runs` and `/loops` are unchanged.
- **The counts.** The README and the overview drawing say 29 hub-mcp tools and 16 loop definitions.

## Non-goals

- Fetching, cloning, hashing or installing anything from an added skill source. Syncing one into the marketplace is later work.
- Changing sign-in: the identity page shows and explains the issuer the platform set and never writes it.
- A live topology view to replace the Lab Map. A drag-and-drop DAG editor, a tree view or a server push on `/work`.
- Agent avatars beyond the model maker's mark.

## Acceptance criteria

### Automated

Each web test is in `services/web/tests/spec0049.test.ts` and each loop-engine test in `services/loop-engine/tests/test_spec0049.py`, unless named otherwise. Every loop-engine store test runs on SQLite and on PostgreSQL 16.

1. Brand marks: `has every asked-for mark, 28 and more distinct drawings, each a 24x24 path with its source`; `every built-in provider, harness, identity provider and system connector resolves to a real mark, none colliding`; `draws a vendor mark filled and an in-house one stroked, coloured by its token, and a box for anything unknown`; `an agent's tile is its model's maker, never its initials; no monogram is left in the app`; `each coloured mark has its token in both themes, 3:1 or more against the surface and raised fills`; `tests/slate.test.ts` (no hex outside `tokens.css`); CI's `Every brand mark the web app draws has its provenance row`.
2. No Lab Map: `the menu, the home page and the palette name no Lab Map`; `tests/shell.test.ts`, `tests/nav.test.ts`, `tests/palette.test.ts` and `tests/command-center.test.ts`; CI's `menu links: 14` (the menu's eleven workspaces and the home page's three quick actions; 15 or more before, with the Lab Map's areas and rooms).
3. The Connect workspace: `five sections, each its own route, and every old ?tab= link sent on to its section`; `AI Models & Harnesses is one grid with lane pills, every card a brand mark, and no Fast Open-Weight section`; `the lane filter and the one local Ollama: saved and unsaved alike, each provider once`; `Systems & Infrastructure: hub-mcp's 29 tools and a marked card for OpenBao, Kubernetes, Proxmox, OPNsense, GitHub, Obsidian, Grafana, Paperclip and Tailscale`; `Guardrails & Vault: the gate and budgets, and the vault's backend with its references, never a value`; `tests/workbench-ui.test.ts`, `tests/spec0044.test.ts`, `tests/spec0047.test.ts`.
4. Identity & Access: `reads the issuer's provider, realm and discovery from the sign-in settings, never the client secret`; `shows Keycloak live with its realm and groups, the signed-in person, and Authentik, Entra, GitHub and generic OIDC with their marks`.
5. The connector kinds: `test_openbao_kubernetes_paperclip_and_tailscale_are_connector_kinds_with_keyless_probe_paths`, `test_the_new_connector_kinds_are_saved_through_serve`; `tests/spec0042.test.ts` (the eleven templates the server takes).
6. The skill source registry in loop-engine: `test_a_repo_url_is_https_to_a_named_public_host_and_holds_no_key`, `test_a_good_repo_url_is_kept_without_its_trailing_slash`, `test_a_ref_is_a_branch_tag_or_commit_and_never_a_key`, `test_a_custom_skill_s_text_holds_no_key_credential_or_private_key`, `test_a_source_id_is_src_and_hex`, `test_each_kind_is_made_changed_and_deleted_with_a_change_row`, `test_a_source_of_the_wrong_shape_is_refused_and_nothing_is_written`, `test_the_skill_source_routes_through_serve`, `test_without_a_workbench_store_the_skill_sources_are_off`.
7. The schema: `test_migrating_a_spec_0048_database_keeps_every_row_and_runs_twice` (over `tests/loop_schema_before_0049.sql`), `test_the_grants_give_facts_reader_select_only_on_skill_sources`, `test_sqlite_an_old_file_gains_the_connector_kinds_the_sources_and_the_skill_source_kind`, `test_the_schema_file_and_hub_mcp_s_copy_are_the_same`; `test_loop_schema_pg.py`, `test_checkpoint.py` and `test_migrate_and_facts_emit.py` (the table lists and SQLite parity).
8. The registry in the web app: `lists, adds, changes and deletes for an admin only, passing the actor and keeping the contract's fields`; `is off with no call while loop control is off, and a change is an admin's from this site`; `refuses an unsafe URL, a key-shaped ref or text, the wrong shape for a kind, and a change of kind, before any call`; `keeps only the contract's fields of an answer, refuses one out of shape, and masks a key that slipped through`; `the first read: off and signed out call nothing, a viewer is told it is an admin's, an admin gets the list`; `/connect/extensions: the bundled source, the added ones, Add Marketplace / Plugin Repo and Author Custom Skill`; `contract/openapi.test.ts`, `contract/workbench.test.ts` and `tests/harness.test.ts` (81 operations); CI's sign-in checks for the four routes.
9. `/work`: `a parent is an open task that is not itself or below it, epics first`; `the New Task drawer sets Parent Task / Epic and Depends On; Add sub-task opens it under the epic`; `the board offers Auto-refresh (5s) on the live board, and the inspector its parent picker, Add sub-task and Run Task DAG`.
10. Honest words: `/loops heads its catalog Loop Definitions (16), set apart from the Knowledge and Coordination Graphs`; `no operational loop's description or badge claims to come from arXiv:2608.21156v2`; `test_the_operational_graphs_say_they_are_central_hub_s_own_loops_not_the_paper_s`; `tests/spec0048.test.ts`; CI's `topology fixtures: 16 differences: none`.
11. The whole: `scripts/e2e_loop_mcp_facts.py` (`e2e: 15 checks passed`), `python3 scripts/check_docs.py` (0 violations) and `python3 -I docs/reference/images/build.py --check`.

### Manual (what the owner checks)

- [ ] On c1, `/connect` shows brand marks on every card, the lane pills and no Fast Open-Weight heading; the menu has no Lab Map.
- [ ] `/connect/identity` shows Keycloak in use with the lab's realm, and the groups the signed-in person has.
- [ ] A Kubernetes (c1) and an OpenBao connector save and test from `/connect/systems`.
- [ ] A custom skill authored on `/connect/extensions` is listed after a reload.
- [ ] On `/work`, a sub-task added to an epic makes **Run Task DAG** appear, and with Auto-refresh on, a claim made through hub-mcp shows within 5 seconds.

## Not tested

- `[not tested]` A browser's click on a lane pill or the auto-refresh timer firing. Both are tested rendered on the server and as pure functions. The six review screenshots were taken with headless Chromium and are not kept here.
- `[not tested]` A real Paperclip or Tailscale API. Their probes are tested against loopback servers.

## Exit path

- **Brand marks:** delete entries from `BRAND_MARKS` (their cards draw the fallback box), or put any other set of 24 by 24 paths behind `BrandIcon.tsx`. The tokens go with them.
- **The Connect split:** the five pages are thin. `ConnectClient` still renders any section from one `initialTab`, so going back to one page is one route rendering every section.
- **Skill sources:** drop the panel and the four routes. The table is additive, so `DROP TABLE loop.skill_sources` removes it with nothing depending on it.
- **The connector kinds:** a row of a new kind would have to be deleted before the old `CHECK` is put back.
- **`/work`:** the parent picker and auto-refresh are UI only. The API already took `parent_task_id`.

## Points to (read when)

- [brand-icons-provenance](../reference/brand-icons-provenance.md): read before adding or changing a mark.
- [The web app reference](../reference/web-app.md#the-connect-workspace-brand-marks-and-work-epics-spec-0049): read for the routes and pages.
- [loop-engine's README](../../services/loop-engine/README.md): read for `skill_sources.py` and the connector kinds.
- [Spec 0036](0036-a1-agents-studio-and-c1-connect-ui.md), [spec 0042](0042-skills-marketplace-connectors-and-agent-box-builder.md), [spec 0047](0047-operational-loops-scheduler-and-open-weight-lane.md): read for what this spec rearranges.

## Decision log

- 2026-12-06: Keycloak, OpenBao and Microsoft Entra ID are drawn here and not copied. Simple Icons lists Keycloak under the Linux Foundation's trademark terms and OpenBao under CC-BY-SA-4.0, and Entra has no free file. Only CC0 and MIT path data is vendored.
- 2026-12-06: the `ollama` slot is dropped and not the `local-ollama` preset, because the preset carries the suggested models; a saved `ollama` still takes the preset's card.
- 2026-12-06: Tailscale is a connector kind like the three asked for, so its card can be saved and probed rather than shown as decoration.
- 2026-12-06: the skill source routes are admin-only even to read, as spec 0047's schedules are. A source holds no secret, but it decides where skills come from.
- 2026-12-06: the catalog pages stay served by link: deleting them would break saved URLs, and only the stale Lab Map was in the way.
