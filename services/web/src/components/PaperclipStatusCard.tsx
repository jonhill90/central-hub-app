// /connect/systems' Paperclip card (spec 0059): whether loop-engine's Paperclip adapter is switched on (off by default,
// LOOP_ENGINE_PAPERCLIP_ENABLED), whether the vps-egress proxy is configured, c1's egress verdict and the adapter's
// actions (a write queued for approval). Honest when off: it says the switch is off and nothing is called.
import { C1EgressBadge } from './C1EgressBadge'
import { BrandTile } from './BrandIcon'
import type { PaperclipView } from '@/lib/paperclip'

const OFF: PaperclipView = { state: 'off', status: null, note: null }

export function PaperclipStatusCard({ view = OFF }: { view?: PaperclipView }) {
  const s = view.status
  const headline = view.state === 'on' && s ? (s.enabled ? 'Paperclip: on' : 'Paperclip: off (disabled switch)') : 'Paperclip: status not read'
  return (
    <article className="wb-sys cx-paperclip" data-paperclip={s ? (s.enabled ? 'on' : 'off') : view.state}>
      <div className="wb-sys-r1">
        <BrandTile slug="paperclip" />
        <span className="wb-pv-t"><b>{headline}</b>
          <small>{view.state === 'off' ? 'Loop control is off: loop-engine\'s Paperclip adapter cannot be asked.'
            : view.state === 'signed_out' ? 'Sign in to read Paperclip\'s status.'
              : view.state === 'error' ? `The status cannot be read: ${view.note}.`
                : s!.enabled ? `The adapter is on; ${s!.connectors.length} Paperclip connector${s!.connectors.length === 1 ? '' : 's'} saved. Its writes wait in the approval queue.`
                  : 'loop-engine\'s Paperclip adapter is behind LOOP_ENGINE_PAPERCLIP_ENABLED, off by default: every Paperclip action answers paperclip_disabled and nothing is called.'}</small></span>
        <span className={`wb-tag${s?.enabled ? ' ok' : ''}`}>{s?.enabled ? 'on' : 'off'}</span>
      </div>
      {s && (
        <div className="wb-chiprow">
          <span className={`wb-tag${s.proxy.configured ? ' ok' : ' warn'}`}>{s.proxy.configured ? `vps-egress proxy set (${s.proxy.hosts} host${s.proxy.hosts === 1 ? '' : 's'})` : 'vps-egress proxy not set'}</span>
          <C1EgressBadge egress={s.c1_egress} />
          {s.actions.map((a) => <span key={a.action} className={`wb-cap${a.writes ? ' w' : ''}`} title={a.summary}>{a.action}</span>)}
        </div>
      )}
    </article>
  )
}
