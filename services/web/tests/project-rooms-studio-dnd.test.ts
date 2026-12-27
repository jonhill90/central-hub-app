import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync } from 'node:fs'
import {
  LEGACY_V5_NAV_ITEMS,
  insertBlockAtTarget,
  moveBlockToTarget,
  moveNavItem,
  type HubBlock,
  type HubNavItem,
} from '@/lib/hub-workspace-doc'
import type { TinkerLiveData } from '@/lib/tinker-data'
import {
  TUTORIAL_STEPS,
  TUTORIAL_STORAGE_KEY,
  applyTutorialEvent,
  emitTutorialEvent,
  emptyTutorialProgress,
  readTutorialProgress,
  writeTutorialProgress,
} from '@/lib/tutorial-progress'
import {
  HubBlockRenderer,
  STUDIO_BLOCK_DRAG_MIME,
  parseStudioDragPayload,
  type BlockEditCallbacks,
} from '@/components/studio/HubBlockRenderer'
import { HubInlineWidgetGrid } from '@/components/studio/HubInlineWidgetGrid'
import { RightWidgetDrawer } from '@/components/studio/RightWidgetDrawer'
import { TutorialHud } from '@/components/studio/TutorialHud'
import { TinkerChat } from '@/components/TinkerChat'
import {
  chatOut,
  checkChat,
  checkThreadCreate,
  checkThreadPatch,
  checkThreadQuery,
  messageOut,
  threadOut,
} from '@/lib/workbench-chat'
import { projectThreadsQuery, type WbChatThreadMessage } from '@/lib/chat-threads'
import {
  appendLocalMessages,
  buildChatRequestBody,
  collectProjectIds,
  createLocalThread,
  extractMentionedAgentId,
  groupThreadsBySection,
  insertAgentMention,
  isCoordinatorAgent,
  messageFromThreadRow,
  mintTurnIdempotencyKey,
  normalizeRoomTopicTitle,
} from '@/lib/tinker-chat-state'

const html = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el)
const src = (f: string) => readFileSync(f, 'utf8')

const STUDIO_LIVE_DATA: TinkerLiveData = {
  runningAgents: 2,
  configuredAgents: 4,
  openTasks: 3,
  chatThreads: 2,
  pendingApprovals: 0,
  systemStatus: 'All Go',
  systemDetail: 'c1 · VPS · Lab',
  factCount: 120,
  entityCount: 40,
  noteCount: 512,
  loopCount: 12,
  agents: [{ id: 'builder', name: 'Builder', role: 'Code & PR execution', status: 'running' }],
  recentRuns: [{ id: 'run-1', graph: 'pr-review-loop', status: 'done', updatedAt: '2026-12-10T12:00:00Z' }],
  infraNodes: [{ name: 'c1 Cluster', kind: 'Cluster', status: 'live', detail: '14 services', href: '/systems' }],
}

