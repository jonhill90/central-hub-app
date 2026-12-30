# Specifications

Index of all `136` specs (`0001`–`0136`): `37` `accepted`, `81` `done`, `18` `proposed`.

Generated from each spec's YAML front matter; verify with `python3 scripts/check_doc_facts.py`.

| ID | Title | Status |
|---|---|---|
| SPEC-0001 | [The screen shell and a Hub home built from the catalog](0001-screen-shell-and-catalog.md) | `done` |
| SPEC-0002 | [The read-only agent sheet page](0002-read-only-agent-sheet-page.md) | `done` |
| SPEC-0003 | [The Hub API contract and the contract tests](0003-api-contract-and-contract-tests.md) | `done` |
| SPEC-0004 | [The container image and its test](0004-container-image-and-test.md) | `done` |
| SPEC-0005 | [The slate theme](0005-slate-theme.md) | `done` |
| SPEC-0006 | [Menu groups, the phone drawer and the command palette](0006-menu-groups-phone-drawer-and-command-palette.md) | `done` |
| SPEC-0007 | [Sign in with OpenID Connect](0007-sign-in-with-openid-connect.md) | `done` |
| SPEC-0008 | [The owner's earlier look, on slate](0008-hill90-look.md) | `done` |
| SPEC-0009 | [Top bar search, bell, theme toggle and avatar](0009-top-bar-search-bell-theme-avatar.md) | `done` |
| SPEC-0010 | [The notebook viewer](0010-notebook-viewer.md) | `done` |
| SPEC-0011 | [The systems view](0011-systems-view.md) | `done` |
| SPEC-0012 | [The work graph view](0012-work-graph-view.md) | `done` |
| SPEC-0013 | [The pickup loop](0013-pickup-loop.md) | `done` |
| SPEC-0014 | [The facts view](0014-facts-view.md) | `done` |
| SPEC-0015 | [A read-only PostgreSQL 16 reader for the facts view](0015-facts-postgres-reader.md) | `done` |
| SPEC-0016 | [loop-engine slice 1, a declarative JSON graph format and a static validate-only pre-flight validator](0016-loop-engine-graph-schema-and-validator.md) | `done` |
| SPEC-0017 | [hub-mcp hub_orient, a compact read-only boot answer for any front end](0017-hub-mcp-orient-tool.md) | `done` |
| SPEC-0018 | [hub-mcp OAuth discovery (RFC 9728) and a standard-library smoke client](0018-mcp-oauth-discovery-and-smoke-client.md) | `done` |
| SPEC-0019 | [loop-engine slice 2, a runtime with parallel judge panels, risk routing, append-only checkpoints and an OmniRoute adapter](0019-loop-engine-runtime-and-checkpoints.md) | `done` |
| SPEC-0020 | [loop-engine slice 3a, a PostgreSQL checkpoint store with a per-run advisory lock, and a CLI builder in its own git worktree](0020-loop-engine-pg-checkpoints-and-cli-builder.md) | `done` |
| SPEC-0021 | [loop-engine slice 3b, an idempotent schema migration, a receipt-to-facts emitter, a read and control API, and hub-mcp's read-only loop tools](0021-loop-engine-control-api-facts-emitter-and-mcp-loop-reads.md) | `done` |
| SPEC-0022 | [a read-only runs view, /runs and /api/v1/runs, over loop-engine's schema loop in PostgreSQL 16](0022-loop-runs-view.md) | `done` |
| SPEC-0023 | [loop-engine slice 3c, the CLI builder bound by `loop-engine run`, resumed across processes, and `POST /runs` on `loop-engine serve`](0023-loop-engine-cli-builder-wiring-and-run-dispatch.md) | `done` |
| SPEC-0024 | [hub-mcp's opt-in, admin-only loop control tools, loop_start, loop_steer, loop_approve and loop_resume](0024-hub-mcp-loop-control-tools.md) | `done` |
| SPEC-0025 | [The web app's opt-in, admin-only loop control, start, steer, approve and resume on /runs](0025-web-loop-control-actions.md) | `done` |
| SPEC-0026 | [Five loop graphs, loop-engine's GET /graphs, hub-mcp's loop_graphs and the /runs graph picker](0026-loop-graph-catalog-and-discovery.md) | `done` |
| SPEC-0027 | [A cross-service proof of hub-mcp, loop-engine serve, PostgreSQL 16 and the fact graph, with no mocks](0027-cross-service-loop-mcp-facts-e2e-proof.md) | `done` |
| SPEC-0028 | [The supervised-lane-loop graph, a fail-closed pressure gate, UNKNOWN and reclaim, a collision check, nullable costs, a stall detector and GET /graphs/<name>](0028-supervisor-graph-pressure-gate-and-topology-api.md) | `done` |
| SPEC-0029 | [The Command Center, the /runs loop cockpit with GET /api/v1/runs/graphs/{name}, the top bar's account menu and live bell, and /profile](0029-command-center-runs-cockpit-and-profile.md) | `done` |
| SPEC-0030 | [The /facts knowledge graph, evidence cells and disclosure strip, each agent's character spec and stat sheet, and the /harness capability catalog](0030-facts-knowledge-graph-agent-character-spec-and-harness-catalog.md) | `done` |
| SPEC-0031 | [Live reclaim of an UNKNOWN run, a GET /pressure snapshot, and the audited collision override through hub-mcp and the web app](0031-live-reclaim-pressure-status-and-collision-override.md) | `done` |
| SPEC-0032 | [An AI policy gate in loop-engine, with deny-all policies, delegation that only narrows, a usage ledger without Redis, counted write gaps and disclosed truncation](0032-ai-policy-budget-and-delegation-gate.md) | `done` |
| SPEC-0033 | [A deterministic chunker, an SSRF-pinned fetcher and a hybrid retrieval seam in loop-engine, with vector_search_ok, the content_sha256 bridge to facts-db and a citation trail](0033-hybrid-retrieval-chunker-and-ssrf-pinned-fetcher.md) | `done` |
| SPEC-0034 | [The H1 rolling-hill mark, a grouped side menu that folds to an icon rail with the catalog in a Lab Map, a breadcrumb top bar, and refinement tokens on the slate theme](0034-rolling-hill-logo-grouped-hybrid-nav-and-augmented-slate.md) | `done` |
| SPEC-0035 | [The workbench's agents, model providers and models in loop-engine (loop.workbench_*), its /workbench/* API with a pinned provider probe and today's usage, and the web app's /api/v1/workbench/* proxy and contract](0035-workbench-agents-providers-models-api.md) | `done` |
| SPEC-0036 | [The A1 Agents Studio on /agents and C1 Connect & Guardrails on /connect, read on the server and changed live through /api/v1/workbench/*, with a Connect section in the menu](0036-a1-agents-studio-and-c1-connect-ui.md) | `done` |
| SPEC-0037 | [The Command Center's live workbench pulse, a node inspector on the drawn loop graphs, and entity-kind rings, grade pills and an as-of timeline on the fact graph](0037-command-center-workbench-pulse-and-interactive-graph-visuals.md) | `done` |
| SPEC-0038 | [A safe secret-ref resolver, a policy-gated live POST /workbench/chat written to loop.usage_ledger, and the web app's /chat workspace](0038-secret-resolver-policy-gated-workbench-chat.md) | `done` |
| SPEC-0039 | [A shared task board for agents, loop.work_tasks with an append-only loop.work_events, loop-engine's /workbench/tasks/*, hub-mcp's work_* tools and the web app's live /work board](0039-multi-agent-work-coordination-and-task-board.md) | `done` |
| SPEC-0040 | [The audit's P0 and P1 hardening, gated live loop dispatch, three new loop graphs, fault localization with a recovery frontier, and the task board's dependency graph on /work](0040-security-hardening-gated-live-loops-and-task-dag.md) | `done` |
| SPEC-0041 | [The knowledge graph engine — runtime facts in loop.runtime_facts, a versioned ontology, traversal, blast radius and contradictions, facts_assert and rag_search, receipt facts on DELIVERED, and the upgraded /facts](0041-knowledge-graph-engine-ontology-and-runtime-facts.md) | `done` |
| SPEC-0042 | [The capability substrate — a pinned skills marketplace (jonhill90/skills, 44 skills), persisted system connectors with an honest keyless probe, and a hardened agent-box Kubernetes Job and NetworkPolicy builder](0042-skills-marketplace-connectors-and-agent-box-builder.md) | `done` |
| SPEC-0043 | [Persisted /chat threads with append-only turns and one-click Create Task and Assert Fact, an agent coordination and capability graph on /agents, and hub-mcp's 29 tools on /connect](0043-persistent-chat-threads-and-coordination-graph.md) | `done` |
| SPEC-0044 | [Run leases, a subscription meta-harness pull queue with an off-cluster acpx worker, injected prompt context, and deterministic engine judges for the live graphs](0044-acpx-meta-harness-leases-and-context-injection.md) | `done` |
| SPEC-0045 | [A write-only secret vault behind /connect's key fields, ontology.json projected into loop.ontology_*, and every shipped spec's status reconciled](0045-ui-secret-vault-and-ontology-projection.md) | `done` |
| SPEC-0046 | [An agent's live Kubernetes box with a watched log and terminal, connectors bound to agents, and GitHub and Obsidian actions run with the vault's key](0046-live-agent-boxes-and-authenticated-connectors.md) | `done` |
| SPEC-0047 | [Three operational loops of the hub's own (task DAG execution, error recovery, contradiction resolution), an opt-in loop scheduler, and a fast open-weight inference lane with measured speed](0047-operational-loops-scheduler-and-open-weight-lane.md) | `done` |
| SPEC-0048 | [Four more operational loops of the hub's own (compensating rollback, ontology evolution, graph metrics and reliability-weighted routing) and the sixteen-graph catalog with its filter](0048-saga-ontology-evolve-and-topology-routing-loops.md) | `done` |
| SPEC-0049 | [Brand marks in place of monograms, no Lab Map, a five-section Connect workspace with a custom skill source registry, /work epics with auto-refresh, and honest words about the loops](0049-brand-logos-connect-workspace-custom-marketplaces-and-work-epics.md) | `done` |
| SPEC-0050 | [A living knowledge graph on /facts, a visual dictionary, a box builder with reusable templates and a live coordination timeline on /agents, and real plan delivery, DAG dispatch and pass@k evaluation](0050-living-knowledge-graph-visual-dictionary-box-builder-and-execution.md) | `done` |
| SPEC-0051 | [A real-data visual and metrics harness that draws the default pages from the notebook's fact dump with an empty workbench, measures them and binds the proof to the dump's sha256](0051-real-data-visual-verification-harness.md) | `done` |
| SPEC-0052 | [/facts draws the notebook's real fact graph as constellations, with each entity's own label and kind, its values folded in, labels that never overlap, and the graph on the first screen](0052-real-data-facts-constellation-and-above-the-fold-ux.md) | `done` |
| SPEC-0053 | [Honest first screens on an empty workbench, the bundled loop graphs drawn for every visitor, and an explicit, idempotent starter seed](0053-honest-first-screens-and-starter-seeds.md) | `done` |
| SPEC-0054 | [A reusable, event-driven X-research interaction system that shows what the agents are doing, on every default page](0054-x-research-live-visual-interactions.md) | `done` |
| SPEC-0055 | [The complete animated visual dictionary, every inbox word and every term of arXiv:2608.21156v2, with the paper's word index](0055-complete-animated-visual-dictionary.md) | `done` |
| SPEC-0056 | [A graph-engineering runtime, with the planner's plan schema, event-driven DAG waves, concurrency, capability-based assignment, a live repo gate, real pass@k, ingested facts, worker tool calls, an effect ledger, a saga rollback and run forks](0056-graph-engineering-runtime-execution-and-saga.md) | `done` |
| SPEC-0057 | [Graph evolution with counterfactual candidates, versioned ontology apply and rollback, an embedding producer, agent-to-agent messages, a loop composer, three new loops and an end-to-end Wave 5 test](0057-graph-evolution-composer-and-e2e.md) | `done` |
| SPEC-0058 | [Usable agent boxes, with a real digest-pinned image, a scoped short-lived box token, an interactive terminal over a WebSocket relay and a loopback watch sidecar](0058-usable-agent-boxes-image-token-tty-and-watch.md) | `done` |
| SPEC-0059 | [Actionable connectors, an approval queue for every write, marketplace import, the Paperclip adapter, proxy and MCP tools, and recorded harness receipts](0059-connectors-approval-queue-marketplace-and-paperclip.md) | `done` |
| SPEC-0060 | [The dictionary draws each word with the owner's own notebook picture (words 1 to 100 redrawn by hand), and every other entry with a concept picture labelled from its meaning](0060-dictionary-bespoke-notebook-visuals.md) | `done` |
| SPEC-0061 | [Strict reference drawings with a brand-logo switch, 24 doc contradictions fixed, 13 Mermaid diagrams, one home for decision records with a CI guard, and hygiene cleanups](0061-wave7b-svgs-docs-mermaid-and-adr-guard.md) | `done` |
| SPEC-0062 | [G9 closing slice for the app, closing the open Wave 1 to 6 UX, runtime, doc and visual-gate items](0062-g9-closing-ux-runtime-and-gate-coverage.md) | `done` |
| SPEC-0063 | [A real WebGL 1 3D force graph on /facts and a 3D orbital brain on the Command Center](0063-webgl-3d-graph-facts-and-home.md) | `done` |
| SPEC-0064 | [Two overlap fixes, the holo card held still, a C4 diagram and topology graph on /harness, a unified diff preview, the overnight strip, recorded-event tests and wider real-data gate coverage](0064-visual-polish-c4-diff-and-gate-coverage.md) | `done` |
| SPEC-0065 | [Brand marks in the reference drawings, CC0 and MIT only, beside the names of the products they stand for](0065-enable-brand-logos-in-reference-drawings.md) | `done` |
| SPEC-0066 | [A Systems × Agents live map on /, the whole notebook in 3D on /notebook, a drag-and-drop dashboard studio and the top bar's visual feedback pins](0066-systems-map-notebook-3d-dashboard-studio-and-feedback-pins.md) | `done` |
| SPEC-0067 | [A four-section side menu, the program backlog on /work, a centered Agent Builder, the Box Builder and system status cards on /systems, and Pin to /work](0067-nav-backlog-systems-modal-and-pin-work.md) | `done` |
| SPEC-0068 | [UX polish and backlog gap closure — one breadcrumb, C4 brand marks and legend, an uncluttered topology with a hopping tag, walking bots, 11px dictionary text and a phone's Command Center](0068-ux-polish-layout-c4-force-agents-dict.md) | `done` |
| SPEC-0069 | [Remaining XR polish — /facts' first-screen dock (neighbour spotlight, evidence waffle, proof trail), /runs' verdict sorter on the first screen and the shell brand mark's glow](0069-facts-xr-dock-runs-verdict-sorter-and-shell-glow.md) | `done` |
| SPEC-0070 | [First screens, the program backlog told honestly, a phone's polish and the last XR items — /work's backlog first, /'s backlog card, /facts' folded filters and live waffle, /runs' folded idle deck, one "standing by", an honest C4 legend and a hopping tag clear of every label](0070-ux-overhaul-first-screen-backlog-mobile-polish-and-xr-closure.md) | `done` |
| SPEC-0071 | [An ask card on every first screen and an agent roster that comes alive — /'s Default-if-no-reply card on a phone too and an elevated Command Center, /agents' roster of ghost-node cards with bot heads and the agent cursor, and /agents/[agent]'s I1 stat sheet and sessions list lit by recorded events](0071-home-ask-card-mobile-and-agents-roster-stat-sheet.md) | `done` |
| SPEC-0072 | [The last XR beats, fired by recorded events — /runs' verdict sorter and hand-off Sankey with particles, the night shift's threads and hopping pick-up sprite, its own verified stamp, the search fan from a research run; /facts' glossy 3D spheres, contradiction arcs from a real contradicting pair, the agent cursor, cluster orreries, the dock's local graph and a Compiled Wiki wired to the events](0072-recorded-runs-and-facts-xr-beats.md) | `done` |
| SPEC-0073 | [The last twenty open items — Start a run and the ask's question on /'s first screen (a phone's too), /facts' whole dock above the fold, /harness' hopping tag pointing at its own node, the dictionary's sampled reconciliation, and beat-sheet parity with every deliberate omission recorded](0073-home-start-run-facts-dock-fold-hop-target-and-beat-sheet-parity.md) | `done` |
| SPEC-0074 | [The final eleven beat-sheet items — every dock beat visible on a phone and measured as drawn, the cost, forks and terminal lines loop-engine already records, a gate-proven READY, and each omission with its own true reason](0074-final-beat-sheet-visibility-real-telemetry-and-truthful-omissions.md) | `done` |
| SPEC-0075 | [OmniRoute as an openai_compatible model provider through the VPS egress proxy, for an allowlisted host only, and honest about it on /connect](0075-omniroute-provider-over-vps-egress-proxy.md) | `done` |
| SPEC-0076 | [Screen-fit layout on every page, a dedicated /loops page with a layered graph renderer and nested loops, a control-plane map in place of /harness' flow atlas, and the studio as a multi-page dashboard builder](0076-screenfit-layout-dedicated-loops-page-and-studio-builder.md) | `done` |
| SPEC-0077 | [/systems' Infrastructure Command Center, /connect's two connector pillars, the auth replaceability matrix and /chat's phone-first command workspace](0077-systems-command-two-pillar-connectors-auth-replaceability-and-mobile-chat.md) | `done` |
| SPEC-0078 | [Rex's chat and approval tools in hub-mcp with the caller's identity, a Cloudflare platform connector, and the MCP gateway's default-deny policy](0078-rex-chat-mcp-tools-cloudflare-connector-and-mcp-gateway-policy.md) | `done` |
| SPEC-0079 | [Live agent sprites on real work, loop drawings without crossings, a three-provider sign-in swap proof and the last four beat-sheet items](0079-live-agent-sprites-zero-crossing-loops-and-oidc-swap-proof.md) | `done` |
| SPEC-0080 | [The MCP gateway forwards to external MCP servers under its policy, /studio's dashboards are kept on the server, and the web app pins Cloudflare's endpoint](0080-mcp-gateway-proxy-studio-persistence-and-cloudflare-ui-pin.md) | `done` |
| SPEC-0081 | [Native workspace shell, 3-pane self-editor studio, live /work task manager, split-stage /chat, and composable agent profile builder](0081-native-workspace-studio-work-manager-and-agent-profiles.md) | `done` |
| SPEC-0082 | [Zero-collision multi-agent synergy - workspace leases, handoff packets, central id mint and glossary guard](0082-zero-collision-multi-agent-synergy.md) | `proposed` |
| SPEC-0083 | [Project rooms, direct-manipulation Studio drag-and-drop and action-gated tutorial HUD](0083-project-rooms-and-direct-manipulation-studio.md) | `accepted` |
| SPEC-0084 | [A human-only reveal, a credentials namespace and the Vault workspace on /connect/guardrails](0084-human-only-vault-workspace-and-credentials.md) | `accepted` |
| SPEC-0085 | [Starter Hub single-command Docker runtime and pluggable auth modes](0085-starter-hub-runtime-and-pluggable-auth.md) | `accepted` |
| SPEC-0086 | [Pluggable MemoryProvider interface and read-only connector assimilation tools](0086-pluggable-memory-provider-and-readonly-connectors.md) | `accepted` |
| SPEC-0087 | [Dual-Unlock Integration Pack schema, loader, API, and starter packs](0087-dual-unlock-integration-packs.md) | `proposed` |
| SPEC-0088 | [Event-driven intake, brain-dump auto-dedupe, speedrun cockpit, effort auto-shifter, and trigger bus](0088-event-driven-intake-speedrun-effort-router-and-trigger-bus.md) | `accepted` |
| SPEC-0089 | [Live capability manifest, tool mastery runner, passive box scores, and step-timing bottleneck engine](0089-capability-manifest-box-scores-and-step-timing.md) | `accepted` |
| SPEC-0090 | [Google Antigravity Dual-Unlock Pack and official CLI/ACP/Conversations adapter](0090-antigravity-pack-and-adapter.md) | `accepted` |
| SPEC-0091 | [Constrained 5-tool Studio Layout API and local prompt compiler](0091-studio-layout-api-and-local-prompt-compiler.md) | `accepted` |
| SPEC-0092 | [Chrome overlay bridge promotion and live pack widgets feed](0092-chrome-overlay-bridge-and-pack-widgets-feed.md) | `accepted` |
| SPEC-0093 | [Complete 19-pack lab integration fleet](0093-complete-lab-integration-pack-fleet.md) | `accepted` |
| SPEC-0094 | [Agent Profile v2, in-app agy controls, and navigation cleanup](0094-agent-profile-v2-in-app-agy-and-nav-cleanup.md) | `accepted` |
| SPEC-0095 | [Classroom multi-screen agent wall and inspectable subagent chat feed](0095-multi-screen-wall-and-subagent-chat-feed.md) | `accepted` |
| SPEC-0096 | [Starter Hub self-migration CLI and declarative pack tech tree](0096-starter-hub-self-migration-and-tech-tree.md) | `accepted` |
| SPEC-0097 | [In-app Studio presets, live pack widget renderer, and theme/density toggles](0097-in-app-studio-presets-and-pack-widget-renderer.md) | `proposed` |
| SPEC-0098 | [Context-aware dictionary reconciliation, visual hash-lock manifest, tile/table toggle, and centered modals](0098-context-aware-dictionary-visual-lock-and-centered-modals.md) | `accepted` |
| SPEC-0099 | [Opt-in 2-tool FOSS agent toolbelt in hub-mcp (fetch_page and watch_video)](0099-hub-mcp-agent-toolbelt-fetch-and-video.md) | `accepted` |
| SPEC-0100 | [Ops brief, SQLite FTS5 store, and quarantine digest](0100-ops-brief-and-quarantine-digest.md) | `accepted` |
| SPEC-0101 | [Passive real-PR ROTI telemetry](0101-passive-pr-roti-telemetry.md) | `accepted` |
| SPEC-0102 | [Unified site-wide Studio Mode, 19-pack widgets on every route, and floating bottom dock](0102-unified-site-wide-studio-and-pack-widgets.md) | `proposed` |
| SPEC-0103 | [Live workstation harness bridge and 19-pack telemetry](0103-live-workstation-harness-bridge-and-pack-telemetry.md) | `proposed` |
| SPEC-0104 | [Agy ACP bridge fix and taste constraint control surface](0104-agy-acp-bridge-and-taste-constraint-control-surface.md) | `proposed` |
| SPEC-0105 | [Unified inline widget-grid editor and right widget drawer](0105-unified-inline-widget-grid-editor-and-right-widget-drawer.md) | `proposed` |
| SPEC-0106 | [Project codex, static architecture guards, and LikeC4 map](0106-project-codex-static-arch-guards-and-likec4-map.md) | `accepted` |
| SPEC-0107 | [Single unified editor, signal-first cockpit, and loopback dev lanes](0107-single-unified-editor-signal-cockpit-and-dev-lanes.md) | `proposed` |
| SPEC-0108 | [Hub-MCP control plane, Rule-of-3 gap loop, single box_exec tool, and live multi-harness telemetry](0108-hub-mcp-control-plane-gap-loop-and-box-exec.md) | `accepted` |
| SPEC-0109 | [Swappable screen packs, four core slots, and Agent-Box Playwright runtime](0109-swappable-screen-packs-four-core-slots-and-agent-box-playwright.md) | `accepted` |
| SPEC-0110 | [Deterministic pack admission, stateless wave graphs, and ack replay inbox](0110-deterministic-pack-admission-stateless-graphs-and-ack-replay-inbox.md) | `accepted` |
| SPEC-0111 | [Studio local code edit diff loop and live reality sync](0111-studio-local-code-edit-diff-loop-and-live-reality-sync.md) | `accepted` |
| SPEC-0112 | [Durable PG stores, MCP route parity, and executable wave graphs](0112-durable-pg-stores-mcp-route-parity-and-executable-wave-graphs.md) | `accepted` |
| SPEC-0113 | [Off-mac agent runtimes, 4-mode screens, and declarative pack probes](0113-off-mac-agent-runtimes-4mode-screens-and-declarative-probes.md) | `accepted` |
| SPEC-0114 | [Self-auditing trust breadcrumbs ledger](0114-self-auditing-trust-breadcrumbs-ledger.md) | `accepted` |
| SPEC-0115 | [Hub-Brain hybrid semantic recall and radar](0115-hub-brain-hybrid-semantic-recall-and-radar.md) | `accepted` |
| SPEC-0116 | [Real-data pack widgets honest UI and verification speed](0116-realdata-pack-widgets-honest-ui-and-speed.md) | `accepted` |
| SPEC-0117 | [Interactive 4-mode screens live triggers visual graphs and pack actions](0117-interactive-4mode-screens-live-triggers-visual-graphs-and-pack-actions.md) | `proposed` |
| SPEC-0118 | [Cross-harness event bus lean hub-mcp profile taste ontology and transcripts](0118-cross-harness-event-bus-lean-mcp-and-taste-ontology.md) | `accepted` |
| SPEC-0119 | [X knowledge distiller tool-output sanitizer affectui traces and ztk compactor](0119-x-radar-sanitizer-and-affectui.md) | `proposed` |
| SPEC-0120 | [Postgres parity, honest UI surfaces, and dead-code subtraction](0120-pg-parity-honest-ui-and-dead-code-subtraction.md) | `proposed` |
| SPEC-0121 | [A11 governance, brokered egress secret proxy, passive ROTI collector, and OpenAPI pack forge](0121-a11-governance-brokered-egress-and-pack-forge.md) | `accepted` |
| SPEC-0122 | [Security and prod hardening for graphs RBAC, emergency-stop honesty, egress, and PG parity](0122-security-prod-hardening-egress-and-pg-x-radar.md) | `proposed` |
| SPEC-0123 | [Zero-trust audit closure for c1 parity and honest UI](0123-zero-trust-audit-closure-c1-parity-and-honest-ui.md) | `proposed` |
| SPEC-0124 | [Clock-1 warm RTS dev lane](0124-clock1-warm-rts-dev-lane.md) | `proposed` |
| SPEC-0125 | [Operator profile rules and atomic idea conservation ledger](0125-operator-rules-and-idea-conservation-ledger.md) | `proposed` |
| SPEC-0126 | [Remote Studio code edit and live pack probes](0126-remote-studio-code-edit-and-live-pack-probes.md) | `proposed` |
| SPEC-0127 | [Deterministic Ask-to-Live Runner](0127-deterministic-ask-to-live-runner.md) | `proposed` |
| SPEC-0128 | [Live operator profile page and four-harness rule sync](0128-live-operator-profile-ui-and-harness-sync.md) | `accepted` |
| SPEC-0129 | [Categorized integration packs with placeable widget blocks, and one operator profile across web and MCP](0129-categorized-packs-widgets-and-unified-profile.md) | `accepted` |
| SPEC-0130 | [Universal harness Connect drawer with a brokered 1-click CLI sign-in](0130-universal-harness-connect-drawer.md) | `accepted` |
| SPEC-0131 | [Profile calibration studio](0131-profile-calibration-studio.md) | `accepted` |
| SPEC-0132 | [Live parallel Kanban, delivery speed graph and the graphs and loops split](0132-live-kanban-speed-graph-and-graphs-loops-split.md) | `accepted` |
| SPEC-0133 | [Brain training visual learning studio](0133-brain-training-visual-learning-studio.md) | `accepted` |
| SPEC-0134 | [Knowledge Navigator taxonomy and actions](0134-knowledge-navigator-taxonomy-and-actions.md) | `accepted` |
| SPEC-0135 | [Live operator profile wiring and compare](0135-live-operator-profile-wiring-and-compare.md) | `accepted` |
| SPEC-0136 | [Stitch/Figma visual canvas studio and deterministic publish](0136-stitch-figma-visual-canvas-studio.md) | `proposed` |
