---
id: SPEC-0079
kind: spec
title: Live agent sprites on real work, loop drawings without crossings, a three-provider sign-in swap proof and the last four beat-sheet items
status: done
created: 2026-12-08
updated: 2026-12-08
accepted-evidence: "The owner's request: more of the night-shift grid's hopping bot, driven only by real agents at work; a proven zero-crossing check on every bundled loop graph; a CI proof that sign-in swaps between Keycloak, a generic FOSS issuer and Entra ID by the mounted files alone; and the last four Round-3 beat-sheet nits"
done-evidence: "This spec's pull request, feat/spec0079-live-sprites-nocross-authswap"
supersedes: []
superseded-by:
---

# Spec 0079: Live agent sprites, loop drawings without crossings, the sign-in swap proof and the last four beats

## Context

- **The hopping bot.** The night-shift grid's orange bot, with its packet, hops from tile to tile as jobs are picked up (spec 0072, `PickupSprite.tsx`). It was the only place an agent at work looked alive. `/loops`, `/runs` and `/systems` showed a live run or a busy worker as text alone.
- **Crossing edges.** Spec 0076's layered loop layout kept cards, pills and edges apart, but nothing checked whether two edges crossed. Run on the 19 bundled graphs, a crossing counter found crossings in nine of them, up to 20 in one. Most came from the channels and gutter tracks that long edges took.
- **The sign-in swap.** Spec 0077's matrix says another OIDC issuer replaces Keycloak by changing three mounted files. A test with a mock Dex and a mock Entra ID found that this was not so. The app built Keycloak's `/protocol/openid-connect/*` paths under any issuer and asked for scope `openid` alone, so a Dex, Pocket ID or Entra ID sign-in would fail. Entra ID's group object ids could not be named `lab-admins` or `lab-viewers` either.
- **Four beat-sheet items** from Round 3 were still open:
  - `XR-H02`: the local proof trail's yellow marker and dotted ring;
  - `XR-H12`: a check that the 3D graph's self-turn advances;
  - `XR-H47`: a message line between agents in `/facts`' live log;
  - `XR-H49`: spec 0074's "no run re-routes" note, which was wrong. Both research graphs send a failed check back to `gather`.

## Approach

### The live agent sprite

- **`src/lib/live-agents.ts`** (pure) decides what is live.
  - A run that is `RUNNING` is `working`, one at `PAUSED_ASK` is `waiting_ask`, and one at `WAITING_CHILDREN` is `handed_off`. Every other status has no sprite.
  - `graphLive()` picks a graph's newest live run and the card it perches on: its newest step, the panel holding that step's judge, or else the entry.
  - `fleetLive()` is `working` while an acpx worker is on a job or an agent box runs on c1. Idle workers alone are no live agent.
- **`src/components/LiveAgentSprite.tsx`** is one crisp SVG: the bot, its antenna and its packet.
  - Only the `live` class animates (`src/styles/sprites.css`): `working` hops with its packet and its shadow shrinking, `waiting_ask` stands in an amber pulse, and `handed_off` sends its packet along a dotted arc.
  - With no live agent it is parked (eyes shut, muted, still) when asked to be, and not drawn otherwise.
  - Every keyframe stops under `prefers-reduced-motion` and under `html[data-motion="reduced"]`.
  - `LiveAgentBadge` adds `live · <state>`, the step, the step count and the elapsed time. The time is as of the read on the server, then counts on in the browser while the run is live.
- **Where it perches:**
  - **`/loops`:** the page also reads the runs. A graph with a live run says `live` on its rail card. Its drawing perches the sprite, with a `● LIVE` tag, on the run's step card (or the folded sub-loop holding it) and edges that card. The inspector names the run.
  - **`/runs`:** a live run's night-shift card, and the graph view's latest run when it is live, carry the badge.
  - **`/systems`:** `liveAgentsView()` reads the acpx workers and the agent boxes' status, both an admin's reads. The c1 tile shows the sprite with what it found, and two new fleet rows, `agent boxes` and `acpx workers`, carry it too. A read that was refused or failed shows nothing.
- **Where a run is.** The runs reader adds `current_node` (the node of its newest step, by `seq`) and `step_count` to each run. Both are left out for a run with no step, and `openapi/hub-api.yaml` lists them.

### W10-LOOPS-NOCROSS

- **`countEdgeCrossings(layout)`** (`loop-graph-layout.ts`, with `edgeCrossings` and `segmentCrossing`) intersects every pair of segments of every pair of drawn polylines. Curves are sampled, as for label placement. A crossing counts only inside both segments, and only between two edges that share no step.
- **The layout is now Sugiyama's with placeholders.**
  - A forward edge longer than one column leaves a placeholder in each column it passes. Every edge then crosses one gutter at a time, as a cubic curve that is horizontal at both ends. Two such curves cross exactly when their ends swap order, so crossings become a count over each column's order.
  - Each column is ordered by barycentre sweeps, then by swaps and moves that lower a cost. From most to least weight, the cost counts crossings and retries that cannot leave from their column's top, then the main lane off its row and an abort's placeholders above another card, then edges into or out of one step that cross, aborts and deliveries above other steps, and long edges.
  - The search starts from the sweeps, then from seeded shuffles, within a fixed budget (`RESTARTS`, `BUDGET`). It stops at once when nothing is left to untangle.
  - A step with no edge out may move to a later column when that lowers the count.
  - A retry keeps its arc over the cards. Only where every arc choice leaves a crossing is a retry drawn back through the columns instead (`return`, dashed like a retry).
  - The same graph, folded the same way, gets the same drawing, and the last 64 are cached.
