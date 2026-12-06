// The Visual Dictionary on /dictionary (spec 0050): the words the hub uses, each with a picture, a plain definition, the
// word it is most often confused with, and where it lives in the hub. The terms and their split follow the canonical
// dictionary drawn up for the owner on 2026-12-06 from arXiv:2608.21156v2 (Feng et al., "Graph Engineering in the Era of
// LLM Agents"): a Loop is how one agent keeps going until it is done (section 3.4, `Agent = Loop(LLM + Harness)`); a
// Graph is how many things relate (section 4); a Run is one execution of a Loop. Each entry says honestly how much of it
// the hub has built (`built`, `partial` or `not built`), so the picture never promises what the code does not do.
// Pure data and a filter: nothing is read or called here.

export const DICTIONARY_CATEGORIES = [
  { id: 'all', label: 'All' },
  { id: 'execution', label: 'Execution & Loops' },
  { id: 'graphs', label: 'Graphs & Memory' },
  { id: 'agents', label: 'Agents & Boxes' },
  { id: 'connect', label: 'Connect & Security' },
] as const
export type DictionaryCategory = Exclude<(typeof DICTIONARY_CATEGORIES)[number]['id'], 'all'>
export type BuildStatus = 'built' | 'partial' | 'not built'

export const DIAGRAMS = [
  'loop', 'run', 'task-dag', 'judge-panel', 'recovery-frontier', 'goal-decomposition', 'workflow', 'capability', 'team',
  'communication', 'state-evolution', 'knowledge-graph', 'coordination', 'harness', 'agent-box', 'box-template',
  'connector-vault', 'policy-gate',
] as const
export type DiagramKind = (typeof DIAGRAMS)[number]

export interface DictionaryEntry {
  id: string
  term: string
  category: DictionaryCategory
  /** Other names it goes by, searched too. */
  aka: string[]
  /** One line, the formula or shape to remember. */
  formula: string
  definition: string
  /** The word it is most often mixed up with, and the difference. */
  notToBeConfusedWith: { term: string; why: string }
  /** Where it lives in the hub. */
  hub: { href: string; label: string }
  /** Where the paper defines it, when it does. */
  paper: string | null
  /** Whether it is one of the paper's six named graph types. */
  sixGraphs: boolean
  status: BuildStatus
  statusNote: string
  diagram: DiagramKind
}

