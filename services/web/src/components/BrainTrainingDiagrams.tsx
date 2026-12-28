import { useId, useState } from 'react'
import type { DiagramId, Lesson } from '@/lib/brain-training-curriculum'

const routes: Record<DiagramId, string[]> = {
  halves: ['M146 65H330', 'M146 180H330'],
  pipeline: ['M146 35H170','M306 35H330','M400 57V89','M334 115H310','M174 115H150','M80 137V169','M146 195H170','M306 195H330'],
  diamond: ['M80 88V35H170','M80 132V185H170','M306 35L331 59','M306 185L365 91','M400 87V149'],
  stop: ['M80 88V65H170','M210 87V139','M270 143V91','M306 165H400V136'],
  swarm: ['M146 45H190V84','M146 175H190V136','M290 88V45H330','M400 67V149'],
}

export function BrainTrainingDiagrams({ lesson, solved }: { lesson: Lesson; solved: boolean }) {
  const [selected, select] = useState(0)
  const arrow = useId()
  const kind = lesson.diagramId
  const solutionEdge: Record<DiagramId, number | null> = { halves: 0, pipeline: 6, diamond: null, stop: 3, swarm: 3 }
  return <figure>
    <svg viewBox="0 0 480 230" aria-label={lesson.title} role="group">
      <defs><marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto">
        <path d="M0 0L8 4L0 8Z" fill="var(--text)" />
      </marker></defs>
      {routes[kind].map((d,i) => <path key={d} d={d}
        stroke={solved && i === solutionEdge[kind] ? 'var(--live)' : 'var(--text)'}
        strokeWidth={solved && i === solutionEdge[kind] ? 4 : 2} fill="none" markerEnd={`url(#${arrow})`} />)}
      {kind === 'halves' && <>
        <text x="240" y="53">{solved ? 'owned by' : 'typed link ?'}</text>
        <text x="240" y="168">binary required</text>
        <path d="M16 119H464" stroke="var(--border)" />
      </>}
      {kind === 'diamond' && !solved && <path d="M240 57V159" stroke="var(--accent)" strokeWidth="2" strokeDasharray="5 4" markerEnd={`url(#${arrow})`} />}
      {kind === 'stop' && <>
        <rect x="155" y="14" width="170" height="200" rx="14" stroke="var(--accent)" strokeDasharray="5 4" fill="none"/>
        <text x="240" y="120">≤3</text><text x="400" y="194">stop</text>
      </>}
      {kind === 'swarm' && <text x="392" y="117" style={{ textAnchor: "end" }}>irreversible</text>}
      {lesson.nodes.map(([label,x,y],i) => <g key={label} role="button" tabIndex={0} aria-pressed={selected === i}
        onClick={() => select(i)} onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); select(i) }
        }}>
        <rect x={x-66} y={y-22} width="132" height="44" rx="8" fill="var(--bg)"
          stroke={selected === i ? 'var(--accent)' : 'var(--muted)'} strokeWidth={selected === i ? 3 : 1}/>
        <text x={x} y={y+5}>{label}</text>
      </g>)}
    </svg>
    <figcaption aria-live="polite"><strong>{lesson.nodes[selected][0]} · </strong>{lesson.nodes[selected][3]}</figcaption>
  </figure>
}
