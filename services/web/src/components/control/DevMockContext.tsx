'use client'
import { useConnectionStatus } from '@/components/useConnectionStatus'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { FlaskConical, Radio } from 'lucide-react'

export const DEV_MOCK_STORAGE_KEY = 'hub.devMock.v1'

export type SignalCategory = 'decision' | 'live' | 'agent' | 'pack' | 'route'

export interface DevMockSignal {
  id: string
  title: string
  summary: string
  category: SignalCategory
  status: 'needs_you' | 'active' | 'ready' | 'backlog'
  priority: number
  href: string
  source: 'live' | 'mock'
}

export interface DevMockFixtures {
  nowStrip: {
    liveHealthy: boolean
    liveLabel: string
    waveLabel: string
    parityLabel: string
    pendingDecisions: number
    ownerUnblockLabel: string
    workerLabel: string
  }
  signals: DevMockSignal[]
  opsBrief: {
    result: string
    decision_needed: string
    brief: { health: string; quarantine_count: number }
    items: Array<{ id: string; title: string }>
  }
  speedrun: {
    active_splits: Array<{ id: string; title: string; wave: string }>
    needs_you: Array<{ id: string; title: string }>
  }
  techTree: {
    nodes: Array<{ id: string; title: string; status: string; unlocked: boolean }>
  }
  subagentChat: {
    streams: Array<{ id: string; subagentName: string; status: string; messages: Array<{ text: string }> }>
  }
  screensWall: {
    tiles: Array<{
      id: string
      agentId: string
      agentName: string
      role: string
      laneLabel: string
      sourceKind: 'terminal_pty' | 'browser' | 'desktop_vnc' | 'rex_pane' | 'acpx_stream' | 'app_preview'
      mode: 'terminal' | 'browser' | 'desktop' | 'app'
      session_active: boolean
      status: 'live' | 'idle' | 'offline' | 'unmeasured'
      provenance: 'measured_live' | 'offline' | 'unmeasured'
      controlMode: 'view_only' | 'takeover_ready'
      host: string
      target: string
      contextFillPct: number | null
      providerPack: string
      provider: string
      trustZone: string
      trust_zone: string
      previewLines: string[]
      lastUpdated: string | null
      embedUrl: string | null
      embed_url: string | null
    }>
  }
  dictionary: {
    cards: Array<{ id: string; term: string; summary: string }>
  }
}

