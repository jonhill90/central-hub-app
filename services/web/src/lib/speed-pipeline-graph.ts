// SPEC-0132: the delivery pipeline as sixteen steps and seventeen hand-offs, written by hand. `observed`: this
// repository holds tooling or a written rule for it (`evidence`). `missing`: none found here. `unmeasured`: it happens
// outside what this repository shows. `slow`: only for something with a measurement behind it. No step has a live timing
// feed, so a time is a configured limit or not measured. Severity and fix are assessments.

export type PipelineStatus = 'observed' | 'slow' | 'missing' | 'unmeasured'
export type PipelineSeverity = 'P0' | 'P1' | 'P2'
export type Provenance = 'measured live' | 'configured limit' | 'not measured'

export interface PipelineTime { value: string | null; provenance: Provenance }

export interface PipelineItem {
  id: string
  label: string
  owner: string
  status: PipelineStatus
  severity: PipelineSeverity
  time: PipelineTime
  fix: string
  evidence: string
}
export type PipelineNode = PipelineItem & { row: number; column: -1 | 0 | 1 }
export type PipelineEdge = PipelineItem & { from: string; to: string }

const UNTIMED: PipelineTime = { value: null, provenance: 'not measured' }
const OUTSIDE = 'Not visible from this repository.'

function node(id: string, row: number, column: -1 | 0 | 1, label: string, owner: string, status: PipelineStatus,
  severity: PipelineSeverity, fix: string, evidence: string, time: PipelineTime = UNTIMED): PipelineNode {
  return { id, row, column, label, owner, status, severity, fix, evidence, time }
}

export const PIPELINE_NODES: readonly PipelineNode[] = [
  node('N01', 0, 0, 'Operator Prompt', 'Operator, chat', 'observed', 'P2', 'Capture the acceptance check with the prompt.', 'services/web/src/app/chat'),
  node('N02', 1, 0, 'Triage and Brief', 'hub-mcp intake_submit', 'observed', 'P2', 'Make every brief name its done-when check and the files it may touch.', 'services/mcp/src/hub_mcp/server.py'),
  node('N03', 2, 0, 'Isolated Worktree', 'dev-lane.sh worktree', 'observed', 'P2', 'Create the worktree when a task is claimed.', 'scripts/dev_lane.py'),
  node('N04', 3, 0, 'Agent Coding', 'Harness worker', 'observed', 'P1', 'Record start and finish per coding job so this step can be timed.', 'services/loop-engine/src/loop_engine/harness_dispatch.py', { value: '120 s job lease, renewed by worker heartbeat', provenance: 'configured limit' }),
  node('N05', 4, -1, 'Local Sandbox HMR Preview', 'dev-lane.sh up, next dev', 'observed', 'P2', 'Give each worktree its own preview port so lanes preview side by side.', 'scripts/dev_lane.py'),
  node('N06', 4, 1, 'Local Tests', 'vitest, pytest', 'observed', 'P1', 'Run only affected tests before the push (npm run test:affected).', 'services/web/package.json'),
  node('N07', 5, 0, 'Git Push and App PR', 'git, gh', 'observed', 'P2', 'Open the PR from one script that fills Author-Lane.', 'AGENTS.md rule 1'),
  node('N08', 6, -1, 'App CI Shards', 'GitHub Actions app job', 'observed', 'P1', 'Split the web test job into shards, as loop-engine already does.', '.github/workflows/ci.yml'),
  node('N09', 6, 1, 'Cross-Family Verifier', 'Reviewer from another model family', 'missing', 'P0', 'Add a required check that records a verifier verdict from a different model family.', 'AGENTS.md rule 2 asks for independent verification; no ci.yml job runs it.'),
  node('N10', 7, 0, 'Squash Merge App', 'gh pr merge --squash', 'observed', 'P1', 'Merge from a queue once CI and the verdict are both green.', 'AGENTS.md rule 2'),
  node('N11', 8, 0, 'Prod Pin Bump PR', 'Platform repository', 'unmeasured', 'P1', 'Open the pin bump automatically when the app merge lands.', OUTSIDE),
  node('N12', 9, 0, 'Infra CI and Review', 'Platform repository', 'unmeasured', 'P1', 'Time the job and review a pin-only change by rule.', OUTSIDE),
  node('N13', 10, 0, 'GitOps Sync', 'GitOps controller', 'unmeasured', 'P2', 'Record merge time and sync time for each revision.', OUTSIDE),
  node('N14', 11, 0, 'Pod Build and Rollout', 'Cluster', 'unmeasured', 'P1', 'Record rollout start and ready time for each revision.', OUTSIDE),
  node('N15', 12, 0, 'Live Browser Click and Screenshot Proof', 'Verifier', 'missing', 'P0', 'Run the browser harness against the deployed site after rollout and attach the screenshot.', 'scripts/realdata_visual_harness.py runs locally; no job here runs it after a rollout.'),
  node('N16', 13, 0, 'Honest Status Update', 'hub-mcp work_update', 'observed', 'P1', 'Let a task reach Done only with a proof receipt attached.', 'services/mcp/src/hub_mcp/server.py'),
]

