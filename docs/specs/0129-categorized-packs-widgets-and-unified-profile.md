---
id: SPEC-0129
kind: spec
title: Categorized integration packs with placeable widget blocks, and one operator profile across web and MCP
status: proposed
created: 2026-12-27
updated: 2026-12-28
supersedes: []
superseded-by:
---

# Categorized integration packs with placeable widget blocks, and one operator profile across web and MCP

## Context

Two gaps remain after [SPEC-0128](0128-live-operator-profile-ui-and-harness-sync.md)
and [SPEC-0126](0126-remote-studio-code-edit-and-live-pack-probes.md).

1. **Two profiles for one person.** The web app records the signed-in person as
   `web:<user>`; hub-mcp records the same person as `mcp:<preferred_username>`.
   Operator rules are keyed by that string, so the `get_active_rules` MCP tool
   never returned the rules saved on `/profile`. The same split hid private
   ideas: `api.py` (`_operator_data`) now resolves `/workbench/ideas*` through the
   exact same strict, non-lossy rule as `/workbench/operator-rules`.
2. **Packs had no shape in the UI.** Pack manifests carried no domain category
   and nothing said what a pack is. `/connect/systems` showed a flat list of probe
   rows, apart from the widgets each pack ships.

A pack is a third-party integration (a "mod"): it connects to a tool that already
exists, ships placeable UI widgets ("blocks") and a live probe. It is never an
agent skill. The `skill_path` a manifest may carry is only the operator note
shipped beside the integration.

## Approach

### One profile across web and MCP

`canonical_operator_id` in `services/loop-engine/src/loop_engine/workbench.py`
maps the authenticated actor before `/workbench/operator-rules` and
`/workbench/ideas*` read or write:

| Actor sent | Owner used |
|---|---|
| `web:<user>` | unchanged |
| `mcp:<raw>` where `raw.lower()` matches `^[a-z0-9][a-z0-9._-]{0,63}$` verbatim and is not `owner` | `web:<raw.lower()>` |
| any other `mcp:` actor (an `@`, leading punctuation, over 64 characters, `owner`, `sub:…`, `azp:…`, `…:act:…`, `…:h:<digest>`), any other prefix | unchanged: its own namespace |

The rule is strict and non-lossy: no character is replaced, no prefix stripped,
nothing truncated, so two distinct principals can never share one profile
(`test_distinct_principals_never_collide` in
`services/loop-engine/tests/test_operator_profile.py`).

On the web side `changeActor` (`services/web/src/lib/workbench-control.ts`)
sends `web:<username>` only from the session's verified `preferred_username`
(`Session.username`, set in `services/web/src/lib/auth/flow.ts`) when it fits
the same rule. A display name, email or `sub` fallback, or a username that does
not fit, is sent as `web:name:<cut>`; the `:` keeps it apart from every MCP
principal. No session is `web:owner`, which no MCP actor maps to (proved in
`services/web/tests/spec0040.test.ts`).

Both sides take the name from the same Keycloak `preferred_username` claim, so a
rule saved on `/profile` is returned by `get_active_rules` at once. Nothing else
changes about who may call what:

- the bearer token still decides the surface; the MCP token still reaches only
  hub-mcp's routes and still needs a verified `mcp:*` actor;
- the MCP token still cannot read `?view=profile` or write rules;
- hashed, namespaced and delegated (`:act:`) principals never fold into a person,
  and `mcp:owner` never becomes `web:owner`;
- no schema change and no data migration: rows saved as `web:<user>` are already
  in the canonical form.

### Categorized packs

Every manifest under `packs/` and `services/loop-engine/packs/` (the copies stay
byte-identical) gains two optional schema fields:

- `category`: one of `Agent Harnesses`, `Compute & Infra`, `Identity & Secrets`,
  `Memory & Knowledge`, `Browser & Desktop`, `Apps & Ops`;
- `kind`: the constant `integration`.

`validate_pack` in `services/loop-engine/src/loop_engine/packs.py` refuses any
other category or kind, and `list_pack_widgets` (so `GET /api/v1/packs/widgets`)
returns `category`, `kind` and `description` with each pack. The web app's
manifest fallback in `services/web/src/lib/catalog.ts` does the same.

