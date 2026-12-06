'use client'
// /connect/identity, Identity & Access (spec 0049). The sign-in provider as the app is actually set: off (local mode), on
// but refusing every request (and why), or on with its issuer, realm, client, allowed groups and the admin groups, and
// who is signed in; read on the server from the settings sign-in itself uses, never the client secret. A Keycloak
// connector saved on /connect/systems shows its last probe here too. Then the identity providers sign-in could point at
// instead (Keycloak, authentik, Microsoft Entra ID, GitHub through a broker, any OpenID Connect issuer), each with its
// brand mark and what it needs: the issuer is the platform's setting, so this page explains and never changes it.
import Link from 'next/link'
import { ExternalLink, Fingerprint, ShieldCheck, Users } from 'lucide-react'
import { IDENTITY_PROVIDERS, SIGN_IN_SETTINGS, type IdentityView } from '@/lib/identity'
import { CONNECTOR_STATUS_LABELS, type WorkbenchView } from '@/lib/workbench-catalog'
import { BrandIcon, BrandTile } from './BrandIcon'

const OFF: IdentityView = { mode: 'off', reason: null, issuer: null, realm: null, clientId: null, provider: null, discoveryUrl: null, accountUrl: null, allowedGroups: [], adminGroups: [], viewer: { signedIn: false, name: null, groups: [], admin: false } }
const STATE = { off: 'Sign-in off · local mode', broken: 'Misconfigured · refusing every request', oidc: 'OpenID Connect · on' } as const

export function ConnectIdentity({ view, identity = OFF }: { view: WorkbenchView; identity?: IdentityView }) {
  const id = identity
  const keycloak = (view.connectors ?? []).find((c) => c.kind === 'keycloak') ?? null
  const inUse = id.mode === 'oidc' ? IDENTITY_PROVIDERS.find((p) => p.id === id.provider) ?? null : null
  const pill = id.mode === 'oidc' ? 'connected' : id.mode === 'broken' ? 'degraded' : 'unknown'
  return (
    <>
      <section className="wb-cpanel cx-idp-main" aria-labelledby="cx-signin-title">
        <div className="cx-idp-head">
          <span className="cx-idp-mark"><BrandIcon slug={id.mode === 'oidc' ? id.provider : 'keycloak'} size={34} /></span>
          <div>
            <h2 id="cx-signin-title">Sign-in provider: {inUse ? inUse.name : id.mode === 'off' ? 'none' : 'unknown'}</h2>
            <small className="muted">{id.mode === 'oidc' ? `${inUse?.protocol ?? 'OpenID Connect'}, set by the platform` : 'Keycloak is the lab\'s identity provider when sign-in is on'}</small>
          </div>
          <span className={`wb-pill ps-${pill}`}><span className="wb-dot" aria-hidden="true" />{STATE[id.mode]}</span>
        </div>
        <div className="wb-cbody">
          {id.mode === 'off' && <p className="needs" role="status"><strong>Sign-in is off.</strong> HUB_AUTH is not oidc, so the app runs in local mode: every visitor is let in and nobody is an admin. Turn it on with the settings below.</p>}
          {id.mode === 'broken' && <p className="needs" role="alert"><strong>Sign-in is on but not configured.</strong> {id.reason}. The app refuses every request until it is fixed; it never falls back to open.</p>}
          {id.mode === 'oidc' && (
            <dl className="cx-idp-kv">
              <div><dt>Issuer</dt><dd><code>{id.issuer}</code></dd></div>
              <div><dt>Realm</dt><dd>{id.realm ? <code>{id.realm}</code> : <span className="muted">— (not a Keycloak realm)</span>}</dd></div>
              <div><dt>Client</dt><dd><code>{id.clientId}</code> <small className="muted">confidential · authorization code + PKCE</small></dd></div>
              <div><dt>Allowed groups</dt><dd>{id.allowedGroups.length ? id.allowedGroups.map((g) => <code key={g} className="cx-grp">{g}</code>) : <span className="muted">any signed-in user</span>}</dd></div>
              <div><dt>Admin groups</dt><dd>{id.adminGroups.length ? id.adminGroups.map((g) => <code key={g} className="cx-grp">{g}</code>) : <span className="muted">none: nobody may change anything</span>}</dd></div>
              <div><dt>Discovery</dt><dd><a href={id.discoveryUrl ?? '#'} target="_blank" rel="noreferrer">/.well-known/openid-configuration <ExternalLink size={12} aria-hidden="true" /></a></dd></div>
            </dl>
          )}
          <div className="cx-idp-you">
            <Users size={15} aria-hidden="true" />
            {id.viewer.signedIn
              ? <span>Signed in as <b>{id.viewer.name}</b>{id.viewer.groups.length ? <> · {id.viewer.groups.map((g) => <code key={g} className="cx-grp">{g}</code>)}</> : ' · no groups'} · <b>{id.viewer.admin ? 'admin' : 'viewer'}</b></span>
              : <span className="muted">{id.mode === 'off' ? 'Nobody is signed in: sign-in is off.' : 'Not signed in.'}</span>}
            {id.accountUrl && id.viewer.signedIn && <a className="btn sm" href={id.accountUrl} target="_blank" rel="noreferrer">Account page <ExternalLink size={12} aria-hidden="true" /></a>}
          </div>
          <p className="cx-idp-conn">
            <BrandTile xs slug="keycloak" />
            {keycloak
              ? <>Keycloak as a system: <b>{keycloak.name}</b> · <span className={`wb-tag${keycloak.status === 'connected' ? ' ok' : ''}`}>{CONNECTOR_STATUS_LABELS[keycloak.status]}</span> <Link href="/connect/systems">Manage on Systems</Link></>
              : <>Keycloak&apos;s realms, clients and sessions can be read by agents as a connector: <Link href="/connect/systems">connect it on Systems &amp; Infrastructure</Link>.</>}
          </p>
        </div>
      </section>

      <h2 className="cx-sec-h"><Fingerprint size={18} aria-hidden="true" />Identity providers <small className="muted">sign-in uses one issuer at a time; switching it is a deployment setting</small></h2>
      <div className="cx-idp-grid">
        {IDENTITY_PROVIDERS.map((p) => {
          const using = inUse?.id === p.id
          return (
            <article key={p.id} className={`wb-pv cx-idp${using ? ' using' : ' off'}`} data-idp={p.id}>
              <div className="wb-pv-top">
                <BrandTile slug={p.id} />
                <span className="wb-pv-t"><b>{p.name}</b><small>{p.protocol}</small></span>
                <span className={`wb-pill ps-${using ? 'connected' : 'unknown'}`}><span className="wb-dot" aria-hidden="true" />{using ? 'in use' : 'not configured'}</span>
              </div>
              <p className="cx-idp-iss"><small className="muted">Issuer</small> <code>{p.issuer}</code></p>
              <ol className="cx-idp-steps">{p.steps.map((s) => <li key={s}>{s}</li>)}</ol>
            </article>
          )
        })}
      </div>
      <p className="cx-idp-settings"><ShieldCheck size={14} aria-hidden="true" />Set by the platform, never on this page: {SIGN_IN_SETTINGS.map((s) => <code key={s}>{s}</code>)} <span className="muted">(the client secret is a mounted file, never an environment value).</span></p>
    </>
  )
}