function edge(id: string, from: string, to: string, label: string, owner: string, status: PipelineStatus,
  severity: PipelineSeverity, fix: string, evidence: string): PipelineEdge {
  return { id, from, to, label, owner, status, severity, fix, evidence, time: UNTIMED }
}

export const PIPELINE_EDGES: readonly PipelineEdge[] = [
  edge('E01', 'N01', 'N02', 'Prompt to triage', 'Operator, chat', 'observed', 'P2', 'File the intake record from the chat message.', 'services/mcp/src/hub_mcp/server.py'),
  edge('E02', 'N02', 'N03', 'Brief to worktree', 'Coordinator', 'missing', 'P1', 'Start a worktree from the claimed task without a hand step.', 'No trigger found from a task claim to a worktree.'),
  edge('E03', 'N03', 'N04', 'Worktree to agent', 'Harness dispatch', 'observed', 'P2', 'Pass the worktree path with the job.', 'services/loop-engine/src/loop_engine/harness_dispatch.py'),
  edge('E04', 'N04', 'N05', 'Code to preview', 'Agent', 'observed', 'P2', 'Start the preview with the lane.', 'scripts/dev_lane.py'),
  edge('E05', 'N04', 'N06', 'Code to tests', 'Agent', 'observed', 'P2', 'Run affected tests on save.', 'services/web/package.json'),
  edge('E06', 'N05', 'N07', 'Preview to push', 'Agent', 'unmeasured', 'P2', 'Record that the preview was looked at, or drop it as a gate.', 'Nothing records a preview check.'),
  edge('E07', 'N06', 'N07', 'Tests to push', 'Agent', 'observed', 'P1', 'Refuse a push whose affected tests fail.', 'docs/runbooks/build-and-test-web.md'),
  edge('E08', 'N07', 'N08', 'PR to CI', 'GitHub Actions', 'observed', 'P2', 'Cancel superseded runs on a new push.', '.github/workflows/ci.yml'),
  edge('E09', 'N07', 'N09', 'PR to verifier', 'Coordinator', 'missing', 'P0', 'Dispatch the verifier when the PR opens, in parallel with CI.', 'No trigger found from a PR to a verifier.'),
  edge('E10', 'N08', 'N10', 'Green CI to merge', 'Coordinator', 'observed', 'P1', 'Merge when the last required check turns green.', 'AGENTS.md rule 2'),
  edge('E11', 'N09', 'N10', 'Verdict to merge', 'Coordinator', 'missing', 'P0', 'Make the verdict a required check so a merge cannot skip it.', 'No required verdict check in ci.yml.'),
  edge('E12', 'N10', 'N11', 'Merge to pin bump', 'Platform repository', 'unmeasured', 'P1', 'Trigger the bump from the merge event.', OUTSIDE),
  edge('E13', 'N11', 'N12', 'Pin PR to infra CI', 'Platform repository', 'unmeasured', 'P2', 'Record the queue wait.', OUTSIDE),
  edge('E14', 'N12', 'N13', 'Infra merge to sync', 'GitOps controller', 'unmeasured', 'P2', 'Notify the controller instead of waiting for its poll.', OUTSIDE),
  edge('E15', 'N13', 'N14', 'Sync to rollout', 'Cluster', 'unmeasured', 'P2', 'Reuse cached image layers.', OUTSIDE),
  edge('E16', 'N14', 'N15', 'Ready pod to browser proof', 'Verifier', 'missing', 'P0', 'Start the browser check from the rollout ready signal.', 'No trigger found from a rollout to a browser check.'),
  edge('E17', 'N15', 'N16', 'Proof to status', 'Verifier', 'missing', 'P1', 'Attach the screenshot receipt to the task automatically.', 'No path found from a screenshot to a task.'),
]

