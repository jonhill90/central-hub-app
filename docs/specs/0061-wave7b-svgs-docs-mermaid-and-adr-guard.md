---
id: SPEC-0061
kind: spec
title: Strict reference drawings with a brand-logo switch, 24 doc contradictions fixed, 13 Mermaid diagrams, one home for decision records with a CI guard, and hygiene cleanups
status: done
created: 2026-12-06
updated: 2026-12-06
accepted-evidence: "The owner's Wave 7B backlog of 2026-12-06: the 42 central-hub-app items of the round-3 discovery audit (drawings, docs and diagrams), and the owner's direction that every decision record lives in jonhill90/central-hub's register"
done-evidence: "This spec's pull request, feat/spec0061-wave7b-svgs-docs-mermaid"
supersedes: []
superseded-by:
---

# Spec 0061: Strict drawings, honest docs, Mermaid diagrams and one home for decisions

## Context

A read-only audit on 2026-12-06 compared this repository's docs with its code and with what c1 runs (platform `jonhill90/central-hub` at `ab62723d`, which pins app commit `b60a2655`). It found:

- **Drawings.** The three figures in `docs/reference/images/` were 1,500 to 1,640 px wide, so GitHub showed their 11.5 px text at about 7 px. They had no arrowheads, a 2.78:1 risk badge in dark mode, and typed counts that went stale ("14 tools", "six graphs").
- **Brand marks.** Discord, Caddy, Traefik, Ansible, Podman, Cilium, Home Assistant and Antigravity had no mark, and no diagram builder could read the vendored ones.
- **Docs.** 24 contradictions that agents can fix, for example "loop-engine is not deployed", "hub-mcp is read-only", OmniRoute shown as reachable from c1, and three meanings of "harness".
- **Diagrams.** Only 3 Mermaid blocks, all older than specs 0039 to 0050.
- **Decisions.** This repository's D-0001 to D-0009 reused the platform's numbers. On 2026-12-06 the owner directed that every decision record lives in the platform's register (platform D-0008, proposed).

## Approach

```mermaid
flowchart LR
  SRC["source: graphs, server.py, pages, dictionary data"] --> BUILD["docs/reference/images/build.py"]
  TS["brand-icons.ts"] -->|"--write-marks"| MARKS["brand_marks.json"]
  BUILD -->|"strict checker"| SVG["3 SVGs, 1000 px or less"]
  MARKS -->|"--logos --out dir, off by default"| LOGO["logo variants, never committed"]
  CHECK["scripts/check_docs.py"] -->|"decision-outside-register"| CI["ci docs job"]
  BUILD -->|"--check"| CI
```

*In words:* `build.py` reads its counts from the source and draws the three SVGs under the strict checker. `brand_marks.json` is exported from the web app's marks, and only the brand-logo switch draws with them. The docs job runs both checks and the single-home guard.

### The 42 backlog items

