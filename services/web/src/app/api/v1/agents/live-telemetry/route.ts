import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { NextResponse } from 'next/server'
import { URL_ENV, readBearerToken } from '@/lib/loop-control'

export const dynamic = 'force-dynamic'

const execFileAsync = promisify(execFile)

export type MeasureStatus = 'measured' | 'unmeasured'
export type ConnectionStatus = 'connected' | 'not connected'

export interface PoolHeadroom {
  status: MeasureStatus
  sessionPct: number | null
  weeklyPct: number | null
}

export interface AntigravityHeadroom {
  status: MeasureStatus
  gemini5hPct: number | null
  geminiWeeklyPct: number | null
  claudeGpt5hPct: number | null
  claudeGptWeeklyPct: number | null
}

export interface LiveTelemetryResponse {
  measuredAt: string
  codexbar: {
    status: MeasureStatus
    codex: PoolHeadroom
    claude: PoolHeadroom
    antigravity: AntigravityHeadroom
    grok: {
      status: MeasureStatus
      weeklyPct: number | null
    }
  }
  rex: {
    status: MeasureStatus
    windowCount: number | null
  }
  loopEngine: {
    status: ConnectionStatus
    httpStatus: number | null
    latencyMs: number | null
    configured: boolean
  }
  summary: {
    quotaHeadroomPct: number | null
    activeRexWindows: number | null
    loopEngineStatus: ConnectionStatus
    connectedSources: number
    unmeasuredCount: number
  }
}

function parsePct(line: string): number | null {
  const m = line.match(/(\d{1,3}(?:\.\d+)?)%\s*left/i)
  if (!m) return null
  const n = Math.round(Number(m[1]))
  if (!Number.isFinite(n) || n < 0 || n > 100) return null
  return n
}

function parseCodexbar(stdout: string): LiveTelemetryResponse['codexbar'] {
  const codex: PoolHeadroom = { status: 'unmeasured', sessionPct: null, weeklyPct: null }
  const claude: PoolHeadroom = { status: 'unmeasured', sessionPct: null, weeklyPct: null }
  const antigravity: AntigravityHeadroom = {
    status: 'unmeasured',
    gemini5hPct: null,
    geminiWeeklyPct: null,
    claudeGpt5hPct: null,
    claudeGptWeeklyPct: null,
  }
  const grok: { status: MeasureStatus; weeklyPct: number | null } = {
    status: 'unmeasured',
    weeklyPct: null,
  }

  let section: 'codex' | 'claude' | 'antigravity' | 'grok' | null = null

  for (const rawLine of stdout.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue

    // Strictly skip any account, email, cookie, token, or error lines
    if (/^(account|email|error|cookie|token|plan|extra usage)/i.test(line)) {
      continue
    }

    if (/^==\s*codex\b/i.test(line)) {
      section = 'codex'
      continue
    }
    if (/^==\s*claude\b/i.test(line)) {
      section = 'claude'
      continue
    }
    if (/^==\s*antigravity\b/i.test(line)) {
      section = 'antigravity'
      continue
    }
    if (/^==\s*grok\b/i.test(line)) {
      section = 'grok'
      continue
    }
    if (line.startsWith('==')) {
      section = null
      continue
    }

    if (section === 'codex') {
      if (/^session:/i.test(line)) {
        codex.sessionPct = parsePct(line)
      } else if (/^weekly:/i.test(line)) {
        codex.weeklyPct = parsePct(line)
      }
    } else if (section === 'claude') {
      if (/^session:/i.test(line)) {
        claude.sessionPct = parsePct(line)
      } else if (/^weekly:/i.test(line)) {
        claude.weeklyPct = parsePct(line)
      }
    } else if (section === 'antigravity') {
      if (/^gemini\s+5-hour:/i.test(line)) {
        antigravity.gemini5hPct = parsePct(line)
      } else if (/^gemini\s+weekly:/i.test(line)) {
        antigravity.geminiWeeklyPct = parsePct(line)
      } else if (/^claude\/gpt\s+5-hour:/i.test(line)) {
        antigravity.claudeGpt5hPct = parsePct(line)
      } else if (/^claude\/gpt\s+weekly:/i.test(line)) {
        antigravity.claudeGptWeeklyPct = parsePct(line)
      }
    } else if (section === 'grok') {
      if (/^weekly:/i.test(line)) {
        grok.weeklyPct = parsePct(line)
      }
    }
  }

  codex.status = codex.sessionPct !== null || codex.weeklyPct !== null ? 'measured' : 'unmeasured'
  claude.status = claude.sessionPct !== null || claude.weeklyPct !== null ? 'measured' : 'unmeasured'
  antigravity.status =
    antigravity.gemini5hPct !== null ||
    antigravity.geminiWeeklyPct !== null ||
    antigravity.claudeGpt5hPct !== null ||
    antigravity.claudeGptWeeklyPct !== null
      ? 'measured'
      : 'unmeasured'
  grok.status = grok.weeklyPct !== null ? 'measured' : 'unmeasured'

  const anyMeasured =
    codex.status === 'measured' ||
    claude.status === 'measured' ||
    antigravity.status === 'measured' ||
    grok.status === 'measured'

  return {
    status: anyMeasured ? 'measured' : 'unmeasured',
    codex,
    claude,
    antigravity,
    grok,
  }
}