export type PipelineFilter = 'all' | 'p0' | 'missing' | 'observed'
export const PIPELINE_FILTERS: readonly { id: PipelineFilter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'p0', label: 'P0 Bottlenecks' },
  { id: 'missing', label: 'Missing Automation' },
  { id: 'observed', label: 'Observed' },
]

export function matchesFilter(item: PipelineItem, filter: PipelineFilter): boolean {
  if (filter === 'p0') return item.severity === 'P0'
  if (filter === 'missing') return item.status === 'missing'
  if (filter === 'observed') return item.status === 'observed'
  return true
}

/** Node ids in dependency order, or null when the edges hold a cycle or name an unknown node. */
export function topologicalOrder(nodes: readonly { id: string }[], edges: readonly { from: string; to: string }[]): string[] | null {
  const waiting = new Map(nodes.map((n) => [n.id, 0]))
  for (const e of edges) {
    if (!waiting.has(e.from) || !waiting.has(e.to)) return null
    waiting.set(e.to, waiting.get(e.to)! + 1)
  }
  const ready = [...waiting].filter(([, n]) => n === 0).map(([id]) => id)
  const order: string[] = []
  while (ready.length) {
    const id = ready.shift()!
    order.push(id)
    for (const e of edges) {
      if (e.from !== id) continue
      const left = waiting.get(e.to)! - 1
      waiting.set(e.to, left)
      if (left === 0) ready.push(e.to)
    }
  }
  return order.length === nodes.length ? order : null
}

/** The longest chain of steps. With no timings it is a count of steps, never a duration. */
export function longestChain(nodes: readonly { id: string }[] = PIPELINE_NODES, edges: readonly { from: string; to: string }[] = PIPELINE_EDGES): string[] {
  const best = new Map<string, string[]>()
  for (const id of topologicalOrder(nodes, edges) ?? []) {
    const into = edges.filter((e) => e.to === id).map((e) => best.get(e.from) ?? [])
    const longest = into.reduce<string[]>((a, b) => (b.length > a.length ? b : a), [])
    best.set(id, [...longest, id])
  }
  return [...best.values()].reduce<string[]>((a, b) => (b.length > a.length ? b : a), [])
}

/** Every step on some longest chain: parallel branches of equal length are all critical, not just the first. */
export function criticalSteps(nodes: readonly { id: string }[] = PIPELINE_NODES, edges: readonly { from: string; to: string }[] = PIPELINE_EDGES): string[] {
  const length = longestChain(nodes, edges).length
  const reversed = edges.map((e) => ({ from: e.to, to: e.from }))
  const depth = (es: readonly { from: string; to: string }[]) => {
    const d = new Map<string, number>()
    for (const id of topologicalOrder(nodes, es) ?? []) d.set(id, 1 + Math.max(0, ...es.filter((e) => e.to === id).map((e) => d.get(e.from) ?? 0)))
    return d
  }
  const down = depth(edges)
  const up = depth(reversed)
  return nodes.map((n) => n.id).filter((id) => down.get(id)! + up.get(id)! - 1 === length)
}