export const DEV_MOCK_FIXTURES: DevMockFixtures = {
  nowStrip: {
    liveHealthy: true,
    liveLabel: 'Mock Live',
    waveLabel: 'Sample Wave',
    parityLabel: 'Mock · 3/3 synced',
    pendingDecisions: 2,
    ownerUnblockLabel: '2 pending',
    workerLabel: 'agy: mock ready',
  },
  signals: [
    {
      id: 'mock-sig-1',
      title: 'Approve compact mobile card density',
      summary: 'Sample decision card awaiting owner yes/no for phone overview spacing.',
      category: 'decision',
      status: 'needs_you',
      priority: 1,
      href: '#decision-cards',
      source: 'mock',
    },
    {
      id: 'mock-sig-2',
      title: 'Confirm default Studio widget preset',
      summary: 'Sample decision card comparing Signal-First vs Fleet Wall default layout.',
      category: 'decision',
      status: 'needs_you',
      priority: 2,
      href: '#decision-cards',
      source: 'mock',
    },
    {
      id: 'mock-sig-3',
      title: 'Unified Studio editor active',
      summary: 'Sample live signal showing single inline widget grid ready on /.',
      category: 'live',
      status: 'active',
      priority: 3,
      href: '/studio',
      source: 'mock',
    },
    {
      id: 'mock-sig-4',
      title: 'Verifier lane standing by',
      summary: 'Sample agent status reporting green read-only check queue.',
      category: 'agent',
      status: 'ready',
      priority: 4,
      href: '/agents',
      source: 'mock',
    },
    {
      id: 'mock-sig-5',
      title: 'System packs catalog indexed',
      summary: 'Sample pack manifest status showing core read-only widgets ready.',
      category: 'pack',
      status: 'ready',
      priority: 5,
      href: '/connect',
      source: 'mock',
    },
    {
      id: 'mock-noise-1',
      title: 'Refresh dictionary tag tooltips',
      summary: 'Low-priority backlog polish deferred to Noise drawer.',
      category: 'route',
      status: 'backlog',
      priority: 10,
      href: '/dictionary',
      source: 'mock',
    },
    {
      id: 'mock-noise-2',
      title: 'Audit archived screen wall snapshots',
      summary: 'Background maintenance item held in Noise drawer.',
      category: 'route',
      status: 'backlog',
      priority: 11,
      href: '/screens',
      source: 'mock',
    },
  ],
  opsBrief: {
    result: 'Sample ops brief: core services responsive, zero critical alerts, 2 mock decision cards open.',
    decision_needed: 'Sample prompt: choose default overview preset.',
    brief: { health: 'healthy', quarantine_count: 1 },
    items: [
      { id: 'mock-op-1', title: 'Mock: gateway health check green' },
      { id: 'mock-op-2', title: 'Mock: nightly snapshot verified' },
      { id: 'mock-op-3', title: 'Mock: 1 draft card pending triage' },
    ],
  },
  speedrun: {
    active_splits: [
      { id: 'mock-sp-1', title: 'Signal-First Home', wave: 'Sample Wave' },
      { id: 'mock-sp-2', title: 'Command Palette Jump', wave: 'Sample Wave' },
      { id: 'mock-sp-3', title: 'Dev Mock Preview', wave: 'Sample Wave' },
    ],
    needs_you: [
      { id: 'mock-ny-1', title: 'Card density choice' },
      { id: 'mock-ny-2', title: 'Preset confirmation' },
    ],
  },
  techTree: {
    nodes: [
      { id: 'mock-tt-1', title: 'Inline Studio Grid', status: 'unlocked', unlocked: true },
      { id: 'mock-tt-2', title: 'Signal-First Home', status: 'unlocked', unlocked: true },
      { id: 'mock-tt-3', title: 'Pack Auto-Admission', status: 'locked', unlocked: false },
      { id: 'mock-tt-4', title: 'Voice Brief Mode', status: 'locked', unlocked: false },
    ],
  },
  subagentChat: {
    streams: [
      { id: 'mock-sc-1', subagentName: 'builder-ui', status: 'active', messages: [{ text: 'Updated cockpit card spacing (sample).' }] },
      { id: 'mock-sc-2', subagentName: 'verifier', status: 'idle', messages: [{ text: 'Zero regressions in mock check.' }] },
      { id: 'mock-sc-3', subagentName: 'catalog', status: 'idle', messages: [{ text: 'Indexed 6 command groups.' }] },
    ],
  },
  screensWall: {
    tiles: [
      {
        id: 'mock-ttyd-1',
        agentId: 'box-shell',
        agentName: 'Agent Box Shell',
        role: 'Sandbox PTY',
        laneLabel: 'ttyd-shell',
        sourceKind: 'terminal_pty',
        mode: 'terminal',
        session_active: true,
        status: 'live',
        provenance: 'measured_live',
        controlMode: 'takeover_ready',
        host: 'agent-box-sandbox',
        target: 'pty/ttyd-1',
        contextFillPct: null,
        providerPack: 'ttyd-terminal',
        provider: 'ttyd',
        trustZone: 'zone-1-agent-box',
        trust_zone: 'zone-1-agent-box',
        previewLines: [
          '$ npm test -- screen-wall',
          'PASS tests/w32-screen-wall-and-subchats.test.ts',
          'Ready for interactive takeover via ttyd.',
        ],
        lastUpdated: '2026-12-27T03:00:00Z',
        embedUrl: null,
        embed_url: null,
      },
      {
        id: 'mock-neko-1',
        agentId: 'box-browser',
        agentName: 'Playwright Chromium',
        role: 'Browser Stage',
        laneLabel: 'neko-browser',
        sourceKind: 'browser',
        mode: 'browser',
        session_active: true,
        status: 'live',
        provenance: 'measured_live',
        controlMode: 'takeover_ready',
        host: 'agent-box-sandbox',
        target: 'rtc/neko-1',
        contextFillPct: null,
        providerPack: 'neko-browser',
        provider: 'neko',
        trustZone: 'zone-1-agent-box',
        trust_zone: 'zone-1-agent-box',
        previewLines: [
          'viewport: 1440x900 @ 30fps (WebRTC)',
          'url: /screens (sample preview)',
          'console_errors: 0 · network_errors: 0',
        ],
        lastUpdated: '2026-12-27T03:00:00Z',
        embedUrl: null,
        embed_url: null,
      },
      {
        id: 'mock-novnc-1',
        agentId: 'box-desktop',
        agentName: 'Linux Desktop',
        role: 'Desktop VNC',
        laneLabel: 'novnc-desktop',
        sourceKind: 'desktop_vnc',
        mode: 'desktop',
        session_active: true,
        status: 'live',
        provenance: 'measured_live',
        controlMode: 'view_only',
        host: 'agent-box-sandbox',
        target: 'vnc/display-0',
        contextFillPct: null,
        providerPack: 'novnc-desktop',
        provider: 'noVNC',
        trustZone: 'zone-1-agent-box',
        trust_zone: 'zone-1-agent-box',
        previewLines: [
          'display: :0 (1920x1080)',
          'session: Xvfb + x11vnc + websockify',
          'mode: view-only observer',
        ],
        lastUpdated: '2026-12-27T03:00:00Z',
        embedUrl: null,
        embed_url: null,
      },
      {
        id: 'mock-app-1',
        agentId: 'box-app-preview',
        agentName: 'Live App Preview',
        role: 'App Preview',
        laneLabel: 'app-preview-1',
        sourceKind: 'app_preview',
        mode: 'app',
        session_active: true,
        status: 'live',
        provenance: 'measured_live',
        controlMode: 'view_only',
        host: 'agent-box-sandbox',
        target: 'app/preview-3000',
        contextFillPct: null,
        providerPack: 'app-preview',
        provider: 'app-preview',
        trustZone: 'zone-1-agent-box',
        trust_zone: 'zone-1-agent-box',
        previewLines: [
          'preview: Next.js dev server (port 3000)',
          'route: /screens (4-mode switcher)',
          'status: 200 OK · read-only mirror',
        ],
        lastUpdated: '2026-12-27T03:00:00Z',
        embedUrl: null,
        embed_url: null,
      },
      {
        id: 'mock-rex-1',
        agentId: 'control-plane',
        agentName: 'Orchestrator Pane',
        role: 'Control Plane',
        laneLabel: 'rex-main',
        sourceKind: 'rex_pane',
        mode: 'terminal',
        session_active: true,
        status: 'live',
        provenance: 'measured_live',
        controlMode: 'view_only',
        host: 'control-plane-host',
        target: 'rex/window-0/pane-1',
        contextFillPct: null,
        providerPack: 'rex',
        provider: 'rex',
        trustZone: 'zone-2-control-plane',
        trust_zone: 'zone-2-control-plane',
        previewLines: [
          'wave: active orchestration pane',
          'ci: all checks green',
          'mode: read-only mirror',
        ],
        lastUpdated: '2026-12-27T03:00:00Z',
        embedUrl: null,
        embed_url: null,
      },
    ],
  },
  dictionary: {
    cards: [
      { id: 'mock-dc-1', term: 'Signal', summary: 'One of at most 5 active items shown above the fold.' },
      { id: 'mock-dc-2', term: 'Noise Drawer', summary: 'Collapsible backlog holding items beyond the top 5.' },
      { id: 'mock-dc-3', term: 'Dev Mock', summary: 'Explicit client-side preview mode using sample fixtures.' },
    ],
  },
}

