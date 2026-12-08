'use client'
// Spec 0077: /connect/identity's Identity & Auth Replaceability Matrix, under the sign-in card. The active provider (read
// live from HUB_AUTH and the OIDC settings), the OIDC contract any issuer must meet, the options side by side against
// the FOSS-only rule (STD-0006) with one picked to compare, and the exact three-file swap that changes the issuer with no
// app code change. It explains and never changes anything: the files are the platform's. The data is auth-replaceability.ts's.
import { useState } from 'react'
import { ArrowRightLeft, CheckCircle2, FileKey2, Fingerprint, ShieldAlert, ShieldCheck } from 'lucide-react'
import { IDP_OPTIONS, OIDC_SWAP_FILES, activeLabel, activeOption, oidcContract, type IdpOptionId } from '@/lib/auth-replaceability'
import type { IdentityView } from '@/lib/identity'
import { BrandTile } from './BrandIcon'

const STD_ICON = { allowed: ShieldCheck, brokered: ArrowRightLeft, flagged: ShieldAlert } as const

export function AuthReplaceabilityPanel({ identity }: { identity: IdentityView }) {
  const active = activeOption(identity)
  const [picked, setPicked] = useState<IdpOptionId>(active === 'keycloak' || !active ? 'generic' : 'keycloak')
  const pick = IDP_OPTIONS.find((o) => o.id === picked)!
  return (
    <section className="wb-cpanel arp" data-testid="auth-replaceability" aria-labelledby="arp-title">
      <div className="cx-panel-h">
        <h2 id="arp-title"><Fingerprint size={17} aria-hidden="true" />Identity &amp; Auth Replaceability</h2>
      </div>
      <div className="wb-cbody">
        <p className="arp-active" data-active={active ?? identity.mode}><b>Active sign-in:</b> {activeLabel(identity)}</p>

        <h3 className="arp-h">The OIDC contract <small className="muted">all an issuer must give: no vendor lock-in</small></h3>
        <dl className="arp-contract">
          {oidcContract(identity).map((r) => <div key={r.label} data-contract={r.label}><dt><code>{r.label}</code></dt><dd>{r.value}{r.live && <span className="arp-live">live</span>}</dd></div>)}
        </dl>

        <h3 className="arp-h">Compare identity providers <small className="muted">against STD-0006 (free and open-source only)</small></h3>
        <div className="arp-grid" role="radiogroup" aria-label="Identity providers">
          {IDP_OPTIONS.map((o, i) => {
            const Icon = STD_ICON[o.std0006]
            const on = o.id === picked
            return (
              <button key={o.id} type="button" role="radio" aria-checked={on} className={`arp-opt std-${o.std0006}${on ? ' on' : ''}${o.id === active ? ' active' : ''}`} data-idp-option={o.id} onClick={() => setPicked(o.id)}>
                <span className="arp-opt-top"><BrandTile slug={o.brand} /><span><b>{i + 1}. {o.name}</b><small>{o.role}</small></span>{o.id === active && <span className="arp-now"><CheckCircle2 size={12} aria-hidden="true" />in use</span>}</span>
                <span className="arp-lic">{o.licence}</span>
                <span className={`arp-std std-${o.std0006}`}><Icon size={12} aria-hidden="true" />{o.std0006Text}</span>
                <ul>{o.brings.map((b) => <li key={b}>{b}</li>)}</ul>
              </button>
            )
          })}
        </div>
        <p className="arp-pick" role="status"><b>{pick.name}:</b> {pick.swap}</p>

        <h3 className="arp-h"><FileKey2 size={15} aria-hidden="true" />The exit path: a three-file swap</h3>
        <ol className="arp-files" data-testid="oidc-swap-files">
          {OIDC_SWAP_FILES.map((f) => <li key={f.file}><code>{f.file}</code><span>{f.holds}</span><small className="muted">or <code>{f.env}</code></small></li>)}
        </ol>
        <p className="muted small">The platform mounts these under <code>HUB_OIDC_DIR</code>; the app reads them at start and changes no code. Register the app&apos;s <code>/auth/callback</code> at the new issuer and map its groups to <code>lab-admins</code> and <code>lab-viewers</code> first.</p>
      </div>
    </section>
  )
}
