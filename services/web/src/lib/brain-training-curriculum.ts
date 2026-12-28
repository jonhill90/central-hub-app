export type DiagramId = 'halves' | 'pipeline' | 'diamond' | 'stop' | 'swarm'
export type NodeSpec = [label: string, x: number, y: number, note: string]
export interface Decision {
  prompt: string
  choices: [string, string, string]
  correct: number
  why: string
}
export interface Lesson {
  id: string
  title: string
  tagline: string
  estimatedMinutes: number
  diagramId: DiagramId
  nodes: NodeSpec[]
  makeIt: Decision
  takeIt: [Decision, Decision]
  reviewCards: { id: string; prompt: string; answer: string; anchorDiagramNote: string }[]
}

function decision(prompt: string, choices: Decision['choices'], correct: number, why: string): Decision {
  return { prompt, choices, correct, why }
}
function recall(id: string, prompt: string, answer: string, anchorDiagramNote: string) {
  return { id, prompt, answer, anchorDiagramNote }
}

export const modules: Lesson[] = [
  {
    id: 'graph-types', diagramId: 'halves', estimatedMinutes: 3,
    title: 'Two Halves of Graph Engineering',
    tagline: 'Separate what is true from what must run first.',
    nodes: [
      ['Service', 80, 65, 'Schema first. A Service has a stable ID and a typed owner link.'],
      ['Team', 400, 65, 'A Knowledge Graph stores typed memory. Cite the service register and revision behind each ownership claim.'],
      ['Compile', 80, 180, 'A Task Graph is a directed acyclic graph (DAG). Declare inputs and outputs for deterministic routing.'],
      ['Test', 400, 180, 'Tests consume the compiled artifact. A word cloud with arrows cannot enforce that dependency.'],
    ],
    makeIt: decision('Wire the upper edge. Which label belongs there?', ['runs before', 'owned by', 'retries'], 1, 'Ownership links a Service to a Team. Execution order belongs on the lower path.'),
    takeIt: [
      decision('Two teams claim the same service. What do you retain?', ['Both claims and sources', 'The shorter name', 'Only the newest import'], 0, 'Source revisions let a reviewer resolve the conflict without losing evidence.'),
      decision('A test needs a binary. What makes the dependency real?', ['Same author', 'Adjacent tasks', 'A named build output'], 2, 'The test must wait for that specific artifact.'),
    ],
    reviewCards: [
      recall('types-memory', 'What makes ownership auditable?', 'Typed endpoints, an allowed relation and a source revision.', 'Trace the upper link.'),
      recall('types-order', 'What does a task edge promise?', 'The upstream result satisfies a downstream prerequisite.', 'Follow the binary.'),
    ],
  },
  {
    id: 'kg-pipeline', diagramId: 'pipeline', estimatedMinutes: 5,
    title: 'The 9-Stage Knowledge Graph Pipeline',
    tagline: 'Trace a release note from source to a cited answer.',
    nodes: [
      ['1 Scope',80,35,'Choose a question. Which release affected billing?'],
      ['2 Represent',240,35,'Representation assigns identifiers and a format for source spans and triples.'],
      ['3 Ontology',400,35,'Define Service, Release and affects. Skip this and incompatible predicates fragment retrieval.'],
      ['4 NER',400,115,'Named entity recognition locates mentions of billing and the release ID.'],
      ['5 Relations',240,115,'Relation extraction proposes Release affects Service with a supporting span.'],
      ['6 Events',80,115,'Event extraction binds deployment time, release and target into one occurrence.'],
      ['7 Gate ≥90%',80,195,'Example quality gate. Require at least 90% precision on audited claims before fusion.'],
      ['8 Fusion',240,195,'Knowledge fusion reconciles aliases by stable ID. Skipping it splits evidence across duplicates.'],
      ['9 GraphRAG',400,195,'Serve a retrieved neighborhood with citations so the answer can be checked.'],
    ],
    makeIt: decision('Stage 7 accepts 94 of 100 audited claims as correct. Route the batch next.', ['Serve directly','Repeat scope','Fuse identities'], 2, '94% clears this precision gate. Resolve aliases before serving.'),
    takeIt: [
      decision('Extractors disagree on what affects can connect. Repair which stage?', ['Ontology','Events','Serving'], 0, 'The ontology sets allowed source and target types before extraction.'),
      decision('Billing and Billing API share a registry ID. What survives fusion?', ['Two disconnected services','One service with both sources','Only the shorter alias'], 1, 'A canonical ID joins evidence while preserving source spans.'),
    ],
    reviewCards: [
      recall('kg-schema','Why define stage 3 before NER?', 'The schema determines which mentions and links matter.', 'Turn the top corner.'),
      recall('kg-fuse','Why can a precise graph still miss evidence?', 'Unresolved aliases divide a neighborhood across identities.', 'Look between quality and serving.'),
    ],
  },
  {
    id: 'task-diamond', diagramId: 'diamond', estimatedMinutes: 4,
    title: 'Task Graphs, Fake Edges & The Diamond Pattern',
    tagline: 'Remove invented waits while keeping a single merge owner.',
    nodes: [
      ['Plan',80,110,'Freeze a shared revision and assign disjoint outputs.'],
      ['Audit',240,35,'Worker A checks the schema against the revision.'],
      ['Profile',240,185,'Worker B measures latency on the same revision. Neither consumes the other report.'],
      ['Verify',400,65,'An independent verifier uses fresh context, both reports and the original acceptance criteria.'],
      ['Merge',400,175,'One owner integrates only the verified revision.'],
    ],
    makeIt: decision('Cut the unnecessary wait in the dashed route.', ['Plan → Audit','Audit → Profile','Verify → Merge'], 1, 'Both workers read the plan independently. Removing their cross-link enables parallel work.'),
    takeIt: [
      decision('Profiling now needs a fixture produced by Audit. What changes?', ['Drop verification','Run both immediately','Restore the dependency'], 2, 'The fixture creates a real input requirement.'),
      decision('Both reports are ready. Who checks them?', ['A fresh verifier','The faster worker','The author alone'], 0, 'Fresh context reduces reliance on the assumptions that produced the reports.'),
    ],
    reviewCards: [
      recall('task-cut','How do you detect a fake edge?', 'Remove it mentally. If all inputs and safety preconditions remain satisfied, cut it.', 'Inspect the two workers.'),
      recall('task-join','Where do parallel reports meet?', 'At independent verification before one owner merges.', 'Trace both paths to the right.'),
    ],
  },
  {
    id: 'bounded-loops', diagramId: 'stop', estimatedMinutes: 4,
    title: 'The Stop Rule & Bounded Loops',
    tagline: 'Keep retries inside one task and cap the cost of failure.',
    nodes: [
      ['Input',80,110,'The DeepMind × MIT study (v1, 180 configurations) found +80.9% with centralized parallel financial reasoning and 39–70% losses on sequential reasoning.'],
      ['Run',240,65,'The outer DAG stays acyclic. A bounded loop owns its internal retry counter.'],
      ['Check',240,165,'Stop on success or after three attempts. Return unresolved evidence on exhaustion.'],
      ['Report',400,110,'Error amplification measured 17.2× independently versus 4.4× centrally. Use a single merge coordinator to check results. These are benchmark results, not guarantees.'],
    ],
    makeIt: decision('The third check fails with a three-attempt cap. Route the result.', ['Report unresolved','Retry again','Mark success'], 0, 'The cap is a stop condition. Preserve the failure evidence.'),
    takeIt: [
      decision('Each proof step consumes the last conclusion. Choose a starting design.', ['Independent copies','One sequential worker','Parallel merges'], 1, 'Coordination adds cost when each step must wait for the previous result.'),
      decision('Four independent ledger slices need reconciliation. Choose a trial.', ['Unchecked fan-out','Shared concurrent edits','Parallel reads, one coordinator'], 2, 'Independent inputs permit parallelism. Central reconciliation can catch propagated errors.'),
    ],
    reviewCards: [
      recall('stop-bound','How does a DAG contain retries?', 'Encapsulate them in one node with a success test and a hard cap.', 'Trace the inner return arrow.'),
      recall('stop-errors','What happened to error amplification under central coordination?', 'It fell from 17.2× to 4.4× in the original study.', 'Inspect the report.'),
    ],
  },
  {
    id: 'human-gates', diagramId: 'swarm', estimatedMinutes: 4,
    title: 'Ontology-Bounded Swarms & Human Gates',
    tagline: 'Constrain writes and reserve human approval for irreversible actions.',
    nodes: [
      ['Objects',80,45,'Typed objects identify the exact file and revision. Cap worker creation with a spawn limit.'],
      ['Links',80,175,'Allowed links route each result to an explicit recipient to prevent drift.'],
      ['Actions',240,110,'Allow only declared operations on each type. Cap rounds even when checks fail.'],
      ['Lock',400,45,'Enforce one writer per file with an exclusive lock and recheck the revision before writing.'],
      ['Human gate',400,175,'Pause only at irreversible edges such as granting authorization, committing spend or destructive deletion.'],
    ],
    makeIt: decision('Route a proposed permanent deletion after acquiring the lock.', ['Apply immediately','Spawn another writer','Request human approval'], 2, 'A lock prevents collisions. Only approval authorizes this irreversible action.'),
    takeIt: [
      decision('Two agents target the same file. Which policy prevents lost edits?', ['One writer and revision checks','Last write wins','More rounds'], 0, 'Serialize changes and reject stale revisions.'),
      decision('A read-only audit proposes a purchase. Where should it pause?', ['Before reading','Before committing spend','After payment'], 1, 'The commitment changes external state. Reviewing the draft can stay automatic.'),
    ],
    reviewCards: [
      recall('gate-limits','Name the four hard guardrails.', 'Maximum rounds, one writer per file, explicit routing and a spawn cap.', 'Read from objects to lock.'),
      recall('gate-control','Why separate locks from human gates?', 'Locks control concurrent access. Approval controls irreversible authority.', 'Compare the two right-hand nodes.'),
    ],
  },
]

export function matchesTopic(lesson: Lesson, topic: string) {
  const text = [lesson.id, lesson.title, lesson.tagline, ...lesson.nodes.flat()].join(' ').toLowerCase()
  return topic.trim().toLowerCase().split(/[\s-]+/).every(word => text.includes(word))
}
