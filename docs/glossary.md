---
id: GLOSSARY
kind: glossary
title: Glossary
status: accepted
created: 2026-11-19
updated: 2026-12-23
---
# Glossary

What the words used here mean. Platform-wide terms live in the platform repository's glossary (`jonhill90/central-hub`, `docs/glossary.md`); this table holds the app's own words and the runtime words its three services share. Where both define a word, the meaning here matches the platform's; where the preferred word differs (loop graph here, operational graph there; run here, loop there), the row says so.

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
| catalog | preferred | The YAML files in `services/web/catalog/` that describe areas and rooms. Describing is all they do. | [central-hub-app D-0001](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md) | |
| seam | preferred | A place where a part can be swapped because it sits behind a plain contract. | [central-hub-app D-0001](decisions/0001-start-from-a-new-repository-with-a-catalog-seam.md); [central-hub-app D-0003](decisions/0003-put-an-openapi-contract-between-the-pages-and-the-data.md) | |
| exit path | preferred | How to remove or replace a part. | [`AGENTS.md`](../AGENTS.md) rule 4 | |
| parked | preferred | A catalog room's status: described but not in use. | [spec 0001](specs/0001-screen-shell-and-catalog.md) | |
| bi-temporal fact graph | preferred | The agents' store of facts about entities, each fact with two time ranges: when it held in the world (`valid_from` to `valid_to`) and when the store believed it (`recorded_at` to `superseded_at`). A replaced fact is closed, never deleted. | [spec 0014](specs/0014-facts-view.md) G3; SQL:2011 application-time and system-time periods | fact database; knowledge base |
| fact graph | admitted | Short for bi-temporal fact graph, where the two time ranges are not the point. | [spec 0014](specs/0014-facts-view.md) | |
| trust grade | preferred | How a fact is known, highest first: `measured_live`, `sourced`, `inferred`, `not_tested`. A grade outside these four is never returned. | [spec 0014](specs/0014-facts-view.md) G5 | confidence; confidence score |
| evidence | preferred | The row a fact names as its proof: `source_kind`, `source_ref`, `content_sha256` and when it was observed. A fact whose evidence row is missing is never returned. | [spec 0014](specs/0014-facts-view.md) G4 | |
| loop graph | preferred | A loop definition as a file: a JSON file of nodes (`script`, `worker`, `judge`, `ask`, `diamond`, `deliver`, `abort`), judge panels and edges that loop-engine validates and runs. Nineteen ship in `services/loop-engine/graphs/`: twelve delivery loops and seven operational loops. It describes work, not facts (the knowledge graph) and not who does it (the coordination graph). | [spec 0016](specs/0016-loop-engine-graph-schema-and-validator.md); [spec 0057](specs/0057-graph-evolution-composer-and-e2e.md) | workflow; pipeline |
| loop definition | admitted | What `/loops` calls a loop graph: its catalog is headed **Loop Definitions**, one card per file `GET /graphs` lists. Same meaning as loop graph. | [spec 0049](specs/0049-brand-logos-connect-workspace-custom-marketplaces-and-work-epics.md) | |
| operational graph | admitted | The platform glossary's word for a loop graph (preferred there, [platform glossary](https://github.com/jonhill90/central-hub/blob/main/docs/glossary.md)). Here say loop graph; never shorten it to "operational", which names an operational loop. | platform glossary | |
| loop | admitted | In this repository's prose, a loop graph together with its runs, as in "the PR review loop". For one execution say run. The platform glossary's "loop" is one run, so in a sentence the platform reads, say run or loop graph. | [platform glossary](https://github.com/jonhill90/central-hub/blob/main/docs/glossary.md) | |
| run | preferred | One execution of one loop graph by one controller: a run id, its checkpointed steps and events, a status (`RUNNING`, `PAUSED_ASK`, `DELIVERED`, `ABORTED`, `FAILED`, `UNKNOWN`) and, once it stops, a receipt. Dry unless started live. The platform glossary calls it a loop. | [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md); [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md) | loop instance |
| topology | preferred | A loop graph's shape: its nodes, judge panels and edges, as `GET /graphs/<name>` answers it and `/runs` draws it. Not `topology-route`, the operational loop that picks each agent's models. | [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md) | |
| operational loop | preferred | One of the seven loop graphs Central Hub runs on itself, made of deterministic script checks and, before any write, a person's approval: `task-dag-execute`, `error-recovery`, `contradiction-resolve`, `saga-compensate`, `ontology-evolve`, `graph-evolve`, `topology-route`. Every operational loop is a loop graph; the other twelve are delivery loops. They are Central Hub's own; the paper the loops cite names none of them. | [spec 0047](specs/0047-operational-loops-scheduler-and-open-weight-lane.md); [spec 0048](specs/0048-saga-ontology-evolve-and-topology-routing-loops.md) | the paper's loops; operational graph |
| knowledge graph | preferred | What the agents know: the bi-temporal fact graph, the runtime facts beside it and the ontology that names their kinds and predicates. `/facts` is one view of it (the living graph, its default since spec 0050). It holds facts, not work (a loop graph) and not who does it (the coordination graph). | [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md), [spec 0041](specs/0041-knowledge-graph-engine-ontology-and-runtime-facts.md), [spec 0050](specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md); [platform glossary](https://github.com/jonhill90/central-hub/blob/main/docs/glossary.md) | |
| agent touch | preferred | A ring on a node of the living graph: an agent recently read it (a live run or a held task names it), asserted it (a runtime fact's actor) or verified it (a receipt, test or probe by a known actor, or a delivered run). | [spec 0050](specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md) | |
| impact neighbourhood | preferred | Every node within two facts of a picked node on the living graph, upstream and downstream. Unlike the blast radius, it follows every predicate. | [spec 0050](specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md) | |
| box template | preferred | A reusable recipe for a live box in `loop.box_templates`: a digest-pinned image, an argv keep-alive command, CPU, memory, disk and time bounds, and an egress policy. | [spec 0050](specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md) | |
| live box | preferred | A Kubernetes Job that loop-engine starts for an agent in namespace `hub-agents`, from a box template and the `services/agent-box` image, with a terminal and an optional watch sidecar. Not the agent box. | [spec 0042](specs/0042-skills-marketplace-connectors-and-agent-box-builder.md), [spec 0046](specs/0046-live-agent-boxes-and-authenticated-connectors.md), [spec 0050](specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md), [spec 0058](specs/0058-usable-agent-boxes-image-token-tty-and-watch.md) | agent box, for a Job |
| agent box | preferred | The platform's jumpbox VM that applies changes and hosts the acpx worker (spec 0044). Alone, "agent box" always means this VM, never a live box; the folder `services/agent-box` holds the live box's image. | [spec 0044](specs/0044-acpx-meta-harness-leases-and-context-injection.md); platform D-0009 (proposed) | |
| connector | preferred | A saved system an agent may use (GitHub's `git_forge`, Cloudflare, Obsidian, Paperclip, OpenBao, a lab host and others) in `loop.workbench_connectors`: a key reference and masked hint, never the key, an access mode, its last keyless probe and its read actions; a write waits in the approval queue. On c1 `git_forge`, `cloudflare`, and VPS `paperclip` / `omniroute` (via `vps-egress`) are reachable; LAN lab hosts, Obsidian, and in-cluster OpenBao remain probe-only / egress-blocked cards. | [spec 0042](specs/0042-skills-marketplace-connectors-and-agent-box-builder.md); [spec 0059](specs/0059-connectors-approval-queue-marketplace-and-paperclip.md); [spec 0078](specs/0078-rex-chat-mcp-tools-cloudflare-connector-and-mcp-gateway-policy.md) | |
| vault | preferred | loop-engine's secret store for keys saved on `/connect`, named by a `secret_ref` such as `vault:providers/<id>` or `vault:credentials/<slug>`: write-only to agents (`hub-mcp` has zero vault or reveal tools), with an audited human-only reveal (15-second auto-hide) for signed-in admins on `/connect/guardrails?view=vault`. Backends `k8s-secret` (one Kubernetes Secret in loop-engine's namespace; c1's), `openbao` and `file`. Not the platform's OpenBao, which gives the apps their deploy secrets. | [spec 0045](specs/0045-ui-secret-vault-and-ontology-projection.md); [spec 0084](specs/0084-human-only-vault-workspace-and-credentials.md); [D-0012](decisions/0012-allow-audited-human-only-vault-reveal-and-credentials-namespace.md); platform D-0010 (proposed) | |
| workerRoute | preferred | The platform chart switch for loop-engine that adds a path-restricted route (`POST /workbench/harness/*` and `GET /healthz` only) from outside c1 to the acpx worker paths, for a worker on the agent box; it needs `workerToken`. Enabled on c1. | [spec 0044](specs/0044-acpx-meta-harness-leases-and-context-injection.md); platform D-0009 (proposed) | |
| visual dictionary | preferred | `/dictionary`: every word of the owner's words inbox and every term of arXiv:2608.21156v2, each with an animated picture, and the paper's word index with every page each word is on (spec 0055; spec 0050's first version held 18 of the hub's terms). | [spec 0050](specs/0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md), [spec 0055](specs/0055-complete-animated-visual-dictionary.md) | |
| coordination graph | preferred | Who can do what and who hands work to whom: the agents, what each may use (skills, connectors, models) and the handoffs between them. The drawing on `/agents?view=graph` is its view. It is not a loop graph. | [spec 0043](specs/0043-persistent-chat-threads-and-coordination-graph.md); [platform glossary](https://github.com/jonhill90/central-hub/blob/main/docs/glossary.md) | |
| task graph | preferred | The task board's dependency DAG: tasks joined by `depends_on`, drawn on `/work` and run wave by wave by `task-dag-execute`. It is work items, not a loop graph. | [spec 0040](specs/0040-security-hardening-gated-live-loops-and-task-dag.md); [spec 0047](specs/0047-operational-loops-scheduler-and-open-weight-lane.md) | |
| skill source | preferred | A place an agent's skills may come from, registered on `/connect/extensions` in `loop.skill_sources`: a git marketplace, a plugin repository or a custom skill written in the browser. | [spec 0049](specs/0049-brand-logos-connect-workspace-custom-marketplaces-and-work-epics.md) | |
| brand mark | preferred | The 24 by 24 drawing shown beside a provider, harness, identity provider or connector in place of initials. | [brand-icons-provenance](reference/brand-icons-provenance.md) | logo; monogram |
| receipt | preferred | The record every stopped run returns and stores: its status, final node, rounds, tokens and every settled step with its verdict, hashed with SHA-256 so the result can be checked. It holds no time, so the same run gives the same receipt. | [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md) | proof file |
| judge panel | preferred | A group of judges that review the same change at the same time, each blind to the others' verdicts and to the worker's notes, joined by the panel's rule. | [spec 0019](specs/0019-loop-engine-runtime-and-checkpoints.md) | |
| pressure gate | preferred | `serve`'s optional check before `POST /runs` takes a slot: it refuses (`503`) while the machine shows load, low memory or swapping, and also when it cannot read them (fail-closed). | [spec 0028](specs/0028-supervisor-graph-pressure-gate-and-topology-api.md) | |
| harness | preferred | Everything around a model that makes it an agent: its loop graphs, tools, APIs, seams and the services between them. This is the preferred meaning. Two other uses: the `/harness` page, its catalog (say "the `/harness` page"); and a subscription harness (below). | [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md); [platform glossary](https://github.com/jonhill90/central-hub/blob/main/docs/glossary.md) | |
| subscription harness | preferred | A provider's own command-line client, such as `claude-acpx` or `codex-acpx`, that an acpx worker on the agent box drives for an `acpx_harness` provider, listed under **Providers & Harnesses** on `/connect`. Enabled on c1 (`workerToken`, `workerRoute`). | [spec 0044](specs/0044-acpx-meta-harness-leases-and-context-injection.md); platform D-0009 (proposed) | |
| character spec | preferred | The summary at the top of an agent's page of who the agent is meant to be, filled only from its sheet and pinned by the sheet's SHA-256. | [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md) | persona |
| execution graph | preferred | The Visual Plain-English Execution Graph DAG on `/signals?view=graph`, showing active, queued, noise, and done signal lanes with persisted `depends_on` edges, Tarjan SCC cycle detection, and `done_gate` verification gates across SQLite and PostgreSQL 16. It tracks signals and readiness, not a loop graph or the knowledge graph. | `services/web/src/components/ExecutionGraphView.tsx`; `services/loop-engine/src/loop_engine/signals.py` | |
| workspace lease | preferred | A TTL-fenced branch and path-glob lock (`loop.workspace_leases`) carrying a monotonic `fencing_token` so concurrent agents do not collide on the same files; acquired and released through `loop-engine` or `hub-mcp`'s `lease_*` synergy tools. | [spec 0082](specs/0082-zero-collision-multi-agent-synergy.md); [D-0011](decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md) | |
| handoff packet | preferred | A structured `hp-` record (`loop.handoff_packets`) capturing exact git state, verification evidence, and next steps across sessions, read back in at most 4,000 bytes by `session_resume`. | [spec 0082](specs/0082-zero-collision-multi-agent-synergy.md); [D-0011](decisions/0011-coordinate-multi-agent-writes-with-workspace-leases-and-handoffs.md) | |
| mcp_token | preferred | An opt-in route-narrowed bearer token (`loop-engine serve --mcp-token-env`) for `hub-mcp` that allows only `hub-mcp`'s `loop-engine` routes and refuses `/workbench/secrets*` and unrelated admin routes with `403 mcp_token_route_forbidden`, paired with verified OIDC `X-Central-Hub-Actor` attribution. | platform D-0073 rule 5; `services/loop-engine/src/loop_engine/api.py` | |
| typed absence | preferred | Showing a value that is not known as unknown, never as `0` or an empty success: a closed, unconnected or failing source is unknown. | [spec 0029](specs/0029-command-center-runs-cockpit-and-profile.md); [spec 0030](specs/0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md) | |
| preferred, admitted, deprecated term | preferred | A glossary word's status: use it; allowed, but a better word exists; do not use it. | ISO 10241-1 | |

## How the words relate

```mermaid
flowchart LR
  def["Loop graph, a loop definition (file)"]
  op["Operational loop (7 of the 19)"]
  run["Run (one execution)"]
  steps["Steps, events, receipt"]
  topo["Topology (nodes, panels, edges)"]
  kg["Knowledge graph"]
  fg["Fact graph and runtime facts"]
  onto["Ontology"]
  cg["Coordination graph (who hands work to whom)"]
  tg["Task graph (task board DAG)"]
  eg["Execution graph (/signals?view=graph)"]
  h1["Harness: everything around a model"]
  h2["The /harness page"]
  h3["Subscription harness (acpx)"]
  abox["Agent box (jumpbox VM)"]
  lbox["Live box (Job in hub-agents)"]
  conn["Connector"]
  vault["Vault (human-only reveal, zero agent access)"]
  wr["workerRoute (enabled on c1)"]

  op -->|"is a"| def
  def -->|"has a"| topo
  def -->|"started as"| run
  run --> steps
  steps -->|"emit-facts"| fg
  fg --> kg
  onto --> kg
  tg -->|"run by task-dag-execute"| run
  eg -->|"tracks signal depends_on & done_gate"| tg
  cg -->|"agents use"| conn
  conn -->|"key in"| vault
  h2 -->|"lists"| h1
  h3 -->|"part of"| h1
  h3 -->|"runs on"| abox
  abox -->|"pulls jobs through"| wr
  cg -->|"an agent may get a"| lbox
```

*In words:* a run is one execution of a loop graph, the file `/loops` calls a loop definition, and the seven operational loops are loop graphs too; a run's steps end in a receipt whose facts join the knowledge graph. The execution graph tracks signals, `depends_on` blockers, and `done_gate` checks on `/signals?view=graph`, while the task graph tracks board dependencies. The coordination graph says which agent uses which connector, a connector's key sits in the vault (zero agent access, audited human-only reveal), a subscription harness runs on the agent box (a VM) and reaches loop-engine through `workerRoute`, and a live box is a Job loop-engine starts for an agent.
