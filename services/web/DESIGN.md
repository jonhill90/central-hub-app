---
name: Central Hub — Starter Core & Operator Cockpit
project_id: central-hub-web
theme_preset: central-hub-slate-dark
framework: Next.js 16 + React 19 + Tailwind CSS v4 + shadcn/ui (target)
colors:
  bg: "#0b111b"
  bg_subtle: "#0e1522"
  surface: "#131b29"
  surface_subtle: "#101724"
  raised: "#1a2436"
  border: "#1f2b3e"
  border_subtle: "#192334"
  border_strong: "#2d3e58"
  text: "#e6edf3"
  muted: "#8b9cb3"
  accent: "#52a327"
  accent_hover: "#64bd34"
  accent_fill: "#4c9524"
  on_accent: "#ffffff"
  live: "#3fb950"
  info: "#58a6ff"
  warn: "#d29922"
  danger: "#f85149"
typography:
  sans: "system-ui, -apple-system, BlinkMacSystemFont, Inter, sans-serif"
  mono: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace"
  base_size: "14px"
layout:
  viewport: "100dvh"
  page_scroll: "forbidden (single-owner scroll per pane)"
  sidebar_width: "220px (collapses to 56px icon rail)"
  topbar_height: "48px"
  radius: "6px"
---

# Design System: Central Hub (`services/web`)

> **Living Design Contract:** This `DESIGN.md` is the single source of truth for both **Google Stitch** (`stitch.google.com` / Stitch MCP) and **Antigravity + Chrome DevTools live iteration**. Every UI change MUST be verified visually on live `http://127.0.0.1:3000` (desktop `1440×900`, laptop `1280×800`, mobile `390×844`) with real screenshots before merge.

---

## 1. Visual Theme & Atmosphere

- **Aesthetic:** Calm, high-density operator control plane — **Hill90 Dark Slate + restrained Forest/Emerald Green (`#52a327`)**. Think Linear's restraint + Hermes's clean Project/Subchat workspace — **never** generic "AI slop" (no purple/neon glow blobs, no decorative 3D/glass gimmicks on everyday operational pages, no 9-slot empty idle grids).
- **Starter-Hub-First Identity:** The core UI ships with **zero hardcoded private domain, Proxmox, Kubernetes, or VPS assumptions**. All external infrastructure, memory backends, harnesses, and MCP tools appear cleanly as **connected Integrations** — empty or Starter-local (SQLite + local `loop-engine` + `hub-mcp`) out of the box, rich when connected.
- **Natural-Language Operator First:** The owner never writes code or YAML in this UI. Every screen answers three questions at a glance: *What is running? What is connected? What (if anything) genuinely needs me?*

---

## 2. Color Palette & Roles (Grounded in `src/styles/tokens.css`)

| Role | Token | Hex / RGB | Functional Rule |
|---|---|---|---|
| **App Canvas** | `--bg` | `#0b111b` | Deep cool slate canvas behind all panes |
| **Chrome / Nav Rail** | `--surface-subtle` | `#101724` | Left nav rail & top bar (`48px`), separated by `1px` `--border-subtle` |
| **Primary Card / Pane** | `--surface` | `#131b29` | Elevated content containers, drawers, composer bar |
| **Interactive Hover / Active** | `--raised` | `#1a2436` | Hover rows, active chips, secondary buttons |
| **Hairline Dividers** | `--border-subtle` / `--border` | `#192334` / `#1f2b3e` | `1px` structural borders — crisp edges, minimal shadows |
| **Primary Brand Accent** | `--accent` / `--accent-fill` | `#52a327` / `#4c9524` | Primary CTAs (`Send`, `+ Connect`), active nav indicator, brand mark ONLY |
| **Live / Verified Status** | `--live` | `#3fb950` | Healthy dots, verified badges (`[measured live]`) |
| **Warning / Human Gate** | `--warn` | `#d29922` | Pending approvals, `$>0` spend gates, unverified probes |
| **Error / Failed** | `--danger` | `#f85149` | Failed runs, unreachable providers |
| **Primary & Muted Ink** | `--text` / `--muted` | `#e6edf3` / `#8b9cb3` | High-contrast body copy + calm secondary metadata (`>= 4.5:1`) |