describe('Studio DnD pure tree & nav mutations (hub-workspace-doc.ts)', () => {
  const makeFixtureTree = (): HubBlock[] => [
    { id: 'b-hdr', type: 'PageHeader', props: { title: 'Overview' } },
    {
      id: 'b-cols',
      type: 'Columns',
      props: { columns: 2, gap: 'md' },
      slots: [
        [
          { id: 'c0-a', type: 'KpiStat', props: { label: 'Agents' } },
          { id: 'c0-b', type: 'DataTable', props: { title: 'Infra' } },
        ],
        [{ id: 'c1-a', type: 'MetricChart', props: { title: 'Load' } }],
      ],
    },
    { id: 'b-note', type: 'MarkdownNote', props: { title: 'Notes', body: 'Clean JSON' } },
  ]

  it('reorders top-level blocks with same-list index shift and preserves immutability', () => {
    const orig = makeFixtureTree()
    const snapshot = JSON.stringify(orig)

    // Move index 0 ('b-hdr') to pre-removal slot 2 (after 'b-cols', before 'b-note') -> lands at index 1
    const afterMid = moveBlockToTarget(orig, 'b-hdr', null, null, 2)
    expect(afterMid.map((b) => b.id)).toEqual(['b-cols', 'b-hdr', 'b-note'])
    expect(JSON.stringify(orig)).toBe(snapshot)

    // Move index 0 ('b-hdr') to pre-removal slot 3 (after 'b-note') -> lands at index 2
    const afterEnd = moveBlockToTarget(orig, 'b-hdr', null, null, 3)
    expect(afterEnd.map((b) => b.id)).toEqual(['b-cols', 'b-note', 'b-hdr'])

    // Move index 2 ('b-note') backward to slot 0 (before 'b-hdr') -> lands at index 0
    const beforeStart = moveBlockToTarget(orig, 'b-note', null, null, 0)
    expect(beforeStart.map((b) => b.id)).toEqual(['b-note', 'b-hdr', 'b-cols'])

    // Dropping a block before or immediately after itself is a no-op returning the exact input reference
    expect(moveBlockToTarget(orig, 'b-hdr', null, null, 0)).toBe(orig)
    expect(moveBlockToTarget(orig, 'b-hdr', null, null, 1)).toBe(orig)
    expect(moveBlockToTarget(orig, 'b-cols', null, null, 1)).toBe(orig)
    expect(moveBlockToTarget(orig, 'b-cols', null, null, 2)).toBe(orig)
  })

  it('moves blocks across Columns slots, from top-level into Columns, and out to top-level', () => {
    const orig = makeFixtureTree()
    const snapshot = JSON.stringify(orig)

    // Cross-column move: 'c0-a' from col 0 into col 1 after 'c1-a' (index 1)
    const crossCol = moveBlockToTarget(orig, 'c0-a', 'b-cols', 1, 1)
    const cols1 = crossCol.find((b) => b.id === 'b-cols')!
    expect(cols1.slots?.[0].map((b) => b.id)).toEqual(['c0-b'])
    expect(cols1.slots?.[1].map((b) => b.id)).toEqual(['c1-a', 'c0-a'])

    // Top-level into column 0 at index 1
    const intoCol = moveBlockToTarget(orig, 'b-note', 'b-cols', 0, 1)
    expect(intoCol.map((b) => b.id)).toEqual(['b-hdr', 'b-cols'])
    expect(intoCol.find((b) => b.id === 'b-cols')?.slots?.[0].map((b) => b.id)).toEqual(['c0-a', 'b-note', 'c0-b'])

    // Column child promoted to top-level index 0
    const toTop = moveBlockToTarget(orig, 'c1-a', null, null, 0)
    expect(toTop.map((b) => b.id)).toEqual(['c1-a', 'b-hdr', 'b-cols', 'b-note'])
    expect(toTop.find((b) => b.id === 'b-cols')?.slots?.[1]).toEqual([])

    expect(JSON.stringify(orig)).toBe(snapshot)
  })

  it('enforces cycle guard when moving a Columns block into itself or any nested descendant', () => {
    const nestedTree: HubBlock[] = [
      {
        id: 'outer-cols',
        type: 'Columns',
        props: { columns: 2, gap: 'md' },
        slots: [
          [
            {
              id: 'inner-cols',
              type: 'Columns',
              props: { columns: 2, gap: 'sm' },
              slots: [[{ id: 'leaf-kpi', type: 'KpiStat', props: { label: 'Leaf' } }], []],
            },
          ],
          [],
        ],
      },
    ]

    // Self-cycle refused
    expect(moveBlockToTarget(nestedTree, 'outer-cols', 'outer-cols', 0, 0)).toBe(nestedTree)
    expect(moveBlockToTarget(nestedTree, 'inner-cols', 'inner-cols', 1, 0)).toBe(nestedTree)

    // Ancestor-into-descendant cycle refused
    expect(moveBlockToTarget(nestedTree, 'outer-cols', 'inner-cols', 1, 0)).toBe(nestedTree)

    // Non-Columns target parent or missing blockId refused
    expect(moveBlockToTarget(nestedTree, 'inner-cols', 'leaf-kpi', 0, 0)).toBe(nestedTree)
    expect(moveBlockToTarget(nestedTree, 'missing-id', null, null, 0)).toBe(nestedTree)
  })

  it('inserts new palette blocks at exact top-level and column indices via insertBlockAtTarget', () => {
    const orig = makeFixtureTree()
    const newKpi: HubBlock = { id: 'new-kpi', type: 'KpiStat', props: { label: 'Latency' } }

    const topInserted = insertBlockAtTarget(orig, newKpi, null, null, 1)
    expect(topInserted.map((b) => b.id)).toEqual(['b-hdr', 'new-kpi', 'b-cols', 'b-note'])

    const colInserted = insertBlockAtTarget(orig, newKpi, 'b-cols', 0, 1)
    expect(colInserted.find((b) => b.id === 'b-cols')?.slots?.[0].map((b) => b.id)).toEqual([
      'c0-a',
      'new-kpi',
      'c0-b',
    ])
  })

  it('reorders moveNavItem within a group and moves items across drawers immutably', () => {
    // A frozen fixture (the v5 defaults), so the drawer ids below stay stable whatever the current defaults are.
    const orig: HubNavItem[] = LEGACY_V5_NAV_ITEMS.map((i) => ({ ...i }))
    const snapshot = JSON.stringify(orig)

    // Same-group reorder on 'core': ['home', 'chat', 'tasks', 'agents', 'dashboards']
    // Move 'home' (0) after 'tasks' (slot 3) -> ['chat', 'tasks', 'home', 'agents', 'dashboards']
    const reorderedCore = moveNavItem(orig, 'home', 'core', 3)
    expect(reorderedCore.filter((i) => i.group === 'core').map((i) => i.id)).toEqual([
      'chat',
      'tasks',
      'home',
      'agents',
      'dashboards',
    ])
    expect(moveNavItem(orig, 'home', 'core', 0)).toBe(orig)
    expect(moveNavItem(orig, 'home', 'core', 1)).toBe(orig)

    // Cross-group move: 'signals' from 'knowledge' into 'infra' at index 1 (between 'systems' and 'sandboxes')
    const crossMoved = moveNavItem(orig, 'signals', 'infra', 1)
    expect(crossMoved.filter((i) => i.group === 'infra').map((i) => i.id)).toEqual([
      'systems',
      'signals',
      'sandboxes',
      'connect-sys',
    ])
    expect(crossMoved.filter((i) => i.group === 'knowledge').some((i) => i.id === 'signals')).toBe(false)
    expect(crossMoved.find((i) => i.id === 'signals')?.group).toBe('infra')

    // Cross-group move into a brand-new empty drawer
    const intoEmptyDrawer = moveNavItem(orig, 'dictionary', 'custom-drawer', 0)
    expect(intoEmptyDrawer.filter((i) => i.group === 'custom-drawer').map((i) => i.id)).toEqual(['dictionary'])
    expect(JSON.stringify(orig)).toBe(snapshot)
  })
})

