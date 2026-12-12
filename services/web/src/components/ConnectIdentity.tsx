'use client'
// /connect/identity, Identity & SSO (Admin drawer). Split into three single-screen views synced via ?view=:
// - sso (default): active sign-in provider, issuer, realm, discovery endpoint and platform mount settings
// - groups: viewer session claims and RBAC group-to-capability matrix (allowed groups vs admin groups)
// - clients: OIDC client registrations (web PKCE + static hub-mcp PKCE), provider catalog and replaceability matrix
import Link from 'next/link'
import { ExternalLink, Fingerprint, KeyRound, ShieldCheck, Users } from 'lucide-react'
import { CONNECT_IDENTITY_VIEWS, parseConnectIdentityView, type ConnectIdentityView } from '@/lib/connect-views'
import { IDENTITY_PROVIDERS, SIGN_IN_SETTINGS, type IdentityView } from '@/lib/identity'
import { CONNECTOR_STATUS_LABELS, type WorkbenchView } from '@/lib/workbench-catalog'
import { AuthReplaceabilityPanel } from './AuthReplaceabilityPanel'
import { BrandIcon, BrandTile } from './BrandIcon'
import { ConnectViewSwitcher, useUrlSyncedView } from './ConnectViewSwitcher'

const OFF: IdentityView = {
  mode: 'off',
  reason: null,
  issuer: null,
  realm: null,
  clientId: null,
  provider: null,
  discoveryUrl: null,
  accountUrl: null,
  allowedGroups: [],
  adminGroups: [],
  viewer: { signedIn: false, name: null, groups: [], admin: false },
}
const STATE = {
  off: 'Sign-in off · local mode',
  broken: 'Misconfigured · refusing every request',
  oidc: 'OpenID Connect · on',
} as const