async function probeCodexbar(): Promise<LiveTelemetryResponse['codexbar']> {
  try {
    const { stdout } = await execFileAsync('codexbar', ['usage'], {
      timeout: 8000,
      shell: false,
      windowsHide: true,
      maxBuffer: 1024 * 256,
    })
    return parseCodexbar(stdout)
  } catch (err) {
    const partialStdout =
      err && typeof err === 'object' && 'stdout' in err && typeof (err as { stdout?: unknown }).stdout === 'string'
        ? (err as { stdout: string }).stdout
        : ''
    if (partialStdout) {
      return parseCodexbar(partialStdout)
    }
    return {
      status: 'unmeasured',
      codex: { status: 'unmeasured', sessionPct: null, weeklyPct: null },
      claude: { status: 'unmeasured', sessionPct: null, weeklyPct: null },
      antigravity: {
        status: 'unmeasured',
        gemini5hPct: null,
        geminiWeeklyPct: null,
        claudeGpt5hPct: null,
        claudeGptWeeklyPct: null,
      },
      grok: { status: 'unmeasured', weeklyPct: null },
    }
  }
}

async function probeRex(): Promise<LiveTelemetryResponse['rex']> {
  try {
    const { stdout } = await execFileAsync('rex', ['window', 'ls'], {
      timeout: 2500,
      shell: false,
      windowsHide: true,
      maxBuffer: 1024 * 64,
    })
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
    const rows = lines.filter((l) => /^\d+\s+/.test(l))
    if (rows.length === 0) {
      const isCleanEmpty =
        lines.length === 0 ||
        (lines.length === 1 && (/^no windows\b/i.test(lines[0]) || /^ID\s+NAME\b/i.test(lines[0])))
      if (!isCleanEmpty) {
        return { status: 'unmeasured', windowCount: null }
      }
    }
    return { status: 'measured', windowCount: rows.length }
  } catch {
    return { status: 'unmeasured', windowCount: null }
  }
}

async function probeLoopEngine(): Promise<LiveTelemetryResponse['loopEngine']> {
  const configuredUrl = (
    process.env[URL_ENV] ||
    process.env.LOOP_ENGINE_URL ||
    ''
  ).trim()
  if (!configuredUrl) {
    return { status: 'not connected', httpStatus: null, latencyMs: null, configured: false }
  }
  const baseUrl = configuredUrl.replace(/\/+$/, '')
  const token =
    readBearerToken() ||
    (process.env.LOOP_ENGINE_API_TOKEN ?? '').trim() ||
    (process.env.LOOP_ENGINE_BEARER_TOKEN ?? '').trim() ||
    null

  const headers: Record<string, string> = { accept: 'application/json' }
  if (token) {
    headers.authorization = `Bearer ${token}`
  }

  const startedAt = Date.now()
  try {
    const res = await fetch(`${baseUrl}/healthz`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      cache: 'no-store',
      signal: AbortSignal.timeout(2000),
    })
    return {
      status: res.ok ? 'connected' : 'not connected',
      httpStatus: res.status,
      latencyMs: Math.max(0, Date.now() - startedAt),
      configured: true,
    }
  } catch {
    return {
      status: 'not connected',
      httpStatus: null,
      latencyMs: null,
      configured: true,
    }
  }
}

export async function GET() {
  const [codexbar, rex, loopEngine] = await Promise.all([
    probeCodexbar(),
    probeRex(),
    probeLoopEngine(),
  ])

  const primaryPools = [
    codexbar.codex.sessionPct,
    codexbar.claude.sessionPct,
    codexbar.antigravity.gemini5hPct,
    codexbar.antigravity.claudeGpt5hPct,
    codexbar.grok.weeklyPct,
  ].filter((v): v is number => v !== null)

  const quotaHeadroomPct = primaryPools.length
    ? Math.round(primaryPools.reduce((a, b) => a + b, 0) / primaryPools.length)
    : null

  const connectedSources =
    (codexbar.status === 'measured' ? 1 : 0) +
    (rex.status === 'measured' ? 1 : 0) +
    (loopEngine.status === 'connected' ? 1 : 0)

  const unmeasuredCount = 3 - connectedSources

  const body: LiveTelemetryResponse = {
    measuredAt: new Date().toISOString(),
    codexbar,
    rex,
    loopEngine,
    summary: {
      quotaHeadroomPct,
      activeRexWindows: rex.windowCount,
      loopEngineStatus: loopEngine.status,
      connectedSources,
      unmeasuredCount,
    },
  }

  return NextResponse.json(body, {
    status: 200,
    headers: {
      'Cache-Control': 'no-store',
    },
  })
}
