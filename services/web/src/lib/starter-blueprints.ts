// Spec 0053: the three starter agents /agents shows as blueprints while loop-engine's workbench has no agent: the same
// planner, reviewer and builder that loop-engine's explicit `seed-starter` command writes as draft rows
// (services/loop-engine/src/loop_engine/starter_seed.py, written out again here: the web app never reads loop-engine's
// files, AGENTS.md rule 9; scripts/test_spec0053_copies.py holds the two to the same ids, skills and tools). A
// blueprint is a picture and a link, never a row: the page writes nothing. Data only, no call.
/** The roles a pictogram draws (components/RolePictogram.tsx). */
export type AgentRole = 'planner' | 'reviewer' | 'builder' | 'agent'

export interface StarterBlueprint {
  id: 'planner' | 'reviewer' | 'builder'
  name: string; handle: string; role: AgentRole
  summary: string; skills: string[]; tools: string[]; rule: string
  /** The starter loop graphs whose runners name it. */
  graphs: string[]
}

export const STARTER_STATUS = 'Starter blueprint · not yet activated'
export const SEED_COMMAND = 'loop-engine seed-starter'

export const STARTER_BLUEPRINTS: readonly StarterBlueprint[] = [
  { id: 'planner', name: 'Planner', handle: '@planner', role: 'planner',
    summary: 'Breaks a goal into a plan of small, dependent tasks.',
    skills: ['plan-decompose', 'task-dag'], tools: ['hub-mcp:read'], rule: 'Writes the plan as tasks on /work; never changes code.',
    graphs: ['plan-decompose-loop', 'task-dag-execute'] },
  { id: 'reviewer', name: 'Reviewer', handle: '@reviewer', role: 'reviewer',
    summary: 'Judges a change against its acceptance criteria: PASS, FAIL, BLOCKED or ESCALATE.',
    skills: ['code-review'], tools: ['hub-mcp:read'], rule: 'Never reviews a change it made.',
    graphs: ['pr-review-loop'] },
  { id: 'builder', name: 'Builder', handle: '@builder', role: 'builder',
    summary: 'Makes the change a task asks for, in its own worktree, and says what it changed.',
    skills: ['build', 'test'], tools: ['hub-mcp:read', 'git'], rule: 'Works on a branch; never pushes to main.',
    graphs: ['pr-review-loop', 'bugfix-reproduce-loop'] },
]