describe('Tutorial progress contract & TutorialHud rendering', () => {
  it('defines exact 4 steps per surface with <= 14-word prompts and required event names', () => {
    expect(TUTORIAL_STORAGE_KEY).toBe('hub_tutorial_progress_v1')
    expect(TUTORIAL_STEPS.studio).toHaveLength(4)
    expect(TUTORIAL_STEPS.chat).toHaveLength(4)

    expect(TUTORIAL_STEPS.studio.map((s) => s.event)).toEqual([
      'studio.palette-dropped',
      'studio.block-moved',
      'studio.columns-dropped',
      'studio.nav-moved',
    ])
    expect(TUTORIAL_STEPS.chat.map((s) => s.event)).toEqual([
      'chat.project-switched',
      'chat.room-created',
      'chat.mention-inserted',
      'chat.message-sent',
    ])

    for (const surface of ['studio', 'chat'] as const) {
      for (const step of TUTORIAL_STEPS[surface]) {
        const words = step.prompt.trim().split(/\s+/).filter(Boolean)
        expect(words.length, `${surface}:${step.id}`).toBeGreaterThan(0)
        expect(words.length, `${surface}:${step.id} <= 14 words`).toBeLessThanOrEqual(14)
      }
    }
  })

  it('applyTutorialEvent is pure and only advances the current step in strict order', () => {
    const p0 = emptyTutorialProgress()

    // Out-of-order studio step 3 or cross-surface chat event does not advance studio step 1
    expect(applyTutorialEvent(p0, 'studio', 'studio.columns-dropped')).toBe(p0)
    expect(applyTutorialEvent(p0, 'studio', 'chat.project-switched')).toBe(p0)

    const p1 = applyTutorialEvent(p0, 'studio', 'studio.palette-dropped')
    expect(p1.studio).toEqual([TUTORIAL_STEPS.studio[0].id])
    expect(p1.chat).toEqual([])
    expect(p0.studio).toEqual([])

    // Duplicate event for already-completed step 1 is a no-op
    expect(applyTutorialEvent(p1, 'studio', 'studio.palette-dropped')).toBe(p1)
    // Skipping step 2 to step 4 is refused
    expect(applyTutorialEvent(p1, 'studio', 'studio.nav-moved')).toBe(p1)

    const p2 = applyTutorialEvent(p1, 'studio', 'studio.block-moved')
    const p3 = applyTutorialEvent(p2, 'studio', 'studio.columns-dropped')
    const p4 = applyTutorialEvent(p3, 'studio', 'studio.nav-moved')
    expect(p4.studio).toEqual(TUTORIAL_STEPS.studio.map((s) => s.id))
    expect(applyTutorialEvent(p4, 'studio', 'studio.nav-moved')).toBe(p4)
  })

  it('persists, recovers from corrupt storage, and emits hub-tutorial CustomEvents safely', () => {
    // SSR (no window) is safe no-op
    expect(() => emitTutorialEvent('studio.palette-dropped')).not.toThrow()
    expect(readTutorialProgress()).toEqual({ studio: [], chat: [] })

    const prevWindow = (globalThis as { window?: unknown }).window
    const mem = new Map<string, string>()
    const received: string[] = []
    const target = new EventTarget()

    try {
      ;(globalThis as { window?: unknown }).window = {
        localStorage: {
          getItem: (k: string) => mem.get(k) ?? null,
          setItem: (k: string, v: string) => {
            mem.set(k, v)
          },
        },
        dispatchEvent: (ev: Event) => target.dispatchEvent(ev),
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
      }

      target.addEventListener('hub-tutorial', (ev) => {
        const detail = (ev as CustomEvent<{ event?: string }>).detail
        if (detail?.event) received.push(detail.event)
      })

      // Corrupt JSON & invalid payloads fall back cleanly
      mem.set(TUTORIAL_STORAGE_KEY, '{corrupt-json')
      expect(readTutorialProgress()).toEqual({ studio: [], chat: [] })
      mem.set(TUTORIAL_STORAGE_KEY, JSON.stringify({ studio: [42, 'unknown-id'], chat: 'bad' }))
      expect(readTutorialProgress()).toEqual({ studio: [], chat: [] })

      // Valid write + read round-trip
      const next = applyTutorialEvent(emptyTutorialProgress(), 'chat', 'chat.project-switched')
      writeTutorialProgress(next)
      expect(readTutorialProgress()).toEqual({
        studio: [],
        chat: [TUTORIAL_STEPS.chat[0].id],
      })

      emitTutorialEvent('studio.palette-dropped')
      expect(received).toEqual(['studio.palette-dropped'])
    } finally {
      if (prevWindow === undefined) {
        delete (globalThis as { window?: unknown }).window
      } else {
        ;(globalThis as { window?: unknown }).window = prevWindow
      }
    }
  })

  it('renders TutorialHud closed by default with "Guide · 0/4" and mounts inline grid + right widget drawer', () => {
    const studioHudHtml = html(createElement(TutorialHud, { surface: 'studio' }))
    expect(studioHudHtml).toContain('Guide · 0/4')
    expect(studioHudHtml).toContain('aria-expanded="false"')
    expect(studioHudHtml).not.toContain('hub-tutorial-panel-studio')

    const chatHudHtml = html(createElement(TutorialHud, { surface: 'chat' }))
    expect(chatHudHtml).toContain('Guide · 0/4')

    const gridHtml = html(createElement(HubInlineWidgetGrid, {
      page: { id: 'home', slug: 'home', name: 'Home', kind: 'home', blocks: [] },
      liveData: STUDIO_LIVE_DATA,
      editable: true,
    }))
    expect(gridHtml).toContain('data-testid="hub-inline-widget-grid"')

    const drawerHtml = html(createElement(RightWidgetDrawer, { pageId: 'home', onClose: () => {} }))
    expect(drawerHtml).toContain('data-testid="drawer-add-KpiStat"')

    // Verify visible insertion indicators render on active dropIndicator in HubBlockRenderer
    const editWithIndicator: BlockEditCallbacks = {
      selectedId: null,
      onSelect: () => {},
      onMove: () => {},
      onDuplicate: () => {},
      onDelete: () => {},
      onAddInColumn: () => {},
      dropIndicator: { kind: 'slot', parentId: 'cols-test', colIndex: 1, targetIndex: 0 },
    }
    const colsHtml = html(
      createElement(HubBlockRenderer, {
        block: { id: 'cols-test', type: 'Columns', props: { columns: 2, gap: 'md' }, slots: [[], []] },
        liveData: STUDIO_LIVE_DATA,
        edit: editWithIndicator,
      }),
    )
    expect(colsHtml).toContain('data-studio-column-slot="cols-test:1"')
    expect(colsHtml).toContain('data-testid="drop-indicator-slot-cols-test-1"')

    // Verify DataTransfer payload decoding
    const fakeDt = {
      getData: (mime: string) =>
        mime === STUDIO_BLOCK_DRAG_MIME ? JSON.stringify({ kind: 'palette', blockType: 'KpiStat' }) : '',
    } as unknown as DataTransfer
    expect(parseStudioDragPayload(fakeDt)).toEqual({ kind: 'palette', blockType: 'KpiStat' })
  })

  it('enforces zero hex color literals and zero private leaks across Studio DnD & Tutorial HUD files', () => {
    const leakRe = new RegExp(
      [
        '/' + 'Users/',
        'agent-' + 'notebook',
        '~/\\.hermes',
        'hill90\\.com',
        'ts\\.net',
        '\\b10\\.\\d+\\.\\d+\\.\\d+',
        '\\b100\\.\\d+\\.\\d+\\.\\d+',
        '\\b192\\.168\\.\\d+\\.\\d+',
        '\\bJon\\b',
      ].join('|'),
    )
    const studioFiles = [
      'src/lib/hub-workspace-doc.ts',
      'src/lib/tutorial-progress.ts',
      'src/components/studio/TutorialHud.tsx',
      'src/components/studio/HubInlineWidgetGrid.tsx',
      'src/components/studio/RightWidgetDrawer.tsx',
      'src/components/studio/HubBlockRenderer.tsx',
      'src/components/studio/HubWorkspaceProvider.tsx',
    ]
    for (const file of studioFiles) {
      const content = src(file)
      expect(content, `${file} hex check`).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
      expect(leakRe.test(content), `${file} leak check`).toBe(false)
    }
  })
})

