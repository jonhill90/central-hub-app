---
id: SPEC-0077
kind: spec
title: /systems' Infrastructure Command Center, /connect's two connector pillars, the auth replaceability matrix and /chat's phone-first command workspace
status: done
created: 2026-12-07
updated: 2026-12-07
accepted-evidence: "The owner's three platform-experience overhauls: /systems as a full-width command center on real reads only, /connect split into AI connectors with an MCP Gateway and platform connectors with Cloudflare, /connect/identity's replaceable sign-in, and /chat rebuilt phone-first with working threads"
done-evidence: "This spec's pull request, feat/spec0077-systems-connect-auth-chat"
supersedes: []
superseded-by:
---

# Spec 0077: Systems command center, two connector pillars, auth replaceability and phone-first chat

## Context

Three pages were the weakest of the platform's daily ones.

- **`/systems`** was a column of cards, then racks, then a table. Nothing said, at a glance, how the cluster, the app VPS, the hypervisor and the edge stood, or where each state came from. No one list let you find one guest.
- **`/connect`** put model providers, agent runtimes, hub-mcp and the infrastructure connectors in separate sections with no line between them. AI connectors (who answers a prompt) and platform connectors (what an agent may change) are different trust decisions. Cloudflare, which issues the lab's certificates, was not in the catalog at all.
- **`/connect/identity`** showed the sign-in provider and the providers it could use. It did not show the contract that makes sign-in replaceable, or how a provider's licence stands against the platform's FOSS-only rule (STD-0006).
- **`/chat`** was three fixed columns in a 940px box on a desktop. On a phone it stacked into one long page with the threads list hidden. Threads could not be pinned, renamed or searched. A reply was plain text, with no slash commands and no sign of the channels the same threads are reached from.

Specs 0075 and 0076 change the same pages in parallel. So this spec keeps its new UI in its own components and its styles in one new file.

## Approach

### Files, kept apart for clean merges

- **Styles:** all new styles are in `src/styles/workspace-v2.css`, imported once from `src/app/layout.tsx` after `app.css` and `motion.css`. Every rule sits under one of four roots: `.chw` (`/chat`), `.scc` (`/systems`), `.cp` (`/connect`) and `.arp` (`/connect/identity`). `app.css` is unchanged.
- **New components:** `SystemsCommandView.tsx`, `ConnectPillars.tsx`, `AuthReplaceabilityPanel.tsx` and `ChatWorkspace.tsx`.
- **Pure halves:** `systems-command.ts`, `connector-pillars.ts`, `auth-replaceability.ts` and `chat-workspace.ts`.
- **Existing files, small changes only:**
  - `ConnectClient.tsx` gains two optional slots, `lead` (under the tabs) and `tail` (after the section).
  - `ChatWorkspaceClient.tsx` keeps every contract specs 0038, 0043 and 0044 test, and composes the new parts.
  - `workbench-control.ts` and `c1-egress.ts` are not touched.

### `/systems`: the Infrastructure Command Center

It sits above spec 0067's Connected Systems cards, the Proxmox racks and the Box Builder, which stay as the detail. It is built from the same reads.

- **The platform health strip:** four tiles. Each carries an **honesty tag** saying where its state came from.
  - **c1 Kubernetes cluster.** loop-engine, hub-mcp and facts-db as this request found them, and the cluster API through a saved Kubernetes connector.
    - Tag: `Live read · this request` in a pod, else `Not in a cluster · not checked from here`.
    - Argo CD is not read by this app, and the tile says so.
    - With no Kubernetes connector it offers to connect one.
  - **VPS app host.** Caddy (the TLS edge), Valkey, OmniRoute, OpenClaw, Hermes and Paperclip, each linked when a saved connector names it, with its last test. Also Paperclip's adapter switch and the vps-egress proxy.
    - Tag: `From saved connectors · no live probe here`.
    - With the connectors unread, every service says `Not read`.
  - **Hypervisor · Proxmox.** Nodes, guests running, VMs, LXCs and storage pools, and pooled CPU, RAM and storage bars, from the Proxmox feed.
    - Tag: the snapshot's age.
    - With no feed: hatched "no feed" bars and a setup callout.
  - **Edge DNS & TLS.** Split-horizon DNS, and Let's Encrypt by the DNS-01 challenge through Cloudflare with a scoped token in OpenBao.
    - Tag: `Design · not probed from this app`. It is the platform's architecture, never a probe.
- **The fleet table** (`fleetRows()`): one row each for
  - every Proxmox node, VM, LXC and storage pool (CPU, RAM and disk meters, from the feed);
  - the c1 services (Pod rows, from spec 0067's cards; the web app's own row only in a pod);
  - the six VPS services (Container rows, from the saved connectors).

  It filters by host, status (up, down, configured, unknown), type chips (Node, VM, LXC, Storage, Pod, Container) and words (`filterFleet()`). A row opens a detail card: its host, status, metrics and source, with links to its page, `/runs`, `/connect/systems` and `/facts`.
