'use client'
import Link from 'next/link'
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  AtSign,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Copy,
  FileCode2,
  FolderKanban,
  GitFork,
  Hand,
  Hash,
  MessageSquare,
  Monitor,
  PanelLeft,
  Pause,
  Pencil,
  Pin,
  PinOff,
  Play,
  Plus,
  Search,
  Send,
  Terminal,
  Trash2,
  Users,
  Workflow,
  X,
} from 'lucide-react'
import {
  APPROVALS_API,
  APPROVAL_STATUS_LABELS,
  approvalPath,
  type Approval,
  type ApprovalStatus,
} from '@/lib/approvals'
import {
  buildChatApprovalDecisionBody,
  detectMessageSurface,
  formatApprovalDecisionError,
  formatSurfaceLabel,
  normalizePendingApprovals,
  summarizeThreadSurfaces,
  type PendingApprovalItem,
} from '@/lib/chat-surface-helpers'
import {
  JOB_DONE,
  JOB_POLL_MAX,
  JOB_POLL_MS,
  harnessJobPath,
  pendingText,
  type JobStatus,
  type WbHarnessJob,
} from '@/lib/acpx'
import {
  projectThreadsQuery,
  threadPath,
  type WbChatThread,
  type WbChatThreadDetail,
  type WbChatThreadList,
} from '@/lib/chat-threads'
import {
  PINS_KEY,
  arrangeThreads,
  hasDefaultTitle,
  readPins,
  threadTitle,
  titleFromPrompt,
  togglePin,
} from '@/lib/chat-workspace'
import {
  ALL_PROJECTS_FILTER,
  CHAT_THREADS_API_PATH,
  DEFAULT_CHAT_PROJECT,
  PROJECT_SLUG_RE,
  appendLocalMessages,
  buildChatRequestBody,
  collectProjectIds,
  countRealMessages,
  createLocalThread,
  deleteLocalThread,
  extractMentionedAgentId,
  filterAndSortLocalThreads,
  formatChatErrorMessage,
  formatMsgTime,
  formatThreadTime,
  groupThreadsBySection,
  insertAgentMention,
  isCoordinatorAgent,
  isServerThreadId,
  localThreadsStorageKey,
  makeWelcomeMessage,
  messageFromChatResult,
  messageFromHarnessJob,
  messageFromThreadRow,
  mintTurnIdempotencyKey,
  normalizeRoomTopicTitle,
  parseChatApiResponse,
  readLocalThreads,
  renameLocalThread,
  toggleArchiveLocalThread,
  togglePinLocalThread,
  type LocalChatThread,
  type TinkerChatMsg,
} from '@/lib/tinker-chat-state'
import { emitTutorialEvent } from '@/lib/tutorial-progress'
import { RichMessage } from './ChatWorkspace'
import { useHubWorkspace } from './studio/HubWorkspaceProvider'
import { TutorialHud } from './studio/TutorialHud'
import { LiveLoopOverlay } from './LiveLoopOverlay'

export interface ChatAgentItem {
  id: string
  name: string
  role: string
  model: string
  fallbackModel?: string
  status: 'online' | 'idle'
}

interface PendingHarnessJob {
  jobId: string
  harness: string
  status: JobStatus
  worker: string | null
  note: string | null
  agentId: string
  threadId: string | null
}

const DEFAULT_AGENTS: ChatAgentItem[] = [
  { id: 'builder', name: 'Builder', role: 'Code & PR execution', model: 'claude-subscription', status: 'online' },
  { id: 'coordinator', name: 'Coordinator', role: 'Project coordinator & room orchestration', model: 'claude-subscription', status: 'online' },
  { id: 'operator', name: 'Operator', role: 'c1, VPS & Proxmox ops', model: 'claude-subscription', status: 'idle' },
  { id: 'planner', name: 'Planner', role: 'Specs & task breakdown', model: 'claude-subscription', status: 'idle' },
  { id: 'researcher', name: 'Researcher', role: 'Docs & evidence audit', model: 'claude-subscription', status: 'idle' },
  { id: 'reviewer', name: 'Reviewer', role: 'Diff & security check', model: 'codex-plus', status: 'idle' },
  { id: 'synthesizer', name: 'Synthesizer', role: 'Summaries & notebook', model: 'claude-subscription', status: 'idle' },
]

const FALLBACK_MODELS: Array<{ id: string; label: string }> = [
  { id: 'claude-subscription', label: 'Claude (acpx)' },
  { id: 'codex-plus', label: 'Codex Plus' },
  { id: 'omniroute-fast', label: 'OmniRoute Fast' },
]

const WRITE_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  'X-Central-Hub-Action': '1',
}

function makeOfflineSandboxReply(agentName: string, modelChoice: string, text: string): string {
  const safePrompt = text.replace(/`/g, "'").slice(0, 140)
  return [
    `**Local Sandbox Preview** · \`${agentName}\` (\`${modelChoice}\`)`,
    '',
    `Received: \`${safePrompt}${text.length > 140 ? '…' : ''}\``,
    '',
    '- Live turns route through `POST /api/v1/workbench/chat` on `loop-engine`.',
    '- Multi-thread history in sandbox mode is persisted in this browser per workspace.',
  ].join('\n')
}