**Strict Color Rules:**
- **ZERO** purple/indigo default gradients or glowing backdrop cards.
- **Keep 1 default dark theme (`hill90`) + 1 crisp light theme (`light`)** — retire the 4 drifting extra presets (`paperclip`, `github`, `azure`, `linear-mono`) unless explicitly requested.

---

## 3. Typography Rules

- **UI Sans (`system-ui` / `Inter`):** Clean, tight operator hierarchy:
  - Page title: `18px–20px`, weight `650`, tracking `-0.015em` (compact — never oversized hero `32px` headers wasting vertical space).
  - Section heading: `13px–14px`, weight `600`, `--text`.
  - Body / chat prose: `14px`, line-height `1.5`, max reading measure `72ch`.
  - Metadata / chips / labels: `11.5px–12px`, `--muted`.
- **Monospace (`ui-monospace`):** Strictly for hostnames (`app.example.test`), commit SHAs, run IDs, code blocks, and numeric counters (`font-variant-numeric: tabular-nums`). Never truncate critical names into unreadable 10-char stubs (`spec-driven-develop...`).

---

## 4. Real Visual Defects Audited Live (`2026-12-24`, `[measured live]`)

Captured directly from live `hub.example.test` & local `http://127.0.0.1:3000`:

1. **Navigation Sprawl (32 routes / 22+ sidebar links):** `Work`, `Runs`, `Workflows`, `Signals` overlap; `Notebook`, `Library & Context`, `Memories`, `Dictionary`, `Fact Graph` overlap; `Studio` is duplicated in both top bar and sidebar.
2. **Clipped Nested Scrollbars (`/connect/extensions`):** An inner scrolling box under the filter chips slices the top row of cards in half horizontally while the outer frame sits static.
3. **Dense 7-Wide Truncated Card Grids (`/connect/extensions`):** At ultrawide desktop, 7 narrow tiles per row truncate titles and repeat `sha256` + dual action buttons 44 times (should be a clean filterable list/table or max 3–4 readable cards per row).
4. **Cluttered Chat Left Rail (`/chat`):** Mixes Slack metaphors (`CHANNELS`, `DIRECT MESSAGES`), wraps `+ Room / Thread` awkwardly to two lines, truncates `Chat with Bu...` next to 4 inline action icons, and stacks **two** top sub-headers (`Guide · 0/4 | Surface | Live Stage | Focus` + `0 pending approvals | Queue | Guardrails`).
5. **Hardcoded Hill90 Home + Empty Idle Grid (`/`):** Shows hardcoded `c1 · VPS · Lab` subtitle, hardcoded `c1 Kubernetes / Proxmox / VPS App Host` rows, and a 9-box `Night-Shift Grid` of empty `free slot` rectangles when nothing is running.
6. **7 Overlapping Hand-Rolled CSS Files (`app.css` 3,278 lines + 6 more):** Zero component primitive library (`shadcn/ui`/Radix) causing inconsistent buttons, popovers, drawers, and scrollbars.

---

## 5. Target Information Architecture & Layout Principles

### Viewport & Scroll Contract (Non-Negotiable)
- **Root Shell:** `height: 100dvh; overflow: hidden;` — **zero page-level double scrollbars, zero clipped inner boxes**.
- **Single Scroll Owner Per Pane:** Only the primary content stream (e.g., chat message list, or the single main table/grid) scrolls vertically. Headers, sidebars, filter bars, and composers stay pinned cleanly.
- **Fluid Width, Readable Measure:** Wide monitors use space intentionally (e.g., Projects rail + Chat + optional Right Context Inspector), never stretching 7 cramped cards across `2560px` or leaving a huge empty black void.

### Consolidated Navigation (Target: 4 Core Views — Deleting 28 Fragmented Routes)