- **Result:** 16 of the 19 bundled graphs have 0 crossings, open, with each loop folded and with all of them folded. The other three cannot reach 0:
  - `high-risk-security-audit-loop` (5) holds a K3,3: `scan`, `audit_panel` and `high_risk_panel` each reach `remediate`, `findings_unresolved` and `audit_blocked`. No drawing of it in a plane is free of crossings.
  - `pr-review-loop` (1) holds a subdivided K3,3 on `risk`, `build` and `deliver_pr` against `gate`, `base_panel` and `full_panel`, with `gate` reaching `deliver_pr` through `escalate`.
  - `hook-loop` (1) is planar, but not drawable left to right without a crossing. `targeted_tests` and `owner_check` both reach `hooks_passed` and `rollback`. So where `owner_check` sits, `targeted_tests`' two edges to those steps are above and below it. `static_hooks` lies left of `targeted_tests`, outside those two edges, and its edge to `owner_check` must cross one of them.

### W10-AUTH-SWAP

- **Discovery.** `src/lib/auth/flow.ts`'s `discover()` reads `<issuer>/.well-known/openid-configuration`, through `HUB_OIDC_INTERNAL_URL` when that is set.
  - It is used only when it names the same issuer and every address it names (`authorization_endpoint`, `token_endpoint`, `jwks_uri`, and `end_session_endpoint` when present) is https on the issuer's own origin, with no user or password in it. So a bad document cannot send the browser, the code or the client secret to another host. The fetch refuses a redirect (`redirect: 'error'`), so a 30x cannot move discovery to another host either. The token and key addresses move onto the internal URL, and the document is kept 10 minutes.
  - Without one, the app uses Keycloak's paths, as before.
  - The login route sends the browser to its `authorization_endpoint`, and the callback uses its `token_endpoint` and `jwks_uri`. Sign-out uses its `end_session_endpoint`, or with none goes home.
- **Session keys.** `deriveKey` in `auth/crypto.ts` binds each cookie key to the issuer and client id, as well as to the client secret and the cookie's purpose. So a cookie made under one provider is refused under another, even when both were given the same client secret.
- **Scope.** `openid`, plus `profile` and `groups` when the provider lists them (Dex and Pocket ID send groups only when asked).
- **Groups.**
  - A Keycloak full path's leading `/` is dropped before the allow-list, as `isAdmin` already did.
  - An optional mounted `group-map` file (or `HUB_OIDC_GROUP_MAP`) maps the ids a provider sends, such as Entra ID's object ids, to `lab-admins` and `lab-viewers`.
    - It holds one `<group id>=<name>` per line or comma; blank lines and `#` comments are skipped.
    - Any other entry, an empty id or name, or the names `__proto__`, `constructor` and `prototype` make the whole configuration broken. Sign-in then fails closed with 503; the map is never half read. The map has no prototype (`parseGroupMap` in `auth/config.ts`).
  - An optional `client-id` file holds a client id the provider assigned. `auth-replaceability.ts` lists both files as `OIDC_OPTIONAL_FILES`.
- **The proof.** `tests/spec0079-auth-swap.test.ts` runs the real `/auth/login`, `/auth/callback` and `/auth/logout` routes, `proxy()`, the viewer and the admin gate against three in-process mock providers. `fetch` is replaced, and no socket opens.
  - **The providers:**
    - Keycloak at `https://sso.example.com/realms/lab`;
    - a generic FOSS issuer (Dex or Pocket ID) at `https://idp.example.com`;
    - Entra ID at `https://login.microsoftonline.com/<tenant>/v2.0`, with group object ids.
  - **What changes between them:** the environment is the same for all three. Only the mounted files change: `issuer`, `client-secret` and `public-urls`, plus `client-id` and `group-map` for Entra ID.
  - **What each one proves:** sign-in through its own endpoints and scopes; the token checked; groups mapped to roles (an admin starts a run, a viewer is refused 403); sign-out; and refusals of a wrong issuer, wrong audience, expired token, bad signature, nonce mismatch, state mismatch, missing login cookie and a group the app does not admit.
  - **Across providers:** a token or session cookie from one provider is refused while the app is set for another. A session cookie is refused even when every provider has the same client secret, and so is one sealed for another client id.
  - **Discovery that is not trusted:** a document is not used, and nothing is fetched from another host, when it:
    - names another issuer;
    - uses http;
    - names any endpoint off the issuer's origin (another host, a sibling host or another port) or with credentials in it;
    - cannot be read.
    - The discovery fetch is made with `redirect: 'error'`.
  - **Group-map:** `__proto__`, `constructor` and `prototype` entries and malformed lines are refused, and sign-in answers 503.

