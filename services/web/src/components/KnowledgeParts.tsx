// Small parts shared by the Knowledge drawer's pages (/knowledge/library, /knowledge/memories). Pure markup, no reads.
import Link from 'next/link'
import type { KnowledgeState } from '@/lib/knowledge-control'

const STATE_TEXT: Record<Exclude<KnowledgeState, 'on'>, string> = {
  off: 'Not connected. Loop control is off, so nothing is read and nothing is shown.',
  signed_out: 'Sign in to read this page. Nothing is shown to a signed-out visitor.',
  error: 'Not connected. loop-engine did not give a usable answer.',
}

/** The honest empty state: says why there is nothing, shows no record, and points to /connect. */
export function KnowledgeDegraded({ state, note }: { state: Exclude<KnowledgeState, 'on'>; note?: string | null }) {
  return (
    <section className="needs" data-testid="knowledge-degraded" data-state={state} aria-label="Connection status">
      <strong>{state === 'signed_out' ? 'Signed out.' : 'Not connected.'}</strong> {STATE_TEXT[state]}
      {note ? <> <span className="muted">{note}</span></> : null}
      {' '}<Link href="/connect">Open Connect</Link>
    </section>
  )
}