export function ConnectIdentity({
  view,
  identity = OFF,
  initialView = 'sso',
}: {
  view: WorkbenchView
  identity?: IdentityView
  initialView?: ConnectIdentityView
}) {
  const id = identity
  const [activeView, setActiveView] = useUrlSyncedView<ConnectIdentityView>(
    initialView,
    parseConnectIdentityView,
    'sso',
  )
  const keycloak = (view.connectors ?? []).find((c) => c.kind === 'keycloak') ?? null
  const inUse = id.mode === 'oidc' ? IDENTITY_PROVIDERS.find((p) => p.id === id.provider) ?? null : null
  const pill = id.mode === 'oidc' ? 'connected' : id.mode === 'broken' ? 'degraded' : 'unknown'

  const tabs = CONNECT_IDENTITY_VIEWS.map((v) => ({
    id: v.id,
    label: v.label,
    badge:
      v.id === 'groups'
        ? id.allowedGroups.length + id.adminGroups.length || undefined
        : v.id === 'clients'
          ? 2
          : undefined,
  }))

  return (
    <>
      <ConnectViewSwitcher
        tabs={tabs}
        active={activeView}
        onSelect={setActiveView}
        ariaLabel="Identity views"
        idPrefix="cx-id"
        testId="identity-view-switcher"
      />

      <div
        role="tabpanel"
        id={`cx-id-panel-${activeView}`}
        aria-labelledby={`cx-id-tab-${activeView}`}
        className="cx-view-panel hub-sf-scroll"
        data-view-panel={activeView}
      >
        {activeView === 'sso' && (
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
                    ? <>Keycloak as a system: <b>{keycloak.name}</b> · <span className={`wb-tag${keycloak.status === 'connected' ? ' ok' : ''}`}>{CONNECTOR_STATUS_LABELS[keycloak.status]}</span> <Link href="/connect/systems">Manage on Service Integrations</Link></>
                    : <>Keycloak&apos;s realms, clients and sessions can be read by agents as a connector: <Link href="/connect/systems">connect it on Service Integrations</Link>.</>}
                </p>
              </div>
            </section>
            <p className="cx-idp-settings"><ShieldCheck size={14} aria-hidden="true" />Set by the platform, never on this page: {SIGN_IN_SETTINGS.map((s) => <code key={s}>{s}</code>)} <span className="muted">(the client secret is a mounted file, never an environment value).</span></p>
          </>
        )}

        {activeView === 'groups' && (
          <div className="cx-id-split" data-testid="identity-groups-view">
            <section className="wb-cpanel" aria-labelledby="cx-grp-session-title">
              <div className="cx-panel-h">
                <h2 id="cx-grp-session-title"><Users size={17} aria-hidden="true" />Current Session &amp; Claims</h2>
              </div>
              <div className="wb-cbody">
                <div className="cx-idp-you">
                  <Users size={15} aria-hidden="true" />
                  {id.viewer.signedIn
                    ? <span>Signed in as <b>{id.viewer.name}</b>{id.viewer.groups.length ? <> · {id.viewer.groups.map((g) => <code key={g} className="cx-grp">{g}</code>)}</> : ' · no groups'} · <b>{id.viewer.admin ? 'admin' : 'viewer'}</b></span>
                    : <span className="muted">{id.mode === 'off' ? 'Local mode: sign-in is off and write gates stay closed.' : 'Not signed in.'}</span>}
                  {id.accountUrl && id.viewer.signedIn && <a className="btn sm" href={id.accountUrl} target="_blank" rel="noreferrer">Account page <ExternalLink size={12} aria-hidden="true" /></a>}
                </div>
                <dl className="cx-idp-kv">
                  <div>
                    <dt>Allowed groups (entry gate)</dt>
                    <dd>{id.allowedGroups.length ? id.allowedGroups.map((g) => <code key={g} className="cx-grp">{g}</code>) : <span className="muted">Any authenticated realm user</span>}</dd>
                  </div>
                  <div>
                    <dt>Admin groups (control gate)</dt>
                    <dd>{id.adminGroups.length ? id.adminGroups.map((g) => <code key={g} className="cx-grp">{g}</code>) : <span className="muted">None configured (read-only)</span>}</dd>
                  </div>
                </dl>
              </div>
            </section>

            <section className="wb-cpanel" aria-labelledby="cx-grp-rbac-title">
              <div className="cx-panel-h">
                <h2 id="cx-grp-rbac-title"><ShieldCheck size={17} aria-hidden="true" />RBAC Capability Matrix</h2>
              </div>
              <div className="wb-cbody">
                <div className="wb-table-scroll">
                  <table className="wb-mt">
                    <thead>
                      <tr><th>Surface</th><th>Viewer (allowed group)</th><th>Admin (admin group)</th></tr>
                    </thead>
                    <tbody>
                      <tr><td>Workbench, Runs &amp; Facts</td><td>Read-only inspection</td><td>Start, steer, fork &amp; resume runs</td></tr>
                      <tr><td>Models, Providers &amp; Harnesses</td><td>Inspect models &amp; lanes</td><td>Save providers, toggle models &amp; probe</td></tr>
                      <tr><td>Service Integrations &amp; Approvals</td><td>View status &amp; egress</td><td>Configure integrations &amp; approve writes</td></tr>
                      <tr><td>Secret Vault &amp; hub-mcp</td><td>23 read-only MCP tools</td><td>Write-only vault + 14 admin MCP tools</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            </section>
          </div>
        )}

        {activeView === 'clients' && (
          <div className="cx-id-clients" data-testid="identity-clients-view">
            <section className="wb-cpanel" aria-labelledby="cx-clients-title">
              <div className="cx-panel-h">
                <h2 id="cx-clients-title"><KeyRound size={17} aria-hidden="true" />Registered OIDC Clients</h2>
              </div>
              <div className="wb-cbody">
                <div className="cx-client-grid">
                  <article className="wb-pv" data-oidc-client="web">
                    <div className="wb-pv-top">
                      <BrandTile slug={id.mode === 'oidc' ? id.provider : 'keycloak'} />
                      <span className="wb-pv-t"><b>{id.clientId ?? 'central-hub-app'}</b><small>Web Control Plane · Confidential PKCE</small></span>
                      <span className={`wb-pill ps-${pill}`}><span className="wb-dot" aria-hidden="true" />{id.mode === 'oidc' ? 'active' : id.mode}</span>
                    </div>
                    <p className="muted small">Authorization Code + S256 PKCE via <code>/auth/callback</code>; client secret mounted from file.</p>
                  </article>
                  <article className="wb-pv" data-oidc-client="hub-mcp">
                    <div className="wb-pv-top">
                      <BrandTile slug="hub-mcp" />
                      <span className="wb-pv-t"><b>hub-mcp</b><small>MCP Gateway · Static Public PKCE</small></span>
                      <span className="wb-pill ps-connected"><span className="wb-dot" aria-hidden="true" />DCR disabled</span>
                    </div>
                    <p className="muted small">Static <code>client_id=&quot;hub-mcp&quot;</code> with S256 PKCE; anonymous dynamic client registration is disabled.</p>
                  </article>
                </div>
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

            <AuthReplaceabilityPanel identity={id} />
          </div>
        )}
      </div>
    </>
  )
}
