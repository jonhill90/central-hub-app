---
id: D-0006
kind: adr
title: Look like the owner's earlier app, on the slate palette
status: accepted
date: 2026-11-21
created: 2026-11-21
updated: 2026-12-01
decision-makers: [agents]
proposed-by: drafting-agent
consulted: []
waits-on: []
supersedes: []
superseded-by:
accepted-evidence:
  approved-by: agents
  approved-at: 2026-11-21, the date in the record; no time was recorded
  approved-commit: not recorded in this repository
  approval-ref: not recorded in this repository; the record says a reviewer pass is required
  approval-names: not recorded in this repository
  check: "taken from the record's own status line (accepted by the agents, reviewer pass required) when it moved to this template on 2026-12-01; no approval message was re-read"
  merged: "first on main in commit 5677a13 (2026-11-21T06:09Z)"
revisit-when: the owner changes this agent pick or asks for a different look
---

# Look like the owner's earlier app, on the slate palette

## Context and Problem Statement

On 2026-11-21 the owner said the app no longer looked like hill90-app. The first slice followed the quiet slate rules: square corners, green on links only, and no logo. The decider is an agent pick; the owner can change it.

## Decision Drivers

- **The owner's request is the requirement.**
- **Keep the slate tokens:** hill90-app's mark already uses the slate greys, so the slate palette and the old look agree.
- **A short part list:** colours in one file, and no framework brought in to copy a look.

## Considered Options

1. Take the structure and feel of hill90-app's UI on the slate tokens, with `lucide-react` icons.
2. Keep the quiet slate rules and only restyle some pages.
3. Copy hill90's Tailwind classes and components as they are.
4. Inline SVG icons by hand.

## Decision Outcome

Chosen option: **1**. The app takes the structure and feel of hill90-app's UI: the mountain mark top left, a top bar with a centred search box, an icon side menu that collapses to icons, rounded cards, stat tiles with icon boxes, and a filled green primary button, with the current menu item tinted green. Colours stay the slate tokens. The slate standard's rules 2, 3 and 5 are rewritten to allow this (square corners, green on links only and no logo came from the first slate pass and are what made the app look different).

The old look was captured by running hill90-app locally and screenshotting it (`docs/evidence/hill90-home-desktop.png`), then compared with the new one (`docs/evidence/hill-look-desktop.png`; both screenshots were removed by [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) and are kept in git history).

Diagram: not applicable. A look, set out in the [slate theme standard](../standards/0002-slate-theme.md).

### Consequences

- Good: the app looks like the earlier app the owner asked for, with colours still in one file.
- Bad: the bell, theme toggle and avatar of the old top bar are not here: nothing real feeds them yet (no notifications, no per-person choice, sign-in is off).

### Confirmation

- [Spec 0008](../specs/0008-hill90-look.md) names the tests that prove the look.

### Exit path

`lucide-react` is imported only in `src/components/` and `src/app/` page files; swapping it touches those imports. The mark is one component, `HillLogo.tsx`; delete it and its line in `Shell.tsx`. A different theme is a new set of values in `tokens.css`.

## Pros and Cons of the Options

| Option | Why not |
|---|---|
| Keep the quiet slate rules and only restyle some pages | It is the thing the owner rejected |
| Copy hill90's Tailwind classes and components as they are | Tailwind and next-auth would come with them; the plain CSS keeps tokens in one file and the part list short |
| Inline SVG icons by hand | More code to keep; `lucide-react` is the same set the old app used (ISC licence, pinned, over 14 days old) |

## More Information

- Not proven: the bell, theme toggle and avatar of the old top bar are not here: nothing real feeds them yet (no notifications, no per-person choice, sign-in is off). A real phone was not tried.
- Related: [spec 0008](../specs/0008-hill90-look.md), [the slate theme standard](../standards/0002-slate-theme.md).
- Paths in this record are as written at the time; since [D-0009](0009-adopt-several-services-layout-and-host-hub-mcp.md) they are under `services/web/`.
