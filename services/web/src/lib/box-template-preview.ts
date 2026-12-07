// /systems' Box Builder (/agents' until spec 0067) shows a box template's Job and NetworkPolicy as you type (spec
// 0050). loop-engine builds the real ones (box_runner.py, POST /workbench/box-templates/preview); this is the same
// shape built in the browser, for when loop-engine cannot be asked (loop control off, a viewer) or between keystrokes.
// It follows box_runner's template path: requests equal to limits, the ephemeral disk as the /workspace emptyDir, the
// deadline from the template, an argv command and the egress policy's rules. Pure: no state, nothing read or called.
import { DEFAULT_COMMAND, type EgressPolicy } from './box-templates'

export interface TemplateDraft {
  name: string; description: string; base_image: string; command: string[]
  cpu_millicores: number; memory_mb: number; ephemeral_mb: number; timeout_seconds: number
  egress_policy: EgressPolicy; allowed_hosts: string[]; connector_ids: string[]
}

export const BOX_NAMESPACE = 'hub-agents'
export const LOOP_NAMESPACE = 'loop-engine'
const PORT = 8090
const UID = 1000
// The ranges https_allowlist's 443 rule never reaches, in box_runner's short form, widened here.
const NOT_PUBLIC_SHORT = ['0/8', '10/8', '100.64/10', '127/8', '169.254/16', '172.16/12', '192.168/16']
const widen = (s: string) => { const [h, p] = s.split('/'); const o = h.split('.'); return `${[...o, '0', '0', '0', '0'].slice(0, 4).join('.')}/${p}` }

/** Image presets: public images, each pinned to the multi-arch index digest Docker Hub served for its tag on
 *  2026-12-06 (debian:12-slim, ubuntu:24.04, python:3.12-slim, node:22-slim). A tag moves; the digest does not. */
export const IMAGE_PRESETS: readonly { label: string; image: string }[] = [
  { label: 'Debian 12 slim', image: 'docker.io/library/debian@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e' },
  { label: 'Ubuntu 24.04', image: 'docker.io/library/ubuntu@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391' },
  { label: 'Python 3.12 slim', image: 'docker.io/library/python@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016' },
  { label: 'Node 22 slim', image: 'docker.io/library/node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb' },
]

export function emptyDraft(image = IMAGE_PRESETS[0].image): TemplateDraft {
  return { name: '', description: '', base_image: image, command: [...DEFAULT_COMMAND], cpu_millicores: 500, memory_mb: 512, ephemeral_mb: 1024, timeout_seconds: 1800, egress_policy: 'loop_engine_only', allowed_hosts: [], connector_ids: [] }
}

/** box_runner's Job name for an agent: `hub-box-` and the id, '_' as '-', at most 63 characters (a hash suffix is the
 *  engine's when it is longer; the preview cuts). */
const boxName = (agentId: string) => ('hub-box-' + agentId.replace(/_/g, '-')).slice(0, 63)