| Nav Item | Replaces / Consolidates | Primary Role |
|---|---|---|
| **1. Workspace** (`/`) | `/chat`, `/agents`, `/rooms`, `/work`, `/studio` | **Hermes-style Projects + Nested Subchats** (left rail) · Clean Agent Chat (center) · Toggleable Right Context Drawer (`Graph · Loops · Ontology · Live Stage`) |
| **2. Map** (`/map`) | `/facts`, `/loops`, `/dictionary`, `/notebook`, `/knowledge/*`, `/signals` | Unified visual canvas with a single top segmented bar: **`Graphs` · `Loops` · `Ontology` · `Notes & Memory`** — click any node for a crisp right-side inspector |
| **3. Integrations** (`/integrations`) | `/connect/*`, `/systems/*`, `/harness`, `/developer/api` | Clean provider catalog + health status across **`Compute` · `Memory` · `Harnesses` · `Skills & MCP`** with a single `+ Connect` guided drawer |
| **4. Approvals** (`/approvals`) | `/operations/approvals`, `/runs` | Calm human-only inbox: active runs + ONLY real gates (**OAuth logins, `$>0` spend, irreversible actions, workload migrations**) — zero CI spam |

- **Top Bar (`48px`):** Logo + crisp Breadcrumb (left) · `⌘K` Command Palette search (center) · Workspace/Connection health dot + User Avatar popover holding **Settings, Theme, Auth** (right). Remove duplicate `Studio` button.

### Component Strategy
- Adopt **`shadcn/ui` (Radix primitives + Tailwind CSS v4)** mapped directly to `tokens.css` variables.
- Consolidate the 7 legacy stylesheets into one clean token layer + component primitives as each of the 4 core views is rebuilt.

---

## 6. Live Iteration & Verification Loop

1. **Design Exploration (Optional — Google Stitch):** Use `stitch.google.com` (and official Stitch MCP `https://stitch.googleapis.com/mcp`) with this `DESIGN.md` to explore high-level screen variations for **Workspace**, **Map**, **Integrations**, and **Approvals**.
2. **Real-App Live Editing (Primary Loop — `http://127.0.0.1:3000`):**
   - Run `services/web` in an isolated `/tmp/wt-ui-design` worktree (`HUB_AUTH=off npm run dev` — `<200ms` Turbopack HMR).
   - Open `http://127.0.0.1:3000` in Chrome with **DevTools Comments** (Chrome M159+ via `chrome-live` MCP).
   - The operator clicks any live element, leaves a plain-English comment (e.g. *"Kill this sub-bar, make Projects + Subchats look like Hermes"*), and the agent edits the real React/CSS component → HMR updates live in `<1s` → agent takes a verification screenshot and resolves the comment thread.
3. **Mandatory Visual Done Gate (Before Any UI PR Merges):**
   - Screenshots captured at `1440×900`, `1280×800`, and `390×844` via `chrome-live` / Playwright.
   - `0` console errors, `0` uncaught network failures, `0` clipped scrollboxes, `0` horizontal overflow (`scrollWidth <= clientWidth`).

---

## 7. Permanent Console Data-Viz Ban List & Ultrawide Density Contract

> **Core Principle:** Central Hub is a serious developer & operator console (Linear / Vercel / Cloudflare / Tailscale / Langfuse / GitHub Actions) — **never** an infographic or data-art gallery.

1. **No metaphor graphics:** Never build constellations, pyramids, funnels, concentric shields, orbits, or car speedometers. Use plain nouns (`Memory`, `Tools`, `Routing`, `Policies`, `Window`).
2. **No shapes that encode nothing:** Every bar length, position, and color must map to a named numeric metric, or it gets deleted.
3. **No rings or gauges for single numbers or capacities:** Render single numbers as crisp `tabular-nums` text or a `4px` proportional bar. Never draw a static capacity (e.g., `4 vCPU`) as a partially filled dial.
4. **One elastic table per tab — never stretch short cards to fill height:** Non-elastic cards size strictly to their content (`align-items: start`, no `1fr` height stretching, no `>24px` dead void below content). One high-density operational table per tab absorbs remaining desktop height cleanly and owns scrolling internally.
5. **Zero decorative emphasis inside cards:** No glows, gradient fills, thick dashed connectors, pill clusters, or boxes inside boxes. Separate rows with `1px` hairline dividers and mark status with a `6px` dot + plain word. (Only the LinkedIn profile hero cover banner uses a subtle dark-green accent.)
