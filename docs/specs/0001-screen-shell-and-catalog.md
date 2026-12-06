---
id: SPEC-0001
kind: spec
title: The screen shell and a Hub home built from the catalog
status: done
created: 2026-11-19
updated: 2026-12-06
accepted-evidence: "PR #1, commit a421d0b"
done-evidence: "PR #2, commit b55a8fd"
---
# Spec 0001: the screen shell and a Hub home built from the catalog (frozen once merged)

## Context

The web app's first slice, in a new repository with the catalog behind one module ([D-0001](../decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md)).

## Approach

A screen shell and a Hub home built from the catalog files, which only `src/lib/catalog.ts` reads (under `services/web/` since [D-0009](../decisions/0009-adopt-several-services-layout-and-host-hub-mcp.md)).

## Acceptance criteria

1. Every catalog record has owner, docs link (https) and exit path. Test that proves it: `tests/catalog.test.ts`.
2. A room naming an unknown area or link is rejected. Test that proves it: `tests/catalog.test.ts`.
3. The same catalog gives the same menu; a room not in the catalog has no link. Test that proves it: `tests/nav.test.ts`.
4. Only `src/lib/catalog.ts` reads files; components import no `fs`, database or server action. Test that proves it: `tests/seam.test.ts`.
5. Light and dark themes meet 4.5:1 text contrast. Test that proves it: `tests/contrast.test.ts`.
6. `npm run build` passes; an unknown room returns 404. Test that proves it: CI build step; screenshot run.