export function TinkerChat({
  agents,
  initialAgent,
  initialThread,
  availableModels = [],
  initialMessages,
  initialPendingApprovals,
  workspaceId,
  liveControl,
}: {
  agents: ChatAgentItem[]
  initialAgent?: string
  initialThread?: string
  availableModels?: string[]
  initialMessages?: TinkerChatMsg[]
  initialPendingApprovals?: readonly (PendingApprovalItem | Approval)[]
  workspaceId?: string
  liveControl: boolean
}) {
  const { doc } = useHubWorkspace()
  const roster = agents.length > 0 ? agents : DEFAULT_AGENTS
  const initialSelectedAgent =
    roster.find((a) => a.id === initialAgent) ?? roster[0]

  const [selectedId, setSelectedId] = useState(initialSelectedAgent.id)
  const [modelChoice, setModelChoice] = useState(initialSelectedAgent.model)
  const [mode, setMode] = useState<'focus' | 'stage'>('stage')
  const [mobilePane, setMobilePane] = useState<'chat' | 'stage' | 'channels'>('chat')
  const [stageTab, setStageTab] = useState<'vnc' | 'terminal' | 'diff' | 'loop'>('vnc')
  const [showThreads, setShowThreads] = useState(true)
  const [stagePct, setStagePct] = useState(56)
  const splitRef = useRef<HTMLDivElement>(null)
  const draggingRef = useRef(false)
  const streamRef = useRef<HTMLDivElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)

  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [paused, setPaused] = useState(false)
  const [takingControl, setTakingControl] = useState(false)
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null)

  // Shared thread rail search / archive / inline rename / project & room modal state
  const [threadQuery, setThreadQuery] = useState('')
  const [showArchived, setShowArchived] = useState(false)
  const [editingThreadId, setEditingThreadId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [railNote, setRailNote] = useState<string | null>(null)
  const [activeProject, setActiveProject] = useState<string>(ALL_PROJECTS_FILTER)
  const [customProjects, setCustomProjects] = useState<string[]>([])
  const [newModalOpen, setNewModalOpen] = useState(false)
  const [modalMode, setModalMode] = useState<'room' | 'direct'>('room')
  const [modalProject, setModalProject] = useState<string>(DEFAULT_CHAT_PROJECT)
  const [modalTitle, setModalTitle] = useState('')
  const [modalAgentId, setModalAgentId] = useState(initialSelectedAgent.id)
  const [modalForkParent, setModalForkParent] = useState(false)
  const [modalError, setModalError] = useState<string | null>(null)

  // Local (offline / fallback) multi-thread state persisted per workspace
  const resolvedWorkspaceId = workspaceId || doc.pages?.[0]?.id || 'default'
  const storageKey = localThreadsStorageKey(resolvedWorkspaceId)

  const [localThreads, setLocalThreads] = useState<LocalChatThread[]>(() => {
    const base = createLocalThread(
      initialSelectedAgent.id,
      initialSelectedAgent.name,
      new Date('2026-01-01T00:00:00.000Z'),
      'local-initial',
    )
    if (initialMessages && initialMessages.length > 0) {
      base.messages = initialMessages
    }
    return [base]
  })
  const [activeLocalId, setActiveLocalId] = useState<string>('local-initial')
  const [localHydrated, setLocalHydrated] = useState(false)

  // Live loop-engine threads state (Specs 0043, 0044, 0083)
  const [liveFallback, setLiveFallback] = useState(false)
  const [allServerThreads, setAllServerThreads] = useState<WbChatThread[] | undefined>(undefined)
  const [serverMessagesByThread, setServerMessagesByThread] = useState<Record<string, TinkerChatMsg[]>>(() =>
    initialMessages && initialMessages.length > 0
      ? { [`draft:${initialSelectedAgent.id}`]: initialMessages }
      : {},
  )
  const [activeServerThreadId, setActiveServerThreadId] = useState<string | null>(() =>
    initialThread && isServerThreadId(initialThread) ? initialThread : null,
  )
  const [loadingThreadId, setLoadingThreadId] = useState<string | null>(null)
  const [serverPins, setServerPins] = useState<string[]>([])
  const [pendingJob, setPendingJob] = useState<PendingHarnessJob | null>(null)
  const [pendingApprovals, setPendingApprovals] = useState<PendingApprovalItem[]>(() =>
    normalizePendingApprovals(initialPendingApprovals),
  )
  const [approvalsOpen, setApprovalsOpen] = useState<boolean>(
    () => normalizePendingApprovals(initialPendingApprovals).length > 0,
  )
  const [approvalBusy, setApprovalBusy] = useState<string | null>(null)
  const [approvalNotice, setApprovalNotice] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null)

  const mountedRef = useRef(true)
  const sendInFlightRef = useRef(false)
  const hasPendingJobRef = useRef(false)
  const openThreadAbortRef = useRef<AbortController | null>(null)
  const threadsReqSeqRef = useRef(0)
  const msgsReqSeqRef = useRef<Record<string, number>>({})
  const activeViewRef = useRef<{ agentId: string; serverThreadId: string | null }>({
    agentId: initialSelectedAgent.id,
    serverThreadId: initialThread && isServerThreadId(initialThread) ? initialThread : null,
  })

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      openThreadAbortRef.current?.abort()
    }
  }, [])

  useEffect(() => {
    if (!newModalOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        setNewModalOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [newModalOpen])

  hasPendingJobRef.current = pendingJob !== null

  const useLiveThreads = liveControl && !liveFallback
  const agent = roster.find((a) => a.id === selectedId) ?? roster[0]
  const agentById = useCallback(
    (id: string) => roster.find((a) => a.id === id) ?? roster[0],
    [roster],
  )
  const resolveKnownAgentName = useCallback(
    (id: string) => roster.find((a) => a.id === id)?.name,
    [roster],
  )
  const coordinatorAgents = useMemo(() => roster.filter((a) => isCoordinatorAgent(a)), [roster])
  const coordinatorIds = useMemo(() => new Set(coordinatorAgents.map((a) => a.id)), [coordinatorAgents])
  const directRoster = useMemo(() => roster.filter((a) => !coordinatorIds.has(a.id)), [roster, coordinatorIds])

  activeViewRef.current = { agentId: agent.id, serverThreadId: activeServerThreadId }
  const activeServerThread = useMemo(() => {
    const list = allServerThreads ?? []
    return activeServerThreadId ? list.find((t) => t.thread_id === activeServerThreadId) ?? null : null
  }, [allServerThreads, activeServerThreadId])

  const activeLocalThread = useMemo(() => {
    return localThreads.find((t) => t.id === activeLocalId) ?? localThreads[0] ?? null
  }, [localThreads, activeLocalId])

  const isActiveRoom = useLiveThreads
    ? activeServerThread?.mode === 'room'
    : activeLocalThread?.mode === 'room'
  const activeThreadProject = useLiveThreads
    ? activeServerThread?.project_id ?? (activeProject !== ALL_PROJECTS_FILTER ? activeProject : DEFAULT_CHAT_PROJECT)
    : activeLocalThread?.projectId ?? (activeProject !== ALL_PROJECTS_FILTER ? activeProject : DEFAULT_CHAT_PROJECT)
  const activeParentThreadId = useLiveThreads
    ? activeServerThread?.parent_thread_id ?? null
    : activeLocalThread?.parentThreadId ?? null
  const activeParticipants = useMemo(() => {
    const raw = useLiveThreads ? activeServerThread?.participants : activeLocalThread?.participants
    if (raw && raw.length > 0) return raw
    return isActiveRoom ? [agent.id] : []
  }, [useLiveThreads, activeServerThread, activeLocalThread, isActiveRoom, agent.id])

  const projectOptions = useMemo(
    () => collectProjectIds([...(allServerThreads ?? []), ...localThreads], customProjects),
    [allServerThreads, localThreads, customProjects],
  )

  const serverDraftKey = `draft:${agent.id}`
  const activeMessages: TinkerChatMsg[] = useMemo(() => {
    if (useLiveThreads) {
      const key = activeServerThreadId ?? serverDraftKey
      const list = serverMessagesByThread[key]
      if (list && list.length > 0) return list
      if (activeServerThreadId && loadingThreadId === activeServerThreadId) return []
      return [makeWelcomeMessage(agent.name)]
    }
    return activeLocalThread?.messages ?? [makeWelcomeMessage(agent.name)]
  }, [
    useLiveThreads,
    activeServerThreadId,
    serverDraftKey,
    serverMessagesByThread,
    loadingThreadId,
    agent.name,
    activeLocalThread,
  ])

  const isActiveArchived = useLiveThreads
    ? Boolean(activeServerThread?.archived)
    : Boolean(activeLocalThread?.archived)

  const modelOptions = useMemo(() => {
    const seen = new Set<string>()
    const opts: Array<{ id: string; label: string }> = []
    const add = (id: string | undefined, suffix?: string) => {
      if (!id || seen.has(id)) return
      seen.add(id)
      const known = FALLBACK_MODELS.find((m) => m.id === id)
      const baseLabel = known ? known.label : id
      opts.push({ id, label: suffix ? `${baseLabel} (${suffix})` : baseLabel })
    }
    add(agent.model, agent.fallbackModel ? 'primary' : undefined)
    add(agent.fallbackModel, 'fallback')
    for (const m of availableModels) add(m)
    if (!liveControl || opts.length === 0) {
      for (const m of FALLBACK_MODELS) add(m.id)
    }
    if (modelChoice && !seen.has(modelChoice)) add(modelChoice)
    return opts
  }, [agent.model, agent.fallbackModel, availableModels, liveControl, modelChoice])

  // Hydrate pins & local threads on client mount (keeps SSR deterministic)
  useEffect(() => {
    try {
      setServerPins(readPins(window.localStorage.getItem(PINS_KEY)))
    } catch {
      /* ignore storage errors */
    }
  }, [])

  useEffect(() => {
    try {
      const saved = readLocalThreads(window.localStorage.getItem(storageKey))
      if (saved.length > 0) {
        setLocalThreads(saved)
        const preferred =
          saved.find((t) => !t.archived && t.agentId === initialSelectedAgent.id) ??
          saved.find((t) => !t.archived) ??
          saved[0]
        setActiveLocalId(preferred.id)
      }
    } catch {
      /* ignore storage errors */
    } finally {
      setLocalHydrated(true)
    }
  }, [storageKey, initialSelectedAgent.id])

  // Persist local threads to localStorage whenever they change after hydration
  useEffect(() => {
    if (!localHydrated) return
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(localThreads))
    } catch {
      /* ignore quota/private-mode errors */
    }
  }, [localHydrated, storageKey, localThreads])

  // Auto-scroll chat stream to newest message
  const activeThreadKey = useLiveThreads ? activeServerThreadId ?? serverDraftKey : activeLocalId
  useEffect(() => {
    const el = streamRef.current
    if (el) el.scrollTo({ top: el.scrollHeight })
  }, [activeMessages.length, sending, pendingJob?.status, pendingJob?.note, activeThreadKey])

  const syncUrlParams = useCallback((agentId: string, threadId: string | null) => {
    if (typeof window === 'undefined') return
    try {
      const u = new URL(window.location.href)
      u.searchParams.set('agent', agentId)
      if (threadId && isServerThreadId(threadId)) u.searchParams.set('thread', threadId)
      else u.searchParams.delete('thread')
      window.history.replaceState(null, '', u.pathname + u.search)
    } catch {
      /* ignore */
    }
  }, [])

  // --- Live threads API helpers ---
  const fetchServerThreads = useCallback(
    async (_agentId: string, includeArchived: boolean, signal?: AbortSignal) => {
      const seq = threadsReqSeqRef.current + 1
      threadsReqSeqRef.current = seq
      const isStale = () => !mountedRef.current || signal?.aborted || threadsReqSeqRef.current !== seq
      try {
        const res = await fetch(projectThreadsQuery({ includeArchived }), {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal,
        })
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (isStale()) return null
        if (res.ok && data.ok === true && data.result) {
          const list = (data.result as WbChatThreadList).threads ?? []
          setAllServerThreads(list)
          setRailNote(null)
          return list
        }
        if (res.status === 503 || res.status === 401 || res.status === 403) {
          setLiveFallback(true)
          setRailNote('Live threads unavailable — using local browser threads.')
          return null
        }
        setRailNote(typeof data.error === 'string' ? data.error : 'Could not load threads.')
        return null
      } catch {
        if (isStale()) return null
        setLiveFallback(true)
        setRailNote('Could not reach threads API — using local browser threads.')
        return null
      }
    },
    [],
  )

  const fetchServerThreadMessages = useCallback(
    async (threadId: string, agentName: string, signal?: AbortSignal) => {
      const seq = (msgsReqSeqRef.current[threadId] ?? 0) + 1
      msgsReqSeqRef.current[threadId] = seq
      const isStale = () => !mountedRef.current || signal?.aborted || msgsReqSeqRef.current[threadId] !== seq
      setLoadingThreadId(threadId)
      try {
        const res = await fetch(threadPath(threadId), {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
          signal,
        })
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (isStale()) return
        if (res.ok && data.ok === true && data.result) {
          const detail = data.result as WbChatThreadDetail
          const mapped = detail.messages.map((m) => messageFromThreadRow(m, agentName, resolveKnownAgentName))
          setServerMessagesByThread((prev) => ({ ...prev, [threadId]: mapped }))
          if (detail.thread) {
            setAllServerThreads((prev) =>
              prev
                ? prev.some((x) => x.thread_id === detail.thread.thread_id)
                  ? prev.map((x) => (x.thread_id === detail.thread.thread_id ? detail.thread : x))
                  : [detail.thread, ...prev]
                : [detail.thread],
            )
          }
          setRailNote(null)
        } else {
          setRailNote(typeof data.error === 'string' ? data.error : 'Could not read thread history.')
        }
      } catch {
        if (isStale()) return
        setRailNote('Could not reach threads API to read messages.')
      } finally {
        if (mountedRef.current && msgsReqSeqRef.current[threadId] === seq) {
          setLoadingThreadId((cur) => (cur === threadId ? null : cur))
        }
      }
    },
    [resolveKnownAgentName],
  )

  // Load workspace live threads across projects and rooms when liveControl is enabled
  useEffect(() => {
    if (!useLiveThreads) return
    const ac = new AbortController()
    void fetchServerThreads(agent.id, showArchived, ac.signal)
    return () => ac.abort()
  }, [useLiveThreads, showArchived, fetchServerThreads, agent.id])

  const approvalInFlightRef = useRef(false)
  const approvalsAbortRef = useRef<AbortController | null>(null)

  const refreshPendingApprovals = useCallback(async () => {
    if (!liveControl) return
    approvalsAbortRef.current?.abort()
    const ac = new AbortController()
    approvalsAbortRef.current = ac
    try {
      const res = await fetch(`${APPROVALS_API}?status=pending&limit=20`, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: ac.signal,
      })
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!mountedRef.current || ac.signal.aborted) return
      if (res.ok && data.ok === true && data.result) {
        const items = normalizePendingApprovals(data.result)
        setPendingApprovals(items)
        if (items.length > 0) setApprovalsOpen(true)
      }
    } catch {
      /* leave pending approvals unchanged when unreachable or aborted */
    }
  }, [liveControl])

  // Load pending connector approvals when liveControl is enabled and no explicit SSR snapshot was passed
  useEffect(() => {
    if (!liveControl || initialPendingApprovals !== undefined) return
    void refreshPendingApprovals()
    return () => approvalsAbortRef.current?.abort()
  }, [liveControl, initialPendingApprovals, refreshPendingApprovals])

  // Reconcile pending approvals whenever the panel opens or the window regains focus
  useEffect(() => {
    if (!liveControl || !approvalsOpen) return
    void refreshPendingApprovals()
  }, [liveControl, approvalsOpen, refreshPendingApprovals])

  useEffect(() => {
    if (!liveControl || typeof window === 'undefined') return
    const onFocus = () => {
      void refreshPendingApprovals()
    }
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      approvalsAbortRef.current?.abort()
    }
  }, [liveControl, refreshPendingApprovals])

  const decidePendingApproval = async (item: PendingApprovalItem, decision: 'approve' | 'reject') => {
    if (!liveControl || approvalInFlightRef.current || approvalBusy !== null) return
    approvalInFlightRef.current = true
    setApprovalBusy(`${decision}:${item.id}`)
    setApprovalNotice(null)
    try {
      const res = await fetch(approvalPath(item.id, decision), {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        headers: WRITE_HEADERS,
        body: JSON.stringify(buildChatApprovalDecisionBody(item, decision)),
      })
      const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
      if (!mountedRef.current) return
      if (!res.ok || data.ok !== true) {
        const code = typeof data.code === 'string' ? data.code : null
        const reason = typeof data.reason === 'string' ? data.reason : null
        if (res.status === 409 && (code === 'approval_not_pending' || reason === 'conflict')) {
          setPendingApprovals((prev) => prev.filter((x) => x.id !== item.id))
        }
        setApprovalNotice({
          kind: 'error',
          text: formatApprovalDecisionError({
            status: res.status,
            error: typeof data.error === 'string' ? data.error : null,
            reason,
            code,
          }),
        })
        void refreshPendingApprovals()
        return
      }
      setPendingApprovals((prev) => prev.filter((x) => x.id !== item.id))
      if (decision === 'reject') {
        setApprovalNotice({
          kind: 'ok',
          text: `${item.connectorId}.${item.action} rejected — queued write will not run.`,
        })
        void refreshPendingApprovals()
        return
      }
      const resObj = data.result && typeof data.result === 'object' ? (data.result as { approval?: { status?: ApprovalStatus } }) : null
      const doneStatus = resObj?.approval?.status
      const statusLabel = doneStatus ? APPROVAL_STATUS_LABELS[doneStatus] ?? doneStatus : 'approved'
      setApprovalNotice({
        kind: doneStatus === 'failed' ? 'error' : 'ok',
        text: `${item.connectorId}.${item.action} ${statusLabel}.`,
      })
      void refreshPendingApprovals()
    } catch {
      if (!mountedRef.current) return
      setApprovalNotice({
        kind: 'error',
        text: 'Could not reach /api/v1/workbench/approvals — check loop-engine connectivity.',
      })
    } finally {
      approvalInFlightRef.current = false
      if (mountedRef.current) setApprovalBusy(null)
    }
  }

  // Load messages when an active server thread is opened and not yet cached
  useEffect(() => {
    if (!useLiveThreads || !activeServerThreadId) return
    if (serverMessagesByThread[activeServerThreadId] !== undefined) return
    const ac = new AbortController()
    void fetchServerThreadMessages(activeServerThreadId, agent.name, ac.signal)
    return () => ac.abort()
  }, [
    useLiveThreads,
    activeServerThreadId,
    serverMessagesByThread,
    fetchServerThreadMessages,
    agent.name,
  ])

  // Poll async acpx_harness job (HTTP 202 from POST /api/v1/workbench/chat)
  const pendingJobId = pendingJob?.jobId ?? null
  useEffect(() => {
    if (!pendingJob) return
    const { jobId, threadId, agentId, harness } = pendingJob
    let cancelled = false
    let polls = 0
    let timer: ReturnType<typeof setTimeout> | undefined

    const poll = async () => {
      if (cancelled) return
      polls += 1
      try {
        const res = await fetch(harnessJobPath(jobId), {
          method: 'GET',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { Accept: 'application/json' },
        })
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (cancelled) return
        if (res.ok && data.ok === true && data.result && typeof data.result === 'object') {
          const job = (data.result as { job?: WbHarnessJob }).job
          if (job && JOB_DONE.includes(job.status)) {
            hasPendingJobRef.current = false
            setPendingJob(null)
            const aName = agentById(agentId).name
            if (threadId && isServerThreadId(threadId)) {
              await fetchServerThreadMessages(threadId, aName)
              void fetchServerThreads(agentId, showArchived)
            } else {
              const finalMsg = messageFromHarnessJob(job, aName, formatMsgTime())
              setServerMessagesByThread((prev) => ({
                ...prev,
                [`draft:${agentId}`]: [...(prev[`draft:${agentId}`] ?? []), finalMsg],
              }))
            }
            return
          }
          if (job) {
            setPendingJob((cur) =>
              cur && cur.jobId === jobId
                ? { ...cur, status: job.status, worker: job.claimed_by, note: job.progress_note }
                : cur,
            )
          }
        }
      } catch {
        /* keep polling until max polls */
      }
      if (polls >= JOB_POLL_MAX) {
        hasPendingJobRef.current = false
        setPendingJob(null)
        setRailNote(`Harness job ${jobId} (${harness}) is still running; reopen the thread later for its reply.`)
        return
      }
      timer = setTimeout(poll, JOB_POLL_MS)
    }

    timer = setTimeout(poll, JOB_POLL_MS)
    return () => {
      cancelled = true
      if (timer) clearTimeout(timer)
    }
  }, [pendingJobId, agentById, fetchServerThreadMessages, fetchServerThreads, showArchived])

  const toggleThreads = () => setShowThreads((prev) => !prev)

  const selectAgent = (a: ChatAgentItem, switchToChat = false, keepCurrentRoom = false) => {
    setSelectedId(a.id)
    setModelChoice(a.model)
    setEditingThreadId(null)
    if (useLiveThreads) {
      if (keepCurrentRoom && activeServerThread?.mode === 'room') {
        syncUrlParams(a.id, activeServerThread.thread_id)
      } else {
        const match = (allServerThreads ?? []).find(
          (t) =>
            !t.archived &&
            t.mode !== 'room' &&
            t.agent_id === a.id &&
            (activeProject === ALL_PROJECTS_FILTER || (t.project_id ?? DEFAULT_CHAT_PROJECT) === activeProject),
        )
        const nextTid = match?.thread_id ?? null
        setActiveServerThreadId(nextTid)
        syncUrlParams(a.id, nextTid)
      }
    } else if (!(keepCurrentRoom && activeLocalThread?.mode === 'room')) {
      // Keep each local 1:1 thread cleanly bound to its agent
      if (
        activeLocalThread &&
        activeLocalThread.mode !== 'room' &&
        countRealMessages(activeLocalThread.messages) === 0 &&
        !activeLocalThread.archived
      ) {
        setLocalThreads((prev) =>
          prev.map((t) =>
            t.id === activeLocalThread.id
              ? {
                  ...t,
                  agentId: a.id,
                  title: `Chat with ${a.name}`,
                  messages: [makeWelcomeMessage(a.name)],
                }
              : t,
          ),
        )
      } else {
        const existing = localThreads.find(
          (t) =>
            !t.archived &&
            t.mode !== 'room' &&
            t.agentId === a.id &&
            (activeProject === ALL_PROJECTS_FILTER || (t.projectId ?? DEFAULT_CHAT_PROJECT) === activeProject),
        )
        if (existing) {
          setActiveLocalId(existing.id)
        } else {
          const proj = activeProject !== ALL_PROJECTS_FILTER ? activeProject : DEFAULT_CHAT_PROJECT
          const fresh = createLocalThread(a.id, a.name, new Date(), undefined, { projectId: proj, mode: 'direct' })
          setLocalThreads((prev) => [fresh, ...prev])
          setActiveLocalId(fresh.id)
        }
      }
    }
    if (switchToChat) setMobilePane('chat')
  }

  const createThreadWithOptions = async (opts: {
    agentId: string
    mode: 'direct' | 'room'
    projectId: string
    title?: string
    parentThreadId?: string | null
  }) => {
    setEditingThreadId(null)
    setRailNote(null)
    const targetAgent = agentById(opts.agentId)
    const cleanProject = PROJECT_SLUG_RE.test(opts.projectId) ? opts.projectId : DEFAULT_CHAT_PROJECT
    const cleanTitle =
      opts.mode === 'room'
        ? normalizeRoomTopicTitle(opts.title ?? '', cleanProject)
        : opts.title?.trim() || undefined
    if (cleanProject !== DEFAULT_CHAT_PROJECT) {
      setCustomProjects((prev) => (prev.includes(cleanProject) ? prev : [...prev, cleanProject]))
    }

    if (useLiveThreads) {
      try {
        const reqBody: Record<string, unknown> = {
          agent_id: targetAgent.id,
          project_id: cleanProject,
          mode: opts.mode,
        }
        if (cleanTitle) reqBody.title = cleanTitle
        if (opts.parentThreadId && isServerThreadId(opts.parentThreadId)) {
          reqBody.parent_thread_id = opts.parentThreadId
        }
        if (opts.mode === 'room') {
          reqBody.participants = [targetAgent.id]
        }
        const res = await fetch(CHAT_THREADS_API_PATH, {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: WRITE_HEADERS,
          body: JSON.stringify(reqBody),
        })
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (res.ok && data.ok === true && data.result && typeof data.result === 'object') {
          const created = (data.result as { thread?: WbChatThread }).thread
          if (created) {
            setAllServerThreads((prev) => [created, ...(prev ?? [])])
            const intro =
              opts.mode === 'room'
                ? `Opened multi-agent room **${created.title}** in \`${cleanProject}\`. Use \`@agent\` chips below to bring multiple agents into this room.`
                : `Started a fresh thread with ${targetAgent.name}.`
            setServerMessagesByThread((prev) => ({
              ...prev,
              [created.thread_id]: [makeWelcomeMessage(targetAgent.name, intro)],
            }))
            setSelectedId(targetAgent.id)
            setModelChoice(targetAgent.model)
            setActiveServerThreadId(created.thread_id)
            syncUrlParams(targetAgent.id, created.thread_id)
            if (opts.mode === 'room') emitTutorialEvent('chat.room-created')
            setMobilePane('chat')
            composerRef.current?.focus()
            return true
          }
        }
        if (res.status === 503 || res.status === 401 || res.status === 403) {
          setLiveFallback(true)
        } else {
          const errText = typeof data.error === 'string' ? data.error : 'Could not create thread.'
          setRailNote(errText)
          setModalError(errText)
          return false
        }
      } catch {
        setLiveFallback(true)
      }
    }

    const fresh = createLocalThread(targetAgent.id, targetAgent.name, new Date(), undefined, {
      projectId: cleanProject,
      mode: opts.mode,
      title: cleanTitle,
      parentThreadId: opts.parentThreadId ?? null,
      participants: opts.mode === 'room' ? [targetAgent.id] : [],
    })
    const intro =
      opts.mode === 'room'
        ? `Opened multi-agent room **${fresh.title}** in \`${cleanProject}\`. Use \`@agent\` chips below to route turns across agents.`
        : `Started a fresh thread with ${targetAgent.name}.`
    fresh.messages = [makeWelcomeMessage(targetAgent.name, intro)]
    setLocalThreads((prev) => [fresh, ...prev])
    setSelectedId(targetAgent.id)
    setModelChoice(targetAgent.model)
    setActiveLocalId(fresh.id)
    if (opts.mode === 'room') emitTutorialEvent('chat.room-created')
    setMobilePane('chat')
    composerRef.current?.focus()
    return true
  }

  const handleNewThread = async () => {
    const proj = activeProject !== ALL_PROJECTS_FILTER ? activeProject : DEFAULT_CHAT_PROJECT
    await createThreadWithOptions({ agentId: agent.id, mode: 'direct', projectId: proj })
  }

  const openNewRoomModal = (defaultMode: 'room' | 'direct' = 'room') => {
    setModalMode(defaultMode)
    setModalProject(activeProject !== ALL_PROJECTS_FILTER ? activeProject : DEFAULT_CHAT_PROJECT)
    setModalTitle('')
    const defaultLead =
      defaultMode === 'room' && coordinatorAgents.length > 0 ? coordinatorAgents[0].id : agent.id
    setModalAgentId(defaultLead)
    setModalForkParent(false)
    setModalError(null)
    setNewModalOpen(true)
  }

  const submitNewRoomModal = async (e: React.FormEvent) => {
    e.preventDefault()
    const cleanProject = modalProject.trim().toLowerCase()
    if (!PROJECT_SLUG_RE.test(cleanProject) || cleanProject === ALL_PROJECTS_FILTER) {
      setModalError("Project slug takes 1-64 lower-case letters, digits, '.', '_' or '-'.")
      return
    }
    const parentCandidate = modalForkParent
      ? useLiveThreads
        ? activeServerThreadId
        : activeLocalThread?.id ?? null
      : null
    const ok = await createThreadWithOptions({
      agentId: modalAgentId,
      mode: modalMode,
      projectId: cleanProject,
      title: modalTitle,
      parentThreadId: parentCandidate,
    })
    if (ok) {
      if (activeProject !== ALL_PROJECTS_FILTER && activeProject !== cleanProject) {
        setActiveProject(cleanProject)
      }
      setNewModalOpen(false)
    }
  }

  const handleSwitchProject = (nextProject: string) => {
    setActiveProject(nextProject)
    emitTutorialEvent('chat.project-switched')
  }

  const handleInsertMention = (mentionAgentId: string) => {
    setInput((prev) => insertAgentMention(prev, mentionAgentId))
    if (isActiveRoom) {
      const target = roster.find((a) => a.id === mentionAgentId)
      if (target) {
        setSelectedId(target.id)
        setModelChoice(target.model)
      }
    }
    emitTutorialEvent('chat.mention-inserted')
    composerRef.current?.focus()
  }

  const openServerThread = (t: WbChatThread) => {
    setEditingThreadId(null)
    setSelectedId(t.agent_id)
    setModelChoice(agentById(t.agent_id).model)
    setActiveServerThreadId(t.thread_id)
    syncUrlParams(t.agent_id, t.thread_id)
    openThreadAbortRef.current?.abort()
    const ac = new AbortController()
    openThreadAbortRef.current = ac
    void fetchServerThreadMessages(t.thread_id, agentById(t.agent_id).name, ac.signal)
    setMobilePane('chat')
  }

  const openLocalThread = (t: LocalChatThread) => {
    setEditingThreadId(null)
    setActiveLocalId(t.id)
    const bound = agentById(t.agentId)
    setSelectedId(bound.id)
    setModelChoice(bound.model)
    setMobilePane('chat')
  }

  const startRename = (id: string, currentTitle: string) => {
    setEditingThreadId(id)
    setEditingTitle(currentTitle)
  }

  const saveRename = async (id: string) => {
    const clean = editingTitle.trim()
    if (!clean) {
      setEditingThreadId(null)
      return
    }
    if (useLiveThreads && isServerThreadId(id)) {
      try {
        const res = await fetch(threadPath(id), {
          method: 'PATCH',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: WRITE_HEADERS,
          body: JSON.stringify({ title: clean }),
        })
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (res.ok && data.ok === true && data.result && typeof data.result === 'object') {
          const updated = (data.result as { thread?: WbChatThread }).thread
          if (updated) {
            setAllServerThreads((prev) =>
              (prev ?? []).map((x) => (x.thread_id === updated.thread_id ? updated : x)),
            )
            setEditingThreadId(null)
            return
          }
        }
        setRailNote(typeof data.error === 'string' ? data.error : 'Could not rename thread.')
      } catch {
        setRailNote('Could not reach threads API to rename thread.')
      }
      return
    }
    setLocalThreads((prev) => renameLocalThread(prev, id, clean))
    setEditingThreadId(null)
  }

  const handleTogglePin = (id: string) => {
    if (useLiveThreads) {
      setServerPins((prev) => {
        const next = togglePin(prev, id)
        try {
          window.localStorage.setItem(PINS_KEY, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
      return
    }
    setLocalThreads((prev) => togglePinLocalThread(prev, id))
  }

  const handleToggleArchive = async (id: string, currentlyArchived: boolean) => {
    if (useLiveThreads && isServerThreadId(id)) {
      try {
        const res = await fetch(threadPath(id), {
          method: 'PATCH',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: WRITE_HEADERS,
          body: JSON.stringify({ archived: !currentlyArchived }),
        })
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
        if (res.ok && data.ok === true && data.result && typeof data.result === 'object') {
          const updated = (data.result as { thread?: WbChatThread }).thread
          if (updated) {
            setAllServerThreads((prev) => {
              const cur = prev ?? []
              const replaced = cur.map((x) => (x.thread_id === updated.thread_id ? updated : x))
              return showArchived ? replaced : replaced.filter((x) => !x.archived)
            })
            if (!currentlyArchived && !showArchived && activeServerThreadId === id) {
              setActiveServerThreadId(null)
              syncUrlParams(agent.id, null)
            }
            return
          }
        }
        setRailNote(typeof data.error === 'string' ? data.error : 'Could not update archive status.')
      } catch {
        setRailNote('Could not reach threads API to update archive status.')
      }
      return
    }
    setLocalThreads((prev) => toggleArchiveLocalThread(prev, id))
    if (!currentlyArchived && !showArchived && activeLocalId === id) {
      const next = localThreads.find((t) => t.id !== id && !t.archived)
      if (next) {
        setActiveLocalId(next.id)
      } else {
        const fresh = createLocalThread(agent.id, agent.name)
        setLocalThreads((prev) => [fresh, ...prev])
        setActiveLocalId(fresh.id)
      }
    }
  }

  const handleDeleteLocalThread = (id: string) => {
    const remaining = deleteLocalThread(localThreads, id)
    if (remaining.length === 0) {
      const fresh = createLocalThread(agent.id, agent.name)
      setLocalThreads([fresh])
      setActiveLocalId(fresh.id)
      return
    }
    setLocalThreads(remaining)
    if (activeLocalId === id) {
      const next = remaining.find((t) => !t.archived) ?? remaining[0]
      setActiveLocalId(next.id)
      const bound = agentById(next.agentId)
      setSelectedId(bound.id)
      setModelChoice(bound.model)
    }
  }

  const copyMessage = async (m: TinkerChatMsg) => {
    try {
      await navigator.clipboard.writeText(m.text)
      setCopiedMsgId(m.id)
      setTimeout(() => setCopiedMsgId((cur) => (cur === m.id ? null : cur)), 1500)
    } catch {
      setCopiedMsgId(null)
    }
  }

  const sendMessage = async () => {
    const text = input.trim()
    if (!text || sendInFlightRef.current || hasPendingJobRef.current || sending || pendingJob !== null || isActiveArchived) return
    sendInFlightRef.current = true
    const nowLabel = formatMsgTime()
    const mentionedId = extractMentionedAgentId(text, roster.map((r) => r.id))
    if (mentionedId) emitTutorialEvent('chat.mention-inserted')
    emitTutorialEvent('chat.message-sent')

    const dispatchAgent = isActiveRoom && mentionedId ? agentById(mentionedId) : agent
    const dispatchModel = isActiveRoom && mentionedId && dispatchAgent.id !== agent.id ? dispatchAgent.model : modelChoice
    if (isActiveRoom && dispatchAgent.id !== agent.id) {
      setSelectedId(dispatchAgent.id)
      setModelChoice(dispatchModel)
    }
    const originAgentId = dispatchAgent.id
    const originAgentName = dispatchAgent.name
    const originServerThreadId = activeServerThreadId
    const invalidateThreadFetch = (key: string | null) => {
      if (!key) return
      msgsReqSeqRef.current[key] = (msgsReqSeqRef.current[key] ?? 0) + 1
    }
    const stillOnOriginView = () =>
      mountedRef.current && activeViewRef.current.serverThreadId === originServerThreadId
    const userMsg: TinkerChatMsg = {
      id: `u-${Date.now()}`,
      who: 'user',
      sender: 'You',
      text,
      ts: nowLabel,
      status: 'ok',
      surface: 'web',
    }

    setInput('')
    setSending(true)

    if (liveControl) {
      const targetKey = originServerThreadId ?? serverDraftKey
      const historyBefore = useLiveThreads
        ? serverMessagesByThread[targetKey] ?? []
        : activeLocalThread?.messages ?? []
      const idemKey = mintTurnIdempotencyKey(targetKey, historyBefore.length + 1)
      const payload = buildChatRequestBody({
        agentId: originAgentId,
        history: historyBefore,
        nextText: text,
        modelId: dispatchModel,
        threadId: useLiveThreads ? originServerThreadId : null,
        projectId: activeThreadProject,
        mode: isActiveRoom ? 'room' : 'direct',
        idempotencyKey: idemKey,
      })
      const shouldAutoRename =
        useLiveThreads &&
        activeServerThread !== null &&
        activeServerThread.mode !== 'room' &&
        hasDefaultTitle(activeServerThread, originAgentName)
          ? titleFromPrompt(text)
          : null

      const localTargetId = activeLocalThread?.id ?? localThreads[0]?.id
      if (useLiveThreads) {
        invalidateThreadFetch(targetKey)
        setServerMessagesByThread((prev) => ({
          ...prev,
          [targetKey]: [...(prev[targetKey] ?? []).filter((m) => !m.synthetic), userMsg],
        }))
      } else if (localTargetId) {
        setLocalThreads((prev) => appendLocalMessages(prev, localTargetId, [userMsg], originAgentName))
      }

      try {
        const res = await fetch('/api/v1/workbench/chat', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          headers: { 'Content-Type': 'application/json', 'X-Central-Hub-Action': '1' },
          body: JSON.stringify(payload),
        })
        const data = await res.json().catch(() => ({}))
        if (!mountedRef.current) return
        const parsed = parseChatApiResponse(res.status, data)

        if (parsed.kind === 'reply') {
          const result = parsed.result
          const replyMsg = messageFromChatResult(result, originAgentName, formatMsgTime())
          if (!useLiveThreads) {
            if (localTargetId) {
              setLocalThreads((prev) => appendLocalMessages(prev, localTargetId, [replyMsg], originAgentName))
            }
            return
          }
          const tid = isServerThreadId(result.thread_id) ? result.thread_id : originServerThreadId
          const finalKey = tid ?? targetKey
          invalidateThreadFetch(targetKey)
          invalidateThreadFetch(finalKey)
          const userWithId: TinkerChatMsg = {
            ...userMsg,
            id: result.user_message_id ?? userMsg.id,
          }
          setServerMessagesByThread((prev) => ({
            ...prev,
            [finalKey]: [...historyBefore.filter((m) => !m.synthetic), userWithId, replyMsg],
            ...(tid && tid !== targetKey ? { [targetKey]: [] } : {}),
          }))
          if (tid && tid !== originServerThreadId && stillOnOriginView()) {
            setActiveServerThreadId(tid)
            syncUrlParams(originAgentId, tid)
          }
          if (tid) {
            if (shouldAutoRename && activeServerThread && tid === activeServerThread.thread_id) {
              void fetch(threadPath(tid), {
                method: 'PATCH',
                credentials: 'same-origin',
                cache: 'no-store',
                headers: WRITE_HEADERS,
                body: JSON.stringify({ title: shouldAutoRename }),
              }).finally(() => void fetchServerThreads(originAgentId, showArchived))
            } else {
              void fetchServerThreads(originAgentId, showArchived)
            }
          }
          return
        }

        if (parsed.kind === 'queued') {
          const q = parsed.queued
          const tid = useLiveThreads && isServerThreadId(q.thread_id) ? q.thread_id : originServerThreadId
          if (useLiveThreads) {
            const finalKey = tid ?? targetKey
            invalidateThreadFetch(targetKey)
            invalidateThreadFetch(finalKey)
            const userWithId: TinkerChatMsg = {
              ...userMsg,
              id: q.user_message_id ?? userMsg.id,
            }
            setServerMessagesByThread((prev) => ({
              ...prev,
              [finalKey]: [...historyBefore.filter((m) => !m.synthetic), userWithId],
              ...(tid && tid !== targetKey ? { [targetKey]: [] } : {}),
            }))
            if (tid && tid !== originServerThreadId && stillOnOriginView()) {
              setActiveServerThreadId(tid)
              syncUrlParams(originAgentId, tid)
            }
            if (tid) void fetchServerThreads(originAgentId, showArchived)
          }
          hasPendingJobRef.current = true
          setPendingJob({
            jobId: q.job_id,
            harness: q.harness,
            status: q.status,
            worker: null,
            note: null,
            agentId: originAgentId,
            threadId: useLiveThreads ? tid : null,
          })
          return
        }

        // Refusal or error response
        const err = parsed.error
        const receiptMsg: TinkerChatMsg = {
          id: err.assistant_message_id ?? `sys-${Date.now()}`,
          who: 'system',
          sender: err.status === 502 ? 'Failed' : 'Refused',
          text: formatChatErrorMessage(err),
          ts: formatMsgTime(),
          status: err.status === 502 ? 'error' : 'blocked',
          code: err.code,
          surface: 'system',
        }
        if (!useLiveThreads) {
          if (localTargetId) {
            setLocalThreads((prev) => appendLocalMessages(prev, localTargetId, [receiptMsg], originAgentName))
          }
          return
        }
        const tid = err.history_recorded && isServerThreadId(err.thread_id) ? err.thread_id : originServerThreadId
        const finalKey = tid ?? targetKey
        invalidateThreadFetch(targetKey)
        invalidateThreadFetch(finalKey)
        const userWithId: TinkerChatMsg = {
          ...userMsg,
          id: err.user_message_id ?? userMsg.id,
        }
        setServerMessagesByThread((prev) => ({
          ...prev,
          [finalKey]: [...historyBefore.filter((m) => !m.synthetic), userWithId, receiptMsg],
          ...(tid && tid !== targetKey ? { [targetKey]: [] } : {}),
        }))
        if (tid && tid !== originServerThreadId && stillOnOriginView()) {
          setActiveServerThreadId(tid)
          syncUrlParams(originAgentId, tid)
        }
        if (err.history_recorded && tid) void fetchServerThreads(originAgentId, showArchived)
      } catch {
        if (!mountedRef.current) return
        const netMsg: TinkerChatMsg = {
          id: `sys-${Date.now()}`,
          who: 'system',
          sender: 'Network',
          text: 'Could not reach /api/v1/workbench/chat — check loop-engine connectivity.',
          ts: formatMsgTime(),
          status: 'error',
          surface: 'system',
        }
        if (useLiveThreads) {
          invalidateThreadFetch(targetKey)
          setServerMessagesByThread((prev) => ({
            ...prev,
            [targetKey]: [...(prev[targetKey] ?? []), netMsg],
          }))
        } else if (localTargetId) {
          setLocalThreads((prev) => appendLocalMessages(prev, localTargetId, [netMsg], originAgentName))
        }
      } finally {
        sendInFlightRef.current = false
        if (mountedRef.current) setSending(false)
      }
      return
    }

    // Offline / local sandbox mode — persist full turn in workspace localStorage threads
    const replyMsg: TinkerChatMsg = {
      id: `a-${Date.now()}`,
      who: 'agent',
      sender: originAgentName,
      text: makeOfflineSandboxReply(originAgentName, dispatchModel, text),
      ts: nowLabel,
      status: 'ok',
      senderAgentId: originAgentId,
      surface: 'agent',
    }
    const targetId = activeLocalThread?.id ?? localThreads[0]?.id
    if (targetId) {
      setLocalThreads((prev) => appendLocalMessages(prev, targetId, [userMsg, replyMsg], originAgentName))
    }
    sendInFlightRef.current = false
    setSending(false)
  }

  const visibleServerThreads = useMemo(() => {
    if (!allServerThreads) return undefined
    return arrangeThreads(allServerThreads, serverPins, threadQuery)
  }, [allServerThreads, serverPins, threadQuery])

  const groupedServerThreads = useMemo(() => {
    if (!visibleServerThreads) return undefined
    return groupThreadsBySection(
      visibleServerThreads,
      (t) => ({ agentId: t.agent_id, mode: t.mode ?? 'direct', projectId: t.project_id ?? DEFAULT_CHAT_PROJECT }),
      { activeProject, coordinatorIds },
    )
  }, [visibleServerThreads, activeProject, coordinatorIds])

  const visibleLocalThreads = useMemo(
    () => filterAndSortLocalThreads(localThreads, { query: threadQuery, includeArchived: showArchived }),
    [localThreads, threadQuery, showArchived],
  )

  const groupedLocalThreads = useMemo(
    () =>
      groupThreadsBySection(
        visibleLocalThreads,
        (t) => ({ agentId: t.agentId, mode: t.mode ?? 'direct', projectId: t.projectId ?? DEFAULT_CHAT_PROJECT }),
        { activeProject, coordinatorIds },
      ),
    [visibleLocalThreads, activeProject, coordinatorIds],
  )

  const hasArchivedLocal = useMemo(() => localThreads.some((t) => t.archived), [localThreads])

  const threadCount = useLiveThreads
    ? groupedServerThreads
      ? groupedServerThreads.coordinator.length + groupedServerThreads.rooms.length + groupedServerThreads.direct.length
      : 0
    : groupedLocalThreads.coordinator.length + groupedLocalThreads.rooms.length + groupedLocalThreads.direct.length

  const observedSurfaces = useMemo(() => summarizeThreadSurfaces(activeMessages), [activeMessages])
  const threadSurfaceText =
    observedSurfaces.length > 0
      ? `Surfaces: ${observedSurfaces.map(formatSurfaceLabel).join(' · ')}`
      : 'Surface: Web'

  const renderStage = () => (
    <div className="tkr-stage">
      <div className="tkr-stage-bar">
        <div className="tkr-segmented tkr-stage-tabs" role="tablist" aria-label="Live stage view">
          <button
            type="button"
            className={`tkr-seg-btn${stageTab === 'vnc' ? ' active' : ''}`}
            title="Desktop (VNC)"
            aria-label="Desktop (VNC)"
            onClick={() => setStageTab('vnc')}
          >
            <Monitor size={12} /> VNC
          </button>
          <button
            type="button"
            className={`tkr-seg-btn${stageTab === 'terminal' ? ' active' : ''}`}
            title="Terminal"
            onClick={() => setStageTab('terminal')}
          >
            <Terminal size={12} /> Terminal
          </button>
          <button
            type="button"
            className={`tkr-seg-btn${stageTab === 'diff' ? ' active' : ''}`}
            title="Diff"
            onClick={() => setStageTab('diff')}
          >
            <FileCode2 size={12} /> Diff
          </button>
          <button
            type="button"
            className={`tkr-seg-btn${stageTab === 'loop' ? ' active' : ''}`}
            title="Loop"
            onClick={() => setStageTab('loop')}
          >
            <Workflow size={12} /> Loop
          </button>
        </div>

        <div className="tkr-stage-actions">
          <span className="tkr-badge ok tkr-stage-status">
            <span className="tkr-dot live" />
            {paused ? 'Paused' : 'Live'}
          </span>
          <button type="button" className="tkr-btn tkr-stage-btn" onClick={() => setPaused(!paused)}>
            {paused ? <Play size={12} /> : <Pause size={12} />}
            {paused ? 'Resume' : 'Pause'}
          </button>
          <button
            type="button"
            className={`tkr-btn tkr-stage-btn${takingControl ? ' tkr-btn-primary' : ''}`}
            onClick={() => setTakingControl(!takingControl)}
          >
            <Hand size={12} />
            {takingControl ? 'Controlling' : 'Take Control'}
          </button>
        </div>
      </div>

      <div className="tkr-stage-viewport">
        {stageTab === 'vnc' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>{agent.name} · agent-box-1 · 1920×1080 · noVNC viewport</span>
              <span>{takingControl ? 'Mouse & keyboard interactive' : 'Watch-only (sandbox preview)'}</span>
            </div>
            <div className="tkr-vnc-screen">
              <div className="tkr-vnc-win">
                <div className="tkr-vnc-win-bar">
                  <Monitor size={12} /> Chromium — Central Hub
                </div>
                <div className="tkr-vnc-win-body">
                  {`GET /api/v1/health -> 200 OK\nViewport: 1920x1080 (Central Hub Dark)\nActive surface: Desktop VNC Stage\n\n[not tested live] Wire noVNC WebSocket from\nagent-box (Xvfb + x11vnc + websockify) to\nwatch real clicks & typing here.`}
                </div>
              </div>
              <div className="tkr-vnc-win">
                <div className="tkr-vnc-win-bar">
                  <Terminal size={12} /> zsh — {agent.id}@agent-box-1
                </div>
                <div className="tkr-vnc-win-body">
                  {`$ loop-worker status\nagent-box-1: registered (claude-acpx)\npoll: HTTP 204 (idle)\n\n$ ready for task or steer from chat →`}
                </div>
              </div>
            </div>
          </div>
        )}

        {stageTab === 'terminal' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>xterm.js stream · {agent.name}</span>
              <span>connected: sandbox preview</span>
            </div>
            <div style={{ padding: 16, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, color: 'var(--text)', lineHeight: 1.65 }}>
              <div><span style={{ color: 'var(--accent)' }}>agent@c1</span>:~$ kubectl get pods -n central-hub-app</div>
              <div>central-hub-app-ready   2/2   Running   0</div>
              <div style={{ marginTop: 8 }}><span style={{ color: 'var(--accent)' }}>agent@c1</span>:~$ hub-mcp smoke</div>
              <div>PASS healthz · PASS oauth_metadata · PASS 401 unauth · verdict: PASS</div>
            </div>
          </div>
        )}

        {stageTab === 'diff' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>
                Working tree diff · {pendingApprovals.length} pending approval{pendingApprovals.length === 1 ? '' : 's'}
              </span>
              <span>Workspace config view</span>
            </div>
            <div style={{ padding: 16, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12.5, lineHeight: 1.65 }}>
              <div style={{ color: 'var(--muted)' }}>central-hub-workspace-v1.json</div>
              <div style={{ color: 'var(--accent)' }}>+ &quot;theme&quot;: &quot;{doc.theme}&quot;,</div>
              <div style={{ color: 'var(--accent)' }}>+ &quot;density&quot;: &quot;{doc.density}&quot;,</div>
              <div style={{ color: 'var(--accent)' }}>+ &quot;chat&quot;: {'{'} &quot;mode&quot;: &quot;{mode}&quot;, &quot;stageTab&quot;: &quot;{stageTab}&quot; {'}'}</div>
            </div>
          </div>
        )}

        {stageTab === 'loop' && (
          <div className="tkr-vnc-frame">
            <div className="tkr-vnc-chrome">
              <span>Active Loop State Machine</span>
              <span>{activeServerThread?.run_id ? `run ${activeServerThread.run_id}` : 'no run attached'}</span>
            </div>
            <div style={{ padding: 12 }}>
              <LiveLoopOverlay runId={activeServerThread?.run_id ?? null} idPrefix="chat-llo" />
            </div>
          </div>
        )}
      </div>
    </div>
  )

  const renderChatColumn = (focused: boolean) => (
    <div className="tkr-chat-col">
      {isActiveArchived && (
        <div className="tkr-chat-banner" role="status">
          <span>This thread is archived. Restore it to send messages, or start a new thread.</span>
          <button
            type="button"
            className="tkr-btn"
            style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
            onClick={() => {
              const id = useLiveThreads ? activeServerThreadId : activeLocalThread?.id
              if (id) void handleToggleArchive(id, true)
            }}
          >
            <ArchiveRestore size={12} /> Restore
          </button>
        </div>
      )}

      <section
        className={`tkr-approvals-bar${pendingApprovals.length > 0 ? ' has-pending' : ''}`}
        data-testid="chat-pending-approvals"
        data-pending-count={pendingApprovals.length}
        aria-label="Pending approvals"
      >
        <div className="tkr-approvals-head">
          <div className="tkr-approvals-title">
            <ClipboardCheck size={13} aria-hidden="true" />
            <span>
              {pendingApprovals.length === 0
                ? '0 pending approvals'
                : `${pendingApprovals.length} pending approval${pendingApprovals.length === 1 ? '' : 's'}`}
            </span>
          </div>
          <div className="tkr-approvals-links">
            {pendingApprovals.length > 0 && (
              <button
                type="button"
                className="tkr-approvals-toggle"
                aria-expanded={approvalsOpen}
                onClick={() => setApprovalsOpen((prev) => !prev)}
              >
                {approvalsOpen ? <ChevronUp size={12} aria-hidden="true" /> : <ChevronDown size={12} aria-hidden="true" />}
                {approvalsOpen ? 'Hide' : 'Review'}
              </button>
            )}
            <Link href="/connect/systems" className="tkr-approvals-link">
              Queue
            </Link>
            <Link href="/connect/guardrails" className="tkr-approvals-link">
              Guardrails
            </Link>
          </div>
        </div>

        {approvalNotice && (
          <p
            className={`tkr-approvals-notice ${approvalNotice.kind}`}
            role={approvalNotice.kind === 'error' ? 'alert' : 'status'}
          >
            {approvalNotice.text}
          </p>
        )}

        {approvalsOpen && pendingApprovals.length > 0 && (
          <ul className="tkr-approvals-list" aria-label="Queued connector approvals">
            {pendingApprovals.map((item) => {
              const approving = approvalBusy === `approve:${item.id}`
              const rejecting = approvalBusy === `reject:${item.id}`
              return (
                <li key={item.id} className="tkr-approval-card" data-approval-id={item.id}>
                  <div className="tkr-approval-main">
                    <div className="tkr-approval-top">
                      <code className="tkr-approval-action">
                        {item.connectorId}.{item.action}
                      </code>
                      {item.requestedSurface && (
                        <span
                          className="tkr-surface-badge"
                          title={`Requested by ${item.requestedBy}`}
                          data-surface={item.requestedSurface}
                        >
                          {formatSurfaceLabel(item.requestedSurface)}
                        </span>
                      )}
                      {item.payloadSha256 && (
                        <code className="tkr-approval-digest" title={item.payloadSha256}>
                          sha256:{item.payloadSha256.slice(0, 10)}
                        </code>
                      )}
                    </div>
                    <div className="tkr-approval-summary" title={item.summary}>
                      {item.summary}
                    </div>
                    <div className="tkr-approval-meta">
                      Requested by {item.requestedBy}
                      {item.runId ? ` · run ${item.runId}` : ''}
                    </div>
                  </div>
                  <div className="tkr-approval-btns">
                    <button
                      type="button"
                      className="tkr-btn tkr-btn-primary tkr-approval-btn"
                      disabled={!liveControl || approvalBusy !== null}
                      title={
                        !liveControl
                          ? 'Enable live loop-engine control to approve queued writes'
                          : 'Approve and execute once'
                      }
                      onClick={() => void decidePendingApproval(item, 'approve')}
                    >
                      <Check size={12} aria-hidden="true" />
                      {approving ? 'Approving…' : 'Approve'}
                    </button>
                    <button
                      type="button"
                      className="tkr-btn tkr-approval-btn tkr-approval-reject"
                      disabled={!liveControl || approvalBusy !== null}
                      title={
                        !liveControl
                          ? 'Enable live loop-engine control to reject queued writes'
                          : 'Reject queued write'
                      }
                      onClick={() => void decidePendingApproval(item, 'reject')}
                    >
                      <X size={12} aria-hidden="true" />
                      {rejecting ? 'Rejecting…' : 'Reject'}
                    </button>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <div
        ref={streamRef}
        className={`tkr-chat-stream${focused ? ' focused' : ''}`}
        aria-live="polite"
        aria-busy={sending || Boolean(loadingThreadId) || Boolean(pendingJob)}
      >
        {loadingThreadId && loadingThreadId === activeServerThreadId ? (
          <div className="tkr-empty">Loading thread messages…</div>
        ) : (
          activeMessages.map((m) => {
            const surface = !m.synthetic ? detectMessageSurface(m) : null
            return (
              <div
                key={m.id}
                className={`tkr-msg${m.who === 'user' ? ' user' : m.who === 'system' ? ' tkr-msg-sys' : ''}`}
              >
                <div className="tkr-msg-meta">
                  {m.who === 'system' && <AlertTriangle size={12} aria-hidden="true" />}
                  <strong style={{ color: 'var(--text)' }}>{m.sender}</strong>
                  {!m.synthetic && m.senderAgentId && (
                    <code
                      className="tkr-sender-agent-badge"
                      data-testid="msg-sender-agent"
                      title={`Sender agent: @${m.senderAgentId.replace(/^@/, '')}`}
                    >
                      @{m.senderAgentId.replace(/^@/, '')}
                    </code>
                  )}
                  {surface && (
                    <span
                      className="tkr-surface-badge"
                      title={m.actor ? `Actor: ${m.actor}` : `Surface: ${formatSurfaceLabel(surface)}`}
                      data-surface={surface}
                    >
                      {formatSurfaceLabel(surface)}
                    </span>
                  )}
                  {m.code && <code className="tkr-msg-code">{m.code}</code>}
                  <span>{m.ts}</span>
                  <button
                    type="button"
                    className="tkr-msg-copy"
                    aria-label={copiedMsgId === m.id ? 'Copied message' : 'Copy message'}
                    title={copiedMsgId === m.id ? 'Copied' : 'Copy message'}
                    onClick={() => void copyMessage(m)}
                  >
                    {copiedMsgId === m.id ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                    {copiedMsgId === m.id ? 'Copied' : 'Copy'}
                  </button>
                </div>
                {m.who === 'agent' ? (
                  <RichMessage text={m.text} />
                ) : (
                  <div className="tkr-msg-user-body">{m.text}</div>
                )}
                {(m.receiptText || m.provenance) && (
                  <div className="tkr-msg-receipt">
                    {m.receiptText && <code>{m.receiptText}</code>}
                    {m.provenance && <span>{m.provenance}</span>}
                  </div>
                )}
              </div>
            )
          })
        )}

        {sending && (
          <div className="tkr-msg tkr-msg-pending">
            <div className="tkr-msg-meta">
              <strong style={{ color: 'var(--text)' }}>{agent.name}</strong>
              <span>sending…</span>
            </div>
            <div className="tkr-msg-user-body">Waiting for {agent.name} ({modelChoice})…</div>
          </div>
        )}

        {pendingJob && pendingJob.agentId === agent.id && (
          <div className="tkr-msg tkr-msg-pending" aria-busy="true">
            <div className="tkr-msg-meta">
              <strong style={{ color: 'var(--text)' }}>{agent.name}</strong>
              <span>{pendingJob.status}</span>
            </div>
            <div className="tkr-msg-user-body">
              {pendingText(pendingJob.harness, pendingJob.status, pendingJob.worker)}
            </div>
            <div className="tkr-msg-receipt">
              <code>
                {pendingJob.jobId} · {pendingJob.status}
                {pendingJob.note ? ` · ${pendingJob.note}` : ''}
              </code>
            </div>
          </div>
        )}
      </div>

      <div className={`tkr-composer-wrap${focused ? ' focused' : ''}`}>
        <div className="tkr-composer">
          <div className="tkr-mention-bar" data-testid="composer-mention-chips" aria-label="Quick agent mentions">
            <AtSign size={11} className="text-[var(--muted)] shrink-0" aria-hidden="true" />
            {roster.map((a) => (
              <button
                key={a.id}
                type="button"
                className="tkr-mention-chip"
                disabled={isActiveArchived}
                data-mention-agent={a.id}
                aria-label={`Mention @${a.id}`}
                title={`Insert @${a.id} (${a.name})`}
                onClick={() => handleInsertMention(a.id)}
              >
                @{a.id}
              </button>
            ))}
          </div>
          <textarea
            ref={composerRef}
            placeholder={
              isActiveRoom
                ? `Message room via ${agent.name}… (@agent to route, Enter to send)`
                : `Message ${agent.name}… (Enter to send, Shift+Enter for newline)`
            }
            value={input}
            disabled={isActiveArchived}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void sendMessage()
              }
            }}
          />
          <div className="tkr-composer-foot">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <select
                className="tkr-composer-select max-w-full"
                aria-label="Select agent"
                value={agent.id}
                onChange={(e) => {
                  const found = roster.find((a) => a.id === e.target.value)
                  if (found) selectAgent(found, false, true)
                }}
              >
                {roster.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
              <select
                className="tkr-composer-select max-w-full"
                aria-label="Select model"
                value={modelChoice}
                onChange={(e) => setModelChoice(e.target.value)}
              >
                {modelOptions.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            </div>

            <button
              type="button"
              className="tkr-btn tkr-btn-primary shrink-0"
              style={{ height: 30, padding: '0 12px' }}
              disabled={sending || pendingJob !== null || isActiveArchived || !input.trim()}
              onClick={() => void sendMessage()}
            >
              <Send size={13} /> Send
            </button>
          </div>
        </div>
      </div>
    </div>
  )

  const renderThreadRow = (item: {
    id: string
    title: string
    subtitle: string
    agentLabel?: string
    isRoom?: boolean
    isSubThread?: boolean
    active: boolean
    pinned: boolean
    archived: boolean
    canDelete: boolean
    onOpen: () => void
  }) => {
    const isEditing = editingThreadId === item.id
    return (
      <li
        key={item.id}
        className={`tkr-thread-row${item.active ? ' active' : ''}${item.archived ? ' archived' : ''}${item.pinned ? ' pinned' : ''}`}
        data-thread-id={item.id}
        data-thread-mode={item.isRoom ? 'room' : 'direct'}
      >
        {isEditing ? (
          <form
            className="tkr-thread-rename"
            onSubmit={(e) => {
              e.preventDefault()
              void saveRename(item.id)
            }}
          >
            <input
              type="text"
              className="tkr-nav-inline-input"
              aria-label="Rename thread"
              maxLength={120}
              autoFocus
              value={editingTitle}
              onChange={(e) => setEditingTitle(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setEditingThreadId(null)
              }}
            />
            <button type="submit" className="tkr-nav-mini-btn" aria-label="Save thread name" title="Save">
              <Check size={13} />
            </button>
            <button
              type="button"
              className="tkr-nav-mini-btn"
              aria-label="Cancel rename"
              title="Cancel"
              onClick={() => setEditingThreadId(null)}
            >
              <X size={13} />
            </button>
          </form>
        ) : (
          <>
            <button
              type="button"
              className="tkr-thread-btn"
              aria-current={item.active ? 'true' : undefined}
              title={item.title}
              onClick={item.onOpen}
            >
              <span className="tkr-thread-title">
                {item.pinned && <Pin size={11} aria-label="Pinned" className="shrink-0" />}
                {item.isRoom && <Hash size={11} aria-hidden="true" className="shrink-0 text-[var(--accent)]" />}
                {item.isSubThread && <GitFork size={11} aria-label="Sub-thread" className="shrink-0 text-[var(--muted)]" />}
                <span className="truncate">{item.isRoom ? item.title.replace(/^#/, '') : item.title}</span>
              </span>
              <span className="tkr-thread-meta">
                {item.agentLabel ? `${item.agentLabel} · ` : ''}
                {item.subtitle}
                {item.archived ? ' · archived' : ''}
              </span>
            </button>
            <span className="tkr-thread-acts">
              <button
                type="button"
                className="tkr-nav-mini-btn"
                aria-label={item.pinned ? `Unpin ${item.title}` : `Pin ${item.title}`}
                title={item.pinned ? 'Unpin' : 'Pin'}
                onClick={() => handleTogglePin(item.id)}
              >
                {item.pinned ? <PinOff size={12} /> : <Pin size={12} />}
              </button>
              <button
                type="button"
                className="tkr-nav-mini-btn"
                aria-label={`Rename ${item.title}`}
                title="Rename"
                disabled={item.archived}
                onClick={() => startRename(item.id, item.title)}
              >
                <Pencil size={12} />
              </button>
              <button
                type="button"
                className="tkr-nav-mini-btn"
                aria-label={item.archived ? `Restore ${item.title}` : `Archive ${item.title}`}
                title={item.archived ? 'Restore' : 'Archive'}
                onClick={() => void handleToggleArchive(item.id, item.archived)}
              >
                {item.archived ? <ArchiveRestore size={12} /> : <Archive size={12} />}
              </button>
              {item.canDelete && (
                <button
                  type="button"
                  className="tkr-nav-mini-btn"
                  aria-label={`Delete ${item.title}`}
                  title="Delete"
                  onClick={() => handleDeleteLocalThread(item.id)}
                >
                  <Trash2 size={12} />
                </button>
              )}
            </span>
          </>
        )}
      </li>
    )
  }

  const renderServerRow = (t: WbChatThread) => {
    const isRoom = t.mode === 'room'
    const pCount = t.participants?.length ?? (isRoom ? 1 : 0)
    const projBadge = activeProject === ALL_PROJECTS_FILTER && t.project_id ? `${t.project_id} · ` : ''
    const roomPart = isRoom ? `${pCount} participant${pCount === 1 ? '' : 's'} · ` : ''
    return renderThreadRow({
      id: t.thread_id,
      title: threadTitle(t),
      agentLabel: isRoom ? undefined : agentById(t.agent_id).name,
      subtitle: `${projBadge}${roomPart}${t.message_count} msg · ${formatThreadTime(t.last_message_at ?? t.updated_at)}`,
      isRoom,
      isSubThread: Boolean(t.parent_thread_id),
      active: t.thread_id === activeServerThreadId,
      pinned: serverPins.includes(t.thread_id),
      archived: t.archived,
      canDelete: false,
      onOpen: () => openServerThread(t),
    })
  }

  const renderLocalRow = (t: LocalChatThread) => {
    const isRoom = t.mode === 'room'
    const realCount = countRealMessages(t.messages)
    const boundAgent = agentById(t.agentId)
    const pCount = t.participants?.length ?? (isRoom ? 1 : 0)
    const projBadge = activeProject === ALL_PROJECTS_FILTER && t.projectId ? `${t.projectId} · ` : ''
    const roomPart = isRoom ? `${pCount} participant${pCount === 1 ? '' : 's'} · ` : ''
    return renderThreadRow({
      id: t.id,
      title: t.title,
      agentLabel: isRoom ? undefined : boundAgent.name,
      subtitle: `${projBadge}${roomPart}${realCount} msg · ${formatThreadTime(t.updatedAt)}`,
      isRoom,
      isSubThread: Boolean(t.parentThreadId),
      active: t.id === activeLocalThread?.id,
      pinned: t.pinned,
      archived: t.archived,
      canDelete: true,
      onOpen: () => openLocalThread(t),
    })
  }

  return (
    <div className="tkr-chat-shell" data-mobile-pane={mobilePane}>
      <div className="tkr-chat-topbar">
        <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <button
            type="button"
            className="tkr-btn tkr-chat-desktop-only shrink-0"
            style={{ height: 30, padding: '0 9px' }}
            onClick={toggleThreads}
            title="Toggle channels rail"
          >
            <PanelLeft size={15} />
          </button>
          <span className={`tkr-dot shrink-0${agent.status === 'online' ? ' live' : ''}`} />
          <strong className="shrink-0 truncate text-sm max-w-[140px] sm:max-w-none">{agent.name}</strong>
          <span className="tkr-room-pill shrink-0" title="Active project workspace" data-testid="chat-active-project-badge">
            <FolderKanban size={11} aria-hidden="true" />
            {activeThreadProject}
          </span>
          {isActiveRoom ? (
            <div className="flex min-w-0 items-center gap-1.5 overflow-hidden" data-testid="chat-room-participants">
              <span className="tkr-room-pill shrink-0">
                <Users size={11} aria-hidden="true" /> Room
              </span>
              {activeParentThreadId && (
                <span className="tkr-participant-badge shrink-0" title={`Sub-thread of ${activeParentThreadId}`}>
                  <GitFork size={10} aria-hidden="true" /> sub-thread
                </span>
              )}
              {activeParticipants.slice(0, 5).map((p) => (
                <span key={p} className="tkr-participant-badge" data-participant={p}>
                  {p.includes(':') || p.startsWith('@') ? p : `@${p}`}
                </span>
              ))}
              {activeParticipants.length > 5 && (
                <span className="tkr-participant-badge">+{activeParticipants.length - 5}</span>
              )}
            </div>
          ) : (
            <span className="tkr-page-sub min-w-0 truncate">{agent.role}</span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <TutorialHud surface="chat" />
          <span className="tkr-badge tkr-chat-md-only" data-testid="chat-thread-surfaces">
            {threadSurfaceText}
          </span>
          <div className="tkr-segmented tkr-chat-desktop-only" role="group" aria-label="Chat layout mode">
            <button type="button" className={`tkr-seg-btn${mode === 'stage' ? ' active' : ''}`} onClick={() => setMode('stage')}>
              <Monitor size={13} /> Live Stage
            </button>
            <button type="button" className={`tkr-seg-btn${mode === 'focus' ? ' active' : ''}`} onClick={() => setMode('focus')}>
              <MessageSquare size={13} /> Focus
            </button>
          </div>
          <button
            type="button"
            className="tkr-btn tkr-chat-mobile-only"
            style={{ height: 28, padding: '0 8px', fontSize: 12 }}
            title="New Room or Thread"
            onClick={() => openNewRoomModal('room')}
          >
            <Plus size={13} /> New
          </button>
        </div>
      </div>

      {/* Sticky mobile segmented view bar (<1024px): only one full-width pane renders at a time */}
      <div className="tkr-chat-mobile-bar">
        <div className="tkr-segmented tkr-chat-mobile-seg" role="group" aria-label="Chat view">
          <button
            type="button"
            aria-pressed={mobilePane === 'chat'}
            className={`tkr-seg-btn${mobilePane === 'chat' ? ' active' : ''}`}
            onClick={() => setMobilePane('chat')}
          >
            <MessageSquare size={13} /> Chat
          </button>
          <button
            type="button"
            aria-pressed={mobilePane === 'stage'}
            className={`tkr-seg-btn${mobilePane === 'stage' ? ' active' : ''}`}
            onClick={() => setMobilePane('stage')}
          >
            <Monitor size={13} /> Stage
          </button>
          <button
            type="button"
            aria-pressed={mobilePane === 'channels'}
            className={`tkr-seg-btn${mobilePane === 'channels' ? ' active' : ''}`}
            onClick={() => setMobilePane('channels')}
          >
            <PanelLeft size={13} /> Channels
          </button>
        </div>
      </div>

      <div className="tkr-chat-body">
        {(showThreads || mobilePane === 'channels') && (
          <aside
            className={`tkr-chat-rail-left tkr-pane-channels${!showThreads ? ' tkr-desktop-hidden' : ''}`}
            aria-label="Agent channels and threads"
          >
            {/* 1. Compact Project Switcher + New Room / Thread Modal Trigger */}
            <div className="tkr-rail-sec" data-testid="chat-project-switcher">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="tkr-rail-label" style={{ margin: 0 }}>
                  Project Workspace
                </span>
                <button
                  type="button"
                  className="tkr-btn"
                  style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                  data-testid="open-new-room-modal"
                  aria-label="New Room or Thread"
                  onClick={() => openNewRoomModal('room')}
                >
                  <Plus size={11} /> Room / Thread
                </button>
              </div>
              <div className="tkr-project-bar">
                <FolderKanban size={13} className="text-[var(--accent)] shrink-0" aria-hidden="true" />
                <select
                  className="tkr-project-select"
                  aria-label="Active project"
                  value={activeProject}
                  onChange={(e) => handleSwitchProject(e.target.value)}
                >
                  <option value={ALL_PROJECTS_FILTER}>All Projects</option>
                  {projectOptions.map((proj) => (
                    <option key={proj} value={proj}>
                      {proj}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* 2. Coordinator & 1:1 Agent Channels */}
            <div className="tkr-rail-sec">
              {coordinatorAgents.length > 0 && (
                <div data-testid="rail-section-coordinator-agents" style={{ marginBottom: 8 }}>
                  <div className="tkr-group-subhead" style={{ marginTop: 0 }}>
                    <span>Coordinator</span>
                  </div>
                  {coordinatorAgents.map((a) => (
                    <button
                      key={a.id}
                      type="button"
                      className={`tkr-agent-chan${a.id === agent.id && !isActiveRoom ? ' active' : ''}`}
                      onClick={() => selectAgent(a, true)}
                    >
                      <span className={`tkr-dot${a.status === 'online' ? ' live' : ''}`} />
                      <Bot size={14} />
                      <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        {a.name}
                      </span>
                    </button>
                  ))}
                </div>
              )}

              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                <span className="tkr-rail-label" style={{ margin: 0 }}>1:1 Agent Channels</span>
                <button
                  type="button"
                  className="tkr-nav-mini-btn"
                  title="New thread"
                  aria-label="New thread"
                  onClick={() => void handleNewThread()}
                >
                  <Plus size={14} />
                </button>
              </div>
              {(directRoster.length > 0 ? directRoster : roster).map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={`tkr-agent-chan${a.id === agent.id && !isActiveRoom ? ' active' : ''}`}
                  onClick={() => selectAgent(a, true)}
                >
                  <span className={`tkr-dot${a.status === 'online' ? ' live' : ''}`} />
                  <Bot size={14} />
                  <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
                </button>
              ))}
            </div>

            {/* 3. Grouped Coordinator, Multi-Agent Rooms (#topic), and 1:1 Sessions */}
            <div className="tkr-rail-sec tkr-threads-sec">
              <div className="tkr-threads-head">
                <span className="tkr-rail-label" style={{ margin: 0 }}>
                  Conversations <span className="tkr-thread-count">{threadCount}</span>
                </span>
                <button
                  type="button"
                  className="tkr-btn tkr-new-thread-btn"
                  disabled={sending}
                  onClick={() => void handleNewThread()}
                >
                  <Plus size={12} /> New thread
                </button>
              </div>

              <label className="tkr-thread-search">
                <Search size={12} aria-hidden="true" />
                <input
                  type="search"
                  placeholder="Search rooms & threads…"
                  aria-label="Search threads"
                  value={threadQuery}
                  onChange={(e) => setThreadQuery(e.target.value)}
                />
              </label>

              {(useLiveThreads || hasArchivedLocal) && (
                <label className="tkr-thread-arch-toggle">
                  <input
                    type="checkbox"
                    checked={showArchived}
                    onChange={(e) => setShowArchived(e.target.checked)}
                  />
                  Show archived
                </label>
              )}

              {railNote && (
                <p className="tkr-thread-note" role="status">
                  {railNote}
                </p>
              )}

              {useLiveThreads && groupedServerThreads === undefined ? (
                <div className="tkr-empty" style={{ padding: '6px 4px', fontSize: 12 }}>
                  Loading threads…
                </div>
              ) : (
                <>
                  {/* Group A: Coordinator threads */}
                  <div data-testid="rail-section-coordinator">
                    <div className="tkr-group-subhead">
                      <span>Coordinator</span>
                      <span>
                        {useLiveThreads
                          ? groupedServerThreads?.coordinator.length ?? 0
                          : groupedLocalThreads.coordinator.length}
                      </span>
                    </div>
                    <ol className="tkr-thread-list" aria-label="Coordinator threads">
                      {(useLiveThreads ? groupedServerThreads?.coordinator ?? [] : groupedLocalThreads.coordinator).length === 0 ? (
                        <li className="tkr-empty" style={{ padding: '3px 4px', fontSize: 11.5 }}>
                          No coordinator threads yet.
                        </li>
                      ) : useLiveThreads ? (
                        (groupedServerThreads?.coordinator ?? []).map(renderServerRow)
                      ) : (
                        groupedLocalThreads.coordinator.map(renderLocalRow)
                      )}
                    </ol>
                  </div>

                  {/* Group B: Multi-Agent Topic Rooms (#topic) */}
                  <div data-testid="rail-section-rooms">
                    <div className="tkr-group-subhead">
                      <span>Multi-Agent Rooms</span>
                      <button
                        type="button"
                        className="tkr-nav-mini-btn"
                        title="Create multi-agent room"
                        aria-label="Create multi-agent room"
                        onClick={() => openNewRoomModal('room')}
                      >
                        <Plus size={12} />
                      </button>
                    </div>
                    <ol className="tkr-thread-list" aria-label="Multi-agent rooms">
                      {(useLiveThreads ? groupedServerThreads?.rooms ?? [] : groupedLocalThreads.rooms).length === 0 ? (
                        <li className="tkr-empty" style={{ padding: '3px 4px', fontSize: 11.5 }}>
                          No #topic rooms in this project yet.
                        </li>
                      ) : useLiveThreads ? (
                        (groupedServerThreads?.rooms ?? []).map(renderServerRow)
                      ) : (
                        groupedLocalThreads.rooms.map(renderLocalRow)
                      )}
                    </ol>
                  </div>

                  {/* Group C: 1:1 Direct Sessions */}
                  <div data-testid="rail-section-direct">
                    <div className="tkr-group-subhead">
                      <span>1:1 Sessions</span>
                      <span>
                        {useLiveThreads
                          ? groupedServerThreads?.direct.length ?? 0
                          : groupedLocalThreads.direct.length}
                      </span>
                    </div>
                    <ol className="tkr-thread-list" aria-label="Recent threads">
                      {(useLiveThreads ? groupedServerThreads?.direct ?? [] : groupedLocalThreads.direct).length === 0 ? (
                        <li className="tkr-empty" style={{ padding: '3px 4px', fontSize: 11.5 }}>
                          {threadQuery.trim()
                            ? `No session matches "${threadQuery.trim()}".`
                            : 'No 1:1 sessions yet.'}
                        </li>
                      ) : useLiveThreads ? (
                        (groupedServerThreads?.direct ?? []).map(renderServerRow)
                      ) : (
                        groupedLocalThreads.direct.map(renderLocalRow)
                      )}
                    </ol>
                  </div>
                </>
              )}
            </div>
          </aside>
        )}

        <div
          ref={splitRef}
          className="tkr-chat-split"
          style={{ '--stage-pct': `${stagePct}%` } as CSSProperties}
        >
          {(mode === 'stage' || mobilePane === 'stage') && (
            <div className={`tkr-pane-stage${mode !== 'stage' ? ' tkr-desktop-hidden' : ''}`}>
              {renderStage()}
            </div>
          )}
          {mode === 'stage' && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize live stage and chat"
              className="tkr-splitter"
              onPointerDown={(e) => {
                draggingRef.current = true
                e.currentTarget.setPointerCapture(e.pointerId)
              }}
              onPointerMove={(e) => {
                if (!draggingRef.current || !splitRef.current) return
                const rect = splitRef.current.getBoundingClientRect()
                if (rect.width <= 0) return
                const next = Math.min(76, Math.max(30, Math.round(((e.clientX - rect.left) / rect.width) * 100)))
                setStagePct(next)
              }}
              onPointerUp={() => {
                draggingRef.current = false
              }}
            />
          )}
          <div className={`tkr-pane-chat${mode === 'focus' ? ' focused' : ''}`}>
            {renderChatColumn(mode === 'focus')}
          </div>
        </div>
      </div>

      {newModalOpen && (
        <div
          className="tkr-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="New Room or Thread"
          data-testid="new-room-modal"
          onClick={(e) => {
            if (e.target === e.currentTarget) setNewModalOpen(false)
          }}
        >
          <form className="tkr-modal-card" onSubmit={(e) => void submitNewRoomModal(e)}>
            <div className="mb-3 flex items-center justify-between gap-2">
              <strong className="text-sm">New Room or Thread</strong>
              <button
                type="button"
                className="tkr-nav-mini-btn"
                aria-label="Close modal"
                onClick={() => setNewModalOpen(false)}
              >
                <X size={14} />
              </button>
            </div>

            <div className="mb-3">
              <span className="tkr-rail-label" style={{ display: 'block', margin: '0 0 6px' }}>
                Conversation Mode
              </span>
              <div className="tkr-segmented" role="group" aria-label="Conversation mode">
                <button
                  type="button"
                  className={`tkr-seg-btn${modalMode === 'room' ? ' active' : ''}`}
                  aria-pressed={modalMode === 'room'}
                  onClick={() => setModalMode('room')}
                >
                  <Hash size={12} /> Multi-Agent Room
                </button>
                <button
                  type="button"
                  className={`tkr-seg-btn${modalMode === 'direct' ? ' active' : ''}`}
                  aria-pressed={modalMode === 'direct'}
                  onClick={() => setModalMode('direct')}
                >
                  <Bot size={12} /> 1:1 Session
                </button>
              </div>
            </div>

            <label className="mb-3 block text-xs">
              <span className="tkr-rail-label" style={{ display: 'block', margin: '0 0 4px' }}>
                Project ID
              </span>
              <input
                type="text"
                className="tkr-nav-inline-input w-full"
                aria-label="Project ID"
                placeholder="general"
                maxLength={64}
                value={modalProject}
                onChange={(e) => setModalProject(e.target.value)}
              />
            </label>

            <label className="mb-3 block text-xs">
              <span className="tkr-rail-label" style={{ display: 'block', margin: '0 0 4px' }}>
                {modalMode === 'room' ? 'Room Topic (#topic)' : 'Session Title'}
              </span>
              <input
                type="text"
                className="tkr-nav-inline-input w-full"
                aria-label="Topic or title"
                placeholder={modalMode === 'room' ? '#architecture-sync' : 'Optional session title'}
                maxLength={120}
                value={modalTitle}
                onChange={(e) => setModalTitle(e.target.value)}
              />
            </label>

            <label className="mb-3 block text-xs">
              <span className="tkr-rail-label" style={{ display: 'block', margin: '0 0 4px' }}>
                {modalMode === 'room' ? 'Room Lead Agent' : 'Assigned Agent'}
              </span>
              <select
                className="tkr-project-select w-full"
                aria-label="Lead agent"
                value={modalAgentId}
                onChange={(e) => setModalAgentId(e.target.value)}
              >
                {roster.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name} (@{a.id})
                  </option>
                ))}
              </select>
            </label>

            {(useLiveThreads ? Boolean(activeServerThreadId) : Boolean(activeLocalThread)) && (
              <label className="mb-3 flex items-center gap-2 text-xs text-[var(--muted)]">
                <input
                  type="checkbox"
                  checked={modalForkParent}
                  onChange={(e) => setModalForkParent(e.target.checked)}
                />
                <span>Fork as sub-thread of active conversation</span>
              </label>
            )}

            {modalError && (
              <p className="tkr-thread-note mb-3" role="alert">
                {modalError}
              </p>
            )}

            <div className="flex items-center justify-end gap-2">
              <button type="button" className="tkr-btn" onClick={() => setNewModalOpen(false)}>
                Cancel
              </button>
              <button type="submit" className="tkr-btn tkr-btn-primary">
                {modalMode === 'room' ? 'Create Room' : 'Create Session'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  )
}
