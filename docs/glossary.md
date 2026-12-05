---
id: GLOSSARY
kind: glossary
title: Glossary
status: accepted
created: 2026-11-19
updated: 2026-12-04
---
# Glossary

What the words used here mean. Platform-wide terms live in the platform repository's glossary (`jonhill90/central-hub`, `docs/glossary.md`); this table holds the app's own words and the runtime words its three services share.

Each word has one meaning. Status follows ISO 10241-1:

- **preferred**: use it.
- **admitted**: allowed, but a better word exists.
- **deprecated**: don't use it; use the preferred term instead.

"Instead of" lists the forms to avoid, separated by `;`.

## Terms

| Term | Status | Meaning | Source | Instead of |
|---|---|---|---|---|
| area | preferred | A group of rooms shown as one card on the Hub home (for example Home lab). | [spec 0001](specs/0001-screen-shell-and-catalog.md) | |
| room | preferred | One part of the lab (for example Keycloak), with a status, owner, docs link and exit path. | [spec 0001](specs/0001-screen-shell-and-catalog.md) | |
| runtime fact | preferred | A fact an agent asserted or a delivered loop run proved while it worked, kept append-only in `loop.runtime_facts` beside the notebook's fact graph and checked against the ontology; superseded by a new fact, never changed. | [spec 0041](specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md) | live fact |
| ontology | preferred | The fact graph's versioned vocabulary (`schemas/ontology.json` in loop-engine): entity kinds, predicates and which hold one value at a time, trust grades and the evidence each needs. | [spec 0041](specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md) | schema of facts |
| catalog | preferred | The YAML files in `services/web/catalog/` that describe areas and rooms. Describing is all they do. | [D-0001](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md) | |
| seam | preferred | A place where a part can be swapped because it sits behind a plain contract. | [D-0001](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md); [D-0003](decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md) | |
| exit path | preferred | How to remove or replace a part. | [`AGENTS.md`](../AGENTS.md) rule 4 | |
| parked | preferred | Shown on the map but not in use. | [spec 0001](specs/0001-screen-shell-and-catalog.md) | |
| bi-temporal fact graph | preferred | The agents' store of facts about entities, each fact with two time ranges: when it held in the world (`valid_from` to `valid_to`) and when the store believed it (`recorded_at` to `superseded_at`). A replaced fact is closed, never deleted. | [spec 0014](specs/0014-facts-view.md) G3; SQL:2011 application-time and system-time periods | fact database; knowledge base |
| fact graph | admitted | Short for bi-temporal fact graph, where the two time ranges are not the point. | [spec 0014](specs/0014-facts-view.md) | |
| trust grade | preferred | How a fact is known, highest first: `measured_live`, `sourced`, `inferred`, `not_tested`. A grade outside these four is never returned. | [spec 0014](specs/0014-facts-view.md) G5 | confidence; confidence score |
| evidence | preferred | The row a fact names as its proof: `source_kind`, `source_ref`, `content_sha256` and when it was observed. A fact whose evidence row is missing is never returned. | [spec 0014](specs/0014-facts-view.md) G4 | |
| loop graph | preferred | A JSON file of nodes (`script`, `worker`, `judge`, `ask`, `diamond`, `deliver`, `abort`), judge panels and edges that loop-engine validates and runs. | [spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md) | workflow; pipeline |
| receipt | preferred | The record every stopped run returns and stores: its status, final node, rounds, tokens and every settled step with its verdict, hashed with SHA-256 so the result can be checked. It holds no time, so the same run gives the same receipt. | [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md) | proof file |
| judge panel | preferred | A group of judges that review the same change at the same time, each blind to the others' verdicts and to the worker's notes, joined by the panel's rule. | [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md) | |
| pressure gate | preferred | `serve`'s optional check before `POST /runs` takes a slot: it refuses (`503`) while the machine shows load, low memory or swapping, and also when it cannot read them (fail-closed). | [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md) | |
| harness | preferred | What the agents run on: the loop graphs, the Hub API's operations and seams, and the agents, areas and rooms, listed on `/harness`. | [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md) | |
| character spec | preferred | The summary at the top of an agent's page of who the agent is meant to be, filled only from its sheet and pinned by the sheet's SHA-256. | [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md) | persona |
| typed absence | preferred | Showing a value that is not known as unknown, never as `0` or an empty success: a closed, unconnected or failing source is unknown. | [spec 0029](specs/0029-command-center-runs-cockpit-and-profile.md); [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md) | |
| preferred, admitted, deprecated term | preferred | A glossary word's status: use it; allowed, but a better word exists; do not use it. | ISO 10241-1 | |