### The last four beat-sheet items

- **`XR-H02`:** the dock's local graph (`FactsXrDock.tsx`) draws a dotted ring its neighbours sit on, and a `--warn` yellow ring on the spotlit node whose proof trail it shows. The harness reads both as drawn (`evaluate_beats79`).
- **`XR-H12`:** the self-turn is the pure `autoSpinYaw()` (`facts-graph-3d.ts`), called by `Graph3DStage.tsx`. The harness reads the camera's yaw twice, `SPIN_WAIT_MS` apart, and needs it to advance unless motion is reduced.
- **`XR-H47`:** a message between runs is its own live-log line, sender → receiver, shown once (`facts-beats.ts`, `FactsBeats.tsx`). The gate seeds one through loop-engine's messages route (`MESSAGE_SEED`) and needs the line on `/facts`.
- **`XR-H49`:** `deep-research-verify-loop` sends `verify_panel` FAIL back to `gather`, and `research-synthesize-loop` sends `cross_check` FAIL back too. `searchReroutes()` counts a second `gather` after a failed check, and the fan's route label adds `↻ n re-route`. Spec 0074's stale note now says so.

## Rules

- No new dependency. The sprite is the app's own SVG and CSS.
- The seam (spec 0001) is unchanged: pages read through `hub()` and the workbench views; `live-agents.ts` imports types only.
- **Nothing pretends.**
  - The sprite moves only for a live run, a worker on a job or a running box that a read found.
  - Idle, it is parked or absent; unread, it is absent.
  - Reduced motion stops it.
- No address, hostname, private name or path is committed; the tests use `example.com` names and made-up ids. The new styles name no colour.
- `services/mcp/`, `services/loop-engine/`, `connector-pillars.ts` and `workbench-control.ts` are untouched, so spec 0078 merges without a conflict.

## Not in scope

- Group overage in Entra ID (more than 200 groups), and reading names from Microsoft Graph.
- A crossing-free drawing of the three graphs that cannot have one; their counts are recorded and may only fall.
- A sprite for a box or worker on another host than c1.

## Acceptance criteria

1. **Live agent sprites:** `tests/spec0079.test.ts` covers:
   - the run, perch and fleet rules;
   - nothing, parked or moving, by state;
   - `/loops` perching on the live run's step card (and the folded sub-loop), with nothing live drawn for finished runs;
   - `/runs`' live cards with step and elapsed time;
   - `/systems`' c1 tile and agent rows, live, parked and unread;
   - the `current_node` and `step_count` SQL and API fields;
   - every keyframe gated on `.las.live` and stopped by reduced motion.
   `tests/runs-pg.test.ts` checks the two fields against PostgreSQL 16.
2. **W10-LOOPS-NOCROSS:** `tests/spec0079.test.ts` covers:
   - `segmentCrossing` and `edgeCrossings` on known cases;
   - `countEdgeCrossings(layout) === 0` for the 16 graphs, open and folded;
   - each of the other three at or under its recorded count, with its witness edges present in the graph.
   `tests/spec0076-loops.test.ts` still passes: no overlap, no cut id, no edge through a card, and retries over the cards.
3. **W10-AUTH-SWAP:** `tests/spec0079-auth-swap.test.ts` proves the swap across the three providers as above. `tests/auth.test.ts` passes unchanged. `tests/spec0077.test.ts` checks that `loadConfig()` reads the three files and the two optional ones.
4. **Beats:** `tests/spec0079-beats.test.ts` covers `XR-H02`, `XR-H12`, `XR-H47` and `XR-H49`. `scripts/test_realdata_visual_harness.py` (`Beats79`) checks the harness's new checks.
5. **All green:** `npm run lint`, `npm test` and `npm run build` in `services/web`, the harness tests, `scripts/check_docs.py` and `scripts/check-links.py`.

## Decision log

- 2026-12-08: Two graphs contain a K3,3 and a third a fan that crosses in any left-to-right drawing. "Zero crossings for all 19" cannot hold, so the test asserts 0 for the other 16 and records the three, each with the edges that prove it.
- 2026-12-08: A retry is drawn back through the columns only where its arc over the cards would cross. That keeps spec 0076's look for every graph that does not need it.
- 2026-12-08: The layout search has a fixed budget and a cache. A graph that cannot reach 0 would otherwise search without end in the browser.
- 2026-12-08: Discovery falls back to Keycloak's paths, never to an untrusted document. A provider without one keeps working as it did, and a document naming another issuer is refused.
- 2026-12-08: The platform's own decision that Entra ID is brokered through Keycloak (STD-0006, spec 0077's matrix) stands. This spec proves only that the app's code would accept Entra ID directly.
- 2026-12-08: The sprite on `/systems` follows c1's agent rows and tile. No host outside this repository's public names is shown.