| Item | What changed | Where |
|---|---|---|
| SVG-LOGOS-PREP | Seven Simple Icons 16.37.0 marks (CC0-1.0, copied unchanged): `discord`, `caddy`, `traefik` (upstream `traefikproxy`), `ansible`, `podman`, `cilium`, `homeassistant`. One in-house stroked `antigravity` glyph. `brandMarksJson()` and `BRAND_LICENCES` for diagram builders. `brand_marks.json` exported by `build.py --write-marks`. The `--logos --out <dir>` switch is off by default. A provenance row for each mark. | `services/web/src/lib/brand-icons.ts`, `docs/reference/brand-icons-provenance.md`, `docs/reference/images/` |
| SVG-APP-OVERVIEW | Redrawn at 1000 px with live counts (19 loop definitions, 29 tools: 18 read and 11 admin-gated, 13 pages, 2,449 dictionary cards), arrowheads, and OmniRoute marked as not reachable from c1 | `central-hub-app-overview.svg` |
| SVG-LOOP-LIFECYCLE | Redrawn at 1000 px: the guards, the walk, the judge panel and the stop states, with arrowheads | `loop-engine-lifecycle.svg` |
| SVG-FACTS-BITEMPORAL | Redrawn at 1000 px: the three tables, the two clocks and four grade blocks, all text 13 px or more | `facts-bitemporal-model.svg` |
| DOC-C01 | The acpx worker is built, but its token and route are off on c1. Platform D-0009 (proposed) would narrow platform D-0046 rule 8. | spec 0044, `web-app.md`, acpx runbook |
| DOC-C02 | `/connect` keys go to the `k8s-secret` vault, not External Secrets, until platform D-0010 | `architecture.md`, `README.md`, `web-app.md` |
| DOC-C03 | The app ships `k8s-secret` and `openbao` backends. c1 runs `k8s-secret`, and takes `openbao` only when the owner moves the vault (platform D-0010). | spec 0045 |
| DOC-C04 | OmniRoute and Paperclip are not reachable from c1 while `vpsEgressEnabled` is false | `architecture.md`, `web-app.md`, `README.md` |
| DOC-C06 | hub-mcp reads by default. With loop control on, as on c1, it adds 11 admin-gated write tools (29 in all) that call loop-engine and never write a database (platform D-0073). | `README.md`, `services/mcp/README.md`, `architecture.md` |
| DOC-C07 | loop-engine is deployed on c1. A dated switch table is added. | `README.md`, `architecture.md` |
| DOC-C08 | A live box's egress allows loop-engine, but loop-engine's ingress refuses it on c1 | spec 0050 |
| DOC-C09 | "Agent box" means the jumpbox VM; a Job in `hub-agents` is a "live box" | glossary, specs 0042, 0044, 0046, 0050, `services/agent-box/README.md` |
| DOC-C10 | Graph counts say 19 on `main` (16 on c1's `b60a2655`). Stale test names are renamed (`test_there_are_nineteen_starter_graphs` and others). | loop-engine tests and README, specs 0040, 0044, 0047, 0048, drawings |
| DOC-C11 | Tool counts say 29 (31 with the Paperclip switch) | drawings, runbooks |
| DOC-C12 | Each spec gets an "On c1" line with the real switch values | specs 0044 to 0047 |
| DOC-C14 | Paperclip, OpenBao, Obsidian and the lab hosts are probe-only cards that c1 cannot reach | `web-app.md` |
| DOC-C15 | The box live check is marked not live-proven | spec 0050 |
| DOC-C16 | Each spec gets a "Live-proven" line: 0 of 38 manual live checks ticked (platform D-0074) | specs 0039 to 0050 |
| DOC-C17 | The app's runbooks and `architecture.md` now link the platform's c1 runbook and state the live switches. The runbook's own `draft`/`last-tested: never` front matter is in the platform repository (`central-hub#1129`). | `architecture.md`, `README.md` |
| DOC-C22 to C28 | Glossary rows for: loop graph (preferred) against operational graph; operational loop (7 of 19); loop definition, loop and run; knowledge graph and `/facts`; coordination graph and `/agents`; the three meanings of harness; and new terms (topology, run, live box, agent box, connector, vault, workerRoute, task graph) | `docs/glossary.md` |
| DOC-C33 | The two 404 platform spec links now point at its specs 0012 and 0013 | `services/mcp/README.md` |
| DOC-C36 | Spec 0047's "waits at its ask" is corrected with a dated note | spec 0047 |
| DOC-MERMAID-APP-SERVICES | Services flowchart, redrawn | `docs/architecture.md` |
| DOC-MERMAID-APP-C1-DEPLOY | The c1 deployment: namespaces, switches and NetworkPolicy edges, with refused and off paths dashed | `docs/architecture.md` |
| DOC-MERMAID-LE-HARNESS-QUEUE | Harness-queue lease and heartbeat sequence | `services/loop-engine/README.md` |
| DOC-MERMAID-LE-BOX-LIFECYCLE | Live box states | `services/loop-engine/README.md` |
| DOC-MERMAID-LE-SCHEDULER | Scheduler tick | `services/loop-engine/README.md` |
| DOC-MERMAID-LE-NODE-LEGEND | Node and edge kinds | `services/loop-engine/README.md` |
| DOC-MERMAID-SPEC0039-TASKS | Task state machine | spec 0039 |
| DOC-MERMAID-SPEC0041-ONTOLOGY | `ontology.json` to `loop.ontology_*` ER diagram (linked from spec 0045) | spec 0041 |
| DOC-MERMAID-SPEC0045-VAULT | Write-only vault flow | spec 0045 |
| DOC-MERMAID-SPEC0048-SAGA | Saga compensation | spec 0048 |
| DOC-MERMAID-SPEC0050-DAG | Plan delivery to task DAG, child runs and `verify_wave`, with the `await_wave` fallback | spec 0050 |
| DOC-MERMAID-SPEC0050-BOX | Box template to manifest to Job | spec 0050 |
| DOC-MERMAID-GLOSSARY-CONCEPTS | Concept map of loop, run, graphs, harness and boxes | `docs/glossary.md` |
| ADR-APP-DRAFTS | No record is written here. `docs/decisions/README.md` names the one register and maps platform D-0008, D-0009, D-0010, D-0014 and D-0068 to D-0074 (all proposed, drafted in `central-hub#1129`) to the specs they cover. The nine old records are retired, with pinned links to their last text. | `docs/decisions/README.md` |

Also, under hygiene:

- The Command Center's former owner-first-name tile is now "Needs input". The pickup loop's comment, the catalog's `owner` fields and the web tests no longer use the owner's first name.
- loop-engine's `_approval_effect` logs a `logger.warning` (ids and the error's type only) when the effect ledger write fails, instead of dropping it silently.

