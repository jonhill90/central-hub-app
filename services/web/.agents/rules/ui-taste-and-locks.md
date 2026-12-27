---
trigger: always_on
---

# UI taste and page locks (`services/web`)

Read this and `DESIGN.md` before any UI edit. The owner judges the live app, not the diff.

## Hard rules

1. **About leads the agent Overview.** In the default layout `About` is at the top, above `Activity`.
2. **Never overwrite a saved grid layout on a routine reload.** `hub.overviewGrid.v1.<agent>` in `localStorage`
   belongs to the user. A new default may replace a saved layout only when it equals the previous default exactly.
3. **Overview KPIs are role-specific** (`roleKpis` in `AgentProfileData.ts`): builder, reviewer, persistent.
   No generic filler cards, and no number with no field behind it. Unknown reads `unknown`.
4. **Chat is real chat:** full height, thread rail, grouped messages, `72ch` prose, collapsible tool calls, a
   composer pinned at the bottom, `Enter` sends, `Shift+Enter` is a new line. Never a cramped form box.
5. **No load animation on `HubInlineWidgetGrid`:** nothing slides or resizes into place on mount.
6. **`DESIGN.md` §7 ban list:** no metaphor graphics, no gauges or rings, no stretching short cards, no decorative
   glows, no boxes inside boxes.
7. **No hex colour literals** in `src/` or `agent-profiles-gallery.css`; use the variables in `tokens.css`
   (`tokens.css` and `app.css` hold the only existing ones).
8. **No new npm dependency** without owner sign-off (and an accepted ADR for strict FOSS compliance).
9. **Plain engineering words.** No RPG or D&D terms.
10. **No human faces on agents.** Agent avatars must be minimal robots, Grok-style fluid dots, or subtle state-driven animated SVG signals (steady when idle, breathing pulse when working, amber when blocked) — never photoreal/human portraits.

## Page locks

`LOCKED`: change only when the owner asks for that page. `ACTIVE`: being iterated. `PARKED`: leave alone until the owner
picks it up. The owner moves a page between states.

| Page | State | What holds |
|---|---|---|
| `/agents` | LOCKED | The roster's card grid is the only view |
| `/agents/[agent]` Overview | ACTIVE | About first, role KPIs, user-owned layout |
| `/agents/[agent]` Chat | ACTIVE | Two panes, full height (rule 4) |
| `/agents/[agent]` Screen | PARKED | |
| `/agents/[agent]` Experience | PARKED | |
| `/agents/[agent]` Access | PARKED | |
| `/agents?view=builder` | LOCKED (removed) | Shows the roster; do not restore |
| `/agents?view=graph` | LOCKED (removed) | Shows the roster; do not restore |
| `/agents?layout=sheet` | LOCKED (removed) | Shows the roster; do not restore |

## Before asking the owner to look

Take a live screenshot of every page you changed at `1440x900`, open it, and fix what you see. Check for console
errors, clipped scroll boxes and horizontal overflow. `DESIGN.md` §6 has the full gate (also `1280x800` and
`390x844`) before a merge. A passing type check is not proof the page looks right.

## Canonical note

`docs/specs/0094-agent-profile-v2-in-app-agy-and-nav-cleanup.md`: the profile and
product design decisions. It wins over this file on product shape.