export interface DevMockContextValue {
  devMock: boolean
  setDevMock: (next: boolean) => void
  toggleDevMock: () => void
  fixtures: DevMockFixtures
}

const DEFAULT_DEV_MOCK_VALUE: DevMockContextValue = {
  devMock: false,
  setDevMock: () => {},
  toggleDevMock: () => {},
  fixtures: DEV_MOCK_FIXTURES,
}

const DevMockContext = createContext<DevMockContextValue>(DEFAULT_DEV_MOCK_VALUE)

export function readStoredDevMock(): boolean {
  try {
    return typeof window !== 'undefined' && window.localStorage.getItem(DEV_MOCK_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

export function DevMockProvider({ children }: { children: ReactNode }) {
  const [devMock, setDevMockState] = useState(false)

  useEffect(() => {
    setDevMockState(readStoredDevMock())
  }, [])

  const setDevMock = useCallback((next: boolean) => {
    setDevMockState(next)
    try {
      window.localStorage.setItem(DEV_MOCK_STORAGE_KEY, String(next))
    } catch {
      /* ignore storage errors */
    }
  }, [])

  const toggleDevMock = useCallback(() => {
    setDevMockState((prev) => {
      const next = !prev
      try {
        window.localStorage.setItem(DEV_MOCK_STORAGE_KEY, String(next))
      } catch {
        /* ignore storage errors */
      }
      return next
    })
  }, [])

  const value = useMemo<DevMockContextValue>(
    () => ({ devMock, setDevMock, toggleDevMock, fixtures: DEV_MOCK_FIXTURES }),
    [devMock, setDevMock, toggleDevMock],
  )

  return <DevMockContext.Provider value={value}>{children}</DevMockContext.Provider>
}

export function useDevMock(): DevMockContextValue {
  return useContext(DevMockContext)
}

export function DevMockBadge({ label = 'DEV MOCK' }: { label?: string }) {
  return (
    <span
      className="dev-mock-badge"
      data-testid="dev-mock-badge"
      title="Showing sample client-side fixture data (not live backend state)"
    >
      <FlaskConical size={10} aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}

export function DevMockToggle({ compact = false }: { compact?: boolean }) {
  const { devMock, toggleDevMock } = useDevMock()
  const connection = useConnectionStatus()
  return (
    <button
      type="button"
      onClick={toggleDevMock}
      aria-pressed={devMock}
      data-testid="dev-mock-toggle"
      data-state={devMock ? 'mock' : connection.state}
      className={`dev-mock-toggle${devMock ? ' is-mock' : ''}${compact ? ' is-compact' : ''}`}
      title={devMock ? 'Switch back to backend data' : `${connection.detail}. Click to preview Dev Mock sample data.`}
    >
      {devMock ? (
        <FlaskConical size={12} className="shrink-0" aria-hidden="true" />
      ) : (
        <Radio size={12} className="shrink-0" aria-hidden="true" />
      )}
      <span>{devMock ? 'Dev Mock' : connection.label}</span>
    </button>
  )
}