## Rules

- No decision record is created under `docs/decisions/`. `check_docs.py` fails on any file there but `README.md` (rule `decision-outside-register`).
- The committed drawings carry no vendor mark. `--logos` writes only to another folder.
- Counts in the drawings are read from the source, never typed. Text in the drawings is at least 13 px, and every figure is at most 1000 px wide.

## Not in scope

- The platform-side edits: `values.yaml` comments, the c1 runbook's front matter, and accepting any record. They live in `jonhill90/central-hub`, and accepting a record is the owner's step.
- Changing the loop-engine schema's default agent `owner` value, which needs a migration.
- Committing logo figures, which is the owner's call.

## Acceptance criteria

- The three SVGs and `brand_marks.json` match `build.py`, with a clean strict layout: `python3 -I docs/reference/images/build.py --check`, and `scripts/test_reference_images.py` `test_check_passes_on_the_committed_svgs_and_marks`.
- Every figure is at most 1000 px wide, with text of at least 13 px and arrowheads on every directed connector: `test_every_figure_is_at_most_1000_px_wide_with_text_of_13_px_or_more_and_arrowheads`.
- Counts come from the source: `test_live_counts_come_from_the_source`.
- The checker rejects overflow, overlap, width, short arrows and retired counts: `test_the_checker_rejects_overflow_overlap_width_small_text_and_retired_counts`. Contrast is at least 4.5:1, badge included: `test_badge_and_text_contrast_is_at_least_4_5_to_1_in_both_themes`.
- The marks' JSON matches `brand-icons.ts`, and the switch never writes over the committed SVGs: `test_brand_marks_json_matches_brand_icons_ts_and_the_switch_never_writes_here`. In `services/web`, `tests/spec0061.test.ts` covers the eight new marks and `brandMarksJson()`. CI's provenance step finds a row for every mark.
- A synthetic `docs/decisions/D-9999-test.md` fails the docs check: `scripts/test_check_docs.py` `test_decisions_keep_their_readme_only_and_any_record_fails_the_single_home_guard`. This repository's folder holds its README only: `test_the_repositorys_own_decisions_folder_holds_its_readme_only`.
- A failed effect-ledger write is logged, not dropped: `services/loop-engine/tests/test_spec0059.py` `test_an_approval_whose_effect_ledger_write_fails_still_executes_and_logs_a_warning`.
- The tile reads "Needs input": `services/web/tests/command-center.test.ts`. A case-sensitive word grep for the owner's first name across `services/web/src` finds nothing.
- Manual, done in this change: the three SVGs were rendered with headless Chromium at 1,200 px (2×), in light and dark, and inspected.

## Decision log

- 2026-12-06: the nine old records are removed rather than replaced by nine pointer files, so the guard can be absolute (README only). Their text stays reachable at commit `893ac73`.
- 2026-12-06: the drawings keep drawn symbols by default, as their README always said. Brand marks are a switch, because adding them changes a documented rule, and that is the owner's call.

## Verification

Run on 2026-12-06, all passing:

- `python3 -I scripts/check_docs.py`, `python3 scripts/check-links.py`, `python3 -I docs/reference/images/build.py --check`.
- `python3 -I -m unittest discover -s scripts -p 'test_*.py'`.
- In `services/web`: `npm run lint`, `npm test`, `npm run build`. The public-hygiene grep over `.next` and the owner-first-name grep over `services/web/src` both find nothing.
- `services/loop-engine`: `pytest tests/test_spec0059.py` and the renamed graph-count tests.