### Packs (Mods) catalog on `/connect/systems`

`services/web/src/components/PackModsCatalog.tsx`, with pure helpers in
`services/web/src/lib/pack-catalog.ts`, replaces the flat probe list
(`ProbeStatus.tsx` is removed):

- **Category filter** buttons (All plus the six categories, with counts) and a
  **search** over pack names, ids, descriptions, categories and widget titles.
- **Live state** per card from the publisher's rows at
  `/api/v1/packs/probe-status`, read every 15 seconds: `ok` is **live**,
  `auth_needed` is **auth needed**, `degraded`/`error` is **degraded**, an expired
  row or `offline`/`down` is **offline**. A pack with no fresh row says **no fresh
  probe**; it is never shown as live.
- **Widgets (Blocks) provided by this Pack**: one badge per widget, each with
  **Add Block to Room**, which appends a `pack-widget` block to the Home page of
  the Studio workspace doc through the existing workspace provider (the same
  `makePackWidgetBlock` the Studio drawer uses). Only a pack whose probe is live
  marks its block live.
- **Inspect Live** opens the pack's probe type, last measurement age, expiry and
  connector mode in place.

A served entry with any `kind` other than `integration` is dropped from the
catalog.

**Roll back** by reverting the engine and web code. The added manifest fields are
optional, so older loaders that allow them ignore them; to return to the old
loader, remove the two lines from each manifest as well.

### Install and uninstall

Each card has **Install Integration** / **Installed (Uninstall)**. The choice is
kept as `integrations.<id>` in the Studio workspace doc (this browser and the
server dashboard). With no choice yet, an integration counts as installed only
while its probe is live. The Studio widget drawer lists **Installed
Integrations** and **Available Integrations (Install to Unlock)**; adding a
widget from the second group, or from an uninstalled card, installs it first
(**Install & Add Widget**). Uninstalling keeps widgets already placed on a page.

When the server does not accept a save, a dismissible warning says so and the
change stays in this browser, marked unsaved. On the next load it is sent again,
unless the server copy was saved later (by this browser's clock against the
server's), in which case the server copy wins and the warning says it replaced
the unsaved changes. A server read that arrives after a change made on the page
is ignored.

### Home and top bar status

The badge reads **Live** only when the health route and all four data routes
(ops brief, run splits, decision cards, pack probe status) answer healthy;
**Degraded** when only some do; **Offline** when none do or the app server is
unreachable; **Signed out** when all four refuse the session
(`services/web/src/lib/connection-status.ts`).

## Acceptance criteria

- `services/loop-engine/tests/test_operator_profile.py`, over HTTP on SQLite and
  PostgreSQL 16: `test_web_saved_rule_is_read_at_once_by_mcp_get_active_rules`
  (a rule saved as `web:alice` is returned to the MCP token as `mcp:Alice`, a hard
  gate arrives as a check, a deactivation disappears),
  `test_unified_profile_never_leaks_across_users` (other users, `sub:`/`azp:`,
  `:act:` and hashed principals see nothing; the MCP token still cannot read the
  profile view or write) and `test_canonical_operator_id_matches_the_web_cut`.
- `services/loop-engine/tests/test_pack_telemetry.py`:
  `test_every_pack_manifest_has_a_valid_category_and_is_an_integration_not_a_skill`
  and `test_pack_category_and_kind_are_enforced`.
- `services/web/tests/spec0129-pack-mods-catalog.test.ts` proves every manifest's
  category and kind, the live / auth needed / degraded / offline / no fresh probe
  mapping, category filter and search, that Add Block to Room appends one block
  to Home only, and that the rendered catalog shows all categories, a blocks
  badge, Add Block to Room and Inspect Live on every pack card.
- `services/web/tests/wave-d-status-integrations.test.ts` proves the status badge
  never reads Live on a 503, an unreachable route or a refused session. In a
  simulated DOM (jsdom) with a fake dashboard route it clicks Install, Uninstall
  and Install & Add Widget (card and drawer), and proves the choice and the
  appended widget survive a remount, a refused or unreachable save is reported,
  and an older or late server read does not undo the change. It does not run a
  real browser or loop-engine.