describe('Projects -> Coordinators -> Multi-Agent Topic Rooms & Proxy Contract (PR #112)', () => {
  const RAW_KEY = 'sk-ant-api03-' + 'Rm8'.repeat(20)
  const T = '2026-12-12T09:00:00.000000+00:00'
  const ROOM_ID = 'ct-0123456789abcdef01234567'
  const PARENT_ID = 'ct-fedcba9876543210fedcba98'

  it('workbench-chat.ts validates and passes through project_id, mode, parent_thread_id, participants, sender_agent_id, and idempotency_key', () => {
    const checked = checkChat({
      agent_id: 'reviewer',
      thread_id: ROOM_ID,
      project_id: 'central-hub-app',
      mode: 'room',
      parent_thread_id: PARENT_ID,
      participants: ['coordinator', 'builder', 'reviewer'],
      sender_agent_id: 'coordinator',
      idempotency_key: 'turn-room-1',
      messages: [{ role: 'user', content: '@reviewer verify diff' }],
    })
    expect(checked).toMatchObject({
      agent_id: 'reviewer',
      thread_id: ROOM_ID,
      project_id: 'central-hub-app',
      mode: 'room',
      parent_thread_id: PARENT_ID,
      participants: ['coordinator', 'builder', 'reviewer'],
      sender_agent_id: 'coordinator',
      idempotency_key: 'turn-room-1',
    })

    expect(() =>
      checkChat({
        agent_id: 'reviewer',
        mode: 'invalid',
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).toThrow()
    expect(() =>
      checkChat({
        agent_id: 'reviewer',
        idempotency_key: RAW_KEY.slice(0, 48),
        messages: [{ role: 'user', content: 'hi' }],
      }),
    ).toThrow()

    expect(
      checkThreadCreate({
        agent_id: 'coordinator',
        title: '#pr-112-rooms',
        project_id: 'central-hub-app',
        mode: 'room',
        parent_thread_id: PARENT_ID,
        participants: ['coordinator', 'builder', 'coordinator'],
      }),
    ).toEqual({
      agent_id: 'coordinator',
      title: '#pr-112-rooms',
      project_id: 'central-hub-app',
      mode: 'room',
      parent_thread_id: PARENT_ID,
      participants: ['coordinator', 'builder'],
    })

    expect(
      checkThreadPatch({
        project_id: 'central-hub',
        mode: 'room',
        parent_thread_id: null,
        participants: ['coordinator', 'reviewer'],
      }),
    ).toEqual({
      project_id: 'central-hub',
      mode: 'room',
      parent_thread_id: null,
      participants: ['coordinator', 'reviewer'],
    })

    expect(checkThreadQuery(new URLSearchParams('project_id=central-hub-app&mode=room&limit=50'))).toBe(
      '?project_id=central-hub-app&mode=room&limit=50',
    )
    expect(() => checkThreadQuery(new URLSearchParams('mode=broadcast'))).toThrow()

    const validThread = {
      thread_id: ROOM_ID,
      agent_id: 'coordinator',
      title: '#pr-112-rooms',
      task_id: null,
      run_id: null,
      archived: false,
      message_count: 4,
      last_message_at: T,
      created_at: T,
      updated_at: T,
      project_id: 'central-hub-app',
      mode: 'room',
      parent_thread_id: PARENT_ID,
      participants: ['coordinator', 'web:operator', 'reviewer'],
    }
    expect(threadOut(validThread)).toEqual(validThread)
    expect(threadOut({ ...validThread, mode: 'unknown' })).toBeNull()
    expect(threadOut({ ...validThread, participants: [RAW_KEY.slice(0, 40)] })).toBeNull()

    const validMsg = {
      message_id: 'cm-111122223333444455556666',
      thread_id: ROOM_ID,
      seq: 2,
      role: 'assistant',
      status: 'ok',
      content: 'Reviewed cleanly.',
      provider_id: 'openai',
      model_id: 'gpt-6-sol',
      usage_id: '9',
      tokens_in: 80,
      tokens_out: 24,
      cost_usd: '0.000400',
      created_at: T,
      metadata: { finish_reason: 'stop', redacted: false },
      sender_agent_id: 'reviewer',
      idempotency_key: 'turn-room-1',
    }
    expect(messageOut(validMsg)).toMatchObject({
      sender_agent_id: 'reviewer',
      idempotency_key: 'turn-room-1',
    })
    expect(messageOut({ ...validMsg, idempotency_key: RAW_KEY.slice(0, 40) })).toBeNull()

    const turnOut = chatOut({
      agent_id: 'reviewer',
      agent_name: 'Reviewer',
      provider_id: 'openai',
      provider_name: 'OpenAI',
      provider_kind: 'openai',
      model_id: 'gpt-6-sol',
      reply: 'PASS',
      reply_truncated: false,
      finish_reason: 'stop',
      tokens_in: 50,
      tokens_out: 10,
      cost_usd: '0.000200',
      latency_ms: 15,
      usage_recorded: true,
      truncated: false,
      thread_id: ROOM_ID,
      user_message_id: 'cm-aaaaaaaaaaaaaaaaaaaaaaaa',
      assistant_message_id: 'cm-bbbbbbbbbbbbbbbbbbbbbbbb',
      thread_created: false,
      history_recorded: true,
      usage_id: '9',
      sender_agent_id: 'coordinator',
      idempotency_key: 'turn-room-1',
      idempotent_replay: true,
    })
    expect(turnOut).toMatchObject({
      sender_agent_id: 'coordinator',
      idempotency_key: 'turn-room-1',
      idempotent_replay: true,
    })
  })

  it('groups threads by project into Coordinator, Multi-Agent Rooms, and 1:1 Sessions and routes @agent mentions', () => {
    const items = [
      { id: 'c1', agentId: 'coordinator', mode: 'direct' as const, projectId: 'central-hub-app' },
      { id: 'r1', agentId: 'coordinator', mode: 'room' as const, projectId: 'central-hub-app' },
      { id: 'd1', agentId: 'builder', mode: 'direct' as const, projectId: 'central-hub-app' },
      { id: 'r2', agentId: 'reviewer', mode: 'room' as const, projectId: 'central-hub' },
    ]
    expect(collectProjectIds(items, ['ops-core'])).toEqual([
      'general',
      'central-hub',
      'central-hub-app',
      'ops-core',
    ])
    expect(isCoordinatorAgent({ id: 'coordinator', role: 'Orchestration' })).toBe(true)
    expect(isCoordinatorAgent({ id: 'lead', role: 'Project Coordinator' })).toBe(true)
    expect(isCoordinatorAgent({ id: 'builder', role: 'Code execution' })).toBe(false)

    const coordinatorIds = new Set(['coordinator'])
    const appGrouped = groupThreadsBySection(items, (x) => x, {
      activeProject: 'central-hub-app',
      coordinatorIds,
    })
    expect(appGrouped.coordinator.map((x) => x.id)).toEqual(['c1'])
    expect(appGrouped.rooms.map((x) => x.id)).toEqual(['r1'])
    expect(appGrouped.direct.map((x) => x.id)).toEqual(['d1'])

    const allGrouped = groupThreadsBySection(items, (x) => x, {
      activeProject: 'all',
      coordinatorIds,
    })
    expect(allGrouped.rooms.map((x) => x.id)).toEqual(['r1', 'r2'])

    expect(normalizeRoomTopicTitle('pr-112-dnd', 'central-hub-app')).toBe('#pr-112-dnd')
    expect(normalizeRoomTopicTitle('#already-prefixed', 'central-hub-app')).toBe('#already-prefixed')
    expect(extractMentionedAgentId('Please ask @reviewer to verify @builder diff', ['builder', 'reviewer'])).toBe(
      'reviewer',
    )
    expect(insertAgentMention('Check the migration', 'reviewer')).toBe('Check the migration @reviewer ')
    expect(insertAgentMention('Check @reviewer already', 'reviewer')).toBe('Check @reviewer already')

    const idem = mintTurnIdempotencyKey(ROOM_ID, 3, 1700000000000)
    const built = buildChatRequestBody({
      agentId: 'reviewer',
      history: [],
      nextText: '@reviewer verify',
      projectId: 'central-hub-app',
      mode: 'room',
      idempotencyKey: idem,
    })
    expect(() => checkChat(built as unknown as Record<string, unknown>)).not.toThrow()
    expect(built).toMatchObject({
      agent_id: 'reviewer',
      project_id: 'central-hub-app',
      mode: 'room',
      idempotency_key: idem,
    })
    expect(projectThreadsQuery({ projectId: 'central-hub-app', mode: 'room', includeArchived: true })).toBe(
      '/api/v1/workbench/chat/threads?project_id=central-hub-app&mode=room&include_archived=true',
    )

    // Local room auto-merges participants and maps sender_agent_id rows cleanly
    const localRoom = createLocalThread('coordinator', 'Coordinator', new Date(T), 'local-room-1', {
      projectId: 'central-hub-app',
      mode: 'room',
      title: '#pr-112',
    })
    const updatedRooms = appendLocalMessages(
      [localRoom],
      'local-room-1',
      [
        { id: 'u1', who: 'user', sender: 'You', text: '@reviewer check', ts: '09:00', actor: 'web:operator' },
        { id: 'a1', who: 'agent', sender: 'Reviewer', text: 'PASS', ts: '09:01', senderAgentId: 'reviewer' },
      ],
      'Reviewer',
    )
    expect(updatedRooms[0].participants).toEqual(['coordinator', 'web:operator', 'reviewer'])

    const mappedRow = messageFromThreadRow(
      {
        message_id: 'cm-111122223333444455556666',
        thread_id: ROOM_ID,
        seq: 2,
        role: 'assistant',
        status: 'ok',
        content: 'Verified.',
        provider_id: null,
        model_id: null,
        usage_id: null,
        tokens_in: 0,
        tokens_out: 0,
        cost_usd: null,
        created_at: T,
        sender_agent_id: 'reviewer',
        metadata: { redacted: false },
      } satisfies WbChatThreadMessage,
      'Coordinator',
      (id) => (id === 'reviewer' ? 'Code Reviewer' : undefined),
    )
    expect(mappedRow.sender).toBe('Code Reviewer')
    expect(mappedRow.senderAgentId).toBe('reviewer')
  })

  it('renders TinkerChat with Project Switcher, Channels/Direct Messages sections, @agent chips, sender badges, and TutorialHud', () => {
    const rendered = html(
      createElement(TinkerChat, {
        agents: [
          { id: 'coordinator', name: 'Coordinator', role: 'Project coordinator', model: 'claude-subscription', status: 'online' },
          { id: 'builder', name: 'Builder', role: 'Code execution', model: 'claude-subscription', status: 'online' },
          { id: 'reviewer', name: 'Reviewer', role: 'Diff review', model: 'codex-plus', status: 'idle' },
        ],
        initialAgent: 'coordinator',
        liveControl: false,
        initialMessages: [
          { id: 'u-1', who: 'user', sender: 'You', text: '@reviewer inspect the room schema', ts: '09:00' },
          {
            id: 'a-1',
            who: 'agent',
            sender: 'Reviewer',
            senderAgentId: 'reviewer',
            text: 'Schema and partial unique index look clean.',
            ts: '09:01',
          },
        ],
      }),
    )

    expect(rendered).toContain('data-testid="chat-project-switcher"')
    expect(rendered).toContain('All Projects')
    expect(rendered).toContain('data-testid="open-new-room-modal"')
    expect(rendered).toContain('data-testid="rail-section-channels"')
    expect(rendered).toContain('>Channels</span>')
    expect(rendered).toContain('data-testid="new-channel-btn"')
    expect(rendered).toContain('data-testid="rail-section-direct"')
    expect(rendered).toContain('>Direct Messages</span>')
    expect(rendered).toContain('data-testid="new-chat-btn"')
    // The pre-baked 1:1 roster is gone: no forced per-agent DM rows, no picker until opened.
    expect(rendered).not.toContain('1:1 Agent Channels')
    expect(rendered).not.toContain('data-testid="new-chat-picker"')
    expect(rendered).not.toContain('Multi-Agent Rooms')
    expect(rendered).not.toContain('1:1 Sessions')
    expect(rendered).toContain('data-testid="composer-mention-chips"')
    expect(rendered).toContain('@reviewer')
    expect(rendered).toContain('data-testid="msg-sender-agent"')
    expect(rendered).toContain('data-testid="tutorial-hud-chat"')
    expect(rendered).toContain('Guide · 0/4')
  })
})