- No address is shown. A connector's name is matched, never its endpoint, and every reason goes through spec 0067's `scrub()`.

### `/connect`: two pillars

`ConnectPillars.tsx` sits under the tabs, before the providers grid, as two columns:

- **Pillar 1, AI Connectors & Agent Gateways:**
  - **Model providers & routers:** Anthropic · Claude, OpenAI · Codex, Google Gemini, OmniRoute (the VPS LLM router) and Local · open-weight (Ollama, vLLM). Each is matched to the saved providers: by kind, by acpx harness, or by name and address for OmniRoute and Gemini.
  - **Agent runtimes & workbenches:** Paperclip, OpenClaw and Hermes (saved connectors), and the acpx subscription harness worker (its workers online, an admin's read).
  - **MCP Gateway:**
    - hub-mcp with its 29 tools (18 read-only, 11 admin-gated writes, from `TOOLS`);
    - every other saved MCP server, behind the same policy boundary;
    - an open slot for the next one.
- **Pillar 2, Platform & Infrastructure Connectors:** Cloudflare, Azure, OpenBao, Proxmox VE, GitHub, OPNsense, Tailscale and Kubernetes · c1 / Talos. Each card shows:
  - its **capability mode**: `read_only` or `approval_gated writes`, the saved connector's, else its template's;
  - its **secret boundary**: the OpenBao path or Kubernetes secret its key is in, never the key;
  - **Configure** and **Test**. Test probes a saved connector through `/api/v1/workbench/connectors/<id>/test`, an admin's with loop control on.
- **Cloudflare is catalog only.** loop-engine has no Cloudflare connector kind. Adding one changes loop-engine's schema and `workbench-control.ts`, so it is a later loop-engine spec. The card says so, and its Test stays off.

### `/connect/identity`: the auth replaceability matrix

`AuthReplaceabilityPanel.tsx` sits after the sign-in card.

- **Active sign-in:** read live from `HUB_AUTH` and the OIDC settings (`identity.ts`), never the client secret.
- **The OIDC contract:** `issuer`, the confidential client, `client-secret` (a mounted file, never shown), and the groups claim mapped to admin (`lab-admins`) and viewer (`lab-viewers`). Values read live are marked `live`.
- **Four options, compared against STD-0006:**
  1. **Keycloak.** Active primary, Apache-2.0: self-hosted OIDC, TOTP, brokered external IdPs.
  2. **Microsoft Entra ID.** An optional brokered IdP through Keycloak, so the app's issuer stays Keycloak.
  3. **Generic OIDC.** The exit path: Dex, Zitadel or Pocket ID, all FOSS.
  4. **authentik Enterprise.** Flagged: a paid, open-core edition breaks the FOSS-only rule.

  Picking one shows what switching to it takes. A Keycloak issuer marks Keycloak in use; any other issuer, authentik's free edition included, marks the generic option.
- **The exit path is a three-file swap.** `issuer`, `client-secret` and `public-urls` are the three files `auth/config.ts` reads from `HUB_OIDC_DIR`, so changing the IdP changes no app code.

### `/chat`: the phone-first command workspace

- **Layout:**
  - The workspace fills the screen: `calc(100dvh - var(--topbar-h) - var(--chw-head-h))` under a one-line page head.
  - On a desktop:
    - the **Threads rail** (280px) is on the left and the conversation in the middle;
    - the agents and today's spend form a right **Context** rail, which the header's Context button closes;
    - under 1240px the Context rail folds away.
  - On a phone (up to 900px, made for 390x844):
    - a **thread-switcher bar** (Threads, the open thread's title, +);
    - the rail as a **slide-over drawer** with a scrim;
    - a full-screen stream, and a **sticky composer** padded by `env(safe-area-inset-bottom)`, with 16px text so iOS does not zoom.
  - Only the stream scrolls: no nested scroll trap.
- **Threads:**
  - Instant + New thread.
  - Search over title, task and run.
  - **Pin**, kept on this device in `localStorage` (loop-engine has no pin field); pinned threads come first.
  - **Rename** and **Archive**, through the existing PATCH.
  - Titles never show a raw id: `threadTitle()` shows "Untitled thread · <time>" for an empty or id-only title. An empty thread made with + New thread is renamed from its first prompt, as loop-engine names one it makes.
  - Each row has its time, task and run, and a **Needs approval** or **Active run** pill. The pill comes from the runs paused on a question or running now, read on the page; with the runs unread it says `Run linked · status not read`.
- **Header:** the thread's title, then the **agent selector** with its readiness dot, and the **mode selector**. Direct Graph Chat is listed and disabled as not wired yet: there is no graph chat endpoint.
- **Composer:**
  - **Slash chips** `/run`, `/status`, `/facts`, `/approve` (with the count of asks waiting) and `/work`.
    - A link (`/run`, `/approve`, `/work`) opens its page; nothing runs from the chat.
    - A prompt (`/status`, `/facts`) fills the composer to be read before sending.
    - A typed command does the same. Any other text starting with `/` is sent as it is.
  - Enter sends and Shift+Enter is a new line. Send is off while a reply is coming, with a typing indicator.
- **Replies:**
  - Markdown is read by `marked`'s lexer and drawn as React elements, never as HTML: headings, lists, task lists, tables, block quotes, inline marks.
  - A fenced block has a **Copy** button.
  - A Mermaid `graph`/`flowchart` block is drawn as a small SVG flow (`parseFlow()`, `layoutFlow()`), with its source under it.
  - A link is kept only for http(s), mailto and same-site paths.
  - Under a reply are **action cards**, each from what its turn really carried: the facts in its context, the harness or skills that ran it, and the thread's run waiting on the owner's answer.
- **Channels strip:** `Channels: Web · Phone · Rex`, folded to one line, says `Web active · Phone responsive · Rex bridge ready for token/channel`. Open, it explains that the same loop-engine threads and `/runs` asks are reached from each channel. Rex is not connected from this app.
- All `/api/v1/workbench/chat*` routes, and every contract in `spec0043-chat.test.ts`, `workbench-chat.test.ts` and `spec0044.test.ts`, are unchanged.

## Rules

- No new dependency. `marked` is already pinned; the Mermaid preview is the app's own.
- The seam (spec 0001) is unchanged: the new pages read through `hub()`, `viewer.ts` and the workbench views.
- **Nothing is invented.**
  - A state not read says "Not read", "not connected" or "status not read".
  - The edge tile is labelled as design.
  - Cloudflare is labelled catalog only.
  - Rex is labelled not connected.
  - Direct Graph Chat is disabled.
- No address, hostname, private name or path is shown or committed. The new files name no colour (slate tokens only).
- No reply's text is ever inserted as HTML.

## Not in scope

- A loop-engine `cloudflare` connector kind, and its probe.
- Reading Argo CD, Kubernetes nodes or the edge's DNS and certificates from the app.
- The Rex bridge itself, and Direct Graph Chat.
- Pins kept on the server.

## Acceptance criteria

1. **`/systems`:** `tests/spec0077.test.ts` covers:
   - four health tiles, each with its honesty tag;
   - the VPS services from the saved connectors;
   - the hypervisor's pooled bars, and its setup callout with no feed;
   - the edge as design;
   - the fleet rows and their host, status, type and word filters;
   - the strip and table drawn;
   - the page with the command center first and spec 0067's cards, racks and Box Builder kept.
2. **`/connect`:** `tests/spec0077.test.ts` covers:
   - pillar 1's providers and routers, runtimes and MCP Gateway (hub-mcp's 29 and 18, external servers, the slot);
   - pillar 2's eight connectors (Cloudflare catalog only) with mode and secret boundary;
   - Test only for an admin on a saved connector;
   - the pillars under the tabs on `/connect`.
3. **`/connect/identity`:** `tests/spec0077.test.ts` covers:
   - the active provider and OIDC contract, read live;
   - the four options against STD-0006;
   - `loadConfig()` reading exactly `issuer`, `client-secret` and `public-urls`;
   - the matrix after the sign-in card.
4. **`/chat`:** `tests/spec0077.test.ts` covers:
   - titles with no raw id;
   - pins, search and pills;
   - a thread row's pin, rename and archive;
   - the slash commands;
   - Markdown drawn as elements, with no script or `javascript:` link;
   - the flowchart parser and layout;
   - the action cards;
   - the workspace's channels strip, phone bar, threads search, agent and mode selector and chips;
   - the 390x844 phone rules (drawer, full-height stream, safe-area composer) in `workspace-v2.css`.
5. **No regression:** `tests/spec0043-chat.test.ts`, `tests/workbench-chat.test.ts`, `tests/spec0044.test.ts`, `tests/spec0049.test.ts`, `tests/spec0053.test.ts` and `tests/spec0067.test.ts` pass unchanged.
6. **Rules:** `tests/spec0077.test.ts` checks:
   - the one import of `workspace-v2.css`;
   - no new package;
   - no colour, private host, path or person in the new files;
   - no `fetch(` or `dangerouslySetInnerHTML` in the new components.

## Decision log

- 2026-12-07: Cloudflare goes into the catalog without a loop-engine kind. A real kind needs a schema change and `workbench-control.ts`, which spec 0075 also changes. Saying "catalog only" is honest, and the kind can follow in its own spec.
- 2026-12-07: Pins live on the device. loop-engine's thread has no pin field, and adding one is a schema change. A pin is a view preference, so losing it on another device costs little.
- 2026-12-07: The Mermaid preview is drawn by the app for plain flowcharts only. A Mermaid package would be a new dependency, and another diagram's source is still shown.
- 2026-12-07: The agents list moved from the left to a closable right Context rail. On a desktop the threads now lead, and the header's selector picks the agent at every width.
