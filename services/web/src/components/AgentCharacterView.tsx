'use client'

import type { ReactNode } from 'react'
import { Fingerprint } from 'lucide-react'
import type { Section } from '@/lib/sheet'
import type { AgentCharacter } from '@/lib/agent-character'
import type { AgentTabView } from '@/lib/page-views'
import { RolePictogram, roleOf } from './RolePictogram'
import { AgentProfileGallery } from './agent-profiles/AgentProfileGallery'

/** The sheet's ten sections and its notes, as the page showed them before spec 0030. */
export function RawSheet({ sections, notes }: { sections: Section[]; notes: string }) {
  return (
    <>
      {sections.map((s) => (
        <section key={s.title}>
          <h2>{s.title}</h2>
          <dl>
            {s.fields.map((f) => (
              <div key={f.label} style={{ display: 'contents' }}>
                <dt>{f.label}</dt>
                <dd>{f.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      {notes && (
        <section>
          <h2>Notes</h2>
          <pre style={{ whiteSpace: 'pre-wrap', font: 'inherit' }}>{notes}</pre>
        </section>
      )}
    </>
  )
}

/** The capability tags: the skills and tools the sheet names (at most 8), else the sections it defines. */
export function capabilityTags(c: AgentCharacter): string[] {
  const named = c.sections
    .filter((s) => s.key === 'skills' || s.key === 'tools')
    .flatMap((s) =>
      s.fields
        .filter((f) => f.value && f.value !== 'unknown' && f.value !== 'none listed')
        .flatMap((f) => f.value.split(/[,;]\s*/)),
    )
    .map((x) => x.trim())
    .filter((x) => x && x.length <= 40)
  const tags = [...new Set(named)].slice(0, 8)
  return tags.length ? tags : c.sections.filter((s) => s.present).map((s) => s.title)
}

/** Spec 0053: the agent's identity header, preserved for compatibility. */
export function AgentIdentity({ c }: { c: AgentCharacter }) {
  const role = roleOf(c.id, c.name)
  const tags = capabilityTags(c)
  return (
    <section className="card agent-hero agent-id" aria-labelledby="agent-id-name">
      <RolePictogram role={role} size={76} />
      <div className="hero-main">
        <div className="agent-id-top">
          <h1 id="agent-id-name">{c.name}</h1>
          <span className="pill agent-role">{role === 'agent' ? 'agent' : role}</span>
          <span className="pill parked" title="This page reads the agent's sheet; a live workbench agent is kept on /agents">
            sheet · meant to be
          </span>
        </div>
        <p>{c.purpose}</p>
        {tags.length > 0 && (
          <ul className="cap-chips" aria-label="Capabilities">
            {tags.map((t) => (
              <li key={t} className="chip">
                {t}
              </li>
            ))}
          </ul>
        )}
        <div className="hero-chips">
          <span className="badge">revision {c.revision}</span>
          <span className="badge">owner {c.owner}</span>
          <span className={`badge${c.stats.coverage.defined === c.stats.coverage.total ? '' : ' parked'}`}>
            {c.stats.coverage.defined}/{c.stats.coverage.total} character sections defined
          </span>
          {c.fingerprint ? (
            <code className="chip" title={`sha256 of the sheet as served: ${c.fingerprint}`}>
              <Fingerprint size={12} aria-hidden="true" /> sheet sha256 {c.fingerprint.slice(0, 12)}
            </code>
          ) : (
            <span className="chip muted">no fingerprint</span>
          )}
        </div>
      </div>
    </section>
  )
}

export function AgentCharacterView({
  c,
  raw,
  sections = [],
  footnote,
}: {
  c: AgentCharacter
  tab?: AgentTabView
  raw: ReactNode
  sections?: Section[]
  live?: ReactNode
  footnote?: ReactNode
}) {
  return <AgentProfileGallery c={c} sections={sections} raw={raw} footnote={footnote} />
}