export function previewManifests(d: TemplateDraft, agent: { agent_id: string; box_target: string; skills?: string[] } = { agent_id: 'agent', box_target: 'c1' }) {
  const name = boxName(agent.agent_id)
  const labels = { 'app.kubernetes.io/name': 'hub-agent-box', 'app.kubernetes.io/part-of': 'central-hub', 'app.kubernetes.io/instance': name }
  const cpu = `${d.cpu_millicores}m`, mem = `${d.memory_mb}Mi`, disk = `${d.ephemeral_mb}Mi`
  const env = [
    { name: 'HUB_AGENT_ID', value: agent.agent_id }, { name: 'HUB_BOX_TARGET', value: agent.box_target },
    { name: 'HUB_BOX_SKILLS_COUNT', value: String(agent.skills?.length ?? 0) },
    { name: 'HUB_LOOP_ENGINE_URL', value: `http://loop-engine.${LOOP_NAMESPACE}.svc.cluster.local:${PORT}` },
    { name: 'HUB_BOX_TEMPLATE_ID', value: '(saved template id)' },
    ...(d.egress_policy === 'https_allowlist' ? [{ name: 'HUB_BOX_ALLOWED_HOSTS', value: d.allowed_hosts.join(',') }] : []),
  ]
  const annotations: Record<string, string> = { 'hub-box/template-id': '(saved template id)', ...(d.egress_policy === 'https_allowlist' ? { 'hub-box/allowed-hosts': d.allowed_hosts.join(',') } : {}) }
  const job = {
    apiVersion: 'batch/v1', kind: 'Job', metadata: { name, namespace: BOX_NAMESPACE, labels },
    spec: {
      backoffLimit: 0, activeDeadlineSeconds: d.timeout_seconds, ttlSecondsAfterFinished: 3600,
      template: {
        metadata: { labels, annotations },
        spec: {
          restartPolicy: 'Never', automountServiceAccountToken: false, enableServiceLinks: false, hostNetwork: false, hostPID: false, hostIPC: false,
          securityContext: { runAsNonRoot: true, runAsUser: UID, runAsGroup: UID, fsGroup: UID, seccompProfile: { type: 'RuntimeDefault' } },
          containers: [{
            name: 'box', image: d.base_image, imagePullPolicy: 'IfNotPresent', command: d.command, env,
            resources: { requests: { cpu, memory: mem, 'ephemeral-storage': disk }, limits: { cpu, memory: mem, 'ephemeral-storage': disk } },
            securityContext: { runAsNonRoot: true, runAsUser: UID, readOnlyRootFilesystem: true, allowPrivilegeEscalation: false, privileged: false, capabilities: { drop: ['ALL'] }, seccompProfile: { type: 'RuntimeDefault' } },
            volumeMounts: [{ name: 'workspace', mountPath: '/workspace' }, { name: 'tmp', mountPath: '/tmp' }],
          }],
          volumes: [{ name: 'workspace', emptyDir: { sizeLimit: disk } }, { name: 'tmp', emptyDir: { sizeLimit: '256Mi' } }],
        },
      },
    },
  }
  const dns = { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } }, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }], ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }] }
  const loop = { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': LOOP_NAMESPACE } }, podSelector: { matchLabels: { 'app.kubernetes.io/name': 'loop-engine' } } }], ports: [{ protocol: 'TCP', port: PORT }] }
  const https = { to: [{ ipBlock: { cidr: widen('0/0'), except: NOT_PUBLIC_SHORT.map(widen) } }], ports: [{ protocol: 'TCP', port: 443 }] }
  const egress = d.egress_policy === 'deny_all' ? [] : d.egress_policy === 'loop_engine_only' ? [dns, loop] : [dns, loop, https]
  const policy = {
    apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: `${name}-egress`.slice(0, 63), namespace: BOX_NAMESPACE, labels },
    spec: { podSelector: { matchLabels: { 'app.kubernetes.io/instance': name } }, policyTypes: ['Ingress', 'Egress'], ingress: [], egress },
  }
  const yaml = `# Box template ${d.name || '(unsaved)'} for ${agent.agent_id} (spec 0050): a preview built in the browser.\n`
    + '# loop-engine builds the real manifests; the hub applies them only with live boxes on.\n'
    + '---\n' + toYaml(job) + '---\n' + toYaml(policy)
  return { job, policy, manifest: yaml }
}

// --- YAML, box_runner's subset: block mappings and sequences, every string JSON-quoted ---------------------------------

const PLAIN_KEY = /^[A-Za-z][A-Za-z0-9_./-]*$/
type V = string | number | boolean | null | V[] | { [k: string]: V }
const nested = (v: unknown) => (Array.isArray(v) ? v.length > 0 : typeof v === 'object' && v !== null && Object.keys(v).length > 0)
function scalar(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (v === null) return 'null'
  if (typeof v === 'number') return String(v)
  if (typeof v === 'string') return JSON.stringify(v)
  return Array.isArray(v) ? '[]' : '{}'
}
function emit(v: unknown, indent: number, out: string[]): void {
  const pad = ' '.repeat(indent)
  if (Array.isArray(v)) {
    for (const item of v) {
      if (nested(item)) { const sub: string[] = []; emit(item, indent + 2, sub); sub[0] = pad + '- ' + sub[0].slice(indent + 2); out.push(...sub) } else out.push(`${pad}- ${scalar(item)}`)
    }
  } else if (typeof v === 'object' && v !== null) {
    for (const [k, item] of Object.entries(v)) {
      const key = PLAIN_KEY.test(k) ? k : JSON.stringify(k)
      if (nested(item)) { out.push(`${pad}${key}:`); emit(item, indent + 2, out) } else out.push(`${pad}${key}: ${scalar(item)}`)
    }
  } else out.push(pad + scalar(v))
}
export function toYaml(v: V | object): string { const out: string[] = []; emit(v, 0, out); return out.join('\n') + '\n' }
