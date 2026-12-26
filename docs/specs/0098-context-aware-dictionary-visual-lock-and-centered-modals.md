---
id: SPEC-0098
kind: spec
title: Context-aware dictionary reconciliation, visual hash-lock manifest, tile/table toggle, and centered modals
status: proposed
created: 2026-12-26
updated: 2026-12-26
supersedes: []
superseded-by:
---

# Spec 0098: Context-aware dictionary reconciliation, visual hash-lock manifest, tile/table toggle, and centered modals

## Context

The Visual Dictionary (`/dictionary`, `SPEC-0055`, `SPEC-0060`, `SPEC-0068`, `SPEC-0073`) serves 2,449 entries across inbox words and `arXiv:2608.21156v2` terms. Three gaps needed hardening without breaking any existing accurate diagram or polysemous meaning:

1. Blind slug deduplication risks collapsing distinct meanings of polysemous terms (e.g., `Node` across Kubernetes, Graph Theory, and Networking, or real dataset terms such as `agent`, `edge`, `camel`, and `ace`).
2. Accurate Canvas 2D visual packs lacked a dedicated SHA-256 visual-lock manifest tied to CI checks, and `/dictionary` lacked a compact table view with inline animated packet/flow visuals and sticky bottom pagination.
3. Five right-side slide-over config drawers (`wb-slide`) still popped out from the viewport edge instead of using a single shared accessible centered `<Modal>`.

## Approach

- **Context-aware reconciliation** (`services/web/src/lib/dictionary-shared.ts`, wired in `services/web/src/lib/dictionary.ts`):
  - Adds `normalizeLabel()`, `normalizeDomainContext()`, `contextKey()`, `reconcileDictionaryCards()`, `polysemousLabels()`, and `formatSourceCitation()`.
  - Reconciles entries by composite key `(normalized_label, domain_context)`, collapsing true same-context duplicates (merging sorted unique pages, summing frequency, keeping richer metadata) while preserving every distinct meaning across different domain contexts.
  - Exposes `RECONCILIATION` and `POLYSEMOUS_LABELS` on the server module while keeping client imports zero-data (`dictionary-shared.ts` only).
- **Specific source citations & spam ban** (`formatSourceCitation()`):
  - Replaces generic fallback wording with specific `Words collection · <group> · <category>` or `arXiv:<id> · <category>` citations and adds a CI guard banning `"sourced from notebook"` (case-insensitive).
- **Visual hash-lock manifest & animated packet/flow badge**:
  - Generates `services/web/src/lib/dictionary-visuals/visual-lock-manifest.json` pinning SHA-256 hashes for all 15 pack files, `kit.ts`, and `dictionary-visual-engine.ts` (`17` locked entries).
  - Adds `services/web/src/components/dictionary/FlowPacketBadge.tsx` (CSS custom properties only, zero hex literals, `prefers-reduced-motion` compliant) for inline animated table previews and detail modals.
- **Full-width `/dictionary`, Tile/Table toggle & sticky pagination** (`services/web/src/components/dictionary/DictionaryExplorer.tsx`, `services/web/src/styles/app.css`):
  - Expands `.dv` to full viewport width, keeps `.dv-pager` sticky at the bottom of the viewport, adds an accessible `Tiles` / `Table` view toggle with inline animated `FlowPacketBadge` visuals and `multi-context` indicators, and adds a quick `Reset` button when filters are active.
- **Shared centered `<Modal>` & right-drawer ban** (`services/web/src/components/ui/Modal.tsx`):
  - Implements a single accessible centered `<Modal>` (`role="dialog"`, `aria-modal="true"`, Escape-to-close, backdrop click-to-close, focus save/restore, `sm | md | lg | xl` sizes, `prefers-reduced-motion`).
  - Converts all 5 right-side `wb-slide` config drawers to `<Modal>`: `DictionaryExplorer.tsx`, `ConnectCapabilities.tsx`, `ChatActionDrawers.tsx`, `ConnectorRunAction.tsx`, and `FactsKnowledge.tsx`.
  - Leaves LinkedIn Agent Profile v2 (`/agents`, `agent-profiles/*`) untouched and exempts terminal log panels (`RunLogDrawer.tsx`) and mobile navigation (`Shell.tsx`).

### D-0005 6+2 pillar checks

- **Reliability**: Deterministic composite-key reconciliation preserves polysemous meanings; SHA-256 visual lock prevents silent diagram regressions.
- **Security**: Zero new dependencies, zero private hostnames/IPs/paths, zero inline arbitrary HTML/SVG from untrusted input.
- **Operational Excellence**: Automated Vitest guards enforce visual-lock hashes, ban generic `"sourced from notebook"` strings, and reject new `wb-slide` right-side config drawers.
- **Cost Optimization**: Pure CSS/SVG animations and existing dynamic pack imports add zero runtime compute or API cost.
- **Performance Efficiency**: Reconciliation runs once at module load over 2,449 entries; `/dictionary` still ships only 24 cards per page and lazy-loads visual packs on demand.
- **Sustainability**: Respects `prefers-reduced-motion` across `<Modal>` and `FlowPacketBadge`; reuses existing design tokens without extra asset payloads.
- **Replaceability**: `<Modal>` and `reconcileDictionaryCards()` are pure, self-contained modules with zero vendor lock-in.
- **Understandability**: Explicit `(normalized_label, domain_context)` semantics, inline table view, specific source citations, and `multi-context` badges clarify meaning at a glance.

## Acceptance criteria

- `services/web/tests/w35-s1-dictionary-and-modals.test.ts` passes:
  - Polysemous synthetic (`Node` across K8s/Graph/Networking) and real dataset (`agent`, `edge`, `camel`, `ace`) terms survive reconciliation while same-context duplicates merge with combined pages and frequency.
  - Zero case-insensitive `"sourced from notebook"` matches in dictionary source files or rendered citations.
  - All 17 `visual_locked: true` entries in `visual-lock-manifest.json` match live file SHA-256 digests.
  - Shared centered `<Modal>` renders with `role="dialog"`, `aria-modal="true"`, `aria-labelledby`, and `data-modal-centered="true"`.
  - Zero `wb-slide` right-side config drawer usages remain in `services/web/src/components/` or `services/web/src/app/`.
  - `/dictionary` renders the `Tiles` / `Table` toggle, sticky `.dv-pager`, full-width `.dv`, and `FlowPacketBadge` with `prefers-reduced-motion`.
- Existing tests (`spec0055`, `spec0060`, `spec0068`, `spec0073`), `npx tsc --noEmit`, `npm test`, `npm run build`, and `python3 scripts/check_docs.py` all exit `0`.
- Zero hex color literals in `services/web/src/` and zero new npm dependencies in `services/web/package.json`.

## Not in scope

- Modifying hash-locked Canvas 2D pack files under `services/web/src/lib/dictionary-visuals/packs/`.
- Altering LinkedIn Agent Profile v2 (`/agents`, `agent-profiles/*`) or terminal log drawer (`RunLogDrawer.tsx`).
- Touching `services/mcp/` or `services/loop-engine/`.