export const DICTIONARY: readonly DictionaryEntry[] = [
  // --- Execution & Loops -----------------------------------------------------------------------------------------------
  {
    id: 'loop', term: 'Loop', category: 'execution', aka: ['loop definition', 'loop graph', 'state machine'],
    formula: 'Agent = Loop(LLM + Harness)',
    definition: 'A bounded recipe one controller follows until the goal is met or going on is no longer justified: steps, checks, retries with a hard cap, a human gate, and a deliver or abort end. In the hub it is a JSON state machine of nodes and edges whose every cycle is bounded (validator rule V05).',
    notToBeConfusedWith: { term: 'Graph', why: 'A Loop is one controller with one cursor; a Graph organises many agents, tasks or facts. A Loop runs inside a node of a Graph.' },
    hub: { href: '/loops', label: 'Loop Definitions' }, paper: 'arXiv:2608.21156v2, section 3.4 (Loop Engineering)', sixGraphs: false,
    status: 'built', statusNote: 'Sixteen validated loop definitions; bounds, checkpoints and verdict routing are real.', diagram: 'loop',
  },
  {
    id: 'run', term: 'Run', category: 'execution', aka: ['execution', 'trajectory', 'receipt'],
    formula: 'Run = one execution of one Loop',
    definition: 'One walk through a Loop Definition: its append-only steps, the verdicts of its judges, its sha256 receipt and the frontier it can resume from. Kept in loop.runs, loop.steps and loop.events.',
    notToBeConfusedWith: { term: 'Loop', why: 'The Loop is the recipe; the Run is one time it was cooked. Many Runs share one Loop.' },
    hub: { href: '/runs', label: 'Runs' }, paper: 'section 4.4.1 (State Recording)', sixGraphs: false,
    status: 'built', statusNote: 'Event-sourced and append-only on SQLite and PostgreSQL 16.', diagram: 'run',
  },
  {
    id: 'task-dag', term: 'Task DAG & Waves', category: 'execution', aka: ['task graph', 'work graph', 'depends_on', 'wave', 'task-dag-execute'],
    formula: 'ready tasks run together, wave by wave',
    definition: 'The /work board\'s tasks and their depends_on edges: what must wait for what. A wave is every task whose upstream is done; task-dag-execute starts each wave up to max_parallel at once and checks it before the next.',
    notToBeConfusedWith: { term: 'Loop', why: '"Run Task DAG" starts a Loop (task-dag-execute) that walks the DAG; the DAG itself is the board\'s tasks, not a loop.' },
    hub: { href: '/work?view=dag', label: 'Work · Task DAG' }, paper: 'section 4.2.1 (dependency-aware scheduling)', sixGraphs: false,
    status: 'partial', statusNote: 'Spec 0050: a live run with dispatch_child_runs starts child runs per ready task and links them; dry runs change nothing.', diagram: 'task-dag',
  },
  {
    id: 'judge-panel', term: 'Judge Panel & Approval Gate', category: 'execution', aka: ['judges', 'quorum', 'ask', 'owner approval', 'verifier'],
    formula: 'worker → blind judges (all | quorum) → person → deliver',
    definition: 'Independent model checks that read only the inputs, the criteria and the artifact, never the worker\'s notes or each other, joined by all or quorum; and an ask node where a person approves a sha256-pinned plan before anything is changed.',
    notToBeConfusedWith: { term: 'Script check', why: 'A script check is deterministic code (dag_check, eval_passk); a judge is a model on a different family from the worker. A worker never judges itself (V07).' },
    hub: { href: '/runs', label: 'Runs · verdicts' }, paper: 'section 3.5 (independent verification), 4.3.3 (humans as participants)', sixGraphs: false,
    status: 'built', statusNote: 'Parallel blind judges and human gates are real and tested.', diagram: 'judge-panel',
  },
  {
    id: 'recovery-frontier', term: 'Recovery Frontier', category: 'execution', aka: ['fault localization', 'resume', 'checkpoint'],
    formula: 'keep the trusted steps, redo from the first bad one',
    definition: 'The step a failed Run resumes or re-executes from: the first deviation is found, the nodes reachable from it are affected, and the passing steps before it are kept.',
    notToBeConfusedWith: { term: 'Retry', why: 'A retry repeats a step blindly; the frontier keeps the work that is still trusted and redoes only what the fault reached.' },
    hub: { href: '/runs', label: 'Runs · diagnostics' }, paper: 'section 4.4, Fig. 8 (Runtime State Management)', sixGraphs: false,
    status: 'built', statusNote: 'fault_localization.py and resume-by-step are real.', diagram: 'recovery-frontier',
  },
  // --- Graphs & Memory: the paper's six graph types, then the fact graph ------------------------------------------------
  {
    id: 'goal-decomposition-graph', term: 'Goal Decomposition Graph', category: 'graphs', aka: ['plan', 'subgoals', 'plan-decompose-loop'],
    formula: 'goal → subgoals → leaves, with precedence edges',
    definition: 'An objective broken into subgoals, joined by precedence, data or logic edges. In the hub, a plan-decompose-loop run delivers its plan as a parent epic with sub-tasks and depends_on edges on /work.',
    notToBeConfusedWith: { term: 'Workflow Graph', why: 'Subgoals say what must be achieved; a workflow says which operators (model calls, tools, checks) achieve it.' },
    hub: { href: '/work', label: 'Work · epics' }, paper: 'section 4.2, Fig. 6 (Task Organization)', sixGraphs: true,
    status: 'partial', statusNote: 'Spec 0050: deliver_plan writes the epic, sub-tasks and edges once per run; nothing refines the plan from results yet.', diagram: 'goal-decomposition',
  },
  {
    id: 'workflow-graph', term: 'Workflow Graph', category: 'graphs', aka: ['operators', 'pipeline', 'work organization graph'],
    formula: 'LLM call → tool → verifier → aggregator',
    definition: 'Concrete operators wired by scheduling and verification dependencies. The hub\'s hand-written loop definitions are its compiled workflows.',
    notToBeConfusedWith: { term: 'Goal Decomposition Graph', why: 'A workflow is the how (operators); goal decomposition is the what (subgoals).' },
    hub: { href: '/loops', label: 'Loop Definitions' }, paper: 'section 4.2, Fig. 6', sixGraphs: true,
    status: 'partial', statusNote: 'Hand-authored; nothing searches or compiles workflows from a goal.', diagram: 'workflow',
  },
  {
    id: 'agent-capability-graph', term: 'Agent Capability Graph', category: 'graphs', aka: ['capabilities', 'skills', 'tools', 'reliability'],
    formula: 'agent → skill · tool · connector · model · permission',
    definition: 'Agents linked to the skills, tools, resources and permissions they hold, with how reliable each is, so work can be routed to who can do it.',
    notToBeConfusedWith: { term: 'Agent Team Graph', why: 'Capability is what an agent can do; the team graph is who works with or for whom.' },
    hub: { href: '/agents?view=graph', label: 'Agents · Coordination Graph' }, paper: 'section 4.3, Fig. 7; section 6.2', sixGraphs: true,
    status: 'partial', statusNote: 'Drawn from real bindings; dispatch does not yet query it to assign work.', diagram: 'capability',
  },
  {
    id: 'agent-team-graph', term: 'Agent Team Graph', category: 'graphs', aka: ['team', 'delegation', 'supervision', 'handoff'],
    formula: 'supervise · delegate · verify · report',
    definition: 'Who assigns, delegates to, supervises and verifies whom. In the hub: /work claims and handoffs between agents, and judges verifying a worker.',
    notToBeConfusedWith: { term: 'Communication Graph', why: 'The team graph is roles and responsibility; the communication graph is who actually messages whom.' },
    hub: { href: '/agents?view=graph', label: 'Agents · handoffs' }, paper: 'section 4.3, Fig. 7', sixGraphs: true,
    status: 'partial', statusNote: 'Handoffs and claims are recorded; there is no orchestrator agent.', diagram: 'team',
  },
  {
    id: 'communication-graph', term: 'Communication Graph', category: 'graphs', aka: ['message routing', 'topology', 'who talks to whom'],
    formula: 'dynamic edges: who talks to whom, humans included',
    definition: 'The live edges along which agents, and people, exchange messages, which can be routed, pruned or grown as the work goes.',
    notToBeConfusedWith: { term: 'Loop topology', why: 'A loop\'s drawn nodes and edges (GET /graphs/<name>) are one controller\'s steps, not agents talking.' },
    hub: { href: '/agents?view=graph', label: 'Agents' }, paper: 'section 4.3.3', sixGraphs: true,
    status: 'not built', statusNote: 'Agents do not message each other; the only channels are board handoffs and a person\'s steer notes.', diagram: 'communication',
  },
  {
    id: 'state-evolution-graph', term: 'State Evolution Graph', category: 'graphs', aka: ['runtime state', 'checkpoints', 'governed update'],
    formula: 'state → fault → frontier → resume',
    definition: 'How the system\'s state moves over time: recorded through a governed update gate, a fault localised, a recovery boundary drawn and work resumed from it.',
    notToBeConfusedWith: { term: 'Knowledge Graph', why: 'State evolution is the run\'s own progress; the knowledge graph is claims about the world.' },
    hub: { href: '/runs', label: 'Runs' }, paper: 'section 4.4, Fig. 8; section 6', sixGraphs: true,
    status: 'partial', statusNote: 'Per run it is real; there is no system-wide state ledger across runs and agents.', diagram: 'state-evolution',
  },
  {
    id: 'knowledge-graph', term: 'Knowledge Graph & Layer ❼ Ontology', category: 'graphs', aka: ['fact graph', 'facts', 'ontology', 'bi-temporal', 'provenance', 'blast radius'],
    formula: 'subject —predicate→ object, valid then, known then',
    definition: 'Entities linked by sourced, graded facts, each held for a valid time and known from a recorded time, with its evidence; the ontology (the paper\'s Fig. 4 panel ❼, Ontology Engineering) is the schema of kinds and predicates every runtime fact must fit. Used for context, blast radius and contradictions.',
    notToBeConfusedWith: { term: 'Graph Engineering', why: 'By the paper\'s own rule (section 9) a fact store used only for retrieval is not Graph Engineering; it counts only where it drives coordination.' },
    hub: { href: '/facts', label: 'Facts · Living Graph' }, paper: 'section 5 (Ontology), 6.2', sixGraphs: false,
    status: 'built', statusNote: 'Bi-temporal, append-only, ontology-checked on write; the living graph draws up to 250 nodes.', diagram: 'knowledge-graph',
  },
  // --- Agents & Boxes ------------------------------------------------------------------------------------------------
  {
    id: 'coordination-graph', term: 'Coordination Graph', category: 'agents', aka: ['agent graph', 'handoffs', 'bound connectors'],
    formula: 'agents → capabilities → runtime',
    definition: 'The hub\'s drawing of agents, the skills, tools and bound connectors they hold, the models and boxes they run on, and the handoffs between them; with a live timeline of claims, runs and box launches beside it.',
    notToBeConfusedWith: { term: 'Knowledge Graph', why: 'Its nodes are agents and capabilities, not facts about the world.' },
    hub: { href: '/agents?view=graph', label: 'Agents · Coordination' }, paper: 'section 4.3, Fig. 7', sixGraphs: false,
    status: 'partial', statusNote: 'A faithful picture of real config and events; nothing routes from it yet.', diagram: 'coordination',
  },
  {
    id: 'harness', term: 'Harness', category: 'agents', aka: ['acpx', 'meta-harness', 'tools', 'memory', 'skills', 'sandbox'],
    formula: 'Harness = tools + memory + skills + sandbox + permissions',
    definition: 'Everything around the model that lets it act: its tools, memory, skills, execution environment and permissions. acpx runs a real coding agent (Claude Code, Codex) as a harness worker; a meta-harness tunes the harness itself.',
    notToBeConfusedWith: { term: 'Loop', why: 'The harness is what an agent can reach; the loop is how it keeps going. You need both: Agent = Loop(LLM + Harness).' },
    hub: { href: '/harness', label: 'Harness' }, paper: 'section 3.3 (Harness Engineering)', sixGraphs: false,
    status: 'partial', statusNote: 'Policy gate, vault and acpx workers are real; no harness self-optimisation.', diagram: 'harness',
  },
  {
    id: 'agent-box', term: 'Agent-Box', category: 'agents', aka: ['box', 'kubernetes job', 'sandbox', 'terminal'],
    formula: 'K8s Job + default-deny NetworkPolicy + live terminal',
    definition: 'An isolated runtime for one agent: a hardened Kubernetes Job (non-root, read-only root, every capability dropped, no token) behind a default-deny NetworkPolicy, kept alive by an argv command so a person can watch its log and run allowlisted commands in it.',
    notToBeConfusedWith: { term: 'Harness', why: 'The box is where the harness runs; the harness is what runs there.' },
    hub: { href: '/agents', label: 'Agents · Box' }, paper: 'section 3.3.4 (Runtime Orchestration)', sixGraphs: false,
    status: 'built', statusNote: 'Live only with serve --allow-live-boxes; a dry run builds the manifests and applies nothing.', diagram: 'agent-box',
  },
  {
    id: 'box-template', term: 'Box Template', category: 'agents', aka: ['loop.box_templates', 'image', 'resources', 'egress policy'],
    formula: 'digest-pinned image + argv + limits + egress',
    definition: 'A reusable recipe for an Agent-Box: an image pinned by @sha256, a keep-alive command as an argv list (never a shell string), CPU, memory, disk and time limits, and an egress policy, kept in loop.box_templates.',
    notToBeConfusedWith: { term: 'Agent-Box', why: 'The template is the recipe; each launch from it is a separate box with its own Job.' },
    hub: { href: '/agents', label: 'Agents · Box Builder' }, paper: null, sixGraphs: false,
    status: 'built', statusNote: 'Spec 0050: admin-only, CSRF-checked; facts_reader reads, never writes.', diagram: 'box-template',
  },
  // --- Connect & Security --------------------------------------------------------------------------------------------
  {
    id: 'connector-vault', term: 'Connector & Secret Vault', category: 'connect', aka: ['connector', 'vault', 'secret', 'write-only'],
    formula: 'key in, never out: write-only custody',
    definition: 'A connector is a saved system an agent may reach (GitHub, Obsidian, Grafana, Kubernetes...) and bind to; its key goes into the vault, which takes a secret and never gives it back to a page, an answer or a log, only to the action that needs it.',
    notToBeConfusedWith: { term: 'Skill source', why: 'A skill source is where skills come from (a git marketplace); a connector is a system an agent acts on.' },
    hub: { href: '/connect/guardrails', label: 'Connect · Guardrails & Vault' }, paper: 'section 6.5 (privacy and scoped permissions)', sixGraphs: false,
    status: 'built', statusNote: 'Write-only vault; GitHub and Obsidian read actions use its key.', diagram: 'connector-vault',
  },
  {
    id: 'policy-gate', term: 'Policy Gate', category: 'connect', aka: ['deny-all', 'budget', 'allowlist'],
    formula: 'deny by default, allow by name, cap by budget',
    definition: 'The check before a model call or action: everything is refused unless a policy names it, delegation can only narrow, and spend is capped.',
    notToBeConfusedWith: { term: 'Approval Gate', why: 'The policy gate is automatic and always on; an approval gate waits for a person.' },
    hub: { href: '/connect/guardrails', label: 'Connect · Guardrails' }, paper: 'section 3.3.4', sixGraphs: false,
    status: 'built', statusNote: 'Deny-all with budgets, enforced for models and connectors.', diagram: 'policy-gate',
  },
]

/** The entries of one category (or all) whose term, alias, formula or definition holds the query, case-folded, the
 *  terms that start with it first. */
export function filterDictionary(entries: readonly DictionaryEntry[], category: DictionaryCategory | 'all', query: string): DictionaryEntry[] {
  const q = query.trim().toLowerCase()
  const inCat = entries.filter((e) => category === 'all' || e.category === category)
  if (!q) return inCat
  const hay = (e: DictionaryEntry) => [e.term, ...e.aka, e.formula, e.definition, e.notToBeConfusedWith.term].join(' ').toLowerCase()
  const hits = inCat.filter((e) => hay(e).includes(q))
  return [...hits.filter((e) => e.term.toLowerCase().startsWith(q)), ...hits.filter((e) => !e.term.toLowerCase().startsWith(q))]
}

export const dictionaryCount = (category: DictionaryCategory | 'all') => (category === 'all' ? DICTIONARY.length : DICTIONARY.filter((e) => e.category === category).length)
